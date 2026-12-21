#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const puppeteer = require('puppeteer');
const math = require('../math-content');
const domUtils = require('../core/dom-utils');
const contentExtract = require('../core/content-extract');
const promptBuilder = require('../core/prompt-builder');
const geminiClient = require('../core/gemini-client');
const accountVault = require('./account-vault');
const promptInput = require('./prompt-input');
const targets = require('./submission-targets');
const difficulty = require('./difficulty');
const decisions = require('./gemini-decisions');
const { createTokenBudget } = require('./gemini-token-budget');
const scoreUtils = require('./score-utils');
const promptSnapshots = new WeakMap();

const ROOT = path.resolve(__dirname, '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const DRIVER_SCRIPTS = (MANIFEST.content_scripts?.[0]?.js || ['math-content.js', 'content.js'])
  .map(rel => fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const MATH_SCRIPTS = ['core/dom-utils.js', 'core/content-extract.js', 'core/matcher.js', 'core/prompt-builder.js', 'math-content.js']
  .map(rel => fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const INJECT_SOURCE = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8');
const DEFAULT_MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash'];

function writeMatchReportEntry(entry) {
  const reportFile = path.join(ROOT, 'cache', 'onluyen-match-report.json');
  try {
    fs.mkdirSync(path.dirname(reportFile), { recursive: true });
    let existing = { schemaVersion: 1, updatedAt: null, entries: [] };
    try {
      const parsed = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
      if (parsed && Array.isArray(parsed.entries)) existing = parsed;
      else if (parsed && typeof parsed === 'object') existing.entries = [parsed];
    } catch (_error) { /* start a fresh aggregate */ }
    existing.entries.push({ recordedAt: new Date().toISOString(), ...entry });
    existing.entries = existing.entries.slice(-500);
    existing.updatedAt = new Date().toISOString();
    writeJsonFile(reportFile, existing);
  } catch (_error) {
    try { fs.writeFileSync(reportFile, JSON.stringify(entry, null, 2)); } catch (_ignored) {}
  }
}

function exportMatchReport(report) {
  writeMatchReportEntry(report);
  console.error(`Báo cáo kiểm tra: ${path.join(ROOT, 'cache', 'onluyen-match-report.json')}`);
}

function appendRunMatchReport(result, accountCache) {
  if (!result || (!result.partial && !(result.failed || []).length && !result.error)) return;
  writeMatchReportEntry({
    testId: testIdFromUrl(result.url || ''),
    url: result.url || null,
    accountKey: accountCache?.key ? accountCache.key.slice(0, 12) : null,
    ok: !!result.ok,
    skipped: !!result.skipped,
    reason: result.reason || ('error' in result ? result.error : null),
    partial: !!result.partial,
    answered: result.answered ?? null,
    blank: result.blank ?? null,
    partiallyFilled: result.partiallyFilled ?? null,
    unknown: result.unknown ?? null,
    notReached: result.notReached ?? null,
    processed: result.processed ?? null,
    failed: result.failed || [],
    submitted: result.submitted ?? null,
    submittedUnknown: result.submittedUnknown ?? null,
    runId: result.runId || null
  });
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function cleanText(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

function comparable(value) {
  const result = math.canonicalize(value);
  return result.status === 'ok' ? result.key : null;
}

function parseArgs(argv) {
  const explicit = new Set();
  const args = {
    links: 'bulk-tests.txt',
    urls: [],
    answers: [],
    geminiConfigs: [],
    configFile: null,
    accounts: [],
    allAccounts: false,
    vaultFile: null,
    mode: 'ask',
    exportPromptOnly: false,
    stdinPrompt: false,
    apiTimeoutMs: Number(process.env.GEMINI_TIMEOUT_MS) || 90000,
    prescan: true,
    scanOnly: false,
    concurrency: 2,
    prescanConcurrency: 3,
    submit: false,
    headless: false,
    force: false,
    noPaste: false
  };
  Object.defineProperty(args, '_explicit', { value: explicit, enumerable: false });
  const clampConcurrency = raw => {
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 1) return 1;
    return Math.min(8, Math.floor(num));
  };
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (value === '--links') args.links = argv[++index];
    else if (value === '--url') args.urls.push(...String(argv[++index] || '').split(',').map(s => s.trim()).filter(Boolean));
    else if (value === '--answers') args.answers.push(...String(argv[++index] || '').split(',').filter(Boolean));
    else if (value === '--gemini-config') args.geminiConfigs.push(argv[++index]);
    else if (value === '--config') args.configFile = argv[++index];
    else if (value === '--account') args.accounts.push(...String(argv[++index] || '').split(',').map(s => s.trim()).filter(Boolean));
    else if (value === '--all-accounts') args.allAccounts = true;
    else if (value === '--vault') args.vaultFile = argv[++index];
    else if (value === '--concurrency' || value === '-j') {
      args.concurrency = clampConcurrency(argv[++index]);
      explicit.add('concurrency');
    }
    else if (value === '--prescan-concurrency') {
      args.prescanConcurrency = clampConcurrency(argv[++index]);
      explicit.add('prescanConcurrency');
    }
    else if (value === '--mode') {
      const modeValue = String(argv[++index] || '').trim().toLowerCase();
      if (!['api', 'prompt', 'ask'].includes(modeValue)) {
        throw new Error(`Chế độ giải --mode không hợp lệ: "${modeValue}". Chỉ nhận api, prompt hoặc ask.`);
      }
      args.mode = modeValue;
      explicit.add('mode');
    }
    else if (value === '--api') {
      args.mode = 'api';
      explicit.add('mode');
    }
    else if (value === '--prompt' || value === '--manual') {
      args.mode = 'prompt';
      explicit.add('mode');
    }
    else if (value === '--export-prompt-only') {
      args.exportPromptOnly = true;
      args.mode = 'prompt';
      explicit.add('mode');
    }
    else if (value === '--stdin-prompt') {
      args.stdinPrompt = true;
    }
    else if (value === '--api-timeout') {
      const seconds = Number(argv[++index]);
      args.apiTimeoutMs = Number.isFinite(seconds) && seconds > 0 ? Math.max(5000, seconds * 1000) : 90000;
      explicit.add('apiTimeoutMs');
    }
    else if (value === '--no-prescan') {
      args.prescan = false;
      explicit.add('prescan');
    }
    else if (value === '--scan-only') {
      args.scanOnly = true;
      args.prescan = true;
      explicit.add('prescan');
    }
    else if (value === '--force') args.force = true;
    else if (value === '--no-paste' || value === '--auto') {
      args.noPaste = true;
      explicit.add('noPaste');
    }
    else if (Object.hasOwn(targets.TARGET_FLAGS, value)) {
      const [group, key] = targets.TARGET_FLAGS[value];
      args.submissionTargets ??= {};
      args.submissionTargets[group] = key === null ? null : {
        ...args.submissionTargets[group],
        [key]: targets.parseTargetNumber(argv[++index], value)
      };
    }
    else if (value === '--no-difficulty-api') {
      args.noDifficultyApi = true;
      args.difficultyMode = 'offline';
      explicit.add('difficultyMode');
    }
    else if (value === '--difficulty-mode') {
      const modeValue = String(argv[++index] || '').trim().toLowerCase();
      if (!['auto', 'decisions', 'offline'].includes(modeValue)) {
        throw new Error(`Chế độ độ khó --difficulty-mode không hợp lệ: "${modeValue}". Chỉ nhận auto, decisions hoặc offline.`);
      }
      args.difficultyMode = modeValue;
      explicit.add('difficultyMode');
    }
    else if (value === '--submit') args.submit = true;
    else if (value === '--dry-run') args.submit = false;
    else if (value === '--headless') {
      args.headless = true;
      explicit.add('headless');
    }
    else if (value === '--headed') {
      args.headless = false;
      explicit.add('headless');
    }
  }
  return args;
}

function loadRunnerConfig(configPath = null) {
  const file = configPath
    ? (path.isAbsolute(configPath) ? configPath : path.resolve(ROOT, configPath))
    : path.join(ROOT, 'config.json');
  if (!fs.existsSync(file)) {
    if (configPath) throw new Error(`Không tìm thấy file config: ${file}`);
    return {};
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    throw new Error(`Không đọc được config ${path.basename(file)}: ${error.message}`);
  }
}

function resolveRunnerOptions(args, config = {}) {
  const explicit = args._explicit instanceof Set ? args._explicit : new Set();
  const clamp = (value, fallback) => {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 1) return fallback;
    return Math.min(8, Math.floor(num));
  };
  const cfgMode = typeof config.mode === 'string' && ['api', 'prompt', 'ask'].includes(config.mode.trim().toLowerCase())
    ? config.mode.trim().toLowerCase()
    : null;
  const cfgApiTimeoutMs = Number.isFinite(Number(config.apiTimeoutMs)) && Number(config.apiTimeoutMs) > 0
    ? Math.max(5000, Number(config.apiTimeoutMs))
    : (Number.isFinite(Number(config.apiTimeoutSec)) && Number(config.apiTimeoutSec) > 0
      ? Math.max(5000, Number(config.apiTimeoutSec) * 1000)
      : null);

  const concurrency = explicit.has('concurrency')
    ? args.concurrency
    : clamp(config.concurrency, args.concurrency || 2);
  const prescanConcurrency = explicit.has('prescanConcurrency')
    ? args.prescanConcurrency
    : clamp(config.prescanConcurrency ?? config.concurrency, args.prescanConcurrency || 3);

  return {
    ...args,
    submissionTargets: targets.resolveTargets(args.submissionTargets, config.submissionTargets),
    headless: explicit.has('headless')
      ? args.headless
      : (typeof config.headless === 'boolean' ? config.headless : args.headless),
    concurrency,
    prescanConcurrency,
    prescan: explicit.has('prescan')
      ? args.prescan
      : (typeof config.prescan === 'boolean' ? config.prescan : args.prescan),
    mode: explicit.has('mode') ? args.mode : (cfgMode || args.mode),
    apiTimeoutMs: explicit.has('apiTimeoutMs') ? args.apiTimeoutMs : (cfgApiTimeoutMs || args.apiTimeoutMs),
    difficultyMode: explicit.has('difficultyMode')
      ? args.difficultyMode
      : (['auto', 'decisions', 'offline'].includes(String(config.difficultyMode || '').trim().toLowerCase())
          ? String(config.difficultyMode).trim().toLowerCase()
          : (config.noDifficultyApi || args.noDifficultyApi ? 'offline' : (args.difficultyMode || 'auto'))),
    noDifficultyApi: args.noDifficultyApi || args.difficultyMode === 'offline' || config.noDifficultyApi === true
  };
}

function uniqueStrings(values) {
  return [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))];
}

function keysAndModelsFromGeminiConfig(config) {
  if (!config || typeof config !== 'object') return { keys: [], models: [] };
  const keys = uniqueStrings([
    ...(Array.isArray(config.geminiApiKeys) ? config.geminiApiKeys : []),
    ...(Array.isArray(config.paidApiKeys) ? config.paidApiKeys : []),
    config.geminiApiKey,
    config.paidApiKey
  ]);
  const modelConfig = config.models && typeof config.models === 'object' ? config.models : {};
  const models = uniqueStrings([
    modelConfig.primary,
    modelConfig.fallback1,
    modelConfig.fallback2,
    modelConfig.smart,
    modelConfig.pro
  ]).filter(model => /^gemini-/i.test(model));
  return { keys, models };
}

function loadGeminiPool(args = {}) {
  const envKeys = String(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '')
    .split(/[;,\r\n]+/).map(key => key.trim()).filter(Boolean);
  const configPaths = [...(args.geminiConfigs || [])];
  if (process.env.GEMINI_CONFIG) configPaths.push(process.env.GEMINI_CONFIG);

  const pointerFile = path.join(ROOT, 'gemini-config.path');
  if (fs.existsSync(pointerFile)) {
    configPaths.push(...fs.readFileSync(pointerFile, 'utf8')
      .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#')));
  }
  const localConfig = path.join(ROOT, 'config.json');
  if (fs.existsSync(localConfig)) configPaths.push(localConfig);

  const keys = [...envKeys];
  const models = [];
  let loadedConfigs = 0;
  for (const candidate of uniqueStrings(configPaths)) {
    const file = path.isAbsolute(candidate) ? candidate : path.resolve(ROOT, candidate);
    if (!fs.existsSync(file)) continue;
    try {
      const extracted = keysAndModelsFromGeminiConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
      keys.push(...extracted.keys);
      models.push(...extracted.models);
      loadedConfigs++;
    } catch (error) {
      throw new Error(`Không đọc được Gemini config ${path.basename(file)}: ${error.message}`);
    }
  }
  return { keys: uniqueStrings(keys), models: uniqueStrings(models), loadedConfigs };
}

function validateLinks(links, sourceLabel = 'CLI') {
  const normalized = uniqueStrings(links);
  for (const link of normalized) {
    const parsed = new URL(link);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'app.onluyen.vn') {
      throw new Error(`Link không hợp lệ hoặc không thuộc app.onluyen.vn: ${link}`);
    }
  }
  if (!normalized.length) throw new Error(`${sourceLabel} chưa có link bài test.`);
  return normalized;
}

