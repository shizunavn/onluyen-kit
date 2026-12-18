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
  return {
    deadlineAt: deadline?.at ?? null,
    source: deadline?.source ?? null,
    durationSeconds,
    startedAt,
    selectedAt,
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
    const target = deadline === null ? plan.selectedAt : Math.min(plan.selectedAt, deadline - CONFIRMATION_BUFFER_MS);
    if (currentTime >= target) return true;
    await sleep(Math.min(1000, target - currentTime));
  }
  return false;
}

function scoreOptions(mappings, settings, different, rng = Math.random) {
  if (!mappings.length || mappings.some(({ question }) => question.answerType !== 'MCQ')) return null;
  const eligible = mappings.flatMap(({ question, choice }) => {
    const alternatives = question.choices.filter(option => option !== choice
      && option.label !== choice?.label && different(choice, option));
    return alternatives.length ? [{ question, alternatives }] : [];
  });
  const min = Math.max(0, settings.target - settings.jitter);
  const max = Math.min(10, settings.target + settings.jitter);
  const possible = Array.from({ length: eligible.length + 1 }, (_, wrong) => ({
    wrong, score: 10 * (mappings.length - wrong) / mappings.length
  }));
  if (max < possible.at(-1).score - 1e-9) return null;
  const inside = possible.filter(item => item.score >= min - 1e-9 && item.score <= max + 1e-9);
  const nearest = possible.reduce((best, item) => Math.abs(item.score - settings.target) < Math.abs(best.score - settings.target) - 1e-9 ? item : best);
  const selected = inside.length ? inside[Math.floor(rng() * inside.length)] : nearest;
  for (let i = 0; i < selected.wrong; i++) {
    const index = i + Math.floor(rng() * (eligible.length - i));
    [eligible[i], eligible[index]] = [eligible[index], eligible[i]];
  }
  return {
    estimate: Number(selected.score.toFixed(2)),
    adjusted: !inside.length,
    choices: eligible.slice(0, selected.wrong).map(({ question, alternatives }) => ({
      question,
      choice: alternatives[Math.floor(rng() * alternatives.length)]
    }))
  };
}

function weightedScoreOptions(mappings, settings, different, rng) {
  if (!mappings.length || mappings.some(({ question }) =>
    !Number.isFinite(question.maxScore) || question.maxScore < 0
    || !['MCQ', 'TF'].includes(question.answerType)
    || (question.answerType === 'TF' && question.choices.length !== 4)
  )) return null;
  const maxScore = mappings.reduce((sum, { question }) => sum + question.maxScore, 0);
  if (!Number.isFinite(maxScore) || maxScore <= 0) return null;

  const totalUnits = 10 * SCORE_UNITS_PER_POINT;
  const reachable = [Uint8Array.of(1)];
  let cumulativeWeight = 0;
  let cumulativeUnits = 0;
  const questions = mappings.map(mapping => {
    cumulativeWeight += mapping.question.maxScore;
    const nextUnits = Math.round(totalUnits * cumulativeWeight / maxScore);
    const fullCredit = nextUnits - cumulativeUnits;
    cumulativeUnits = nextUnits;

    const { question, choice } = mapping;
    const alternatives = question.answerType === 'MCQ'
      ? question.choices.filter(option => option !== choice && option.label !== choice?.label && different(choice, option))
      : [];
    const full = { units: fullCredit, wrong: 0 };
    const choices = fullCredit === 0 ? [full] : question.answerType === 'TF'
      ? TRUE_FALSE_CREDIT.map((fraction, correct) => ({ units: Math.round(fullCredit * fraction), wrong: 4 - correct }))
      : [full, ...(alternatives.length ? [{ units: 0, wrong: 1 }] : [])];
    const previous = reachable.at(-1);
    const next = new Uint8Array(nextUnits + 1);
    for (let units = 0; units < previous.length; units++) {
      if (!previous[units]) continue;
      for (const choice of choices) next[units + choice.units] = 1;
    }
    reachable.push(next);
    return { mapping, choices, alternatives };
  });

  const lower = Math.max(0, settings.target - settings.jitter) * SCORE_UNITS_PER_POINT;
  const upper = Math.min(10, settings.target + settings.jitter) * SCORE_UNITS_PER_POINT;
  const target = settings.target * SCORE_UNITS_PER_POINT;
  const candidates = [];
  let nearest = null;
  let minimum = totalUnits;
  const totals = reachable.at(-1);
  for (let units = totalUnits; units >= 0; units--) {
    if (!totals[units]) continue;
    minimum = units;
    if (units >= lower - 1e-9 && units <= upper + 1e-9) candidates.push(units);
    if (nearest === null || Math.abs(units - target) < Math.abs(nearest - target) - 1e-9) nearest = units;
  }
  if (upper < minimum - 1e-9) return null;

  const selected = candidates.length ? candidates[Math.floor(rng() * candidates.length)] : nearest;
  let remaining = selected;
  const choices = [];
  let changedStatements = 0;
  for (let i = questions.length - 1; i >= 0; i--) {
    const { mapping, choices: contributions, alternatives } = questions[i];
    const feasible = contributions.filter(({ units }) => reachable[i][remaining - units]);
    const { units, wrong } = feasible[Math.floor(rng() * feasible.length)];
    remaining -= units;
    if (!wrong) continue;
    if (mapping.question.answerType === 'MCQ') {
      choices.push({ question: mapping.question, choice: alternatives[Math.floor(rng() * alternatives.length)] });
      continue;
    }
    const labels = mapping.question.choices.map(({ label }) => label);
    const answer = { ...mapping.answer };
    for (let j = 0; j < wrong; j++) {
      const index = Math.floor(rng() * labels.length);
      const [label] = labels.splice(index, 1);
      answer[label] = answer[label] === 'Đúng' ? 'Sai' : 'Đúng';
    }
    changedStatements += wrong;
    choices.push({ question: mapping.question, answer });
  }
  return {
    estimate: Number((selected / SCORE_UNITS_PER_POINT).toFixed(2)),
    adjusted: !candidates.length,
    choices,
    changedStatements,
    basis: 'trọng số API và thang Đúng/Sai 4 ý'
  };
}

