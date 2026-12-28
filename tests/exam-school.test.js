const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const examSchool = require('../adapters/exam-school');
const fixturePath = path.join(__dirname, 'fixtures/exam-school/testdetail.sample.json');
const fixtureRaw = fs.readFileSync(fixturePath, 'utf8');
const fixture = JSON.parse(fixtureRaw);

// --- Constants / contract ---
assert.equal(examSchool.name, 'examSchool');
assert.equal(examSchool.THI_HOST, 'thi.onluyen.vn');
assert.equal(examSchool.EXAM_API_BASE, 'https://serverless.onluyen.vn/exam/api');
assert.deepEqual(examSchool.IDB, {
  dbName: 'exam-wasm',
  storeExam: 'exam',
  storeState: 'exam-state',
  storeRecording: 'session-recordings'
});
assert.deepEqual(examSchool.MESSAGES, {
  PING: 'EXAM_SCHOOL_PING',
  GET_STATE: 'EXAM_SCHOOL_GET_STATE',
  GET_SNAPSHOT: 'EXAM_SCHOOL_GET_SNAPSHOT',
  FILL_ANSWERS: 'EXAM_SCHOOL_FILL_ANSWERS',
  CHECK_SUBMIT: 'EXAM_SCHOOL_CHECK_SUBMIT',
  SUBMIT: 'EXAM_SCHOOL_SUBMIT',
  CLEANUP_LOCAL: 'EXAM_SCHOOL_CLEANUP_LOCAL',
  START: 'EXAM_SCHOOL_START'
});
assert.equal(examSchool.STORAGE_KEYS.snapshotKey('t1'), 'examSchool.snapshot.t1');
assert.equal(examSchool.STORAGE_KEYS.answersKey('t1'), 'examSchool.answers.t1');
assert.equal(examSchool.STORAGE_KEYS.settingsKey, 'examSchool.settings');
assert.equal(examSchool.TIMING.earlySubmitBlockSeconds, 180);
assert.equal(examSchool.TIMING.submitGateFraction, 2 / 3);
assert.equal(examSchool.CHEAT_LOG_KEY('u1', 't1'), 'cheating_logs_u1_t1');
assert.equal(examSchool.RECORDING_PREFIX('u1', 't1'), 'recording_u1_t1');
assert.deepEqual(examSchool.buildDebugCleanupKeys({ userId: 'u1', testId: 't1' }), {
  cheatLogKey: 'cheating_logs_u1_t1',
  recordingPrefix: 'recording_u1_t1'
});

// --- routes / matches ---
assert.equal(examSchool.matches('https://thi.onluyen.vn/exam-school/abc123'), true);
assert.equal(examSchool.matches('https://thi.onluyen.vn/exam-school/doing/abc123'), true);
assert.equal(examSchool.matches('https://thi.onluyen.vn/exam-school/history/abc123'), true);
assert.equal(examSchool.matches('https://app.onluyen.vn/practices/1'), false);
assert.equal(examSchool.matches('https://app.onluyen.vn/exam-school/abc123'), false);
assert.equal(examSchool.matches(), false, 'matches() không truyền url phải an toàn trong Node');

assert.deepEqual(examSchool.parseRoute('https://thi.onluyen.vn/exam-school/abc123?x=1#frag'), {
  host: 'thi.onluyen.vn',
  pathname: '/exam-school/abc123',
  kind: 'intro',
  testId: 'abc123',
  isExamSchool: true
});
assert.deepEqual(examSchool.parseRoute('https://thi.onluyen.vn/exam-school/doing/test-9/'), {
  host: 'thi.onluyen.vn',
  pathname: '/exam-school/doing/test-9/',
  kind: 'doing',
  testId: 'test-9',
  isExamSchool: true
});
assert.deepEqual(examSchool.parseRoute('/exam-school/history/h-1?tab=1'), {
  host: '',
  pathname: '/exam-school/history/h-1',
  kind: 'history',
  testId: 'h-1',
  isExamSchool: true
});
assert.deepEqual(examSchool.parseRoute('/exam-school/doing/d-2'), {
  host: '',
  pathname: '/exam-school/doing/d-2',
  kind: 'doing',
  testId: 'd-2',
  isExamSchool: true
});
assert.equal(examSchool.parseRoute('https://thi.onluyen.vn/other').kind, 'unknown');
assert.equal(examSchool.parseRoute('https://thi.onluyen.vn/other').testId, null);
assert.equal(examSchool.parseRoute('/exam-school/').kind, 'unknown');
assert.equal(examSchool.parseRoute('/exam-school/').testId, null);
assert.equal(examSchool.parseRoute('https://app.onluyen.vn/practices').isExamSchool, false);
assert.equal(examSchool.parseRoute('https://thi.onluyen.vn/exam-school/doing/a/b').kind, 'unknown');

