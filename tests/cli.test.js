// Readability assertions use display text; source preservation is tested separately.
const visiblePrompt = value => value.replace(/\\\(([^]*?)\\\)/g, (_m, raw) => require("../math-content").text({version: 1, segments: [{format: "latex", raw}]})).replace(/\s+/g, " ");
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer');
const accountVault = require('../cli/account-vault');
const cliMenu = require('../cli/menu');
const scoreUtils = require('../cli/score-utils');
const scoreRefresh = require('../cli/score-refresh');
const promptInput = require('../cli/prompt-input');
const submission = require('../cli/submission-targets');
const {
  parseArgs,
  loadRunnerConfig,
  resolveRunnerOptions,
  runWithConcurrency,
  createWorkGate,
  createSolveCoordinator,
  effectiveBatchConcurrency,
  sameUrlPath,
  comparable,
  keysAndModelsFromGeminiConfig,
  parseJsonArray,
  parseApiQuestions,
  buildPrompt,
  getQuestions,
  prepareExam,
  geminiImageParts,
  validateAndEnrichAnswers,
  matchBankAnswers,
  enterTest,
  submitTest,
  login,
  testIdFromUrl,
  historyUrlForTest,
  inspectTestStatus,
  readResultScore,
  readPostSubmitResult,
  extractHistoryResultFromPage,
  extractHistoryAnswersFromPage,
  mergeAnswerLists,
  isExportOnlyPrompt,
  copyTextToClipboard,
  exportPromptForExternalAI,
  exportPromptImages,
  exportPromptAudios,
  runAnswers,
  markAccountCompleted
} = require('../cli/bulk-runner');

assert.equal(comparable(' Trao đổi. '), comparable('trao   đổi'));
assert.equal(comparable('10-2 pm.'), comparable('10−2 pm.'));
assert.notEqual(comparable('10-2 pm.'), comparable('10² pm.'));
assert.equal(
  comparable('$ A\\cup B=\\left\\{ 2;4;7;8;9;12 \\right\\} $'),
  comparable('A ∪ B = {2;4;7;8;9;12}')
);
assert.equal(comparable('\\left( 2;11 \\right)'), comparable('(2;11)'));
assert.equal(
  comparable('(1) \\(A=\\left\\lbrace x\\in\\mathbb{N}|x\\space chia\\space hết\\space cho\\space3\\space và\\space3\\le x\\le12\\right\\rbrace\\).'),
  comparable('(1) A={x∈ℕ|x chia hết cho 3 và 3≤x≤12}')
);
assert.notEqual(comparable('(2;11)'), comparable('[2;11)'));
assert.notEqual(comparable('x < 2'), comparable('x > 2'));
assert.deepEqual(parseJsonArray('```json\n[{"cau":1,"dap_an":"A"}]\n```'), [{ cau: 1, dap_an: 'A' }]);
assert.deepEqual(parseJsonArray('```python\ndef f(): pass\n```\n```json\n[{"cau":1,"dap_an":"A"}]\n```'), [{ cau: 1, dap_an: 'A' }]);
assert.equal(testIdFromUrl('https://app.onluyen.vn/school/test/6aa4b2bb490a3ba3d2477f7e'), '6aa4b2bb490a3ba3d2477f7e');
assert.equal(
  historyUrlForTest('https://app.onluyen.vn/school/test/6aa4b2bb490a3ba3d2477f7e'),
  'https://app.onluyen.vn/school/test/history/6aa4b2bb490a3ba3d2477f7e'
);
assert.equal(testIdFromUrl('https://app.onluyen.vn/tests/step/6836835d2b05758ed1baaab9'), '6836835d2b05758ed1baaab9');
assert.equal(
  historyUrlForTest('https://app.onluyen.vn/tests/step/6836835d2b05758ed1baaab9'),
  'https://app.onluyen.vn/tests/history/6836835d2b05758ed1baaab9'
);
assert.deepEqual(keysAndModelsFromGeminiConfig({
  geminiApiKeys: [' key-a ', 'AQ.auth-key', 'key-a'],
  geminiApiKey: 'key-c',
  models: { primary: 'gemini-primary', fallback1: 'not-gemini', fallback2: 'gemini-fallback' }
}), {
  keys: ['key-a', 'AQ.auth-key', 'key-c'],
  models: ['gemini-primary', 'gemini-fallback']
});

const questions = parseApiQuestions([
  {
    dataStandard: {
      stepIndex: 0,
      numberQuestion: 12475737,
      typeAnswer: 0,
      currentLang: 'vi',
      languagesData: {
        vi: {
          content: '<p>Hoạt động đưa sản phẩm đến tay người tiêu dùng được gọi là</p>',
          options: [
            { content: '<p>trao đổi.</p>' },
            { content: '<p>phân phối.</p>' },
            { content: '<p>điều tiết.</p>' },
            { content: '<p>tiêu thụ.</p>' }
          ]
        }
      }
    }
  }
]);

assert.equal(questions.length, 1);
assert.equal(questions[0].sourceId, '12475737');
assert.equal(questions[0].choices[0].text, 'trao đổi.');
const romanQuestions = parseApiQuestions([{ dataStandard: {
  stepIndex: 2, numberQuestion: 13537524, typeAnswer: 0,
  languagesData: { vi: {
    content: 'Một gói lưu trữ có dung lượng không vượt quá $50{\\rm GB}$.',
    options: ['$x+y<0$', '$x-y\\le50$', '$x+y\\ge50$', '$x+y\\le50$'].map((content, index) => ({ idOption: index, content }))
  } }
} }]);
assert.match(buildPrompt(romanQuestions), /50.*GB/);
const localizedEnglishQuestions = parseApiQuestions([{ dataStandard: {
  numberQuestion: 13257730, stepIndex: 0, typeAnswer: 0, currentLang: 'en',
  languagesData: { en: { content: 'Choose the best arrangement.' } },
  options: ['d-b-c-a-e', 'c-a-d-b-e', 'b-c-d-a-e', 'a-d-b-c-e'].map((content, idOption) => ({ idOption, languagesData: { en: { content } } }))
} }]);
assert.equal(localizedEnglishQuestions[0].choices.length, 4);
assert.match(buildPrompt(localizedEnglishQuestions), /B\. c-a-d-b-e/);
assert.equal(matchBankAnswers(localizedEnglishQuestions, [{ cau: 7, id: '13257730', dap_an: 'D', noi_dung_dap_an: 'c - a - d - b - e' }]).matched[0].dap_an, 'B');
assert.throws(() => buildPrompt([{ number: 1, answerType: 'MCQ', choices: [], prompt: 'Text without choices.' }]), /thiếu phương án/);
const numberedQuestion = require('./math-cases').numberedQuestion;
const numberedShortQuestion = parseApiQuestions([{ dataStandard: {
  stepIndex: 22, numberQuestion: 9023, typeAnswer: 2,
  languagesData: { vi: { content: numberedQuestion.html } }
} }]);
assert.equal(numberedShortQuestion[0].answerType, 'SHORT');
const numberedShortPrompt = buildPrompt(numberedShortQuestion);
assert.match(visiblePrompt(numberedShortPrompt), /mệnh đề chứa biến/);
assert.match(visiblePrompt(numberedShortPrompt), /1\) 2x\+1/);
assert.match(visiblePrompt(numberedShortPrompt), /6\) 2x-1≤7/);
for (const source of Object.values(require('./math-cases').splitNumberedQuestion)) {
  const splitNumberedShortQuestion = parseApiQuestions([{ dataStandard: {
    stepIndex: 22, numberQuestion: 9023, typeAnswer: 2,
    languagesData: { vi: { content: source } }
  } }]);
  const prompt = buildPrompt(splitNumberedShortQuestion);
  assert.match(visiblePrompt(prompt), /1\) ″2x\+1/);
  assert.match(visiblePrompt(prompt), /6\) ″2x-1≤7″/);
}
const logicShortQuestion = parseApiQuestions([{ dataStandard: {
  stepIndex: 25, numberQuestion: 9026, typeAnswer: 2,
  languagesData: { vi: { content: require('./math-cases').logicNumberedQuestion } }
} }]);
const logicPrompt = buildPrompt(logicShortQuestion);
assert.match(visiblePrompt(logicPrompt), /1\) P⇒Q;/);
assert.match(visiblePrompt(logicPrompt), /2\) Q⇒P;/);
assert.match(visiblePrompt(logicPrompt), /3\) P⇔Q;/);
assert.match(visiblePrompt(logicPrompt), /4\) " P là điều kiện cần để có Q "/);
const imageQuestions = parseApiQuestions([{ dataStandard: {
  stepIndex: 0, numberQuestion: 12905197, typeAnswer: 0,
  languagesData: { vi: { content: '<p>Chọn hình miền nghiệm.</p>', options: [
    { idOption: 'image-a', content: '<img src="https://example.test/a.png">' },
    { idOption: 'image-b', content: '<img src="data:image/png;base64,iVBORw0KGgo=">' }
  ] } }
} }]);
assert.equal(imageQuestions[0].choices.length, 2);
assert.match(buildPrompt(imageQuestions), /phương án B/);
assert.match(buildPrompt(imageQuestions), /anh_dap_an/);
const imageAnswer = validateAndEnrichAnswers([{ cau: 1, id: imageQuestions[0].sourceId, loai: 'MCQ', dap_an: 'A', anh_dap_an: ['data:image/png;base64,iVBORw0KGgo='] }], imageQuestions).verified[0];
assert.equal(imageAnswer.dap_an, 'B');
assert.equal(imageAnswer.id_dap_an, 'image-b');
assert.deepEqual(imageAnswer.anh_dap_an, ['data:image/png;base64,iVBORw0KGgo=']);
const reorderedImages = [{ ...imageQuestions[0], choices: imageQuestions[0].choices.slice().reverse().map((choice, index) => ({ ...choice, label: String.fromCharCode(65 + index) })) }];
const matchedImageAnswer = matchBankAnswers(reorderedImages, [imageAnswer]);
assert.equal(matchedImageAnswer.missing.length, 0);
assert.equal(matchedImageAnswer.matched[0].dap_an, 'A');
const imageConflict = validateAndEnrichAnswers([{ cau: 1, id: imageQuestions[0].sourceId, dap_an: 'B', id_dap_an: 'image-a', anh_dap_an: imageAnswer.anh_dap_an }], imageQuestions);
assert.equal(imageConflict.verified.length, 0, 'conflicting answer is isolated per question instead of throwing');
assert.equal(imageConflict.unresolved.length, 1);
assert.match(imageConflict.unresolved[0].reason, /mâu thuẫn/);

