'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const math = require('../math-content');

const SCHEMA_VERSION = 2;
const RUBRIC_VERSION = 1;
const SCALE_MAX = 4;
const LABELS = ['Rất dễ', 'Dễ', 'Trung bình', 'Khó', 'Rất khó'];
const NEUTRAL_SCORE = 2;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex');
}

function clampScore(score) {
  return Math.min(SCALE_MAX, Math.max(0, score));
}

function labelFor(score) {
  if (!Number.isFinite(score)) return null;
  return LABELS[Math.min(SCALE_MAX, Math.max(0, Math.round(clampScore(score))))];
}

// Accepts a bare number or an object carrying one of the known fields. Values
// outside the 0..4 rubric are only accepted when the caller declares the
// source scale via `scaleMax`, then they are rescaled onto 0..4.
function normalizeDifficultyScore(value, scaleMax = null) {
  let raw = value;
  let declaredScale = scaleMax;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (declaredScale == null) declaredScale = raw.scaleMax ?? raw.thang ?? raw.scale ?? null;
    raw = raw.score ?? raw.do_kho ?? raw.doKho ?? raw.difficulty ?? raw.muc_do ?? raw.level;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().replace(',', '.');
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
    raw = Number(trimmed);
  }
  if (!Number.isFinite(raw)) return null;
  if (raw >= 0 && raw <= SCALE_MAX && declaredScale == null) return raw;
  const max = Number(declaredScale);
  if (Number.isFinite(max) && max > 0 && raw >= 0 && raw <= max) return clampScore(raw * SCALE_MAX / max);
  return null;
}

function difficultyWeight(score) {
  if (!Number.isFinite(score)) return 1 + 0.5 * NEUTRAL_SCORE;
  return 1 + 0.5 * clampScore(score);
}

function questionFingerprint(question) {
  if (!question) return null;
  // Onluyen shuffles question and choice order per account, so only canonical
  // content belongs in the fingerprint. Options are compared as a sorted set.
  const sourceKey = value => {
    try {
      return math.sourceFingerprint(value ?? '');
    } catch (_error) {
      return null;
    }
  };
  const imageHashes = values => [...new Set((values || []).map(image => sha256(image?.src || '')))].sort();
  const choices = (question.choices || [])
    .map(choice => JSON.stringify([
      sourceKey(choice?.math_content || choice?.text || ''),
      imageHashes(choice?.images)
    ]))
    .sort();
  return sha256(JSON.stringify([
    question.sourceId != null ? String(question.sourceId) : null,
    question.answerType || null,
    sourceKey(question.math_content?.question || question.prompt || ''),
    imageHashes(question.images),
    choices
  ]));
}

function entryKey(question) {
  if (!question) return null;
  return question.sourceId ? `id:${String(question.sourceId)}` : `n:${question.number}`;
}

function normalizeDifficultyEntry(raw, question, meta = {}) {
  if (!question || !raw || typeof raw !== 'object') return null;
  const score = normalizeDifficultyScore(raw, meta.scaleMax);
  if (score === null) return null;
  const confidence = Number(raw.confidence ?? raw.do_tin_cay);
  return {
    number: question.number,
    id: question.sourceId || null,
    score,
    label: labelFor(score),
    source: String(raw.source || meta.source || 'unknown'),
    ...(Number.isFinite(confidence) ? { confidence: Math.min(1, Math.max(0, confidence)) } : {}),
    ...(raw.reason || raw.ly_do ? { reason: String(raw.reason ?? raw.ly_do) } : {}),
    ...(meta.model || raw.model ? { model: String(meta.model || raw.model) } : {}),
    ...(meta.resolution || raw.resolution ? { resolution: String(meta.resolution || raw.resolution) } : {}),
    imageComplete: raw.imageComplete !== undefined ? !!raw.imageComplete : !!meta.imageComplete,
    fingerprint: questionFingerprint(question),
    schemaVersion: SCHEMA_VERSION,
    rubricVersion: RUBRIC_VERSION,
    updatedAt: meta.updatedAt || raw.updatedAt || new Date().toISOString()
  };
}

// Pull difficulty fields out of answer entries ({cau,id,do_kho,...}) and match
// them against the live questions by score id (falling back to number). Only
// entries that match a real question produce a difficulty; conflicts between
// duplicate entries become warnings, never silent guesses.
function extractDifficultiesFromAnswers(entries, questions, meta = {}) {
  const byId = new Map();
  const byNumber = new Map();
  for (const question of questions || []) {
    if (question.sourceId) byId.set(String(question.sourceId), question);
    byNumber.set(Number(question.number), question);
  }
  const found = new Map();
  const warnings = [];
  for (const entry of entries || []) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry.do_kho ?? entry.doKho ?? entry.difficulty ?? entry.do_kho_obj;
    if (raw === undefined || raw === null) continue;
    const id = entry.id ?? entry.question_id ?? entry.sourceId;
    const question = (id != null && String(id).trim() ? byId.get(String(id)) : null)
      || byNumber.get(Number(entry.cau ?? entry.number));
    if (!question) {
      warnings.push(`Bỏ độ khó không khớp câu nào (cau=${entry.cau ?? '?'}, id=${id ?? '?'}).`);
      continue;
    }
    if (question.answerType === 'ESSAY') continue;
    const normalized = normalizeDifficultyEntry(
      raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw, source: raw.source || meta.source || 'external-ai' } : { score: raw, source: meta.source || 'external-ai' },
      question,
      meta
    );
    if (!normalized) {
      warnings.push(`Câu ${question.number}: giá trị độ khó không hợp lệ, đã bỏ qua.`);
      continue;
    }
    const key = entryKey(question);
    const previous = found.get(key);
    if (previous && Math.abs(previous.score - normalized.score) > 0.01) {
      warnings.push(`Câu ${question.number}: độ khó xung đột (${previous.score} và ${normalized.score}), giữ giá trị đầu tiên.`);
      continue;
    }
    if (!previous) found.set(key, normalized);
  }
  return { difficulties: [...found.values()], warnings };
}

