/**
 * Toasts mount into #toasts (role=status, aria-live=polite). Auto-dismiss is
 * paused while the pointer or keyboard focus is inside a toast; every toast
 * also has an explicit close button.
 */
import { h } from './dom.js';

const KINDS = new Set(['ok', 'warn', 'danger', 'info']);
const KIND_LABEL = { ok: 'Thành công', warn: 'Cảnh báo', danger: 'Lỗi', info: 'Thông tin' };

export function toast(message, kind = 'info', { timeout = 4200 } = {}) {
  const doc = document;
  const safeKind = KINDS.has(kind) ? kind : 'info';
  let host = doc.getElementById('toasts');
  if (!host) {
    host = h('div', {
      id: 'toasts',
      class: 'olk-toasts',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'false',
    });
    doc.body.append(host);
  }

  const text = h('span', { class: 'olk-toast__text' });
  const isNode = message && typeof message === 'object' && typeof message.nodeType === 'number';
  if (isNode) {
    text.append(message);
  } else {
    text.textContent = String(message == null ? '' : message);
  }

  const item = h(
    'div',
    { class: `olk-toast olk-toast--${safeKind}`, role: 'status' },
    h('span', { class: 'olk-sr-only', text: `${KIND_LABEL[safeKind]}: ` }),
    text,
    h(
      'button',
      {
        type: 'button',
        class: 'olk-toast__close',
        'aria-label': 'Đóng thông báo',
        'on:click': () => dismiss(),
      },
      '×',
    ),
  );

  let dismissed = false;
  let timer = null;

  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    if (timer) clearTimeout(timer);
    item.classList.add('olk-toast--leaving');
    setTimeout(() => item.remove(), 220);
  }

  function pause() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function resume() {
    if (dismissed || !timeout || timeout <= 0) return;
    timer = setTimeout(dismiss, timeout);
  }

  item.addEventListener('mouseenter', pause);
  item.addEventListener('mouseleave', resume);
  item.addEventListener('focusin', pause);
  item.addEventListener('focusout', resume);

  host.append(item);
  resume();

  return { el: item, dismiss };
}