// --- normalizeTestDetail ---
const snapshot = examSchool.normalizeTestDetail(fixture);
assert.equal(snapshot.testId, 'sample-test-001');
assert.equal(snapshot.title, 'Đề kiểm tra thử nghiệm');
assert.deepEqual(snapshot.sections, [
  { index: 1, title: 'Phần I. Trắc nghiệm' },
  { index: 2, title: 'Phần II. Đọc hiểu' }
]);
assert.deepEqual(snapshot.counts, { total: 3, multipleChoice: 2, other: 1 });
assert.equal(snapshot.questions.length, 3);
assert.deepEqual(snapshot.questions.map(q => q.stepId), ['s1q1', 's2q1', 's2q2']);
assert.deepEqual(snapshot.questions.map(q => q.number), [1, 2, 3]);
assert.deepEqual(snapshot.questions.map(q => q.stepIndex), [0, 1, 2]);
assert.deepEqual(snapshot.questions.map(q => q.typeAnswer), [0, 0, 3]);
assert.equal(snapshot.questions[0].titleSection, 'Phần I. Trắc nghiệm');
assert.equal(snapshot.questions[0].sectionId, 1);
assert.equal(snapshot.questions[0].content, '<p>Tính $1 + 1$.</p>');
assert.equal(snapshot.questions[1].titleSection, 'Phần II. Đọc hiểu');
assert.equal(snapshot.questions[2].titleSection, 'Phần II. Đọc hiểu');
assert.equal(snapshot.questions[0].numberQuestion, 1);
assert.deepEqual(snapshot.questions[0].options.map(o => o.label), ['A', 'B', 'C', 'D']);
assert.deepEqual(snapshot.questions[0].options.map(o => o.index), [0, 1, 2, 3]);
assert.equal(snapshot.questions[0].options[1].idOption, 'opt-s1q1-b');
assert.equal(snapshot.questions[0].options[1].content, '2');
assert.deepEqual(snapshot.questions[1].options.map(o => o.label), ['A', 'B', 'C']);
assert.equal(snapshot.questions[1].options[2].idOption, 'opt-s2q1-c');

// from JSON string
assert.deepEqual(examSchool.normalizeTestDetail(fixtureRaw), snapshot);
assert.deepEqual(examSchool.parseTestDetail(fixtureRaw), snapshot);

// from live-like detail that already has flatQuestion: must not duplicate
const withFlat = {
  ...fixture,
  flatQuestion: fixture.data.flatMap(item => item.typeData === 0
    ? [{ ...item.dataStandard, sectionId: item.indexSection }]
    : item.dataMaterial.data.map(q => ({ ...q, sectionId: item.indexSection })))
};
const fromFlat = examSchool.normalizeTestDetail(withFlat);
assert.equal(fromFlat.questions.length, 3, 'Không được nhân đôi câu khi có cả data lẫn flatQuestion');
assert.deepEqual(fromFlat.questions.map(q => q.stepId), ['s1q1', 's2q1', 's2q2']);
assert.equal(fromFlat.questions[1].titleSection, 'Phần II. Đọc hiểu');
assert.deepEqual(fromFlat.counts, { total: 3, multipleChoice: 2, other: 1 });

// flatQuestion invalid (empty / missing stepId) -> fallback to data
const fallback = examSchool.normalizeTestDetail({
  ...fixture,
  flatQuestion: [{ content: 'không có stepId' }]
});
assert.equal(fallback.questions.length, 3);

// bad items: missing stepId skipped, missing idOption becomes null and keeps index
const messy = examSchool.normalizeTestDetail({
  listSectionName: { 1: 'P1' },
  data: [
    { typeData: 0, indexSection: 1, dataStandard: { stepId: 'ok-1', stepIndex: 0, typeAnswer: 0, content: 'Q', options: [{ content: 'Không id' }, { idOption: 'x', content: 'Có id' }] } },
    { typeData: 0, indexSection: 1, dataStandard: { content: 'Thiếu stepId', options: [] } },
    { typeData: 1, indexSection: 1, dataMaterial: { data: [null, { stepId: 'ok-2', typeAnswer: 0, content: 'Q2', options: [] }] } }
  ]
});
assert.deepEqual(messy.questions.map(q => q.stepId), ['ok-1', 'ok-2']);
assert.equal(messy.questions[0].options[0].idOption, null);
assert.equal(messy.questions[0].options[0].index, 0);
assert.equal(messy.questions[0].options[0].label, 'A');
assert.equal(messy.questions[0].options[1].idOption, 'x');
assert.equal(messy.questions[0].titleSection, 'P1');
assert.deepEqual(messy.counts, { total: 2, multipleChoice: 2, other: 0 });

// empty / invalid input never throws
for (const bad of [null, undefined, '', 'not-json', '{}', {}, [], { data: 'x' }]) {
  const empty = examSchool.normalizeTestDetail(bad);
  assert.deepEqual(empty.questions, []);
  assert.deepEqual(empty.sections, []);
  assert.deepEqual(empty.counts, { total: 0, multipleChoice: 0, other: 0 });
  assert.equal(empty.testId, null);
}
// no token leaked into snapshot
const tokenLike = 'secret-token-value-123';
const withNoise = { ...fixture, token: tokenLike, userInfo: { token: tokenLike, email: 'a@b.c' } };
assert.equal(JSON.stringify(examSchool.normalizeTestDetail(withNoise)).includes(tokenLike), false);

// --- parseAnswerKey ---
const questions = snapshot.questions;
const keyText = examSchool.parseAnswerKey('1A 2B 3A', questions);
assert.deepEqual(keyText.errors, []);
assert.deepEqual(keyText.warnings, []);
assert.deepEqual(keyText.missing, []);
assert.deepEqual(keyText.answers.map(a => [a.stepId, a.idOption, a.index, a.letter, a.number]), [
  ['s1q1', 'opt-s1q1-a', 0, 'A', 1],
  ['s2q1', 'opt-s2q1-b', 1, 'B', 2],
  ['s2q2', 'opt-s2q2-a', 0, 'A', 3]
]);
assert.deepEqual(keyText.byStepId, {
  s1q1: 'opt-s1q1-a',
  s2q1: 'opt-s2q1-b',
  s2q2: 'opt-s2q2-a'
});

const keyPunct = examSchool.parseAnswerKey('1.A, 2:B\n3) a', questions);
assert.deepEqual(keyPunct.errors, []);
assert.deepEqual(keyPunct.byStepId, {
  s1q1: 'opt-s1q1-a',
  s2q1: 'opt-s2q1-b',
  s2q2: 'opt-s2q2-a'
});

