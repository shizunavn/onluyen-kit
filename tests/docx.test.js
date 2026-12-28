const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');
const { prepareExam, enterTest, testIdFromUrl, historyUrlForTest, parseApiQuestions } = require('../cli/bulk-runner');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/docx-sections-16.html'), 'utf8');
const url = 'https://app.onluyen.vn/school/test/docx/docx-fixture';
const send = (page, message) => {
  const withStrict = ['OL_LOAD_DATABASE', 'OL_START_BOT'].includes(message?.action) && message.strict === undefined
    ? { ...message, strict: true }
    : message;
  return page.evaluate(payload => new Promise(resolve => {
    window.__CLI_CONTENT_LISTENER__(payload, {}, resolve);
  }), withStrict);
};

async function mount(browser, mode = {}) {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', r => r.respond({ status: 200, contentType: 'text/html', body: '<html></html>' }));
  await page.goto(url);
  await page.setContent(`<button id="submit">Nộp Bài</button><div class="answer-sheet">${Array.from({ length: 16 }, (_, i) => `<div class="option">${i + 1}</div>`).join('')}</div>${fixture}`);
  await page.evaluate(mode => {
    window.__answerClicks = 0; window.__submitClicks = 0; window.__navClicks = 0;
    document.querySelector('#submit').onclick = () => __submitClicks++;
    document.querySelectorAll('.answer-sheet .option').forEach(el => el.onclick = () => __navClicks++);
    if (mode.shortAnswer) {
      const root = [...document.querySelectorAll('.sections > .question[id]')].at(-1);
      const component = root.querySelector('app-docx-question-multiple-choice, app-docx-question-true-false-test');
      const short = document.createElement('app-docx-question-short-answer');
      short.innerHTML = '<div class="content-question">Tính 1 + 2.</div><div class="answer-box"><div class="answer-row"><input type="text"></div></div>';
      component.replaceWith(short);
      const input = short.querySelector('input');
      let edited = false;
      input.addEventListener('input', () => { edited = true; });
      input.addEventListener('blur', () => {
        if (!edited || !input.value.trim()) return;
        document.querySelector('.answer-sheet .option:last-child').classList.add('done');
      });
    }
    window.__ONLUYEN_CACHED_QUESTIONS__ = [...document.querySelectorAll('.sections > .question[id]')].map((root, i) => ({
      dataStandard: { stepId: root.id, stepIndex: i, options: Array(4).fill('6ac000000000000000000000') }
    }));
    // Model the live log: 18 API entries but only 16 question records.
    // Original API JSON was not supplied; heading content comes from the DOM fixture.
    const headings = [...document.querySelectorAll('.section-content')].map(el => ({ dataMaterial: { contentHtml: el.innerHTML } }));
    __ONLUYEN_CACHED_QUESTIONS__.splice(12, 0, headings[1]);
    __ONLUYEN_CACHED_QUESTIONS__.unshift(headings[0]);
    if (mode.packMaterial) __ONLUYEN_CACHED_QUESTIONS__ = [headings[0],
      { dataMaterial: { datas: __ONLUYEN_CACHED_QUESTIONS__.filter(item => item.dataStandard).map(item => item.dataStandard) } }, headings[1]];
    document.querySelectorAll('.sections > .question[id]').forEach((root, i) => {
      const tf = !!root.querySelector('app-docx-question-true-false-test');
      root.querySelectorAll('.item-answer').forEach(target => target.onclick = () => {
        __answerClicks++;
        if (mode.noRegistration) return;
        const peers = tf ? target.parentElement.querySelectorAll('.item-answer') : root.querySelectorAll('.item-answer');
        peers.forEach(el => el.classList.remove('active'));
        target.classList.add('active');
        const answered = !tf || [...root.querySelectorAll('.answer')].every(row => row.querySelector('.item-answer.active'));
        if (answered && !mode.noSave) document.querySelectorAll('.answer-sheet .option')[i].classList.add('done');
      });
    });
  }, mode);
  await enterTest(page);
  const prepared = await prepareExam(page);
  return { page, prepared };
}

function answersFor(prepared) {
  return prepared.questions.map(q => {
    const identity = { cau: q.number, id: q.sourceId, loai: q.answerType, snapshot_id: prepared.snapshot.id };
    if (q.answerType === 'SHORT') return { ...identity, dap_an: '3' };
    if (q.answerType === 'TF') return {
      ...identity,
      dap_an: { a: 'Đúng', b: 'Sai', c: 'Đúng', d: 'Sai' },
      noi_dung_cac_y: Object.fromEntries(q.choices.map(c => [c.label, c.text]))
    };
    return { ...identity, dap_an: 'A', noi_dung_dap_an: q.choices[0].text };
  });
}

