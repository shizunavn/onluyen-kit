const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');

const domUtils = require('../core/dom-utils');
const extract = require('../core/content-extract');
const matcher = require('../core/matcher');
const promptBuilder = require('../core/prompt-builder');
const math = require('../math-content');
const { loadDriverInPage } = require('./helpers/load-driver');

function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate));
}

// 1. Physics corpus (LaTeX + Unicode + MathML)
const physicsCases = [
  String.raw`$R \approx 10\;\Omega$, $C = 5\;\mu\text{F}$`,
  String.raw`$\vec{F}_1 \perp \vec{F}_2$, $d_1 \parallel d_2$, $\widehat{ABC} = 30^\circ\text{C}$`,
  String.raw`$\displaystyle \color{red}{a \propto \frac{1}{r^2}} \sim 2\times 10^3\;\si{m/s^2}$`,
  String.raw`$\cancel{x} + \binom{5}{2} \equiv 10 \angle 45^\circ$`,
  '<math><mmultiscripts><mi>U</mi><none/><none/><mprescripts/><mn>92</mn><mn>235</mn></mmultiscripts></math>',
  'µF và Ω và ℃ và 2⋅10³'
];
for (const expr of physicsCases) {
  const can = math.canonicalize(expr);
  assert.equal(can.status, 'ok', `Physics expression must canonicalize cleanly: ${expr} (${can.reason})`);
  assert.equal(math.toPromptContent(expr).ok, true);
}
assert.equal(math.compare('$5\\,\\mu\\text{F}$', '$5\\;\\mu\\text{F}$').status, 'equal');
assert.equal(math.softCompare('5 µF', '$5\\;\\mu\\text{F}$').status, 'equal');
assert.equal(math.softCompare('$0,5\\text{ m/s}$', '$0.5$ m/s').status, 'equal');
assert.equal(math.softCompare('$2\\times 10^3$', '$2\\cdot 10^3$').status, 'equal');
assert.equal(math.softCompare('$0,5$', '$0,6$').status, 'different');

// 2. English prose safety (no false-positive math parsing crashes)
const englishProse = [
  'Choose a/an or the for the blank ______.',
  'He/she/it can use and/or logic in day-by-day tasks.',
  'A well-known author paid $100 on 18/12/2021 (24/7 support).',
  '1) his/her book  2) up-to-date guide  3) hard-work'
];
for (const line of englishProse) {
  const can = math.canonicalize(line);
  assert.equal(can.status, 'ok', `English prose must not fail math parsing: ${line} (${can.reason})`);
  const promptOut = math.toPromptContent(line);
  assert.equal(promptOut.ok, true);
  assert.deepEqual(promptOut.diagnostics, [], `No parser warnings on English prose: ${line}`);
}

// 3. Identity-First + Soft Cross-Check + Wrapper JSON + Implicit Snapshot
const physQuestion = {
  number: 1,
  sourceId: 'phys-1',
  answerType: 'MCQ',
  prompt: 'Tính gia tốc trọng trường.',
  choices: [
    { label: 'A', idOption: 'opt-a', text: '$g \\approx 9.8\\;\\text{m/s}^2$' },
    { label: 'B', idOption: 'opt-b', text: '$g \\approx 10\\;\\text{m/s}^2$' },
    { label: 'C', idOption: 'opt-c', text: '$g \\approx 8.5\\;\\text{m/s}^2$' },
    { label: 'D', idOption: 'opt-d', text: '<math><menclose notation="box"><mn>12</mn></menclose></math>' }
  ]
};
const physSnapId = 'snap-phys-001';
const physSig = math.signature([physQuestion]);

// 3a. Compact wrapper JSON { snapshot_id, answers } without noi_dung_dap_an
const wrappedPayload = promptBuilder.parseJsonAnswerPayload(JSON.stringify({
  snapshot_id: physSnapId,
  answers: [{ cau: 1, id: 'phys-1', loai: 'MCQ', dap_an: 'B' }]
}));
const wrappedVal = math.validateExam([physQuestion], wrappedPayload, {
  snapshotId: physSnapId,
  snapshotSignature: physSig,
  mode: 'bestEffort'
});
assert.equal(wrappedVal.ok, true);
assert.equal(wrappedVal.mappings[0].answer, 'B');

