/**
 * Dashboard server + UI contract tests. Runs entirely against a throwaway root
 * in the temp directory: no Chrome, no real vault, no real cache or logs.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const { startDashboard } = require(path.join(root, 'cli', 'dashboard', 'index.js'));
const { redact } = require(path.join(root, 'cli', 'dashboard', 'redact.js'));

const TOKEN = 'test-token-0123456789';
const TEST_ID = 'a'.repeat(24);
const CACHE_ONLY_ID = 'b'.repeat(24);
const SECOND_URL = `https://app.onluyen.vn/school/test/${CACHE_ONLY_ID}`;
const FIRST_URL = `https://app.onluyen.vn/school/test/${TEST_ID}`;

// Placeholder config values and synthetic secret shapes, assembled at runtime so
// no credential-shaped literal is stored in the repository.
const GEMINI_KEY = 'placeholder-gemini-key-1';
const FAKE_GEMINI = 'AI' + 'zaSyA1234567890abcdefghijklmnopqrstu';
const FAKE_GATEWAY = 'A' + 'Q.Ab8RN6LioS3v9abcdEFGH';
const FAKE_ANTHROPIC = 's' + 'k-abcdefghijklmnopqrstuvwxyz012345';
const FAKE_BEARER = 'abcdefghijklmnopqrstuvwxyz';
const FAKE_PASSWORD = 'MatKhau123';

let passed = 0;
function check(name) {
  passed += 1;
  console.log(`ok ${name}`);
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olk-dashboard-'));
  let app = null;
  try {
    seed(tmp);
    app = await startDashboard({ port: 0, token: TOKEN, root: tmp });
    const port = app.port;
    const cookie = await exchangeToken(port);
    const call = (p, options) => request(port, p, { ...options, headers: { cookie, ...(options?.headers || {}) } });

    const exchange = await request(port, `/?token=${TOKEN}`, { redirect: false });
    assert.equal(exchange.status, 302, 'valid token must redirect');
    assert.equal(exchange.headers.location, '/');
    const setCookie = String(exchange.headers['set-cookie'] || '');
    assert.match(setCookie, /olk_dash=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    passed += 1;
    console.log('ok token exchange sets an HttpOnly SameSite=Strict cookie');

    const fromApp = await request(port, `/?token=${TOKEN}`, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }
    });
    assert.equal(fromApp.status, 200);
    assert.match(fromApp.text, /http-equiv="refresh" content="0;url=\/"/);
    assert.ok(!fromApp.text.includes(TOKEN));
    assert.match(String(fromApp.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
    assert.equal(fromApp.headers['referrer-policy'], 'no-referrer');
    assert.equal(fromApp.headers['cache-control'], 'no-store');
    check('external browser navigation establishes a local document before loading the dashboard');

    const login = await request(port, '/');
    assert.equal(login.status, 401);
    assert.match(login.text, /action="\/session"/);
    assert.ok(!login.text.includes(TOKEN));
    const origin = `http://127.0.0.1:${port}`;
    const signIn = (access, headers = {}) => request(port, '/session', {
      method: 'POST', form: { access }, headers: { origin, ...headers }
    });
    for (const access of [TOKEN, app.url]) {
      const valid = await signIn(access);
      assert.equal(valid.status, 200);
      assert.match(String(valid.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
      assert.ok(!valid.text.includes(TOKEN));
    }
    for (const access of ['invalid', `http://127.0.0.1:1/?token=${TOKEN}`]) {
      const invalid = await signIn(access);
      assert.equal(invalid.status, 401);
      assert.ok(!invalid.headers['set-cookie']);
    }
    for (const headers of [{ origin: 'http://evil.test' }, { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' }, { host: 'evil.test' }]) {
      const denied = await signIn(TOKEN, headers);
      assert.equal(denied.status, 403);
      assert.ok(!denied.headers['set-cookie']);
    }
    check('dashboard login accepts a local link or token and rejects foreign form requests');

    const rejected = await request(port, '/?token=wrong-token');
    assert.equal(rejected.status, 401);

    const anonymous = await request(port, '/api/state');
    assert.equal(anonymous.status, 401, 'API without cookie must be rejected');
    assert.match(String(anonymous.headers['content-type']), /text\/html/);

    const crossOrigin = await call('/api/state', { headers: { origin: 'http://evil.test' } });
    assert.equal(crossOrigin.status, 403);

    const crossSite = await call('/api/state', { headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(crossSite.status, 403);
    passed += 1;
    console.log('ok auth, origin and cross-site guards');

    const state = await call('/api/state');
    assert.equal(state.status, 200);
    assert.equal(state.json.ok, true);
    for (const key of ['node', 'chrome', 'vault', 'cache', 'config', 'links', 'counts', 'active']) {
      assert.ok(key in state.json, `state.${key} missing`);
    }
    assert.equal(state.json.vault.exists, false, 'temp root has no vault');
    assert.equal(state.json.links.count, 1);
    assert.equal(state.json.config.geminiKeyCount, 1);
    assert.ok(!('geminiApiKeys' in state.json.config), 'state must never expose gemini keys');
    assert.match(String(state.headers['content-security-policy']), /default-src 'self'/);
    assert.match(String(state.headers['cache-control']), /no-store/);
    passed += 1;
    console.log('ok /api/state shape, CSP and no-store');

    const config = await call('/api/config');
    assert.equal(config.status, 200);
    assert.ok(!('geminiApiKeys' in config.json.config));
    assert.equal(config.json.config.geminiKeyCount, 1);

    const saved = await call('/api/config', {
      method: 'PUT',
      body: { config: { concurrency: 99, apiTimeoutSec: 1, mode: 'khong-hop-le', prescan: false } },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.config.concurrency, 8, 'concurrency clamps to 8');
    assert.equal(saved.json.config.apiTimeoutSec, 5, 'apiTimeoutSec clamps to 5');
    assert.equal(saved.json.config.mode, 'api', 'invalid mode keeps the previous value');
    assert.equal(saved.json.config.prescan, false);
    assert.ok(saved.json.warnings.length >= 2, 'clamping must be reported');
    const rawConfig = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
    assert.deepEqual(rawConfig.geminiApiKeys, [GEMINI_KEY], 'gemini keys preserved on disk');

    const badConfig = await call('/api/config', { method: 'PUT', body: { config: { headless: 'yes' } } });
    const configuredTargets = await call('/api/config', {
      method: 'PUT',
      body: { config: { submissionTargets: { score: { target: 8, jitter: 0.25 } } } },
    });
    assert.equal(configuredTargets.status, 200);
    assert.deepEqual(configuredTargets.json.config.submissionTargets, { time: null, score: { target: 8, jitter: 0.25 } });
    const badTargets = await call('/api/config', {
      method: 'PUT',
      body: { config: { submissionTargets: { score: { target: 8, jitter: -1 } } } },
    });
    assert.equal(badTargets.status, 400);
    assert.equal(badConfig.status, 400);
    passed += 1;
    console.log('ok config clamping, warnings and key preservation');

    const accounts = await call('/api/accounts');
    assert.equal(accounts.status, 200);
    assert.deepEqual(accounts.json.accounts, []);

    const tests = await call('/api/tests');
    assert.equal(tests.status, 200);
    assert.equal(tests.json.tests.length, 2, 'links plus cache-only tests are merged');
    const byId = new Map(tests.json.tests.map(test => [test.testId, test]));
    assert.equal(byId.get(TEST_ID).cache.questionCount, 2);
    assert.equal(byId.get(TEST_ID).cache.answerCount, 1);
    assert.ok(byId.get(TEST_ID).match, 'match report applies to its own test id');
    assert.equal(byId.get(TEST_ID).match.issues.length, 1);
    assert.equal(byId.get(CACHE_ONLY_ID).url, null, 'cache-only test has no link');
    assert.ok(byId.get(CACHE_ONLY_ID).cache.exists);
    passed += 1;
    console.log('ok /api/tests merges links with cache-only tests');

    const logs = await call('/api/logs');
    assert.equal(logs.status, 200);
    assert.equal(logs.json.logs.length, 1);
    assert.equal(logs.json.logs[0].total, 2);
    assert.equal(logs.json.logs[0].ok, 1);
    assert.equal(logs.json.logs[0].failed, 0, 'a skipped row is not a failure');
    assert.equal(logs.json.logs[0].skipped, 1);
    assert.equal(logs.json.logs[0].submitted, 1);
    assert.equal(logs.json.logs[0].scored, 1, 'only rows with a real score are counted');
    assert.equal(logs.json.logs[0].averageScore, 9);
    assert.equal(logs.json.logs[0].pendingScores, 0, 'an ordinary skipped row is not pending grading');

    const detail = await call(`/api/logs/${encodeURIComponent(logs.json.logs[0].name)}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.rows.length, 2);
    for (const key of ['accountAlias', 'url', 'testId', 'ok', 'skipped', 'reason', 'score', 'submitted', 'model', 'partial', 'answered', 'blank', 'partiallyFilled', 'unknown', 'notReached', 'failedQuestions']) {
      assert.ok(key in detail.json.rows[0], `log row.${key} missing`);
    }
    const badName = await call('/api/logs/..%2Fpackage.json');
    assert.ok(badName.status === 400 || badName.status === 404, 'log filename must be allowlisted');
    passed += 1;
    console.log('ok /api/logs summary, detail rows and filename allowlist');

    const noConfirm = await call('/api/runs', { method: 'POST', body: { submit: true } });
    assert.equal(noConfirm.status, 400);
    assert.match(noConfirm.json.error.message, /NOP/);
    const wrongConfirm = await call('/api/runs', { method: 'POST', body: { submit: true, confirm: 'yes' } });
    assert.equal(wrongConfirm.status, 400);
    const badMode = await call('/api/runs', { method: 'POST', body: { mode: 'nope' } });
    assert.equal(badMode.status, 400);
    passed += 1;
    console.log('ok /api/runs submit gate and validation');

    const geminiGet = await call('/api/gemini');
    assert.equal(geminiGet.status, 200);
    assert.equal(geminiGet.json.gemini.localKeyCount, 1);
    assert.equal(geminiGet.json.gemini.externalKeyCount, 0);
    assert.equal(geminiGet.json.gemini.totalKeyCount, 1 + geminiGet.json.gemini.envKeyCount);
    assert.match(geminiGet.json.gemini.maskedLocalKeys[0].masked, /••••/);
    assert.equal(JSON.stringify(geminiGet.json).includes(GEMINI_KEY), false, 'raw key must never appear in GET /api/gemini');

    const externalFile = path.join(tmp, 'external-gemini.json');
    fs.writeFileSync(externalFile, JSON.stringify({ geminiApiKeys: [FAKE_GEMINI], models: { primary: 'gemini-2.5-flash' } }));
    const geminiPut = await call('/api/gemini', {
      method: 'PUT',
      body: {
        addKeys: [FAKE_GEMINI],
        models: { primary: 'gemini-2.5-flash', fallback1: 'gemini-2.5-pro' },
        configPaths: [externalFile],
      },
    });
    assert.equal(geminiPut.status, 200);
    assert.equal(geminiPut.json.gemini.localKeyCount, 2);
    assert.equal(geminiPut.json.gemini.externalKeyCount, 1);
    assert.equal(geminiPut.json.gemini.totalKeyCount, geminiGet.json.gemini.totalKeyCount + 1, 'duplicate local+external key deduplicates');
    assert.equal(geminiPut.json.gemini.models.primary, 'gemini-2.5-flash');
    assert.equal(geminiPut.json.gemini.configPaths.length, 1);
    assert.equal(JSON.stringify(geminiPut.json).includes(FAKE_GEMINI), false, 'raw key must never appear in PUT /api/gemini');

    const geminiDel = await call('/api/gemini', { method: 'PUT', body: { removeKeyIndex: 1 } });
    assert.equal(geminiDel.status, 200);
    assert.equal(geminiDel.json.gemini.localKeyCount, 1);

    const badModel = await call('/api/gemini', { method: 'PUT', body: { models: { primary: 'gpt-4o' } } });
    assert.equal(badModel.status, 400);
    passed += 1;
    console.log('ok /api/gemini masks keys, saves models and external paths');

    const verifySnap = await call('/api/accounts/verify');
    assert.equal(verifySnap.status, 200);
    assert.equal(verifySnap.json.verification.running, false);

    const scoreSnap = await call('/api/scores/refresh');
    assert.equal(scoreSnap.status, 200);
    assert.equal(scoreSnap.json.refresh.running, false);
    const scoreStart = await call('/api/scores/refresh', { method: 'POST', body: {} });
    assert.equal(scoreStart.status, 202);
    assert.equal(scoreStart.json.refresh.running, false, 'missing refresher script in the temp root is reported, not crashed');

    assert.equal((await call('/api/runs/missing-id/prompt')).status, 404);
    assert.equal((await call('/api/runs/missing-id/input', { method: 'POST', body: {} })).status, 400);
    assert.equal((await call('/api/runs/missing-id/input', { method: 'POST', body: { text: '[]' } })).status, 404);
    passed += 1;
    console.log('ok /api/accounts/verify and /api/runs/:id/{prompt,input} validation');

    const written = await call('/api/links', {
      method: 'PUT',
      body: { text: `# ghi chu\n${FIRST_URL}\n${SECOND_URL}\n${SECOND_URL}\nhttps://example.com/khong-hop-le` },
    });
    assert.equal(written.status, 200);
    assert.equal(written.json.count, 2);
    assert.equal(written.json.added, 1, 'only the cache-only link is new');
    assert.equal(written.json.duplicates, 1);
    assert.equal(written.json.invalid.length, 1);
    const linksFile = fs.readFileSync(path.join(tmp, 'bulk-tests.txt'), 'utf8');
    assert.equal(linksFile, `# ghi chu\n${FIRST_URL}\n${SECOND_URL}\n`, 'file is replaced, comments preserved');

    const cleared = await call('/api/links', { method: 'PUT', body: { text: `${SECOND_URL}\n` } });
    assert.equal(cleared.json.count, 1);
    assert.equal(cleared.json.removed, 1);
    passed += 1;
    console.log('ok PUT /api/links replaces the file and reports add/remove/invalid');

    const noConfirmCache = await call('/api/cache/clear', { method: 'POST', body: {} });
    assert.equal(noConfirmCache.status, 400);
    const confirmed = await call('/api/cache/clear', { method: 'POST', body: { confirm: 'XOA' } });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.json.removed.tests, 2);
    assert.equal(confirmed.json.removed.prompts, 1);
    assert.equal(confirmed.json.removed.temp, 1);
    assert.equal(confirmed.json.removed.reports, 1);
    assert.equal(fs.readdirSync(path.join(tmp, 'cache', 'tests')).length, 0);
    assert.ok(fs.existsSync(path.join(tmp, 'logs')), 'logs survive the cache cleanup');
    assert.ok(fs.existsSync(path.join(tmp, 'config.json')), 'config survives the cache cleanup');
    passed += 1;
    console.log('ok POST /api/cache/clear needs the typed confirmation and spares logs/config');

    const page = await call('/');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-type']), /text\/html/);
    const script = await call('/assets/js/app.js');
    assert.equal(script.status, 200);
    assert.match(String(script.headers['content-type']), /javascript/);
    const css = await call('/assets/css/tokens.css');
    assert.equal(css.status, 200);
    assert.match(String(css.headers['content-type']), /text\/css/);
    assert.equal((await call('/assets/js/khong-co.js')).status, 404);
    passed += 1;
    console.log('ok static assets are served with the right MIME types');

    for (const rawPath of [
      '/assets/../package.json',
      '/%2e%2e/package.json',
      '/assets/%2e%2e/%2e%2e/package.json',
      '/.git/config',
    ]) {
      const attempt = await request(port, rawPath, { headers: { cookie } });
      assert.equal(attempt.status, 404, `traversal must be refused: ${rawPath}`);
    }
    passed += 1;
    console.log('ok traversal and dotfile requests are refused');

    const huge = 'x'.repeat(1024 * 1024 + 1024);
    let oversizedStatus = 0;
    try {
      oversizedStatus = (await call('/api/config', { method: 'PUT', body: { config: { note: huge } } })).status;
    } catch (error) {
      oversizedStatus = 413;
    }
    assert.equal(oversizedStatus, 413, 'bodies over 1 MiB are rejected');
    passed += 1;
    console.log('ok request body cap');

    const unknown = await call('/api/khong-ton-tai');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error.code, 'NOT_FOUND');
    passed += 1;
    console.log('ok unknown API routes answer JSON 404');

    const sample = [
      `key=${FAKE_GEMINI}`,
      FAKE_GATEWAY,
      FAKE_ANTHROPIC,
      `Authorization: Bearer ${FAKE_BEARER}`,
      `{"password":"${FAKE_PASSWORD}"}`,
      `password=${FAKE_PASSWORD}`,
    ].join('\n');
    const clean = redact(sample);
    for (const secret of [FAKE_GEMINI, FAKE_GATEWAY, FAKE_ANTHROPIC, FAKE_BEARER, FAKE_PASSWORD]) {
      assert.equal(clean.includes(secret), false, `redact must hide ${secret.slice(0, 4)}…`);
    }
    passed += 1;
    console.log('ok redact hides every supported secret shape');

    const { toCsv } = await import(pathToFileURL(path.join(root, 'dashboard/assets/js/export.js')).href);
    const csv = toCsv(
      [
        { key: 'a', label: 'Tên' },
        { key: 'b', label: 'Ghi chú' },
      ],
      [
        { a: 'x,y', b: 'say "hi"' },
        { a: 'dòng\nmới', b: '' },
      ],
    );
    const lines = csv.replace(/\r\n$/, '').split('\r\n');
    assert.equal(lines.length, 3, 'header plus two rows, CRLF separated');
    assert.equal(lines[0], 'Tên,Ghi chú');
    assert.equal(lines[1], '"x,y","say ""hi"""');
    assert.equal(lines[2], '"dòng\nmới",');

    const format = await import(pathToFileURL(path.join(root, 'dashboard/assets/js/format.js')).href);
    assert.equal(format.testIdFromUrl(FIRST_URL), TEST_ID);
    assert.equal(format.testIdFromUrl('http://app.onluyen.vn/school/test/' + TEST_ID), null, 'https only');
    assert.equal(format.testIdFromUrl('https://azota.vn/test/' + TEST_ID), null, 'onluyen host only');
    assert.equal(format.testIdFromUrl('https://app.onluyen.vn/school/test/' + TEST_ID + '/'), TEST_ID, 'trailing slash ok');
    assert.equal(format.testIdFromUrl('https://app.onluyen.vn/school/test/practice/' + TEST_ID), TEST_ID, 'practice path ok');
    assert.equal(format.testIdFromUrl('not a url'), null);
    assert.equal(format.truncate('abcdef', 4).endsWith('…'), true);
    passed += 1;
    console.log('ok CSV quoting/CRLF and format helpers');

    const registry = await import(pathToFileURL(path.join(root, 'dashboard/assets/js/screens/registry.js')).href);
    assert.deepEqual(
      registry.screens.map(screen => screen.id),
      ['overview', 'runs', 'accounts', 'tests', 'results', 'settings'],
    );
    for (const screen of registry.screens) {
      assert.ok(fs.existsSync(path.join(root, screen.module)), `missing ${screen.module}`);
      assert.ok(fs.existsSync(path.join(root, screen.css)), `missing ${screen.css}`);
      const module = await import(pathToFileURL(path.join(root, screen.module)).href);
      assert.equal(module.meta.id, screen.id);
      assert.equal(typeof module.mount, 'function');
      const source = fs.readFileSync(path.join(root, screen.module), 'utf8');
      assert.doesNotMatch(source, /innerHTML\s*=/, `${screen.module} must not assign innerHTML`);
      assert.doesNotMatch(source, /https?:\/\/(?!app\.onluyen\.vn)/, `${screen.module} must not call an external host`);
    }
    passed += 1;
    console.log('ok six screens exist, import and expose meta/mount');

    const html = fs.readFileSync(path.join(root, 'dashboard/index.html'), 'utf8');
    for (const id of ['skip', 'view', 'rail', 'dock', 'toasts', 'status-strip']) {
      assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
    }
    assert.match(html, /<script type="module"[^>]*app\.js/);
    assert.doesNotMatch(html, /\sstyle=/, 'index.html must not use inline styles (CSP)');
    assert.doesNotMatch(html, /\son[a-z]+=/, 'index.html must not use inline handlers');
    passed += 1;
    console.log('ok index.html shell, module script and no inline style/handler');

    const pipeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olk-dash-pipe-'));
    let pipeApp = null;
    try {
      seed(pipeTmp);
      fs.mkdirSync(path.join(pipeTmp, 'cli'), { recursive: true });
      const promptFile = path.join(pipeTmp, 'cache', 'prompts', `${TEST_ID}-prompt.txt`);
      const imagesDir = path.join(pipeTmp, 'cache', 'prompts', `${TEST_ID}-images`);
      fs.mkdirSync(imagesDir, { recursive: true });
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      );
      fs.writeFileSync(path.join(imagesDir, 'cau-13-anh-01.png'), pngBytes);
      const runnerPath = path.join(root, 'cli', 'bulk-runner.js');
      fs.writeFileSync(path.join(pipeTmp, 'cli', 'bulk-runner.js'), [
        "const fs = require('node:fs');",
        `const { askExternalAnswerPayload, parseArgs, resolveRunnerOptions } = require(${JSON.stringify(runnerPath)});`,
        "if (!process.argv.includes('--stdin-prompt')) process.exit(2);",
        "const targets = resolveRunnerOptions(parseArgs(process.argv.slice(2))).submissionTargets;",
        "if (targets.time?.minMinutes !== 15 || targets.score?.target !== 8 || targets.score?.jitter !== .25) process.exit(5);",
        `const promptFile = ${JSON.stringify(promptFile)};`,
        `const imagesDir = ${JSON.stringify(imagesDir)};`,
        "fs.writeFileSync(promptFile, 'PROMPT SAMPLE\\n1. Cau 1?', 'utf8');",
        "(async () => {",
        "  const pasted = await askExternalAnswerPayload(",
        `    ${JSON.stringify(TEST_ID)},`,
        "    2,",
        "    { charCount: 24, promptFile, copied: true, imageCount: 1, imagesDir, savedImages: [{ name: 'cau-13-anh-01.png' }] },",
        "    { allowPipedStdin: true }",
        "  );",
        "  if (!Array.isArray(pasted) || pasted.length !== 1 || pasted[0]?.dap_an !== 'A') process.exit(3);",
        "  console.log('  JSON từ AI bên ngoài khớp 2/2 câu.');",
        `  console.log('Tổng cộng 1/1 lượt bài thành công (0 bỏ qua). Log: ' + ${JSON.stringify(path.join(pipeTmp, 'logs', 'bulk-2026-01-02T03-04-05-000Z.json'))});`,
        "  process.stdin.resume();",
        "})().catch(err => { console.error(err); process.exit(4); });",
      ].join('\n'));

      pipeApp = await startDashboard({ port: 0, token: TOKEN, root: pipeTmp });
      const pipeCookie = await exchangeToken(pipeApp.port);
      const pCall = (p, options) => request(pipeApp.port, p, { ...options, headers: { cookie: pipeCookie, ...(options?.headers || {}) } });
      const started = await pCall('/api/runs', {
        method: 'POST',
        body: { mode: 'prompt', accounts: ['acc1'], links: [FIRST_URL], dryRun: true,
          submissionTargets: { time: { minMinutes: 15 }, score: { target: 8, jitter: 0.25 } } },
      });
      assert.equal(started.status, 202);
      assert.deepEqual(started.json.run.submissionTargets, {
        time: { minMinutes: 15, jitterMinutes: 2 }, score: { target: 8, jitter: 0.25 },
      });
      const runId = started.json.run.id;

      let waitingRun = null;
      for (let attempt = 0; attempt < 40; attempt++) {
        const list = await pCall('/api/runs');
        if (list.json.active?.waitingPrompt) {
          waitingRun = list.json.active;
          break;
        }
        await new Promise(r => setTimeout(r, 50));
      }
      assert.ok(waitingRun && waitingRun.waitingPrompt, 'active.waitingPrompt must populate from runner prompt output');
      assert.equal(waitingRun.waitingPrompt.testId, TEST_ID);
      assert.equal(waitingRun.waitingPrompt.missingCount, 2);

      const promptRes = await pCall(`/api/runs/${runId}/prompt`);
      assert.equal(promptRes.status, 200);
      assert.equal(promptRes.json.prompt, 'PROMPT SAMPLE\n1. Cau 1?');
      assert.equal(promptRes.json.images.length, 1);
      assert.equal(promptRes.json.images[0].name, 'cau-13-anh-01.png');

      const imgRes = await pCall(`/api/runs/${runId}/prompt-images/cau-13-anh-01.png`);
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers['content-type'], 'image/png');
      assert.match(String(imgRes.headers['content-disposition']), /^inline;/);

      const imgDl = await pCall(`/api/runs/${runId}/prompt-images/cau-13-anh-01.png?download=1`);
      assert.equal(imgDl.status, 200);
      assert.match(String(imgDl.headers['content-disposition']), /^attachment;/);

      assert.equal((await pCall(`/api/runs/${runId}/prompt-images/..%2Fpackage.json`)).status, 404);

      const sent = await pCall(`/api/runs/${runId}/input`, {
        method: 'POST',
        body: { text: '```json\n{\n  "answers": [{"cau": 1, "dap_an": "A"}]\n}\n```' },
      });
      assert.equal(sent.status, 200);
      assert.equal(sent.json.run.waitingPrompt, null);

      let finishedRun = null;
      for (let attempt = 0; attempt < 40; attempt++) {
        const list = await pCall('/api/runs');
        const found = list.json.runs.find(r => r.id === runId);
        if (found && found.status !== 'running') {
          finishedRun = found;
          break;
        }
        await new Promise(r => setTimeout(r, 50));
      }
      assert.ok(finishedRun, 'prompt child run must complete cleanly');
      assert.equal(finishedRun.status, 'done');
      assert.equal(finishedRun.exitCode, 0);
      assert.equal((await pCall(`/api/runs/${runId}/prompt`)).status, 404);
    } finally {
      if (pipeApp) await pipeApp.close();
      fs.rmSync(pipeTmp, { recursive: true, force: true });
    }
    passed += 1;
    console.log('ok interactive prompt pipeline waits, serves /prompt and finishes via POST /input');

    console.log(`\nOK: ${passed} dashboard checks passed.`);
  } finally {
    if (app) await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function seed(tmp) {
  fs.cpSync(path.join(root, 'dashboard'), path.join(tmp, 'dashboard'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'cache', 'tests'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'cache', 'prompts'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'cache', 'dashboard'), { recursive: true });

  fs.writeFileSync(
    path.join(tmp, 'config.json'),
    `${JSON.stringify(
      {
        headless: true,
        concurrency: 3,
        prescan: true,
        prescanConcurrency: 3,
        mode: 'api',
        apiTimeoutSec: 90,
        geminiApiKeys: [GEMINI_KEY],
      },
      null,
      2,
    )}\n`,
  );

  fs.writeFileSync(path.join(tmp, 'bulk-tests.txt'), `# danh sach bai\n${FIRST_URL}\n`);

  fs.writeFileSync(
    path.join(tmp, 'cache', 'tests', `${TEST_ID}.json`),
    JSON.stringify({
      testId: TEST_ID,
      title: 'Đề kiểm tra số 1',
      updatedAt: '2026-01-02T03:00:00.000Z',
      questions: [{}, {}],
      answers: [{ snapshot_id: 'snap-1' }],
    }),
  );
  fs.writeFileSync(
    path.join(tmp, 'cache', 'tests', `${CACHE_ONLY_ID}.json`),
    JSON.stringify({ testId: CACHE_ONLY_ID, updatedAt: '2026-01-01T00:00:00.000Z', questions: [{}], answers: [] }),
  );
  fs.writeFileSync(path.join(tmp, 'cache', 'prompts', 'prompt-1.md'), '# prompt');
  fs.writeFileSync(path.join(tmp, 'cache', 'dashboard', 'links-run.txt'), FIRST_URL);
  fs.writeFileSync(
    path.join(tmp, 'cache', 'onluyen-match-report.json'),
    JSON.stringify({
      ok: false,
      count: 2,
      readyCount: 1,
      testId: TEST_ID,
      issues: [{ number: 2, code: 'MISMATCH', status: 'unsupported', reason: 'Không so khớp được công thức.' }],
    }),
  );

  fs.writeFileSync(
    path.join(tmp, 'logs', 'bulk-2026-01-02T03-04-05-000Z.json'),
    JSON.stringify({
      createdAt: '2026-01-02T03:04:05.000Z',
      results: [
        {
          accountAlias: 'tài khoản 1',
          url: FIRST_URL,
          testId: TEST_ID,
          ok: true,
          skipped: false,
          reason: null,
          questions: 10,
          score: 9,
          submitted: true,
          gradingPending: false,
          model: 'gemini-2.0-flash',
        },
        {
          accountAlias: 'tài khoản 2',
          url: SECOND_URL,
          testId: CACHE_ONLY_ID,
          ok: false,
          skipped: true,
          reason: 'Bỏ qua do lỗi so khớp.',
          questions: 0,
          score: null,
          submitted: false,
          gradingPending: false,
          model: null,
        },
      ],
    }),
  );
}

function request(port, rawPath, options = {}) {
  const body = options.form ? new URLSearchParams(options.form).toString()
    : options.body === undefined ? null : JSON.stringify(options.body);
  const headers = { ...(options.headers || {}) };
  if (body) {
    headers['content-type'] = options.form ? 'application/x-www-form-urlencoded' : 'application/json';
    headers['content-length'] = Buffer.byteLength(body);
  }
  if (options.origin) headers.origin = options.origin;

  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: rawPath, method: options.method || 'GET', headers },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_error) {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function exchangeToken(port) {
  const exchange = await request(port, `/?token=${TOKEN}`);
  const raw = exchange.headers['set-cookie'];
  const cookies = Array.isArray(raw) ? raw : [raw].filter(Boolean);
  return cookies.map(value => String(value).split(';')[0]).join('; ');
}

main().catch(error => {
  console.error('\nFAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
