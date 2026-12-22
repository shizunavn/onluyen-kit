'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function isTermux() {
  return process.platform === 'android' ||
    (process.platform === 'linux' && /\/com\.termux\/files\/usr\/?$/.test(process.env.PREFIX || ''));
}

function defaultHeadless() {
  return isTermux() && !process.env.DISPLAY;
}

function executable(file) {
  if (!file) return false;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

function findExecutable(dir, names, depth) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_error) {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (names.includes(entry.name.toLowerCase()) && executable(path.join(dir, entry.name))) return path.join(dir, entry.name);
  }
  if (depth <= 0) return null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findExecutable(path.join(dir, entry.name), names, depth - 1);
    if (found) return found;
  }
  return null;
}

function detectChrome() {
  for (const file of [process.env.CHROME_PATH, process.env.PUPPETEER_EXECUTABLE_PATH]) {
    if (executable(file)) return { path: file, source: 'env' };
  }

  const candidates = [];
  if (isTermux()) {
    const bin = path.join(process.env.PREFIX || '/data/data/com.termux/files/usr', 'bin');
    candidates.push(path.join(bin, 'chromium-browser'), path.join(bin, 'chromium'));
  } else if (process.platform === 'win32') {
    const windowsNames = ['chrome.exe', 'msedge.exe'];
    for (const base of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
      if (!base) continue;
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(...windowsNames.map(name => path.join(base, 'Chromium', name)));
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }

  for (const candidate of candidates) {
    if (executable(candidate)) return { path: candidate, source: 'system' };
  }

  const cacheDir = process.env.PUPPETEER_CACHE_DIR || path.join(os.homedir(), '.cache', 'puppeteer');
  const cached = findExecutable(cacheDir, ['chrome.exe', 'chrome'], 4);
  if (executable(cached)) return { path: cached, source: 'puppeteer' };

  return { path: null, source: null };
}

function launchOptions(executablePath, headless) {
  const hidden = defaultHeadless() || headless;
  const args = hidden ? [] : ['--start-maximized'];
  if (isTermux()) args.push('--disable-dev-shm-usage', '--no-sandbox');
  return { executablePath, headless: hidden, defaultViewport: null, args };
}

function launchBrowser(executablePath, headless) {
  return require('puppeteer').launch(launchOptions(executablePath, headless));
}

module.exports = { detectChrome, defaultHeadless, isTermux, launchBrowser, launchOptions };
