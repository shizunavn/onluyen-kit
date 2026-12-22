#!/usr/bin/env node
'use strict';

const { isTermux } = require('../browser');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createRequestHandler } = require('./http');
const { createRunManager, createVerifyManager, createScoreManager } = require('./run-manager');

const DEFAULT_PORT = 7333;

function parseArgs(argv) {
  const options = { port: DEFAULT_PORT, token: null, replay: null, open: false, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--port') {
      const raw = argv[++index];
      const port = Number(raw);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`Cổng không hợp lệ: ${raw}`);
      }
      options.port = port;
    } else if (arg === '--token') {
      const raw = argv[++index];
      if (!raw) throw new Error('Thiếu giá trị cho --token.');
      options.token = raw;
    } else if (arg === '--replay') {
      const raw = argv[++index];
      if (!raw) throw new Error('Thiếu đường dẫn cho --replay.');
      options.replay = raw;
    } else if (arg === '--open') {
      options.open = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Tham số không hợp lệ: ${arg}`);
    }
  }
  return options;
}

function resolveToken(token) {
  if (token === undefined || token === null || token === '') {
    return crypto.randomBytes(32).toString('hex');
  }
  const value = String(token);
  if (/\s/.test(value) || value.includes(';') || value.includes('=')) {
    throw new Error('Token không hợp lệ (không được chứa khoảng trắng, ";" hoặc "=").');
  }
  return value;
}

async function startDashboard(options = {}) {
  const port = options.port === undefined || options.port === null ? DEFAULT_PORT : Number(options.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Cổng không hợp lệ: ${options.port}`);
  }

  const token = resolveToken(options.token);
  const root = path.resolve(options.root || path.join(__dirname, '..', '..'));
  const replay = options.replay
    ? (path.isAbsolute(options.replay) ? options.replay : path.resolve(options.replay))
    : null;

  const scoreManager = createScoreManager({ root });
  const runManager = createRunManager({
    root,
    replay,
    onRunFinished: run => scoreManager.scheduleForRun(run)
  });
  const verifyManager = createVerifyManager({ root });
  const server = http.createServer(createRequestHandler({ root, token, runManager, verifyManager, scoreManager }));

  await new Promise((resolve, reject) => {
    const onError = error => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });

  const actualPort = server.address().port;
  const url = `http://127.0.0.1:${actualPort}/?token=${encodeURIComponent(token)}`;
  let closed = false;

  async function close() {
    if (closed) return;
    closed = true;
    try {
      runManager.shutdown();
    } catch (_error) {
      // ignore
    }
    try {
      verifyManager.shutdown();
    } catch (_error) {
      // ignore
    }
    try {
      scoreManager.shutdown();
    } catch (_error) {
      // ignore
    }
    await new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        server.close(done);
      } catch (_error) {
        done();
        return;
      }
      if (typeof server.closeAllConnections === 'function') {
        const force = setTimeout(() => {
          try {
            server.closeAllConnections();
          } catch (_error) {
            // ignore
          }
        }, 50);
        if (force.unref) force.unref();
      }
      const fallback = setTimeout(done, 1500);
      if (fallback.unref) fallback.unref();
    });
  }

  return { url, token, port: actualPort, server, close };
}

function openBrowser(url) {
  try {
    let child;
    if (process.platform === 'win32') {
      child = spawn('cmd', ['/c', 'start', '', url], { windowsHide: true, detached: true, stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn(isTermux() ? 'termux-open-url' : 'xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    child.on('error', () => console.warn('Hãy mở URL dashboard đã in ở trên.'));
    child.unref();
  } catch (_error) {
    // ignore
  }
}

function usage() {
  return [
    'OnluyenKit Dashboard (chỉ 127.0.0.1)',
    '',
    '  node cli/dashboard/index.js [--port N] [--token T] [--replay <log>] [--open]',
    '',
    '  --port N        Cổng HTTP (mặc định 7333, 0 = hệ thống chọn)',
    '  --token T       Token truy cập (mặc định sinh ngẫu nhiên)',
    '  --replay <log>  Phát lại một log bulk-*.json như một lượt chạy đã xong',
    '  --open          Mở trình duyệt với URL có token',
    '  --help          Hiển thị trợ giúp'
  ].join('\n');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  let dashboard;
  try {
    dashboard = await startDashboard({
      port: options.port,
      token: options.token,
      replay: options.replay
    });
  } catch (error) {
    console.error(`LỖI: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  console.log(`OnluyenKit Dashboard: ${dashboard.url}`);
  console.log(`Đang chạy trên 127.0.0.1:${dashboard.port} (Ctrl+C để dừng).`);
  if (options.open) openBrowser(dashboard.url);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await dashboard.close();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    shutdown().catch(() => process.exit(1));
  });
  process.on('SIGTERM', () => {
    shutdown().catch(() => process.exit(1));
  });
}

module.exports = { startDashboard, parseArgs };

if (require.main === module) {
  main().catch(error => {
    console.error(`LỖI: ${error.message}`);
    process.exitCode = 1;
  });
}
