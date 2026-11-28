(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.adapters = root.OnluyenKit.adapters || {};
    root.OnluyenKit.adapters.practice = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const domUtils = typeof require === 'function'
    ? require('../core/dom-utils')
    : root.OnluyenKit?.domUtils;
  const stepSchool = typeof require === 'function'
    ? require('./step-school')
    : root.OnluyenKit?.adapters?.stepSchool;

  function matches() {
    return /^\/practices(?:\/|$)/.test(location.pathname)
      || !!document.querySelector('app-practice-step-question-option, app-practice-step-question-true-false');
  }

  function findNextQuestionButton() {
    const rootEl = stepSchool.getCurrentQuestionRoot();
    return [...rootEl.querySelectorAll('.submit-bar button, button')]
      .filter(domUtils.isVisible)
      .find(button => /^(câu hỏi tiếp theo|câu tiếp theo|tiếp tục|next)$/i.test(domUtils.cleanText(button.innerText)) && !button.disabled) || null;
  }

  function isFinalAnswerRecorded() {
    const rootEl = stepSchool.getCurrentQuestionRoot();
    return [...rootEl.querySelectorAll('.submit-bar button, button')]
      .filter(domUtils.isVisible)
      .some(button => /^(kết thúc|hoàn thành|finish)$/i.test(domUtils.cleanText(button.innerText)));
  }

  async function confirmPracticeSubmit(identityBeforeSubmit, isActive) {
    const identityChanged = () => {
      const currentIdentity = stepSchool.currentQuestionIdentity();
      return !!currentIdentity && currentIdentity !== identityBeforeSubmit;
    };
    const practiceResponseReady = await domUtils.waitForCondition(
      () => identityChanged() || !!findNextQuestionButton() || isFinalAnswerRecorded(),
      12000,
      80,
      isActive
    );
    const nextQuestionButton = practiceResponseReady ? findNextQuestionButton() : null;
    if (nextQuestionButton) {
      nextQuestionButton.click();
      return domUtils.waitForCondition(identityChanged, 12000, 80, isActive);
    }
    return practiceResponseReady && (identityChanged() || isFinalAnswerRecorded());
  }

  async function fillAndConfirmQuestion(i, total, answerEntry, ctx) {
    return stepSchool.fillAndConfirmQuestion(i, total, answerEntry, {
      ...ctx,
      isPractice: true,
      confirmSubmit: (_i, _total, identityBeforeSubmit) => confirmPracticeSubmit(identityBeforeSubmit, ctx.isActive)
    });
  }

  return {
    name: 'practice',
    matches,
    extractVisibleQuestions: stepSchool.extractVisibleQuestions,
    collectAllQuestions: stepSchool.collectAllQuestions,
    fillAndConfirmQuestion
  };
});