function readLinks(filePath) {
  const absolute = path.resolve(ROOT, filePath);
  if (!fs.existsSync(absolute)) throw new Error(`Không tìm thấy file link: ${absolute}`);
  const links = fs.readFileSync(absolute, 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  return validateLinks(links, `File ${absolute}`);
}

function testIdFromUrl(url) {
  const path = new URL(url).pathname;
  return path.match(/\/(?:school\/test|tests)\/(?:(?:step|docx|history|result)\/)?([^/?#]+)/i)?.[1]
    || path.match(/\/practices\/([^/?#]+)/i)?.[1]
    || null;
}

function historyUrlForTest(url) {
  const parsed = new URL(url);
  const testId = testIdFromUrl(url);
  if (!testId) return null;
  const base = /^\/tests\//i.test(parsed.pathname) ? '/tests' : '/school/test';
  return `${parsed.origin}${base}/history/${testId}`;
}

function cachePath(...parts) {
  return path.join(ROOT, 'cache', ...parts);
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_error) {
    return fallback;
  }
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmpFile = `${file}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmpFile, JSON.stringify(value, null, 2));
  fs.renameSync(tmpFile, file);
}

async function runWithConcurrency(items, limit, workerFn) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const maxWorkers = Math.max(1, Math.min(Number(limit) || 1, list.length));
  const results = new Array(list.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= list.length) break;
      results[index] = await workerFn(list[index], index);
    }
  }

  await Promise.all(Array.from({ length: maxWorkers }, () => worker()));
  return results;
}

// Bounds simultaneous browser work. A task can release its slot while waiting
// for an exam submission window, so idle accounts never block other accounts.
function createWorkGate(limit) {
  const max = Math.max(1, Number(limit) || 1);
  const queue = [];
  let active = 0;
  const makeRelease = () => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active--;
      while (active < max && queue.length) {
        const grant = queue.shift();
        active++;
        grant();
      }
    };
  };
  return {
    acquire() {
      if (active < max) {
        active++;
        return Promise.resolve(makeRelease());
      }
      return new Promise(resolve => {
        queue.push(() => resolve(makeRelease()));
      });
    }
  };
}

function createSolveCoordinator() {
  const queues = new Map();
  return {
    runExclusive(key, fn) {
      if (!key) return Promise.resolve().then(fn);
      const prev = queues.get(key) || Promise.resolve();
      const next = prev.catch(() => {}).then(fn);
      const tail = next.catch(() => {});
      queues.set(key, tail);
      tail.finally(() => {
        if (queues.get(key) === tail) queues.delete(key);
      });
      return next;
    }
  };
}

function loadTestCache(testId) {
  if (!testId) return { answers: [], questions: [] };
  return readJsonFile(cachePath('tests', `${testId}.json`), { answers: [], questions: [] });
}

function isBlankAnswerEntry(entry) {
  return !!entry && typeof entry === 'object' && (entry.bo_trong === true || entry.blank === true);
}

function isPartialTfEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const type = String(entry.loai ?? entry.type ?? '').toUpperCase();
  const ans = entry.dap_an ?? entry.answer;
  if (type !== 'TF' || !ans || typeof ans !== 'object' || Array.isArray(ans)) return false;
  return Object.keys(ans).length < 4;
}

function cacheEntryId(entry) {
  const id = entry?.id ?? entry?.question_id ?? entry?.sourceId;
  return id == null || String(id).trim() === '' ? null : String(id).replace(/^#/, '');
}

function cacheEntryFingerprint(entry) {
  try {
    return math.sourceFingerprint(entry?.math_content?.question || entry?.noi_dung_cau_hoi || entry?.question_text || '');
  } catch (_error) {
    return null;
  }
}

const EMPTY_SOURCE_FINGERPRINT = JSON.stringify(['canonical', '']);

function saveTestCache(testId, questions, answers, meta = {}) {
  if (!testId) return;
  const existing = loadTestCache(testId);
  const incomingQuestions = Array.isArray(questions) && questions.length ? questions : (existing.questions || []);
  let examSignature = null;
  try {
    if (incomingQuestions.length) examSignature = math.signature(incomingQuestions);
  } catch (_error) { examSignature = null; }
  const sameExam = !existing.examSignature || !examSignature || existing.examSignature === examSignature;
  const mergedAnswers = mergeAnswerLists(existing.answers || [], answers || []);
  const historyComplete = meta.historyComplete !== undefined
    ? (sameExam ? !!(meta.historyComplete || existing.historyComplete) : !!meta.historyComplete)
    : existing.historyComplete;
  writeJsonFile(cachePath('tests', `${testId}.json`), {
    schemaVersion: 3,
    testId,
    updatedAt: new Date().toISOString(),
    ...(historyComplete !== undefined ? { historyComplete } : {}),
    ...(examSignature ? { examSignature } : {}),
    questions: incomingQuestions,
    answers: mergedAnswers
  });
}

function mergeAnswerLists(baseAnswers = [], incomingAnswers = []) {
  const merged = [];
  const findCompatible = entry => {
    const id = cacheEntryId(entry);
    const cau = Number(entry?.cau ?? entry?.q ?? entry?.number);
    return merged.findIndex(existing => {
      const existingId = cacheEntryId(existing);
      if (id && existingId) return id === existingId;
      const existingCau = Number(existing?.cau ?? existing?.q ?? existing?.number);
      if (!Number.isFinite(cau) || cau <= 0 || existingCau !== cau) return false;
      const fpA = cacheEntryFingerprint(entry), fpB = cacheEntryFingerprint(existing);
      if (fpA && fpB && fpA !== fpB && fpA !== EMPTY_SOURCE_FINGERPRINT && fpB !== EMPTY_SOURCE_FINGERPRINT) return false;
      return true;
    });
  };
  for (const entry of baseAnswers || []) {
    if (!entry || typeof entry !== 'object' || isBlankAnswerEntry(entry) || isPartialTfEntry(entry)) continue;
    const index = findCompatible(entry);
    if (index >= 0) merged[index] = entry;
    else merged.push(entry);
  }
  for (const entry of incomingAnswers || []) {
    if (!entry || typeof entry !== 'object' || isBlankAnswerEntry(entry) || isPartialTfEntry(entry)) continue;
    const index = findCompatible(entry);
    if (index >= 0) merged[index] = entry;
    else merged.push(entry);
  }
  return merged.sort((a, b) => Number(a.cau || 0) - Number(b.cau || 0));
}

function accountCacheKey(username) {
  return scoreUtils.accountCacheKey(username);
}

function loadAccountCache(username) {
  const key = accountCacheKey(username);
  return {
    key,
    file: cachePath('accounts', `${key}.json`),
    data: readJsonFile(cachePath('accounts', `${key}.json`), { schemaVersion: 1, accountKey: key, tests: {} })
  };
}

function markAccountCompleted(accountCache, testId, details) {
  if (!testId) return;
  accountCache.data.tests ||= {};
  const previous = accountCache.data.tests[testId];
  const score = details.score != null
    ? details.score
    : (previous && previous.score != null ? previous.score : null);
  accountCache.data.tests[testId] = {
    completed: true,
    score,
    url: details.url ?? previous?.url ?? null,
    completedAt: details.completedAt || previous?.completedAt || new Date().toISOString()
  };
  writeJsonFile(accountCache.file, accountCache.data);
}

const ONLUYEN_API_BASE = 'https://api-elb.onluyen.vn/api';

async function fetchTestScoreFromPage(page, testId) {
  if (!testId) return null;
  try {
    const currentUrl = page.url();
    if (!/^https:\/\/app\.onluyen\.vn(?:\/|$)/i.test(String(currentUrl || ''))) return null;
  } catch (_error) {
    return null;
  }
  try {
    return await page.evaluate(async ({ testId: id, apiBase }) => {
      const token = localStorage.getItem('token');
      if (!token) return null;
      const headers = { Authorization: `Bearer ${token}` };
      try {
        const segment = String(token).split('.')[1];
        if (segment) {
          const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
          const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
          const binary = atob(padded);
          const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
          const claims = JSON.parse(new TextDecoder().decode(bytes));
          headers['user-id'] = String(claims.userId ?? '');
          headers['user-name'] = String(claims.userName ?? '');
          headers['school-id'] = String(claims.CreateBySchool ?? '');
          headers['code-app'] = 'SCHOOL';
          headers['school-year'] = String(claims.SchoolYear ?? '');
          headers['open-app'] = 'web_school';
        }
      } catch (_decodeError) {}
      let response;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      try {
        response = await fetch(`${apiBase}/school-online/assignment/detail/${encodeURIComponent(id)}`, {
          method: 'GET',
          headers,
          credentials: 'omit',
          signal: controller.signal
        });
      } catch (_fetchError) {
        return null;
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) return null;
      let payload;
      try {
        payload = await response.json();
      } catch (_parseError) {
        return null;
      }
      const data = payload && payload.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { score: null, gradingPending: true };
      }
      const raw = data.totalScore;
      const score = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
      if (Number.isFinite(score)) return { score, gradingPending: false };
      return { score: null, gradingPending: true };
    }, { testId, apiBase: ONLUYEN_API_BASE });
  } catch (_error) {
    return null;
  }
}

function answerFilesFromArgs(args) {
  const files = args.answers.map(file => path.resolve(ROOT, file));
  const answerDir = path.join(ROOT, 'answers');
  if (fs.existsSync(answerDir)) {
    for (const name of fs.readdirSync(answerDir)) {
      if (name.toLowerCase().endsWith('.json')) files.push(path.join(answerDir, name));
    }
  }
  return [...new Set(files)];
}

function parseJsonArray(input) {
  return promptBuilder.parseJsonAnswerPayload(input);
}

function loadAnswerBank(files) {
  const entries = [];
  for (const file of files) {
    if (!fs.existsSync(file)) throw new Error(`Không tìm thấy answer bank: ${file}`);
    entries.push(...parseJsonArray(fs.readFileSync(file, 'utf8')));
  }
  return entries;
}

function parseApiQuestions(rawItems) {
  return contentExtract.parseApiQuestions(rawItems);
}

function buildPrompt(questions, preparedSnapshot = null, options = {}) {
  const snapshot = preparedSnapshot || { id: crypto.randomUUID(), signature: math.signature(questions), questions };
  promptSnapshots.set(questions, snapshot);
  return promptBuilder.buildAIPrompt(questions, snapshot.id, {
    includeFilenames: false,
    includeDifficulty: Boolean(options.includeDifficulty),
    versions: { cliVersion: require('../package.json').version }
  }).prompt;
}

function enrichAnswersStrict(rawAnswers, questions) {
  const snapshot = promptSnapshots.get(questions);
  const validation = math.validateExam(questions, rawAnswers, { snapshotId: snapshot?.id, snapshotSignature: snapshot?.signature, snapshotQuestions: snapshot?.questions });
  if (!validation.ok) throw Object.assign(new Error(validation.issues.map(i => `Câu ${i.number ?? '?'}: ${i.reason}`).join('\n')), { report: math.matchReport(validation, { cliVersion: require('../package.json').version }) });
  return validation.mappings.map(({ question, entry, choice: verifiedChoice, answer, verification }) => {
    const proof = { verification, ...(entry.snapshot_id ? { snapshot_id: entry.snapshot_id } : {}),
      ...(entry.noi_dung_cau_hoi && entry.noi_dung_cau_hoi !== question.prompt ? { noi_dung_cau_hoi_goc: entry.noi_dung_cau_hoi } : {}) };
    if (question.answerType === 'SHORT' || question.answerType === 'ESSAY') {
      const value = String(answer ?? '').trim();
      if (!value) {
        throw new Error(`Đáp án ${question.answerType === 'ESSAY' ? 'tự luận' : 'trả lời ngắn'} câu ${question.number} không hợp lệ.`);
      }
      return {
        ...proof,
        cau: question.number,
        id: question.sourceId,
        loai: question.answerType,
        dap_an: value,
        math_content: { version: 1, question: question.math_content?.question || math.metadata(question.prompt) },
        noi_dung_cau_hoi: question.prompt
      };
    }
    if (question.answerType === 'MCQ') {
      const letter = String(answer || '').trim().toUpperCase();
      if (!/^[A-D]$/.test(letter)) throw new Error(`Đáp án MCQ câu ${question.number} không hợp lệ.`);
      const choice = verifiedChoice;
      if (!choice) throw new Error(`Không tìm thấy nội dung đáp án ${letter} của câu ${question.number}.`);
      return {
        ...proof,
        cau: question.number,
        id: question.sourceId,
        loai: 'MCQ',
        dap_an: choice.label.toUpperCase(),
        ...(entry.noi_dung_dap_an ? { noi_dung_dap_an: entry.noi_dung_dap_an }
          : verification.basis === 'structured' ? { noi_dung_dap_an: choice.text } : {}),
        ...(choice.images?.length ? { anh_dap_an: choice.images.map(image => image.src) } : {}),
        math_content: { version: 1, question: question.math_content?.question || math.metadata(question.prompt), answer: choice.math_content || math.metadata(choice.text),
          ...(entry.math_content?.answer ? { supplied_answer: entry.math_content.supplied_answer || entry.math_content.answer } : {}) },
        noi_dung_cau_hoi: question.prompt,
        ...(choice.idOption !== undefined && choice.idOption !== null ? { id_dap_an: choice.idOption } : {})
      };
    }
    if (!answer || typeof answer !== 'object') throw new Error(`Đáp án Đúng/Sai câu ${question.number} không hợp lệ.`);
    const normalized = {};
    for (const choice of question.choices) {
      const value = answer[choice.label];
      const text = String(value ?? '').trim().toLocaleLowerCase('vi');
      if (!['đúng', 'dung', 'true', 'sai', 'false'].includes(text)) {
        throw new Error(`Thiếu đáp án ý ${choice.label} của câu ${question.number}.`);
      }
      normalized[choice.label] = ['đúng', 'dung', 'true'].includes(text) ? 'Đúng' : 'Sai';
    }
    const choiceTexts = Object.fromEntries(question.choices.filter(c => math.canonicalize(c.math_content || c.text).status === 'ok').map(choice => [choice.label, choice.text]));
    const choiceIds = Object.fromEntries(question.choices
      .filter(choice => choice.idOption !== undefined && choice.idOption !== null)
      .map(choice => [choice.label, choice.idOption]));
    return {
      ...proof,
      cau: question.number,
      id: question.sourceId,
      loai: 'TF',
      dap_an: normalized,
      noi_dung_cau_hoi: question.prompt,
      noi_dung_cac_y: choiceTexts,
      ...(entry.noi_dung_cac_y ? { noi_dung_cac_y_goc: entry.noi_dung_cac_y } : {}),
      math_content: { version: 1, question: question.math_content?.question || math.metadata(question.prompt), statements: Object.fromEntries(question.choices.map(c => [c.label, c.math_content || math.metadata(c.text)])) },
      ...(Object.keys(choiceIds).length ? { id_cac_y: choiceIds } : {})
    };
  });
}

function enrichedAnswerSignature(question, enriched) {
  if (!enriched) return null;
  if (question.answerType === 'TF') {
    const pairs = Object.entries(enriched.dap_an || {})
      .map(([k, v]) => [String(k).toLowerCase(), String(v || '').trim()])
      .sort((a, b) => a[0].localeCompare(b[0]));
    return JSON.stringify(['TF', pairs]);
  }
  if (question.answerType === 'SHORT' || question.answerType === 'ESSAY') {
    return JSON.stringify([question.answerType, String(enriched.dap_an ?? '').trim()]);
  }
  return JSON.stringify([
    'MCQ',
    enriched.dap_an ?? null,
    enriched.id_dap_an == null ? null : String(enriched.id_dap_an),
    enriched.math_content?.answer ? math.sourceFingerprint(enriched.math_content.answer) : null
  ]);
}

function rawEntryMatchesQuestion(entry, question, snapshot) {
  if (!entry || typeof entry !== 'object') return false;
  const id = entry.id ?? entry.question_id ?? entry.sourceId;
  if (id != null && String(id).trim() !== '') {
    return question.sourceId != null && String(id).replace(/^#/, '') === String(question.sourceId).replace(/^#/, '');
  }
  const prompt = (math.hasSourceContent(entry.math_content?.question) ? entry.math_content.question : null)
    || entry.noi_dung_cau_hoi || entry.question_text || entry.q_content;
  if (math.hasSourceContent(prompt)) {
    const live = question.math_content?.question || question.prompt;
    return math.softCompare(prompt, live).status === 'equal' || contentExtract.exactSourceMatch(prompt, live);
  }
  return !!snapshot?.id && entry.snapshot_id === snapshot.id
    && Number(entry.cau ?? entry.q ?? entry.number) === question.number;
}

// Per-question isolation: one bad/missing/conflicting entry only marks its own
// question unresolved; verified siblings are kept.
function validateAndEnrichAnswers(rawAnswers, questions) {
  const snapshot = promptSnapshots.get(questions);
  const verified = [];
  const unresolved = [];
  for (const question of questions || []) {
    const candidates = (rawAnswers || []).filter(entry => rawEntryMatchesQuestion(entry, question, snapshot));
    if (!candidates.length) {
      unresolved.push({ number: question.number, phase: 'match', code: 'MISSING_ANSWER', reason: 'Không có đáp án khớp câu này trong dữ liệu nguồn.' });
      continue;
    }
    const successes = [];
    const failures = [];
    const single = [question];
    if (snapshot) promptSnapshots.set(single, snapshot);
    for (const candidate of candidates) {
      try {
        const enriched = enrichAnswersStrict([candidate], single);
        if (enriched.length === 1) successes.push(enriched[0]);
        else failures.push({ code: 'MISSING_ANSWER', phase: 'match', reason: 'Không xác minh được đáp án cho câu này.' });
      } catch (err) {
        const issue = err.report?.issues?.find(i => i.number === question.number) || err.report?.issues?.[0];
        failures.push({
          code: issue?.code || 'VALIDATION_FAILED',
          phase: issue?.phase || 'match',
          reason: issue?.reason || err.message,
          ...(issue?.diagnostic ? { diagnostic: issue.diagnostic } : {})
        });
      }
    }
    if (successes.length && !failures.length) {
      const signature = enrichedAnswerSignature(question, successes[0]);
      if (successes.every(entry => enrichedAnswerSignature(question, entry) === signature)) {
        verified.push(successes[0]);
      } else {
        unresolved.push({ number: question.number, phase: 'match', code: 'MULTIPLE_MATCHES', reason: 'Nhiều đáp án hợp lệ nhưng mâu thuẫn cho cùng câu.' });
      }
    } else if (successes.length) {
      unresolved.push({ number: question.number, phase: failures[0].phase, code: 'MULTIPLE_MATCHES', reason: `Dữ liệu nguồn mâu thuẫn cho câu này (${failures[0].reason})`, ...(failures[0].diagnostic ? { diagnostic: failures[0].diagnostic } : {}) });
    } else {
      unresolved.push({ number: question.number, phase: failures[0]?.phase || 'match', code: failures[0]?.code || 'VALIDATION_FAILED', reason: failures[0]?.reason || 'Không xác minh được đáp án.', ...(failures[0]?.diagnostic ? { diagnostic: failures[0].diagnostic } : {}) });
    }
  }
  return { verified, unresolved };
}

function answerText(entry) {
  const metaAnswer = entry?.math_content?.answer;
  return (math.hasSourceContent(metaAnswer) ? metaAnswer : null)
    ?? entry?.noi_dung_dap_an_goc ?? entry?.noi_dung_dap_an ?? entry?.answer_text ?? entry?.answerText ?? null;
}

function questionText(entry) {
  return entry?.noi_dung_cau_hoi ?? entry?.question_text ?? entry?.questionText ?? entry?.prompt ?? null;
}

function resolvedAnswerSignature(question, mapping) {
  if (!mapping) return null;
  if (question.answerType === 'TF') {
    const pairs = Object.entries(mapping.answer || {})
      .map(([k, v]) => [String(k).toLowerCase(), String(v || '').trim()])
      .sort((a, b) => a[0].localeCompare(b[0]));
    return JSON.stringify(['TF', pairs]);
  }
  if (question.answerType === 'SHORT' || question.answerType === 'ESSAY') {
    return JSON.stringify([question.answerType, String(mapping.answer ?? '').trim()]);
  }
  const choice = mapping.choice;
  return JSON.stringify([
    'MCQ',
    choice?.label ?? mapping.answer ?? null,
    choice?.idOption == null ? null : String(choice.idOption),
    choice ? math.sourceFingerprint(choice.math_content || choice.text || '') : null
  ]);
}

function bankEntryWithoutChoiceIdentity(entry) {
  const hasAnswerContent = Boolean(answerText(entry)
    || entry.anh_dap_an || entry.answer_images
    || entry.noi_dung_cac_y || entry.statement_texts || entry.choiceTexts
    || (entry.math_content?.statements && Object.values(entry.math_content.statements).some(math.hasSourceContent)));
  if (!entry || typeof entry !== 'object' || !hasAnswerContent) return entry;
  const copy = { ...entry };
  for (const key of ['id_dap_an', 'answer_id', 'answerId', 'id_cac_y', 'snapshot_id']) delete copy[key];
  return copy;
}

function validateBankCandidate(question, entry) {
  const original = math.validateExam([question], [entry]);
  if (original.ok && original.mappings.length === 1) return { entry, validation: original };
  const remappedEntry = bankEntryWithoutChoiceIdentity(entry);
  if (remappedEntry === entry) return { entry, validation: original };
  const remapped = math.validateExam([question], [remappedEntry]);
  return { entry: remappedEntry, validation: remapped };
}

function matchBankAnswers(questions, bankEntries) {
  const byId = new Map();
  const entryQuestionSource = e => (math.hasSourceContent(e?.math_content?.question) ? e.math_content.question : null) || questionText(e);
  for (const entry of bankEntries) {
    const id = entry.id ?? entry.question_id ?? entry.sourceId;
    if (id == null) continue;
    const key = String(id).replace(/^#/, '');
    const entries = byId.get(key) || [];
    const fingerprint = e => JSON.stringify([math.sourceFingerprint(entryQuestionSource(e)), math.sourceFingerprint(answerText(e)),
      e.id_dap_an ?? null, e.anh_dap_an ?? null,
      answerText(e) ? null : e.dap_an ?? e.answer, e.math_content?.statements ?? e.noi_dung_cac_y ?? null]);
    if (!entries.some(e => fingerprint(e) === fingerprint(entry))) entries.push(entry);
    byId.set(key, entries);
  }
  const byPrompt = new Map();
  for (const entry of bankEntries) {
    const promptSource = entryQuestionSource(entry);
    if (!math.hasSourceContent(promptSource)) continue;
    const key = math.sourceFingerprint(promptSource);
    if (!key) continue;
    if (!byPrompt.has(key)) byPrompt.set(key, []);
    byPrompt.get(key).push(entry);
  }
  const matched = [];
  const missing = [];
  const unresolved = [];

  for (const question of questions) {
    const promptMatches = byPrompt.get(math.sourceFingerprint(question.math_content?.question || question.prompt)) || [];
    const idMatches = question.sourceId ? byId.get(question.sourceId) || [] : [];
    let chosenEntry = null;
    let chosenCandidate = null;
    let conflict = null;
    if (idMatches.length > 1) {
      const evaluated = idMatches.map(candidate => validateBankCandidate(question, candidate));
      const valid = evaluated.filter(item => item.validation.ok && item.validation.mappings.length === 1);
      const signatures = new Set(valid.map(item => resolvedAnswerSignature(question, item.validation.mappings[0])));
      if (valid.length === idMatches.length && signatures.size === 1) {
        chosenCandidate = (valid.find(item => math.hasSourceContent(answerText(item.entry))) || valid[0]);
        chosenEntry = chosenCandidate.entry;
      } else {
        conflict = { number: question.number, phase: 'cache', code: 'MULTIPLE_MATCHES', reason: 'Nhiều đáp án cache mâu thuẫn cho cùng ID câu.' };
      }
    } else if (idMatches.length === 1) {
      chosenEntry = idMatches[0];
    }
    if (!chosenEntry && !conflict) {
      if (promptMatches.length === 1) chosenEntry = promptMatches[0];
      else if (promptMatches.length > 1) {
        conflict = { number: question.number, phase: 'cache', code: 'MULTIPLE_MATCHES', reason: 'Nhiều đáp án cache cùng khớp nội dung câu.' };
      }
    }
    if (conflict) {
      unresolved.push(conflict);
      missing.push(question);
      continue;
    }
    if (!chosenEntry) {
      missing.push(question);
      continue;
    }
    const candidate = chosenCandidate || validateBankCandidate(question, chosenEntry);
    const singleQuestion = [question];
    const bankSnapshot = promptSnapshots.get(questions);
    if (bankSnapshot) promptSnapshots.set(singleQuestion, bankSnapshot);
    const detailed = validateAndEnrichAnswers([candidate.entry], singleQuestion);
    const enriched = detailed.verified[0];
    if (enriched) {
      matched.push(enriched);
    } else {
      const failure = detailed.unresolved[0];
      unresolved.push({
        number: question.number,
        phase: failure?.phase || 'cache',
        code: failure?.code || 'CACHE_MISMATCH',
        reason: failure?.reason || 'Đáp án cache không xác minh được cho câu này.'
      });
      missing.push(question);
    }
  }
  return { matched, missing, unresolved };
}

// Difficulty source order: valid cache -> difficulty already present in the
// external/Gemini answer JSON -> Gemini Decisions for the still-missing
// questions -> neutral weights with a clear warning. Never blocks the run.
async function resolveQuestionDifficulties({ questions, testId, context = {}, rawEntries = [], log = console.log }) {
  const eligible = (questions || []).filter(q => q.answerType !== 'ESSAY');
  const mode = ['auto', 'decisions', 'offline'].includes(context.difficultyMode) ? context.difficultyMode : 'auto';
  const cacheFile = testId ? difficulty.difficultyCacheFile(testId, ROOT) : null;
  let cache = cacheFile ? difficulty.readDifficultyCache(cacheFile) : null;
  const byNumber = new Map();
  for (const entry of difficulty.validCachedDifficulties(cache, eligible).values()) byNumber.set(entry.number, entry);

  const external = difficulty.extractDifficultiesFromAnswers(rawEntries, eligible, { source: 'external-ai' });
  for (const warning of external.warnings) log(`  Cảnh báo độ khó: ${warning}`);
  for (const entry of external.difficulties) {
    if (!byNumber.has(entry.number)) byNumber.set(entry.number, entry);
  }

  const missingQuestions = mode === 'decisions'
    ? eligible
    : eligible.filter(q => !byNumber.has(q.number));
  const canFetch = mode !== 'offline'
    && Array.isArray(context.apiKeys) && context.apiKeys.length > 0
    && (mode === 'decisions' || context.mode !== 'prompt');
  const fetched = [];
  if (missingQuestions.length && canFetch) {
    if (!context.difficultyApiWarned) {
      context.difficultyApiWarned = true;
      log('  Lưu ý quyền riêng tư: độ khó dùng Gemini Decisions (gemini-decision-2). Nội dung câu hỏi và ảnh cần thiết sẽ được gửi tới Google; với free tier, Google có thể dùng dữ liệu để cải thiện sản phẩm.');
    }
    try {
      const result = await decisions.scoreQuestionsWithDecisions(missingQuestions, {
        keys: context.apiKeys,
        budget: context.tokenBudget,
        timeoutMs: context.apiTimeoutMs,
        log
      });
      for (const warning of result.warnings || []) log(`  Cảnh báo độ khó: ${warning}`);
      for (const entry of result.entries || []) {
        fetched.push(entry);
        if (mode === 'decisions' || !byNumber.has(entry.number)) byNumber.set(entry.number, entry);
      }
    } catch (error) {
      log(`  Cảnh báo độ khó: Decisions lỗi (${error.message}), dùng trọng số trung tính cho phần thiếu.`);
    }
  } else if (missingQuestions.length && mode !== 'offline' && mode !== 'decisions') {
    if (context.mode === 'prompt') log('  Cảnh báo độ khó: chế độ prompt thủ công không tự gửi dữ liệu ra ngoài; thiếu độ khó sẽ dùng trọng số trung bình/trung tính.');
    else if (!context.apiKeys?.length) log('  Cảnh báo độ khó: chưa có Gemini API key, dùng trọng số trung bình/trung tính.');
  }

  if (cacheFile && (external.difficulties.length || fetched.length)) {
    try {
      const merged = difficulty.mergeDifficultyEntries(cache || difficulty.emptyCache(testId), [...external.difficulties, ...fetched]);
      difficulty.writeDifficultyCache(cacheFile, merged);
      cache = merged;
    } catch (error) {
      log(`  Cảnh báo độ khó: không ghi được cache độ khó (${error.message}).`);
    }
  }

  const summary = difficulty.summarizeDifficulties(eligible, byNumber);
  for (const reason of summary.difficulty.reasons) log(`  Cảnh báo độ khó: ${reason}`);
  return { byNumber, ...summary };
}

let geminiKeyCursor = 0;
const geminiKeyModelCooldowns = new Map();
const geminiAuthFailedKeys = new Set();
const geminiModelCooldowns = new Map();

function retryDelayMs(response, fallbackMs = 60000) {
  const retryAfter = Number(response.headers.get('retry-after'));
  return Number.isFinite(retryAfter) && retryAfter > 0
    ? Math.min(retryAfter * 1000, 5 * 60 * 1000)
    : fallbackMs;
}

async function geminiImageParts(questions) {
  return geminiClient.prepareGeminiImageParts(questions, 1000);
}

async function callGemini(keys, models, prompt, questions = [], options = {}) {
  const timeoutMs = Math.max(5000, Number(options.timeoutMs) || 90000);
  const batchLabel = options.batchLabel ? ` · ${options.batchLabel}` : '';
  const imagePayload = await geminiImageParts(questions);
  if (imagePayload.failures.length) {
    throw new Error(`Không đọc được ${imagePayload.failures.length} ảnh (${imagePayload.failures.slice(0, 2).join('; ')}).`);
  }
  const failures = [];
  const rotatedKeys = keys.map((_, offset) => {
    const idx = (geminiKeyCursor + offset) % keys.length;
    return { key: keys[idx], displayIndex: idx + 1 };
  });

  for (const model of models) {
    if ((geminiModelCooldowns.get(model) || 0) > Date.now()) continue;
    for (let offset = 0; offset < rotatedKeys.length; offset++) {
      const { key, displayIndex } = rotatedKeys[offset];
      if (geminiAuthFailedKeys.has(key)) continue;
      const pairKey = `${key}\0${model}`;
      if ((geminiKeyModelCooldowns.get(pairKey) || 0) > Date.now()) continue;

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const startedAt = Date.now();
      console.log(`  [Gemini] ${model} · key #${displayIndex}/${keys.length}${batchLabel}...`);
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }, ...imagePayload.parts] }],
            generationConfig: geminiClient.buildGenerationConfig(model)
          }),
          signal: AbortSignal.timeout(timeoutMs)
        });
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
        if (!response.ok) {
          failures.push(`${model}: HTTP ${response.status}`);
          console.log(`  [Gemini] ${model} · key #${displayIndex}: HTTP ${response.status} (${elapsedSec}s)`);
          if ([401, 403].includes(response.status)) {
            geminiAuthFailedKeys.add(key);
            continue;
          }
          if (response.status === 404) {
            geminiModelCooldowns.set(model, Number.POSITIVE_INFINITY);
            break;
          }
          if (response.status === 429) {
            geminiKeyModelCooldowns.set(pairKey, Date.now() + retryDelayMs(response));
            continue;
          }
          if (response.status === 503) {
            geminiKeyModelCooldowns.set(pairKey, Date.now() + Math.min(retryDelayMs(response, 30000), 60000));
            continue;
          }
          continue;
        }
        const data = await response.json();
        const text = data.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('') || '';
        const parsed = parseJsonArray(text);
        geminiKeyCursor = displayIndex % keys.length;
        console.log(`  [Gemini] ${model} OK (${elapsedSec}s, ${parsed.length} câu).`);
        return { answers: parsed, model, imageCount: imagePayload.imageCount };
      } catch (error) {
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
        const isTimeout = error?.name === 'AbortError' || error?.name === 'TimeoutError' || /timeout|aborted/i.test(error?.message || '');
        const reason = isTimeout ? `timeout sau ${Math.round(timeoutMs / 1000)}s` : error.message;
        failures.push(`${model}: ${reason}`);
        console.log(`  [Gemini] ${model} · key #${displayIndex}: ${reason} (${elapsedSec}s)`);
        if (isTimeout) {
          geminiKeyModelCooldowns.set(pairKey, Date.now() + 30000);
        }
      }
    }
  }
  throw new Error(`Gemini không trả được đáp án (${failures.slice(0, 5).join('; ')}).`);
}

