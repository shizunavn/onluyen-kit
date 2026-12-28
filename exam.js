/**
 * exam.js — extension page logic cho form thi https://thi.onluyen.vn/exam-school/*
 * Zero-build: dùng global OnluyenKit.adapters.examSchool + chrome.tabs/chrome.storage.
 * Không tự bấm "Bắt đầu" / không tự gọi API: mọi lệnh (kể cả START) chỉ chạy sau khi
 * người dùng bấm nút + xác nhận confirm; không log token/email/key.
 */
(function () {
  'use strict';

  const ES = globalThis.OnluyenKit && globalThis.OnluyenKit.adapters && globalThis.OnluyenKit.adapters.examSchool;
  const $ = id => document.getElementById(id);

  if (!ES) {
    const connText = $('connText');
    if (connText) connText.textContent = 'Thiếu adapters/exam-school.js — không khởi động được form thi.';
    return;
  }

  const M = ES.MESSAGES;
  const SK = ES.STORAGE_KEYS;

  const GATE_REASONS = {
    no_start: 'Chưa bắt đầu',
    invalid_time: 'Thiếu dữ liệu thời gian',
    too_early_3min: 'Chưa qua 3 phút',
    before_two_thirds: 'Chưa đủ 2/3 thời gian',
    expired: 'Đã hết giờ',
    ok: 'Có thể nộp'
  };

  const ROUTE_LABELS = {
    intro: 'trang giới thiệu',
    doing: 'đang làm bài',
    history: 'lịch sử',
    unknown: 'chưa rõ route'
  };

  const FILL_STATUS = {
    clicked: { label: 'Đã chọn', cls: 'ok' },
    already: { label: 'Đã chọn sẵn', cls: 'ok' },
    not_found: { label: 'Không tìm thấy câu/ô trên trang', cls: 'bad' },
    no_option: { label: 'Không tìm thấy lựa chọn', cls: 'bad' },
    verify_failed: { label: 'Chưa giữ được lựa chọn sau khi kiểm tra lại', cls: 'bad' },
    error: { label: 'Lỗi', cls: 'bad' }
  };

  const TIMEOUTS = { state: 5000, snapshot: 8000, start: 30000, fill: 180000, submit: 120000, cleanup: 20000 };
  const POLL_MS = 1500;
  const FRESH_STATE_MS = 10000;
  const FETCH_RETRY_MS = 5000;

  const state = {
    tabId: null,
    tabTitle: '',
    tabUrl: '',
    multipleDoing: false,
    doingCount: 0,
    route: null,
    debugMonitor: null,
    blockers: { regulationModal: false, confirmModal: false },
    remote: null,
    remoteHasSnapshot: false,
    remoteQuestionCount: 0,
    remoteSavedCount: 0,
    remoteSnapshotSource: null,
    remoteTotalDomQuestions: 0,
    remoteTestInfo: null,
    lastStateOkAt: 0,
    timing: null,
    timingAt: 0,

    testId: null,
    snapshot: null,
    snapshotSource: null,
    snapshotOrigin: null,
    snapshotSavedAt: null,
    snapshotMeta: null,
    renderedSnapshotRef: null,
    questionNodes: [],

    answersByStepId: {},
    keyText: '',
    keyErrors: [],
    keyWarnings: [],
    savingAnswersTimer: null,

    pollBusy: false,
    fetchingSnapshot: false,
    lastFetchAttemptAt: 0,
    lastFetchError: null,
    filling: false,
    submitting: false,
    starting: false,
    cleaning: false,
    downloading: false
  };

  // ------------------------------------------------------------------
  // Helpers hiển thị (mọi dữ liệu từ trang đều đi qua textContent)
  // ------------------------------------------------------------------
  function fmtDuration(totalSeconds) {
    const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function fmtClock(epochSec) {
    const value = Number(epochSec);
    if (!Number.isFinite(value) || value <= 0) return '—';
    try {
      return new Date(value * 1000).toLocaleTimeString('vi-VN', { hour12: false });
    } catch (_error) {
      return '—';
    }
  }

  function fmtDateTime(value) {
    if (!value) return '—';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    try {
      return date.toLocaleString('vi-VN');
    } catch (_error) {
      return '—';
    }
  }

  function htmlToText(raw) {
    const text = raw == null ? '' : String(raw);
    if (!text) return '';
    if (!/[<&]/.test(text)) return text.trim();
    try {
      const doc = new DOMParser().parseFromString(text, 'text/html');
      doc.querySelectorAll('script, style').forEach(node => node.remove());
      doc.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
      doc.querySelectorAll('p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote').forEach(block => block.append('\n'));
      doc.querySelectorAll('img').forEach(img => {
        const alt = img.getAttribute('alt');
        img.replaceWith(document.createTextNode(alt ? `[${alt}]` : '[hình ảnh]'));
      });
      return String(doc.body ? doc.body.textContent : '')
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    } catch (_error) {
      return text.trim();
    }
  }

  function renderLines(el, lines) {
    if (!el) return;
    const frag = document.createDocumentFragment();
    for (const line of lines) {
      if (!line) continue;
      const row = document.createElement('div');
      const isObj = typeof line === 'object';
      row.className = `line${isObj && line.mono ? ' mono' : ''}`;
      row.textContent = isObj ? String(line.text ?? '') : String(line);
      frag.appendChild(row);
    }
    el.replaceChildren(frag);
  }

  function setHint(el, text, cls) {
    if (!el) return;
    el.className = `hint${cls ? ` ${cls}` : ''}`;
    el.textContent = text || '';
  }

  function setConnection(cls, text) {
    const dot = $('connDot');
    if (dot) dot.className = `dot${cls ? ` ${cls}` : ''}`;
    const label = $('connText');
    if (label) label.textContent = text || '';
  }

  // ------------------------------------------------------------------
  // Gửi message tới tab thi (có timeout + lỗi thân thiện)
  // ------------------------------------------------------------------
  function friendlyTabError(error) {
    const msg = String((error && error.message) || error || '');
    if (/Receiving end does not exist|Could not establish connection|message port closed/i.test(msg)) {
      return 'Chưa kết nối được trang thi. Hãy tải lại tab thi (F5) rồi thử lại.';
    }
    if (/No tab with id|Invalid tab ID/i.test(msg)) {
      return 'Tab thi đã đóng. Hãy mở lại trang thi trong tab khác.';
    }
    return msg || 'Không gửi được yêu cầu tới trang thi.';
  }

  function sendToTab(tabId, payload, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`Trang thi không phản hồi trong ${Math.round(timeoutMs / 1000)}s (${payload.action}). Hãy tải lại tab thi (F5).`));
      }, timeoutMs);
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      try {
        const pending = chrome.tabs.sendMessage(tabId, payload);
        if (pending && typeof pending.then === 'function') {
          pending.then(value => settle(resolve, value), error => settle(reject, new Error(friendlyTabError(error))));
        } else {
          settle(resolve, pending);
        }
      } catch (error) {
        settle(reject, new Error(friendlyTabError(error)));
      }
    });
  }

  function runtimeSend(message) {
    try {
      const pending = chrome.runtime.sendMessage(message);
      return pending && typeof pending.then === 'function' ? pending : Promise.resolve(pending);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  async function findTargetTab() {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ url: 'https://thi.onluyen.vn/*' });
    } catch (_error) {
      tabs = [];
    }
    const list = (Array.isArray(tabs) ? tabs : [])
      .filter(tab => tab && tab.id != null && /^https:\/\/thi\.onluyen\.vn\//.test(tab.url || ''))
      .map(tab => ({ tab, route: ES.parseRoute(tab.url) }));
    if (!list.length) return null;
    const rank = item => (item.route.kind === 'doing' ? 0 : (item.route.kind === 'intro' ? 1 : 2));
    list.sort((a, b) => {
      const diffRank = rank(a) - rank(b);
      if (diffRank !== 0) return diffRank;
      const diffActive = Number(Boolean(b.tab.active)) - Number(Boolean(a.tab.active));
      if (diffActive !== 0) return diffActive;
      return (b.tab.lastAccessed || 0) - (a.tab.lastAccessed || 0);
    });
    const best = list[0];
    const doingTests = new Set(list.filter(i => i.route.kind === 'doing' && i.route.testId).map(i => i.route.testId));
    return {
      tab: best.tab,
      route: best.route,
      multipleDoing: doingTests.size > 1,
      doingCount: doingTests.size
    };
  }

  function normalizeSnapshot(raw, testId) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const rawQuestions = Array.isArray(source.questions) ? source.questions : [];
    const questions = [];
    for (const rawQ of rawQuestions) {
      if (!rawQ || typeof rawQ !== 'object' || rawQ.stepId === undefined || rawQ.stepId === null || rawQ.stepId === '') continue;
      const index = questions.length;
      const qNumber = Number(rawQ.number);
      const options = Array.isArray(rawQ.options) ? rawQ.options.map((rawOpt, optIndex) => {
        const opt = rawOpt && typeof rawOpt === 'object' ? rawOpt : {};
        return {
          index: Number.isFinite(Number(opt.index)) ? Number(opt.index) : optIndex,
          label: opt.label || String.fromCharCode(65 + optIndex),
          idOption: opt.idOption !== undefined && opt.idOption !== null ? opt.idOption : null,
          content: opt.content == null ? '' : String(opt.content)
        };
      }) : [];
      const typeNumber = rawQ.typeAnswer === undefined || rawQ.typeAnswer === null || rawQ.typeAnswer === ''
        ? null
        : Number(rawQ.typeAnswer);
      questions.push({
        stepId: rawQ.stepId,
        stepIndex: Number.isFinite(Number(rawQ.stepIndex)) ? Number(rawQ.stepIndex) : index,
        number: Number.isFinite(qNumber) && qNumber > 0 ? Math.floor(qNumber) : index + 1,
        numberQuestion: rawQ.numberQuestion === undefined ? null : rawQ.numberQuestion,
        typeAnswer: Number.isFinite(typeNumber) ? typeNumber : null,
        content: rawQ.content == null ? '' : String(rawQ.content),
        sectionId: rawQ.sectionId === undefined ? null : rawQ.sectionId,
        titleSection: rawQ.titleSection || '',
        options
      });
    }
    const multipleChoice = questions.filter(q => q.typeAnswer === 0).length;
    return {
      testId: source.testId || testId || null,
      title: source.title || '',
      sections: Array.isArray(source.sections) ? source.sections : [],
      questions,
      counts: { total: questions.length, multipleChoice, other: questions.length - multipleChoice }
    };
  }

  // ------------------------------------------------------------------
  // Storage cục bộ (snapshot đề + đáp án theo testId)
  // ------------------------------------------------------------------
  function restoreAnswers(saved) {
    state.answersByStepId = {};
    if (!saved || typeof saved !== 'object') return;
    state.keyText = typeof saved.keyText === 'string' ? saved.keyText : '';
    const savedMap = saved.byStepId && typeof saved.byStepId === 'object' ? saved.byStepId : {};
    const questions = state.snapshot && Array.isArray(state.snapshot.questions) ? state.snapshot.questions : [];
    const filtered = {};
    for (const q of questions) {
      const rawVal = savedMap[q.stepId];
      if (rawVal === undefined || rawVal === null || rawVal === '') continue;
      const opt = (q.options || []).find(item => item.idOption !== null && item.idOption !== undefined && String(item.idOption) === String(rawVal));
      if (opt) filtered[q.stepId] = opt.idOption;
    }
    state.answersByStepId = filtered;
    const area = $('answerKeyInput');
    if (area) area.value = state.keyText;
  }

  async function loadCachedForTest(testId) {
    let snapSaved = null;
    let ansSaved = null;
    try {
      const snapKey = SK.snapshotKey(testId);
      const ansKey = SK.answersKey(testId);
      const data = await chrome.storage.local.get([snapKey, ansKey]);
      snapSaved = (data && data[snapKey]) || null;
      ansSaved = (data && data[ansKey]) || null;
    } catch (_error) {
      snapSaved = null;
      ansSaved = null;
    }
    if (snapSaved && snapSaved.snapshot) {
      const snap = normalizeSnapshot(snapSaved.snapshot, testId);
      if (snap.questions.length > 0) {
        state.snapshot = snap;
        state.snapshotSource = snapSaved.source || 'idb';
        state.snapshotOrigin = 'cache';
        state.snapshotSavedAt = snapSaved.savedAt || null;
        state.snapshotMeta = null;
      }
    }
    restoreAnswers(ansSaved);
  }

  async function loadLatestCachedSnapshot() {
    try {
      const all = await chrome.storage.local.get(null);
      if (!all || typeof all !== 'object') return;
      let bestEntry = null;
      for (const key of Object.keys(all)) {
        if (!key.startsWith('examSchool.snapshot.')) continue;
        const entry = all[key];
        if (!entry || typeof entry !== 'object' || !entry.snapshot) continue;
        const at = Date.parse(entry.savedAt || '') || 0;
        if (!bestEntry || at > bestEntry.at) bestEntry = { key, entry, at };
      }
      if (!bestEntry) return;
      const entry = bestEntry.entry;
      const testId = entry.testId || bestEntry.key.slice('examSchool.snapshot.'.length);
      if (!testId) return;
      const snap = normalizeSnapshot(entry.snapshot, testId);
      if (!snap.questions.length) return;
      state.testId = String(testId);
      state.snapshot = snap;
      state.snapshotSource = entry.source || 'idb';
      state.snapshotOrigin = 'cache';
      state.snapshotSavedAt = entry.savedAt || null;
      restoreAnswers(all[SK.answersKey(state.testId)] || null);
    } catch (_error) {
      // storage lỗi: bỏ qua, form vẫn chạy khi kết nối tab
    }
  }

  async function switchTest(testId) {
    state.testId = String(testId);
    state.snapshot = null;
    state.snapshotSource = null;
    state.snapshotOrigin = null;
    state.snapshotSavedAt = null;
    state.snapshotMeta = null;
    state.renderedSnapshotRef = null;
    state.questionNodes = [];
    state.answersByStepId = {};
    state.keyText = '';
    state.keyErrors = [];
    state.keyWarnings = [];
    state.keyMissing = [];
    state.lastFetchAttemptAt = 0;
    state.lastFetchError = null;
    const area = $('answerKeyInput');
    if (area) area.value = '';
    const feedback = $('snapshotFeedback');
    if (feedback) setHint(feedback, '', '');
    await loadCachedForTest(state.testId);
    renderAll();
  }

  function scheduleSaveAnswers() {
    if (!state.testId) return;
    if (state.savingAnswersTimer) clearTimeout(state.savingAnswersTimer);
    state.savingAnswersTimer = setTimeout(() => {
      state.savingAnswersTimer = null;
      saveAnswersNow();
    }, 400);
  }

  async function saveAnswersNow() {
    if (!state.testId) return;
    const area = $('answerKeyInput');
    const payload = {
      testId: state.testId,
      keyText: area ? area.value : state.keyText,
      byStepId: { ...state.answersByStepId },
      updatedAt: Date.now()
    };
    try {
      await chrome.storage.local.set({ [SK.answersKey(state.testId)]: payload });
    } catch (_error) {
      // không chặn UI nếu storage lỗi
    }
  }

  // ------------------------------------------------------------------
  // Lựa chọn đáp án
  // ------------------------------------------------------------------
  function findChosenOption(question) {
    const raw = state.answersByStepId[question.stepId];
    if (raw === undefined || raw === null || raw === '') return null;
    const wanted = String(raw);
    return (question.options || []).find(opt => opt.idOption !== null && opt.idOption !== undefined && String(opt.idOption) === wanted) || null;
  }

  function selectedEntries() {
    const out = [];
    const questions = state.snapshot && Array.isArray(state.snapshot.questions) ? state.snapshot.questions : [];
    for (const q of questions) {
      const opt = findChosenOption(q);
      if (!opt) continue;
      out.push({ stepId: q.stepId, idOption: opt.idOption, index: opt.index, letter: opt.label, number: q.number });
    }
    return out;
  }

  function missingNumbers() {
    const out = [];
    const questions = state.snapshot && Array.isArray(state.snapshot.questions) ? state.snapshot.questions : [];
    for (const q of questions) {
      if (!findChosenOption(q)) out.push(q.number);
    }
    return out;
  }

  function questionNumber(stepId) {
    const questions = state.snapshot && Array.isArray(state.snapshot.questions) ? state.snapshot.questions : [];
    const found = questions.find(q => String(q.stepId) === String(stepId));
    return found ? found.number : null;
  }

  function liveTiming(timing) {
    if (!timing || typeof timing !== 'object') return null;
    const drift = state.timingAt ? Math.max(0, Math.floor((Date.now() - state.timingAt) / 1000)) : 0;
    const baseNow = Number.isFinite(Number(timing.nowSec)) ? Number(timing.nowSec) : Math.floor(Date.now() / 1000);
    const nowSec = baseNow + drift;
    const live = { ...timing, nowSec };
    if (timing.startAt) live.elapsedSec = Math.max(0, nowSec - timing.startAt);
    if (timing.deadlineAt) live.remainingSec = Math.max(0, timing.deadlineAt - nowSec);
    if (timing.deadlineAt && timing.startAt && Number(timing.durationSec) > 0) {
      const threeMinEnd = timing.startAt + ES.TIMING.earlySubmitBlockSeconds;
      if (nowSec >= timing.deadlineAt) {
        live.gateReason = 'expired';
        live.canSubmitNow = false;
      } else if (nowSec <= threeMinEnd) {
        live.gateReason = 'too_early_3min';
        live.canSubmitNow = false;
      } else if (timing.canSubmitAnytime !== true && nowSec < timing.earliestSubmitAt) {
        live.gateReason = 'before_two_thirds';
        live.canSubmitNow = false;
      } else {
        live.gateReason = 'ok';
        live.canSubmitNow = true;
      }
    }
    return live;
  }

  function applyKey() {
    const area = $('answerKeyInput');
    if (!area) return;
    const text = area.value.trim();
    state.keyText = area.value;
    state.keyErrors = [];
    state.keyWarnings = [];
    state.keyMissing = [];
    const snap = state.snapshot;
    if (!snap || !snap.questions.length) {
      state.keyErrors = ['Chưa có đề để áp key. Hãy tải đề từ tab thi trước.'];
      renderKeyFeedback();
      updateControls();
      return;
    }
    if (!text) {
      state.keyErrors = ['Chưa nhập key đáp án.'];
      renderKeyFeedback();
      updateControls();
      return;
    }
    const parsed = ES.parseAnswerKey(text, snap.questions);
    state.keyErrors = Array.isArray(parsed.errors) ? parsed.errors : [];
    state.keyWarnings = Array.isArray(parsed.warnings) ? parsed.warnings : [];
    if (Array.isArray(parsed.answers) && parsed.answers.length > 0) {
      const next = {};
      for (const ans of parsed.answers) next[ans.stepId] = ans.idOption;
      state.answersByStepId = next;
    }
    renderAll();
    scheduleSaveAnswers();
  }

  function clearAnswers() {
    state.answersByStepId = {};
    state.keyErrors = [];
    state.keyWarnings = [];
    state.keyMissing = [];
    renderAll();
    saveAnswersNow();
  }

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  function renderTabInfo() {
    const routeKind = state.route && state.route.kind ? state.route.kind : 'unknown';
    const routePill = $('routePill');
    if (routePill) {
      routePill.textContent = ROUTE_LABELS[routeKind] || routeKind;
      routePill.className = `pill${routeKind === 'doing' ? ' green' : (routeKind === 'unknown' ? '' : '')}`;
    }

    const lines = [];
    if (!state.tabId) {
      lines.push('Không tìm thấy tab thi.onluyen.vn nào đang mở.');
      lines.push('Hãy mở trang thi trong một tab khác; form tự dò lại mỗi 1,5 giây hoặc bấm "Tìm lại tab".');
    } else if (!state.lastStateOkAt) {
      lines.push(`Tab: ${state.tabTitle || '(không có tiêu đề)'}`);
      lines.push('Chưa đọc được nội dung trang thi (content script chưa sẵn sàng?). Hãy tải lại tab thi (F5) rồi thử lại.');
    } else {
      lines.push(`Tab: ${state.tabTitle || '(không có tiêu đề)'}`);
      lines.push(`Đường dẫn: ${(state.route && state.route.pathname) || '—'}`);
      const testId = (state.route && state.route.testId) || state.testId || '—';
      lines.push({ text: `Test ID: ${testId}`, mono: true });
      if (state.multipleDoing) lines.push(`⚠️ Có ${state.doingCount} tab đang làm bài khác testId — đang dùng tab đang active / mới nhất.`);
      lines.push(state.debugMonitor === true
        ? 'debug_monitor: đã bật (chỉ chặn cảnh báo/logCheat phía client; logAction/tracking/ghi hình vẫn có thể chạy khi isMonitor=true)'
        : 'debug_monitor: chưa bật');
    }
    renderLines($('tabInfo'), lines);

    const debugWarning = $('debugWarning');
    if (debugWarning) {
      if (state.tabId && state.lastStateOkAt && state.debugMonitor !== true) {
        const doing = routeKind === 'doing';
        debugWarning.hidden = false;
        debugWarning.textContent = doing
          ? 'debug_monitor chưa bật — anti-cheat có thể đã chạy từ lúc tải trang. KHÔNG tải lại giữa giờ; lần sau hãy tải lại trang giới thiệu (F5) trước khi bấm Bắt đầu.'
          : 'debug_monitor chưa bật — cần bật + tải lại trang giới thiệu (F5) TRƯỚC khi bấm Bắt đầu.';
      } else {
        debugWarning.hidden = true;
        debugWarning.textContent = '';
      }
    }

    const blockerInfo = $('blockerInfo');
    if (blockerInfo) {
      const parts = [];
      if (state.tabId && state.blockers.regulationModal) {
        parts.push('Đang hiện modal quy chế — bấm xác nhận trên trang thi để thấy đề.');
      }
      if (state.tabId && state.blockers.confirmModal) {
        parts.push('Đang hiện modal xác nhận nộp.');
      }
      if (parts.length) {
        blockerInfo.hidden = false;
        blockerInfo.className = 'notice';
        blockerInfo.textContent = parts.join(' ');
      } else {
        blockerInfo.hidden = true;
        blockerInfo.textContent = '';
      }
    }

    const routeInfo = $('routeInfo');
    if (routeInfo) {
      let text = '';
      if (state.tabId && routeKind === 'intro') {
        text = 'Trang giới thiệu: nút "Bắt đầu bài thi" gọi API /test/start/<testId> sau khi kiểm tra test/info (isAccess, status, startTime/endTime) rồi chuyển tab sang /exam-school/doing/<testId>. Đảm bảo đã tải lại trang này (F5) sau khi cài tool để thi-guard + debug_monitor có hiệu lực.';
      } else if (state.tabId && routeKind === 'history') {
        text = 'Trang lịch sử bài thi — không có đề đang làm.';
      } else if (state.tabId && routeKind === 'unknown') {
        text = 'Đường dẫn không khớp /exam-school/<testId> hay /exam-school/doing/<testId>.';
      }
      routeInfo.hidden = !text;
      routeInfo.textContent = text;
    }
  }

  function renderStateInfo() {
    const snap = state.snapshot;
    const snapCount = snap && snap.questions ? snap.questions.length : 0;

    const snapshotPill = $('snapshotPill');
    if (snapshotPill) {
      snapshotPill.textContent = `${snapCount} câu`;
      snapshotPill.className = `pill${snapCount > 0 ? ' green' : ''}`;
    }

    const lines = [];
    if (!state.tabId) {
      lines.push('Đề trên trang: — (chưa kết nối tab thi)');
    } else if (state.lastStateOkAt) {
      if (state.remoteHasSnapshot) {
        lines.push(`Đề trên trang: có — ${state.remoteQuestionCount} câu (nguồn ${state.remoteSnapshotSource || '—'})`);
      } else {
        lines.push('Đề trên trang: chưa có (bài chưa bắt đầu hoặc đang tải)');
      }
    } else {
      lines.push('Đề trên trang: chưa đọc được trạng thái mới nhất');
    }
    if (snap && snapCount) {
      const originLabel = state.snapshotOrigin === 'cache' ? 'lưu cục bộ' : 'từ tab thi';
      lines.push(`Đề trong form: ${snapCount} câu · nguồn ${state.snapshotSource || '—'} (${originLabel})`);
      if (state.snapshotSavedAt) lines.push(`Lưu lúc: ${fmtDateTime(state.snapshotSavedAt)}`);
      if (snap.title) lines.push(`Tiêu đề: ${snap.title}`);
    } else {
      lines.push('Đề trong form: chưa có');
    }
    if (state.lastFetchError && state.remoteHasSnapshot) {
      lines.push(`Lỗi tải đề gần nhất: ${state.lastFetchError}`);
    }
    renderLines($('snapshotSummary'), lines);

    const savedLine = $('savedLine');
    if (savedLine) {
      let text = '';
      let cls = '';
      if (state.tabId) {
        const qCount = state.remoteQuestionCount || state.remoteTotalDomQuestions || 0;
        text = `Đã lưu trên trang: ${state.remoteSavedCount}/${qCount} câu`;
        if (state.remoteTotalDomQuestions && state.remoteQuestionCount && state.remoteTotalDomQuestions !== state.remoteQuestionCount) {
          text += ` (DOM thấy ${state.remoteTotalDomQuestions} câu)`;
        }
        if (!state.remoteHasSnapshot) {
          text += ' — trang chưa có đề (bài chưa bắt đầu hoặc đang tải)';
          cls = 'warn';
        } else if (qCount > 0 && state.remoteSavedCount >= qCount) {
          cls = 'ok';
        } else if (qCount > 0) {
          cls = 'warn';
        }
      } else {
        text = state.snapshot ? 'Chưa kết nối tab — đang xem đề đã lưu cục bộ (chỉ xem/lưu file/chọn đáp án).' : 'Chưa kết nối tab thi.';
        cls = state.snapshot ? 'warn' : '';
      }
      setHint(savedLine, text, cls);
    }
  }

  function renderTiming() {
    const box = $('timingBox');
    const gateLine = $('gateLine');
    const pill = $('timingPill');
    const progress = $('timeProgress');
    const timing = liveTiming(state.timing);

    if (!timing) {
      renderLines(box, ['Chưa có timing (chưa vào trang doing).']);
      if (pill) {
        pill.textContent = 'chưa có timing';
        pill.className = 'pill';
      }
      if (gateLine) {
        const routeKind = state.route && state.route.kind;
        setHint(
          gateLine,
          routeKind && routeKind !== 'doing'
            ? 'Chưa vào trang làm bài nên chưa có mốc thời gian.'
            : 'Chưa có thông tin thời gian từ trang thi (trang chưa tải xong hoặc chưa kết nối).',
          ''
        );
      }
      if (progress) {
        progress.hidden = true;
        progress.value = 0;
      }
      return;
    }

    const remaining = fmtDuration(timing.remainingSec);
    const elapsed = fmtDuration(timing.elapsedSec);
    const durationText = timing.durationMin ? `${timing.durationMin} phút` : '—';
    const lines = [
      `Đã làm: ${elapsed} / ${durationText} · Còn lại: ${remaining}`,
      `Hạn nộp (deadline): ${fmtClock(timing.deadlineAt)}`,
      `Bây giờ (theo server): ${fmtClock(timing.nowSec)}`
    ];
    if (timing.earliestSubmitAt) {
      const diff = timing.earliestSubmitAt - timing.nowSec;
      lines.splice(1, 0, `Mốc mở nộp (2/3): ${fmtClock(timing.earliestSubmitAt)}${diff > 0 ? ` (còn ${fmtDuration(diff)} nữa)` : ' (đã qua)'}`);
    }
    if (timing.canSubmitAnytime === true) lines.push('Bài cho phép nộp bất kỳ lúc nào sau mốc 3 phút.');
    renderLines(box, lines);

    if (pill) {
      pill.textContent = timing.canSubmitNow ? `có thể nộp · còn ${remaining}` : `còn ${remaining}`;
      pill.className = `pill${timing.canSubmitNow ? ' green' : (timing.gateReason === 'expired' ? 'red' : 'amber')}`;
    }
    if (gateLine) {
      const reason = GATE_REASONS[timing.gateReason] || timing.gateReason || '—';
      if (timing.canSubmitNow === true) {
        setHint(gateLine, `🟢 Trạng thái nộp: ${reason} — đã đủ 2/3 thời gian, có thể bấm "Nộp bài".`, 'ok');
      } else if (timing.gateReason === 'expired') {
        setHint(gateLine, `🔒 Trạng thái nộp: ${reason} — trang thi sẽ tự nộp khi hết giờ.`, 'bad');
      } else {
        setHint(gateLine, `🔒 Trạng thái nộp: ${reason} — chưa thể nộp.`, 'warn');
      }
    }
    if (progress) {
      const durationSec = Number(timing.durationSec) || 0;
      if (durationSec > 0 && timing.startAt) {
        const pct = Math.min(100, Math.max(0, ((timing.nowSec - timing.startAt) / durationSec) * 100));
        progress.hidden = false;
        progress.value = pct;
      } else {
        progress.hidden = true;
        progress.value = 0;
      }
    }
  }

  function renderQuestions() {
    const list = $('questionsList');
    const empty = $('emptyQuestions');
    const snap = state.snapshot;
    if (!snap || !snap.questions.length) {
      state.renderedSnapshotRef = null;
      state.questionNodes = [];
      if (list) list.replaceChildren();
      if (empty) {
        empty.hidden = false;
        empty.textContent = state.testId
          ? `Chưa có đề cho bài thi ${state.testId} (bài chưa bắt đầu hoặc trang đang tải đề).`
          : 'Chưa có đề. Hãy mở trang thi đang làm bài (doing) để tải đề hoặc xem lại đề đã lưu cục bộ.';
      }
      return;
    }
    if (empty) empty.hidden = true;
    if (state.renderedSnapshotRef === snap && list && list.childElementCount) return;

    state.renderedSnapshotRef = snap;
    state.questionNodes = [];
    const frag = document.createDocumentFragment();

    for (const q of snap.questions) {
      const card = document.createElement('article');
      card.className = 'q-card';

      const head = document.createElement('div');
      head.className = 'q-head';
      const num = document.createElement('span');
      num.className = 'q-number';
      num.textContent = `Câu ${q.number}`;
      head.appendChild(num);
      if (q.typeAnswer !== 0) {
        const badge = document.createElement('span');
        badge.className = 'pill amber';
        badge.textContent = q.typeAnswer === null || q.typeAnswer === undefined ? 'Không rõ loại' : `Loại ${q.typeAnswer}`;
        head.appendChild(badge);
      }
      const status = document.createElement('span');
      status.className = 'q-status';
      status.textContent = 'Chưa chọn';
      head.appendChild(status);
      card.appendChild(head);

      if (q.titleSection) {
        const sec = document.createElement('div');
        sec.className = 'q-section';
        sec.textContent = q.titleSection;
        card.appendChild(sec);
      }

      const content = document.createElement('div');
      content.className = 'q-content';
      const pretty = htmlToText(q.content);
      content.textContent = pretty || '(Không có nội dung)';
      card.appendChild(content);

      const optionsWrap = document.createElement('div');
      optionsWrap.className = 'options';
      const radios = new Map();
      const optEntries = [];

      if (!q.options || !q.options.length) {
        const none = document.createElement('div');
        none.className = 'no-options';
        none.textContent = 'Câu này không có lựa chọn trắc nghiệm (không điền tự động được).';
        optionsWrap.appendChild(none);
      } else {
        q.options.forEach((opt, idx) => {
          const labelText = opt.label || String.fromCharCode(65 + idx);
          const hasId = opt.idOption !== null && opt.idOption !== undefined;
          const label = document.createElement('label');
          label.className = `opt${hasId ? '' : ' disabled'}`;

          const input = document.createElement('input');
          input.type = 'radio';
          input.name = `q-${q.stepId}`;
          input.value = hasId ? String(opt.idOption) : `__idx_${idx}`;
          input.disabled = !hasId;
          input.addEventListener('change', () => {
            if (input.checked && hasId) handleSelectAnswer(q.stepId, opt.idOption);
          });

          const letter = document.createElement('span');
          letter.className = 'opt-letter';
          letter.textContent = `${labelText}.`;
          const text = document.createElement('span');
          text.className = 'opt-text';
          text.textContent = htmlToText(opt.content) || '(trống)';

          label.append(input, letter, text);
          optionsWrap.appendChild(label);
          optEntries.push({ opt, input, label, radio: input });
          if (hasId) radios.set(String(opt.idOption), { input, label, opt });
        });
      }

      card.appendChild(optionsWrap);
      frag.appendChild(card);
      state.questionNodes.push({ question: q, card, statusEl: status, radios, optEntries });
    }
    if (list) list.replaceChildren(frag);
  }

  function syncSelectionUi() {
    let selected = 0;
    for (const node of state.questionNodes) {
      const chosen = findChosenOption(node.question);
      if (chosen) selected++;
      node.card.classList.toggle('answered', Boolean(chosen));
      node.statusEl.textContent = chosen ? `Đã chọn ${chosen.label}` : 'Chưa chọn';
      node.statusEl.className = `q-status${chosen ? ' ok' : ''}`;
      for (const entry of node.optEntries) {
        const isChosen = Boolean(chosen && entry.opt === chosen);
        entry.input.checked = isChosen;
        entry.label.classList.toggle('selected', isChosen);
      }
    }
    const total = state.snapshot && state.snapshot.questions ? state.snapshot.questions.length : 0;
    const selectedPill = $('selectedCountPill');
    if (selectedPill) {
      selectedPill.textContent = `Đã chọn ${selected}/${total}`;
      selectedPill.className = `pill${selected > 0 && selected === total ? ' green' : (selected > 0 ? 'amber' : '')}`;
    }
    const questionPill = $('questionCountPill');
    if (questionPill) questionPill.textContent = `${total} câu`;
  }

  function renderKeyFeedback() {
    const el = $('keyFeedback');
    if (!el) return;
    const items = [];
    if (state.keyErrors.length) {
      items.push({ text: `Có ${state.keyErrors.length} lỗi trong key — cần sửa trước khi điền:`, cls: 'bad' });
      for (const err of state.keyErrors) items.push({ text: `❌ ${err}`, cls: 'bad' });
    }
    for (const warning of state.keyWarnings) items.push({ text: `⚠️ ${warning}`, cls: 'warn' });
    const snap = state.snapshot;
    if (snap && snap.questions.length) {
      const missing = missingNumbers();
      if (missing.length) {
        items.push({ text: `Còn thiếu ${missing.length} câu chưa chọn: ${missing.map(n => `Câu ${n}`).join(', ')}`, cls: 'warn' });
      } else {
        items.push({ text: `✅ Đã chọn đủ ${snap.questions.length}/${snap.questions.length} câu.`, cls: 'ok' });
      }
    } else {
      items.push({ text: 'Chưa có đề để đối chiếu key.', cls: '' });
    }
    const frag = document.createDocumentFragment();
    for (const item of items) {
      const div = document.createElement('div');
      div.className = `result-line${item.cls ? ` ${item.cls}` : ''}`;
      div.textContent = item.text;
      frag.appendChild(div);
    }
    el.replaceChildren(frag);
  }

  function showActionResult(title, lines, type) {
    const el = $('actionResult');
    if (!el) return;
    el.hidden = false;
    const frag = document.createDocumentFragment();
    const head = document.createElement('div');
    head.className = `result-line${type ? ` ${type}` : ''}`;
    head.textContent = title;
    frag.appendChild(head);
    for (const line of lines) {
      const div = document.createElement('div');
      if (typeof line === 'string') {
        div.className = 'result-line';
        div.textContent = line;
      } else {
        div.className = `result-line${line.cls ? ` ${line.cls}` : ''}`;
        div.textContent = line.text;
      }
      frag.appendChild(div);
    }
    el.replaceChildren(frag);
  }

  function updateControls() {
    const connected = Boolean(state.tabId && state.route);
    const fresh = connected && state.lastStateOkAt > 0 && (Date.now() - state.lastStateOkAt < FRESH_STATE_MS);
    const routeKind = state.route ? state.route.kind : null;
    const snap = state.snapshot;
    const total = snap && snap.questions ? snap.questions.length : 0;
    const entries = selectedEntries();
    const missing = missingNumbers();
    const timing = liveTiming(state.timing);

    const reloadBtn = $('btnReloadSnapshot');
    if (reloadBtn) reloadBtn.disabled = state.fetchingSnapshot;
    const jsonBtn = $('btnDownloadJson');
    if (jsonBtn) jsonBtn.disabled = state.downloading || !total;
    const mdBtn = $('btnDownloadMd');
    if (mdBtn) mdBtn.disabled = state.downloading || !total;

    // Bắt đầu bài thi (chỉ từ trang giới thiệu, luôn qua confirm)
    const startPill = $('startPill');
    if (startPill) {
      startPill.textContent = routeKind === 'doing' ? 'đã bắt đầu' : (routeKind === 'intro' ? 'chờ bắt đầu' : '—');
      startPill.className = `pill${routeKind === 'doing' ? ' green' : ''}`;
    }
    let startDisabled = true;
    let startText = '';
    let startCls = '';
    if (state.starting) {
      startText = 'Đang gọi API bắt đầu...';
      startCls = '';
    } else if (!connected) {
      startText = 'Chưa kết nối tab thi — mở trang giới thiệu bài thi và bấm "Tìm lại tab".';
      startCls = 'warn';
    } else if (routeKind === 'doing') {
      startText = 'Bài đã bắt đầu (tab đang ở trang làm bài) — không gọi /start lại.';
      startCls = '';
    } else if (routeKind !== 'intro') {
      startText = 'Chỉ bắt đầu được khi tab ở trang giới thiệu (/exam-school/<testId>).';
      startCls = 'warn';
    } else if (!state.testId) {
      startText = 'Chưa xác định testId từ đường dẫn.';
      startCls = 'warn';
    } else if (!fresh) {
      startText = 'Trang thi chưa phản hồi gần đây — chờ kết nối lại.';
      startCls = 'warn';
    } else {
      startDisabled = false;
      startText = `Sẽ gọi GET /test/start/${state.testId} (đã kiểm tra test/info): gọi xong bài tính giờ và mở lượt làm bài — chỉ bấm khi đúng bài này.`;
      startCls = 'warn';
      if (state.debugMonitor !== true) {
        startText += ' debug_monitor chưa bật: tải lại trang giới thiệu (F5) trước khi bắt đầu.';
        startCls = 'bad';
      }
    }
    const startBtn = $('btnStartExam');
    if (startBtn) {
      startBtn.disabled = startDisabled;
      startBtn.textContent = state.starting ? 'Đang bắt đầu...' : 'Bắt đầu bài thi (gọi API /test/start)';
    }
    setHint($('startHint'), startText, startCls);

    // Điền đáp án
    let fillDisabled = true;
    let fillText = '';
    let fillCls = '';
    if (state.filling) {
      fillText = 'Đang gửi yêu cầu điền đáp án...';
      fillCls = '';
    } else if (!connected) {
      fillText = 'Chưa kết nối tab thi — mở trang thi và bấm "Tìm lại tab".';
      fillCls = 'warn';
    } else if (routeKind !== 'doing') {
      fillText = 'Chỉ điền được khi tab thi đang ở trang làm bài (/exam-school/doing/<testId>).';
      fillCls = 'warn';
    } else if (!snap || !total) {
      fillText = 'Chưa có đề để điền.';
      fillCls = 'warn';
    } else if (state.keyErrors.length) {
      fillText = 'Key đáp án còn lỗi — sửa key trước khi điền.';
      fillCls = 'bad';
    } else if (!entries.length) {
      fillText = 'Chưa chọn đáp án nào (chọn từng câu hoặc áp key).';
      fillCls = 'warn';
    } else if (!fresh) {
      fillText = 'Trang thi chưa phản hồi gần đây — chờ kết nối lại.';
      fillCls = 'warn';
    } else {
      fillDisabled = false;
      fillText = `Sẽ điền ${entries.length}/${total} câu đã chọn${missing.length ? ` (còn thiếu ${missing.length} câu: ${missing.map(n => `Câu ${n}`).join(', ')})` : ''}.`;
      fillCls = missing.length ? 'warn' : 'ok';
    }
    const fillBtn = $('btnFill');
    if (fillBtn) {
      fillBtn.disabled = fillDisabled;
      fillBtn.textContent = state.filling ? 'Đang điền...' : 'Điền đáp án vào bài';
    }
    setHint($('fillHint'), fillText, fillCls);

    // Nộp bài
    let submitDisabled = true;
    let submitText = '';
    let submitCls = '';
    if (state.submitting) {
      submitText = 'Đang gửi yêu cầu nộp bài...';
      submitCls = '';
    } else if (!connected) {
      submitText = 'Chưa kết nối tab thi.';
      submitCls = 'warn';
    } else if (routeKind !== 'doing') {
      submitText = 'Chưa vào trang làm bài — chưa thể nộp.';
      submitCls = 'warn';
    } else if (!timing) {
      submitText = 'Chưa có timing (chưa vào trang doing).';
      submitCls = 'warn';
    } else if (timing.gateReason === 'ok' && timing.canSubmitNow === true) {
      if (fresh) {
        submitDisabled = false;
        submitText = `🟢 Đủ điều kiện nộp (${GATE_REASONS.ok}) — còn ${fmtDuration(timing.remainingSec)} tới hạn.`;
        submitCls = 'ok';
      } else {
        submitText = 'Trang thi chưa phản hồi gần đây — chờ kết nối lại trước khi nộp.';
        submitCls = 'warn';
      }
    } else {
      const reason = GATE_REASONS[timing.gateReason] || timing.gateReason || '—';
      let extra = '';
      if (timing.gateReason === 'too_early_3min' || timing.gateReason === 'before_two_thirds') {
        if (timing.earliestSubmitAt) {
          const diff = timing.earliestSubmitAt - timing.nowSec;
          extra = ` — mở nộp lúc ${fmtClock(timing.earliestSubmitAt)}${diff > 0 ? ` (còn ${fmtDuration(diff)})` : ''}`;
        }
      } else if (timing.gateReason === 'expired') {
        extra = ' — đã quá hạn, trang thi sẽ tự nộp.';
      }
      submitText = `🔒 Chưa thể nộp: ${reason}${extra}.`;
      submitCls = timing.gateReason === 'expired' ? 'bad' : 'warn';
    }
    const submitBtn = $('btnSubmit');
    if (submitBtn) {
      submitBtn.disabled = submitDisabled;
      submitBtn.textContent = state.submitting ? 'Đang nộp...' : 'Nộp bài';
    }
    setHint($('submitHint'), submitText, submitCls);

    // Dọn ghi hình local
    const cleanupBtn = $('btnCleanup');
    if (cleanupBtn) {
      cleanupBtn.disabled = state.cleaning || !state.tabId;
      cleanupBtn.textContent = state.cleaning ? 'Đang dọn...' : 'Dọn ghi hình local';
    }
    setHint(
      $('cleanupHint'),
      state.tabId
        ? 'Xoá session-recordings + edrec_active_session + cheating_logs (không xoá đáp án/bài làm).'
        : 'Cần kết nối tab thi để dọn dữ liệu local.',
      state.tabId ? '' : 'warn'
    );
  }

  function renderAll() {
    renderTabInfo();
    renderStateInfo();
    renderTiming();
    renderQuestions();
    syncSelectionUi();
    renderKeyFeedback();
    updateControls();
  }

  function handleSelectAnswer(stepId, idOption) {
    state.answersByStepId[stepId] = idOption;
    if (state.keyErrors.length || state.keyWarnings.length) {
      state.keyErrors = [];
      state.keyWarnings = [];
    }
    syncSelectionUi();
    renderKeyFeedback();
    updateControls();
    scheduleSaveAnswers();
  }

  // ------------------------------------------------------------------
  // Đồng bộ trạng thái với tab thi
  // ------------------------------------------------------------------
  function clearRemote() {
    state.route = null;
    state.remote = null;
    state.debugMonitor = null;
    state.blockers = { regulationModal: false, confirmModal: false };
    state.remoteHasSnapshot = false;
    state.remoteQuestionCount = 0;
    state.remoteSavedCount = 0;
    state.remoteSnapshotSource = null;
    state.remoteTotalDomQuestions = 0;
    state.remoteTestInfo = null;
    state.lastStateOkAt = 0;
    state.timing = null;
    state.timingAt = 0;
  }

  function applyRemoteState(res) {
    state.remote = res;
    state.route = res.route && typeof res.route === 'object' ? res.route : { kind: 'unknown', testId: null, pathname: '' };
    state.debugMonitor = res.debugMonitor === true;
    state.timing = res.timing && typeof res.timing === 'object' ? res.timing : null;
    state.timingAt = Date.now();
    const blockers = res.blockers && typeof res.blockers === 'object' ? res.blockers : {};
    state.blockers = {
      regulationModal: blockers.regulationModal === true,
      confirmModal: blockers.confirmModal === true
    };
    state.remoteHasSnapshot = res.hasSnapshot === true;
    state.remoteQuestionCount = Number(res.questionCount) || 0;
    state.remoteSavedCount = Number(res.savedCount) || 0;
    state.remoteSnapshotSource = res.snapshotSource || null;
    state.remoteTotalDomQuestions = Number(res.totalDomQuestions) || 0;
    state.remoteTestInfo = res.testInfo || null;
    state.lastStateOkAt = Date.now();
  }

  function connectionText(res) {
    const route = (res && res.route) || {};
    const id = route.testId ? ` (${route.testId})` : '';
    if (route.kind === 'doing') return `Đã kết nối · đang làm bài${id}`;
    if (route.kind === 'intro') return `Đã kết nối · trang giới thiệu${id} — đề chỉ có sau khi bắt đầu`;
    if (route.kind === 'history') return `Đã kết nối · trang lịch sử${id}`;
    return 'Đã kết nối · trang exam-school';
  }

  async function fetchSnapshotFromTab(tabId, testId, force) {
    if (state.fetchingSnapshot) return false;
    state.fetchingSnapshot = true;
    state.lastFetchAttemptAt = Date.now();
    updateControls();
    try {
      const res = await sendToTab(tabId, { action: M.GET_SNAPSHOT }, TIMEOUTS.snapshot);
      if (!res || res.ok !== true) throw new Error((res && res.error) || 'Trang thi không trả được đề.');
      const snap = normalizeSnapshot(res.snapshot, testId);
      if (!snap.questions.length) throw new Error('Đề rỗng (0 câu) — trang thi chưa nạp xong đề, thử "Tải lại đề".');
      if (state.testId !== String(testId)) return false;
      state.snapshot = snap;
      state.snapshotSource = res.source || 'idb';
      state.snapshotOrigin = 'remote';
      state.snapshotMeta = res.meta || null;
      state.lastFetchError = null;
      const savedAt = new Date().toISOString();
      state.snapshotSavedAt = savedAt;
      try {
        await chrome.storage.local.set({
          [SK.snapshotKey(testId)]: { testId, snapshot: snap, source: state.snapshotSource, savedAt }
        });
      } catch (_error) {
        // không lưu được cache vẫn hiển thị đề trên form
      }
      setHint($('snapshotFeedback'), `Đã tải và lưu đề ${snap.questions.length} câu (nguồn ${state.snapshotSource}).`, 'ok');
      return true;
    } catch (error) {
      state.lastFetchError = (error && error.message) || String(error);
      setHint($('snapshotFeedback'), `Không tải được đề: ${state.lastFetchError}`, 'bad');
      return false;
    } finally {
      state.fetchingSnapshot = false;
      updateControls();
    }
  }

  async function pollState(force) {
    if (state.pollBusy) return;
    if (document.hidden && force !== true) return;
    state.pollBusy = true;
    try {
      const found = await findTargetTab();
      if (!found) {
        state.tabId = null;
        state.tabTitle = '';
        state.tabUrl = '';
        state.multipleDoing = false;
        state.doingCount = 0;
        clearRemote();
        setConnection('bad', 'Không tìm thấy tab thi.onluyen.vn nào. Hãy mở trang thi trong một tab khác.');
        return;
      }
      const { tab, route } = found;
      state.tabId = tab.id;
      state.tabTitle = tab.title || '';
      state.tabUrl = tab.url || '';
      state.multipleDoing = Boolean(found.multipleDoing);
      state.doingCount = found.doingCount || 0;
      void route;

      const res = await sendToTab(tab.id, { action: M.GET_STATE }, TIMEOUTS.state);
      if (!res || typeof res !== 'object') {
        throw new Error('Trang thi trả về rỗng (content script chưa nạp?). Hãy tải lại tab thi (F5).');
      }
      if (res.ok !== true) {
        throw new Error(res.error || 'Trang thi báo lỗi trạng thái.');
      }
      applyRemoteState(res);

      const remoteTestId = res.route && res.route.testId ? String(res.route.testId) : null;
      if (remoteTestId) {
        if (state.testId !== remoteTestId) {
          await switchTest(remoteTestId);
        }
        if (res.hasSnapshot === true) {
          const retryOk = Date.now() - state.lastFetchAttemptAt > FETCH_RETRY_MS;
          const shouldFetch = state.snapshotOrigin !== 'remote' && !state.fetchingSnapshot && retryOk;
          if (shouldFetch) await fetchSnapshotFromTab(tab.id, remoteTestId, false);
        }
      }
      setConnection('ok', connectionText(res));
    } catch (error) {
      state.lastStateOkAt = 0;
      setConnection('bad', (error && error.message) || String(error));
    } finally {
      state.pollBusy = false;
      renderAll();
    }
  }

  // ------------------------------------------------------------------
  // Hành động người dùng
  // ------------------------------------------------------------------
  async function handleReloadSnapshot() {
    const btn = $('btnReloadSnapshot');
    if (btn) btn.disabled = true;
    try {
      if (!state.tabId) await pollState(true);
      if (!state.tabId || !state.testId) {
        setHint($('snapshotFeedback'), 'Chưa kết nối được tab thi hoặc chưa xác định testId để tải đề.', 'bad');
        return;
      }
      setHint($('snapshotFeedback'), 'Đang đọc lại đề từ tab thi...', '');
      await fetchSnapshotFromTab(state.tabId, state.testId, true);
    } catch (error) {
      setHint($('snapshotFeedback'), `Không tải lại được đề: ${(error && error.message) || error}`, 'bad');
    } finally {
      renderAll();
    }
  }

  function sanitizeFilePart(value) {
    return String(value || 'exam').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'exam';
  }

  async function downloadFile(filename, content, mime) {
    try {
      const res = await runtimeSend({ action: 'OL_DOWNLOAD', content, filename, mime, saveAs: false });
      if (res && res.ok) return;
    } catch (_error) {
      // rơi xuống Blob bên dưới nếu background/downloads không khả dụng
    }
    const name = String(filename).split('/').pop() || 'thi-exam.txt';
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function handleDownload(kind) {
    const snap = state.snapshot;
    if (!snap || !snap.questions || !snap.questions.length) {
      setHint($('snapshotFeedback'), 'Chưa có đề để lưu file.', 'bad');
      return;
    }
    if (state.downloading) return;
    state.downloading = true;
    updateControls();
    try {
      const testId = state.testId || snap.testId || '';
      const answers = selectedEntries();
      const meta = {
        testId,
        source: state.snapshotSource || 'idb',
        answers,
        byStepId: { ...state.answersByStepId }
      };
      const isJson = kind === 'json';
      const content = isJson ? ES.formatSnapshotJson(snap, meta) : ES.formatSnapshotMarkdown(snap, meta);
      const filename = `thi-exam/${sanitizeFilePart(testId)}.${isJson ? 'json' : 'md'}`;
      const mime = isJson ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8';
      await downloadFile(filename, content, mime);
      setHint($('snapshotFeedback'), `Đã tải ${filename} (${snap.questions.length} câu).`, 'ok');
    } catch (error) {
      setHint($('snapshotFeedback'), `Không tải được file: ${(error && error.message) || error}`, 'bad');
    } finally {
      state.downloading = false;
      updateControls();
    }
  }

  async function navigateTabTo(tabId, path) {
    const target = /^https?:\/\//i.test(path) ? path : `https://${ES.THI_HOST}${path}`;
    try {
      await chrome.tabs.update(tabId, { url: target });
    } catch (error) {
      return { ok: false, error: (error && error.message) || String(error), target };
    }
    setTimeout(() => { pollState(true); }, 1200);
    setTimeout(() => { pollState(true); }, 3500);
    return { ok: true, target };
  }

  async function handleStart() {
    if (state.starting) return;
    const tabId = state.tabId;
    if (!tabId || !state.route || state.route.kind !== 'intro' || !state.testId) {
      showActionResult('Không bắt đầu: cần tab đang ở trang giới thiệu (/exam-school/<testId>).', [], 'bad');
      return;
    }
    const testId = String(state.testId);
    const ok = window.confirm(
      `XÁC NHẬN BẮT ĐẦU BÀI THI?\n\nTest ID: ${testId}\n` +
      `Sẽ gọi API /school-online/exam/test/start/${testId} (giống bấm "Bắt đầu" trên trang).\n` +
      'Sau khi gọi, bài thi bắt đầu tính giờ và mở lượt làm bài (không thể hoàn tác).\n' +
      'Không bấm nếu không phải bài muốn làm.\n\nTiếp tục?'
    );
    if (!ok) return;
    state.starting = true;
    updateControls();
    showActionResult('Đang gọi API bắt đầu bài thi...', [], '');
    try {
      const res = await sendToTab(tabId, { action: M.START, testId, confirm: true }, TIMEOUTS.start);
      const warnings = res && Array.isArray(res.warnings) ? res.warnings : [];
      const lines = [];
      for (const w of warnings) lines.push({ text: `⚠️ ${w}`, cls: 'warn' });
      if (res && res.ok === true) {
        if (res.timing && typeof res.timing === 'object') {
          state.timing = res.timing;
          state.timingAt = Date.now();
          lines.push(`Bắt đầu: ${fmtClock(res.timing.startAt)} · hết hạn ${fmtClock(res.timing.deadlineAt)} · mở nộp ${fmtClock(res.timing.earliestSubmitAt)}`);
        }
        if (res.testInfo) {
          lines.push(`status=${res.testInfo.status ?? '—'} · duration=${res.testInfo.duration ?? '—'} phút · isMonitor=${String(res.testInfo.isMonitor)} · debug_monitor=${String(res.debugMonitor)}`);
        }
        const nav = res.navigateTo || `/exam-school/doing/${encodeURIComponent(testId)}`;
        lines.push(`Đang chuyển tab sang ${nav} ...`);
        showActionResult('✅ Đã bắt đầu bài thi.', lines, 'ok');
        const navRes = await navigateTabTo(tabId, nav);
        if (!navRes.ok) {
          lines.push({ text: `⚠️ Không chuyển được tab: ${navRes.error} — mở thủ công: ${navRes.target}`, cls: 'warn' });
          showActionResult('⚠️ Đã bắt đầu bài thi nhưng chưa chuyển được tab.', lines, 'warn');
        }
      } else if (res && res.alreadyStarted && typeof res.navigateTo === 'string' && res.navigateTo) {
        lines.unshift(res.error || 'Bài đã bắt đầu trước đó.');
        lines.push(`Đang chuyển tab sang ${res.navigateTo} ...`);
        showActionResult('ℹ️ Không gọi /start — bài đã bắt đầu.', lines, 'warn');
        const navRes = await navigateTabTo(tabId, res.navigateTo);
        if (!navRes.ok) {
          lines.push({ text: `⚠️ Không chuyển được tab: ${navRes.error} — mở thủ công: ${navRes.target}`, cls: 'warn' });
          showActionResult('ℹ️ Bài đã bắt đầu nhưng chưa chuyển được tab.', lines, 'warn');
        }
      } else {
        if (res && res.started) lines.push({ text: '⚠️ API start đã được gọi — kiểm tra lại tab trước khi thử lại.', cls: 'warn' });
        if (res && res.maybeStarted) lines.push({ text: '⚠️ Có thể server đã tạo lượt — tải lại trang giới thiệu để kiểm tra trước khi thử lại.', cls: 'warn' });
        showActionResult(
          `Lỗi khi bắt đầu bài thi: ${(res && res.error) || 'Trang thi không trả kết quả.'}`,
          lines,
          'bad'
        );
      }
    } catch (error) {
      showActionResult(
        `Lỗi khi bắt đầu bài thi: ${(error && error.message) || error}`,
        ['Kiểm tra tab còn ở trang giới thiệu và đã đăng nhập. Nếu API đã gọi, tải lại trang để xem trạng thái thay vì bấm lại.'],
        'bad'
      );
    } finally {
      state.starting = false;
      updateControls();
      pollState(true);
    }
  }

  async function handleFill() {
    if (state.filling) return;
    if (state.keyErrors.length) {
      showActionResult('Không điền: key đáp án còn lỗi.', state.keyErrors, 'bad');
      return;
    }
    const entries = selectedEntries();
    if (!entries.length) {
      showActionResult('Không điền: chưa chọn đáp án nào.', [], 'bad');
      return;
    }
    const tabId = state.tabId;
    if (!tabId || !state.route || state.route.kind !== 'doing') {
      showActionResult('Không điền: chưa kết nối tab đang làm bài (doing).', ['Mở trang /exam-school/doing/<testId> rồi bấm "Tìm lại tab".'], 'bad');
      return;
    }
    const missing = missingNumbers();
    if (missing.length) {
      const ok = window.confirm(`Còn ${missing.length} câu chưa chọn (${missing.map(n => `Câu ${n}`).join(', ')}). Vẫn điền ${entries.length} câu đã chọn?`);
      if (!ok) return;
    }
    state.filling = true;
    updateControls();
    showActionResult(`Đang gửi yêu cầu điền ${entries.length} câu...`, [], '');
    try {
      const res = await sendToTab(tabId, { action: M.FILL_ANSWERS, testId: state.testId, answers: entries }, TIMEOUTS.fill);
      if (res && res.timing && typeof res.timing === 'object') {
        state.timing = res.timing;
        state.timingAt = Date.now();
      }
      if (!res || res.ok !== true) throw new Error((res && res.error) || 'Trang thi không điền được đáp án.');
      const results = Array.isArray(res.results) ? res.results : [];
      const lines = [];
      if (res.warning) lines.push({ text: `⚠️ ${res.warning}`, cls: 'warn' });
      let okCount = 0;
      let failCount = 0;
      for (const item of results) {
        const num = questionNumber(item && item.stepId);
        const status = (item && item.status) || 'error';
        const info = FILL_STATUS[status] || { label: status, cls: 'warn' };
        if (status === 'clicked' || status === 'already') okCount++;
        else failCount++;
        let text = `Câu ${num !== null ? num : '?'}${item && item.letter ? ` · ${item.letter}` : ''}: ${info.label}`;
        if (item && item.message) text += ` (${item.message})`;
        lines.push({ text, cls: info.cls });
      }
      if (!results.length) lines.push('Trang thi không trả danh sách kết quả từng câu.');
      const checkedCount = Number.isFinite(Number(res.checkedCount)) ? Number(res.checkedCount) : null;
      const total = Number.isFinite(Number(res.total)) ? Number(res.total) : entries.length;
      const verified = res.verified === undefined || res.verified === null ? null : Number(res.verified);
      const summary = `Kết quả điền: ${okCount}/${results.length || entries.length} câu thao tác OK${failCount ? `, ${failCount} câu lỗi` : ''}${verified !== null ? ` (kiểm tra lại DOM: ${verified} câu giữ lựa chọn)` : ''}${checkedCount !== null ? ` · Trang ghi nhận đã chọn ${checkedCount}/${total} câu` : ''}.`;
      showActionResult(summary, lines, failCount ? 'warn' : 'ok');
    } catch (error) {
      showActionResult(
        `Lỗi khi điền đáp án: ${(error && error.message) || error}`,
        ['Kiểm tra tab thi còn mở và đang ở /exam-school/doing/... rồi thử lại.'],
        'bad'
      );
    } finally {
      state.filling = false;
      updateControls();
      pollState(true);
    }
  }

  async function handleSubmit() {
    if (state.submitting) return;
    const tabId = state.tabId;
    const timing = liveTiming(state.timing);
    if (!tabId || !state.route || state.route.kind !== 'doing') {
      showActionResult('Không nộp: chưa kết nối tab đang làm bài (doing).', [], 'bad');
      return;
    }
    if (!timing || timing.canSubmitNow !== true) {
      const reason = timing ? (GATE_REASONS[timing.gateReason] || timing.gateReason || '—') : 'Chưa có timing';
      showActionResult('Không nộp: chưa đủ điều kiện thời gian.', [reason], 'bad');
      return;
    }
    const ok = window.confirm(`XÁC NHẬN NỘP BÀI?\n\nTest ID: ${state.testId || '—'}\nBài sẽ được nộp ngay bây giờ (không thể hoàn tác). Chắc chắn nộp?`);
    if (!ok) return;
    state.submitting = true;
    updateControls();
    showActionResult('Đang gửi yêu cầu nộp bài...', [], '');
    try {
      const res = await sendToTab(tabId, { action: M.SUBMIT }, TIMEOUTS.submit);
      if (res && res.timing && typeof res.timing === 'object') {
        state.timing = res.timing;
        state.timingAt = Date.now();
      }
      if (!res || res.ok !== true) throw new Error((res && res.error) || 'Trang thi không nộp được bài.');
      const lines = [];
      if (res.via === 'api') {
        lines.push('Đường nộp: API receive/answer (fallback — không bấm được nút DOM)');
        lines.push(`Status API: ${res.serverStatus ?? '—'} · đã gửi ${res.submittedCount ?? 0} câu`);
        lines.push(`Kết quả: ${res.resultText || res.message || '—'}`);
      } else {
        const summaryText = res.summaryText
          || (res.summary && typeof ES.formatSubmissionSummary === 'function' ? ES.formatSubmissionSummary(res.summary) : '');
        lines.push(`Server xác nhận: ${res.serverConfirmed ? 'có (test/info status=2)' : 'không'} · kiểm tra: ${res.signal || '—'}`);
        if (summaryText) lines.push(`Kết quả: ${summaryText}`);
        lines.push(`Số lần bấm nút Nộp: ${res.attempts ?? 0} · xác nhận modal: ${res.confirms ?? 0}${res.alreadySubmitted ? ' · (đã nộp từ trước)' : ''}`);
        if (res.doneMarker) lines.push('Done marker IDB: có (gợi ý, không dùng để xác nhận)');
        if (res.resultText) lines.push(`Tín hiệu trang: ${res.resultText}`);
        if (Array.isArray(res.logs)) {
          for (const entry of res.logs) lines.push(String(entry));
        }
      }
      if (res.warning) lines.push({ text: `⚠️ ${res.warning}`, cls: 'warn' });
      showActionResult(res.via === 'api' ? '✅ Đã nộp bài qua API (chưa kiểm tra test/info).' : '✅ Đã nộp bài — server xác nhận.', lines, 'ok');
    } catch (error) {
      showActionResult(
        `Lỗi khi nộp bài: ${(error && error.message) || error}`,
        ['Kiểm tra trang thi và test/info (status=2 mới là đã nộp). Nếu server đã xác nhận, không bấm lại.'],
        'bad'
      );
    } finally {
      state.submitting = false;
      updateControls();
      pollState(true);
    }
  }

  function formatRemoved(value) {
    if (value === undefined || value === null) return '—';
    if (typeof value === 'boolean') return value ? 'có' : 'không';
    if (typeof value === 'object') {
      try {
        return JSON.stringify(value);
      } catch (_error) {
        return String(value);
      }
    }
    return String(value);
  }

  async function handleCleanup() {
    if (state.cleaning) return;
    const tabId = state.tabId;
    if (!tabId) {
      showActionResult('Không dọn được: chưa kết nối tab thi.', [], 'bad');
      return;
    }
    const ok = window.confirm('Dọn dữ liệu ghi hình local trên tab thi?\n\nXoá: session-recordings, edrec_active_session, cheating_logs_<userId>_<testId>.\nKhông xoá đáp án/bài làm. Tiếp tục?');
    if (!ok) return;
    state.cleaning = true;
    updateControls();
    try {
      const res = await sendToTab(tabId, { action: M.CLEANUP_LOCAL }, TIMEOUTS.cleanup);
      if (!res || res.ok !== true) throw new Error((res && res.error) || 'Không dọn được dữ liệu local.');
      const removed = res.removed || {};
      showActionResult('✅ Đã dọn dữ liệu ghi hình local.', [
        `session-recordings đã xoá: ${formatRemoved(removed.recordings)}`,
        `edrec_active_session đã xoá: ${formatRemoved(removed.activeSession)}`,
        `cheating_logs đã xoá: ${formatRemoved(removed.cheatLog)}`
      ], 'ok');
    } catch (error) {
      showActionResult(`Lỗi khi dọn dữ liệu local: ${(error && error.message) || error}`, [], 'bad');
    } finally {
      state.cleaning = false;
      updateControls();
    }
  }

  // ------------------------------------------------------------------
  // Sự kiện & khởi động
  // ------------------------------------------------------------------
  function bindEvents() {
    const on = (id, event, handler) => {
      const el = $(id);
      if (el) el.addEventListener(event, handler);
    };

    on('btnFindTab', 'click', () => {
      setConnection('warn', 'Đang tìm tab thi...');
      pollState(true);
    });
    on('btnStartExam', 'click', () => { handleStart(); });
    on('btnReloadSnapshot', 'click', () => { handleReloadSnapshot(); });
    on('btnDownloadJson', 'click', () => { handleDownload('json'); });
    on('btnDownloadMd', 'click', () => { handleDownload('md'); });
    on('btnApplyKey', 'click', () => { applyKey(); });
    on('btnClearAnswers', 'click', () => { clearAnswers(); });
    on('btnFill', 'click', () => { handleFill(); });
    on('btnSubmit', 'click', () => { handleSubmit(); });
    on('btnCleanup', 'click', () => { handleCleanup(); });

    on('answerKeyInput', 'input', () => {
      const area = $('answerKeyInput');
      state.keyText = area ? area.value : '';
      scheduleSaveAnswers();
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) pollState(true);
    });
  }

  async function init() {
    bindEvents();
    renderAll();
    await pollState(true);
    if (!state.snapshot && !state.testId) {
      await loadLatestCachedSnapshot();
      renderAll();
    }
    setInterval(() => { pollState(false); }, POLL_MS);
    setInterval(() => {
      if (state.timing || state.tabId) {
        renderTiming();
        updateControls();
      }
    }, 1000);
  }

  init();
})();