const { triangleAnswer, triangleChoices } = require('./math-cases');
const triangleQuestions = parseApiQuestions([{ dataStandard: {
  stepIndex: 5, numberQuestion: 13039101, typeAnswer: 0,
  languagesData: { vi: { content: 'Mệnh đề đảo của mệnh đề đã cho là', options: triangleChoices.map((content, i) => ({ idOption: `triangle-${i}`, content })) } }
} }]);
const triangleEntry = { cau: 6, id: '13039101', loai: 'MCQ', dap_an: 'B', noi_dung_dap_an: triangleAnswer };
const triangleEnriched = validateAndEnrichAnswers([triangleEntry], triangleQuestions).verified;
assert.equal(triangleEnriched[0].dap_an, 'B');
const triangleShuffled = [{ ...triangleQuestions[0], choices: [1, 0, 2, 3].map((i, index) => ({ ...triangleQuestions[0].choices[i], label: String.fromCharCode(65 + index) })) }];
assert.equal(validateAndEnrichAnswers([triangleEntry], triangleShuffled).verified[0].dap_an, 'A');
const triangleBank = matchBankAnswers(triangleShuffled, JSON.parse(JSON.stringify(triangleEnriched)));
assert.equal(triangleBank.missing.length, 0);
assert.equal(triangleBank.matched[0].dap_an, 'A');

const staleMcqQuestion = {
  number: 2, sourceId: 'shuffle-mcq', answerType: 'MCQ', prompt: 'Chọn phát biểu đúng.',
  choices: [
    { label: 'A', idOption: 0, text: 'Sai một.' },
    { label: 'B', idOption: 1, text: 'Đúng một.' }
  ]
};
const staleMcqBank = matchBankAnswers([staleMcqQuestion], [{
  cau: 2, id: 'shuffle-mcq', loai: 'MCQ', dap_an: 'A', id_dap_an: 0,
  noi_dung_dap_an: 'Đúng một.', snapshot_id: 'snapshot-cu'
}]);
assert.equal(staleMcqBank.missing.length, 0);
assert.equal(staleMcqBank.matched[0].dap_an, 'B');
assert.equal(staleMcqBank.matched[0].id_dap_an, 1);

const staleTfBank = matchBankAnswers([{
  number: 3, sourceId: 'shuffle-tf', answerType: 'TF', prompt: 'Hai nhận định',
  choices: [
    { label: 'a', idOption: 0, text: 'Nhận định thứ hai' },
    { label: 'b', idOption: 1, text: 'Nhận định thứ nhất' }
  ]
}], [{
  cau: 3, id: 'shuffle-tf', loai: 'TF', dap_an: { a: 'Đúng', b: 'Sai' },
  noi_dung_cac_y: { a: 'Nhận định thứ nhất', b: 'Nhận định thứ hai' },
  id_cac_y: { a: 0, b: 1 }, snapshot_id: 'snapshot-cu'
}]);
assert.deepEqual(staleTfBank.matched[0].dap_an, { a: 'Sai', b: 'Đúng' });

const oldHistory = [{
  cau: 1,
  id: '12475737',
  loai: 'MCQ',
  dap_an: 'D',
  noi_dung_dap_an: 'trao đổi.'
}];
const bankMatch = matchBankAnswers(questions, oldHistory);
assert.equal(bankMatch.missing.length, 0);
assert.equal(bankMatch.matched[0].dap_an, 'A');
assert.equal(bankMatch.matched[0].noi_dung_dap_an, 'trao đổi.');

const freshToken = buildPrompt(questions).match(/snapshot_id: ([a-f0-9-]+)/)[1];
const enriched = validateAndEnrichAnswers([{ cau: 1, id: questions[0].sourceId, snapshot_id: freshToken, loai: 'MCQ', dap_an: 'B' }], questions).verified;
assert.deepEqual(enriched[0], {
  verification: { version: 1, basis: 'snapshot', evidence: 'snapshot_label', reason: 'Chữ cái của snapshot hiện tại' },
  snapshot_id: freshToken,
  cau: 1,
  id: '12475737',
  loai: 'MCQ',
  dap_an: 'B',
  math_content: { version: 1, question: questions[0].math_content.question, answer: questions[0].choices[1].math_content },
  noi_dung_cau_hoi: 'Hoạt động đưa sản phẩm đến tay người tiêu dùng được gọi là'
});

const shortQuestions = parseApiQuestions([{
  dataStandard: {
    stepIndex: 0,
    numberQuestion: 13123314,
    typeAnswer: 2,
    languagesData: { vi: { content: '<p>Có bao nhiêu mệnh đề sai?</p>', options: [] } }
  }
}]);
assert.equal(shortQuestions[0].answerType, 'SHORT');
assert.deepEqual(validateAndEnrichAnswers(
  [{ cau: 1, id: shortQuestions[0].sourceId, loai: 'SHORT', dap_an: '-2,5' }],
  shortQuestions
).verified, [{
  verification: { version: 1, basis: 'structured', reason: 'ID/nội dung câu khớp và giá trị trả lời ngắn hợp lệ' },
  cau: 1,
  id: '13123314',
  loai: 'SHORT',
  dap_an: '-2,5',
  math_content: { version: 1, question: shortQuestions[0].math_content.question },
  noi_dung_cau_hoi: 'Có bao nhiêu mệnh đề sai?'
}]);
const fillBlankQuestions = parseApiQuestions([{
  dataStandard: {
    stepIndex: 22,
    numberQuestion: 13404703,
    typeAnswer: 5,
    template: 23,
    languagesData: { vi: {
      content: '<div class="title">Điền đáp án thích hợp vào ô trống.</div><div class="answer-input"><input class="can-resize-second" type="text"></div>',
      options: [{ idOption: 0 }]
    } }
  }
}]);
assert.equal(fillBlankQuestions[0].answerType, 'SHORT');
assert.equal(fillBlankQuestions[0].choices.length, 0);
assert.match(buildPrompt(fillBlankQuestions), /Loại câu hỏi: Trả lời ngắn/);
const tfImageData = 'data:image/webp;base64,UklGRpYcAABXRUJQVlA4';
const tfImageQuestions = parseApiQuestions([{
  dataStandard: {
    stepIndex: 0,
    numberQuestion: 13404703,
    typeAnswer: 1,
    languagesData: { vi: {
      content: '<p>Chọn Đúng hoặc Sai cho từng nhận định.</p>',
      options: [
        { idOption: 0, content: 'Nhận định thứ nhất.' },
        { idOption: 1, content: 'Nhận định thứ hai.' },
        { idOption: 2, content: `Sự hình thành liên kết:<br><img src="${tfImageData}">` },
        { idOption: 3, content: 'Nhận định thứ tư.' }
      ]
    } }
  }
}]);
assert.equal(tfImageQuestions[0].answerType, 'TF');
assert.equal(tfImageQuestions[0].choices[2].idOption, 2);
assert.deepEqual(tfImageQuestions[0].choices[2].images.map(image => image.src), [tfImageData]);
assert.deepEqual(tfImageQuestions[0].images.map(image => image.src), [tfImageData]);
const tfImagePrompt = buildPrompt(tfImageQuestions);
assert.match(tfImagePrompt, /id_dap_an: 2/);
assert.match(tfImagePrompt, /Onluyen-Prompt\/cau-01-anh-01\.webp — phương án c/);

const shuffledByPrompt = matchBankAnswers([{ ...questions[0], number: 7, sourceId: null }], [{
  cau: 1,
  loai: 'MCQ',
  dap_an: 'D',
  noi_dung_cau_hoi: questions[0].prompt,
  noi_dung_dap_an: 'trao đổi.'
}]);
assert.equal(shuffledByPrompt.missing.length, 0);
assert.equal(shuffledByPrompt.matched[0].cau, 7);
assert.equal(shuffledByPrompt.matched[0].dap_an, 'A');

const shuffledTf = matchBankAnswers([{
  number: 3,
  sourceId: 'tf-1',
  answerType: 'TF',
  prompt: 'Hai nhận định',
  choices: [
    { label: 'a', text: 'Nhận định thứ hai', idOption: 22 },
    { label: 'b', text: 'Nhận định thứ nhất', idOption: 11 }
  ]
}], [{
  cau: 1,
  id: 'tf-1',
  loai: 'TF',
  dap_an: { a: 'Đúng', b: 'Sai' },
  noi_dung_cac_y: { a: 'Nhận định thứ nhất', b: 'Nhận định thứ hai' }
}]);
assert.deepEqual(shuffledTf.matched[0].dap_an, { a: 'Sai', b: 'Đúng' });
assert.deepEqual(shuffledTf.matched[0].noi_dung_cac_y, {
  a: 'Nhận định thứ hai',
  b: 'Nhận định thứ nhất'
});

const clozeQuestion = parseApiQuestions([{ dataStandard: {
  stepIndex: 0, numberQuestion: 13087125, typeAnswer: 0,
  languagesData: { vi: {
    content: '<p>[Đoạn tư liệu: Reading passage...]\nBlank numbered (2)</p>',
    options: ['communicating', 'exercising', 'singing', 'cleaning'].map(content => ({ content }))
  } }
} }]);
const dedupedBank = matchBankAnswers(clozeQuestion, [
  { cau: 1, id: '13087125', loai: 'MCQ', dap_an: 'A', noi_dung_cau_hoi: clozeQuestion[0].prompt, noi_dung_dap_an: 'communicating' },
  { cau: 1, id: '13087125', loai: 'MCQ', dap_an: 'A', noi_dung_dap_an: 'communicating' }
]);
assert.equal(dedupedBank.missing.length, 0);
assert.equal(dedupedBank.matched.length, 1);
assert.equal(dedupedBank.matched[0].dap_an, 'A');
const conflictBank = matchBankAnswers(clozeQuestion, [
  { cau: 1, id: '13087125', loai: 'MCQ', dap_an: 'A', noi_dung_dap_an: 'communicating' },
  { cau: 1, id: '13087125', loai: 'MCQ', dap_an: 'B', noi_dung_dap_an: 'exercising' }
]);
assert.equal(conflictBank.matched.length, 0, 'conflicting cache candidates match nothing instead of throwing');
assert.equal(conflictBank.missing.length, 1);
assert.equal(conflictBank.unresolved[0].number, 1);
assert.equal(conflictBank.unresolved[0].code, 'MULTIPLE_MATCHES');

