/**
 * Accessible progress bar. The visible label always carries the numbers, so the
 * bar is never the only carrier of meaning.
 */
import { h } from './dom.js';

export function createProgress({ value = 0, max = 100, label = 'Tiến độ' } = {}) {
  const fill = h('div', { class: 'olk-progress__fill' });
  const valueText = h('span', { class: 'olk-progress__value' });
  const track = h(
    'div',
    {
      class: 'olk-progress__track',
      role: 'progressbar',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-label': label,
    },
    fill,
  );
  const el = h(
    'div',
    { class: 'olk-progress' },
    h(
      'div',
      { class: 'olk-progress__head' },
      h('span', { class: 'olk-progress__label', text: label }),
      valueText,
    ),
    track,
  );

  function set(nextValue, nextMax) {
    const total = Number(nextMax);
    const done = Number(nextValue);
    const safeMax = Number.isFinite(total) && total > 0 ? total : 0;
    const safeDone = Number.isFinite(done) ? Math.min(Math.max(done, 0), safeMax || done) : 0;
    const pct = safeMax > 0 ? Math.min(Math.max((safeDone / safeMax) * 100, 0), 100) : 0;

    fill.style.setProperty('--v', `${pct.toFixed(2)}%`);
    track.setAttribute('aria-valuenow', String(Math.round(pct)));
    track.setAttribute(
      'aria-valuetext',
      safeMax > 0 ? `${Math.round(safeDone)} trên ${Math.round(safeMax)}` : 'Chưa có dữ liệu',
    );
    valueText.textContent = safeMax > 0 ? `${Math.round(safeDone)} / ${Math.round(safeMax)}` : '—';
  }

  set(value, max);
  return { el, set, track, fill };
}
