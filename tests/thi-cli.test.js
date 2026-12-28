'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { mock } = require('node:test');

const ES = require('../adapters/exam-school');
const thiCli = require('../cli/thi-exam');

const cliPath = path.join(__dirname, '..', 'cli', 'thi-exam.js');
const fixturePath = path.join(__dirname, 'fixtures', 'exam-school', 'testdetail.sample.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const INTRO_URL = 'https://thi.onluyen.vn/exam-school/test-abc123';
const DOING_URL = 'https://thi.onluyen.vn/exam-school/doing/test-abc123';

// --- exports ---
for (const name of [
  'parseArgs', 'resolveBrowserConfig', 'resolveAnswersRaw', 'decideActions',
  'buildPlan', 'computeServerTiming', 'unwrapTestInfo', 'formatStatusSummary', 'main'
]) {
  assert.equal(typeof thiCli[name], 'function', `thi-exam phải export hàm ${name}`);
}

// --- parseArgs: mặc định là dry-run, chỉ đọc ---
const defaults = thiCli.parseArgs([INTRO_URL]);
assert.equal(defaults.errors.length, 0);
assert.deepEqual(Object.keys(defaults).sort(), [
  'account', 'answers', 'answersFile', 'autoFill', 'cdp', 'dryRun', 'errors', 'examId',
  'headless', 'help', 'out', 'profile', 'start', 'submit', 'testId', 'timeoutMin',
  'url', 'waitGate', 'yes'
].sort());
assert.equal(defaults.url, INTRO_URL);
assert.equal(defaults.testId, 'test-abc123');
assert.equal(defaults.dryRun, true);
assert.equal(defaults.start, false);
assert.equal(defaults.submit, false);
assert.equal(defaults.yes, false);
assert.equal(defaults.autoFill, false);
assert.equal(defaults.waitGate, false);
assert.equal(defaults.headless, false);
assert.equal(defaults.answers, null);
assert.equal(defaults.answersFile, null);
assert.equal(defaults.profile, null);
assert.equal(defaults.cdp, null);
assert.equal(defaults.out, 'cache/thi-exam');
assert.equal(defaults.timeoutMin, 20);
assert.equal(defaults.help, false);

const byId = thiCli.parseArgs(['test-abc123']);
assert.equal(byId.errors.length, 0);
assert.equal(byId.url, INTRO_URL);
assert.equal(byId.testId, 'test-abc123');
assert.equal(byId.dryRun, true);

const doingDefault = thiCli.parseArgs([DOING_URL]);
assert.equal(doingDefault.errors.length, 0);
assert.equal(doingDefault.testId, 'test-abc123');
assert.equal(doingDefault.url, DOING_URL);
assert.equal(doingDefault.dryRun, true);

const helpArgs = thiCli.parseArgs(['--help']);
assert.equal(helpArgs.help, true);
assert.equal(helpArgs.errors.length, 0);

// --- parseArgs: cờ an toàn bắt buộc --yes ---
const startNoYes = thiCli.parseArgs([INTRO_URL, '--start']);
assert.equal(startNoYes.start, true);
assert.equal(startNoYes.dryRun, false);
assert.ok(startNoYes.errors.some(message => /--start cần kèm --yes/.test(message)));

const startYes = thiCli.parseArgs([INTRO_URL, '--start', '--yes']);
assert.deepEqual(startYes.errors, []);
assert.equal(startYes.start, true);
assert.equal(startYes.yes, true);
assert.equal(startYes.dryRun, false);

const submitNoYes = thiCli.parseArgs([INTRO_URL, '--submit']);
assert.equal(submitNoYes.submit, true);
assert.ok(submitNoYes.errors.some(message => /--submit cần kèm --yes/.test(message)));

const submitWait = thiCli.parseArgs([INTRO_URL, '--submit', '--yes', '--wait-gate', '--profile', 'C:/tmp/thi-profile']);
assert.deepEqual(submitWait.errors, []);
assert.equal(submitWait.submit, true);
assert.equal(submitWait.yes, true);
assert.equal(submitWait.waitGate, true);
assert.equal(submitWait.profile, 'C:/tmp/thi-profile');
assert.equal(submitWait.dryRun, true, 'không có --start thì vẫn là dry-run dù có --submit');

const fullRun = thiCli.parseArgs([
  INTRO_URL, '--start', '--yes', '--answers', '1A 2B', '--auto-fill',
  '--submit', '--yes', '--wait-gate', '--profile', 'C:/tmp/thi-profile',
  '--out', 'tmp-out', '--timeout-min', '25', '--headless'
]);
assert.deepEqual(fullRun.errors, []);
assert.equal(fullRun.start, true);
assert.equal(fullRun.yes, true);
assert.equal(fullRun.autoFill, true);
assert.equal(fullRun.answers, '1A 2B');
assert.equal(fullRun.submit, true);
assert.equal(fullRun.waitGate, true);
assert.equal(fullRun.dryRun, false);
assert.equal(fullRun.headless, true);
assert.equal(fullRun.out, 'tmp-out');
assert.equal(fullRun.timeoutMin, 25);

const answersFileOnly = thiCli.parseArgs([INTRO_URL, '--answers-file', 'answers.txt', '--auto-fill']);
assert.deepEqual(answersFileOnly.errors, []);
assert.equal(answersFileOnly.answersFile, 'answers.txt');
assert.equal(answersFileOnly.answers, null);

const cdpArgs = thiCli.parseArgs([INTRO_URL, '--cdp', 'http://127.0.0.1:9222']);
assert.deepEqual(cdpArgs.errors, []);
assert.equal(cdpArgs.cdp, 'http://127.0.0.1:9222');

const inlineArgs = thiCli.parseArgs(['abc123', `--timeout-min=15`, '--out=tmp-x']);
assert.deepEqual(inlineArgs.errors, []);
assert.equal(inlineArgs.timeoutMin, 15);
assert.equal(inlineArgs.out, 'tmp-x');

// --- parseArgs: các tổ hợp lỗi ---
const cases = [
  [[], /Thiếu URL/],
  [[INTRO_URL, '--start', '--yes', '--dry-run'], /--dry-run cùng --start/],
  [[INTRO_URL, '--wait-gate', '--yes'], /--wait-gate chỉ dùng cùng --submit/],
  [[INTRO_URL, '--auto-fill', '--start', '--yes'], /--auto-fill cần --answers hoặc --answers-file/],
  [[INTRO_URL, '--answers', '1A', '--answers-file', 'a.txt'], /Chỉ dùng một trong --answers hoặc --answers-file/],
  [[INTRO_URL, '--profile', 'a', '--cdp', 'http://127.0.0.1:9222'], /Chỉ dùng một trong --profile hoặc --cdp/],
  [[INTRO_URL, '--timeout-min', '0'], /--timeout-min phải là số dương/],
  [[INTRO_URL, '--timeout-min', 'abc'], /--timeout-min phải là số dương/],
  [[INTRO_URL, '--unknown'], /không được hỗ trợ/],
  [['https://app.onluyen.vn/exam-school/abc123'], /URL không hợp lệ/],
  [['https://thi.onluyen.vn/exam-school/history/abc123'], /URL không hợp lệ/],
  [['https://thi.onluyen.vn/exam-school/'], /URL không hợp lệ/],
  [['not a url!'], /URL\/testId không hợp lệ/],
  [[INTRO_URL, 'extra'], /Chỉ nhận 1 URL\/testId/]
];
for (const [argv, pattern] of cases) {
  const parsed = thiCli.parseArgs(argv);
  assert.ok(
    parsed.errors.some(message => pattern.test(message)),
    `argv=${JSON.stringify(argv)} phải báo lỗi khớp ${pattern}; nhận: ${JSON.stringify(parsed.errors)}`
  );
}

// --- resolveBrowserConfig ---
assert.equal(thiCli.resolveBrowserConfig({}, {}).mode, null);
assert.match(thiCli.resolveBrowserConfig({}, {}).error, /--profile/);
const profileConfig = thiCli.resolveBrowserConfig({ profile: 'C:/tmp/prof' }, {});
assert.equal(profileConfig.mode, 'profile');
assert.equal(profileConfig.profile, path.resolve('C:/tmp/prof'));
const envConfig = thiCli.resolveBrowserConfig({}, { THI_PROFILE: 'C:/tmp/env-prof' });
assert.equal(envConfig.mode, 'profile');
assert.equal(envConfig.profile, path.resolve('C:/tmp/env-prof'));
const cdpConfig = thiCli.resolveBrowserConfig({ cdp: 'http://127.0.0.1:9222' }, {});
assert.equal(cdpConfig.mode, 'cdp');
assert.equal(cdpConfig.cdp, 'http://127.0.0.1:9222');
const accountConfig = thiCli.resolveBrowserConfig({ account: 'phongnn238' }, {});
assert.equal(accountConfig.mode, 'profile');
assert.match(accountConfig.profile, /cache[\\/]thi-exam[\\/]profiles[\\/]phongnn238$/);
const accountArgs = thiCli.parseArgs([
  'https://thi.onluyen.vn/exam-school/exam/6b2627b1fa2f5507d4724477',
  '--account', 'phongnn238'
]);
assert.deepEqual(accountArgs.errors, []);
assert.equal(accountArgs.account, 'phongnn238');
assert.equal(accountArgs.examId, '6b2627b1fa2f5507d4724477');
assert.equal(accountArgs.testId, null);
assert.equal(accountArgs.dryRun, true);
assert.equal(
  thiCli.resolveExamTestId ? typeof thiCli.resolveExamTestId : null,
  'function'
);
assert.equal(typeof thiCli.resolveAccountFromVault, 'function');

// --- resolveAnswersRaw ---
assert.equal(thiCli.resolveAnswersRaw({ answers: '1A 2B', answersFile: null }), '1A 2B');
assert.equal(thiCli.resolveAnswersRaw({ answers: null, answersFile: null }), null);

// --- decideActions: matrix an toàn ---
assert.deepEqual(thiCli.decideActions({}), ['inspect'], 'mặc định thiếu dryRun vẫn phải là dry-run');
assert.deepEqual(thiCli.decideActions({ dryRun: true, start: true, yes: true, autoFill: true, hasAnswers: true, submit: true, canSubmitNow: true }), ['inspect'], 'dry-run không bao giờ start/fill/submit');
assert.deepEqual(thiCli.decideActions({ dryRun: false, start: true, yes: false }), ['inspect'], 'start cần --yes');
assert.deepEqual(thiCli.decideActions({ dryRun: false, start: true, yes: true }), ['inspect', 'start']);
assert.deepEqual(thiCli.decideActions({ dryRun: false, start: true, yes: true, isDoing: true }), ['inspect'], 'đang ở doing không bấm Bắt đầu lại');
assert.deepEqual(thiCli.decideActions({ dryRun: false, autoFill: true, hasAnswers: true }), ['inspect', 'fill']);
assert.deepEqual(thiCli.decideActions({ dryRun: false, autoFill: true, hasAnswers: false }), ['inspect']);
assert.deepEqual(thiCli.decideActions({ dryRun: false, submit: true, yes: false, canSubmitNow: true }), ['inspect'], 'submit cần --yes');
assert.deepEqual(thiCli.decideActions({ dryRun: false, submit: true, yes: true, canSubmitNow: false }), ['inspect'], 'chưa đủ cổng thì không submit nếu không wait-gate');
assert.deepEqual(thiCli.decideActions({ dryRun: false, submit: true, yes: true, canSubmitNow: false, waitGate: true }), ['inspect', 'wait-gate']);
assert.deepEqual(thiCli.decideActions({ dryRun: false, submit: true, yes: true, canSubmitNow: true }), ['inspect', 'submit']);
assert.deepEqual(
  thiCli.decideActions({ dryRun: false, start: true, yes: true, autoFill: true, hasAnswers: true, submit: true, canSubmitNow: true }),
  ['inspect', 'start', 'fill', 'submit']
);

// --- computeServerTiming: lệch giờ server, cổng 3' / 2/3 / deadline ---
const timingBase = { duration: 20, startTime: 1000, canSubmitAnytime: false };

const beforeGate = thiCli.computeServerTiming({ ...timingBase, serverTime: 1799 }, 1100);
assert.equal(beforeGate.serverOffset, 699);
assert.equal(beforeGate.localNowSec, 1100);
assert.equal(beforeGate.serverNowSec, 1799);
assert.equal(beforeGate.elapsedSec, 799);
assert.equal(beforeGate.earliestSubmitAt, 1800, 'cổng 2/3 của 20 phút = 800s sau start');
assert.equal(beforeGate.deadlineAt, 2200);
assert.equal(beforeGate.canSubmitNow, false);
assert.equal(beforeGate.gateReason, 'before_two_thirds');

const atGate = thiCli.computeServerTiming({ ...timingBase, serverTime: 1800 }, 1100);
assert.equal(atGate.serverOffset, 700);
assert.equal(atGate.serverNowSec, 1800);
assert.equal(atGate.elapsedSec, 800);
assert.equal(atGate.canSubmitNow, true);
assert.equal(atGate.gateReason, 'ok');

const atDeadline = thiCli.computeServerTiming({ ...timingBase, serverTime: 2200 }, 1100);
assert.equal(atDeadline.serverNowSec, 2200);
assert.equal(atDeadline.remainingSec, 0);
assert.equal(atDeadline.canSubmitNow, false);
assert.equal(atDeadline.gateReason, 'expired');
assert.equal(atDeadline.canAutoSubmitDue, true);

const early3Min = thiCli.computeServerTiming({ ...timingBase, serverTime: 1180 }, 1100);
assert.equal(early3Min.elapsedSec, 180);
assert.equal(early3Min.canSubmitNow, false);
assert.equal(early3Min.gateReason, 'too_early_3min');

const anytime = thiCli.computeServerTiming({ ...timingBase, serverTime: 1181, canSubmitAnytime: true }, 1100);
assert.equal(anytime.earliestSubmitAt, 1181);
assert.equal(anytime.canSubmitNow, true);
assert.equal(anytime.gateReason, 'ok');

const noServerTime = thiCli.computeServerTiming({ duration: 20, startTime: 1000 }, 1800);
assert.equal(noServerTime.serverOffset, 0);
assert.equal(noServerTime.canSubmitNow, true);

const noStart = thiCli.computeServerTiming({ duration: 20, serverTime: 1500 }, 1100);
assert.equal(noStart.startAt, null);
assert.equal(noStart.canSubmitNow, false);
assert.equal(noStart.gateReason, 'no_start');

// --- fixture: normalize + parseAnswerKey + plan fill ---
const snapshot = ES.normalizeTestDetail(fixture);
assert.equal(snapshot.questions.length, 3);
assert.deepEqual(snapshot.counts, { total: 3, multipleChoice: 2, other: 1 });

const keyOk = ES.parseAnswerKey('1A 2B 3A', snapshot.questions);
assert.deepEqual(keyOk.errors, []);
assert.deepEqual(keyOk.warnings, []);
assert.deepEqual(keyOk.missing, []);
assert.equal(keyOk.answers.length, 3);
assert.deepEqual(keyOk.answers.map(item => item.number), [1, 2, 3]);
assert.deepEqual(keyOk.answers.map(item => item.stepId), ['s1q1', 's2q1', 's2q2']);
assert.deepEqual(keyOk.answers.map(item => item.idOption), ['opt-s1q1-a', 'opt-s2q1-b', 'opt-s2q2-a']);
assert.deepEqual(keyOk.answers.map(item => item.index), [0, 1, 0]);
assert.deepEqual(keyOk.answers.map(item => item.letter), ['A', 'B', 'A']);

const fillPlan = keyOk.answers.map(item => ({ stepId: item.stepId, index: item.index, idOption: item.idOption }));
assert.deepEqual(fillPlan, [
  { stepId: 's1q1', index: 0, idOption: 'opt-s1q1-a' },
  { stepId: 's2q1', index: 1, idOption: 'opt-s2q1-b' },
  { stepId: 's2q2', index: 0, idOption: 'opt-s2q2-a' }
]);

const keyPartial = ES.parseAnswerKey('1A 3A', snapshot.questions);
assert.deepEqual(keyPartial.errors, []);
assert.deepEqual(keyPartial.missing, [2]);
assert.equal(keyPartial.answers.length, 2);

const keyInvalid = ES.parseAnswerKey('1E 2B', snapshot.questions);
assert.ok(keyInvalid.errors.some(message => /Câu 1.*vượt quá số lựa chọn/.test(message)));
assert.deepEqual(keyInvalid.missing, [1, 3]);
assert.equal(keyInvalid.answers.length, 1);
assert.equal(keyInvalid.answers[0].stepId, 's2q1');

const keyDuplicate = ES.parseAnswerKey('1A 1B 2C 3A', snapshot.questions);
assert.equal(keyDuplicate.errors.length, 0);
assert.equal(keyDuplicate.warnings.length, 1);
const q1 = keyDuplicate.answers.find(item => item.number === 1);
assert.equal(q1.letter, 'B', 'đáp án trùng: lấy giá trị cuối');
assert.equal(q1.idOption, 'opt-s1q1-b');
assert.equal(q1.index, 1);

const keyJson = ES.parseAnswerKey(JSON.stringify({ 1: 'B', 2: 'C', 3: 'A' }), snapshot.questions);
assert.deepEqual(keyJson.errors, []);
assert.equal(keyJson.answers.length, 3);
assert.equal(keyJson.answers.find(item => item.number === 2).idOption, 'opt-s2q1-c');

// --- buildPlan ---
const introRoute = ES.parseRoute(INTRO_URL);
const doingRoute = ES.parseRoute(DOING_URL);
const timingReady = thiCli.computeServerTiming({ ...timingBase, serverTime: 1800 }, 1100);

const dryPlan = thiCli.buildPlan({
  mode: 'dry-run',
  route: introRoute,
  timing: timingReady,
  snapshot,
  keyResult: keyOk,
  flags: { start: true, yes: true, autoFill: true, submit: true, waitGate: true, dryRun: true }
});
assert.equal(dryPlan.mode, 'dry-run');
assert.deepEqual(dryPlan.actions, ['inspect'], 'buildPlan dry-run không có start/fill/submit');
assert.equal(dryPlan.testId, 'test-abc123');
assert.deepEqual(dryPlan.snapshotCounts, { total: 3, multipleChoice: 2, other: 1 });

const runPlanIntro = thiCli.buildPlan({
  mode: 'run',
  route: introRoute,
  timing: timingReady,
  snapshot,
  keyResult: keyOk,
  flags: { start: true, yes: true, autoFill: true, submit: true, waitGate: true, dryRun: false }
});
assert.deepEqual(runPlanIntro.actions, ['inspect', 'start', 'fill', 'submit']);

const runPlanDoing = thiCli.buildPlan({
  mode: 'run',
  route: doingRoute,
  timing: timingReady,
  snapshot,
  keyResult: keyOk,
  flags: { start: true, yes: true, autoFill: true, submit: true, waitGate: true, dryRun: false }
});
assert.deepEqual(runPlanDoing.actions, ['inspect', 'fill', 'submit'], 'URL doing sẵn: không có action start');

const runPlanNotReady = thiCli.buildPlan({
  mode: 'run',
  route: doingRoute,
  timing: beforeGate,
  snapshot,
  keyResult: keyOk,
  flags: { start: true, yes: true, autoFill: true, submit: true, waitGate: true, dryRun: false }
});
assert.deepEqual(runPlanNotReady.actions, ['inspect', 'fill', 'wait-gate']);

// --- unwrapTestInfo ---
assert.deepEqual(thiCli.unwrapTestInfo({ data: { status: 0, duration: 20 } }), { status: 0, duration: 20 });
assert.deepEqual(thiCli.unwrapTestInfo({ status: 0, duration: 20 }), { status: 0, duration: 20 });
assert.equal(thiCli.unwrapTestInfo(null), null);

// --- formatStatusSummary: đủ thông tin, không rò token/email ---
const testInfoWithSecrets = {
  status: 0,
  duration: 20,
  totalQuestion: 20,
  totalMultipleChoice: 20,
  totalEssay: 0,
  maxScore: 100,
  isMonitor: true,
  isFullscreen: false,
  canSubmitAnytime: false,
  startTime: 1000,
  serverTime: 1700,
  token: 'SECRET_TOKEN_SHOULD_NOT_LEAK',
  email: 'secret@example.com'
};
const summary = thiCli.formatStatusSummary({
  testId: 'test-abc123',
  route: introRoute,
  mode: 'dry-run',
  testInfo: testInfoWithSecrets,
  timing: thiCli.computeServerTiming(testInfoWithSecrets, 1100),
  snapshot,
  snapshotSource: 'idb',
  keyResult: keyOk,
  answersProvided: true,
  actions: ['inspect'],
  flags: defaults,
  debugMonitor: true
});
assert.match(summary, /Test ID: test-abc123/);
assert.match(summary, /Route: intro \| Chế độ: dry-run/);
assert.match(summary, /status=0/);
assert.match(summary, /duration=20 phút/);
assert.match(summary, /totalQuestion=20/);
assert.match(summary, /totalMultipleChoice=20/);
assert.match(summary, /totalEssay=0/);
assert.match(summary, /maxScore=100/);
assert.match(summary, /isMonitor=true/);
assert.match(summary, /canSubmitAnytime=false/);
assert.match(summary, /earliestSubmitAt=1800/);
assert.match(summary, /deadlineAt=2200/);
assert.match(summary, /gate=before_two_thirds/);
assert.match(summary, /canSubmitNow=false/);
assert.match(summary, /snapshot: 3 câu \(2 MCQ \/ 1 khác\)/);
assert.match(summary, /answers: 3 câu hợp lệ; thiếu=\[\]; lỗi=0/);
assert.match(summary, /debug_monitor=true/);
assert.match(summary, /actions: inspect/);
assert.equal(summary.includes('SECRET_TOKEN_SHOULD_NOT_LEAK'), false, 'không được in token');
assert.equal(summary.includes('secret@example.com'), false, 'không được in email');

const emptySummary = thiCli.formatStatusSummary({
  testId: 'test-abc123',
  route: introRoute,
  mode: 'dry-run',
  testInfo: null,
  timing: null,
  snapshot: null,
  keyResult: null,
  answersProvided: false,
  actions: ['inspect'],
  flags: defaults
});
assert.match(emptySummary, /test\/info: \(không đọc được\)/);
assert.match(emptySummary, /answers: chưa có/);

// --- safety scan nguồn CLI ---
const source = fs.readFileSync(cliPath, 'utf8');
assert.equal(source.includes('test/start'), true, 'CLI gọi API bắt đầu qua pageStartExam sau guard test/info');
assert.equal(source.includes('pageClickStartButton'), false, 'không còn bấm nút Bắt đầu trên DOM');
assert.equal(typeof thiCli.startExamViaApi, 'function', 'CLI export startExamViaApi');
assert.equal(source.toLowerCase().includes(['azota', 'vn'].join('.')), false, 'không chứa domain cấm');

// --- CLI chạy thật: --help và lỗi tham số thoát nhanh, không mở Chrome ---
function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', timeout: 15000 });
}
const helpRun = runCli(['--help']);
assert.equal(helpRun.status, 0, `--help phải thoát 0: ${helpRun.stderr}`);
for (const pattern of [/--dry-run/, /--start/, /--yes/, /--submit/, /--wait-gate/, /--answers/, /--auto-fill/, /--profile/, /--cdp/, /--timeout-min/, /--out/]) {
  assert.match(helpRun.stdout, pattern);
}

