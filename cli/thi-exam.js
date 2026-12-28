'use strict';

/**
 * cli/thi-exam.js — CLI Puppeteer (phase 2, optional) cho https://thi.onluyen.vn/exam-school.
 *
 * Nguyên tắc an toàn:
 *  - Mặc định là dry-run (chỉ mở trang, đọc GET test/info read-only, in kế hoạch).
 *  - --start (kèm --yes) gọi GET /test/start/<testId> sau khi guard test/info ok
 *    (isAccess/status/startTime/endTime), rồi điều hướng sang /exam-school/doing/<testId>.
 *  - --submit bấm nút thật trên DOM; chỉ thực hiện khi cổng thời gian đã mở.
 *  - Không in/log token hay thông tin cá nhân; không tự reload giữa giờ làm bài.
 *  - Dùng helper thuần từ adapters/exam-school.js (evaluateStartGuard, computeExamTiming...).
 */

const fs = require('node:fs');
const path = require('node:path');
const ES = require('../adapters/exam-school');
const browserRuntime = require('./browser');

const DEFAULT_OUT_DIR = 'cache/thi-exam';
const DEFAULT_TIMEOUT_MIN = 20;

const DOING_URL_WAIT_MS = 15000;
const REGULATION_MODAL_WAIT_MS = 8000;
const TEST_INFO_WAIT_MS = 10000;
const IDB_SNAPSHOT_WAIT_MS = 30000;
const IDB_POLL_MS = 500;
const IDB_READ_TIMEOUT_MS = 3000;
const FILL_DELAY_MS = 120;
const FILL_RETRY_PASSES = 3;
const FILL_RETRY_PAUSE_MS = 1500;
const FILL_READY_WAIT_MS = 8000;
const GATE_POLL_MS = 5000;
const NAV_TIMEOUT_MS = 60000;

const USAGE = `Công cụ CLI (Puppeteer) cho thi.onluyen.vn/exam-school — mặc định CHỈ ĐỌC (dry-run).

Cách dùng:
  node cli/thi-exam.js <url|testId> [tùy chọn]
  node cli/thi-exam.js --help

Ví dụ:
  node cli/thi-exam.js https://thi.onluyen.vn/exam-school/<testId> --account phongnn238
  node cli/thi-exam.js https://thi.onluyen.vn/exam-school/exam/<examId> --account phongnn238 --dry-run
  node cli/thi-exam.js <testId> --profile "C:\\path\\to\\chrome-profile" --start --yes
  node cli/thi-exam.js <url-trang-doing> --profile "C:\\path\\to\\chrome-profile" --start --yes --answers "1A 2B 3C" --auto-fill --submit --yes --wait-gate

Đối số:
  <url|testId>   URL trang intro/doing, URL /exam-school/exam/<examId> (tự đọc exam/detail để lấy testId) hoặc testId (tự dựng URL intro).

Tùy chọn:
  --dry-run              Chỉ mở trang, đọc GET test/info (read-only), in trạng thái + kế hoạch; KHÔNG gọi API bắt đầu, KHÔNG điền, KHÔNG nộp. (Mặc định khi không có --start.)
  --start                Gọi API GET /school-online/exam/test/start/<testId> trên trang intro sau khi test/info ok (isAccess, status===0, startTime/timeStartExam/endTime) rồi điều hướng sang /exam-school/doing/<testId> (bắt buộc kèm --yes). Cảnh báo: bắt đầu bài thi sẽ mất lượt làm bài.
                         Nếu URL đã ở trang /exam-school/doing/<testId>, dùng --start --yes để vào chế độ thực thi mà không gọi /start.
  --yes                  Xác nhận cho --start và/hoặc --submit.
  --answers <string>     Đáp án dạng "1A 2B 3C..." hoặc JSON (chuyển cho parseAnswerKey).
  --answers-file <path>  Đọc đáp án từ tệp (cùng định dạng --answers).
  --auto-fill            Tự bấm chọn đáp án trên DOM thật (cần --answers/--answers-file). Chỉ điền khi đang ở trang doing.
  --submit               Bấm nút "Nộp bài" + xác nhận modal (bắt buộc kèm --yes). Chỉ khi đủ cổng thời gian (2/3 thời lượng, sau 3 phút).
  --wait-gate            Với --submit: chờ tới khi đủ cổng nộp (poll test/info). Cần --yes.
  --account <tên>        Tài khoản trong vault (id/label/email). Tự đăng nhập thi.onluyen.vn và dùng profile riêng cache/thi-exam/profiles/<tên> (kết hợp được với --profile).
  --profile <dir>        Thư mục Chrome profile đã đăng nhập (userDataDir). Có thể đặt env THI_PROFILE.
  --cdp <url>            Attach vào Chrome đang mở qua CDP (ví dụ http://127.0.0.1:9222).
  --headless             Chạy headless (chỉ nên dùng cho dry-run với profile đã đăng nhập).
  --out <dir>            Nơi lưu snapshot.json + snapshot.md (mặc định: cache/thi-exam).
  --timeout-min <n>      Giới hạn thời gian chờ/phiên (phút), mặc định 20.
  --help, -h             In hướng dẫn này.

An toàn:
  - --start gọi API bắt đầu sau guard test/info (không bấm bừa); --submit chỉ bấm nút thật trên DOM.
  - --start bắt buộc --yes; --submit bắt buộc --yes; mặc định là dry-run chỉ đọc.
  - Không in token/mật khẩu; không tự reload giữa giờ làm bài.
  - Nếu thiếu cả --account, --profile lẫn --cdp, tool dừng với mã thoát 2 (không tự tạo profile trong repo).

Mã thoát: 0 thành công, 1 lỗi thường, 2 lỗi tham số/thiếu --yes.
`;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function show(value) {
  if (value === null || value === undefined || value === '') return '-';
  if (value === true) return 'true';
  if (value === false) return 'false';
  return String(value);
}

