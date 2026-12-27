'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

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
  'answers', 'answersFile', 'autoFill', 'cdp', 'dryRun', 'errors', 'headless', 'help',
  'out', 'profile', 'start', 'submit', 'testId', 'timeoutMin', 'url', 'waitGate', 'yes'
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

console.log('OK: thi-exam CLI parseArgs, safety actions, server timing, fixture answer keys, plan and summary passed!');