const partial = examSchool.parseAnswerKey('1D', questions);
assert.deepEqual(partial.errors, []);
assert.deepEqual(partial.answers.map(a => [a.stepId, a.idOption, a.letter]), [['s1q1', 'opt-s1q1-d', 'D']]);
assert.deepEqual(partial.missing, [2, 3]);

// JSON map number -> letter
const mapLetter = examSchool.parseAnswerKey(JSON.stringify({ 1: 'A', 2: 'B' }), questions);
assert.deepEqual(mapLetter.errors, []);
assert.deepEqual(mapLetter.byStepId, { s1q1: 'opt-s1q1-a', s2q1: 'opt-s2q1-b' });
assert.deepEqual(mapLetter.missing, [3]);

// JSON map number -> idOption
const mapId = examSchool.parseAnswerKey({ 1: 'opt-s1q1-d', 2: 'opt-s2q1-c' }, questions);
assert.deepEqual(mapId.errors, []);
assert.deepEqual(mapId.byStepId, { s1q1: 'opt-s1q1-d', s2q1: 'opt-s2q1-c' });
assert.deepEqual(mapId.answers.map(a => [a.index, a.letter]), [[3, 'D'], [2, 'C']]);
assert.deepEqual(mapId.missing, [3]);

// JSON map stepId -> idOption
const mapStep = examSchool.parseAnswerKey({ s1q1: 'opt-s1q1-c', s2q2: 'opt-s2q2-a' }, questions);
assert.deepEqual(mapStep.errors, []);
assert.deepEqual(mapStep.byStepId, { s1q1: 'opt-s1q1-c', s2q2: 'opt-s2q2-a' });
assert.deepEqual(mapStep.missing, [2]);

// { answers: [...] } with stepId/idOption and number/letter
const wrapped = examSchool.parseAnswerKey({
  answers: [
    { stepId: 's1q1', idOption: 'opt-s1q1-b' },
    { number: 2, letter: 'c' },
    { number: 3, answer: 'A' }
  ]
}, questions);
assert.deepEqual(wrapped.errors, []);
assert.deepEqual(wrapped.byStepId, {
  s1q1: 'opt-s1q1-b',
  s2q1: 'opt-s2q1-c',
  s2q2: 'opt-s2q2-a'
});
assert.deepEqual(wrapped.missing, []);

// array of letters by order
const arrLetters = examSchool.parseAnswerKey(['A', 'B', 'A'], questions);
assert.deepEqual(arrLetters.errors, []);
assert.deepEqual(arrLetters.byStepId, {
  s1q1: 'opt-s1q1-a',
  s2q1: 'opt-s2q1-b',
  s2q2: 'opt-s2q2-a'
});
assert.deepEqual(arrLetters.missing, []);

// array of objects
const arrObjects = examSchool.parseAnswerKey([
  { number: 2, answer: 'C' },
  { stepId: 's1q1', idOption: 'opt-s1q1-a' }
], questions);
assert.deepEqual(arrObjects.errors, []);
assert.deepEqual(arrObjects.byStepId, { s1q1: 'opt-s1q1-a', s2q1: 'opt-s2q1-c' });
assert.deepEqual(arrObjects.missing, [3]);

// errors
const outOfRange = examSchool.parseAnswerKey('1A 4B', questions);
assert.equal(outOfRange.errors.length, 1);
assert.match(outOfRange.errors[0], /vượt quá tổng số câu/);
assert.deepEqual(outOfRange.byStepId, { s1q1: 'opt-s1q1-a' });

const letterTooHigh = examSchool.parseAnswerKey('2D', questions); // câu 2 chỉ có A-C
assert.equal(letterTooHigh.errors.length, 1);
assert.match(letterTooHigh.errors[0], /vượt quá số lựa chọn/);
assert.deepEqual(letterTooHigh.answers, []);
assert.deepEqual(letterTooHigh.missing, [1, 2, 3]);

const badIdOption = examSchool.parseAnswerKey({ 1: 'khong-ton-tai' }, questions);
assert.equal(badIdOption.errors.length, 1);
assert.match(badIdOption.errors[0], /không tồn tại/);
assert.deepEqual(badIdOption.answers, []);

const badJson = examSchool.parseAnswerKey('{"1":"A"', questions);
assert.equal(badJson.errors.length, 1);
assert.match(badJson.errors[0], /JSON/);
assert.deepEqual(badJson.answers, []);

const dup = examSchool.parseAnswerKey('1A 1B', questions);
assert.deepEqual(dup.errors, []);
assert.equal(dup.warnings.length, 1);
assert.match(dup.warnings[0], /trùng/i);
assert.deepEqual(dup.byStepId, { s1q1: 'opt-s1q1-b' }); // last wins
assert.equal(dup.answers.length, 1);

// empty input
for (const emptyInput of ['', '   ', null, undefined, {}, []]) {
  const emptyKey = examSchool.parseAnswerKey(emptyInput, questions);
  assert.deepEqual(emptyKey.answers, []);
  assert.deepEqual(emptyKey.byStepId, {});
  assert.deepEqual(emptyKey.errors, []);
  assert.deepEqual(emptyKey.missing, [1, 2, 3]);
}
const noQuestions = examSchool.parseAnswerKey('1A', []);
assert.equal(noQuestions.errors.length, 1);
assert.deepEqual(noQuestions.answers, []);
assert.deepEqual(noQuestions.missing, []);

// --- computeExamTiming ---
const T0 = 1000;
const info20 = { startTime: T0, duration: 20, serverTime: T0, canSubmitAnytime: false };
const at = now => examSchool.computeExamTiming(info20, now);

