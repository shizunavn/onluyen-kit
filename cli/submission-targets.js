'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const math = require('../math-content');

const DEFAULT_TIME_JITTER = 2;
const DEFAULT_SCORE_JITTER = 0.5;
const CONFIRMATION_BUFFER_MS = 15000;
const FALLBACK_WINDOW_MS = 30000;
const SCORE_UNITS_PER_POINT = 10000;
// Four-statement rubric shown in the Onluyen Flexilearn example, as a fraction of the question's maxScore.
const TRUE_FALSE_CREDIT = [0, 0.1, 0.25, 0.5, 1];
const ASSIGNMENTS_PATH = '/api/student/data-mission-assignment-elearning';
const ASSIGNMENTS_PAGE = 'https://app.onluyen.vn/school/student/assignment';

const TARGET_FLAGS = {
  '--submit-after-min': ['time', 'minMinutes'],
  '--submit-jitter-min': ['time', 'jitterMinutes'],
  '--target-score': ['score', 'target'],
  '--score-jitter': ['score', 'jitter'],
  '--no-submit-target': ['time', null],
  '--no-score-target': ['score', null]
};

function targetError(message) {
  return Object.assign(new Error(message), { status: 400, code: 'BAD_REQUEST', expose: true });
}

function readNumber(value, name, max = Infinity) {
  if (!Number.isFinite(value) || value < 0 || value > max) {
    throw targetError(`${name} phải là số từ 0${Number.isFinite(max) ? ` đến ${max}` : ' trở lên'}.`);
  }
  return value;
}

function parseTargetNumber(raw, name) {
  if (!/^\d+(?:[.,]\d+)?(?:e[+-]?\d+)?$/i.test(String(raw ?? '').trim())) throw targetError(`${name} cần một giá trị số.`);
  return Number(String(raw).trim().replace(',', '.'));
}

function targetObject(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw targetError(`${name} phải là một đối tượng.`);
  return value;
}

function resolveTargets(overrides = {}, defaults = {}) {
  targetObject(overrides, 'submissionTargets');
  targetObject(defaults, 'submissionTargets');
  const merge = group => overrides[group] === undefined ? defaults[group] ?? null : overrides[group];
  const time = merge('time');
  const score = merge('score');
  const timeInput = time === null ? null : targetObject(time, 'submissionTargets.time');
  const scoreInput = score === null ? null : targetObject(score, 'submissionTargets.score');
  const field = (group, input, key, fallback) => Object.hasOwn(input, key) ? input[key] : defaults[group]?.[key] ?? fallback;
  const resolvedTime = timeInput === null ? null : {
    minMinutes: readNumber(field('time', timeInput, 'minMinutes'), 'Thời gian mục tiêu'),
    jitterMinutes: readNumber(field('time', timeInput, 'jitterMinutes', DEFAULT_TIME_JITTER), 'Biên độ thời gian')
  };
  if (resolvedTime && !Number.isSafeInteger(Math.round((resolvedTime.minMinutes + resolvedTime.jitterMinutes) * 60000))) {
    throw targetError('Khoảng thời gian nộp quá lớn.');
  }
  return {
    time: resolvedTime,
    score: scoreInput === null ? null : {
      target: readNumber(field('score', scoreInput, 'target'), 'Điểm mục tiêu', 10),
      jitter: readNumber(field('score', scoreInput, 'jitter', DEFAULT_SCORE_JITTER), 'Biên độ điểm', 10)
    }
  };
}

function targetArgs(targets) {
  if (!targets) return [];
  const args = [];
  if (targets.time) args.push('--submit-after-min', String(targets.time.minMinutes), '--submit-jitter-min', String(targets.time.jitterMinutes));
  else if (targets.time === null) args.push('--no-submit-target');
  if (targets.score) args.push('--target-score', String(targets.score.target), '--score-jitter', String(targets.score.jitter));
  else if (targets.score === null) args.push('--no-score-target');
  return args;
}

