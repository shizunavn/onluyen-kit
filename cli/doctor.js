'use strict';

const { detectChrome, launchBrowser, isTermux } = require('./browser');

async function check() {
  const { path } = detectChrome();
  if (!path) throw new Error('Không tìm thấy Chromium. Hãy đặt CHROME_PATH hoặc chạy bash start.sh setup trên Termux.');
  console.log(`Node ${process.version} · ${isTermux() ? 'Termux' : process.platform} · ${path}`);
  const browser = await launchBrowser(path, true);
  try {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setContent('<input id="test">');
    await page.type('#test', 'OK');
    if (await page.$eval('#test', el => el.value) !== 'OK') throw new Error('Không nhập được dữ liệu thử.');
    await context.close();
    console.log(`Puppeteer OK · ${await browser.version()} · Chạy bash start.sh để mở menu.`);
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error.message); process.exitCode = 1; });
