'use strict';

const { resolveTargets } = require('../submission-targets');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const accountVault = require('../account-vault');
const scoreUtils = require('../score-utils');
const { redact } = require('./redact');

const LOG_NAME_RE = /^bulk-[\dTZ.\-]+\.json$/;
const MODES = ['api', 'prompt', 'ask'];
const LINKS_FILE = 'bulk-tests.txt';

const DEFAULT_CONFIG = Object.freeze({
  headless: false,
  concurrency: 2,
  prescan: true,
  prescanConcurrency: 3,
  mode: 'ask',
  apiTimeoutSec: 90
});

const LIMITS = Object.freeze({
  concurrency: { min: 1, max: 8 },
  prescanConcurrency: { min: 1, max: 8 },
  apiTimeoutSec: { min: 5, max: 600 },
  mode: MODES.slice()
});

function userError(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = 'BAD_REQUEST';
  error.expose = true;
  return error;
}

function readTextFile(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (_error) {
    return '';
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_error) {
    return null;
  }
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function toFiniteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function countFiles(dir, pattern) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_error) {
    return 0;
  }
  return entries.filter(entry => entry.isFile() && pattern.test(entry.name)).length;
}

function testIdFromUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value == null ? '' : value).trim());
  } catch (_error) {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'app.onluyen.vn') return null;
  const match = parsed.pathname.match(/\/(?:tests?|practices)\/(?:(?:practice|step|docx|history|result)\/)?([0-9a-f]{24})(?=$|[/])/i);
  return match ? match[1].toLowerCase() : null;
}

function isValidLink(value) {
  return !!testIdFromUrl(value);
}

function parseLinksText(text) {
  const entries = [];
  const invalid = [];
  String(text == null ? '' : text).split(/\r?\n/).forEach(rawLine => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return;
    const testId = testIdFromUrl(line);
    if (!testId) {
      invalid.push({ line, reason: 'Link không hợp lệ hoặc không thuộc app.onluyen.vn.' });
      return;
    }
    entries.push({ url: line, testId });
  });
  return { entries, invalid };
}

const MODEL_SLOTS = ['primary', 'fallback1', 'fallback2', 'smart', 'pro'];
const MODEL_NAME_RE = /^gemini-[a-z0-9._-]+$/i;

function extractKeysFromConfigObj(raw) {
  if (!isPlainObject(raw)) return [];
  const values = [];
  if (Array.isArray(raw.geminiApiKeys)) values.push(...raw.geminiApiKeys);
  if (Array.isArray(raw.paidApiKeys)) values.push(...raw.paidApiKeys);
  values.push(raw.geminiApiKey, raw.paidApiKey);
  return [...new Set(values.map(value => String(value == null ? '' : value).trim()).filter(Boolean))];
}

function extractModelsFromConfigObj(raw) {
  const modelConfig = isPlainObject(raw) && isPlainObject(raw.models) ? raw.models : {};
  const result = {};
  for (const slot of MODEL_SLOTS) {
    result[slot] = typeof modelConfig[slot] === 'string' ? modelConfig[slot].trim() : '';
  }
  return result;
}

function maskApiKey(key) {
  const value = String(key == null ? '' : key).trim();
  if (!value) return '••••';
  if (value.length > 10) return `${value.slice(0, 4)}••••${value.slice(-4)}`;
  return '••••';
}

function readGeminiConfigPaths(root) {
  if (!root) return [];
  const pointer = path.join(root, 'gemini-config.path');
  const raw = readTextFile(pointer);
  if (!raw) return [];
  const seen = new Set();
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const candidate = line.trim();
    if (!candidate || candidate.startsWith('#') || seen.has(candidate)) continue;
    seen.add(candidate);
    entries.push(candidate);
  }
  return entries;
}

function inspectExternalGeminiConfigs(root, pathsList) {
  const statuses = [];
  const keys = [];
  const models = [];
  for (const candidate of pathsList) {
    const resolved = path.isAbsolute(candidate) ? candidate : path.resolve(root, candidate);
    const exists = fs.existsSync(resolved);
    let keyCount = 0;
    if (exists) {
      const parsed = readJson(resolved);
      if (isPlainObject(parsed)) {
        const extractedKeys = extractKeysFromConfigObj(parsed);
        keyCount = extractedKeys.length;
        keys.push(...extractedKeys);
        const extractedModels = extractModelsFromConfigObj(parsed);
        for (const slot of MODEL_SLOTS) {
          if (extractedModels[slot] && MODEL_NAME_RE.test(extractedModels[slot])) {
            models.push(extractedModels[slot]);
          }
        }
      }
    }
    statuses.push({ path: candidate, exists, keyCount });
  }
  return {
    statuses,
    keys: [...new Set(keys)],
    models: [...new Set(models)]
  };
}

