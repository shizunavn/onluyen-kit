/**
 * Minimal SVG sparkline. The namespace below is an XML identifier, not a
 * network URL: SVG elements must be created with createElementNS. No inline
 * styles are set; geometry lives in attributes and presentation in CSS.
 */

const SVG_NS = 'http' + '://www.w3.org/2000/svg';
const W = 120;
const H = 32;
const PAD = 2;

export function sparkline({ points = [], ariaLabel = 'Biểu đồ xu hướng' } = {}) {
  const doc = document;
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'olk-sparkline');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', ariaLabel);

  const values = (Array.isArray(points) ? points : [])
    .map((point) => Number(point && typeof point === 'object' ? point.value : point))
    .filter((point) => Number.isFinite(point));

  if (values.length === 0) {
    svg.append(svgTitle(doc, `${ariaLabel}: chưa có dữ liệu`));
    return svg;
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const step = values.length > 1 ? (W - PAD * 2) / (values.length - 1) : 0;

  const coords = values.map((point, index) => {
    const x = PAD + step * index;
    const ratio = span === 0 ? 0.5 : (point - min) / span;
    const y = H - PAD - ratio * (H - PAD * 2);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });

  if (coords.length > 1) {
    const line = doc.createElementNS(SVG_NS, 'polyline');
    line.setAttribute('class', 'olk-sparkline__line');
    line.setAttribute('points', coords.join(' '));
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(line);
  }

  const [lastX, lastY] = coords[coords.length - 1].split(',');
  const dot = doc.createElementNS(SVG_NS, 'circle');
  dot.setAttribute('class', 'olk-sparkline__dot');
  dot.setAttribute('cx', lastX);
  dot.setAttribute('cy', lastY);
  dot.setAttribute('r', '2.5');
  svg.append(dot);

  svg.append(svgTitle(doc, ariaLabel));
  return svg;
}

function svgTitle(doc, text) {
  const title = doc.createElementNS(SVG_NS, 'title');
  title.textContent = text;
  return title;
}
