'use strict';

const crypto = require('node:crypto');
const readers = require('./readers');
const { redact } = require('./redact');
const { serveStatic } = require('./static');
const { resolveTargets } = require('../submission-targets');

const COOKIE_NAME = 'olk_dash';
const MAX_BODY_BYTES = 1024 * 1024;
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': CSP
};

const PAGE_HEAD = '<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>OnluyenKit Dashboard</title>';

function showLogin(res, invalid = false) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.writeHead(401, {
    ...BASE_HEADERS,
    'Content-Security-Policy': CSP.replace("form-action 'none'", "form-action 'self'"),
    'Referrer-Policy': 'same-origin'
  });
  res.end(PAGE_HEAD + '<main><h1>Mở OnluyenKit</h1>'
    + (invalid ? '<p role="alert">Token không đúng hoặc đã hết hạn.</p>' : '')
    + '<p>Dán cả đường dẫn sau chữ <b>OnluyenKit Dashboard</b> trong Termux hoặc cửa sổ lệnh đang chạy. Mỗi lần khởi động lại sẽ có link mới.</p>'
    + '<form method="post" action="/session" autocomplete="off">'
    + '<label>Đường dẫn hoặc token<br><input type="password" name="access" required maxlength="4096" autocomplete="off"></label> '
    + '<button type="submit">Mở dashboard</button></form>'
    + '<p>Nếu trang này hiện lại, hãy cho phép cookie cho 127.0.0.1. Giữ kín đường dẫn của bạn.</p></main></html>');
}

function startSession(res, token, navigation) {
  const headers = {
    ...BASE_HEADERS,
    'Set-Cookie': `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`
  };
  if (navigation) {
    // A 302 from an external app can keep the next request cross-site, omitting
    // the Strict cookie. Commit a local document before navigating to the app.
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE_HEAD + '<meta http-equiv="refresh" content="0;url=/"><a href="/">Mở dashboard</a></html>');
    return;
  }
  res.writeHead(302, { ...headers, Location: '/', 'Content-Length': 0 });
  res.end();
}

async function readAccess(req, origin) {
  let body = '';
  for await (const chunk of req) {
    if (body.length + chunk.length > 16384) return '';
    body += chunk.toString('ascii');
  }
  const value = (new URLSearchParams(body).get('access') || '').trim();
  if (!value.startsWith('http://')) return value;
  try {
    const url = new URL(value);
    return url.origin === origin && url.pathname === '/' ? url.searchParams.get('token') : '';
  } catch { return ''; }
}

function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.expose = true;
  return error;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function send(res, status, type, body) {
  if (res.writableEnded) return;
  const payload = Buffer.from(String(body == null ? '' : body), 'utf8');
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': type,
    'Content-Length': payload.length
  });
  res.end(payload);
}

function sendJson(res, status, payload) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(payload));
}

function apiError(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } });
}

