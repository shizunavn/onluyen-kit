'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
if (!['linux', 'android'].includes(process.platform)) process.exit(0);
const runtime = require('../cli/browser');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onluyen-'));
const prefix = path.join(root, 'com.termux/files/usr');
const bin = path.join(prefix, 'bin');
function script(name, body) {
  fs.writeFileSync(path.join(bin, name), '#!/usr/bin/env bash\n' + body + '\n', { mode: 0o755 });
}
try {
  fs.mkdirSync(bin, { recursive: true });
  delete process.env.CHROME_PATH;
  delete process.env.PUPPETEER_EXECUTABLE_PATH;
  delete process.env.DISPLAY;
  if (process.platform === 'linux') {
    delete process.env.PREFIX;
    assert.deepEqual(runtime.launchOptions('/test', false).args, ['--start-maximized']);
  }
  process.env.PREFIX = prefix;
  script('chromium-browser', 'exit 1');
  assert.equal(runtime.detectChrome().path, path.join(bin, 'chromium-browser'));
  assert.equal(runtime.launchOptions('/test', false).headless, true);
  process.env.DISPLAY = ':1';
  assert.equal(runtime.launchOptions('/test', false).headless, false);
  process.env.PUPPETEER_EXECUTABLE_PATH = process.execPath;
  assert.equal(runtime.detectChrome().path, process.execPath);
  delete process.env.PUPPETEER_EXECUTABLE_PATH;
  delete process.env.DISPLAY;

  // Record routes without launching the runner or making network requests.
  fs.copyFileSync(path.resolve(__dirname, '../start.sh'), path.join(root, 'start.sh'));
  fs.unlinkSync(path.join(bin, 'chromium-browser'));
  script('pkg', 'echo "pkg $*"');
  script('npm', 'echo "npm $* skip=$PUPPETEER_SKIP_DOWNLOAD"');
  script('termux-open-url', 'exit 0');
  script('node', 'if [[ $1 == -e ]]; then exit 0; fi; echo "$*"');
  const run = (...args) => execFileSync('bash', ['start.sh', ...args], {
    cwd: root, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, PATH: bin + ':' + process.env.PATH }
  });
  const setup = run('setup');
  assert.match(setup, /pkg install -y x11-repo/);
  assert.match(setup, /pkg install -y chromium/);
  assert.match(setup, /npm ci .*skip=true/);
  assert.match(setup, /cli\/doctor.js/);
  fs.mkdirSync(path.join(root, 'node_modules'));
  const dry = run('auto');
  assert.match(dry, /bulk-runner.js --headless --dry-run --auto --mode api --all-accounts/);
  assert.doesNotMatch(dry, /--submit/);
  const live = run('auto', '--account', 'fixture', '--submit');
  assert.doesNotMatch(live, /--all-accounts/);
  assert.match(live, /--account fixture --submit/);
  assert.throws(() => run('auto', '--account', '--submit'));
  assert.throws(() => run('scan', '--submit'));
  assert.match(run('dashboard'), /dashboard\/index.js --open/);
  assert.match(run('scan'), /--scan-only/);
  assert.match(run('accounts', 'verify'), /accounts.js verify/);
  console.log('OK: Termux bootstrap, browser discovery, CLI routing and dry-run default');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
