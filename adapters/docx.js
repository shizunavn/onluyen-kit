(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.adapters = root.OnluyenKit.adapters || {};
    root.OnluyenKit.adapters.docx = mod;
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
  const stepSchool = typeof require === 'function'
    ? require('./step-school')
    : root.OnluyenKit?.adapters?.stepSchool;
  const mathplay = typeof require === 'function'
    ? require('./mathplay')
    : root.OnluyenKit?.adapters?.mathplay;

  const DOCX_QUESTION_SELECTOR = '.sections > .question[id], .sections > .scroll-rest > .question[id]';
  const DOCX_SHORT_COMPONENT_SELECTOR = 'app-docx-question-short-answer';
  const DOCX_COMPONENT_SELECTOR = `app-docx-question-multiple-choice, app-docx-question-true-false-test, app-docx-question-free-text, ${DOCX_SHORT_COMPONENT_SELECTOR}`;

  function shortAnswerInputs(rootEl) {
    return [...rootEl.querySelectorAll(`${DOCX_SHORT_COMPONENT_SELECTOR} .answer-row input[type="text"]`)];
  }

  function readShortAnswer(rootEl) {
    const inputs = shortAnswerInputs(rootEl);
    return inputs.length === 1 ? domUtils.normalizeShortAnswer(inputs[0].value) : '';
  }

  function allDocxQuestionNodes() {
    return [...document.querySelectorAll(DOCX_QUESTION_SELECTOR)];
  }

  function docxQuestionRoots() {
    return allDocxQuestionNodes()
      .filter(rootEl => rootEl.querySelector(DOCX_COMPONENT_SELECTOR));
  }

  function matches() {
    return /^\/(?:school\/test|tests)\/docx\//.test(location.pathname)
      || !!document.querySelector('app-test-step-docx-2026, app-content-question-2026')
      || docxQuestionRoots().length > 0;
  }

  function extractDocxQuestions() {
    const apiQuestions = typeof window !== 'undefined' && Array.isArray(window.__ONLUYEN_RAW_DATA__?.questions)
      ? extract.parseApiQuestions(window.__ONLUYEN_RAW_DATA__.questions)
      : [];
    return docxQuestionRoots().filter(domUtils.isVisible).map(rootEl => {
      const number = Number(domUtils.cleanText(rootEl.querySelector('.quetion-number, .question-number')?.innerText).match(/Câu\s*:?\s*(\d+)/i)?.[1]);
      const promptElement = rootEl.querySelector('.content-question');
      const materials = [];
      for (let previous = rootEl.previousElementSibling; previous; previous = previous.previousElementSibling) {
        if (previous.matches('.section-content')) materials.unshift(previous.querySelector('.section-text') || previous);
        else if (materials.length && previous.matches('.question')) break;
      }
      const materialPrompt = materials.map(extract.text).filter(Boolean).join('\n');
      const freeText = !!rootEl.querySelector('app-docx-question-free-text');
      const shortAnswer = !!rootEl.querySelector(DOCX_SHORT_COMPONENT_SELECTOR);
      const textEntry = freeText || shortAnswer;
      const tf = !textEntry && !!rootEl.querySelector('app-docx-question-true-false-test');
      const answerType = freeText ? 'ESSAY' : shortAnswer ? 'SHORT' : tf ? 'TF' : 'MCQ';
      const choices = textEntry ? [] : [...rootEl.querySelectorAll('.options > .option')].map((option, index) => ({
        label: tf
          ? domUtils.normalizeSubQuestionKey(option.querySelector('.item-option')?.innerText, index)
          : domUtils.cleanText(option.querySelector('.item-answer')?.innerText),
        text: extract.text(option.querySelector('.option-content')),
        math_content: extract.metadata(option.querySelector('.option-content')),
        idOption: option.dataset.idOption,
        images: domUtils.choiceImages(option)
      }));
      const apiMatch = apiQuestions.find(item => {
        if (rootEl.id && item.stepId) return String(item.stepId) === String(rootEl.id);
        if (rootEl.id && item.sourceId) return String(item.sourceId) === String(rootEl.id);
        return !!number && item.number === number;
      });
      const apiExpectedCount = Number(apiMatch?.expectedChoiceCount) || 0;
      const expectedChoiceCount = textEntry
        ? 0
        : (apiExpectedCount > 0 ? apiExpectedCount : (choices.length >= 2 ? choices.length : 4));
      const prompt = materialPrompt
        ? domUtils.cleanText(`[Đoạn tư liệu: ${materialPrompt}]\n${extract.text(promptElement)}`)
        : extract.text(promptElement);
      const text = domUtils.cleanText([
        prompt,
        ...choices.map(c => `${c.label}${tf ? ')' : '.'} ${c.text}`)
      ].join('\n'));
      let readError;
      if (!matcher.toPromptContent(extract.metadata(promptElement)).ok) {
        readError = 'Nội dung câu DOCX chưa render.';
      } else if (shortAnswer && shortAnswerInputs(rootEl).length !== 1) {
        readError = 'Câu trả lời ngắn DOCX cần đúng một ô nhập đáp án.';
      }
      return {
        number,
        sourceId: rootEl.id,
        answerType,
        ...(apiMatch?.maxScore !== undefined ? { maxScore: apiMatch.maxScore } : {}),
        origin: 'dom',
        ...(readError ? { readError } : {}),
        prompt,
        text,
        choices,
        expectedChoiceCount,
        math_content: {
          version: 1,
          question: materialPrompt
            ? extract.combine('[Đoạn tư liệu:', ...materials, ']', promptElement)
            : extract.metadata(promptElement)
        },
        images: domUtils.uniqueImages([
          ...materials.flatMap(domUtils.choiceImages),
          ...domUtils.choiceImages(promptElement || rootEl),
          ...choices.flatMap(c => c.images)
        ])
      };
    }).filter(q => q.number);
  }

  function docxCollectionIssues(rendered, expected, apiCount, rawCount) {
    const issues = [];
    const sidebar = stepSchool.sidebarQuestionNumbers();
    const counts = `Đã đọc ${rendered.length}/${expected} câu DOCX; API: ${apiCount} câu trong ${rawCount} mục; phiếu trả lời: ${sidebar.length} câu.`;
    if (rendered.length < expected) {
      issues.push({ number: null, id: null, status: 'incomplete', code: 'SCRAPE_INCOMPLETE', reason: counts, source: [] });
    }
    for (const number of sidebar) {
      if (!rendered.some(q => q.number === number)) {
        issues.push({ number, id: null, status: 'incomplete', code: 'NOT_RENDERED', reason: 'Chưa đọc được nội dung câu DOCX trên giao diện.', source: [] });
      }
    }
    for (const rootEl of allDocxQuestionNodes()) {
      if (!rootEl.querySelector(DOCX_COMPONENT_SELECTOR)) {
        issues.push({
          number: Number(domUtils.cleanText(rootEl.querySelector('.quetion-number, .question-number')?.innerText).match(/Câu\s*:?\s*(\d+)/i)?.[1]) || null,
          id: rootEl.id,
          status: 'unsupported',
          code: 'UNSUPPORTED_COMPONENT',
          reason: 'Chưa hỗ trợ bộ dựng câu DOCX này.',
          source: []
        });
      }
    }
    for (const q of rendered.filter(q => !ctxHasCompleteChoices(q))) {
      if (q.readError || !matcher.toPromptContent(q.math_content?.question || q.prompt).ok) {
        issues.push({
          number: q.number,
          id: q.sourceId,
          status: 'incomplete',
          code: 'NOT_RENDERED',
          reason: q.readError || 'Thiếu nguồn nội dung câu DOCX.',
          source: q.math_content?.question?.segments || []
        });
      }
      if (q.choices.length < q.expectedChoiceCount) {
        issues.push({
          number: q.number,
          id: q.sourceId,
          status: 'incomplete',
          code: 'SCRAPE_INCOMPLETE',
          reason: `Mới đọc ${q.choices.length}/${q.expectedChoiceCount} lựa chọn/ý DOCX.`,
          source: []
        });
      }
      for (const c of q.choices) {
        const result = matcher.toPromptContent(c.math_content || c.text);
        if (!result.ok && !c.images?.length) {
          issues.push({
            number: q.number,
            id: q.sourceId,
            label: c.label,
            status: 'incomplete',
            code: 'NOT_RENDERED',
            reason: result.diagnostics[0]?.reason || 'Lựa chọn DOCX chưa có nguồn.',
            source: c.math_content?.segments || []
          });
        }
      }
    }
    return issues.length ? issues : [{ number: null, id: null, status: 'incomplete', code: 'SCRAPE_INCOMPLETE', reason: counts, source: [] }];
  }

  function ctxHasCompleteChoices(question) {
    if (question.readError) return false;
    if (!matcher.toPromptContent(question.math_content?.question || question.prompt).ok) return false;
    return ['SHORT', 'ESSAY'].includes(question.answerType) || (
      question.choices.length >= Math.max(2, question.expectedChoiceCount || 0)
      && question.choices.every(choice => matcher.toPromptContent(choice.math_content || choice.text).ok || choice.images?.length)
    );
  }

  async function collectAllQuestions(ctx) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (ctx.isCancelled() || !ctx.isRevisionValid()) throw new Error('Đã hủy đọc hoặc chuyển bài DOCX.');
      const rendered = extractDocxQuestions();
      const expected = ctx.expectedExamTotal(rendered);
      if (rendered.length && rendered.length === expected && rendered.every(ctx.hasCompleteChoices)) {
        return rendered;
      }
      await domUtils.sleep(80);
    }
    const rendered = extractDocxQuestions();
    const expected = ctx.expectedExamTotal(rendered);
    const issues = docxCollectionIssues(rendered, expected, ctx.apiQuestionCount(), ctx.rawQuestionCount());
    const report = matcher.matchReport({ ok: false, count: rendered.length, issues });
    ctx.setLastMatchReport(report);
    throw ctx.matchFailure(report);
  }

  function freeTextEditorElements(rootEl) {
    const container = rootEl?.querySelector('app-docx-question-free-text');
    if (!container) return null;
    const editorEl = container.querySelector('app-tinymce-textarea editor, editor');
    const toxEl = container.querySelector('.tox-tinymce');
    const iframe = container.querySelector('iframe.tox-edit-area__iframe, iframe');
    const textarea = container.querySelector('editor > textarea, textarea');
    const body = iframe?.contentDocument?.body || null;
    const editorId = body?.dataset?.id
      || (iframe?.id ? iframe.id.replace(/_ifr$/, '') : null)
      || textarea?.id
      || null;
    return { container, editorEl, toxEl, iframe, textarea, body, editorId };
  }

  function isFreeTextDisabled(editor) {
    if (!editor) return true;
    return editor.editorEl?.getAttribute('aria-disabled') === 'true'
      || editor.toxEl?.getAttribute('aria-disabled') === 'true'
      || editor.body?.getAttribute('contenteditable') === 'false'
      || !!editor.textarea?.disabled
      || !!editor.textarea?.readOnly;
  }

  function normalizeFreeText(value) {
    return String(value ?? '')
      .replace(/\u00a0/g, ' ')
      .normalize('NFC')
      .replace(/\r\n?/g, '\n')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function readFreeTextValue(rootEl) {
    const editor = freeTextEditorElements(rootEl);
    if (!editor) return '';
    const body = editor.iframe?.contentDocument?.body;
    if (body) return normalizeFreeText(body.innerText ?? body.textContent ?? '');
    if (editor.textarea) return normalizeFreeText(domUtils.cleanText(editor.textarea.value));
    return '';
  }

  function textToTinyMceHtml(value) {
    const escapeHtml = raw => String(raw)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return String(value ?? '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(line => `<p>${line ? escapeHtml(line) : '<br>'}</p>`)
      .join('');
  }

  function setTinyMceViaPageBridge(editorId, html, text) {
    if (!editorId || typeof window === 'undefined' || typeof window.postMessage !== 'function') {
      return Promise.resolve({ ok: false, usedTinymce: false });
    }
    const requestId = `ol_tinymce_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    return new Promise(resolve => {
      let settled = false;
      const finish = result => {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMessage);
        clearTimeout(timer);
        resolve(result);
      };
      const onMessage = event => {
        if (event.source !== window || event.data?.type !== 'ONLUYEN_SET_TINYMCE_RESULT') return;
        if (event.data.requestId !== requestId) return;
        finish(event.data);
      };
      const timer = setTimeout(() => finish({ ok: false, usedTinymce: false }), 200);
      window.addEventListener('message', onMessage);
      window.postMessage({ type: 'ONLUYEN_SET_TINYMCE', requestId, editorId, html, text }, '*');
    });
  }

  function applyFreeTextFallback(editor, html, value) {
    const body = editor.iframe?.contentDocument?.body;
    if (body) {
      const doc = editor.iframe.contentDocument;
      try {
        editor.iframe.contentWindow?.focus?.();
        body.focus?.();
      } catch (_error) {}
      let inserted = false;
      try {
        doc.execCommand('selectAll', false, null);
        inserted = doc.execCommand('insertText', false, value);
      } catch (_error) {}
      if (!inserted || normalizeFreeText(body.innerText ?? body.textContent ?? '') !== normalizeFreeText(value)) {
        body.innerHTML = html;
      }
      try {
        body.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      } catch (_error) {
        body.dispatchEvent(new Event('input', { bubbles: true }));
      }
      body.dispatchEvent(new Event('change', { bubbles: true }));
      body.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ' }));
      body.dispatchEvent(new Event('blur', { bubbles: true }));
    }
    if (editor.textarea) {
      const descriptor = typeof HTMLTextAreaElement !== 'undefined'
        ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
        : null;
      const nextValue = body ? html : value;
      if (descriptor?.set) descriptor.set.call(editor.textarea, nextValue);
      else editor.textarea.value = nextValue;
      editor.textarea.dispatchEvent(new Event('input', { bubbles: true }));
      editor.textarea.dispatchEvent(new Event('change', { bubbles: true }));
      editor.textarea.dispatchEvent(new Event('blur', { bubbles: true }));
    }
  }

  function docxAnswerPlan(question, rootEl, entry, validation) {
    if (entry.type === 'MCQ') {
      const choice = stepSchool.verifiedLiveMcqChoice(stepSchool.currentMcqChoices(rootEl), entry, validation);
      const target = choice?.element.querySelector('.item-answer');
      if (!target) throw new Error(`Câu ${question.number}: không tìm thấy lựa chọn DOCX đã xác minh.`);
      return [{ kind: 'MCQ', target, peers: [...rootEl.querySelectorAll('app-docx-question-multiple-choice .item-answer')] }];
    }
    if (entry.type === 'ESSAY') {
      const editor = freeTextEditorElements(rootEl);
      if (!editor) throw new Error(`Câu ${question.number}: không tìm thấy khung soạn thảo tự luận DOCX.`);
      if (isFreeTextDisabled(editor)) throw new Error(`Câu ${question.number}: khung soạn thảo tự luận DOCX đang bị khóa.`);
      if (!editor.body && !editor.textarea) {
        throw new Error(`Câu ${question.number}: khung soạn thảo TinyMCE chưa sẵn sàng.`);
      }
      return [{ kind: 'ESSAY', target: editor.iframe || editor.textarea, editor, value: String(entry.answer ?? '').trim() }];
    }
    if (entry.type === 'SHORT') {
      const inputs = shortAnswerInputs(rootEl);
      const target = inputs[0];
      if (inputs.length !== 1 || !domUtils.isVisible(target) || target.disabled || target.readOnly) {
        throw new Error(`Câu ${question.number}: ô trả lời ngắn DOCX chưa sẵn sàng.`);
      }
      const value = String(entry.answer ?? '').trim();
      return [{ kind: 'SHORT', target, value, expected: domUtils.normalizeShortAnswer(value) }];
    }
    if (entry.type !== 'TF') throw new Error(`Câu ${question.number}: dạng DOCX chưa hỗ trợ ${entry.type}.`);
    const rows = [...rootEl.querySelectorAll('app-docx-question-true-false-test .options > .option')];
    return Object.entries(entry.answer).map(([key, value]) => {
      const matchesList = rows.filter((row, index) => domUtils.normalizeSubQuestionKey(row.querySelector('.item-option')?.innerText, index) === key);
      const row = matchesList.length === 1 ? matchesList[0] : null;
      const saved = entry.statementContents?.[key];
      const current = row ? { label: key, math_content: extract.metadata(row.querySelector('.option-content')) } : null;
      if (!row || !saved || !stepSchool.choiceMatchesLive({ label: key, math_content: saved }, current, true)) {
        throw new Error(`Câu ${question.number}, ý ${key}: nguồn Đúng/Sai DOCX không còn khớp.`);
      }
      const peers = [...row.querySelectorAll('.answer > .item-answer')];
      const candidates = peers.filter(el => domUtils.truthValue(el.innerText) === domUtils.truthValue(value));
      if (domUtils.truthValue(value) === null || candidates.length !== 1) {
        throw new Error(`Câu ${question.number}, ý ${key}: thiếu nút Đúng/Sai DOCX.`);
      }
      return { kind: 'TF', target: candidates[0], peers };
    });
  }

  async function runDocxBot(ctx) {
    const questions = ctx.validation.questions;
    const strict = !!ctx.strict;
    const stopAt = Number.isFinite(ctx.stopAt) ? ctx.stopAt : null;
    const questionTimeoutMs = Number.isFinite(ctx.questionTimeoutMs) && ctx.questionTimeoutMs > 0 ? ctx.questionTimeoutMs : 30000;
    const prePlans = [];
    const skippedQuestions = [];
    const statusByNumber = new Map(questions.map(q => [q.number, { number: q.number, status: 'NOT_REACHED' }]));
    const setStatus = (number, status, extra = {}) => statusByNumber.set(number, { number, status, ...extra });
    const failedList = () => [...statusByNumber.values()]
      .filter(v => ['FAILED', 'PARTIALLY_FILLED', 'BLANK_FORCED'].includes(v.status))
      .map(v => ({ number: v.number, phase: v.phase || 'fill', code: v.code || v.status, status: v.status, reason: v.reason || '' }));
    const makeResult = stopped => {
      const values = [...statusByNumber.values()];
      const count = s => values.filter(v => v.status === s).length;
      const answered = count('ANSWERED'), blankForced = count('BLANK_FORCED'), blankPlanned = count('BLANK_PLANNED');
      const partiallyFilled = count('PARTIALLY_FILLED'), unknown = count('FAILED'), notReached = count('NOT_REACHED');
      return {
        stopped,
        completed: answered + blankForced + blankPlanned,
        answered, blankForced, blankPlanned,
        blank: blankForced + blankPlanned,
        partiallyFilled, unknown, notReached,
        processed: questions.length - notReached,
        partial: (blankForced + partiallyFilled + unknown + notReached) > 0 || failedList().length > 0,
        total: questions.length,
        skipped: skippedQuestions,
        failed: failedList(),
        statuses: values
      };
    };
    const forcedInfoOf = entry => ({
      forcedBlank: !!(entry.blankReason || entry.forcedBlank || entry.verification?.forcedBlank),
      blankReason: entry.blankReason || null,
      blankCode: entry.blankCode || null
    });

    for (const question of questions) {
      const entry = window.__ONLUYEN_DATABASE_BY_ID__.get(question.sourceId) || window.__ONLUYEN_DATABASE__.get(question.number);
      if (!entry) {
        if (strict) throw new Error(`Câu ${question.number}: thiếu ID/đáp án DOCX duy nhất.`);
        skippedQuestions.push({ number: question.number, reason: 'Thiếu đáp án hợp lệ trong Database' });
        prePlans.push({
          question,
          entry: { blank: true, type: question.answerType },
          forcedBlank: true,
          blankReason: 'Thiếu đáp án khớp trong Database. Đã xác nhận câu còn trống.',
          blankCode: 'MISSING_ANSWER'
        });
        continue;
      }
      if (strict) {
        ctx.assertLiveQuestion(question.number);
        const roots = docxQuestionRoots().filter(rootEl => rootEl.id === question.sourceId);
        if (roots.length !== 1) throw new Error(`Câu ${question.number}: thiếu ID/đáp án DOCX duy nhất.`);
        prePlans.push(entry.blank
          ? { question, entry, ...forcedInfoOf(entry) }
          : { question, entry, controls: docxAnswerPlan(question, roots[0], entry, ctx.validation) });
      } else {
        prePlans.push({ question, entry, ...forcedInfoOf(entry) });
      }
    }

    const isItemActive = el => el.classList.contains('active') || !!el.closest('.option')?.classList.contains('active');
    const selected = control => isItemActive(control.target)
      && control.peers.filter(isItemActive).length === 1;
    const classifyDocx = (question, entry, rootEl, stoppedFlag) => {
      if (!rootEl) return stoppedFlag ? 'NOT_REACHED' : 'FAILED';
      try {
        if (entry && !entry.blank && question.answerType === 'TF') {
          const rows = [...rootEl.querySelectorAll('app-docx-question-true-false-test .options > .option')];
          const activeRows = rows.filter(row => [...row.querySelectorAll('.answer > .item-answer')].some(isItemActive));
          if (rows.length && activeRows.length === rows.length
              && stepSchool.questionRecordedState(question.number) === true) return 'ANSWERED';
          if (activeRows.length > 0 && activeRows.length < rows.length) return 'PARTIALLY_FILLED';
          if (rows.length && activeRows.length === rows.length) return 'FAILED';
        }
        if (entry && !entry.blank && question.answerType === 'ESSAY') {
          const text = readFreeTextValue(rootEl);
          if (text && text === normalizeFreeText(String(entry.answer || ''))
              && stepSchool.questionRecordedState(question.number) === true) return 'ANSWERED';
          if (text) return 'PARTIALLY_FILLED';
        }
        if (entry && !entry.blank && question.answerType === 'SHORT') {
          const text = readShortAnswer(rootEl);
          if (text && text === domUtils.normalizeShortAnswer(entry.answer)
              && stepSchool.questionRecordedState(question.number) === true) return 'ANSWERED';
          if (text) return 'PARTIALLY_FILLED';
        }
        const hasActive = [...rootEl.querySelectorAll('.option')].some(el => el.classList.contains('active'))
          || !!rootEl.querySelector('app-docx-question-multiple-choice .active, app-docx-question-true-false-test .active');
        if (hasActive) return 'FAILED';
      } catch (_error) { /* fall through to the unknown-state default */ }
      return stoppedFlag ? 'NOT_REACHED' : 'FAILED';
    };

    async function processQuestion(plan, qCtx) {
      const { question, entry } = plan;
      qCtx.assertLiveQuestion(question.number);
      const rootEl = docxQuestionRoots().find(el => el.id === question.sourceId);
      if (!rootEl) throw Object.assign(new Error(`Câu ${question.number}: không tìm thấy thẻ câu DOCX trên trang.`), { phase: 'fill' });
      if (entry.blank) {
        const hasActive = [...rootEl.querySelectorAll('.option')].some(el => el.classList.contains('active'))
          || !!rootEl.querySelector('app-docx-question-multiple-choice .active, app-docx-question-true-false-test .active')
          || !!readFreeTextValue(rootEl)
          || shortAnswerInputs(rootEl).some(input => !!domUtils.normalizeShortAnswer(input.value))
          || (question.answerType === 'SHORT' && stepSchool.questionRecordedState(question.number) === true);
        if (hasActive) {
          throw Object.assign(new Error(`Câu ${question.number}: câu DOCX đã có đáp án lưu trên trang nhưng không xác minh được cách xóa; không thể bỏ trống câu này.`), { code: 'BLANK_NOT_EMPTY', phase: 'fill' });
        }
        qCtx.debugLogger.log(`câu ${question.number} DOCX: bỏ trống (chưa có đáp án)`);
        return plan.forcedBlank
          ? { status: 'BLANK_FORCED', phase: 'match', code: plan.blankCode || 'FORCED_BLANK', reason: plan.blankReason || 'Câu lỗi đã xác nhận còn trống.', rootEl }
          : { status: 'BLANK_PLANNED', rootEl };
      }
      const controls = docxAnswerPlan(question, rootEl, entry, qCtx.validation);
      for (const control of controls) {
        if (!qCtx.isActive()) return { stopped: true, rootEl, controls };
        qCtx.assertLiveQuestion(question.number);
        if (control.kind === 'SHORT') {
          if (readShortAnswer(rootEl) !== control.expected || stepSchool.questionRecordedState(question.number) !== true) {
            control.target.scrollIntoView({ block: 'center' });
            control.target.focus();
            mathplay.setShortAnswerValue(control.target, control.value);
          }
          continue;
        }
        if (control.kind === 'ESSAY') {
          const expectedText = normalizeFreeText(control.value);
          const alreadyRecorded = readFreeTextValue(rootEl) === expectedText
            && stepSchool.questionRecordedState(question.number) === true;
          if (!alreadyRecorded) {
            rootEl.scrollIntoView({ block: 'center' });
            const editor = freeTextEditorElements(rootEl);
            if (!editor || isFreeTextDisabled(editor) || (!editor.body && !editor.textarea)) {
              throw new Error(`Câu ${question.number}: khung soạn thảo tự luận DOCX chưa sẵn sàng.`);
            }
            const html = textToTinyMceHtml(control.value);
            const bridge = await setTinyMceViaPageBridge(editor.editorId, html, control.value);
            if (!qCtx.isActive()) return { stopped: true, rootEl, controls };
            if (!bridge?.usedTinymce || readFreeTextValue(rootEl) !== expectedText) {
              applyFreeTextFallback(editor, html, control.value);
            }
            const applied = await domUtils.waitForCondition(
              () => readFreeTextValue(rootEl) === expectedText,
              3000,
              50,
              qCtx.isActive
            );
            if (!qCtx.isActive()) return { stopped: true, rootEl, controls };
            if (!applied) throw new Error(`Câu ${question.number}: trang DOCX chưa ghi nhận nội dung tự luận.`);
          }
          continue;
        }
        if (!control.target.isConnected || control.target.getAttribute('aria-disabled') === 'true') {
          throw new Error(`Câu ${question.number}: nút DOCX chưa sẵn sàng.`);
        }
        if (!selected(control)) {
          control.target.scrollIntoView({ block: 'center' });
          control.target.click();
          const registered = await domUtils.waitForCondition(() => selected(control), 3000, 50, qCtx.isActive);
          if (!qCtx.isActive()) return { stopped: true, rootEl, controls };
          if (!registered) throw new Error(`Câu ${question.number}: trang DOCX chưa ghi nhận lựa chọn.`);
        }
      }
      const saved = await domUtils.waitForCondition(
        () => controls.every(control => {
          if (control.kind === 'SHORT') return readShortAnswer(rootEl) === control.expected;
          if (control.kind === 'ESSAY') return readFreeTextValue(rootEl) === normalizeFreeText(control.value);
          return selected(control);
        })
          && stepSchool.questionRecordedState(question.number) === true,
        4000,
        80,
        qCtx.isActive
      );
      if (!qCtx.isActive()) return { stopped: true, rootEl, controls };
      if (!saved) throw new Error(`Câu ${question.number}: phiếu trả lời DOCX chưa xác nhận đã làm.`);
      return { status: 'ANSWERED', rootEl, controls };
    }

    const raceQuestion = async (factory, questionNumber) => {
      let cancelled = false;
      const qIsActive = () => !cancelled && ctx.isActive() && (!stopAt || Date.now() < stopAt);
      const qCtx = { ...ctx, isActive: qIsActive };
      let timer = null;
      const budget = stopAt ? Math.max(0, Math.min(questionTimeoutMs, stopAt - Date.now())) : questionTimeoutMs;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          cancelled = true;
          reject(Object.assign(new Error(`Câu ${questionNumber}: quá thời gian xử lý.`), { code: 'QUESTION_TIMEOUT', phase: 'fill' }));
        }, budget);
      });
      try {
        return await Promise.race([factory(qCtx), timeoutPromise]);
      } catch (err) {
        cancelled = true;
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };
    const stopReached = () => !!stopAt && Date.now() >= stopAt;

    for (const plan of prePlans) {
      if (!ctx.isActive() || stopReached()) return makeResult(true);
      ctx.sendProgress(plan.question.number, questions.length, `Đang điền câu DOCX ${plan.question.number}/${questions.length}...`);
      try {
        const outcome = await raceQuestion(qCtx => processQuestion(plan, qCtx), plan.question.number);
        if (outcome.stopped) {
          const cls = classifyDocx(plan.question, plan.entry, outcome.rootEl, true);
          if (cls !== 'NOT_REACHED') {
            setStatus(plan.question.number, cls, { phase: 'fill', code: 'STOPPED', reason: 'Dừng giữa chừng khi đang xử lý câu.' });
          }
          return makeResult(true);
        }
        setStatus(plan.question.number, outcome.status,
          outcome.reason ? { phase: outcome.phase, code: outcome.code, reason: outcome.reason } : {});
      } catch (err) {
        ctx.debugLogger.log(`câu ${plan.question.number} DOCX LỖI: ${err.message}`);
        if (strict) throw err;
        if (!ctx.isActive() || stopReached()) {
          const rootEl = docxQuestionRoots().find(el => el.id === plan.question.sourceId);
          const cls = classifyDocx(plan.question, plan.entry, rootEl, true);
          if (cls !== 'NOT_REACHED') {
            setStatus(plan.question.number, cls, { phase: err.phase || 'fill', code: err.code || 'STOPPED', reason: err.message });
          }
          return makeResult(true);
        }
        const fatalCodes = [err?.code, ...(err?.report?.issues || []).map(issue => issue.code)];
        if (fatalCodes.includes('PAGE_CHANGED')) throw err;
        if (!plan.entry.blank) {
          try {
            const blankOutcome = await raceQuestion(qCtx => processQuestion({
              question: plan.question,
              entry: { ...plan.entry, blank: true },
              forcedBlank: true,
              blankReason: err.message,
              blankCode: err.code || 'FILL_FAILED'
            }, qCtx), plan.question.number);
            if (!blankOutcome.stopped) {
              setStatus(plan.question.number, 'BLANK_FORCED', {
                phase: err.phase || 'match',
                code: err.code || 'FILL_FAILED',
                reason: `${err.message} Đã xác nhận câu còn trống.`
              });
              continue;
            }
          } catch (_blankError) { /* fall through to state classification */ }
          if (!ctx.isActive() || stopReached()) return makeResult(true);
        }
        const rootEl = docxQuestionRoots().find(el => el.id === plan.question.sourceId);
        setStatus(plan.question.number, classifyDocx(plan.question, plan.entry, rootEl, false),
          { phase: err.phase || 'fill', code: err.code || 'FILL_FAILED', reason: err.message });
      }
    }

    return makeResult(false);
  }

  return {
    name: 'docx',
    matches,
    allDocxQuestionNodes,
    docxQuestionRoots,
    extractVisibleQuestions: extractDocxQuestions,
    collectAllQuestions,
    docxAnswerPlan,
    runDocxBot
  };
});