// 3a2. External-AI reply mixing ```python explanation fences with the ```json answer block
// must parse the JSON block, not throw "Unexpected token 'p', \"python\\ndef\"..." (Python exams).
const pythonFencedReply = [
  'Câu 19 tương tự:',
  '```python',
  'def kiem_tra_so_nguyen_to(n):',
  '    return True',
  '```',
  '```json',
  JSON.stringify({ snapshot_id: physSnapId, answers: [{ cau: 1, id: 'phys-1', loai: 'MCQ', dap_an: 'D' }] }),
  '```',
  '```python',
  'print(kiem_tra_so_nguyen_to(29))',
  '```'
].join('\n');
assert.equal(promptBuilder.parseJsonAnswerPayload(pythonFencedReply)[0].dap_an, 'D');
assert.equal(promptBuilder.parseJsonAnswerPayload(pythonFencedReply)[0].snapshot_id, physSnapId);
// A lone ```python block is not an answer payload: generic format error, not a raw SyntaxError.
assert.throws(
  () => promptBuilder.parseJsonAnswerPayload('```python\ndef f():\n    pass\n```'),
  /Định dạng JSON không hợp lệ/
);

// 3b. AI omits snapshot_id on same tab with allowImplicitSnapshot: true
const implicitVal = math.validateExam([physQuestion], [{ cau: 1, id: 'phys-1', loai: 'MCQ', dap_an: 'A' }], {
  snapshotId: physSnapId,
  snapshotSignature: physSig,
  allowImplicitSnapshot: true,
  mode: 'bestEffort'
});
assert.equal(implicitVal.ok, true);
assert.equal(implicitVal.mappings[0].answer, 'A');

// 3c. AI supplies a WRONG snapshot_id -> still rejected!
const wrongSnapVal = math.validateExam([physQuestion], [{ cau: 1, id: 'phys-1', loai: 'MCQ', dap_an: 'A', snapshot_id: 'wrong-snap' }], {
  snapshotId: physSnapId,
  snapshotSignature: physSig,
  allowImplicitSnapshot: true,
  mode: 'bestEffort'
});
assert.equal(wrongSnapVal.ok, false);
assert.equal(wrongSnapVal.mappings.length, 0);

// 3d. AI includes unknown LaTeX in noi_dung_dap_an on valid snapshot -> accepted with warning in bestEffort
const weirdLatexVal = math.validateExam([physQuestion], [{
  cau: 1,
  id: 'phys-1',
  loai: 'MCQ',
  dap_an: 'A',
  snapshot_id: physSnapId,
  noi_dung_dap_an: String.raw`\weirdmacro{9.8} m/s^2`
}], {
  snapshotId: physSnapId,
  snapshotSignature: physSig,
  mode: 'bestEffort'
});
assert.equal(weirdLatexVal.ok, true);
assert.equal(weirdLatexVal.mappings[0].answer, 'A');
assert.ok(weirdLatexVal.warnings.length >= 1);

// 3e. AI puts dap_an: "B" but copies C's exact content -> Soft Cross-Check catches ID_CONFLICT!
const contradictionVal = math.validateExam([physQuestion], [{
  cau: 1,
  id: 'phys-1',
  loai: 'MCQ',
  dap_an: 'B',
  snapshot_id: physSnapId,
  noi_dung_dap_an: '$g \\approx 8.5\\;\\text{m/s}^2$'
}], {
  snapshotId: physSnapId,
  snapshotSignature: physSig,
  mode: 'bestEffort'
});
assert.equal(contradictionVal.ok, false);
assert.equal(contradictionVal.issues[0].code, 'ID_CONFLICT');

