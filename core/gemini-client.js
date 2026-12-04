(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.geminiClient = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const domUtils = typeof require === 'function'
    ? require('./dom-utils')
    : root.OnluyenKit?.domUtils;
  const promptBuilder = typeof require === 'function'
    ? require('./prompt-builder')
    : root.OnluyenKit?.promptBuilder;

  const PAID_MODELS = ['gemini-4-neon', 'gemini-4-hydrogen'];
  const FREE_MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash'];
  const GEMINI_V1BETA_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

  const STORE_PAID = 'onluyen_paid_keys';
  const STORE_FREE = 'onluyen_free_keys';
  const STORE_STATES = 'onluyen_key_states';

  async function imageFileToInlineData(file) {
    const dataMatch = String(file.src || '').match(/^data:(image\/[\w.+-]+)(;base64)?,([\s\S]*)$/i);
    if (dataMatch) {
      const data = dataMatch[2]
        ? dataMatch[3].replace(/\s+/g, '')
        : domUtils.bytesToBase64(new TextEncoder().encode(decodeURIComponent(dataMatch[3])));
      return { mimeType: domUtils.detectedImageMime(data, dataMatch[1]), data };
    }

    try {
      const response = await fetch(file.src, typeof window !== 'undefined' ? { credentials: 'include' } : undefined);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const data = domUtils.bytesToBase64(bytes);
      return { mimeType: domUtils.detectedImageMime(data, response.headers.get('content-type') || ''), data };
    } catch (pageError) {
      if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
        const pending = chrome.runtime.sendMessage({ action: 'OL_FETCH_IMAGE', url: file.src });
        const response = await (pending && typeof pending.then === 'function' ? pending : Promise.resolve(pending));
        if (response?.ok && response.data) {
          return {
            mimeType: domUtils.detectedImageMime(response.data, response.mimeType || ''),
            data: response.data
          };
        }
        throw new Error(response?.error || pageError.message);
      }
      throw pageError;
    }
  }

  async function prepareGeminiImageParts(questions, maxFiles = 30) {
    const files = promptBuilder.promptImageFiles(questions).slice(0, maxFiles);
    const parts = [];
    const failures = [];
    let totalBytes = 0;

    for (const file of files) {
      try {
        const inlineData = await imageFileToInlineData(file);
        const estimatedBytes = Math.floor(inlineData.data.length * 0.75);
        if (estimatedBytes > 7 * 1024 * 1024) throw new Error('ảnh lớn hơn 7 MB');
        if (totalBytes + estimatedBytes > 18 * 1024 * 1024) throw new Error('tổng ảnh vượt 18 MB');
        totalBytes += estimatedBytes;
        parts.push({
          text: `Ảnh ${file.filename} của CÂU ${file.question}${file.choiceLabels.length ? `, phương án ${file.choiceLabels.join(', ')}` : ', đề bài'}:`
        });
        parts.push({ inlineData });
      } catch (error) {
        failures.push(`${file.filename}: ${error.message}`);
      }
    }

    return { files, parts, failures, imageCount: parts.filter(p => p.inlineData).length };
  }

  function retryDelayMs(response, fallbackMs = 3600000) {
    const retryAfter = Number(response?.headers?.get?.('retry-after'));
    return Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 15 * 60 * 1000)
      : fallbackMs;
  }

  function buildGenerationConfig(model) {
    // Gemini 4 ignores/rejects custom sampling params and uses output budget for default high thinking.
    const isGemini4 = /^gemini-4/i.test(String(model || ''));
    return {
      ...(isGemini4 ? {} : { temperature: 0.1 }),
      maxOutputTokens: isGemini4 ? 65536 : 8192,
      responseMimeType: 'application/json'
    };
  }

  async function callGeminiApiRaw(apiKey, model, promptText, imageParts = []) {
    const url = `${GEMINI_V1BETA_BASE}/${encodeURIComponent(model)}:generateContent`;
    const body = {
      contents: [
        {
          role: 'user',
          parts: [{ text: promptText }, ...imageParts]
        }
      ],
      generationConfig: buildGenerationConfig(model)
    };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      const err = new Error(`HTTP ${response.status}: ${errText}`);
      err.status = response.status;
      err.isAuth = response.status === 401 || response.status === 403;
      err.isQuota = response.status === 429;
      err.isOverloaded = response.status === 503;
      err.isModelNotFound = response.status === 404;
      err.retryAfterMs = retryDelayMs(response, 60000);
      throw err;
    }

    const data = await response.json();
    const candidate = data.candidates?.[0];
    const text = candidate?.content?.parts?.map(part => part.text || '').join('') || '';
    if (!text) throw new Error('Gemini API không trả về nội dung text.');
    return text;
  }

  async function solveWithGeminiPool(promptText, imageParts = []) {
    const storage = await new Promise(res => chrome.storage.local.get([STORE_PAID, STORE_FREE, STORE_STATES], res));
    const paidKeys = storage[STORE_PAID] || [];
    const freeKeys = storage[STORE_FREE] || [];
    const keyStates = storage[STORE_STATES] || {};
    const now = Date.now();

    if (!paidKeys.length && !freeKeys.length) {
      throw new Error('Chưa cài đặt Gemini API Key. Hãy nhập Key trong tab Cài đặt API Key.');
    }

    const tryPool = async (keys, models, isPaid) => {
      for (const key of keys) {
        const preview = key.substring(0, 8) + '···' + key.slice(-4);
        const state = keyStates[preview] || { exhaustedAt: null, cooldownUntil: 0 };
        if ((state.cooldownUntil && now < state.cooldownUntil) || (state.exhaustedAt && now - state.exhaustedAt < 3600000)) {
          continue;
        }
        for (const model of models) {
          try {
            const rawText = await callGeminiApiRaw(key, model, promptText, imageParts);
            return { text: rawText, model, keyPreview: preview, isPaid };
          } catch (e) {
            if (e.isOverloaded || e.isModelNotFound) continue;
            if (e.isQuota || e.isAuth) {
              state.exhaustedAt = now;
              state.cooldownUntil = e.isAuth ? now + 24 * 3600000 : now + Math.max(e.retryAfterMs || 60000, 60000);
              keyStates[preview] = state;
              await new Promise(r => chrome.storage.local.set({ [STORE_STATES]: keyStates }, r));
              break;
            }
            throw e;
          }
        }
      }
      return null;
    };

    const paidResult = await tryPool(paidKeys, PAID_MODELS, true);
    if (paidResult) return paidResult;

    const freeResult = await tryPool(freeKeys, FREE_MODELS, false);
    if (freeResult) return freeResult;

    throw new Error('Tất cả API Key trong Pool đều đã hết Quota hoặc gặp lỗi. Vui lòng thêm Key mới hoặc thử lại sau.');
  }

  return {
    PAID_MODELS,
    FREE_MODELS,
    GEMINI_V1BETA_BASE,
    STORE_PAID,
    STORE_FREE,
    STORE_STATES,
    imageFileToInlineData,
    prepareGeminiImageParts,
    buildGenerationConfig,
    retryDelayMs,
    callGeminiApiRaw,
    solveWithGeminiPool
  };
});
