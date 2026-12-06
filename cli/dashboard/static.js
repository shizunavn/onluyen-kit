'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const NOT_FOUND_HTML = '<!doctype html><meta charset="utf-8"><title>Không tìm thấy</title>'
  + '<p>Không tìm thấy tệp giao diện.</p>';

function hasTraversal(decodedPath) {
  if (decodedPath.includes('\0')) return true;
  return decodedPath.split('/').some(segment => segment === '..' || segment === '.');
}

function hasDotSegment(decodedPath) {
  return decodedPath.split('/').some(segment => segment.length > 1 && segment.startsWith('.'));
}

function mimeTypeFor(file) {
  return MIME_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function sendHtml(res, status, body, extraHeaders = {}) {
  const payload = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    ...extraHeaders,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': payload.length
  });
  res.end(res.req && res.req.method === 'HEAD' ? undefined : payload);
}

function serveStatic(req, res, urlPath, root, extraHeaders = {}) {
  const dashboardDir = path.resolve(root, 'dashboard');
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath || '/');
  } catch (_error) {
    sendHtml(res, 400, '<!doctype html><meta charset="utf-8"><title>Yêu cầu không hợp lệ</title><p>Đường dẫn không hợp lệ.</p>', extraHeaders);
    return;
  }

  if (hasTraversal(decoded) || hasDotSegment(decoded)) {
    sendHtml(res, 404, NOT_FOUND_HTML, extraHeaders);
    return;
  }

  let relative = decoded;
  if (relative === '/' || relative === '') relative = '/index.html';
  const target = path.resolve(dashboardDir, `.${relative.startsWith('/') ? relative : `/${relative}`}`);

  if (target !== dashboardDir && !target.startsWith(`${dashboardDir}${path.sep}`)) {
    sendHtml(res, 404, NOT_FOUND_HTML, extraHeaders);
    return;
  }
  if (path.basename(target).startsWith('.')) {
    sendHtml(res, 404, NOT_FOUND_HTML, extraHeaders);
    return;
  }

  let stat;
  try {
    stat = fs.statSync(target);
  } catch (_error) {
    sendHtml(res, 404, NOT_FOUND_HTML, extraHeaders);
    return;
  }
  if (!stat.isFile()) {
    sendHtml(res, 404, NOT_FOUND_HTML, extraHeaders);
    return;
  }

  let content;
  try {
    content = fs.readFileSync(target);
  } catch (_error) {
    sendHtml(res, 404, NOT_FOUND_HTML, extraHeaders);
    return;
  }

  res.writeHead(200, {
    ...extraHeaders,
    'Content-Type': mimeTypeFor(target),
    'Content-Length': content.length
  });
  res.end(req.method === 'HEAD' ? undefined : content);
}

module.exports = { serveStatic, MIME_TYPES };