function parseExamContainerUrl(value) {
  const target = String(value || '').trim();
  if (!/^https?:\/\//i.test(target)) return null;
  let parsed;
  try {
    parsed = new URL(target);
  } catch (_err) {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== ES.THI_HOST) return null;
  const match = /^\/exam-school\/exam\/([^/]+)\/?$/.exec(parsed.pathname || '');
  if (!match) return null;
  let examId = match[1];
  try { examId = decodeURIComponent(examId); } catch (_err) {}
  if (!examId) return null;
  return { url: target, examId };
}

function parseArgs(argv) {
  const list = Array.isArray(argv) ? argv : [];
  const out = {
    url: null,
    testId: null,
    dryRun: true,
    start: false,
    yes: false,
    answers: null,
    answersFile: null,
    autoFill: false,
    submit: false,
    waitGate: false,
    profile: null,
    cdp: null,
    account: null,
    examId: null,
    headless: false,
    out: DEFAULT_OUT_DIR,
    timeoutMin: DEFAULT_TIMEOUT_MIN,
    help: false,
    errors: []
  };
  const positional = [];
  let explicitDryRun = false;
  const boolFlags = new Set(['--help', '-h', '--dry-run', '--start', '--yes', '--auto-fill', '--submit', '--wait-gate', '--headless']);

  for (let index = 0; index < list.length; index++) {
    let arg = String(list[index]);
    let inlineValue = null;
    if (arg.startsWith('--') && arg.includes('=')) {
      const eq = arg.indexOf('=');
      inlineValue = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    if (boolFlags.has(arg)) {
      if (inlineValue !== null) {
        out.errors.push(`Tùy chọn ${arg} không nhận giá trị`);
        continue;
      }
      if (arg === '--help' || arg === '-h') out.help = true;
      else if (arg === '--dry-run') explicitDryRun = true;
      else if (arg === '--start') out.start = true;
      else if (arg === '--yes') out.yes = true;
      else if (arg === '--auto-fill') out.autoFill = true;
      else if (arg === '--submit') out.submit = true;
      else if (arg === '--wait-gate') out.waitGate = true;
      else if (arg === '--headless') out.headless = true;
      continue;
    }
    const takeValue = () => {
      if (inlineValue !== null) return inlineValue;
      const next = list[index + 1];
      if (next === undefined || String(next).startsWith('--')) {
        out.errors.push(`Tùy chọn ${arg} cần giá trị`);
        return null;
      }
      index += 1;
      return String(next);
    };
    if (arg === '--answers') {
      const value = takeValue();
      if (value !== null) out.answers = value;
    } else if (arg === '--answers-file') {
      const value = takeValue();
      if (value !== null) {
        if (!value.trim()) out.errors.push('--answers-file không được rỗng');
        else out.answersFile = value;
      }
    } else if (arg === '--profile') {
      const value = takeValue();
      if (value !== null) {
        if (!value.trim()) out.errors.push('--profile không được rỗng');
        else out.profile = value;
      }
    } else if (arg === '--cdp') {
      const value = takeValue();
      if (value !== null) {
        if (!value.trim()) out.errors.push('--cdp không được rỗng');
        else out.cdp = value;
      }
    } else if (arg === '--account') {
      const value = takeValue();
      if (value !== null) {
        if (!value.trim()) out.errors.push('--account không được rỗng');
        else out.account = value.trim();
      }
    } else if (arg === '--out') {
      const value = takeValue();
      if (value !== null) {
        if (!value.trim()) out.errors.push('--out không được rỗng');
        else out.out = value;
      }
    } else if (arg === '--timeout-min') {
      const value = takeValue();
      if (value !== null) {
        const num = Number(value);
        if (!Number.isFinite(num) || num <= 0) out.errors.push('--timeout-min phải là số dương');
        else out.timeoutMin = num;
      }
    } else if (arg.startsWith('-')) {
      out.errors.push(`Tùy chọn không được hỗ trợ: ${arg}`);
    } else if (arg !== '') {
      positional.push(arg);
    }
  }

  if (out.help) return out;

  if (positional.length === 0) {
    out.errors.push('Thiếu URL bài thi hoặc testId (ví dụ: https://thi.onluyen.vn/exam-school/<testId> hoặc <testId>)');
  } else if (positional.length > 1) {
    out.errors.push(`Chỉ nhận 1 URL/testId; thừa: ${positional.slice(1).join(' ')}`);
  } else {
    const target = positional[0].trim();
    if (/^https?:\/\//i.test(target)) {
      const container = parseExamContainerUrl(target);
      if (container) {
        out.url = container.url;
        out.examId = container.examId;
      } else {
        const route = ES.parseRoute(target);
        if (!/^https:\/\//i.test(target) || !route.isExamSchool || !route.testId || !['intro', 'doing'].includes(route.kind)) {
          out.errors.push(`URL không hợp lệ (cần trang intro/doing hoặc /exam-school/exam/<examId> trên thi.onluyen.vn): ${target}`);
        } else {
          out.url = target;
          out.testId = route.testId;
        }
      }
    } else if (/^[A-Za-z0-9_-]+$/.test(target)) {
      out.testId = target;
      out.url = `https://${ES.THI_HOST}/exam-school/${encodeURIComponent(target)}`;
    } else {
      out.errors.push(`URL/testId không hợp lệ: ${target} (cần URL https://thi.onluyen.vn/exam-school/... hoặc testId)`);
    }
  }

  if (explicitDryRun && out.start) out.errors.push('Không thể dùng --dry-run cùng --start (chọn một chế độ)');
  if (out.start && !out.yes) out.errors.push('--start cần kèm --yes để xác nhận bắt đầu bài thi (sẽ mất lượt làm bài)');
  if (out.submit && !out.yes) out.errors.push('--submit cần kèm --yes để xác nhận nộp bài');
  if (out.waitGate && !out.submit) out.errors.push('--wait-gate chỉ dùng cùng --submit');
  if (out.autoFill && out.answers === null && out.answersFile === null) out.errors.push('--auto-fill cần --answers hoặc --answers-file');
  if (out.answers !== null && out.answersFile !== null) out.errors.push('Chỉ dùng một trong --answers hoặc --answers-file');
  if (out.profile && out.cdp) out.errors.push('Chỉ dùng một trong --profile hoặc --cdp');
  if (out.account && out.cdp) out.errors.push('Chỉ dùng một trong --cdp hoặc --account/--profile');
  out.dryRun = !out.start;
  return out;
}

function resolveBrowserConfig(flags, env) {
  const f = flags && typeof flags === 'object' ? flags : {};
  const envObj = env && typeof env === 'object' ? env : process.env;
  if (f.cdp) return { mode: 'cdp', cdp: String(f.cdp), profile: null, error: null };
  let profile = f.profile || envObj.THI_PROFILE || envObj.THI_EXAM_PROFILE || null;
  if (!profile && f.account) {
    const safe = String(f.account).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'account';
    profile = path.resolve(__dirname, '..', 'cache', 'thi-exam', 'profiles', safe);
  }
  if (!profile) {
    return {
      mode: null,
      cdp: null,
      profile: null,
      error: 'Cần --account <tài khoản trong vault>, --profile <thư mục Chrome profile đã đăng nhập> hoặc --cdp <url CDP để attach trình duyệt đang mở>'
    };
  }
  return { mode: 'profile', cdp: null, profile: path.resolve(String(profile)), error: null };
}

function decideActions(flags) {
  const f = flags && typeof flags === 'object' ? flags : {};
  const dryRun = f.dryRun === undefined ? true : !!f.dryRun;
  const yes = f.yes === true;
  const isDoing = f.isDoing === true;
  const hasAnswers = f.hasAnswers === true || (Array.isArray(f.answers) && f.answers.length > 0);
  const actions = ['inspect'];
  if (!dryRun && f.start === true && yes && !isDoing) actions.push('start');
  if (!dryRun && f.autoFill === true && hasAnswers) actions.push('fill');
  if (!dryRun && f.submit === true && yes) {
    if (f.canSubmitNow === true) actions.push('submit');
    else if (f.waitGate === true) actions.push('wait-gate');
  }
  return actions;
}

function buildPlan(input) {
  const src = input && typeof input === 'object' ? input : {};
  const flags = src.flags && typeof src.flags === 'object' ? src.flags : {};
  const route = src.route && typeof src.route === 'object' ? src.route : null;
  const snapshot = src.snapshot && typeof src.snapshot === 'object' ? src.snapshot : null;
  const keyResult = src.keyResult && typeof src.keyResult === 'object' ? src.keyResult : null;
  const timing = src.timing && typeof src.timing === 'object' ? src.timing : null;
  const mode = src.mode === 'run' || src.mode === 'dry-run'
    ? src.mode
    : (flags.dryRun === false ? 'run' : 'dry-run');
  const dryRun = mode !== 'run';
  const keyValid = !!keyResult
    && Array.isArray(keyResult.answers)
    && keyResult.answers.length > 0
    && (!Array.isArray(keyResult.errors) || keyResult.errors.length === 0);
  const actions = decideActions({
    dryRun,
    start: flags.start === true,
    yes: flags.yes === true,
    autoFill: flags.autoFill === true,
    submit: flags.submit === true,
    waitGate: flags.waitGate === true,
    isDoing: route ? route.kind === 'doing' : flags.isDoing === true,
    hasAnswers: keyResult ? keyValid : flags.hasAnswers === true,
    canSubmitNow: timing ? timing.canSubmitNow === true : flags.canSubmitNow === true
  });
  return {
    mode,
    testId: src.testId || (route && route.testId) || (snapshot && snapshot.testId) || null,
    routeKind: route ? route.kind : (flags.routeKind || null),
    actions,
    timing: timing || null,
    keyResult: keyResult || null,
    snapshotCounts: snapshot && snapshot.counts ? snapshot.counts : null
  };
}

function computeServerTiming(testInfo, localNowSec) {
  const info = testInfo && typeof testInfo === 'object' ? testInfo : {};
  const rawLocal = Number(localNowSec);
  const localNow = Number.isFinite(rawLocal) ? Math.floor(rawLocal) : Math.floor(Date.now() / 1000);
  let offset = 0;
  if (info.serverTime !== null && info.serverTime !== undefined && info.serverTime !== '') {
    const serverRaw = Number(info.serverTime);
    if (Number.isFinite(serverRaw)) offset = Math.round(serverRaw) - localNow;
  }
  const serverNow = localNow + offset;
  const timing = ES.computeExamTiming(info, serverNow);
  return {
    ...timing,
    serverOffset: offset,
    localNowSec: localNow,
    serverNowSec: serverNow
  };
}

// Snapshot dự phòng từ API: test/info.urlDoing -> JSON config đề (GET public, không token).
async function fetchApiSnapshot(testInfo, testId) {
  const info = testInfo && typeof testInfo === 'object' ? testInfo : null;
  const url = info && typeof info.urlDoing === 'string' ? info.urlDoing.trim() : '';
  if (!url || typeof fetch !== 'function') return null;
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(8000) });
    if (!res || !res.ok) return null;
    const payload = await res.json();
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    if (payload.testId !== undefined && payload.testId !== null && testId
      && String(payload.testId) !== String(testId)) return null;
    const snapshot = ES.normalizeTestDetail(payload);
    if (!snapshot || !Array.isArray(snapshot.questions) || snapshot.questions.length === 0) return null;
    if (!snapshot.testId && testId) snapshot.testId = String(testId);
    return snapshot;
  } catch (_err) {
    return null;
  }
}