function askLine(label) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(label, value => {
    rl.close();
    resolve(value.trim());
  }));
}

async function askCredentials(useEnvironment = true) {
  const envUsername = useEnvironment ? process.env.ONLUYEN_USERNAME : '';
  const envPassword = useEnvironment ? process.env.ONLUYEN_PASSWORD : '';
  if (envUsername && envPassword) return { username: envUsername, password: envPassword };

  const combined = await askHidden('Dán "tài_khoản mật_khẩu" (được che khi nhập): ');
  const separator = combined.includes('|') ? /\s*\|\s*/ : /\s+/;
  const parts = combined.split(separator).filter(Boolean);
  const username = envUsername || parts.shift() || '';
  const password = envPassword || parts.join(' ') || await askHidden('Mật khẩu Onluyen: ');
  if (!username || !password) throw new Error('Thiếu tên đăng nhập hoặc mật khẩu.');
  return { username, password };
}

function copyTextToClipboard(text) {
  const value = String(text || '');
  if (process.platform === 'win32') {
    const psScript = [
      "$ProgressPreference = 'SilentlyContinue'",
      "$encoding = New-Object System.Text.UTF8Encoding($false)",
      "$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $encoding)",
      "$text = $reader.ReadToEnd()",
      "$reader.Dispose()",
      "Set-Clipboard -Value $text"
    ].join('; ');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        childProcess.execFileSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
          { input: value, encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['pipe', 'ignore', 'ignore'] }
        );
        return true;
      } catch (_clipboardError) {
        if (attempt === 0) {
          try {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
          } catch (_waitError) {}
        }
      }
    }
    return false;
  }
  try {
    if (process.platform === 'darwin') {
      childProcess.execFileSync('pbcopy', [], { input: value, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'ignore', 'ignore'] });
      return true;
    }
  } catch (_clipboardError) {}
  return false;
}

function isExportOnlyPrompt(context = {}) {
  return !!context.exportPromptOnly || (context.mode === 'prompt' && !process.stdin.isTTY && !context.stdinPrompt);
}

function exportPromptForExternalAI(prompt, testId, questions = [], options = {}) {
  const promptFile = options.promptFile || cachePath('prompts', `${testId || 'exam'}-prompt.txt`);
  fs.mkdirSync(path.dirname(promptFile), { recursive: true });
  fs.writeFileSync(promptFile, String(prompt || ''), 'utf8');
  const copied = options.skipClipboard ? false : copyTextToClipboard(prompt);
  const imageCount = promptBuilder.promptImageFiles(questions).length;
  const audioCount = promptBuilder.promptAudioFiles(questions).length;
  return {
    promptFile,
    copied,
    imageCount,
    audioCount,
    charCount: String(prompt || '').length
  };
}

async function exportPromptMediaFiles(fileList, targetDir, options = {}) {
  if (!fileList.length) return { dir: null, savedFiles: [], failures: [] };
  fs.mkdirSync(targetDir, { recursive: true });
  for (const existing of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (existing.isFile()) {
      try {
        fs.unlinkSync(path.join(targetDir, existing.name));
      } catch (_err) {}
    }
  }

  const savedFiles = [];
  const failures = [];
  for (const file of fileList) {
    const safeName = path.basename(file.filename).replace(/[^a-z0-9._-]/gi, '_') || `media-${file.index}`;
    try {
      let buffer = null;
      const dataMatch = String(file.src || '').match(/^data:([\w.+-]+\/[\w.+-]+)(;base64)?,([\s\S]*)$/i);
      if (dataMatch) {
        buffer = dataMatch[2]
          ? Buffer.from(dataMatch[3].replace(/\s+/g, ''), 'base64')
          : Buffer.from(decodeURIComponent(dataMatch[3]), 'utf8');
      } else if (/^https?:\/\//i.test(file.src || '')) {
        try {
          const response = await fetch(file.src, { signal: AbortSignal.timeout(15000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          buffer = Buffer.from(await response.arrayBuffer());
        } catch (fetchErr) {
          if (!options.page) throw fetchErr;
        }
      }
      if (!buffer && options.page) {
        const b64 = await options.page.evaluate(async src => {
          const res = await fetch(src, { credentials: 'include' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const bytes = new Uint8Array(await res.arrayBuffer());
          let bin = '';
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          return btoa(bin);
        }, file.src);
        buffer = Buffer.from(b64, 'base64');
      }
      if (!buffer || !buffer.length) throw new Error('Dữ liệu tệp rỗng');
      const filePath = path.join(targetDir, safeName);
      fs.writeFileSync(filePath, buffer);
      savedFiles.push({
        name: safeName,
        filePath,
        question: file.question,
        ...(file.choiceLabels ? { choiceLabels: file.choiceLabels } : {})
      });
    } catch (error) {
      failures.push(`${safeName}: ${error.message}`);
    }
  }
  return { dir: targetDir, savedFiles, failures };
}

async function exportPromptImages(testId, questions = [], options = {}) {
  const imageFiles = promptBuilder.promptImageFiles(questions);
  if (!imageFiles.length) return { imagesDir: null, savedFiles: [], failures: [] };
  const imagesDir = options.imagesDir || cachePath('prompts', `${testId || 'exam'}-images`);
  const result = await exportPromptMediaFiles(imageFiles, imagesDir, options);
  return { imagesDir: result.dir, savedFiles: result.savedFiles, failures: result.failures };
}

async function exportPromptAudios(testId, questions = [], options = {}) {
  const audioFiles = promptBuilder.promptAudioFiles(questions);
  if (!audioFiles.length) return { audioDir: null, savedFiles: [], failures: [] };
  const audioDir = options.audioDir || cachePath('prompts', `${testId || 'exam'}-audio`);
  const result = await exportPromptMediaFiles(audioFiles, audioDir, options);
  return { audioDir: result.dir, savedFiles: result.savedFiles, failures: result.failures };
}

function askExternalAnswerPayload(testId, missingCount, promptInfo, options = {}) {
  const allowPiped = !!options.allowPipedStdin;
  if (!process.stdin.isTTY && !allowPiped) return Promise.resolve(null);
  console.log(`\n=== CHẾ ĐỘ PROMPT AI BÊN NGOÀI (${missingCount} câu thiếu · bài ${testId || 'không rõ ID'}) ===`);
  console.log(`  1. Đã xuất prompt (${promptInfo.charCount} ký tự) ra file: ${promptInfo.promptFile}`);
  if (promptInfo.copied) console.log('  2. Đã tự động sao chép prompt vào clipboard — chỉ cần Ctrl+V gửi cho ChatGPT/Claude/Gemini Web.');
  else console.log('  2. Mở file prompt ở trên, sao chép toàn bộ gửi cho ChatGPT/Claude/Gemini Web.');
  if (promptInfo.savedImages?.length && promptInfo.imagesDir) {
    console.log(`  Đã tải ${promptInfo.savedImages.length} ảnh đề vào thư mục: ${promptInfo.imagesDir}`);
  } else if (promptInfo.imageCount) {
    console.log(`  Lưu ý: Đề có ${promptInfo.imageCount} ảnh nhưng không tải được — nếu AI cần xem hình, hãy mở đề trên trình duyệt hoặc dùng --mode api.`);
  }
  if (promptInfo.imageFailures?.length) {
    console.log(`  Cảnh báo: ${promptInfo.imageFailures.length} ảnh không tải được (${promptInfo.imageFailures.slice(0, 2).join('; ')}).`);
  }
  if (promptInfo.savedAudios?.length && promptInfo.audioDir) {
    console.log(`  Đã tải ${promptInfo.savedAudios.length} audio đề vào thư mục: ${promptInfo.audioDir}`);
  } else if (promptInfo.audioCount) {
    console.log(`  Lưu ý: Đề có ${promptInfo.audioCount} audio nhưng không tải được — hãy nghe trực tiếp trên trang đề.`);
  }
  if (promptInfo.audioFailures?.length) {
    console.log(`  Cảnh báo: ${promptInfo.audioFailures.length} audio không tải được (${promptInfo.audioFailures.slice(0, 2).join('; ')}).`);
  }
  console.log('  3. Dán JSON đáp án trả về vào đây (hoặc gõ đường dẫn file .json, gõ END nếu terminal chưa tự nhận, Enter/SKIP để dừng):');

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdin.isTTY ? process.stdout : undefined,
    terminal: !!process.stdin.isTTY
  });
  const lines = [];
  let settled = false;
  return new Promise((resolve, reject) => {
    const settleResolve = value => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(value);
    };
    const settleReject = error => {
      if (settled) return;
      settled = true;
      rl.close();
      reject(error);
    };
    const resolveJsonOrPath = rawInput => {
      const trimmed = rawInput.trim();
      if (!trimmed || /^skip$/i.test(trimmed)) return null;
      if (!/[\r\n]/.test(trimmed) && !trimmed.startsWith('{') && !trimmed.startsWith('[') && !trimmed.startsWith('```')) {
        const candidatePath = path.isAbsolute(trimmed) ? trimmed : path.resolve(process.cwd(), trimmed);
        const fallbackPath = path.resolve(ROOT, trimmed);
        const resolvedFile = fs.existsSync(candidatePath) ? candidatePath : (fs.existsSync(fallbackPath) ? fallbackPath : null);
        if (resolvedFile && fs.statSync(resolvedFile).isFile()) {
          return parseJsonArray(fs.readFileSync(resolvedFile, 'utf8'));
        }
      }
      return parseJsonArray(rawInput);
    };

    const finish = () => {
      if (!lines.length) return settleResolve(null);
      try {
        settleResolve(resolveJsonOrPath(lines.join('\n')));
      } catch (error) {
        settleReject(new Error(`JSON đáp án không hợp lệ: ${error.message}`));
      }
    };

    rl.once('close', () => settleResolve(null));
    rl.on('line', line => {
      let framed;
      try {
        framed = promptInput.decode(line);
      } catch (error) {
        settleReject(error);
        return;
      }
      if (framed) {
        if (framed.skip) {
          settleResolve(null);
          return;
        }
        try {
          settleResolve(resolveJsonOrPath(framed.text));
        } catch (error) {
          settleReject(new Error(`JSON đáp án không hợp lệ: ${error.message}`));
        }
        return;
      }
      if (allowPiped && !lines.length && /^END$/i.test(line.trim())) return;
      if (!lines.length && (!line.trim() || /^skip$/i.test(line.trim()))) return finish();
      if (/^END$/i.test(line.trim())) return finish();
      lines.push(line);
      const joined = lines.join('\n');
      try {
        const parsed = resolveJsonOrPath(joined);
        settleResolve(parsed);
      } catch (_incompleteJson) {}
    });
  });
}

async function resolveSolveMode(requestedMode, context) {
  if (requestedMode === 'api' || requestedMode === 'prompt') return requestedMode;
  if (context.noPaste || !process.stdin.isTTY) return 'api';
  console.log(`\nThiếu đáp án cho ${context.missingCount}/${context.totalCount} câu. Chọn chế độ giải:`);
  console.log('  [1] Dùng Gemini API tự động');
  console.log('  [2] Xuất Prompt cho AI bên ngoài (lưu file + copy clipboard) rồi dán JSON đáp án');
  const choice = await askLine('Chọn (1/2): ');
  return choice.trim() === '2' ? 'prompt' : 'api';
}

function askAnswerJsonOrSkip(testId, missingCount) {
  if (!process.stdin.isTTY) return Promise.resolve(null);
  console.log(`\nCache bài ${testId || 'không rõ ID'} còn thiếu ${missingCount} câu.`);
  console.log('Dán mảng JSON đáp án ngay tại đây; nhấn Enter trên dòng trống để dùng Gemini.');
  console.log('Nếu CMD chưa tự nhận hết JSON, gõ END ở một dòng riêng.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const lines = [];
  return new Promise((resolve, reject) => {
    const finish = () => {
      rl.close();
      if (!lines.length) return resolve(null);
      try {
        resolve(parseJsonArray(lines.join('\n')));
      } catch (error) {
        reject(new Error(`JSON đáp án không hợp lệ: ${error.message}`));
      }
    };
    rl.on('line', line => {
      if (!lines.length && !line.trim()) return finish();
      if (/^END$/i.test(line.trim())) return finish();
      lines.push(line);
      try {
        const parsed = parseJsonArray(lines.join('\n'));
        rl.close();
        resolve(parsed);
      } catch (_incompleteJson) {}
    });
  });
}

function askHidden(label) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') return askLine(label);
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdout.write(label);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const onData = chunk => {
      const text = chunk.toString('utf8');
      for (const char of text) {
        if (char === '\u0003') {
          cleanup();
          reject(new Error('Đã hủy.'));
          return;
        }
        if (char === '\r' || char === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (char === '\u007f' || char === '\b') {
          if (value) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        value += char;
        process.stdout.write('*');
      }
    };
    const cleanup = () => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    };
    process.stdin.on('data', onData);
  });
}

function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate));
}

