/**
 * content-exam.js — content script (isolated world) cho https://thi.onluyen.vn/*
 *
 * Chạy sau thi-guard.js và adapters/exam-school.js.
 * Chỉ đọc trạng thái trang thi + click DOM thật (radio / nút Nộp bài / nút xác nhận modal)
 * khi có message EXAM_SCHOOL_*. Đọc thêm API read-only (test/info, config urlDoing) để có
 * snapshot khi IndexedDB/DOM chưa sẵn sàng.
 * FILL_ANSWERS: điền theo pass (thử lại câu lỗi) rồi đọc lại DOM để xác minh radio đã checked.
 * SUBMIT: dùng chung ES.runSubmitFlow — bấm nút Nộp (modal xác nhận nếu có), poll test/info
 * tới khi status=2, bấm lại mỗi 7s trong tối đa 60s; chỉ fallback PUT receive/answer khi nút
 * Nộp chưa từng bấm được và đã đủ cổng thời gian.
 * EXAM_SCHOOL_START (chỉ khi message.confirm===true, route intro, guard test/info ok) mới gọi
 * GET /school-online/exam/test/start/<testId>; không tự nộp, không tự reload, không sửa DOM trang,
 * không log/in token hay email.
 */
(function () {
  'use strict';

  if (globalThis.__ONLUYEN_EXAM_CONTENT_LOADED__) return;

  const kit = globalThis.OnluyenKit;
  const ES = kit && kit.adapters && kit.adapters.examSchool;
  if (!ES || !ES.MESSAGES || typeof ES.parseRoute !== 'function') return;

  globalThis.__ONLUYEN_EXAM_CONTENT_LOADED__ = true;

  const M = ES.MESSAGES;
  const KNOWN_ACTIONS = new Set([
    M.PING, M.GET_STATE, M.GET_SNAPSHOT, M.FILL_ANSWERS,
    M.CHECK_SUBMIT, M.SUBMIT, M.CLEANUP_LOCAL, M.START
  ]);

  const CONFIRM_TEXT_RE = /^(xác nhận|đồng ý|nộp bài|có|ok)$/;
  const DEBUG_KEY = 'debug_monitor';
  const ACTIVE_SESSION_KEY = 'edrec_active_session';
  const FILL_RETRY_PASSES = 3;
  const FILL_RETRY_PAUSE_MS = 1500;
  const FILL_READY_WAIT_MS = 8000;

  const state = {
    route: null,
    testId: null,
    cachedSnapshot: null, // { testId, snapshot, meta, source: 'idb'|'api'|'dom' }
    testInfoCache: null, // { testId, ts, value }
    configCache: null, // { testId, urlDoing, snapshot, ts }
    configFail: null, // { testId, urlDoing, ts }
    idbReadInFlight: false,
    isSubmitting: false,
    isStarting: false
  };
  const CONFIG_RETRY_MS = 15000;

  // ---------------------------------------------------------------------------
  // Helpers cơ bản
  // ---------------------------------------------------------------------------
  function getDoc() {
    try {
      return typeof document !== 'undefined' && document ? document : null;
    } catch (_err) {
      return null;
    }
  }

  function getLocalStorage() {
    try {
      return typeof localStorage !== 'undefined' && localStorage ? localStorage : null;
    } catch (_err) {
      return null;
    }
  }

  function getIndexedDB() {
    try {
      return typeof indexedDB !== 'undefined' && indexedDB ? indexedDB : null;
    } catch (_err) {
      return null;
    }
  }

  function fail(action, error, extra) {
    const out = { ok: false, action, error: String(error || 'Lỗi không xác định') };
    if (extra && typeof extra === 'object') {
      for (const key of Object.keys(extra)) out[key] = extra[key];
    }
    return out;
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve(null);
      }, ms);
      Promise.resolve(promise).then(value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      }, err => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function normText(value) {
    let s = String(value === null || value === undefined ? '' : value);
    try { s = s.normalize('NFC'); } catch (_err) { /* ignore */ }
    return s.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  }

  function lowerText(value) {
    return normText(value).toLowerCase();
  }

  function isDebugMonitor() {
    try {
      const ls = getLocalStorage();
      return !!ls && ls.getItem(DEBUG_KEY) === 'true';
    } catch (_err) {
      return false;
    }
  }

  function readManifestVersion() {
    try {
      const chromeApi = globalThis.chrome;
      const manifest = chromeApi && chromeApi.runtime && chromeApi.runtime.getManifest
        ? chromeApi.runtime.getManifest()
        : null;
      return manifest && manifest.version ? manifest.version : null;
    } catch (_err) {
      return null;
    }
  }

  function readToken() {
    try {
      const ls = getLocalStorage();
      if (!ls) return '';
      const raw = ls.getItem('token');
      return typeof raw === 'string' ? raw : '';
    } catch (_err) {
      return '';
    }
  }

  function readUserIdSafe() {
    try {
      const info = ES.readUserInfo(getLocalStorage());
      if (info && info.userId !== undefined && info.userId !== null && info.userId !== '') {
        return info.userId;
      }
    } catch (_err) { /* ignore */ }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Route + snapshot cache
  // ---------------------------------------------------------------------------
  function currentHref() {
    try {
      return typeof location !== 'undefined' && location && typeof location.href === 'string'
        ? location.href
        : '';
    } catch (_err) {
      return '';
    }
  }

  function getRoute() {
    try {
      const route = ES.parseRoute(currentHref());
      if (route && typeof route === 'object') return route;
    } catch (_err) { /* ignore */ }
    return { host: '', pathname: '', kind: 'unknown', testId: null, isExamSchool: false };
  }

  function publicRoute(route) {
    const r = route || state.route || getRoute();
    const rawTestId = r && r.testId !== undefined && r.testId !== null ? String(r.testId) : null;
    return {
      kind: r && r.kind ? r.kind : 'unknown',
      testId: rawTestId,
      pathname: r && typeof r.pathname === 'string' ? r.pathname : ''
    };
  }

  function refreshRoute() {
    const route = getRoute();
    const testId = route.testId !== null && route.testId !== undefined ? String(route.testId) : null;
    if (testId !== state.testId) {
      state.testId = testId;
      state.cachedSnapshot = null;
      state.testInfoCache = null;
      state.configCache = null;
      state.configFail = null;
    }
    state.route = route;
    return route;
  }

  async function readIdbSnapshot(testId) {
    if (testId === undefined || testId === null || testId === '') return null;
    const id = String(testId);
    let result = null;
    try {
      result = await ES.readSnapshotFromIdb(id);
    } catch (_err) {
      result = null;
    }
    if (!result || !result.snapshot || !Array.isArray(result.snapshot.questions)
      || result.snapshot.questions.length === 0) {
      return null;
    }
    const snapshot = result.snapshot;
    if (!snapshot.testId) snapshot.testId = id;
    const rawMeta = result.meta && typeof result.meta === 'object' ? result.meta : {};
    const meta = {
      key: rawMeta.key !== undefined ? rawMeta.key : null,
      urlDoing: rawMeta.urlDoing !== undefined ? rawMeta.urlDoing : null,
      ts: rawMeta.ts !== undefined ? rawMeta.ts : null
    };
    return { testId: id, snapshot, meta, source: 'idb' };
  }

  async function ensureIdbSnapshot(testId) {
    const id = testId === undefined || testId === null ? '' : String(testId);
    if (!id) return null;
    if (state.cachedSnapshot && state.cachedSnapshot.testId === id && state.cachedSnapshot.source === 'idb') {
      return state.cachedSnapshot;
    }
    const entry = await readIdbSnapshot(id);
    if (!entry) return null;
    if (!state.testId || String(state.testId) === id) state.cachedSnapshot = entry;
    return entry;
  }

  function extractDomSnapshot() {
    try {
      const doc = getDoc();
      if (!doc) return null;
      const snap = ES.extractSnapshotFromDom(doc);
      if (snap && Array.isArray(snap.questions) && snap.questions.length > 0) return snap;
    } catch (_err) { /* ignore */ }
    return null;
  }

  function rememberSnapshot(entry) {
    if (!entry || !entry.snapshot || !Array.isArray(entry.snapshot.questions)) return;
    if (!state.testId || String(state.testId) === String(entry.testId)) {
      if (!state.cachedSnapshot || state.cachedSnapshot.source !== 'idb') {
        state.cachedSnapshot = entry;
      }
    }
  }

  // Snapshot dự phòng từ API: test/info.urlDoing -> JSON config đề.
  // Chỉ đọc (GET, không token) + cache theo testId/urlDoing; lỗi thì thử lại sau CONFIG_RETRY_MS.
  async function ensureApiSnapshot(testId, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const id = testId === undefined || testId === null ? '' : String(testId);
    if (!id) return null;
    if (!options.force && state.cachedSnapshot && state.cachedSnapshot.testId === id
      && state.cachedSnapshot.source === 'api' && state.cachedSnapshot.snapshot
      && Array.isArray(state.cachedSnapshot.snapshot.questions)
      && state.cachedSnapshot.snapshot.questions.length > 0) {
      return state.cachedSnapshot;
    }
    const info = await fetchTestInfo(id, { force: !!options.force });
    const url = info && typeof info.urlDoing === 'string' ? info.urlDoing.trim() : '';
    if (!url) return null;

    const cached = state.configCache;
    if (!options.force && cached && cached.testId === id && cached.urlDoing === url
      && cached.snapshot && Array.isArray(cached.snapshot.questions)
      && cached.snapshot.questions.length > 0) {
      const entry = {
        testId: id,
        snapshot: cached.snapshot,
        meta: { key: null, urlDoing: url, ts: cached.ts },
        source: 'api'
      };
      rememberSnapshot(entry);
      return entry;
    }

    const failed = state.configFail;
    if (!options.force && failed && failed.testId === id && failed.urlDoing === url
      && Date.now() - failed.ts < CONFIG_RETRY_MS) {
      return null;
    }
    if (typeof fetch !== 'function') return null;

    let payload = null;
    try {
      const res = await withTimeout(fetch(url, { method: 'GET', credentials: 'omit' }), 8000);
      if (!res || !res.ok) throw new Error('http');
      payload = await withTimeout(res.json(), 8000);
    } catch (_err) {
      state.configFail = { testId: id, urlDoing: url, ts: Date.now() };
      return null;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      state.configFail = { testId: id, urlDoing: url, ts: Date.now() };
      return null;
    }
    if (payload.testId !== undefined && payload.testId !== null && String(payload.testId) !== id) {
      state.configFail = { testId: id, urlDoing: url, ts: Date.now() };
      return null;
    }
    let snapshot = null;
    try {
      snapshot = ES.normalizeTestDetail(payload);
    } catch (_err) {
      snapshot = null;
    }
    if (!snapshot || !Array.isArray(snapshot.questions) || snapshot.questions.length === 0) {
      state.configFail = { testId: id, urlDoing: url, ts: Date.now() };
      return null;
    }
    if (!snapshot.testId) snapshot.testId = id;
    const ts = Date.now();
    state.configCache = { testId: id, urlDoing: url, snapshot, ts };
    state.configFail = null;
    const entry = {
      testId: id,
      snapshot,
      meta: { key: null, urlDoing: url, ts },
      source: 'api'
    };
    rememberSnapshot(entry);
    return entry;
  }

  // ---------------------------------------------------------------------------
  // testInfo (GET read-only, có throttle 2s) + timing
  // ---------------------------------------------------------------------------
  const unwrapTestInfo = payload => ES.unwrapTestInfo(payload);

  async function fetchTestInfo(testId, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const id = testId === undefined || testId === null ? '' : String(testId);
    if (!id) return null;
    const cache = state.testInfoCache;
    const cachedValue = cache && cache.testId === id ? cache.value : null;
    if (!options.force && cache && cache.testId === id && Date.now() - cache.ts < 2000) {
      return cache.value;
    }
    const token = readToken();
    if (!token) return null;
    if (typeof fetch !== 'function') return null;
    let res = null;
    try {
      res = await withTimeout(fetch(
        `${ES.EXAM_API_BASE}/school-online/exam/test/info/${encodeURIComponent(id)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
          credentials: 'omit'
        }
      ), 8000);
    } catch (_err) {
      return cachedValue;
    }
    if (!res || !res.ok) return cachedValue;
    let json = null;
    try { json = await res.json(); } catch (_err) { return cachedValue; }
    const info = unwrapTestInfo(json);
    if (!info) return cachedValue;
    state.testInfoCache = { testId: id, ts: Date.now(), value: info };
    return info;
  }

  // Đọc test/info dạng strict (phân biệt được lỗi mạng/HTTP với cache) — dùng cho START.
  async function fetchTestInfoStrict(testId) {
    const id = testId === undefined || testId === null ? '' : String(testId);
    if (!id) return { ok: false, error: 'Thiếu testId' };
    const token = readToken();
    if (!token) return { ok: false, error: 'Chưa đăng nhập: không tìm thấy token trong localStorage' };
    if (typeof fetch !== 'function') return { ok: false, error: 'fetch không khả dụng' };
    let res = null;
    try {
      res = await withTimeout(fetch(
        `${ES.EXAM_API_BASE}/school-online/exam/test/info/${encodeURIComponent(id)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          credentials: 'omit'
        }
      ), 8000);
    } catch (_err) {
      return { ok: false, error: 'Lỗi mạng khi đọc test/info' };
    }
    if (!res) return { ok: false, error: 'Hết thời gian chờ đọc test/info' };
    let json = null;
    try { json = await res.json(); } catch (_err) { json = null; }
    if (!res.ok) {
      const errInfo = unwrapTestInfo(json);
      const msg = errInfo && typeof errInfo.message === 'string' && errInfo.message.trim() ? errInfo.message.trim() : '';
      return { ok: false, status: res.status, error: msg || `HTTP ${res.status}` };
    }
    const info = unwrapTestInfo(json);
    if (!info) return { ok: false, status: res.status, error: 'Phản hồi test/info không hợp lệ' };
    state.testInfoCache = { testId: id, ts: Date.now(), value: info };
    return { ok: true, info };
  }

  // Mô phỏng localAnswerService.updateTimeStart (phần localStorage) sau khi start.
  function writeTimeStartLocal(testId, serverTime) {
    const tsNum = Number(serverTime);
    if (!Number.isFinite(tsNum) || tsNum <= 1e6) return;
    const userId = readUserIdSafe();
    if (!userId) return;
    try {
      const ls = getLocalStorage();
      if (ls) ls.setItem(`timeStart${userId}${testId}`, String(Math.round(tsNum)));
    } catch (_err) { /* ignore */ }
  }

  function summarizeTestInfo(info) {
    if (!info || typeof info !== 'object') return null;
    const pick = key => (info[key] === undefined ? null : info[key]);
    return {
      status: pick('status'),
      duration: pick('duration'),
      startTime: pick('startTime'),
      endTime: pick('endTime'),
      canSubmitAnytime: pick('canSubmitAnytime'),
      isMonitor: pick('isMonitor'),
      serverTime: pick('serverTime')
    };
  }

  function computeTiming(testInfo, route) {
    if (!testInfo || typeof testInfo !== 'object') return null;
    const r = route || state.route;
    const isDoing = !!r && r.kind === 'doing';
    const statusNum = Number(testInfo.status);
    if (!isDoing && statusNum !== 1) return null;
    const localNow = Math.floor(Date.now() / 1000);
    const hasServer = testInfo.serverTime !== null && testInfo.serverTime !== undefined && testInfo.serverTime !== '';
    const serverRaw = hasServer ? Number(testInfo.serverTime) : NaN;
    const offset = Number.isFinite(serverRaw) ? Math.round(serverRaw) - localNow : 0;
    try {
      return ES.computeExamTiming(testInfo, localNow + offset);
    } catch (_err) {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // DOM helpers (chỉ đọc + click radio/nút khi handler yêu cầu)
  // ---------------------------------------------------------------------------
  function queryAll(selector, root) {
    const scope = root || getDoc();
    if (!scope || typeof scope.querySelectorAll !== 'function') return [];
    try {
      return Array.from(scope.querySelectorAll(selector));
    } catch (_err) {
      return [];
    }
  }

  function getButtons(root) {
    return queryAll('button', root);
  }

  function isDisabled(el) {
    if (!el) return true;
    try {
      if (el.disabled === true) return true;
      if (typeof el.getAttribute === 'function' && el.getAttribute('aria-disabled') === 'true') return true;
    } catch (_err) { /* ignore */ }
    return false;
  }

  function isVisible(el) {
    if (!el) return false;
    try {
      if (el.hidden === true) return false;
      const doc = el.ownerDocument || getDoc();
      const win = doc && doc.defaultView;
      let style = null;
      try {
        if (win && typeof win.getComputedStyle === 'function') style = win.getComputedStyle(el);
        else if (typeof getComputedStyle === 'function') style = getComputedStyle(el);
      } catch (_err) {
        style = null;
      }
      if (style) {
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
        if (style.opacity === '0') return false;
      }
      if (typeof el.getClientRects === 'function') {
        let rects = null;
        try { rects = el.getClientRects(); } catch (_err) { rects = null; }
        if (rects && rects.length > 0) return true;
        if (el.offsetParent !== null && el.offsetParent !== undefined) return true;
        return false;
      }
      if (el.offsetParent !== null && el.offsetParent !== undefined) return true;
      if (style) return true;
      return false;
    } catch (_err) {
      return false;
    }
  }

  function looksLikeModal(el) {
    if (!el) return false;
    try {
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'dialog' || tag === 'app-modal' || tag === 'app-confirm-submit') return true;
      const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : el.role;
      if (role === 'dialog' || role === 'alertdialog') return true;
      let cls = '';
      if (typeof el.className === 'string') cls = el.className;
      else if (typeof el.getAttribute === 'function') cls = el.getAttribute('class') || '';
      if (/modal|popup|overlay|dialog/i.test(cls)) return true;
      const id = String(el.id || '');
      if (/modal|popup|overlay|confirm.?submit|endtest|end-test/i.test(id)) return true;
    } catch (_err) { /* ignore */ }
    return false;
  }

  function closestModalContainer(el) {
    let node = el && el.parentElement;
    let depth = 0;
    while (node && depth < 80) {
      const tag = String(node.tagName || '').toLowerCase();
      if (tag === 'body' || tag === 'html') return null;
      if (looksLikeModal(node)) return node;
      node = node.parentElement;
      depth++;
    }
    return null;
  }

  function collectModalElements() {
    const selectors = [
      '[role="dialog"]', '[role="alertdialog"]', 'dialog', 'app-modal', 'app-confirm-submit', '.modal',
      '[class*="modal"]', '[class*="Modal"]', '[class*="popup"]', '[class*="Popup"]',
      '[class*="overlay"]', '[class*="Overlay"]',
      '[id*="modal"]', '[id*="Modal"]', '[id*="popup"]', '[id*="Popup"]',
      '[id*="CONFIRM_SUBMIT"]', '[id*="confirm-submit"]'
    ];
    const seen = new Set();
    const out = [];
    for (const selector of selectors) {
      for (const el of queryAll(selector)) {
        if (!el || seen.has(el)) continue;
        const tag = String(el.tagName || '').toLowerCase();
        if (tag === 'body' || tag === 'html') continue;
        seen.add(el);
        out.push(el);
      }
    }
    return out;
  }

  function isInsideHeader(el) {
    let node = el;
    let depth = 0;
    while (node && depth < 40) {
      const tag = String(node.tagName || '').toLowerCase();
      if (tag === 'app-test-doing-header' || tag === 'header') return true;
      if (tag === 'body' || tag === 'html') return false;
      try {
        if (typeof node.getAttribute === 'function' && node.getAttribute('role') === 'banner') return true;
      } catch (_err) { /* ignore */ }
      node = node.parentElement;
      depth++;
    }
    return false;
  }

  function findSubmitButton() {
    const doc = getDoc();
    if (!doc) return null;
    const isCandidate = btn => {
      if (!btn || !isVisible(btn) || isDisabled(btn)) return false;
      if (closestModalContainer(btn)) return false;
      return true;
    };
    const isExact = btn => lowerText(btn.textContent) === 'nộp bài';
    const headerButtons = [];
    const headerSelectors = [
      'app-test-doing-header button', '.doing-header button',
      '[class*="doing-header"] button', 'header button'
    ];
    for (const selector of headerSelectors) {
      for (const btn of queryAll(selector)) {
        if (btn && headerButtons.indexOf(btn) < 0) headerButtons.push(btn);
      }
    }
    for (const btn of headerButtons) {
      if (isCandidate(btn) && isExact(btn)) return btn;
    }
    const allButtons = getButtons(doc);
    for (const btn of allButtons) {
      if (isCandidate(btn) && isExact(btn)) return btn;
    }
    for (const btn of headerButtons) {
      if (isCandidate(btn) && lowerText(btn.textContent).includes('nộp bài')) return btn;
    }
    for (const btn of allButtons) {
      if (isCandidate(btn) && lowerText(btn.textContent).includes('nộp bài')) return btn;
    }
    return null;
  }

  function findConfirmButton(submitBtn) {
    const doc = getDoc();
    if (!doc) return null;
    // Modal xác nhận nộp của app: <app-confirm-submit> với nút "Nộp bài" / "Quay lại".
    for (const btn of queryAll('app-confirm-submit button', doc)) {
      if (!btn || btn === submitBtn || !isVisible(btn) || isDisabled(btn)) continue;
      const text = lowerText(btn.textContent);
      if (CONFIRM_TEXT_RE.test(text) || text === 'nộp bài') return btn;
    }
    const seen = new Set();
    const candidates = [];
    for (const btn of getButtons(doc)) {
      if (!btn || seen.has(btn)) continue;
      seen.add(btn);
      if (btn === submitBtn) continue;
      if (!isVisible(btn) || isDisabled(btn)) continue;
      if (isInsideHeader(btn)) continue;
      const text = lowerText(btn.textContent);
      if (!CONFIRM_TEXT_RE.test(text)) continue;
      const modal = closestModalContainer(btn);
      let rank = 0;
      if (modal) {
        rank = 1;
        const modalText = lowerText(modal.textContent);
        const modalIdCls = String(modal.id || '') + ' ' + String(modal.className || '');
        if (/nộp bài/.test(modalText) || /confirm/i.test(modalIdCls)) rank = 2;
      } else {
        const cls = String(btn.className || '');
        if (/primary|confirm|main|danger/i.test(cls)) rank = 1;
        else continue;
      }
      candidates.push({ btn, rank });
    }
    candidates.sort((a, b) => b.rank - a.rank);
    return candidates.length > 0 ? candidates[0].btn : null;
  }

  function findRegulationModal() {
    const doc = getDoc();
    if (!doc) return false;
    const idSelectors = [
      '[id*="idPopupRegular"]', '[id*="popup-regular"]',
      '[id*="popupRegular"]', '[id*="PopupRegular"]'
    ];
    for (const selector of idSelectors) {
      for (const el of queryAll(selector)) {
        if (isVisible(el)) return true;
      }
    }
    for (const el of collectModalElements()) {
      if (!isVisible(el)) continue;
      const text = lowerText(el.textContent);
      if (/quy chế|nội quy/.test(text)) return true;
    }
    return false;
  }

  function findConfirmModal() {
    const doc = getDoc();
    if (!doc) return false;
    for (const el of queryAll('app-confirm-submit', doc)) {
      if (isVisible(el) && getButtons(el).length > 0) return true;
    }
    const idSelectors = [
      '[id*="ConfirmSubmit"]', '[id*="confirmSubmit"]', '[id*="confirm-submit"]',
      '[id*="CONFIRM_SUBMIT"]'
    ];
    for (const selector of idSelectors) {
      for (const el of queryAll(selector)) {
        if (!isVisible(el)) continue;
        if (/nộp bài/.test(lowerText(el.textContent)) || getButtons(el).length > 0) return true;
      }
    }
    for (const el of collectModalElements()) {
      if (!isVisible(el)) continue;
      if (!/nộp bài/.test(lowerText(el.textContent))) continue;
      for (const btn of getButtons(el)) {
        if (!isVisible(btn) || isDisabled(btn)) continue;
        if (CONFIRM_TEXT_RE.test(lowerText(btn.textContent))) return true;
      }
    }
    return false;
  }

  function getBlockers() {
    let regulationModal = false;
    let confirmModal = false;
    try { regulationModal = findRegulationModal(); } catch (_err) { regulationModal = false; }
    try { confirmModal = findConfirmModal(); } catch (_err) { confirmModal = false; }
    return { regulationModal, confirmModal };
  }

  // ---------------------------------------------------------------------------
  // Câu hỏi trong DOM
  // ---------------------------------------------------------------------------
  function findStepBlock(doc, stepId) {
    if (!doc) return null;
    const id = 'step-' + String(stepId);
    try {
      if (typeof doc.getElementById === 'function') {
        const el = doc.getElementById(id);
        if (el) return el;
      }
    } catch (_err) { /* ignore */ }
    try {
      if (typeof doc.querySelector === 'function') {
        const escaped = typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function'
          ? CSS.escape(id)
          : String(id).replace(/["\\]/g, '\\$&');
        const el = doc.querySelector('[id="' + escaped + '"]');
        if (el) return el;
      }
    } catch (_err) { /* ignore */ }
    for (const el of queryAll('[id^="step-"]', doc)) {
      if (el && el.id === id) return el;
    }
    return null;
  }

  function getRadios(block) {
    if (!block || typeof block.querySelectorAll !== 'function') return [];
    let radios = [];
    try {
      radios = Array.from(block.querySelectorAll('input[type="radio"]'));
    } catch (_err) {
      radios = [];
    }
    if (radios.length === 0) {
      try {
        radios = Array.from(block.querySelectorAll('input')).filter(el => {
          if (!el) return false;
          let type = el.type;
          if (type === undefined && typeof el.getAttribute === 'function') {
            type = el.getAttribute('type');
          }
          return String(type || '').toLowerCase() === 'radio';
        });
      } catch (_err) {
        radios = [];
      }
    }
    return radios;
  }

  function countChecked() {
    const doc = getDoc();
    if (!doc) return 0;
    try {
      const seen = new Set();
      let count = 0;
      for (const el of queryAll('[id^="step-"] input[type="radio"]', doc)) {
        if (el && el.checked === true && !seen.has(el)) {
          seen.add(el);
          count++;
        }
      }
      if (seen.size === 0) {
        for (const block of queryAll('[id^="step-"]', doc)) {
          for (const radio of getRadios(block)) {
            if (radio && radio.checked === true && !seen.has(radio)) {
              seen.add(radio);
              count++;
            }
          }
        }
      }
      return count;
    } catch (_err) {
      return 0;
    }
  }

  function totalQuestionsInDom() {
    const doc = getDoc();
    if (!doc) return 0;
    try {
      const ids = new Set();
      let withRadios = 0;
      let withId = 0;
      for (const block of queryAll('[id^="step-"]', doc)) {
        const id = block && typeof block.id === 'string' ? block.id : '';
        if (!id || !id.startsWith('step-') || id.length <= 5) continue;
        if (ids.has(id)) continue;
        ids.add(id);
        withId++;
        if (getRadios(block).length > 0) withRadios++;
      }
      return withRadios || withId;
    } catch (_err) {
      return 0;
    }
  }

  // ---------------------------------------------------------------------------
  // Tín hiệu kết thúc nộp bài
  // ---------------------------------------------------------------------------
  function getPageText() {
    const doc = getDoc();
    const body = doc && doc.body;
    if (!body) return '';
    try {
      if (typeof body.innerText === 'string' && body.innerText) return normText(body.innerText);
      return normText(body.textContent || '');
    } catch (_err) {
      return '';
    }
  }

  function capturePageBaseline() {
    const lower = getPageText().toLowerCase();
    return { hasComplete: lower.includes('hoàn thành'), hasEnd: lower.includes('kết thúc') };
  }

  function textSnippet(text, index, length) {
    if (index < 0) return '';
    const start = Math.max(0, index - 60);
    const end = Math.min(text.length, index + length + 80);
    return text.slice(start, end).trim();
  }

  function detectResultSignals(baseline, confirmModalEl) {
    const base = baseline || { hasComplete: false, hasEnd: false };
    const endModalSelectors = [
      '[id*="ModalEndTest"]', '[id*="idModalEndTest"]', '[id*="modalEndTest"]',
      '[id*="modal-end-test"]', '[id*="ModalEndtest"]'
    ];
    for (const selector of endModalSelectors) {
      for (const el of queryAll(selector)) {
        if (isVisible(el)) {
          return { found: true, text: normText(el.textContent).slice(0, 300) };
        }
      }
    }
    const pageText = getPageText();
    if (pageText) {
      const lower = pageText.toLowerCase();
      const strong = ['nộp bài thành công', 'đang chấm điểm'];
      for (const phrase of strong) {
        const idx = lower.indexOf(phrase);
        if (idx >= 0) return { found: true, text: textSnippet(pageText, idx, phrase.length) };
      }
      if (!base.hasComplete) {
        const idx = lower.indexOf('hoàn thành');
        if (idx >= 0) return { found: true, text: textSnippet(pageText, idx, 'hoàn thành'.length) };
      }
      if (!base.hasEnd) {
        const idx = lower.indexOf('kết thúc');
        if (idx >= 0) return { found: true, text: textSnippet(pageText, idx, 'kết thúc'.length) };
      }
    }
    for (const modal of collectModalElements()) {
      if (!isVisible(modal)) continue;
      if (confirmModalEl && (modal === confirmModalEl
        || (typeof confirmModalEl.contains === 'function' && confirmModalEl.contains(modal)))) {
        continue;
      }
      const modalLower = lowerText(modal.textContent);
      if (/nộp bài thành công|đang chấm điểm|hoàn thành|kết thúc/.test(modalLower)) {
        return { found: true, text: normText(modal.textContent).slice(0, 300) };
      }
    }
    return { found: false, text: '' };
  }

  async function readDoneMarker(testId, userId) {
    if (!testId || userId === null || userId === undefined || userId === '') return false;
    try {
      const idb = getIndexedDB();
      if (!idb) return false;
      const storeName = (ES.IDB && ES.IDB.storeState) || 'exam-state';
      const value = await ES.readIdbValue(idb, storeName, 'done' + String(testId) + String(userId));
      return value !== null && value !== undefined && value !== false && value !== '';
    } catch (_err) {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Handler: PING
  // ---------------------------------------------------------------------------
  function handlePing() {
    const route = refreshRoute();
    return {
      ok: true,
      action: M.PING,
      route: publicRoute(route),
      debugMonitor: isDebugMonitor(),
      version: readManifestVersion()
    };
  }

  // ---------------------------------------------------------------------------
  // Handler: GET_STATE
  // ---------------------------------------------------------------------------
  async function handleGetState() {
    const route = refreshRoute();
    const isDoing = route.kind === 'doing';
    let timing = null;
    let testInfo = null;
    if (isDoing && route.testId) {
      const info = await fetchTestInfo(route.testId, { force: false });
      timing = computeTiming(info, route);
      testInfo = summarizeTestInfo(info);
    }

    let hasSnapshot = false;
    let snapshotSource = null;
    let questionCount = 0;
    let entry = null;
    if (state.cachedSnapshot && state.cachedSnapshot.snapshot
      && Array.isArray(state.cachedSnapshot.snapshot.questions)
      && state.cachedSnapshot.snapshot.questions.length > 0) {
      entry = state.cachedSnapshot;
    }
    if (isDoing && route.testId && (!entry || entry.source !== 'idb')) {
      const idbEntry = await ensureIdbSnapshot(route.testId);
      if (idbEntry) entry = idbEntry;
    }
    if (isDoing && route.testId && (!entry || (entry.source !== 'idb' && entry.source !== 'api'))) {
      const apiEntry = await ensureApiSnapshot(route.testId);
      if (apiEntry) entry = apiEntry;
    }
    if (entry) {
      hasSnapshot = true;
      snapshotSource = entry.source || 'dom';
      questionCount = entry.snapshot.questions.length;
    } else if (isDoing) {
      const domSnap = extractDomSnapshot();
      if (domSnap && domSnap.questions.length > 0) {
        hasSnapshot = true;
        snapshotSource = 'dom';
        questionCount = domSnap.questions.length;
      }
    }

    return {
      ok: true,
      action: M.GET_STATE,
      route: publicRoute(route),
      debugMonitor: isDebugMonitor(),
      hasSnapshot,
      snapshotSource,
      questionCount,
      savedCount: countChecked(),
      totalDomQuestions: totalQuestionsInDom(),
      timing,
      testInfo,
      blockers: getBlockers(),
      error: null
    };
  }

  // ---------------------------------------------------------------------------
  // Handler: GET_SNAPSHOT
  // ---------------------------------------------------------------------------
  async function handleGetSnapshot(message) {
    const route = refreshRoute();
    const msgTestId = message && message.testId !== undefined && message.testId !== null && message.testId !== ''
      ? String(message.testId)
      : null;
    const routeTestId = route.testId !== undefined && route.testId !== null ? String(route.testId) : null;
    if (msgTestId && routeTestId && msgTestId !== routeTestId) {
      return fail(M.GET_SNAPSHOT, 'Sai testId');
    }
    const testId = routeTestId || msgTestId || (state.testId ? String(state.testId) : null);
    if (!testId) return fail(M.GET_SNAPSHOT, 'Chưa có testId');

    const idbEntry = await readIdbSnapshot(testId);
    if (idbEntry) {
      if (!state.testId || String(state.testId) === testId) state.cachedSnapshot = idbEntry;
      return {
        ok: true,
        action: M.GET_SNAPSHOT,
        testId,
        snapshot: idbEntry.snapshot,
        meta: idbEntry.meta,
        source: 'idb'
      };
    }

    const apiEntry = await ensureApiSnapshot(testId);
    if (apiEntry) {
      return {
        ok: true,
        action: M.GET_SNAPSHOT,
        testId,
        snapshot: apiEntry.snapshot,
        meta: apiEntry.meta,
        source: 'api'
      };
    }

    const domSnapshot = extractDomSnapshot();
    if (domSnapshot && domSnapshot.questions.length > 0) {
      if (!domSnapshot.testId) domSnapshot.testId = testId;
      const meta = { key: null, urlDoing: null, ts: null };
      if (!state.testId || String(state.testId) === testId) {
        if (!state.cachedSnapshot || (state.cachedSnapshot.source !== 'idb' && state.cachedSnapshot.source !== 'api')) {
          state.cachedSnapshot = { testId, snapshot: domSnapshot, meta, source: 'dom' };
        }
      }
      return {
        ok: true,
        action: M.GET_SNAPSHOT,
        testId,
        snapshot: domSnapshot,
        meta,
        source: 'dom'
      };
    }

    if (state.cachedSnapshot && state.cachedSnapshot.snapshot
      && Array.isArray(state.cachedSnapshot.snapshot.questions)
      && state.cachedSnapshot.snapshot.questions.length > 0
      && String(state.cachedSnapshot.testId) === testId) {
      return {
        ok: true,
        action: M.GET_SNAPSHOT,
        testId,
        snapshot: state.cachedSnapshot.snapshot,
        meta: state.cachedSnapshot.meta,
        source: state.cachedSnapshot.source || 'dom'
      };
    }

    return fail(M.GET_SNAPSHOT, 'Chưa có đề trong IndexedDB/API/DOM (bài chưa bắt đầu hoặc đang tải)');
  }

  // ---------------------------------------------------------------------------
  // FILL_ANSWERS: chuẩn hoá + chọn radio DOM thật
  // ---------------------------------------------------------------------------
  function cleanIdOption(value) {
    if (value === null || value === undefined || value === '') return null;
    return value;
  }

  function toValidIndex(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) return null;
    return n;
  }

  function cleanLetter(value) {
    if (value === null || value === undefined) return null;
    const s = String(value).trim();
    if (!/^[A-Za-z]$/.test(s)) return null;
    return s.toUpperCase();
  }

  function optionIndex(opt) {
    if (!opt) return null;
    const raw = opt.index;
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  function normalizeAnswerItems(message, snapshot) {
    const payload = message && typeof message === 'object' ? message : {};
    const rawItems = [];
    if (Array.isArray(payload.answers) && payload.answers.length > 0) {
      for (const item of payload.answers) {
        if (item === null || item === undefined) continue;
        if (typeof item === 'object' && !Array.isArray(item)) rawItems.push(item);
      }
    } else if (payload.byStepId && typeof payload.byStepId === 'object' && !Array.isArray(payload.byStepId)) {
      for (const key of Object.keys(payload.byStepId)) {
        const value = payload.byStepId[key];
        if (value === null || value === undefined || value === '') continue;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          rawItems.push(Object.assign({}, value, { stepId: key }));
        } else {
          rawItems.push({ stepId: key, idOption: value });
        }
      }
    }
    const byStep = new Map();
    const questions = snapshot && Array.isArray(snapshot.questions) ? snapshot.questions : [];
    for (const q of questions) {
      if (q && q.stepId !== undefined && q.stepId !== null && q.stepId !== '') {
        byStep.set(String(q.stepId), q);
      }
    }
    return rawItems.map(item => resolveAnswerItem(item, byStep));
  }

  function resolveAnswerItem(item, byStep) {
    const src = item && typeof item === 'object' ? item : {};
    const hasStep = src.stepId !== undefined && src.stepId !== null && String(src.stepId) !== '';
    const stepId = hasStep ? String(src.stepId) : '';
    let idOption = cleanIdOption(src.idOption);
    let index = toValidIndex(src.index);
    let letter = cleanLetter(src.letter);
    const question = stepId ? (byStep.get(stepId) || null) : null;
    const options = question && Array.isArray(question.options) ? question.options : [];

    if (letter) {
      let opt = null;
      for (const candidate of options) {
        if (candidate && typeof candidate.label === 'string'
          && candidate.label.trim().toUpperCase() === letter) {
          opt = candidate;
          break;
        }
      }
      if (!opt) {
        const letterIdx = letter.charCodeAt(0) - 65;
        if (letterIdx >= 0 && letterIdx < options.length) opt = options[letterIdx];
      }
      if (opt) {
        if (idOption === null) idOption = cleanIdOption(opt.idOption);
        if (index === null) index = optionIndex(opt);
      }
      if (index === null) {
        const letterIdx = letter.charCodeAt(0) - 65;
        if (letterIdx >= 0) index = letterIdx;
      }
    }

    if (index !== null && index < options.length) {
      const opt = options[index];
      if (opt) {
        if (idOption === null) idOption = cleanIdOption(opt.idOption);
        if (!letter) letter = cleanLetter(opt.label);
      }
    }

    if (idOption !== null && options.length > 0) {
      for (const opt of options) {
        if (opt && opt.idOption !== undefined && opt.idOption !== null
          && String(opt.idOption) === String(idOption)) {
          if (index === null) index = optionIndex(opt);
          if (!letter) letter = cleanLetter(opt.label);
          break;
        }
      }
    }

    if (!letter && index !== null && index < 26) letter = String.fromCharCode(65 + index);
    return {
      stepId,
      hasStep,
      idOption,
      index,
      letter,
      number: question && question.number !== undefined && question.number !== null ? question.number : null
    };
  }

  function radioIdCandidates(radio) {
    const out = [];
    if (!radio) return out;
    try {
      if (radio.value !== undefined && radio.value !== null && radio.value !== ''
        && String(radio.value) !== 'on') {
        out.push(String(radio.value));
      }
    } catch (_err) { /* ignore */ }
    try {
      if (typeof radio.getAttribute === 'function') {
        for (const attr of ['data-option-id', 'data-id-option', 'data-optionid', 'option-id', 'data-id']) {
          const value = radio.getAttribute(attr);
          if (value !== null && value !== undefined && value !== '') out.push(String(value));
        }
      }
    } catch (_err) { /* ignore */ }
    try {
      if (radio.dataset) {
        if (radio.dataset.optionId !== undefined) out.push(String(radio.dataset.optionId));
        if (radio.dataset.idOption !== undefined) out.push(String(radio.dataset.idOption));
      }
    } catch (_err) { /* ignore */ }
    try {
      let id = '';
      if (typeof radio.id === 'string' && radio.id) id = radio.id;
      else if (typeof radio.getAttribute === 'function') id = radio.getAttribute('id') || '';
      if (id) out.push('__id__:' + id);
    } catch (_err) { /* ignore */ }
    return out;
  }

  function radioMatchesId(radio, idOption) {
    if (!radio || idOption === null || idOption === undefined) return false;
    const wanted = String(idOption);
    for (const candidate of radioIdCandidates(radio)) {
      if (candidate.startsWith('__id__:')) {
        const id = candidate.slice(7);
        if (id === wanted || id.includes('-' + wanted) || id.endsWith('_' + wanted)) return true;
      } else if (candidate === wanted) {
        return true;
      }
    }
    return false;
  }

  function findRadioByIdOption(radios, idOption) {
    for (const radio of radios) {
      if (radioMatchesId(radio, idOption)) return radio;
    }
    return null;
  }

  function pickRadio(radios, item) {
    let index = item.index;
    const idOption = item.idOption;
    if (index !== null && index >= 0 && index < radios.length) {
      let radio = radios[index];
      if (idOption !== null && !radioMatchesId(radio, idOption)) {
        const byId = findRadioByIdOption(radios, idOption);
        if (byId) {
          radio = byId;
          index = radios.indexOf(byId);
        }
      }
      return { radio, index };
    }
    if (idOption !== null) {
      const byId = findRadioByIdOption(radios, idOption);
      if (byId) return { radio: byId, index: radios.indexOf(byId) };
    }
    return { radio: null, index: null };
  }

  async function waitForDomRadios(timeoutMs) {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    for (;;) {
      const doc = getDoc();
      if (doc && queryAll('[id^="step-"] input[type="radio"]', doc).length > 0) return true;
      if (Date.now() >= deadline) return false;
      await sleep(200);
    }
  }

  // Một lần thao tác trên radio DOM; trả record cùng shape với results cũ.
  function fillItemOnce(doc, item) {
    const base = {
      stepId: item.hasStep ? item.stepId : null,
      number: item.number,
      index: item.index,
      idOption: item.idOption,
      letter: item.letter
    };
    if (!item.hasStep) {
      return { ...base, status: 'not_found', message: 'Thiếu stepId' };
    }
    const block = doc ? findStepBlock(doc, item.stepId) : null;
    if (!block) return { ...base, status: 'not_found' };
    const radios = getRadios(block);
    if (radios.length === 0) {
      return { ...base, status: 'no_option', message: 'Câu hỏi không có radio' };
    }
    const picked = pickRadio(radios, item);
    if (!picked.radio) {
      return { ...base, status: 'no_option', message: 'Không xác định được lựa chọn' };
    }
    const radio = picked.radio;
    const resolvedLetter = item.letter
      || (picked.index >= 0 && picked.index < 26 ? String.fromCharCode(65 + picked.index) : null);
    let status = 'clicked';
    let errorMessage = null;
    if (radio.checked === true) {
      status = 'already';
    } else {
      try {
        if (typeof radio.click === 'function') radio.click();
      } catch (clickErr) {
        errorMessage = clickErr && clickErr.message ? clickErr.message : String(clickErr);
      }
      if (radio.checked !== true) {
        const label = radio.closest ? radio.closest('label') : null;
        if (label && typeof label.click === 'function') {
          try { label.click(); } catch (_err) { /* ignore */ }
        }
      }
      if (radio.checked !== true) {
        try {
          radio.checked = true;
          if (typeof Event === 'function' && typeof radio.dispatchEvent === 'function') {
            radio.dispatchEvent(new Event('change', { bubbles: true }));
          }
        } catch (fallbackErr) {
          const msg = fallbackErr && fallbackErr.message ? fallbackErr.message : String(fallbackErr);
          errorMessage = errorMessage ? errorMessage + '; ' + msg : msg;
        }
      }
      status = radio.checked === true ? 'clicked' : 'error';
    }
    const record = {
      ...base,
      index: picked.index,
      idOption: item.idOption !== null ? item.idOption : null,
      letter: resolvedLetter,
      status
    };
    if (status === 'error') record.message = errorMessage || 'Không chọn được radio';
    return record;
  }

  // Đọc lại DOM sau khi điền để chắc chắn lựa chọn thực sự được giữ (Angular re-render có thể ghi đè).
  function verifyItemChecked(doc, item) {
    if (!doc || !item || !item.hasStep) return { ok: false, reason: 'step_not_found' };
    const block = findStepBlock(doc, item.stepId);
    if (!block) return { ok: false, reason: 'step_not_found' };
    const radios = getRadios(block);
    if (radios.length === 0) return { ok: false, reason: 'no_option' };
    const picked = pickRadio(radios, item);
    if (!picked.radio) return { ok: false, reason: 'radio_not_found' };
    return picked.radio.checked === true
      ? { ok: true, reason: null }
      : { ok: false, reason: 'not_checked' };
  }

  async function handleFillAnswers(message) {
    const route = refreshRoute();
    if (route.kind !== 'doing') return fail(M.FILL_ANSWERS, 'Chưa vào trang làm bài');
    const routeTestId = route.testId !== undefined && route.testId !== null ? String(route.testId) : null;
    const msgTestId = message && message.testId !== undefined && message.testId !== null && message.testId !== ''
      ? String(message.testId)
      : null;
    if (msgTestId && msgTestId !== routeTestId) return fail(M.FILL_ANSWERS, 'Sai testId');
    const testId = routeTestId;
    if (!testId) return fail(M.FILL_ANSWERS, 'Chưa có testId');

    const testInfo = await fetchTestInfo(testId, { force: true });
    const timing = computeTiming(testInfo, route);
    if (timing && (timing.gateReason === 'expired' || timing.canAutoSubmitDue)) {
      return fail(M.FILL_ANSWERS, 'Đã hết giờ, không điền được', { timing });
    }

    let snapshot = state.cachedSnapshot && state.cachedSnapshot.testId === testId
      ? state.cachedSnapshot.snapshot
      : null;
    if (!snapshot) {
      const idbEntry = await readIdbSnapshot(testId);
      if (idbEntry) {
        if (!state.testId || state.testId === testId) state.cachedSnapshot = idbEntry;
        snapshot = idbEntry.snapshot;
      }
    }
    if (!snapshot) {
      const apiEntry = await ensureApiSnapshot(testId, { force: false });
      if (apiEntry) snapshot = apiEntry.snapshot;
    }

    const items = normalizeAnswerItems(message, snapshot);
    const records = items.map(item => ({
      stepId: item.hasStep ? item.stepId : null,
      number: item.number,
      index: item.index,
      idOption: item.idOption,
      letter: item.letter,
      status: 'pending',
      attempts: 0,
      message: null
    }));

    await waitForDomRadios(FILL_READY_WAIT_MS);

    const mergeRecord = (target, record) => {
      target.status = record.status;
      if (record.index !== null && record.index !== undefined) target.index = record.index;
      if (record.idOption !== null && record.idOption !== undefined) target.idOption = record.idOption;
      if (record.letter) target.letter = record.letter;
      target.message = record.message || null;
    };

    // Điền theo pass: câu lỗi (DOM chưa sẵn sàng / click hụt) được thử lại tối đa FILL_RETRY_PASSES.
    let pending = items.map((_item, idx) => idx);
    for (let pass = 0; pass < FILL_RETRY_PASSES && pending.length > 0; pass++) {
      if (pass > 0) await sleep(FILL_RETRY_PAUSE_MS);
      const nextPending = [];
      for (let p = 0; p < pending.length; p++) {
        const idx = pending[p];
        const item = items[idx];
        const target = records[idx];
        target.attempts += 1;
        let record;
        try {
          record = fillItemOnce(getDoc(), item);
        } catch (err) {
          record = {
            stepId: item.hasStep ? item.stepId : null,
            number: item.number,
            index: item.index,
            idOption: item.idOption,
            letter: item.letter,
            status: 'error',
            message: err && err.message ? err.message : String(err)
          };
        }
        mergeRecord(target, record);
        if (target.status !== 'clicked' && target.status !== 'already') nextPending.push(idx);
        if (p < pending.length - 1) await sleep(120);
      }
      pending = nextPending;
    }
    if (items.length > 0) await sleep(500);

    // Xác minh lại từng câu đã thao tác: radio đúng có thực sự đang checked trên DOM.
    let verified = 0;
    for (let idx = 0; idx < items.length; idx++) {
      const target = records[idx];
      if (target.status !== 'clicked' && target.status !== 'already') continue;
      let check = null;
      try { check = verifyItemChecked(getDoc(), items[idx]); } catch (_err) { check = null; }
      if (check && check.ok === false && check.reason !== 'step_not_found') {
        target.status = 'verify_failed';
        target.message = `Không xác nhận được lựa chọn trên DOM (${check.reason})`;
        continue;
      }
      if (check === null || check.ok === true) verified += 1;
    }

    const results = records.map(record => {
      const out = {
        stepId: record.stepId,
        number: record.number,
        index: record.index,
        idOption: record.idOption,
        letter: record.letter,
        status: record.status === 'pending' ? 'error' : record.status,
        attempts: record.attempts
      };
      if (record.message) out.message = record.message;
      return out;
    });

    const checkedCount = countChecked();
    const snapQuestionCount = state.cachedSnapshot && state.cachedSnapshot.snapshot
      && Array.isArray(state.cachedSnapshot.snapshot.questions)
      ? state.cachedSnapshot.snapshot.questions.length
      : 0;
    const total = snapQuestionCount || totalQuestionsInDom() || results.length;
    const response = {
      ok: true,
      action: M.FILL_ANSWERS,
      testId,
      results,
      verified,
      attempted: items.length,
      checkedCount,
      total,
      timing
    };
    if (results.length === 0) response.warning = 'Không có câu nào để điền';
    else if (results.every(r => r.status === 'not_found')) {
      response.warning = 'Không tìm thấy câu hỏi nào trên trang (DOM chưa sẵn sàng?)';
    }
    return response;
  }

  // ---------------------------------------------------------------------------
  // Handler: CHECK_SUBMIT
  // ---------------------------------------------------------------------------
  async function handleCheckSubmit() {
    const route = refreshRoute();
    let timing = null;
    if (route.kind === 'doing' && route.testId) {
      const info = await fetchTestInfo(route.testId, { force: true });
      timing = computeTiming(info, route);
    }
    return {
      ok: true,
      action: M.CHECK_SUBMIT,
      timing,
      canSubmitNow: !!(timing && timing.canSubmitNow),
      submitButtonFound: !!findSubmitButton(),
      blockers: getBlockers()
    };
  }

  // ---------------------------------------------------------------------------
  // API fallback nộp bài: đọc file đáp án đã lưu (S3) + PUT receive/answer.
  // Chỉ dùng khi không thao tác được nút/modal trên DOM; đã qua cổng thời gian.
  // ---------------------------------------------------------------------------
  async function fetchSavedAnswerFile(info) {
    const url = info && typeof info.fileAnswerUser === 'string' ? info.fileAnswerUser.trim() : '';
    if (!url) return { ok: false, error: 'Thiếu fileAnswerUser' };
    if (typeof fetch !== 'function') return { ok: false, error: 'Không có fetch' };
    try {
      const res = await withTimeout(fetch(url, { method: 'GET', credentials: 'omit' }), 8000);
      if (!res || !res.ok) return { ok: false, error: 'Không đọc được file đáp án trên máy chủ' };
      const data = await withTimeout(res.json(), 8000);
      if (!data || typeof data !== 'object') return { ok: false, error: 'File đáp án không hợp lệ' };
      return { ok: true, data };
    } catch (_err) {
      return { ok: false, error: 'Lỗi đọc file đáp án trên máy chủ' };
    }
  }

  function readSubmitStatus(json) {
    if (!json || typeof json !== 'object') return undefined;
    if (json.status !== undefined && json.status !== null) return json.status;
    const nested = json.data && typeof json.data === 'object' ? json.data : null;
    if (!nested) return undefined;
    if (nested.status !== undefined && nested.status !== null) return nested.status;
    const inner = nested.data && typeof nested.data === 'object' ? nested.data : null;
    if (!inner) return undefined;
    return inner.status;
  }

  async function submitViaApi(testId, info, timing) {
    const token = readToken();
    if (!token) return { ok: false, error: 'Chưa đăng nhập: không tìm thấy token' };
    if (typeof fetch !== 'function') return { ok: false, error: 'Không có fetch' };
    const answerRes = await fetchSavedAnswerFile(info);
    if (!answerRes.ok) return { ok: false, error: answerRes.error };
    const serverRaw = Number(info && info.serverTime);
    const nowSec = Number.isFinite(serverRaw) && serverRaw > 0
      ? Math.floor(serverRaw)
      : Math.floor(Date.now() / 1000);
    const payload = ES.buildSubmitPayload(info, answerRes.data, nowSec);
    if (!payload) return { ok: false, error: 'Không tạo được payload nộp bài' };
    let res = null;
    let json = null;
    try {
      res = await withTimeout(fetch(
        `${ES.EXAM_API_BASE}/school-online/exam/test/receive/answer`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload),
          credentials: 'omit'
        }
      ), 15000);
      if (res) {
        try { json = await res.json(); } catch (_err) { json = null; }
      }
    } catch (_err) {
      return { ok: false, error: 'Lỗi gọi API nộp bài' };
    }
    if (!res) return { ok: false, error: 'Hết thời gian chờ API nộp bài' };
    const status = readSubmitStatus(json);
    if (res.ok && ES.isSubmitSuccessStatus(status)) {
      let submittedCount = 0;
      for (const item of payload.data) {
        if (item && item.stepId !== undefined && item.stepId !== null && item.stepId !== '') submittedCount++;
      }
      return { ok: true, serverStatus: status, submittedCount };
    }
    const statusText = status !== undefined && status !== null ? ` / status ${status}` : '';
    return { ok: false, error: `API nộp bài trả về HTTP ${res.status}${statusText}` };
  }

  async function clickSubmitWithTimeout(timeoutMs) {
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    let lastReason = null;
    for (;;) {
      const btn = findSubmitButton();
      if (btn) {
        const text = normText(btn.textContent) || 'Nộp bài';
        try {
          btn.click();
          return { ok: true, text };
        } catch (err) {
          lastReason = err && err.message ? err.message : String(err);
        }
      } else {
        lastReason = 'submit_button_not_found';
      }
      if (Date.now() >= deadline) break;
      await sleep(200);
    }
    return {
      ok: false,
      error: `Không tìm thấy nút "Nộp bài" khả dụng${lastReason ? ` (${lastReason})` : ''}`
    };
  }

  async function clickConfirmWithTimeout(timeoutMs) {
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    let lastReason = null;
    for (;;) {
      const btn = findConfirmButton(findSubmitButton());
      if (btn) {
        const text = normText(btn.textContent) || 'Xác nhận';
        try {
          btn.click();
          return { ok: true, text };
        } catch (err) {
          lastReason = err && err.message ? err.message : String(err);
        }
      } else {
        lastReason = 'confirm_button_not_found';
      }
      if (Date.now() >= deadline) break;
      await sleep(150);
    }
    return {
      ok: false,
      error: `Không tìm thấy nút xác nhận nộp bài${lastReason ? ` (${lastReason})` : ''}`
    };
  }

  // ---------------------------------------------------------------------------
  // Handler: SUBMIT
  // Nguồn xác nhận duy nhất là test/info status=2 (qua ES.runSubmitFlow).
  // Bấm nút Nộp → nếu có modal thì bấm xác nhận → poll test/info; thử bấm lại mỗi retryMs
  // tới totalWaitMs. Không đòi modal xác nhận; DOM/route/IDB chỉ là gợi ý chẩn đoán.
  // ---------------------------------------------------------------------------
  async function handleSubmit(message) {
    const route = refreshRoute();
    if (route.kind !== 'doing') return fail(M.SUBMIT, 'Chưa vào trang làm bài');
    const routeTestId = route.testId !== undefined && route.testId !== null ? String(route.testId) : null;
    const msgTestId = message && message.testId !== undefined && message.testId !== null && message.testId !== ''
      ? String(message.testId)
      : null;
    if (msgTestId && routeTestId && msgTestId !== routeTestId) return fail(M.SUBMIT, 'Sai testId');
    const testId = routeTestId;
    if (!testId) return fail(M.SUBMIT, 'Chưa có testId');
    if (state.isSubmitting) return fail(M.SUBMIT, 'Đang nộp...');

    state.isSubmitting = true;
    try {
      const info = await fetchTestInfo(testId, { force: true });
      const timing = computeTiming(info, route);
      if (!timing) return fail(M.SUBMIT, 'Chưa đủ điều kiện nộp', { timing: null });
      if (!timing.canSubmitNow) {
        const error = timing.gateReason === 'expired' ? 'Đã hết giờ' : 'Chưa đủ điều kiện nộp';
        return fail(M.SUBMIT, error, { timing, gateReason: timing.gateReason });
      }

      const apiFallback = async (reason, extra) => {
        const fallback = await submitViaApi(testId, info, timing);
        if (!fallback.ok) {
          return fail(M.SUBMIT, `${reason}: ${fallback.error}`, { ...(extra || {}), timing });
        }
        return {
          ok: true,
          action: M.SUBMIT,
          via: 'api',
          serverConfirmed: false,
          clicked: false,
          confirmed: false,
          message: `Đã nộp bài qua API (${reason})`,
          serverStatus: fallback.serverStatus,
          submittedCount: fallback.submittedCount,
          doneMarker: false,
          resultText: '',
          timing
        };
      };

      if (typeof ES.runSubmitFlow !== 'function') {
        return apiFallback('adapter thiếu runSubmitFlow');
      }

      const baseline = capturePageBaseline();
      const userId = readUserIdSafe();
      const logs = [];
      let doneHint = null;
      let lastDoneCheck = 0;
      let resultHintText = '';

      const probeCompletion = async () => {
        let routeNow = null;
        try { routeNow = refreshRoute(); } catch (_err) { routeNow = null; }
        if (routeNow && routeNow.kind !== 'doing') {
          return { completed: true, signal: `route:${routeNow.kind || 'other'}` };
        }
        try {
          const signal = detectResultSignals(baseline, null);
          if (signal && signal.found) {
            resultHintText = String(signal.text || '');
            return { completed: true, signal: 'dom:result-text' };
          }
        } catch (_err) { /* ignore */ }
        if (!doneHint && userId !== null) {
          const nowMs = Date.now();
          if (nowMs - lastDoneCheck >= 1000) {
            lastDoneCheck = nowMs;
            try {
              if (await readDoneMarker(testId, userId)) doneHint = 'IDB exam-state done marker';
            } catch (_err) { /* ignore */ }
          }
        }
        if (doneHint) return { completed: true, signal: doneHint };
        return { completed: false, signal: null };
      };

      const flow = await ES.runSubmitFlow({
        testId,
        timing,
        fetchTestInfo: async () => {
          const res = await fetchTestInfoStrict(testId);
          if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'Không gọi được test/info' };
          return { ok: true, data: res.info };
        },
        clickSubmit: timeoutMs => clickSubmitWithTimeout(timeoutMs),
        clickConfirm: timeoutMs => clickConfirmWithTimeout(timeoutMs),
        probeCompletion,
        readRoute: () => refreshRoute(),
        log: text => logs.push(String(text)),
        sleep
      });

      if (flow && flow.ok === true) {
        const latestInfo = flow.info || null;
        let latestTiming = null;
        if (latestInfo) {
          try { latestTiming = computeTiming(latestInfo, refreshRoute()); } catch (_err) { latestTiming = null; }
        }
        return {
          ok: true,
          action: M.SUBMIT,
          via: 'dom',
          serverConfirmed: true,
          signal: flow.signal || 'server:test/info',
          attempts: flow.attempts || 0,
          clicks: flow.clicks || 0,
          confirms: flow.confirms || 0,
          clicked: (flow.clicks || 0) > 0,
          confirmed: true,
          alreadySubmitted: !!flow.alreadySubmitted,
          summary: flow.summary || null,
          summaryText: ES.formatSubmissionSummary(flow.summary),
          testInfo: summarizeTestInfo(latestInfo),
          doneMarker: doneHint !== null,
          resultText: resultHintText,
          logs,
          timing: latestTiming || timing
        };
      }

      // Chỉ fallback API khi nút Nộp chưa từng bấm được (chưa có thao tác nào trên trang).
      // Nếu đã bấm mà server chưa xác nhận thì không gửi PUT lần nữa (tránh nộp chồng).
      if (!flow || !flow.clicks) {
        return apiFallback((flow && flow.error) || 'không bấm được nút Nộp bài', { stage: 'dom_submit_failed' });
      }
      const summaryText = flow.summary ? ES.formatSubmissionSummary(flow.summary) : '';
      const messageText = `${flow.error || 'server chưa xác nhận nộp bài'}${summaryText ? `; test/info: ${summaryText}` : ''}`;
      return fail(M.SUBMIT, messageText, {
        timing,
        attempts: flow.attempts || 0,
        clicks: flow.clicks || 0,
        confirms: flow.confirms || 0,
        summary: flow.summary || null,
        summaryText,
        testInfo: flow.info ? summarizeTestInfo(flow.info) : null,
        doneMarker: doneHint !== null,
        resultText: resultHintText,
        logs
      });
    } finally {
      state.isSubmitting = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Handler: CLEANUP_LOCAL (chỉ xoá recording / active session / cheating log)
  // ---------------------------------------------------------------------------
  function hasObjectStore(db, storeName) {
    try {
      const names = db.objectStoreNames;
      if (!names) return false;
      if (typeof names.contains === 'function') return names.contains(storeName);
      if (typeof names.length === 'number') return Array.prototype.indexOf.call(names, storeName) >= 0;
    } catch (_err) { /* ignore */ }
    return false;
  }

  function openExistingDb(indexedDBImpl, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!indexedDBImpl || typeof indexedDBImpl.open !== 'function') {
        resolve(null);
        return;
      }
      let settled = false;
      let timer = null;
      const finish = (err, db) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (err) reject(err);
        else resolve(db || null);
      };
      timer = setTimeout(() => finish(new Error('IndexedDB timeout')), timeoutMs || 3000);
      let request;
      try {
        request = indexedDBImpl.open((ES.IDB && ES.IDB.dbName) || 'exam-wasm');
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (!request) {
        finish(null, null);
        return;
      }
      request.onupgradeneeded = () => {
        try {
          if (request.transaction && typeof request.transaction.abort === 'function') {
            request.transaction.abort();
          }
        } catch (_err) { /* ignore */ }
        try {
          if (request.result && typeof request.result.close === 'function') request.result.close();
        } catch (_err) { /* ignore */ }
        finish(null, null);
      };
      request.onerror = () => finish(request.error instanceof Error ? request.error : new Error('IndexedDB error'));
      request.onblocked = () => finish(new Error('IndexedDB blocked'));
      request.onsuccess = () => {
        const db = request.result || null;
        if (settled) {
          if (db && typeof db.close === 'function') {
            try { db.close(); } catch (_err) { /* ignore */ }
          }
          return;
        }
        finish(null, db);
      };
    });
  }

  function deleteKeysByPrefix(db, storeName, prefix, timeoutMs) {
    return new Promise(resolve => {
      let settled = false;
      let removed = 0;
      let timer = null;
      const finish = count => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        resolve(Number.isFinite(count) && count > 0 ? count : 0);
      };
      timer = setTimeout(() => finish(removed), timeoutMs || 3000);
      try {
        if (!db || !hasObjectStore(db, storeName)) {
          finish(0);
          return;
        }
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const prefixText = String(prefix || '');
        const deleteOne = key => {
          try {
            const req = store.delete(key);
            if (req && typeof req === 'object') {
              req.onsuccess = () => { removed++; };
              req.onerror = () => {};
            } else {
              removed++;
            }
          } catch (_err) { /* ignore */ }
        };
        const handleKey = key => {
          let text = '';
          try { text = String(key); } catch (_err) { return; }
          if (text.startsWith(prefixText)) deleteOne(key);
        };
        if (typeof store.getAllKeys === 'function') {
          const req = store.getAllKeys();
          req.onsuccess = () => {
            const keys = Array.isArray(req.result) ? req.result : [];
            for (const key of keys) handleKey(key);
          };
          req.onerror = () => {};
        } else if (typeof store.openKeyCursor === 'function' || typeof store.openCursor === 'function') {
          const useKeyCursor = typeof store.openKeyCursor === 'function';
          const req = useKeyCursor ? store.openKeyCursor() : store.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return;
            handleKey(cursor.key);
            try { cursor.continue(); } catch (_err) { /* ignore */ }
          };
          req.onerror = () => {};
        }
        tx.oncomplete = () => finish(removed);
        tx.onerror = () => finish(removed);
        tx.onabort = () => finish(removed);
      } catch (_err) {
        finish(removed);
      }
    });
  }

  function deleteKeyIfExists(db, storeName, key, timeoutMs) {
    return new Promise(resolve => {
      let settled = false;
      let existed = false;
      let timer = null;
      const finish = value => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        resolve(!!value);
      };
      timer = setTimeout(() => finish(false), timeoutMs || 3000);
      try {
        if (!db || !hasObjectStore(db, storeName)) {
          finish(false);
          return;
        }
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const req = typeof store.getKey === 'function' ? store.getKey(key) : store.get(key);
        req.onsuccess = () => {
          if (req.result !== undefined) {
            existed = true;
            try { store.delete(key); } catch (_err) { /* ignore */ }
          }
        };
        req.onerror = () => {};
        tx.oncomplete = () => finish(existed);
        tx.onerror = () => finish(false);
        tx.onabort = () => finish(false);
      } catch (_err) {
        finish(false);
      }
    });
  }

  async function handleCleanupLocal(message) {
    const payload = message && typeof message === 'object' ? message : {};
    const route = refreshRoute();
    const payloadTestId = payload.testId !== undefined && payload.testId !== null && payload.testId !== ''
      ? String(payload.testId)
      : null;
    const routeTestId = route.testId !== undefined && route.testId !== null && route.testId !== ''
      ? String(route.testId)
      : null;
    const testId = payloadTestId || routeTestId || (state.testId ? String(state.testId) : null);
    const payloadUserId = payload.userId !== undefined && payload.userId !== null && payload.userId !== ''
      ? String(payload.userId)
      : null;
    const detectedUserId = readUserIdSafe();
    const userId = payloadUserId || (detectedUserId !== null ? String(detectedUserId) : null);

    const removed = { recordings: 0, activeSession: false, cheatLog: false };

    let db = null;
    const idb = getIndexedDB();
    if (idb) {
      try { db = await openExistingDb(idb, 3000); } catch (_err) { db = null; }
    }
    try {
      if (db) {
        let recordingPrefix = 'recording_';
        if (userId && testId) recordingPrefix = String(ES.RECORDING_PREFIX(userId, testId));
        else if (userId) recordingPrefix = 'recording_' + userId + '_';
        try {
          removed.recordings = await deleteKeysByPrefix(
            db, (ES.IDB && ES.IDB.storeRecording) || 'session-recordings', recordingPrefix, 3000
          );
        } catch (_err) { removed.recordings = 0; }
        if (userId && testId) {
          try {
            removed.cheatLog = await deleteKeyIfExists(
              db, (ES.IDB && ES.IDB.storeState) || 'exam-state',
              String(ES.CHEAT_LOG_KEY(userId, testId)), 3000
            );
          } catch (_err) { removed.cheatLog = false; }
        }
      }
    } finally {
      if (db && typeof db.close === 'function') {
        try { db.close(); } catch (_err) { /* ignore */ }
      }
    }

    try {
      const ls = getLocalStorage();
      if (ls && typeof ls.getItem === 'function' && typeof ls.removeItem === 'function') {
        const raw = ls.getItem(ACTIVE_SESSION_KEY);
        if (raw !== null && raw !== undefined && typeof raw === 'string' && raw !== '') {
          let shouldDelete = false;
          if (testId && raw.includes(testId)) shouldDelete = true;
          const fullPrefix = userId && testId ? String(ES.RECORDING_PREFIX(userId, testId)) : null;
          if (!shouldDelete && fullPrefix && raw.includes(fullPrefix)) shouldDelete = true;
          if (!shouldDelete) {
            try {
              const parsed = JSON.parse(raw);
              const candidates = [];
              const collect = obj => {
                if (!obj || typeof obj !== 'object') return;
                for (const key of ['testId', 'sessionId', 'id', 'key', 'recordingId', 'name']) {
                  if (typeof obj[key] === 'string' || typeof obj[key] === 'number') {
                    candidates.push(String(obj[key]));
                  }
                }
                if (obj.data && typeof obj.data === 'object') collect(obj.data);
              };
              collect(parsed);
              for (const candidate of candidates) {
                if (testId && candidate.includes(testId)) { shouldDelete = true; break; }
                if (fullPrefix && candidate.includes(fullPrefix)) { shouldDelete = true; break; }
                if (fullPrefix && candidate === fullPrefix) { shouldDelete = true; break; }
              }
            } catch (_err) { /* không phải JSON */ }
          }
          if (shouldDelete) {
            try {
              ls.removeItem(ACTIVE_SESSION_KEY);
              let after = null;
              try { after = ls.getItem(ACTIVE_SESSION_KEY); } catch (_err) { after = null; }
              removed.activeSession = after === null || after === undefined;
            } catch (_err) {
              removed.activeSession = false;
            }
          }
        }
      }
    } catch (_err) { /* ignore */ }

    return { ok: true, action: M.CLEANUP_LOCAL, removed };
  }

  // ---------------------------------------------------------------------------
  // Handler: START (GET /school-online/exam/test/start/<testId>)
  // Guard: route intro + confirm===true + test/info hợp lệ (isAccess/status/startTime/endTime)
  // ---------------------------------------------------------------------------
  async function handleStart(message) {
    const route = refreshRoute();
    const routeTestId = route.testId !== undefined && route.testId !== null && route.testId !== ''
      ? String(route.testId)
      : null;
    const msgTestId = message && message.testId !== undefined && message.testId !== null && message.testId !== ''
      ? String(message.testId)
      : null;
    if (msgTestId && routeTestId && msgTestId !== routeTestId) return fail(M.START, 'Sai testId');
    const testId = msgTestId || routeTestId;
    if (!testId) return fail(M.START, 'Chưa có testId');
    const doingPath = `/exam-school/doing/${encodeURIComponent(testId)}`;

    if (route.kind === 'doing') {
      return fail(M.START, 'Bài đã bắt đầu (đang ở trang làm bài) — không gọi /start lại.', {
        alreadyStarted: true,
        navigateTo: doingPath
      });
    }
    if (route.kind !== 'intro') {
      return fail(M.START, 'Chỉ bắt đầu được từ trang giới thiệu (/exam-school/<testId>).');
    }
    if (!message || message.confirm !== true) {
      return fail(M.START, 'Thiếu xác nhận bắt đầu (confirm=true).');
    }
    if (state.isStarting) return fail(M.START, 'Đang bắt đầu...');
    state.isStarting = true;
    try {
      const token = readToken();
      if (!token) return fail(M.START, 'Chưa đăng nhập: không tìm thấy token trong localStorage');
      if (typeof fetch !== 'function') return fail(M.START, 'fetch không khả dụng');

      const pre = await fetchTestInfoStrict(testId);
      if (!pre.ok) {
        return fail(M.START, `Không đọc được test/info trước khi bắt đầu: ${pre.error}`, { stage: 'pre_info' });
      }
      const guard = ES.evaluateStartGuard(pre.info, { testId });
      if (!guard.ok) {
        const extra = { guardReason: guard.reason, stage: 'guard' };
        if (guard.alreadyStarted) {
          extra.alreadyStarted = true;
          extra.navigateTo = guard.navigateTo;
        }
        return fail(M.START, guard.message || 'Không đủ điều kiện bắt đầu', extra);
      }

      let res = null;
      try {
        res = await withTimeout(fetch(
          `${ES.EXAM_API_BASE}/school-online/exam/test/start/${encodeURIComponent(testId)}`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            credentials: 'omit'
          }
        ), 20000);
      } catch (_err) {
        res = null;
      }
      if (!res) {
        return fail(M.START, 'Không gọi được API bắt đầu (lỗi mạng/timeout) — chưa chắc server đã tạo lượt; hãy tải lại trang giới thiệu để kiểm tra trước khi thử lại.', {
          stage: 'start_request',
          maybeStarted: true
        });
      }
      let startedJson = null;
      try { startedJson = await res.json(); } catch (_err) { startedJson = null; }
      const startedObj = startedJson && typeof startedJson === 'object' && !Array.isArray(startedJson)
        ? startedJson
        : null;
      const startMessage = startedObj && typeof startedObj.message === 'string' && startedObj.message.trim()
        ? startedObj.message.trim()
        : '';
      if (!res.ok) {
        return fail(
          M.START,
          startMessage ? `${startMessage} (HTTP ${res.status})` : `API bắt đầu trả HTTP ${res.status}`,
          { stage: 'start_http', status: res.status }
        );
      }
      if (startMessage) {
        return fail(M.START, startMessage, { stage: 'start_message', status: res.status });
      }
      if (!startedObj) {
        return fail(M.START, 'Có lỗi xảy ra khi bắt đầu, vui lòng liên hệ quản trị!', { stage: 'start_empty' });
      }

      // Giống app: sau start gọi lại test/info để lấy examId/startTime/serverTime mới nhất.
      const post = await fetchTestInfoStrict(testId);
      const infoAfter = post.ok ? post.info : null;
      const infoForTiming = infoAfter || startedObj;
      const examId = startedObj.examId || (infoAfter && infoAfter.examId);
      const serverTime = (infoAfter && infoAfter.serverTime) || startedObj.serverTime || 0;
      writeTimeStartLocal(testId, serverTime);
      state.configFail = null;

      if (!examId) {
        return fail(M.START, 'Đã gọi API bắt đầu nhưng phản hồi không có examId — kiểm tra lại trạng thái bài thi trên trang trước khi thử lại.', {
          stage: 'post_info',
          started: true
        });
      }

      const pseudoRoute = { kind: 'doing', testId, pathname: doingPath, isExamSchool: true };
      const timing = computeTiming(infoForTiming, pseudoRoute);
      const warnings = Array.isArray(guard.warnings) ? guard.warnings.slice() : [];
      if (post.ok === false) warnings.push('Không đọc lại được test/info sau khi bắt đầu — timing lấy từ phản hồi /start.');
      return {
        ok: true,
        action: M.START,
        testId,
        navigateTo: doingPath,
        timing,
        testInfo: summarizeTestInfo(infoForTiming),
        debugMonitor: isDebugMonitor(),
        warnings
      };
    } finally {
      state.isStarting = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Message dispatch
  // ---------------------------------------------------------------------------
  async function handleMessage(action, message) {
    switch (action) {
      case M.PING: return handlePing();
      case M.GET_STATE: return handleGetState();
      case M.GET_SNAPSHOT: return handleGetSnapshot(message);
      case M.FILL_ANSWERS: return handleFillAnswers(message);
      case M.CHECK_SUBMIT: return handleCheckSubmit();
      case M.SUBMIT: return handleSubmit(message);
      case M.CLEANUP_LOCAL: return handleCleanupLocal(message);
      case M.START: return handleStart(message);
      default: return fail(action, 'Không hỗ trợ action');
    }
  }

  function setupListener() {
    try {
      const chromeApi = globalThis.chrome;
      const runtime = chromeApi && chromeApi.runtime;
      if (!runtime || !runtime.onMessage || typeof runtime.onMessage.addListener !== 'function') return;
      runtime.onMessage.addListener((message, sender, sendResponse) => {
        let action = null;
        try {
          action = message && typeof message === 'object' ? message.action : null;
        } catch (_err) {
          action = null;
        }
        if (typeof action !== 'string' || !action.startsWith('EXAM_SCHOOL_')) return false;
        if (!KNOWN_ACTIONS.has(action)) return false;
        const respond = payload => {
          try {
            if (typeof sendResponse === 'function') sendResponse(payload);
          } catch (_err) { /* ignore */ }
        };
        Promise.resolve()
          .then(() => handleMessage(action, message))
          .then(result => {
            if (result && typeof result === 'object') respond(result);
            else respond(fail(action, 'Handler không trả về kết quả'));
          })
          .catch(err => {
            respond(fail(action, err && err.message ? err.message : String(err)));
          });
        return true;
      });
    } catch (_err) { /* ignore */ }
  }

  function startPolling() {
    try {
      if (typeof setInterval !== 'function') return;
      setInterval(() => {
        try {
          refreshRoute();
        } catch (_err) { /* ignore */ }
      }, 800);
      setInterval(() => {
        try {
          const route = state.route;
          const testId = state.testId;
          if (!route || route.kind !== 'doing' || !testId) return;
          if (state.cachedSnapshot && state.cachedSnapshot.source === 'idb'
            && state.cachedSnapshot.testId === testId) return;
          if (state.idbReadInFlight) return;
          state.idbReadInFlight = true;
          readIdbSnapshot(testId)
            .then(entry => {
              if (entry && state.testId === testId && state.route && state.route.kind === 'doing') {
                state.cachedSnapshot = entry;
              }
            })
            .catch(() => {})
            .then(() => { state.idbReadInFlight = false; });
        } catch (_err) { /* ignore */ }
      }, 1000);
    } catch (_err) { /* ignore */ }
  }

  refreshRoute();
  setupListener();
  startPolling();
})();