async function mountPopup(browser, contentPage) {
  const popup = await browser.newPage();
  await popup.setContent(fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''));
  await popup.exposeFunction('__pageRequest', payload => send(contentPage, { ...payload, strict: payload?.strict ?? false }));
  await popup.evaluate(url => {
    window.__activeTab = { id: 1, url };
    window.__popupStore = {}; window.__clipboard = ''; window.__requests = []; window.__downloads = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.__clipboard = text; }
    } });
    window.chrome = {
      tabs: {
        query: async () => [window.__activeTab],
        sendMessage: async (_id, message) => { __requests.push(message); return __pageRequest(message); }
      },
      runtime: {
        getManifest: () => ({ version: 'test' }),
        onMessage: { addListener() {} },
        sendMessage: async msg => {
          if (msg?.action === 'OL_DOWNLOAD' || msg?.action === 'OL_DOWNLOAD_IMAGE') window.__downloads.push(msg);
          return { ok: true };
        }
      },
      storage: { local: {
        get: async () => __popupStore,
        set: async values => Object.assign(__popupStore, values),
        remove: async keys => keys.forEach(key => delete __popupStore[key])
      } }
    };
    // Polling is tested through explicit refreshes to make route changes deterministic.
    window.setInterval = () => 0;
  }, contentPage.url());
  await popup.addScriptTag({ path: path.join(__dirname, '../popup.js') });
  await popup.waitForFunction(() => document.querySelector('#statusText').textContent.includes('Đã kết nối'));
  return popup;
}

