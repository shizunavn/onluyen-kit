'use strict';

const crypto = require('node:crypto');
const math = require('../math-content');
const promptBuilder = require('../core/prompt-builder');
const geminiClient = require('../core/gemini-client');
const { createTokenBudget, estimateTextTokens, RESOLUTIONS } = require('./gemini-token-budget');
const difficulty = require('./difficulty');

const DECISIONS_MODEL = 'gemini-decision-2';
const DECISIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions';
const MAX_QUESTIONS_PER_REQUEST = 1000;
const MAX_REQUEST_BYTES = 90 * 1024 * 1024;
const DECISIONS_CRITERIA = [
  '0 - Rất dễ: nhận biết định nghĩa/công thức, tính toán 1 bước đơn giản.',
  '1 - Dễ: áp dụng trực tiếp công thức, 1-2 bước, ít bẫy.',
  '2 - Trung bình: cần biến đổi hoặc lập luận 2-3 bước.',
  '3 - Khó: vận dụng tổng hợp nhiều bước, dễ nhầm dấu, đơn vị hoặc trường hợp.',
  '4 - Rất khó: vận dụng cao, lập luận phức tạp hoặc nhiều ý phụ thuộc lẫn nhau.'
];

function sha256(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex');
}

function questionKey(question) {
  return `q${question.number}`;
}

function promptTextForQuestion(question) {
  const render = source => {
    const result = math.toPromptContent(source);
    return result.ok ? result.text : '[Nội dung hình ảnh/công thức chưa đọc được bằng văn bản]';
  };
  const lines = [`CÂU ${question.number} (id=${question.sourceId || 'không có'}):`, render(question.math_content?.question || question.prompt)];
  if (question.answerType === 'TF') lines.push('Loại: Đúng/Sai từng ý.');
  else if (question.answerType === 'SHORT') lines.push('Loại: Trả lời ngắn.');
  else if (question.answerType === 'ESSAY') lines.push('Loại: Tự luận.');
  for (const choice of question.choices || []) {
    lines.push(`${choice.label}${question.answerType === 'TF' ? ')' : '.'} ${render(choice.math_content || choice.text)}`);
  }
  const images = promptBuilder.promptImageFiles([question]);
  if (images.length) {
    lines.push(`Hình của câu này: ${images.map(image => image.filename).join(', ')}.`);
  }
  return lines.join('\n');
}

function buildDecisionsText(questions) {
  return [
    'Đánh giá độ khó từng câu dưới đây theo thang 0-4 trong rubric của từng mục chấm.',
    'Mỗi mục chấm chỉ xét đúng câu được nêu trong instructions của mục đó.',
    '',
    ...questions.flatMap(question => [promptTextForQuestion(question), ''])
  ].join('\n');
}

function buildDecisionsQuestions(questions) {
  const result = {};
  for (const question of questions) {
    result[questionKey(question)] = {
      type: 'score',
      instructions: `Đánh giá độ khó của CÂU ${question.number} ở trên đối với học sinh có trình độ dự kiến của đề. Chỉ dựa trên nội dung CÂU ${question.number} và hình ảnh của câu này.`,
      criteria: DECISIONS_CRITERIA
    };
  }
  return result;
}

async function collectDecisionImages(questions, options = {}) {
  const convert = options.imageToInlineData || geminiClient.imageFileToInlineData;
  const files = promptBuilder.promptImageFiles(questions);
  const byHash = new Map();
  const failures = [];
  for (const file of files) {
    const hash = sha256(file.src);
    if (byHash.has(hash)) {
      byHash.get(hash).questions.add(file.question);
      continue;
    }
    try {
      const inline = await convert(file);
      if (/svg/i.test(inline.mimeType || '')) {
        failures.push(`${file.filename}: ảnh SVG chưa chuyển sang PNG được, đã bỏ qua ảnh này.`);
        continue;
      }
      byHash.set(hash, {
        hash,
        data: inline.data,
        mimeType: inline.mimeType,
        filename: file.filename,
        questions: new Set([file.question])
      });
    } catch (error) {
      failures.push(`${file.filename}: ${error.message}`);
    }
  }
  return { images: [...byHash.values()], failures };
}