function countGeminiKeys(raw, root = null) {
  const keys = new Set(extractKeysFromConfigObj(raw));
  if (root) {
    const external = inspectExternalGeminiConfigs(root, readGeminiConfigPaths(root));
    for (const key of external.keys) keys.add(key);
  }
  return keys.size;
}

function normalizeConfig(raw, root = null) {
  const config = {};
  config.submissionTargets = resolveTargets(raw.submissionTargets);
  config.headless = typeof raw.headless === 'boolean' ? raw.headless : DEFAULT_CONFIG.headless;

  const concurrency = toFiniteNumber(raw.concurrency);
  config.concurrency = concurrency === null
    ? DEFAULT_CONFIG.concurrency
    : clampNumber(concurrency, LIMITS.concurrency.min, LIMITS.concurrency.max);

  config.prescan = typeof raw.prescan === 'boolean' ? raw.prescan : DEFAULT_CONFIG.prescan;

  const prescanConcurrency = toFiniteNumber(raw.prescanConcurrency);
  config.prescanConcurrency = prescanConcurrency === null
    ? DEFAULT_CONFIG.prescanConcurrency
    : clampNumber(prescanConcurrency, LIMITS.prescanConcurrency.min, LIMITS.prescanConcurrency.max);

  const mode = String(raw.mode == null ? '' : raw.mode).trim().toLowerCase();
  config.mode = MODES.includes(mode) ? mode : DEFAULT_CONFIG.mode;

  const apiTimeoutSec = toFiniteNumber(raw.apiTimeoutSec);
  config.apiTimeoutSec = apiTimeoutSec === null
    ? DEFAULT_CONFIG.apiTimeoutSec
    : clampNumber(apiTimeoutSec, LIMITS.apiTimeoutSec.min, LIMITS.apiTimeoutSec.max);

  config.geminiKeyCount = countGeminiKeys(raw, root);
  return config;
}

function readRawConfig(root) {
  const raw = readJson(path.join(root, 'config.json'));
  return isPlainObject(raw) ? raw : {};
}

function writeJsonAtomic(file, payload) {
  const tmpFile = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpFile, file);
  } finally {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch (_error) {
      // ignore cleanup failure
    }
  }
}

function readConfig(root) {
  return normalizeConfig(readRawConfig(root), root);
}

function readGeminiSettings(root) {
  const raw = readRawConfig(root);
  const localArray = Array.isArray(raw.geminiApiKeys)
    ? raw.geminiApiKeys.map(value => String(value == null ? '' : value).trim()).filter(Boolean)
    : [];
  const allLocal = extractKeysFromConfigObj(raw);
  const maskedLocalKeys = localArray.map((key, index) => ({ index, masked: maskApiKey(key) }));
  const models = extractModelsFromConfigObj(raw);

  const configPaths = readGeminiConfigPaths(root);
  const external = inspectExternalGeminiConfigs(root, configPaths);

  const envKeys = String(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '')
    .split(/[;,\r\n]+/).map(value => value.trim()).filter(Boolean);

  const allUnique = new Set([...allLocal, ...external.keys, ...envKeys]);
  const localEffectiveModels = MODEL_SLOTS
    .map(slot => models[slot])
    .filter(value => value && MODEL_NAME_RE.test(value));
  const effectiveModels = [...new Set([...external.models, ...localEffectiveModels])];

  return {
    localKeyCount: allLocal.length,
    maskedLocalKeys,
    hasLegacyLocalKeys: allLocal.length > localArray.length,
    externalKeyCount: external.keys.length,
    envKeyCount: new Set(envKeys).size,
    totalKeyCount: allUnique.size,
    models,
    effectiveModels,
    configPaths,
    configPathStatus: external.statuses
  };
}

