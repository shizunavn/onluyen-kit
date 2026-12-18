'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const readers = require('./readers');
const { redact } = require('./redact');
const promptInput = require('../prompt-input');
const { targetArgs } = require('../submission-targets');

const MAX_LINES = 2000;
const REPLAY_LINES = 500;
const PING_MS = 15000;
const STOP_GRACE_MS = 10000;
const STOP_WAIT_MS = 2000;
const MAX_RUNS = 30;

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const STREAM_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store',
  'Connection': 'keep-alive',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': CSP
};

function publicRun(run) {
  return {
    id: run.id,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    status: run.status,
    dryRun: run.dryRun,
    submit: run.submit,
    ...(run.submissionTargets ? { submissionTargets: run.submissionTargets } : {}),
    mode: run.mode,
    headless: run.headless,
    concurrency: run.concurrency,
    accounts: Array.isArray(run.accounts) ? run.accounts.slice() : [],
    linkCount: run.linkCount,
    exitCode: run.exitCode,
    counts: run.counts,
    logName: run.logName,
    waitingPrompt: run.waitingPrompt || null
  };
}

function writeEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function killTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
      killer.on('error', () => {});
    } catch (_error) {
      // ignore
    }
    return;
  }
  try {
    child.kill('SIGKILL');
  } catch (_error) {
    // ignore
  }
}

function parseSummaryLine(line) {
  const match = String(line).match(/Tổng cộng\s+(\d+)\/(\d+)\s+lượt bài thành công(?:\s*\(\d+\s+bỏ qua\))?\.\s*Log:\s*(.+?)\s*$/u);
  if (!match) return null;
  return { passed: Number(match[1]), total: Number(match[2]), logPath: match[3] };
}

function runCounts(summary) {
  if (!summary) return null;
  return { ok: summary.ok, skipped: summary.skipped, failed: summary.failed };
}

function buildRunArgs(params, linksPath) {
  const args = [
    'cli/bulk-runner.js',
    '--links', linksPath,
    '--mode', params.mode,
    '--concurrency', String(params.concurrency)
  ];
  if (params.headless) args.push('--headless');
  if (params.submit) args.push('--submit');
  else if (params.dryRun !== false) args.push('--dry-run');
  if (params.accounts.length) args.push('--account', params.accounts.join(','));
  else args.push('--all-accounts');
  if (params.mode === 'prompt') args.push('--stdin-prompt');
  if (params.mode === 'ask') args.push('--no-paste');
  if (params.prescan === false) args.push('--no-prescan');
  args.push(...targetArgs(params.submissionTargets));
  return args;
}

