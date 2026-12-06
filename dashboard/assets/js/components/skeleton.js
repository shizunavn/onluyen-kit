/**
 * Loading placeholders and empty states. Purely presentational; callers decide
 * when to swap them for real content.
 */
import { h } from './dom.js';

export function skeletonRows(count = 3) {
  const safeCount = Math.min(Math.max(Number(count) || 0, 1), 12);
  const wrap = h('div', {
    class: 'olk-skeleton-list',
    role: 'status',
    'aria-live': 'polite',
    'aria-busy': 'true',
  });
  wrap.append(h('span', { class: 'olk-sr-only', text: 'Đang tải…' }));
  for (let i = 0; i < safeCount; i += 1) {
    wrap.append(h('div', { class: 'olk-skeleton olk-skeleton--row' }));
  }
  return wrap;
}

export function emptyState({ title = 'Chưa có dữ liệu', hint = '', action = null } = {}) {
  const wrap = h(
    'div',
    { class: 'olk-empty' },
    h('p', { class: 'olk-empty__title', text: title }),
    hint ? h('p', { class: 'olk-empty__hint', text: hint }) : null,
  );

  if (action) {
    const isNode = typeof action === 'object' && typeof action.nodeType === 'number';
    if (isNode) {
      wrap.append(action);
    } else if (typeof action === 'function') {
      wrap.append(
        h(
          'button',
          { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': action },
          'Thử lại',
        ),
      );
    } else if (typeof action === 'object' && action.label) {
      wrap.append(
        h(
          'button',
          {
            type: 'button',
            class: 'olk-btn olk-btn--ghost',
            'on:click': typeof action.onClick === 'function' ? action.onClick : undefined,
          },
          String(action.label),
        ),
      );
    }
  }

  return wrap;
}
