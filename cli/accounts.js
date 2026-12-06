#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');
const accountVault = require('./account-vault');
const bulkRunner = require('./bulk-runner');

function printHelp() {
  console.log([
    'OnluyenKit Multi-Account Manager (mã hóa AES-256-GCM)',
    '',
    'Cách dùng:',
    '  node cli/accounts.js list [--vault <file>]',
    '  node cli/accounts.js add [--user <email>] [--pass <pw>] [--alias <name>] [--site <url>] [--note <text>]',
    '  node cli/accounts.js import [<file> | --stdin] [--vault <file>]',
    '  node cli/accounts.js remove <alias|username> [--vault <file>]',
    '  node cli/accounts.js enable <alias|username> [--vault <file>]',
    '  node cli/accounts.js disable <alias|username> [--vault <file>]',
    '  node cli/accounts.js verify [--account <a,b> | --all] [--headed | --headless] [--concurrency <N>] [--config <file>] [--vault <file>]',
    '  node cli/accounts.js rekey [--mode dpapi|scrypt|keyfile] [--vault <file>]',
    '',
    'Ghi chú:',
    '  - Mặc định trên Windows dùng Windows DPAPI (CurrentUser) + AES-256-GCM.',
    '  - Có thể đặt ONLUYEN_VAULT_PASSWORD để mã hóa bằng scrypt passphrase.',
    '  - Kho mặc định nằm ở vault/accounts.enc.json (đã loại trừ trong .gitignore).'
  ].join('\n'));
}

function parseAccountCliArgs(argv) {
  const positionals = [];
  const opts = {
    vaultFile: null,
    configFile: null,
    user: null,
    pass: null,
    alias: null,
    site: null,
    note: null,
    stdin: false,
    all: false,
    accounts: [],
    headless: null,
    concurrency: null,
    mode: null,
    passphrase: null,
    newPassphrase: null
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--vault') opts.vaultFile = argv[++i];
    else if (arg === '--config') opts.configFile = argv[++i];
    else if (arg === '--user' || arg === '--username') opts.user = argv[++i];
    else if (arg === '--pass' || arg === '--password') opts.pass = argv[++i];
    else if (arg === '--alias' || arg === '--label') opts.alias = argv[++i];
    else if (arg === '--site') opts.site = argv[++i];
    else if (arg === '--note') opts.note = argv[++i];
    else if (arg === '--stdin') opts.stdin = true;
    else if (arg === '--all' || arg === '--all-accounts') opts.all = true;
    else if (arg === '--account') opts.accounts.push(...String(argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean));
    else if (arg === '--headed') opts.headless = false;
    else if (arg === '--headless') opts.headless = true;
    else if (arg === '--concurrency' || arg === '-j') {
      const n = Number(argv[++i]);
      opts.concurrency = Number.isFinite(n) && n >= 1 ? Math.min(8, Math.floor(n)) : 1;
    }
    else if (arg === '--mode') opts.mode = argv[++i];
    else if (arg === '--passphrase') opts.passphrase = argv[++i];
    else if (arg === '--new-passphrase') opts.newPassphrase = argv[++i];
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else positionals.push(arg);
  }

  return { command: (positionals[0] || 'list').toLowerCase(), rest: positionals.slice(1), opts };
}

function vaultOptsFrom(opts) {
  return {
    ...(opts.vaultFile ? { vaultFile: opts.vaultFile } : {}),
    ...(opts.passphrase ? { passphrase: opts.passphrase } : {})
  };
}

function formatTable(accounts) {
  if (!accounts.length) {
    console.log('Kho tài khoản hiện đang trống. Dùng `node cli/accounts.js add` hoặc `import` để thêm.');
    return;
  }
  console.log(`Tổng cộng ${accounts.length} tài khoản:\n`);
  accounts.forEach((acc, index) => {
    const status = acc.enabled === false ? 'TẮT' : 'BẬT';
    const loginState = acc.lastLoginOk === true
      ? `OK (${acc.lastLoginAt ? acc.lastLoginAt.slice(0, 19).replace('T', ' ') : ''})`
      : acc.lastLoginOk === false
        ? `LỖI${acc.lastError ? `: ${acc.lastError}` : ''}`
        : 'Chưa kiểm tra';
    const parts = [
      `[${index + 1}]`,
      acc.label,
      `<${acc.username}>`,
      acc.passwordMask || '••••••••',
      `[${status}]`,
      loginState
    ];
    if (acc.note) parts.push(`(${acc.note})`);
    console.log(' ', parts.join(' · '));
  });
}

