#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const childProcess = require('node:child_process');
const accountVault = require('./account-vault');
const bulkRunner = require('./bulk-runner');
const targets = require('./submission-targets');
const { parseArgs: parseThiExamArgs } = require('./thi-exam');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_FILE = path.join(ROOT, 'config.json');
const DEFAULT_LINKS_FILE = path.join(ROOT, 'bulk-tests.txt');

function askLine(label) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(label, value => {
    rl.close();
    resolve(value.trim());
  }));
}

async function askMultiline(promptText) {
  console.log(promptText);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const lines = [];
  let consecutiveBlanks = 0;
  return new Promise(resolve => {
    const finish = () => {
      rl.close();
      resolve(lines.join('\n'));
    };
    rl.on('line', line => {
      const trimmed = line.trim();
      if (/^END$/i.test(trimmed)) return finish();
      if (!trimmed) {
        consecutiveBlanks++;
        if (lines.length && consecutiveBlanks >= 2) return finish();
        lines.push(line);
        return;
      }
      consecutiveBlanks = 0;
      lines.push(line);
    });
    rl.on('close', () => resolve(lines.join('\n')));
  });
}

function parseNumberSelection(input, max, { defaultAll = false } = {}) {
  const trimmed = String(input ?? '').trim();
  const limit = Number(max);
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error('Giới hạn danh sách không hợp lệ.');
  }
  if (!trimmed) {
    return defaultAll ? Array.from({ length: limit }, (_, i) => i + 1) : [];
  }
  if (limit === 0) {
    throw new Error('Danh sách hiện đang trống.');
  }
  if (/^(all|tat\s*ca|tất\s*cả|\*)$/i.test(trimmed)) {
    return Array.from({ length: limit }, (_, i) => i + 1);
  }

  const tokens = trimmed.split(/[\s,;]+/).filter(Boolean);
  const selected = new Set();
  for (const token of tokens) {
    const rangeMatch = token.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start < 1 || end > limit || start > end) {
        throw new Error(`Khoảng chọn "${token}" không hợp lệ (hợp lệ: 1-${limit}).`);
      }
      for (let n = start; n <= end; n++) selected.add(n);
      continue;
    }
    if (/^\d+$/.test(token)) {
      const num = Number(token);
      if (num < 1 || num > limit) {
        throw new Error(`Số "${token}" nằm ngoài phạm vi 1-${limit}.`);
      }
      selected.add(num);
      continue;
    }
    throw new Error(`Lựa chọn "${token}" không hợp lệ. Chỉ nhập số từ 1 đến ${limit} (ví dụ: 1,3 hoặc 1-3).`);
  }
  return [...selected].sort((a, b) => a - b);
}