function buildReplayRun(replayPath) {
  const absolute = path.isAbsolute(replayPath) ? replayPath : path.resolve(replayPath);
  if (!fs.existsSync(absolute)) throw new Error(`Không tìm thấy log replay: ${absolute}`);
  const stat = fs.statSync(absolute);
  const raw = fs.readFileSync(absolute, 'utf8');
  const finishedAt = stat.mtime.toISOString();
  const lines = [];
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch (_error) {
    data = null;
  }

  let counts = null;
  let logName = path.basename(absolute);
  let accounts = [];
  let linkCount = 0;
  let mode = 'ask';
  let headless = false;
  let concurrency = 0;
  let submit = false;

  if (data && typeof data === 'object' && Array.isArray(data.results)) {
    const results = data.results;
    counts = runCounts(readers.summarizeResults(results));
    submit = results.some(result => result && result.submitted === true);
    accounts = Array.from(new Set(results
      .map(result => result && (result.accountAlias || result.accountKey || result.alias))
      .filter(value => typeof value === 'string' && value)));
    const urls = new Set(results.map(result => result && result.url).filter(value => typeof value === 'string'));
    linkCount = urls.size || results.length;
    if (readers.MODES.includes(String(data.mode))) mode = String(data.mode);
    if (typeof data.headless === 'boolean') headless = data.headless;
    if (Number.isFinite(Number(data.concurrency)) && Number(data.concurrency) > 0) concurrency = Number(data.concurrency);
    logName = path.basename(absolute);
    const ts = typeof data.createdAt === 'string' ? data.createdAt : finishedAt;
    results.forEach((result, index) => {
      if (!result) return;
      const alias = result.accountAlias || result.accountKey || result.alias || '?';
      const status = result.skipped ? 'BỎ QUA' : (result.ok ? 'OK' : 'LỖI');
      let line = `[${index + 1}/${results.length}] ${alias} · ${result.url || '?'} → ${status}`;
      if (result.reason) line += ` (${result.reason})`;
      lines.push({ ts, stream: 'out', line: redact(line) });
    });
    lines.push({
      ts: finishedAt,
      stream: 'out',
      line: redact(`Tổng cộng ${counts.ok}/${counts.total} lượt bài thành công. Log: ${absolute}`)
    });
  } else {
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      lines.push({ ts: finishedAt, stream: 'out', line: redact(line) });
    }
  }

  const startedAt = typeof data?.createdAt === 'string' ? data.createdAt : finishedAt;
  return {
    id: 'replay',
    startedAt,
    finishedAt,
    status: 'done',
    dryRun: !submit,
    submit,
    mode,
    headless,
    concurrency,
    accounts,
    linkCount,
    exitCode: 0,
    counts,
    logName,
    waitingPrompt: null,
    _buffer: lines.slice(-MAX_LINES),
    _clients: new Set(),
    _child: null,
    _stopRequested: false,
    _killTimer: null,
    _waiters: [],
    _summary: null,
    _startedAtMs: Date.parse(startedAt) || stat.mtimeMs,
    _linksTemp: null,
    _pendingPrompt: null
  };
}

