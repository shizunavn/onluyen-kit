(() => {
  if (window.__ONLUYEN_STUDY_HELPER__) return;
  window.__ONLUYEN_STUDY_HELPER__ = true;

  const kit = globalThis.OnluyenKit || {};
  const domUtils = kit.domUtils;
  const extract = kit.contentExtract;
  const matcher = kit.matcher;
  const promptBuilder = kit.promptBuilder;
  const geminiClient = kit.geminiClient;
  const adapters = kit.adapters;
  const math = globalThis.OnluyenMath;

  if (!domUtils || !extract || !matcher || !promptBuilder || !geminiClient || !adapters || !math) {
    throw new Error('Thiếu module OnluyenKit; hãy reload extension.');
  }

  const debugLogger = domUtils.createDebugLogger();
  const runtimeSendMessage = domUtils.runtimeSendMessage;

  function readManifestVersion() {
    try {
      return chrome.runtime.getManifest?.().version || null;
    } catch (_error) {
      return null;
    }
  }

  function injectHookScript() {
    const injectFromBackground = () => {
      runtimeSendMessage({ action: 'OL_INJECT_HOOK' }).catch(() => {
        console.warn('⚠️ [OnluyenBot] Không thể tiêm inject.js qua background.');
      });
    };
    try {
      const script = document.createElement('script');
      script.src = chrome.runtime.getURL('inject.js');
      script.onload = () => script.remove();
      script.onerror = () => {
        script.remove();
        // Orion iOS 1.5.7 chặn <script src> do CSP: nhờ background tiêm vào MAIN world.
        injectFromBackground();
      };
      (document.head || document.documentElement).appendChild(script);
    } catch (e) {
      console.warn('⚠️ [OnluyenBot] Không thể tiêm inject.js:', e);
      injectFromBackground();
    }
  }
  injectHookScript();

  window.__ONLUYEN_RAW_DATA__ = null;
  window.__ONLUYEN_RAW_DATA_SCORE__ = 0;
  window.__ONLUYEN_DATABASE__ = new Map();
  window.__ONLUYEN_DATABASE_BY_ID__ = new Map();
  window.__ONLUYEN_DATABASE_BY_PROMPT__ = new Map();
  window.__ONLUYEN_DATABASE_EXPORT__ = [];
  window.__BOT_RUNNING__ = false;

  const ROUTES = [
    [/\/profile(?:\/|$)/, 'Hồ sơ'],
    [/\/school\/test(?:\/|$)/, 'Bài kiểm tra'],
    [/\/tests(?:\/|$)/, 'Bài kiểm tra'],
    [/\/school\/student\/assignment(?:\/|$)/, 'Bài tập'],
    [/\/practices(?:\/|$)/, 'Tự luyện'],
    [/\/self-learning(?:\/|$)/, 'Tự học'],
    [/\/learn(?:\/|$)/, 'Khóa học'],
    [/\/onluyenplus(?:\/|$)/, 'Ôn luyện Plus'],
    [/\/home-student(?:\/|$)/, 'Trang chủ']
  ];

  const SKIP_SELECTORS = [
    'script', 'style', 'noscript', 'svg', 'nav', 'footer',
    '[aria-hidden="true"]', '.sidebar', 'app-sidebar-school-test', 'app-sidebar-test', '.answer-sheet',
    '[class*="breadcrumb"]', '[class*="chat"]'
  ].join(',');

  const QUESTION_SELECTORS = [
    '#test-step-question',
    '.test-step-question',
    'app-test-step-question-option',
    'app-test-step-question-true-false',
    'app-test-step-question-input',
    'app-test-step-data-standard',
    'app-practice-step-question-option',
    'app-practice-step-question-true-false',
    'app-practice-step-data-question-nonresult',
    'app-practice-step-question-judge',
    '.question-container',
    '[data-question-id]',
    '[class~="question"]',
    '[class*="question-item"]',
    '[class*="question-content"]',
    '[class*="exam-question"]',
    'app-question',
    'app-question-item'
  ];

  let activeExamKey = domUtils.examStorageKey();
  let examRevision = 0;
  let examRestore = Promise.resolve();
  let examSnapshot = null;
  let examSnapshotContext = null;
  let examCollection = null;
  let collectionCancelled = false;
  let promptSnapshot = null;
  let lastMatchReport = null;
  let databaseValidation = null;
  let stagedDatabaseInput = null;
  let databaseRevision = 0;
  let cachedExportRef = null;
  let cachedExportJson = '[]';
  let preflightRunning = false;
  let validationCancelled = false;
  let cachedExportAdvice = null;
  let lastKnownQuestionCount = 0;
  let botRunSaveTimer = null;
  let pendingBotRunRecord = null;
  let activeBotRun = null;

  function promptSnapshotStorageKey(key = activeExamKey) {
    return key ? `onluyen_prompt_snapshot:${key}` : null;
  }

  function persistPromptSnapshot(snapshot) {
    const snapKey = promptSnapshotStorageKey(snapshot?.key);
    if (!snapKey) return;
    try {
      const pending = chrome.storage.local.set({
        [snapKey]: { id: snapshot.id, signature: snapshot.signature, key: snapshot.key }
      });
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_error) { /* storage không khả dụng: bỏ qua */ }
  }

  function restoreExamDatabase(key, revision) {
    return new Promise(resolve => {
      if (!key) return resolve();
      const snapKey = promptSnapshotStorageKey(key);
      const keys = snapKey ? [key, snapKey] : [key];
      try {
        chrome.storage.local.get(keys, saved => {
          if (revision === examRevision && key === domUtils.examStorageKey()) {
            stagedDatabaseInput = saved?.[key] || null;
            databaseRevision++;
            const savedSnap = snapKey ? saved?.[snapKey] : null;
            if (!promptSnapshot && savedSnap && savedSnap.key === key && savedSnap.id && savedSnap.signature) {
              promptSnapshot = {
                id: savedSnap.id,
                signature: savedSnap.signature,
                revision,
                key
              };
            }
          }
          resolve();
        });
      } catch (_error) {
        resolve();
      }
    });
  }

  function syncExamContext() {
    const key = domUtils.examStorageKey();
    if (key === activeExamKey) return examRestore;
    const previousKey = activeExamKey;
    activeExamKey = key;
    const revision = ++examRevision;
    stopAutoBot('exam-changed');
    examSnapshot = null;
    examSnapshotContext = null;
    promptSnapshot = null;
    databaseValidation = null;
    lastMatchReport = null;
    stagedDatabaseInput = null;
    databaseRevision++;
    cachedExportAdvice = null;
    lastKnownQuestionCount = 0;
    clearBotRun();
    clearBotRunStorage(previousKey && previousKey !== key ? `onluyen_bot_run:${previousKey}` : null);
    window.__ONLUYEN_RAW_DATA__ = null;
    window.__ONLUYEN_RAW_DATA_SCORE__ = 0;
    parseAndLoadDatabase([]);
    examRestore = restoreExamDatabase(key, revision);
    return examRestore;
  }

  function persistExamDatabase(key = activeExamKey, json = databaseExportJson()) {
    return key ? chrome.storage.local.set({ [key]: json }) : Promise.resolve();
  }

  function rawDataScore(payload) {
    try {
      return JSON.stringify(payload?.questions || []).length;
    } catch (_error) {
      return 0;
    }
  }

  function apiQuestionCount() {
    return extract.apiQuestionCount(window.__ONLUYEN_RAW_DATA__?.questions);
  }

  function parseQuestionsFromRawAPI() {
    const raw = window.__ONLUYEN_RAW_DATA__;
    if (!raw || !Array.isArray(raw.questions) || raw.questions.length === 0) return null;
    const list = extract.parseApiQuestions(raw.questions);
    return list.length > 0 && list.some(q => q.prompt || q.choices.length) ? list : null;
  }

  window.addEventListener('message', event => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === 'ONLUYEN_RAW_TEST_DATA') {
      syncExamContext();
      const nextPayload = event.data.payload;
      const nextScore = rawDataScore(nextPayload);
      if (nextScore < window.__ONLUYEN_RAW_DATA_SCORE__) {
        console.log(`📦 [OnluyenBot] Bỏ qua payload rút gọn (${nextScore} < ${window.__ONLUYEN_RAW_DATA_SCORE__}).`);
        return;
      }
      window.__ONLUYEN_RAW_DATA__ = nextPayload;
      window.__ONLUYEN_RAW_DATA_SCORE__ = nextScore;
      console.log(`📦 [OnluyenBot] Đã đồng bộ ${apiQuestionCount()} câu từ ${nextPayload.questions?.length || 0} mục API (độ đầy đủ ${nextScore}).`);
      refreshExamSnapshot(false);
      runtimeSendMessage({
        action: 'OL_BADGE',
        text: `${apiQuestionCount() || 'OK'}`,
        type: 'saved'
      }).catch(() => {});
    }
  });

  function routeLabel() {
    const match = ROUTES.find(([pattern]) => pattern.test(location.pathname));
    return match?.[1] || 'Nội dung học tập';
  }

  function redactPersonalData(text) {
    return String(text || '')
      .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email đã ẩn]')
      .replace(/(?:\+?84|0)(?:\d[ .-]?){8,10}\d/g, '[số điện thoại đã ẩn]');
  }

  function pageTitle() {
    const candidates = [
      document.querySelector('main h1'),
      document.querySelector('main h2'),
      document.querySelector('.page-scroll h1'),
      document.querySelector('.page-scroll h2'),
      document.querySelector('.page-scroll .subject-title'),
      document.querySelector('.page-scroll .question-name'),
      document.querySelector('.page-scroll .page-title'),
      document.querySelector('.page-scroll [class~="title"]'),
      document.querySelector('h1'),
      document.querySelector('h2')
    ].filter(Boolean);
    return candidates.map(el => domUtils.cleanText(el.innerText)).find(Boolean) || routeLabel();
  }

  function extractHeadings() {
    return [...document.querySelectorAll('main h1, main h2, main h3, .page-scroll h1, .page-scroll h2, .page-scroll h3')]
      .filter(domUtils.isVisible)
      .map(el => domUtils.cleanText(el.innerText))
      .filter((value, index, values) => value && values.indexOf(value) === index)
      .slice(0, 40);
  }

  function extractStructuredTestQuestions() {
    if (adapters.docx.matches()) return adapters.docx.extractVisibleQuestions();
    return adapters.stepSchool.extractVisibleQuestions();
  }

  function extractQuestions() {
    const structured = extractStructuredTestQuestions();
    if (structured.length) return structured;

    for (const selector of QUESTION_SELECTORS) {
      const found = new Set();
      const blocks = [];
      for (const element of document.querySelectorAll(selector)) {
        if (!domUtils.isVisible(element) || element.closest(SKIP_SELECTORS)) continue;
        const text = domUtils.cleanText(element.innerText);
        if (text.length < 12 || text.length > 6000 || found.has(text)) continue;
        found.add(text);
        blocks.push(text);
      }
      if (blocks.length) {
        return blocks.slice(0, 100).map((text, index) => ({
          number: index + 1,
          sourceId: null,
          prompt: text,
          choices: [],
          text
        }));
      }
    }

    const rootEl = document.querySelector('main, .page-scroll, [role="main"]') || document.body;
    const text = domUtils.cleanText(rootEl?.innerText);
    if (!text) return [];
    const matches = text.split(/(?=^\s*Câu\s+(?:hỏi\s+)?\d+[\s.:])/gim)
      .map(domUtils.cleanText)
      .filter(part => /^Câu\s+(?:hỏi\s+)?\d+/i.test(part));
    return matches.slice(0, 100).map((questionText, index) => ({
      number: Number(questionText.match(/^Câu\s+(?:hỏi\s+)?(\d+)/i)?.[1]) || index + 1,
      sourceId: questionText.match(/#(\d+)/)?.[1] || null,
      prompt: questionText,
      choices: [],
      text: questionText
    }));
  }

  function extractPageText() {
    const rootEl = document.querySelector('main, .page-scroll, [role="main"]') || document.body;
    if (!rootEl) return '';
    const clone = rootEl.cloneNode(true);
    clone.querySelectorAll(SKIP_SELECTORS).forEach(el => el.remove());
    clone.querySelectorAll('input, textarea, select, button').forEach(el => {
      const label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || '';
      if (label) el.replaceWith(document.createTextNode(` ${label} `));
      else el.remove();
    });
    return redactPersonalData(domUtils.cleanText(clone.innerText)).slice(0, 50000);
  }

  function collectPage() {
    const questions = extractQuestions();
    const text = extractPageText();
    return {
      schemaVersion: 1,
      source: 'Onluyen Study Helper',
      capturedAt: new Date().toISOString(),
      url: location.href,
      route: routeLabel(),
      title: pageTitle(),
      headings: extractHeadings(),
      questions: questions.map(question => ({
        ...question,
        prompt: redactPersonalData(question.prompt),
        text: redactPersonalData(question.text),
        choices: (question.choices || []).map(choice => ({
          label: choice.label,
          text: redactPersonalData(choice.text)
        }))
      })),
      text,
      stats: { questionCount: questions.length, characterCount: text.length }
    };
  }

  function createTutorPrompt(page) {
    const material = page.questions.length
      ? page.questions.map(item => `Câu ${item.number}:\n${item.text}`).join('\n\n')
      : page.text;
    return [
      'Bạn là gia sư Socratic. Hãy giúp tôi tự giải nội dung Onluyen bên dưới.',
      'Quy tắc:',
      '- Không đưa đáp án cuối ngay từ đầu.',
      '- Hỏi tôi đã thử gì, sau đó đưa một gợi ý ngắn ở mỗi lượt.',
      '- Giải thích khái niệm và chỉ ra lỗi sai trong cách làm của tôi.',
      '- Chỉ xác nhận đáp án sau khi tôi đã đưa ra một phương án.',
      '',
      `Tiêu đề: ${page.title}`,
      `Trang: ${page.url}`,
      '',
      material
    ].join('\n').slice(0, 60000);
  }

  function getFullExamQuestions() {
    if (examSnapshot) return examSnapshot;
    if (adapters.docx.matches()) return adapters.docx.extractVisibleQuestions();
    const fromApi = parseQuestionsFromRawAPI();
    if (fromApi) return fromApi;

    const domQuestions = extractStructuredTestQuestions();
    if (domQuestions.length > 0) {
      return domQuestions.map(q => ({
        number: q.number,
        origin: q.origin,
        stepId: null,
        sourceId: q.sourceId,
        typeAnswer: q.answerType,
        answerType: q.answerType,
        prompt: q.prompt,
        math_content: q.math_content,
        choices: q.choices,
        images: q.images || [],
        audios: q.audios || [],
        raw: null
      }));
    }
    return [];
  }

  function hasCompleteChoices(question) {
    if (question.readError) return false;
    if (!math.toPromptContent(question.math_content?.question || question.prompt).ok) return false;
    return question.answerType === 'SHORT' || question.answerType === 'ESSAY' || (
      question.choices.length >= Math.max(2, question.expectedChoiceCount || 0)
      && question.choices.every(choice => math.toPromptContent(choice.math_content || choice.text).ok || choice.images?.length)
    );
  }

  function expectedExamTotal(questions) {
    return Math.max(
      adapters.stepSchool.sidebarQuestionNumbers().length,
      apiQuestionCount(),
      questions.length,
      adapters.docx.matches() ? adapters.docx.allDocxQuestionNodes().length : 0
    );
  }

  function examSourceContext() {
    const isDocx = adapters.docx.matches();
    const questions = isDocx ? adapters.docx.extractVisibleQuestions() : parseQuestionsFromRawAPI() || [];
    const sourceKey = value => math.toPromptContent(value).ok ? math.sourceFingerprint(value) : null;
    const images = values => [...new Set((values || []).map(i => i.src))];
    return JSON.stringify({
      revision: examRevision,
      key: domUtils.examStorageKey(),
      sidebar: adapters.stepSchool.sidebarQuestionNumbers(),
      total: apiQuestionCount(),
      unresolvedApi: !isDocx && !apiQuestionCount() && window.__ONLUYEN_RAW_DATA__?.questions?.length
        ? JSON.stringify(window.__ONLUYEN_RAW_DATA__.questions) : null,
      api: questions.map(q => ({
        number: q.number,
        id: q.sourceId,
        type: q.raw?.typeAnswer != null ? q.answerType : null,
        prompt: sourceKey(q.math_content?.question || q.prompt),
        expectedChoiceCount: q.expectedChoiceCount,
        images: images(q.images),
        choices: q.choices.map(c => ({
          label: c.label,
          id: c.idOption == null ? null : String(c.idOption),
          content: sourceKey(c.math_content || c.text),
          images: images(c.images)
        }))
      }))
    });
  }

  function reconcileSourceContext(previous, next, questions) {
    if (previous === next) return null;
    const before = JSON.parse(previous), after = JSON.parse(next);
    const problem = (number, reason, code = 'PAGE_CHANGED') => ({ number, reason, code });
    if (before.revision !== after.revision || before.key !== after.key) return problem(null, 'Đã chuyển bài.');
    if (before.unresolvedApi !== after.unresolvedApi && after.unresolvedApi) return problem(null, 'API vừa cập nhật nhưng chưa có nguồn để xác minh.', 'SCRAPE_INCOMPLETE');
    if (after.total > questions.length || after.sidebar.some(number => !questions.some(q => q.number === number))) {
      return problem(null, 'Phiếu trả lời/API có thêm câu chưa được đọc.', 'SCRAPE_INCOMPLETE');
    }
    if (before.sidebar.some(number => !after.sidebar.includes(number))) return problem(null, 'Phiếu trả lời chưa tải đủ hoặc đã đổi số câu.', 'NOT_RENDERED');
    if (before.total !== after.total && !after.api.length) return problem(null, 'API vừa cập nhật nhưng chưa có nguồn để xác minh.', 'SCRAPE_INCOMPLETE');

    const imagesAgree = (known, current) => {
      let offset = -1;
      return known.every(src => (offset = current.indexOf(src, offset + 1)) >= 0);
    };

    for (const old of before.api) {
      const current = after.api.find(q => q.number === old.number);
      if (!current) return problem(old.number, 'Câu đã bị gỡ hoặc đổi thứ tự trong API.');
      for (const field of ['id', 'type', 'prompt']) {
        if (old[field] != null && old[field] !== current[field]) {
          return problem(old.number, `API đã đổi ${field === 'id' ? 'ID câu' : field === 'type' ? 'loại câu' : 'nội dung đề'}.`);
        }
      }
      if (!imagesAgree(old.images, current.images)) return problem(old.number, 'API đã đổi ảnh của câu.');
      for (const choice of old.choices) {
        const latest = current.choices.find(c => c.label === choice.label);
        if (!latest || choice.id != null && choice.id !== latest.id || choice.content != null && choice.content !== latest.content
            || !imagesAgree(choice.images, latest.images)) {
          return problem(old.number, `API đã đổi lựa chọn ${choice.label}.`);
        }
      }
    }

    for (const incoming of after.api) {
      const current = questions.find(q => q.number === incoming.number);
      if (!current) return problem(incoming.number, 'API có câu chưa được đọc.', 'SCRAPE_INCOMPLETE');
      if (incoming.id && current.sourceId && incoming.id !== current.sourceId) return problem(incoming.number, 'ID API khác ID trên giao diện.');
      if (incoming.type && incoming.type !== current.answerType) return problem(incoming.number, 'Loại câu API khác giao diện.');
      if (incoming.prompt && incoming.prompt !== math.sourceFingerprint(current.math_content?.question || current.prompt)) {
        return problem(incoming.number, 'Nội dung đề API khác nguồn đã đọc.');
      }
      if (!incoming.images.every(src => (current.images || []).some(i => i.src === src))) return problem(incoming.number, 'Ảnh API khác nguồn đã đọc.');
      if (incoming.expectedChoiceCount > current.choices.length) return problem(incoming.number, 'Chưa đọc đủ lựa chọn API vừa bổ sung.', 'SCRAPE_INCOMPLETE');
      for (const choice of incoming.choices) {
        const actual = current.choices.find(c => c.label === choice.label);
        if (!actual || choice.id != null && actual.idOption != null && choice.id !== String(actual.idOption)
            || choice.content && choice.content !== math.sourceFingerprint(actual.math_content || actual.text)
            || !imagesAgree(choice.images, (actual.images || []).map(i => i.src))) {
          return problem(incoming.number, `Lựa chọn ${choice.label} của API khác nguồn đã đọc.`);
        }
      }
    }
    return null;
  }

  function sameRenderedQuestion(expected, current, expectedSig = null) {
    if (!expected || !current || !hasCompleteChoices(current)) return false;
    const enriched = {
      ...current,
      choices: current.choices.map(c => ({
        ...c,
        idOption: c.idOption ?? expected.choices.find(e => e.label === c.label)?.idOption
      }))
    };
    return (expectedSig ?? math.signature([expected])) === math.signature([enriched]);
  }

  // First field that makes sameRenderedQuestion fail, for the PAGE_CHANGED
  // diagnostic, so a fingerprint mismatch names the exact field instead of
  // a generic "content changed" message.
  function liveQuestionDiagnostic(expected, current) {
    const clip = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const displayOf = question => {
      try {
        return clip(question?.prompt || question?.text
          || math.text(question?.math_content?.question || question?.math_content || question?.prompt));
      } catch (_error) {
        return clip(question?.prompt || question?.text);
      }
    };
    if (!expected) return { leftText: '(không có bản đã kiểm tra)', rightText: displayOf(current) };
    if (!current) return { leftText: displayOf(expected), rightText: '(không đọc được câu trên giao diện)' };
    if ((expected.sourceId || null) !== (current.sourceId || null)) {
      return { leftText: `#${expected.sourceId || 'không'}`, rightText: `#${current.sourceId || 'không'}` };
    }
    if (expected.answerType !== current.answerType) {
      return { leftText: String(expected.answerType || 'không'), rightText: String(current.answerType || 'không') };
    }
    const promptOf = question => question.math_content?.question || question.prompt;
    if (math.sourceFingerprint(promptOf(expected)) !== math.sourceFingerprint(promptOf(current))) {
      return { leftText: displayOf(expected), rightText: displayOf(current) };
    }
    const expectedChoices = expected.choices || [];
    const currentChoices = current.choices || [];
    if (expectedChoices.length !== currentChoices.length) {
      return { leftText: `${expectedChoices.length} lựa chọn`, rightText: `${currentChoices.length} lựa chọn` };
    }
    const imageSrcs = choice => (choice.images || []).map(image => (typeof image === 'string' ? image : image.src)).join(',');
    for (let index = 0; index < expectedChoices.length; index++) {
      const expectedChoice = expectedChoices[index];
      const currentChoice = currentChoices[index];
      const label = expectedChoice.label || currentChoice.label;
      if (expectedChoice.label !== currentChoice.label) {
        return { choiceLabel: label, leftText: String(expectedChoice.label || ''), rightText: String(currentChoice.label || '') };
      }
      const expectedId = expectedChoice.idOption ?? null;
      const currentId = currentChoice.idOption ?? expectedId;
      if (expectedId !== currentId) {
        return { choiceLabel: label, leftText: `idOption=${JSON.stringify(expectedId)}`, rightText: `idOption=${JSON.stringify(currentId)}` };
      }
      if (math.sourceFingerprint(expectedChoice.math_content || expectedChoice.text)
        !== math.sourceFingerprint(currentChoice.math_content || currentChoice.text)) {
        return { choiceLabel: label, leftText: displayOf(expectedChoice), rightText: displayOf(currentChoice) };
      }
      if (imageSrcs(expectedChoice) !== imageSrcs(currentChoice)) {
        return { choiceLabel: label, leftText: `ảnh: ${imageSrcs(expectedChoice) || 'không'}`, rightText: `ảnh: ${imageSrcs(currentChoice) || 'không'}` };
      }
    }
    if (!hasCompleteChoices(current)) {
      return { leftText: `${expectedChoices.length} lựa chọn (đã kiểm tra)`, rightText: `${currentChoices.length} lựa chọn (chưa đọc đủ)` };
    }
    return { leftText: displayOf(expected), rightText: displayOf(current) };
  }

  function invalidateExamSnapshot() {
    examSnapshot = null;
    examSnapshotContext = null;
    databaseValidation = null;
    cachedExportAdvice = null;
    lastKnownQuestionCount = 0;
    clearBotRun();
  }

  function summarizeExportAdvice(questions) {
    const imageCount = promptBuilder.promptImageFiles(questions).length;
    const audioCount = promptBuilder.promptAudioFiles(questions).length;
    let partCount = 1;
    try {
      const preview = promptBuilder.buildAIPrompt(questions, '0'.repeat(32), { versions: {} });
      partCount = promptBuilder.splitPrompt(preview.prompt).length;
    } catch (_error) {
      partCount = 1;
    }
    return {
      known: true,
      needDownload: imageCount > 0 || audioCount > 0 || partCount > 1,
      imageCount,
      ...(audioCount ? { audioCount } : {}),
      partCount
    };
  }

  function getPromptExportAdvice() {
    if (window.__BOT_RUNNING__) {
      return cachedExportAdvice?.value || { known: false };
    }
    const isDocx = adapters.docx.matches();
    const candidates = examSnapshot
      || (isDocx ? adapters.docx.extractVisibleQuestions() : parseQuestionsFromRawAPI())
      || (adapters.stepSchool.sidebarQuestionNumbers().length <= 1 ? extractStructuredTestQuestions() : null);

    if (candidates?.length && candidates.length === expectedExamTotal(candidates) && candidates.every(hasCompleteChoices)) {
      const cacheKey = [
        examRevision,
        activeExamKey,
        window.__ONLUYEN_RAW_DATA_SCORE__,
        candidates.length,
        examSnapshot ? 'snap' : isDocx ? 'docx' : 'api'
      ].join(':');
      if (cachedExportAdvice?.cacheKey === cacheKey) return cachedExportAdvice.value;
      const value = summarizeExportAdvice(candidates);
      cachedExportAdvice = { cacheKey, value };
      return value;
    }

    const visibleQuestions = extractStructuredTestQuestions();
    const visibleHasImages = visibleQuestions.some(q => q.images?.length > 0);
    const visibleHasAudios = visibleQuestions.some(q => q.audios?.length > 0);
    if (visibleHasImages || visibleHasAudios) {
      return { known: true, partial: true, needDownload: true, imageCount: null, ...(visibleHasAudios ? { audioCount: null } : {}), partCount: null };
    }
    return { known: false };
  }

  function refreshExamSnapshot(checkRendered = true) {
    if (!examSnapshot) return;
    const current = checkRendered ? extractStructuredTestQuestions() : [];
    const nextContext = examSourceContext();
    if (reconcileSourceContext(examSnapshotContext, nextContext, examSnapshot)
        || current.some(q => !sameRenderedQuestion(examSnapshot.find(e => e.number === q.number), q))) {
      invalidateExamSnapshot();
    } else if (examSnapshotContext !== nextContext) {
      if (databaseValidation?.sourceContext === examSnapshotContext) databaseValidation.sourceContext = nextContext;
      examSnapshotContext = nextContext;
    }
  }

  function matchFailure(report) {
    const message = report.issues.map(issue => {
      const source = issue.source?.length ? ` Nguồn: ${math.text({ version: 1, segments: issue.source }).slice(0, 240)}.` : '';
      const diff = issue.diagnostic
        ? `${issue.diagnostic.choiceLabel || issue.label ? ` Khác với lựa chọn ${issue.diagnostic.choiceLabel || issue.label}` : ' Khác ở'}: “${issue.diagnostic.leftText}” / “${issue.diagnostic.rightText}”.`
        : '';
      return `${issue.number ? `Câu ${issue.number}${issue.label ? `, ý ${issue.label}` : ''}` : 'Đề'}${issue.id ? ` #${issue.id}` : ''}: ${issue.reason}${source}${diff}`;
    }).join('\n');
    return Object.assign(new Error(message || 'Kiểm tra đề thất bại.'), { report });
  }

  async function getCompleteExamQuestions() {
    if (examCollection) return examCollection;
    examCollection = (async () => {
      refreshExamSnapshot();
      const sourceContext = examSourceContext();
      const questions = getFullExamQuestions();
      const revision = examRevision;
      const key = activeExamKey;
      const isRevisionValid = () => revision === examRevision && key === domUtils.examStorageKey();

      if (adapters.docx.matches()) {
        collectionCancelled = false;
        const rendered = await adapters.docx.collectAllQuestions({
          isCancelled: () => collectionCancelled,
          isRevisionValid,
          expectedExamTotal,
          hasCompleteChoices,
          apiQuestionCount,
          rawQuestionCount: () => window.__ONLUYEN_RAW_DATA__?.questions?.length || 0,
          setLastMatchReport: r => { lastMatchReport = r; },
          matchFailure
        });
        examSnapshot = rendered;
        examSnapshotContext = examSourceContext();
        return rendered;
      }

      if (!apiQuestionCount() && !adapters.stepSchool.sidebarQuestionNumbers().length && adapters.practice.matches()) {
        throw new Error('Không thể đọc trước toàn bộ đề luyện tập: không có API đầy đủ hoặc thanh điều hướng.');
      }

      const expected = expectedExamTotal(questions);
      if (questions.length === expected && questions.length && questions.every(hasCompleteChoices)) {
        examSnapshot = questions;
        examSnapshotContext = sourceContext;
        return questions;
      }
      if (window.__BOT_RUNNING__) throw new Error('Hãy dừng bot trước khi đọc lại các phương án từ giao diện.');

      collectionCancelled = false;
      const checkContext = () => {
        if (collectionCancelled) throw new Error('Đã dừng đọc đề.');
        if (!isRevisionValid()) throw new Error('Đã chuyển bài trong khi đọc đề. Hãy tạo lại prompt của bài hiện tại.');
      };

      const collected = await adapters.stepSchool.collectAllQuestions({
        expectedTotal: expected,
        apiQuestions: questions,
        hasCompleteChoices,
        isCancelled: () => collectionCancelled,
        isRevisionValid,
        checkContext,
        sendProgress: text => runtimeSendMessage({ action: 'BOT_PROGRESS', text }).catch(() => {})
      });

      checkContext();
      const finalContext = examSourceContext();
      const conflict = reconcileSourceContext(sourceContext, finalContext, collected);
      if (conflict) {
        lastMatchReport = math.matchReport({
          ok: false,
          count: collected.length,
          issues: [{
            number: conflict.number,
            id: collected.find(q => q.number === conflict.number)?.sourceId || null,
            status: conflict.code === 'PAGE_CHANGED' ? 'different' : 'incomplete',
            code: conflict.code,
            phase: 'scrape',
            reason: `${conflict.reason} Hãy kiểm tra lại.`,
            source: []
          }]
        });
        throw Object.assign(matchFailure(lastMatchReport), { code: conflict.code });
      }
      const finalApiQuestions = new Map((parseQuestionsFromRawAPI() || []).map(question => [question.number, question]));
      examSnapshot = collected.map(question => {
        const api = finalApiQuestions.get(question.number);
        return question.sourceId && api?.sourceId === question.sourceId && api.answerType === question.answerType
          && api.maxScore !== undefined ? { ...question, maxScore: api.maxScore } : question;
      });
      examSnapshotContext = finalContext;
      return examSnapshot;
    })();
    try { return await examCollection; } finally { examCollection = null; }
  }

  function ensurePromptSnapshot(questions) {
    const sig = math.signature(questions);
    if (!promptSnapshot || promptSnapshot.signature !== sig || promptSnapshot.revision !== examRevision || promptSnapshot.key !== activeExamKey) {
      promptSnapshot = {
        id: Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join(''),
        signature: sig,
        revision: examRevision,
        key: activeExamKey
      };
      persistPromptSnapshot(promptSnapshot);
    }
    return promptSnapshot;
  }

  function buildPromptPayload(questions) {
    const snapshot = ensurePromptSnapshot(questions);
    const versions = { extensionVersion: chrome.runtime.getManifest?.().version || 'development' };
    const built = promptBuilder.buildAIPrompt(questions, snapshot.id, { versions });
    lastMatchReport = built.report;
    return built;
  }

  function materializeVerifiedEntry(mapping) {
    const { question, entry, choice, answer, verification } = mapping;
    const type = question.answerType;
    const sourceId = question.sourceId || null;
    const questionSource = question.math_content?.question || math.metadata(question.prompt);
    const exported = {
      cau: question.number,
      ...(sourceId ? { id: sourceId } : {}),
      loai: type,
      dap_an: answer,
      noi_dung_cau_hoi: question.prompt,
      ...(entry.snapshot_id ? { snapshot_id: entry.snapshot_id } : {}),
      ...(entry.noi_dung_cau_hoi && entry.noi_dung_cau_hoi !== question.prompt
        ? { noi_dung_cau_hoi_goc: entry.noi_dung_cau_hoi } : {}),
      math_content: { version: 1, question: questionSource },
      verification
    };
    if (mapping.blank) {
      delete exported.dap_an;
      exported.bo_trong = true;
      const forcedBlank = !!(entry.blank_reason || entry.forced_blank || entry.blank_forced || verification?.forcedBlank);
      const blankReason = entry.blank_reason || (verification?.forcedBlank ? verification.reason : null);
      if (entry.blank_reason) exported.blank_reason = entry.blank_reason;
      if (entry.blank_phase) exported.blank_phase = entry.blank_phase;
      if (entry.blank_code) exported.blank_code = entry.blank_code;
      return { q: question.number, type, answer: null, blank: true, forcedBlank, blankReason, blankPhase: entry.blank_phase || null, blankCode: entry.blank_code || null, sourceId, answerText: null, questionText: question.prompt, verification, exported };
    }
    if (type === 'SHORT' || type === 'ESSAY') {
      return { q: question.number, type, answer, sourceId, answerText: null, questionText: question.prompt, verification, exported };
    }
    if (type === 'TF') {
      const choiceTexts = Object.fromEntries(question.choices.map(c => [c.label, c.text]));
      const statements = Object.fromEntries(question.choices.map(c => [c.label, c.math_content || math.metadata(c.text)]));
      exported.noi_dung_cac_y = Object.fromEntries(
        question.choices
          .map(c => [c.label, math.losslessChoiceText(c.math_content || c.text, c.text)])
          .filter(([, text]) => text)
      );
      if (entry.noi_dung_cac_y) exported.noi_dung_cac_y_goc = entry.noi_dung_cac_y;
      exported.math_content.statements = statements;
      const ids = Object.fromEntries(question.choices.filter(c => c.idOption != null).map(c => [c.label, c.idOption]));
      if (Object.keys(ids).length) exported.id_cac_y = ids;
      return { q: question.number, type, answer, sourceId, answerText: null, questionText: question.prompt, choiceTexts, statementContents: statements, verification, exported };
    }
    const originalAnswerText = entry.noi_dung_dap_an_goc || entry.noi_dung_dap_an || entry.answer_text || entry.a_content || null;
    const answerImages = choice.images?.length ? choice.images.map(image => image.src) : null;
    const answerContent = choice.math_content || math.metadata(choice.text);
    exported.math_content.answer = answerContent;
    if (entry.math_content?.answer) exported.math_content.supplied_answer = entry.math_content.supplied_answer || entry.math_content.answer;
    if (originalAnswerText) exported.noi_dung_dap_an = originalAnswerText;
    else if (verification.basis === 'structured' && choice.text) {
      exported.noi_dung_dap_an = math.losslessChoiceText(answerContent, choice.text) || choice.text;
    }
    if (answerImages) exported.anh_dap_an = answerImages;
    if (choice.idOption != null) exported.id_dap_an = choice.idOption;
    return {
      q: question.number,
      type,
      answer,
      sourceId,
      answerText: choice.text || null,
      originalAnswerText,
      answerContent,
      answerImages,
      answerOptionId: choice.idOption,
      snapshotBound: verification.basis === 'snapshot',
      questionText: question.prompt,
      verification,
      exported
    };
  }

  function databaseExportJson() {
    const data = window.__ONLUYEN_DATABASE_EXPORT__ || [];
    if (cachedExportRef !== data) {
      cachedExportRef = data;
      cachedExportJson = JSON.stringify(data, null, 2);
    }
    return cachedExportJson;
  }

  function normalizeComparableText(value) {
    return math.toPromptContent(value).ok ? math.sourceFingerprint(value) : null;
  }

  function parseAndLoadDatabase(inputJson, mappings = null) {
    const items = promptBuilder.parseJsonAnswerPayload(inputJson);
    if (items.length && !mappings) throw new Error('Database chưa được xác minh toàn bộ.');
    const prepared = (mappings || []).map(materializeVerifiedEntry);
    const seenIds = new Set();
    for (const entry of prepared) {
      if (entry.sourceId && seenIds.has(entry.sourceId)) throw new Error(`Database có nhiều đáp án cho ID câu ${entry.sourceId}.`);
      if (entry.sourceId) seenIds.add(entry.sourceId);
    }

    window.__ONLUYEN_DATABASE__.clear();
    window.__ONLUYEN_DATABASE_BY_ID__.clear();
    window.__ONLUYEN_DATABASE_BY_PROMPT__.clear();
    window.__ONLUYEN_DATABASE_EXPORT__ = [];
    databaseRevision++;
    if (!items.length) return 0;

    for (const normalizedEntry of prepared) {
      window.__ONLUYEN_DATABASE__.set(normalizedEntry.q, normalizedEntry);
      if (normalizedEntry.sourceId) window.__ONLUYEN_DATABASE_BY_ID__.set(normalizedEntry.sourceId, normalizedEntry);
      const promptKey = normalizeComparableText(normalizedEntry.exported.math_content?.question || normalizedEntry.questionText);
      if (promptKey) {
        window.__ONLUYEN_DATABASE_BY_PROMPT__.set(
          promptKey,
          window.__ONLUYEN_DATABASE_BY_PROMPT__.has(promptKey) ? null : normalizedEntry
        );
      }
      window.__ONLUYEN_DATABASE_EXPORT__.push(normalizedEntry.exported);
    }

    window.__ONLUYEN_DATABASE_EXPORT__.sort((a, b) => a.cau - b.cau);
    console.log(`💾 [OnluyenBot] Đã nạp ${window.__ONLUYEN_DATABASE_EXPORT__.length} đáp án vào Database.`);
    return window.__ONLUYEN_DATABASE_EXPORT__.length;
  }

  function assertValidatedQuestion(number) {
    const expected = databaseValidation?.questionsByNumber?.get(number)
      || databaseValidation?.questions.find(q => q.number === number);
    const expectedSig = databaseValidation?.expectedSignatures?.get(number) || null;
    const current = extractStructuredTestQuestions().find(q => q.number === number);
    if (!databaseValidation || databaseValidation.revision !== examRevision || databaseValidation.key !== activeExamKey
        || databaseValidation.sourceContext !== examSnapshotContext
        || databaseValidation.questions.length !== expectedExamTotal(databaseValidation.questions)
        || !sameRenderedQuestion(expected, current, expectedSig)) {
      const diagnostic = liveQuestionDiagnostic(expected, current);
      invalidateExamSnapshot();
      const issue = {
        number,
        id: current?.sourceId || null,
        status: 'different',
        code: 'PAGE_CHANGED',
        reason: 'Nội dung/ID/lựa chọn đã thay đổi sau kiểm tra. Hãy kiểm tra lại toàn bộ đề.',
        diagnostic,
        source: []
      };
      lastMatchReport = math.matchReport({ ok: false, count: 0, issues: [issue] });
      throw matchFailure(lastMatchReport);
    }
  }

  function assertLiveQuestion(number) {
    // Check live question integrity locally before clicking; only fail-closed on
    // exam-wide context drift if strict mode or if this question actually changed.
    if (!databaseValidation || databaseValidation.revision !== examRevision || databaseValidation.key !== activeExamKey) {
      throw new Error('Đã chuyển bài khác.');
    }
    if (databaseValidation.strict) {
      return assertValidatedQuestion(number);
    }
    const expected = databaseValidation.questionsByNumber?.get(number)
      || databaseValidation.questions.find(q => q.number === number);
    const expectedSig = databaseValidation.expectedSignatures?.get(number) || null;
    const current = extractStructuredTestQuestions().find(q => q.number === number);
    if (!expected || !sameRenderedQuestion(expected, current, expectedSig)) {
      const issue = {
        number,
        id: current?.sourceId || null,
        status: 'different',
        code: 'PAGE_CHANGED',
        reason: 'Nội dung/ID/lựa chọn của câu đã thay đổi sau kiểm tra.',
        diagnostic: liveQuestionDiagnostic(expected, current),
        source: []
      };
      throw matchFailure(math.matchReport({ ok: false, count: 0, issues: [issue] }));
    }
  }

  async function validateDatabase(inputJson, commit = false, forceRefresh = false, options = {}) {
    if (preflightRunning || window.__BOT_RUNNING__) throw new Error('Đang đọc đề hoặc chạy bot; hãy dừng trước khi kiểm tra lại.');
    const strict = Boolean(options?.strict);
    const executionMode = options?.executionMode === 'strict' ? 'strict'
      : options?.executionMode === 'bestEffort' ? 'bestEffort'
      : (strict ? 'strict' : 'bestEffort');
    const items = promptBuilder.parseJsonAnswerPayload(inputJson);
    if (!items.length && commit) {
      parseAndLoadDatabase([]);
      stagedDatabaseInput = null;
      databaseValidation = null;
      lastMatchReport = null;
      persistExamDatabase();
      return { ok: true, count: 0, totalQuestions: 0, answers: [], json: '[]', skipped: [] };
    }
    preflightRunning = true;
    validationCancelled = false;
    const revision = examRevision, key = activeExamKey;
    try {
      if (forceRefresh) invalidateExamSnapshot();
      else refreshExamSnapshot();
      const inputKey = JSON.stringify({ items, strict, allowBlank: Boolean(options?.allowBlank) });
      if (commit && databaseValidation && databaseValidation.revision === revision && databaseValidation.key === key
          && databaseValidation.sourceContext === examSourceContext()
          && [databaseValidation.inputKey, databaseValidation.exportKey].includes(inputKey)) {
        lastMatchReport = databaseValidation.report;
        return {
          ok: true,
          partial: (databaseValidation.skipped?.length || 0) > 0,
          count: window.__ONLUYEN_DATABASE_EXPORT__.length,
          totalQuestions: databaseValidation.questions.length,
          skipped: databaseValidation.skipped || [],
          warnings: lastMatchReport?.warnings || [],
          report: lastMatchReport,
          answers: window.__ONLUYEN_DATABASE_EXPORT__,
          json: databaseExportJson(),
          reused: true
        };
      }

      const questions = await getCompleteExamQuestions();
      if (validationCancelled || revision !== examRevision || key !== domUtils.examStorageKey()) {
        throw new Error('Đã hủy kiểm tra hoặc chuyển bài; database trước đó được giữ nguyên.');
      }
      const activeSnapshot = promptSnapshot && promptSnapshot.revision === revision && promptSnapshot.key === key ? promptSnapshot : null;
      const validation = math.validateExam(questions, items, {
        expectedTotal: expectedExamTotal(questions),
        snapshotId: activeSnapshot?.id,
        snapshotSignature: activeSnapshot?.signature,
        allowImplicitSnapshot: !!activeSnapshot,
        allowBlank: Boolean(options?.allowBlank),
        mode: strict ? 'strict' : 'bestEffort'
      });
      lastMatchReport = math.matchReport(validation, { extensionVersion: chrome.runtime.getManifest?.().version || 'development' });

      const hasFatalIssue = validation.issues.some(issue => issue.code === 'DUPLICATE_QUESTION');
      const usable = validation.ok || (!strict && validation.canRunPartial && !hasFatalIssue);
      if (!usable) throw matchFailure(lastMatchReport);

      if (commit) {
        const verified = validation.mappings.map(mapping => materializeVerifiedEntry(mapping).exported);
        if (validationCancelled || revision !== examRevision || key !== domUtils.examStorageKey()) {
          throw new Error('Đã hủy kiểm tra hoặc chuyển bài.');
        }
        const previous = {
          data: new Map(window.__ONLUYEN_DATABASE__),
          ids: new Map(window.__ONLUYEN_DATABASE_BY_ID__),
          prompts: new Map(window.__ONLUYEN_DATABASE_BY_PROMPT__),
          exported: window.__ONLUYEN_DATABASE_EXPORT__,
          staged: stagedDatabaseInput,
          validation: databaseValidation,
          json: stagedDatabaseInput || databaseExportJson()
        };
        parseAndLoadDatabase(verified, validation.mappings);
        try {
          await persistExamDatabase(key);
          if (validationCancelled || revision !== examRevision || key !== domUtils.examStorageKey()) {
            throw new Error('Đã hủy kiểm tra hoặc chuyển bài trong khi lưu.');
          }
          refreshExamSnapshot(false);
          if (examSnapshot !== questions) {
            throw Object.assign(new Error('Nguồn đề thực sự đã thay đổi trong khi lưu. Hãy kiểm tra lại.'), { code: 'PAGE_CHANGED' });
          }
          stagedDatabaseInput = null;
          databaseValidation = {
            revision,
            key,
            strict: validation.ok,
            executionMode,
            signature: math.signature(questions),
            questions,
            questionsByNumber: new Map(questions.map(q => [q.number, q])),
            expectedSignatures: new Map(questions.map(q => [q.number, math.signature([q])])),
            mappings: validation.mappings,
            skipped: validation.skipped || [],
            sourceContext: examSnapshotContext,
            inputKey,
            exportKey: JSON.stringify({ items: promptBuilder.parseJsonAnswerPayload(databaseExportJson()), strict, allowBlank: Boolean(options?.allowBlank) }),
            report: lastMatchReport
          };
        } catch (error) {
          if (revision === examRevision && key === activeExamKey) {
            window.__ONLUYEN_DATABASE__ = previous.data;
            window.__ONLUYEN_DATABASE_BY_ID__ = previous.ids;
            window.__ONLUYEN_DATABASE_BY_PROMPT__ = previous.prompts;
            window.__ONLUYEN_DATABASE_EXPORT__ = previous.exported;
            stagedDatabaseInput = previous.staged;
            databaseValidation = previous.validation;
          }
          try { await persistExamDatabase(key, previous.json); } catch (_storageError) {}
          throw Object.assign(error, { code: validationCancelled ? 'CANCELLED' : error.code || 'STORAGE_ERROR' });
        }
      }

      return {
        ok: true,
        partial: (validation.skipped?.length || 0) > 0,
        count: validation.mappings.length,
        totalQuestions: questions.length,
        skipped: validation.skipped || [],
        warnings: validation.warnings || [],
        report: lastMatchReport,
        answers: window.__ONLUYEN_DATABASE_EXPORT__,
        json: databaseExportJson()
      };
    } catch (error) {
      if (!error.report && revision === examRevision && key === domUtils.examStorageKey()) {
        lastMatchReport = math.matchReport({
          ok: false,
          count: 0,
          issues: [{
            number: null,
            id: null,
            status: 'incomplete',
            code: error.code || (validationCancelled ? 'CANCELLED' : 'INCOMPLETE_EXAM'),
            reason: error.message,
            source: []
          }]
        });
        error.report = lastMatchReport;
      }
      throw error;
    } finally {
      preflightRunning = false;
    }
  }

  function answerEntryForCurrentQuestion(qNumber) {
    const direct = window.__ONLUYEN_DATABASE__.get(qNumber);
    if (direct) return direct;
    if (databaseValidation || !adapters.stepSchool.currentQuestionMatches(qNumber)) return null;
    const sourceId = adapters.stepSchool.currentQuestionSourceId();
    if (sourceId && window.__ONLUYEN_DATABASE_BY_ID__.has(sourceId)) {
      return window.__ONLUYEN_DATABASE_BY_ID__.get(sourceId);
    }
    const visibleQuestion = extractStructuredTestQuestions().find(q => (sourceId && q.sourceId === sourceId) || q.number === qNumber);
    const promptKey = normalizeComparableText(
      visibleQuestion?.math_content?.question || visibleQuestion?.prompt
      || adapters.stepSchool.getCurrentQuestionRoot().querySelector('.question-name, .question-text')?.innerText
    );
    return promptKey ? window.__ONLUYEN_DATABASE_BY_PROMPT__.get(promptKey) || null : null;
  }

  function buildCompletionText(counts, total, skipped, failed) {
    const c = counts && typeof counts === 'object' ? counts : { answered: Number(counts) || 0 };
    const answered = c.answered ?? c.completed ?? 0;
    const blank = c.blank ?? 0;
    const missed = [...(failed || [])].map(item => `Câu ${item.number}`);
    const head = c.stopped ? 'Đã dừng!' : 'Hoàn tất!';
    const base = `${head} Đã điền ${answered + blank}/${total} câu (trả lời ${answered}, bỏ trống ${blank}).`;
    return missed.length ? `${base} Lỗi/cần tự chọn ${missed.length} câu: ${missed.join(', ')}.` : base;
  }

  const botRunStorageKey = () => activeExamKey ? `onluyen_bot_run:${activeExamKey}` : null;

  function flushBotRun() {
    if (botRunSaveTimer !== null) {
      clearTimeout(botRunSaveTimer);
      botRunSaveTimer = null;
    }
    const record = pendingBotRunRecord;
    pendingBotRunRecord = null;
    if (!record) return;
    const key = botRunStorageKey();
    if (!key) return;
    try {
      const pending = chrome.storage.local.set({ [key]: { ...record, examKey: activeExamKey, updatedAt: Date.now() } });
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_error) { /* storage không khả dụng: bỏ qua, bot vẫn chạy */ }
  }

  function saveBotRun(record, immediate = false) {
    pendingBotRunRecord = record;
    try { window.__ONLUYEN_LAST_BOT_RUN__ = record; } catch (_error) { /* ignore */ }
    if (immediate || record?.done) {
      flushBotRun();
      return;
    }
    if (botRunSaveTimer === null) {
      botRunSaveTimer = setTimeout(flushBotRun, 250);
    }
  }

  function clearBotRunStorage(key) {
    if (!key) return;
    try {
      const pending = chrome.storage.local.remove([key]);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_error) { /* bỏ qua */ }
  }

  function clearBotRun() {
    if (botRunSaveTimer !== null) {
      clearTimeout(botRunSaveTimer);
      botRunSaveTimer = null;
    }
    pendingBotRunRecord = null;
    try { window.__ONLUYEN_LAST_BOT_RUN__ = null; } catch (_error) { /* ignore */ }
    clearBotRunStorage(botRunStorageKey());
  }

  function readBotRun() {
    const key = botRunStorageKey();
    return new Promise(resolve => {
      if (!key) return resolve(null);
      try {
        chrome.storage.local.get([key], saved => {
          const record = saved?.[key];
          resolve(record && record.examKey === activeExamKey ? record : null);
        });
      } catch (_error) {
        resolve(null);
      }
    });
  }

  async function runAutoBot(options = {}) {
    const executionMode = options.executionMode === 'strict' ? 'strict' : 'bestEffort';
    const executionStrict = executionMode === 'strict';
    const runId = options.runId || null;
    const stopAt = Number.isFinite(options.stopAt) ? options.stopAt : null;
    const questionTimeoutMs = Number.isFinite(options.questionTimeoutMs) && options.questionTimeoutMs > 0 ? options.questionTimeoutMs : 30000;
    const botRevision = examRevision;
    if (window.__ONLUYEN_DATABASE__.size === 0 && !stagedDatabaseInput) {
      throw new Error('Database đáp án đang trống. Vui lòng dùng "AI Tự Giải" hoặc nạp JSON đáp án trước.');
    }
    if (botRevision !== examRevision) return;

    const isActive = () => window.__BOT_RUNNING__ && botRevision === examRevision;
    const activeAdapter = adapters.getActiveAdapter();
    const runState = { runId, stopAt, stopReason: null, timer: null };
    activeBotRun = runState;
    if (stopAt) {
      runState.timer = setTimeout(() => {
        if (activeBotRun === runState) {
          if (!runState.stopReason) runState.stopReason = 'deadline';
          window.__BOT_RUNNING__ = false;
        }
      }, Math.max(0, stopAt - Date.now()));
    }
    const stopReached = () => !!stopAt && Date.now() >= stopAt;
    const clearRunTimer = () => {
      if (runState.timer) {
        clearTimeout(runState.timer);
        runState.timer = null;
      }
    };

    if (activeAdapter.name === 'docx') {
      window.__BOT_RUNNING__ = true;
      await debugLogger.begin(databaseValidation?.questions?.length || 0);
      try {
        const result = await adapters.docx.runDocxBot({
          strict: executionStrict,
          validation: databaseValidation,
          isActive,
          assertLiveQuestion,
          debugLogger,
          stopAt,
          questionTimeoutMs,
          sendProgress: (current, total, text) => runtimeSendMessage({ action: 'BOT_PROGRESS', runId, current, total, text }).catch(() => {})
        });
        const examChanged = botRevision !== examRevision;
        const counts = {
          answered: result.answered ?? result.completed ?? 0,
          blank: result.blank ?? 0,
          blankForced: result.blankForced ?? 0,
          blankPlanned: result.blankPlanned ?? 0,
          partiallyFilled: result.partiallyFilled ?? 0,
          unknown: result.unknown ?? 0,
          notReached: result.notReached ?? 0,
          processed: result.processed ?? result.completed ?? 0
        };
        const stopped = Boolean(result.stopped) || examChanged;
        if (examChanged) runState.stopReason = 'exam-changed';
        else if (stopped && !runState.stopReason) runState.stopReason = stopReached() ? 'deadline' : 'user';
        const payload = {
          action: 'BOT_DONE',
          runId,
          ok: true,
          partial: examChanged || Boolean(result.partial ?? (counts.blankForced + counts.partiallyFilled + counts.unknown + counts.notReached > 0 || (result.failed || []).length > 0)),
          submitted: false,
          completed: counts.answered + counts.blank,
          total: result.total,
          ...counts,
          stopped,
          stopReason: stopped ? (runState.stopReason || 'user') : null,
          skipped: result.skipped || [],
          failed: result.failed || [],
          statuses: result.statuses || [],
          text: buildCompletionText({ ...counts, stopped }, result.total, result.skipped, result.failed)
        };
        if (!examChanged) {
          saveBotRun({
            runId, nextIndex: result.total + 1, total: result.total,
            completed: payload.completed, ...counts,
            skipped: payload.skipped, failed: payload.failed, statuses: payload.statuses,
            done: true, stopped, stopReason: payload.stopReason, text: payload.text
          });
        }
        runtimeSendMessage(payload).catch(() => {});
      } finally {
        clearRunTimer();
        if (activeBotRun === runState) activeBotRun = null;
        if (botRevision === examRevision) window.__BOT_RUNNING__ = false;
      }
      return;
    }

    window.__BOT_RUNNING__ = true;
    const questions = getFullExamQuestions();
    const total = Math.max(questions.length, window.__ONLUYEN_DATABASE_EXPORT__.length);
    await debugLogger.begin(total);

    let stopped = false;
    const skippedQuestions = [...(databaseValidation?.skipped || [])];
    const resume = options.resume && typeof options.resume === 'object' ? options.resume : null;
    if (resume) {
      for (const item of resume.skipped || []) {
        if (!skippedQuestions.some(entry => entry.number === item.number)) skippedQuestions.push(item);
      }
    } else if (botRevision === examRevision) {
      clearBotRun();
    }
    const startAt = Math.min(Math.max(1, Number(resume?.nextIndex) || 1), Math.max(total, 1));
    const statusByNumber = new Map();
    for (let n = 1; n <= total; n++) statusByNumber.set(n, { number: n, status: 'NOT_REACHED' });
    if (resume) {
      for (const item of resume.statuses || []) {
        if (item && statusByNumber.has(item.number)) statusByNumber.set(item.number, { ...item });
      }
      if (!resume.statuses?.length && Number(resume.completed) > 0) {
        for (let n = 1; n < startAt; n++) statusByNumber.set(n, { number: n, status: 'ANSWERED' });
      }
    }
    const setStatus = (number, status, extra = {}) => statusByNumber.set(number, { number, status, ...extra });
    const countsNow = () => {
      const values = [...statusByNumber.values()];
      const count = s => values.filter(v => v.status === s).length;
      const answered = count('ANSWERED'), blankForced = count('BLANK_FORCED'), blankPlanned = count('BLANK_PLANNED');
      return {
        answered, blankForced, blankPlanned, blank: blankForced + blankPlanned,
        partiallyFilled: count('PARTIALLY_FILLED'), unknown: count('FAILED'), notReached: count('NOT_REACHED'),
        processed: total - count('NOT_REACHED')
      };
    };
    const failedList = () => [...statusByNumber.values()]
      .filter(v => ['FAILED', 'PARTIALLY_FILLED', 'BLANK_FORCED'].includes(v.status))
      .map(v => ({ number: v.number, phase: v.phase || 'fill', code: v.code || v.status, status: v.status, reason: v.reason || '' }));
    const persistBotRun = nextIndex => {
      if (botRevision !== examRevision) return;
      const c = countsNow();
      saveBotRun({
        runId, nextIndex, total,
        completed: c.answered + c.blank,
        answered: c.answered, blank: c.blank, blankForced: c.blankForced, blankPlanned: c.blankPlanned,
        partiallyFilled: c.partiallyFilled, unknown: c.unknown, notReached: c.notReached, processed: c.processed,
        skipped: skippedQuestions, failed: failedList(), statuses: [...statusByNumber.values()],
        done: false, stopped: !!runState.stopReason, stopReason: runState.stopReason, text: ''
      });
    };
    const hasCurrentQuestionData = i => {
      try {
        if (!adapters.stepSchool.currentQuestionMatches(i)) return true;
        const rootEl = adapters.stepSchool.getCurrentQuestionRoot();
        if (!rootEl) return true;
        if (rootEl.querySelector('input[type="radio"]:checked, input[type="checkbox"]:checked')) return true;
        const input = rootEl.querySelector('.answer-input input[type="text"], input.can-resize-second, textarea');
        return !!(input && domUtils.cleanText(input.value));
      } catch (_error) {
        return true;
      }
    };
    const isFatalExamError = err => {
      if (botRevision !== examRevision) return true;
      const codes = [err?.code, ...(err?.report?.issues || []).map(issue => issue.code)];
      return codes.some(code => code === 'PAGE_CHANGED');
    };
    const classifyCurrent = (i, entry, stoppedFlag) => {
      try {
        if (entry && !entry.blank && adapters.stepSchool.questionRecordedState?.(i) === true) {
          if (!adapters.stepSchool.currentQuestionMatches(i)) return 'ANSWERED';
          const recordedRoot = adapters.stepSchool.getCurrentQuestionRoot();
          const entryType = String(entry.type || '').toUpperCase();
          if (recordedRoot && entryType !== 'SHORT'
              && adapters.stepSchool.recordedAnswerMatches?.(recordedRoot, entry, databaseValidation)) return 'ANSWERED';
        }
        if (!adapters.stepSchool.currentQuestionMatches(i)) return stoppedFlag ? 'NOT_REACHED' : 'FAILED';
        const rootEl = adapters.stepSchool.getCurrentQuestionRoot();
        if (!rootEl) return stoppedFlag ? 'NOT_REACHED' : 'FAILED';
        const type = String(entry?.type || '').toUpperCase();
        if (type === 'TF' || (entry?.answer && typeof entry.answer === 'object')) {
          const checked = rootEl.querySelectorAll('input[type="radio"]:checked').length;
          if (checked > 0 && checked < 4) return 'PARTIALLY_FILLED';
          if (checked >= 4) return 'FAILED';
        }
        if (type === 'SHORT' || type === 'ESSAY') {
          const input = rootEl.querySelector('.answer-input input[type="text"], input.can-resize-second, textarea');
          if (input && domUtils.cleanText(input.value)) return 'PARTIALLY_FILLED';
        }
        if (!entry?.blank && rootEl.querySelector('input[type="radio"]:checked')) return 'FAILED';
      } catch (_error) { /* unknown state */ }
      return stoppedFlag ? 'NOT_REACHED' : 'FAILED';
    };

    try {
      persistBotRun(startAt);
      for (let i = startAt; i <= total; i++) {
        if (!isActive() || stopReached()) {
          if (stopReached() && !runState.stopReason) runState.stopReason = 'deadline';
          stopped = true;
          break;
        }
        runtimeSendMessage({
          action: 'BOT_PROGRESS',
          runId,
          current: i,
          total,
          text: `Đang điền câu ${i}/${total}...`
        }).catch(() => {});

        let questionCancelled = false;
        const questionIsActive = () => !questionCancelled && isActive() && !stopReached();
        const raceQuestion = async factory => {
          questionCancelled = false;
          let timer = null;
          const budget = stopAt ? Math.max(0, Math.min(questionTimeoutMs, stopAt - Date.now())) : questionTimeoutMs;
          const pending = factory();
          try {
            return await Promise.race([pending, new Promise((_, reject) => {
              timer = setTimeout(() => {
                questionCancelled = true;
                reject(Object.assign(new Error(`Câu ${i}: quá thời gian xử lý.`), { code: 'QUESTION_TIMEOUT', phase: 'fill' }));
              }, budget);
            })]);
          } catch (err) {
            questionCancelled = true;
            throw err;
          } finally {
            clearTimeout(timer);
          }
        };
        const fillWith = entry => raceQuestion(() => activeAdapter.fillAndConfirmQuestion(i, total, entry, {
          isActive: questionIsActive,
          validation: databaseValidation,
          assertLiveQuestion,
          debugLogger
        }));
        const markStoppedHere = (entry, err) => {
          if (stopReached() && !runState.stopReason) runState.stopReason = 'deadline';
          setStatus(i, classifyCurrent(i, entry, true),
            { phase: err?.phase || 'fill', code: err?.code || 'STOPPED', reason: err?.message || 'Dừng giữa chừng khi đang xử lý câu.' });
          stopped = true;
        };

        const answerEntry = answerEntryForCurrentQuestion(i);
        if (!answerEntry) {
          const preSkipped = skippedQuestions.find(item => item.number === i);
          const liveId = adapters.stepSchool.currentQuestionMatches(i) ? adapters.stepSchool.currentQuestionSourceId() : null;
          const reason = preSkipped?.reason
            ? `${preSkipped.code ? `${preSkipped.code}: ` : ''}${preSkipped.reason}`
            : `Thiếu đáp án khớp câu ${i} (ID ${liveId || 'không xác định'}) trong Database.`;
          debugLogger.log(`câu ${i}: bỏ qua › ${reason}`);
          if (executionStrict) throw new Error(`${reason} Database có thể thuộc bài khác; hãy nạp đáp án đúng bài hoặc tạo lại bằng "Sao chép Prompt AI" / "AI Tự Giải".`);
          if (!preSkipped) {
            skippedQuestions.push({ number: i, reason: 'Thiếu đáp án khớp trong Database' });
          }
          const questionType = databaseValidation?.questionsByNumber?.get(i)?.answerType || 'MCQ';
          try {
            const blankRes = await fillWith({ q: i, type: questionType, blank: true, answer: null });
            if (blankRes?.stopped || !isActive() || stopReached()) {
              markStoppedHere(null, null);
              break;
            }
            setStatus(i, 'BLANK_FORCED', { phase: preSkipped?.phase || 'match', code: preSkipped?.code || 'MISSING_ANSWER', reason: `${reason} Đã xác nhận câu còn trống.` });
          } catch (err) {
            if (!isActive() || stopReached()) {
              markStoppedHere(null, err);
              break;
            }
            if (isFatalExamError(err)) {
              setStatus(i, 'FAILED', { phase: err.phase || 'match', code: err.code || 'PAGE_CHANGED', reason: err.message });
              persistBotRun(i + 1);
              throw err;
            }
            setStatus(i, classifyCurrent(i, null, false), { phase: err.phase || 'fill', code: err.code || 'BLANK_CONFIRM_FAILED', reason: `${reason} Không xác nhận được câu trống: ${err.message}` });
          }
          persistBotRun(i + 1);
          continue;
        }

        const intendedBlank = answerEntry.blank === true;
        const forcedBlank = intendedBlank && !!(answerEntry.forcedBlank || answerEntry.blankReason || answerEntry.verification?.forcedBlank);
        try {
          const stepRes = await fillWith(answerEntry);
          if (stepRes?.stopped || !isActive() || stopReached()) {
            markStoppedHere(answerEntry, null);
            break;
          }
          if (stepRes?.partiallyFilled || stepRes?.status === 'PARTIALLY_FILLED') {
            setStatus(i, 'PARTIALLY_FILLED', { phase: 'fill', code: 'PARTIALLY_FILLED', reason: stepRes.reason || 'Câu điền chưa đầy đủ.' });
          } else if (intendedBlank) {
            setStatus(i, forcedBlank ? 'BLANK_FORCED' : 'BLANK_PLANNED',
              forcedBlank ? { phase: answerEntry.blankPhase || 'match', code: answerEntry.blankCode || 'FORCED_BLANK', reason: answerEntry.blankReason || 'Câu lỗi đã xác nhận còn trống.' } : {});
          } else {
            setStatus(i, 'ANSWERED', {});
          }
          persistBotRun(i + 1);
          if (stepRes?.finished) break;
        } catch (err) {
          if (!isActive() || stopReached()) {
            markStoppedHere(answerEntry, err);
            break;
          }
          debugLogger.log(`câu ${i} LỖI: ${err.message}`);
          if (executionStrict || isFatalExamError(err)) {
            setStatus(i, 'FAILED', { phase: err.phase || 'match', code: err.code || 'FILL_FAILED', reason: err.message });
            persistBotRun(i + 1);
            throw err;
          }
          if (!intendedBlank && !hasCurrentQuestionData(i)) {
            try {
              const blankRes = await fillWith({ q: i, type: answerEntry.type, blank: true, answer: null });
              if (blankRes?.stopped || !isActive() || stopReached()) {
                markStoppedHere(answerEntry, err);
                break;
              }
              setStatus(i, 'BLANK_FORCED', { phase: err.phase || 'fill', code: err.code || 'FILL_FAILED', reason: `${err.message} Đã xác nhận câu còn trống.` });
              persistBotRun(i + 1);
              continue;
            } catch (_blankErr) {
              if (!isActive() || stopReached()) {
                markStoppedHere(answerEntry, err);
                break;
              }
              // fall through to state classification
            }
          }
          setStatus(i, classifyCurrent(i, answerEntry, false), { phase: err.phase || 'fill', code: err.code || 'FILL_FAILED', reason: err.message });
          persistBotRun(i + 1);
        }
      }
    } finally {
      clearRunTimer();
      if (activeBotRun === runState) activeBotRun = null;
      if (botRevision === examRevision) flushBotRun();
      debugLogger.flush?.();
      if (botRevision === examRevision) window.__BOT_RUNNING__ = false;
    }

    const examChanged = botRevision !== examRevision;
    const c = countsNow();
    const failed = failedList();
    const isStopped = stopped || !!runState.stopReason || examChanged;
    if (examChanged) runState.stopReason = 'exam-changed';
    else if (isStopped && !runState.stopReason) runState.stopReason = stopReached() ? 'deadline' : 'user';
    const partial = examChanged || (c.blankForced + c.partiallyFilled + c.unknown + c.notReached) > 0 || failed.length > 0 || skippedQuestions.length > 0;
    const doneText = buildCompletionText({ ...c, stopped: isStopped }, total, skippedQuestions, failed);
    const donePayload = {
      action: 'BOT_DONE',
      runId,
      ok: true,
      partial,
      submitted: false,
      completed: c.answered + c.blank,
      total,
      processed: c.processed,
      answered: c.answered,
      blank: c.blank,
      blankForced: c.blankForced,
      blankPlanned: c.blankPlanned,
      partiallyFilled: c.partiallyFilled,
      unknown: c.unknown,
      notReached: c.notReached,
      stopped: isStopped,
      stopReason: isStopped ? runState.stopReason : null,
      skipped: skippedQuestions,
      failed,
      statuses: [...statusByNumber.values()],
      text: doneText
    };
    if (!examChanged) {
      saveBotRun({
        runId,
        nextIndex: total + 1,
        total,
        completed: donePayload.completed,
        answered: c.answered, blank: c.blank, blankForced: c.blankForced, blankPlanned: c.blankPlanned,
        partiallyFilled: c.partiallyFilled, unknown: c.unknown, notReached: c.notReached, processed: c.processed,
        skipped: skippedQuestions,
        failed,
        statuses: donePayload.statuses,
        done: true,
        stopped: isStopped,
        stopReason: donePayload.stopReason,
        text: doneText
      });
    }
    runtimeSendMessage(donePayload).catch(() => {});
  }

  function stopAutoBot(reason = 'user') {
    if (activeBotRun && !activeBotRun.stopReason) activeBotRun.stopReason = reason;
    window.__BOT_RUNNING__ = false;
    collectionCancelled = true;
    validationCancelled = true;
  }

  function handleMessage(message, _sender, sendResponse) {
    if (message?.action !== 'OL_PING' && message?.examKey !== undefined && message.examKey !== activeExamKey) {
      sendResponse({ ok: false, error: 'Đã chuyển sang bài khác. Hãy dùng database của đề hiện tại.' });
      return false;
    }

    if (message?.action === 'OL_PING') {
      const hasApiData = !!(window.__ONLUYEN_RAW_DATA__ && window.__ONLUYEN_RAW_DATA__.questions?.length > 0);
      const qCount = window.__BOT_RUNNING__ && lastKnownQuestionCount > 0
        ? lastKnownQuestionCount
        : Math.max(
            apiQuestionCount(),
            adapters.stepSchool.sidebarQuestionNumbers().length,
            adapters.docx.matches() ? adapters.docx.extractVisibleQuestions().length : hasApiData ? 0 : extractQuestions().length
          );
      if (!window.__BOT_RUNNING__ || lastKnownQuestionCount === 0) lastKnownQuestionCount = qCount;
      const omitDatabase = message.knownExamKey === activeExamKey && message.knownDbRevision === databaseRevision;
      sendResponse({
        ok: true,
        version: readManifestVersion(),
        url: location.href,
        route: routeLabel(),
        hasApiData,
        qCount,
        dbSize: window.__ONLUYEN_DATABASE_EXPORT__.length,
        dbRevision: databaseRevision,
        botRunning: window.__BOT_RUNNING__ || preflightRunning,
        examKey: activeExamKey,
        exportAdvice: getPromptExportAdvice(),
        ...(omitDatabase ? {} : { databaseJson: stagedDatabaseInput || databaseExportJson() })
      });
      return false;
    }

    if (message?.action === 'OL_GET_EXAM') {
      const questions = getFullExamQuestions();
      sendResponse({ ok: true, count: questions.length, hasApi: !!window.__ONLUYEN_RAW_DATA__, questions });
      return false;
    }

    if (message?.action === 'OL_GET_HISTORY_ANSWERS') {
      adapters.history.extractHistoryAnswers()
        .then(answers => sendResponse({ ok: true, count: answers.length, answers, json: JSON.stringify(answers, null, 2) }))
        .catch(err => sendResponse({ ok: false, error: err.message, ...(Array.isArray(err?.answers) ? { answers: err.answers } : {}) }));
      return true;
    }

    if (message?.action === 'OL_GET_AI_PROMPT' || message?.action === 'OL_PREPARE_EXAM') {
      (async () => {
        try {
          const questions = await getCompleteExamQuestions();
          if (!questions.length) throw new Error('Không tìm thấy câu hỏi nào trên trang. Hãy tải lại trang F5.');
          const built = buildPromptPayload(questions);
          const parts = promptBuilder.splitPrompt(built.prompt);
          sendResponse({
            ok: true,
            prompt: built.prompt,
            parts,
            report: built.report,
            count: questions.length,
            imageCount: built.images.length,
            images: built.images,
            audioCount: built.audios?.length || 0,
            audios: built.audios || [],
            ...(message.action === 'OL_PREPARE_EXAM' ? { questions, snapshot: { id: promptSnapshot.id, signature: promptSnapshot.signature } } : {})
          });
        } catch (error) {
          sendResponse({ ok: false, error: error.message, code: error.code || null, report: error.report });
        }
      })();
      return true;
    }

    if (message?.action === 'OL_CALL_AI_SOLVE') {
      const solveRevision = examRevision;
      const solveKey = activeExamKey;
      (async () => {
        try {
          const questions = await getCompleteExamQuestions();
          if (!questions.length) throw new Error('Không tìm thấy câu hỏi nào trên trang. Hãy F5 tải lại.');
          const built = buildPromptPayload(questions);
          const imagePayload = await geminiClient.prepareGeminiImageParts(questions);
          if (imagePayload.failures.length) {
            throw new Error(`Không đọc được ${imagePayload.failures.length}/${imagePayload.files.length} ảnh: ${imagePayload.failures.slice(0, 2).join('; ')}`);
          }
          const answers = [];
          let aiResult;
          for (const part of promptBuilder.splitPrompt(built.prompt)) {
            aiResult = await geminiClient.solveWithGeminiPool(part, imagePayload.parts);
            answers.push(...promptBuilder.parseJsonAnswerPayload(aiResult.text));
            if (solveRevision !== examRevision || solveKey !== domUtils.examStorageKey()) {
              throw new Error('Đã chuyển bài trong khi giải đề.');
            }
          }
          if (solveRevision !== examRevision || solveKey !== domUtils.examStorageKey()) {
            throw new Error('Đã chuyển sang bài khác. Hãy giải lại đề hiện tại.');
          }
          const validated = await validateDatabase(answers, true, false, { strict: Boolean(message.strict), executionMode: 'bestEffort' });
          const normalizedJson = databaseExportJson();
          sendResponse({
            ok: true,
            partial: validated.partial,
            skipped: validated.skipped,
            model: aiResult.model,
            isPaid: aiResult.isPaid,
            keyPreview: aiResult.keyPreview,
            imageCount: imagePayload.files.length,
            dbCount: validated.count,
            totalQuestions: validated.totalQuestions,
            rawText: normalizedJson,
            json: normalizedJson,
            answers: window.__ONLUYEN_DATABASE_EXPORT__
          });
        } catch (err) {
          sendResponse({ ok: false, error: err.message });
        }
      })();
      return true;
    }

    if (message?.action === 'OL_LOAD_DATABASE') {
      const loadStrict = message.validationMode ? message.validationMode === 'strict' : Boolean(message.strict);
      validateDatabase(message.json, true, false, {
        strict: loadStrict,
        executionMode: message.executionMode || (loadStrict ? 'strict' : 'bestEffort'),
        allowBlank: Boolean(message.allowBlank)
      })
        .then(sendResponse)
        .catch(err => sendResponse({ ok: false, error: err.message, report: err.report }));
      return true;
    }

    if (message?.action === 'OL_VALIDATE_DATABASE') {
      validateDatabase(message.json || stagedDatabaseInput || databaseExportJson(), false, true, { strict: message.strict !== false, allowBlank: Boolean(message.allowBlank) })
        .then(sendResponse)
        .catch(err => sendResponse({ ok: false, error: err.message, report: err.report }));
      return true;
    }

    if (message?.action === 'OL_GET_MATCH_REPORT') {
      sendResponse({ ok: !!lastMatchReport, report: lastMatchReport, error: lastMatchReport ? null : 'Chưa có báo cáo kiểm tra.' });
      return false;
    }

    if (message?.action === 'OL_START_BOT' || message?.action === 'OL_RESUME_BOT') {
      if (examCollection) {
        sendResponse({ ok: false, error: 'Đang đọc đề từ giao diện. Hãy chờ tạo prompt xong rồi chạy bot.' });
        return false;
      }
      const botRevision = examRevision;
      const validationMode = message.validationMode || (message.strict ? 'strict' : 'bestEffort');
      const validationStrict = validationMode === 'strict';
      const executionMode = message.executionMode === 'strict' ? 'strict' : 'bestEffort';
      const runId = message.runId || (() => {
        try { return crypto.randomUUID(); } catch (_e) { return `run-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`; }
      })();
      const stopAt = Number.isFinite(message.stopAt) ? message.stopAt : null;
      const questionTimeoutMs = Number.isFinite(message.questionTimeoutMs) && message.questionTimeoutMs > 0 ? message.questionTimeoutMs : undefined;
      const resuming = message.action === 'OL_RESUME_BOT';
      const failed = err => {
        const report = err.report?.issues?.map(issue =>
          `${issue.number ? `câu ${issue.number}` : 'đề'}${issue.label ? ` ý ${issue.label}` : ''}${issue.id ? ` #${issue.id}` : ''}: ${issue.reason}`)
          .join(' / ') || 'không có chi tiết';
        debugLogger.log(`LỖI: ${err.message} › ${report}`);
        if (botRevision === examRevision) {
          runtimeSendMessage({ action: 'BOT_ERROR', runId, error: err.message, report: err.report }).catch(() => {});
        } else {
          runtimeSendMessage({
            action: 'BOT_DONE',
            runId,
            ok: true,
            partial: true,
            submitted: false,
            stopped: true,
            stopReason: 'exam-changed',
            answered: 0,
            blank: 0,
            partiallyFilled: 0,
            unknown: 0,
            notReached: 0,
            skipped: [],
            failed: [],
            statuses: [],
            text: 'Đã dừng: đề đã thay đổi.'
          }).catch(() => {});
        }
      };
      (resuming ? readBotRun() : Promise.resolve(null))
        .then(resume => {
          if (resuming && !resume) throw new Error('Không tìm thấy phiên chạy trước của đề này để tiếp tục.');
          return validateDatabase(message.json || stagedDatabaseInput || databaseExportJson(), true, false, { strict: validationStrict, executionMode, allowBlank: Boolean(message.allowBlank) })
            .then(result => {
              if (!result.count) throw new Error('Database đáp án đang trống.');
              if (botRevision !== examRevision) throw new Error('Đã chuyển bài trong khi kiểm tra.');
              runAutoBot({ executionMode, resume, runId, stopAt, questionTimeoutMs }).catch(failed);
              sendResponse({
                ok: true,
                runId,
                executionMode,
                validationMode,
                resumedFrom: resume?.nextIndex || 1,
                partial: result.partial,
                count: result.count,
                totalQuestions: result.totalQuestions,
                skipped: result.skipped,
                report: result.report,
                json: result.json,
                reused: !!result.reused
              });
            });
        })
        .catch(err => {
          failed(err);
          sendResponse({ ok: false, error: err.message, report: err.report });
        });
      return true;
    }

    if (message?.action === 'OL_STOP_BOT') {
      if (message.runId && activeBotRun?.runId && message.runId !== activeBotRun.runId) {
        sendResponse({ ok: true, ignored: true });
        return false;
      }
      stopAutoBot(message.reason === 'deadline' ? 'deadline' : 'user');
      sendResponse({ ok: true });
      return false;
    }

    if (message?.action === 'OL_COLLECT') {
      sendResponse({ ok: true, page: collectPage() });
      return false;
    }

    if (message?.action === 'OL_TUTOR_PROMPT') {
      const page = collectPage();
      sendResponse({ ok: true, page, prompt: createTutorPrompt(page) });
      return false;
    }

    if (message?.action === 'OL_DEBUG_LOG') {
      debugLogger.read().then(text => sendResponse({ ok: true, text })).catch(error => sendResponse({ ok: false, error: error.message }));
      return true;
    }

    if (message?.action === 'OL_CLEAR_DEBUG_LOG') {
      debugLogger.clear().then(() => sendResponse({ ok: true }));
      return true;
    }

    return false;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    syncExamContext()
      .then(() => handleMessage(message, sender, sendResponse))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  });

  examRestore = restoreExamDatabase(activeExamKey, examRevision);
  setInterval(syncExamContext, 500);

  let lastUrl = location.href;
  const observer = new MutationObserver(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    syncExamContext();
    runtimeSendMessage({ action: 'OL_BADGE', text: 'ON', type: 'ready', clearAfter: 2500 }).catch(() => {});
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
