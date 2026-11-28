const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

const MATH_SCRIPTS = [
  'core/dom-utils.js',
  'core/content-extract.js',
  'core/matcher.js',
  'core/prompt-builder.js',
  'math-content.js'
];

const DRIVER_SCRIPTS = MANIFEST.content_scripts?.[0]?.js || ['math-content.js', 'content.js'];

async function loadMathInPage(page) {
  for (const rel of MATH_SCRIPTS) {
    await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, rel), 'utf8') });
  }
}

async function loadDriverInPage(page) {
  for (const rel of DRIVER_SCRIPTS) {
    await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, rel), 'utf8') });
  }
}

module.exports = {
  ROOT,
  MANIFEST,
  MATH_SCRIPTS,
  DRIVER_SCRIPTS,
  loadMathInPage,
  loadDriverInPage
};