// --- evaluateStartGuard: chỉ gọi /test/start khi đủ điều kiện (mirror intro app) ---
{
  const now = 2000;
  assert.equal(examSchool.evaluateStartGuard(null, { testId: 'x1', nowSec: now }).reason, 'info_missing');
  const noAccess = examSchool.evaluateStartGuard({ isAccess: false, message: 'Chưa mua gói', status: 0 }, { testId: 'x1', nowSec: now });
  assert.equal(noAccess.ok, false);
  assert.equal(noAccess.reason, 'no_access');
  assert.equal(noAccess.message, 'Chưa mua gói');
  const invalidStatus = examSchool.evaluateStartGuard({ startTime: 1500 }, { testId: 'x1', nowSec: now });
  assert.equal(invalidStatus.ok, false);
  assert.equal(invalidStatus.reason, 'info_invalid');
  const already = examSchool.evaluateStartGuard({ status: 1, examId: 'e1' }, { testId: 'x1', nowSec: now });
  assert.equal(already.reason, 'already_started');
  assert.equal(already.navigateTo, '/exam-school/doing/x1');
  const notYet = examSchool.evaluateStartGuard({ status: 0, startTime: 3000, endTime: 9000 }, { testId: 'x1', nowSec: now });
  assert.equal(notYet.reason, 'not_yet');
  const notYetOpen = examSchool.evaluateStartGuard({ status: 0, timeStartExam: 3000, endTime: 9000 }, { testId: 'x1', nowSec: now });
  assert.equal(notYetOpen.reason, 'not_yet');
  const expired = examSchool.evaluateStartGuard({ status: 0, endTime: 1000 }, { testId: 'x1', nowSec: now });
  assert.equal(expired.reason, 'expired');
  const okInfo = examSchool.evaluateStartGuard(
    { status: 0, startTime: 1500, endTime: 9000, isFullscreen: true, isMonitor: true },
    { testId: 'x1', nowSec: now }
  );
  assert.equal(okInfo.ok, true);
  assert.equal(okInfo.reason, 'ok');
  assert.equal(okInfo.warnings.length, 2);
  assert.ok(okInfo.warnings.some(w => /fullscreen/i.test(w) && /isMonitor/i.test(w)));
  assert.ok(okInfo.warnings.some(w => /Thiếu thời lượng/i.test(w)));
  const monitorOnly = examSchool.evaluateStartGuard(
    { status: 0, duration: 20, isMonitor: true },
    { testId: 'x1', nowSec: now }
  );
  assert.equal(monitorOnly.ok, true);
  assert.equal(monitorOnly.warnings.length, 2);
  assert.ok(monitorOnly.warnings.some(w => /isMonitor/i.test(w)));
  assert.ok(monitorOnly.warnings.some(w => /2\/3/.test(w)));
  const anytime = examSchool.evaluateStartGuard(
    { status: 0, startTime: 3000, endTime: 1000, canSubmitAnytime: true },
    { testId: 'x1', nowSec: now }
  );
  assert.equal(anytime.ok, true, 'canSubmitAnytime bỏ qua check giờ mở/hết hạn');
  assert.equal(anytime.warnings.length, 0, 'canSubmitAnytime không cảnh báo cổng 2/3');
}

let t = at(T0 + 180);
assert.equal(t.startAt, T0);
assert.equal(t.durationMin, 20);
assert.equal(t.durationSec, 1200);
assert.equal(t.deadlineAt, T0 + 1200);
assert.equal(t.earliestSubmitAt, T0 + 800);
assert.equal(t.blockUntilAt, T0 + 800);
assert.equal(t.canSubmitNow, false);
assert.equal(t.gateReason, 'too_early_3min');
assert.equal(t.canAutoSubmitDue, false);

t = at(T0 + 181);
assert.equal(t.gateReason, 'before_two_thirds');
assert.equal(t.canSubmitNow, false);

t = at(T0 + 799);
assert.equal(t.gateReason, 'before_two_thirds');
assert.equal(t.canSubmitNow, false);
assert.equal(t.remainingSec, 401);

t = at(T0 + 800);
assert.equal(t.gateReason, 'ok');
assert.equal(t.canSubmitNow, true);
assert.equal(t.elapsedSec, 800);
assert.equal(t.remainingSec, 400);

t = at(T0 + 1199);
assert.equal(t.gateReason, 'ok');
assert.equal(t.canSubmitNow, true);

t = at(T0 + 1200);
assert.equal(t.gateReason, 'expired');
assert.equal(t.canSubmitNow, false);
assert.equal(t.canAutoSubmitDue, true);
assert.equal(t.remainingSec, 0);

t = at(T0 + 1500);
assert.equal(t.gateReason, 'expired');
assert.equal(t.canAutoSubmitDue, true);

t = at(T0 + 200);
assert.equal(t.serverOffset, T0 - (T0 + 200));
assert.equal(examSchool.computeExamTiming({ startTime: T0, duration: 20 }, T0 + 800).serverOffset, 0);

// canSubmitAnytime=true: bỏ cổng 2/3, vẫn giữ cổng 180s
const anytime = { startTime: T0, duration: 20, canSubmitAnytime: true };
t = examSchool.computeExamTiming(anytime, T0 + 180);
assert.equal(t.gateReason, 'too_early_3min');
assert.equal(t.canSubmitNow, false);
assert.equal(t.earliestSubmitAt, T0 + 181);
t = examSchool.computeExamTiming(anytime, T0 + 200);
assert.equal(t.gateReason, 'ok');
assert.equal(t.canSubmitNow, true);
assert.equal(t.earliestSubmitAt, T0 + 181);

// endTime sớm hơn deadline
const earlyEnd = { startTime: T0, duration: 20, endTime: T0 + 900, canSubmitAnytime: false };
t = examSchool.computeExamTiming(earlyEnd, T0 + 850);
assert.equal(t.deadlineAt, T0 + 900);
assert.equal(t.canSubmitNow, true);
t = examSchool.computeExamTiming(earlyEnd, T0 + 900);
assert.equal(t.gateReason, 'expired');
assert.equal(t.canAutoSubmitDue, true);
// endTime muộn hơn duration -> giữ deadline theo duration
assert.equal(
  examSchool.computeExamTiming({ startTime: T0, duration: 20, endTime: T0 + 5000 }, T0 + 100).deadlineAt,
  T0 + 1200
);

