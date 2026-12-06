/**
 * Pure formatting helpers. Safe to import in Node (no document/window access).
 */

export function fmtDate(value) {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

export function fmtTime(value) {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function fmtDateTime(value) {
  const date = toDate(value);
  if (!date) return '—';
  return `${fmtDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fmtDuration(ms) {
  if (ms === null || ms === undefined || ms === '') return '—';
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return '—';
  const total = Math.round(value);
  if (total < 1000) return `${total} ms`;

  const totalSeconds = Math.round(total / 1000);
  if (totalSeconds < 60) return `${totalSeconds} s`;

  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) return `${totalMinutes}p ${pad(seconds)}s`;

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}g ${pad(minutes)}p`;
}

export function fmtNumber(value, decimals = 0) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  const safeDecimals = Math.min(Math.max(Number(decimals) || 0, 0), 6);
  const fixed = number.toFixed(safeDecimals);
  const [integer, fraction] = fixed.split('.');
  const negative = integer.startsWith('-');
  const digits = negative ? integer.slice(1) : integer;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${negative ? '-' : ''}${grouped}${fraction ? `,${fraction}` : ''}`;
}

export function fmtPercent(part, total, decimals = 0) {
  if (part === null || part === undefined || part === '' || total === null || total === undefined || total === '') {
    return '—';
  }
  const numerator = Number(part);
  const denominator = Number(total);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return '—';
  if (denominator <= 0) return `${fmtNumber(0, decimals)}%`;
  return `${fmtNumber((numerator / denominator) * 100, decimals)}%`;
}

export function truncate(text, length = 80) {
  const value = String(text == null ? '' : text);
  const max = Math.max(Number(length) || 0, 1);
  if (value.length <= max) return value;
  if (max === 1) return '…';
  return `${value.slice(0, max - 1)}…`;
}

export function testIdFromUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url == null ? '' : url).trim());
  } catch (_error) {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'app.onluyen.vn') return null;
  const match = parsed.pathname.match(
    /\/(?:tests?|practices)\/(?:(?:practice|step|docx|history|result)\/)?([0-9a-f]{24})(?=$|[/])/i,
  );
  return match ? match[1].toLowerCase() : null;
}

export function bytes(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = number;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const decimals = unit === 0 ? 0 : 1;
  return `${size.toFixed(decimals).replace('.', ',')} ${units[unit]}`;
}

export function accountInitial(alias) {
  const value = String(alias == null ? '' : alias).trim();
  if (!value) return '?';
  return Array.from(value)[0].toUpperCase();
}

const STATUS_LABEL = {
  running: 'Đang chạy',
  done: 'Hoàn tất',
  failed: 'Thất bại',
  stopped: 'Đã dừng',
  queued: 'Đang chờ',
};

export function statusLabel(run) {
  const status = typeof run === 'string' ? run : run?.status;
  if (!status) return 'Chưa chạy';
  return STATUS_LABEL[status] || String(status);
}

function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function pad(number) {
  return String(number).padStart(2, '0');
}