function writeGeminiSettings(root, incoming) {
  if (!isPlainObject(incoming)) throw userError('Dữ liệu cài đặt Gemini phải là một object.');
  const raw = readRawConfig(root);
  const next = { ...raw };
  let configChanged = false;

  const currentKeys = Array.isArray(next.geminiApiKeys)
    ? next.geminiApiKeys.map(value => String(value == null ? '' : value).trim()).filter(Boolean)
    : [];

  if (incoming.clearLocalKeys === true) {
    next.geminiApiKeys = [];
    delete next.geminiApiKey;
    delete next.paidApiKey;
    delete next.paidApiKeys;
    configChanged = true;
  } else {
    let workingKeys = currentKeys.slice();
    if (Object.prototype.hasOwnProperty.call(incoming, 'removeKeyIndex')) {
      if (!Number.isInteger(incoming.removeKeyIndex) || incoming.removeKeyIndex < 0 || incoming.removeKeyIndex >= workingKeys.length) {
        throw userError('removeKeyIndex không hợp lệ.');
      }
      workingKeys.splice(incoming.removeKeyIndex, 1);
      next.geminiApiKeys = workingKeys;
      configChanged = true;
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'addKeys')) {
      if (!Array.isArray(incoming.addKeys)) throw userError('addKeys phải là một mảng chuỗi.');
      const seen = new Set(workingKeys);
      for (const item of incoming.addKeys) {
        if (typeof item !== 'string') throw userError('Khoá API phải là chuỗi.');
        for (const piece of item.split(/[\s,;]+/)) {
          const clean = piece.trim();
          if (clean && !seen.has(clean)) {
            seen.add(clean);
            workingKeys.push(clean);
          }
        }
      }
      next.geminiApiKeys = workingKeys;
      configChanged = true;
    }
  }

  if (Object.prototype.hasOwnProperty.call(incoming, 'models')) {
    if (!isPlainObject(incoming.models)) throw userError('models phải là một object.');
    const cleanedModels = {};
    for (const key of Object.keys(incoming.models)) {
      if (!MODEL_SLOTS.includes(key)) throw userError(`Trường model không hợp lệ: ${key}.`);
    }
    for (const slot of MODEL_SLOTS) {
      const value = Object.prototype.hasOwnProperty.call(incoming.models, slot)
        ? String(incoming.models[slot] == null ? '' : incoming.models[slot]).trim()
        : (isPlainObject(raw.models) && typeof raw.models[slot] === 'string' ? raw.models[slot].trim() : '');
      if (value) {
        if (!MODEL_NAME_RE.test(value)) {
          throw userError(`Tên model "${value}" không hợp lệ (phải bắt đầu bằng gemini-).`);
        }
        cleanedModels[slot] = value;
      }
    }
    if (Object.keys(cleanedModels).length) next.models = cleanedModels;
    else delete next.models;
    configChanged = true;
  }

  if (configChanged) {
    writeJsonAtomic(path.join(root, 'config.json'), next);
  }

  if (Object.prototype.hasOwnProperty.call(incoming, 'configPaths')) {
    if (!Array.isArray(incoming.configPaths)) throw userError('configPaths phải là một mảng chuỗi.');
    const seen = new Set();
    const cleanedPaths = [];
    for (const item of incoming.configPaths) {
      if (typeof item !== 'string' || item.includes('\0')) {
        throw userError('Đường dẫn file config ngoài không hợp lệ.');
      }
      const trimmed = item.trim();
      if (!trimmed || trimmed.startsWith('#') || seen.has(trimmed)) continue;
      seen.add(trimmed);
      cleanedPaths.push(trimmed);
    }
    const pointer = path.join(root, 'gemini-config.path');
    if (cleanedPaths.length) {
      fs.writeFileSync(pointer, `${cleanedPaths.join('\n')}\n`, 'utf8');
    } else if (fs.existsSync(pointer)) {
      fs.writeFileSync(pointer, '', 'utf8');
    }
  }

  return readGeminiSettings(root);
}