// thiếu dữ liệu
for (const bad of [{}, { duration: 20 }, { startTime: null, duration: 20 }]) {
  t = examSchool.computeExamTiming(bad, T0 + 500);
  assert.equal(t.gateReason, 'no_start');
  assert.equal(t.canSubmitNow, false);
  assert.equal(t.startAt, null);
  assert.equal(t.canAutoSubmitDue, false);
}
t = examSchool.computeExamTiming({ startTime: T0 }, T0 + 500);
assert.equal(t.gateReason, 'invalid_time');
assert.equal(t.canSubmitNow, false);
t = examSchool.computeExamTiming({ startTime: T0, duration: 0 }, T0 + 500);
assert.equal(t.gateReason, 'invalid_time');
assert.equal(t.canSubmitNow, false);
t = examSchool.computeExamTiming({ startTime: T0, duration: 'abc' }, T0 + 500);
assert.equal(t.gateReason, 'invalid_time');

// không mutate input, kết quả là số nguyên
const frozenInfo = Object.freeze({ startTime: T0, duration: 20, endTime: T0 + 1200, serverTime: T0, canSubmitAnytime: false });
const frozenResult = examSchool.computeExamTiming(frozenInfo, T0 + 800.7);
assert.equal(frozenResult.nowSec, T0 + 800);
for (const field of ['startAt', 'durationSec', 'deadlineAt', 'earliestSubmitAt', 'blockUntilAt', 'nowSec', 'elapsedSec', 'remainingSec', 'serverOffset']) {
  assert.ok(Number.isInteger(frozenResult[field]), `${field} phải là số nguyên`);
}

// --- formatSnapshotJson / Markdown ---
const jsonOut = examSchool.formatSnapshotJson(snapshot, {
  savedAt: '2026-12-27T00:00:00.000Z',
  source: 'idb',
  token: tokenLike
});
const parsedOut = JSON.parse(jsonOut);
assert.equal(parsedOut.savedAt, '2026-12-27T00:00:00.000Z');
assert.equal(parsedOut.testId, 'sample-test-001');
assert.equal(parsedOut.source, 'idb');
assert.equal(parsedOut.questions.length, 3);
assert.equal(jsonOut.includes(tokenLike), false, 'formatSnapshotJson không được chứa token');
assert.equal(jsonOut.includes('"token"'), false);
assert.ok(jsonOut.includes('\n  "questions"'));

const mdOut = examSchool.formatSnapshotMarkdown(snapshot, {
  answers: keyText.answers,
  token: tokenLike
});
assert.ok(mdOut.includes('# Đề kiểm tra thử nghiệm'));
assert.ok(mdOut.includes('## Câu 1'));
assert.ok(mdOut.includes('A. 1'));
assert.ok(mdOut.includes('**Đáp án:** A'));
assert.ok(mdOut.includes('**Đáp án:** B'));
assert.equal(mdOut.includes(tokenLike), false, 'formatSnapshotMarkdown không được chứa token');
const mdById = examSchool.formatSnapshotMarkdown(snapshot, { byStepId: { s1q1: 'opt-s1q1-d' } });
assert.ok(mdById.includes('**Đáp án:** D'));
const mdNoAnswers = examSchool.formatSnapshotMarkdown(snapshot);
assert.equal(mdNoAnswers.includes('**Đáp án:**'), false);

// --- readUserInfo ---
const accessedKeys = [];
const fakeStorage = {
  getItem(key) {
    accessedKeys.push(key);
    if (key === 'userInfo') return JSON.stringify({ userId: 'user-1', userName: 'Học sinh', CreateBySchool: 'S', token: tokenLike, email: 'x@y.z' });
    if (key === 'token') return tokenLike;
    return null;
  }
};
assert.deepEqual(examSchool.readUserInfo(fakeStorage), { userId: 'user-1', userName: 'Học sinh' });
assert.deepEqual(accessedKeys, ['userInfo'], 'readUserInfo chỉ được đọc userInfo, không đọc token');
assert.equal(examSchool.readUserInfo({ getItem: () => 'not-json' }), null);
assert.equal(examSchool.readUserInfo({ getItem: () => null }), null);
assert.equal(examSchool.readUserInfo(null), null);

// --- IndexedDB mock ---
function createFakeIndexedDB(options = {}) {
  const dbExists = options.dbExists !== false;
  const stores = options.stores || {};
  return {
    open(name) {
      assert.equal(name, 'exam-wasm');
      const request = {};
      const schedule = (fn) => { queueMicrotask(fn); };
      schedule(() => {
        if (!dbExists) {
          request.transaction = { abort() {} };
          request.result = { close() {} };
          if (request.onupgradeneeded) request.onupgradeneeded();
          return;
        }
        const names = Object.keys(stores);
        const db = {
          objectStoreNames: { contains: storeName => names.includes(storeName), length: names.length },
          close() {},
          transaction(storeName) {
            return {
              objectStore(usedStore) {
                return {
                  get(key) {
                    const getReq = {};
                    schedule(() => {
                      const map = stores[usedStore] || new Map();
                      getReq.result = map.has(key) ? map.get(key) : undefined;
                      if (getReq.onsuccess) getReq.onsuccess();
                    });
                    return getReq;
                  }
                };
              }
            };
          }
        };
        request.result = db;
        if (request.onsuccess) request.onsuccess();
      });
      return request;
    }
  };
}

