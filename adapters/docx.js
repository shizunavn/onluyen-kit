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

  function docxQuestionRoots() {
    return [...document.querySelectorAll('.sections > .question[id]')]
      .filter(rootEl => rootEl.querySelector('app-docx-question-multiple-choice, app-docx-question-true-false-test'));
  }

  function matches() {
    return /^\/school\/test\/docx\//.test(location.pathname) || docxQuestionRoots().length > 0;
  }

  function extractDocxQuestions() {
    return docxQuestionRoots().filter(domUtils.isVisible).map(rootEl => {
      const number = Number(domUtils.cleanText(rootEl.querySelector('.quetion-number, .question-number')?.innerText).match(/Câu\s*:?\s*(\d+)/i)?.[1]);
      const promptElement = rootEl.querySelector('.content-question');
      const materials = [];
      for (let previous = rootEl.previousElementSibling; previous; previous = previous.previousElementSibling) {
        if (previous.matches('.section-content')) materials.unshift(previous.querySelector('.section-text') || previous);
        else if (materials.length && previous.matches('.question')) break;
      }
      const materialPrompt = materials.map(extract.text).filter(Boolean).join('\n');
      const tf = !!rootEl.querySelector('app-docx-question-true-false-test');
      const choices = [...rootEl.querySelectorAll('.options > .option')].map((option, index) => ({
        label: tf
          ? domUtils.normalizeSubQuestionKey(option.querySelector('.item-option')?.innerText, index)
          : domUtils.cleanText(option.querySelector('.item-answer')?.innerText),
        text: extract.text(option.querySelector('.option-content')),
        math_content: extract.metadata(option.querySelector('.option-content')),
        idOption: option.dataset.idOption,
        images: domUtils.choiceImages(option)
      }));
      return {
        number,
        sourceId: rootEl.id,
        answerType: tf ? 'TF' : 'MCQ',
        origin: 'dom',
        ...(!matcher.toPromptContent(extract.metadata(promptElement)).ok ? { readError: 'Nội dung câu DOCX chưa render.' } : {}),
        prompt: materialPrompt
          ? domUtils.cleanText(`[Đoạn tư liệu: ${materialPrompt}]\n${extract.text(promptElement)}`)
          : extract.text(promptElement),
        choices,
        expectedChoiceCount: 4,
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
    for (const rootEl of document.querySelectorAll('.sections > .question[id]')) {
      if (!rootEl.querySelector('app-docx-question-multiple-choice, app-docx-question-true-false-test')) {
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
    return question.answerType === 'SHORT' || (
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

  function docxAnswerPlan(question, rootEl, entry, validation) {
    if (entry.type === 'MCQ') {
      const choice = stepSchool.verifiedLiveMcqChoice(stepSchool.currentMcqChoices(rootEl), entry, validation);
      const target = choice?.element.querySelector('.item-answer');
      if (!target) throw new Error(`Câu ${question.number}: không tìm thấy lựa chọn DOCX đã xác minh.`);
      return [{ target, peers: [...rootEl.querySelectorAll('app-docx-question-multiple-choice .item-answer')] }];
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
      return { target: candidates[0], peers };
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
        prePlans.push({ question, entry, controls: docxAnswerPlan(question, roots[0], entry, ctx.validation) });
      } else {
        prePlans.push({ question, entry });
      }
    }

    let completed = 0;
    const selected = control => control.target.classList.contains('active')
      && control.peers.filter(el => el.classList.contains('active')).length === 1;

    for (const plan of prePlans) {
      if (!ctx.isActive()) return { stopped: true, completed, total: questions.length, skipped: skippedQuestions, failed: failedQuestions };
      ctx.sendProgress(plan.question.number, questions.length, `Đang điền câu DOCX ${plan.question.number}/${questions.length}...`);
      try {
        ctx.assertLiveQuestion(plan.question.number);
        const rootEl = docxQuestionRoots().find(el => el.id === plan.question.sourceId);
        if (!rootEl) throw new Error(`Câu ${plan.question.number}: không tìm thấy thẻ câu DOCX trên trang.`);
        const controls = docxAnswerPlan(plan.question, rootEl, plan.entry, ctx.validation);
        for (const control of controls) {
          if (!ctx.isActive()) return { stopped: true, completed, total: questions.length, skipped: skippedQuestions, failed: failedQuestions };
          ctx.assertLiveQuestion(plan.question.number);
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
          () => controls.every(selected) && stepSchool.questionRecordedState(plan.question.number) === true,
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
    docxQuestionRoots,
    extractVisibleQuestions: extractDocxQuestions,
    collectAllQuestions,
    docxAnswerPlan,
    runDocxBot
  };
});