function htmlError(res, status, message) {
  send(res, status, 'text/html; charset=utf-8',
    `<!doctype html><meta charset="utf-8"><title>Lỗi</title><p>${message}</p>`);
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left == null ? '' : left), 'utf8');
  const b = Buffer.from(String(right == null ? '' : right), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseCookies(header) {
  const result = {};
  if (!header) return result;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    let value = part.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (name) result[name] = value;
  }
  return result;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    const chunks = [];

    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        reject(httpError(413, 'TOO_LARGE', 'Dữ liệu gửi lên quá lớn (tối đa 1 MiB).'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (_error) {
        reject(httpError(400, 'BAD_REQUEST', 'Dữ liệu JSON không hợp lệ.'));
      }
    });

    req.on('error', error => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

function requireObject(body) {
  if (!isPlainObject(body)) throw httpError(400, 'BAD_REQUEST', 'Dữ liệu gửi lên phải là một object JSON.');
  return body;
}

function optionalBoolean(value, field) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw httpError(400, 'BAD_REQUEST', `${field} phải là true hoặc false.`);
  return value;
}

function requireStringArray(value, field, options = {}) {
  if (!Array.isArray(value)) throw httpError(400, 'BAD_REQUEST', `${field} phải là một mảng.`);
  return value.map(item => {
    if (typeof item !== 'string' || !item.trim()) {
      throw httpError(400, 'BAD_REQUEST', `${field} chỉ nhận chuỗi không rỗng.`);
    }
    if (options.noNewlines && /[\r\n]/.test(item)) {
      throw httpError(400, 'BAD_REQUEST', `${field} không được chứa xuống dòng.`);
    }
    return item.trim();
  });
}

function clampConcurrency(value) {
  if (value === null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) {
    throw httpError(400, 'BAD_REQUEST', 'concurrency phải là một số.');
  }
  const number = Number(value);
  if (!Number.isFinite(number)) throw httpError(400, 'BAD_REQUEST', 'concurrency phải là một số.');
  return Math.min(8, Math.max(1, Math.floor(number)));
}

function normalizeMode(value) {
  const mode = String(value == null ? '' : value).trim().toLowerCase();
  if (!readers.MODES.includes(mode)) {
    throw httpError(400, 'BAD_REQUEST', 'mode phải là api, prompt hoặc ask.');
  }
  return mode;
}

function createRequestHandler({ root, token, runManager, verifyManager, scoreManager }) {
  async function handleRequest(req, res) {
    const method = req.method || 'GET';
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (_error) {
      apiError(res, 400, 'BAD_REQUEST', 'Đường dẫn không hợp lệ.');
      return;
    }

    const rawPath = String(req.url || '/').split('?')[0];
    let rawDecoded;
    try {
      rawDecoded = decodeURIComponent(rawPath);
    } catch (_error) {
      htmlError(res, 400, 'Đường dẫn không hợp lệ.');
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch (_error) {
      apiError(res, 400, 'BAD_REQUEST', 'Đường dẫn không hợp lệ.');
      return;
    }

    const expectedOrigin = `http://127.0.0.1:${req.socket.localPort}`;
    const crossSite = String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site';
    if (pathname === '/' || pathname === '/session') {
      if (`http://${req.headers.host}` !== expectedOrigin) {
        htmlError(res, 403, 'Địa chỉ dashboard không hợp lệ.');
        return;
      }
      if (method === 'POST' && pathname === '/session') {
        if (req.headers.origin !== expectedOrigin || crossSite ||
            req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
          htmlError(res, 403, 'Yêu cầu bị từ chối.');
          return;
        }
        const provided = await readAccess(req, expectedOrigin);
        if (provided && safeEqual(provided, token)) startSession(res, token, true);
        else showLogin(res, true);
        return;
      }
      if (method === 'GET' && pathname === '/' && url.searchParams.has('token')) {
        const provided = url.searchParams.get('token');
        if (provided && safeEqual(provided, token)) {
          const navigation = req.headers['sec-fetch-mode'] === 'navigate' || /text\/html/i.test(req.headers.accept || '');
          startSession(res, token, navigation);
        } else showLogin(res, true);
        return;
      }
    }

    const cookies = parseCookies(req.headers.cookie);
    const session = !!cookies[COOKIE_NAME] && safeEqual(cookies[COOKIE_NAME], token);
    if (!session) {
      if (method === 'GET' && pathname === '/') showLogin(res);
      else send(res, 401, 'text/html; charset=utf-8', PAGE_HEAD + '<p>Phiên đã hết hạn. Hãy mở lại dashboard.</p></html>');
      return;
    }

    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    const origin = req.headers.origin;
    if (origin && origin !== expectedOrigin) {
      if (isApi) apiError(res, 403, 'FORBIDDEN', 'Yêu cầu bị từ chối.');
      else htmlError(res, 403, 'Yêu cầu bị từ chối.');
      return;
    }
    if (crossSite) {
      if (isApi) apiError(res, 403, 'FORBIDDEN', 'Yêu cầu bị từ chối.');
      else htmlError(res, 403, 'Yêu cầu bị từ chối.');
      return;
    }

    if (rawDecoded.includes('\0')) {
      if (isApi) apiError(res, 400, 'BAD_REQUEST', 'Đường dẫn không hợp lệ.');
      else htmlError(res, 400, 'Đường dẫn không hợp lệ.');
      return;
    }
    if (rawDecoded.split('/').some(segment => segment === '..' || segment === '.')) {
      if (isApi) apiError(res, 404, 'NOT_FOUND', 'Không tìm thấy.');
      else htmlError(res, 404, 'Không tìm thấy.');
      return;
    }

    if (!isApi) {
      if (method === 'GET' || method === 'HEAD') {
        serveStatic(req, res, url.pathname, root, BASE_HEADERS);
        return;
      }
      htmlError(res, 404, 'Không tìm thấy.');
      return;
    }

    if (method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, readers.readState(root, runManager.getActive()));
      return;
    }

    if (pathname === '/api/accounts' && method === 'GET') {
      sendJson(res, 200, { ok: true, accounts: readers.readAccounts(root) });
      return;
    }
    if (pathname === '/api/accounts' && method === 'POST') {
      const body = requireObject(await readJsonBody(req));
      const result = readers.addAccount(root, body);
      sendJson(res, 201, { ok: true, account: result.account, action: result.action });
      return;
    }

    if (pathname === '/api/accounts/import' && method === 'POST') {
      const body = requireObject(await readJsonBody(req));
      const result = readers.importAccounts(root, body.text);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (pathname === '/api/accounts/verify' && method === 'GET') {
      sendJson(res, 200, { ok: true, verification: verifyManager.snapshot() });
      return;
    }
    if (pathname === '/api/accounts/verify' && method === 'POST') {
      const body = requireObject(await readJsonBody(req));
      const accounts = requireStringArray(body.accounts === undefined ? [] : body.accounts, 'accounts');
      const result = verifyManager.start(accounts);
      if (result.busy) {
        apiError(res, 409, 'RUN_ACTIVE', 'Đang có lượt kiểm tra đăng nhập khác.');
        return;
      }
      sendJson(res, 202, { ok: true, verification: result.verification });
      return;
    }

    if (pathname === '/api/scores/refresh' && method === 'GET') {
      sendJson(res, 200, { ok: true, refresh: scoreManager.snapshot() });
      return;
    }
    if (pathname === '/api/scores/refresh' && method === 'POST') {
      const body = requireObject(await readJsonBody(req));
      const logNames = body.logs === undefined ? [] : requireStringArray(body.logs, 'logs');
      const result = scoreManager.start({ logNames });
      if (result.busy) {
        apiError(res, 409, 'RUN_ACTIVE', 'Đang có lượt cập nhật điểm khác.');
        return;
      }
      sendJson(res, 202, { ok: true, refresh: result.refresh });
      return;
    }

    const accountSelector = pathname.match(/^\/api\/accounts\/([^/]+)$/);
    if (accountSelector) {
      const selector = accountSelector[1];
      if (method === 'PATCH') {
        const body = requireObject(await readJsonBody(req));
        const account = readers.updateAccount(root, selector, body.enabled);
        sendJson(res, 200, { ok: true, account });
        return;
      }
      if (method === 'DELETE') {
        const removed = readers.deleteAccount(root, selector);
        sendJson(res, 200, { ok: true, removed });
        return;
      }
    }

    if (pathname === '/api/tests' && method === 'GET') {
      const tests = readers.readTests(root);
      sendJson(res, 200, { ok: true, ...tests });
      return;
    }

    if (pathname === '/api/links' && method === 'GET') {
      const links = readers.readLinks(root);
      sendJson(res, 200, { ok: true, file: links.file, text: links.text });
      return;
    }
    if (pathname === '/api/links' && method === 'PUT') {
      const body = requireObject(await readJsonBody(req));
      const result = readers.writeLinks(root, body.text);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (pathname === '/api/config' && method === 'GET') {
      sendJson(res, 200, { ok: true, config: readers.readConfig(root), limits: readers.LIMITS });
      return;
    }
    if (pathname === '/api/config' && method === 'PUT') {
      const body = requireObject(await readJsonBody(req));
      const result = readers.writeConfig(root, body.config);
      sendJson(res, 200, { ok: true, config: result.config, warnings: result.warnings });
      return;
    }

    if (pathname === '/api/gemini' && method === 'GET') {
      sendJson(res, 200, { ok: true, gemini: readers.readGeminiSettings(root) });
      return;
    }
    if (pathname === '/api/gemini' && method === 'PUT') {
      const body = requireObject(await readJsonBody(req));
      const gemini = readers.writeGeminiSettings(root, body);
      sendJson(res, 200, { ok: true, gemini });
      return;
    }

    if (pathname === '/api/cache/clear' && method === 'POST') {
      const body = requireObject(await readJsonBody(req));
      if (body.confirm !== 'XOA') {
        apiError(res, 400, 'BAD_REQUEST', 'Cần nhập đúng “XOA” để xoá bộ nhớ đệm.');
        return;
      }
      const result = readers.clearCache(root);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (pathname === '/api/logs' && method === 'GET') {
      sendJson(res, 200, { ok: true, logs: readers.readLogs(root) });
      return;
    }
    const logName = pathname.match(/^\/api\/logs\/([^/]+)$/);
    if (logName && method === 'GET') {
      const log = readers.readLog(root, logName[1]);
      sendJson(res, 200, { ok: true, name: log.name, rows: log.rows });
      return;
    }

    if (pathname === '/api/runs' && method === 'GET') {
      sendJson(res, 200, { ok: true, runs: runManager.list(), active: runManager.getActive() });
      return;
    }
    if (pathname === '/api/runs' && method === 'POST') {
      const body = requireObject(await readJsonBody(req));
      const config = readers.readConfig(root);

      const mode = body.mode === undefined ? config.mode : normalizeMode(body.mode);
      const concurrency = body.concurrency === undefined ? config.concurrency : clampConcurrency(body.concurrency);
      const accounts = body.accounts === undefined ? [] : requireStringArray(body.accounts, 'accounts');
      const links = body.links === undefined
        ? null
        : requireStringArray(body.links, 'links', { noNewlines: true });

      const submit = optionalBoolean(body.submit, 'submit') === true;
      if (submit && body.confirm !== 'NOP') {
        throw httpError(400, 'BAD_REQUEST', 'Cần gửi confirm:"NOP" để nộp bài.');
      }
      const dryRun = optionalBoolean(body.dryRun, 'dryRun');
      const headless = optionalBoolean(body.headless, 'headless');
      const prescan = optionalBoolean(body.prescan, 'prescan');

      const result = runManager.start({
        mode,
        concurrency,
        accounts,
        links,
        submit,
        submissionTargets: resolveTargets(body.submissionTargets, config.submissionTargets),
        dryRun: dryRun === undefined ? true : dryRun,
        headless: headless === undefined ? config.headless : headless,
        prescan: prescan === undefined ? config.prescan : prescan,
        linkCount: links ? links.length : readers.readLinks(root).count
      });

      if (result.busy) {
        apiError(res, 409, 'RUN_ACTIVE', 'Đang có lượt chạy khác.');
        return;
      }
      sendJson(res, 202, { ok: true, run: result.run });
      return;
    }

    const streamMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stream$/);
    if (streamMatch && method === 'GET') {
      runManager.stream(req, res, streamMatch[1]);
      return;
    }

    const stopMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stop$/);
    if (stopMatch && method === 'POST') {
      const run = await runManager.stop(stopMatch[1]);
      if (!run) {
        apiError(res, 404, 'NOT_FOUND', 'Không tìm thấy lượt chạy.');
        return;
      }
      sendJson(res, 200, { ok: true, run });
      return;
    }

    const promptMatch = pathname.match(/^\/api\/runs\/([^/]+)\/prompt$/);
    if (promptMatch && method === 'GET') {
      const data = runManager.getPromptText(promptMatch[1]);
      if (!data) {
        apiError(res, 404, 'NOT_FOUND', 'Không có prompt đang chờ cho lượt chạy này.');
        return;
      }
      sendJson(res, 200, { ok: true, prompt: data.prompt, info: data.info, images: data.images || [] });
      return;
    }

    const promptImageMatch = pathname.match(/^\/api\/runs\/([^/]+)\/prompt-images\/([^/]+)$/);
    if (promptImageMatch && method === 'GET') {
      const image = runManager.getPromptImage(promptImageMatch[1], promptImageMatch[2]);
      if (!image) {
        apiError(res, 404, 'NOT_FOUND', 'Không tìm thấy ảnh prompt.');
        return;
      }
      const download = url.searchParams.get('download') === '1';
      res.writeHead(200, {
        ...BASE_HEADERS,
        'Content-Type': image.mimeType,
        'Content-Length': image.buffer.length,
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${image.name}"`
      });
      res.end(image.buffer);
      return;
    }

    const inputMatch = pathname.match(/^\/api\/runs\/([^/]+)\/input$/);
    if (inputMatch && method === 'POST') {
      const body = requireObject(await readJsonBody(req));
      const skip = optionalBoolean(body.skip, 'skip') === true;
      if (!skip && typeof body.text !== 'string') {
        throw httpError(400, 'BAD_REQUEST', 'Cần gửi text (JSON đáp án) hoặc skip: true.');
      }
      const result = runManager.sendInput(inputMatch[1], body.text, { skip });
      if (!result.found) {
        apiError(res, 404, 'NOT_FOUND', 'Không tìm thấy lượt chạy.');
        return;
      }
      if (result.notRunning) {
        apiError(res, 409, 'RUN_NOT_ACTIVE', 'Lượt chạy đã kết thúc, không thể gửi dữ liệu.');
        return;
      }
      sendJson(res, 200, { ok: true, run: result.run });
      return;
    }

    apiError(res, 404, 'NOT_FOUND', 'Không tìm thấy API.');
  }

  return function handler(req, res) {
    handleRequest(req, res).catch(error => {
      const message = error && error.expose ? error.message : 'Đã xảy ra lỗi máy chủ.';
      const status = error && error.expose ? (error.status || 400) : 500;
      const code = error && error.expose ? (error.code || 'BAD_REQUEST') : 'INTERNAL';
      if (!(error && error.expose)) {
        console.error(`[dashboard] ${redact(error && (error.stack || error.message))}`);
      }
      if (res.headersSent) {
        try {
          res.end();
        } catch (_error) {
          // ignore
        }
        return;
      }
      apiError(res, status, code, message);
    });
  };
}

module.exports = { createRequestHandler, COOKIE_NAME, BASE_HEADERS };