(async () => {
const idbKey = `JSON_testDetail_${'user-1'}_${'test-1'}`;
const urlKey = `UrlDoing_testDetail_${'user-1'}_${'test-1'}`;
const fakeIdb = createFakeIndexedDB({
  stores: {
    exam: new Map([
      [idbKey, { _v: fixture, _ts: 1700000000123 }],
      [urlKey, { _v: 'https://example.test/url-doing', _ts: 1700000000456 }]
    ])
  }
});
const idbSnapshot = await examSchool.readSnapshotFromIdb('test-1', {
  indexedDB: fakeIdb,
  localStorage: fakeStorage
});
assert.ok(idbSnapshot);
assert.equal(idbSnapshot.snapshot.questions.length, 3);
assert.equal(idbSnapshot.snapshot.testId, 'sample-test-001');
assert.deepEqual(idbSnapshot.meta, {
  key: idbKey,
  urlDoing: 'https://example.test/url-doing',
  ts: 1700000000123
});

// JSON string value in IDB + unwrap + explicit userId
const stringIdb = createFakeIndexedDB({
  stores: { exam: new Map([[`JSON_testDetail_${'u9'}_${'t9'}`, { _v: fixtureRaw, _ts: 99 }]]) }
});
const stringSnap = await examSchool.readSnapshotFromIdb('t9', { indexedDB: stringIdb, userId: 'u9' });
assert.ok(stringSnap);
assert.equal(stringSnap.snapshot.questions.length, 3);
assert.equal(stringSnap.meta.urlDoing, null);
assert.equal(stringSnap.meta.ts, 99);
assert.equal(stringSnap.snapshot.testId, 'sample-test-001');

// missing key -> null
const missingKeyIdb = createFakeIndexedDB({ stores: { exam: new Map() } });
assert.equal(await examSchool.readSnapshotFromIdb('test-1', { indexedDB: missingKeyIdb, userId: 'user-1' }), null);

// DB does not exist (onupgradeneeded) -> null, no throw
const noDb = createFakeIndexedDB({ dbExists: false });
assert.equal(await examSchool.readSnapshotFromIdb('test-1', { indexedDB: noDb, userId: 'user-1' }), null);

// store missing -> null
const noStore = createFakeIndexedDB({ stores: { other: new Map() } });
assert.equal(await examSchool.readSnapshotFromIdb('test-1', { indexedDB: noStore, userId: 'user-1' }), null);

// invalid JSON string -> null
const badValueIdb = createFakeIndexedDB({
  stores: { exam: new Map([[idbKey, { _v: '{broken', _ts: 1 }]]) }
});
assert.equal(await examSchool.readSnapshotFromIdb('test-1', { indexedDB: badValueIdb, userId: 'user-1' }), null);

// no indexedDB impl / no userId -> null
assert.equal(await examSchool.readSnapshotFromIdb('test-1', { userId: 'user-1' }), null);
assert.equal(await examSchool.readSnapshotFromIdb('test-1', { indexedDB: fakeIdb }), null);

// readIdbValue unwraps {_v,_ts} -> _v and returns raw non-wrapper as-is
assert.deepEqual(await examSchool.readIdbValue(fakeIdb, 'exam', urlKey), 'https://example.test/url-doing');
const rawIdb = createFakeIndexedDB({ stores: { exam: new Map([['raw', 'plain-value']]) } });
assert.equal(await examSchool.readIdbValue(rawIdb, 'exam', 'raw'), 'plain-value');
assert.equal(await examSchool.readIdbValue(rawIdb, 'exam', 'nope'), null);
await assert.rejects(() => examSchool.readIdbValue(noDb, 'exam', 'x'), /DB chưa tồn tại/);

// --- extractSnapshotFromDom ---
function makeDomDoc(blocks) {
  return {
    querySelectorAll(selector) {
      if (selector === '[id^="step-"]') return blocks;
      return [];
    }
  };
}
function makeBlock(stepId, labels, contentHtml) {
  const radios = labels.map((label, i) => ({
    value: i === 0 ? 'opt-dom-1' : '',
    dataset: i === 1 ? { optionId: 'opt-dom-2' } : {},
    getAttribute(name) {
      if (name === 'data-id-option') return i === 2 ? 'opt-dom-3' : null;
      if (name === 'value') return this.value || null;
      return null;
    },
    closest(sel) {
      return sel === 'label' ? { textContent: label } : null;
    }
  }));
  return {
    id: `step-${stepId}`,
    textContent: 'Nội dung câu hỏi',
    querySelector(sel) {
      return sel.includes('question-content') ? { innerHTML: contentHtml, textContent: 'plain' } : null;
    },
    querySelectorAll(sel) {
      return sel.includes('radio') ? radios : [];
    }
  };
}
const domResult = examSchool.extractSnapshotFromDom(makeDomDoc([
  makeBlock('domq1', ['Lựa chọn 1', 'Lựa chọn 2', 'Lựa chọn 3'], '<p>Câu DOM 1</p>'),
  { id: 'step-empty', querySelectorAll: () => [], querySelector: () => null },
  { id: 'other', querySelectorAll: () => [], querySelector: () => null }
]));
assert.equal(domResult.questions.length, 1);
assert.equal(domResult.questions[0].stepId, 'domq1');
assert.equal(domResult.questions[0].number, 1);
assert.equal(domResult.questions[0].content, '<p>Câu DOM 1</p>');
assert.deepEqual(domResult.questions[0].options.map(o => [o.label, o.index, o.idOption, o.content]), [
  ['A', 0, 'opt-dom-1', 'Lựa chọn 1'],
  ['B', 1, 'opt-dom-2', 'Lựa chọn 2'],
  ['C', 2, 'opt-dom-3', 'Lựa chọn 3']
]);
assert.deepEqual(domResult.counts, { total: 1, multipleChoice: 1, other: 0 });

const emptyDom = examSchool.extractSnapshotFromDom(makeDomDoc([]));
assert.deepEqual(emptyDom.questions, []);
assert.deepEqual(emptyDom.counts, { total: 0, multipleChoice: 0, other: 0 });
assert.deepEqual(examSchool.extractSnapshotFromDom(null).questions, []);
assert.deepEqual(examSchool.extractSnapshotFromDom({}).questions, []);

// --- normalizeTestDetail: config đề thật ở urlDoing (name, indexBlock, dataMaterial) ---
const configSnap = examSchool.normalizeTestDetail(JSON.stringify({
  examId: 'e1',
  testId: 't1',
  name: 'Bài thu hoạch',
  duration: 20,
  totalQuestion: 3,
  encrypt: true,
  data: [
    {
      typeData: 0,
      indexBlock: 1,
      dataStandard: {
        stepId: 'st1', stepIndex: 0, numberQuestion: 1, typeAnswer: 0, content: '<p>Câu 1</p>',
        options: [{ idOption: 0, content: 'A' }, { idOption: 1, content: 'B' }],
        userOptionId: [-1], statusStep: 0
      }
    },
    {
      typeData: 0,
      indexBlock: 1,
      dataStandard: {
        stepId: 'st2', stepIndex: 1, numberQuestion: 4, typeAnswer: 0, content: '<p>Câu 4</p>',
        options: [{ idOption: 0, content: 'C' }],
        userOptionId: [-1], statusStep: 0
      }
    },
    {
      typeData: 1,
      indexBlock: 2,
      dataMaterial: {
        content: '<p>Đọc hiểu</p>',
        data: [{
          stepId: 'st3', stepIndex: 2, numberQuestion: 5, typeAnswer: 0, content: '<p>Câu 5</p>',
          options: [{ idOption: 0, content: 'D' }],
          userOptionId: [-1], statusStep: 0
        }]
      }
    }
  ]
}));
assert.equal(configSnap.testId, 't1');
assert.equal(configSnap.title, 'Bài thu hoạch');
assert.deepEqual(configSnap.questions.map(q => q.stepId), ['st1', 'st2', 'st3']);
assert.deepEqual(configSnap.questions.map(q => q.sectionId), [1, 1, 2]);
assert.equal(configSnap.counts.total, 3);

// --- parseSavedAnswers / buildSubmitPayload / isSubmitSuccessStatus ---
const parsedAnswers = examSchool.parseSavedAnswers({
  data: [
    { stepId: 'st1', dataOptionId: [0], isSkip: false, timeUpdate: 1700000000000 },
    { stepId: 'st2', dataOptionId: [1], isSkip: false, timeUpdate: 1700000001000 },
    { stepId: 'st3', dataOptionId: [-1], isSkip: true, timeUpdate: 1700000002000 }
  ]
});
assert.equal(parsedAnswers.count, 3);
assert.deepEqual(parsedAnswers.byStepId, { st1: 0, st2: 1, st3: -1 });
assert.equal(parsedAnswers.answers[0].idOption, 0);
assert.equal(parsedAnswers.answers[0].timeUpdate, 1700000000000);
assert.equal(parsedAnswers.data[0].stepId, 'st1');
assert.deepEqual(parsedAnswers.data[0].dataOptionId, [0]);

const stringAnswer = examSchool.parseSavedAnswers(JSON.stringify({ data: [{ stepId: 'st1', dataOptionId: ['opt-7'] }] }));
assert.equal(stringAnswer.byStepId.st1, 'opt-7');
assert.equal(examSchool.parseSavedAnswers('').count, 0);
assert.equal(examSchool.parseSavedAnswers(null).count, 0);

const baseInfo = { testId: 't1', logId: 'L1', idFile: 'F1', classId: 'C1', startTime: 1700000000, duration: 20 };
const earlyPayload = examSchool.buildSubmitPayload(baseInfo, parsedAnswers, 1700000000 + 120);
assert.equal(earlyPayload.testId, 't1');
assert.equal(earlyPayload.logId, 'L1');
assert.equal(earlyPayload.idFile, 'F1');
assert.equal(earlyPayload.classId, 'C1');
assert.equal(earlyPayload.totalDuration, 800); // clamp lên 2/3 của 20 phút
assert.equal(earlyPayload.totalCorrect, 0);
assert.equal(earlyPayload.totalSkip, 0);
assert.equal(earlyPayload.data.length, 3);
const latePayload = examSchool.buildSubmitPayload(baseInfo, parsedAnswers, 1700000000 + 5000);
assert.equal(latePayload.totalDuration, 1200); // clamp về đúng duration
const midPayload = examSchool.buildSubmitPayload(baseInfo, parsedAnswers, 1700000000 + 900);
assert.equal(midPayload.totalDuration, 900);
assert.equal(examSchool.buildSubmitPayload({}, parsedAnswers, 1), null);
assert.equal(examSchool.isSubmitSuccessStatus(1), true);
assert.equal(examSchool.isSubmitSuccessStatus('2'), true);
assert.equal(examSchool.isSubmitSuccessStatus(4), true);
assert.equal(examSchool.isSubmitSuccessStatus(7), true);
assert.equal(examSchool.isSubmitSuccessStatus(0), false);
assert.equal(examSchool.isSubmitSuccessStatus(3), false);
assert.equal(examSchool.isSubmitSuccessStatus(null), false);
assert.deepEqual(examSchool.SUBMIT_SUCCESS_STATUSES, [1, 2, 4, 7]);

// --- submit confirmation helpers + runSubmitFlow ---
assert.deepEqual(examSchool.unwrapTestInfo({ data: { status: 2 } }), { status: 2 });
assert.equal(examSchool.unwrapTestInfo(JSON.stringify({ data: { data: { status: '2' } } })).status, '2');
assert.equal(examSchool.unwrapTestInfo(null), null);

const savedOnly = { data: { status: 1, dataAnswerSubmit: '{"st1":0,"st2":1}' } };
assert.equal(examSchool.unwrapTestInfo(savedOnly).status, 1);
assert.equal(examSchool.isSubmittedInfo(savedOnly), false);
const submitted = {
  data: {
    status: 2, testId: 't1', totalCorrect: 20, totalIncorrect: 0, totalSkip: 0,
    totalScore: 0, maxScore: 10, durationDoing: 900, dataAnswerSubmit: '{"st1":0}'
  }
};
assert.equal(examSchool.isSubmittedInfo(submitted), true);
const summary = examSchool.summarizeSubmission(submitted);
assert.equal(summary.submitted, true);
assert.equal(summary.totalScore, 0); // giữ 0 điểm
assert.equal(summary.maxScore, 10);
assert.equal(summary.answeredCount, 1);
assert.equal(summary.totalSkip, 0);
const missingScore = examSchool.summarizeSubmission({ data: { status: 2, testId: 't2' } });
assert.equal(missingScore.totalScore, null);
assert.equal(missingScore.totalCorrect, null);
assert.match(examSchool.formatSubmissionSummary(summary), /điểm=0\/10, đúng=20, sai=0, bỏ=0, đã lưu=1 câu, status=2/);
assert.equal(examSchool.formatSubmissionSummary(missingScore), 'status=2');

// runSubmitFlow: click -> poll tới status=2; modal không bắt buộc.
let clock = 0;
const sleeps = [];
const logs = [];
let clicks = 0;
let fetchCount = 0;
const flowSuccess = await examSchool.runSubmitFlow({
  testId: 't1',
  timing: { canSubmitNow: true },
  now: () => clock,
  sleep: async ms => { sleeps.push(ms); clock += ms; },
  log: msg => logs.push(msg),
  fetchTestInfo: async () => {
    fetchCount++;
    if (fetchCount < 3) return { ok: true, data: { status: 1, dataAnswerSubmit: '[1,2]' } };
    return { ok: true, data: { status: 2, testId: 't1', totalCorrect: 20, totalScore: 10, maxScore: 10 } };
  },
  clickSubmit: async () => { clicks++; return { ok: true, text: 'Nộp bài' }; },
  clickConfirm: async () => ({ ok: false, error: 'no modal' }),
  probeCompletion: async () => ({ completed: false }),
  readRoute: () => ({ kind: 'doing', testId: 't1' }),
  retryMs: 7000,
  pollMs: 500,
  totalWaitMs: 8000
});
assert.equal(flowSuccess.ok, true);
assert.equal(flowSuccess.signal, 'server:test/info');
assert.equal(flowSuccess.attempts, 1);
assert.equal(flowSuccess.clicks, 1);
assert.equal(flowSuccess.confirms, 0);
assert.equal(flowSuccess.alreadySubmitted, false);
assert.equal(flowSuccess.summary.totalScore, 10);
assert.equal(clicks, 1);
assert.ok(sleeps.length >= 1);
assert.ok(logs.some(line => /Không thấy modal xác nhận/.test(line)));

// Retry bấm nút khi lần đầu click thất bại; không xác nhận -> lỗi rõ + summary.
let clock2 = 0;
let clickAttempts = 0;
const flowFailure = await examSchool.runSubmitFlow({
  testId: 't1',
  timing: { canSubmitNow: true },
  now: () => clock2,
  sleep: async ms => { clock2 += ms; },
  fetchTestInfo: async () => ({ ok: true, data: { status: 1, dataAnswerSubmit: '[1]' } }),
  clickSubmit: async () => {
    clickAttempts++;
    return clickAttempts < 2 ? { ok: false, error: 'submit_button_not_found' } : { ok: true, text: 'Nộp bài' };
  },
  clickConfirm: async () => ({ ok: true, text: 'Xác nhận' }),
  probeCompletion: async () => ({ completed: true, signal: 'route:history' }),
  readRoute: () => ({ kind: 'doing', testId: 't1' }),
  retryMs: 7000,
  pollMs: 500,
  totalWaitMs: 9000
});
assert.equal(flowFailure.ok, false);
assert.equal(flowFailure.attempts, 2);
assert.equal(flowFailure.clicks, 1);
assert.equal(flowFailure.confirms, 1);
assert.match(flowFailure.error, /server chưa xác nhận nộp bài/);
assert.match(flowFailure.error, /tín hiệu DOM: route:history/);
assert.equal(flowFailure.summary.status, 1);
assert.equal(flowFailure.summary.answeredCount, 1);

// Đã nộp sẵn (route rời doing + test/info status=2) -> ok, không bấm.
let earlyClicks = 0;
const flowAlready = await examSchool.runSubmitFlow({
  testId: 't1',
  timing: { canSubmitNow: true },
  sleep: async () => {},
  fetchTestInfo: async () => ({ ok: true, data: { status: 2, testId: 't1', totalScore: 9 } }),
  clickSubmit: async () => { earlyClicks++; return { ok: true }; },
  readRoute: () => ({ kind: 'history', testId: 't1' })
});
assert.equal(flowAlready.ok, true);
assert.equal(flowAlready.alreadySubmitted, true);
assert.equal(earlyClicks, 0);

// Gate chưa mở -> từ chối ngay.
const gated = await examSchool.runSubmitFlow({ testId: 't1', timing: { canSubmitNow: false, gateReason: 'before_two_thirds' } });
assert.equal(gated.ok, false);
assert.match(gated.error, /before_two_thirds/);

console.log('OK: exam-school adapter contract, normalize, answer keys, timing, export, IDB, DOM fallback');
})().catch(err => { console.error(err); process.exitCode = 1; });