function parseLinksInput(raw) {
  const text = String(raw || '');
  const matches = text.match(/https:\/\/app\.onluyen\.vn\/[^\s<>"'`\])},;]+/gi) || [];
  const seen = new Set();
  const urls = [];
  for (const match of matches) {
    const cleaned = match.replace(/[.,;:!?]+$/, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'app.onluyen.vn') continue;
      if (!seen.has(cleaned)) {
        seen.add(cleaned);
        urls.push(cleaned);
      }
    } catch (_err) {}
  }
  return urls;
}

function buildBulkArgs(options = {}) {
  const argv = [];
  const urls = Array.isArray(options.urls) ? options.urls.map(s => String(s || '').trim()).filter(Boolean) : [];
  if (urls.length) {
    argv.push('--url', urls.join(','));
  } else {
    argv.push('--links', options.linksFile || 'bulk-tests.txt');
  }

  if (options.allAccounts) {
    argv.push('--all-accounts');
  } else if (Array.isArray(options.accounts) && options.accounts.length) {
    argv.push('--account', options.accounts.map(s => String(s || '').trim()).filter(Boolean).join(','));
  }

  if (options.scanOnly) {
    argv.push('--scan-only');
  } else {
    if (options.exportPromptOnly) {
      argv.push('--export-prompt-only');
    } else if (['api', 'prompt', 'ask'].includes(options.mode)) {
      argv.push('--mode', options.mode);
    }
    if (options.answersFile) {
      argv.push('--answers', String(options.answersFile).trim());
    }
    argv.push(options.submit ? '--submit' : '--dry-run');
    argv.push(...targets.targetArgs(options.submissionTargets));
    if (options.force) argv.push('--force');
    if (options.noPrescan) argv.push('--no-prescan');
  }

  if (options.headlessOverride === true) argv.push('--headless');
  else if (options.headlessOverride === false) argv.push('--headed');

  if (options.concurrency !== undefined && options.concurrency !== null) {
    const num = Number(options.concurrency);
    if (Number.isFinite(num) && num >= 1) {
      argv.push('--concurrency', String(Math.min(8, Math.floor(num))));
    }
  }

  return argv;
}

function readBulkLinks(linksFile = DEFAULT_LINKS_FILE) {
  if (!fs.existsSync(linksFile)) return [];
  return fs.readFileSync(linksFile, 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
}

function writeBulkLinks(links, linksFile = DEFAULT_LINKS_FILE) {
  fs.mkdirSync(path.dirname(linksFile), { recursive: true });
  const header = '# Danh sách link bài kiểm tra app.onluyen.vn (mỗi dòng 1 link)\n';
  const body = links.length ? `${links.join('\n')}\n` : '';
  const tmpFile = `${linksFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, `${header}${body}`, 'utf8');
  fs.renameSync(tmpFile, linksFile);
}

function saveRunnerConfig(patch = {}, configPath = DEFAULT_CONFIG_FILE) {
  let current = {};
  if (fs.existsSync(configPath)) {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      current = parsed;
    }
  }
  const merged = { ...current, ...patch };
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete merged[key];
  }
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const tmpFile = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpFile, configPath);
  return merged;
}

function runNodeScript(scriptRelPath, argv = []) {
  const displayArgs = argv.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
  console.log(`\n> node ${scriptRelPath}${displayArgs ? ` ${displayArgs}` : ''}\n`);

  if (typeof process.stdin.pause === 'function') {
    process.stdin.pause();
  }

  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(
      process.execPath,
      [path.join(ROOT, scriptRelPath), ...argv],
      { cwd: ROOT, stdio: 'inherit' }
    );
    const onSigint = () => {};
    process.on('SIGINT', onSigint);

    child.on('error', err => {
      process.off('SIGINT', onSigint);
      reject(err);
    });
    child.on('close', (code, signal) => {
      process.off('SIGINT', onSigint);
      resolve({ code: code ?? 0, signal: signal || null });
    });
  });
}

function safeListVault() {
  try {
    return { ok: true, accounts: accountVault.listAccounts() };
  } catch (error) {
    return { ok: false, accounts: [], error: error.message };
  }
}

function effectiveSettings() {
  let config = {};
  let configError = null;
  try {
    config = bulkRunner.loadRunnerConfig();
  } catch (error) {
    configError = error.message;
  }
  const resolved = bulkRunner.resolveRunnerOptions(bulkRunner.parseArgs([]), config);
  return {
    config,
    configError,
    headless: resolved.headless,
    concurrency: resolved.concurrency,
    prescanConcurrency: resolved.prescanConcurrency,
    prescan: resolved.prescan,
    mode: resolved.mode,
    submissionTargets: resolved.submissionTargets,
    apiTimeoutSec: Math.round(resolved.apiTimeoutMs / 1000)
  };
}

function printBanner() {
  const vaultInfo = safeListVault();
  const enabledCount = vaultInfo.accounts.filter(a => a.enabled !== false).length;
  const okCount = vaultInfo.accounts.filter(a => a.enabled !== false && a.lastLoginOk === true).length;
  const settings = effectiveSettings();
  const bulkLinks = readBulkLinks();

  const vaultText = vaultInfo.ok
    ? `${enabledCount}/${vaultInfo.accounts.length} tài khoản bật (${okCount} đã verify OK)`
    : `Chưa đọc được vault (${vaultInfo.error})`;
  const chromeText = settings.headless ? 'Ẩn Chrome (headless)' : 'Hiện Chrome (headed)';
  const prescanText = settings.prescan ? `BẬT (${settings.prescanConcurrency} luồng)` : 'TẮT';
  const modeLabels = { ask: 'Hỏi mỗi lần (ask)', api: 'Gemini API', prompt: 'Prompt AI ngoài' };

  console.log('\n============================================================');
  console.log('               ONLUYENKIT - MENU DIEU KHIEN');
  console.log('============================================================');
  console.log(`  Tài khoản : ${vaultText}`);
  console.log(`  Trình duyệt: ${chromeText} | Song song: ${settings.concurrency} luồng`);
  console.log(`  Pre-scan  : ${prescanText} | Chế độ mặc định: ${modeLabels[settings.mode] || settings.mode} | Timeout: ${settings.apiTimeoutSec}s`);
  console.log(`  bulk-tests: ${bulkLinks.length ? `${bulkLinks.length} link` : 'trống'}`);
  if (settings.configError) {
    console.log(`  Cảnh báo config.json: ${settings.configError}`);
  }
  console.log('------------------------------------------------------------');
}

function printNumberedAccounts(accounts) {
  if (!accounts.length) {
    console.log('  Kho tài khoản hiện đang trống.');
    return;
  }
  accounts.forEach((acc, index) => {
    const status = acc.enabled === false ? 'TẮT' : 'BẬT';
    const loginState = acc.lastLoginOk === true
      ? 'OK'
      : acc.lastLoginOk === false
        ? `LỖI${acc.lastError ? `: ${acc.lastError}` : ''}`
        : 'Chưa verify';
    const extra = acc.note ? ` (${acc.note})` : '';
    console.log(`  [${index + 1}] ${acc.label} <${acc.username}> | ${acc.passwordMask || '••••••••'} | ${status} | ${loginState}${extra}`);
  });
}

async function promptTargetLinks({ allowBulkFallback = true } = {}) {
  const savedLinks = readBulkLinks();
  while (true) {
    const hint = allowBulkFallback && savedLinks.length
      ? `Dán link bài tập app.onluyen.vn hoặc thi.onluyen.vn/exam-school/... (Enter để dùng ${savedLinks.length} link trong bulk-tests.txt, 0 để hủy): `
      : 'Dán link bài tập app.onluyen.vn hoặc thi.onluyen.vn/exam-school/... (0 để hủy): ';
    const raw = await askLine(hint);
    if (raw === '0') return null;
    if (!raw) {
      if (allowBulkFallback && savedLinks.length) {
        return { urls: [], linksFile: 'bulk-tests.txt', count: savedLinks.length };
      }
      console.log('  bulk-tests.txt đang trống. Hãy dán ít nhất 1 link https://app.onluyen.vn/... hoặc link thi.onluyen.vn/exam-school/...');
      continue;
    }
    if (isThiExamUrl(raw)) {
      return { thiUrl: raw, urls: [], linksFile: null, count: 1 };
    }
    const parsed = parseLinksInput(raw);
    if (!parsed.length) {
      console.log('  Không tìm thấy link https://app.onluyen.vn/... hoặc https://thi.onluyen.vn/exam-school/... hợp lệ. Vui lòng dán lại.');
      continue;
    }
    return { urls: parsed, linksFile: null, count: parsed.length };
  }
}

async function flowSolveExam() {
  const target = await promptTargetLinks({ allowBulkFallback: true });
  if (!target) return;
  if (target.thiUrl) {
    await flowThiExam(target.thiUrl);
    return;
  }

  const vaultInfo = safeListVault();
  if (!vaultInfo.ok) {
    console.log(`  Lỗi vault: ${vaultInfo.error}`);
    return;
  }
  const enabledAccounts = vaultInfo.accounts.filter(a => a.enabled !== false);
  if (!enabledAccounts.length) {
    console.log('  Chưa có tài khoản nào đang BẬT. Hãy vào mục [3] Quản lý tài khoản để thêm trước.');
    return;
  }

  console.log('\nTài khoản đang BẬT:');
  printNumberedAccounts(enabledAccounts);

  let selectedAccounts = [];
  let allAccounts = true;
  while (true) {
    const pick = await askLine(`Chọn tài khoản (Enter = tất cả ${enabledAccounts.length} acc, hoặc nhập số ví dụ 1,3 / 1-3, 0 để hủy): `);
    if (pick === '0') return;
    try {
      const indices = parseNumberSelection(pick, enabledAccounts.length, { defaultAll: true });
      if (indices.length === enabledAccounts.length) {
        allAccounts = true;
        selectedAccounts = [];
      } else {
        allAccounts = false;
        selectedAccounts = indices.map(i => enabledAccounts[i - 1].username);
      }
      break;
    } catch (error) {
      console.log(`  ${error.message}`);
    }
  }

  const settings = effectiveSettings();
  const defaultStrategy = settings.mode === 'api' ? '1' : settings.mode === 'prompt' ? '2' : '5';
  console.log('\nChọn chế độ giải đề (nếu chưa có đáp án cache/History):');
  console.log(`  [1] Tự động bằng Gemini API${defaultStrategy === '1' ? ' (mặc định)' : ''}`);
  console.log(`  [2] Xuất Prompt sang AI ngoài rồi dán JSON${defaultStrategy === '2' ? ' (mặc định)' : ''}`);
  console.log('  [3] Nạp file JSON đáp án có sẵn');
  console.log('  [4] Chỉ xuất Prompt ra file + Clipboard rồi thoát');
  console.log(`  [5] Theo config / hỏi khi thiếu${defaultStrategy === '5' ? ' (mặc định)' : ''}`);
  console.log('  [0] Quay lại');

  const strategyChoice = (await askLine(`Chọn [${defaultStrategy}]: `)) || defaultStrategy;
  if (strategyChoice === '0') return;

  let mode = 'ask';
  let exportPromptOnly = false;
  let answersFile = null;

  if (strategyChoice === '1') mode = 'api';
  else if (strategyChoice === '2') mode = 'prompt';
  else if (strategyChoice === '3') {
    const rawFile = await askLine('Nhập đường dẫn file JSON đáp án: ');
    if (!rawFile || rawFile === '0') return;
    answersFile = rawFile;
    mode = 'ask';
  } else if (strategyChoice === '4') {
    exportPromptOnly = true;
  } else {
    mode = settings.mode || 'ask';
  }

  let submit = false;
  let force = false;
  if (!exportPromptOnly) {
    console.log('\nChọn hành động:');
    console.log('  [1] Chạy thử & kiểm tra (KHÔNG nộp bài) [mặc định]');
    console.log('  [2] Nộp bài thật (--submit)');
    const actionChoice = (await askLine('Chọn [1]: ')) || '1';
    if (actionChoice === '0') return;
    if (actionChoice === '2') {
      const targetAccDesc = allAccounts ? `tất cả ${enabledAccounts.length} tài khoản` : `${selectedAccounts.length} tài khoản đã chọn`;
      const confirm = await askLine(`Xác nhận NỘP BÀI THẬT cho ${targetAccDesc} (${target.count} link)? Gõ y để tiếp tục: `);
      if (!/^y(es)?$/i.test(confirm)) {
        console.log('  Đã hủy nộp bài.');
        return;
      }
      submit = true;
    }

    const forceAns = await askLine('Làm lại cả tài khoản đã có điểm trước đó (--force)? [y/N]: ');
    force = /^y(es)?$/i.test(forceAns);
  }

  const submissionTargets = !exportPromptOnly && /^y(es)?$/i.test(await askLine('Chỉnh mốc nộp hoặc biên độ điểm cho lượt này? [y/N]: '))
    ? await promptSubmissionTargets(settings.submissionTargets) : undefined;
  const argv = buildBulkArgs({
    urls: target.urls,
    linksFile: target.linksFile,
    allAccounts,
    accounts: selectedAccounts,
    mode,
    exportPromptOnly,
    answersFile,
    submit,
    submissionTargets,
    force
  });

  const res = await runNodeScript('cli/bulk-runner.js', argv);
  console.log(`\nHoàn tất tiến trình (mã thoát: ${res.code}${res.signal ? `, signal: ${res.signal}` : ''}).`);
}

async function flowScanOnly() {
  const target = await promptTargetLinks({ allowBulkFallback: true });
  if (!target) return;
  const argv = buildBulkArgs({
    urls: target.urls,
    linksFile: target.linksFile,
    allAccounts: true,
    scanOnly: true
  });
  const res = await runNodeScript('cli/bulk-runner.js', argv);
  console.log(`\nHoàn tất quét trạng thái (mã thoát: ${res.code}).`);
}

async function menuAccounts() {
  while (true) {
    console.log('\n--- QUẢN LÝ TÀI KHOẢN (VAULT MÃ HÓA) ---');
    console.log('  [1] Xem danh sách tài khoản');
    console.log('  [2] Thêm 1 tài khoản');
    console.log('  [3] Nhập nhiều tài khoản (dán block Chrome/Edge hoặc user|pass)');
    console.log('  [4] Kiểm tra đăng nhập (verify)');
    console.log('  [5] Bật / Tắt tài khoản');
    console.log('  [6] Xóa tài khoản');
    console.log('  [0] Quay lại');

    const choice = await askLine('Chọn: ');
    if (!choice || choice === '0') return;

    if (choice === '1') {
      const vaultInfo = safeListVault();
      if (!vaultInfo.ok) {
        console.log(`  Lỗi: ${vaultInfo.error}`);
        continue;
      }
      console.log('');
      printNumberedAccounts(vaultInfo.accounts);
      continue;
    }

    if (choice === '2') {
      const username = await askLine('Email / Tên đăng nhập: ');
      if (!username || username === '0') continue;
      const password = await bulkRunner.askHidden('Mật khẩu (ẩn khi nhập): ');
      if (!password) {
        console.log('  Mật khẩu không được để trống.');
        continue;
      }
      const alias = await askLine('Tên gợi nhớ / Alias (Enter để tự tạo): ');
      const note = await askLine('Ghi chú (Enter để bỏ qua): ');
      try {
        const res = accountVault.upsertAccount({
          username,
          password,
          ...(alias ? { label: alias } : {}),
          note
        });
        console.log(`  Đã ${res.result.action === 'updated' ? 'cập nhật' : 'lưu'} "${res.result.account.label}" (${res.result.account.username}).`);
      } catch (error) {
        console.log(`  Lỗi: ${error.message}`);
      }
      continue;
    }

    if (choice === '3') {
      const rawText = await askMultiline('Dán danh sách tài khoản (block Chrome/Edge hoặc mỗi dòng user|pass), sau đó gõ END rồi Enter (hoặc Enter 2 lần):');
      if (!rawText.trim()) continue;
      try {
        const parsed = accountVault.parseAccountBlocks(rawText);
        if (!parsed.length) {
          console.log('  Không đọc được tài khoản nào.');
          continue;
        }
        const res = accountVault.upsertAccounts(parsed);
        console.log(`  Đã lưu ${res.results.length} tài khoản vào vault [${res.keyProtection}]:`);
        for (const item of res.results) {
          console.log(`    - ${item.action === 'updated' ? 'Cập nhật' : 'Thêm mới'}: ${item.account.label} (${item.account.username})`);
        }
      } catch (error) {
        console.log(`  Lỗi nhập tài khoản: ${error.message}`);
      }
      continue;
    }

    if (choice === '4') {
      const vaultInfo = safeListVault();
      if (!vaultInfo.ok || !vaultInfo.accounts.length) {
        console.log(vaultInfo.ok ? '  Kho tài khoản đang trống.' : `  Lỗi: ${vaultInfo.error}`);
        continue;
      }
      const enabledAccounts = vaultInfo.accounts.filter(a => a.enabled !== false);
      if (!enabledAccounts.length) {
        console.log('  Không có tài khoản nào đang BẬT.');
        continue;
      }
      printNumberedAccounts(enabledAccounts);
      const pick = await askLine('Chọn số cần verify (Enter = tất cả, 0 để hủy): ');
      if (pick === '0') continue;
      try {
        const indices = parseNumberSelection(pick, enabledAccounts.length, { defaultAll: true });
        const argv = indices.length === enabledAccounts.length
          ? ['verify', '--all']
          : ['verify', '--account', indices.map(i => enabledAccounts[i - 1].username).join(',')];
        await runNodeScript('cli/accounts.js', argv);
      } catch (error) {
        console.log(`  ${error.message}`);
      }
      continue;
    }

    if (choice === '5') {
      const vaultInfo = safeListVault();
      if (!vaultInfo.ok || !vaultInfo.accounts.length) {
        console.log(vaultInfo.ok ? '  Kho tài khoản đang trống.' : `  Lỗi: ${vaultInfo.error}`);
        continue;
      }
      printNumberedAccounts(vaultInfo.accounts);
      const pick = await askLine('Chọn số tài khoản muốn Bật/Tắt (có thể nhập nhiều ví dụ 1,2; 0 để hủy): ');
      if (!pick || pick === '0') continue;
      try {
        const indices = parseNumberSelection(pick, vaultInfo.accounts.length);
        for (const idx of indices) {
          const acc = vaultInfo.accounts[idx - 1];
          const nextEnabled = acc.enabled === false;
          const updated = accountVault.setAccountEnabled(acc.username, nextEnabled);
          console.log(`  Đã ${nextEnabled ? 'BẬT' : 'TẮT'} "${updated.label}" (${updated.username}).`);
        }
      } catch (error) {
        console.log(`  ${error.message}`);
      }
      continue;
    }

    if (choice === '6') {
      const vaultInfo = safeListVault();
      if (!vaultInfo.ok || !vaultInfo.accounts.length) {
        console.log(vaultInfo.ok ? '  Kho tài khoản đang trống.' : `  Lỗi: ${vaultInfo.error}`);
        continue;
      }
      printNumberedAccounts(vaultInfo.accounts);
      const pick = await askLine('Chọn số tài khoản cần XÓA (0 để hủy): ');
      if (!pick || pick === '0') continue;
      try {
        const indices = parseNumberSelection(pick, vaultInfo.accounts.length);
        const targets = indices.map(i => vaultInfo.accounts[i - 1]);
        const names = targets.map(t => t.label).join(', ');
        const confirm = await askLine(`Xác nhận xóa [${names}]? Gõ y để xóa: `);
        if (!/^y(es)?$/i.test(confirm)) {
          console.log('  Đã hủy xóa.');
          continue;
        }
        for (const targetAcc of targets) {
          const removed = accountVault.removeAccount(targetAcc.username);
          console.log(`  Đã xóa "${removed.label}" (${removed.username}).`);
        }
      } catch (error) {
        console.log(`  ${error.message}`);
      }
    }
  }
}

function describeTarget(value, key, jitterKey) {
  return value ? `${value[key]} (${key === 'target' ? '±' : '+'}${value[jitterKey]})` : 'TẮT';
}

async function promptSubmissionTargets(current) {
  const next = { ...current };
  for (const group of [
    { key: 'time', targetKey: 'minMinutes', jitterKey: 'jitterMinutes', label: 'Phút mục tiêu', jitterLabel: 'Số phút cộng tối đa' },
    { key: 'score', targetKey: 'target', jitterKey: 'jitter', label: 'Điểm mục tiêu', jitterLabel: 'Biên độ điểm (±)' }
  ]) {
    for (;;) {
      const hint = describeTarget(next[group.key], group.targetKey, group.jitterKey);
      const value = await askLine(`${group.label} [${hint}] (Enter để giữ, off để tắt): `);
      if (!value) break;
      if (value.toLowerCase() === 'off') {
        next[group.key] = null;
        break;
      }
      try {
        const target = targets.parseTargetNumber(value, group.label);
        const jitter = await askLine(`${group.jitterLabel} (Enter để dùng mặc định): `);
        const override = { [group.targetKey]: target };
        if (jitter) override[group.jitterKey] = targets.parseTargetNumber(jitter, group.jitterLabel);
        next[group.key] = targets.resolveTargets({ [group.key]: override }, next)[group.key];
        break;
      } catch (error) {
        console.log(`  ${error.message}`);
      }
    }
  }
  return next;
}

async function menuSettings() {
  while (true) {
    const s = effectiveSettings();
    console.log('\n--- CÀI ĐẶT NHANH (config.json) ---');
    console.log(`  [1] Chế độ trình duyệt     : ${s.headless ? 'Ẩn Chrome (headless)' : 'Hiện Chrome (headed)'}`);
    console.log(`  [2] Số luồng làm bài       : ${s.concurrency} luồng (1-8)`);
    console.log(`  [3] Số luồng quét trước    : ${s.prescanConcurrency} luồng (1-8)`);
    console.log(`  [4] Tự động quét History   : ${s.prescan ? 'BẬT' : 'TẮT'}`);
    console.log(`  [5] Chế độ giải mặc định   : ${s.mode}`);
    console.log(`  [6] Timeout gọi Gemini API : ${s.apiTimeoutSec} giây`);
    console.log(`  [7] Mốc nộp và điểm        : ${describeTarget(s.submissionTargets.time, 'minMinutes', 'jitterMinutes')} phút · ${describeTarget(s.submissionTargets.score, 'target', 'jitter')} điểm`);
    console.log('  [0] Quay lại');

    const choice = await askLine('Chọn mục muốn đổi: ');
    if (!choice || choice === '0') return;

    if (choice === '1') {
      const saved = saveRunnerConfig({ headless: !s.headless });
      console.log(`  Đã chuyển sang: ${saved.headless ? 'Ẩn Chrome (headless)' : 'Hiện Chrome (headed)'}.`);
    } else if (choice === '2') {
      const raw = await askLine(`Nhập số luồng làm bài song song (1-8, hiện tại ${s.concurrency}): `);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 8) {
        console.log('  Giá trị phải là số nguyên từ 1 đến 8.');
        continue;
      }
      saveRunnerConfig({ concurrency: n });
      console.log(`  Đã lưu concurrency = ${n}.`);
    } else if (choice === '3') {
      const raw = await askLine(`Nhập số luồng quét trước (1-8, hiện tại ${s.prescanConcurrency}): `);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 8) {
        console.log('  Giá trị phải là số nguyên từ 1 đến 8.');
        continue;
      }
      saveRunnerConfig({ prescanConcurrency: n });
      console.log(`  Đã lưu prescanConcurrency = ${n}.`);
    } else if (choice === '4') {
      const saved = saveRunnerConfig({ prescan: !s.prescan });
      console.log(`  Đã chuyển tự động quét trước thành: ${saved.prescan ? 'BẬT' : 'TẮT'}.`);
    } else if (choice === '5') {
      console.log('  [1] ask (hỏi khi thiếu đáp án)  [2] api (Gemini API)  [3] prompt (AI ngoài)');
      const m = await askLine('Chọn chế độ mặc định: ');
      const nextMode = m === '2' ? 'api' : m === '3' ? 'prompt' : m === '1' ? 'ask' : null;
      if (!nextMode) {
        console.log('  Lựa chọn không hợp lệ.');
        continue;
      }
      saveRunnerConfig({ mode: nextMode });
      console.log(`  Đã lưu mode = "${nextMode}".`);
    } else if (choice === '6') {
      const raw = await askLine(`Nhập API timeout (giây, tối thiểu 5, hiện tại ${s.apiTimeoutSec}): `);
      const sec = Number(raw);
      if (!Number.isFinite(sec) || sec < 5) {
        console.log('  Timeout phải tối thiểu 5 giây.');
        continue;
      }
      saveRunnerConfig({ apiTimeoutSec: Math.round(sec) });
      console.log(`  Đã lưu apiTimeoutSec = ${Math.round(sec)}.`);
    } else if (choice === '7') {
      const submissionTargets = await promptSubmissionTargets(s.submissionTargets);
      saveRunnerConfig({ submissionTargets });
      console.log('  Đã lưu mốc nộp và mục tiêu điểm.');
    }
  }
}

async function menuBulkLinks() {
  while (true) {
    const links = readBulkLinks();
    console.log('\n--- DANH SÁCH BÀI TẬP (bulk-tests.txt) ---');
    if (!links.length) {
      console.log('  (Hiện đang trống)');
    } else {
      links.forEach((url, idx) => console.log(`  [${idx + 1}] ${url}`));
    }
    console.log('\n  [1] Thêm link mới');
    console.log('  [2] Thay thế toàn bộ danh sách');
    console.log('  [3] Xóa sạch danh sách');
    console.log('  [0] Quay lại');

    const choice = await askLine('Chọn: ');
    if (!choice || choice === '0') return;

    if (choice === '1') {
      const raw = await askMultiline('Dán các link cần thêm (gõ END hoặc Enter 2 lần để lưu):');
      const incoming = parseLinksInput(raw);
      if (!incoming.length) {
        console.log('  Không tìm thấy link https://app.onluyen.vn/... hợp lệ.');
        continue;
      }
      const merged = [...new Set([...links, ...incoming])];
      writeBulkLinks(merged);
      console.log(`  Đã lưu tổng cộng ${merged.length} link vào bulk-tests.txt.`);
    } else if (choice === '2') {
      const raw = await askMultiline('Dán danh sách link mới (gõ END hoặc Enter 2 lần để lưu):');
      const incoming = parseLinksInput(raw);
      if (!incoming.length) {
        console.log('  Không tìm thấy link https://app.onluyen.vn/... hợp lệ.');
        continue;
      }
      writeBulkLinks(incoming);
      console.log(`  Đã thay thế danh sách bằng ${incoming.length} link.`);
    } else if (choice === '3') {
      const confirm = await askLine('Xác nhận xóa sạch bulk-tests.txt? [y/N]: ');
      if (/^y(es)?$/i.test(confirm)) {
        writeBulkLinks([]);
        console.log('  Đã xóa sạch bulk-tests.txt.');
      }
    }
  }
}

function isThiExamUrl(value) {
  const url = String(value || '').trim();
  if (!/^https:\/\//i.test(url)) return false;
  const args = parseThiExamArgs([url]);
  return args.errors.length === 0 && !!(args.testId || args.examId);
}

function buildThiExamArgs(options = {}) {
  const url = String(options.url || '').trim();
  const argv = [url];
  if (options.account) argv.push('--account', String(options.account));
  if (options.profile) argv.push('--profile', String(options.profile));
  if (options.dryRun) argv.push('--dry-run');
  if (options.start) argv.push('--start', '--yes');
  if (options.answersFile) argv.push('--answers-file', String(options.answersFile));
  else if (options.answers) argv.push('--answers', String(options.answers));
  if (options.autoFill) argv.push('--auto-fill');
  if (options.submit) argv.push('--submit', '--yes');
  if (options.waitGate) argv.push('--wait-gate');
  return argv;
}

async function flowThiExam(initialUrl = null) {
  const url = initialUrl
    ? String(initialUrl).trim()
    : (await askLine('Dán URL bài thi thi.onluyen.vn/exam-school/... (0 để hủy): ')).trim();
  if (!url || url === '0') return;
  if (!isThiExamUrl(url)) {
    console.log('  URL không hợp lệ. Cần https://thi.onluyen.vn/exam-school/<testId>, /doing/<testId> hoặc /exam/<examId>.');
    return;
  }

  const vaultInfo = safeListVault();
  if (!vaultInfo.ok) {
    console.log(`  Lỗi vault: ${vaultInfo.error}`);
    return;
  }
  const enabledAccounts = vaultInfo.accounts.filter(a => a.enabled !== false);
  if (!enabledAccounts.length) {
    console.log('  Chưa có tài khoản nào đang BẬT. Hãy vào mục [3] Quản lý tài khoản để thêm trước.');
    return;
  }
  console.log('\nTài khoản đang BẬT:');
  printNumberedAccounts(enabledAccounts);
  let account = null;
  while (!account) {
    const pick = (await askLine(`Chọn 1 tài khoản cho bài thi (1-${enabledAccounts.length}, 0 để hủy): `)).trim();
    if (pick === '0') return;
    if (!pick && enabledAccounts.length === 1) {
      account = enabledAccounts[0];
      break;
    }
    try {
      const indices = parseNumberSelection(pick, enabledAccounts.length);
      if (indices.length !== 1) {
        console.log('  Vui lòng chọn đúng 1 tài khoản.');
        continue;
      }
      account = enabledAccounts[indices[0] - 1];
    } catch (error) {
      console.log(`  ${error.message}`);
    }
  }
  const accountKey = account.label || account.id || account.username;

  console.log('\nChọn thao tác cho thi.onluyen.vn:');
  console.log('  [1] Chạy thử (chỉ đọc test/info, KHÔNG bắt đầu) [mặc định]');
  console.log('  [2] Bắt đầu bài thi (gọi API /test/start)');
  console.log('  [3] Làm bài + điền đáp án (không nộp)');
  console.log('  [4] Làm bài + điền đáp án + NỘP khi đủ cổng thời gian');
  console.log('  [0] Quay lại');
  const action = (await askLine('Chọn [1]: ')).trim() || '1';
  if (action === '0') return;

  const options = { url, account: accountKey, dryRun: action === '1' };
  if (action === '2') {
    const confirm = await askLine('Xác nhận BẮT ĐẦU bài thi thật (sẽ bắt đầu tính giờ)? Gõ y để tiếp tục: ');
    if (!/^y(es)?$/i.test(confirm)) {
      console.log('  Đã hủy.');
      return;
    }
    options.start = true;
  } else if (action === '3' || action === '4') {
    const rawAnswers = (await askLine('Nhập đường dẫn file đáp án (hoặc dán trực tiếp key 1A 2B..., 0 để hủy): ')).trim();
    if (!rawAnswers || rawAnswers === '0') return;
    if (fs.existsSync(rawAnswers)) options.answersFile = rawAnswers;
    else options.answers = rawAnswers;
    options.start = true;
    options.autoFill = true;
    if (action === '4') {
      const confirm = await askLine('Xác nhận ĐIỀN và NỘP BÀI THẬT khi đủ cổng? Gõ y để tiếp tục: ');
      if (!/^y(es)?$/i.test(confirm)) {
        console.log('  Đã hủy.');
        return;
      }
      options.submit = true;
      options.waitGate = true;
    }
  } else if (action !== '1') {
    console.log('  Lựa chọn không hợp lệ.');
    return;
  }

  const res = await runNodeScript('cli/thi-exam.js', buildThiExamArgs(options));
  console.log(`\nHoàn tất (mã thoát: ${res.code}${res.signal ? `, signal: ${res.signal}` : ''}).`);
}

function printHelp() {
  console.log([
    'OnluyenKit Interactive Launcher (không cần nhớ cờ CLI)',
    'Cách dùng: chạy `node cli/menu.js`, `npm start`, hoặc nhấp đúp `start.bat` trên Windows.',
    'Bảng điều khiển web: `npm run dashboard` (hoặc `start.bat dashboard`).',
    'Thi exam-school: `node cli/thi-exam.js <url> --account <tên>` (hoặc `start.bat thi <url> --account <tên>`).',
    'Hỗ trợ làm bài, quét trạng thái History, quản lý tài khoản mã hóa, chỉnh config.json và bulk-tests.txt.'
  ].join('\n'));
}

async function runMenu() {
  while (true) {
    printBanner();
    console.log('  [1] Làm bài (app.onluyen.vn — tự động API/Prompt AI/file JSON; hoặc dán link thi.onluyen.vn/exam-school/...)');
    console.log('  [2] Quét nhanh bài tập (xem ai đã làm & gom đáp án History)');
    console.log('  [3] Quản lý tài khoản (xem, thêm, nhập hàng loạt, verify)');
    console.log('  [4] Cài đặt nhanh (ẩn/hiện Chrome, số luồng, chế độ mặc định)');
    console.log('  [5] Danh sách bài tập (bulk-tests.txt)');
    console.log('  [6] Bảng điều khiển web (dashboard, chạy trong trình duyệt)');
    console.log('  [0] Thoát');

    const choice = await askLine('\nChọn chức năng [1-6, 0]: ');
    if (choice === '0' || /^exit|quit$/i.test(choice)) {
      console.log('Tạm biệt!');
      return;
    }
    try {
      if (choice === '1') await flowSolveExam();
      else if (choice === '2') await flowScanOnly();
      else if (choice === '3') await menuAccounts();
      else if (choice === '4') await menuSettings();
      else if (choice === '5') await menuBulkLinks();
      else if (choice === '6') await flowDashboard();
      else if (choice) console.log('  Lựa chọn không hợp lệ.');
    } catch (error) {
      console.error(`  LỖI: ${error.message}`);
    }
  }
}

async function flowDashboard() {
  const { startDashboard } = require('./dashboard');
  const app = await startDashboard({ open: true });
  console.log(`\n  Bảng điều khiển đang chạy: ${app.url}`);
  console.log('  Giữ cửa sổ này mở. Dừng bảng điều khiển bằng Ctrl+C ở đây.');
  await new Promise(resolve => {
    const stop = () => {
      app.close().finally(() => resolve());
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}

async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return;
  }
  await runMenu();
}

module.exports = {
  parseNumberSelection,
  parseLinksInput,
  buildBulkArgs,
  isThiExamUrl,
  buildThiExamArgs,
  readBulkLinks,
  writeBulkLinks,
  saveRunnerConfig,
  runNodeScript,
  runMenu,
  main
};

if (require.main === module) {
  main().catch(error => {
    console.error(`LỖI: ${error.message}`);
    process.exitCode = 1;
  });
}
