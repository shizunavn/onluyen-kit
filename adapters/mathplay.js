(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.adapters = root.OnluyenKit.adapters || {};
    root.OnluyenKit.adapters.mathplay = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const domUtils = typeof require === 'function'
    ? require('../core/dom-utils')
    : root.OnluyenKit?.domUtils;

  const pendingShortInputs = new WeakMap();

  function wasEditedWhileDone(input) {
    return !!input && pendingShortInputs.has(input) && pendingShortInputs.get(input) !== false;
  }

  function mathPlayChoiceId(element) {
    const owner = element?.closest('.select-item') || (element?.querySelector('.select-item[name]') ? element : null);
    if (!owner) return null;
    const value = owner.getAttribute('name') || owner.querySelector(':scope > label')?.htmlFor;
    return value ? String(value) : null;
  }

  function shortAnswerInput(rootEl) {
    if (!rootEl) return null;
    return [...rootEl.querySelectorAll('.answer-input input[type="text"], input.can-resize-second')]
      .find(domUtils.isVisible) || null;
  }

  function shortAnswerMatches(rootEl, answerEntry) {
    const input = shortAnswerInput(rootEl);
    const expected = domUtils.normalizeShortAnswer(answerEntry?.answer ?? '');
    return !!input && !!expected && domUtils.normalizeShortAnswer(input.value) === expected;
  }

  function shortAnswerAccepted(rootEl, entry) {
    return shortAnswerMatches(rootEl, entry);
  }

  function setShortAnswerValue(input, value) {
    const key = value.slice(-1) || '0';
    const pressKey = () => input.dispatchEvent(new KeyboardEvent('keyup', {
      bubbles: true,
      key,
      keyCode: key.charCodeAt(0),
      which: key.charCodeAt(0)
    }));
    input.select();
    let edited = false;
    try {
      edited = document.execCommand('insertText', false, value);
    } catch (_error) {
      /* Fallback to standard value setter + InputEvent below. */
    }
    if (!edited) {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (descriptor?.set) descriptor.set.call(input, value);
      else input.value = value;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    }
    input.dispatchEvent(new Event('change', { bubbles: true }));
    pressKey();
    input.blur();
  }

  async function fillShortAnswer(rootEl, answer, ctx) {
    const input = shortAnswerInput(rootEl);
    if (!input || input.disabled || input.readOnly) return { ok: false, changed: false };
    const value = String(answer ?? '').trim();
    if (!value) return { ok: false, changed: false };
    const entry = { type: 'SHORT', answer: value };
    const canComplete = () => shortAnswerMatches(rootEl, entry)
      && (!ctx?.findCompletionButton || !!ctx.findCompletionButton(entry));
    if (canComplete()) return { ok: true, changed: false };
    input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input.focus();
    pendingShortInputs.set(input, ctx?.getRecordedState ? ctx.getRecordedState() : null);
    setShortAnswerValue(input, value);
    // /tests/step/* shows a 3s <app-count-down> inside .submit-bar before "Trả lời" unlocks.
    const timeoutMs = ctx?.completionTimeoutMs || (rootEl.querySelector('.submit-bar app-count-down') ? 7000 : 2500);
    const ok = await domUtils.waitForCondition(
      canComplete,
      timeoutMs,
      50,
      ctx?.isActive || (() => true)
    );
    return { ok, changed: true };
  }

  function isMcqOptionSelected(option) {
    return option?.classList.contains('selected')
      || option?.classList.contains('highlighed')
      || !!option?.querySelector('.item-answer.active')
      || !!option?.querySelector('.text-answered, input:checked');
  }

  async function activateMcqOption(option, ctx) {
    if (!option) return { ok: false, changed: false };
    const answerButtonBefore = ctx?.findAnswerButton?.() || null;
    const registered = () => isMcqOptionSelected(option)
      || (!answerButtonBefore && !!(ctx?.findAnswerButton?.()));
    if (isMcqOptionSelected(option)) return { ok: true, changed: false };

    option.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const targets = option.matches('.select-item')
      ? [option.querySelector('label'), option.querySelector('input[type="radio"]'), option]
      : [option, option.querySelector('.question-option-content'), option.querySelector('.question-option-label')];

    for (const target of [...new Set(targets.filter(Boolean))]) {
      if (ctx?.assertCurrent) ctx.assertCurrent();
      target.click();
      if (await domUtils.waitForCondition(registered, 900, 50, ctx?.isActive || (() => true))) {
        return { ok: true, changed: true };
      }
    }

    const radio = option.querySelector('input[type="radio"]');
    if (radio) {
      if (ctx?.assertCurrent) ctx.assertCurrent();
      radio.checked = true;
      radio.dispatchEvent(new Event('input', { bubbles: true }));
      radio.dispatchEvent(new Event('change', { bubbles: true }));
      if (await domUtils.waitForCondition(registered, 1200, 50, ctx?.isActive || (() => true))) {
        return { ok: true, changed: true };
      }
    }

    return { ok: false, changed: false };
  }

  return {
    mathPlayChoiceId,
    shortAnswerInput,
    shortAnswerMatches,
    shortAnswerAccepted,
    wasEditedWhileDone,
    setShortAnswerValue,
    fillShortAnswer,
    isMcqOptionSelected,
    activateMcqOption
  };
});