// Start from high resolution and step images down (last images first, so the
// earliest questions keep full detail) until the estimate fits the budget.
function chooseResolutions(imageCount, textTokens, availableTokens, budget) {
  const resolutions = Array.from({ length: imageCount }, () => 'high');
  const estimate = () => textTokens + resolutions.reduce((sum, res) => sum + budget.imageTokens(res), 0);
  const downgradeSteps = { high: 'medium', medium: 'low' };
  for (const target of ['medium', 'low']) {
    for (let i = resolutions.length - 1; i >= 0 && estimate() > availableTokens; i--) {
      if (downgradeSteps[resolutions[i]] === target) resolutions[i] = target;
    }
    if (estimate() <= availableTokens) break;
  }
  return { resolutions, estimatedTokens: estimate() };
}

function usageTotals(usage) {
  const totalInput = Number(usage?.total_input_tokens ?? usage?.input_tokens ?? usage?.totalTokens);
  const modality = usage?.input_tokens_by_modality || usage?.inputTokensByModality || {};
  const imageTokens = Number(
    modality.IMAGE ?? modality.image ?? modality.Image
    ?? Object.entries(modality).find(([key]) => /image/i.test(key))?.[1]
  );
  const textTokens = Number(
    modality.TEXT ?? modality.text ?? modality.Text
    ?? Object.entries(modality).find(([key]) => /text/i.test(key))?.[1]
  );
  return {
    totalInputTokens: Number.isFinite(totalInput) ? totalInput : null,
    imageTokens: Number.isFinite(imageTokens) ? imageTokens : null,
    textTokens: Number.isFinite(textTokens) ? textTokens : null
  };
}

function parseDecisionsResponse(data, questions, meta = {}) {
  const answers = data?.answers || data?.results || {};
  const entries = [];
  const missing = [];
  for (const question of questions) {
    const answer = answers[questionKey(question)] || answers[String(question.sourceId ?? '')] || answers[String(question.number)];
    const entry = difficulty.normalizeDifficultyEntry({
      score: answer?.score,
      confidence: answer?.confidence,
      source: 'gemini-decisions'
    }, question, { source: 'gemini-decisions', model: DECISIONS_MODEL, resolution: meta.resolution, imageComplete: meta.imageCompleteFor?.(question) ?? true });
    if (entry) entries.push(entry);
    else missing.push(question.number);
  }
  return { entries, missing, usage: usageTotals(data?.usage) };
}

function buildDecisionsPayload({ questions, text, images, resolutions, model = DECISIONS_MODEL }) {
  return {
    model,
    input: [
      { type: 'text', text },
      ...images.map((image, index) => ({
        type: 'image',
        data: image.data,
        mime_type: image.mimeType,
        resolution: resolutions[index] || 'high'
      }))
    ],
    questions: buildDecisionsQuestions(questions)
  };
}