function createRunManager({ root, replay, onRunFinished } = {}) {
  const runs = [];
  const byId = new Map();
  const tempFiles = new Set();
  let active = null;

  if (replay) {
    const synth = buildReplayRun(replay);
    runs.push(synth);
    byId.set(synth.id, synth);
  }

  function broadcast(run, event, data) {
    for (const client of Array.from(run._clients)) {
      try {
        writeEvent(client.res, event, data);
      } catch (_error) {
        clearInterval(client.timer);
        run._clients.delete(client);
      }
    }
  }

  function updatePromptState(run, line) {
    const startMatch = line.match(/===\s*CHẾ ĐỘ PROMPT AI BÊN NGOÀI\s*\((\d+)\s*câu thiếu\s*·\s*bài\s*([^)]+)\)\s*===/);
    if (startMatch) {
      run._pendingPrompt = {
        missingCount: Number(startMatch[1]) || 0,
        testId: String(startMatch[2] || '').trim(),
        promptFile: null,
        charCount: 0,
        copied: false
      };
      return;
    }
    const fileMatch = line.match(/Đã xuất prompt\s*\((\d+)\s*ký tự\)\s*ra file:\s*(.+?)\s*$/);
    if (fileMatch && run._pendingPrompt) {
      run._pendingPrompt.charCount = Number(fileMatch[1]) || 0;
      run._pendingPrompt.promptFile = String(fileMatch[2] || '').trim();
      return;
    }
    if (line.includes('tự động sao chép prompt vào clipboard') && run._pendingPrompt) {
      run._pendingPrompt.copied = true;
      return;
    }
    const imagesMatch = line.match(/Đã tải\s+(\d+)\s+ảnh đề vào thư mục:\s*(.+?)\s*$/);
    if (imagesMatch && run._pendingPrompt) {
      run._pendingPrompt.imageCount = Number(imagesMatch[1]) || 0;
      run._pendingPrompt.imagesDir = String(imagesMatch[2] || '').trim();
      return;
    }
    if (line.includes('Dán JSON đáp án trả về vào đây') && run._pendingPrompt) {
      run.waitingPrompt = { ...run._pendingPrompt };
      run._pendingPrompt = null;
      broadcast(run, 'status', publicRun(run));
      return;
    }
    if (/JSON từ AI bên ngoài khớp|Chế độ prompt còn thiếu/.test(line) && (run.waitingPrompt || run._pendingPrompt)) {
      run.waitingPrompt = null;
      run._pendingPrompt = null;
      broadcast(run, 'status', publicRun(run));
    }
  }

  function pushLine(run, stream, rawLine) {
    const line = redact(rawLine);
    if (!line) return;
    const entry = { ts: new Date().toISOString(), stream, line };
    run._buffer.push(entry);
    if (run._buffer.length > MAX_LINES) run._buffer.splice(0, run._buffer.length - MAX_LINES);
    const summary = parseSummaryLine(line);
    if (summary) {
      run._summary = summary;
      // The final summary follows all answer prompts. Release the pipe so the CLI can exit on Windows.
      if (run.mode === 'prompt' && run._child?.stdin?.writable) run._child.stdin.end();
    }
    updatePromptState(run, line);
    broadcast(run, 'log', entry);
  }

  function deriveResult(run) {
    let counts = null;
    let logName = null;

    if (run._summary) {
      const fromFile = readers.logCountsFromPath(root, run._summary.logPath);
      if (fromFile) {
        counts = runCounts(fromFile.counts);
        logName = fromFile.name;
      } else {
        counts = {
          ok: run._summary.passed,
          skipped: 0,
          failed: Math.max(0, run._summary.total - run._summary.passed)
        };
        logName = run._summary.logPath ? path.basename(run._summary.logPath) : null;
      }
    }

    if (!counts) {
      const newest = readers.newestLogAfter(root, run._startedAtMs - 2000);
      if (newest) {
        const fromFile = readers.logCountsFromPath(root, newest.path);
        if (fromFile) {
          counts = runCounts(fromFile.counts);
          logName = fromFile.name;
        } else {
          logName = newest.name;
        }
      }
    }

    run.counts = counts;
    run.logName = logName;
  }

  function cleanupTemp(run) {
    if (!run._linksTemp) return;
    try {
      fs.rmSync(run._linksTemp, { force: true });
    } catch (_error) {
      // ignore
    }
    tempFiles.delete(run._linksTemp);
    run._linksTemp = null;
  }

  function finish(run, code) {
    if (run.status !== 'running') return;
    if (run._killTimer) {
      clearTimeout(run._killTimer);
      run._killTimer = null;
    }
    run.exitCode = typeof code === 'number' ? code : null;
    run.finishedAt = new Date().toISOString();
    run.status = run._stopRequested ? 'stopped' : (code === 0 ? 'done' : 'failed');
    run.waitingPrompt = null;
    run._pendingPrompt = null;
    deriveResult(run);
    cleanupTemp(run);
    if (active === run) active = null;

    const snapshot = publicRun(run);
    broadcast(run, 'status', snapshot);
    broadcast(run, 'done', snapshot);
    for (const client of Array.from(run._clients)) {
      clearInterval(client.timer);
      try {
        client.res.end();
      } catch (_error) {
        // ignore
      }
    }
    run._clients.clear();

    const waiters = run._waiters.splice(0);
    for (const waiter of waiters) waiter();

    while (runs.length > MAX_RUNS) {
      const last = runs[runs.length - 1];
      if (last.status === 'running') break;
      runs.pop();
      byId.delete(last.id);
    }

    if (typeof onRunFinished === 'function') {
      try {
        onRunFinished(snapshot);
      } catch (_error) {
        // auto-refresh is best-effort; a failed hook must never break run completion
      }
    }
  }

  function start(params) {
    if (active) return { busy: true, run: publicRun(active) };

    const id = crypto.randomUUID();
    const startedAt = new Date();
    let linksPath = path.join(root, readers.LINKS_FILE);
    let linksTemp = null;
    const explicitLinks = Array.isArray(params.links) && params.links.length > 0;

    if (explicitLinks) {
      const dir = path.join(root, 'cache', 'dashboard');
      fs.mkdirSync(dir, { recursive: true });
      linksTemp = path.join(dir, `links-${id}.txt`);
      fs.writeFileSync(linksTemp, `${params.links.join('\n')}\n`, 'utf8');
      linksPath = linksTemp;
      tempFiles.add(linksTemp);
    }

    const run = {
      id,
      startedAt: startedAt.toISOString(),
      finishedAt: null,
      status: 'running',
      dryRun: params.submit ? false : params.dryRun !== false,
      submit: !!params.submit,
      submissionTargets: params.submissionTargets,
      mode: params.mode,
      headless: !!params.headless,
      concurrency: params.concurrency,
      accounts: Array.isArray(params.accounts) ? params.accounts.slice() : [],
      linkCount: explicitLinks ? params.links.length : (params.linkCount || 0),
      exitCode: null,
      counts: null,
      logName: null,
      waitingPrompt: null,
      _buffer: [],
      _clients: new Set(),
      _child: null,
      _stopRequested: false,
      _killTimer: null,
      _waiters: [],
      _summary: null,
      _startedAtMs: startedAt.getTime(),
      _linksTemp: linksTemp,
      _pendingPrompt: null
    };

    runs.unshift(run);
    byId.set(id, run);
    active = run;

    const args = buildRunArgs(params, linksPath);
    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd: root,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1' }
      });
    } catch (error) {
      pushLine(run, 'err', `LỖI: ${error.message}`);
      finish(run, null);
      return { busy: false, run: publicRun(run) };
    }

    run._child = child;
    for (const [stream, name] of [[child.stdout, 'out'], [child.stderr, 'err']]) {
      if (!stream) continue;
      const reader = readline.createInterface({ input: stream });
      reader.on('line', line => pushLine(run, name, line));
    }
    child.on('error', error => {
      pushLine(run, 'err', `LỖI: ${error.message}`);
      finish(run, null);
    });
    child.on('exit', code => finish(run, code));

    return { busy: false, run: publicRun(run) };
  }

  function stop(id) {
    const run = byId.get(id);
    if (!run) return Promise.resolve(null);
    if (run.status !== 'running') return Promise.resolve(publicRun(run));

    run._stopRequested = true;
    try {
      if (run._child) run._child.kill('SIGINT');
    } catch (_error) {
      // ignore
    }
    if (!run._killTimer) {
      run._killTimer = setTimeout(() => {
        if (run.status === 'running') killTree(run._child);
      }, STOP_GRACE_MS);
      if (run._killTimer.unref) run._killTimer.unref();
    }

    return new Promise(resolve => {
      if (run.status !== 'running') {
        resolve(publicRun(run));
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(publicRun(run));
      };
      run._waiters.push(done);
      const timer = setTimeout(() => {
        const index = run._waiters.indexOf(done);
        if (index >= 0) run._waiters.splice(index, 1);
        done();
      }, STOP_WAIT_MS);
      if (timer.unref) timer.unref();
    });
  }

  function stream(req, res, id) {
    const run = byId.get(id);
    res.writeHead(200, STREAM_HEADERS);
    res.write('retry: 2000\n\n');

    if (!run) {
      res.write('event: done\ndata: null\n\n');
      res.end();
      return;
    }

    const snapshot = publicRun(run);
    for (const entry of run._buffer.slice(-REPLAY_LINES)) {
      writeEvent(res, 'log', entry);
    }
    writeEvent(res, 'status', snapshot);

    if (run.status !== 'running') {
      writeEvent(res, 'done', snapshot);
      res.end();
      return;
    }

    const client = {
      res,
      timer: setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch (_error) {
          clearInterval(client.timer);
          run._clients.delete(client);
        }
      }, PING_MS)
    };
    if (client.timer.unref) client.timer.unref();
    run._clients.add(client);

    const cleanup = () => {
      clearInterval(client.timer);
      run._clients.delete(client);
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
    req.on('close', cleanup);
  }

  function list() {
    return runs.map(publicRun);
  }

  function get(id) {
    const run = byId.get(id);
    return run ? publicRun(run) : null;
  }

  function getActive() {
    return active ? publicRun(active) : null;
  }

  function shutdown() {
    for (const run of runs) {
      if (run.status === 'running' && run._child) {
        run._stopRequested = true;
        try {
          run._child.kill('SIGINT');
        } catch (_error) {
          // ignore
        }
        const child = run._child;
        const timer = setTimeout(() => killTree(child), 1000);
        if (timer.unref) timer.unref();
      }
      for (const client of Array.from(run._clients)) {
        clearInterval(client.timer);
        try {
          client.res.end();
        } catch (_error) {
          // ignore
        }
      }
      run._clients.clear();
      cleanupTemp(run);
    }
    tempFiles.clear();
  }

  function sendInput(id, text, options = {}) {
    const run = byId.get(id);
    if (!run) return { found: false };
    if (run.status !== 'running' || !run._child || !run._child.stdin || run._child.stdin.destroyed) {
      return { found: true, notRunning: true };
    }
    const payload = `${promptInput.encode(options.skip ? { skip: true } : { text: text == null ? '' : text })}\n`;
    run._child.stdin.write(payload);
    run.waitingPrompt = null;
    run._pendingPrompt = null;
    const snapshot = publicRun(run);
    broadcast(run, 'status', snapshot);
    return { found: true, notRunning: false, run: snapshot };
  }

  const IMAGE_MIME = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml'
  };

  function safePromptImagesDir(testId) {
    if (!testId || !/^[a-z0-9_-]{1,64}$/i.test(String(testId))) return null;
    const promptsRoot = path.resolve(root, 'cache', 'prompts');
    const dir = path.resolve(promptsRoot, `${testId}-images`);
    if (!dir.startsWith(`${promptsRoot}${path.sep}`)) return null;
    return dir;
  }

  function listPromptImages(runId, testId) {
    const dir = safePromptImagesDir(testId);
    if (!dir || !fs.existsSync(dir)) return [];
    const names = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!/^[a-z0-9._-]+\.(png|jpe?g|gif|webp|svg)$/i.test(entry.name)) continue;
      names.push(entry.name);
    }
    names.sort((a, b) => a.localeCompare(b));
    return names.map(name => ({
      name,
      url: `/api/runs/${encodeURIComponent(runId)}/prompt-images/${encodeURIComponent(name)}`
    }));
  }

  function getPromptText(id) {
    const run = byId.get(id);
    if (!run || !run.waitingPrompt || !run.waitingPrompt.promptFile) return null;
    const promptsRoot = path.resolve(root, 'cache', 'prompts');
    const resolved = path.resolve(run.waitingPrompt.promptFile);
    if (!resolved.startsWith(`${promptsRoot}${path.sep}`)) return null;
    if (!fs.existsSync(resolved)) return null;
    const prompt = fs.readFileSync(resolved, 'utf8');
    const images = listPromptImages(id, run.waitingPrompt.testId);
    return { info: { ...run.waitingPrompt }, prompt, images };
  }

  function getPromptImage(id, rawName) {
    const run = byId.get(id);
    if (!run || !run.waitingPrompt || !run.waitingPrompt.testId) return null;
    const name = String(rawName || '');
    if (!/^[a-z0-9._-]+\.(png|jpe?g|gif|webp|svg)$/i.test(name)) return null;
    const dir = safePromptImagesDir(run.waitingPrompt.testId);
    if (!dir) return null;
    const resolved = path.resolve(dir, name);
    if (!resolved.startsWith(`${dir}${path.sep}`)) return null;
    if (!fs.existsSync(resolved)) return null;
    const ext = path.extname(name).toLowerCase();
    return {
      name,
      buffer: fs.readFileSync(resolved),
      mimeType: IMAGE_MIME[ext] || 'application/octet-stream'
    };
  }

  return { start, stop, sendInput, getPromptText, getPromptImage, stream, list, get, getActive, shutdown };
}

