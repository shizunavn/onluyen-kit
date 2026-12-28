/**
 * adapters/exam-school.js — Contract dùng chung cho thi.onluyen.vn/exam-school (Subagent A).
 *
 * Zero-build UMD (browser content script + Node require), không gọi chrome.*, không tự gọi mạng
 * (chỉ chứa helper thuần; content script/CLI mới gọi API), không đọc/trả token hay email.
 * evaluateStartGuard() là guard thuần cho luồng bắt đầu (GET /test/start/<id> chỉ được gọi khi guard ok).
 *
 * Export:
 *  - name: 'examSchool'
 *  - THI_HOST = 'thi.onluyen.vn'
 *  - EXAM_API_BASE = 'https://serverless.onluyen.vn/exam/api'
 *  - IDB = { dbName: 'exam-wasm', storeExam: 'exam', storeState: 'exam-state', storeRecording: 'session-recordings' }
 *  - MESSAGES = { PING, GET_STATE, GET_SNAPSHOT, FILL_ANSWERS, CHECK_SUBMIT, SUBMIT, CLEANUP_LOCAL, START }
 *  - STORAGE_KEYS = { snapshotKey(testId), answersKey(testId), settingsKey }
 *  - TIMING = { earlySubmitBlockSeconds: 180, submitGateFraction: 2/3 }
 *  - CHEAT_LOG_KEY(userId, testId) -> `cheating_logs_${userId}_${testId}`
 *  - RECORDING_PREFIX(userId, testId) -> `recording_${userId}_${testId}`
 *  - parseRoute(url?) -> { host, pathname, kind, testId, isExamSchool }
 *      kind: 'intro' | 'doing' | 'history' | 'unknown'
 *  - matches(url?) -> boolean
 *  - normalizeTestDetail(detail|jsonString) -> snapshot
 *      { testId, title, sections: [{index,title}],
 *        questions: [{ stepId, stepIndex, number, numberQuestion, typeAnswer, content,
 *                      sectionId, titleSection, options: [{index,label,idOption,content}] }],
 *        counts: { total, multipleChoice, other } }
 *      (cho cả JSON_testDetail trong IndexedDB lẫn config đề ở urlDoing: data/dataStandard/dataMaterial/name)
 *  - parseAnswerKey(input, questions) -> { answers: [{ stepId, idOption, index, letter, number }],
 *      byStepId: { [stepId]: idOption }, errors: string[], warnings: string[], missing: number[] }
 *      (answers[].index = option index 0-based; answers[].number = số câu 1-based; trùng câu: last wins + warning)
 *  - parseSavedAnswers(input) -> { data, answers: [{ stepId, idOption, optionIds, isSkip, timeUpdate }],
 *      byStepId: { [stepId]: idOption }, count, timeEnd }
 *      (fileAnswerUser / dữ liệu S3: data:[{ stepId, dataOptionId:[idOption], ... }])
 *  - buildSubmitPayload(testInfo, answerFile, nowSec) -> payload PUT receive/answer | null
 *  - isSubmitSuccessStatus(status) -> boolean (status ∈ [1,2,4,7])
 *  - unwrapTestInfo(payload) -> info | null (bóc { data } / { data: { data } } / chuỗi JSON)
 *  - isSubmittedInfo(payload) -> boolean (chỉ status=2 của test/info xác nhận đã nộp)
 *  - summarizeSubmission(payload) -> { testId, status, submitted, totalCorrect, totalIncorrect,
 *      totalSkip, totalScore, maxScore, durationDoing, answeredCount } | null
 *  - formatSubmissionSummary(summary) -> string
 *  - runSubmitFlow(env) -> Promise<{ ok, signal?, info?, summary?, alreadySubmitted?, attempts, error? }>
 *      env: { testId, timing, fetchTestInfo, clickSubmit, clickConfirm?, probeCompletion?,
 *             readRoute?, now?, sleep?, log?, pollMs?, retryMs?, totalWaitMs?, confirmTimeoutMs? }
 *      (dùng chung CLI + content script; server test/info là nguồn xác nhận duy nhất)
 *  - evaluateStartGuard(testInfo, { testId?, nowSec? }) -> { ok, reason, message, alreadyStarted?,
 *      navigateTo, warnings, nowSec }
 *      reason: 'ok' | 'info_missing' | 'info_invalid' | 'no_access' | 'already_started' | 'not_yet' | 'expired'
 *      (mirror intro app: isAccess===false chặn; status thiếu/NaN -> info_invalid; status!==0 => "Tiếp tục"
 *       không gọi /start; startTime/timeStartExam > now hoặc endTime < now chặn, trừ khi canSubmitAnytime===true)
 *  - computeExamTiming(testInfo, nowSec?) -> { startAt, durationMin, durationSec, deadlineAt,
 *      earliestSubmitAt, blockUntilAt, nowSec, elapsedSec, remainingSec, canSubmitNow,
 *      canSubmitAnytime, gateReason, canAutoSubmitDue, serverOffset }
 *      gateReason: 'no_start' | 'invalid_time' | 'too_early_3min' | 'before_two_thirds' | 'expired' | 'ok'
 *  - formatSnapshotJson(snapshot, meta?) -> string JSON pretty
 *  - formatSnapshotMarkdown(snapshot, meta?) -> string Markdown
 *  - readUserInfo(localStorageImpl?) -> { userId, userName } | null
 *  - readIdbValue(indexedDBImpl, storeName, key) -> Promise<any|null> (unwrap {_v,_ts} -> _v)
 *  - readSnapshotFromIdb(testId, { indexedDB?, localStorage?, userId? }?) ->
 *      Promise<{ snapshot, meta: { key, urlDoing, ts } } | null>
 *  - extractSnapshotFromDom(doc?) -> snapshot (best-effort fallback)
 */
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.adapters = root.OnluyenKit.adapters || {};
    root.OnluyenKit.adapters.examSchool = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const THI_HOST = 'thi.onluyen.vn';
  const EXAM_API_BASE = 'https://serverless.onluyen.vn/exam/api';
  const IDB = Object.freeze({
    dbName: 'exam-wasm',
    storeExam: 'exam',
    storeState: 'exam-state',
    storeRecording: 'session-recordings'
  });
  const MESSAGES = Object.freeze({
    PING: 'EXAM_SCHOOL_PING',
    GET_STATE: 'EXAM_SCHOOL_GET_STATE',
    GET_SNAPSHOT: 'EXAM_SCHOOL_GET_SNAPSHOT',
    FILL_ANSWERS: 'EXAM_SCHOOL_FILL_ANSWERS',
    CHECK_SUBMIT: 'EXAM_SCHOOL_CHECK_SUBMIT',
    SUBMIT: 'EXAM_SCHOOL_SUBMIT',
    CLEANUP_LOCAL: 'EXAM_SCHOOL_CLEANUP_LOCAL',
    START: 'EXAM_SCHOOL_START'
  });
  const STORAGE_KEYS = Object.freeze({
    snapshotKey: testId => `examSchool.snapshot.${testId}`,
    answersKey: testId => `examSchool.answers.${testId}`,
    settingsKey: 'examSchool.settings'
  });
  const TIMING = Object.freeze({
    earlySubmitBlockSeconds: 180,
    submitGateFraction: 2 / 3
  });
  const SUBMIT_SUCCESS_STATUSES = Object.freeze([1, 2, 4, 7]);
  const SUBMIT_FLOW = Object.freeze({
    clickTimeoutMs: 5000,
    pollMs: 800,
    retryMs: 7000,
    totalWaitMs: 60000,
    confirmTimeoutMs: 2500
  });

  function CHEAT_LOG_KEY(userId, testId) {
    return `cheating_logs_${userId}_${testId}`;
  }

  function RECORDING_PREFIX(userId, testId) {
    return `recording_${userId}_${testId}`;
  }

  function buildDebugCleanupKeys(input) {
    const { userId, testId } = input || {};
    return {
      cheatLogKey: CHEAT_LOG_KEY(userId, testId),
      recordingPrefix: RECORDING_PREFIX(userId, testId)
    };
  }

  function currentHref() {
    if (typeof location !== 'undefined' && location && typeof location.href === 'string') {
      return location.href;
    }
    return '';
  }

  function stripQueryAndHash(raw) {
    return String(raw).split('#')[0].split('?')[0];
  }

  function parseRoute(url) {
    const raw = url == null ? currentHref() : String(url);
    let host = '';
    let pathname = '';
    let parsed = null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      try {
        parsed = new URL(raw);
        host = parsed.hostname.toLowerCase();
        pathname = parsed.pathname || '/';
      } catch (_err) {
        parsed = null;
      }
    } else if (raw.startsWith('//')) {
      try {
        parsed = new URL(`https:${raw}`);
        host = parsed.hostname.toLowerCase();
        pathname = parsed.pathname || '/';
      } catch (_err) {
        parsed = null;
      }
    }
    if (!parsed) {
      pathname = stripQueryAndHash(raw) || '';
      if (pathname && !pathname.startsWith('/')) pathname = `/${pathname}`;
    }
    const isThiHost = host === THI_HOST;
    const isExamSchoolPath = /^\/exam-school(?:\/|$)/.test(pathname);
    const isExamSchool = isThiHost || (!host && isExamSchoolPath);

    let kind = 'unknown';
    let testId = null;
    const segmentMatch = /^\/exam-school\/([^/]+)\/?$/.exec(pathname);
    const doingMatch = /^\/exam-school\/doing\/([^/]+)\/?$/.exec(pathname);
    const historyMatch = /^\/exam-school\/history\/([^/]+)\/?$/.exec(pathname);
    const decode = value => {
      try {
        return decodeURIComponent(value);
      } catch (_err) {
        return value;
      }
    };
    if (doingMatch) {
      kind = 'doing';
      testId = decode(doingMatch[1]);
    } else if (historyMatch) {
      kind = 'history';
      testId = decode(historyMatch[1]);
    } else if (segmentMatch && !['doing', 'history'].includes(segmentMatch[1])) {
      kind = 'intro';
      testId = decode(segmentMatch[1]);
    }
    return { host, pathname, kind, testId, isExamSchool };
  }

  function matches(url) {
    return parseRoute(url).isExamSchool;
  }

  function emptySnapshot() {
    return {
      testId: null,
      title: '',
      sections: [],
      questions: [],
      counts: { total: 0, multipleChoice: 0, other: 0 }
    };
  }

  function countQuestions(questions) {
    let multipleChoice = 0;
    for (const q of questions) {
      if (q && q.typeAnswer === 0) multipleChoice += 1;
    }
    return { total: questions.length, multipleChoice, other: questions.length - multipleChoice };
  }

  function toContentString(value) {
    if (typeof value === 'string') return value;
    if (value == null) return '';
    return String(value);
  }

  function normalizeOptions(rawOptions) {
    if (!Array.isArray(rawOptions)) return [];
    return rawOptions.map((opt, index) => {
      const source = opt && typeof opt === 'object' ? opt : {};
      const idOption = source.idOption !== undefined && source.idOption !== null ? source.idOption : null;
      return {
        index,
        label: String.fromCharCode(65 + index),
        idOption,
        content: toContentString(source.content)
      };
    });
  }

  function normalizeQuestion(rawQuestion, number, fallbackSectionId, listSectionName) {
    if (!rawQuestion || typeof rawQuestion !== 'object') return null;
    const { stepId } = rawQuestion;
    if (stepId === undefined || stepId === null || stepId === '') return null;
    const rawStepIndex = Number(rawQuestion.stepIndex);
    const stepIndex = Number.isFinite(rawStepIndex) ? rawStepIndex : number - 1;
    const rawTypeAnswer = rawQuestion.typeAnswer;
    const typeAnswer = rawTypeAnswer === undefined || rawTypeAnswer === null || rawTypeAnswer === ''
      ? null
      : (Number.isFinite(Number(rawTypeAnswer)) ? Number(rawTypeAnswer) : null);
    const sectionId = rawQuestion.sectionId !== undefined && rawQuestion.sectionId !== null
      ? rawQuestion.sectionId
      : (fallbackSectionId !== undefined ? fallbackSectionId : null);
    const sectionTitle = listSectionName && sectionId !== null && sectionId !== undefined
      ? listSectionName[sectionId]
      : undefined;
    const titleSection = rawQuestion.titleSection
      || (typeof sectionTitle === 'string' ? sectionTitle : '');
    return {
      stepId,
      stepIndex,
      number,
      numberQuestion: rawQuestion.numberQuestion !== undefined && rawQuestion.numberQuestion !== null
        ? rawQuestion.numberQuestion
        : null,
      typeAnswer,
      content: toContentString(rawQuestion.content),
      sectionId,
      titleSection,
      options: normalizeOptions(rawQuestion.options)
    };
  }

  function flattenDataItems(dataItems, listSectionName) {
    const result = [];
    if (!Array.isArray(dataItems)) return result;
    let lastIndexSection;
    let lastTitleSection = '';
    for (const item of dataItems) {
      if (!item || typeof item !== 'object') continue;
      const itemSection = item.indexSection !== undefined && item.indexSection !== null
        ? item.indexSection
        : item.indexBlock;
      if (itemSection !== lastIndexSection) {
        lastIndexSection = itemSection;
        const mapped = listSectionName && lastIndexSection !== undefined && lastIndexSection !== null
          ? listSectionName[lastIndexSection]
          : undefined;
        lastTitleSection = typeof mapped === 'string' ? mapped : '';
      }
      const itemTitleSection = item.titleSection || lastTitleSection || '';
      if (item.typeData === 0) {
        const q = item.dataStandard;
        if (q && typeof q === 'object') {
          result.push({
            ...q,
            sectionId: itemSection,
            titleSection: q.titleSection || itemTitleSection
          });
        }
      } else {
        const nested = item.dataMaterial && Array.isArray(item.dataMaterial.data)
          ? item.dataMaterial.data
          : [];
        for (const q of nested) {
          if (q && typeof q === 'object') {
            result.push({
              ...q,
              sectionId: itemSection,
              titleSection: q.titleSection || itemTitleSection
            });
          }
        }
      }
    }
    return result;
  }

  function buildSections(listSectionName, questions) {
    const sections = [];
    if (listSectionName && typeof listSectionName === 'object' && !Array.isArray(listSectionName)) {
      for (const key of Object.keys(listSectionName)) {
        const value = listSectionName[key];
        if (typeof value !== 'string' && value == null) continue;
        const numeric = /^\d+$/.test(key) ? Number(key) : key;
        sections.push({ index: numeric, title: toContentString(value) });
      }
      return sections;
    }
    const seen = new Set();
    for (const q of questions) {
      const key = q.sectionId === undefined || q.sectionId === null ? '' : String(q.sectionId);
      if (seen.has(key)) continue;
      seen.add(key);
      sections.push({
        index: q.sectionId === undefined || q.sectionId === null ? null : q.sectionId,
        title: q.titleSection || ''
      });
    }
    return sections;
  }

  function normalizeTestDetail(detail) {
    let source = detail;
    if (typeof source === 'string') {
      if (!source.trim()) return emptySnapshot();
      try {
        source = JSON.parse(source);
      } catch (_err) {
        return emptySnapshot();
      }
    }
    if (!source || typeof source !== 'object' || Array.isArray(source)) return emptySnapshot();

    const listSectionName = source.listSectionName && typeof source.listSectionName === 'object'
      && !Array.isArray(source.listSectionName)
      ? source.listSectionName
      : {};

    let rawQuestions = [];
    if (Array.isArray(source.flatQuestion) && source.flatQuestion.length > 0) {
      const candidate = [];
      for (const q of source.flatQuestion) {
        if (!q || typeof q !== 'object') continue;
        if (q.stepId === undefined || q.stepId === null || q.stepId === '') continue;
        const sectionId = q.sectionId !== undefined && q.sectionId !== null ? q.sectionId : null;
        const mappedTitle = sectionId !== null && listSectionName[sectionId] !== undefined
          ? listSectionName[sectionId]
          : '';
        candidate.push({
          ...q,
          sectionId,
          titleSection: q.titleSection || (typeof mappedTitle === 'string' ? mappedTitle : '')
        });
      }
      if (candidate.length > 0) rawQuestions = candidate;
    }
    if (rawQuestions.length === 0) {
      rawQuestions = flattenDataItems(source.data, listSectionName);
    }

    const questions = [];
    for (const raw of rawQuestions) {
      const normalized = normalizeQuestion(raw, questions.length + 1, null, listSectionName);
      if (normalized) questions.push(normalized);
    }

    let title = '';
    if (typeof source.title === 'string') title = source.title;
    else if (typeof source.name === 'string') title = source.name;

    return {
      testId: source.testId !== undefined && source.testId !== null ? String(source.testId) : null,
      title,
      sections: buildSections(source.listSectionName, questions),
      questions,
      counts: countQuestions(questions)
    };
  }

  const parseTestDetail = normalizeTestDetail;

  function optionIndexFromLabel(label) {
    const upper = String(label || '').trim().toUpperCase();
    if (!/^[A-Z]$/.test(upper)) return -1;
    return upper.charCodeAt(0) - 65;
  }

  function resolveOptionByLetter(question, letter) {
    const optionIndex = optionIndexFromLabel(letter);
    const options = Array.isArray(question.options) ? question.options : [];
    if (optionIndex < 0 || optionIndex >= options.length) return { error: 'invalid_letter' };
    const option = options[optionIndex];
    return { option, optionIndex };
  }

  function resolveOptionByIdOption(question, idOption) {
    const options = Array.isArray(question.options) ? question.options : [];
    const wanted = String(idOption);
    for (const option of options) {
      if (option && option.idOption !== null && option.idOption !== undefined && String(option.idOption) === wanted) {
        return { option };
      }
    }
    return { error: 'missing_id_option' };
  }

  function parseAnswerKey(input, questions) {
    const list = Array.isArray(questions) ? questions : [];
    const total = list.length;
    const errors = [];
    const warnings = [];
    const picks = new Map(); // number (1-based) -> { letter } | { idOption }

    const recordPick = (number, pick, rawLabel) => {
      const question = list[number - 1];
      let resolved = null;
      if (pick.letter !== undefined && pick.letter !== null && pick.letter !== '') {
        const letterRaw = String(pick.letter).trim();
        if (!/^[A-Za-z]$/.test(letterRaw)) {
          errors.push(`Câu ${number}: chữ cái không hợp lệ "${letterRaw}"`);
          return;
        }
        const letter = letterRaw.toUpperCase();
        const found = resolveOptionByLetter(question, letter);
        if (found.error === 'invalid_letter') {
          const optionCount = Array.isArray(question.options) ? question.options.length : 0;
          errors.push(
            optionCount === 0
              ? `Câu ${number}: không có đáp án để chọn ` + letter
              : `Câu ${number}: đáp án ${letter} vượt quá số lựa chọn (${optionCount})`
          );
          return;
        }
        if (found.option.idOption === null || found.option.idOption === undefined) {
          errors.push(`Câu ${number}: lựa chọn ${letter} thiếu idOption`);
          return;
        }
        resolved = {
          letter: found.option.label || letter,
          idOption: found.option.idOption,
          optionIndex: found.optionIndex
        };
      } else if (pick.idOption !== undefined && pick.idOption !== null && pick.idOption !== '') {
        const found = resolveOptionByIdOption(question, pick.idOption);
        if (found.error) {
          errors.push(`Câu ${number}: idOption "${pick.idOption}" không tồn tại trong các lựa chọn`);
          return;
        }
        if (found.option.idOption === null || found.option.idOption === undefined) {
          errors.push(`Câu ${number}: idOption "${pick.idOption}" không tồn tại trong các lựa chọn`);
          return;
        }
        resolved = {
          letter: found.option.label || String.fromCharCode(65 + found.option.index),
          idOption: found.option.idOption,
          optionIndex: found.option.index
        };
      } else {
        return;
      }
      if (picks.has(number)) {
        warnings.push(`Câu ${number}: bị trùng${rawLabel ? ` (${rawLabel})` : ''}, dùng đáp án cuối`);
      }
      picks.set(number, resolved);
    };

    const recordByNumber = (number, value) => {
      if (!Number.isInteger(number) || number < 1 || number > total) {
        errors.push(
          total === 0
            ? `Câu ${number}: vượt quá tổng số câu (0)`
            : `Câu ${number}: vượt quá tổng số câu (${total})`
        );
        return;
      }
      const question = list[number - 1];
      const spec = normalizePickValue(question, value);
      if (spec.error) {
        errors.push(`Câu ${number}: ${spec.error}`);
        return;
      }
      recordPick(number, spec, typeof value === 'string' ? value : undefined);
    };

    const normalizePickValue = (question, value) => {
      if (value === undefined || value === null) return { skip: true };
      if (typeof value === 'object' && !Array.isArray(value)) {
        const hasId = Object.prototype.hasOwnProperty.call(value, 'idOption');
        const hasLetter = Object.prototype.hasOwnProperty.call(value, 'letter')
          || Object.prototype.hasOwnProperty.call(value, 'answer');
        if (hasId && value.idOption !== undefined && value.idOption !== null && value.idOption !== '') {
          return { idOption: value.idOption };
        }
        const letterValue = value.letter !== undefined ? value.letter : value.answer;
        if (hasLetter && letterValue !== undefined && letterValue !== null && letterValue !== '') {
          return { letter: letterValue };
        }
        return { skip: true };
      }
      if (value === '') return { skip: true };
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return { skip: true };
        if (/^[A-Za-z]$/.test(trimmed)) return { letter: trimmed };
        return { idOption: trimmed };
      }
      return { idOption: value };
    };

    const resolveQuestionIndexByKey = key => {
      if (/^\d+$/.test(String(key))) {
        const number = Number(key);
        if (number >= 1 && number <= total) return { number };
        return { error: `Câu ${number}: vượt quá tổng số câu (${total})` };
      }
      const found = list.findIndex(q => q && String(q.stepId) === String(key));
      if (found >= 0) return { number: found + 1 };
      return { error: `Không tìm thấy câu cho khóa "${key}"` };
    };

    const recordByQuestionRef = (value, fallbackNumber) => {
      if (value === undefined || value === null || value === '') return;
      if (typeof value === 'object' && !Array.isArray(value)) {
        let number = fallbackNumber;
        let keyLabel = '';
        if (value.stepId !== undefined && value.stepId !== null && value.stepId !== '') {
          const idx = list.findIndex(q => q && String(q.stepId) === String(value.stepId));
          if (idx >= 0) {
            number = idx + 1;
            keyLabel = `stepId=${value.stepId}`;
          } else {
            errors.push(`Không tìm thấy câu cho stepId "${value.stepId}"`);
            return;
          }
        } else if (value.number !== undefined && value.number !== null && value.number !== '') {
          const num = Number(value.number);
          if (!Number.isInteger(num) || num < 1 || num > total) {
            errors.push(`Câu ${value.number}: vượt quá tổng số câu (${total})`);
            return;
          }
          number = num;
          keyLabel = `câu ${num}`;
        }
        if (number === undefined || number === null || !Number.isInteger(number) || number < 1 || number > total) {
          errors.push(`Mục đáp án không xác định được số câu (tổng ${total} câu)`);
          return;
        }
        recordByNumber(number, value);
        void keyLabel;
        return;
      }
      if (fallbackNumber !== undefined) recordByNumber(fallbackNumber, value);
    };

    const parseText = text => {
      const tokenRe = /(\d+)\s*[.):\-]?\s*([A-Za-z])/g;
      let match;
      let matchedAny = false;
      while ((match = tokenRe.exec(text)) !== null) {
        matchedAny = true;
        const number = Number(match[1]);
        const letter = match[2];
        if (number < 1 || number > total) {
          errors.push(`Câu ${number}: vượt quá tổng số câu (${total})`);
          continue;
        }
        recordPick(number, { letter }, letter);
      }
      if (!matchedAny && text.trim()) {
        errors.push('Không nhận diện được đáp án trong văn bản (định dạng gợi ý: 1A 2B 3C)');
      }
    };

    const parseJsonValue = value => {
      if (value === null || value === undefined) return;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const item = value[i];
          if (item === null || item === undefined || item === '') continue;
          if (typeof item === 'object') {
            recordByQuestionRef(item, i + 1);
          } else {
            recordByNumber(i + 1, item);
          }
        }
        return;
      }
      if (typeof value === 'object') {
        if (Object.prototype.hasOwnProperty.call(value, 'answers') && value.answers !== undefined) {
          parseJsonValue(value.answers);
          return;
        }
        for (const key of Object.keys(value)) {
          const rawValue = value[key];
          const resolvedKey = resolveQuestionIndexByKey(key);
          if (resolvedKey.error) {
            errors.push(resolvedKey.error);
            continue;
          }
          const question = list[resolvedKey.number - 1];
          const spec = normalizePickValue(question, rawValue);
          if (spec.error) {
            errors.push(`Câu ${resolvedKey.number}: ${spec.error}`);
            continue;
          }
          if (spec.skip) continue;
          recordPick(resolvedKey.number, spec, typeof rawValue === 'string' ? rawValue : undefined);
        }
        return;
      }
      errors.push('JSON đáp án phải là object hoặc mảng');
    };

    try {
      if (typeof input === 'string') {
        const trimmed = input.trim();
        if (trimmed) {
          const looksLikeJson = trimmed.startsWith('{') || trimmed.startsWith('[');
          if (looksLikeJson) {
            let parsed = null;
            let ok = false;
            try {
              parsed = JSON.parse(trimmed);
              ok = true;
            } catch (_err) {
              ok = false;
            }
            if (ok) parseJsonValue(parsed);
            else errors.push('JSON đáp án không hợp lệ (không parse được)');
          } else {
            parseText(trimmed);
          }
        }
      } else if (Array.isArray(input) || (input && typeof input === 'object')) {
        parseJsonValue(input);
      } else if (input !== null && input !== undefined) {
        errors.push('Định dạng đáp án không được hỗ trợ');
      }
    } catch (err) {
      errors.push(`Lỗi xử lý đáp án: ${err && err.message ? err.message : String(err)}`);
    }

    const answers = [];
    const byStepId = {};
    const numbers = [...picks.keys()].sort((a, b) => a - b);
    for (const number of numbers) {
      const pick = picks.get(number);
      const question = list[number - 1];
      const entry = {
        stepId: question.stepId,
        idOption: pick.idOption,
        index: pick.optionIndex,
        letter: pick.letter,
        number
      };
      answers.push(entry);
      byStepId[question.stepId] = pick.idOption;
    }
    const missing = [];
    for (let n = 1; n <= total; n++) {
      if (!picks.has(n)) missing.push(n);
    }
    return { answers, byStepId, errors, warnings, missing };
  }

  function computeExamTiming(testInfo, nowSec) {
    const info = testInfo && typeof testInfo === 'object' ? testInfo : {};
    const rawNow = Number(nowSec);
    const now = Number.isFinite(rawNow) ? Math.floor(rawNow) : Math.floor(Date.now() / 1000);
    const rawStart = info.startTime;
    const startNumber = rawStart === null || rawStart === undefined || rawStart === '' ? NaN : Number(rawStart);
    const hasStart = Number.isFinite(startNumber) && startNumber > 0;
    const rawDuration = info.duration;
    const durationNumber = rawDuration === null || rawDuration === undefined || rawDuration === '' ? NaN : Number(rawDuration);
    const hasDuration = Number.isFinite(durationNumber) && durationNumber > 0;
    const canSubmitAnytime = info.canSubmitAnytime === true;

    let serverOffset = 0;
    if (info.serverTime !== null && info.serverTime !== undefined && info.serverTime !== '') {
      const serverRaw = Number(info.serverTime);
      if (Number.isFinite(serverRaw)) serverOffset = Math.round(serverRaw) - now;
    }

    if (!hasStart) {
      return {
        startAt: null,
        durationMin: hasDuration ? durationNumber : null,
        durationSec: hasDuration ? Math.round(durationNumber * 60) : 0,
        deadlineAt: null,
        earliestSubmitAt: null,
        blockUntilAt: null,
        nowSec: now,
        elapsedSec: 0,
        remainingSec: 0,
        canSubmitNow: false,
        canSubmitAnytime,
        gateReason: 'no_start',
        canAutoSubmitDue: false,
        serverOffset
      };
    }

    const startAt = Math.floor(startNumber);
    if (!hasDuration) {
      return {
        startAt,
        durationMin: null,
        durationSec: 0,
        deadlineAt: null,
        earliestSubmitAt: null,
        blockUntilAt: null,
        nowSec: now,
        elapsedSec: now - startAt,
        remainingSec: 0,
        canSubmitNow: false,
        canSubmitAnytime,
        gateReason: 'invalid_time',
        canAutoSubmitDue: false,
        serverOffset
      };
    }

    const durationMin = durationNumber;
    const durationSec = Math.round(durationNumber * 60);
    const startDeadline = startAt + durationSec;
    let deadlineAt = startDeadline;
    if (info.endTime !== null && info.endTime !== undefined && info.endTime !== '') {
      const endRaw = Number(info.endTime);
      if (Number.isFinite(endRaw) && endRaw > startAt) {
        deadlineAt = Math.min(startDeadline, Math.floor(endRaw));
      }
    }
    const threeMinEnd = startAt + TIMING.earlySubmitBlockSeconds;
    const earliestByFraction = startAt + Math.ceil(durationSec * TIMING.submitGateFraction);
    const earliestSubmitAt = canSubmitAnytime
      ? threeMinEnd + 1
      : Math.max(threeMinEnd + 1, earliestByFraction);
    const blockUntilAt = earliestSubmitAt;
    const elapsedSec = now - startAt;
    const remainingSec = Math.max(0, deadlineAt - now);
    const canAutoSubmitDue = now >= deadlineAt;

    let gateReason;
    let canSubmitNow = false;
    if (now >= deadlineAt) {
      gateReason = 'expired';
    } else if (now <= threeMinEnd) {
      gateReason = 'too_early_3min';
    } else if (!canSubmitAnytime && now < earliestSubmitAt) {
      gateReason = 'before_two_thirds';
    } else {
      gateReason = 'ok';
      canSubmitNow = true;
    }

    return {
      startAt,
      durationMin,
      durationSec,
      deadlineAt,
      earliestSubmitAt,
      blockUntilAt,
      nowSec: now,
      elapsedSec,
      remainingSec,
      canSubmitNow,
      canSubmitAnytime,
      gateReason,
      canAutoSubmitDue,
      serverOffset
    };
  }

  function toFiniteNumber(value) {
    if (value === null || value === undefined || value === '') return NaN;
    const num = Number(value);
    return Number.isFinite(num) ? num : NaN;
  }

  // Guard thuần trước khi gọi GET /school-online/exam/test/start/<testId>.
  // Mirror intro app: isAccess===false -> chặn; status!==0 -> "Tiếp tục" (không gọi start);
  // startTime/timeStartExam > now hoặc endTime < now -> chặn (bỏ qua khi canSubmitAnytime).
  function evaluateStartGuard(testInfo, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const info = testInfo && typeof testInfo === 'object' && !Array.isArray(testInfo) ? testInfo : null;
    const testIdRaw = options.testId !== undefined && options.testId !== null && options.testId !== ''
      ? options.testId
      : (info && info.testId !== undefined && info.testId !== null && info.testId !== '' ? info.testId : null);
    const testId = testIdRaw !== null ? String(testIdRaw) : null;
    const doingPath = testId ? `/exam-school/doing/${encodeURIComponent(testId)}` : null;
    const warnings = [];

    if (!info) {
      return { ok: false, reason: 'info_missing', message: 'Không đọc được thông tin bài thi (test/info).', navigateTo: null, warnings, nowSec: null };
    }

    const serverNum = toFiniteNumber(info.serverTime);
    const nowRaw = toFiniteNumber(options.nowSec);
    const nowSec = Number.isFinite(nowRaw)
      ? Math.floor(nowRaw)
      : (Number.isFinite(serverNum) ? Math.round(serverNum) : Math.floor(Date.now() / 1000));

    if (info.isAccess === false) {
      const apiMessage = typeof info.message === 'string' && info.message.trim() ? info.message.trim() : '';
      return {
        ok: false,
        reason: 'no_access',
        message: apiMessage || 'Không có quyền làm bài (gói học chưa kích hoạt?).',
        navigateTo: null,
        warnings,
        nowSec
      };
    }

    const statusNum = toFiniteNumber(info.status);
    if (!Number.isFinite(statusNum)) {
      return {
        ok: false,
        reason: 'info_invalid',
        message: 'Phản hồi test/info thiếu trạng thái (status) — không gọi /start.',
        navigateTo: null,
        warnings,
        nowSec
      };
    }
    if (statusNum !== 0) {
      return {
        ok: false,
        reason: 'already_started',
        alreadyStarted: true,
        status: info.status,
        navigateTo: info.examId ? doingPath : null,
        message: `Bài thi không ở trạng thái chờ bắt đầu (status=${info.status}) — không gọi /start; dùng "Tiếp tục".`,
        warnings,
        nowSec
      };
    }

    if (info.canSubmitAnytime !== true) {
      const startNum = toFiniteNumber(info.startTime);
      if (Number.isFinite(startNum) && startNum > 0 && startNum > nowSec) {
        return {
          ok: false,
          reason: 'not_yet',
          startAt: Math.floor(startNum),
          message: 'Chưa đến giờ thi (startTime > bây giờ).',
          navigateTo: null,
          warnings,
          nowSec
        };
      }
      const openNum = toFiniteNumber(info.timeStartExam);
      if (Number.isFinite(openNum) && openNum > 0 && openNum > nowSec) {
        return {
          ok: false,
          reason: 'not_yet',
          startAt: Math.floor(openNum),
          message: 'Chưa đến giờ mở đề thi (timeStartExam > bây giờ).',
          navigateTo: null,
          warnings,
          nowSec
        };
      }
      const endNum = toFiniteNumber(info.endTime);
      if (Number.isFinite(endNum) && endNum > 0 && endNum < nowSec) {
        return {
          ok: false,
          reason: 'expired',
          endAt: Math.floor(endNum),
          message: 'Bài thi đã hết hạn (endTime < bây giờ).',
          navigateTo: null,
          warnings,
          nowSec
        };
      }
    }

    if (info.isFullscreen === true || info.isMonitor === true) {
      const modes = [];
      if (info.isFullscreen === true) modes.push('fullscreen');
      if (info.isMonitor === true) modes.push('giám sát (isMonitor)');
      warnings.push(`Bài thi bật ${modes.join(' + ')}: app gốc kiểm tra chế độ ứng dụng cài màn hình chính (standalone) trước khi bắt đầu.`);
    }
    if (info.canSubmitAnytime !== true) {
      const durationNum = toFiniteNumber(info.duration);
      if (!Number.isFinite(durationNum) || durationNum <= 0) {
        warnings.push('Thiếu thời lượng hợp lệ (duration) trong test/info — không xác định được cổng nộp 2/3 thời gian.');
      } else {
        const gateSec = Math.max(TIMING.earlySubmitBlockSeconds, Math.ceil(durationNum * 60 * TIMING.submitGateFraction));
        warnings.push(`Cổng nộp bài: chỉ được nộp sau 3 phút và 2/3 thời lượng (~${Math.round(gateSec / 6) / 10} phút tính từ lúc bắt đầu); tool sẽ chờ đủ cổng trước khi bấm nộp.`);
      }
    }

    return { ok: true, reason: 'ok', message: null, navigateTo: null, warnings, nowSec };
  }

  function parseSavedAnswers(input) {
    let source = input;
    if (typeof source === 'string') {
      if (!source.trim()) source = null;
      else {
        try {
          source = JSON.parse(source);
        } catch (_err) {
          source = null;
        }
      }
    }
    const result = { data: [], answers: [], byStepId: {}, count: 0, timeEnd: null };
    if (!source || typeof source !== 'object' || Array.isArray(source)) return result;
    if (source.timeEnd !== undefined && source.timeEnd !== null && source.timeEnd !== '') {
      result.timeEnd = source.timeEnd;
    }
    const rawData = Array.isArray(source.data) ? source.data : [];
    for (const item of rawData) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (item.stepId === undefined || item.stepId === null || item.stepId === '') continue;
      const stepId = String(item.stepId);
      const rawIds = item.dataOptionId;
      let ids = [];
      if (Array.isArray(rawIds)) {
        ids = rawIds.filter(value => value !== null && value !== undefined && value !== '');
      } else if (rawIds !== null && rawIds !== undefined && rawIds !== '') {
        ids = [rawIds];
      }
      const entry = {};
      for (const key of Object.keys(item)) {
        if (key === 'stepId') continue;
        entry[key] = item[key];
      }
      entry.stepId = item.stepId;
      result.data.push(entry);
      const firstId = ids.length > 0 ? ids[0] : null;
      result.answers.push({
        stepId,
        idOption: firstId,
        optionIds: ids,
        isSkip: item.isSkip === true,
        timeUpdate: item.timeUpdate !== undefined && item.timeUpdate !== null ? item.timeUpdate : null
      });
      if (firstId !== null) result.byStepId[stepId] = firstId;
    }
    result.count = result.answers.length;
    return result;
  }

  function buildSubmitPayload(testInfo, answerFile, nowSec) {
    const info = testInfo && typeof testInfo === 'object' ? testInfo : {};
    const testId = info.testId !== undefined && info.testId !== null && info.testId !== ''
      ? String(info.testId)
      : '';
    if (!testId) return null;
    const parsed = parseSavedAnswers(answerFile);
    const data = parsed.data.length > 0 ? parsed.data : [{}];
    const rawNow = Number(nowSec);
    const now = Number.isFinite(rawNow) ? Math.floor(rawNow) : Math.floor(Date.now() / 1000);
    const start = Number(info.startTime);
    const duration = Number(info.duration);
    let totalDuration = 0;
    if (Number.isFinite(start) && start > 0 && Number.isFinite(duration) && duration > 0) {
      totalDuration = Math.floor(now - start);
      const minDuration = Math.round(duration * 60 * TIMING.submitGateFraction);
      const maxDuration = duration * 60;
      if (totalDuration < minDuration) totalDuration = minDuration;
      if (totalDuration > maxDuration) totalDuration = maxDuration;
    }
    const payload = {
      testId,
      logId: info.logId !== undefined && info.logId !== null ? info.logId : '',
      idFile: info.idFile !== undefined && info.idFile !== null ? info.idFile : '',
      totalCorrect: 0,
      totalIncorrect: 0,
      totalSkip: 0,
      totalDuration,
      totalScore: 0,
      data
    };
    if (info.classId !== undefined && info.classId !== null && info.classId !== '') {
      payload.classId = info.classId;
    }
    return payload;
  }

  function isSubmitSuccessStatus(status) {
    const n = Number(status);
    return SUBMIT_SUCCESS_STATUSES.includes(n);
  }

  // Bóc payload test/info: chấp nhận chuỗi JSON, { data: info } hoặc { data: { data: info } }.
  function unwrapTestInfo(payload) {
    let value = payload;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch (_err) { return null; }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (value.data && typeof value.data === 'object' && !Array.isArray(value.data)) {
      const inner = value.data.data;
      value = inner && typeof inner === 'object' && !Array.isArray(inner) ? inner : value.data;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value;
  }

  function submissionAnswerCount(info) {
    const value = info && typeof info === 'object' ? info.dataAnswerSubmit : null;
    if (value === null || value === undefined) return 0;
    let parsed = value;
    if (typeof parsed === 'string') {
      const trimmed = parsed.trim();
      if (!trimmed) return 0;
      try { parsed = JSON.parse(trimmed); } catch (_err) { return 0; }
    }
    if (Array.isArray(parsed)) return parsed.length;
    if (parsed && typeof parsed === 'object') return Object.keys(parsed).length;
    return 0;
  }

  // Nguồn xác nhận nộp bài duy nhất là test/info: status=2.
  // dataAnswerSubmit chỉ là số câu đã lưu, có thể xuất hiện khi bài còn đang làm (status=1).
  function isSubmittedInfo(payload) {
    const info = unwrapTestInfo(payload);
    return !!info && (info.status === 2 || info.status === '2');
  }

  function summarizeSubmission(payload) {
    const info = unwrapTestInfo(payload);
    if (!info || typeof info !== 'object') return null;
    const num = key => {
      const raw = info[key];
      if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
      const value = Number(raw);
      return Number.isFinite(value) ? value : null;
    };
    return {
      testId: info.testId !== undefined && info.testId !== null ? String(info.testId) : null,
      status: info.status !== undefined ? info.status : null,
      submitted: isSubmittedInfo(info),
      totalCorrect: num('totalCorrect'),
      totalIncorrect: num('totalIncorrect'),
      totalSkip: num('totalSkip'),
      totalScore: num('totalScore'),
      maxScore: num('maxScore'),
      durationDoing: num('durationDoing'),
      answeredCount: submissionAnswerCount(info)
    };
  }

  function formatSubmissionSummary(summary) {
    if (!summary || typeof summary !== 'object') return 'không có dữ liệu test/info';
    const parts = [];
    if (summary.totalScore !== null && summary.totalScore !== undefined) {
      const max = summary.maxScore !== null && summary.maxScore !== undefined ? `/${summary.maxScore}` : '';
      parts.push(`điểm=${summary.totalScore}${max}`);
    }
    if (summary.totalCorrect !== null && summary.totalCorrect !== undefined) parts.push(`đúng=${summary.totalCorrect}`);
    if (summary.totalIncorrect !== null && summary.totalIncorrect !== undefined) parts.push(`sai=${summary.totalIncorrect}`);
    if (summary.totalSkip !== null && summary.totalSkip !== undefined) parts.push(`bỏ=${summary.totalSkip}`);
    if (summary.answeredCount) parts.push(`đã lưu=${summary.answeredCount} câu`);
    if (summary.status !== null && summary.status !== undefined) parts.push(`status=${summary.status}`);
    return parts.length ? parts.join(', ') : 'đã nộp';
  }

  // Vòng nộp bài dùng chung CLI + content script. Không tin modal/DOM: chỉ coi test/info status=2
  // là xác nhận; DOM/route/IDB chỉ là gợi ý. Bấm lại nút Nộp mỗi retryMs tới khi hết totalWaitMs.
  async function runSubmitFlow(env) {
    const e = env && typeof env === 'object' ? env : {};
    const testId = e.testId === undefined || e.testId === null ? '' : String(e.testId);
    const timing = e.timing || null;
    const now = typeof e.now === 'function' ? e.now : () => Date.now();
    const wait = typeof e.sleep === 'function'
      ? e.sleep
      : ms => new Promise(resolve => setTimeout(resolve, ms));
    const log = typeof e.log === 'function' ? e.log : () => {};
    const totalWaitMs = Number.isFinite(e.totalWaitMs) ? Math.max(0, e.totalWaitMs) : SUBMIT_FLOW.totalWaitMs;
    const pollMs = Number.isFinite(e.pollMs) ? Math.max(0, e.pollMs) : SUBMIT_FLOW.pollMs;
    const retryMs = Number.isFinite(e.retryMs) ? Math.max(0, e.retryMs) : SUBMIT_FLOW.retryMs;
    const clickTimeoutMs = Number.isFinite(e.clickTimeoutMs) ? e.clickTimeoutMs : SUBMIT_FLOW.clickTimeoutMs;
    const confirmTimeoutMs = Number.isFinite(e.confirmTimeoutMs) ? e.confirmTimeoutMs : SUBMIT_FLOW.confirmTimeoutMs;
    const fetchInfo = e.fetchTestInfo;
    const clickSubmit = e.clickSubmit;
    const clickConfirm = typeof e.clickConfirm === 'function'
      ? e.clickConfirm
      : async () => ({ ok: false, error: 'confirm_not_supported' });
    const probe = typeof e.probeCompletion === 'function'
      ? e.probeCompletion
      : async () => ({ completed: false, signal: null });
    const readRoute = typeof e.readRoute === 'function' ? e.readRoute : () => null;

    if (!timing || timing.canSubmitNow !== true) {
      return { ok: false, error: `cổng nộp chưa mở (gate=${timing ? timing.gateReason : 'no_timing'})` };
    }
    if (typeof fetchInfo !== 'function') return { ok: false, error: 'thiếu fetchTestInfo' };
    if (typeof clickSubmit !== 'function') return { ok: false, error: 'thiếu clickSubmit' };

    let routeAtStart = null;
    try { routeAtStart = readRoute(); } catch (_err) { routeAtStart = null; }
    if (routeAtStart && (routeAtStart.kind !== 'doing' || String(routeAtStart.testId) !== testId)) {
      // Có thể bài đã được nộp trước đó và trang đã chuyển hướng: kiểm tra server trước khi từ chối.
      let early = null;
      try { early = await fetchInfo(); } catch (_err) { early = null; }
      if (early && early.ok && isSubmittedInfo(early.data)) {
        const info = unwrapTestInfo(early.data);
        return {
          ok: true,
          signal: 'server:test/info',
          info,
          summary: summarizeSubmission(info),
          alreadySubmitted: true,
          attempts: 0,
          clicks: 0,
          confirms: 0
        };
      }
      return { ok: false, error: `không ở trang doing (hiện tại: ${routeAtStart.pathname ? routeAtStart.pathname : 'không rõ'})` };
    }

    const startedAt = now();
    const deadline = startedAt + totalWaitMs;
    let attempts = 0;
    let clicks = 0;
    let confirms = 0;
    let lastClickAt = -Infinity;
    let lastError = null;
    let lastInfo = null;
    let lastSummary = null;
    let probeHint = null;

    const serverCheck = async () => {
      let infoRes = null;
      try { infoRes = await fetchInfo(); } catch (err) {
        lastError = err && err.message ? err.message : String(err);
        return null;
      }
      if (!infoRes || !infoRes.ok) {
        lastError = infoRes && infoRes.error ? infoRes.error : 'Không gọi được test/info';
        return null;
      }
      const info = unwrapTestInfo(infoRes.data);
      if (info) {
        lastInfo = info;
        lastSummary = summarizeSubmission(info);
      }
      if (info && isSubmittedInfo(info)) return { info, summary: lastSummary };
      return null;
    };

    while (true) {
      const confirmed = await serverCheck();
      if (confirmed) {
        return {
          ok: true,
          signal: 'server:test/info',
          info: confirmed.info,
          summary: confirmed.summary,
          alreadySubmitted: clicks === 0,
          attempts,
          clicks,
          confirms
        };
      }
      try {
        const hint = await probe();
        if (hint && hint.completed && hint.signal) probeHint = hint.signal;
      } catch (_err) { /* ignore */ }
      let route = null;
      try { route = readRoute(); } catch (_err) { route = null; }
      const onDoing = !route || (route.kind === 'doing' && String(route.testId) === testId);
      if (onDoing && now() - lastClickAt >= retryMs) {
        lastClickAt = now();
        attempts += 1;
        try {
          const submitRes = await clickSubmit(clickTimeoutMs);
          if (submitRes && submitRes.ok) {
            clicks += 1;
            log(attempts === 1
              ? `Đã bấm nút "${submitRes.text || 'Nộp bài'}".`
              : `Đã bấm lại nút "${submitRes.text || 'Nộp bài'}" (lần ${attempts}).`);
            try {
              const confirmRes = await clickConfirm(confirmTimeoutMs);
              if (confirmRes && confirmRes.ok) {
                confirms += 1;
                log(`Đã bấm xác nhận nộp bài: "${confirmRes.text || 'Xác nhận'}".`);
              } else if (attempts === 1) {
                log('Không thấy modal xác nhận — vẫn kiểm tra server (có thể nộp một bước).');
              }
            } catch (err) {
              lastError = err && err.message ? err.message : String(err);
            }
          } else {
            lastError = submitRes && submitRes.error ? submitRes.error : 'không bấm được nút Nộp bài';
            if (attempts === 1) log(`Chưa bấm được nút "Nộp bài": ${lastError} — sẽ thử lại.`);
          }
        } catch (err) {
          lastError = err && err.message ? err.message : String(err);
        }
      }
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await wait(Math.min(pollMs, remaining));
    }

    const finalCheck = await serverCheck();
    if (finalCheck) {
      return {
        ok: true,
        signal: 'server:test/info',
        info: finalCheck.info,
        summary: finalCheck.summary,
        alreadySubmitted: clicks === 0,
        attempts,
        clicks,
        confirms
      };
    }
    return {
      ok: false,
      error: `server chưa xác nhận nộp bài sau ${Math.round(totalWaitMs / 1000)}s (${attempts} lần bấm, ${confirms} lần xác nhận${lastError ? `; lỗi cuối: ${lastError}` : ''}${probeHint ? `; tín hiệu DOM: ${probeHint}` : ''})`,
      info: lastInfo,
      summary: lastSummary,
      attempts,
      clicks,
      confirms,
      probeHint
    };
  }

  function formatSnapshotJson(snapshot, meta) {
    const safeSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : emptySnapshot();
    const info = meta && typeof meta === 'object' ? meta : {};
    const savedAt = info.savedAt || new Date().toISOString();
    const testId = info.testId !== undefined && info.testId !== null
      ? info.testId
      : (safeSnapshot.testId !== undefined ? safeSnapshot.testId : null);
    const source = info.source || 'idb';
    const output = {
      savedAt,
      source,
      ...safeSnapshot,
      testId
    };
    return JSON.stringify(output, null, 2);
  }

  function buildAnswerLookup(snapshot, meta) {
    const lookup = new Map(); // stepId string -> letter
    const questions = snapshot && Array.isArray(snapshot.questions) ? snapshot.questions : [];
    const info = meta && typeof meta === 'object' ? meta : {};
    const findLetterFor = (question, idOption) => {
      if (!question || !Array.isArray(question.options)) return null;
      const wanted = String(idOption);
      for (const opt of question.options) {
        if (opt && opt.idOption !== null && opt.idOption !== undefined && String(opt.idOption) === wanted) {
          return opt.label || String.fromCharCode(65 + (opt.index || 0));
        }
      }
      return null;
    };
    if (Array.isArray(info.answers)) {
      for (const item of info.answers) {
        if (!item || typeof item !== 'object') continue;
        let question = null;
        if (item.stepId !== undefined && item.stepId !== null) {
          question = questions.find(q => q && String(q.stepId) === String(item.stepId)) || null;
        }
        if (!question && item.number !== undefined && item.number !== null) {
          question = questions[Number(item.number) - 1] || null;
        }
        if (!question && item.index !== undefined && item.index !== null) {
          // index có thể là option index (0-based) trong answers chuẩn; không dùng để suy ra câu.
          question = null;
        }
        if (!question) continue;
        let letter = item.letter || (typeof item.answer === 'string' && /^[A-Za-z]$/.test(item.answer) ? item.answer : null);
        if (!letter && item.idOption !== undefined && item.idOption !== null) {
          letter = findLetterFor(question, item.idOption);
        }
        if (letter) lookup.set(String(question.stepId), String(letter).toUpperCase());
      }
    }
    if (info.byStepId && typeof info.byStepId === 'object') {
      for (const key of Object.keys(info.byStepId)) {
        const val = info.byStepId[key];
        if (val === null || val === undefined || val === '') continue;
        const question = questions.find(q => q && String(q.stepId) === String(key));
        const letter = question ? findLetterFor(question, val) : null;
        if (letter) lookup.set(String(key), letter);
      }
    }
    return lookup;
  }

  function formatSnapshotMarkdown(snapshot, meta) {
    const safeSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : emptySnapshot();
    const info = meta && typeof meta === 'object' ? meta : {};
    const questions = Array.isArray(safeSnapshot.questions) ? safeSnapshot.questions : [];
    const answerLookup = buildAnswerLookup(safeSnapshot, info);
    const lines = [];
    const title = safeSnapshot.title || 'Đề thi exam-school';
    lines.push(`# ${title}`);
    lines.push('');
    const testId = info.testId !== undefined && info.testId !== null ? info.testId : safeSnapshot.testId;
    if (testId) lines.push(`- **Test ID:** ${testId}`);
    lines.push(`- **Tổng số câu:** ${questions.length}`);
    if (safeSnapshot.counts && typeof safeSnapshot.counts === 'object') {
      lines.push(`- **Trắc nghiệm / khác:** ${safeSnapshot.counts.multipleChoice || 0} / ${safeSnapshot.counts.other || 0}`);
    }
    lines.push('');

    for (const q of questions) {
      const number = q.number || 0;
      lines.push(`## Câu ${number}`);
      lines.push('');
      if (q.content) {
        lines.push(String(q.content));
        lines.push('');
      }
      const options = Array.isArray(q.options) ? q.options : [];
      for (const opt of options) {
        const label = opt.label || String.fromCharCode(65 + (opt.index || 0));
        lines.push(`${label}. ${opt.content == null ? '' : opt.content}`);
      }
      if (options.length > 0) lines.push('');
      const answerLetter = answerLookup.get(String(q.stepId));
      if (answerLetter) {
        lines.push(`**Đáp án:** ${answerLetter}`);
        lines.push('');
      }
    }
    return lines.join('\n').trimEnd() + '\n';
  }

  function readUserInfo(localStorageImpl) {
    const storage = localStorageImpl !== undefined && localStorageImpl !== null
      ? localStorageImpl
      : (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!storage || typeof storage.getItem !== 'function') return null;
    let raw = null;
    try {
      raw = storage.getItem('userInfo');
    } catch (_err) {
      return null;
    }
    if (!raw || typeof raw !== 'string') return null;
    let info = null;
    try {
      info = JSON.parse(raw);
    } catch (_err) {
      return null;
    }
    if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
    return {
      userId: info.userId !== undefined && info.userId !== null ? info.userId : null,
      userName: info.userName !== undefined && info.userName !== null ? info.userName : null
    };
  }

  function isWrapper(value) {
    return !!value && typeof value === 'object'
      && Object.prototype.hasOwnProperty.call(value, '_v')
      && Object.prototype.hasOwnProperty.call(value, '_ts');
  }

  function readIdbEntry(indexedDBImpl, storeName, key, timeoutMs) {
    const impl = indexedDBImpl !== undefined && indexedDBImpl !== null
      ? indexedDBImpl
      : (typeof indexedDB !== 'undefined' ? indexedDB : null);
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 3000;
    return new Promise((resolve, reject) => {
      let settled = false;
      let db = null;
      let timer = null;
      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (db && typeof db.close === 'function') {
          try { db.close(); } catch (_e) { /* ignore */ }
        }
        if (err) reject(err);
        else resolve(result);
      };
      timer = setTimeout(() => finish(new Error('IndexedDB timeout')), timeout);
      if (typeof timer === 'object' && timer && typeof timer.unref === 'function') timer.unref();
      if (!impl || typeof impl.open !== 'function') {
        finish(null, { value: null, ts: null });
        return;
      }
      let request;
      try {
        request = impl.open(IDB.dbName);
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (!request) {
        finish(null, { value: null, ts: null });
        return;
      }
      request.onupgradeneeded = () => {
        try {
          if (request.transaction && typeof request.transaction.abort === 'function') request.transaction.abort();
        } catch (_e) { /* ignore */ }
        try {
          if (request.result && typeof request.result.close === 'function') request.result.close();
        } catch (_e) { /* ignore */ }
        finish(new Error('DB chưa tồn tại'));
      };
      request.onerror = () => {
        finish(request.error instanceof Error ? request.error : new Error('Không mở được IndexedDB'));
      };
      request.onblocked = () => {
        finish(new Error('IndexedDB bị chặn'));
      };
      request.onsuccess = () => {
        db = request.result;
        if (!db) {
          finish(null, { value: null, ts: null });
          return;
        }
        try {
          const names = db.objectStoreNames;
          const hasStore = names && typeof names.contains === 'function'
            ? names.contains(storeName)
            : (names && typeof names.length === 'number' ? Array.prototype.indexOf.call(names, storeName) >= 0 : false);
          if (!hasStore) {
            finish(null, { value: null, ts: null });
            return;
          }
          const tx = db.transaction(storeName, 'readonly');
          const store = tx.objectStore(storeName);
          const getRequest = store.get(key);
          getRequest.onsuccess = () => {
            const raw = getRequest.result === undefined ? null : getRequest.result;
            if (raw === null) {
              finish(null, { value: null, ts: null });
              return;
            }
            if (isWrapper(raw)) {
              finish(null, { value: raw._v, ts: raw._ts });
            } else {
              finish(null, { value: raw, ts: null });
            }
          };
          getRequest.onerror = () => {
            finish(getRequest.error instanceof Error ? getRequest.error : new Error('Đọc IndexedDB lỗi'));
          };
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      };
    });
  }

  async function readIdbValue(indexedDBImpl, storeName, key) {
    try {
      const entry = await readIdbEntry(indexedDBImpl, storeName, key);
      return entry.value === undefined ? null : entry.value;
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  async function readSnapshotFromIdb(testId, opts) {
    try {
      const options = opts && typeof opts === 'object' ? opts : {};
      if (testId === undefined || testId === null || testId === '') return null;
      const impl = options.indexedDB !== undefined && options.indexedDB !== null
        ? options.indexedDB
        : (typeof indexedDB !== 'undefined' ? indexedDB : null);
      if (!impl) return null;
      let userId = options.userId;
      if (userId === undefined || userId === null || userId === '') {
        const userInfo = readUserInfo(options.localStorage);
        userId = userInfo ? userInfo.userId : null;
      }
      if (userId === undefined || userId === null || userId === '') return null;
      const key = `JSON_testDetail_${userId}_${testId}`;
      const urlKey = `UrlDoing_testDetail_${userId}_${testId}`;
      const [jsonResult, urlResult] = await Promise.allSettled([
        readIdbEntry(impl, IDB.storeExam, key),
        readIdbEntry(impl, IDB.storeExam, urlKey)
      ]);
      if (jsonResult.status !== 'fulfilled' || !jsonResult.value || jsonResult.value.value === null) return null;
      let parsed = jsonResult.value.value;
      if (typeof parsed === 'string') {
        try {
          parsed = JSON.parse(parsed);
        } catch (_err) {
          return null;
        }
      }
      if (!parsed || typeof parsed !== 'object') return null;
      const snapshot = normalizeTestDetail(parsed);
      if (!snapshot.questions || snapshot.questions.length === 0) return null;
      if (!snapshot.testId) snapshot.testId = String(testId);
      const urlValue = urlResult.status === 'fulfilled' && urlResult.value ? urlResult.value.value : null;
      return {
        snapshot,
        meta: {
          key,
          urlDoing: typeof urlValue === 'string' ? urlValue : (urlValue === undefined ? null : urlValue),
          ts: jsonResult.value.ts
        }
      };
    } catch (_err) {
      return null;
    }
  }

  function textOfElement(el, preferHtml) {
    if (!el) return '';
    if (preferHtml && typeof el.innerHTML === 'string' && el.innerHTML.trim()) return el.innerHTML;
    if (typeof el.textContent === 'string' && el.textContent.trim()) return el.textContent.trim();
    if (typeof el.innerHTML === 'string' && el.innerHTML.trim()) return el.innerHTML;
    return '';
  }

  function getAttr(el, name) {
    if (!el) return null;
    try {
      if (typeof el.getAttribute === 'function') {
        const val = el.getAttribute(name);
        if (val !== null && val !== undefined && val !== '') return val;
      }
    } catch (_e) { /* ignore */ }
    if (el.attributes && typeof el.attributes === 'object') {
      const attr = el.attributes[name];
      if (typeof attr === 'string') return attr;
      if (attr && typeof attr.value === 'string') return attr.value;
    }
    return null;
  }

  function extractSnapshotFromDom(doc) {
    const documentImpl = doc !== undefined && doc !== null
      ? doc
      : (typeof document !== 'undefined' ? document : null);
    const snapshot = emptySnapshot();
    if (!documentImpl || typeof documentImpl.querySelectorAll !== 'function') return snapshot;
    let blocks;
    try {
      blocks = Array.from(documentImpl.querySelectorAll('[id^="step-"]'));
    } catch (_err) {
      return snapshot;
    }
    for (const block of blocks) {
      const blockId = block && (block.id || getAttr(block, 'id'));
      if (typeof blockId !== 'string' || !blockId.startsWith('step-')) continue;
      const stepId = blockId.slice('step-'.length);
      if (!stepId) continue;
      let radios = [];
      try {
        if (typeof block.querySelectorAll === 'function') {
          radios = Array.from(block.querySelectorAll('input[type="radio"], input[type=radio]'));
        }
      } catch (_err) {
        radios = [];
      }
      if (radios.length === 0) continue;

      let contentEl = null;
      try {
        if (typeof block.querySelector === 'function') {
          contentEl = block.querySelector('.question-content, .content-question, .question-title, app-question-content, .textarea-content, .step-content');
        }
      } catch (_err) {
        contentEl = null;
      }
      let content = textOfElement(contentEl, true);
      if (!content) {
        const blockText = typeof block.textContent === 'string' ? block.textContent.trim() : '';
        content = blockText;
      }

      const options = radios.map((radio, index) => {
        let labelEl = null;
        try {
          if (radio && typeof radio.closest === 'function') labelEl = radio.closest('label');
        } catch (_err) {
          labelEl = null;
        }
        if (!labelEl && radio && radio.parentElement && radio.parentElement.tagName
          && String(radio.parentElement.tagName).toLowerCase() === 'label') {
          labelEl = radio.parentElement;
        }
        if (!labelEl && radio && radio.label) labelEl = radio.label;
        let labelContent = textOfElement(labelEl, false);
        if (!labelContent && labelEl) labelContent = textOfElement(labelEl, true);
        if (!labelContent && radio) {
          labelContent = textOfElement(radio, false);
        }
        let idOption = null;
        if (radio) {
          const dataOptionId = radio.dataset && radio.dataset.optionId !== undefined ? radio.dataset.optionId : null;
          const attrDataId = getAttr(radio, 'data-id-option');
          const value = typeof radio.value === 'string' ? radio.value : getAttr(radio, 'value');
          if (dataOptionId !== null && dataOptionId !== undefined && dataOptionId !== '') idOption = dataOptionId;
          else if (attrDataId) idOption = attrDataId;
          else if (value !== null && value !== undefined && value !== '' && value !== 'on') idOption = value;
        }
        return {
          index,
          label: String.fromCharCode(65 + index),
          idOption,
          content: labelContent
        };
      });
      snapshot.questions.push({
        stepId,
        stepIndex: snapshot.questions.length,
        number: snapshot.questions.length + 1,
        numberQuestion: null,
        typeAnswer: 0,
        content,
        sectionId: null,
        titleSection: '',
        options
      });
    }
    snapshot.counts = countQuestions(snapshot.questions);
    return snapshot;
  }

  const api = {
    name: 'examSchool',
    THI_HOST,
    EXAM_API_BASE,
    IDB,
    MESSAGES,
    STORAGE_KEYS,
    TIMING,
    CHEAT_LOG_KEY,
    RECORDING_PREFIX,
    buildDebugCleanupKeys,
    parseRoute,
    matches,
    normalizeTestDetail,
    parseTestDetail,
    parseAnswerKey,
    computeExamTiming,
    parseSavedAnswers,
    evaluateStartGuard,
    buildSubmitPayload,
    isSubmitSuccessStatus,
    SUBMIT_SUCCESS_STATUSES,
    SUBMIT_FLOW,
    unwrapTestInfo,
    submissionAnswerCount,
    isSubmittedInfo,
    summarizeSubmission,
    formatSubmissionSummary,
    runSubmitFlow,
    formatSnapshotJson,
    formatSnapshotMarkdown,
    readUserInfo,
    readIdbValue,
    readSnapshotFromIdb,
    extractSnapshotFromDom
  };

  return api;
});