// 4. Token similarity is diagnostic-only by default (never guess a choice from
// fuzzy resemblance); it only resolves when a caller explicitly opts in.
const simChoices = [
  { label: 'A', text: '<math><menclose notation="circle"><mi>alpha</mi><mo>+</mo><mi>beta</mi><mo>+</mo><mn>5</mn></menclose></math>' },
  { label: 'B', text: '<math><menclose notation="circle"><mi>gamma</mi><mo>+</mo><mi>delta</mi><mo>+</mo><mn>9</mn></menclose></math>' }
];
const simMatch = matcher.verifyChoice(simChoices, 'alpha + beta + 5', null, null, { snapshotValid: false });
assert.notEqual(simMatch.status, 'equal', 'Fuzzy-only resemblance must not select a choice by default');
const simOptIn = matcher.verifyChoice(simChoices, 'alpha + beta + 5', null, null, { snapshotValid: false, allowSimilarityFallback: true });
assert.equal(simOptIn.status, 'equal');
assert.equal(simOptIn.choice, simChoices[0]);
assert.equal(simOptIn.code, 'FUZZY_MATCH');

const closeChoices = [
  { label: 'A', text: '<math><menclose notation="circle"><mi>x</mi><mo>+</mo><mn>1</mn></menclose></math>' },
  { label: 'B', text: '<math><menclose notation="circle"><mi>x</mi><mo>-</mo><mn>1</mn></menclose></math>' }
];
const closeSkip = matcher.verifyChoice(closeChoices, 'x + 1', null, null, { snapshotValid: false });
assert.notEqual(closeSkip.status, 'equal', 'Never guess when two choices have opposite signs or too close');

// 4b. History JSON with empty math_content.question / answer segments must not raise QUESTION_ID_CONFLICT
assert.equal(matcher.hasSourceContent({ version: 1, origin: 'source', segments: [] }), false);
assert.equal(matcher.hasSourceContent({ version: 1, origin: 'source', segments: [{ format: 'text', raw: '\n' }] }), false);
assert.equal(matcher.hasSourceContent({ version: 1, status: 'incomplete', error: { status: 'incomplete' }, segments: [] }), true);

const imgDataUri = 'data:image/webp;base64,UklGRvwBAABXRUJQVlA4TO8BAAAvQkAUEBchEEjyB3+F';
const historyLiveQuestions = [
  {
    number: 1,
    sourceId: '12455082',
    answerType: 'MCQ',
    prompt: 'Liên kết hóa học là',
    choices: [
      { label: 'A', text: 'sự kết hợp giữa các nguyên tử tạo thành phân tử hay tinh thể bền vững hơn.' },
      { label: 'B', text: 'sự trao đổi hạt nhân nguyên tử.' }
    ]
  },
  {
    number: 2,
    sourceId: '12455073',
    answerType: 'MCQ',
    prompt: 'Biểu diễn công thức electron đúng là',
    choices: [
      { label: 'A', text: '', images: [{ src: 'data:image/webp;base64,AAAA' }] },
      { label: 'C', text: '', images: [{ src: imgDataUri }] }
    ]
  },
  {
    number: 3,
    sourceId: '13072961',
    answerType: 'TF',
    prompt: 'Trong tự nhiên về liên kết hóa học:',
    choices: [
      { label: 'a', text: 'Liên kết hoá học tạo phân tử bền vững hơn.' },
      { label: 'b', text: 'Chỉ electron hóa trị tham gia liên kết.' }
    ]
  },
  {
    number: 4,
    sourceId: '13072965',
    answerType: 'SHORT',
    prompt: 'Số electron lớp ngoài cùng của Al là bao nhiêu?',
    choices: []
  }
];
const historyExportWithEmptyMeta = [
  {
    cau: 1,
    id: '12455082',
    loai: 'MCQ',
    dap_an: 'A',
    noi_dung_dap_an: 'sự kết hợp giữa các nguyên tử tạo thành phân tử hay tinh thể bền vững hơn.',
    math_content: {
      version: 1,
      question: { version: 1, origin: 'source', segments: [] },
      answer: {
        version: 1,
        origin: 'source',
        segments: [
          { format: 'text', raw: '\n' },
          { format: 'text', raw: 'sự kết hợp giữa các nguyên tử tạo thành phân tử hay tinh thể bền vững hơn.' }
        ]
      }
    }
  },
  {
    cau: 2,
    id: '12455073',
    loai: 'MCQ',
    dap_an: 'C',
    anh_dap_an: [imgDataUri],
    math_content: {
      version: 1,
      question: { version: 1, origin: 'source', segments: [] },
      answer: { version: 1, origin: 'source', segments: [] }
    }
  },
  {
    cau: 3,
    id: '13072961',
    loai: 'TF',
    dap_an: { a: 'Đúng', b: 'Sai' },
    math_content: {
      version: 1,
      question: { version: 1, origin: 'source', segments: [] },
      statements: {
        a: { version: 1, origin: 'source', segments: [{ format: 'text', raw: 'Liên kết hoá học tạo phân tử bền vững hơn.' }] },
        b: { version: 1, origin: 'source', segments: [{ format: 'text', raw: 'Chỉ electron hóa trị tham gia liên kết.' }] }
      }
    },
    noi_dung_cac_y: {
      a: 'Liên kết hoá học tạo phân tử bền vững hơn.',
      b: 'Chỉ electron hóa trị tham gia liên kết.'
    }
  },
  { cau: 4, id: '13072965', loai: 'SHORT', dap_an: '3' }
];
for (const mode of ['strict', 'bestEffort']) {
  const resHistory = math.validateExam(historyLiveQuestions, historyExportWithEmptyMeta, { mode });
  assert.equal(resHistory.ok, true, `History JSON with empty question/answer segments must pass in ${mode}: ${JSON.stringify(resHistory.issues)}`);
  assert.equal(resHistory.mappings.length, 4);
  assert.equal(resHistory.mappings[1].answer, 'C');
}