function assignmentTiming(payload, testId) {
  if (!testId || !Array.isArray(payload?.data)) return null;
  const entries = payload.data.flatMap(group => Array.isArray(group?.data) ? group.data : [])
    .filter(group => group?.type === 0 && Array.isArray(group.data))
    .flatMap(group => group.data);
  const matches = entries.filter(entry => entry && [entry.id, entry.assignClassLogId].some(id => String(id ?? '') === testId));
  if (matches.length !== 1) return null;
  // The assignment listing returns duration in seconds and timeExpired as a Unix timestamp in seconds.
  const { duration, timeExpired } = matches[0];
  return {
    durationSeconds: Number.isSafeInteger(duration) && duration > 0 ? duration : null,
    expiresAt: Number.isSafeInteger(timeExpired) && timeExpired > 0 ? timeExpired * 1000 : null
  };
}

async function readAssignmentList(page) {
  let listing;
  try {
    listing = await page.browserContext().newPage();
    const response = listing.waitForResponse(response => {
      const url = new URL(response.url());
      return url.origin === 'https://api-elb.onluyen.vn' && url.pathname === ASSIGNMENTS_PATH && response.ok();
    }, { timeout: 12000 }).catch(() => null);
    await listing.goto(ASSIGNMENTS_PAGE, { waitUntil: 'domcontentloaded', timeout: 12000 });
    const received = await response;
    return received ? await received.json() : null;
  } catch (_error) {
    return null;
  } finally {
    if (listing) await listing.close().catch(() => {});
  }
}

async function readExamDuration(page) {
  return page.evaluate(() => {
    for (const row of document.querySelectorAll('.item-content-explain')) {
      const title = row.querySelector('.item-content-header')?.innerText.trim();
      if (title !== 'Thời gian quy định' || row.getClientRects().length === 0) continue;
      const value = row.querySelector('.item-content-explain-3')?.innerText.trim();
      const minutes = value?.match(/^(\d+)\s*phút$/iu)?.[1];
      if (minutes && Number(minutes) > 0) return Number(minutes) * 60;
    }
    return null;
  }).catch(() => null);
}

async function readRemainingSeconds(page) {
  return page.evaluate(() => {
    const secondsIn = text => {
      const value = text?.trim().match(/^(?:(\d{1,3}):)?(\d{1,3}):(\d{2})$/);
      if (!value) return null;
      const [, hours, minutes, seconds] = value;
      if (Number(seconds) >= 60 || hours && Number(minutes) >= 60) return null;
      return Number(hours || 0) * 3600 + Number(minutes) * 60 + Number(seconds);
    };
    const docxTimer = document.querySelector('app-test-school-step-header .timer .app-timer-docx-2025');
    if (docxTimer?.getClientRects().length) {
      const seconds = secondsIn(docxTimer.innerText);
      if (seconds !== null) return seconds;
    }
    for (const node of document.querySelectorAll('span, div, p, label, time, strong')) {
      const text = node.innerText?.trim() || '';
      if (!/^thời\s*gian\s*còn\s*lại\b/iu.test(text) || text.length > 45 || node.closest('.submit-bar, [role="dialog"]')) continue;
      if (node.getClientRects().length === 0) continue;
      const seconds = secondsIn(text.replace(/^thời\s*gian\s*còn\s*lại\s*:?\s*/iu, ''));
      if (seconds !== null) return seconds;
    }
    return null;
  }).catch(() => null);
}