(async () => {
  const executablePath = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean).find(file => fs.existsSync(file));
  assert.ok(executablePath, 'Không tìm thấy Chrome hoặc Edge cho CLI test');
  const browser = await puppeteer.launch({ executablePath, headless: true });
  const cliImagePayload = await geminiImageParts([{
    number: 7,
    images: [{
      src: 'data:image/jpeg;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlDkAAAAASUVORK5CYII='
    }]
  }]);
  assert.equal(cliImagePayload.failures.length, 0);
  assert.equal(cliImagePayload.imageCount, 1);
  assert.equal(cliImagePayload.parts.find(part => part.inlineData).inlineData.mimeType, 'image/png');
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (request.url.startsWith('/login')) {
      response.end('<form method="post" action="/home"><input type="text"><input type="text" placeholder="Tên đăng nhập hoặc số điện thoại"><input type="password" name="password"><button>Đăng nhập</button></form>');
      return;
    }
    if (request.url.startsWith('/school/test/history/test-1')) {
      response.end([
        '<div id="ans-student-0"><div class="question-header">Câu 1 | #9001</div><div class="question-option bg-correct"><span class="question-option-label">A</span><div class="question-option-content">trao đổi.</div></div></div>',
        '<div id="ans-student-1"><div class="question-header">Câu 2 | #9002</div><div class="question-name">Điền đáp án thích hợp</div><div class="answer-input">Đáp án: <input type="text" value="0,03"></div><div class="hint-content">Giải đáp.</div></div>'
      ].join(''));
      return;
    }
    if (request.url.startsWith('/school/test/history/partial-test')) {
      response.end([
        '<div id="ans-student-0"><div class="question-header">Câu 1 | #9001</div><div class="question-option bg-correct"><span class="question-option-label">A</span><div class="question-option-content">trao đổi.</div></div></div>',
        '<div id="ans-student-1"><div class="question-header">Câu 2 | #9003</div><div class="question-option correct-wrong"><span class="question-option-label">B</span><div class="question-option-content">sai rồi.</div></div></div>'
      ].join(''));
      return;
    }
    if (request.url.startsWith('/school/test/history/late-test')) {
      response.end([
        '<div id="ans-student-0"><div class="question-header">Câu 1 | #9001</div><div class="question-option bg-correct"><span class="question-option-label">A</span><div class="question-option-content">trao đổi.</div></div></div>',
        '<script>setTimeout(() => { const el = document.createElement("div"); el.id = "ans-student-1"; el.innerHTML = \'<div class="question-header">Câu 2 | #9002</div><div class="question-option bg-correct"><span class="question-option-label">B</span><div class="question-option-content">phân phối.</div></div>\'; document.body.appendChild(el); }, 180);</script>'
      ].join(''));
      return;
    }
    if (request.url.startsWith('/school/test/nav-submit')) {
      response.end([
        '<button id="open-submit">Nộp Bài</button>',
        '<script>document.getElementById("open-submit").addEventListener("click", () => {',
        '  const dialog = document.createElement("div");',
        '  dialog.innerHTML = \'<button class="btn-submit">Nộp bài</button>\';',
        '  document.body.appendChild(dialog);',
        '  dialog.querySelector(".btn-submit").addEventListener("click", () => { location.href = "/school/test/history/test-1"; });',
        '});</script>'
      ].join(''));
      return;
    }
    response.end('<main id="home">Đã đăng nhập</main>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const page = await browser.newPage();
    await page.setContent('<div class="submit-bar">Thời gian còn lại: 00:03</div><div>Thời gian còn lại: <span>00:04:17</span></div>');
    assert.equal(await submission.readRemainingSeconds(page), 257);
    await page.setContent('<div class="submit-bar">Thời gian còn lại: 00:03</div>');
    assert.equal(await submission.readRemainingSeconds(page), null, 'button countdown is not the exam clock');
    await page.setContent(`
      <div class="item-content-explain">
        <span class="item-content-explain-1"><div class="item-content-header">Thời gian quy định</div></span>
        <span class="item-content-explain-3">30 phút</span>
      </div>
      <app-test-school-step-header><div class="timer">
        <div class="app-timer-docx-2025"><span class="pause-timer">28:33</span></div>
      </div></app-test-school-step-header>
    `);
    assert.equal(await submission.readExamDuration(page), 1800);
    assert.equal(await submission.readRemainingSeconds(page), 1713);
    const port = server.address().port;
    await page.goto(`http://127.0.0.1:${port}/login`);
    await login(page, { username: 'student', password: 'secret' });
    assert.match(page.url(), /\/home$/, 'CLI không chịu được navigation làm hủy execution context lúc đăng nhập');

    const historyAnswers = await extractHistoryAnswersFromPage(page, `http://127.0.0.1:${port}/school/test/history/test-1`);
    assert.ok(historyAnswers[0].math_content.answer.segments.length);
    assert.deepEqual(historyAnswers.map(({ math_content, ...answer }) => answer), [
      { cau: 1, id: '9001', loai: 'MCQ', dap_an: 'A', noi_dung_dap_an: 'trao đổi.' },
      { cau: 2, id: '9002', loai: 'SHORT', dap_an: '0,03', noi_dung_cau_hoi: 'Điền đáp án thích hợp' }
    ]);

    const completeHistRes = await extractHistoryResultFromPage(page, `http://127.0.0.1:${port}/school/test/history/test-1`);
    assert.equal(completeHistRes.ok, true);
    assert.equal(completeHistRes.answers.length, 2);

    const partialHistRes = await extractHistoryResultFromPage(page, `http://127.0.0.1:${port}/school/test/history/partial-test`);
    assert.equal(partialHistRes.ok, false);
    assert.equal(partialHistRes.answers.length, 1);

    const partialHistory = await extractHistoryAnswersFromPage(page, `http://127.0.0.1:${port}/school/test/history/partial-test`);
    assert.equal(partialHistory.length, 1, 'Partial History phải giữ lại các câu đã xác minh đúng thay vì bỏ hết');
    assert.equal(partialHistory[0].id, '9001');

    const lateHistRes = await extractHistoryResultFromPage(page, `http://127.0.0.1:${port}/school/test/history/late-test`);
    assert.equal(lateHistRes.ok, true);
    assert.equal(lateHistRes.answers.length, 2, 'extractHistoryResultFromPage phải chờ DOM render đủ các thẻ History');

    await page.setContent('<main>race test</main>');
    await page.evaluate(() => {
      let calls = 0;
      window.__ONLUYEN_CACHED_QUESTIONS__ = [];
      window.__CLI_CONTENT_LISTENER__ = (_msg, _sender, reply) => {
        calls++;
        window.__prepareCalls = calls;
        if (calls === 1) {
          return reply({ ok: false, code: 'PAGE_CHANGED', error: 'Câu 1 #13087103: Nội dung đề API khác nguồn đã đọc. Hãy kiểm tra lại.' });
        }
        return reply({
          ok: true,
          questions: [{ number: 1, sourceId: '13087103', answerType: 'MCQ', prompt: 'Q1', choices: [{ label: 'A', text: 'opt' }] }],
          snapshot: { id: 'snap-race', signature: 'sig-race' }
        });
      };
    });
    const retriedPrepare = await prepareExam(page, { skipDriverInstall: true, rawWaitMs: 20, retryDelayMs: 20 });
    assert.equal(retriedPrepare.ok, true);
    assert.equal(await page.evaluate(() => window.__prepareCalls), 2, 'prepareExam phải tự thử lại 1 lần khi gặp PAGE_CHANGED do API về muộn');

    await page.evaluate(() => {
      let calls = 0;
      window.__prepareTypeRaceCalls = 0;
      window.__CLI_CONTENT_LISTENER__ = (_msg, _sender, reply) => {
        calls++;
        window.__prepareTypeRaceCalls = calls;
        if (calls <= 2) {
          return reply({
            ok: false,
            error: 'Câu 1 #13053887: Loại câu API khác giao diện. Hãy kiểm tra lại.',
            report: { issues: [{ code: 'PAGE_CHANGED' }] }
          });
        }
        return reply({
          ok: true,
          questions: [{ number: 1, sourceId: '13053887', answerType: 'MCQ', prompt: 'Q1', choices: [{ label: 'A', text: 'opt' }] }],
          snapshot: { id: 'snap-type-race', signature: 'sig-type-race' }
        });
      };
    });
    const retriedTypeRace = await prepareExam(page, { skipDriverInstall: true, rawWaitMs: 20, retryDelayMs: 20 });
    assert.equal(retriedTypeRace.ok, true);
    assert.equal(await page.evaluate(() => window.__prepareTypeRaceCalls), 3, 'prepareExam phải tự thử lại tới 2 lần khi Loại câu API khác giao diện');

    await page.setContent('<div class="page-scroll">Bài tập đã được hoàn thành.\nĐiểm số\n10\nChi tiết</div>');
    assert.deepEqual(await inspectTestStatus(page), { completed: true, score: 10 });

    await page.setContent('<div class="page-scroll">Không thể truy cập vào bài tập</div>');
    assert.deepEqual(await inspectTestStatus(page), { completed: false, score: null, inaccessible: true, message: 'Không thể truy cập vào bài tập' });

    await page.setContent('<nav aria-label="breadcrumb"><ol class="breadcrumb"><li><a href="#">Làm bài</a></li></ol></nav><div class="btn-test info">Tiếp tục</div>');
    await page.evaluate(() => {
      window.__breadcrumbClicked = 0;
      document.querySelector('.breadcrumb a').addEventListener('click', () => __breadcrumbClicked++);
      document.querySelector('.btn-test').addEventListener('click', () => {
        document.body.innerHTML = '<div id="test-step-question"><div class="question-container">Ready</div></div>';
      });
    });
    await enterTest(page);
    assert.ok(await page.$('#test-step-question'), 'CLI không mở được bài từ thẻ div.btn-test');
    assert.equal(await page.evaluate(() => __breadcrumbClicked), 0, 'enterTest không được bấm nhầm link Làm bài trong breadcrumb');

    await page.setContent('<div class="page-scroll">Bài tập đã được hoàn thành.</div>');
    await assert.rejects(() => enterTest(page, { timeoutMs: 1000 }), /Link chưa mở được giao diện làm bài/);

    await page.setContent('<button class="ng-star-inserted">Nộp Bài</button>');
    await page.evaluate(() => {
      document.querySelector('button').addEventListener('click', () => {
        const dialog = document.createElement('div');
        dialog.className = 'custom-confirm';
        dialog.innerHTML = '<button class="btn-submit" disabled>2 Nộp bài</button><button class="btn-continue">Tiếp tục</button>';
        document.body.appendChild(dialog);
        const submitBtn = dialog.querySelector('.btn-submit');
        setTimeout(() => {
          submitBtn.textContent = 'Nộp bài';
          submitBtn.disabled = false;
        }, 350);
        submitBtn.addEventListener('click', () => {
          document.body.innerHTML = '<div class="page-scroll">Bài tập đã được hoàn thành.\nĐiểm số\n10</div>';
        });
      });
    });
    await submitTest(page);
    assert.deepEqual(await inspectTestStatus(page), { completed: true, score: 10 });

    await page.setContent('<div class="page-scroll"><div class="box-score">10 Điểm</div></div>');
    assert.equal(await readResultScore(page), 10, 'readResultScore phải đọc được định dạng "10 Điểm" trên trang History');

    await page.setContent('<div class="page-scroll">Điểm số\n9,5</div>');
    assert.equal(await readResultScore(page), 9.5);

    const pendingStartedAt = Date.now();
    await page.setContent('<div class="page-scroll">Nộp bài thành công\nBài làm đang được chấm điểm. Em hãy quay lại sau để xem kết quả nhé!</div>');
    assert.deepEqual(await inspectTestStatus(page), { completed: true, score: null, gradingPending: true });
    assert.equal(await readResultScore(page), null);
    assert.deepEqual(await readPostSubmitResult(page, { waitMs: 500, allowReload: false }), { score: null, gradingPending: true });
    assert.ok(Date.now() - pendingStartedAt < 3000, 'readPostSubmitResult/inspectTestStatus không được treo 15s khi Onluyen đang chấm điểm');

    await page.setContent('<div class="page-scroll"><div class="box-score">10 Điểm</div></div>');
    assert.deepEqual(await readPostSubmitResult(page, { waitMs: 500 }), { score: 10, gradingPending: false });

    await page.setContent('<button class="ng-star-inserted">Nộp Bài</button>');
    await page.evaluate(() => {
      document.querySelector('button').addEventListener('click', () => {
        const dialog = document.createElement('div');
        dialog.innerHTML = '<button class="btn-submit">Nộp bài</button>';
        document.body.appendChild(dialog);
        dialog.querySelector('.btn-submit').addEventListener('click', () => {
          document.body.innerHTML = '<div class="page-scroll">Nộp bài thành công\nBài làm đang được chấm điểm.</div>';
        });
      });
    });
    await submitTest(page);
    assert.deepEqual(await inspectTestStatus(page), { completed: true, score: null, gradingPending: true });

    await page.goto(`http://127.0.0.1:${port}/school/test/nav-submit`);
    assert.ok(await submitTest(page), 'submitTest phải chờ được trang kết quả khi nộp bài gây full-page navigation');
    assert.match(page.url(), /\/school\/test\/history\/test-1$/);

    await page.setContent(`
      <div class="answer-sheet"><div class="option">1</div><div class="option">2</div></div>
      <div id="test-step-question"><div class="question-container">
        <div class="question-info"><div class="num">Câu: 1 <span>#101</span></div></div>
        <div class="question-name">Question 1</div>
        <div class="question-option"><span class="question-option-label">A</span><div class="question-option-content">One A</div></div>
        <div class="question-option"><span class="question-option-label">B</span><div class="question-option-content">One B</div></div>
      </div></div>`);
    await page.evaluate(() => {
      document.body.className = 'app header-fixed sidebar-fixed';
      document.body.insertAdjacentHTML('beforeend', '<div class="sidebar-status"><span>15</span><button>50</button></div>');
      window.__wrongNavigation = 0;
      document.querySelector('.sidebar-status button').onclick = () => __wrongNavigation++;
      window.__ONLUYEN_CACHED_QUESTIONS__ = [{
        dataStandard: {
          stepIndex: 0,
          numberQuestion: 101,
          typeAnswer: 0,
          languagesData: { vi: { content: 'Question 1', options: [{ content: 'One A' }, { content: 'One B' }] } }
        }
      }];
      const render = number => {
        document.querySelector('.question-info .num').innerHTML = `Câu: ${number} <span>#10${number}</span>`;
        document.querySelector('.question-name').textContent = `Question ${number}`;
        document.querySelectorAll('.question-option-content')[0].textContent = number === 1 ? 'One A' : 'Two A';
        document.querySelectorAll('.question-option-content')[1].textContent = number === 1 ? 'One B' : 'Two B';
      };
      document.querySelectorAll('.answer-sheet .option').forEach((option, index) => {
        option.addEventListener('click', () => render(index + 1));
      });
    });
    const lazyQuestions = await getQuestions(page);
    assert.equal(lazyQuestions.length, 2, 'CLI phải bỏ qua API chưa đủ và đọc từng câu trong phiếu trả lời');
    assert.deepEqual(lazyQuestions.map(question => question.sourceId), ['101', '102']);
    assert.equal(await page.evaluate(() => __wrongNavigation), 0, 'CLI does not treat numbers under body.sidebar-fixed as navigation');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }

  const parsedCliFlags = parseArgs([
    '--url', 'https://app.onluyen.vn/school/test/test1,https://app.onluyen.vn/school/test/test2',
    '--account', 'alice,bob',
    '--all-accounts',
    '--auto',
    '--force',
    '--submit',
    '--headless'
  ]);
  assert.deepEqual(parsedCliFlags.urls, [
    'https://app.onluyen.vn/school/test/test1',
    'https://app.onluyen.vn/school/test/test2'
  ]);
  assert.deepEqual(parsedCliFlags.accounts, ['alice', 'bob']);
  assert.equal(parsedCliFlags.allAccounts, true);
  assert.equal(parsedCliFlags.noPaste, true);
  assert.equal(parsedCliFlags.mode, 'ask');

  const parsedPromptMode = parseArgs(['--mode', 'prompt', '--export-prompt-only', '--api-timeout', '45']);
  assert.equal(parsedPromptMode.mode, 'prompt');
  assert.equal(parsedPromptMode.exportPromptOnly, true);
  assert.equal(parsedPromptMode.apiTimeoutMs, 45000);
  assert.equal(parseArgs(['--api']).mode, 'api');
  assert.equal(parseArgs(['--scan-only']).scanOnly, true);
  assert.equal(parseArgs(['--no-prescan']).prescan, false);

  const targetConfig = { submissionTargets: { time: { minMinutes: 15 }, score: { target: 8 } } };
  assert.deepEqual(resolveRunnerOptions(parseArgs(['--score-jitter', '0,25']), targetConfig).submissionTargets, {
    time: { minMinutes: 15, jitterMinutes: 2 },
    score: { target: 8, jitter: 0.25 }
  });
  assert.equal(resolveRunnerOptions(parseArgs(['--no-score-target']), targetConfig).submissionTargets.score, null);
  assert.throws(() => resolveRunnerOptions(parseArgs(['--target-score', '11']), targetConfig), /Điểm mục tiêu/);
  assert.throws(() => parseArgs(['--submit-after-min', '--submit']), /cần một giá trị số/);

  const entryTime = 1700000000000;
  const timingPayload = { data: [{ data: [{ type: 0, data: [{
    id: 'example-assignment', assignClassLogId: 'example-log', duration: 2700, timeExpired: entryTime / 1000 + 3700
  }] }] }] };
  const listed = submission.assignmentTiming(timingPayload, 'example-log');
  assert.deepEqual(listed, { durationSeconds: 2700, expiresAt: entryTime + 3700000 });
  assert.equal(submission.assignmentTiming(timingPayload, 'another-assignment'), null);
  const entry = { enteredAt: entryTime, fresh: true };
  for (const [duration, selected] of [[300, 255], [600, 555], [900, 855], [1800, 900], [2700, 900]]) {
    const plan = submission.planSubmissionTime({ minMinutes: 15, jitterMinutes: 2 },
      entry, { ...listed, durationSeconds: duration }, entryTime, null, () => 0);
    assert.equal(plan.selectedAt, entryTime + selected * 1000);
    assert.equal(plan.adjusted, duration <= 900);
  }
  const resumed = submission.planSubmissionTime({ minMinutes: 15, jitterMinutes: 2 }, { ...entry, fresh: false }, listed, entryTime, 300, () => 0);
  assert.equal(resumed.source, 'đồng hồ làm bài');
  assert.equal(resumed.deadlineAt, entryTime + 300000);
  const docxTiming = submission.planSubmissionTime({ minMinutes: 60, jitterMinutes: 2 },
    { ...entry, fresh: false, durationSeconds: 1800 }, null, entryTime, 1713, () => 0);
  assert.equal(docxTiming.startedAt, entryTime - 87000);
  assert.equal(docxTiming.selectedAt - docxTiming.startedAt, 1755000);
  assert.equal(docxTiming.adjusted, true);
  assert.equal(docxTiming.stopAt, Math.min(docxTiming.selectedAt, docxTiming.deadlineAt - submission.CONFIRMATION_BUFFER_MS),
    'stopAt is the earlier of the planned submit time and deadline minus the confirmation buffer');
  const expired = submission.planSubmissionTime({ minMinutes: 15, jitterMinutes: 2 }, entry, listed, entryTime, 0, () => 0);
  assert.equal(expired.deadlineAt, entryTime);
  const fakePage = { isClosed: () => false, evaluate: async () => null };
  let clock = entryTime;
  const advance = async ms => { clock += ms; };
  assert.equal(await submission.waitToSubmit(fakePage, resumed, async () => true, () => clock, advance), true);
  assert.equal(clock, entryTime, 'an elapsed target is immediately ready when resuming');
  assert.equal(await submission.waitToSubmit(fakePage, docxTiming, async () => true, () => clock, advance), true);
  assert.equal(clock, docxTiming.selectedAt);
  assert.equal(await submission.waitToSubmit(fakePage, resumed, async () => false, () => clock, advance), false);
  assert.equal(await submission.waitToSubmit(fakePage, expired, async () => true, () => clock, advance), false);

  const scoringMath = require('../math-content');
  const scoringQuestions = Array.from({ length: 4 }, (_, index) => ({
    number: index + 1,
    sourceId: `question-${index}`,
    prompt: `Chọn số cho câu ${index + 1}.`,
    answerType: 'MCQ',
    choices: [{ label: 'A', idOption: 'correct', text: '1' }, { label: 'B', idOption: 'other', text: '2' }]
  }));
  const scoringAnswers = scoringQuestions.map(question => ({
    cau: question.number, id: question.sourceId, loai: 'MCQ', dap_an: 'A',
    noi_dung_cau_hoi: question.prompt, noi_dung_dap_an: '1', id_dap_an: 'correct'
  }));
  const scoringSnapshot = { id: 'example-snapshot', signature: scoringMath.signature(scoringQuestions) };
  const scorePreview = submission.planScoreAnswers(scoringQuestions, scoringAnswers, scoringSnapshot, { target: 8, jitter: 0.5 }, () => 0);
  assert.equal(scorePreview.estimate, 7.5);
  assert.equal(scorePreview.changed, 1);
  assert.equal(scorePreview.payload[0].id_dap_an, 'other');
  assert.equal(scoringAnswers[0].id_dap_an, 'correct', 'the original answer bank stays intact');
  assert.equal(submission.planScoreAnswers(scoringQuestions, scoringAnswers, scoringSnapshot, { target: 9, jitter: 0 }, () => 0).estimate, 10);
  assert.equal(submission.planScoreAnswers(scoringQuestions, scoringAnswers, scoringSnapshot, { target: 0, jitter: 0 }, () => 0).changed, 4);
  assert.equal(submission.planScoreAnswers(scoringQuestions, scoringAnswers, scoringSnapshot, { target: 8, jitter: 3 }, () => 0).estimate, 10);
  assert.equal(submission.planScoreAnswers(scoringQuestions, scoringAnswers, scoringSnapshot, { target: 8, jitter: 3 }, () => 0.99).estimate, 5);
  const tfQuestions = Array.from({ length: 8 }, (_, i) => ({
    number: i + 1, sourceId: `tf-${i + 1}`, prompt: `Xác định đúng sai cho câu ${i + 1}.`,
    maxScore: 1.25, answerType: 'TF',
    choices: [...'abcd'].map((label, index) => ({ label, text: `${index + 1}`, idOption: `${i + 1}-${label}` }))
  }));
  const tfSnapshot = { id: 'verified-tf-snapshot', signature: scoringMath.signature(tfQuestions) };
  const tfAnswers = tfQuestions.map(question => ({
    cau: question.number, id: question.sourceId, loai: 'TF', snapshot_id: tfSnapshot.id,
    dap_an: { a: 'Đúng', b: 'Sai', c: 'Đúng', d: 'Sai' }
  }));
  const feasibleTf = [8.75, 8.88, 9.06, 9.38];
  for (const random of [0, 0.27, 0.6, 0.99]) {
    const plan = submission.planScoreAnswers(tfQuestions, tfAnswers, tfSnapshot, { target: 9, jitter: 0.5 }, () => random);
    const ratios = [0, 0.1, 0.25, 0.5, 1];
    const correctCounts = plan.payload.map((entry, i) =>
      Object.keys(entry.dap_an).filter(key => entry.dap_an[key] === tfAnswers[i].dap_an[key]).length);
    assert.ok(feasibleTf.includes(plan.estimate));
    assert.equal(plan.estimate, Number(correctCounts.reduce((total, correct) => total + 1.25 * ratios[correct], 0).toFixed(2)));
    assert.equal(plan.changedStatements, 32 - correctCounts.reduce((total, correct) => total + correct, 0));
    assert.equal(tfAnswers[0].dap_an.a, 'Đúng', 'keeps the full-score answer key untouched');
  }
  const mixedQuestions = [{ ...tfQuestions[0], maxScore: 1 }, { ...scoringQuestions[1], maxScore: 0.25 }];
  const mixedSnapshot = { id: tfSnapshot.id, signature: scoringMath.signature(mixedQuestions) };
  const mixedPlan = submission.planScoreAnswers(mixedQuestions, [tfAnswers[0], scoringAnswers[1]], mixedSnapshot, { target: 6, jitter: 0 }, () => 0);
  assert.equal(mixedPlan.estimate, 6);
  assert.equal(mixedPlan.changedStatements, 1);
  assert.equal(submission.planScoreAnswers(tfQuestions.map(({ maxScore, ...question }) => question),
    tfAnswers, tfSnapshot, { target: 9, jitter: 0.5 }), null, 'never guesses TF question weights');

  // --- Unified weighted planner: MCQ-only exams with uneven weights use DP ---
  assert.equal(submission.numericValuesEqual('1/2', '0,5'), true);
  assert.equal(submission.numericValuesEqual('2/4', '1/2'), true);
  assert.equal(submission.numericValuesEqual('1', '1.0'), true);
  assert.equal(submission.numericValuesEqual('-0', '0'), true);
  assert.equal(submission.numericValuesEqual('1+1', '2'), false, 'non-plain expressions are not treated as numeric');
  for (const candidate of submission.shortWrongCandidates('1/2')) {
    assert.equal(submission.numericValuesEqual('1/2', candidate), false, 'generated SHORT substitute must really differ');
  }
  const unevenQuestions = scoringQuestions.slice(0, 2).map((q, i) => ({ ...q, maxScore: [1, 3][i] }));
  const unevenSnapshot = { id: 'uneven-snapshot', signature: scoringMath.signature(unevenQuestions) };
  const unevenPlan = submission.planScoreAnswers(unevenQuestions, scoringAnswers.slice(0, 2), unevenSnapshot, { target: 5, jitter: 0 }, () => 0);
  assert.equal(unevenPlan.adjusted, true, 'no achievable total at exactly 5 with weights 1 and 3');
  assert.equal(unevenPlan.estimate, 7.5, 'weighted DP, not equal split, drives MCQ-only plans');

  // --- SHORT wrong answers, ESSAY uncertainty range, blank markers ---
  const shortQuestions = [
    { number: 1, sourceId: 'short-1', prompt: 'Kết quả là bao nhiêu?', answerType: 'SHORT', maxScore: 1, choices: [] },
    { number: 2, sourceId: 'short-2', prompt: 'Giá trị là bao nhiêu?', answerType: 'SHORT', maxScore: 1, choices: [] }
  ];
  const shortSnapshot = { id: 'short-snapshot', signature: scoringMath.signature(shortQuestions) };
  const shortAnswers = [
    { cau: 1, id: 'short-1', loai: 'SHORT', dap_an: '2' },
    { cau: 2, id: 'short-2', loai: 'SHORT', dap_an: '1/2' }
  ];
  const shortPlan = submission.planScoreAnswers(shortQuestions, shortAnswers, shortSnapshot, { target: 5, jitter: 0 }, () => 0);
  assert.equal(shortPlan.estimate, 5);
  assert.equal(shortPlan.changed, 1);
  assert.equal(submission.numericValuesEqual(shortAnswers[0].dap_an, shortPlan.payload[0].dap_an), false);

  const essayQuestions = [
    { ...scoringQuestions[0], maxScore: 2 },
    { number: 2, sourceId: 'essay-1', prompt: 'Trình bày bài làm.', answerType: 'ESSAY', maxScore: 2, choices: [] }
  ];
  const essaySnapshot = { id: 'essay-snapshot', signature: scoringMath.signature(essayQuestions) };
  const essayPlan = submission.planScoreAnswers(essayQuestions, [
    scoringAnswers[0],
    { cau: 2, id: 'essay-1', loai: 'ESSAY', dap_an: 'Bài làm tự luận đầy đủ.' }
  ], essaySnapshot, { target: 10, jitter: 0 }, () => 0);
  assert.equal(essayPlan.estimate, 10);
  assert.equal(essayPlan.estimatedScoreMin, 5, 'ESSAY graded 0 still leaves the non-ESSAY score');
  assert.equal(essayPlan.estimatedScoreMax, 10);
  assert.equal(essayPlan.scoreConfidence, 'partial');

  const textShortQuestions = shortQuestions.map(q => ({ ...q }));
  const textShortSnapshot = { id: 'short-snapshot', signature: scoringMath.signature(textShortQuestions) };
  const textShortAnswers = [
    { cau: 1, id: 'short-1', loai: 'SHORT', dap_an: 'màu đỏ' },
    { cau: 2, id: 'short-2', loai: 'SHORT', dap_an: 'màu xanh' }
  ];
  const blankPlan = submission.planScoreAnswers(textShortQuestions, textShortAnswers, textShortSnapshot,
    { target: 0, jitter: 0 }, () => 0, { allowBlank: true });
  assert.deepEqual(blankPlan.blankQuestions, [1, 2]);
  assert.equal(blankPlan.payload[0].bo_trong, true);
  assert.equal('dap_an' in blankPlan.payload[0], false, 'blank marker carries no answer');
  assert.equal(scoringMath.validateExam(textShortQuestions, blankPlan.payload, { snapshotId: 'short-snapshot', snapshotSignature: textShortSnapshot.signature }).ok,
    false, 'blank entries are rejected without allowBlank');
  assert.equal(scoringMath.validateExam(textShortQuestions, blankPlan.payload, { snapshotId: 'short-snapshot', snapshotSignature: textShortSnapshot.signature, allowBlank: true }).ok, true);

  // --- Forced blanks: unverified questions stay blank and keep their weight ---
  const forcedAnswers = scoringAnswers.map(a => a.cau === 1
    ? { cau: 1, id: 'question-0', loai: 'MCQ', bo_trong: true, blank_reason: 'Câu không xác minh được (test).', blank_phase: 'scrape', blank_code: 'RENDER_FAILED' }
    : a);
  const forcedPlan = submission.planScoreAnswers(scoringQuestions, forcedAnswers, scoringSnapshot,
    { target: 10, jitter: 0 }, () => 0, { allowBlank: true, forcedBlankQuestions: [1] });
  assert.ok(forcedPlan, 'planner returns the nearest achievable plan instead of null');
  assert.equal(forcedPlan.payload[0].bo_trong, true, 'forced question stays blank in the planned payload');
  assert.equal(forcedPlan.payload[0].blank_reason, 'Câu không xác minh được (test).', 'forced blank keeps its reason');
  assert.equal(forcedPlan.payload[0].blank_phase, 'scrape', 'forced blank keeps its phase');
  assert.equal(forcedPlan.payload[0].blank_code, 'RENDER_FAILED', 'forced blank keeps its code');
  const forcedChecked = scoringMath.validateExam(scoringQuestions, forcedPlan.payload, {
    snapshotId: scoringSnapshot.id, snapshotSignature: scoringSnapshot.signature, allowBlank: true
  });
  assert.equal(forcedChecked.ok, true);
  assert.equal(forcedChecked.mappings.find(m => m.question.number === 1)?.verification?.forcedBlank, true,
    'forced blank metadata survives revalidation');
  assert.equal(forcedPlan.estimate, 7.5, 'forced blank keeps its weight in the total denominator');
  assert.deepEqual(forcedPlan.forcedBlankQuestions, [1]);
  assert.equal(forcedPlan.adjusted, true, 'target unreachable with a forced blank -> nearest feasible score');

  // --- Difficulty cache/parser, token budget and Decisions client (mocked) ---
  const difficulty = require('../cli/difficulty');
  const { createTokenBudget } = require('../cli/gemini-token-budget');
  const decisions = require('../cli/gemini-decisions');
  assert.equal(difficulty.normalizeDifficultyScore(2.73), 2.73);
  assert.equal(difficulty.normalizeDifficultyScore({ score: 8, scaleMax: 10 }), 3.2);
  assert.equal(difficulty.normalizeDifficultyScore(7), null);
  assert.equal(difficulty.difficultyWeight(4), 3);
  assert.equal(difficulty.difficultyWeight(0), 1);
  const extracted = difficulty.extractDifficultiesFromAnswers([
    { cau: 1, id: 'short-1', do_kho: 3 },
    { cau: 1, id: 'short-1', do_kho: 1 },
    { cau: 99, do_kho: 2 }
  ], shortQuestions);
  assert.equal(extracted.difficulties.length, 1);
  assert.equal(extracted.difficulties[0].score, 3);
  assert.ok(extracted.warnings.length >= 2, 'conflicts and unmatched difficulty entries warn');
  const cachedEntry = difficulty.normalizeDifficultyEntry({ score: 2.73, source: 'gemini-decisions' }, shortQuestions[0]);
  const cacheShape = {
    schemaVersion: difficulty.SCHEMA_VERSION,
    rubricVersion: difficulty.RUBRIC_VERSION,
    entries: { [difficulty.entryKey(shortQuestions[0])]: cachedEntry }
  };
  assert.equal(difficulty.validCachedDifficulties(cacheShape, shortQuestions).size, 1);
  const renumbered = difficulty.validCachedDifficulties(cacheShape, [{ ...shortQuestions[0], number: 9 }]);
  assert.equal(renumbered.size, 1, 'shuffled question numbers reuse cached difficulty');
  assert.equal(renumbered.get(difficulty.entryKey(shortQuestions[0])).number, 9, 'reused difficulty follows the current question number');
  assert.equal(difficulty.validCachedDifficulties(cacheShape, [{ ...shortQuestions[0], prompt: 'Nội dung khác hẳn.' }]).size, 0,
    'changed question content invalidates cached difficulty');
  const legacyCache = { ...cacheShape, schemaVersion: 1 };
  const legacyReused = difficulty.validCachedDifficulties(legacyCache, shortQuestions);
  assert.equal(legacyReused.size, 1, 'legacy id-bound difficulty entries still apply');
  assert.equal(legacyReused.get(difficulty.entryKey(shortQuestions[0])).fingerprint,
    difficulty.questionFingerprint(shortQuestions[0]), 'legacy entries are refreshed with the content fingerprint');
  const positionalLegacyQuestion = { ...shortQuestions[0], sourceId: null };
  const positionalLegacyCache = {
    schemaVersion: 1, rubricVersion: 1,
    entries: { [difficulty.entryKey(positionalLegacyQuestion)]: { ...cachedEntry, id: null } }
  };
  assert.equal(difficulty.validCachedDifficulties(positionalLegacyCache, [positionalLegacyQuestion]).size, 0,
    'legacy positional difficulty entries are rejected because question order can shuffle');
  assert.equal(difficulty.validCachedDifficulties({ ...cacheShape, schemaVersion: 99 }, shortQuestions).size, 0,
    'unknown difficulty cache schemas are rejected');

  const shuffledChoiceQuestion = {
    number: 3, sourceId: 'mcq-shuffle', answerType: 'MCQ', prompt: 'Chọn đáp án đúng.',
    choices: [
      { label: 'A', text: 'x = 1', math_content: { version: 1, segments: [{ format: 'text', raw: 'x = 1' }] }, images: [] },
      { label: 'B', text: 'x = 2', math_content: { version: 1, segments: [{ format: 'text', raw: 'x = 2' }] }, images: [] }
    ],
    images: []
  };
  const mcqEntry = difficulty.normalizeDifficultyEntry({ score: 3, source: 'external-ai' }, shuffledChoiceQuestion);
  const mcqCache = {
    schemaVersion: difficulty.SCHEMA_VERSION, rubricVersion: difficulty.RUBRIC_VERSION,
    entries: { [difficulty.entryKey(shuffledChoiceQuestion)]: mcqEntry }
  };
  const reorderedQuestion = {
    ...shuffledChoiceQuestion,
    choices: [shuffledChoiceQuestion.choices[1], shuffledChoiceQuestion.choices[0]]
      .map((choice, index) => ({ ...choice, label: index === 0 ? 'A' : 'B' }))
  };
  assert.equal(difficulty.validCachedDifficulties(mcqCache, [reorderedQuestion]).size, 1,
    'shuffled option order and labels still reuse cached difficulty');
  const changedChoiceQuestion = {
    ...shuffledChoiceQuestion,
    choices: [shuffledChoiceQuestion.choices[0], {
      ...shuffledChoiceQuestion.choices[1],
      text: 'x = 5',
      math_content: { version: 1, segments: [{ format: 'text', raw: 'x = 5' }] }
    }]
  };
  assert.equal(difficulty.validCachedDifficulties(mcqCache, [changedChoiceQuestion]).size, 0,
    'changed option content invalidates cached difficulty');

  const budget = createTokenBudget({ limitPerMinute: 1000 });
  const reservation = budget.reserve(800);
  assert.equal(reservation.ok, true);
  assert.equal(budget.reserve(300).ok, false, 'shared budget rejects concurrent over-reservation');
  budget.settle(reservation.id, 100);
  assert.equal(budget.reserve(300).ok, true, 'settling against real usage frees budget');
  const perKeyBudget = createTokenBudget({ limitPerMinute: 1000 });
  assert.equal(perKeyBudget.reserve(900, { bucket: decisions.keyBucket('key-a') }).ok, true);
  assert.equal(perKeyBudget.reserve(900, { bucket: decisions.keyBucket('key-b') }).ok, true,
    'keys from different projects have independent quotas');
  assert.equal(perKeyBudget.reserve(200, { bucket: decisions.keyBucket('key-a') }).ok, false,
    'concurrent workers on the same key still contend on that key bucket');
  budget.calibrate('high', 1120, 2240);
  assert.equal(budget.imageTokens('high'), 2240, 'image estimate calibrates from real usage');

  const parsedDecisions = decisions.parseDecisionsResponse({
    answers: { q1: { score: 2.73, confidence: 0.89 } },
    usage: { total_input_tokens: 100, input_tokens_by_modality: { TEXT: 80, IMAGE: 20 } }
  }, [shortQuestions[0]]);
  assert.equal(parsedDecisions.entries[0].score, 2.73);
  assert.equal(parsedDecisions.entries[0].source, 'gemini-decisions');
  assert.equal(parsedDecisions.usage.imageTokens, 20);

  let decisionsUrl = null;
  let decisionsBody = null;
  const decisionResult = await decisions.scoreQuestionsWithDecisions(shortQuestions, {
    keys: ['test-key'],
    budget: createTokenBudget({ limitPerMinute: 45000 }),
    fetchImpl: async (url, init) => {
      decisionsUrl = url;
      decisionsBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          answers: { q1: { score: 3, confidence: 0.8 }, q2: { score: 1, confidence: 0.9 } },
          usage: { total_input_tokens: 50, input_tokens_by_modality: { TEXT: 50, IMAGE: 0 } }
        })
      };
    }
  });
  assert.match(decisionsUrl, /\/v1beta\/decisions$/);
  assert.equal(decisionsBody.model, 'gemini-decision-2');
  assert.equal(decisionsBody.questions.q1.type, 'score');
  assert.equal(decisionResult.entries.length, 2);

  const promptBuilderDirect = require('../core/prompt-builder');
  const parsedAi = promptBuilderDirect.parseAIResponse(JSON.stringify({
    snapshot_id: 'short-snapshot',
    answers: [{ cau: 1, id: 'short-1', loai: 'SHORT', dap_an: '2', do_kho: 3 }]
  }), shortQuestions);
  assert.equal(parsedAi.difficulties[0].score, 3);
  assert.deepEqual(parsedAi.warnings, []);
  const parsedLegacy = promptBuilderDirect.parseAIResponse(JSON.stringify([
    { cau: 1, id: 'short-1', loai: 'SHORT', dap_an: '2' }
  ]), shortQuestions);
  assert.deepEqual(parsedLegacy.difficulties, [], 'legacy JSON without do_kho still parses');
  assert.match(promptBuilderDirect.buildDifficultyPrompt(shortQuestions, 'short-snapshot').prompt, /do_kho/);

  let activeWorkers = 0;
  let maxActiveWorkers = 0;
  const concResults = await runWithConcurrency([10, 20, 30, 40, 50], 2, async value => {
    activeWorkers++;
    maxActiveWorkers = Math.max(maxActiveWorkers, activeWorkers);
    await new Promise(resolve => setTimeout(resolve, 15));
    activeWorkers--;
    return value * 2;
  });
  assert.deepEqual(concResults, [20, 40, 60, 80, 100]);
  assert.ok(maxActiveWorkers <= 2, `Max active workers exceeded limit: ${maxActiveWorkers}`);

  const coordinator = createSolveCoordinator();
  let lockActive = 0;
  let lockOverlap = 0;
  await Promise.all([1, 2].map(id => coordinator.runExclusive('same-test', async () => {
    lockActive++;
    if (lockActive > 1) lockOverlap++;
    await new Promise(resolve => setTimeout(resolve, 20));
    lockActive--;
    return id;
  })));
  assert.equal(lockOverlap, 0, 'createSolveCoordinator phải khóa tuần tự cho cùng testId');

  const workGate = createWorkGate(1);
  const releaseGateSlot = await workGate.acquire();
  let waitAcquired = false;
  const waitingSlot = workGate.acquire().then(release => {
    waitAcquired = true;
    release();
  });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(waitAcquired, false, 'workGate phải chặn task khi hết slot');
  releaseGateSlot();
  releaseGateSlot();
  await waitingSlot;
  assert.equal(waitAcquired, true, 'task chờ phải nhận slot ngay khi slot được nhả');
  const heldSlot = await workGate.acquire();
  let thirdAcquired = false;
  const thirdSlot = workGate.acquire().then(release => {
    thirdAcquired = true;
    release();
  });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(thirdAcquired, false, 'nhả slot hai lần không được mở thêm slot');
  heldSlot();
  await thirdSlot;
  assert.equal(thirdAcquired, true);

  assert.equal(effectiveBatchConcurrency({ mode: 'prompt', concurrency: 3 }, 5), 3);
  assert.equal(effectiveBatchConcurrency({ mode: 'ask', concurrency: 3 }, 5), 3);
  assert.equal(effectiveBatchConcurrency({ mode: 'api', concurrency: 4 }, 2), 2);
  assert.equal(sameUrlPath('https://app.onluyen.vn/school/test/abc?type=0', 'https://app.onluyen.vn/school/test/abc'), true);
  assert.equal(sameUrlPath('https://app.onluyen.vn/school/test/history/abc', 'https://app.onluyen.vn/school/test/abc?type=0'), false);

  const tmpCfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onluyen-cfg-test-'));
  try {
    const cfgPath = path.join(tmpCfgDir, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      headless: true,
      concurrency: 4,
      prescanConcurrency: 5,
      mode: 'api',
      prescan: false,
      apiTimeoutSec: 60
    }));
    const loadedCfg = loadRunnerConfig(cfgPath);
    const resolvedFromCfg = resolveRunnerOptions(parseArgs([]), loadedCfg);
    assert.equal(resolvedFromCfg.headless, true);
    assert.equal(resolvedFromCfg.concurrency, 4);
    assert.equal(resolvedFromCfg.prescanConcurrency, 5);
    assert.equal(resolvedFromCfg.mode, 'api');
    assert.equal(resolvedFromCfg.prescan, false);
    assert.equal(resolvedFromCfg.apiTimeoutMs, 60000);

    const overridden = resolveRunnerOptions(parseArgs(['--headed', '-j', '2', '--mode', 'prompt']), loadedCfg);
    assert.equal(overridden.headless, false);
    assert.equal(overridden.concurrency, 2);
    assert.equal(overridden.mode, 'prompt');
  } finally {
    fs.rmSync(tmpCfgDir, { recursive: true, force: true });
  }

  const mergedAnswers = mergeAnswerLists(
    [{ cau: 2, id: '202', dap_an: 'A' }, { cau: 1, id: '201', dap_an: 'B' }],
    [{ cau: 1, id: '201', dap_an: 'C' }, { cau: 3, id: '203', dap_an: 'D' }]
  );
  assert.deepEqual(mergedAnswers, [
    { cau: 1, id: '201', dap_an: 'C' },
    { cau: 2, id: '202', dap_an: 'A' },
    { cau: 3, id: '203', dap_an: 'D' }
  ]);
  assert.deepEqual(mergeAnswerLists(
    [{ cau: 1, id: '201', dap_an: 'B' }],
    [{ cau: 1, id: '201', bo_trong: true }, { cau: 2, id: '202', loai: 'TF', dap_an: { a: 'Đúng' } }]
  ), [{ cau: 1, id: '201', dap_an: 'B' }], 'blank and partial TF entries never overwrite good cache entries');
  assert.equal(parsedCliFlags.force, true);
  assert.equal(parsedCliFlags.submit, true);
  assert.equal(parsedCliFlags.headless, true);

  const parsedBlocks = accountVault.parseAccountBlocks([
    'onluyen.vn',
    '',
    'Account name',
    'user1@example.edu.vn',
    'Site',
    'https://app.onluyen.vn/login',
    'Password',
    'PassWord123!',
    'Note',
    'No note added',
    'onluyen.vn',
    'Account name',
    'user2@example.edu.vn',
    'Site',
    'https://app.onluyen.vn/login',
    'Password',
    'Secret#456',
    'Note',
    'Lop 11A'
  ].join('\n'));
  assert.equal(parsedBlocks.length, 2);
  assert.deepEqual(parsedBlocks[0], {
    username: 'user1@example.edu.vn',
    password: 'PassWord123!',
    site: 'https://app.onluyen.vn/login',
    note: ''
  });
  assert.equal(parsedBlocks[1].note, 'Lop 11A');

  const lineParsed = accountVault.parseAccountBlocks('# comment\nalpha@test.vn|pw1|alpha|ghi chu\nbeta@test.vn pw2');
  assert.equal(lineParsed.length, 2);
  assert.equal(lineParsed[0].label, 'alpha');
  assert.equal(lineParsed[1].password, 'pw2');

  const tmpVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onluyen-vault-test-'));
  try {
    const vaultFile = path.join(tmpVaultDir, 'accounts.enc.json');
    const passphrase = 'master-test-passphrase';
    accountVault.upsertAccounts(parsedBlocks, { vaultFile, passphrase, keyProtection: 'scrypt' });

    const rawVaultText = fs.readFileSync(vaultFile, 'utf8');
    assert.doesNotMatch(rawVaultText, /user1@example\.edu\.vn/, 'Vault trên đĩa không được lộ username plaintext');
    assert.doesNotMatch(rawVaultText, /PassWord123!/, 'Vault trên đĩa không được lộ password plaintext');
    assert.equal(JSON.parse(rawVaultText).cipher, 'aes-256-gcm');

    assert.throws(
      () => accountVault.listAccounts({ vaultFile, passphrase: 'wrong-password' }),
      /Không giải mã được/
    );

    const listed = accountVault.listAccounts({ vaultFile, passphrase });
    assert.equal(listed.length, 2);
    assert.equal(listed[0].password, undefined, 'listAccounts không được trả mật khẩu');
    assert.equal(listed[0].hasPassword, true);

    accountVault.setAccountEnabled('user2', false, { vaultFile, passphrase });
    assert.equal(accountVault.resolveAccounts([], { vaultFile, passphrase, all: true }).length, 1);
    assert.throws(
      () => accountVault.resolveAccounts(['user2'], { vaultFile, passphrase }),
      /đang bị tắt/
    );

    accountVault.setAccountEnabled('user2', true, { vaultFile, passphrase });
    const resolvedPair = accountVault.resolveAccounts(['user1', 'user2@example.edu.vn'], { vaultFile, passphrase });
    assert.equal(resolvedPair.length, 2);
    assert.equal(resolvedPair[0].password, 'PassWord123!');

    accountVault.updateAccountStatus('user1@example.edu.vn', { lastLoginOk: true, lastLoginAt: '2026-12-06T00:00:00.000Z' }, { vaultFile, passphrase });
    assert.equal(accountVault.listAccounts({ vaultFile, passphrase })[0].lastLoginOk, true);

    const removed = accountVault.removeAccount('user2', { vaultFile, passphrase });
    assert.equal(removed.username, 'user2@example.edu.vn');
    assert.equal(accountVault.listAccounts({ vaultFile, passphrase }).length, 1);

    const tamperedEnvelope = JSON.parse(fs.readFileSync(vaultFile, 'utf8'));
    const badTag = Buffer.from(tamperedEnvelope.authTag, 'base64');
    badTag[0] ^= 0xff;
    tamperedEnvelope.authTag = badTag.toString('base64');
    const tamperedFile = path.join(tmpVaultDir, 'tampered.enc.json');
    fs.writeFileSync(tamperedFile, JSON.stringify(tamperedEnvelope));
    assert.throws(
      () => accountVault.loadVault({ vaultFile: tamperedFile, passphrase }),
      /Không giải mã được/
    );

    const rekeyedPass = 'new-master-passphrase';
    accountVault.rekeyVault({ vaultFile, passphrase, newMode: 'scrypt', newPassphrase: rekeyedPass });
    assert.throws(() => accountVault.loadVault({ vaultFile, passphrase }), /Không giải mã được/);
    assert.equal(accountVault.listAccounts({ vaultFile, passphrase: rekeyedPass }).length, 1);

    if (process.platform === 'win32') {
      const dpapiFile = path.join(tmpVaultDir, 'dpapi.enc.json');
      accountVault.upsertAccount(
        { username: 'dpapi@example.vn', password: 'DpapiPassword!1' },
        { vaultFile: dpapiFile }
      );
      const dpapiRaw = fs.readFileSync(dpapiFile, 'utf8');
      assert.equal(JSON.parse(dpapiRaw).keyProtection, 'dpapi');
      assert.doesNotMatch(dpapiRaw, /dpapi@example\.vn/);
      assert.doesNotMatch(dpapiRaw, /DpapiPassword!1/);
      const roundTripped = accountVault.resolveAccounts([], { vaultFile: dpapiFile, all: true });
      assert.equal(roundTripped[0].password, 'DpapiPassword!1');
      const unwrapped = accountVault.dpapiUnprotect(accountVault.dpapiProtect(Buffer.from('dpapi-secret', 'utf8')));
      assert.equal(unwrapped.toString('utf8'), 'dpapi-secret');
    }

    const exportedPromptFile = path.join(tmpVaultDir, 'sample-prompt.txt');
    const promptExportInfo = exportPromptForExternalAI('Prompt test nội dung', 'sample-test', [], {
      promptFile: exportedPromptFile,
      skipClipboard: true
    });
    assert.equal(promptExportInfo.promptFile, exportedPromptFile);
    assert.equal(promptExportInfo.copied, false);
    assert.equal(fs.readFileSync(exportedPromptFile, 'utf8'), 'Prompt test nội dung');

    const imgDir = path.join(tmpVaultDir, 'prompt-imgs');
    const dataPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const imgOut = await exportPromptImages('sample-test', [{
      number: 13,
      images: [{ src: dataPng, alt: 'Hình minh hoạ' }],
      choices: []
    }], { imagesDir: imgDir });
    assert.equal(imgOut.savedFiles.length, 1);
    assert.equal(imgOut.savedFiles[0].name, 'cau-13-anh-01.png');
    const writtenPng = fs.readFileSync(path.join(imgDir, 'cau-13-anh-01.png'));
    assert.deepEqual([...writtenPng.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

    const audioDir = path.join(tmpVaultDir, 'prompt-audios');
    const dataMp3 = 'data:audio/mpeg;base64,SUQz';
    const audioOut = await exportPromptAudios('sample-test', [{
      number: 13,
      audios: [{ src: dataMp3 }],
      choices: []
    }], { audioDir });
    assert.equal(audioOut.savedFiles.length, 1);
    assert.equal(audioOut.savedFiles[0].name, 'cau-13-audio-01.mp3');
    assert.deepEqual([...fs.readFileSync(path.join(audioDir, 'cau-13-audio-01.mp3'))], [0x49, 0x44, 0x33]);
    const noAudioOut = await exportPromptAudios('sample-test', [{ number: 13, audios: [], choices: [] }], { audioDir });
    assert.equal(noAudioOut.audioDir, null);

    assert.equal(parseArgs(['--mode', 'prompt', '--stdin-prompt']).stdinPrompt, true);
    assert.equal(parseArgs(['--mode', 'prompt']).stdinPrompt, false);
    assert.equal(isExportOnlyPrompt({ exportPromptOnly: true, mode: 'prompt', stdinPrompt: true }), true);
    if (!process.stdin.isTTY) {
      assert.equal(isExportOnlyPrompt({ mode: 'prompt', stdinPrompt: false }), true);
      assert.equal(isExportOnlyPrompt({ mode: 'prompt', stdinPrompt: true }), false);
    }
    assert.equal(typeof copyTextToClipboard, 'function');

    assert.deepEqual(cliMenu.parseNumberSelection('1,3', 5), [1, 3]);
    assert.deepEqual(cliMenu.parseNumberSelection('2-4', 5), [2, 3, 4]);
    assert.deepEqual(cliMenu.parseNumberSelection('1, 2-3, 3', 5), [1, 2, 3]);
    assert.deepEqual(cliMenu.parseNumberSelection('all', 4), [1, 2, 3, 4]);
    assert.deepEqual(cliMenu.parseNumberSelection('', 3, { defaultAll: true }), [1, 2, 3]);
    assert.deepEqual(cliMenu.parseNumberSelection('', 3, { defaultAll: false }), []);
    assert.throws(() => cliMenu.parseNumberSelection('0', 3), /ngoài phạm vi/);
    assert.throws(() => cliMenu.parseNumberSelection('9', 3), /ngoài phạm vi/);
    assert.throws(() => cliMenu.parseNumberSelection('abc', 3), /không hợp lệ/);

    assert.deepEqual(
      cliMenu.parseLinksInput([
        '[Ôn luyện](https://app.onluyen.vn/school/test/sample-test-0001)',
        'https://app.onluyen.vn/school/test/sample-test-0001, https://app.onluyen.vn/practices/abc123.',
        'https://example.com/ignored'
      ].join('\n')),
      [
        'https://app.onluyen.vn/school/test/sample-test-0001',
        'https://app.onluyen.vn/practices/abc123'
      ]
    );

    assert.deepEqual(
      cliMenu.buildBulkArgs({
        urls: ['https://app.onluyen.vn/school/test/t1'],
        allAccounts: true,
        mode: 'api',
        submit: true
      }),
      ['--url', 'https://app.onluyen.vn/school/test/t1', '--all-accounts', '--mode', 'api', '--submit']
    );
    assert.deepEqual(
      cliMenu.buildBulkArgs({
        urls: ['https://app.onluyen.vn/school/test/t1'],
        accounts: ['a', 'b'],
        mode: 'prompt',
        submit: false,
        force: true
      }),
      ['--url', 'https://app.onluyen.vn/school/test/t1', '--account', 'a,b', '--mode', 'prompt', '--dry-run', '--force']
    );
    assert.deepEqual(
      cliMenu.buildBulkArgs({
        urls: ['https://app.onluyen.vn/school/test/t1'],
        accounts: ['a'],
        exportPromptOnly: true
      }),
      ['--url', 'https://app.onluyen.vn/school/test/t1', '--account', 'a', '--export-prompt-only', '--dry-run']
    );
    assert.deepEqual(
      cliMenu.buildBulkArgs({
        urls: ['https://app.onluyen.vn/school/test/t1'],
        allAccounts: true,
        scanOnly: true
      }),
      ['--url', 'https://app.onluyen.vn/school/test/t1', '--all-accounts', '--scan-only']
    );
    assert.deepEqual(
      cliMenu.buildBulkArgs({
        linksFile: 'custom-links.txt',
        allAccounts: true,
        answersFile: 'ans.json',
        submit: true,
        noPrescan: true,
        headlessOverride: true,
        concurrency: 4
      }),
      ['--links', 'custom-links.txt', '--all-accounts', '--answers', 'ans.json', '--submit', '--no-prescan', '--headless', '--concurrency', '4']
    );

    assert.equal(cliMenu.isThiExamUrl('https://thi.onluyen.vn/exam-school/abc123'), true);
    assert.equal(cliMenu.isThiExamUrl('https://thi.onluyen.vn/exam-school/doing/abc123'), true);
    assert.equal(cliMenu.isThiExamUrl('https://thi.onluyen.vn/exam-school/exam/exam123'), true);
    assert.equal(cliMenu.isThiExamUrl('https://app.onluyen.vn/school/test/abc123'), false);
    assert.equal(cliMenu.isThiExamUrl('https://thi.onluyen.vn/exam-school/doing'), false);
    assert.equal(cliMenu.isThiExamUrl('https://thi.onluyen.vn/exam-school/history'), false);
    assert.equal(cliMenu.isThiExamUrl('http://thi.onluyen.vn/exam-school/abc123'), false);
    assert.deepEqual(
      cliMenu.buildThiExamArgs({ url: 'https://thi.onluyen.vn/exam-school/abc123', account: 'sample', dryRun: true }),
      ['https://thi.onluyen.vn/exam-school/abc123', '--account', 'sample', '--dry-run']
    );
    assert.deepEqual(
      cliMenu.buildThiExamArgs({
        url: 'https://thi.onluyen.vn/exam-school/exam/exam123',
        account: 'phongnn238',
        answersFile: 'answers.txt',
        start: true,
        autoFill: true,
        submit: true,
        waitGate: true
      }),
      [
        'https://thi.onluyen.vn/exam-school/exam/exam123',
        '--account', 'phongnn238',
        '--start', '--yes',
        '--answers-file', 'answers.txt',
        '--auto-fill',
        '--submit', '--yes',
        '--wait-gate'
      ]
    );

    const tmpMenuCfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onluyen-menu-cfg-'));
    try {
      const menuCfgFile = path.join(tmpMenuCfgDir, 'config.json');
      fs.writeFileSync(menuCfgFile, JSON.stringify({
        headless: true,
        concurrency: 2,
        geminiApiKeys: ['keep-key'],
        models: { primary: 'gemini-4-hydrogen' }
      }));
      const mergedMenuCfg = cliMenu.saveRunnerConfig({ headless: false, concurrency: 4 }, menuCfgFile);
      assert.equal(mergedMenuCfg.headless, false);
      assert.equal(mergedMenuCfg.concurrency, 4);
      assert.deepEqual(mergedMenuCfg.geminiApiKeys, ['keep-key']);
      assert.deepEqual(mergedMenuCfg.models, { primary: 'gemini-4-hydrogen' });
      const diskCfg = JSON.parse(fs.readFileSync(menuCfgFile, 'utf8'));
      assert.deepEqual(diskCfg, mergedMenuCfg);
    } finally {
      fs.rmSync(tmpMenuCfgDir, { recursive: true, force: true });
    }

    const scoreTestId = 'a'.repeat(24);
    const otherTestId = 'b'.repeat(24);
    const scoreUrl = `https://app.onluyen.vn/school/test/${scoreTestId}`;
    const otherUrl = `https://app.onluyen.vn/school/test/${otherTestId}`;
    const scoreSummary = scoreUtils.summarizeScores([
      { accountAlias: 'acc1', url: scoreUrl, score: 9, submitted: true },
      { accountAlias: 'acc2', url: scoreUrl, score: null, submitted: true, gradingPending: true },
      { accountAlias: 'acc3', url: otherUrl, score: null, skipped: true, ok: true, reason: 'account-cache' },
      { accountAlias: 'acc4', url: otherUrl, score: null, ok: false }
    ]);
    assert.deepEqual(scoreSummary, { scored: 1, averageScore: 9, pendingScores: 2, gradingPending: 1 });
    assert.equal(scoreUtils.isPendingScoreRow({ accountAlias: 'acc1', url: scoreUrl, score: null, ok: false }), false);

    const tmpCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onluyen-score-cache-'));
    try {
      const cacheFile = path.join(tmpCacheDir, 'account.json');
      const accountCache = { file: cacheFile, data: { tests: {} } };
      markAccountCompleted(accountCache, scoreTestId, { score: 8, url: scoreUrl });
      markAccountCompleted(accountCache, scoreTestId, { score: null, url: scoreUrl });
      assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).tests[scoreTestId].score, 8,
        'a pending refresh must not wipe an already known score');
    } finally {
      fs.rmSync(tmpCacheDir, { recursive: true, force: true });
    }

    const tmpScoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onluyen-score-refresh-'));
    try {
      fs.mkdirSync(path.join(tmpScoreDir, 'logs'), { recursive: true });
      fs.mkdirSync(path.join(tmpScoreDir, 'cache', 'accounts'), { recursive: true });
      const logName = 'bulk-2026-01-02T03-04-05-000Z.json';
      fs.writeFileSync(path.join(tmpScoreDir, 'logs', logName), JSON.stringify({
        createdAt: '2026-01-02T03:04:05.000Z',
        results: [
          { accountAlias: 'acc1', url: scoreUrl, testId: scoreTestId, ok: true, submitted: true, score: null, gradingPending: true },
          { accountAlias: 'acc2', url: otherUrl, testId: otherTestId, ok: true, skipped: true, reason: 'account-cache', score: null },
          { accountAlias: 'acc1', url: otherUrl, testId: otherTestId, ok: true, submitted: true, score: 7, gradingPending: false }
        ]
      }));
      const targets = scoreRefresh.collectPendingTargets(tmpScoreDir, { logNames: [logName] });
      assert.equal(targets.entries.length, 2);

      const accountsByAlias = new Map([
        ['acc1', { username: 'user-one' }],
        ['acc2', { username: 'user-two' }]
      ]);
      for (const [alias, username] of [['acc1', 'user-one'], ['acc2', 'user-two']]) {
        const key = scoreUtils.accountCacheKey(username);
        fs.writeFileSync(path.join(tmpScoreDir, 'cache', 'accounts', `${key}.json`), JSON.stringify({
          schemaVersion: 1,
          accountKey: key,
          tests: {
            [alias === 'acc1' ? scoreTestId : otherTestId]: { completed: true, score: null, url: alias === 'acc1' ? scoreUrl : otherUrl }
          }
        }));
      }
      const resolved = new Map([
        [scoreRefresh.scoreKey('acc1', scoreTestId), 9.38],
        [scoreRefresh.scoreKey('acc2', otherTestId), 8]
      ]);
      const applied = scoreRefresh.applyScoreUpdates(tmpScoreDir, targets.entries, resolved, accountsByAlias);
      assert.equal(applied.updatedRows, 2);
      assert.equal(applied.updatedCaches, 2);
      const updatedLog = JSON.parse(fs.readFileSync(path.join(tmpScoreDir, 'logs', logName), 'utf8'));
      assert.equal(updatedLog.results[0].score, 9.38);
      assert.equal(updatedLog.results[0].gradingPending, false);
      assert.equal(updatedLog.results[1].score, 8);
      assert.equal(updatedLog.results[2].score, 7, 'a known score is never overwritten');
      const cacheOne = JSON.parse(fs.readFileSync(path.join(tmpScoreDir, 'cache', 'accounts', `${scoreUtils.accountCacheKey('user-one')}.json`), 'utf8'));
      assert.equal(cacheOne.tests[scoreTestId].score, 9.38);
    } finally {
      fs.rmSync(tmpScoreDir, { recursive: true, force: true });
    }

    const apiPage = {
      url: () => `https://app.onluyen.vn/school/test/history/${scoreTestId}`,
      evaluate: async (_fn, arg) => (arg && arg.apiBase ? { score: 9.38, gradingPending: false } : { score: null, gradingPending: true })
    };
    const framedText = '{"answers":[{"cau":1,"dap_an":"Đúng"}]}';
    assert.equal(promptInput.decode(promptInput.encode({ text: framedText })).text, framedText);
    assert.deepEqual(promptInput.decode(promptInput.encode({ skip: true })), { skip: true, text: '' });
    assert.equal(promptInput.decode('plain input'), null);
    assert.throws(() => promptInput.decode(`${promptInput.PREFIX}not-base64-json`), /không hợp lệ/);
    assert.deepEqual(
      await readPostSubmitResult(apiPage, { apiWaitMs: 500, apiIntervalMs: 50, allowReload: false }),
      { score: 9.38, gradingPending: false },
      'post-submit should use the History API score before falling back to the DOM'
    );
    const pendingApiPage = {
      url: () => `https://app.onluyen.vn/school/test/history/${scoreTestId}`,
      evaluate: async () => ({ score: null, gradingPending: true })
    };
    const pendingApiStartedAt = Date.now();
    assert.deepEqual(
      await readPostSubmitResult(pendingApiPage, { apiWaitMs: 120, apiIntervalMs: 30, allowReload: false }),
      { score: null, gradingPending: true }
    );
    assert.ok(Date.now() - pendingApiStartedAt < 2000, 'API pending polling must stay bounded');

    const answersFallback = [{ cau: 1, dap_an: 'A' }, { cau: 2, dap_an: 'B' }];
    const fallbackPage = state => {
      let stopRequests = 0;
      return {
        evaluate: async (_fn, arg) => {
          if (arg && typeof arg === 'object' && arg.action) {
            if (arg.action === 'OL_LOAD_DATABASE') return { ok: true, count: 2 };
            if (arg.action === 'OL_STOP_BOT') { stopRequests++; return { ok: true }; }
            return { ok: true };
          }
          const snapshot = state();
          return {
            ...snapshot,
            lastRun: snapshot.lastRun && snapshot.lastRun.runId === arg ? snapshot.lastRun : null
          };
        },
        waitForFunction: async () => { throw new Error('timeout'); },
        stopRequests: () => stopRequests
      };
    };
    const runIdUnresponsive = 'run-unresponsive';
    const unresponsivePage = fallbackPage(() => ({
      done: null, error: null,
      lastRun: { runId: runIdUnresponsive, total: 2, answered: 1, blank: 0, done: false, stopped: false }
    }));
    const unresponsive = await runAnswers(unresponsivePage, answersFallback, 2, false, { runId: runIdUnresponsive });
    assert.equal(unresponsive.stopReason, 'unresponsive', 'missing BOT_DONE without a deadline is not mislabeled as deadline');
    assert.equal(unresponsive.answered, 1);
    assert.equal(unresponsive.stopped, true);
    assert.equal(unresponsivePage.stopRequests(), 1, 'watchdog asks the bot to stop before using persisted progress');

    const runIdDeadline = 'run-deadline-fallback';
    const deadlineFallbackPage = fallbackPage(() => ({
      done: null, error: null,
      lastRun: { runId: runIdDeadline, total: 2, answered: 1, blank: 0, done: false, stopped: false }
    }));
    const deadlineFallback = await runAnswers(deadlineFallbackPage, answersFallback, 2, false, {
      runId: runIdDeadline, stopAt: Date.now() - 1
    });
    assert.equal(deadlineFallback.stopReason, 'deadline', 'past stopAt fallback reports deadline');

    const runIdStale = 'run-stale-check';
    const stalePage = fallbackPage(() => ({
      done: null, error: null,
      lastRun: { runId: 'older-run', total: 2, answered: 2, blank: 0, done: false, stopped: false }
    }));
    await assert.rejects(
      () => runAnswers(stalePage, answersFallback, 2, false, { runId: runIdStale }),
      /không có tiến độ đã lưu của lượt chạy này/,
      'persisted progress from another run is never reused'
    );
  } finally {
    fs.rmSync(tmpVaultDir, { recursive: true, force: true });
  }

  console.log('OK: CLI login, History mapping, score checks, encrypted vault, and /school/test landing entry passed!');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