// 5 & 6. Async checks: waitForConditionQuiet reset, DebugLogger queue, Best-Effort Puppeteer run
(async () => {
  // 5a. waitForConditionQuiet must reset confirmedAt when predicate flickers false
  let ticks = 0;
  const flickerVal = await domUtils.waitForConditionQuiet(() => {
    ticks++;
    if (ticks === 1 || ticks === 2) return 'btn';
    if (ticks === 3) return null; // flicker false -> must reset timer!
    return 'btn';
  }, { quietMs: 180, timeoutMs: 2000, intervalMs: 30 });
  assert.equal(flickerVal, 'btn');
  assert.ok(ticks >= 6, `waitForConditionQuiet must re-stabilize after flicker (ticks=${ticks})`);

  // 5b. createDebugLogger must keep all 50 rapid synchronous logs
  const memStore = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: (keys, cb) => setTimeout(() => cb({ ...memStore }), 5),
        set: (obj, cb) => setTimeout(() => { Object.assign(memStore, obj); if (cb) cb(); }, 5)
      }
    }
  };
  const logger = domUtils.createDebugLogger('test_debug_log', 400);
  await logger.begin(50);
  for (let i = 1; i <= 50; i++) logger.log(`line-${i}`);
  const loggedText = await logger.read();
  const lines = loggedText.split('\n').filter(Boolean);
  assert.equal(lines.length, 51, `Expected 51 debug lines (begin + 50), got ${lines.length}`);
  assert.match(lines[50], /line-50$/);
  delete globalThis.chrome;

  // 6. Best-Effort end-to-end in Puppeteer (5-question exam: Q2 missing, Q4 refuses click)
  const executablePath = chromeExecutable();
  assert.ok(executablePath, 'Chrome/Edge required for resilience test');
  const browser = await puppeteer.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', req => req.respond({ status: 200, contentType: 'text/html', body: '<html></html>' }));
    await page.goto('https://app.onluyen.vn/school/test/step/resilience-5');
    await page.setContent(`
      <div class="answer-sheet">
        ${[1, 2, 3, 4, 5].map(n => `<button class="option">${n}</button>`).join('')}
      </div>
      <div id="test-step-question"><div class="question-container"></div></div>
    `);
    await page.evaluate(() => {
      window.__messages = [];
      window.__store = {};
      window.__answered = [];
      window.__render = n => {
        const root = document.querySelector('.question-container');
        root.innerHTML = `
          <div class="question-info"><div class="num">Câu: ${n} <span>#${5000 + n}</span></div></div>
          <div class="question-name">Câu hỏi Vật lý ${n}: chọn $a/b$ và $\\approx ${n}\\;\\Omega$.</div>
          <div class="question-option"><span class="question-option-label">A</span><div class="question-option-content">$${n}\\;\\Omega$</div><input type="checkbox"></div>
          <div class="question-option"><span class="question-option-label">B</span><div class="question-option-content">$${n + 10}\\;\\Omega$</div><input type="checkbox"></div>
          <div class="submit-bar"><button>BỎ QUA</button></div>
        `;
        const btn = root.querySelector('.submit-bar button');
        root.querySelectorAll('.question-option').forEach(opt => opt.addEventListener('click', () => {
          if (n === 4) return; // Q4 intentionally fails to register click
          root.querySelectorAll('input').forEach(inp => { inp.checked = false; });
          opt.querySelector('input').checked = true;
          btn.innerText = 'TRẢ LỜI';
        }));
        btn.addEventListener('click', () => {
          if (btn.innerText.trim() === 'BỎ QUA') {
            if (n < 5) window.__render(n + 1);
            return;
          }
          if (btn.innerText.trim() !== 'TRẢ LỜI') return;
          window.__answered.push(n);
          document.querySelectorAll('.answer-sheet .option')[n - 1].classList.add('done');
          if (n < 5) window.__render(n + 1);
          else btn.innerText = 'KẾT THÚC';
        });
      };
      document.querySelectorAll('.answer-sheet .option').forEach(b => b.addEventListener('click', () => window.__render(Number(b.innerText))));
      window.__render(1);
      Element.prototype.scrollIntoView = () => {};
      window.chrome = {
        runtime: {
          getURL: () => 'data:text/javascript,',
          getManifest: () => ({ version: 'test' }),
          onMessage: { addListener: fn => { window.__listener = fn; } },
          sendMessage: async msg => { window.__messages.push(msg); }
        },
        storage: {
          local: {
            get: (_k, cb) => cb(window.__store),
            set: (val, cb) => { Object.assign(window.__store, val); if (cb) cb(); }
          }
        }
      };
    });
    await loadDriverInPage(page);

    const send = msg => page.evaluate(p => new Promise(resolve => window.__listener(p, {}, resolve)), msg);

    // Build prompt first so active same-tab implicit snapshot is created
    const promptRes = await send({ action: 'OL_GET_AI_PROMPT' });
    assert.equal(promptRes.ok, true, promptRes.error);
    assert.equal(promptRes.count, 5);

    // Paste JSON WITHOUT snapshot_id and MISSING Q2! (Best-Effort default mode)
    const partialAnswers = [
      { cau: 1, id: '5001', loai: 'MCQ', dap_an: 'A' },
      { cau: 3, id: '5003', loai: 'MCQ', dap_an: 'A' },
      { cau: 4, id: '5004', loai: 'MCQ', dap_an: 'A' },
      { cau: 5, id: '5005', loai: 'MCQ', dap_an: 'A' }
    ];
    const startRes = await send({ action: 'OL_START_BOT', json: JSON.stringify(partialAnswers) });
    assert.equal(startRes.ok, true, startRes.error);
    assert.equal(startRes.partial, true);
    assert.deepEqual(startRes.skipped.map(s => s.number), [2]);

    await page.waitForFunction(() => !window.__BOT_RUNNING__, { timeout: 15000 });
    const doneMsg = await page.evaluate(() => window.__messages.find(m => m.action === 'BOT_DONE'));
    const errMsgs = await page.evaluate(() => window.__messages.filter(m => m.action === 'BOT_ERROR'));
    assert.deepEqual(errMsgs, [], 'Best-Effort must not abort with BOT_ERROR on per-question failures');
    assert.ok(doneMsg, 'Must emit BOT_DONE');
    assert.equal(doneMsg.answered, 3, 'Q1, Q3, Q5 answered despite Q2 missing and Q4 click failure');
    assert.deepEqual(await page.evaluate(() => window.__answered), [1, 3, 5]);
    assert.deepEqual(doneMsg.skipped.map(s => s.number), [2]);
    assert.equal(doneMsg.blank, 2, 'Q2 (missing) and Q4 (click failure) are confirmed-empty forced blanks');
    assert.ok(doneMsg.statuses.filter(s => s.status === 'BLANK_FORCED').map(s => s.number).join() === '2,4',
      'Q2 and Q4 end as BLANK_FORCED with reasons');
    assert.deepEqual(doneMsg.failed.map(f => f.number), [2, 4]);
    assert.match(doneMsg.text, /trả lời 3/);
    assert.match(doneMsg.text, /Câu 2/);
    assert.match(doneMsg.text, /Câu 4/);

    await page.close();
  } finally {
    await browser.close();
  }

  // 7. Legacy History JSON with display-text noi_dung_cac_y (4-letter uppercase BMNP/APMN or \vec mixed with prose)
  const tfLiveQuestions = [
    {
      number: 18,
      sourceId: '13518538',
      answerType: 'TF',
      prompt: 'Cho tam giác ABC.',
      choices: [
        {
          label: 'a',
          text: 'Tứ giác BMNP và APMN là hình bình hành',
          math_content: {
            version: 1,
            origin: 'source',
            segments: [
              { format: 'text', raw: 'Tứ giác' },
              { format: 'mathml', raw: '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>B</mi><mi>M</mi><mi>N</mi><mi>P</mi></math>' },
              { format: 'text', raw: 'và' },
              { format: 'mathml', raw: '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>A</mi><mi>P</mi><mi>M</mi><mi>N</mi></math>' },
              { format: 'text', raw: 'là hình bình hành' }
            ]
          }
        },
        {
          label: 'b',
          text: '\\vec{OA}+\\vec{OB}=\\vec{0} với O là điểm bất kì',
          math_content: {
            version: 1,
            origin: 'source',
            segments: [
              { format: 'mathml', raw: '<math xmlns="http://www.w3.org/1998/Math/MathML"><mover><mrow><mi>O</mi><mi>A</mi></mrow><mo>→</mo></mover><mo>+</mo><mover><mrow><mi>O</mi><mi>B</mi></mrow><mo>→</mo></mover><mo>=</mo><mover><mn>0</mn><mo>→</mo></mover></math>' },
              { format: 'text', raw: 'với' },
              { format: 'mathml', raw: '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>O</mi></math>' },
              { format: 'text', raw: 'là điểm bất kì' }
            ]
          }
        }
      ]
    },
    {
      number: 19,
      sourceId: '13518540',
      answerType: 'TF',
      prompt: 'Cho hình bình hành ABCD.',
      choices: [
        {
          label: 'a',
          text: '\\vec{OC}=\\vec{AO}.',
          math_content: { version: 1, origin: 'source', segments: [{ format: 'mathml', raw: '<math xmlns="http://www.w3.org/1998/Math/MathML"><mover><mrow><mi>O</mi><mi>C</mi></mrow><mo>→</mo></mover><mo>=</mo><mover><mrow><mi>A</mi><mi>O</mi></mrow><mo>→</mo></mover></math>' }, { format: 'text', raw: '.' }] }
        },
        {
          label: 'b',
          text: 'Độ dài vectơ \\vec{MA}-\\vec{MB} bằng DC.',
          math_content: {
            version: 1,
            origin: 'source',
            segments: [
              { format: 'text', raw: 'Độ dài vectơ' },
              { format: 'mathml', raw: '<math xmlns="http://www.w3.org/1998/Math/MathML"><mover><mrow><mi>M</mi><mi>A</mi></mrow><mo>→</mo></mover><mo>−</mo><mover><mrow><mi>M</mi><mi>B</mi></mrow><mo>→</mo></mover></math>' },
              { format: 'text', raw: 'bằng' },
              { format: 'mathml', raw: '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>D</mi><mi>C</mi></math>' },
              { format: 'text', raw: '.' }
            ]
          }
        }
      ]
    }
  ];
  const tfHistoryLegacyEntries = [
    {
      cau: 4,
      id: '13518538',
      loai: 'TF',
      dap_an: { a: 'Đúng', b: 'Sai' },
      math_content: {
        version: 1,
        statements: {
          a: tfLiveQuestions[0].choices[0].math_content,
          b: tfLiveQuestions[0].choices[1].math_content
        }
      },
      noi_dung_cac_y: {
        a: 'Tứ giác BMNP và APMN là hình bình hành',
        b: '\\vec{OA}+\\vec{OB}=\\vec{0} với O là điểm bất kì'
      }
    },
    {
      cau: 3,
      id: '13518540',
      loai: 'TF',
      dap_an: { a: 'Sai', b: 'Đúng' },
      math_content: {
        version: 1,
        statements: {
          a: tfLiveQuestions[1].choices[0].math_content,
          b: tfLiveQuestions[1].choices[1].math_content
        }
      },
      noi_dung_cac_y: {
        a: '\\vec{OC}=\\vec{AO}.',
        b: 'Độ dài vectơ \\vec{MA}-\\vec{MB} bằng DC.'
      }
    }
  ];
  const tfLegacyRes = matcher.validateExam(tfLiveQuestions, tfHistoryLegacyEntries, { mode: 'strict' });
  assert.equal(tfLegacyRes.ok, true, tfLegacyRes.issues.map(i => i.reason).join('; '));
  assert.equal(tfLegacyRes.mappings.length, 2);

  // Genuine contradiction in noi_dung_cac_y still fails with ID_CONFLICT
  const tfWrongText = structuredClone(tfHistoryLegacyEntries);
  tfWrongText[0].noi_dung_cac_y.a = 'Tứ giác XYZK và PQRS là hình thang';
  const tfConflictRes = matcher.validateExam(tfLiveQuestions, tfWrongText, { mode: 'strict' });
  assert.equal(tfConflictRes.ok, false);
  assert.equal(tfConflictRes.issues[0].code, 'ID_CONFLICT');

  // losslessChoiceText preserves delimiters when display text loses structure, keeps clean text otherwise
  const losslessBmnp = matcher.losslessChoiceText(tfLiveQuestions[0].choices[0].math_content, 'Tứ giác BMNP và APMN là hình bình hành');
  assert.equal(matcher.softCompare(tfLiveQuestions[0].choices[0].math_content, losslessBmnp).status, 'equal');
  assert.equal(matcher.losslessChoiceText(extract.metadata('60°.'), '60°.'), '60°.');

  // 8. 40-question school/test/step speed, stability, storage-batching & OL_PING payload check
  const perfBrowser = await puppeteer.launch({ executablePath, headless: true });
  try {
    const page = await perfBrowser.newPage();
    await page.setRequestInterception(true);
    page.on('request', req => req.respond({ status: 200, contentType: 'text/html', body: '<html></html>' }));
    await page.goto('https://app.onluyen.vn/school/test/step/speed-40');
    await page.setContent(`
      <div class="answer-sheet">
        ${Array.from({ length: 40 }, (_, i) => `<button class="option">${i + 1}</button>`).join('')}
      </div>
      <div id="test-step-question"><div class="question-container"></div></div>
    `);
    await page.evaluate(() => {
      window.__messages = [];
      window.__store = {};
      window.__storageWrites = 0;
      window.__smoothScrollCalls = 0;
      window.__stepTimestamps = [];
      window.__render40 = n => {
        const root = document.querySelector('.question-container');
        root.innerHTML = `
          <div class="question-info"><div class="num">Câu: ${n} <span>#${8000 + n}</span></div></div>
          <div class="question-name">Câu hỏi số ${n}: chọn giá trị $${n} + 1$.</div>
          ${['A', 'B', 'C', 'D'].map((lbl, idx) => `
            <div class="question-option"><span class="question-option-label">${lbl}</span><div class="question-option-content">$${n + idx}$</div><input type="checkbox"></div>
          `).join('')}
          <div class="submit-bar"><button>BỎ QUA</button></div>
        `;
        const btn = root.querySelector('.submit-bar button');
        root.querySelectorAll('.question-option').forEach(opt => opt.addEventListener('click', () => {
          root.querySelectorAll('input').forEach(inp => { inp.checked = false; });
          opt.querySelector('input').checked = true;
          btn.innerText = 'TRẢ LỜI';
        }));
        btn.addEventListener('click', () => {
          if (btn.innerText.trim() !== 'TRẢ LỜI') return;
          window.__stepTimestamps.push(performance.now());
          document.querySelectorAll('.answer-sheet .option')[n - 1].classList.add('done');
          if (n < 40) setTimeout(() => window.__render40(n + 1), 5);
          else btn.innerText = 'KẾT THÚC';
        });
      };
      document.querySelectorAll('.answer-sheet .option').forEach(b => b.addEventListener('click', () => window.__render40(Number(b.innerText))));
      window.__render40(1);
      Element.prototype.scrollIntoView = function (opts) {
        if (opts && opts.behavior === 'smooth') window.__smoothScrollCalls++;
      };
      window.chrome = {
        runtime: {
          getURL: () => 'data:text/javascript,',
          getManifest: () => ({ version: 'test' }),
          onMessage: { addListener: fn => { window.__listener = fn; } },
          sendMessage: async msg => { window.__messages.push(msg); }
        },
        storage: {
          local: {
            get: (_k, cb) => cb(window.__store),
            set: (val, cb) => {
              window.__storageWrites++;
              Object.assign(window.__store, val);
              if (cb) cb();
            }
          }
        }
      };
    });
    await loadDriverInPage(page);
    const send = msg => page.evaluate(p => new Promise(resolve => window.__listener(p, {}, resolve)), msg);

    const promptRes = await send({ action: 'OL_GET_AI_PROMPT' });
    assert.equal(promptRes.ok, true);
    assert.equal(promptRes.count, 40);

    const answers40 = Array.from({ length: 40 }, (_, i) => ({
      cau: i + 1,
      id: String(8001 + i),
      loai: 'MCQ',
      dap_an: 'A'
    }));
    const t0 = Date.now();
    const startRes = await send({ action: 'OL_START_BOT', json: JSON.stringify(answers40), strict: true });
    assert.equal(startRes.ok, true, startRes.error);

    // First ping returns dbRevision; steady-state pings with knownExamKey+knownDbRevision omit databaseJson
    const ping1 = await send({ action: 'OL_PING' });
    assert.equal(typeof ping1.databaseJson, 'string');
    const ping2 = await send({ action: 'OL_PING', knownExamKey: ping1.examKey, knownDbRevision: ping1.dbRevision });
    assert.equal('databaseJson' in ping2, false, 'Repeated OL_PING with matching revision must omit heavy databaseJson');

    await page.waitForFunction(() => !window.__BOT_RUNNING__, { timeout: 15000 });
    const elapsedMs = Date.now() - t0;
    const stats = await page.evaluate(() => {
      const ts = window.__stepTimestamps;
      const deltas = ts.slice(1).map((t, idx) => t - ts[idx]);
      return {
        done: window.__messages.find(m => m.action === 'BOT_DONE'),
        storageWrites: window.__storageWrites,
        smoothScrollCalls: window.__smoothScrollCalls,
        firstHalfAvg: deltas.slice(0, 19).reduce((a, b) => a + b, 0) / 19,
        secondHalfAvg: deltas.slice(19).reduce((a, b) => a + b, 0) / Math.max(1, deltas.length - 19),
        count: ts.length
      };
    });
    assert.equal(stats.count, 40);
    assert.equal(stats.done?.completed, 40);
    assert.equal(stats.smoothScrollCalls, 0, 'Must never trigger smooth scrollIntoView on step questions');
    assert.ok(stats.storageWrites <= 70, `Expected batched storage writes (<= 70), got ${stats.storageWrites}`);
    assert.ok(elapsedMs < 6000, `40-question step bot took too long: ${elapsedMs}ms`);
    assert.ok(stats.secondHalfAvg <= stats.firstHalfAvg * 2.2 + 25,
      `Step speed degraded across 40 questions: firstHalf=${stats.firstHalfAvg.toFixed(1)}ms, secondHalf=${stats.secondHalfAvg.toFixed(1)}ms`);

    await page.close();
  } finally {
    await perfBrowser.close();
  }

  console.log('OK: physics symbols, English prose, identity-first soft check, implicit snapshot, Best-Effort isolation, timing & debug logger passed!');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
