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

  const DOCX_QUESTION_SELECTOR = '.sections > .question[id], .sections > .scroll-rest > .question[id]';
  const DOCX_COMPONENT_SELECTOR = 'app-docx-question-multiple-choice, app-docx-question-true-false-test, app-docx-question-free-text';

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
      const tf = !freeText && !!rootEl.querySelector('app-docx-question-true-false-test');
      const answerType = freeText ? 'ESSAY' : tf ? 'TF' : 'MCQ';
      const choices = freeText ? [] : [...rootEl.querySelectorAll('.options > .option')].map((option, index) => ({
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
      const expectedChoiceCount = freeText
        ? 0
        : (apiExpectedCount > 0 ? apiExpectedCount : (choices.length >= 2 ? choices.length : 4));
      const prompt = materialPrompt
        ? domUtils.cleanText(`[Đoạn tư liệu: ${materialPrompt}]\n${extract.text(promptElement)}`)
        : extract.text(promptElement);
      const text = domUtils.cleanText([
        prompt,
        ...choices.map(c => `${c.label}${tf ? ')' : '.'} ${c.text}`)
      ].join('\n'));
      return {
        number,
        sourceId: rootEl.id,
        answerType,
        ...(apiMatch?.maxScore !== undefined ? { maxScore: apiMatch.maxScore } : {}),
        origin: 'dom',
        ...(!matcher.toPromptContent(extract.metadata(promptElement)).ok ? { readError: 'Nội dung câu DOCX chưa render.' } : {}),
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
    if (entry.type !== 'TF') throw new Error(`Câu ${question.number}: dạng DOCX chưa hỗ trợ ${entry.type}.`);
    const rows = [...rootEl.querySelectorAll('app-docx-question-true-false-test .options > .option')];
    return Object.entries(entry.answer).map(([key, value]) => {
      const matchesList = rows.filter((row, index) => domUtils.normalizeSubQuestionKey(row.querySelector('.item-option')?.innerText, index) === key);
      const row = matchesList.length === 1 ? matchesList[0] : null;
      const saved = entry.statementContents?.[key];
      if (!row || !saved || matcher.sourceFingerprint(saved) !== matcher.sourceFingerprint(extract.metadata(row.querySelector('.option-content')))) {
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
    const prePlans = [];
    const failedQuestions = [];
    const skippedQuestions = [];

    for (const question of questions) {
      const entry = window.__ONLUYEN_DATABASE_BY_ID__.get(question.sourceId) || window.__ONLUYEN_DATABASE__.get(question.number);
      if (!entry) {
        if (strict) throw new Error(`Câu ${question.number}: thiếu ID/đáp án DOCX duy nhất.`);
        skippedQuestions.push({ number: question.number, reason: 'Thiếu đáp án hợp lệ trong Database' });
        continue;
      }
      if (strict) {
        ctx.assertLiveQuestion(question.number);
        const roots = docxQuestionRoots().filter(rootEl => rootEl.id === question.sourceId);
        if (roots.length !== 1) throw new Error(`Câu ${question.number}: thiếu ID/đáp án DOCX duy nhất.`);
        prePlans.push(entry.blank
          ? { question, entry, controls: [] }
          : { question, entry, controls: docxAnswerPlan(question, roots[0], entry, ctx.validation) });
      } else {
        prePlans.push({ question, entry });
      }
    }

    let completed = 0;
    const isItemActive = el => el.classList.contains('active') || !!el.closest('.option')?.classList.contains('active');
    const selected = control => isItemActive(control.target)
      && control.peers.filter(isItemActive).length === 1;

    for (const plan of prePlans) {
      if (!ctx.isActive()) return { stopped: true, completed, total: questions.length, skipped: skippedQuestions, failed: failedQuestions };
      ctx.sendProgress(plan.question.number, questions.length, `Đang điền câu DOCX ${plan.question.number}/${questions.length}...`);
      try {
        ctx.assertLiveQuestion(plan.question.number);
        const rootEl = docxQuestionRoots().find(el => el.id === plan.question.sourceId);
        if (!rootEl) throw new Error(`Câu ${plan.question.number}: không tìm thấy thẻ câu DOCX trên trang.`);
        if (plan.entry.blank) {
          const hasActive = [...rootEl.querySelectorAll('.option')].some(el => el.classList.contains('active'))
            || !!rootEl.querySelector('app-docx-question-multiple-choice .active, app-docx-question-true-false-test .active')
            || !!readFreeTextValue(rootEl);
          if (hasActive) {
            throw new Error(`Câu ${plan.question.number}: câu DOCX đã có đáp án lưu trên trang nhưng không xác minh được cách xóa; không thể bỏ trống câu này.`);
          }
          ctx.debugLogger.log(`câu ${plan.question.number} DOCX: bỏ trống (chưa có đáp án)`);
          completed++;
          continue;
        }
        const controls = docxAnswerPlan(plan.question, rootEl, plan.entry, ctx.validation);
        for (const control of controls) {
          if (!ctx.isActive()) return { stopped: true, completed, total: questions.length, skipped: skippedQuestions, failed: failedQuestions };
          ctx.assertLiveQuestion(plan.question.number);
          if (control.kind === 'ESSAY') {
            const expectedText = normalizeFreeText(control.value);
            const alreadyRecorded = readFreeTextValue(rootEl) === expectedText
              && stepSchool.questionRecordedState(plan.question.number) === true;
            if (!alreadyRecorded) {
              rootEl.scrollIntoView({ block: 'center' });
              const editor = freeTextEditorElements(rootEl);
              if (!editor || isFreeTextDisabled(editor) || (!editor.body && !editor.textarea)) {
                throw new Error(`Câu ${plan.question.number}: khung soạn thảo tự luận DOCX chưa sẵn sàng.`);
              }
              const html = textToTinyMceHtml(control.value);
              const bridge = await setTinyMceViaPageBridge(editor.editorId, html, control.value);
              if (!ctx.isActive()) return { stopped: true, completed, total: questions.length, skipped: skippedQuestions, failed: failedQuestions };
              if (!bridge?.usedTinymce || readFreeTextValue(rootEl) !== expectedText) {
                applyFreeTextFallback(editor, html, control.value);
              }
              const applied = await domUtils.waitForCondition(
                () => readFreeTextValue(rootEl) === expectedText,
                3000,
                50,
                ctx.isActive
              );
              if (!ctx.isActive()) return { stopped: true, completed, total: questions.length, skipped: skippedQuestions, failed: failedQuestions };
              if (!applied) throw new Error(`Câu ${plan.question.number}: trang DOCX chưa ghi nhận nội dung tự luận.`);
            }
            continue;
          }
          if (!control.target.isConnected || control.target.getAttribute('aria-disabled') === 'true') {
            throw new Error(`Câu ${plan.question.number}: nút DOCX chưa sẵn sàng.`);
          }
          if (!selected(control)) {
            control.target.scrollIntoView({ block: 'center' });
            control.target.click();
            const registered = await domUtils.waitForCondition(() => selected(control), 3000, 50, ctx.isActive);
            if (!ctx.isActive()) return { stopped: true, completed, total: questions.length, skipped: skippedQuestions, failed: failedQuestions };
            if (!registered) throw new Error(`Câu ${plan.question.number}: trang DOCX chưa ghi nhận lựa chọn.`);
          }
        }
        const saved = await domUtils.waitForCondition(
          () => controls.every(control => control.kind === 'ESSAY'
            ? readFreeTextValue(rootEl) === normalizeFreeText(control.value)
            : selected(control))
            && stepSchool.questionRecordedState(plan.question.number) === true,
          4000,
          80,
          ctx.isActive
        );
        if (!ctx.isActive()) return { stopped: true, completed, total: questions.length, skipped: skippedQuestions, failed: failedQuestions };
        if (!saved) throw new Error(`Câu ${plan.question.number}: phiếu trả lời DOCX chưa xác nhận đã làm.`);
        completed++;
      } catch (err) {
        ctx.debugLogger.log(`câu ${plan.question.number} DOCX LỖI: ${err.message}`);
        if (strict) throw err;
        failedQuestions.push({ number: plan.question.number, reason: err.message });
      }
    }

    return {
      stopped: false,
      completed,
      total: questions.length,
      skipped: skippedQuestions,
      failed: failedQuestions
    };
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