function splitIntoChunks(questions, imagesByQuestion, maxPerRequest = MAX_QUESTIONS_PER_REQUEST) {
  // One request can describe several questions; images are shared through the
  // text labels, so chunks are simply consecutive slices of questions.
  const chunks = [];
  for (let i = 0; i < questions.length; i += maxPerRequest) chunks.push(questions.slice(i, i + maxPerRequest));
  return chunks;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Each API key gets its own budget bucket: keys belonging to different
// projects have independent quotas, so one key's reservations never block
// another key. Concurrent workers sharing one key still contend on its bucket.
function keyBucket(key) {
  return `key:${sha256(key).slice(0, 16)}`;
}

async function scoreQuestionsWithDecisions(questions, options = {}) {
  const eligible = (questions || []).filter(q => q.answerType !== 'ESSAY');
  if (!eligible.length) return { entries: [], warnings: [], usage: null, resolutionByQuestion: {} };
  const keys = (options.keys || []).filter(Boolean);
  if (!keys.length) throw new Error('Chưa có Gemini API key để chấm độ khó.');
  const budget = options.budget || createTokenBudget({ limitPerMinute: options.tokenLimitPerMinute });
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = Math.max(5000, Number(options.timeoutMs) || 90000);
  const log = typeof options.log === 'function' ? options.log : () => {};
  const waitForQuotaMs = Math.max(0, Number(options.waitForQuotaMs) || 0);
  const warnings = [];
  const entries = [];
  const resolutionByQuestion = {};
  let lastUsage = null;

  const { images, failures } = await collectDecisionImages(eligible, options);
  for (const failure of failures) warnings.push(failure);
  const failedQuestions = new Set();
  // Questions whose every image failed to load are scored without images.
  const questionsWithImages = new Set(images.flatMap(image => [...image.questions]));
  const imageFailedQuestions = new Set(
    promptBuilder.promptImageFiles(eligible).filter(file => !questionsWithImages.has(file.question)).map(file => file.question)
  );
  for (const number of imageFailedQuestions) failedQuestions.add(number);

  const chunks = splitIntoChunks(eligible);
  const cooldowns = new Map();
  let keyCursor = 0;

  for (const chunk of chunks) {
    const chunkImages = images.filter(image => [...image.questions].some(number => chunk.some(q => q.number === number)));
    const text = buildDecisionsText(chunk);
    const textTokens = estimateTextTokens(text);
    const rotatedKeys = () => keys
      .map((_, i) => keys[(keyCursor + i) % keys.length])
      .filter(key => (cooldowns.get(key) || 0) <= Date.now());
    const tryReserveForChunk = () => {
      for (const key of rotatedKeys()) {
        const bucket = keyBucket(key);
        const chosen = chooseResolutions(chunkImages.length, textTokens, budget.available(bucket), budget);
        const est = textTokens + chosen.resolutions.reduce((sum, res) => sum + budget.imageTokens(res), 0);
        const attemptReservation = budget.reserve(est, { bucket });
        if (attemptReservation.ok) {
          return { reservation: attemptReservation, key, resolutions: chosen.resolutions, estimated: est };
        }
      }
      return null;
    };

    const deadline = Date.now() + waitForQuotaMs;
    let reserved = tryReserveForChunk();
    while (!reserved && Date.now() < deadline) {
      await sleep(Math.min(1000, Math.max(50, deadline - Date.now())));
      reserved = tryReserveForChunk();
    }
    if (!reserved) {
      warnings.push(`Chưa đủ hạn mức token để chấm độ khó ${chunk.length} câu (${chunk.map(q => q.number).join(', ')}), đã dùng trọng số trung tính.`);
      continue;
    }
    const { reservation, resolutions, estimated } = reserved;
    const reservationKey = reserved.key;
    keyCursor = (keys.indexOf(reservationKey) + 1) % keys.length;

    const payload = buildDecisionsPayload({ questions: chunk, text, images: chunkImages, resolutions });
    const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    if (bytes > MAX_REQUEST_BYTES) {
      budget.release(reservation.id);
      warnings.push(`Request chấm độ khó quá lớn (${Math.round(bytes / 1024 / 1024)} MB), đã bỏ qua ${chunk.length} câu.`);
      continue;
    }

    const resolutionFor = question => {
      const idx = chunkImages.findIndex(image => image.questions.has(question.number));
      return idx >= 0 ? resolutions[idx] : 'high';
    };
    let settled = false;
    let replied = false;
    const failuresByKey = [];
    const attemptKeys = [reservationKey, ...rotatedKeys().filter(key => key !== reservationKey)];
    for (let attempt = 0; attempt < attemptKeys.length && !replied; attempt++) {
      const key = attemptKeys[attempt];
      if ((cooldowns.get(key) || 0) > Date.now()) continue;
      const startedAt = Date.now();
      try {
        const response = await fetchImpl(DECISIONS_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs)
        });
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        if (!response.ok) {
          failuresByKey.push(`HTTP ${response.status}`);
          log(`  [Decisions] HTTP ${response.status} (${elapsed}s)`);
          if (response.status === 429) {
            const retryAfter = Number(response.headers?.get?.('retry-after'));
            cooldowns.set(key, Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60000));
            continue;
          }
          if (response.status === 503) {
            cooldowns.set(key, Date.now() + 30000);
            continue;
          }
          if ([401, 403, 404].includes(response.status)) continue;
          continue;
        }
        const data = await response.json();
        const usage = usageTotals(data?.usage);
        lastUsage = usage;
        if (usage.totalInputTokens != null) {
          budget.settle(reservation.id, usage.totalInputTokens);
          settled = true;
          // Calibrate the image-token estimate for the dominant resolution.
          const dominant = resolutions.reduce((best, res, idx) => {
            const counts = resolutions.filter(item => item === res).length;
            return counts > (best?.count || 0) ? { res, count: counts } : best;
          }, null)?.res;
          if (dominant && usage.imageTokens != null && chunkImages.length) {
            const estimatedImage = resolutions.reduce((sum, res) => sum + budget.imageTokens(res), 0);
            budget.calibrate(dominant, estimatedImage, usage.imageTokens);
          }
        }
        const parsed = parseDecisionsResponse(data, chunk, {
          resolution: resolutions[0] || 'high',
          imageCompleteFor: question => !imageFailedQuestions.has(question.number)
        });
        for (const entry of parsed.entries) {
          entries.push(entry);
          resolutionByQuestion[entry.number] = resolutionFor(chunk.find(q => q.number === entry.number));
        }
        if (parsed.missing.length) {
          warnings.push(`Decisions không trả độ khó cho câu ${parsed.missing.join(', ')}; phần còn lại vẫn được giữ.`);
        }
        log(`  [Decisions] chấm ${parsed.entries.length}/${chunk.length} câu (${elapsed}s, ước tính ${estimated} token, thực tế ${usage.totalInputTokens ?? 'không rõ'}).`);
        replied = true;
      } catch (error) {
        const isTimeout = error?.name === 'AbortError' || error?.name === 'TimeoutError' || /timeout|aborted/i.test(error?.message || '');
        failuresByKey.push(isTimeout ? 'timeout' : error.message);
        log(`  [Decisions] ${isTimeout ? `timeout sau ${Math.round(timeoutMs / 1000)}s` : error.message}`);
        if (isTimeout) cooldowns.set(key, Date.now() + 30000);
        // On timeout the request may already have spent quota server-side:
        // keep the reservation until it expires instead of releasing it.
      }
    }
    if (!replied) {
      if (!settled) {
        // Keep the reservation (it expires with the window), just report.
      }
      warnings.push(`Decisions không chấm được ${chunk.length} câu (${failuresByKey.slice(0, 3).join('; ') || 'hết key'}), đã dùng trọng số trung tính cho phần này.`);
    }
  }

  return { entries, warnings, usage: lastUsage, resolutionByQuestion, budget };
}

module.exports = {
  DECISIONS_MODEL,
  DECISIONS_URL,
  DECISIONS_CRITERIA,
  MAX_QUESTIONS_PER_REQUEST,
  buildDecisionsText,
  buildDecisionsQuestions,
  collectDecisionImages,
  chooseResolutions,
  usageTotals,
  parseDecisionsResponse,
  buildDecisionsPayload,
  keyBucket,
  scoreQuestionsWithDecisions,
  _internals: { RESOLUTIONS }
};
