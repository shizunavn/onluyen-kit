#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');
const accountVault = require('./account-vault');
const bulkRunner = require('./bulk-runner');
const scoreUtils = require('./score-utils');

const ROOT = path.resolve(__dirname, '..');
const PENDING_LOG_URL = 'https://app.onluyen.vn/school/student/assignment';

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_error) {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmpFile = `${file}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmpFile, JSON.stringify(value, null, 2));
  fs.renameSync(tmpFile, file);
}

function scoreKey(alias, testId) {
  return `${alias}\u0000${testId}`;
}

function collectPendingTargets(root, options = {}) {
  const logsDir = path.join(root, 'logs');
  let names = [];
  try {
    names = fs.readdirSync(logsDir).filter(name => scoreUtils.LOG_NAME_RE.test(name));
  } catch (_error) {
    return { entries: [], byAccountAlias: new Map() };
  }
  if (Array.isArray(options.logNames) && options.logNames.length) {
    const allowed = new Set(options.logNames.map(name => String(name).trim()).filter(name => scoreUtils.LOG_NAME_RE.test(name)));
    names = names.filter(name => allowed.has(name));
  }
  names.sort();

  const entries = [];
  const byAccountAlias = new Map();
  for (const logName of names) {
    const data = readJson(path.join(logsDir, logName));
    if (!data || !Array.isArray(data.results)) continue;
    data.results.forEach((row, index) => {
      if (!scoreUtils.isPendingScoreRow(row)) return;
      const testId = scoreUtils.testIdFromValue(row.testId || row.url);
      const accountAlias = String(row.accountAlias || row.account || row.label || row.alias || '').trim();
      if (!testId || !accountAlias) return;
      entries.push({ logName, index, testId, accountAlias, url: row.url || null });
      if (!byAccountAlias.has(accountAlias)) byAccountAlias.set(accountAlias, new Set());
      byAccountAlias.get(accountAlias).add(testId);
    });
  }
  return { entries, byAccountAlias };
}

function applyScoreUpdates(root, entries, resolved, accountsByAlias = new Map()) {
  const updatesByLog = new Map();
  const updatesByAccount = new Map();
  const accountLookup = accountsByAlias instanceof Map ? accountsByAlias : new Map(Object.entries(accountsByAlias || {}));

  for (const entry of entries) {
    const score = resolved instanceof Map
      ? resolved.get(scoreKey(entry.accountAlias, entry.testId))
      : resolved && resolved[scoreKey(entry.accountAlias, entry.testId)];
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;

    if (!updatesByLog.has(entry.logName)) updatesByLog.set(entry.logName, []);
    updatesByLog.get(entry.logName).push({ index: entry.index, score });

    const account = accountLookup.get(entry.accountAlias);
    if (account && account.username) {
      if (!updatesByAccount.has(account.username)) updatesByAccount.set(account.username, new Map());
      updatesByAccount.get(account.username).set(entry.testId, { score, url: entry.url });
    }
  }

  let updatedRows = 0;
  for (const [logName, updates] of updatesByLog) {
    const file = path.join(root, 'logs', logName);
    const data = readJson(file);
    if (!data || !Array.isArray(data.results)) continue;
    let changed = false;
    for (const update of updates) {
      const row = data.results[update.index];
      if (!row || (row.score != null && row.score !== '')) continue;
      row.score = update.score;
      if (row.gradingPending === true) row.gradingPending = false;
      changed = true;
      updatedRows += 1;
    }
    if (changed) writeJsonAtomic(file, data);
  }

  let updatedCaches = 0;
  for (const [username, tests] of updatesByAccount) {
    const file = path.join(root, 'cache', 'accounts', `${scoreUtils.accountCacheKey(username)}.json`);
    const data = readJson(file);
    if (!data || typeof data !== 'object') continue;
    data.tests ||= {};
    let changed = false;
    for (const [testId, info] of tests) {
      const previous = data.tests[testId];
      if (previous && previous.score != null) continue;
      data.tests[testId] = {
        ...(previous && typeof previous === 'object' ? previous : {}),
        completed: true,
        score: info.score,
        url: previous?.url || info.url || null,
        completedAt: previous?.completedAt || new Date().toISOString()
      };
      changed = true;
    }
    if (changed) {
      writeJsonAtomic(file, data);
      updatedCaches += 1;
    }
  }

  return { updatedRows, updatedCaches };
}

function findAccountForAlias(accounts, alias) {
  const needle = String(alias || '').trim().toLowerCase();
  if (!needle) return null;
  return accounts.find(account => [account.label, account.id, account.username]
    .filter(Boolean)
    .some(value => String(value).trim().toLowerCase() === needle)) || null;
}

async function refreshPendingScores(options = {}) {
  const root = options.root || ROOT;
  const log = typeof options.log === 'function' ? options.log : message => console.log(message);
  const work = collectPendingTargets(root, { logNames: options.logNames });
  if (!work.entries.length) {
    log('Không có điểm nào đang chờ cập nhật.');
    return { updated: 0, pending: 0, updatedCaches: 0, failedAccounts: 0, entries: 0 };
  }

  const accounts = accountVault.resolveAccounts([], {
    all: true,
    ...(options.vaultFile ? { vaultFile: options.vaultFile } : {})
  });
  const accountsByAlias = new Map();
  const jobsByUsername = new Map();
  let skippedAliases = 0;

  for (const [alias, testIds] of work.byAccountAlias) {
    const account = findAccountForAlias(accounts, alias);
    if (!account) {
      skippedAliases += 1;
      log(`Bỏ qua "${alias}": không có tài khoản đang bật phù hợp trong kho.`);
      continue;
    }
    accountsByAlias.set(alias, account);
    if (!jobsByUsername.has(account.username)) {
      jobsByUsername.set(account.username, { account, aliases: new Set(), testIds: new Set(), pairs: [] });
    }
    const job = jobsByUsername.get(account.username);
    job.aliases.add(alias);
    for (const testId of testIds) {
      job.testIds.add(testId);
      job.pairs.push({ alias, testId });
    }
  }

  const jobs = Array.from(jobsByUsername.values());
  if (!jobs.length) {
    const pending = work.entries.length;
    log(`Kết quả cập nhật điểm: cập nhật=0 còn_chờ=${pending}.`);
    return { updated: 0, pending, updatedCaches: 0, failedAccounts: 0, entries: work.entries.length };
  }

  const executablePath = options.executablePath || bulkRunner.chromeExecutable();
  if (!executablePath) throw new Error('Không tìm thấy Chrome hoặc Edge. Có thể đặt biến CHROME_PATH.');
  const headless = options.headless !== false;
  const concurrency = Math.max(1, Math.min(4, Number(options.concurrency) || 2));
  const browser = options.browser || await puppeteer.launch({
    executablePath,
    headless,
    defaultViewport: null,
    args: headless ? [] : ['--start-maximized']
  });

  const resolved = new Map();
  let failedAccounts = 0;
  try {
    log(`Cập nhật điểm: ${work.entries.length} mục đang chờ ở ${jobs.length} tài khoản...`);
    await bulkRunner.runWithConcurrency(jobs, concurrency, async job => {
      const label = job.account.label || job.account.username;
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      try {
        await page.goto(PENDING_LOG_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await bulkRunner.waitForRouteToSettle(page);
        await bulkRunner.login(page, { username: job.account.username, password: job.account.password });
        await page.waitForFunction(() => !!localStorage.getItem('token'), { timeout: 10000 }).catch(() => {});
        if (await bulkRunner.isLoginPage(page)) {
          throw new Error('Trang vẫn ở màn hình đăng nhập sau khi gửi thông tin.');
        }
        const accountScores = new Map();
        for (const testId of job.testIds) {
          const result = await bulkRunner.fetchTestScoreFromPage(page, testId);
          if (result && result.score != null) {
            accountScores.set(testId, result.score);
            log(`  [${label}] ${testId}: ${result.score} điểm`);
          } else if (result) {
            log(`  [${label}] ${testId}: chưa có điểm (chờ chấm)`);
          } else {
            log(`  [${label}] ${testId}: chưa lấy được điểm từ API`);
          }
        }
        for (const { alias, testId } of job.pairs) {
          if (accountScores.has(testId)) {
            resolved.set(scoreKey(alias, testId), accountScores.get(testId));
          }
        }
      } catch (error) {
        failedAccounts += 1;
        log(`LỖI [${label}]: ${error.message}`);
      } finally {
        await context.close().catch(() => {});
      }
    });
  } finally {
    if (!options.browser) await browser.close().catch(() => {});
  }

  const { updatedRows, updatedCaches } = applyScoreUpdates(root, work.entries, resolved, accountsByAlias);
  const pending = Math.max(0, work.entries.length - updatedRows);
  log(`Kết quả cập nhật điểm: cập nhật=${updatedRows} còn_chờ=${pending}.`);
  return {
    updated: updatedRows,
    pending,
    updatedCaches,
    failedAccounts,
    skippedAliases,
    entries: work.entries.length
  };
}

function parseArgs(argv) {
  const options = { headless: true, concurrency: 2, logNames: [], vaultFile: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--headless') options.headless = true;
    else if (arg === '--headed') options.headless = false;
    else if (arg === '--concurrency' || arg === '-j') {
      const value = Number(argv[++index]);
      options.concurrency = Number.isFinite(value) && value >= 1 ? Math.min(4, Math.floor(value)) : 2;
    } else if (arg === '--log') {
      const value = argv[++index];
      if (!value) throw new Error('Thiếu giá trị cho --log.');
      options.logNames.push(...String(value).split(',').map(item => item.trim()).filter(Boolean));
    } else if (arg === '--vault') {
      const value = argv[++index];
      if (!value) throw new Error('Thiếu giá trị cho --vault.');
      options.vaultFile = value;
    } else if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else {
      throw new Error(`Tham số không hợp lệ: ${arg}`);
    }
  }
  return options;
}

function usage() {
  return [
    'OnluyenKit — cập nhật điểm còn thiếu từ API History',
    '',
    '  node cli/score-refresh.js [--headless|--headed] [--concurrency N] [--log <name,...>] [--vault <file>]',
    '',
    '  --log <name>    Chỉ xét các file log bulk-*.json được chỉ định (mặc định: tất cả).',
    '  --vault <file>  Đường dẫn file kho tài khoản mã hoá.',
    ''
  ].join('\n');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  const result = await refreshPendingScores({ ...options, root: ROOT });
  if (result.failedAccounts > 0) process.exitCode = 1;
}

module.exports = {
  ROOT,
  parseArgs,
  scoreKey,
  collectPendingTargets,
  applyScoreUpdates,
  refreshPendingScores
};

if (require.main === module) {
  main().catch(error => {
    console.error(`LỖI: ${error.message}`);
    process.exitCode = 1;
  });
}