function formatStatusSummary(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const info = c.testInfo && typeof c.testInfo === 'object' ? c.testInfo : null;
  const timing = c.timing && typeof c.timing === 'object' ? c.timing : null;
  const snapshot = c.snapshot && typeof c.snapshot === 'object' ? c.snapshot : null;
  const keyResult = c.keyResult && typeof c.keyResult === 'object' ? c.keyResult : null;
  const actions = Array.isArray(c.actions) ? c.actions : [];
  const lines = [];
  lines.push(`Test ID: ${show(c.testId || (snapshot && snapshot.testId))}`);
  const routeKind = c.route && c.route.kind ? c.route.kind : '-';
  lines.push(`Route: ${show(routeKind)} | Chế độ: ${show(c.mode)}`);
  if (info) {
    lines.push([
      'test/info:',
      `status=${show(info.status)}`,
      `duration=${show(info.duration)} phút`,
      `totalQuestion=${show(info.totalQuestion)}`,
      `totalMultipleChoice=${show(info.totalMultipleChoice)}`,
      `totalEssay=${show(info.totalEssay)}`,
      `maxScore=${show(info.maxScore)}`,
      `isMonitor=${show(info.isMonitor)}`,
      `canSubmitAnytime=${show(info.canSubmitAnytime)}`
    ].join(' '));
  } else {
    lines.push('test/info: (không đọc được)');
  }
  if (timing) {
    lines.push([
      'timing:',
      `startAt=${show(timing.startAt)}`,
      `deadlineAt=${show(timing.deadlineAt)}`,
      `earliestSubmitAt=${show(timing.earliestSubmitAt)}`,
      `elapsedSec=${show(timing.elapsedSec)}`,
      `remainingSec=${show(timing.remainingSec)}`,
      `gate=${show(timing.gateReason)}`,
      `canSubmitNow=${show(timing.canSubmitNow)}`
    ].join(' '));
  }
  if (snapshot) {
    const counts = snapshot.counts || {};
    const countQuestions = Array.isArray(snapshot.questions) ? snapshot.questions.length : 0;
    const mcq = counts.multipleChoice !== undefined && counts.multipleChoice !== null ? counts.multipleChoice : 0;
    const other = counts.other !== undefined && counts.other !== null ? counts.other : 0;
    lines.push(`snapshot: ${countQuestions} câu (${show(mcq)} MCQ / ${show(other)} khác) nguồn=${show(c.snapshotSource)}`);
  }
  if (keyResult) {
    const answerCount = Array.isArray(keyResult.answers) ? keyResult.answers.length : 0;
    const errors = Array.isArray(keyResult.errors) ? keyResult.errors : [];
    const warnings = Array.isArray(keyResult.warnings) ? keyResult.warnings : [];
    const missing = Array.isArray(keyResult.missing) ? keyResult.missing : [];
    lines.push(`answers: ${answerCount} câu hợp lệ; thiếu=[${missing.join(',')}]; lỗi=${errors.length}${errors.length ? ` (${errors.join('; ')})` : ''}; cảnh báo=${warnings.length}`);
  } else if (c.answersProvided === true) {
    lines.push('answers: chưa kiểm tra (cần snapshot đề)');
  } else if (c.answersProvided === false || (c.answersProvided === undefined && !(c.flags && (c.flags.answers !== null && c.flags.answers !== undefined || c.flags.answersFile)))) {
    lines.push('answers: chưa có');
  }
  if (c.debugMonitor !== undefined) lines.push(`debug_monitor=${show(c.debugMonitor)}`);
  lines.push(`actions: ${actions.length ? actions.join(', ') : '(không)'}`);
  return lines.join('\n');
}

function resolveAnswersRaw(flags) {
  const f = flags && typeof flags === 'object' ? flags : {};
  if (f.answers !== null && f.answers !== undefined) return String(f.answers);
  if (f.answersFile) {
    const file = path.resolve(String(f.answersFile));
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (err) {
      throw new Error(`Không đọc được tệp đáp án --answers-file: ${file} (${err && err.message ? err.message : String(err)})`);
    }
  }
  return null;
}

/* ---------- Page-side functions (serialized into page.evaluate) ---------- */

function pageClickRegulationModal() {
  const normalize = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const isVisible = el => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    return true;
  };
  const modalSelectors = [
    '#idPopupRegular', '[role="dialog"]', '[aria-modal="true"]', '.modal', '.ant-modal',
    '.modal-dialog', '[class*="modal"]', '[class*="popup"]', 'app-popup', 'nz-modal-container', '.cdk-overlay-pane'
  ];
  const containers = [];
  const seen = new Set();
  for (const selector of modalSelectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch (_err) { nodes = []; }
    for (const node of nodes) {
      if (!node || seen.has(node)) continue;
      seen.add(node);
      if (!isVisible(node)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width > window.innerWidth * 0.98 && rect.height > window.innerHeight * 0.98) continue;
      containers.push(node);
    }
  }
  const buttons = [];
  for (const container of containers) {
    let nodes = [];
    try {
      nodes = Array.from(container.querySelectorAll('button, [role="button"], a.btn, a[class*="btn"], [class*="btn"], input[type="button"], input[type="submit"]'));
    } catch (_err) { nodes = []; }
    for (const el of nodes) {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if (!isVisible(el)) continue;
      if (el.closest && el.closest('app-test-doing-header')) continue;
      const text = normalize(el.innerText || el.textContent || el.value);
      if (!text || text.length > 80) continue;
      if (/hủy|huỷ|đóng|close|quay lại|không/i.test(text)) continue;
      if (!/xác nhận|đồng ý|bắt đầu|\bok\b/i.test(text)) continue;
      let score = 1;
      if (/xác nhận/i.test(text)) score = 4;
      else if (/đồng ý/i.test(text)) score = 3;
      else if (/bắt đầu/i.test(text)) score = 2;
      buttons.push({ el, text, score });
    }
  }
  if (buttons.length === 0) return { ok: false, reason: 'confirm_not_found' };
  const byEl = new Map();
  for (const button of buttons) {
    const previous = byEl.get(button.el);
    if (!previous || button.score > previous.score) byEl.set(button.el, button);
  }
  const chosen = Array.from(byEl.values()).sort((a, b) => b.score - a.score)[0];
  try {
    chosen.el.click();
  } catch (err) {
    return { ok: false, reason: String(err && err.message ? err.message : err) };
  }
  return { ok: true, text: chosen.text };
}