function writeConfig(root, incoming) {
  if (!isPlainObject(incoming)) throw userError('Thiếu đối tượng config.');
  const raw = readRawConfig(root);
  const next = { ...raw };
  const warnings = [];
  if (Object.hasOwn(incoming, 'submissionTargets')) {
    next.submissionTargets = resolveTargets(incoming.submissionTargets, raw.submissionTargets);
  }

  if (Object.prototype.hasOwnProperty.call(incoming, 'headless')) {
    if (typeof incoming.headless !== 'boolean') throw userError('headless phải là true hoặc false.');
    next.headless = incoming.headless;
  }
  if (Object.prototype.hasOwnProperty.call(incoming, 'prescan')) {
    if (typeof incoming.prescan !== 'boolean') throw userError('prescan phải là true hoặc false.');
    next.prescan = incoming.prescan;
  }

  for (const key of ['concurrency', 'prescanConcurrency', 'apiTimeoutSec']) {
    if (!Object.prototype.hasOwnProperty.call(incoming, key)) continue;
    const value = toFiniteNumber(incoming[key]);
    if (value === null) throw userError(`${key} phải là một số.`);
    const limits = LIMITS[key];
    const clamped = clampNumber(value, limits.min, limits.max);
    if (clamped !== value) warnings.push(`${key} đã được giới hạn trong khoảng ${limits.min}..${limits.max}.`);
    next[key] = clamped;
  }

  if (Object.prototype.hasOwnProperty.call(incoming, 'mode')) {
    const mode = String(incoming.mode == null ? '' : incoming.mode).trim().toLowerCase();
    if (!MODES.includes(mode)) {
      warnings.push(`mode không hợp lệ, giữ giá trị "${normalizeConfig(raw).mode}".`);
    } else {
      next.mode = mode;
    }
  }

  const normalized = normalizeConfig(next, root);
  for (const key of ['headless', 'concurrency', 'prescan', 'prescanConcurrency', 'mode', 'apiTimeoutSec']) {
    next[key] = normalized[key];
  }

  writeJsonAtomic(path.join(root, 'config.json'), next);

  return { config: normalizeConfig(next, root), warnings };
}

function readLinks(root) {
  const text = readTextFile(path.join(root, LINKS_FILE));
  const parsed = parseLinksText(text);
  const seen = new Set();
  const lines = [];
  for (const entry of parsed.entries) {
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);
    lines.push(entry.url);
  }
  return { file: LINKS_FILE, text, lines, count: lines.length };
}

function writeLinks(root, text) {
  if (typeof text !== 'string') throw userError('Thiếu nội dung links.');
  const before = new Set(readLinks(root).lines);
  const seen = new Set();
  const kept = [];
  const invalid = [];
  let added = 0;
  let duplicates = 0;

  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      kept.push('');
      continue;
    }
    if (line.startsWith('#')) {
      kept.push(line);
      continue;
    }
    if (!testIdFromUrl(line)) {
      invalid.push({ line, reason: 'Link không hợp lệ hoặc không thuộc app.onluyen.vn.' });
      continue;
    }
    if (seen.has(line)) {
      duplicates++;
      continue;
    }
    seen.add(line);
    if (!before.has(line)) added++;
    kept.push(line);
  }

  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  const content = kept.length ? `${kept.join('\n')}\n` : '';
  fs.writeFileSync(path.join(root, LINKS_FILE), content, 'utf8');

  const removed = [...before].filter(url => !seen.has(url)).length;
  return {
    file: LINKS_FILE,
    count: seen.size,
    added,
    removed,
    duplicates,
    invalid
  };
}

function vaultOptions(root) {
  return { vaultFile: path.join(root, 'vault', 'accounts.enc.json') };
}

function readVaultInfo(root) {
  const vaultFile = path.join(root, 'vault', 'accounts.enc.json');
  if (!fs.existsSync(vaultFile)) {
    return { exists: false, keyProtection: null, accountCount: 0, enabledCount: 0 };
  }
  try {
    const state = accountVault.loadVault(vaultOptions(root));
    const accounts = state.data.accounts;
    return {
      exists: true,
      keyProtection: state.keyInfo && state.keyInfo.keyProtection ? state.keyInfo.keyProtection : null,
      accountCount: accounts.length,
      enabledCount: accounts.filter(account => account.enabled !== false).length
    };
  } catch (_error) {
    return { exists: true, keyProtection: null, accountCount: 0, enabledCount: 0 };
  }
}

function readAccounts(root) {
  const vaultFile = path.join(root, 'vault', 'accounts.enc.json');
  if (!fs.existsSync(vaultFile)) return [];
  try {
    return accountVault.listAccounts(vaultOptions(root));
  } catch (_error) {
    const error = new Error('Không đọc được kho tài khoản trên máy này.');
    error.status = 500;
    error.code = 'INTERNAL';
    error.expose = true;
    throw error;
  }
}

