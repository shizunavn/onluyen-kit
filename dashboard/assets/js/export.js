/**
 * CSV/JSON export. toCsv is pure and Node-testable; the download helpers only
 * touch the DOM when called.
 */

export function toCsv(columns, rows) {
  const cols = normalizeColumns(columns);
  const header = cols.map((col) => escapeField(col.label)).join(',');
  const body = (Array.isArray(rows) ? rows : []).map((row) => {
    return cols
      .map((col, index) => {
        const value = Array.isArray(row) ? row[index] : row?.[col.key];
        return escapeField(value == null ? '' : value);
      })
      .join(',');
  });
  return [header, ...body].join('\r\n');
}

export function downloadCsv(filename, columns, rows) {
  const csv = `\uFEFF${toCsv(columns, rows)}`;
  downloadBlob(filename, new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  return csv;
}

export function downloadJson(filename, value) {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  downloadBlob(filename, new Blob([json], { type: 'application/json;charset=utf-8' }));
  return json;
}

function normalizeColumns(columns) {
  if (!Array.isArray(columns)) return [];
  return columns.map((col) => {
    if (typeof col === 'string') return { key: col, label: col };
    return { key: col?.key ?? '', label: col?.label ?? String(col?.key ?? '') };
  });
}

function escapeField(value) {
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function downloadBlob(filename, blob) {
  const doc = document;
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  doc.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
