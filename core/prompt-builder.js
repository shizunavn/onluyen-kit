(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.promptBuilder = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const domUtils = typeof require === 'function'
    ? require('./dom-utils')
    : root.OnluyenKit?.domUtils;
  const extract = typeof require === 'function'
    ? require('./content-extract')
    : root.OnluyenKit?.contentExtract;
  const matcher = typeof require === 'function'
    ? require('./matcher')
    : root.OnluyenKit?.matcher;

  function promptImageFiles(questions) {
    const files = [];
    for (const question of questions || []) {
      domUtils.uniqueImages(question.images).forEach((image, index) => {
        files.push({
          question: question.number,
          index: index + 1,
          filename: `Onluyen-Prompt/cau-${String(question.number).padStart(2, '0')}-anh-${String(index + 1).padStart(2, '0')}.${domUtils.imageExtension(image)}`,
          src: image.src,
          alt: image.alt || '',
          choiceLabels: (question.choices || [])
            .filter(choice => (choice.images || []).some(item => item.src === image.src))
            .map(choice => choice.label)
        });
      });
    }
    return files;
  }

  function promptAudioFiles(questions) {
    const files = [];
    for (const question of questions || []) {
      domUtils.uniqueAudios(question.audios).forEach((audio, index) => {
        files.push({
          question: question.number,
          index: index + 1,
          filename: `Onluyen-Prompt/cau-${String(question.number).padStart(2, '0')}-audio-${String(index + 1).padStart(2, '0')}.${domUtils.audioExtension(audio)}`,
          src: audio.src
        });
      });
    }
    return files;
  }

  function promptSource(source, number, label) {
    const result = matcher.toPromptContent(source);
    if (!result.ok) {
      throw new Error(`Câu ${number}${label ? `, lựa chọn ${label}` : ''}: ${result.diagnostics[0]?.reason || 'thiếu nguồn nội dung'}.`);
    }
    return result.text;
  }

  function buildAIPrompt(questions, snapshotId, options = {}) {
    const inspection = extract.inspectPromptSources(questions);
    const report = matcher.matchReport(inspection, options.versions || {});
    if (!report.ok) {
      const message = report.issues.map(issue => {
        const source = issue.source?.length ? ` Nguồn: ${extract.text({ version: 1, segments: issue.source }).slice(0, 240)}.` : '';
        return `${issue.number ? `Câu ${issue.number}${issue.label ? `, ý ${issue.label}` : ''}` : 'Đề'}${issue.id ? ` #${issue.id}` : ''}: ${issue.reason}${source}`;
      }).join('\n');
      throw Object.assign(new Error(message || 'Kiểm tra đề thất bại.'), { report });
    }

    const lines = [
      'Bạn là chuyên gia giải đề thi. Hãy giải chính xác 100% các câu hỏi dưới đây.',
      '',
      'QUY TẮC ĐỊNH DẠNG ĐÁP ÁN (BẮT BUỘC TUÂN THỦ):',
      '1. Trả về DUY NHẤT JSON hợp lệ trong khối mã ```json ... ``` (không thêm giải thích ngoài JSON).',
      `snapshot_id: ${snapshotId}`,
      '2. Ưu tiên định dạng object bọc gọn (không cần chép lại nội dung phương án nếu đã có snapshot_id):',
      `   {"snapshot_id": "${snapshotId}", "answers": [`,
      '     {"cau": 1, "id": "123456", "loai": "MCQ", "dap_an": "A"},',
      '     {"cau": 2, "id": "123457", "loai": "TF", "dap_an": {"a": "Đúng", "b": "Sai", "c": "Đúng", "d": "Sai"}},',
      '     {"cau": 3, "id": "123458", "loai": "SHORT", "dap_an": "2"},',
      '     {"cau": 4, "id": "123459", "loai": "ESSAY", "dap_an": "Nội dung bài làm tự luận..."}',
      '   ]}',
      '   (Hoặc trả mảng JSON [...] trực tiếp, giữ đúng trường "cau", "id" nếu có, "loai" và "dap_an".)',
      '3. Nếu phương án có ghi "id_dap_an" hoặc "anh_dap_an" (lựa chọn bằng hình ảnh), hãy giữ kèm "id_dap_an" hoặc chỉ trả chữ cái "dap_an" theo đúng đề này; không cần chép chuỗi base64 dài.',
      ...(options.includeDifficulty ? [
        '3b. BẮT BUỘC kèm "do_kho" cho từng câu MCQ/TF/SHORT: số nguyên 0-4 (0=rất dễ, 1=dễ, 2=trung bình, 3=khó, 4=rất khó) và "ly_do" ngắn tùy chọn. Không cần "do_kho" cho câu ESSAY. Ví dụ: {"cau": 1, "id": "123456", "loai": "MCQ", "dap_an": "A", "do_kho": 3}. Nếu dùng thang khác 0-4 phải ghi kèm "thang_do_kho": <số mức tối đa>.'
      ] : []),
      '4. Với câu Trả lời ngắn (SHORT), giữ nguyên dấu phẩy, dấu trừ hoặc ký hiệu cần nhập.',
      '5. Với câu Tự luận / Nhập văn bản (ESSAY), trả về nội dung bài làm đầy đủ dạng chuỗi trong "dap_an" (nếu đề có các ý a, b, c, d bên trong thì ghi rõ từng ý và giải thích ngắn gọn nếu cần).',
      '',
      'DANH SÁCH CÂU HỎI:',
      ''
    ];

    const includeFilenames = options.includeFilenames !== false;
    for (const q of questions) {
      lines.push(`=== CÂU ${q.number} ===`);
      if (q.sourceId) lines.push(`ID câu: ${q.sourceId}`);
      lines.push(`Đề bài: ${promptSource(q.math_content?.question || q.prompt, q.number)}`);
      if (q.answerType === 'TF' || q.typeAnswer === 'TF') {
        lines.push('Loại câu hỏi: Đúng/Sai cho từng ý.');
      } else if (q.answerType === 'SHORT' || q.typeAnswer === 'SHORT') {
        lines.push('Loại câu hỏi: Trả lời ngắn. Trả về chính xác nội dung cần nhập vào ô đáp án.');
      } else if (q.answerType === 'ESSAY' || q.typeAnswer === 'ESSAY') {
        lines.push('Loại câu hỏi: Tự luận / Nhập văn bản tự do (ESSAY). Trả về đầy đủ nội dung bài làm vào "dap_an".');
      }
      if (q.choices && q.choices.length > 0) {
        lines.push('Các phương án:');
        for (const ch of q.choices) {
          const content = matcher.toPromptContent(ch.math_content || ch.text);
          lines.push(`${ch.label}${q.answerType === 'TF' || q.typeAnswer === 'TF' ? ')' : '.'} ${content.ok ? content.text : '[Lựa chọn bằng hình ảnh]'}`);
          if (ch.idOption != null) lines.push(`  id_dap_an: ${JSON.stringify(ch.idOption)}`);
          if (ch.images?.length) {
            if (ch.images.every(image => /^https?:\/\//i.test(image.src))) {
              lines.push(`  anh_dap_an: ${JSON.stringify(ch.images.map(image => image.src))}`);
            } else {
              lines.push('  Ảnh base64/blob được đính kèm trong file ảnh của phương án này; trả ID hoặc chữ cái theo snapshot, không mô tả bằng lời.');
            }
          }
        }
      }
      const questionImages = promptImageFiles([q]);
      if (questionImages.length) {
        lines.push(includeFilenames ? 'Hình ảnh của câu này được đính kèm hoặc lưu thành:' : 'Hình ảnh của câu này được đính kèm:');
        for (const image of questionImages) {
          lines.push(`- ${image.filename}${image.choiceLabels.length ? ` — phương án ${image.choiceLabels.join(', ')}` : ' — đề bài'}${image.alt ? ` (${image.alt})` : ''}`);
        }
        lines.push('Phải quan sát hình ảnh này trước khi chọn đáp án.');
      }
      const questionAudios = promptAudioFiles([q]);
      if (questionAudios.length) {
        lines.push('Audio của câu này (phải nghe trước khi trả lời):');
        for (const audio of questionAudios) {
          lines.push(`- ${audio.src}${includeFilenames ? ` (file: ${audio.filename})` : ''}`);
        }
      }
      lines.push('');
    }

    return { prompt: lines.join('\n'), report, images: promptImageFiles(questions), audios: promptAudioFiles(questions) };
  }

  function splitPrompt(prompt, limit = 60000) {
    const blocks = String(prompt).split(/(?=^=== CÂU \d+ ===)/m);
    const header = blocks.shift();
    if (!blocks.length) {
      if (header.length > limit) throw new Error('Prompt vượt giới hạn và không có ranh giới câu để chia.');
      return [header];
    }
    const parts = [];
    let current = header;
    for (const block of blocks) {
      if (header.length + block.length > limit) {
        throw new Error('Một câu vượt giới hạn prompt; cần tăng giới hạn để xuất đầy đủ nguồn.');
      }
      if (current.length + block.length > limit) {
        parts.push(current);
        current = header;
      }
      current += block;
    }
    if (current !== header) parts.push(current);
    return parts;
  }

  function extractEntriesFromParsed(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const list = parsed.answers || parsed.data || parsed.items || parsed.questions;
      if (Array.isArray(list)) {
        const topSnapshot = parsed.snapshot_id ?? parsed.snapshotId ?? null;
        return list.map(item => (
          item && typeof item === 'object' && !Array.isArray(item) && topSnapshot && item.snapshot_id == null
            ? { ...item, snapshot_id: topSnapshot }
            : item
        ));
      }
    }
    return null;
  }

  function parseJsonAnswerPayload(inputJson) {
    if (Array.isArray(inputJson)) return inputJson;
    if (inputJson && typeof inputJson === 'object') {
      const extracted = extractEntriesFromParsed(inputJson);
      if (extracted) return extracted;
      throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
    }
    const raw = String(inputJson || '').trim();
    if (!raw) throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');

    // Pure JSON first: Gemini JSON mode returns it verbatim, and string values
    // (e.g. ESSAY code) may legitimately contain ``` fences that must not be
    // mistaken for answer blocks.
    try {
      const entries = extractEntriesFromParsed(JSON.parse(raw));
      if (entries) return entries;
    } catch (_pureError) {
      // Fall through to fenced / embedded extraction below.
    }

    // Only ```json (or untagged) fences are answer payloads. Other fences such
    // as ```python in explanations for code questions are prose, not answers:
    // the old regex captured "python\ndef ..." as block content and JSON.parse
    // then threw "Unexpected token 'p' ..." even with a valid ```json block after it.
    const fencedBlocks = [...raw.matchAll(/```([A-Za-z0-9_-]*)[ \t]*\r?\n?([\s\S]*?)\s*```/g)]
      .filter(match => {
        const lang = match[1].toLowerCase();
        return lang === '' || lang === 'json';
      })
      .map(match => match[2].trim())
      .filter(Boolean);
    if (fencedBlocks.length > 1) {
      const merged = [];
      for (const block of fencedBlocks) {
        try {
          const entries = extractEntriesFromParsed(JSON.parse(block));
          if (entries) merged.push(...entries);
        } catch (_blockError) {
          // Non-answer block (e.g. untagged prose fence); skip it and let
          // validation report any answers that are genuinely missing.
        }
      }
      if (merged.length) return merged;
    }

    let cleaned = fencedBlocks.length === 1 ? fencedBlocks[0] : raw;
    try {
      const direct = JSON.parse(cleaned);
      const entries = extractEntriesFromParsed(direct);
      if (entries) return entries;
      throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
    } catch (_directError) {
      const objMatch = cleaned.match(/\{\s*"(?:snapshot_id|answers)"[\s\S]*\}/);
      const arrayMatch = cleaned.match(/\[\s*\{[\s\S]*\}\s*\]/);
      const candidate = objMatch && (!arrayMatch || objMatch.index < arrayMatch.index) ? objMatch[0] : arrayMatch?.[0];
      if (!candidate) throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
      let parsed;
      try {
        parsed = JSON.parse(candidate);
      } catch (_candidateError) {
        throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
      }
      const entries = extractEntriesFromParsed(parsed);
      if (!entries) throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
      return entries;
    }
  }

  function normalizeDifficultyValue(raw, declaredScaleMax) {
    let value = raw;
    let scaleMax = declaredScaleMax;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (scaleMax == null) scaleMax = value.scaleMax ?? value.thang ?? null;
      value = value.score ?? value.do_kho ?? value.difficulty;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim().replace(',', '.');
      if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
      value = Number(trimmed);
    }
    if (!Number.isFinite(value)) return null;
    if (value >= 0 && value <= 4 && scaleMax == null) return value;
    const max = Number(scaleMax);
    if (Number.isFinite(max) && max > 0 && value >= 0 && value <= max) return Math.min(4, Math.max(0, value * 4 / max));
    return null;
  }

  // Parse an AI reply into answers plus optional per-question difficulty.
  // Difficulty is advisory only: invalid or out-of-scale values become
  // warnings, and when questions are supplied only matching entries attach.
  function parseAIResponse(inputJson, questions = null) {
    const answers = parseJsonAnswerPayload(inputJson);
    const warnings = [];
    const difficulties = [];
    const questionById = new Map();
    const questionByNumber = new Map();
    for (const question of questions || []) {
      if (question.sourceId) questionById.set(String(question.sourceId), question);
      questionByNumber.set(Number(question.number), question);
    }
    for (const entry of answers) {
      if (!entry || typeof entry !== 'object') continue;
      const raw = entry.do_kho ?? entry.doKho ?? entry.difficulty;
      if (raw === undefined || raw === null) continue;
      const scaleMax = entry.thang_do_kho ?? entry.difficulty_scale_max ?? entry.scaleMax ?? null;
      const score = normalizeDifficultyValue(raw, scaleMax);
      const id = entry.id ?? entry.question_id ?? entry.sourceId ?? null;
      const number = entry.cau ?? entry.number ?? null;
      if (score === null) {
        warnings.push(`Câu ${number ?? '?'}: giá trị độ khó không hợp lệ hoặc ngoài thang 0-4, đã bỏ qua.`);
        continue;
      }
      if (questions) {
        const question = (id != null ? questionById.get(String(id)) : null) || questionByNumber.get(Number(number));
        if (!question) {
          warnings.push(`Câu ${number ?? '?'}: độ khó không khớp ID/số câu nào trong đề, đã bỏ qua.`);
          continue;
        }
        difficulties.push({
          cau: question.number,
          id: question.sourceId || id,
          score,
          ...(entry.ly_do || (raw && typeof raw === 'object' && (raw.reason || raw.ly_do))
            ? { reason: String(entry.ly_do || raw.reason || raw.ly_do) } : {}),
          source: 'external-ai'
        });
      } else {
        difficulties.push({
          cau: number != null ? Number(number) : null,
          id,
          score,
          ...(entry.ly_do ? { reason: String(entry.ly_do) } : {}),
          source: 'external-ai'
        });
      }
    }
    return { answers, difficulties, warnings };
  }

  function buildDifficultyPrompt(questions, snapshotId, options = {}) {
    const inspection = extract.inspectPromptSources(questions);
    const report = matcher.matchReport(inspection, options.versions || {});
    if (!report.ok) throw Object.assign(new Error('Kiểm tra đề thất bại.'), { report });
    const lines = [
      'Hãy đánh giá độ khó của từng câu dưới đây theo thang 0-4: 0=rất dễ, 1=dễ, 2=trung bình, 3=khó, 4=rất khó, đối với học sinh có trình độ dự kiến của đề.',
      'Chỉ xét nội dung và hình ảnh của từng câu.',
      `Trả về DUY NHẤT JSON trong khối \`\`\`json: {"snapshot_id": "${snapshotId}", "answers": [{"cau": 1, "id": "123456", "do_kho": 3, "ly_do": "lý do ngắn tùy chọn"}]}.`,
      'Không cần trả đáp án. Không chấm độ khó cho câu tự luận (ESSAY) nếu có.',
      '',
      'DANH SÁCH CÂU HỎI:',
      ''
    ];
    for (const q of questions) {
      lines.push(`=== CÂU ${q.number} ===`);
      if (q.sourceId) lines.push(`ID câu: ${q.sourceId}`);
      lines.push(`Đề bài: ${promptSource(q.math_content?.question || q.prompt, q.number)}`);
      if (q.choices?.length) {
        lines.push('Các phương án:');
        for (const ch of q.choices) {
          const content = matcher.toPromptContent(ch.math_content || ch.text);
          lines.push(`${ch.label}. ${content.ok ? content.text : '[Lựa chọn bằng hình ảnh]'}`);
        }
      }
      const questionImages = promptImageFiles([q]);
      for (const image of questionImages) lines.push(`- Ảnh của câu này: ${image.filename}`);
      const questionAudios = promptAudioFiles([q]);
      for (const audio of questionAudios) lines.push(`- Audio của câu này: ${audio.src} (${audio.filename})`);
      lines.push('');
    }
    return { prompt: lines.join('\n'), report, images: promptImageFiles(questions), audios: promptAudioFiles(questions) };
  }

  return {
    promptImageFiles,
    promptAudioFiles,
    buildAIPrompt,
    buildDifficultyPrompt,
    splitPrompt,
    parseJsonAnswerPayload,
    parseAIResponse
  };
});