function pageReadIdbEntry({ dbName, storeName, key, timeoutMs }) {
  return new Promise(resolve => {
    let settled = false;
    let db = null;
    let timer = null;
    const finish = payload => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (db) {
        try { db.close(); } catch (_err) { /* ignore */ }
      }
      resolve(payload);
    };
    timer = setTimeout(() => finish({ ok: false, error: 'IndexedDB timeout' }), timeoutMs);
    try {
      const request = indexedDB.open(dbName);
      request.onupgradeneeded = () => {
        try { if (request.transaction) request.transaction.abort(); } catch (_err) { /* ignore */ }
        try { if (request.result) request.result.close(); } catch (_err) { /* ignore */ }
        finish({ ok: true, missing: true, value: null, ts: null });
      };
      request.onerror = () => finish({ ok: false, error: 'Không mở được IndexedDB' });
      request.onblocked = () => finish({ ok: false, error: 'IndexedDB bị chặn' });
      request.onsuccess = () => {
        db = request.result;
        try {
          const names = db.objectStoreNames;
          const hasStore = names && typeof names.contains === 'function' ? names.contains(storeName) : false;
          if (!hasStore) {
            finish({ ok: true, missing: true, value: null, ts: null });
            return;
          }
          const tx = db.transaction(storeName, 'readonly');
          const store = tx.objectStore(storeName);
          const getRequest = store.get(key);
          getRequest.onsuccess = () => {
            const raw = getRequest.result === undefined ? null : getRequest.result;
            if (raw === null) {
              finish({ ok: true, missing: true, value: null, ts: null });
              return;
            }
            if (raw && typeof raw === 'object'
              && Object.prototype.hasOwnProperty.call(raw, '_v')
              && Object.prototype.hasOwnProperty.call(raw, '_ts')) {
              finish({ ok: true, missing: false, value: raw._v, ts: raw._ts });
            } else {
              finish({ ok: true, missing: false, value: raw, ts: null });
            }
          };
          getRequest.onerror = () => finish({ ok: false, error: 'Đọc IndexedDB lỗi' });
        } catch (err) {
          finish({ ok: false, error: String(err && err.message ? err.message : err) });
        }
      };
    } catch (err) {
      finish({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
}

function pageExtractDomDetail() {
  const clean = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const blocks = Array.from(document.querySelectorAll('[id^="step-"]'));
  const data = [];
  for (const block of blocks) {
    const id = block && typeof block.id === 'string' ? block.id : '';
    if (!id.startsWith('step-')) continue;
    const stepId = id.slice('step-'.length);
    if (!stepId) continue;
    const radios = Array.from(block.querySelectorAll('input[type="radio"], input[type=radio]'));
    if (radios.length === 0) continue;
    let content = '';
    const contentEl = block.querySelector('.question-content, .content-question, .question-title, app-question-content, .step-content, .textarea-content');
    if (contentEl) content = contentEl.innerHTML || contentEl.textContent || '';
    if (!content) content = block.textContent || '';
    const options = radios.map(radio => {
      const labelEl = radio.closest ? radio.closest('label') : null;
      const labelText = labelEl ? clean(labelEl.innerText || labelEl.textContent) : clean(radio.parentElement ? radio.parentElement.textContent : '');
      let idOption = null;
      if (radio.dataset && radio.dataset.optionId !== undefined) idOption = radio.dataset.optionId;
      else if (radio.getAttribute('data-id-option')) idOption = radio.getAttribute('data-id-option');
      else if (radio.value && radio.value !== 'on') idOption = radio.value;
      return { idOption, content: labelText };
    });
    data.push({
      typeData: 0,
      indexSection: 1,
      dataStandard: { stepId, typeAnswer: 0, content, options, sectionId: 1 }
    });
  }
  return { data, listSectionName: {} };
}

function pageClickOption({ stepId, index, idOption }) {
  const block = document.getElementById(`step-${stepId}`);
  if (!block) return { ok: false, reason: 'step_not_found' };
  const radios = Array.from(block.querySelectorAll('input[type="radio"], input[type=radio]'));
  if (radios.length === 0) return { ok: false, reason: 'no_radio' };
  let radio = null;
  if (Number.isInteger(index) && index >= 0 && index < radios.length) radio = radios[index];
  if (!radio && idOption !== null && idOption !== undefined && idOption !== '') {
    const wanted = String(idOption);
    radio = radios.find(item => {
      if (item.dataset && item.dataset.optionId !== undefined && String(item.dataset.optionId) === wanted) return true;
      const attr = item.getAttribute('data-id-option');
      if (attr && String(attr) === wanted) return true;
      return item.value && String(item.value) === wanted;
    }) || null;
  }
  if (!radio) return { ok: false, reason: 'radio_not_found', optionCount: radios.length };
  if (radio.disabled) return { ok: false, reason: 'radio_disabled' };
  if (!radio.checked) {
    try { radio.click(); } catch (_err) { /* ignore */ }
  }
  if (!radio.checked) {
    const label = radio.closest ? radio.closest('label') : null;
    if (label) {
      try { label.click(); } catch (_err) { /* ignore */ }
    }
  }
  return {
    ok: !!radio.checked,
    checked: !!radio.checked,
    optionCount: radios.length,
    reason: radio.checked ? null : 'not_checked'
  };
}

function pageIsOptionChecked({ stepId, index, idOption }) {
  const block = document.getElementById(`step-${stepId}`);
  if (!block) return { ok: false, checked: false, reason: 'step_not_found' };
  const radios = Array.from(block.querySelectorAll('input[type="radio"], input[type=radio]'));
  if (radios.length === 0) return { ok: false, checked: false, reason: 'no_radio' };
  let radio = null;
  if (Number.isInteger(index) && index >= 0 && index < radios.length) radio = radios[index];
  if (!radio && idOption !== null && idOption !== undefined && idOption !== '') {
    const wanted = String(idOption);
    radio = radios.find(item => {
      if (item.dataset && item.dataset.optionId !== undefined && String(item.dataset.optionId) === wanted) return true;
      const attr = item.getAttribute('data-id-option');
      if (attr && String(attr) === wanted) return true;
      return item.value && String(item.value) === wanted;
    }) || null;
  }
  if (!radio) return { ok: false, checked: false, reason: 'radio_not_found', optionCount: radios.length };
  return {
    ok: !!radio.checked,
    checked: !!radio.checked,
    optionCount: radios.length,
    reason: radio.checked ? null : 'not_checked'
  };
}

function pageClickSubmitButton() {
  const normalize = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const isVisible = el => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    return true;
  };
  let candidates = [];
  try {
    candidates = Array.from(document.querySelectorAll('button, [role="button"], a.btn, a[class*="btn"], [class*="btn"]'));
  } catch (_err) { candidates = []; }
  const matches = [];
  for (const el of candidates) {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
    if (!isVisible(el)) continue;
    const text = normalize(el.innerText || el.textContent || el.value);
    if (!/^nộp bài$/i.test(text)) continue;
    const inModal = !!(el.closest && el.closest('[role="dialog"], [aria-modal="true"], .modal, [class*="modal"], [class*="popup"]'));
    const inHeader = !!(el.closest && el.closest('app-test-doing-header, header, [class*="header"]'));
    matches.push({ el, text, inModal, inHeader });
  }
  if (matches.length === 0) return { ok: false, reason: 'submit_button_not_found' };
  matches.sort((a, b) => Number(a.inModal) - Number(b.inModal) || Number(b.inHeader) - Number(a.inHeader));
  const chosen = matches[0];
  try {
    chosen.el.click();
  } catch (err) {
    return { ok: false, reason: String(err && err.message ? err.message : err) };
  }
  return { ok: true, text: chosen.text, wasHeader: chosen.inHeader };
}

function pageClickSubmitConfirm() {
  const normalize = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const isVisible = el => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    return true;
  };
  const modalSelectors = [
    '#idConfirmSubmit', '[role="dialog"]', '[aria-modal="true"]', '.modal', '.ant-modal',
    '.modal-dialog', '[class*="modal"]', '[class*="popup"]', 'nz-modal-container', '.cdk-overlay-pane'
  ];
  const seen = new Set();
  const containers = [];
  for (const selector of modalSelectors) {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(selector)); } catch (_err) { nodes = []; }
    for (const node of nodes) {
      if (!node || seen.has(node)) continue;
      seen.add(node);
      if (!isVisible(node)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width > window.innerWidth * 0.98 && rect.height > window.innerHeight * 0.98) continue;
      containers.push(node);
    }
  }
  const buttons = [];
  for (const container of containers) {
    let nodes = [];
    try {
      nodes = Array.from(container.querySelectorAll('button, [role="button"], a.btn, a[class*="btn"], [class*="btn"], input[type="button"], input[type="submit"]'));
    } catch (_err) { nodes = []; }
    for (const el of nodes) {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if (!isVisible(el)) continue;
      if (el.closest && el.closest('app-test-doing-header')) continue;
      const text = normalize(el.innerText || el.textContent || el.value);
      if (!text || text.length > 80) continue;
      if (/hủy|huỷ|đóng|close|quay lại|không/i.test(text)) continue;
      if (!/xác nhận|đồng ý|nộp bài|\bok\b/i.test(text)) continue;
      let score = 1;
      if (/xác nhận/i.test(text)) score = 4;
      else if (/đồng ý/i.test(text)) score = 3;
      else if (/nộp bài/i.test(text)) score = 2;
      buttons.push({ el, text, score });
    }
  }
  if (buttons.length === 0) return { ok: false, reason: 'confirm_not_found' };
  const byEl = new Map();
  for (const button of buttons) {
    const previous = byEl.get(button.el);
    if (!previous || button.score > previous.score) byEl.set(button.el, button);
  }
  const chosen = Array.from(byEl.values()).sort((a, b) => b.score - a.score)[0];
  try {
    chosen.el.click();
  } catch (err) {
    return { ok: false, reason: String(err && err.message ? err.message : err) };
  }
  return { ok: true, text: chosen.text };
}

/* ---------- Node-side page operations ---------- */

function pageReadUserId() {
  try {
    const raw = localStorage.getItem('userInfo');
    if (!raw) return null;
    const info = JSON.parse(raw);
    if (!info || typeof info !== 'object') return null;
    return info.userId !== undefined && info.userId !== null ? String(info.userId) : null;
  } catch (_err) {
    return null;
  }
}