function mutationError(error) {
  const message = error && error.message ? error.message : 'Không cập nhật được kho tài khoản.';
  return userError(message);
}

function addAccount(root, entry) {
  if (!isPlainObject(entry)) throw userError('Thiếu thông tin tài khoản.');
  const username = String(entry.username == null ? '' : entry.username).trim();
  const password = String(entry.password == null ? '' : entry.password);
  if (!username || !password) throw userError('Tài khoản phải có đủ username và password.');
  try {
    const result = accountVault.upsertAccount({
      username,
      password,
      label: entry.alias,
      note: entry.note
    }, vaultOptions(root));
    return { account: result.result.account, action: result.result.action };
  } catch (error) {
    throw mutationError(error);
  }
}

function importAccounts(root, text) {
  if (typeof text !== 'string') throw userError('Thiếu nội dung import.');
  const entries = [];
  let skipped = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.includes('|') ? '|' : ':';
    const parts = line.split(separator);
    const username = String(parts[0] || '').trim();
    const password = String(parts[1] == null ? '' : parts[1]);
    if (parts.length < 2 || !username || !password) {
      skipped++;
      continue;
    }
    entries.push({
      username,
      password,
      label: String(parts[2] == null ? '' : parts[2]).trim()
    });
  }

  if (!entries.length) {
    return { added: 0, updated: 0, skipped, accounts: [] };
  }

  let results;
  try {
    results = accountVault.upsertAccounts(entries, vaultOptions(root)).results;
  } catch (error) {
    throw mutationError(error);
  }

  let added = 0;
  let updated = 0;
  const accounts = new Map();
  for (const result of results) {
    if (result.action === 'added') added++;
    else updated++;
    accounts.set(result.account.id, result.account);
  }
  return { added, updated, skipped, accounts: Array.from(accounts.values()) };
}

function updateAccount(root, selector, enabled) {
  if (typeof enabled !== 'boolean') throw userError('enabled phải là true hoặc false.');
  if (!String(selector || '').trim()) throw userError('Thiếu selector tài khoản.');
  try {
    return accountVault.setAccountEnabled(selector, enabled, vaultOptions(root));
  } catch (error) {
    throw mutationError(error);
  }
}

function deleteAccount(root, selector) {
  if (!String(selector || '').trim()) throw userError('Thiếu selector tài khoản.');
  try {
    return accountVault.removeAccount(selector, vaultOptions(root));
  } catch (error) {
    throw mutationError(error);
  }
}

function readCacheInfo(root, testId) {
  const file = path.join(root, 'cache', 'tests', `${testId}.json`);
  if (!fs.existsSync(file)) return null;
  const data = readJson(file);
  if (!isPlainObject(data)) {
    return { exists: true, questionCount: 0, answerCount: 0, updatedAt: null };
  }
  return {
    exists: true,
    questionCount: Array.isArray(data.questions) ? data.questions.length : 0,
    answerCount: Array.isArray(data.answers) ? data.answers.length : 0,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null
  };
}

function buildMatch(report) {
  if (!isPlainObject(report)) return null;
  const issues = Array.isArray(report.issues) ? report.issues.map(issue => ({
    number: Number.isFinite(Number(issue && issue.number)) ? Number(issue.number) : null,
    code: issue && issue.code != null ? String(issue.code) : null,
    status: issue && issue.status != null ? String(issue.status) : null,
    reason: issue && issue.reason != null ? redact(String(issue.reason)) : null
  })) : [];
  return {
    ok: !!report.ok,
    count: Number.isFinite(Number(report.count)) ? Number(report.count) : 0,
    readyCount: Number.isFinite(Number(report.readyCount)) ? Number(report.readyCount) : 0,
    issues
  };
}