function emptyCache(testId) {
  return { schemaVersion: SCHEMA_VERSION, rubricVersion: RUBRIC_VERSION, testId: testId || null, updatedAt: new Date().toISOString(), entries: {} };
}

function readDifficultyCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.entries || typeof parsed.entries !== 'object') return null;
    return parsed;
  } catch (_error) {
    return null;
  }
}

function difficultyCacheFile(testId, root) {
  return path.join(root || path.resolve(__dirname, '..'), 'cache', 'difficulty', `${testId || 'exam'}.json`);
}

function writeDifficultyCache(file, cache) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// A cached entry is only usable when schema/rubric match and the question
// fingerprint (content + image hashes) is unchanged. The returned entry uses
// the current question's number/id so shuffled exams map difficulty correctly.
// Legacy schema 1 fingerprinted per-account order/labels; only id-bound entries
// are migrated (never positional `n:` keys) and get a fresh fingerprint.
function validCachedDifficulties(cache, questions) {
  const valid = new Map();
  if (!cache || cache.rubricVersion !== RUBRIC_VERSION) return valid;
  const schema = cache.schemaVersion;
  if (schema !== SCHEMA_VERSION && schema !== 1) return valid;
  for (const question of questions || []) {
    if (question.answerType === 'ESSAY') continue;
    const key = entryKey(question);
    const entry = cache.entries?.[key];
    if (!entry || !Number.isFinite(entry.score) || entry.score < 0 || entry.score > SCALE_MAX) continue;
    const liveFingerprint = questionFingerprint(question);
    if (schema === SCHEMA_VERSION) {
      if (entry.fingerprint !== liveFingerprint) continue;
    } else if (!question.sourceId || String(entry.id || '') !== String(question.sourceId)) {
      continue;
    }
    valid.set(key, {
      ...entry,
      number: question.number,
      id: question.sourceId || entry.id || null,
      fingerprint: liveFingerprint
    });
  }
  return valid;
}

function mergeDifficultyEntries(cache, entries) {
  const next = cache && cache.schemaVersion === SCHEMA_VERSION && cache.rubricVersion === RUBRIC_VERSION
    ? { ...cache, entries: { ...cache.entries } }
    : emptyCache(cache?.testId || null);
  for (const entry of entries || []) {
    const key = entry.id ? `id:${String(entry.id)}` : `n:${entry.number}`;
    const previous = next.entries[key];
    // A result computed without required images must not overwrite a complete one.
    if (previous?.imageComplete && entry.imageComplete === false) continue;
    next.entries[key] = entry;
  }
  next.updatedAt = new Date().toISOString();
  return next;
}

function summarizeDifficulties(questions, difficultyByNumber) {
  const eligible = (questions || []).filter(q => q.answerType !== 'ESSAY');
  const scores = new Map();
  const sources = new Set();
  for (const question of eligible) {
    const entry = difficultyByNumber?.get(question.number) || difficultyByNumber?.[question.number];
    const score = typeof entry === 'number' ? entry : entry?.score;
    if (Number.isFinite(score)) {
      scores.set(question.number, clampScore(score));
      if (entry?.source) sources.add(entry.source);
    }
  }
  const known = [...scores.values()];
  const fallback = known.length ? known.reduce((a, b) => a + b, 0) / known.length : NEUTRAL_SCORE;
  const weights = new Map();
  for (const question of eligible) weights.set(question.number, difficultyWeight(scores.get(question.number) ?? fallback));
  const coverage = eligible.length ? scores.size / eligible.length : 1;
  const missing = eligible.filter(q => !scores.has(q.number)).map(q => q.number);
  const reasons = [];
  if (missing.length && scores.size) reasons.push(`Thiếu độ khó ở ${missing.length}/${eligible.length} câu, dùng trung bình các câu đã biết.`);
  if (missing.length && !scores.size) reasons.push('Chưa có độ khó cho câu nào, dùng trọng số bằng nhau.');
  return {
    difficulty: {
      source: sources.size === 1 ? [...sources][0] : sources.size ? 'mixed' : 'none',
      coverage: Number(coverage.toFixed(2)),
      degraded: coverage < 1,
      reasons
    },
    scores,
    weights,
    missing
  };
}

module.exports = {
  SCHEMA_VERSION,
  RUBRIC_VERSION,
  SCALE_MAX,
  LABELS,
  NEUTRAL_SCORE,
  normalizeDifficultyScore,
  difficultyWeight,
  labelFor,
  questionFingerprint,
  entryKey,
  normalizeDifficultyEntry,
  extractDifficultiesFromAnswers,
  emptyCache,
  readDifficultyCache,
  difficultyCacheFile,
  writeDifficultyCache,
  validCachedDifficulties,
  mergeDifficultyEntries,
  summarizeDifficulties
};