function planScoreAnswers(questions, answers, snapshot, settings, rng = Math.random) {
  const snapshotOptions = { snapshotId: snapshot.id, snapshotSignature: snapshot.signature };
  const verification = math.validateExam(questions, answers, snapshotOptions);
  if (!verification.ok) return null;
  const different = (original, alternative) => {
    if (!original || (original.idOption != null && String(original.idOption) === String(alternative.idOption))) return false;
    return math.compare(original.math_content || original.text, alternative.math_content || alternative.text).status === 'different';
  };
  const plan = questions.some(question => question.answerType === 'TF')
    ? weightedScoreOptions(verification.mappings, settings, different, rng)
    : scoreOptions(verification.mappings, settings, different, rng);
  if (!plan) return null;

  const substitutions = new Map(plan.choices.map(({ question, choice, answer }) => {
    const base = {
      cau: question.number,
      id: question.sourceId,
      loai: question.answerType,
      snapshot_id: snapshot.id,
      noi_dung_cau_hoi: question.prompt
    };
    if (answer) return [question.number, { ...base, dap_an: answer }];
    return [question.number, {
      ...base,
      dap_an: choice.label,
      id_dap_an: choice.idOption,
      noi_dung_dap_an: choice.text,
      math_content: { version: 1, question: question.math_content?.question, answer: choice.math_content },
      ...(choice.images?.length ? { anh_dap_an: choice.images.map(image => image.src) } : {})
    }];
  }));
  const payload = answers.map(answer => substitutions.get(answer.cau) || answer);
  const checked = math.validateExam(questions, payload, snapshotOptions);
  if (!checked.ok) {
    throw Object.assign(new Error('Lựa chọn cho điểm mục tiêu không vượt qua kiểm tra Strict.'), { report: math.matchReport(checked) });
  }
  return {
    estimate: plan.estimate, adjusted: plan.adjusted, changed: substitutions.size,
    changedStatements: plan.changedStatements ?? 0, basis: plan.basis ?? 'ước tính chia đều', payload
  };
}

module.exports = {
  DEFAULT_TIME_JITTER, DEFAULT_SCORE_JITTER, TARGET_FLAGS, parseTargetNumber, resolveTargets, targetArgs,
  assignmentTiming, readAssignmentList, readExamDuration, readRemainingSeconds, planSubmissionTime, waitToSubmit, planScoreAnswers
};