async function readStdinAll() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleAdd(opts) {
  const vaultOpts = vaultOptsFrom(opts);
  const username = opts.user || await bulkRunner.askLine('Tên đăng nhập / Email Onluyen: ');
  const password = opts.pass || await bulkRunner.askHidden('Mật khẩu (ẩn khi nhập): ');
  const alias = opts.alias || (process.stdin.isTTY && !opts.user ? await bulkRunner.askLine('Tên gợi nhớ / Alias (Enter để tự tạo): ') : '');
  const site = opts.site || accountVault.DEFAULT_SITE;
  const note = opts.note ?? '';
  const res = accountVault.upsertAccount({ username, password, label: alias || undefined, site, note }, vaultOpts);
  const acc = res.result.account;
  console.log(`Đã ${res.result.action === 'updated' ? 'cập nhật' : 'lưu'} tài khoản "${acc.label}" (${acc.username}) vào ${path.relative(process.cwd(), res.vaultFile)} [${res.keyProtection}].`);
}

async function handleImport(rest, opts) {
  const vaultOpts = vaultOptsFrom(opts);
  let rawText = '';
  if (opts.stdin || !rest[0]) {
    if (process.stdin.isTTY && !rest[0]) {
      console.log('Dán danh sách tài khoản (hỗ trợ block Account name/Site/Password hoặc user|pass), nhấn Ctrl+Z rồi Enter (Windows) hoặc Ctrl+D để kết thúc:');
    }
    rawText = await readStdinAll();
  } else {
    const filePath = path.resolve(process.cwd(), rest[0]);
    if (!fs.existsSync(filePath)) throw new Error(`Không tìm thấy file: ${filePath}`);
    rawText = fs.readFileSync(filePath, 'utf8');
  }
  const parsed = accountVault.parseAccountBlocks(rawText);
  if (!parsed.length) throw new Error('Không đọc được bản ghi tài khoản nào từ dữ liệu đầu vào.');
  const res = accountVault.upsertAccounts(parsed, vaultOpts);
  console.log(`Đã nhập ${res.results.length} tài khoản vào ${path.relative(process.cwd(), res.vaultFile)} [${res.keyProtection}]:`);
  for (const item of res.results) {
    console.log(`  - ${item.action === 'updated' ? 'Cập nhật' : 'Thêm mới'}: ${item.account.label} (${item.account.username})`);
  }
}

