(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.adapters = root.OnluyenKit.adapters || {};
    root.OnluyenKit.adapters.history = mod;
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

  function historyQuestionNumber(rootEl) {
    const header = domUtils.cleanText(rootEl.querySelector('.question-header')?.innerText || rootEl.innerText);
    return Number(header.match(/Câu\s*:?[ \t]*(\d+)/i)?.[1]) || null;
  }

  function answerFromExplanation(rootEl, rowIndex) {
    const explicit = Array.from(rootEl.querySelectorAll('.hint-content strong, .hint-content b'))
      .map(el => domUtils.cleanText(el.innerText))
      .filter(text => /^(Đúng|Sai)$/i.test(text));
    if (explicit[rowIndex]) return /^đúng$/i.test(explicit[rowIndex]) ? 'Đúng' : 'Sai';

    const lines = domUtils.cleanText(rootEl.querySelector('.hint-content')?.innerText)
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    const values = lines
      .map(line => line.match(/(?:^|[.:]\s*)(Đúng|Sai)(?:\s*[,.:]|$)/i)?.[1])
      .filter(Boolean);
    return values[rowIndex] ? (/^đúng$/i.test(values[rowIndex]) ? 'Đúng' : 'Sai') : null;
  }

  function historyShortAnswerValue(rootEl) {
    const input = rootEl.querySelector([
      '.answer-input input:not([type="radio"]):not([type="checkbox"])',
      'input.can-resize-second',
      'input[type="text"]',
      'input[type="number"]'
    ].join(','));
    const inputValue = String(input?.value || input?.getAttribute('value') || '').trim();
    if (inputValue) return inputValue.replace(/[−–—﹣－]/g, '-');

    const mirror = rootEl.querySelector('.answer-input .ans-span-second, .answer-input .ans-span');
    const mirrorValue = extract.text(mirror);
    if (/^[+\-−–—﹣－]?\d+(?:[,.]\d+)?(?:[eE][+\-]?\d+)?$/.test(mirrorValue)) {
      return mirrorValue.replace(/[−–—﹣－]/g, '-');
    }

    const text = extract.text(rootEl);
    const match = text.match(/(?:Đáp án|Câu trả lời)\s*:\s*([+\-−–—﹣－]?\d+(?:[,.]\d+)?(?:[eE][+\-]?\d+)?)/i);
    return match?.[1]?.replace(/[−–—﹣－]/g, '-') || null;
  }

  function extractHistoryQuestionAnswer(rootEl) {
    const qNumber = historyQuestionNumber(rootEl);
    if (!qNumber) return { error: 'không xác định được số câu' };
    const questionEl = rootEl.querySelector('.question-name')
      || rootEl.querySelector('.question-text')
      || rootEl.querySelector('.content-question')
      || rootEl.querySelector('[class*="question-name"]');
    const questionText = extract.text(questionEl);
    const questionContent = extract.metadata(questionEl);
    const hasQuestionContent = matcher.hasSourceContent(questionContent);

    const tfRows = Array.from(rootEl.querySelectorAll('.question-child .child-content'))
      .filter(row => row.querySelector('input[type="radio"][value="true"], input[type="radio"][value="false"]'));
    if (tfRows.length) {
      const answer = {};
      const choiceTexts = {};
      const statementContents = {};
      for (let index = 0; index < tfRows.length; index++) {
        const row = tfRows[index];
        const keyText = domUtils.cleanText(row.querySelector('.option-char')?.innerText);
        const key = keyText.match(/([a-z])/i)?.[1]?.toLowerCase() || String.fromCharCode(97 + index);
        const source = row.querySelector('.option-text .fadein') || row.querySelector('.option-text');
        const choiceText = extract.text(source).replace(/^[a-z]\s*[).:]\s*/i, '');
        const statementMeta = extract.metadata(source);
        const readable = matcher.toPromptContent(statementMeta);
        if (source && !readable.ok) return { error: `ý ${key}: ${readable.diagnostics[0]?.reason}` };
        if (matcher.hasSourceContent(statementMeta)) statementContents[key] = statementMeta;
        const safeChoiceText = matcher.losslessChoiceText(statementMeta, choiceText);
        if (safeChoiceText) choiceTexts[key] = safeChoiceText;
        const selected = Array.from(row.querySelectorAll('input[type="radio"]')).find(input => input.checked)?.value;
        const check = row.querySelector('.check');
        let value = null;

        if (selected === 'true' || selected === 'false') {
          const selectedIsTrue = selected === 'true';
          const studentWasCorrect = check?.classList.contains('correct');
          const studentWasWrong = check?.classList.contains('wrong') || check?.classList.contains('incorrect');
          if (studentWasCorrect) value = selectedIsTrue ? 'Đúng' : 'Sai';
          if (studentWasWrong) value = selectedIsTrue ? 'Sai' : 'Đúng';
        }
        if (!value) value = answerFromExplanation(rootEl, index);
        if (!value) return { error: `không đọc được đáp án ý ${key}` };
        answer[key] = value;
      }
      const hasStatements = Object.keys(statementContents).length > 0;
      const tfMathContent = (hasQuestionContent || hasStatements)
        ? {
            version: 1,
            ...(hasQuestionContent ? { question: questionContent } : {}),
            ...(hasStatements ? { statements: statementContents } : {})
          }
        : null;
      return {
        answer: {
          cau: qNumber,
          id: stepSchool.questionSourceId(rootEl),
          loai: 'TF',
          dap_an: answer,
          ...(tfMathContent ? { math_content: tfMathContent } : {}),
          ...(questionText ? { noi_dung_cau_hoi: questionText } : {}),
          ...(Object.keys(choiceTexts).length ? { noi_dung_cac_y: choiceTexts } : {})
        }
      };
    }

    const shortAnswer = historyShortAnswerValue(rootEl);
    if (!rootEl.querySelector('.question-option, .select-item') && shortAnswer) {
      return {
        answer: {
          cau: qNumber,
          id: stepSchool.questionSourceId(rootEl),
          loai: 'SHORT',
          dap_an: shortAnswer,
          ...(hasQuestionContent ? { math_content: { version: 1, question: questionContent } } : {}),
          ...(questionText ? { noi_dung_cau_hoi: questionText } : {})
        }
      };
    }

    const correctOption = rootEl.querySelector('.question-option.bg-correct') ||
      Array.from(rootEl.querySelectorAll('.question-option')).find(option =>
        Array.from(option.querySelectorAll('.text-answered')).some(label =>
          domUtils.isVisible(label) && /^(Đáp án đúng|Đáp án học sinh chọn đúng)$/i.test(domUtils.cleanText(label.innerText))
        )
      );
    const label = domUtils.cleanText(correctOption?.querySelector('.question-option-label')?.innerText).toUpperCase();
    if (!/^[A-D]$/.test(label)) return { error: 'không tìm thấy phương án đúng' };
    const answerText = stepSchool.optionAnswerText(correctOption);
    const answerImages = domUtils.choiceImages(correctOption).map(image => image.src);
    if (!answerText && !answerImages.length) return { error: 'không đọc được nội dung phương án đúng' };
    const answerContent = extract.metadata(correctOption.querySelector('.question-option-content') || correctOption);
    const readable = matcher.toPromptContent(answerContent);
    if (!readable.ok && !answerImages.length) return { error: readable.diagnostics[0]?.reason };
    const hasAnswerContent = matcher.hasSourceContent(answerContent);
    const mcqMathContent = (hasQuestionContent || hasAnswerContent)
      ? {
          version: 1,
          ...(hasQuestionContent ? { question: questionContent } : {}),
          ...(hasAnswerContent ? { answer: answerContent } : {})
        }
      : null;
    const safeAnswerText = matcher.losslessChoiceText(answerContent, answerText);
    return {
      answer: {
        cau: qNumber,
        id: stepSchool.questionSourceId(rootEl),
        loai: 'MCQ',
        dap_an: label,
        ...(safeAnswerText ? { noi_dung_dap_an: safeAnswerText } : {}),
        ...(answerImages.length ? { anh_dap_an: answerImages } : {}),
        ...(correctOption.dataset.idOption != null ? { id_dap_an: correctOption.dataset.idOption } : {}),
        ...(mcqMathContent ? { math_content: mcqMathContent } : {}),
        ...(questionText ? { noi_dung_cau_hoi: questionText } : {})
      }
    };
  }

  async function waitForHistoryQuestion(rootEl, timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const formulasReady = [...rootEl.querySelectorAll('.question-option-content, .option-text .fadein')]
        .every(element => matcher.toPromptContent(extract.metadata(element)).ok || domUtils.choiceImages(element).length);
      if (!/Đang tải/i.test(domUtils.cleanText(rootEl.innerText)) &&
          formulasReady && rootEl.querySelector('.question-option.bg-correct, .question-child .child-content, .hint-content, .answer-input input, input.can-resize-second')) {
        return true;
      }
      await domUtils.sleep(100);
    }
    return false;
  }

  async function extractHistoryAnswers() {
    const roots = Array.from(document.querySelectorAll('[id^="ans-student-"]'));
    if (!roots.length) {
      throw new Error('Hãy mở trang Kết quả/History của bài đã chấm rồi thử lại.');
    }

    const originalX = window.scrollX;
    const originalY = window.scrollY;
    const answers = [];
    const failures = [];

    try {
      for (const rootEl of roots) {
        if (/Đang tải/i.test(domUtils.cleanText(rootEl.innerText))) {
          rootEl.scrollIntoView({ block: 'center' });
          await waitForHistoryQuestion(rootEl);
        }
        const result = extractHistoryQuestionAnswer(rootEl);
        if (result.answer) answers.push(result.answer);
        else failures.push(`Câu ${historyQuestionNumber(rootEl) || '?'}: ${result.error}`);
      }
    } finally {
      window.scrollTo(originalX, originalY);
    }

    answers.sort((a, b) => a.cau - b.cau);
    if (failures.length) {
      throw new Error(`Chưa lấy đủ đáp án (${answers.length}/${roots.length}). ${failures.slice(0, 3).join('; ')}`);
    }
    return answers;
  }

  return {
    name: 'history',
    extractHistoryAnswers
  };
});
