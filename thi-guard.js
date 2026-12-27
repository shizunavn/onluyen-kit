/**
 * thi-guard.js — content script document_start cho https://thi.onluyen.vn/*
 *
 * Đặt localStorage.debug_monitor = 'true' TRƯỚC khi Angular bootstrap
 * (cheatingLogService đọc giá trị này một lần lúc service khởi tạo).
 * Opt-out tường minh: chrome.storage.local['examSchool.settings'].debugMonitor === false
 * → khôi phục giá trị cũ ngay khi đọc được setting (async).
 *
 * Không gọi API, không đụng DOM, không log token/email, không ném lỗi.
 */
(function () {
  'use strict';

  try {
    globalThis.__ONLUYEN_THI_GUARD__ = true;
  } catch (_err) { /* ignore */ }

  var DEBUG_KEY = 'debug_monitor';
  var SETTINGS_KEY = 'examSchool.settings';

  var applied = false;
  var hadPrior = false;
  var priorValue = null;

  try {
    var storage = globalThis.localStorage;
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') return;

    var current = null;
    try {
      current = storage.getItem(DEBUG_KEY);
    } catch (_err) {
      current = null;
    }

    if (current !== 'true') {
      hadPrior = current !== null && current !== undefined;
      priorValue = current;
      try {
        storage.setItem(DEBUG_KEY, 'true');
        applied = true;
      } catch (_err) {
        applied = false;
      }
    } else {
      // Giá trị cũ đã 'true' → coi như prior để opt-out không xoá mất giá trị có sẵn
      hadPrior = true;
      priorValue = 'true';
      applied = true;
    }
  } catch (_err) {
    return;
  }

  if (!applied) return;

  var restorePrior = function () {
    try {
      var storage = globalThis.localStorage;
      if (!storage) return;
      if (hadPrior) {
        if (typeof storage.setItem === 'function') storage.setItem(DEBUG_KEY, String(priorValue));
      } else if (typeof storage.removeItem === 'function') {
        storage.removeItem(DEBUG_KEY);
      }
    } catch (_err) { /* ignore */ }
  };

  try {
    var chromeApi = globalThis.chrome;
    var local = chromeApi && chromeApi.storage && chromeApi.storage.local;
    if (!local || typeof local.get !== 'function') return;

    var handled = false;
    var handleResult = function (result) {
      if (handled) return;
      handled = true;
      try {
        var settings = result && typeof result === 'object' ? result[SETTINGS_KEY] : null;
        if (settings && typeof settings === 'object' && settings.debugMonitor === false) {
          restorePrior();
        }
      } catch (_err) { /* ignore */ }
    };

    var maybePromise = null;
    try {
      maybePromise = local.get(SETTINGS_KEY);
    } catch (_err) {
      maybePromise = null;
    }

    if (maybePromise && typeof maybePromise.then === 'function') {
      maybePromise.then(handleResult, function () { /* ignore */ });
    } else if (maybePromise && typeof maybePromise === 'object') {
      handleResult(maybePromise);
    } else {
      try {
        local.get(SETTINGS_KEY, handleResult);
      } catch (_err) { /* ignore */ }
    }
  } catch (_err) { /* ignore */ }
})();
