(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.adapters = root.OnluyenKit.adapters || {};
    root.OnluyenKit.adapters.stepSchool = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const domUtils = typeof require === 'function'
    ? require('../core/dom-utils')
    : root.OnluyenKit?.domUtils;
  const extract = typeof require === 'function'
    ? require('../core/content-extract')
    : root.OnluyenKit?.contentExtract;
  const matcher = typeof require === 'function'
    ? require('../core/matcher')
    : root.OnluyenKit?.matcher;
  const mathplay = typeof require === 'function'
    ? require('./mathplay')
    : root.OnluyenKit?.adapters?.mathplay;

  const SIDEBAR_OPTION_SELECTOR = [
    '.answer-sheet .option',
    'app-sidebar-school-test .option',
    'app-sidebar-test .progressbar-list .list-item .item'
  ].join(', ');

  const QUESTION_CONTAINER_SELECTORS = [
    '#test-step-question .question-container',
    'app-test-step-question-option',
    'app-test-step-question-true-false',
    'app-test-step-question-input',
    'app-practice-step-question-option',
    'app-practice-step-question-true-false',
    'app-practice-step-data-question-nonresult',
    'app-practice-step-question-judge'
  ].join(',');

  function matches() {
    return true;
  }

  function questionNavigationOptions() {
    const all = [...document.querySelectorAll(SIDEBAR_OPTION_SELECTOR)]
      .filter(el => /^[1-9]\d*$/.test(domUtils.cleanText(el.textContent)));
    const visible = all.filter(domUtils.isVisible);
    return visible.length ? visible : all.filter(el => el.isConnected);
  }

  function sidebarQuestionNumbers() {
    return [...new Set(questionNavigationOptions().map(el => Number(domUtils.cleanText(el.textContent))))]
      .sort((a, b) => a - b);
  }

  function findSidebarButtonForQuestion(qNumber) {
    const label = String(qNumber);
    const matchesList = [...document.querySelectorAll(SIDEBAR_OPTION_SELECTOR)]
      .filter(el => domUtils.cleanText(el.textContent) === label);
    const matched = matchesList.find(domUtils.isVisible) || matchesList.find(el => el.isConnected);
    if (matched) return matched;
    return questionNavigationOptions().find(el => domUtils.cleanText(el.innerText || el.textContent) === label) || null;
  }

  function hasAnswerSheet() {
    return questionNavigationOptions().length > 0;
  }

  function questionRecordedState(number) {
    const option = findSidebarButtonForQuestion(number);
    return option ? option.classList.contains('done') : null;
  }

  function getCurrentQuestionRoot() {
    const visibleContainer = [...document.querySelectorAll(QUESTION_CONTAINER_SELECTORS)].find(domUtils.isVisible);
    const rootEl = visibleContainer
      || document.querySelector('#test-step-question')
      || document.querySelector('.test-step-question')
      || document.querySelector('app-test-step-data-standard')
      || document.querySelector('.question-container')
      || document;
    if (rootEl !== document && !rootEl.querySelector('.submit-bar')) {
      const scope = rootEl.parentElement?.closest('#test-step-question, .test-step-question, app-test-step-data-standard, .question-container');
      if (scope?.querySelector('.submit-bar')) return scope;
    }
    return rootEl;
  }

  function questionSourceId(rootEl) {
    if (!rootEl) return null;
    const identityText = domUtils.cleanText([
      rootEl.querySelector('.question-header')?.innerText,
      rootEl.querySelector('.question-info .num')?.innerText,
      rootEl.querySelector('.question-id')?.innerText
    ].join(' '));
    return identityText.match(/#\s*([\w-]+)/)?.[1] || null;
  }

  function currentQuestionNumber() {
    const rootEl = getCurrentQuestionRoot();
    const numberText = domUtils.cleanText(rootEl.querySelector('.question-info .num, .question-header .num')?.innerText);
    return Number(numberText.match(/Câu\s*:?\s*(\d+)/i)?.[1] || numberText.match(/\d+/)?.[0]) || null;
  }

  function currentQuestionSourceId() {
    return questionSourceId(getCurrentQuestionRoot());
  }

  function currentQuestionIdentity() {
    const rootEl = getCurrentQuestionRoot();
    return domUtils.cleanText([
      rootEl.querySelector('.question-info .num, .question-header .num')?.innerText,
      rootEl.querySelector('.question-id')?.innerText,
      rootEl.querySelector('.question-name')?.innerText
    ].join('|'));
  }

  function currentQuestionMatches(expectedNumber) {
    const currentNumber = currentQuestionNumber();
    if (currentNumber !== null) return currentNumber === expectedNumber;
    const currentId = currentQuestionSourceId();
    return !!currentId && !!window.__ONLUYEN_DATABASE_BY_ID__?.get(currentId);
  }

  let lastMaterialHtml = null;
  let lastMaterialText = '';
  let lastMaterialMeta = null;

  function readMaterialCached(materialEl) {
    if (!materialEl) return { text: '', meta: null };
    const html = materialEl.innerHTML;
    if (html === lastMaterialHtml) return { text: lastMaterialText, meta: lastMaterialMeta };
    lastMaterialHtml = html;
    lastMaterialMeta = extract.metadata(materialEl);
    lastMaterialText = extract.text(materialEl);
    return { text: lastMaterialText, meta: lastMaterialMeta };
  }

  function extractVisibleQuestions() {
    const roots = [...document.querySelectorAll(QUESTION_CONTAINER_SELECTORS)];

    return roots
      .filter(domUtils.isVisible)
      .map((rootEl, index) => {
        const numberText = domUtils.cleanText(rootEl.querySelector('.question-info .num, .question-header .num')?.innerText);
        const questionNameEl = rootEl.querySelector('.question-name');
        const materialEl = rootEl.querySelector('.question-text');
        const questionPrompt = extract.text(questionNameEl);
        const material = readMaterialCached(materialEl);
        const materialPrompt = material.text;
        const prompt = materialPrompt && !questionPrompt.includes(materialPrompt)
          ? domUtils.cleanText(`[Đoạn tư liệu: ${materialPrompt}]\n${questionPrompt}`)
          : questionPrompt || materialPrompt;
        const regularChoices = [...rootEl.querySelectorAll('.question-option, .select-item')].map((choice, choiceIndex) => ({
          label: (domUtils.cleanText(choice.querySelector('.question-option-label, .number-item')?.innerText) || String.fromCharCode(65 + choiceIndex)).toUpperCase(),
          text: extract.text(choice.querySelector('.question-option-content') || choice.querySelector('label')),
          math_content: extract.metadata(choice.querySelector('.question-option-content') || choice.querySelector('label')),
          idOption: choice.dataset.idOption,
          images: domUtils.choiceImages(choice)
        }));
        const trueFalseChoices = [...rootEl.querySelectorAll('.child-content')]
          .filter(row => row.querySelector('.true-false input[type="radio"]'))
          .map((row, rowIndex) => {
            const rawLabel = domUtils.cleanText(row.querySelector('.option-char')?.innerText);
            const label = rawLabel.match(/([a-z])\s*[).:\]]?/i)?.[1]?.toLowerCase()
              || String.fromCharCode(97 + rowIndex);
            const optionText = row.querySelector('.option-text');
            const sourceEl = optionText?.querySelector('.fadein') || optionText;
            return {
              label,
              text: extract.text(sourceEl),
              math_content: extract.metadata(sourceEl),
              idOption: row.dataset.idOption,
              images: domUtils.choiceImages(row)
            };
          });
        const shortInput = rootEl.querySelector('.answer-input input[type="text"], input.can-resize-second');
        const answerType = trueFalseChoices.length ? 'TF' : shortInput ? 'SHORT' : 'MCQ';
        const choices = trueFalseChoices.length ? trueFalseChoices : regularChoices;
        const number = Number(numberText.match(/Câu\s*:?\s*(\d+)/i)?.[1] || numberText.match(/\d+/)?.[0]) || index + 1;
        const questionIdText = domUtils.cleanText(rootEl.querySelector('.question-id')?.innerText);
        const sourceId = numberText.match(/#(\d+)/)?.[1] || questionIdText.match(/#?(\d+)/)?.[1] || null;
        const fullText = domUtils.cleanText([
          prompt,
          ...choices.map(choice => `${choice.label}${answerType === 'TF' ? ')' : '.'} ${choice.text}`)
        ].join('\n'));
        const images = domUtils.uniqueImages([
          ...domUtils.imagesFromRoot(rootEl),
          ...choices.flatMap(choice => choice.images || [])
        ]);
        const audios = domUtils.audiosFromRoot(rootEl);
        return {
          number,
          sourceId,
          answerType,
          prompt,
          choices,
          images,
          audios,
          text: fullText,
          origin: 'dom',
          math_content: {
            version: 1,
            question: materialPrompt
              ? extract.combine('[Đoạn tư liệu:', material.meta || materialEl, ']', questionNameEl)
              : extract.metadata(questionNameEl || materialEl)
          }
        };
      })
      .filter(question => question.number);
  }

  function mcqOptionElements(rootEl) {
    if (rootEl?.matches?.('.sections > .question[id], .sections > .scroll-rest > .question[id]')) {
      return [...rootEl.querySelectorAll('app-docx-question-multiple-choice .options > .option')].filter(domUtils.isVisible);
    }
    return [...(rootEl || document).querySelectorAll('.question-option, .select-item')].filter(domUtils.isVisible);
  }

  function mcqOptionLabel(option, fallbackIndex = 0) {
    const letter = text => domUtils.cleanText(text).match(/[A-D]/i)?.[0];
    const explicit = letter(option?.querySelector('.question-option-label')?.innerText)
      || letter(option?.querySelector('.number-item')?.innerText)
      || letter(option?.querySelector('.item-answer')?.innerText);
    if (explicit) return explicit.toUpperCase();
    const numericValue = Number(option?.querySelector('input[type="radio"]')?.value);
    if (numericValue >= 1 && numericValue <= 4) return String.fromCharCode(64 + numericValue);
    return String.fromCharCode(65 + fallbackIndex);
  }

  function optionAnswerText(option) {
    return extract.text(
      option?.querySelector('.question-option-content')
      || option?.querySelector('.option-content')
      || option?.querySelector('label')
      || option
    );
  }

  function currentMcqChoices(rootEl) {
    return mcqOptionElements(rootEl).map((element, i) => ({
      label: mcqOptionLabel(element, i),
      text: optionAnswerText(element),
      element,
      idOption: element.dataset.idOption,
      images: domUtils.choiceImages(element),
      math_content: extract.metadata(
        element.querySelector('.question-option-content')
        || element.querySelector('.option-content')
        || element.querySelector('label')
        || element
      )
    }));
  }

  function choiceMatchesLive(expected, current, unique) {
    if (expected == null || current == null) return false;
    const saved = expected.math_content || expected.text;
    const live = current.math_content || current.text;
    if (matcher.sourceFingerprint(saved) === matcher.sourceFingerprint(live)) return true;
    const soft = matcher.softCompare(saved, live);
    if (soft.status === 'equal') return true;
    // Exact raw source match (for unsupported syntax).
    if (extract.exactSourceMatch(saved, live)) return true;
    // Only trust label/ID identity when the saved syntax cannot be parsed at all:
    // when it can be parsed and differs, the content really changed.
    if (soft.status === 'unsupported' || soft.status === 'incomplete') {
      return unique ? true : String(expected.label || '').toUpperCase() === String(current.label || '').toUpperCase();
    }
    return false;
  }

  function verifiedLiveMcqChoice(choices, answerEntry, validation) {
    const mapping = validation?.mappings?.find(item => item.question.number === answerEntry.q);
    if (!mapping?.choice) return null;
    const expected = mapping.choice;
    const matchesList = choices.filter(choice => choice.label === expected.label
      && (expected.idOption == null || choice.idOption == null
        || mathplay.mathPlayChoiceId(choice.element) === String(expected.idOption)
        || String(choice.idOption) === String(expected.idOption))
      && choiceMatchesLive(expected, choice, false));
    return matchesList.length === 1 ? matchesList[0] : null;
  }

  function getTrueFalseRows(rootEl) {
    const hasTrueFalseRadio = row => row.querySelector(
      '.true-false input[type="radio"], input[type="radio"][value="true"], input[type="radio"][value="false"]'
    );
    const childRows = [...rootEl.querySelectorAll('.child-content')].filter(hasTrueFalseRadio);
    if (childRows.length) return childRows;
    const tableRows = [...rootEl.querySelectorAll('tr')].filter(hasTrueFalseRadio);
    if (tableRows.length) return tableRows;
    return [...rootEl.querySelectorAll('.true-false')].filter(hasTrueFalseRadio);
  }

  function trueFalseRadioValue(input, row) {
    const byValue = domUtils.truthValue(input?.value);
    if (byValue !== null) return byValue;
    const id = String(input?.id || '');
    if (/^true/i.test(id)) return true;
    if (/^false/i.test(id)) return false;
    const labelSelector = id ? `label[for="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"')}"]` : null;
    const label = labelSelector && row?.querySelector(labelSelector);
    return domUtils.truthValue(label?.innerText || input?.closest('div, label')?.innerText);
  }

  function trueFalseRowState(row, index = 0) {
    const sourceEl = row.querySelector('.option-text .fadein') || row.querySelector('.option-text');
    return {
      row,
      label: domUtils.normalizeSubQuestionKey(row.querySelector('.option-char')?.innerText, index),
      math_content: sourceEl ? extract.metadata(sourceEl) : null,
      text: sourceEl ? extract.text(sourceEl) : '',
      images: domUtils.choiceImages(row)
    };
  }

  function trueFalseAnswerPlan(rootEl, answerEntry, qNum) {
    const rows = getTrueFalseRows(rootEl).map((row, index) => trueFalseRowState(row, index));
    const entries = Object.entries(answerEntry.answer || {});
    if (!entries.length || entries.length !== rows.length) throw new Error(`Câu ${qNum}: thiếu nội dung các ý Đúng/Sai.`);
    const planned = [], used = new Set();
    for (let index = 0; index < entries.length; index++) {
      const [key, value] = entries[index];
      const saved = answerEntry.statementContents?.[key] || answerEntry.choiceTexts?.[key];
      const expected = domUtils.truthValue(value);
      const radioOf = row => [...row.querySelectorAll('input[type="radio"]')]
        .find(input => trueFalseRadioValue(input, row) === expected);
      const candidates = rows.filter(item => item.label === domUtils.normalizeSubQuestionKey(key, index)
        && !used.has(item.row)
        && (!saved || choiceMatchesLive({ label: key, math_content: saved }, item, true)));
      if (candidates.length !== 1 || expected === null) {
        throw new Error(`Câu ${qNum}, ý ${key}: không khớp duy nhất công thức Đúng/Sai.`);
      }
      const radio = radioOf(candidates[0].row);
      if (!radio) throw new Error(`Câu ${qNum}, ý ${key}: thiếu lựa chọn Đúng/Sai.`);
      used.add(candidates[0].row);
      planned.push(radio);
    }
    return planned;
  }

  function recordedMcqAnswerMatches(rootEl, answerEntry, validation) {
    const choices = currentMcqChoices(rootEl);
    const result = verifiedLiveMcqChoice(choices, answerEntry, validation);
    // A re-answer keeps `highlighed` on the recorded option while the pending
    // choice carries only `selected`; prefer the pending selection.
    const pending = choices.filter(choice => choice.element.classList.contains('selected')
      && !choice.element.classList.contains('highlighed'));
    const selected = pending.length
      ? pending
      : choices.filter(choice => mathplay.isMcqOptionSelected(choice.element));
    return !!result && selected.length === 1 && selected[0] === result;
  }

  function recordedAnswerMatches(rootEl, answerEntry, validation) {
    if (String(answerEntry.type || '').toUpperCase() === 'SHORT' || mathplay.shortAnswerInput(rootEl)) {
      return mathplay.shortAnswerMatches(rootEl, answerEntry);
    }
    if (answerEntry.answer && typeof answerEntry.answer === 'object') {
      try {
        const planned = trueFalseAnswerPlan(rootEl, answerEntry, currentQuestionNumber());
        return planned.length > 0 && planned.every(radio => radio.checked
          && [...radio.closest('.child-content, tr, .true-false').querySelectorAll('input[type="radio"]')].filter(input => input.checked).length === 1);
      } catch (_error) {
        return false;
      }
    }
    return typeof answerEntry.answer === 'string' && recordedMcqAnswerMatches(rootEl, answerEntry, validation);
  }

  function submitBarControls(rootEl) {
    // /tests/step/* renders .submit-bar controls as <div class="btn ..."> with a 3s <app-count-down>.
    return [...rootEl.querySelectorAll('.submit-bar button, .submit-bar .btn, button')]
      .filter(domUtils.isVisible);
  }

  function isSubmitControlDisabled(button) {
    return !!button.disabled
      || button.classList.contains('disabled')
      || button.getAttribute('aria-disabled') === 'true'
      || !!button.querySelector('app-count-down');
  }

  function findAnswerButton(includeDisabled = false) {
    const rootEl = getCurrentQuestionRoot();
    return submitBarControls(rootEl)
      .find(button => /^trả lời$/i.test(domUtils.cleanText(button.innerText)) && (includeDisabled || !isSubmitControlDisabled(button))) || null;
  }

  function findSkipButton(includeDisabled = false) {
    return submitBarControls(getCurrentQuestionRoot())
      .find(button => /^bỏ qua$/i.test(domUtils.cleanText(button.innerText)) && (includeDisabled || !isSubmitControlDisabled(button))) || null;
  }

  function findCompletionButton(answerEntry, validation) {
    const root = getCurrentQuestionRoot();
    const answerButton = findAnswerButton();
    if (answerButton) {
      return recordedAnswerMatches(root, answerEntry, validation) ? answerButton : null;
    }
    const skipButton = findSkipButton();
    if (!skipButton) return null;
    if (!recordedAnswerMatches(root, answerEntry, validation)) return null;
    const input = mathplay.shortAnswerInput(root);
    if (String(answerEntry.type || '').toUpperCase() === 'SHORT' || input) {
      if (questionRecordedState(currentQuestionNumber()) !== true) return null;
      if (input && mathplay.wasEditedWhileDone(input)) return null;
    }
    return skipButton;
  }

  function isFinalAnswerRecorded() {
    const rootEl = getCurrentQuestionRoot();
    return submitBarControls(rootEl)
      .some(button => /^(kết thúc|hoàn thành|finish)$/i.test(domUtils.cleanText(button.innerText)));
  }

  function inExamFlow() {
    return hasAnswerSheet() || !!findAnswerButton() || !!findSkipButton();
  }

  function answerButtonConsumed() {
    return !findAnswerButton();
  }

  function selectionDebugSummary(rootEl, answerEntry) {
    const shortInput = mathplay.shortAnswerInput(rootEl);
    if (shortInput) {
      return [
        `câu=${currentQuestionNumber()}/${answerEntry.q} id=${currentQuestionSourceId() || 'không'}`,
        `loại=SHORT cần=${domUtils.cleanText(answerEntry.answer)}`,
        `ô nhập=giá trị ${domUtils.cleanText(shortInput.value) || 'trống'}`,
        `nút=${submitBarControls(rootEl).map(b => domUtils.cleanText(b.innerText)).filter(Boolean).join(' | ') || 'không có'}`
      ].join('; ');
    }
    const options = mcqOptionElements(rootEl);
    const selected = options
      .map((option, index) => mathplay.isMcqOptionSelected(option) ? mcqOptionLabel(option, index) : null)
      .filter(Boolean)
      .join(',') || 'không có';
    const template = rootEl.querySelector('app-test-school-question-mathplay, .select-item') ? 'MathPlay' : 'regular';
    const buttons = submitBarControls(rootEl)
      .map(b => domUtils.cleanText(b.innerText))
      .filter(Boolean)
      .join(' | ') || 'không có';
    const renderedOptions = options
      .map((option, index) => `${mcqOptionLabel(option, index)}:${optionAnswerText(option)}`)
      .join(' | ')
      .slice(0, 500);
    const originalText = domUtils.cleanText(answerEntry.originalAnswerText);
    const mappedText = domUtils.cleanText(answerEntry.answerText);
    const expected = originalText && originalText !== mappedText ? `${mappedText}; gốc=${originalText}` : mappedText;
    return [
      `câu=${currentQuestionNumber()}/${answerEntry.q} id=${currentQuestionSourceId() || 'không'}`,
      `loại=${answerEntry.type || 'MCQ'} cần=${domUtils.cleanText(answerEntry.answer)}`,
      `ô nhập=không`,
      `mẫu=${template} lựa chọn=${options.length} (${expected.slice(0, 120)})`,
      `hiển thị=${renderedOptions || 'không có'}`,
      `đang chọn=${selected}`,
      `nút=${buttons}`
    ].join('; ');
  }

  async function waitForQuestionReady(expectedNumber, isActive, timeoutMs = 5000) {
    return domUtils.waitForCondition(() => {
      if (!currentQuestionMatches(expectedNumber)) return false;
      const rootEl = getCurrentQuestionRoot();
      const formulaElements = [...rootEl.querySelectorAll('.question-option-content, .select-item label, .option-text .fadein')];
      if (formulaElements.some(element => !matcher.toPromptContent(extract.metadata(element)).ok && !domUtils.choiceImages(element).length)) {
        return false;
      }
      return [...rootEl.querySelectorAll('.question-option, .select-item, .true-false, .answer-input input[type="text"], input.can-resize-second')].some(domUtils.isVisible);
    }, timeoutMs, 25, isActive);
  }

  async function collectAllQuestions(ctx) {
    const expected = ctx.expectedTotal;
    const sidebarNumbers = sidebarQuestionNumbers();
    if (expected > ctx.apiQuestions.length && !sidebarNumbers.length) {
      throw new Error('Không thể đọc trước toàn bộ đề: API thiếu câu và trang không có thanh điều hướng.');
    }
    const targets = sidebarNumbers.length ? sidebarNumbers : ctx.apiQuestions.map(q => q.number);
    const originalNumber = currentQuestionNumber();
    const collected = [];
    const completeDomQuestion = question => {
      if (!question) return false;
      const api = question.sourceId ? ctx.apiQuestions.find(item => item.sourceId === question.sourceId) : null;
      return ctx.hasCompleteChoices({ ...question, expectedChoiceCount: api?.expectedChoiceCount });
    };
    const waitRead = (predicate, timeoutMs) => domUtils.waitForCondition(
      () => !ctx.isRevisionValid() || predicate(),
      timeoutMs,
      25,
      ctx.isRevisionValid
    ).then(ok => Boolean(ok && ctx.isRevisionValid() && predicate()));

    try {
      for (const number of targets) {
        ctx.checkContext();
        if (currentQuestionNumber() !== number) {
          const button = findSidebarButtonForQuestion(number);
          if (!button) throw new Error(`Câu ${number}: API thiếu phương án và không tìm thấy nút mở câu trên giao diện.`);
          button.click();
        }
        ctx.sendProgress(`Đang đọc đề và A/B/C/D từ giao diện: câu ${number}/${targets.length}...`);
        const ready = await waitRead(() => {
          if (ctx.isCancelled() || !ctx.isRevisionValid()) return true;
          const current = extractVisibleQuestions().find(question => question.number === number);
          return completeDomQuestion(current);
        }, 5000);
        ctx.checkContext();
        if (ready) {
          const settled = extractVisibleQuestions().find(question => question.number === number);
          const api = settled?.sourceId ? ctx.apiQuestions.find(item => item.sourceId === settled.sourceId) : null;
          if (settled?.answerType === 'MCQ' && api?.expectedChoiceCount == null) {
            await domUtils.sleep(40);
          }
        }
        ctx.checkContext();
        const current = extractVisibleQuestions().find(question => question.number === number);
        if (!ready || !completeDomQuestion(current)) {
          collected.push({
            ...current,
            number,
            sourceId: current?.sourceId || null,
            answerType: current?.answerType || 'MCQ',
            prompt: current?.prompt || '',
            expectedChoiceCount: ctx.apiQuestions.find(q => q.sourceId && q.sourceId === current?.sourceId)?.expectedChoiceCount,
            choices: current?.choices || [],
            readError: `Câu ${number}: chưa đọc đủ phương án.`
          });
          continue;
        }
        collected.push(current);
      }
      ctx.checkContext();
      if (collected.length < expected) {
        throw new Error('Chưa đọc đủ số câu của đề. Hãy chờ phiếu trả lời tải xong rồi thử lại.');
      }
    } finally {
      if (ctx.isRevisionValid() && originalNumber && currentQuestionNumber() !== originalNumber) {
        findSidebarButtonForQuestion(originalNumber)?.click();
        const restored = await waitRead(() => currentQuestionNumber() === originalNumber
          && completeDomQuestion(extractVisibleQuestions().find(q => q.number === originalNumber)), 3000);
        if (!restored && !ctx.isCancelled() && ctx.isRevisionValid()) {
          throw Object.assign(new Error(`Câu ${originalNumber}: chưa render đầy đủ khi trở về câu ban đầu.`), { code: 'NOT_RENDERED' });
        }
      }
    }
    return collected;
  }

  async function clickSelectionForQuestion(qNum, answerEntry, ctx) {
    const ans = answerEntry.answer;
    if (!ans) return { ok: false, changed: false };
    const currentRoot = getCurrentQuestionRoot();

    if (String(answerEntry.type || '').toUpperCase() === 'SHORT' || mathplay.shortAnswerInput(currentRoot)) {
      const wasEmpty = !domUtils.cleanText(mathplay.shortAnswerInput(currentRoot)?.value);
      const res = await mathplay.fillShortAnswer(currentRoot, ans, {
        ...ctx,
        findCompletionButton: entry => findCompletionButton(entry, ctx.validation),
        getRecordedState: () => questionRecordedState(currentQuestionNumber())
      });
      return { ok: res.ok, changed: wasEmpty && res.changed };
    }

    if (typeof ans === 'string' && /^[A-D]$/i.test(ans.trim())) {
      const optionElements = mcqOptionElements(currentRoot);
      if (optionElements.length > 0) {
        ctx.assertCurrent();
        const verified = verifiedLiveMcqChoice(currentMcqChoices(currentRoot), answerEntry, ctx.validation);
        if (!verified) throw new Error(`Câu ${qNum}: nguồn/lựa chọn không còn khớp bản đã xác minh.`);
        return mathplay.activateMcqOption(verified.element, { ...ctx, findAnswerButton, skipFirstAssert: true });
      }
    }

    if (typeof ans === 'object' && ans !== null) {
      const planned = trueFalseAnswerPlan(currentRoot, answerEntry, qNum);
      const missing = planned.filter(radio => !radio.checked);
      for (const radio of missing) {
        ctx.assertCurrent();
        radio.click();
        if (!radio.checked && radio.id) {
          const row = radio.closest('.child-content, tr, .true-false');
          const safeId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(radio.id) : radio.id.replace(/"/g, '\\"');
          row?.querySelector(`label[for="${safeId}"]`)?.click();
        }
      }
      return { ok: true, changed: missing.length > 0 };
    }

    return { ok: false, changed: false };
  }

  function questionAppearsUnanswered(rootEl) {
    if (!rootEl) return false;
    const shortInput = mathplay.shortAnswerInput(rootEl);
    if (shortInput && domUtils.cleanText(shortInput.value)) return false;
    if (mcqOptionElements(rootEl).some(option => mathplay.isMcqOptionSelected(option))) return false;
    if (rootEl.querySelector('input[type="radio"]:checked, input[type="checkbox"]:checked')) return false;
    const textarea = rootEl.querySelector('textarea');
    if (textarea && domUtils.cleanText(textarea.value)) return false;
    return true;
  }

  async function confirmBlankQuestion(i, total, ctx) {
    const rootEl = getCurrentQuestionRoot();
    if (!questionAppearsUnanswered(rootEl)) {
      throw Object.assign(new Error(`Câu ${i}: câu đã có đáp án được lưu trên trang nhưng không xác minh được cách xóa bằng giao diện; không thể bỏ trống câu này.`), { code: 'BLANK_NOT_EMPTY', phase: 'fill' });
    }
    if (i >= total) {
      ctx.debugLogger.log(`câu ${i}: bỏ trống (câu cuối, chưa có đáp án)`);
      return { ok: true, blank: true };
    }
    const identityBefore = currentQuestionIdentity();
    const skipButton = findSkipButton();
    if (skipButton) skipButton.click();
    else findSidebarButtonForQuestion(i + 1)?.click();
    const moved = await domUtils.waitForCondition(() => {
      const identity = currentQuestionIdentity();
      return !!identity && identity !== identityBefore && currentQuestionMatches(i + 1);
    }, 12000, 25, ctx.isActive);
    if (!moved) {
      if (!ctx.isActive()) return { stopped: true };
      throw new Error(`Câu ${i}: đã xác nhận trống nhưng không chuyển được sang câu ${i + 1} sau khi bỏ qua.`);
    }
    ctx.debugLogger.log(`câu ${i}: bỏ trống và chuyển sang câu ${i + 1}`);
    return { ok: true, blank: true };
  }

  async function fillAndConfirmQuestion(i, total, answerEntry, ctx) {
    const guardCtx = {
      isActive: ctx.isActive,
      assertCurrent: () => ctx.assertLiveQuestion(i),
      validation: ctx.validation
    };

    if (!currentQuestionMatches(i)) {
      const navBtn = findSidebarButtonForQuestion(i);
      if (!navBtn) throw new Error(`Không tìm thấy nút chuyển đến câu ${i}.`);
      const identityBeforeNavigation = currentQuestionIdentity();
      navBtn.click();
      const opened = await domUtils.waitForCondition(() => {
        const currentIdentity = currentQuestionIdentity();
        return !!currentIdentity && currentIdentity !== identityBeforeNavigation && currentQuestionMatches(i);
      }, 12000, 25, ctx.isActive);
      if (!opened) {
        if (!ctx.isActive()) return { stopped: true };
        throw new Error(`Đã bấm câu ${i} nhưng giao diện không chuyển đến câu này.`);
      }
    }

    const questionReady = await waitForQuestionReady(i, ctx.isActive);
    if (!questionReady) {
      if (!ctx.isActive()) return { stopped: true };
      const pending = [...getCurrentQuestionRoot().querySelectorAll('.question-option-content, .option-text .fadein')]
        .map(element => matcher.canonicalize(extract.metadata(element))).find(result => result.status === 'incomplete');
      throw new Error(`Câu ${i} đã mở nhưng các lựa chọn chưa render xong.${pending ? ` ${pending.reason}.` : ''}`);
    }

    if (!ctx.isActive()) return { stopped: true };

    ctx.debugLogger.log(`câu ${i}: mở › id=${currentQuestionSourceId() || 'không'} loại=${answerEntry.type || 'MCQ'}`);

    if (answerEntry.blank) {
      return await confirmBlankQuestion(i, total, ctx);
    }

    const currentRoot = getCurrentQuestionRoot();
    const hasCountdown = !!currentRoot.querySelector('.submit-bar app-count-down');
    const selection = await clickSelectionForQuestion(i, answerEntry, {
      ...guardCtx,
      completionTimeoutMs: hasCountdown ? 7000 : undefined
    });
    if (!selection.ok) {
      ctx.debugLogger.log(`câu ${i}: clickOptionForCurrentQuestion=false › ${selectionDebugSummary(currentRoot, answerEntry)}`);
      if (answerEntry.type === 'SHORT' && mathplay.shortAnswerMatches(getCurrentQuestionRoot(), answerEntry)) {
        throw new Error(`Câu ${i}: ô nhập có ${domUtils.cleanText(answerEntry.answer)} nhưng trang chưa ghi nhận đáp án. Chưa có nút Trả lời hoặc xác nhận đã làm; bot không bấm Bỏ qua cho đáp án chưa lưu.`);
      }
      throw new Error(`Không chọn được đáp án cho câu ${i} (${selectionDebugSummary(currentRoot, answerEntry)}).`);
    }
    ctx.debugLogger.log(selection.changed
      ? `câu ${i}: đã chọn`
      : `câu ${i}: đáp án đã chọn sẵn`);

    const quietMs = selection.changed ? 160 : (questionRecordedState(i) === true ? 60 : 120);
    const answerButton = await domUtils.waitForConditionQuiet(
      () => findCompletionButton(answerEntry, ctx.validation),
      {
        quietMs,
        intervalMs: 25,
        timeoutMs: hasCountdown || getCurrentQuestionRoot().querySelector('.submit-bar app-count-down') ? 7000 : 4000,
        guard: ctx.isActive,
        immediateIf: button => /^trả lời$/i.test(domUtils.cleanText(button.innerText)) && !isSubmitControlDisabled(button)
      }
    );
    if (!answerButton) {
      if (!ctx.isActive()) return { stopped: true };
      throw new Error(`Đã chọn đáp án câu ${i} nhưng nút "Trả lời" hoặc "Bỏ qua" với đáp án khớp chưa sẵn sàng.`);
    }

    ctx.assertLiveQuestion(i);
    const skippedRecordedAnswer = /^bỏ qua$/i.test(domUtils.cleanText(answerButton.innerText));
    const completionLabel = skippedRecordedAnswer ? 'Bỏ qua' : 'Trả lời';
    const identityBeforeSubmit = currentQuestionIdentity();
    answerButton.click();

    let confirmed = false;
    if (ctx.confirmSubmit) {
      confirmed = await ctx.confirmSubmit(i, total, identityBeforeSubmit);
    } else {
      confirmed = i < total
        ? await domUtils.waitForCondition(() => {
            const currentIdentity = currentQuestionIdentity();
            return !!currentIdentity && currentIdentity !== identityBeforeSubmit && currentQuestionMatches(i + 1)
              && (answerEntry.type !== 'SHORT' || questionRecordedState(i) !== false);
          }, 12000, 25, ctx.isActive)
        : await domUtils.waitForCondition(() => (answerEntry.type !== 'SHORT' || questionRecordedState(i) !== false)
            && (isFinalAnswerRecorded() || (skippedRecordedAnswer
              && currentQuestionIdentity() === identityBeforeSubmit && !findAnswerButton(true)
              && recordedAnswerMatches(getCurrentQuestionRoot(), answerEntry, ctx.validation))), 12000, 25, ctx.isActive);
    }

    if (!confirmed) {
      ctx.debugLogger.log(`câu ${i}: bấm ${completionLabel} nhưng chưa xác nhận › hiện tại=${currentQuestionNumber()} id=${currentQuestionSourceId() || 'không'} phiếu=${String(questionRecordedState(i))} › ${selectionDebugSummary(getCurrentQuestionRoot(), answerEntry)}`);
      if (!ctx.isActive()) return { stopped: true };
      const actual = currentQuestionNumber();
      if (!ctx.isPractice && answerEntry.type === 'SHORT' && questionRecordedState(i) === false) {
        throw new Error(`Câu ${i}: đã bấm ${completionLabel} nhưng phiếu trả lời chưa xác nhận lưu đáp án. Bot đã dừng; không coi câu này là hoàn thành.`);
      }
      throw new Error(ctx.isPractice
        ? `Đã bấm ${completionLabel} câu luyện tập nhưng trang chưa tải câu tiếp theo.`
        : i < total
          ? `Đã bấm ${completionLabel} câu ${i} nhưng trang vẫn ở câu ${actual || 'không xác định'}, chưa sang câu ${i + 1}.`
          : `Đã bấm ${completionLabel} câu cuối nhưng trang chưa xác nhận lưu đáp án.`);
    }

    ctx.debugLogger.log(`câu ${i}: hoàn thành › hiện tại=${currentQuestionNumber()}`);
    return { ok: true };
  }

  return {
    name: 'step-school',
    matches,
    questionNavigationOptions,
    sidebarQuestionNumbers,
    findSidebarButtonForQuestion,
    hasAnswerSheet,
    questionRecordedState,
    getCurrentQuestionRoot,
    questionSourceId,
    currentQuestionNumber,
    currentQuestionSourceId,
    currentQuestionIdentity,
    currentQuestionMatches,
    extractVisibleQuestions,
    mcqOptionElements,
    mcqOptionLabel,
    optionAnswerText,
    currentMcqChoices,
    verifiedLiveMcqChoice,
    choiceMatchesLive,
    getTrueFalseRows,
    trueFalseAnswerPlan,
    recordedAnswerMatches,
    questionAppearsUnanswered,
    confirmBlankQuestion,
    findAnswerButton,
    findSkipButton,
    findCompletionButton,
    isFinalAnswerRecorded,
    selectionDebugSummary,
    collectAllQuestions,
    fillAndConfirmQuestion
  };
});
