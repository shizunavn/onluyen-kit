/**
 * Bullet bar: a number and its target text sit beside the bar, so the visual
 * fill is redundant rather than the only signal.
 */
import { h } from './dom.js';

export function createBulletBar({ label = '', value = 0, max = 0, targetText = '' } = {}) {
  const done = Number.isFinite(Number(value)) ? Number(value) : 0;
  const total = Number.isFinite(Number(max)) ? Number(max) : 0;
  const pct = total > 0 ? Math.min(Math.max((done / total) * 100, 0), 100) : 0;

  const fill = h('div', { class: 'olk-bullet__fill' });
  fill.style.setProperty('--v', `${pct.toFixed(2)}%`);

  const valueLabel = targetText ? `${done} · ${targetText}` : String(done);
  const el = h(
    'div',
    { class: 'olk-bullet' },
    h('span', { class: 'olk-bullet__label', text: label }),
    h('div', { class: 'olk-bullet__track', 'aria-hidden': 'true' }, fill),
    h('span', { class: 'olk-bullet__value', text: valueLabel }),
  );

  return { el, fill };
}