function createVerifyManager({ root } = {}) {
  let state = {
    running: false,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    lines: [],
    summary: null
  };
  let child = null;

  function snapshot() {
    return {
      running: state.running,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      exitCode: state.exitCode,
      lines: state.lines.slice(),
      summary: state.summary
    };
  }

  function pushLine(stream, rawLine) {
    const line = redact(rawLine);
    if (!line) return;
    state.lines.push({ ts: new Date().toISOString(), stream, line });
    if (state.lines.length > 500) state.lines.splice(0, state.lines.length - 500);
    if (line.includes('Kết quả kiểm tra đăng nhập:')) state.summary = line.trim();
  }

  function finish(code) {
    if (!state.running) return;
    state.running = false;
    state.finishedAt = new Date().toISOString();
    state.exitCode = typeof code === 'number' ? code : null;
    child = null;
  }

  function start(accounts) {
    if (state.running) return { busy: true, verification: snapshot() };

    state = {
      running: true,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      exitCode: null,
      lines: [],
      summary: null
    };

    const hasAccounts = Array.isArray(accounts) && accounts.length > 0;
    const args = [
      'cli/accounts.js',
      'verify',
      ...(hasAccounts ? ['--account', accounts.join(',')] : ['--all']),
      '--headless',
      '--concurrency', '2'
    ];

    let spawned;
    try {
      spawned = spawn(process.execPath, args, {
        cwd: root,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1' }
      });
    } catch (error) {
      state.running = false;
      state.finishedAt = new Date().toISOString();
      pushLine('err', `LỖI: ${error.message}`);
      return { busy: false, verification: snapshot() };
    }

    child = spawned;
    for (const [stream, name] of [[spawned.stdout, 'out'], [spawned.stderr, 'err']]) {
      if (!stream) continue;
      const reader = readline.createInterface({ input: stream });
      reader.on('line', line => pushLine(name, line));
    }
    spawned.on('error', error => {
      pushLine('err', `LỖI: ${error.message}`);
      finish(null);
    });
    spawned.on('exit', code => finish(code));

    return { busy: false, verification: snapshot() };
  }

  function shutdown() {
    if (child) {
      try {
        child.kill('SIGINT');
      } catch (_error) {
        // ignore
      }
      const dying = child;
      const timer = setTimeout(() => killTree(dying), 1000);
      if (timer.unref) timer.unref();
    }
  }

  return { start, snapshot, shutdown };
}