(async () => {
  assert.equal(testIdFromUrl(url), 'docx-fixture');
  assert.equal(historyUrlForTest(url), 'https://app.onluyen.vn/school/test/history/docx-fixture');
  const executablePath = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean).find(f => fs.existsSync(f));
  const browser = await puppeteer.launch({ ...(executablePath ? { executablePath } : {}), headless: true });
  try {
    const { page, prepared } = await mount(browser);
    assert.equal(prepared.count, 16);
    const raw = await page.evaluate(() => __ONLUYEN_CACHED_QUESTIONS__);
    assert.equal(raw.length, 18);
    assert.equal(parseApiQuestions(raw).length, 16);
    assert.equal((await send(page, { action: 'OL_PING' })).qCount, 16);
    assert.equal(await page.evaluate(() => __CLI_RUNTIME_MESSAGES__.find(m => m.action === 'OL_BADGE').text), '16');
    assert.equal(prepared.questions.filter(q => q.answerType === 'MCQ').length, 12);
    assert.equal(prepared.questions.filter(q => q.answerType === 'TF').length, 4);
    assert.equal(prepared.questions[0].sourceId, '6ac07dceb168a3fd526790a2');
    assert.ok(prepared.questions.every(q => q.choices.length === 4 && q.choices.every(c => c.text)));
    assert.ok(prepared.prompt.includes('Ứng xử số và bản quyền'));
    assert.ok(prepared.prompt.includes('Dữ liệu cần được xử lí'));
    assert.ok(prepared.questions[0].prompt.includes('TRẮC NGHIỆM NHIỀU LỰA CHỌN'));
    assert.ok(prepared.questions[12].prompt.includes('TRẮC NGHIỆM ĐÚNG/SAI'));
    assert.ok(!prepared.questions[12].prompt.includes('TRẮC NGHIỆM NHIỀU LỰA CHỌN'));
    assert.deepEqual(await page.evaluate(() => [__answerClicks, __submitClicks, __navClicks]), [0, 0, 0]);
    const answers = answersFor(prepared);
    const popup = await mountPopup(browser, page);
    assert.equal(await popup.$eval('#qCountPill', el => el.textContent), '16 câu');
    await popup.setViewport({ width: 254, height: 628 });
    assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth), 420, 'Desktop popup width must not shrink to 254px');
    await popup.setViewport({ width: 420, height: 628 });
    const popupUi = await popup.evaluate(() => ({
      tabsTruncated: [...document.querySelectorAll('.tab-btn')].some(el => el.scrollWidth > el.clientWidth),
      pillHeight: document.querySelector('#qCountPill').getBoundingClientRect().height
    }));
    assert.equal(popupUi.tabsTruncated, false, 'Popup tabs must fit without clipping');
    assert.ok(popupUi.pillHeight < 28, `Question count pill wrapped unexpectedly: ${popupUi.pillHeight}px`);
    for (const route of ['', 'step/', 'docx/', 'history/', 'result/']) {
      const routeUrl = `https://app.onluyen.vn/school/test/${route}docx-fixture`;
      await page.evaluate(routeUrl => history.replaceState(null, '', routeUrl), routeUrl);
      const ping = await send(page, { action: 'OL_PING' });
      assert.equal(ping.examKey, 'onluyen_saved_db:docx-fixture');
      assert.equal(await popup.evaluate(routeUrl => savedDbStorageKey(routeUrl), routeUrl), ping.examKey);
      assert.equal(testIdFromUrl(routeUrl), 'docx-fixture');
    }
    await page.evaluate(url => history.replaceState(null, '', url), url);
    await popup.click('#btnCopyPrompt');
    await popup.waitForFunction(() => !document.querySelector('#btnCopyPrompt').disabled);
    assert.match(await popup.$eval('#progressBox', el => el.textContent), /Đã tạo prompt cho 16 câu/);
    assert.ok(await popup.evaluate(() => __clipboard.includes('Ứng xử số và bản quyền')));
    assert.equal(await popup.evaluate(() => __downloads.length), 0, 'Copy Prompt should not trigger file downloads');
    await popup.click('#btnDownloadPrompt');
    await popup.waitForFunction(() => !document.querySelector('#btnDownloadPrompt').disabled);
    assert.match(await popup.$eval('#progressBox', el => el.textContent), /Đã tạo prompt cho 16 câu và tải file prompt/);
    const downloaded = await popup.evaluate(() => __downloads);
    assert.equal(downloaded.length, 1);
    assert.equal(downloaded[0].action, 'OL_DOWNLOAD');
    assert.equal(downloaded[0].filename, 'OnluyenKit-prompt.txt');
    assert.equal(downloaded[0].saveAs, false);
    assert.ok(downloaded[0].content.includes('Ứng xử số và bản quyền'));
    await popup.$eval('#txtDatabase', (el, answers) => { el.value = JSON.stringify(answers); }, answers);
    await popup.click('#btnSaveDb');
    await popup.waitForFunction(() => /Đã nạp|❌/.test(document.querySelector('#progressBox').textContent));
    await popup.waitForFunction(() => !document.querySelector('#btnSaveDb').disabled);
    assert.match(await popup.$eval('#progressBox', el => el.textContent), /Đã nạp 16 câu/);
    assert.ok(await popup.evaluate(() => __popupStore['onluyen_saved_db:docx-fixture']));
    assert.equal(await popup.evaluate(() => __popupStore['onluyen_saved_db:docx']), undefined);
    assert.equal(await page.evaluate(() => window.__CLI_RUNTIME_MESSAGES__.filter(m => m.action === 'BOT_PROGRESS').length), 0);
    await popup.click('#btnStartBot');
    await popup.waitForFunction(() => !document.querySelector('#btnStartBot').disabled);
    assert.ok(!await popup.$eval('#progressBox', el => el.textContent.includes('❌')));
    await page.waitForFunction(() => __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_DONE' || m.action === 'BOT_ERROR'));
    const state = await page.evaluate(() => ({ clicks: __answerClicks, submits: __submitClicks, nav: __navClicks,
      done: document.querySelectorAll('.answer-sheet .option.done').length, messages: __CLI_RUNTIME_MESSAGES__ }));
    assert.ok(!state.messages.some(m => m.action === 'BOT_ERROR'), JSON.stringify(state.messages));
    assert.equal(state.messages.find(m => m.action === 'BOT_DONE').completed, 16);
    assert.equal(state.clicks, 28); // 12 MCQ and all 16 TF statements.
    assert.equal(state.done, 16);
    assert.equal(state.submits, 0);
    assert.equal(state.nav, 0);
    assert.equal((await send(page, { action: 'OL_PING' })).examKey, 'onluyen_saved_db:docx-fixture');
    // A real assignment change still rejects an in-flight old response.
    await popup.evaluate(() => {
      const send = chrome.tabs.sendMessage;
      chrome.tabs.sendMessage = async (id, message) => {
        const response = await send(id, message);
        if (message.action === 'OL_GET_AI_PROMPT') __activeTab.url = 'https://app.onluyen.vn/school/test/docx/another-assignment';
        return response;
      };
    });
    await popup.click('#btnCopyPrompt');
    await popup.waitForFunction(() => !document.querySelector('#btnCopyPrompt').disabled);
    assert.match(await popup.$eval('#progressBox', el => el.textContent), /Đã chuyển sang bài khác/);
    await popup.close();
    await send(page, { action: 'OL_START_BOT', json: answers });
    await page.waitForFunction(() => !window.__BOT_RUNNING__);
    assert.equal(await page.evaluate(() => __answerClicks), 28, 'Saved DOCX selections are not toggled again');
    await page.close();

    const grouped = await mount(browser, { packMaterial: true });
    assert.equal(await grouped.page.evaluate(() => __ONLUYEN_RAW_DATA__.questions.length), 3);
    assert.equal(grouped.prepared.count, 16);
    assert.equal((await send(grouped.page, { action: 'OL_PING' })).qCount, 16);
    assert.equal(await grouped.page.evaluate(() => __CLI_RUNTIME_MESSAGES__.find(m => m.action === 'OL_BADGE').text), '16');
    await grouped.page.close();

    const shuffled = await mount(browser);
    const original = answersFor(shuffled.prepared);
    await shuffled.page.evaluate(() => {
      const root = document.querySelector('.sections > .question[id]');
      const labels = [...root.querySelectorAll('.item-answer')];
      const contents = [...root.querySelectorAll('.option-content')];
      [contents[0].innerHTML, contents[1].innerHTML] = [contents[1].innerHTML, contents[0].innerHTML];
      const tf = document.querySelector('app-docx-question-true-false-test');
      const statements = [...tf.querySelectorAll('.option-content')];
      [statements[0].innerHTML, statements[1].innerHTML] = [statements[1].innerHTML, statements[0].innerHTML];
    });
    const reordered = await send(shuffled.page, { action: 'OL_START_BOT', json: original });
    assert.equal(reordered.ok, true, reordered.error);
    await shuffled.page.waitForFunction(() => __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_DONE' || m.action === 'BOT_ERROR'));
    assert.equal(await shuffled.page.$eval('.sections > .question[id] .item-answer.active', el => el.textContent.trim()), 'B');
    assert.equal(await shuffled.page.$eval('app-docx-question-true-false-test .answer .active', el => el.textContent), 'Sai');
    assert.ok(!await shuffled.page.evaluate(() => __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_ERROR')));
    await shuffled.page.close();

    for (const mode of [{ noRegistration: true }, { noSave: true }]) {
      const failed = await mount(browser, mode);
      await send(failed.page, { action: 'OL_START_BOT', json: answersFor(failed.prepared) });
      await failed.page.waitForFunction(() => __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_DONE'), { timeout: 180000 });
      const failedDone = await failed.page.evaluate(() => __CLI_RUNTIME_MESSAGES__.find(m => m.action === 'BOT_DONE'));
      assert.ok(failedDone, 'per-question DOM failures finish with BOT_DONE instead of aborting the whole exam');
      assert.equal(failedDone.answered, 0, 'no question counts as answered when the page never registers/saves it');
      assert.equal(await failed.page.evaluate(() => __submitClicks), 0);
      assert.ok(!await failed.page.evaluate(() => __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_ERROR')));
      await failed.page.close();
    }

    const invalid = await mount(browser);
    const badAnswers = answersFor(invalid.prepared);
    badAnswers[15].noi_dung_cac_y.d = 'Nội dung hoàn toàn khác.';
    const bad = await send(invalid.page, { action: 'OL_START_BOT', json: badAnswers });
    assert.equal(bad.ok, false);
    assert.equal(await invalid.page.evaluate(() => __answerClicks), 0);
    assert.equal(await invalid.page.evaluate(() => __submitClicks), 0);
    assert.equal((await send(invalid.page, { action: 'OL_PING' })).dbSize, 0);
    await invalid.page.close();

    const controls = await mount(browser);
    await controls.page.evaluate(() => document.querySelector('.sections > .question:last-of-type .answer').replaceChildren());
    const blocked = await send(controls.page, { action: 'OL_START_BOT', json: answersFor(controls.prepared) });
    // Source text is intact; execution resolves controls per question before clicking it.
    assert.equal(blocked.ok, true, blocked.error);
    await controls.page.waitForFunction(() => __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_DONE'), { timeout: 60000 });
    const blockedDone = await controls.page.evaluate(() => __CLI_RUNTIME_MESSAGES__.find(m => m.action === 'BOT_DONE'));
    assert.ok(blockedDone, 'missing controls fail only their own question');
    assert.equal(blockedDone.answered, 15);
    assert.deepEqual(blockedDone.failed.map(f => f.number), [16]);
    assert.equal(await controls.page.evaluate(() => __answerClicks), 24, 'the broken last question is never clicked');
    assert.equal(await controls.page.evaluate(() => __submitClicks), 0);
    assert.ok(!await controls.page.evaluate(() => __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_ERROR')));
    await controls.page.close();

    const incomplete = await mount(browser);
    await incomplete.page.evaluate(() => document.querySelector('.sections > .question:last-of-type').remove());
    const missing = await send(incomplete.page, { action: 'OL_PREPARE_EXAM' });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /15\/16 câu DOCX/);
    assert.match(missing.error, /Câu 16/);
    assert.ok(missing.report.issues.some(issue => issue.number === 16 && issue.code === 'NOT_RENDERED'));
    assert.equal(await incomplete.page.evaluate(() => __answerClicks), 0);
    await incomplete.page.close();

    const emptyChoice = await mount(browser);
    await emptyChoice.page.evaluate(() => document.querySelector('.sections > .question:last-of-type .option-content').replaceChildren());
    const empty = await send(emptyChoice.page, { action: 'OL_PREPARE_EXAM' });
    assert.equal(empty.ok, false);
    assert.match(empty.error, /Câu 16, ý a/);
    assert.ok(empty.report.issues.some(issue => issue.number === 16 && issue.label === 'a' && issue.code === 'NOT_RENDERED'));
    assert.equal(await emptyChoice.page.evaluate(() => __answerClicks), 0);
    await emptyChoice.page.close();

    const absentApiQuestion = await mount(browser);
    await absentApiQuestion.page.evaluate(() => {
      __ONLUYEN_CACHED_QUESTIONS__.push({ dataStandard: { stepId: 'unrendered-17', stepIndex: 16 } });
      window.postMessage({ type: 'ONLUYEN_RAW_TEST_DATA', payload: { questions: __ONLUYEN_CACHED_QUESTIONS__ } }, '*');
    });
    await absentApiQuestion.page.waitForFunction(() => __ONLUYEN_RAW_DATA__.questions.length === 19);
    const absent = await send(absentApiQuestion.page, { action: 'OL_PREPARE_EXAM' });
    assert.equal(absent.ok, false);
    assert.match(absent.error, /16\/17 câu DOCX; API: 17 câu trong 19 mục/);
    assert.equal(await absentApiQuestion.page.evaluate(() => __answerClicks), 0);
    await absentApiQuestion.page.close();

    const short = await mount(browser, { shortAnswer: true });
    const shortQuestion = short.prepared.questions.at(-1);
    assert.equal(shortQuestion.answerType, 'SHORT');
    assert.deepEqual(shortQuestion.choices, []);
    assert.equal(shortQuestion.expectedChoiceCount, 0);
    const startedShort = await send(short.page, { action: 'OL_START_BOT', json: answersFor(short.prepared) });
    assert.equal(startedShort.ok, true, startedShort.error);
    await short.page.waitForFunction(() => !window.__BOT_RUNNING__
      && __CLI_RUNTIME_MESSAGES__.some(message => message.action === 'BOT_DONE' || message.action === 'BOT_ERROR'));
    const shortState = await short.page.evaluate(() => ({
      value: document.querySelector('app-docx-question-short-answer input').value,
      saved: document.querySelector('.answer-sheet .option:last-child').classList.contains('done'),
      status: __CLI_RUNTIME_MESSAGES__.find(message => message.action === 'BOT_DONE')?.statuses.find(status => status.number === 16)?.status,
      submits: __submitClicks
    }));
    assert.deepEqual(shortState, { value: '3', saved: true, status: 'ANSWERED', submits: 0 });
    await short.page.close();

    // 2026 DOCX layout: .sections > .scroll-rest > .question[id] + app-docx-question-free-text (TinyMCE bridge & iframe fallback)
    const docx2026Page = await browser.newPage();
    await docx2026Page.setRequestInterception(true);
    docx2026Page.on('request', r => r.respond({ status: 200, contentType: 'text/html', body: '<html></html>' }));
    const docx2026Url = 'https://app.onluyen.vn/school/test/docx/6b110fa43b21c713ab149c3b';
    await docx2026Page.goto(docx2026Url);
    await docx2026Page.setContent(`
      <app-test-step-docx-2026>
        <div class="test-docx-2026-container">
          <div class="header"><div class="submit-button"><button id="submit2026">Nộp Bài</button></div></div>
          <div class="body-doing">
            <div class="left-side">
              <div class="answer-sheet"><div class="flat-grid">
                <div class="option"> 1 </div><div class="option"> 2 </div><div class="option"> 3 </div>
              </div></div>
            </div>
            <div class="right-side"><app-content-question-2026><div class="sections"><div class="scroll-rest">
              <div class="section-content" data-block-index="0"><div class="section-text"><p>KHÍ QUYỂN</p></div></div>
              <div class="question" id="6b12d462cb432f936b816d49" data-block-index="1">
                <div class="question-header"><div class="quetion-number">Câu 1: &nbsp;</div></div>
                <app-docx-question-multiple-choice><div class="question">
                  <div class="content"><div class="content-question"><p>Khu vực nào có nhiệt độ trung bình năm cao nhất?</p></div></div>
                  <div class="options">
                    <div class="option"><span class="item-answer"> A</span><span class="option-content"><p>Chí tuyến.</p></span></div>
                    <div class="option"><span class="item-answer"> B</span><span class="option-content"><p>Ôn đới.</p></span></div>
                    <div class="option"><span class="item-answer"> C</span><span class="option-content"><p>Cực.</p></span></div>
                    <div class="option"><span class="item-answer"> D</span><span class="option-content"><p>Xích đạo.</p></span></div>
                  </div>
                </div></app-docx-question-multiple-choice>
              </div>
              <div class="question" id="6b12d462cb432f936b816d70" data-block-index="2">
                <div class="question-header"><div class="quetion-number">Câu 2: &nbsp;</div></div>
                <app-docx-question-free-text><div class="question">
                  <div class="content"><div class="content-question">
                    <p>Cho bảng số liệu:</p>
                    <table class="table table-bordered"><tbody>
                      <tr><td>Vĩ độ</td><td>00</td><td>200</td></tr>
                      <tr><td>Nhiệt độ trung bình năm</td><td>24,5</td><td>-0,6</td></tr>
                    </tbody></table>
                    <p>a) Nhiệt độ giảm từ xích đạo về cực.</p>
                  </div></div>
                  <div class="answer"><app-tinymce-textarea><editor>
                    <textarea aria-hidden="" style="display:none"></textarea>
                    <div class="tox tox-tinymce" aria-disabled="false">
                      <iframe id="tiny-angular_q2_ifr" class="tox-edit-area__iframe"></iframe>
                    </div>
                  </editor></app-tinymce-textarea></div>
                </div></app-docx-question-free-text>
              </div>
              <div class="question" id="6b12d462cb432f936b816d77" data-block-index="3">
                <div class="question-header"><div class="quetion-number">Câu 3: &nbsp;</div></div>
                <app-docx-question-free-text><div class="question">
                  <div class="content"><div class="content-question">
                    <p>Cho biểu đồ:</p>
                    <p><img src="data:image/png;base64,iVBORw0KGgo=" alt=""></p>
                    <p>b) Chênh lệch là 3<sup>0</sup>C.</p>
                  </div></div>
                  <div class="answer"><app-tinymce-textarea><editor>
                    <textarea aria-hidden="" style="display:none"></textarea>
                    <div class="tox tox-tinymce" aria-disabled="false">
                      <iframe id="tiny-angular_q3_ifr" class="tox-edit-area__iframe"></iframe>
                    </div>
                  </editor></app-tinymce-textarea></div>
                </div></app-docx-question-free-text>
              </div>
            </div></div></app-content-question-2026></div>
          </div>
        </div>
      </app-test-step-docx-2026>
    `);
    await docx2026Page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../inject.js'), 'utf8') });
    await docx2026Page.evaluate(() => {
      window.__submitClicks2026 = 0;
      window.__mcqClicks2026 = 0;
      window.__tinymceSets2026 = 0;
      window.__fallbackInputs2026 = 0;
      document.querySelector('#submit2026').onclick = () => __submitClicks2026++;
      const sheet = [...document.querySelectorAll('.answer-sheet .option')];
      document.querySelectorAll('app-docx-question-multiple-choice .item-answer').forEach(el => {
        el.onclick = () => {
          __mcqClicks2026++;
          el.closest('.options').querySelectorAll('.item-answer').forEach(x => x.classList.remove('active'));
          el.classList.add('active');
          sheet[0].classList.add('done');
        };
      });
      const setupIframe = (id, dataId, sheetIndex, useTinymceApi) => {
        const iframe = document.getElementById(id);
        const doc = iframe.contentDocument;
        doc.open();
        doc.write(`<!doctype html><html><body><body-placeholder></body-placeholder></body></html>`);
        doc.close();
        doc.body.id = 'tinymce';
        doc.body.dataset.id = dataId;
        doc.body.setAttribute('contenteditable', 'true');
        doc.body.innerHTML = '<p></p>';
        const ta = iframe.closest('editor').querySelector('textarea');
        if (useTinymceApi) {
          window.__tinymceInstances = window.__tinymceInstances || {};
          window.__tinymceInstances[dataId] = {
            id: dataId,
            focus() {},
            setContent(html) {
              __tinymceSets2026++;
              doc.body.innerHTML = html;
            },
            save() { ta.value = doc.body.innerHTML; },
            setDirty() {},
            fire(evt) {
              if (evt === 'blur' && doc.body.innerText.trim()) sheet[sheetIndex].classList.add('done');
            },
            getElement() { return ta; }
          };
          window.tinymce = { get: key => window.__tinymceInstances[key] || null, editors: Object.values(window.__tinymceInstances) };
        } else {
          doc.body.addEventListener('blur', () => {
            __fallbackInputs2026++;
            if (doc.body.innerText.trim()) sheet[sheetIndex].classList.add('done');
          });
        }
      };
      setupIframe('tiny-angular_q2_ifr', 'tiny-angular_q2', 1, true);
      setupIframe('tiny-angular_q3_ifr', 'tiny-angular_q3', 2, false);
    });
    await enterTest(docx2026Page);
    const prepared2026 = await prepareExam(docx2026Page);
    assert.equal(prepared2026.count, 3);
    assert.equal(prepared2026.questions[0].answerType, 'MCQ');
    assert.equal(prepared2026.questions[1].answerType, 'ESSAY');
    assert.equal(prepared2026.questions[2].answerType, 'ESSAY');
    assert.equal(prepared2026.imageCount, 1);
    assert.ok(prepared2026.prompt.includes('Vĩ độ | 00 | 200'));
    assert.ok(prepared2026.prompt.includes('Nhiệt độ trung bình năm | 24,5 | -0,6'));
    assert.ok(prepared2026.prompt.includes('3°C'));
    assert.ok(prepared2026.prompt.includes('"loai": "ESSAY"'));
    const collected2026 = await send(docx2026Page, { action: 'OL_COLLECT' });
    assert.equal(collected2026.page.questions.length, 3);
    assert.ok(collected2026.page.questions[1].text.includes('Vĩ độ | 00 | 200'));

    const answers2026 = [
      { cau: 1, id: '6b12d462cb432f936b816d49', loai: 'MCQ', snapshot_id: prepared2026.snapshot.id, dap_an: 'D' },
      { cau: 2, id: '6b12d462cb432f936b816d70', loai: 'ESSAY', snapshot_id: prepared2026.snapshot.id, dap_an: 'a) Đúng' },
      { cau: 3, id: '6b12d462cb432f936b816d77', loai: 'FREE_TEXT', snapshot_id: prepared2026.snapshot.id, dap_an: { b: 'Sai (chênh 17°C)' } }
    ];
    const start2026 = await send(docx2026Page, { action: 'OL_START_BOT', json: answers2026 });
    assert.equal(start2026.ok, true, start2026.error);
    await docx2026Page.waitForFunction(() => !window.__BOT_RUNNING__ && __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_DONE' || m.action === 'BOT_ERROR'));
    const state2026 = await docx2026Page.evaluate(() => ({
      doneCount: document.querySelectorAll('.answer-sheet .option.done').length,
      mcqClicks: __mcqClicks2026,
      tinymceSets: __tinymceSets2026,
      fallbackInputs: __fallbackInputs2026,
      submits: __submitClicks2026,
      q2Text: document.getElementById('tiny-angular_q2_ifr').contentDocument.body.innerText.trim(),
      q3Text: document.getElementById('tiny-angular_q3_ifr').contentDocument.body.innerText.trim(),
      messages: __CLI_RUNTIME_MESSAGES__
    }));
    assert.ok(!state2026.messages.some(m => m.action === 'BOT_ERROR'), JSON.stringify(state2026.messages));
    assert.equal(state2026.messages.find(m => m.action === 'BOT_DONE').completed, 3);
    assert.equal(state2026.doneCount, 3);
    assert.equal(state2026.mcqClicks, 1);
    assert.equal(state2026.tinymceSets, 1);
    assert.equal(state2026.fallbackInputs, 1);
    assert.equal(state2026.submits, 0);
    assert.equal(state2026.q2Text, 'a) Đúng');
    assert.match(state2026.q3Text, /b\) Sai/);

    // Idempotent second run skips already-saved MCQ & ESSAY questions
    await send(docx2026Page, { action: 'OL_START_BOT', json: answers2026 });
    await docx2026Page.waitForFunction(() => !window.__BOT_RUNNING__);
    assert.deepEqual(await docx2026Page.evaluate(() => [__mcqClicks2026, __tinymceSets2026, __fallbackInputs2026]), [1, 1, 1]);

    // Disabled ESSAY editor fails only its own question; earlier questions still fill.
    await docx2026Page.evaluate(() => {
      document.querySelectorAll('.answer-sheet .option').forEach(el => el.classList.remove('done'));
      document.querySelectorAll('.item-answer').forEach(el => el.classList.remove('active'));
      document.querySelector('#tiny-angular_q3_ifr').closest('.tox-tinymce').setAttribute('aria-disabled', 'true');
    });
    const blocked2026 = await send(docx2026Page, { action: 'OL_START_BOT', json: answers2026 });
    assert.equal(blocked2026.ok, true, blocked2026.error);
    await docx2026Page.waitForFunction(() => !window.__BOT_RUNNING__ && __CLI_RUNTIME_MESSAGES__.filter(m => m.action === 'BOT_DONE').length >= 3, { timeout: 60000 });
    const blockedDone2026 = await docx2026Page.evaluate(() => [...__CLI_RUNTIME_MESSAGES__].reverse().find(m => m.action === 'BOT_DONE'));
    assert.equal(blockedDone2026.answered, 2, 'Q1 and Q2 fill; the disabled Q3 editor fails only Q3');
    assert.ok(blockedDone2026.statuses.some(s => s.number === 3 && s.status === 'PARTIALLY_FILLED'),
      'Q3 keeps its previous editor text, so it is partially filled rather than blank');
    assert.equal(await docx2026Page.evaluate(() => __mcqClicks2026), 2, 'Q1 MCQ fills before Q3 fails');
    assert.ok(!await docx2026Page.evaluate(() => __CLI_RUNTIME_MESSAGES__.some(m => m.action === 'BOT_ERROR')));

    // Prompt snapshot persists across content-script reload when signature is unchanged,
    // and partial popup import keeps the user's pasted JSON intact.
    await docx2026Page.evaluate(() => {
      document.querySelector('#tiny-angular_q3_ifr').closest('.tox-tinymce').setAttribute('aria-disabled', 'false');
      window.__persistedStore = {};
      chrome.storage.local.get = (keys, cb) => {
        if (Array.isArray(keys)) {
          const out = {};
          for (const k of keys) if (k in window.__persistedStore) out[k] = window.__persistedStore[k];
          cb(out);
        } else cb(window.__persistedStore);
      };
      chrome.storage.local.set = (obj, cb) => {
        Object.assign(window.__persistedStore, obj);
        if (cb) cb();
      };
      window.__ONLUYEN_STUDY_HELPER__ = false;
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.json'), 'utf8'));
    for (const rel of manifest.content_scripts[0].js) {
      await docx2026Page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '..', rel), 'utf8') });
    }
    const persistedPrompt = await send(docx2026Page, { action: 'OL_GET_AI_PROMPT' });
    assert.equal(persistedPrompt.ok, true);
    const persistedSnapId = persistedPrompt.prompt.match(/snapshot_id:\s*([a-f0-9]+)/)[1];
    assert.ok(await docx2026Page.evaluate(() => !!window.__persistedStore['onluyen_prompt_snapshot:onluyen_saved_db:6b110fa43b21c713ab149c3b']));

    // Simulate extension/content-script reload on the same unchanged page
    await docx2026Page.evaluate(() => {
      window.__ONLUYEN_STUDY_HELPER__ = false;
      window.__CLI_RUNTIME_MESSAGES__ = [];
    });
    for (const rel of manifest.content_scripts[0].js) {
      await docx2026Page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '..', rel), 'utf8') });
    }
    const reloadedLoad = await send(docx2026Page, {
      action: 'OL_LOAD_DATABASE',
      strict: true,
      json: [
        { cau: 1, id: '6b12d462cb432f936b816d49', loai: 'MCQ', snapshot_id: persistedSnapId, dap_an: 'D' },
        { cau: 2, id: '6b12d462cb432f936b816d70', loai: 'ESSAY', snapshot_id: persistedSnapId, dap_an: 'a) Đúng' },
        { cau: 3, id: '6b12d462cb432f936b816d77', loai: 'ESSAY', snapshot_id: persistedSnapId, dap_an: 'b) Sai' }
      ]
    });
    assert.equal(reloadedLoad.ok, true, reloadedLoad.error);
    assert.equal(reloadedLoad.count, 3);

    // Partial save in popup (e.g. expired snapshot_id) must keep original pasted JSON in #txtDatabase
    const popup2026 = await mountPopup(browser, docx2026Page);
    const expiredPayload = JSON.stringify({
      snapshot_id: 'expired-old-token',
      answers: [
        { cau: 1, id: '6b12d462cb432f936b816d49', loai: 'MCQ', dap_an: 'D' },
        { cau: 2, id: '6b12d462cb432f936b816d70', loai: 'ESSAY', dap_an: 'a) Đúng' },
        { cau: 3, id: '6b12d462cb432f936b816d77', loai: 'ESSAY', dap_an: 'b) Sai' }
      ]
    });
    await popup2026.$eval('#txtDatabase', (el, value) => { el.value = value; }, expiredPayload);
    await popup2026.click('#btnSaveDb');
    await popup2026.waitForFunction(() => /Đã nạp 2\/3 câu/.test(document.querySelector('#progressBox').textContent));
    assert.match(await popup2026.$eval('#progressBox', el => el.textContent), /Snapshot đã hết hạn/);
    assert.equal(await popup2026.$eval('#txtDatabase', el => el.value), expiredPayload, 'Partial import must preserve full user-pasted JSON in textarea');
    await popup2026.close();

    // Option shuffle after reload must still invalidate the persisted snapshot
    await docx2026Page.evaluate(() => {
      const opts = document.querySelectorAll('#\\36 b12d462cb432f936b816d49 .option-content');
      [opts[0].innerHTML, opts[3].innerHTML] = [opts[3].innerHTML, opts[0].innerHTML];
    });
    const afterShuffle = await send(docx2026Page, {
      action: 'OL_LOAD_DATABASE',
      strict: true,
      json: [
        { cau: 1, id: '6b12d462cb432f936b816d49', loai: 'MCQ', snapshot_id: persistedSnapId, dap_an: 'D' },
        { cau: 2, id: '6b12d462cb432f936b816d70', loai: 'ESSAY', snapshot_id: persistedSnapId, dap_an: 'a) Đúng' },
        { cau: 3, id: '6b12d462cb432f936b816d77', loai: 'ESSAY', snapshot_id: persistedSnapId, dap_an: 'b) Sai' }
      ]
    });
    assert.equal(afterShuffle.ok, false);
    assert.equal(afterShuffle.report.issues[0].code, 'SNAPSHOT_EXPIRED');
    await docx2026Page.close();

    // 2-choice DOCX MCQ (DOM-only & matching 2-option API) + still catching 2/4 when API expects 4
    const twoChoicePage = await browser.newPage();
    await twoChoicePage.setRequestInterception(true);
    twoChoicePage.on('request', r => r.respond({ status: 200, contentType: 'text/html', body: '<html></html>' }));
    await twoChoicePage.goto('https://app.onluyen.vn/school/test/docx/6b110de47750124e7ba426d0');
    await twoChoicePage.setContent(`
      <app-test-step-docx-2026>
        <div class="answer-sheet"><div class="option"> 33 </div></div>
        <div class="sections"><div class="scroll-rest">
          <div class="question" id="6b17e38ba70d9287d9f373e7" data-block-index="33">
            <div class="question-header"><div class="quetion-number">Câu 33: &nbsp;</div></div>
            <app-docx-question-multiple-choice><div class="question">
              <div class="content"><div class="content-question"><p>Sông nằm trong khu vực xích đạo thường có nhiều nước</p></div></div>
              <div class="options">
                <div class="option"><span class="item-answer"> A</span><span class="option-content"><p>quanh năm.</p></span></div>
                <div class="option"><span class="item-answer"> B</span><span class="option-content"><p>theo mùa.</p></span></div>
              </div>
            </div></app-docx-question-multiple-choice>
          </div>
        </div></div>
      </app-test-step-docx-2026>
    `);
    await twoChoicePage.evaluate(() => {
      document.querySelectorAll('.item-answer').forEach(el => {
        el.onclick = () => {
          document.querySelectorAll('.item-answer').forEach(x => x.classList.remove('active'));
          el.classList.add('active');
          document.querySelector('.answer-sheet .option').classList.add('done');
        };
      });
    });
    await enterTest(twoChoicePage);
    const domOnlyTwo = await prepareExam(twoChoicePage);
    assert.equal(domOnlyTwo.count, 1);
    assert.equal(domOnlyTwo.questions[0].choices.length, 2);
    assert.equal(domOnlyTwo.questions[0].expectedChoiceCount, 2);

    await twoChoicePage.evaluate(() => {
      window.__ONLUYEN_CACHED_QUESTIONS__ = [{
        dataStandard: { stepId: '6b17e38ba70d9287d9f373e7', stepIndex: 32, options: ['opt-a', 'opt-b'] }
      }];
      window.postMessage({ type: 'ONLUYEN_RAW_TEST_DATA', payload: { questions: window.__ONLUYEN_CACHED_QUESTIONS__ } }, '*');
    });
    await twoChoicePage.waitForFunction(() => window.__ONLUYEN_RAW_DATA__?.questions?.length === 1);
    const apiTwo = await send(twoChoicePage, { action: 'OL_PREPARE_EXAM' });
    assert.equal(apiTwo.ok, true, apiTwo.error);
    const runTwo = await send(twoChoicePage, {
      action: 'OL_START_BOT',
      strict: true,
      json: [{ cau: 33, id: '6b17e38ba70d9287d9f373e7', loai: 'MCQ', snapshot_id: apiTwo.snapshot.id, dap_an: 'A' }]
    });
    assert.equal(runTwo.ok, true, runTwo.error);
    await twoChoicePage.waitForFunction(() => !window.__BOT_RUNNING__);
    assert.equal(await twoChoicePage.$eval('.item-answer.active', el => el.textContent.trim()), 'A');
    assert.equal(await twoChoicePage.$eval('.answer-sheet .option', el => el.classList.contains('done')), true);

    // If API explicitly declares 4 options while DOM only rendered 2, still flag SCRAPE_INCOMPLETE
    await twoChoicePage.evaluate(() => {
      window.__ONLUYEN_CACHED_QUESTIONS__ = [{
        dataStandard: { stepId: '6b17e38ba70d9287d9f373e7', stepIndex: 32, options: ['a', 'b', 'c', 'd'] }
      }];
      window.postMessage({ type: 'ONLUYEN_RAW_TEST_DATA', payload: { questions: window.__ONLUYEN_CACHED_QUESTIONS__ } }, '*');
    });
    await twoChoicePage.waitForFunction(() => window.__ONLUYEN_RAW_DATA__?.questions?.[0]?.dataStandard?.options?.length === 4);
    const missingFromApi = await send(twoChoicePage, { action: 'OL_PREPARE_EXAM' });
    assert.equal(missingFromApi.ok, false);
    assert.match(missingFromApi.error, /Mới đọc 2\/4 lựa chọn/);
    await twoChoicePage.close();

    console.log('OK: actual 16-question DOCX fixture, 2026 free-text/TinyMCE layout, shared CLI/extension driver, MCQ/TF/ESSAY autosave, reorder, incomplete sources and zero-click failures');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