function readTests(root) {
  const links = readLinks(root);
  const report = readJson(path.join(root, 'cache', 'onluyen-match-report.json'));
  const match = buildMatch(report);
  const reportTestId = isPlainObject(report)
    ? (typeof report.testId === 'string' ? report.testId.toLowerCase() : testIdFromUrl(report.url || report.link || ''))
    : null;
  const tests = links.lines.map(url => {
    const testId = testIdFromUrl(url);
    const cache = testId ? readCacheInfo(root, testId) : null;
    const cacheData = testId ? readJson(path.join(root, 'cache', 'tests', `${testId}.json`)) : null;
    const title = isPlainObject(cacheData) && typeof cacheData.title === 'string' ? cacheData.title : null;
    const applies = !!match && (reportTestId ? reportTestId === testId : links.lines.length === 1);
    return { url, testId, title, cache, match: applies ? match : null };
  });

  const seen = new Set(tests.map(test => test.testId).filter(Boolean));
  const cacheDir = path.join(root, 'cache', 'tests');
  if (fs.existsSync(cacheDir)) {
    for (const name of fs.readdirSync(cacheDir).sort()) {
      if (!/^[0-9a-z]+\.json$/i.test(name)) continue;
      const testId = name.replace(/\.json$/i, '').toLowerCase();
      if (seen.has(testId)) continue;
      const cacheData = readJson(path.join(cacheDir, name));
      const applies = !!match && reportTestId === testId;
      tests.push({
        url: isPlainObject(cacheData) && typeof cacheData.url === 'string' ? cacheData.url : null,
        testId,
        title: isPlainObject(cacheData) && typeof cacheData.title === 'string' ? cacheData.title : null,
        cache: readCacheInfo(root, testId),
        match: applies ? match : null
      });
      seen.add(testId);
    }
  }

  return {
    links: { file: LINKS_FILE, count: links.count, lines: links.lines },
    tests
  };
}

function summarizeResults(results) {
  let ok = 0;
  let skipped = 0;
  let submitted = 0;
  let gradingPending = 0;
  let partial = 0;
  for (const result of results) {
    if (!result || typeof result !== 'object') continue;
    if (result.skipped) skipped++;
    else if (result.ok) ok++;
    if (result.submitted === true) submitted++;
    if (result.gradingPending === true) gradingPending++;
    if (result.partial === true) partial++;
  }
  const scoreSummary = scoreUtils.summarizeScores(results);
  return {
    total: results.length,
    ok,
    failed: Math.max(0, results.length - ok - skipped),
    submitted,
    skipped,
    gradingPending,
    partial,
    scored: scoreSummary.scored,
    averageScore: scoreSummary.averageScore,
    pendingScores: scoreSummary.pendingScores
  };
}

function listLogFiles(root) {
  const dir = path.join(root, 'logs');
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_error) {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !LOG_NAME_RE.test(entry.name)) continue;
    const filePath = path.join(dir, entry.name);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (_error) {
      continue;
    }
    files.push({ name: entry.name, path: filePath, stat });
  }
  return files;
}

function normalizeDate(value, fallback) {
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return fallback.toISOString();
}

function readLogIndex(root) {
  const files = listLogFiles(root);
  const logs = [];
  const submissions = new Map();
  const countsByName = new Map();

  for (const file of files) {
    const data = readJson(file.path);
    if (!isPlainObject(data)) continue;
    const results = Array.isArray(data.results) ? data.results : [];
    const createdAt = normalizeDate(data.createdAt, file.stat.mtime);
    const summary = summarizeResults(results);
    logs.push({ name: file.name, createdAt, ...summary });
    countsByName.set(file.name, summary);
    let submittedToday = 0;
    for (const result of results) {
      if (result && result.submitted === true) submittedToday++;
    }
    const day = createdAt.slice(0, 10);
    submissions.set(day, (submissions.get(day) || 0) + submittedToday);
  }

  logs.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return { files, logs, submissions, countsByName };
}

function readLogs(root) {
  return readLogIndex(root).logs;
}

function newestLogAfter(root, sinceMs) {
  let best = null;
  for (const file of listLogFiles(root)) {
    if (file.stat.mtimeMs < sinceMs) continue;
    if (!best || file.stat.mtimeMs > best.stat.mtimeMs) best = file;
  }
  return best ? { name: best.name, path: best.path } : null;
}

function logCountsFromPath(root, filePath) {
  if (!filePath) return null;
  const absolute = path.resolve(filePath);
  if (path.dirname(absolute) !== path.join(path.resolve(root), 'logs')) return null;
  if (!LOG_NAME_RE.test(path.basename(absolute))) return null;
  const data = readJson(absolute);
  if (!isPlainObject(data)) return null;
  return {
    name: path.basename(absolute),
    counts: summarizeResults(Array.isArray(data.results) ? data.results : [])
  };
}

