(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.domUtils = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function cleanText(value) {
    return String(value || '')
      .replace(/<\/?[A-Za-z][^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function isVisible(element) {
    if (typeof Element === 'undefined' || !(element instanceof Element)) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function testIdFromUrl(url) {
    try {
      const path = new URL(url || (typeof location !== 'undefined' ? location.href : ''), 'https://app.onluyen.vn').pathname;
      const match = path.match(/^\/(?:school\/test|tests)\/(?:(?:step|docx|history|result)\/)?([^/?#]+)/i)
        || path.match(/^\/practices\/([^/?#]+)/i);
      return match?.[1] || null;
    } catch (_error) {
      return null;
    }
  }

  function examStorageKey(url) {
    const id = testIdFromUrl(url);
    return id ? `onluyen_saved_db:${id}` : null;
  }

  function waitForNextMutationOrTick(ms) {
    if (ms <= 16 || typeof MutationObserver !== 'function' || typeof document === 'undefined') {
      return sleep(ms);
    }
    const target = document.body || document.documentElement;
    if (!target) return sleep(ms);
    return new Promise(resolve => {
      let settled = false;
      let timer = null;
      let mutTimer = null;
      let observer = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (mutTimer !== null) clearTimeout(mutTimer);
        if (observer) observer.disconnect();
        resolve();
      };
      try {
        observer = new MutationObserver(() => {
          if (settled || mutTimer !== null) return;
          mutTimer = setTimeout(finish, 8);
        });
        observer.observe(target, { childList: true, subtree: true, attributes: true, characterData: true });
      } catch (_error) {
        observer = null;
      }
      timer = setTimeout(finish, ms);
    });
  }

  async function waitForCondition(predicate, timeoutMs = 12000, intervalMs = 30, guard = () => true) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!guard()) return false;
      if (predicate()) return true;
      const waitMs = Math.min(intervalMs, Math.max(0, deadline - Date.now()));
      if (waitMs <= 0) break;
      await waitForNextMutationOrTick(waitMs);
    }
    return Boolean(guard() && predicate());
  }

  async function waitForConditionQuiet(predicate, {
    quietMs = 250,
    timeoutMs = 15000,
    intervalMs = 30,
    guard = () => true,
    immediateIf = null
  } = {}) {
    const deadline = Date.now() + timeoutMs;
    let confirmedAt = null;
    while (Date.now() < deadline) {
      if (!guard()) return null;
      const value = predicate();
      if (value) {
        if (immediateIf && immediateIf(value)) return value;
        if (confirmedAt === null) confirmedAt = Date.now();
        const remainingQuiet = Math.max(0, quietMs - 20) - (Date.now() - confirmedAt);
        if (remainingQuiet <= 0) return value;
        const waitMs = Math.min(intervalMs, remainingQuiet, Math.max(0, deadline - Date.now()));
        if (waitMs > 0) await waitForNextMutationOrTick(waitMs);
        continue;
      } else {
        confirmedAt = null;
      }
      const waitMs = Math.min(intervalMs, Math.max(0, deadline - Date.now()));
      if (waitMs <= 0) break;
      await waitForNextMutationOrTick(waitMs);
    }
    return null;
  }

  function createDebugLogger(storageKey = 'onluyen_bot_debug_log', maxLines = 400) {
    let lines = [];
    let loaded = false;
    let dirty = false;
    let flushTimer = null;
    let writeChain = Promise.resolve();

    function storageApi() {
      return typeof chrome !== 'undefined' && chrome?.storage?.local ? chrome.storage.local : null;
    }

    function readStorage() {
      const storage = storageApi();
      if (!storage) return Promise.resolve('');
      return new Promise(resolve => {
        try {
          storage.get([storageKey], data => {
            resolve(String(data?.[storageKey] || ''));
          });
        } catch (_error) {
          resolve('');
        }
      });
    }

    function writeStorage(text) {
      const storage = storageApi();
      if (!storage) return Promise.resolve();
      return new Promise(resolve => {
        let settled = false;
        const done = () => { if (!settled) { settled = true; resolve(); } };
        try {
          const maybePromise = storage.set({ [storageKey]: text }, done);
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(done, done);
          } else {
            setTimeout(done, 25);
          }
        } catch (_error) {
          done();
        }
      });
    }

    function enqueueWrite(fn) {
      writeChain = writeChain.then(fn, fn).catch(() => {});
      return writeChain;
    }

    async function ensureLoaded() {
      if (loaded) return;
      const existing = await readStorage();
      if (!loaded) {
        const storedLines = existing.split(/\r?\n/).filter(Boolean);
        lines = storedLines.concat(lines).slice(-maxLines);
        loaded = true;
      }
    }

    function flush() {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!dirty) return writeChain;
      dirty = false;
      return enqueueWrite(async () => {
        await ensureLoaded();
        await writeStorage(lines.slice(-maxLines).join('\n'));
      });
    }

    function clear() {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      lines = [];
      loaded = true;
      dirty = false;
      return enqueueWrite(() => writeStorage(''));
    }

    function log(text) {
      const line = `${new Date().toISOString()} ${text}`;
      lines.push(line);
      if (lines.length > maxLines) lines = lines.slice(-maxLines);
      dirty = true;
      if (flushTimer === null) {
        flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 150);
      }
      return writeChain;
    }

    async function begin(total) {
      await clear();
      log(`bắt đầu › tổng ${total} câu`);
      return flush();
    }

    async function read() {
      await flush();
      await writeChain;
      await ensureLoaded();
      if (lines.length) return lines.join('\n');
      return readStorage();
    }

    return { begin, log, read, clear, flush };
  }

  function normalizeImageSource(value, baseHref) {
    const source = String(value || '').trim();
    if (!source) return null;
    if (/^data:image\//i.test(source) || /^blob:/i.test(source)) return source;
    try {
      const base = baseHref || (typeof location !== 'undefined' ? location.href : 'https://app.onluyen.vn/');
      const absolute = new URL(source, base);
      return /^https?:$/i.test(absolute.protocol) ? absolute.href : null;
    } catch (_error) {
      return null;
    }
  }

  function uniqueImages(images) {
    const seen = new Set();
    return (images || []).filter(image => {
      if (!image?.src || seen.has(image.src)) return false;
      seen.add(image.src);
      return true;
    });
  }

  function imagesFromHtml(...htmlValues) {
    const images = [];
    for (const html of htmlValues.flat(Infinity)) {
      if (!html || typeof html !== 'string' || !/<img\b/i.test(html)) continue;
      if (typeof document !== 'undefined') {
        const template = document.createElement('template');
        template.innerHTML = html;
        for (const image of template.content.querySelectorAll('img')) {
          const src = normalizeImageSource(image.getAttribute('src') || image.getAttribute('data-src') || image.getAttribute('data-original'));
          if (src) images.push({ src, alt: cleanText(image.getAttribute('alt')) });
        }
      } else {
        const regex = /<img\b[^>]*?\b(?:src|data-src|data-original)\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi;
        for (const match of html.matchAll(regex)) {
          const raw = (match[1] ?? match[2] ?? '').replace(/&amp;/gi, '&');
          const src = normalizeImageSource(raw, 'https://app.onluyen.vn/');
          if (src) images.push({ src, alt: '' });
        }
      }
    }
    return uniqueImages(images);
  }

  function imagesFromRoot(root) {
    if (!root) return [];
    return uniqueImages([...root.querySelectorAll('.question-name img, .question-text img, .question-option img, .select-item img')]
      .map(image => ({
        src: normalizeImageSource(image.currentSrc || image.src || image.getAttribute('data-src') || image.getAttribute('data-original')),
        alt: cleanText(image.alt)
      }))
      .filter(image => image.src));
  }

  function choiceImages(root) {
    if (!root) return [];
    return uniqueImages([...root.querySelectorAll('img')].map(image => ({
      src: normalizeImageSource(image.currentSrc || image.getAttribute('src') || image.getAttribute('data-src') || image.getAttribute('data-original')),
      alt: cleanText(image.alt)
    })));
  }

  function imageMimeFromSource(source) {
    return String(source || '').match(/^data:(image\/[\w.+-]+)[;,]/i)?.[1]?.toLowerCase() || null;
  }

  function detectedImageMime(base64, declaredMime = '') {
    if (/^iVBOR/i.test(base64)) return 'image/png';
    if (/^\/9j\//i.test(base64)) return 'image/jpeg';
    if (/^R0lGOD/i.test(base64)) return 'image/gif';
    if (/^UklGR/i.test(base64)) return 'image/webp';
    return /^image\//i.test(declaredMime) ? declaredMime.toLowerCase() : 'image/png';
  }

  function imageExtension(image) {
    const base64 = String(image?.src || '').match(/^data:image\/[\w.+-]+;base64,([^\s]+)/i)?.[1] || '';
    if (/^iVBOR/i.test(base64)) return 'png';
    if (/^\/9j\//i.test(base64)) return 'jpg';
    if (/^R0lGOD/i.test(base64)) return 'gif';
    if (/^UklGR/i.test(base64)) return 'webp';
    const mime = imageMimeFromSource(image?.src);
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/webp') return 'webp';
    if (mime === 'image/gif') return 'gif';
    if (mime === 'image/svg+xml') return 'svg';
    try {
      const extension = new URL(image?.src).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg'].includes(extension)) return extension === 'jpeg' ? 'jpg' : extension;
    } catch (_error) {}
    return 'png';
  }

  const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'ogg', 'oga', 'wav', 'aac', 'flac', 'opus', 'weba'];

  function normalizeAudioSource(value, baseHref) {
    const source = String(value || '').trim();
    if (!source) return null;
    if (/^(?:https?:\/\/|blob:|data:audio\/)/i.test(source)) return source;
    try {
      const base = baseHref || (typeof location !== 'undefined' ? location.href : 'https://app.onluyen.vn/');
      const absolute = new URL(source, base);
      return /^https?:$/i.test(absolute.protocol) ? absolute.href : null;
    } catch (_error) {
      return null;
    }
  }

  function uniqueAudios(audios) {
    const seen = new Set();
    const result = [];
    for (const audio of audios || []) {
      const src = normalizeAudioSource(typeof audio === 'string' ? audio : audio?.src);
      if (!src || seen.has(src)) continue;
      seen.add(src);
      result.push({ src });
    }
    return result;
  }

  function isAudioSource(value) {
    return /\.(?:mp3|m4a|ogg|oga|wav|aac|flac|opus|weba)(?:$|[?#])/i.test(String(value || ''));
  }

  function audioFromValue(value) {
    if (!value) return [];
    if (typeof value === 'string') {
      const src = normalizeAudioSource(value);
      return src ? [{ src }] : [];
    }
    if (Array.isArray(value)) return uniqueAudios(value.flatMap(audioFromValue));
    if (typeof value === 'object') {
      const src = normalizeAudioSource(value.src || value.url || value.urlMedia || value.mediaUrl);
      return src ? [{ src }] : [];
    }
    return [];
  }

  function audioSrcFromTag(tag, kind = 'audio') {
    const match = tag.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const raw = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').replace(/&amp;/gi, '&');
    if (!raw) return null;
    if (kind === 'source') {
      const type = tag.match(/\btype\s*=\s*(?:"([^"]+)"|'([^']+)')/i)?.[1] || '';
      if (!/^audio\//i.test(type) && !isAudioSource(raw)) return null;
    }
    return normalizeAudioSource(raw);
  }

  function audiosFromHtml(...htmlValues) {
    const audios = [];
    for (const html of htmlValues.flat(Infinity)) {
      if (!html || typeof html !== 'string' || !/<(?:audio|source)\b/i.test(html)) continue;
      if (typeof document !== 'undefined') {
        const template = document.createElement('template');
        template.innerHTML = html;
        for (const audio of template.content.querySelectorAll('audio')) {
          for (const value of [audio.getAttribute('src'), audio.getAttribute('data-src'),
            ...[...audio.querySelectorAll('source')].map(source => source.getAttribute('src') || source.getAttribute('data-src'))]) {
            const src = normalizeAudioSource(value);
            if (src) audios.push({ src });
          }
        }
        for (const source of template.content.querySelectorAll('source')) {
          if (source.closest('audio')) continue;
          const raw = source.getAttribute('src') || source.getAttribute('data-src') || '';
          if (/^audio\//i.test(source.getAttribute('type') || '') || isAudioSource(raw)) {
            const src = normalizeAudioSource(raw);
            if (src) audios.push({ src });
          }
        }
      } else {
        for (const match of html.matchAll(/<audio\b[^>]*>/gi)) {
          const src = audioSrcFromTag(match[0]);
          if (src) audios.push({ src });
        }
        for (const match of html.matchAll(/<source\b[^>]*>/gi)) {
          const src = audioSrcFromTag(match[0], 'source');
          if (src) audios.push({ src });
        }
      }
    }
    return uniqueAudios(audios);
  }

  function audiosFromRoot(root) {
    if (!root) return [];
    const selectors = '.question-name audio, .question-text audio, .question-option audio, .select-item audio, '
      + '.question-name source, .question-text source, .question-option source, .select-item source';
    const audios = [];
    for (const element of root.querySelectorAll(selectors)) {
      const src = normalizeAudioSource(element.currentSrc || element.src || element.getAttribute('src') || element.getAttribute('data-src'));
      if (src) audios.push({ src });
    }
    return uniqueAudios(audios);
  }

  function audioExtension(audio) {
    const src = typeof audio === 'string' ? audio : audio?.src;
    try {
      const extension = new URL(src).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      if (AUDIO_EXTENSIONS.includes(extension)) return extension === 'oga' ? 'ogg' : extension;
    } catch (_error) {}
    const mime = String(src || '').match(/^data:audio\/([\w.+-]+)/i)?.[1]?.toLowerCase();
    if (mime === 'mpeg' || mime === 'mp3') return 'mp3';
    if (mime === 'mp4' || mime === 'm4a') return 'm4a';
    if (mime === 'ogg') return 'ogg';
    if (mime === 'wav' || mime === 'x-wav') return 'wav';
    return 'mp3';
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined' && typeof btoa !== 'function') {
      return Buffer.from(bytes).toString('base64');
    }
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
  }

  function normalizeSubQuestionKey(value, fallbackIndex) {
    const match = cleanText(value).match(/([a-z])\s*[).:\]]?/i);
    return match?.[1]?.toLowerCase() || String.fromCharCode(97 + fallbackIndex);
  }

  function truthValue(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
    const normalized = cleanText(value).toLowerCase();
    if (/^(đúng|dung|true|1)$/.test(normalized)) return true;
    if (/^(sai|false|0)$/.test(normalized)) return false;
    return null;
  }

  function normalizeShortAnswer(value) {
    return cleanText(value).normalize('NFKC').replace(/\s+/g, '');
  }

  function runtimeSendMessage(message) {
    try {
      const pending = chrome.runtime.sendMessage(message);
      return pending && typeof pending.then === 'function' ? pending : Promise.resolve(pending);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  return {
    cleanText,
    isVisible,
    sleep,
    testIdFromUrl,
    examStorageKey,
    waitForCondition,
    waitForConditionQuiet,
    createDebugLogger,
    normalizeImageSource,
    uniqueImages,
    imagesFromHtml,
    imagesFromRoot,
    choiceImages,
    imageMimeFromSource,
    detectedImageMime,
    imageExtension,
    normalizeAudioSource,
    uniqueAudios,
    audioFromValue,
    audiosFromHtml,
    audiosFromRoot,
    audioExtension,
    bytesToBase64,
    normalizeSubQuestionKey,
    truthValue,
    normalizeShortAnswer,
    runtimeSendMessage
  };
});