function pageFetchTestInfo({ apiBase, testId }) {
  return (async () => {
    let token = '';
    try { token = localStorage.getItem('token') || ''; } catch (_err) { token = ''; }
    if (!token) return { ok: false, error: 'Chưa đăng nhập: không tìm thấy token trong localStorage' };
    try {
      const res = await fetch(`${apiBase}/school-online/exam/test/info/${encodeURIComponent(testId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        credentials: 'omit'
      });
      let payload = null;
      try { payload = await res.json(); } catch (_err) { payload = null; }
      if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
      return { ok: true, status: res.status, data: payload };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  })();
}

function pageFetchExamDetail({ apiBase, examId }) {
  return (async () => {
    let token = '';
    try { token = localStorage.getItem('token') || ''; } catch (_err) { token = ''; }
    if (!token) return { ok: false, error: 'Chưa đăng nhập: không tìm thấy token trong localStorage' };
    try {
      const res = await fetch(`${apiBase}/school-online/exam/detail/${encodeURIComponent(examId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        credentials: 'omit'
      });
      let payload = null;
      try { payload = await res.json(); } catch (_err) { payload = null; }
      if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
      if (!payload || typeof payload !== 'object') return { ok: false, status: res.status, error: 'Phản hồi exam/detail rỗng' };
      return { ok: true, status: res.status, data: payload };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  })();
}

function resolveAccountFromVault(accountRef) {
  const accountVault = require('./account-vault');
  const loaded = accountVault.loadVault();
  const data = loaded && loaded.data ? loaded.data : {};
  const list = Array.isArray(data.accounts) ? data.accounts : [];
  const wanted = String(accountRef || '').trim();
  if (!wanted) throw new Error('Thiếu tên tài khoản.');
  const lower = wanted.toLowerCase();
  let found = list.find(acc => acc && (acc.id === wanted || acc.label === wanted || acc.username === wanted));
  if (!found) {
    found = list.find(acc => acc && typeof acc.username === 'string'
      && acc.username.toLowerCase().startsWith(`${lower}@`));
  }
  if (!found) throw new Error(`Không tìm thấy tài khoản "${wanted}" trong vault.`);
  if (found.enabled === false) throw new Error(`Tài khoản "${found.label || wanted}" đang TẮT trong vault.`);
  if (!found.username || !found.password) throw new Error(`Tài khoản "${found.label || wanted}" thiếu tên đăng nhập hoặc mật khẩu.`);
  return {
    username: String(found.username),
    password: String(found.password),
    label: String(found.label || found.id || wanted)
  };
}

async function waitForAuthState(page, timeoutMs = 15000) {
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  while (Date.now() < deadline) {
    try {
      const state = await page.evaluate(() => {
        let token = false;
        try { token = !!localStorage.getItem('token'); } catch (_err) {}
        return {
          token,
          loginPath: /\/login(?:[/?#]|$)/i.test(location.pathname),
          passwordField: !!document.querySelector('input[type="password"]')
        };
      });
      if (state.passwordField || state.loginPath || state.token) return true;
    } catch (_err) { /* navigation in progress */ }
    await sleep(300);
  }
  return false;
}

async function ensureLoggedIn(page, account) {
  const bulkRunner = require('./bulk-runner');
  if (!(await bulkRunner.isLoginPage(page))) {
    await waitForAuthState(page, 12000);
    if (!(await bulkRunner.isLoginPage(page))) return false;
  }
  if (!account) {
    throw new Error('Trang đăng nhập xuất hiện: hãy dùng --account <tài khoản vault> hoặc --profile đã đăng nhập.');
  }
  await bulkRunner.login(page, { username: account.username, password: account.password });
  return true;
}

async function resolveExamTestId(page, examId) {
  let result;
  try {
    result = await page.evaluate(pageFetchExamDetail, { apiBase: ES.EXAM_API_BASE, examId: String(examId) });
  } catch (err) {
    return { ok: false, error: `Không đọc được exam/detail: ${err && err.message ? err.message : String(err)}` };
  }
  if (!result || !result.ok) {
    return { ok: false, error: `Không đọc được exam/detail/${examId}: ${result && result.error ? result.error : 'lỗi không rõ'}` };
  }
  const list = result.data && Array.isArray(result.data.data) ? result.data.data : [];
  const tests = list.filter(item => item && item.id);
  if (!tests.length) return { ok: false, error: `Exam ${examId} không có bài thi nào cho tài khoản này.` };
  const chosen = tests[0];
  return {
    ok: true,
    testId: String(chosen.id),
    name: chosen.name ? String(chosen.name) : '',
    total: tests.length
  };
}

function pageStartExam({ apiBase, testId }) {
  return (async () => {
    let token = '';
    try { token = localStorage.getItem('token') || ''; } catch (_err) { token = ''; }
    if (!token) return { ok: false, error: 'Chưa đăng nhập: không tìm thấy token trong localStorage' };
    let res = null;
    try {
      res = await fetch(`${apiBase}/school-online/exam/test/start/${encodeURIComponent(testId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        credentials: 'omit'
      });
    } catch (err) {
      return { ok: false, network: true, error: String(err && err.message ? err.message : err) };
    }
    let payload = null;
    try { payload = await res.json(); } catch (_err) { payload = null; }
    const obj = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
    const msg = obj && typeof obj.message === 'string' && obj.message.trim() ? obj.message.trim() : '';
    if (!res.ok) {
      return { ok: false, status: res.status, error: msg ? `${msg} (HTTP ${res.status})` : `HTTP ${res.status}` };
    }
    if (msg) return { ok: false, status: res.status, error: msg };
    if (!obj) return { ok: false, status: res.status, error: 'Có lỗi xảy ra khi bắt đầu, vui lòng liên hệ quản trị!' };
    const serverTime = Number(obj.serverTime);
    if (Number.isFinite(serverTime) && serverTime > 1e6) {
      try {
        const rawUser = localStorage.getItem('userInfo');
        const user = rawUser ? JSON.parse(rawUser) : null;
        const uid = user && user.userId !== undefined && user.userId !== null ? String(user.userId) : '';
        if (uid) localStorage.setItem(`timeStart${uid}${testId}`, String(Math.round(serverTime)));
      } catch (_err) { /* ignore */ }
    }
    return { ok: true, status: res.status, data: obj };
  })();
}

function pageSubmitCompletionText() {
  const text = String(document.body ? document.body.innerText || '' : '').replace(/\s+/g, ' ');
  const found = [];
  if (/nộp bài thành công/i.test(text)) found.push('Nộp bài thành công');
  if (/đang (?:được )?chấm điểm/i.test(text)) found.push('Đang chấm điểm');
  return found;
}

async function openBrowser(config, flags) {
  const puppeteer = require('puppeteer');
  if (config.mode === 'cdp') {
    return puppeteer.connect({ browserURL: config.cdp, defaultViewport: null });
  }
  const detected = browserRuntime.detectChrome();
  const options = browserRuntime.launchOptions(detected.path, flags && flags.headless === true);
  if (!options.executablePath) delete options.executablePath;
  options.userDataDir = config.profile;
  return puppeteer.launch(options);
}

async function acquirePage(browser, attached) {
  if (!attached) {
    const pages = await browser.pages().catch(() => []);
    if (pages && pages[0]) return pages[0];
  }
  return browser.newPage();
}

async function installDebugMonitor(page) {
  await page.evaluateOnNewDocument(host => {
    try {
      if (location.hostname === host) localStorage.setItem('debug_monitor', 'true');
    } catch (_err) { /* ignore */ }
  }, ES.THI_HOST);
}

async function readDebugMonitor(page) {
  try {
    return await page.evaluate(() => {
      try { return localStorage.getItem('debug_monitor'); } catch (_err) { return null; }
    });
  } catch (_err) {
    return null;
  }
}

async function ensureDebugMonitor(page, allowReload) {
  let value = await readDebugMonitor(page);
  if (value === 'true') return true;
  if (!allowReload) return false;
  const host = await page.evaluate(() => location.hostname).catch(() => '');
  if (host !== ES.THI_HOST) return false;
  await page.evaluate(expectedHost => {
    try {
      if (location.hostname === expectedHost) localStorage.setItem('debug_monitor', 'true');
    } catch (_err) { /* ignore */ }
  }, ES.THI_HOST).catch(() => {});
  value = await readDebugMonitor(page);
  if (value !== 'true') return false;
  try {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  } catch (_err) {
    return false;
  }
  return (await readDebugMonitor(page)) === 'true';
}

async function readUserIdFromPage(page) {
  try {
    const value = await page.evaluate(pageReadUserId);
    return value || null;
  } catch (_err) {
    return null;
  }
}

async function fetchTestInfoFromPage(page, testId) {
  let result;
  try {
    result = await page.evaluate(pageFetchTestInfo, { apiBase: ES.EXAM_API_BASE, testId: String(testId) });
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
  if (!result || !result.ok) {
    return { ok: false, error: result && result.error ? result.error : 'Không gọi được test/info', status: result && result.status };
  }
  const data = ES.unwrapTestInfo(result.data);
  if (!data || typeof data !== 'object') return { ok: false, error: 'Phản hồi test/info không hợp lệ' };
  return { ok: true, data };
}

async function startExamViaApi(page, testId) {
  let result;
  try {
    result = await page.evaluate(pageStartExam, { apiBase: ES.EXAM_API_BASE, testId: String(testId) });
  } catch (err) {
    return { ok: false, network: true, error: String(err && err.message ? err.message : err) };
  }
  if (!result || !result.ok) {
    return {
      ok: false,
      error: result && result.error ? result.error : 'Không gọi được API bắt đầu',
      status: result && result.status,
      network: !!(result && result.network)
    };
  }
  const data = ES.unwrapTestInfo(result.data);
  return { ok: true, status: result.status, data };
}

async function waitForDoingTestInfo(page, testId, timeoutMs) {
  const until = Date.now() + (timeoutMs || 0);
  let lastData = null;
  let lastError = null;
  while (true) {
    const info = await fetchTestInfoFromPage(page, testId);
    if (info.ok) {
      lastData = info.data;
      const startNum = Number(info.data.startTime);
      if (Number.isFinite(startNum) && startNum > 0) return { ok: true, data: info.data };
      lastError = 'test/info chưa có startTime';
    } else {
      lastError = info.error || 'Không đọc được test/info';
    }
    if (Date.now() >= until) break;
    await sleep(500);
  }
  return { ok: false, data: lastData, error: lastError || 'Thiếu startTime trong test/info' };
}

async function waitForDoingUrl(page, testId, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const route = ES.parseRoute(page.url());
      if (route.kind === 'doing' && String(route.testId) === String(testId)) return true;
    } catch (_err) { /* ignore */ }
    await sleep(250);
  }
  return false;
}

async function waitAndHandleRegulationModal(page, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    let res = null;
    try {
      res = await page.evaluate(pageClickRegulationModal);
    } catch (_err) {
      res = null;
    }
    if (res && res.ok) {
      console.log(`Đã bấm xác nhận modal quy chế: "${res.text}".`);
      return res;
    }
    await sleep(300);
  }
  console.log('Không thấy modal quy chế trong thời gian chờ (bỏ qua, không bấm bừa).');
  return { ok: false, reason: 'modal_not_found' };
}

async function readIdbEntryInPage(page, storeName, key, timeoutMs) {
  try {
    const res = await page.evaluate(pageReadIdbEntry, {
      dbName: ES.IDB.dbName,
      storeName,
      key,
      timeoutMs: timeoutMs || IDB_READ_TIMEOUT_MS
    });
    return res || { ok: false, error: 'IndexedDB không trả dữ liệu' };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

async function waitForIdbSnapshot(page, testId, timeoutMs, pollMs) {
  const until = Date.now() + timeoutMs;
  let lastError = null;
  while (true) {
    const userId = await readUserIdFromPage(page);
    if (userId) {
      const key = `JSON_testDetail_${userId}_${testId}`;
      const res = await readIdbEntryInPage(page, ES.IDB.storeExam, key, IDB_READ_TIMEOUT_MS);
      if (res && res.ok && !res.missing && res.value !== null && res.value !== undefined) {
        let raw = res.value;
        if (typeof raw === 'string') {
          try { raw = JSON.parse(raw); } catch (_err) { raw = null; }
        }
        if (raw && typeof raw === 'object') {
          const snapshot = ES.normalizeTestDetail(raw);
          if (snapshot.questions.length > 0) {
            if (!snapshot.testId) snapshot.testId = String(testId);
            return { snapshot, source: 'idb', meta: { key, ts: res.ts === undefined ? null : res.ts } };
          }
        }
      } else if (res && res.error) {
        lastError = res.error;
      }
    }
    if (Date.now() >= until) break;
    await sleep(pollMs || IDB_POLL_MS);
  }
  return { snapshot: null, source: null, error: lastError || 'Không tìm thấy JSON_testDetail trong IndexedDB trong thời gian chờ' };
}

async function extractDomSnapshot(page, testId) {
  try {
    const detail = await page.evaluate(pageExtractDomDetail);
    if (!detail || !Array.isArray(detail.data) || detail.data.length === 0) return null;
    const snapshot = ES.normalizeTestDetail(detail);
    if (snapshot.questions.length === 0) return null;
    if (!snapshot.testId) snapshot.testId = String(testId);
    return snapshot;
  } catch (_err) {
    return null;
  }
}

async function fillAnswers(page, answers, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const timing = opts.timing || null;
  const delayMs = Number.isFinite(opts.delayMs) ? opts.delayMs : FILL_DELAY_MS;
  const runDeadlineMs = Number.isFinite(opts.runDeadlineMs) ? opts.runDeadlineMs : Infinity;
  const retryPasses = Number.isInteger(opts.retryPasses) && opts.retryPasses >= 1 ? opts.retryPasses : FILL_RETRY_PASSES;
  const retryPauseMs = Number.isFinite(opts.retryPauseMs) ? opts.retryPauseMs : FILL_RETRY_PAUSE_MS;
  const readyWaitMs = Number.isFinite(opts.readyWaitMs) ? opts.readyWaitMs : FILL_READY_WAIT_MS;
  const wait = typeof opts.sleep === 'function' ? opts.sleep : sleep;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const list = Array.isArray(answers) ? answers.filter(Boolean) : [];
  const entries = list.map(answer => ({
    answer,
    record: {
      stepId: answer.stepId,
      number: answer.number,
      letter: answer.letter,
      ok: false,
      reason: 'not_attempted',
      attempts: 0
    }
  }));
  const collect = () => entries.map(entry => entry.record);
  if (!timing || !timing.deadlineAt) {
    return { results: collect(), clicked: 0, verified: 0, attempted: 0, error: 'missing_deadline' };
  }
  if (typeof page.waitForFunction === 'function') {
    try {
      await page.waitForFunction(() => {
        if (document.querySelector('[id^="step-"] input[type="radio"]')) return true;
        return !!document.querySelector('[id^="step-"] textarea, [id^="step-"] input[type="text"]');
      }, { timeout: readyWaitMs });
    } catch (_err) { /* DOM có thể đã sẵn sàng một phần; tiếp tục và để từng câu báo lỗi */ }
  }
  const serverNowSec = () => Math.floor(now() / 1000) + (Number.isFinite(timing.serverOffset) ? timing.serverOffset : 0);
  let remaining = entries.slice();
  for (let pass = 0; pass < retryPasses && remaining.length > 0; pass++) {
    if (pass > 0) await wait(retryPauseMs);
    const nextRemaining = [];
    for (const item of remaining) {
      if (now() > runDeadlineMs) {
        item.record.ok = false;
        item.record.reason = 'timeout';
        continue;
      }
      if (serverNowSec() >= timing.deadlineAt) {
        item.record.ok = false;
        item.record.reason = 'deadline_passed';
        continue;
      }
      const { answer, record } = item;
      record.attempts += 1;
      let res;
      try {
        res = await page.evaluate(pageClickOption, {
          stepId: String(answer.stepId),
          index: Number.isInteger(answer.index) ? answer.index : null,
          idOption: answer.idOption === undefined ? null : answer.idOption
        });
      } catch (err) {
        res = { ok: false, reason: String(err && err.message ? err.message : err) };
      }
      if (res && res.ok) {
        record.ok = true;
        record.reason = null;
      } else {
        record.ok = false;
        record.reason = res && res.reason ? res.reason : 'not_checked';
        nextRemaining.push(item);
      }
      if (delayMs > 0) await wait(delayMs);
    }
    remaining = nextRemaining;
  }
  let verified = 0;
  for (const { answer, record } of entries) {
    if (!record.ok) continue;
    let check = null;
    try {
      check = await page.evaluate(pageIsOptionChecked, {
        stepId: String(answer.stepId),
        index: Number.isInteger(answer.index) ? answer.index : null,
        idOption: answer.idOption === undefined ? null : answer.idOption
      });
    } catch (_err) {
      check = null;
    }
    if (check && check.ok === false && check.reason !== 'step_not_found') {
      record.ok = false;
      record.reason = check.reason || 'verify_failed';
      continue;
    }
    if (check === null || check.ok === true) verified += 1;
  }
  const results = collect();
  const clicked = results.filter(item => item.ok).length;
  return { results, clicked, verified, attempted: entries.length };
}

async function waitAndClickSubmitButton(page, timeoutMs) {
  const until = Date.now() + timeoutMs;
  let lastReason = null;
  while (Date.now() < until) {
    try {
      const res = await page.evaluate(pageClickSubmitButton);
      if (res && res.ok) return res;
      if (res && res.reason) lastReason = res.reason;
    } catch (err) {
      lastReason = err && err.message ? err.message : String(err);
    }
    await sleep(250);
  }
  return { ok: false, error: `Không tìm thấy nút "Nộp bài" khả dụng sau ${Math.round(timeoutMs / 1000)}s${lastReason ? ` (${lastReason})` : ''}` };
}

async function waitAndClickSubmitConfirm(page, timeoutMs) {
  const until = Date.now() + timeoutMs;
  let lastReason = null;
  while (Date.now() < until) {
    try {
      const res = await page.evaluate(pageClickSubmitConfirm);
      if (res && res.ok) return res;
      if (res && res.reason) lastReason = res.reason;
    } catch (err) {
      lastReason = err && err.message ? err.message : String(err);
    }
    await sleep(300);
  }
  return { ok: false, error: `Không tìm thấy nút xác nhận trong modal nộp bài sau ${Math.round(timeoutMs / 1000)}s${lastReason ? ` (${lastReason})` : ''}` };
}

async function probeSubmitCompletion(page, testId, options) {
  const opts = options && typeof options === 'object' ? options : {};
  let route = null;
  try { route = ES.parseRoute(page.url()); } catch (_err) { route = null; }
  if (route && route.isExamSchool && route.kind !== 'doing') {
    return { completed: true, signal: `route:${route.kind || 'other'}`, route };
  }
  try {
    if (typeof page.evaluate !== 'function') throw new Error('no_evaluate');
    const signals = await page.evaluate(pageSubmitCompletionText);
    if (Array.isArray(signals) && signals.length > 0) {
      return { completed: true, signal: signals[0], route };
    }
  } catch (_err) { /* ignore */ }
  try {
    const uid = opts.userId || await readUserIdFromPage(page);
    if (uid) {
      const entry = await readIdbEntryInPage(page, ES.IDB.storeState, `done${testId}${uid}`, opts.idbTimeoutMs || 2500);
      if (entry && entry.ok && !entry.missing && entry.value !== null && entry.value !== undefined) {
        return { completed: true, signal: 'IDB exam-state done marker', route };
      }
    }
  } catch (_err) { /* ignore */ }
  return { completed: false, signal: null, route };
}

async function waitForSubmitGate(page, testId, initialTiming, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const hardDeadline = Number.isFinite(opts.runDeadlineMs) ? opts.runDeadlineMs : Date.now() + DEFAULT_TIMEOUT_MIN * 60 * 1000;
  const timeoutLabel = opts.timeoutMin !== undefined ? opts.timeoutMin : DEFAULT_TIMEOUT_MIN;
  let timing = initialTiming;
  let testInfo = null;
  let lastGate = null;
  console.log(`Đang chờ đủ cổng nộp bài (gate hiện tại: ${timing ? timing.gateReason : 'unknown'}); poll test/info mỗi ${Math.round(GATE_POLL_MS / 1000)}s...`);
  while (true) {
    const infoRes = await fetchTestInfoFromPage(page, testId);
    if (infoRes.ok) {
      testInfo = infoRes.data;
      timing = computeServerTiming(testInfo);
    }
    if (timing && timing.canSubmitNow === true) return { ok: true, timing, testInfo };
    if (timing && timing.gateReason === 'expired') {
      return { ok: false, error: 'đã hết giờ làm bài (deadline)', timing, testInfo };
    }
    if (Date.now() >= hardDeadline) {
      return { ok: false, error: `hết thời gian chờ (--timeout-min ${timeoutLabel} phút)`, timing, testInfo };
    }
    if (timing && timing.gateReason !== lastGate) {
      lastGate = timing.gateReason;
      console.log(`Chưa tới cổng nộp: gate=${timing.gateReason}, còn ${timing.remainingSec}s tới deadline.`);
    }
    let waitMs = GATE_POLL_MS;
    if (timing && Number.isFinite(timing.earliestSubmitAt)) {
      const serverNow = Math.floor(Date.now() / 1000) + (Number.isFinite(timing.serverOffset) ? timing.serverOffset : 0);
      const untilGateMs = (timing.earliestSubmitAt + 1 - serverNow) * 1000;
      if (untilGateMs > 0) waitMs = Math.min(waitMs, Math.max(200, untilGateMs + 150));
    }
    const remainMs = hardDeadline - Date.now();
    if (remainMs <= 0) {
      return { ok: false, error: `hết thời gian chờ (--timeout-min ${timeoutLabel} phút)`, timing, testInfo };
    }
    await sleep(Math.min(waitMs, remainMs));
  }
}

async function submitExam(page, testId, timing, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const log = typeof opts.log === 'function' ? opts.log : message => console.log(message);
  const fetchInfo = typeof opts.fetchTestInfo === 'function'
    ? opts.fetchTestInfo
    : () => fetchTestInfoFromPage(page, testId);
  const probe = typeof opts.probeCompletion === 'function'
    ? opts.probeCompletion
    : () => probeSubmitCompletion(page, testId, opts);
  const clickSubmit = typeof opts.clickSubmit === 'function'
    ? opts.clickSubmit
    : timeoutMs => waitAndClickSubmitButton(page, timeoutMs);
  const clickConfirm = typeof opts.clickConfirm === 'function'
    ? opts.clickConfirm
    : timeoutMs => waitAndClickSubmitConfirm(page, timeoutMs);
  const readRoute = typeof opts.readRoute === 'function'
    ? opts.readRoute
    : () => ES.parseRoute(page.url());

  return ES.runSubmitFlow({
    ...opts,
    testId,
    timing,
    fetchTestInfo: fetchInfo,
    probeCompletion: probe,
    clickSubmit,
    clickConfirm,
    readRoute,
    log,
    sleep: typeof opts.sleep === 'function' ? opts.sleep : sleep
  });
}

/* ---------- Orchestration ---------- */

async function runPrepared(args) {
  let answersRaw = null;
  try {
    answersRaw = resolveAnswersRaw(args);
  } catch (err) {
    console.error(`Lỗi: ${err && err.message ? err.message : String(err)}`);
    return 2;
  }
  const browserConfig = resolveBrowserConfig(args);
  if (!browserConfig.mode) {
    console.error(`Lỗi: ${browserConfig.error}`);
    return 2;
  }
  if (!args.testId && !args.examId) {
    console.error('Lỗi: URL/testId không hợp lệ (cần trang intro/doing hoặc /exam-school/exam/<examId>)');
    return 2;
  }
  let account = null;
  if (args.account) {
    try {
      account = resolveAccountFromVault(args.account);
    } catch (err) {
      console.error(`Lỗi tài khoản: ${err && err.message ? err.message : String(err)}`);
      return 2;
    }
  }
  const runDeadlineMs = Date.now() + args.timeoutMin * 60 * 1000;
  let browser = null;
  let page = null;
  let attached = false;

  try {
    browser = await openBrowser(browserConfig, args);
    attached = browserConfig.mode === 'cdp';
    page = await acquirePage(browser, attached);
    const requestedRoute = ES.parseRoute(args.url);
    const entryUrl = args.dryRun && requestedRoute.kind === 'doing'
      ? `https://${ES.THI_HOST}/exam-school/${encodeURIComponent(args.testId)}`
      : args.url;
    if (!args.dryRun) await installDebugMonitor(page);
    await page.goto(entryUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    if (account) {
      let loggedIn = false;
      try {
        loggedIn = await ensureLoggedIn(page, account);
      } catch (err) {
        console.error(`Lỗi đăng nhập: ${err && err.message ? err.message : String(err)}`);
        return 1;
      }
      if (loggedIn) {
        console.log(`Đã đăng nhập bằng tài khoản ${account.label}.`);
        await page.goto(entryUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      }
    } else {
      try {
        await ensureLoggedIn(page, null);
      } catch (err) {
        console.error(`Lỗi đăng nhập: ${err && err.message ? err.message : String(err)}`);
        return 1;
      }
    }
    let targetUrl = entryUrl;
    let testId = args.testId;
    if (!testId && args.examId) {
      const resolved = await resolveExamTestId(page, args.examId);
      if (!resolved.ok) {
        console.error(`Lỗi: ${resolved.error}`);
        return 1;
      }
      testId = resolved.testId;
      if (resolved.total > 1) {
        console.log(`Cảnh báo: exam có ${resolved.total} bài thi, dùng bài đầu tiên${resolved.name ? ` (${resolved.name})` : ''}.`);
      }
      targetUrl = `https://${ES.THI_HOST}/exam-school/${encodeURIComponent(testId)}`;
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    }
    const route = ES.parseRoute(targetUrl);
    if (!testId || !['intro', 'doing'].includes(route.kind)) {
      console.error('Lỗi: URL/testId không hợp lệ (cần trang intro/doing trên thi.onluyen.vn/exam-school)');
      return 2;
    }
    if (args.dryRun) {
      const infoRes = await fetchTestInfoFromPage(page, testId);
      const testInfo = infoRes.ok ? infoRes.data : null;
      const timing = testInfo ? computeServerTiming(testInfo) : null;
      const plan = buildPlan({ mode: 'dry-run', route, testInfo, timing, snapshot: null, keyResult: null, flags: args });
      console.log(formatStatusSummary({
        testId,
        route,
        mode: 'dry-run',
        testInfo,
        timing,
        snapshot: null,
        snapshotSource: null,
        keyResult: null,
        answersProvided: answersRaw !== null,
        actions: plan.actions,
        flags: args
      }));
      const submission = ES.summarizeSubmission(testInfo);
      if (submission && submission.submitted) {
        console.log(`Trạng thái: đã nộp (${ES.formatSubmissionSummary(submission)}).`);
      } else if (submission && submission.answeredCount > 0) {
        console.log(`Trạng thái: đã lưu ${submission.answeredCount} câu, chưa có xác nhận nộp bài.`);
      }
      if (args.answers !== null || args.answersFile) {
        console.log('Ghi chú: dry-run chỉ đọc test/info; đáp án sẽ được kiểm tra sau khi có snapshot đề (cần --start --yes).');
      }
      if (args.autoFill || args.submit) {
        console.log('Ghi chú: dry-run (thiếu --start) không thực hiện --auto-fill/--submit.');
      }
      if (!infoRes.ok) {
        console.error(`Không đọc được test/info: ${infoRes.error}`);
        return 1;
      }
      return 0;
    }

    const introAllowsReload = route.kind === 'intro';
    if (route.kind === 'doing') {
      await waitAndHandleRegulationModal(page, 2500);
    }
    const debugMonitor = await ensureDebugMonitor(page, introAllowsReload);

    let testInfo = null;
    if (route.kind === 'intro') {
      const preActions = decideActions({
        dryRun: false,
        start: args.start,
        yes: args.yes,
        isDoing: false,
        hasAnswers: answersRaw !== null,
        autoFill: args.autoFill,
        submit: args.submit,
        waitGate: args.waitGate,
        canSubmitNow: false
      });
      if (!preActions.includes('start')) {
        console.error('Từ chối bắt đầu bài thi: thiếu --start --yes.');
        return 2;
      }
      const preInfo = await fetchTestInfoFromPage(page, testId);
      if (!preInfo.ok) {
        console.error(`Lỗi: không đọc được test/info trước khi bắt đầu: ${preInfo.error}`);
        return 1;
      }
      const guard = ES.evaluateStartGuard(preInfo.data, { testId });
      for (const warning of guard.warnings || []) console.log(`Cảnh báo: ${warning}`);
      if (!guard.ok) {
        if (guard.alreadyStarted && guard.navigateTo) {
          console.log(`Không gọi /start: ${guard.message} Đang vào trang làm bài...`);
          await page.goto(`https://${ES.THI_HOST}${guard.navigateTo}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
        } else {
          console.error(`Từ chối gọi API bắt đầu: ${guard.message}`);
          return 1;
        }
      } else {
        console.log('Cảnh báo: gọi API bắt đầu bài thi là hành động không thể hoàn tác (sẽ tính lượt làm bài).');
        const started = await startExamViaApi(page, testId);
        if (!started.ok) {
          console.error(`Lỗi: API bắt đầu thất bại: ${started.error}${started.network ? ' (lỗi mạng/timeout — có thể server đã tạo lượt; tải lại trang giới thiệu để kiểm tra trước khi thử lại)' : ''}`);
          return 1;
        }
        const startedExamId = started.data && started.data.examId;
        if (!startedExamId) {
          console.error('Lỗi: API bắt đầu không trả examId — kiểm tra lại trạng thái bài thi trên trang trước khi thử lại.');
          return 1;
        }
        console.log('Đã gọi API bắt đầu bài thi; đang chuyển sang trang làm bài...');
        await page.goto(`https://${ES.THI_HOST}/exam-school/doing/${encodeURIComponent(testId)}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      }
      const reached = await waitForDoingUrl(page, testId, DOING_URL_WAIT_MS);
      if (!reached) {
        const current = ES.parseRoute(page.url());
        console.error(`Lỗi: trang không chuyển sang /exam-school/doing/${testId} sau ${Math.round(DOING_URL_WAIT_MS / 1000)}s (đường dẫn hiện tại: ${current.pathname || 'không rõ'})`);
        return 1;
      }
      await waitAndHandleRegulationModal(page, REGULATION_MODAL_WAIT_MS);
    }

    const infoRes = await waitForDoingTestInfo(page, testId, TEST_INFO_WAIT_MS);
    if (infoRes.data) testInfo = infoRes.data;
    let timing = testInfo ? computeServerTiming(testInfo) : null;
    if (!infoRes.ok) {
      console.error(`Cảnh báo: chưa đọc được startTime từ test/info (${infoRes.error || 'thiếu startTime'}).`);
    }

    const snapRes = await waitForIdbSnapshot(page, testId, IDB_SNAPSHOT_WAIT_MS, IDB_POLL_MS);
    let snapshot = snapRes.snapshot;
    let snapshotSource = snapshot ? 'idb' : null;
    if (!snapshot) {
      const domSnapshot = await extractDomSnapshot(page, testId);
      if (domSnapshot) {
        snapshot = domSnapshot;
        snapshotSource = 'dom';
      }
    }
    if (!snapshot) {
      const apiSnapshot = await fetchApiSnapshot(testInfo, testId);
      if (apiSnapshot) {
        snapshot = apiSnapshot;
        snapshotSource = 'api';
      }
    }

    if (snapshot) {
      const outDir = path.resolve(args.out || DEFAULT_OUT_DIR);
      fs.mkdirSync(outDir, { recursive: true });
      const jsonPath = path.join(outDir, 'snapshot.json');
      const mdPath = path.join(outDir, 'snapshot.md');
      const meta = { testId, source: snapshotSource };
      fs.writeFileSync(jsonPath, ES.formatSnapshotJson(snapshot, meta), 'utf8');
      fs.writeFileSync(mdPath, ES.formatSnapshotMarkdown(snapshot, meta), 'utf8');
      console.log(`Đã lưu snapshot đề: ${jsonPath} và ${mdPath} (${snapshot.questions.length} câu, nguồn=${snapshotSource}).`);
    } else {
      console.error(`Không lấy được snapshot đề từ IndexedDB/DOM/API (${snapRes.error || 'timeout'}).`);
    }

    const answersProvided = answersRaw !== null;
    let keyResult = null;
    if (snapshot && answersProvided) {
      keyResult = ES.parseAnswerKey(answersRaw, snapshot.questions);
    }
    const hasValidAnswers = !!(keyResult && keyResult.answers.length > 0 && keyResult.errors.length === 0);
    const actions = decideActions({
      dryRun: false,
      start: args.start,
      yes: args.yes,
      isDoing: true,
      autoFill: args.autoFill,
      hasAnswers: hasValidAnswers,
      submit: args.submit,
      waitGate: args.waitGate,
      canSubmitNow: !!(timing && timing.canSubmitNow)
    });
    console.log(formatStatusSummary({
      testId,
      route,
      mode: 'run',
      testInfo,
      timing,
      snapshot,
      snapshotSource,
      keyResult,
      answersProvided,
      actions,
      flags: args,
      debugMonitor
    }));

    if (!snapshot) return 1;
    if (keyResult && keyResult.errors.length > 0) {
      console.error(`Đáp án có ${keyResult.errors.length} lỗi; dừng trước khi điền/nộp.`);
      return 1;
    }

    let fillIncomplete = false;
    if (args.autoFill) {
      if (!keyResult || keyResult.answers.length === 0) {
        console.error('Không có đáp án hợp lệ để điền (cần --answers hoặc --answers-file hợp lệ).');
        return 1;
      }
      if (!timing || !timing.deadlineAt) {
        console.error('Không xác định được deadline từ test/info; từ chối tự động điền để tránh quá hạn.');
        return 1;
      }
      const fillRes = await fillAnswers(page, keyResult.answers, {
        timing,
        delayMs: FILL_DELAY_MS,
        runDeadlineMs
      });
      console.log(`Đã bấm chọn ${fillRes.clicked}/${keyResult.answers.length} câu (xác nhận checked: ${fillRes.verified}).`);
      const failed = fillRes.results.filter(item => !item.ok);
      if (failed.length > 0) {
        fillIncomplete = true;
        console.error(`Có ${failed.length} câu chưa điền được: ${failed.map(item => `${item.number || item.stepId}:${item.reason || 'lỗi'}`).join(', ')}`);
      }
      if (fillRes.clicked > 0) await sleep(500);
    } else if (answersProvided && keyResult) {
      if (keyResult.missing.length > 0) {
        console.log(`Thiếu đáp án cho câu: ${keyResult.missing.join(', ')} (chưa điền vì không có --auto-fill).`);
      } else {
        console.log('Đáp án hợp lệ (chưa điền vì không có --auto-fill).');
      }
    }

    if (args.submit) {
      if (args.yes !== true) {
        console.error('Từ chối nộp bài: thiếu --yes.');
        return 2;
      }
      if (fillIncomplete) {
        console.error('Bỏ qua nộp bài vì điền đáp án chưa đủ.');
        return 1;
      }
      if (!timing || timing.canSubmitNow !== true) {
        if (!args.waitGate) {
          console.error(`Chưa đủ điều kiện nộp bài (gate=${timing ? timing.gateReason : 'no_timing'}); dùng --wait-gate để chờ tới cổng nộp.`);
          return 1;
        }
        const gateRes = await waitForSubmitGate(page, testId, timing, {
          runDeadlineMs,
          timeoutMin: args.timeoutMin
        });
        if (gateRes.testInfo) testInfo = gateRes.testInfo;
        if (gateRes.timing) timing = gateRes.timing;
        if (!gateRes.ok) {
          console.error(`Không thể nộp bài: ${gateRes.error} (gate=${timing ? timing.gateReason : 'unknown'})`);
          return 1;
        }
      }
      if (!timing || timing.canSubmitNow !== true) {
        console.error(`Từ chối nộp bài: cổng thời gian chưa mở (gate=${timing ? timing.gateReason : 'no_timing'}).`);
        return 1;
      }
      const submitRes = await submitExam(page, testId, timing);
      if (!submitRes.ok) {
        console.error(`Nộp bài thất bại/không xác nhận: ${submitRes.error || 'lỗi không rõ'}`);
        return 1;
      }
      const summaryText = ES.formatSubmissionSummary(submitRes.summary);
      if (submitRes.alreadySubmitted) {
        console.log(`Bài đã được nộp trước đó (server xác nhận): ${summaryText}.`);
      } else {
        console.log(`Đã nộp bài và server xác nhận: ${summaryText} (${submitRes.signal}, ${submitRes.attempts} lần bấm).`);
      }
      return 0;
    }

    return 0;
  } finally {
    if (page) {
      try {
        if (!(typeof page.isClosed === 'function' && page.isClosed())) await page.close();
      } catch (_err) { /* ignore */ }
    }
    if (browser) {
      try {
        if (attached) await browser.disconnect();
        else await browser.close();
      } catch (_err) { /* ignore */ }
    }
  }
}

async function main(argv) {
  const list = Array.isArray(argv) ? argv : process.argv.slice(2);
  const args = parseArgs(list);
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.errors.length > 0) {
    for (const message of args.errors) console.error(`Lỗi: ${message}`);
    if (!args.url && !args.testId) console.log(`\n${USAGE}`);
    else console.error('Chạy `node cli/thi-exam.js --help` để xem hướng dẫn.');
    return 2;
  }
  try {
    return await runPrepared(args);
  } catch (err) {
    console.error(`Lỗi: ${err && err.message ? err.message : String(err)}`);
    return 1;
  }
}

module.exports = {
  USAGE,
  DEFAULT_OUT_DIR,
  DEFAULT_TIMEOUT_MIN,
  parseArgs,
  parseExamContainerUrl,
  resolveBrowserConfig,
  resolveAccountFromVault,
  resolveExamTestId,
  resolveAnswersRaw,
  decideActions,
  buildPlan,
  computeServerTiming,
  unwrapTestInfo: ES.unwrapTestInfo,
  formatStatusSummary,
  startExamViaApi,
  isSubmittedInfo: ES.isSubmittedInfo,
  summarizeSubmission: ES.summarizeSubmission,
  formatSubmissionSummary: ES.formatSubmissionSummary,
  probeSubmitCompletion,
  submitExam,
  fillAnswers,
  fetchTestInfoFromPage,
  readUserIdFromPage,
  waitForSubmitGate,
  main
};

if (require.main === module) {
  main(process.argv.slice(2))
    .then(code => { process.exitCode = code; })
    .catch(err => {
      console.error(`Lỗi: ${err && err.message ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
