const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const manifest = JSON.parse(read('manifest.json'));
assert.equal(manifest.manifest_version, 3);
assert.ok(manifest.host_permissions.includes('https://app.onluyen.vn/*'));
assert.ok(manifest.host_permissions.includes('https://generativelanguage.googleapis.com/*'));
assert.equal(manifest.content_scripts[0].matches[0], 'https://app.onluyen.vn/*');
assert.ok(manifest.permissions.includes('scripting'));
assert.ok(manifest.web_accessible_resources.some(r => r.resources.includes('inject.js')));

for (const rel of manifest.content_scripts[0].js) {
  assert.ok(fs.existsSync(path.join(root, rel)), `Thiếu file trong manifest: ${rel}`);
}

const html = read('popup.html');
const popup = read('popup.js');
assert.match(popup, /\^\(\?:AIza\|AQ\\\.\)/, 'Popup must accept both AIza and AQ. Gemini keys');
assert.match(html, /AIza\.\.\. hoặc AQ\.\.\.\./, 'API key inputs must advertise AIza and AQ. support');
const referencedIds = [...popup.matchAll(/\$\('([^']+)'\)/g)].map(match => match[1]);
for (const id of new Set(referencedIds)) {
  assert.match(html, new RegExp(`id=["']${id}["']`), `popup.html thiếu #${id}`);
}

const touchStart = html.indexOf('@media (max-width: 400px), (pointer: coarse)');
const touchCss = touchStart >= 0 ? html.slice(touchStart, html.indexOf('</style>', touchStart)) : '';
const resumeTouchRule = /\.resume-banner button[^{]*\{([^}]*)\}/.exec(touchCss);
assert.ok(resumeTouchRule, 'Popup phải khai báo kích thước nút resume cho màn hình cảm ứng');
assert.match(resumeTouchRule[1], /min-height:\s*44px/, 'Nút resume banner phải cao tối thiểu 44px (chuẩn chạm iOS)');
assert.doesNotMatch(
  html.slice(0, html.indexOf('@media')),
  /max-width:\s*100vw/,
  'Không đặt max-width: 100vw ở body desktop vì Chrome/Edge popup sẽ bị co về ~254px'
);

const startHandlerStart = popup.indexOf("$('btnStartBot').addEventListener");
const startHandlerEnd = popup.indexOf("$('btnStopBot').addEventListener", startHandlerStart);
const startHandler = popup.slice(startHandlerStart, startHandlerEnd);
assert.ok(startHandlerStart >= 0 && startHandlerEnd > startHandlerStart, 'Missing Start Bot handler');
assert.ok(startHandler.includes("action: 'OL_START_BOT'"), 'Start Bot must send OL_START_BOT');
assert.ok(startHandler.includes('databaseText'), 'Start Bot must pass current databaseText');

const filesToScan = [
  'background.js', 'content.js', 'popup.js', 'inject.js', 'math-content.js',
  ...fs.readdirSync(path.join(root, 'core')).map(f => path.join('core', f)),
  ...fs.readdirSync(path.join(root, 'adapters')).map(f => path.join('adapters', f))
];
for (const file of filesToScan) {
  const source = read(file);
  assert.doesNotMatch(source, /azota\.vn/i, `${file} contains forbidden domain`);
}

const versionHelper = /function readExtensionVersion\(\)\s*\{[\s\S]{0,240}?\n\}/.exec(popup);
assert.ok(versionHelper, 'popup.js phải đọc version qua readExtensionVersion() thay vì gọi getManifest trực tiếp');
assert.match(versionHelper[0], /try\s*\{[\s\S]*getManifest[\s\S]*catch/, 'readExtensionVersion() phải bọc getManifest trong try/catch (Orion iOS có thể ném lỗi)');

const statusStart = popup.indexOf("action: 'OL_PING'");
const statusEnd = popup.indexOf('renderResumeBanner', statusStart);
assert.ok(statusStart >= 0 && statusEnd > statusStart, 'Missing OL_PING status block in popup.js');
const statusBlock = popup.slice(statusStart, statusEnd);
assert.ok(statusBlock.includes('readExtensionVersion()'), 'Cảnh báo tab chạy code cũ phải dùng readExtensionVersion()');
assert.doesNotMatch(statusBlock, /getManifest/, 'Không được gọi getManifest trực tiếp trong luồng trạng thái popup');
assert.ok(
  statusBlock.includes("$('statusText').textContent} — cần tải lại trang"),
  'Cảnh báo code cũ phải nối vào dòng "Đã kết nối", không được thay thế nó'
);

console.log(`OK: manifest + ${new Set(referencedIds).size} popup IDs + safety checks passed!`);
