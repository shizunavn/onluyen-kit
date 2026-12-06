/**
 * Safe DOM factory. Every value becomes a text node or a property/attribute;
 * raw HTML is rejected. No document/window access at module top level.
 */

const BOOLEAN_PROPS = new Set(['checked', 'disabled', 'hidden', 'multiple', 'required', 'selected', 'readOnly']);

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null) continue;
      if (key === 'class') {
        el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
        continue;
      }
      if (key === 'text') {
        el.textContent = String(value);
        continue;
      }
      if (key === 'dataset') {
        Object.assign(el.dataset, value);
        continue;
      }
      if (key === 'style') throw new Error('h(): inline style is not allowed (CSP style-src self)');
      if (key === 'html') throw new Error('h(): raw HTML is not allowed, use children');
      if (key.startsWith('on:')) {
        const type = key.slice(3);
        if (typeof value === 'function') el.addEventListener(type, value);
        continue;
      }
      if (key.startsWith('aria-') || key.startsWith('data-')) {
        el.setAttribute(key, value === false ? 'false' : String(value));
        continue;
      }
      if (BOOLEAN_PROPS.has(key)) {
        if (value) el[key] = true;
        continue;
      }
      if (value === false) continue;
      if (key === 'value') {
        el.value = value;
        continue;
      }
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false || child === true) continue;
    if (Array.isArray(child)) {
      appendChildren(el, child);
      continue;
    }
    const isNode = typeof child === 'object' && typeof child.nodeType === 'number';
    el.append(isNode ? child : el.ownerDocument.createTextNode(String(child)));
  }
}

export function focusables(container) {
  if (!container) return [];
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll(selector)).filter(
    (el) => !el.hasAttribute('hidden') && el.getClientRects().length > 0,
  );
}

export function trapFocus(event, panel, onEscape) {
  if (event.key === 'Escape') {
    event.preventDefault();
    onEscape?.();
    return;
  }
  if (event.key !== 'Tab') return;
  const doc = panel.ownerDocument;
  const list = focusables(panel);
  if (list.length === 0) {
    event.preventDefault();
    panel.focus();
    return;
  }
  const first = list[0];
  const last = list[list.length - 1];
  if (event.shiftKey && (doc.activeElement === first || doc.activeElement === panel)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && doc.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

let scrollLocks = 0;

export function lockScroll(doc) {
  scrollLocks += 1;
  doc.documentElement.classList.add('olk-modal-open');
}

export function unlockScroll(doc) {
  scrollLocks = Math.max(0, scrollLocks - 1);
  if (scrollLocks === 0) doc.documentElement.classList.remove('olk-modal-open');
}