const noArgsRun = runCli([]);
assert.equal(noArgsRun.status, 2);
assert.match(noArgsRun.stderr, /Thiếu URL/);
assert.match(noArgsRun.stdout, /Cách dùng:/);

const startNoYesRun = runCli([INTRO_URL, '--start']);
assert.equal(startNoYesRun.status, 2);
assert.match(startNoYesRun.stderr, /--start cần kèm --yes/);

const submitNoYesRun = runCli([INTRO_URL, '--submit']);
assert.equal(submitNoYesRun.status, 2);
assert.match(submitNoYesRun.stderr, /--submit cần kèm --yes/);

// --- xác minh nộp bài qua server (không phụ thuộc modal) ---
(async () => {
  assert.equal(thiCli.isSubmittedInfo(null), false);
  assert.equal(thiCli.isSubmittedInfo({ status: 0 }), false);
  assert.equal(thiCli.isSubmittedInfo({ data: { status: 2 } }), true);
  assert.equal(thiCli.isSubmittedInfo({ status: '2' }), true);
  assert.equal(thiCli.isSubmittedInfo({ status: 1, dataAnswerSubmit: '[]' }), false);
  assert.equal(thiCli.isSubmittedInfo({ status: 1, dataAnswerSubmit: '[{"x":1}]' }), false);
  assert.equal(thiCli.summarizeSubmission({ status: 1, dataAnswerSubmit: { a: 1 } }).answeredCount, 1);
  assert.equal(thiCli.summarizeSubmission({ status: 2, dataAnswerSubmit: 'invalid-json' }).answeredCount, 0);
  assert.equal(thiCli.summarizeSubmission({ status: 2, totalScore: null }).totalScore, null);
  assert.equal(thiCli.summarizeSubmission({ status: 2, totalScore: '0' }).totalScore, 0);

  {
    let response = { status: 1, dataAnswerSubmit: { a: 1 } };
    const navigations = [];
    const reads = [];
    const output = [];
    let closedCount = 0;
    let disconnectCount = 0;
    const page = {
      goto: async url => { navigations.push(url); },
      url: () => navigations.at(-1),
      $: async () => null,
      evaluate: async (callback, params) => {
        if (!callback.name) return { token: true };
        assert.equal(callback.name, 'pageFetchTestInfo');
        reads.push(params.testId);
        return { ok: true, data: response };
      },
      close: async () => { closedCount += 1; }
    };
    // The mock has no hooks for page scripts, reloads, clicks or other writes.
    const puppeteerPath = require.resolve('puppeteer');
    const puppeteer = require(puppeteerPath);
    require.cache[puppeteerPath].exports = {
      connect: async () => ({
        newPage: async () => page,
        disconnect: async () => { disconnectCount += 1; }
      })
    };
    const logger = mock.method(console, 'log', message => { output.push(message); });
    try {
      const args = [DOING_URL, '--cdp', 'http://127.0.0.1:9222', '--dry-run'];
      assert.equal(await thiCli.main(args), 0);
      assert.match(output.join('\n'), /đã lưu 1 câu, chưa có xác nhận nộp bài/);
      output.length = 0;
      response = { status: 2, totalScore: 0, maxScore: 10 };
      assert.equal(await thiCli.main(args), 0);
      assert.match(output.join('\n'), /Trạng thái: đã nộp \(điểm=0\/10/);
      assert.deepEqual(navigations, [INTRO_URL, INTRO_URL]);
      assert.deepEqual(reads, ['test-abc123', 'test-abc123']);
      assert.equal(closedCount, 2);
      assert.equal(disconnectCount, 2);
    } finally {
      logger.mock.restore();
      require.cache[puppeteerPath].exports = puppeteer;
    }
  }

  const fullInfo = {
    data: {
      status: 2,
      totalScore: 100,
      maxScore: 100,
      totalCorrect: 20,
      totalIncorrect: 0,
      totalSkip: 0,
      durationDoing: 848,
      dataAnswerSubmit: JSON.stringify(Array.from({ length: 20 }, (_, index) => ({ index })))
    }
  };
  const parsedSummary = thiCli.summarizeSubmission(fullInfo);
  assert.equal(parsedSummary.submitted, true);
  assert.equal(parsedSummary.totalScore, 100);
  assert.equal(parsedSummary.answeredCount, 20);
  const summaryText = thiCli.formatSubmissionSummary(parsedSummary);
  assert.match(summaryText, /100\/100/);
  assert.match(summaryText, /status=2/);

  function fakePage() {
    return { url: () => DOING_URL };
  }
  const timingOpen = { canSubmitNow: true, gateReason: 'ok' };

  // Nộp 1 bước: không có modal xác nhận, server xác nhận ngay sau lần bấm đầu.
  {
    let clock = 0;
    let serverSubmitted = false;
    let clicks = 0;
    const result = await thiCli.submitExam(fakePage(), 'test-abc123', timingOpen, {
      now: () => clock,
      sleep: async ms => { clock += ms; },
      pollMs: 10,
      retryMs: 1000,
      totalWaitMs: 500,
      fetchTestInfo: async () => ({
        ok: true,
        data: serverSubmitted ? { status: 2, totalScore: 9, maxScore: 10, dataAnswerSubmit: '{"1":"A"}' } : { status: 1 }
      }),
      probeCompletion: async () => ({ completed: false }),
      readRoute: () => ({ kind: 'doing', testId: 'test-abc123', isExamSchool: true, pathname: '/exam-school/doing/test-abc123' }),
      clickSubmit: async () => { clicks += 1; serverSubmitted = true; return { ok: true, text: 'Nộp bài' }; },
      clickConfirm: async () => ({ ok: false, error: 'confirm_not_found' }),
      log: () => {}
    });
    assert.equal(result.ok, true);
    assert.equal(result.signal, 'server:test/info');
    assert.equal(result.alreadySubmitted, false);
    assert.equal(result.attempts, 1);
    assert.equal(clicks, 1);
    assert.equal(result.summary.totalScore, 9);
  }

  // Không có modal + server chưa cập nhật ngay: phải bấm lại cho tới khi server xác nhận.
  {
    let clock = 0;
    let clicks = 0;
    let confirms = 0;
    const result = await thiCli.submitExam(fakePage(), 'test-abc123', timingOpen, {
      now: () => clock,
      sleep: async ms => { clock += ms; },
      pollMs: 200,
      retryMs: 1000,
      totalWaitMs: 5000,
      fetchTestInfo: async () => ({ ok: true, data: clicks >= 2 ? { status: 2, totalScore: 8 } : { status: 1 } }),
      probeCompletion: async () => ({ completed: false }),
      readRoute: () => ({ kind: 'doing', testId: 'test-abc123', isExamSchool: true, pathname: '/exam-school/doing/test-abc123' }),
      clickSubmit: async () => { clicks += 1; return { ok: true, text: 'Nộp bài' }; },
      clickConfirm: async () => { confirms += 1; return { ok: false, error: 'confirm_not_found' }; },
      log: () => {}
    });
    assert.equal(result.ok, true);
    assert.equal(result.attempts, 2);
    assert.equal(clicks, 2);
    assert.equal(confirms, 2);
    assert.equal(result.summary.totalScore, 8);
  }

  // DOM báo đã nộp nhưng server chưa ghi nhận: vẫn poll tới khi server xác nhận (không thoát sớm).
  {
    let clock = 0;
    let polls = 0;
    let clicks = 0;
    const result = await thiCli.submitExam(fakePage(), 'test-abc123', timingOpen, {
      now: () => clock,
      sleep: async ms => { clock += ms; },
      pollMs: 100,
      retryMs: 100000,
      totalWaitMs: 1500,
      fetchTestInfo: async () => {
        polls += 1;
        return { ok: true, data: polls >= 4 ? { status: 2, dataAnswerSubmit: [{ a: 1 }] } : { status: 1 } };
      },
      probeCompletion: async () => (clicks > 0
        ? { completed: true, signal: 'Nộp bài thành công' }
        : { completed: false, signal: null }),
      readRoute: () => (clicks > 0
        ? { kind: 'intro', testId: 'test-abc123', isExamSchool: true, pathname: '/exam-school/test-abc123' }
        : { kind: 'doing', testId: 'test-abc123', isExamSchool: true, pathname: '/exam-school/doing/test-abc123' }),
      clickSubmit: async () => { clicks += 1; return { ok: true, text: 'Nộp bài' }; },
      clickConfirm: async () => ({ ok: false, error: 'confirm_not_found' }),
      log: () => {}
    });
    assert.equal(result.ok, true);
    assert.equal(clicks, 1, 'route đã đổi khỏi doing thì không bấm thêm');
    assert.ok(polls >= 4);
  }

  // Server không xác nhận trong toàn bộ thời gian chờ -> báo lỗi sau khi đã thử bấm nút.
  {
    let clock = 0;
    let clicks = 0;
    const result = await thiCli.submitExam(fakePage(), 'test-abc123', timingOpen, {
      now: () => clock,
      sleep: async ms => { clock += ms; },
      pollMs: 100,
      retryMs: 1000,
      totalWaitMs: 500,
      fetchTestInfo: async () => ({ ok: true, data: { status: 1 } }),
      probeCompletion: async () => ({ completed: false }),
      readRoute: () => ({ kind: 'doing', testId: 'test-abc123', isExamSchool: true, pathname: '/exam-school/doing/test-abc123' }),
      clickSubmit: async () => { clicks += 1; return { ok: true, text: 'Nộp bài' }; },
      clickConfirm: async () => ({ ok: false, error: 'confirm_not_found' }),
      log: () => {}
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /server chưa xác nhận/);
    assert.equal(clicks, 1);
  }

  // Server đã nộp từ trước -> không bấm gì thêm.
  {
    let clicks = 0;
    const result = await thiCli.submitExam(fakePage(), 'test-abc123', timingOpen, {
      now: () => 0,
      sleep: async () => {},
      totalWaitMs: 100,
      fetchTestInfo: async () => ({ ok: true, data: { status: 2, totalScore: 7 } }),
      probeCompletion: async () => ({ completed: true, signal: 'route:history' }),
      readRoute: () => ({ kind: 'history', testId: 'test-abc123', isExamSchool: true, pathname: '/exam-school/history/test-abc123' }),
      clickSubmit: async () => { clicks += 1; return { ok: true, text: 'Nộp bài' }; },
      clickConfirm: async () => ({ ok: true, text: 'Xác nhận' }),
      log: () => {}
    });
    assert.equal(result.ok, true);
    assert.equal(result.alreadySubmitted, true);
    assert.equal(clicks, 0);
  }

  // Cổng chưa mở thì từ chối.
  {
    const result = await thiCli.submitExam(fakePage(), 'test-abc123', { canSubmitNow: false, gateReason: 'before_two_thirds' }, { log: () => {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /before_two_thirds/);
  }

  // fillAnswers: retry pass, xác minh checked, báo câu chưa điền được.
  {
    const checked = new Map();
    let attempts = 0;
    const page = {
      async waitForFunction() {},
      async evaluate(fn, arg) {
        if (fn.name === 'pageIsOptionChecked') {
          const ok = !!checked.get(arg.stepId);
          return { ok, checked: ok, reason: ok ? null : 'not_checked' };
        }
        attempts += 1;
        if (attempts === 1) return { ok: false, checked: false, reason: 'not_checked' };
        checked.set(arg.stepId, true);
        return { ok: true, checked: true };
      }
    };
    const fillRes = await thiCli.fillAnswers(page, [
      { stepId: 's1', number: 1, letter: 'A', index: 0, idOption: 'o1' }
    ], {
      timing: { deadlineAt: 9999999999, serverOffset: 0 },
      delayMs: 0,
      retryPauseMs: 0,
      retryPasses: 3,
      now: () => 1000,
      sleep: async () => {}
    });
    assert.equal(fillRes.clicked, 1);
    assert.equal(fillRes.verified, 1);
    assert.equal(fillRes.results[0].attempts, 2);
    assert.equal(fillRes.results[0].ok, true);
  }
  {
    const page = {
      async waitForFunction() {},
      async evaluate(fn, arg) {
        if (fn.name === 'pageIsOptionChecked') return { ok: false, checked: false, reason: 'not_checked' };
        return { ok: false, checked: false, reason: 'radio_not_found' };
      }
    };
    const fillRes = await thiCli.fillAnswers(page, [
      { stepId: 's1', number: 1, letter: 'A', index: 0, idOption: 'o1' }
    ], {
      timing: { deadlineAt: 9999999999, serverOffset: 0 },
      delayMs: 0,
      retryPauseMs: 0,
      retryPasses: 2,
      now: () => 1000,
      sleep: async () => {}
    });
    assert.equal(fillRes.clicked, 0);
    assert.equal(fillRes.verified, 0);
    assert.equal(fillRes.results[0].ok, false);
    assert.equal(fillRes.results[0].reason, 'radio_not_found');
    assert.equal(fillRes.results[0].attempts, 2);
  }
  {
    const page = {
      async waitForFunction() {},
      async evaluate(fn) {
        if (fn.name === 'pageIsOptionChecked') return { ok: false, checked: false, reason: 'not_checked' };
        return { ok: true, checked: true };
      }
    };
    const fillRes = await thiCli.fillAnswers(page, [
      { stepId: 's1', number: 1, letter: 'A', index: 0, idOption: 'o1' }
    ], {
      timing: { deadlineAt: 9999999999, serverOffset: 0 },
      delayMs: 0,
      retryPauseMs: 0,
      retryPasses: 1,
      now: () => 1000,
      sleep: async () => {}
    });
    assert.equal(fillRes.results[0].ok, false);
    assert.equal(fillRes.results[0].reason, 'not_checked');
  }

  console.log('OK: thi-exam CLI parseArgs, safety actions, server timing, fixture answer keys, plan, summary, submit & fill passed!');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