async function handleVerify(opts) {
  const vaultOpts = vaultOptsFrom(opts);
  const runnerConfig = bulkRunner.loadRunnerConfig(opts.configFile);
  const headless = typeof opts.headless === 'boolean'
    ? opts.headless
    : (typeof runnerConfig.headless === 'boolean' ? runnerConfig.headless : true);
  const cfgConcurrency = Number(runnerConfig.prescanConcurrency ?? runnerConfig.concurrency);
  const concurrency = opts.concurrency
    || (Number.isFinite(cfgConcurrency) && cfgConcurrency >= 1 ? Math.min(8, Math.floor(cfgConcurrency)) : 3);
  const useAll = opts.all || !opts.accounts.length;
  const accounts = accountVault.resolveAccounts(opts.accounts, { ...vaultOpts, all: useAll, includeDisabled: !useAll });
  const executablePath = bulkRunner.chromeExecutable();
  if (!executablePath) throw new Error('Không tìm thấy Chrome hoặc Edge. Có thể đặt biến CHROME_PATH.');

  console.log(`Kiểm tra đăng nhập ${accounts.length} tài khoản (${headless ? 'headless' : 'headed'} · ${Math.min(concurrency, accounts.length)} luồng song song)...`);
  const browser = await puppeteer.launch({
    executablePath,
    headless,
    defaultViewport: null,
    args: headless ? [] : ['--start-maximized']
  });

  const startedAt = Date.now();
  const statusUpdates = [];
  let passed = 0;
  try {
    await bulkRunner.runWithConcurrency(accounts, concurrency, async (account, i) => {
      const browserContext = await browser.createBrowserContext();
      const page = await browserContext.newPage();
      const targetUrl = account.site || accountVault.DEFAULT_SITE;
      try {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await bulkRunner.waitForRouteToSettle(page);
        await bulkRunner.login(page, { username: account.username, password: account.password });
        await bulkRunner.waitForRouteToSettle(page);
        if (await bulkRunner.isLoginPage(page)) {
          throw new Error('Trang vẫn ở màn hình đăng nhập sau khi gửi thông tin.');
        }
        const landedUrl = page.url();
        statusUpdates.push({
          username: account.username,
          patch: { lastLoginAt: new Date().toISOString(), lastLoginOk: true, lastError: null }
        });
        passed++;
        console.log(`  [${i + 1}/${accounts.length}] ${account.label} (${account.username}): OK -> ${landedUrl}`);
      } catch (error) {
        statusUpdates.push({
          username: account.username,
          patch: { lastLoginAt: new Date().toISOString(), lastLoginOk: false, lastError: error.message }
        });
        console.error(`  [${i + 1}/${accounts.length}] ${account.label} (${account.username}): LỖI - ${error.message}`);
      } finally {
        await browserContext.close().catch(() => {});
      }
    });
  } finally {
    await browser.close();
  }

  for (const item of statusUpdates) {
    accountVault.updateAccountStatus(item.username, item.patch, vaultOpts);
  }
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\nKết quả kiểm tra đăng nhập: ${passed}/${accounts.length} tài khoản thành công (${elapsedSec}s).`);
  if (passed !== accounts.length) process.exitCode = 1;
}

async function handleRekey(opts) {
  const vaultOpts = vaultOptsFrom(opts);
  const mode = opts.mode || (process.platform === 'win32' ? 'dpapi' : 'keyfile');
  let newPassphrase = opts.newPassphrase;
  if (mode === 'scrypt' && !newPassphrase) {
    newPassphrase = await bulkRunner.askHidden('Mật khẩu chính mới cho kho tài khoản: ');
    const confirm = await bulkRunner.askHidden('Nhập lại mật khẩu chính mới: ');
    if (newPassphrase !== confirm) throw new Error('Mật khẩu nhập lại không khớp.');
  }
  const saved = accountVault.rekeyVault({
    ...vaultOpts,
    newMode: mode,
    ...(newPassphrase !== undefined ? { newPassphrase } : {})
  });
  console.log(`Đã đổi khóa kho tài khoản ${path.relative(process.cwd(), saved.vaultFile)} sang chế độ [${saved.keyProtection}].`);
}

async function main() {
  const { command, rest, opts } = parseAccountCliArgs(process.argv.slice(2));
  if (opts.help || command === 'help') {
    printHelp();
    return;
  }

  const vaultOpts = vaultOptsFrom(opts);

  if (command === 'list' || command === 'ls') {
    const accounts = accountVault.listAccounts(vaultOpts);
    formatTable(accounts);
    return;
  }
  if (command === 'add') {
    await handleAdd(opts);
    return;
  }
  if (command === 'import') {
    await handleImport(rest, opts);
    return;
  }
  if (command === 'remove' || command === 'rm' || command === 'delete') {
    const selector = rest[0] || opts.accounts[0];
    if (!selector) throw new Error('Thiếu alias hoặc username cần xóa.');
    const removed = accountVault.removeAccount(selector, vaultOpts);
    console.log(`Đã xóa tài khoản "${removed.label}" (${removed.username}).`);
    return;
  }
  if (command === 'enable' || command === 'disable') {
    const selector = rest[0] || opts.accounts[0];
    if (!selector) throw new Error(`Thiếu alias hoặc username cần ${command === 'enable' ? 'bật' : 'tắt'}.`);
    const updated = accountVault.setAccountEnabled(selector, command === 'enable', vaultOpts);
    console.log(`Đã ${command === 'enable' ? 'bật' : 'tắt'} tài khoản "${updated.label}" (${updated.username}).`);
    return;
  }
  if (command === 'verify' || command === 'check') {
    await handleVerify(opts);
    return;
  }
  if (command === 'rekey') {
    await handleRekey(opts);
    return;
  }

  throw new Error(`Lệnh không hợp lệ: ${command}. Dùng --help để xem hướng dẫn.`);
}

module.exports = {
  parseAccountCliArgs
};

if (require.main === module) {
  main().catch(error => {
    console.error(`LỖI: ${error.message}`);
    process.exitCode = 1;
  });
}
