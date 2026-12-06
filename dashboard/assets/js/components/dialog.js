/**
 * Promise-based confirmation dialog. Escape/backdrop/cancel resolve false;
 * confirm resolves true. Optional typed confirmation for destructive actions.
 */
import { h, lockScroll, trapFocus, unlockScroll } from './dom.js';

let dialogSeq = 0;

export function confirmDialog({
  title = 'Xác nhận',
  message = '',
  confirmLabel = 'Đồng ý',
  cancelLabel = 'Hủy',
  danger = false,
  requireText = '',
} = {}) {
  return new Promise((resolve) => {
    const doc = document;
    const id = ++dialogSeq;
    const titleId = `olk-dialog-title-${id}`;
    const messageId = `olk-dialog-message-${id}`;
    const previouslyFocused = doc.activeElement;
    lockScroll(doc);

    let done = false;

    const messageEl = h('div', { class: 'olk-dialog__message', id: messageId });
    appendContent(messageEl, doc, message);

    let input = null;
    let field = null;
    if (requireText) {
      input = h('input', {
        type: 'text',
        class: 'olk-input',
        id: `olk-dialog-input-${id}`,
        autocomplete: 'off',
        spellcheck: 'false',
      });
      field = h(
        'label',
        { class: 'olk-field olk-dialog__field', for: `olk-dialog-input-${id}` },
        h('span', {
          class: 'olk-field__label',
          text: `Nhập “${requireText}” để xác nhận`,
        }),
        input,
      );
    }

    const confirmButton = h(
      'button',
      {
        type: 'button',
        class: `olk-btn olk-btn--${danger ? 'danger' : 'primary'}`,
        'on:click': () => {
          if (input && input.value !== requireText) return;
          finish(true);
        },
      },
      confirmLabel,
    );

    const cancelButton = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--ghost',
        'on:click': () => finish(false),
      },
      cancelLabel,
    );

    const panel = h(
      'div',
      {
        class: 'olk-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        'aria-describedby': message ? messageId : null,
        tabindex: '-1',
      },
      h('h2', { class: 'olk-dialog__title', id: titleId, text: title }),
      messageEl,
      field,
      h('div', { class: 'olk-dialog__actions' }, cancelButton, confirmButton),
    );

    const overlay = h('div', { class: 'olk-dialog__overlay' }, panel);

    if (input) {
      confirmButton.disabled = true;
      input.addEventListener('input', () => {
        confirmButton.disabled = input.value !== requireText;
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && input.value === requireText) {
          event.preventDefault();
          finish(true);
        }
      });
    }

    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) finish(false);
    });
    overlay.addEventListener('keydown', (event) => trapFocus(event, panel, () => finish(false)));

    doc.body.append(overlay);

    if (input) {
      input.focus();
    } else if (danger) {
      cancelButton.focus();
    } else {
      confirmButton.focus();
    }

    function finish(value) {
      if (done) return;
      done = true;
      overlay.remove();
      unlockScroll(doc);
      if (previouslyFocused && previouslyFocused.isConnected && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
      resolve(value);
    }
  });
}

function appendContent(container, doc, content) {
  if (content === null || content === undefined || content === false) return;
  if (Array.isArray(content)) {
    for (const item of content) appendContent(container, doc, item);
    return;
  }
  const isNode = typeof content === 'object' && typeof content.nodeType === 'number';
  container.append(isNode ? content : doc.createTextNode(String(content)));
}
