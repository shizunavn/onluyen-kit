/**
 * Right-side drawer with focus trap, Escape, backdrop close and focus return.
 */
import { h, lockScroll, trapFocus, unlockScroll } from './dom.js';

let drawerSeq = 0;

export function openDrawer({ title = 'Chi tiết', body = null, actions = [] } = {}) {
  const doc = document;
  const titleId = `olk-drawer-title-${++drawerSeq}`;
  const previouslyFocused = doc.activeElement;
  lockScroll(doc);

  const closeButton = h(
    'button',
    {
      type: 'button',
      class: 'olk-btn olk-btn--ghost olk-drawer__close',
      'aria-label': 'Đóng',
      'on:click': () => close(),
    },
    '×',
  );

  const bodyEl = h('div', { class: 'olk-drawer__body' });
  appendContent(bodyEl, doc, body);

  const footer = h(
    'div',
    { class: 'olk-drawer__actions' },
    actions.map((action) =>
      h(
        'button',
        {
          type: 'button',
          class: `olk-btn olk-btn--${action.kind || 'ghost'}`,
          'on:click': async () => {
            if (typeof action.onClick === 'function') await action.onClick(close);
            if (!action.keepOpen) close();
          },
        },
        action.label || 'Đóng',
      ),
    ),
  );

  const panel = h(
    'div',
    {
      class: 'olk-drawer__panel',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
      tabindex: '-1',
    },
    h(
      'div',
      { class: 'olk-drawer__head' },
      h('h2', { class: 'olk-drawer__title', id: titleId, text: title }),
      closeButton,
    ),
    bodyEl,
    actions.length > 0 ? footer : null,
  );

  const overlay = h('div', { class: 'olk-drawer olk-drawer__overlay' }, panel);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  overlay.addEventListener('keydown', (event) => trapFocus(event, panel, close));

  doc.body.append(overlay);
  panel.focus();

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    overlay.remove();
    unlockScroll(doc);
    if (previouslyFocused && previouslyFocused.isConnected && typeof previouslyFocused.focus === 'function') {
      previouslyFocused.focus();
    }
  }

  return { el: overlay, panel, close };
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
