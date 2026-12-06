'use strict';

const PATTERNS = [
  [/AIza[0-9A-Za-z_\-]{20,}/g, '***'],
  [/AQ\.[A-Za-z0-9_\-]{10,}/g, '***'],
  [/sk-[A-Za-z0-9_\-]{16,}/g, '***'],
  [/\bBearer\s+[A-Za-z0-9._~+\/=\-]+/gi, 'Bearer ***'],
  [/("(?:password|passphrase|pass|secret|token|api[_-]?key)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi, '$1"***"'],
  [/\b(password|passphrase|pass|secret|token|api[_-]?key)\s*=\s*([^\s&,;"'`]+)/gi, '$1=***']
];

function redact(text) {
  try {
    if (text === null || text === undefined) return '';
    let value = typeof text === 'string' ? text : String(text);
    for (const [pattern, replacement] of PATTERNS) {
      value = value.replace(pattern, replacement);
    }
    return value;
  } catch (_error) {
    return '***';
  }
}

module.exports = { redact };