function createScoreManager({ root, autoAttempts = 2, retryDelayMs = 8000 } = {}) {
  let state = emptyState();
  let child = null;
  let timer = null;
  let onExit = null;
  let stopped = false;

  function emptyState() {
    return {
      running: false,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      lines: [],
      summary: null,
      logNames: []
    };
  }

  function snapshot() {
    return {
      running: state.running,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      exitCode: state.exitCode,
      lines: state.lines.slice(),
      summary: state.summary,
      logNames: state.logNames.slice()
    };
  }

  function pushLine(stream, rawLine) {
    const line = redact(rawLine);
    if (!line) return;
    state.lines.push({ ts: new Date().toISOString(), stream, line });
    if (state.lines.length > 500) state.lines.splice(0, state.lines.length - 500);
    if (line.includes('Kết quả cập nhật điểm:')) state.summary = line.trim();
  }

  function finish(code) {
    if (!state.running) return;
    state.running = false;
    state.finishedAt = new Date().toISOString();
    state.exitCode = typeof code === 'number' ? code : null;
    child = null;
    const callback = onExit;
    onExit = null;
    if (!stopped && typeof callback === 'function') {
      try {
        callback(state.exitCode);
      } catch (_error) {
        // ignore
      }
    }
  }

  function scriptAvailable() {
    return fs.existsSync(path.join(root, 'cli', 'score-refresh.js'));
  }

  function start(options = {}) {
    if (stopped) return { busy: false, refresh: snapshot() };
    if (state.running) return { busy: true, refresh: snapshot() };
    const logNames = Array.isArray(options.logNames)
      ? options.logNames.map(name => String(name).trim()).filter(name => readers.LOG_NAME_RE.test(name))
      : [];

    state = emptyState();
    state.running = true;
    state.startedAt = new Date().toISOString();
    state.logNames = logNames.slice();
    onExit = typeof options.onExit === 'function' ? options.onExit : null;

    if (!scriptAvailable()) {
      state.running = false;
      state.finishedAt = new Date().toISOString();
      pushLine('err', 'LỖI: Không tìm thấy cli/score-refresh.js.');
      const callback = onExit;
      onExit = null;
      if (callback) callback(null);
      return { busy: false, refresh: snapshot() };
    }

    const args = [
      'cli/score-refresh.js',
      '--headless',
      '--concurrency', '2',
      ...(logNames.length ? ['--log', logNames.join(',')] : [])
    ];

    let spawned;
    try {
      spawned = spawn(process.execPath, args, {
        cwd: root,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1' }
      });
    } catch (error) {
      state.running = false;
      state.finishedAt = new Date().toISOString();
      pushLine('err', `LỖI: ${error.message}`);
      const callback = onExit;
      onExit = null;
      if (callback) callback(null);
      return { busy: false, refresh: snapshot() };
    }

    child = spawned;
    for (const [stream, name] of [[spawned.stdout, 'out'], [spawned.stderr, 'err']]) {
      if (!stream) continue;
      const reader = readline.createInterface({ input: stream });
      reader.on('line', line => pushLine(name, line));
    }
    spawned.on('error', error => {
      pushLine('err', `LỖI: ${error.message}`);
      finish(null);
    });
    spawned.on('exit', code => finish(code));
    return { busy: false, refresh: snapshot() };
  }

  function pendingCount(logName) {
    try {
      const log = readers.readLog(root, logName);
      if (!log || log.name !== logName) return 0;
      return Number(log.counts?.pendingScores) || 0;
    } catch (_error) {
      return 0;
    }
  }

  function scheduleAttempt(logName, attempt) {
    if (stopped) return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    timer = setTimeout(() => {
      timer = null;
      if (stopped || state.running || pendingCount(logName) <= 0) return;
      const result = start({
        logNames: [logName],
        onExit: () => {
          if (attempt < autoAttempts && pendingCount(logName) > 0) {
            scheduleAttempt(logName, attempt + 1);
          }
        }
      });
      if (result.busy) scheduleAttempt(logName, attempt);
    }, Math.max(1000, retryDelayMs));
    if (timer.unref) timer.unref();
  }

  function scheduleForRun(run) {
    const logName = run && typeof run.logName === 'string' ? run.logName : '';
    if (!logName || !readers.LOG_NAME_RE.test(logName)) return;
    if (!scriptAvailable() || pendingCount(logName) <= 0) return;
    scheduleAttempt(logName, 1);
  }

  function shutdown() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (child) {
      try {
        child.kill('SIGINT');
      } catch (_error) {
        // ignore
      }
      const dying = child;
      const killTimer = setTimeout(() => killTree(dying), 1000);
      if (killTimer.unref) killTimer.unref();
    }
  }

  return { start, snapshot, scheduleForRun, shutdown };
}

module.exports = { createRunManager, createVerifyManager, createScoreManager, publicRun };