function planSubmissionTime(settings, entry, assignment, observedAt, remainingSeconds, rng = Math.random) {
  const durationSeconds = entry.durationSeconds ?? assignment?.durationSeconds ?? null;
  const domDeadline = remainingSeconds === null ? null : observedAt + remainingSeconds * 1000;
  const startedAt = domDeadline !== null && durationSeconds !== null && remainingSeconds <= durationSeconds
    ? Math.min(entry.enteredAt, domDeadline - durationSeconds * 1000)
    : entry.enteredAt;
  const personalDeadline = entry.fresh && durationSeconds !== null ? startedAt + durationSeconds * 1000 : null;
  const deadlines = [
    { at: domDeadline, source: 'đồng hồ làm bài' },
    { at: personalDeadline, source: entry.durationSeconds ? 'thời lượng trang chi tiết' : 'thời lượng API' },
    { at: assignment?.expiresAt, source: 'hạn nộp API' }
  ].filter(value => Number.isFinite(value.at)).sort((a, b) => a.at - b.at);
  const deadline = deadlines[0] ?? null;
  const requested = startedAt + Math.round(settings.minMinutes * 60000);
  const jitter = Math.round(settings.jitterMinutes * 60000);
  const safe = deadline ? deadline.at - CONFIRMATION_BUFFER_MS : Infinity;
  const last = Math.min(requested + jitter, Math.max(startedAt, safe));
  const first = requested <= last ? requested : Math.max(startedAt, last - Math.min(jitter, FALLBACK_WINDOW_MS));
  const width = Math.floor((last - first) / 1000);
  const selectedAt = first + Math.floor(rng() * (width + 1)) * 1000;
  const stopCandidates = [selectedAt, deadline ? deadline.at - CONFIRMATION_BUFFER_MS : null].filter(Number.isFinite);
  return {
    deadlineAt: deadline?.at ?? null,
    source: deadline?.source ?? null,
    durationSeconds,
    startedAt,
    selectedAt,
    stopAt: stopCandidates.length ? Math.min(...stopCandidates) : null,
    adjusted: last < requested + jitter,
    personalLimitKnown: personalDeadline !== null || domDeadline !== null
  };
}

async function waitToSubmit(page, plan, stillActive, now = Date.now, sleep = delay) {
  while (!page.isClosed() && await stillActive()) {
    const remaining = await readRemainingSeconds(page);
    if (!await stillActive()) return false;
    const currentTime = now();
    const deadline = remaining === null ? plan.deadlineAt : Math.min(plan.deadlineAt ?? Infinity, currentTime + remaining * 1000);
    if (deadline !== null && currentTime >= deadline) return false;
    let target = plan.selectedAt;
    if (Number.isFinite(plan.stopAt)) target = Math.min(target, plan.stopAt);
    if (deadline !== null) target = Math.min(target, deadline - CONFIRMATION_BUFFER_MS);
    if (currentTime >= target) return true;
    await sleep(Math.min(1000, target - currentTime));
  }
  return false;
}

const difficulty = require('./difficulty');

// --- Numeric equivalence for SHORT answers ---------------------------------
// math.compare is structural: 1/2 vs 0,5 reports 'different' even though they
// are the same number. For short answers we therefore compare plain numeric
// values separately before calling a substitute answer "wrong".
function parseNumericValue(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const raw = String(value ?? '').trim().replace(/\u2212/g, '-').replace(/\s+/g, '');
  const match = raw.match(/^([+-]?\d+(?:[.,]\d+)?)(?:\/([+-]?\d+(?:[.,]\d+)?))?(?:e([+-]?\d+))?$/i);
  if (!match) return null;
  const numerator = Number(match[1].replace(',', '.'));
  const denominator = match[2] === undefined ? 1 : Number(match[2].replace(',', '.'));
  if (!denominator) return null;
  let result = numerator / denominator;
  if (match[3] !== undefined) result *= 10 ** Number(match[3]);
  return Number.isFinite(result) ? result : null;
}

function numericValuesEqual(a, b, tolerance = 1e-9) {
  const left = parseNumericValue(a);
  const right = parseNumericValue(b);
  if (left === null || right === null) return false;
  return Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function formatNumericValue(value) {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(6)));
}

