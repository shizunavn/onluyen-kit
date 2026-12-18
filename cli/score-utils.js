'use strict';

const crypto = require('node:crypto');

const LOG_NAME_RE = /^bulk-[\dTZ.\-]+\.json$/;

function testIdFromValue(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (/^[0-9a-f]{24}$/i.test(raw)) return raw.toLowerCase();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_error) {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'app.onluyen.vn') return null;
  const match = parsed.pathname.match(/\/(?:tests?|practices)\/(?:(?:practice|step|docx|history|result)\/)?([0-9a-f]{24})(?=$|[/])/i);
  return match ? match[1].toLowerCase() : null;
}

function rowScore(row) {
  if (!row || row.score == null || row.score === '') return null;
  const value = Number(row.score);
  return Number.isFinite(value) ? value : null;
}

function isPendingScoreRow(row) {
  if (!row || typeof row !== 'object') return false;
  if (row.ok === false || row.inaccessible === true) return false;
  if (rowScore(row) !== null) return false;
  const submitted = row.submitted === true;
  const pendingFlag = row.gradingPending === true;
  const cached = row.reason === 'account-cache';
  if (!submitted && !pendingFlag && !cached) return false;
  if (!testIdFromValue(row.testId || row.url)) return false;
  const alias = row.accountAlias || row.account || row.label || row.alias;
  return !!String(alias == null ? '' : alias).trim();
}

function summarizeScores(rows) {
  let scored = 0;
  let total = 0;
  let pendingScores = 0;
  let gradingPending = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.gradingPending === true) gradingPending += 1;
    const score = rowScore(row);
    if (score !== null) {
      scored += 1;
      total += score;
    }
    if (isPendingScoreRow(row)) pendingScores += 1;
  }
  return {
    scored,
    averageScore: scored ? Math.round((total / scored) * 100) / 100 : null,
    pendingScores,
    gradingPending
  };
}

function accountCacheKey(username) {
  return crypto.createHash('sha256').update(String(username || '').trim().toLocaleLowerCase('vi')).digest('hex');
}

module.exports = {
  LOG_NAME_RE,
  accountCacheKey,
  isPendingScoreRow,
  testIdFromValue,
  summarizeScores
};