function readLog(root, name) {
  if (!LOG_NAME_RE.test(name)) {
    const error = new Error('Không tìm thấy log.');
    error.status = 404;
    error.code = 'NOT_FOUND';
    error.expose = true;
    throw error;
  }
  const file = path.join(root, 'logs', name);
  const data = readJson(file);
  if (!isPlainObject(data)) {
    const error = new Error('Không đọc được log.');
    error.status = 500;
    error.code = 'INTERNAL';
    throw error;
  }
  const results = Array.isArray(data.results) ? data.results : [];
  const rows = results.map(result => {
    const row = result && typeof result === 'object' ? result : {};
    return {
      accountAlias: row.accountAlias != null ? redact(String(row.accountAlias)) : null,
      url: row.url != null ? redact(String(row.url)) : null,
      testId: row.testId != null ? String(row.testId) : testIdFromUrl(row.url),
      ok: !!row.ok,
      skipped: !!row.skipped,
      reason: row.reason != null ? redact(String(row.reason)) : null,
      questions: Number.isFinite(Number(row.questions)) ? Number(row.questions) : 0,
      score: row.score == null ? null : row.score,
      ...(isPlainObject(row.submissionPlan) ? {
        estimatedScore: Number.isFinite(row.submissionPlan.estimatedScore) ? row.submissionPlan.estimatedScore : null,
        estimatedScoreMin: Number.isFinite(row.submissionPlan.estimatedScoreMin) ? row.submissionPlan.estimatedScoreMin : null,
        estimatedScoreMax: Number.isFinite(row.submissionPlan.estimatedScoreMax) ? row.submissionPlan.estimatedScoreMax : null,
        uncertainScore: Number.isFinite(row.submissionPlan.uncertainScore) ? row.submissionPlan.uncertainScore : null,
        scoreConfidence: typeof row.submissionPlan.scoreConfidence === 'string' ? redact(row.submissionPlan.scoreConfidence) : null,
        difficulty: isPlainObject(row.submissionPlan.difficulty) ? {
          source: typeof row.submissionPlan.difficulty.source === 'string' ? redact(row.submissionPlan.difficulty.source) : null,
          coverage: Number.isFinite(row.submissionPlan.difficulty.coverage) ? row.submissionPlan.difficulty.coverage : null,
          degraded: !!row.submissionPlan.difficulty.degraded,
          reasons: Array.isArray(row.submissionPlan.difficulty.reasons)
            ? row.submissionPlan.difficulty.reasons.slice(0, 5).map(reason => redact(String(reason)))
            : []
        } : null,
        blankQuestions: Array.isArray(row.submissionPlan.blankQuestions)
          ? row.submissionPlan.blankQuestions.filter(Number.isFinite).map(Number)
          : [],
        plannedSeconds: Number.isFinite(row.submissionPlan.plannedSeconds) ? row.submissionPlan.plannedSeconds : null,
        elapsedSeconds: Number.isFinite(row.submissionPlan.elapsedSeconds) ? row.submissionPlan.elapsedSeconds : null
      } : {}),
      submitted: !!row.submitted,
      submittedUnknown: !!row.submittedUnknown,
      partial: !!row.partial,
      answered: Number.isFinite(Number(row.answered)) && row.answered != null ? Number(row.answered) : null,
      blank: Number.isFinite(Number(row.blank)) && row.blank != null ? Number(row.blank) : null,
      partiallyFilled: Number.isFinite(Number(row.partiallyFilled)) && row.partiallyFilled != null ? Number(row.partiallyFilled) : null,
      unknown: Number.isFinite(Number(row.unknown)) && row.unknown != null ? Number(row.unknown) : null,
      notReached: Number.isFinite(Number(row.notReached)) && row.notReached != null ? Number(row.notReached) : null,
      processed: Number.isFinite(Number(row.processed)) && row.processed != null ? Number(row.processed) : null,
      failedQuestions: Array.isArray(row.failed)
        ? row.failed.slice(0, 50).filter(isPlainObject).map(failure => ({
          number: Number.isFinite(Number(failure.number)) ? Number(failure.number) : null,
          phase: typeof failure.phase === 'string' ? redact(failure.phase) : null,
          code: typeof failure.code === 'string' ? redact(failure.code) : null,
          status: typeof failure.status === 'string' ? redact(failure.status) : null,
          reason: failure.reason != null ? redact(String(failure.reason)) : null
        }))
        : [],
      gradingPending: !!row.gradingPending,
      model: row.model != null ? redact(String(row.model)) : null
    };
  });
  return {
    name,
    createdAt: normalizeDate(data.createdAt, fs.statSync(file).mtime),
    counts: summarizeResults(results),
    rows
  };
}