// Wrong substitutes are only generated for answers that are a plain number;
// anything else (expressions, text) gets no wrong branch, only blank/full.
function shortWrongCandidates(answer) {
  const value = parseNumericValue(answer);
  if (value === null) return [];
  const candidates = [];
  for (const candidate of [value + 1, value - 1, value === 0 ? 2 : value * 2 + 1]) {
    const text = formatNumericValue(candidate);
    if (!candidates.includes(text) && !numericValuesEqual(answer, text)) candidates.push(text);
  }
  return candidates;
}

function normalizedDifficultyMap(input) {
  const map = new Map();
  if (!input) return map;
  const put = (key, value) => {
    const number = Number(key);
    if (!Number.isInteger(number)) return;
    const entry = value && typeof value === 'object' ? value : { score: value };
    const score = difficulty.normalizeDifficultyScore(entry);
    if (score !== null) map.set(number, { ...entry, score });
  };
  if (input instanceof Map) { for (const [k, v] of input) put(k, v); return map; }
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== 'object') continue;
      put(item.number ?? item.cau, item);
    }
    return map;
  }
  if (typeof input === 'object') { for (const [k, v] of Object.entries(input)) put(k, v); }
  return map;
}

// One DP for every exam shape. MCQ/TF/SHORT questions receive score branches
// (full, wrong/partial, blank), ESSAY questions stay fixed and only widen the
// reported estimate range. Difficult questions are more likely to absorb the
// score loss: questions are visited in difficulty-weighted order and the
// weight applies to the question/level choice, never to how many wrong
// alternatives a question happens to have.
function planWeightedAnswers(mappings, settings, different, rng, options) {
  const difficultyMap = normalizedDifficultyMap(options.difficulties ?? settings.difficulties);
  const summary = difficulty.summarizeDifficulties(mappings.map(m => m.question), difficultyMap);
  const allowBlank = Boolean(options.allowBlank ?? settings.allowBlank);
  const forcedBlankSet = new Set((options.forcedBlankQuestions || []).map(Number));
  const isForcedBlank = mapping => forcedBlankSet.has(mapping.question.number) || !!mapping.blank;

  const essayMappings = mappings.filter(m => m.question.answerType === 'ESSAY');
  const scoredEssayMappings = essayMappings.filter(m => !isForcedBlank(m));
  const plannable = mappings.filter(m => m.question.answerType !== 'ESSAY');
  if (!plannable.length) return null;
  if (essayMappings.length && essayMappings.some(m => !Number.isFinite(m.question.maxScore))) return null;

  const allHaveMaxScore = mappings.every(m => Number.isFinite(m.question.maxScore) && m.question.maxScore >= 0);
  let maxScoreOf;
  if (allHaveMaxScore) {
    maxScoreOf = question => question.maxScore;
  } else if (!essayMappings.length && plannable.every(m => m.question.answerType === 'MCQ' && !Number.isFinite(m.question.maxScore))) {
    // Legacy equal-split exams: no weights anywhere, every MCQ counts alike.
    maxScoreOf = () => 1;
  } else {
    return null;
  }
  if (plannable.some(m => m.question.answerType === 'TF' && m.question.choices.length !== 4)) return null;

  const totalMax = mappings.reduce((sum, m) => sum + maxScoreOf(m.question), 0);
  if (!Number.isFinite(totalMax) || totalMax <= 0) return null;
  const totalUnits = 10 * SCORE_UNITS_PER_POINT;
  // Forced-blank essays keep their weight in totalMax but earn no assumed
  // credit and do not widen the estimate range.
  const essayMax = scoredEssayMappings.reduce((sum, m) => sum + maxScoreOf(m.question), 0);
  const essayUnits = scoredEssayMappings.length ? Math.round(totalUnits * essayMax / totalMax) : 0;
  const essayFraction = Number.isFinite(settings.essayScoreFraction)
    ? Math.min(1, Math.max(0, settings.essayScoreFraction)) : 1;
  const essayAssumedUnits = Math.round(essayUnits * essayFraction);

  // Per-question full credit via cumulative rounding (same scheme as before).
  const fullCreditOf = new Map();
  {
    let cumulative = 0;
    let cumulativeUnits = 0;
    for (const mapping of plannable) {
      cumulative += maxScoreOf(mapping.question);
      const nextUnits = Math.round(totalUnits * cumulative / totalMax);
      fullCreditOf.set(mapping.question.number, nextUnits - cumulativeUnits);
      cumulativeUnits = nextUnits;
    }
  }

  const items = plannable.map(mapping => {
    const { question, choice, answer } = mapping;
    const fullCredit = fullCreditOf.get(question.number);
    const weight = summary.weights.get(question.number) ?? 1;
    const branches = [];
    if (isForcedBlank(mapping)) {
      branches.push({ kind: 'blank', units: 0, weight: 1 });
      return { mapping, branches, fullCredit };
    }
    if (question.answerType === 'MCQ') {
      const alternatives = question.choices.filter(option => option !== choice
        && option.label !== choice?.label && different(choice, option));
      if (alternatives.length) branches.push({ kind: 'wrong', units: 0, weight, alternatives });
      if (allowBlank) branches.push({ kind: 'blank', units: 0, weight: weight * 0.5 });
      branches.push({ kind: 'full', units: fullCredit, weight: 1 });
    } else if (question.answerType === 'TF') {
      for (let correct = 0; correct <= 4; correct++) {
        branches.push({
          kind: correct === 4 ? 'full' : 'partial',
          units: Math.round(fullCredit * TRUE_FALSE_CREDIT[correct]),
          weight: correct === 4 ? 1 : weight,
          correct,
          wrong: 4 - correct
        });
      }
      if (allowBlank) branches.push({ kind: 'blank', units: 0, weight: weight * 0.5 });
    } else if (question.answerType === 'SHORT') {
      const wrongCandidates = shortWrongCandidates(answer);
      if (wrongCandidates.length) branches.push({ kind: 'wrong', units: 0, weight, wrongCandidates });
      if (allowBlank) branches.push({ kind: 'blank', units: 0, weight: weight * 0.5 });
      branches.push({ kind: 'full', units: fullCredit, weight: 1 });
    } else {
      branches.push({ kind: 'full', units: fullCredit, weight: 1 });
    }
    return { mapping, branches, fullCredit };
  });

  // Difficulty-weighted visiting order (Efraimidis-Spirakis keys): harder
  // questions tend to be decided first, so they absorb score loss first.
  const ordered = items
    .map(item => ({ item, key: Math.pow(Math.max(rng(), 1e-12), 1 / (summary.weights.get(item.mapping.question.number) ?? 1)) }))
    .sort((a, b) => b.key - a.key)
    .map(entry => entry.item);

  // Suffix reachable sets: suffix[i] holds every total achievable by items i..end.
  const suffixMax = new Array(ordered.length + 1).fill(0);
  for (let i = ordered.length - 1; i >= 0; i--) suffixMax[i] = suffixMax[i + 1] + ordered[i].fullCredit;
  const suffix = new Array(ordered.length + 1);
  suffix[ordered.length] = Uint8Array.of(1);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const next = new Uint8Array(suffixMax[i] + 1);
    const following = suffix[i + 1];
    for (let units = 0; units < following.length; units++) {
      if (!following[units]) continue;
      for (const branch of ordered[i].branches) next[units + branch.units] = 1;
    }
    suffix[i] = next;
  }

  const lower = Math.max(0, settings.target - settings.jitter) * SCORE_UNITS_PER_POINT - essayAssumedUnits;
  const upper = Math.min(10, settings.target + settings.jitter) * SCORE_UNITS_PER_POINT - essayAssumedUnits;
  const targetUnits = settings.target * SCORE_UNITS_PER_POINT - essayAssumedUnits;
  const candidates = [];
  let nearest = null;
  let minimum = suffixMax[0];
  let maximum = 0;
  for (let units = suffixMax[0]; units >= 0; units--) {
    if (!suffix[0][units]) continue;
    minimum = Math.min(minimum, units);
    maximum = Math.max(maximum, units);
    if (units >= lower - 1e-9 && units <= upper + 1e-9) candidates.push(units);
    if (nearest === null || Math.abs(units - targetUnits) < Math.abs(nearest - targetUnits) - 1e-9) nearest = units;
  }
  if (nearest === null) return null;
  // Candidates are scanned ascending; selecting uniformly from them keeps the
  // same behaviour as the previous weighted planner.
  const selected = candidates.length ? candidates[Math.floor(rng() * candidates.length)] : nearest;

  let remaining = selected;
  const choices = [];
  const blankQuestions = [];
  const partialQuestions = [];
  let changedStatements = 0;
  for (let i = 0; i < ordered.length; i++) {
    const { mapping, branches } = ordered[i];
    const { question } = mapping;
    let feasible = branches.filter(branch => branch.units <= remaining && suffix[i + 1][remaining - branch.units]);
    // Prefer an explicit wrong/partial answer over blank for the same score.
    if (feasible.some(b => b.kind !== 'blank' && b.units === 0)) {
      feasible = feasible.filter(b => !(b.kind === 'blank' && b.units === 0));
    }
    if (!feasible.length) return null;
    const totalWeight = feasible.reduce((sum, b) => sum + b.weight, 0);
    let pick = rng() * totalWeight;
    let branch = feasible.at(-1);
    for (const candidate of feasible) {
      pick -= candidate.weight;
      if (pick < 0) { branch = candidate; break; }
    }
    remaining -= branch.units;
    if (branch.kind === 'full') continue;
    if (branch.kind === 'blank') {
      blankQuestions.push(question.number);
      choices.push({ question, blank: true });
      continue;
    }
    if (question.answerType === 'MCQ') {
      choices.push({ question, choice: branch.alternatives[Math.floor(rng() * branch.alternatives.length)] });
    } else if (question.answerType === 'TF') {
      const labels = question.choices.map(({ label }) => label);
      const answer = { ...mapping.answer };
      const flipped = [];
      for (let j = 0; j < branch.wrong; j++) {
        const index = Math.floor(rng() * labels.length);
        const [label] = labels.splice(index, 1);
        flipped.push(label);
        answer[label] = answer[label] === 'Đúng' ? 'Sai' : 'Đúng';
      }
      changedStatements += branch.wrong;
      partialQuestions.push(question.number);
      choices.push({ question, answer });
    } else if (question.answerType === 'SHORT') {
      choices.push({ question, shortAnswer: branch.wrongCandidates[Math.floor(rng() * branch.wrongCandidates.length)] });
    }
  }

  const hasTf = plannable.some(m => m.question.answerType === 'TF');
  const essayNote = scoredEssayMappings.length
    ? `; phần tự luận giả định ${essayFraction === 1 ? 'đủ' : essayFraction === 0 ? 'không' : 'một phần'} điểm (chưa chắc chắn)`
    : '';
  const basis = (allHaveMaxScore ? 'trọng số API và thang Đúng/Sai 4 ý' : 'ước tính chia đều') + essayNote;
  const nonEssayScore = selected / SCORE_UNITS_PER_POINT;
  const estimate = Number((nonEssayScore + essayAssumedUnits / SCORE_UNITS_PER_POINT).toFixed(2));
  const estimatedScoreMin = Number(nonEssayScore.toFixed(2));
  const estimatedScoreMax = Number((nonEssayScore + essayUnits / SCORE_UNITS_PER_POINT).toFixed(2));
  return {
    estimate,
    estimatedScoreMin,
    estimatedScoreMax,
    uncertainScore: Number((estimatedScoreMax - estimatedScoreMin).toFixed(2)),
    scoreConfidence: scoredEssayMappings.length ? 'partial' : 'full',
    adjusted: !candidates.length,
    choices,
    changedStatements,
    blankQuestions,
    forcedBlankQuestions: mappings.filter(isForcedBlank).map(m => m.question.number),
    partialQuestions,
    changedQuestions: choices.map(c => c.question.number),
    difficulty: summary.difficulty,
    basis
  };
}

