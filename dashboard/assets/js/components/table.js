/**
 * Table builder. Rows become real <tr> elements; cells carry data-label so the
 * stylesheet can stack them into cards under 768px. No inline styles.
 */
import { h } from './dom.js';

export function createTable({
  columns = [],
  rows = [],
  rowKey = 'id',
  empty = 'Chưa có dữ liệu.',
  caption = '',
  onRowClick = null,
} = {}) {
  const colCount = Math.max(columns.length, 1);
  const head = h(
    'tr',
    null,
    columns.map((col) =>
      h('th', {
        scope: 'col',
        class: col.align ? `olk-align-${col.align}` : null,
        text: col.label == null ? '' : col.label,
      }),
    ),
  );
  const tbody = h('tbody');
  const table = h(
    'table',
    { class: 'olk-table' },
    caption ? h('caption', { class: 'olk-sr-only', text: caption }) : null,
    h('thead', null, head),
    tbody,
  );
  const wrap = h('div', { class: 'olk-table-wrap' }, table);

  function update(nextRows) {
    tbody.replaceChildren();
    const list = Array.isArray(nextRows) ? nextRows : [];
    if (list.length === 0) {
      tbody.append(
        h(
          'tr',
          { class: 'olk-table__empty-row' },
          h('td', { colspan: colCount, class: 'olk-empty olk-empty--cell', text: empty }),
        ),
      );
      return;
    }
    list.forEach((row, index) => {
      const key = typeof rowKey === 'function' ? rowKey(row) : row?.[rowKey];
      const tr = h('tr', {
        class: onRowClick ? 'olk-table__row olk-table__row--clickable' : null,
        tabindex: onRowClick ? '0' : null,
        'data-key': key == null ? String(index) : String(key),
      });
      for (const col of columns) {
        const content = col.render ? col.render(row) : row?.[col.key];
        tr.append(
          h(
            'td',
            {
              class: col.align ? `olk-align-${col.align}` : null,
              'data-label': col.label == null ? '' : String(col.label),
            },
            content == null ? '' : content,
          ),
        );
      }
      if (onRowClick) {
        tr.addEventListener('click', () => onRowClick(row));
        tr.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onRowClick(row);
        });
      }
      tbody.append(tr);
    });
  }

  update(rows);
  return { el: wrap, table, tbody, update };
}