function findExecutable(dir, names, depth) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_error) {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (names.includes(entry.name.toLowerCase())) return path.join(dir, entry.name);
  }
  if (depth <= 0) return null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findExecutable(path.join(dir, entry.name), names, depth - 1);
    if (found) return found;
  }
  return null;
}

function detectChrome() {
  const envPath = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  if (envPath && fs.existsSync(envPath)) return { path: envPath, source: 'env' };

  const candidates = [];
  if (process.platform === 'win32') {
    const windowsNames = ['chrome.exe', 'msedge.exe'];
    for (const base of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
      if (!base) continue;
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(...windowsNames.map(name => path.join(base, 'Chromium', name)));
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return { path: candidate, source: 'system' };
  }

  const cacheDir = process.env.PUPPETEER_CACHE_DIR || path.join(os.homedir(), '.cache', 'puppeteer');
  const cached = findExecutable(cacheDir, ['chrome.exe', 'chrome'], 4);
  if (cached) return { path: cached, source: 'puppeteer' };

  return { path: null, source: null };
}

function readState(root, active) {
  const config = readConfig(root);
  const links = readLinks(root);
  const vault = readVaultInfo(root);
  const logIndex = readLogIndex(root);

  const days = [];
  const now = new Date();
  for (let offset = 6; offset >= 0; offset--) {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset));
    const key = date.toISOString().slice(0, 10);
    days.push({ date: key, count: logIndex.submissions.get(key) || 0 });
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    node: { version: process.version },
    chrome: detectChrome(),
    vault,
    cache: {
      testCount: countFiles(path.join(root, 'cache', 'tests'), /\.json$/),
      promptCount: countFiles(path.join(root, 'cache', 'prompts'), /./)
    },
    config,
    links: { file: LINKS_FILE, count: links.count },
    counts: { logs: logIndex.logs.length, submissions7d: days },
    active: active || null
  };
}

/**
 * Delete regenerable artefacts only: cached tests, exported prompts, temporary
 * link files and the match report. Credentials and logs are never touched.
 */
function clearCache(root) {
  const removed = { tests: 0, prompts: 0, temp: 0, reports: 0 };
  const sweep = (dir, pattern, key) => {
    const abs = path.join(root, dir);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!entry.isFile() || !pattern.test(entry.name)) continue;
      try {
        fs.unlinkSync(path.join(abs, entry.name));
        removed[key] += 1;
      } catch (_error) {
        /* skip locked files */
      }
    }
  };
  sweep('cache/tests', /\.json$/i, 'tests');
  sweep('cache/prompts', /./, 'prompts');
  const promptsDir = path.join(root, 'cache', 'prompts');
  if (fs.existsSync(promptsDir)) {
    for (const entry of fs.readdirSync(promptsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith('-images')) continue;
      try {
        fs.rmSync(path.join(promptsDir, entry.name), { recursive: true, force: true });
        removed.prompts += 1;
      } catch (_error) {
        /* skip locked directories */
      }
    }
  }
  sweep('cache/dashboard', /./, 'temp');
  sweep('cache', /^onluyen-match-report\.json$/i, 'reports');
  return { removed };
}

module.exports = {
  LOG_NAME_RE,
  clearCache,
  LINKS_FILE,
  MODES,
  DEFAULT_CONFIG,
  LIMITS,
  testIdFromUrl,
  isValidLink,
  parseLinksText,
  readConfig,
  writeConfig,
  readGeminiSettings,
  writeGeminiSettings,
  maskApiKey,
  readLinks,
  writeLinks,
  readVaultInfo,
  readAccounts,
  addAccount,
  importAccounts,
  updateAccount,
  deleteAccount,
  readTests,
  readLogs,
  readLog,
  readState,
  summarizeResults,
  newestLogAfter,
  logCountsFromPath
};