function planScoreAnswers(questions, answers, snapshot, settings, rng = Math.random, options = {}) {
  const snapshotOptions = { snapshotId: snapshot.id, snapshotSignature: snapshot.signature };
  const verification = math.validateExam(questions, answers, {
    ...snapshotOptions,
    allowBlank: Boolean(options.allowBlank ?? settings.allowBlank) || Boolean(options.forcedBlankQuestions?.length)
  });
  if (!verification.ok) return null;
  const different = (original, alternative) => {
    if (!original || (original.idOption != null && String(original.idOption) === String(alternative.idOption))) return false;
    return math.compare(original.math_content || original.text, alternative.math_content || alternative.text).status === 'different';
  };
  const plan = planWeightedAnswers(verification.mappings, settings, different, rng, options);
  if (!plan) return null;

  const originalByNumber = new Map(verification.mappings.map(mapping => [mapping.question.number, mapping.entry]));
  const substitutions = new Map(plan.choices.map(({ question, choice, answer, shortAnswer, blank }) => {
    const base = {
      cau: question.number,
      id: question.sourceId,
      loai: question.answerType,
      snapshot_id: snapshot.id,
      noi_dung_cau_hoi: question.prompt,
      math_content: { version: 1, question: question.math_content?.question || math.metadata(question.prompt) }
    };
    if (blank) {
      const original = originalByNumber.get(question.number) || {};
      const entry = { ...base, bo_trong: true };
      for (const key of ['blank_reason', 'blank_phase', 'blank_code', 'forced_blank', 'blank_forced']) {
        if (original[key] !== undefined) entry[key] = original[key];
      }
      return [question.number, entry];
    }
    if (answer) return [question.number, { ...base, dap_an: answer }];
    if (shortAnswer !== undefined) return [question.number, { ...base, dap_an: shortAnswer }];
    return [question.number, {
      ...base,
      dap_an: choice.label,
      id_dap_an: choice.idOption,
      noi_dung_dap_an: choice.text,
      math_content: { version: 1, question: question.math_content?.question || math.metadata(question.prompt), answer: choice.math_content },
      ...(choice.images?.length ? { anh_dap_an: choice.images.map(image => image.src) } : {})
    }];
  }));
  const payload = answers.map(answer => substitutions.get(answer.cau) || answer);
  const allowBlank = Boolean(options.allowBlank ?? settings.allowBlank) || Boolean(options.forcedBlankQuestions?.length);
  const checked = math.validateExam(questions, payload, { ...snapshotOptions, allowBlank });
  if (!checked.ok) return null;
  const changedStatements = plan.changedStatements ?? 0;
  return {
    estimate: plan.estimate,
    estimatedScore: plan.estimate,
    estimatedScoreMin: plan.estimatedScoreMin,
    estimatedScoreMax: plan.estimatedScoreMax,
    uncertainScore: plan.uncertainScore,
    scoreConfidence: plan.scoreConfidence,
    adjusted: plan.adjusted,
    changed: substitutions.size,
    changedQuestions: plan.changedQuestions,
    blankQuestions: plan.blankQuestions,
    forcedBlankQuestions: plan.forcedBlankQuestions || [],
    partialQuestions: plan.partialQuestions,
    changedStatements,
    difficulty: plan.difficulty,
    basis: plan.basis,
    payload
  };
}

module.exports = {
  DEFAULT_TIME_JITTER, DEFAULT_SCORE_JITTER, TARGET_FLAGS, CONFIRMATION_BUFFER_MS, parseTargetNumber, resolveTargets, targetArgs,
  assignmentTiming, readAssignmentList, readExamDuration, readRemainingSeconds, planSubmissionTime, waitToSubmit, planScoreAnswers,
  parseNumericValue, numericValuesEqual, shortWrongCandidates
};