async function firstElement(page, selectors) {
  for (const selector of selectors) {
    const element = await page.$(selector);
    if (element) return element;
  }
  return null;
}

async function isLoginPage(page) {
  return /\/login(?:[/?#]|$)/i.test(page.url()) || !!(await page.$('input[type="password"]'));
}

async function waitForRouteToSettle(page) {
  try {
    await page.waitForFunction(() => /\/login(?:[/?#]|$)/i.test(location.pathname)
      || !!document.querySelector('input[type="password"], #test-step-question, .btn-test, [id^="ans-student-"]')
      || /Bài tập đã được hoàn thành|Không thể truy cập vào bài tập|Không tìm thấy bài tập/i.test(document.body?.innerText || ''),
    { timeout: 8000 });
  } catch (_error) {}
  await sleep(150);
}

async function login(page, credentialState) {
  if (!await isLoginPage(page)) return;
  await page.waitForSelector('input[type="password"]', { timeout: 20000 });
  credentialState.username ||= process.env.ONLUYEN_USERNAME || await askLine('Tên đăng nhập Onluyen: ');
  credentialState.password ||= process.env.ONLUYEN_PASSWORD || await askHidden('Mật khẩu Onluyen: ');
  if (!credentialState.username || !credentialState.password) throw new Error('Thiếu tên đăng nhập hoặc mật khẩu.');

  const filled = await page.evaluate(({ username, password }) => {
    const usernameInput = document.querySelector('input[placeholder*="Tên đăng nhập"], input[name="username"], input[autocomplete="username"], input[type="email"]')
      || Array.from(document.querySelectorAll('input[type="text"]')).find(input => {
        const rect = input.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
    const passwordInput = document.querySelector('input[type="password"]');
    if (!usernameInput || !passwordInput) return false;
    const setValue = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, value);
      else input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    setValue(usernameInput, username);
    setValue(passwordInput, password);
    return true;
  }, { username: credentialState.username, password: credentialState.password });
  if (!filled) throw new Error('Không nhận diện được form đăng nhập Onluyen.');
  await sleep(250);
  const submitted = await page.evaluate(() => {
    const button = document.querySelector('button[type="submit"], input[type="submit"]')
      || Array.from(document.querySelectorAll('button, [role="button"]')).find(element => /^Đăng\s*nhập$/i.test((element.innerText || '').replace(/\s+/g, ' ').trim()));
    if (!button) return false;
    button.click();
    return true;
  });
  if (!submitted) throw new Error('Không tìm thấy nút Đăng nhập.');

  const deadline = Date.now() + 25000;
  let loggedIn = false;
  while (Date.now() < deadline) {
    await sleep(300);
    if (!/\/login(?:[/?#]|$)/i.test(page.url())) {
      loggedIn = true;
      break;
    }
    try {
      if (!await page.$('input[type="password"]')) {
        loggedIn = true;
        break;
      }
    } catch (_navigationInProgress) {
      // Angular có thể hủy execution context trong lúc chuyển trang; thử lại ở vòng kế tiếp.
    }
  }
  if (!loggedIn) {
    let message = '';
    try {
      message = await page.evaluate(() => document.querySelector('.alert, .invalid-feedback, [class*="error"]')?.innerText || '');
    } catch (_error) {}
    throw new Error(`Đăng nhập không thành công${message ? `: ${message.trim()}` : '.'}`);
  }
}

async function enterTest(page, options = {}) {
  const waitTimeoutMs = Math.max(1000, Number(options.timeoutMs) || 30000);
  const activeStepSelector = '#test-step-question, .test-step-question, app-test-step-data-standard, app-test-step-question-option, app-test-step-question-true-false, app-test-step-question-input, app-practice-step-question-option, app-practice-step-question-true-false, .sections > .question[id], .sections > .scroll-rest > .question[id], app-test-step-docx-2026';
  try {
    await page.waitForFunction(selector => {
      if (document.querySelector(selector)) return true;
      return Array.from(document.querySelectorAll('button, a, [role="button"], .btn-test')).some(element =>
        !element.closest('.breadcrumb, ol.breadcrumb, nav[aria-label="breadcrumb"]')
        && /^(làm bài|bắt đầu|bắt đầu làm bài|tiếp tục|tiếp tục làm bài|vào làm|làm lại)$/i.test((element.innerText || '').replace(/\s+/g, ' ').trim())
      );
    }, { timeout: waitTimeoutMs }, activeStepSelector);
  } catch (_error) {}

  const waitHydrated = async () => {
    try {
      await page.waitForFunction(() => {
        if (document.querySelector('.question-info .num, .question-header .num, .answer-sheet .option, app-sidebar-school-test .option, app-sidebar-test .progressbar-list .list-item .item, .sections > .question[id], .sections > .scroll-rest > .question[id]')) {
          return true;
        }
        const container = document.querySelector('#test-step-question .question-container, app-test-step-docx-2026');
        return !!(container && (container.textContent || '').trim().length > 0 && !document.querySelector('app-test-school-step-data-regular, app-test-step-data-standard'));
      }, { timeout: 15000 });
    } catch (_error) {}
  };

  let startAction = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    if (await page.$(activeStepSelector)) {
      const enteredAt = Date.now();
      await waitHydrated();
      return { enteredAt, fresh: !!startAction && !/^tiếp tục/i.test(startAction) };
    }
    const clicked = await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], .btn-test'));
      const target = candidates.find(element => {
        if (element.closest('.breadcrumb, ol.breadcrumb, nav[aria-label="breadcrumb"]')) return false;
        const text = (element.innerText || '').replace(/\s+/g, ' ').trim();
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && /^(làm bài|bắt đầu|bắt đầu làm bài|tiếp tục|tiếp tục làm bài|vào làm|làm lại)$/i.test(text);
      });
      if (!target) return false;
      const action = (target.innerText || '').replace(/\s+/g, ' ').trim();
      target.click();
      return action;
    });
    if (!clicked) break;
    startAction = clicked;
    await sleep(600);
    await page.evaluate(() => {
      const modal = document.querySelector('.modal.show, [role="dialog"], .swal2-container');
      if (!modal) return;
      const visible = element => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const confirm = Array.from(modal.querySelectorAll('button, a, [role="button"], .btn-test'))
        .filter(visible)
        .find(element => /^(đồng\s*ý|xác\s*nhận|có|làm lại|bắt đầu)$/i.test((element.innerText || '').replace(/\s+/g, ' ').trim()));
      confirm?.click();
    });
    try {
      await page.waitForSelector(activeStepSelector, { timeout: 12000 });
    } catch (_error) {}
  }
  if (!await page.$(activeStepSelector)) {
    throw new Error('Link chưa mở được giao diện làm bài. Hãy dùng link bài test hoặc link /school/test/step/.');
  }
  const enteredAt = Date.now();
  await waitHydrated();
  return { enteredAt, fresh: !!startAction && !/^tiếp tục/i.test(startAction) };
}

async function collectDomQuestion(page) {
  for (const source of MATH_SCRIPTS) await page.addScriptTag({ content: source });
  return page.evaluate(() => {
    const math = window.OnluyenMath;
    const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
    const root = document.querySelector('#test-step-question .question-container, app-test-step-question-option, app-test-step-question-true-false, app-test-step-question-input, app-practice-step-question-option, app-practice-step-question-true-false');
    if (!root) return null;
    const numberText = clean(root.querySelector('.question-info .num, .question-header .num')?.innerText);
    const questionId = clean(root.querySelector('.question-id')?.innerText);
    const promptElement = root.querySelector('.question-name') || root.querySelector('.question-text');
    const prompt = math.text(promptElement);
    const tfRows = Array.from(root.querySelectorAll('.child-content')).filter(row => row.querySelector('.true-false input[type="radio"], input[value="true"], input[value="false"]'));
    const shortInput = root.querySelector('.answer-input input[type="text"], input.can-resize-second, input[config-typeaction]');
    const answerType = tfRows.length ? 'TF' : shortInput ? 'SHORT' : 'MCQ';
    const choices = answerType === 'TF'
      ? tfRows.map((row, index) => ({
          label: clean(row.querySelector('.option-char')?.innerText).match(/[a-z]/i)?.[0]?.toLowerCase() || String.fromCharCode(97 + index),
          text: math.text(row.querySelector('.option-text .fadein') || row.querySelector('.option-text')),
          math_content: math.metadata(row.querySelector('.option-text .fadein') || row.querySelector('.option-text'))
        }))
      : Array.from(root.querySelectorAll('.question-option, .select-item')).map((option, index) => ({
          label: (clean(option.querySelector('.question-option-label, .number-item')?.innerText) || String.fromCharCode(65 + index)).toUpperCase(),
          text: math.text(option.querySelector('.question-option-content') || option.querySelector('label')),
          math_content: math.metadata(option.querySelector('.question-option-content') || option.querySelector('label')),
          idOption: option.dataset.idOption,
          images: [...option.querySelectorAll('img')].map(image => ({ src: image.currentSrc || image.src || image.getAttribute('data-src') || '', alt: clean(image.alt) })).filter(image => image.src)
        }));
    const seenImages = new Set();
    const images = Array.from(root.querySelectorAll('.question-name img, .question-text img, .question-option img, .select-item img'))
      .map(image => ({ src: image.currentSrc || image.src || image.getAttribute('data-src') || '', alt: clean(image.alt) }))
      .filter(image => image.src && !seenImages.has(image.src) && seenImages.add(image.src));
    return {
      number: Number(numberText.match(/Câu\s*:?\s*(\d+)/i)?.[1] || numberText.match(/\d+/)?.[0]),
      sourceId: numberText.match(/#\s*([\w-]+)/)?.[1] || questionId.match(/#?\s*([\w-]+)/)?.[1] || null,
      answerType,
      prompt,
      math_content: { version: 1, question: math.metadata(promptElement) },
      choices,
      images
    };
  });
}

async function collectQuestionsFromDom(page) {
  const numbers = await page.evaluate(() => {
    const selectors = '.answer-sheet .option, app-sidebar-school-test .option, app-sidebar-test .progressbar-list .list-item .item';
    return [...new Set(Array.from(document.querySelectorAll(selectors))
      .filter(element => /^\d+$/.test((element.innerText || '').trim()))
      .map(element => Number(element.innerText.trim())))]
      .filter(Boolean)
      .sort((a, b) => a - b);
  });
  const targets = numbers.length ? numbers : [1];
  const questions = [];
  for (const number of targets) {
    await page.evaluate(targetNumber => {
      const candidates = Array.from(document.querySelectorAll('.answer-sheet .option, app-sidebar-school-test .option, app-sidebar-test .progressbar-list .list-item .item'));
      candidates.find(element => (element.innerText || '').trim() === String(targetNumber))?.click();
    }, number);
    await page.waitForFunction(expected => {
      const text = document.querySelector('.question-info .num, .question-header .num')?.innerText || '';
      return Number(text.match(/Câu\s*:?\s*(\d+)/i)?.[1] || text.match(/\d+/)?.[0]) === expected;
    }, { timeout: 12000 }, number);
    const question = await collectDomQuestion(page);
    if (question?.number) questions.push(question);
  }
  return questions.sort((a, b) => a.number - b.number);
}

async function domQuestionCount(page) {
  return page.evaluate(() => {
    const selectors = '.answer-sheet .option, app-sidebar-school-test .option, app-sidebar-test .progressbar-list .list-item .item';
    const numbers = [...new Set(Array.from(document.querySelectorAll(selectors))
      .filter(element => /^\d+$/.test((element.innerText || '').trim()))
      .map(element => Number(element.innerText.trim())))]
      .filter(Boolean);
    return numbers.length ? Math.max(...numbers) : 0;
  });
}

async function getQuestions(page) {
  // Trên trang school/test và tests/step, API câu hiện tại thường đến trước phiếu trả lời.
  // Chờ phiếu render để không nhầm payload 1 câu tạm thời là toàn bộ đề.
  if (/\/(?:school\/test|tests)\/step\//.test(new URL(page.url()).pathname)) {
    try {
      await page.waitForFunction(() => {
        const selectors = '.answer-sheet .option, app-sidebar-school-test .option, app-sidebar-test .progressbar-list .list-item .item';
        return Array.from(document.querySelectorAll(selectors))
          .filter(element => /^\d+$/.test((element.innerText || '').trim())).length > 1;
      }, { timeout: 6000 });
    } catch (_error) {}
  }
  try {
    await page.waitForFunction(() => Array.isArray(window.__ONLUYEN_CACHED_QUESTIONS__) && window.__ONLUYEN_CACHED_QUESTIONS__.length, { timeout: 12000 });
    const raw = await page.evaluate(() => window.__ONLUYEN_CACHED_QUESTIONS__);
    const parsed = parseApiQuestions(raw);
    const expectedCount = await domQuestionCount(page);
    if (parsed.length && (!expectedCount || parsed.length >= expectedCount)) return parsed;
    if (parsed.length && expectedCount > parsed.length) {
      console.log(`  API mới tải ${parsed.length}/${expectedCount} câu; chuyển sang đọc lần lượt từ giao diện.`);
    }
  } catch (_error) {}
  return collectQuestionsFromDom(page);
}

async function installContentDriver(page, rawQuestions) {
  await page.evaluate(() => {
    window.__CLI_RUNTIME_MESSAGES__ = [];
    window.chrome = window.chrome || {};
    window.chrome.runtime = {
      getURL: () => 'data:text/javascript,void 0',
      sendMessage: message => {
        window.__CLI_RUNTIME_MESSAGES__.push(message);
        return Promise.resolve({ ok: true });
      },
      onMessage: {
        addListener(listener) { window.__CLI_CONTENT_LISTENER__ = listener; }
      }
    };
    window.chrome.storage = {
      local: {
        get(_keys, callback) { callback({}); },
        set(_value, callback) { if (callback) callback(); }
      }
    };
  });
  for (const source of DRIVER_SCRIPTS) {
    await page.addScriptTag({ content: source });
  }
  if (rawQuestions?.length) {
    await page.evaluate(questions => {
      window.postMessage({ type: 'ONLUYEN_RAW_TEST_DATA', payload: { questions } }, '*');
    }, rawQuestions);
    await page.waitForFunction(() => window.__ONLUYEN_RAW_DATA__?.questions?.length, { timeout: 5000 });
  }
}

async function sendToContent(page, message) {
  return page.evaluate(payload => new Promise(resolve => {
    window.__CLI_CONTENT_LISTENER__(payload, {}, resolve);
  }), message);
}

async function prepareExam(page, options = {}) {
  const rawWaitMs = Number.isFinite(Number(options.rawWaitMs)) ? Math.max(0, Number(options.rawWaitMs)) : 3000;
  const retryDelayMs = Number.isFinite(Number(options.retryDelayMs)) ? Math.max(0, Number(options.retryDelayMs)) : 450;
  const hasRaw = await page.evaluate(() => (window.__ONLUYEN_CACHED_QUESTIONS__?.length || 0) > 0).catch(() => false);
  if (!hasRaw && rawWaitMs > 0) {
    await page.waitForFunction(() => (window.__ONLUYEN_CACHED_QUESTIONS__?.length || 0) > 0, { timeout: rawWaitMs }).catch(() => {});
  }
  const raw = await page.evaluate(() => window.__ONLUYEN_CACHED_QUESTIONS__ || []);
  if (!options.skipDriverInstall) {
    await installContentDriver(page, raw);
  }
  let prepared = await sendToContent(page, { action: 'OL_PREPARE_EXAM' });
  const isRaceError = res => res && !res.ok && (
    res.code === 'PAGE_CHANGED'
    || res.code === 'SCRAPE_INCOMPLETE'
    || (Array.isArray(res.report?.issues) && res.report.issues.some(i => i && (i.code === 'PAGE_CHANGED' || i.code === 'SCRAPE_INCOMPLETE')))
    || /Nội dung đề API khác nguồn đã đọc|Loại câu API khác giao diện|ID API khác ID trên giao diện|Lựa chọn .* của API khác nguồn đã đọc|Ảnh API khác nguồn đã đọc|Chưa đọc đủ lựa chọn API|API vừa cập nhật|Phiếu trả lời\/API có thêm câu/i.test(res.error || '')
  );
  for (let attempt = 0; attempt < 2 && isRaceError(prepared); attempt++) {
    if (retryDelayMs > 0) await sleep(retryDelayMs);
    const refreshedRaw = await page.evaluate(() => window.__ONLUYEN_CACHED_QUESTIONS__ || []);
    if (refreshedRaw?.length) {
      await page.evaluate(questions => {
        window.postMessage({ type: 'ONLUYEN_RAW_TEST_DATA', payload: { questions } }, '*');
      }, refreshedRaw);
      await page.waitForFunction(() => window.__ONLUYEN_RAW_DATA__?.questions?.length, { timeout: 5000 }).catch(() => {});
    }
    prepared = await sendToContent(page, { action: 'OL_PREPARE_EXAM' });
  }
  if (!prepared?.ok) throw Object.assign(new Error(prepared?.error || 'Không đọc đủ toàn bộ đề.'), { report: prepared?.report });
  return prepared;
}

async function runAnswers(page, answers, totalQuestions, strict = true, options = {}) {
  const allowBlank = Boolean(options.allowBlank) || (answers || []).some(entry => entry?.bo_trong || entry?.blank);
  const runId = options.runId || `cli-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const stopAt = Number.isFinite(options.stopAt) ? options.stopAt : null;
  const validationMode = options.validationMode || (strict ? 'strict' : 'bestEffort');
  const executionMode = options.executionMode || 'bestEffort';
  const loaded = await sendToContent(page, {
    action: 'OL_LOAD_DATABASE', json: answers, strict, validationMode, executionMode, allowBlank, runId
  });
  if (!loaded?.ok) throw Object.assign(new Error(loaded?.error || 'Không nạp được đáp án.'), { report: loaded?.report });
  if (strict && loaded.count !== totalQuestions) {
    throw Object.assign(new Error(loaded?.error || `Chỉ nạp được ${loaded?.count || 0}/${totalQuestions} đáp án.`), { report: loaded?.report });
  }
  await sendToContent(page, {
    action: 'OL_START_BOT', strict, allowBlank, runId, stopAt,
    validationMode, executionMode, questionTimeoutMs: options.questionTimeoutMs
  });
  const readState = () => page.evaluate(rid => {
    const messages = window.__CLI_RUNTIME_MESSAGES__ || [];
    const pick = action => [...messages].reverse().find(m => m.action === action && (m.runId === rid || m.runId == null));
    const lastRun = window.__ONLUYEN_LAST_BOT_RUN__;
    return {
      done: pick('BOT_DONE') || null,
      error: pick('BOT_ERROR') || null,
      lastRun: lastRun && lastRun.runId === rid ? lastRun : null
    };
  }, runId).catch(() => null);
  const overallTimeout = Math.max(90000, (totalQuestions || 0) * 18000);
  const waitTimeout = stopAt
    ? Math.max(15000, Math.min(overallTimeout + 300000, stopAt - Date.now() + 25000))
    : overallTimeout;
  let state = null;
  try {
    await page.waitForFunction(rid => {
      if (window.__BOT_RUNNING__) return false;
      return (window.__CLI_RUNTIME_MESSAGES__ || []).some(m => (m.action === 'BOT_DONE' || m.action === 'BOT_ERROR') && (m.runId === rid || m.runId == null));
    }, { timeout: waitTimeout, polling: 250 }, runId);
    state = await readState();
  } catch (_timeout) {
    state = await readState();
  }
  if (!state?.done && !state?.error) {
    // Watchdog: the bot should have stopped at stopAt. Ask it to stop, allow a
    // short grace period, then fall back to this run's persisted progress.
    try { await sendToContent(page, { action: 'OL_STOP_BOT', runId, reason: 'deadline' }); } catch (_error) {}
    try {
      await page.waitForFunction(rid => (window.__CLI_RUNTIME_MESSAGES__ || []).some(m => (m.action === 'BOT_DONE' || m.action === 'BOT_ERROR') && (m.runId === rid || m.runId == null)), { timeout: 5000, polling: 200 }, runId);
    } catch (_error) {}
    state = await readState();
  }
  if (state?.error) throw Object.assign(new Error(state.error.error || 'Bot điền đáp án gặp lỗi.'), { report: state.error.report });
  const done = state?.done;
  const source = done || state?.lastRun;
  if (!source) throw new Error('Bot không phản hồi và không có tiến độ đã lưu của lượt chạy này.');
  const answered = source.answered ?? source.completed ?? 0;
  const blank = source.blank ?? 0;
  return {
    runId,
    ok: true,
    total: source.total ?? totalQuestions,
    processed: source.processed ?? ((source.total ?? totalQuestions) - (source.notReached ?? 0)),
    answered,
    blank,
    blankForced: source.blankForced ?? 0,
    blankPlanned: source.blankPlanned ?? 0,
    partiallyFilled: source.partiallyFilled ?? 0,
    unknown: source.unknown ?? 0,
    notReached: source.notReached ?? 0,
    completed: source.completed ?? answered + blank,
    partial: Boolean(source.partial ?? ((source.failed || []).length > 0 || (source.skipped || []).length > 0 || (source.blankForced || 0) > 0 || (source.partiallyFilled || 0) > 0 || (source.unknown || 0) > 0 || (source.notReached || 0) > 0)),
    stopped: Boolean(source.stopped || !done),
    stopReason: source.stopReason || (!done ? (stopAt && Date.now() >= stopAt ? 'deadline' : 'unresponsive') : null),
    skipped: source.skipped || [],
    failed: source.failed || [],
    statuses: source.statuses || [],
    submitted: false
  };
}

async function submitTest(page) {
  let dialogAccepted = false;
  let submittedAt = null;
  const dialogHandler = async dialog => {
    dialogAccepted = true;
    submittedAt = Date.now();
    await dialog.accept();
  };
  page.on('dialog', dialogHandler);
  try {
    const startPath = await page.evaluate(() => location.pathname).catch(() => '');
    const clicked = await page.evaluate(() => {
      const visible = element => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const buttons = Array.from(document.querySelectorAll('button, a')).filter(visible);
      const target = buttons.find(button => /^nộp\s*bài$/i.test((button.innerText || '').replace(/\s+/g, ' ').trim()));
      if (!target) return false;
      target.dataset.olSubmitTrigger = '1';
      target.click();
      return true;
    });
    if (!clicked) throw new Error('Đã điền xong nhưng không tìm thấy nút Nộp bài.');
    submittedAt ??= Date.now();
    await sleep(400);

    const confirmDeadline = Date.now() + 10000;
    while (!dialogAccepted && Date.now() < confirmDeadline) {
      let state = 'none';
      try {
        state = await page.evaluate((forceClick, initialPath) => {
          const visible = element => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
          };
          const clean = el => (el.innerText || '').replace(/\s+/g, ' ').trim();
          const isTrigger = el => el.dataset?.olSubmitTrigger === '1';

          let confirm = Array.from(document.querySelectorAll('button.btn-submit, a.btn-submit, .btn-submit'))
            .find(el => visible(el) && !isTrigger(el));
          if (!confirm) {
            const modal = document.querySelector('.modal.show, [role="dialog"], .swal2-container, ngb-modal-window');
            if (modal) {
              confirm = Array.from(modal.querySelectorAll('button, a, [role="button"], .btn-test'))
                .find(el => visible(el) && /^(?:(?:\d+\s+)?nộp\s*bài|đồng\s*ý|xác\s*nhận|có)$/i.test(clean(el)));
            }
          }
          if (!confirm) {
            confirm = Array.from(document.querySelectorAll('button, a, [role="button"]'))
              .find(el => visible(el) && !isTrigger(el) && /^(?:nộp\s*bài|đồng\s*ý|xác\s*nhận|có)$/i.test(clean(el)));
          }
          if (!confirm) {
            if ((location.pathname !== initialPath && /\/history(?:\/|$)/i.test(location.pathname))
              || !!document.querySelector('[id^="ans-student-"]')
              || /bài tập đã được hoàn thành|điểm số|nộp bài thành công|bài làm đang được chấm điểm/i.test(document.body?.innerText || '')) {
              return 'done';
            }
            return 'none';
          }

          const disabled = !!confirm.disabled || confirm.getAttribute('aria-disabled') === 'true' || confirm.classList.contains('disabled');
          const hasCountdown = /^\d+\s+nộp\s*bài$/i.test(clean(confirm));
          if (disabled || (hasCountdown && !forceClick)) return 'waiting';
          confirm.click();
          return 'clicked';
        }, confirmDeadline - Date.now() <= 1000, startPath);
      } catch (_navigationInProgress) {
        break;
      }
      if (state === 'clicked') submittedAt = Date.now();
      if (state === 'clicked' || state === 'done') break;
      await sleep(250);
    }

    const deadline = Date.now() + 30000;
    let confirmed = false;
    while (Date.now() < deadline) {
      try {
        confirmed = await page.evaluate(initialPath => (location.pathname !== initialPath && /\/history(?:\/|$)/i.test(location.pathname))
          || !!document.querySelector('[id^="ans-student-"]')
          || /kết quả|điểm số|bài tập đã được hoàn thành|nộp bài thành công|bài làm đang được chấm điểm/i.test(document.body?.innerText || ''), startPath);
      } catch (_navigationInProgress) {
        // A full-page navigation destroys the execution context; retry once
        // the new document is ready instead of treating it as a failure.
        confirmed = false;
      }
      if (confirmed) return submittedAt;
      await sleep(250);
    }
    throw new Error('Đã bấm Nộp bài nhưng chưa thấy trang Kết quả xác nhận.');
  } finally {
    page.off('dialog', dialogHandler);
  }
}

async function inspectTestStatus(page) {
  try {
    await page.waitForFunction(() => {
      const text = document.body?.innerText || '';
      return /Bài tập đã được hoàn thành|Điểm số|Nộp bài thành công|Bài làm đang được chấm điểm|Không thể truy cập vào bài tập|Không tìm thấy bài tập|Bạn không có quyền truy cập/i.test(text)
        || !!document.querySelector('#test-step-question, .test-step-question, app-test-step-data-standard, app-test-step-question-option, app-test-step-question-true-false, app-test-step-question-input, app-practice-step-question-option, app-practice-step-question-true-false, .sections > .question[id], .sections > .scroll-rest > .question[id], app-test-step-docx-2026, .btn-test');
    }, { timeout: 15000 });
  } catch (_error) {}
  return page.evaluate(() => {
    const text = (document.querySelector('.page-scroll')?.innerText || document.body?.innerText || '').replace(/\u00a0/g, ' ');
    const scoreText = text.match(/Điểm số\s*([\d]+(?:[.,][\d]+)?)/i)?.[1]
      || text.match(/\b(\d+(?:[.,]\d+)?)\s*Điểm\b/i)?.[1]
      || null;
    const gradingPending = /Nộp bài thành công|Bài làm đang được chấm điểm/i.test(text) && scoreText === null;
    const completed = /Bài tập đã được hoàn thành/i.test(text) || gradingPending;
    const inaccessibleMatch = text.match(/Không thể truy cập vào bài tập|Không tìm thấy bài tập|Bạn không có quyền truy cập/i);
    const result = {
      completed,
      score: scoreText === null ? null : Number(scoreText.replace(',', '.'))
    };
    if (gradingPending) {
      result.gradingPending = true;
    }
    if (inaccessibleMatch) {
      result.inaccessible = true;
      result.message = inaccessibleMatch[0];
    } else if (!completed && /Bài tập vẫn chưa được hoàn thành/i.test(text)) {
      result.inProgress = true;
    }
    if (document.querySelector('a[href*="/history/"]')) {
      result.hasHistoryLink = true;
    }
    return result;
  });
}

async function readResultScore(page) {
  try {
    await page.waitForFunction(() => {
      const text = (document.querySelector('.page-scroll')?.innerText || document.body?.innerText || '').replace(/\u00a0/g, ' ');
      return /Điểm số\s*\d|(?:\b|\s)\d+(?:[.,]\d+)?\s*Điểm\b|Nộp bài thành công|Bài làm đang được chấm điểm/i.test(text);
    }, { timeout: 3500 });
  } catch (_error) {}
  return page.evaluate(() => {
    const text = (document.querySelector('.page-scroll')?.innerText || document.body?.innerText || '').replace(/\u00a0/g, ' ');
    const match = text.match(/Điểm số\s*([\d]+(?:[.,][\d]+)?)/i)
      || text.match(/\b(\d+(?:[.,]\d+)?)\s*Điểm\b/i);
    return match ? Number(match[1].replace(',', '.')) : null;
  }).catch(() => null);
}

async function readPostSubmitResult(page, options = {}) {
  const waitMs = Math.max(200, Number(options.waitMs ?? 3000));
  const retryDelayMs = Math.max(0, Number(options.retryDelayMs ?? 1200));
  const reloadWaitMs = Math.max(200, Number(options.reloadWaitMs ?? 2500));
  const allowReload = options.allowReload !== false;
  const apiWaitMs = Math.max(0, Number(options.apiWaitMs ?? 10000));
  const apiIntervalMs = Math.max(50, Number(options.apiIntervalMs ?? 1000));
  let testId = options.testId || null;
  if (!testId && typeof page.url === 'function') {
    try {
      testId = testIdFromUrl(page.url());
    } catch (_error) {
      testId = null;
    }
  }
  let apiEligible = false;
  if (testId && typeof page.url === 'function') {
    try {
      apiEligible = /^https:\/\/app\.onluyen\.vn(?:\/|$)/i.test(String(page.url() || ''));
    } catch (_error) {
      apiEligible = false;
    }
  }

  const extractDomStatus = () => page.evaluate(() => {
    const text = (document.querySelector('.page-scroll')?.innerText || document.body?.innerText || '').replace(/\u00a0/g, ' ');
    const match = text.match(/Điểm số\s*([\d]+(?:[.,][\d]+)?)/i)
      || text.match(/\b(\d+(?:[.,]\d+)?)\s*Điểm\b/i);
    const gradingPending = /Nộp bài thành công|Bài làm đang được chấm điểm/i.test(text);
    return {
      score: match ? Number(match[1].replace(',', '.')) : null,
      gradingPending
    };
  }).catch(() => ({ score: null, gradingPending: false }));

  if (options.api !== false && testId && apiEligible) {
    const deadline = Date.now() + apiWaitMs;
    let apiPending = false;
    while (true) {
      const apiResult = await fetchTestScoreFromPage(page, testId);
      if (apiResult && apiResult.score !== null && apiResult.score !== undefined) {
        return { score: apiResult.score, gradingPending: false };
      }
      if (apiResult) apiPending = true;
      const domStatus = await extractDomStatus();
      if (domStatus.score !== null) {
        return { score: domStatus.score, gradingPending: false };
      }
      if (Date.now() >= deadline) break;
      await sleep(Math.min(apiIntervalMs, Math.max(0, deadline - Date.now())));
    }
    if (apiPending) {
      return { score: null, gradingPending: true };
    }
  }

  const waitScoreOrPending = async timeout => {
    try {
      await page.waitForFunction(() => {
        const text = (document.querySelector('.page-scroll')?.innerText || document.body?.innerText || '').replace(/\u00a0/g, ' ');
        return /Điểm số\s*\d|(?:\b|\s)\d+(?:[.,]\d+)?\s*Điểm\b|Nộp bài thành công|Bài làm đang được chấm điểm/i.test(text);
      }, { timeout });
    } catch (_error) {}
  };

  await waitScoreOrPending(waitMs);
  let status = await extractDomStatus();
  if (status.score !== null) {
    return { score: status.score, gradingPending: false };
  }

  if (status.gradingPending && allowReload) {
    if (retryDelayMs > 0) await sleep(retryDelayMs);
    status = await extractDomStatus();
    if (status.score !== null) {
      return { score: status.score, gradingPending: false };
    }
    const currentUrl = page.url();
    if (/^https?:/i.test(currentUrl)) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await waitScoreOrPending(reloadWaitMs);
      status = await extractDomStatus();
      if (status.score !== null) {
        return { score: status.score, gradingPending: false };
      }
    }
  }

  return {
    score: status.score,
    gradingPending: status.score === null && !!status.gradingPending
  };
}

function sameUrlPath(currentUrl, targetUrl) {
  try {
    const a = new URL(String(currentUrl || ''));
    const b = new URL(String(targetUrl || ''));
    return a.origin === b.origin && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');
  } catch (_err) {
    return false;
  }
}

async function extractHistoryResultFromPage(page, historyUrl, options = {}) {
  const timeoutMs = Math.max(2000, Number(options.timeoutMs) || 30000);
  const alreadyReady = options.skipGotoIfReady
    && sameUrlPath(page.url(), historyUrl)
    && await page.evaluate(() => !!document.querySelector('[id^="ans-student-"]')).catch(() => false);
  if (!alreadyReady) {
    await page.goto(historyUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => {
      if (document.querySelector('[id^="ans-student-"]')) return true;
      const text = (document.querySelector('.page-scroll')?.innerText || document.body?.innerText || '').trim();
      if (!text) return false;
      if (!/\/history(?:\/|$)/i.test(location.pathname)) return true;
      return /bài làm đang được chấm điểm|nộp bài thành công|chưa mở xem đáp án|không được phép xem|chưa đến thời gian xem|quay lại sau để xem kết quả/i.test(text);
    }, { timeout: timeoutMs }).catch(() => {});
    const hasStudents = await page.evaluate(() => !!document.querySelector('[id^="ans-student-"]')).catch(() => false);
    if (!hasStudents) {
      return {
        ok: false,
        answers: [],
        unavailable: true,
        error: 'Trang History chưa mở xem đáp án hoặc đang chờ chấm điểm.'
      };
    }
    const stabilizeDeadline = Date.now() + 2500;
    let lastCount = -1;
    let stableRounds = 0;
    while (Date.now() < stabilizeDeadline) {
      const count = await page.evaluate(() => document.querySelectorAll('[id^="ans-student-"]').length).catch(() => 0);
      if (count > 0 && count === lastCount) {
        stableRounds++;
        if (stableRounds >= 2) break;
      } else {
        stableRounds = 0;
        lastCount = count;
      }
      await sleep(150);
    }
  }
  await installContentDriver(page);
  const result = await sendToContent(page, { action: 'OL_GET_HISTORY_ANSWERS' });
  return {
    ok: !!result?.ok,
    answers: Array.isArray(result?.answers) ? result.answers : [],
    error: result?.error || null
  };
}

async function extractHistoryAnswersFromPage(page, historyUrl, options = {}) {
  const result = await extractHistoryResultFromPage(page, historyUrl, options);
  if (!result.ok) {
    if (result.answers.length > 0) {
      console.warn(`  History chỉ lấy được một phần (${result.answers.length} câu đã xác minh đúng): ${result.error}`);
      return result.answers;
    }
    throw new Error(result.error || 'Không đọc được History.');
  }
  return result.answers;
}

async function ensureLoggedInForUrl(page, url, credentials) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitForRouteToSettle(page);
  if (!await isLoginPage(page)) return;
  await login(page, credentials);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitForRouteToSettle(page);
  if (await isLoginPage(page)) {
    await login(page, credentials);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForRouteToSettle(page);
  }
  if (await isLoginPage(page)) {
    const loginMessage = await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll('.alert, .invalid-feedback, .text-danger, .toast, .message'));
      return candidates.map(element => (element.innerText || '').replace(/\s+/g, ' ').trim()).find(Boolean) || '';
    }).catch(() => '');
    throw new Error(`Đăng nhập Onluyen chưa thành công${loginMessage ? `: ${loginMessage}` : '. Hãy kiểm tra lại tài khoản/mật khẩu.'}`);
  }
}

async function prescanAccountsForHistory(options) {
  const statusByAccount = new Map();
  const sessionsByAccount = new Map();
  const pendingTestIds = new Set();
  for (const url of options.links) {
    const testId = testIdFromUrl(url);
    if (!testId) continue;
    const cached = loadTestCache(testId);
    if (cached.historyComplete !== true) pendingTestIds.add(testId);
  }

  if (!options.scanOnly && !pendingTestIds.size && !options.keepSessions) {
    console.log('\n[Quét trước] Cache đã có đủ 100% đáp án History cho tất cả bài, bỏ qua bước quét.');
    return { statusByAccount, pendingTestIds, sessionsByAccount };
  }

  const concurrency = Math.max(1, Math.min(Number(options.concurrency) || 3, options.accounts.length || 1));
  console.log(`\n[Quét trước] Đang quét ${options.accounts.length} tài khoản (${concurrency} luồng song song, chỉ đọc, không bấm Bắt đầu bài chưa làm)...`);
  const ownBrowser = !options.sharedBrowser;
  const browser = options.sharedBrowser || await puppeteer.launch({
    executablePath: options.executablePath,
    headless: options.headless,
    defaultViewport: null,
    args: options.headless ? [] : ['--start-maximized']
  });
  const historyCoordinator = createSolveCoordinator();
  const vaultUpdates = [];

  try {
    await runWithConcurrency(options.accounts, concurrency, async account => {
      if (!options.scanOnly && !options.keepSessions && !pendingTestIds.size) return;
      const accountKey = account.username.toLowerCase();
      const perTestStatus = new Map();
      statusByAccount.set(accountKey, perTestStatus);
      const accountCache = loadAccountCache(account.username);
      const label = account.label || account.id || account.username;

      if (!options.force && !options.scanOnly && options.links.every(url => {
        const tid = testIdFromUrl(url);
        return !!tid && !!accountCache.data.tests?.[tid]?.completed;
      })) {
        console.log(`  [Quét] ${label}: bỏ qua theo cache đã hoàn thành.`);
        return;
      }

      const browserContext = await browser.createBrowserContext();
      const page = await browserContext.newPage();
      await page.evaluateOnNewDocument(INJECT_SOURCE);
      let kept = false;
      try {
        for (let urlIndex = 0; urlIndex < options.links.length; urlIndex++) {
          const url = options.links[urlIndex];
          const testId = testIdFromUrl(url);
          if (urlIndex === 0) {
            await ensureLoggedInForUrl(page, url, { username: account.username, password: account.password });
          } else {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await waitForRouteToSettle(page);
          }

          let status = await inspectTestStatus(page);
          if (status.inaccessible) {
            await sleep(800);
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await waitForRouteToSettle(page);
            status = await inspectTestStatus(page);
          }
          if (testId) perTestStatus.set(testId, status);

          if (status.inaccessible) {
            console.log(`  [Quét] ${label} · ${testId}: không thể truy cập (${status.message})`);
            continue;
          }
          if (status.completed) {
            const detail = status.gradingPending
              ? ' (đang chờ chấm điểm)'
              : (status.score !== null ? ` (${status.score} điểm)` : '');
            console.log(`  [Quét] ${label} · ${testId}: đã hoàn thành${detail}`);
          } else if (status.inProgress) {
            console.log(`  [Quét] ${label} · ${testId}: đang làm dở (chưa nộp)`);
          } else {
            console.log(`  [Quét] ${label} · ${testId}: chưa làm (giữ nguyên chưa bấm Bắt đầu)`);
          }

          if (status.completed && status.score !== null && status.score >= 9.999) {
            markAccountCompleted(accountCache, testId, { score: status.score, url });
          }

          if (status.gradingPending) {
            status.historyUnavailable = true;
            console.log(`    -> ${label} đang chờ chấm điểm (chưa có đáp án History).`);
          } else if (testId && pendingTestIds.has(testId) && (status.completed || status.hasHistoryLink || status.inProgress)) {
            const historyUrl = historyUrlForTest(url);
            if (historyUrl) {
              await historyCoordinator.runExclusive(testId, async () => {
                if (!pendingTestIds.has(testId)) return;
                try {
                  const hist = await extractHistoryResultFromPage(page, historyUrl, { timeoutMs: 10000 });
                  if (hist.answers.length) {
                    const existing = loadTestCache(testId);
                    const merged = mergeAnswerLists(existing.answers || [], hist.answers);
                    saveTestCache(testId, existing.questions || [], merged, { historyComplete: hist.ok });
                    console.log(`    -> Lấy được ${hist.answers.length} đáp án xác minh từ History của ${label} (tổng cache: ${merged.length} câu${hist.ok ? ' — ĐỦ 100%, dùng luôn cho các acc còn lại!' : ' — một phần'})`);
                    if (hist.ok) pendingTestIds.delete(testId);
                  } else if (status.completed) {
                    console.log(`    -> History của ${label} chưa mở xem đáp án hoặc chưa có chi tiết câu trả lời.`);
                  }
                  if (hist.unavailable || (!hist.ok && !hist.answers.length)) {
                    status.historyUnavailable = true;
                  }
                } catch (_noHistoryYet) {
                  status.historyUnavailable = true;
                  if (status.completed) {
                    console.log(`    -> History của ${label} chưa mở xem đáp án hoặc chưa có chi tiết câu trả lời.`);
                  }
                }
              });
            }
          }
        }
        vaultUpdates.push({
          username: account.username,
          patch: { lastLoginAt: new Date().toISOString(), lastLoginOk: true, lastError: null }
        });

        const hasActionable = !options.scanOnly && options.links.some(url => {
          const tid = testIdFromUrl(url);
          const st = tid ? perTestStatus.get(tid) : null;
          if (!st || st.inaccessible) return false;
          if (st.completed && st.score !== null && st.score >= 9.999) return false;
          return true;
        });
        if (options.keepSessions && hasActionable) {
          sessionsByAccount.set(accountKey, { browserContext, page });
          kept = true;
        }
      } catch (error) {
        console.warn(`  [Quét] ${label}: lỗi (${error.message})`);
      } finally {
        if (!kept) await browserContext.close().catch(() => {});
      }
    });
  } finally {
    for (const item of vaultUpdates) {
      try {
        accountVault.updateAccountStatus(item.username, item.patch, { vaultFile: options.vaultFile });
      } catch (_vaultStatusErr) {}
    }
    if (ownBrowser) await browser.close();
  }

  return { statusByAccount, pendingTestIds, sessionsByAccount };
}

async function processTest(page, url, context) {
  const testId = testIdFromUrl(url);
  const log = msg => console.log(context.logPrefix ? `${context.logPrefix}${msg}` : msg);
  log(`\n[${context.index}/${context.total}] Mở ${url}`);

  if (isExportOnlyPrompt(context) && testId && context.exportedPromptTests?.has(testId)) {
    log(`  SKIP: đã xuất prompt cho bài ${testId} ở tài khoản trước (tránh mở bài mới làm chạy đồng hồ).`);
    return { url, ok: true, skipped: true, reason: 'prompt-already-exported' };
  }

  const cachedCompletion = !context.force && testId && context.accountCache.data.tests?.[testId];
  if (cachedCompletion?.completed) {
    log(`  SKIP: tài khoản này đã làm bài ${testId} theo cache${cachedCompletion.score !== null ? ` (${cachedCompletion.score} điểm)` : ''}.`);
    return { url, ok: true, skipped: true, reason: 'account-cache', score: cachedCompletion.score ?? null };
  }

  const preStatus = testId && context.preScanStatus?.get(testId);
  if (preStatus?.inaccessible) {
    const reason = preStatus.message || 'Không thể truy cập vào bài tập';
    log(`  LỖI/BỎ QUA (từ quét trước): ${reason}.`);
    return { url, ok: false, inaccessible: true, error: reason };
  }

  if (context.reusedSession && context.index === 1 && sameUrlPath(page.url(), url) && !(await isLoginPage(page))) {
    context.loginVerified = true;
  } else {
    await ensureLoggedInForUrl(page, url, context.credentials);
    context.loginVerified = true;
  }

  let existingStatus = await inspectTestStatus(page);
  if (existingStatus.inaccessible) {
    await sleep(1200);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForRouteToSettle(page);
    existingStatus = await inspectTestStatus(page);
  }
  if (existingStatus.inaccessible) {
    const reason = existingStatus.message || 'Không thể truy cập vào bài tập';
    log(`  LỖI/BỎ QUA: ${reason} (tài khoản không có quyền hoặc không được giao bài này).`);
    return { url, ok: false, inaccessible: true, error: reason, finalUrl: page.url() };
  }
  let historyAnswers = [];
  let visitedHistory = false;
  const existingTestCache = loadTestCache(testId);
  if (!preStatus?.historyUnavailable && !existingStatus.gradingPending && existingTestCache.historyComplete !== true && (existingStatus.completed || existingStatus.hasHistoryLink || existingStatus.inProgress)) {
    const historyUrl = historyUrlForTest(url);
    if (historyUrl) {
      visitedHistory = true;
      try {
        const hist = await extractHistoryResultFromPage(page, historyUrl, {
          timeoutMs: existingStatus.inProgress ? 10000 : 30000
        });
        if (hist.answers.length) {
          historyAnswers = hist.answers;
          const merged = mergeAnswerLists(existingTestCache.answers || [], hist.answers);
          saveTestCache(testId, existingTestCache.questions || [], merged, { historyComplete: hist.ok });
          log(`  Đã tự lấy và cache ${hist.answers.length} đáp án${hist.ok ? '' : ' (một phần đã xác minh)'} từ ${historyUrl}`);
        } else if (!hist.ok && hist.error) {
          console.warn(`${context.logPrefix || ''}  Không lấy được đáp án History: ${hist.error}`);
        }
      } catch (error) {
        if (!existingStatus.inProgress) {
          console.warn(`${context.logPrefix || ''}  Không lấy được đáp án History: ${error.message}`);
        }
      }
    }
  }

  if (existingStatus.completed && existingStatus.score !== null && existingStatus.score >= 9.999) {
    markAccountCompleted(context.accountCache, testId, { score: existingStatus.score, url });
    log(`  SKIP: tài khoản đã đạt ${existingStatus.score} điểm, không làm lại.`);
    return { url, ok: true, skipped: true, reason: 'perfect-score', score: existingStatus.score, finalUrl: page.url() };
  }
  if (existingStatus.gradingPending) {
    log('  SKIP: tài khoản đã nộp bài và đang chờ chấm điểm.');
    return { url, ok: true, skipped: true, reason: 'grading-pending', score: null, gradingPending: true, finalUrl: page.url() };
  }

  if (visitedHistory) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForRouteToSettle(page);
  }

  const timeSettings = context.submissionTargets?.time;
  const examDuration = !isExportOnlyPrompt(context) ? await targets.readExamDuration(page) : null;
  if (timeSettings && !isExportOnlyPrompt(context)) context.assignmentList ??= targets.readAssignmentList(page);
  const assignment = context.assignmentList ? targets.assignmentTiming(await context.assignmentList, testId) : null;
  let entry;
  if (existingStatus.completed) {
    try {
      entry = await enterTest(page, { timeoutMs: 3000 });
    } catch (error) {
      if (/Link chưa mở được giao diện làm bài/i.test(error?.message || '')) {
        log('  SKIP: tài khoản đã hoàn thành bài này (không có nút làm lại).');
        return { url, ok: true, skipped: true, reason: 'completed-no-retry', score: existingStatus.score, finalUrl: page.url() };
      }
      throw error;
    }
  } else {
    entry = await enterTest(page);
  }
  if (existingStatus.inProgress) entry.fresh = false;
  entry.durationSeconds = examDuration;
  const submissionPlan = {};
  let timePlan = null;
  if (timeSettings && !isExportOnlyPrompt(context)) {
    const remaining = await targets.readRemainingSeconds(page);
    timePlan = targets.planSubmissionTime(timeSettings, entry, assignment, Date.now(), remaining);
    submissionPlan.plannedSeconds = Math.round((timePlan.selectedAt - timePlan.startedAt) / 1000);
    submissionPlan.limitSeconds = timePlan.durationSeconds;
    submissionPlan.timeSource = timePlan.source;
    if (!timePlan.personalLimitKnown) log('  Cảnh báo: chưa xác định được đồng hồ của lượt làm bài.');
    if (timePlan.durationSeconds !== null) log(`  Thời lượng đề: ${timePlan.durationSeconds / 60} phút (${examDuration ? 'trang chi tiết' : 'API'}).`);
    const minutes = Math.floor(submissionPlan.plannedSeconds / 60);
    const seconds = String(submissionPlan.plannedSeconds % 60).padStart(2, '0');
    log(`  Nộp dự kiến sau ${minutes}:${seconds} kể từ lúc vào giao diện làm bài${timePlan.source ? ` · nguồn: ${timePlan.source}` : ''}.`);
    if (timePlan.adjusted) log('  Đã điều chỉnh mốc nộp theo giới hạn thời gian của đề.');
  }

  // The real deadline matters even without a submit schedule: derive it from
  // the on-page clock / exam duration so filling still stops safely in time.
  let deadlineAt = timePlan?.deadlineAt ?? null;
  if (!timePlan && !isExportOnlyPrompt(context)) {
    const observedAt = Date.now();
    const remainingSeconds = await targets.readRemainingSeconds(page).catch(() => null);
    const deadlineCandidates = [];
    if (remainingSeconds != null) deadlineCandidates.push(observedAt + remainingSeconds * 1000);
    if (examDuration && entry.fresh) deadlineCandidates.push(entry.enteredAt + examDuration * 1000);
    if (context.assignmentList) {
      try {
        const listedTiming = targets.assignmentTiming(await context.assignmentList, testId);
        if (listedTiming?.expiresAt) deadlineCandidates.push(listedTiming.expiresAt);
      } catch (_error) {}
    }
    deadlineAt = deadlineCandidates.length ? Math.min(...deadlineCandidates) : null;
  }
  const stopCandidates = [timePlan?.selectedAt ?? null, deadlineAt != null ? deadlineAt - targets.CONFIRMATION_BUFFER_MS : null]
    .filter(Number.isFinite);
  const stopAt = timePlan?.stopAt ?? (stopCandidates.length ? Math.min(...stopCandidates) : null);

  // The browser driver owns the complete source snapshot. Prompt generation,
  // JSON import and execution all reuse it, including DOM-only questions.
  const prepared = await prepareExam(page);
  const questions = prepared.questions;
  const snapshot = { ...prepared.snapshot, questions };
  promptSnapshots.set(questions, snapshot);
  if (!questions.length) throw new Error('Không trích xuất được câu hỏi nào.');
  log(`  Đã đọc ${questions.length} câu.`);

  const solveCoordinator = context.solveCoordinator || { runExclusive: (_k, fn) => fn() };
  const stdinLock = context.stdinCoordinator || { runExclusive: (_k, fn) => fn() };
  let exportedEarly = null;
  let difficultyResult = null;
  let model = null;
  const unresolvedReasons = new Map();
  const noteUnresolved = list => {
    for (const item of list || []) {
      if (item && item.number != null && !unresolvedReasons.has(item.number)) {
        unresolvedReasons.set(item.number, {
          number: item.number,
          phase: item.phase || 'match',
          code: item.code || 'UNVERIFIED',
          reason: item.reason || 'Chưa xác minh được đáp án.'
        });
      }
    }
  };
  const solveOutcome = await solveCoordinator.runExclusive(testId, async () => {
    const rawSolvedEntries = [];
    const freshTestCache = loadTestCache(testId);
    let availableAnswers = context.answerBank.concat(freshTestCache.answers || [], historyAnswers);
    let bank = matchBankAnswers(questions, availableAnswers);
    noteUnresolved(bank.unresolved);
    if (bank.matched.length && bank.matched.length < questions.length) {
      log(`  Cache/Answer bank khớp ${bank.matched.length}/${questions.length} câu; còn thiếu ${bank.missing.length} câu.`);
    }

    let resolved = bank.matched;
    if (bank.missing.length) {
      if (isExportOnlyPrompt(context) && testId && context.exportedPromptTests?.has(testId)) {
        exportedEarly = { url, ok: true, skipped: true, reason: 'prompt-already-exported' };
        return [];
      }
      const solveMode = await stdinLock.runExclusive('__stdin__', () => resolveSolveMode(context.mode, {
        ...context,
        missingCount: bank.missing.length,
        totalCount: questions.length
      }));

      if (solveMode === 'prompt') {
        const prompt = buildPrompt(bank.missing, snapshot, { includeDifficulty: Boolean(context.submissionTargets?.score) });
        const promptInfo = exportPromptForExternalAI(prompt, testId, bank.missing);
        const imageExport = await exportPromptImages(testId, bank.missing, { page });
        const audioExport = await exportPromptAudios(testId, bank.missing, { page });
        promptInfo.imagesDir = imageExport.imagesDir;
        promptInfo.savedImages = imageExport.savedFiles;
        promptInfo.imageFailures = imageExport.failures;
        promptInfo.audioDir = audioExport.audioDir;
        promptInfo.savedAudios = audioExport.savedFiles;
        promptInfo.audioFailures = audioExport.failures;
        if (isExportOnlyPrompt(context)) {
          if (testId && context.exportedPromptTests) context.exportedPromptTests.add(testId);
          log(`  Đã xuất prompt cho AI bên ngoài: ${promptInfo.promptFile}${promptInfo.copied ? ' (đã copy clipboard)' : ''}`);
          if (imageExport.savedFiles.length) {
            log(`  Đã lưu ${imageExport.savedFiles.length} ảnh đề tại: ${imageExport.imagesDir}`);
          }
          if (audioExport.savedFiles.length) {
            log(`  Đã lưu ${audioExport.savedFiles.length} audio đề tại: ${audioExport.audioDir}`);
          }
          log(`  Sau khi có JSON đáp án, chạy: node cli/bulk-runner.js --url ${url} --all-accounts --answers <file-json> --dry-run`);
          exportedEarly = {
            url,
            ok: true,
            skipped: true,
            reason: 'prompt-exported',
            exportedPrompt: promptInfo.promptFile,
            questions: questions.length,
            matched: bank.matched.length,
            missing: bank.missing.length,
            finalUrl: page.url()
          };
          return [];
        }
        const pasted = await stdinLock.runExclusive('__stdin__', () => askExternalAnswerPayload(testId, bank.missing.length, promptInfo, { allowPipedStdin: !!context.stdinPrompt }));
        if (pasted?.length) {
          rawSolvedEntries.push(...pasted);
          promptSnapshots.set(bank.missing, snapshot);
          const detailedPasted = validateAndEnrichAnswers(pasted, bank.missing);
          noteUnresolved(detailedPasted.unresolved);
          availableAnswers = availableAnswers.concat(detailedPasted.verified);
          bank = matchBankAnswers(questions, availableAnswers);
          noteUnresolved(bank.unresolved);
          resolved = bank.matched;
          log(`  JSON từ AI bên ngoài khớp ${questions.length - bank.missing.length}/${questions.length} câu.`);
        }
        if (bank.missing.length) {
          log(`  Cảnh báo: chế độ prompt còn thiếu ${bank.missing.length} câu chưa có đáp án; các câu đó sẽ bỏ trống (prompt đã lưu tại: ${promptInfo.promptFile}).`);
          noteUnresolved(bank.missing.map(q => ({ number: q.number, phase: 'prompt', code: 'MISSING_ANSWER', reason: 'Chưa có đáp án từ JSON dán ngoài.' })));
        }
      } else {
        if (!context.apiKeys.length) {
          const key = process.env.GEMINI_API_KEY || await stdinLock.runExclusive('__stdin__', () => askHidden('Gemini API key (không lưu): '));
          if (key) context.apiKeys.push(key);
        }
        if (!context.apiKeys.length) {
          log(`  Cảnh báo: thiếu đáp án cho ${bank.missing.length} câu và chưa có Gemini API key; các câu đó sẽ bỏ trống.`);
          noteUnresolved(bank.missing.map(q => ({ number: q.number, phase: 'solve', code: 'NO_API_KEY', reason: 'Chưa có Gemini API key.' })));
        } else {
          log(`  Answer bank khớp ${bank.matched.length}/${questions.length}; gửi ${bank.missing.length} câu còn lại cho Gemini...`);
          const prompt = buildPrompt(bank.missing, snapshot, { includeDifficulty: Boolean(context.submissionTargets?.score) });
          const parts = math.splitPrompt(prompt);
          const solvedAnswers = [];
          for (let partIndex = 0; partIndex < parts.length; partIndex++) {
            const part = parts[partIndex];
            const numbers = [...part.matchAll(/^=== CÂU (\d+) ===/gm)].map(match => Number(match[1]));
            const batch = bank.missing.filter(q => numbers.includes(q.number));
            try {
              const solved = await callGemini(context.apiKeys, context.models, part, batch, {
                timeoutMs: context.apiTimeoutMs,
                batchLabel: parts.length > 1 ? `batch ${partIndex + 1}/${parts.length} (${batch.length} câu)` : `${batch.length} câu`
              });
              model = solved.model;
              if (solved.imageCount) log(`  Đã gửi kèm ${solved.imageCount} ảnh cho Gemini.`);
              solvedAnswers.push(...solved.answers);
            } catch (err) {
              log(`  Cảnh báo: batch ${partIndex + 1}/${parts.length} lỗi (${err.message}); các câu trong batch này sẽ bỏ trống.`);
              noteUnresolved(batch.map(q => ({ number: q.number, phase: 'solve', code: 'SOLVE_BATCH_FAILED', reason: err.message })));
            }
          }
          rawSolvedEntries.push(...solvedAnswers);
          const detailedSolved = validateAndEnrichAnswers(solvedAnswers, bank.missing);
          noteUnresolved(detailedSolved.unresolved);
          resolved = resolved.concat(detailedSolved.verified);
        }
      }
    } else {
      log('  Cache/Answer bank đã khớp toàn bộ câu theo ID/nội dung.');
    }

    resolved.sort((a, b) => a.cau - b.cau);
    const verified = math.validateExam(questions, resolved, {
      snapshotId: snapshot.id, snapshotSignature: snapshot.signature, mode: 'bestEffort'
    });
    const verifiedAnswers = verified.mappings.map(mapping => mapping.entry);
    for (const issue of verified.issues) {
      if (issue.number != null) {
        noteUnresolved([{ number: issue.number, phase: issue.phase || 'match', code: issue.code, reason: issue.reason }]);
      }
    }
    for (const skippedItem of verified.skipped || []) {
      if (!unresolvedReasons.has(skippedItem.number)) {
        noteUnresolved([{ number: skippedItem.number, phase: 'match', code: skippedItem.code || 'MISSING_ANSWER', reason: skippedItem.reason || 'Chưa xác minh được đáp án.' }]);
      }
    }
    if (context.submissionTargets?.score) {
      context.tokenBudget ||= createTokenBudget();
      try {
        difficultyResult = await resolveQuestionDifficulties({
          questions,
          testId,
          context,
          rawEntries: rawSolvedEntries.concat(availableAnswers),
          log
        });
      } catch (err) {
        log(`  Cảnh báo: độ khó không xác định được (${err.message}); kế hoạch điểm dùng trọng số API/trung tính.`);
      }
      if (difficultyResult) {
        const d = difficultyResult.difficulty;
        log(`  Độ khó: phủ ${Math.round(d.coverage * 100)}% (nguồn: ${d.source})${d.degraded ? ' — một phần dùng trọng số suy ra/trung tính' : ''}.`);
      }
    }
    saveTestCache(testId, questions, verifiedAnswers);
    log(`  Đã cache ${verifiedAnswers.length} đáp án cho bài ${testId || url}.`);
    return { answers: verifiedAnswers };
  });

  if (exportedEarly) return exportedEarly;

  const answers = solveOutcome.answers || [];
  const questionByNumber = new Map(questions.map(q => [q.number, q]));
  const forcedBlankEntry = (question, reasonInfo = {}) => ({
    cau: question.number,
    ...(question.sourceId ? { id: question.sourceId } : {}),
    loai: question.answerType,
    snapshot_id: snapshot.id,
    noi_dung_cau_hoi: question.prompt,
    math_content: { version: 1, question: question.math_content?.question || math.metadata(question.prompt) },
    bo_trong: true,
    blank_reason: reasonInfo.reason || 'Chưa xác minh được đáp án cho câu này.',
    blank_phase: reasonInfo.phase || 'match',
    blank_code: reasonInfo.code || 'UNVERIFIED'
  });
  const verifiedByNumber = new Map(answers.map(entry => [entry.cau, entry]));
  const forcedNumbers = new Set();
  for (const q of questions) {
    if (!verifiedByNumber.has(q.number)) {
      forcedNumbers.add(q.number);
      if (!unresolvedReasons.has(q.number)) {
        unresolvedReasons.set(q.number, { number: q.number, phase: 'match', code: 'MISSING_ANSWER', reason: 'Không có đáp án đã xác minh cho câu này.' });
      }
    }
  }
  let payload = questions.map(q => verifiedByNumber.get(q.number) || forcedBlankEntry(q, unresolvedReasons.get(q.number)));
  const payloadCheckOptions = { snapshotId: snapshot.id, snapshotSignature: snapshot.signature, allowBlank: true };
  let payloadCheck = math.validateExam(questions, payload, payloadCheckOptions);
  let downgradeRounds = 0;
  while (!payloadCheck.ok && downgradeRounds <= questions.length) {
    downgradeRounds++;
    const badNumbers = [...new Set(payloadCheck.issues.map(issue => issue.number).filter(n => n != null))];
    let changed = false;
    for (const n of badNumbers) {
      const idx = payload.findIndex(entry => entry.cau === n);
      const question = questionByNumber.get(n);
      if (idx < 0 || !question || payload[idx].bo_trong) continue;
      const issue = payloadCheck.issues.find(i => i.number === n);
      const reasonInfo = { phase: issue?.phase || 'match', code: issue?.code || 'VALIDATION_FAILED', reason: issue?.reason || 'Không vượt qua kiểm tra Strict.' };
      unresolvedReasons.set(n, { number: n, ...reasonInfo });
      forcedNumbers.add(n);
      payload[idx] = forcedBlankEntry(question, reasonInfo);
      changed = true;
    }
    if (!changed) break;
    payloadCheck = math.validateExam(questions, payload, payloadCheckOptions);
  }
  const unresolvedList = [...forcedNumbers].sort((a, b) => a - b).map(n => ({
    ...(unresolvedReasons.get(n) || { number: n, phase: 'match', code: 'UNVERIFIED', reason: 'Chưa xác minh được đáp án.' }),
    number: n,
    status: 'BLANK_FORCED'
  }));
  if (!payloadCheck.ok) {
    const reason = `Không tạo được payload hợp lệ: ${payloadCheck.issues.slice(0, 3).map(i => `Câu ${i.number ?? '?'}: ${i.reason}`).join('; ')}`;
    log(`  LỖI: ${reason}`);
    return { url, ok: false, error: reason, partial: true, answered: 0, blank: questions.length, failed: unresolvedList, submissionPlan, finalUrl: page.url() };
  }
  if (!answers.length) {
    const reason = 'Không có đáp án nguồn nào được xác minh; không nộp bài.';
    log(`  SKIP: ${reason}`);
    return { url, ok: true, skipped: true, reason, partial: true, answered: 0, blank: questions.length, processed: questions.length, notReached: 0, failed: unresolvedList, submissionPlan, finalUrl: page.url() };
  }
  if (unresolvedList.length) {
    log(`  Cảnh báo: ${unresolvedList.length} câu chưa xác minh được sẽ bỏ trống: ${unresolvedList.map(u => `Câu ${u.number} (${u.code}: ${u.reason})`).join('; ')}`);
  }

  let runPayload = payload;
  let planAllowsBlank = payload.some(entry => entry.bo_trong);
  const scoreSettings = context.submissionTargets?.score;
  if (scoreSettings) {
    let scorePlan = null;
    try {
      scorePlan = targets.planScoreAnswers(questions, payload, snapshot, scoreSettings, Math.random, {
        difficulties: difficultyResult?.byNumber,
        allowBlank: true,
        forcedBlankQuestions: [...forcedNumbers]
      });
    } catch (err) {
      log(`  Cảnh báo: lập kế hoạch điểm mục tiêu lỗi (${err.message}); dùng payload gốc đã xác minh kèm câu bỏ trống bắt buộc.`);
    }
    if (!scorePlan) {
      const missingWeights = questions.filter(q => !Number.isFinite(q.maxScore)).map(q => q.number);
      const reason = missingWeights.length
        ? `Chưa tính được điểm mục tiêu: thiếu trọng số câu ${missingWeights.join(', ')}.`
        : 'Chưa tính được điểm mục tiêu với loại đề hoặc lựa chọn hiện tại.';
      log(`  Cảnh báo: ${reason} Dùng payload gốc đã xác minh.`);
      submissionPlan.scorePlanFallback = true;
    } else {
      submissionPlan.estimatedScore = scorePlan.estimate;
      submissionPlan.estimatedScoreMin = scorePlan.estimatedScoreMin;
      submissionPlan.estimatedScoreMax = scorePlan.estimatedScoreMax;
      submissionPlan.uncertainScore = scorePlan.uncertainScore;
      submissionPlan.scoreConfidence = scorePlan.scoreConfidence;
      if (scorePlan.difficulty) submissionPlan.difficulty = scorePlan.difficulty;
      if (scorePlan.blankQuestions?.length) submissionPlan.blankQuestions = scorePlan.blankQuestions;
      const statements = scorePlan.changedStatements ? `, đổi ${scorePlan.changedStatements} ý Đúng/Sai` : '';
      const blankNote = scorePlan.blankQuestions?.length ? `, bỏ trống ${scorePlan.blankQuestions.length} câu` : '';
      const rangeNote = scorePlan.uncertainScore > 0
        ? ` (khoảng chưa chắc chắn ${scorePlan.estimatedScoreMin}-${scorePlan.estimatedScoreMax})`
        : '';
      log(`  Điểm dự kiến ${scorePlan.estimate}/10${rangeNote} (${scorePlan.basis}), đổi lựa chọn ở ${scorePlan.changed} câu${statements}${blankNote}.`);
      if (scorePlan.adjusted) log('  Đã chọn mức điểm khả thi gần mục tiêu nhất.');
      if (context.submit) {
        runPayload = scorePlan.payload;
        planAllowsBlank = true;
      }
    }
  }
  const planFields = Object.keys(submissionPlan).length ? { submissionPlan } : {};
  const botResult = await runAnswers(page, runPayload, questions.length, true, {
    allowBlank: planAllowsBlank,
    stopAt,
    validationMode: 'strict',
    executionMode: 'bestEffort'
  });
  const botFields = {
    partial: botResult.partial,
    answered: botResult.answered,
    blank: botResult.blank,
    partiallyFilled: botResult.partiallyFilled,
    unknown: botResult.unknown,
    notReached: botResult.notReached,
    processed: botResult.processed,
    failed: botResult.failed
  };
  log(`  Đã điền: trả lời ${botResult.answered}/${questions.length}, bỏ trống ${botResult.blank}, điền dở ${botResult.partiallyFilled}, chưa xác minh ${botResult.unknown}, chưa tới ${botResult.notReached}.`);
  if (botResult.stopped && botResult.stopReason === 'user') {
    log('  SKIP: đã dừng theo yêu cầu; không nộp bài.');
    return { url, ok: true, skipped: true, reason: 'user-stopped', ...botFields, ...planFields, finalUrl: page.url() };
  }
  if (botResult.stopReason === 'exam-changed') {
    return { url, ok: false, error: 'Đề đã thay đổi trong lúc làm bài; không nộp bài.', ...botFields, ...planFields, finalUrl: page.url() };
  }
  if (botResult.stopReason === 'unresponsive') {
    return { url, ok: false, error: 'Bot không phản hồi; không nộp bài.', ...botFields, ...planFields, finalUrl: page.url() };
  }
  if (scoreSettings && submissionPlan.estimatedScore != null) {
    const plannedAnswered = runPayload.filter(entry => !entry.bo_trong).length;
    if (botResult.answered < plannedAnswered) {
      log(`  Cảnh báo: điền DOM đạt ${botResult.answered}/${plannedAnswered} câu dự kiến; ước lượng điểm không còn chắc chắn.`);
      submissionPlan.estimatedScore = null;
      submissionPlan.scoreConfidence = 'invalidated';
      submissionPlan.scoreNote = 'DOM fill differed from the planned payload';
    }
  }

  if (context.submit) {
    if (!(botResult.answered > 0)) {
      const reason = 'Không có câu nào được trang xác nhận đã trả lời; không nộp bài.';
      log(`  SKIP: ${reason}`);
      return { url, ok: true, skipped: true, reason, ...botFields, ...planFields, finalUrl: page.url() };
    }
    let submitStarted = false;
    const submitOnce = async () => {
      if (submitStarted) return null;
      submitStarted = true;
      return submitTest(page);
    };
    const safeFinalUrl = () => {
      try { return page.url(); } catch (_error) { return null; }
    };
    try {
      if (timePlan) {
        const filledPath = page.url();
        const stillActive = async () => !page.isClosed() && page.url() === filledPath
          && await page.evaluate(() => [...document.querySelectorAll('button, a')].some(node =>
            /^nộp\s*bài$/i.test(node.innerText?.trim()) && node.getClientRects().length > 0)).catch(() => false);
        if (Date.now() < timePlan.selectedAt) log('  Đang chờ đến mốc nộp dự kiến.');
        await context.releaseWork?.();
        if (!await targets.waitToSubmit(page, { ...timePlan, stopAt }, stillActive)) {
          const reason = 'Đề đã hết hạn hoặc không còn ở màn hình nộp bài.';
          log(`  SKIP: ${reason}`);
          return { url, ok: true, skipped: true, reason, ...botFields, ...planFields, finalUrl: page.url() };
        }
      } else {
        if (deadlineAt !== null && Date.now() >= deadlineAt) {
          const reason = 'Đề đã hết hạn; không nộp bài.';
          log(`  SKIP: ${reason}`);
          return { url, ok: true, skipped: true, reason, ...botFields, ...planFields, finalUrl: page.url() };
        }
        const filledPath = page.url();
        const canSubmit = !page.isClosed() && page.url() === filledPath
          && await page.evaluate(() => [...document.querySelectorAll('button, a')].some(node =>
            /^nộp\s*bài$/i.test(node.innerText?.trim()) && node.getClientRects().length > 0)).catch(() => false);
        if (!canSubmit) {
          const reason = 'Không còn ở màn hình nộp bài.';
          log(`  SKIP: ${reason}`);
          return { url, ok: true, skipped: true, reason, ...botFields, ...planFields, finalUrl: page.url() };
        }
      }
      const submittedAt = await submitOnce();
      if (submittedAt === null) {
        return { url, ok: true, skipped: true, reason: 'submit-already-started', ...botFields, ...planFields, finalUrl: safeFinalUrl() };
      }
      if (timePlan) submissionPlan.elapsedSeconds = Math.round((submittedAt - timePlan.startedAt) / 1000);
      const postSubmit = await readPostSubmitResult(page, { testId });
      const score = postSubmit.score;
      markAccountCompleted(context.accountCache, testId, { score, url });
      const currentCache = loadTestCache(testId);
      const historyUrl = historyUrlForTest(url);
      if (historyUrl && !postSubmit.gradingPending && currentCache.historyComplete !== true) {
        try {
          const verifiedHistory = await extractHistoryAnswersFromPage(page, historyUrl, {
            timeoutMs: 12000,
            skipGotoIfReady: true
          });
          if (verifiedHistory?.length) {
            const merged = mergeAnswerLists(answers, verifiedHistory);
            saveTestCache(testId, questions, merged, { historyComplete: currentCache.historyComplete });
          }
        } catch (_historySyncError) {}
      }
      if (score !== null) {
        log(`  Đã nộp bài và thấy trang Kết quả: ${score} điểm.`);
      } else if (postSubmit.gradingPending) {
        log('  Đã nộp bài thành công (Onluyen đang chấm điểm).');
      } else {
        log('  Đã nộp bài và thấy trang Kết quả.');
      }
      return {
        url,
        ok: true,
        questions: questions.length,
        submitted: true,
        score,
        ...botFields,
        ...planFields,
        ...(postSubmit.gradingPending ? { gradingPending: true } : {}),
        model,
        finalUrl: page.url()
      };
    } catch (err) {
      log(`  LỖI nộp bài chưa xác nhận: ${err.message}`);
      return { url, ok: false, error: err.message, submittedUnknown: true, ...botFields, ...planFields, finalUrl: safeFinalUrl() };
    }
  } else {
    log('  Dry-run: đã điền xong, chưa nộp bài.');
  }
  return { url, ok: true, questions: questions.length, submitted: false, ...botFields, ...planFields, model, finalUrl: page.url() };
}

function writeLog(results) {
  const logDir = path.join(ROOT, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(logDir, `bulk-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify({ createdAt: new Date().toISOString(), results }, null, 2));
  return file;
}

async function runAccountSession(options) {
  const accountLabel = options.credentials.label || options.credentials.id || options.credentials.username;
  const logPrefix = options.concurrent ? `[${accountLabel}] ` : '';
  const closeExisting = async () => {
    if (options.existingSession?.browserContext) {
      await options.existingSession.browserContext.close().catch(() => {});
    }
  };

  if (options.accountTotal && !options.concurrent) {
    console.log(`\n=== Tài khoản [${options.accountIndex}/${options.accountTotal}]: ${accountLabel} (${options.credentials.username}) ===`);
  } else if (options.accountTotal) {
    console.log(`${logPrefix}Bắt đầu phiên [${options.accountIndex}/${options.accountTotal}] (${options.credentials.username})`);
  }

  const accountCache = loadAccountCache(options.credentials.username);
  const allCached = !options.force && options.links.every(url => {
    const testId = testIdFromUrl(url);
    return !!testId && !!accountCache.data.tests?.[testId]?.completed;
  });
  if (allCached) {
    await closeExisting();
    return options.links.map((url, index) => {
      const testId = testIdFromUrl(url);
      const cached = accountCache.data.tests[testId];
      console.log(`${logPrefix}[${index + 1}/${options.links.length}] SKIP ${testId}: đã làm theo cache${cached.score !== null ? ` (${cached.score} điểm)` : ''}.`);
      return {
        ...(options.credentials.label || options.credentials.id ? { accountAlias: options.credentials.label || options.credentials.id } : {}),
        accountKey: accountCache.key.slice(0, 12),
        url,
        ok: true,
        skipped: true,
        reason: 'account-cache',
        score: cached.score ?? null
      };
    });
  }
  const preScanDone = !options.force && options.links.every(url => {
    const testId = testIdFromUrl(url);
    return !!testId && !!options.preScanStatus?.get(testId)?.inaccessible;
  });
  if (preScanDone) {
    await closeExisting();
    return options.links.map((url, index) => {
      const testId = testIdFromUrl(url);
      const st = options.preScanStatus.get(testId);
      console.log(`${logPrefix}[${index + 1}/${options.links.length}] LỖI/BỎ QUA (từ quét trước): ${st.message || 'Không thể truy cập vào bài tập'}.`);
      return {
        ...(options.credentials.label || options.credentials.id ? { accountAlias: options.credentials.label || options.credentials.id } : {}),
        accountKey: accountCache.key.slice(0, 12),
        url,
        ok: false,
        inaccessible: true,
        error: st.message || 'Không thể truy cập vào bài tập'
      };
    });
  }
  if ((options.exportPromptOnly || (options.mode === 'prompt' && !process.stdin.isTTY && !options.stdinPrompt))
      && options.links.every(url => options.exportedPromptTests?.has(testIdFromUrl(url)))) {
    await closeExisting();
    return options.links.map((url, index) => {
      const testId = testIdFromUrl(url);
      console.log(`${logPrefix}[${index + 1}/${options.links.length}] SKIP: đã xuất prompt cho bài ${testId} ở tài khoản trước.`);
      return {
        ...(options.credentials.label || options.credentials.id ? { accountAlias: options.credentials.label || options.credentials.id } : {}),
        accountKey: accountCache.key.slice(0, 12),
        url,
        ok: true,
        skipped: true,
        reason: 'prompt-already-exported'
      };
    });
  }

  let ownBrowser = null;
  let browserContext = options.existingSession?.browserContext || null;
  let page = options.existingSession?.page || null;

  if (!page) {
    if (options.sharedBrowser) {
      browserContext = await options.sharedBrowser.createBrowserContext();
      page = await browserContext.newPage();
    } else {
      ownBrowser = await puppeteer.launch({
        executablePath: options.executablePath,
        headless: options.headless,
        defaultViewport: null,
        args: options.headless ? [] : ['--start-maximized']
      });
      page = await ownBrowser.newPage();
    }
    await page.evaluateOnNewDocument(INJECT_SOURCE);
  }

  const results = [];
  const context = {
    answerBank: options.answerBank,
    apiKeys: options.apiKeys,
    models: options.models,
    credentials: { username: options.credentials.username, password: options.credentials.password },
    accountCache,
    preScanStatus: options.preScanStatus || null,
    exportedPromptTests: options.exportedPromptTests || null,
    solveCoordinator: options.solveCoordinator || null,
    stdinCoordinator: options.stdinCoordinator || null,
    reusedSession: !!options.existingSession,
    logPrefix,
    pasteAsked: new Set(),
    submit: options.submit,
    submissionTargets: options.submissionTargets,
    force: !!options.force,
    noPaste: !!options.noPaste,
    mode: options.mode || 'ask',
    exportPromptOnly: !!options.exportPromptOnly,
    stdinPrompt: !!options.stdinPrompt,
    apiTimeoutMs: options.apiTimeoutMs || 90000,
    difficultyMode: options.difficultyMode || 'auto',
    tokenBudget: options.tokenBudget || null,
    difficultyApiWarned: false,
    loginVerified: false,
    index: 0,
    total: options.links.length
  };
  let loginError = null;

  try {
    for (let index = 0; index < options.links.length; index++) {
      context.index = index + 1;
      let releaseSlot = options.workGate ? await options.workGate.acquire() : null;
      context.releaseWork = async () => {
        if (!releaseSlot) return;
        const release = releaseSlot;
        releaseSlot = null;
        release();
      };
      try {
        const res = await processTest(page, options.links[index], context);
        if (res.reason === 'prompt-exported') {
          const tid = testIdFromUrl(options.links[index]);
          if (tid && options.exportedPromptTests) options.exportedPromptTests.add(tid);
        }
        results.push(res);
        appendRunMatchReport(res, accountCache);
      } catch (error) {
        console.error(`${logPrefix}  LỖI: ${error.message}`);
        if (error.report) exportMatchReport(error.report);
        if (/đăng nhập/i.test(error.message)) loginError = error.message;
        const failure = { url: options.links[index], ok: false, error: error.message, finalUrl: page.url() };
        results.push(failure);
        appendRunMatchReport(failure, accountCache);
      } finally {
        await context.releaseWork();
      }
    }
    context.releaseWork = null;
  } finally {
    if (browserContext) await browserContext.close().catch(() => {});
    if (ownBrowser) await ownBrowser.close().catch(() => {});
  }

  if (options.fromVault && !options.deferVaultUpdate && (context.loginVerified || loginError)) {
    try {
      accountVault.updateAccountStatus(options.credentials.username, {
        lastLoginAt: new Date().toISOString(),
        lastLoginOk: context.loginVerified && !loginError,
        lastError: loginError
      }, { vaultFile: options.vaultFile });
    } catch (_vaultStatusError) {}
  }

  const finalResults = results.map(result => ({
    ...(options.credentials.label || options.credentials.id ? { accountAlias: options.credentials.label || options.credentials.id } : {}),
    accountKey: accountCache.key.slice(0, 12),
    ...result
  }));
  if (options.deferVaultUpdate && (context.loginVerified || loginError)) {
    Object.defineProperty(finalResults, '_vaultStatusUpdate', {
      value: {
        username: options.credentials.username,
        patch: {
          lastLoginAt: new Date().toISOString(),
          lastLoginOk: context.loginVerified && !loginError,
          lastError: loginError
        }
      },
      enumerable: false
    });
  }
  return finalResults;
}

async function selectInteractiveVaultAccounts(vaultOptions) {
  const accounts = accountVault.listAccounts(vaultOptions);
  if (!accounts.length) return null;
  console.log('\nKho tài khoản đã mã hóa:');
  console.log('  [0] Chạy tất cả tài khoản đang bật');
  accounts.forEach((acc, index) => {
    const tag = acc.enabled === false ? ' [TẮT]' : '';
    console.log(`  [${index + 1}] ${acc.label} (${acc.username})${tag}`);
  });
  console.log('  [M] Nhập tài khoản thủ công');
  const choice = await askLine('Chọn: ');
  const trimmed = choice.trim().toLowerCase();
  if (trimmed === 'm' || !trimmed) return null;
  if (trimmed === '0' || trimmed === 'all') {
    return accountVault.resolveAccounts([], { ...vaultOptions, all: true });
  }
  const indices = trimmed.split(/[,\s]+/).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= accounts.length);
  if (!indices.length) return null;
  const selectors = indices.map(n => accounts[n - 1].username);
  return accountVault.resolveAccounts(selectors, vaultOptions);
}

function effectiveBatchConcurrency(args = {}, accountCount = 1) {
  const count = Math.max(1, Number(accountCount) || 1);
  const requested = Math.max(1, Number(args?.concurrency) || 1);
  return Math.min(requested, count);
}

async function main() {
  const rawArgs = parseArgs(process.argv.slice(2));
  const runnerConfig = loadRunnerConfig(rawArgs.configFile);
  const args = resolveRunnerOptions(rawArgs, runnerConfig);
  const links = args.urls.length ? validateLinks(args.urls, '--url') : readLinks(args.links);
  const answerBank = loadAnswerBank(answerFilesFromArgs(args));
  const geminiArgs = args.configFile ? { ...args, geminiConfigs: [...args.geminiConfigs, args.configFile] } : args;
  const geminiPool = loadGeminiPool(geminiArgs);
  const apiKeys = geminiPool.keys;
  const models = process.env.GEMINI_MODELS
    ? uniqueStrings(String(process.env.GEMINI_MODELS).split(','))
    : uniqueStrings(geminiPool.models.concat(DEFAULT_MODELS));
  const executablePath = chromeExecutable();
  if (!executablePath) throw new Error('Không tìm thấy Chrome hoặc Edge. Có thể đặt biến CHROME_PATH.');

  console.log(`Onluyen Bulk Runner · ${links.length} bài · ${args.submit ? 'TỰ NỘP BÀI' : 'DRY-RUN'} · Mode: ${args.mode} · ${args.headless ? 'Headless' : 'Headed'} · Song song: ${args.concurrency} luồng`);
  console.log(`Answer bank: ${answerBank.length} đáp án. Mật khẩu và API key không được ghi vào log.`);
  console.log(`Gemini key pool: ${apiKeys.length} key · ${models.length} model${geminiPool.loadedConfigs ? ` · ${geminiPool.loadedConfigs} config ngoài` : ''}.`);
  const allResults = [];
  const vaultOptions = args.vaultFile ? { vaultFile: args.vaultFile } : {};

  let batchAccounts = null;
  if (args.allAccounts || args.accounts.length) {
    batchAccounts = accountVault.resolveAccounts(args.accounts, { ...vaultOptions, all: args.allAccounts });
  } else if (!(process.env.ONLUYEN_USERNAME && process.env.ONLUYEN_PASSWORD)
    && accountVault.vaultExists(vaultOptions)
    && process.stdin.isTTY) {
    batchAccounts = await selectInteractiveVaultAccounts(vaultOptions);
  }

  if (batchAccounts?.length) {
    const sharedBrowser = await puppeteer.launch({
      executablePath,
      headless: args.headless,
      defaultViewport: null,
      args: args.headless ? [] : ['--start-maximized']
    });
    const sessionsByAccount = new Map();

    try {
      let scanReport = { statusByAccount: new Map(), pendingTestIds: new Set(), sessionsByAccount };
      if (args.scanOnly || (args.prescan && batchAccounts.length > 1)) {
        scanReport = await prescanAccountsForHistory({
          accounts: batchAccounts,
          links,
          answerBank,
          sharedBrowser,
          concurrency: args.prescanConcurrency,
          keepSessions: !args.scanOnly,
          executablePath,
          headless: args.headless,
          force: args.force,
          vaultFile: args.vaultFile,
          scanOnly: args.scanOnly
        });
        if (args.scanOnly) {
          console.log('\nHoàn tất chế độ quét trước (--scan-only). Chưa mở hay nộp bài mới nào.');
          return;
        }
      }

      const exportedPromptTests = new Set();
      const tokenBudget = createTokenBudget();
      const solveCoordinator = createSolveCoordinator();
      const stdinCoordinator = createSolveCoordinator();
      const effectiveConcurrency = effectiveBatchConcurrency(args, batchAccounts.length);
      const parallelAccounts = batchAccounts.length > 1;
      const workGate = parallelAccounts ? createWorkGate(effectiveConcurrency) : null;
      if (parallelAccounts) {
        console.log(`\n[Pipeline] Chạy song song ${batchAccounts.length} tài khoản (${effectiveConcurrency} slot xử lý đồng thời; chờ nộp không giữ slot), chung trình duyệt & lock giải đề...`);
      }

      const sessionLists = await Promise.all(batchAccounts.map(async (credentials, i) => {
        const key = credentials.username.toLowerCase();
        const existingSession = scanReport.sessionsByAccount.get(key) || null;
        if (existingSession) scanReport.sessionsByAccount.delete(key);
        const sessionResults = await runAccountSession({
          links,
          answerBank,
          apiKeys,
          models,
          credentials,
          fromVault: true,
          deferVaultUpdate: parallelAccounts,
          vaultFile: args.vaultFile,
          sharedBrowser,
          existingSession,
          solveCoordinator,
          stdinCoordinator,
          workGate,
          concurrent: parallelAccounts,
          preScanStatus: scanReport.statusByAccount.get(key) || null,
          exportedPromptTests,
          executablePath,
          headless: args.headless,
          submit: args.submit,
          submissionTargets: args.submissionTargets,
          force: args.force,
          noPaste: args.noPaste,
          mode: args.mode,
          exportPromptOnly: args.exportPromptOnly,
          stdinPrompt: args.stdinPrompt,
          difficultyMode: args.difficultyMode,
          tokenBudget,
          apiTimeoutMs: args.apiTimeoutMs,
          accountIndex: i + 1,
          accountTotal: batchAccounts.length
        });
        const doneCount = sessionResults.filter(result => result.ok && !result.skipped).length;
        const skipCount = sessionResults.filter(result => result.skipped).length;
        console.log(`${parallelAccounts ? `[${credentials.label || credentials.username}] ` : ''}Hoàn tất ${doneCount}/${sessionResults.length} bài${skipCount ? ` (${skipCount} bỏ qua)` : ''}.`);
        return sessionResults;
      }));

      for (const sessionResults of sessionLists) {
        allResults.push(...sessionResults);
        if (sessionResults._vaultStatusUpdate) {
          try {
            accountVault.updateAccountStatus(
              sessionResults._vaultStatusUpdate.username,
              sessionResults._vaultStatusUpdate.patch,
              vaultOptions
            );
          } catch (_vaultStatusErr) {}
        }
      }
    } finally {
      for (const sess of sessionsByAccount.values()) {
        await sess.browserContext?.close().catch(() => {});
      }
      await sharedBrowser.close().catch(() => {});
    }
  } else {
    let useEnvironmentCredentials = true;
    const tokenBudget = createTokenBudget();

    while (true) {
      const credentials = await askCredentials(useEnvironmentCredentials);
      useEnvironmentCredentials = false;
      const sessionResults = await runAccountSession({
        links,
        answerBank,
        apiKeys,
        models,
        credentials,
        executablePath,
        headless: args.headless,
        submit: args.submit,
        submissionTargets: args.submissionTargets,
        force: args.force,
        noPaste: args.noPaste,
        mode: args.mode,
        exportPromptOnly: args.exportPromptOnly,
        stdinPrompt: args.stdinPrompt,
        difficultyMode: args.difficultyMode,
        tokenBudget,
        apiTimeoutMs: args.apiTimeoutMs
      });
      allResults.push(...sessionResults);
      const doneCount = sessionResults.filter(result => result.ok && !result.skipped).length;
      const skipCount = sessionResults.filter(result => result.skipped).length;
      console.log(`\nTài khoản hiện tại hoàn tất ${doneCount}/${sessionResults.length} bài${skipCount ? ` (${skipCount} bỏ qua)` : ''}.`);

      if (!process.stdin.isTTY) break;
      const next = await askLine('\n[1] Làm tiếp với tài khoản khác\n[2] Thoát\nChọn: ');
      if (next.trim() !== '1') break;
    }
  }

  const logFile = writeLog(allResults);
  const doneCount = allResults.filter(result => result.ok && !result.skipped).length;
  const skipCount = allResults.filter(result => result.skipped).length;
  const failedCount = allResults.filter(result => !result.ok).length;
  console.log(`\nTổng cộng ${doneCount}/${allResults.length} lượt bài thành công${skipCount ? ` (${skipCount} bỏ qua)` : ''}. Log: ${logFile}`);
  if (failedCount > 0) process.exitCode = 1;
}

module.exports = {
  parseArgs,
  loadRunnerConfig,
  resolveRunnerOptions,
  runWithConcurrency,
  createWorkGate,
  createSolveCoordinator,
  effectiveBatchConcurrency,
  sameUrlPath,
  validateLinks,
  chromeExecutable,
  askLine,
  askHidden,
  waitForRouteToSettle,
  isLoginPage,
  cleanText,
  comparable,
  keysAndModelsFromGeminiConfig,
  loadGeminiPool,
  parseJsonArray,
  parseApiQuestions,
  getQuestions,
  prepareExam,
  buildPrompt,
  geminiImageParts,
  validateAndEnrichAnswers,
  matchBankAnswers,
  enterTest,
  submitTest,
  login,
  testIdFromUrl,
  historyUrlForTest,
  fetchTestScoreFromPage,
  inspectTestStatus,
  readResultScore,
  readPostSubmitResult,
  extractHistoryResultFromPage,
  extractHistoryAnswersFromPage,
  prescanAccountsForHistory,
  mergeAnswerLists,
  isExportOnlyPrompt,
  copyTextToClipboard,
  askExternalAnswerPayload,
  exportPromptForExternalAI,
  exportPromptImages,
  exportPromptAudios,
  callGemini,
  runAnswers,
  runAccountSession,
  resolveQuestionDifficulties,
  loadTestCache,
  saveTestCache,
  loadAccountCache,
  markAccountCompleted
};

if (require.main === module) {
  main().catch(error => {
    if (error.report) {
      exportMatchReport(error.report);
    }
    console.error(`LỖI: ${error.message}`);
    process.exitCode = 1;
  });
}
