'use strict';

const PREFIX = '__OL_INPUT_V1__ ';

function encode(input) {
  const payload = input && input.skip === true
    ? { skip: true }
    : { text: String(input && input.text != null ? input.text : '') };
  return PREFIX + Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

function decode(line) {
  const raw = String(line == null ? '' : line);
  if (!raw.startsWith(PREFIX)) return null;
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(raw.slice(PREFIX.length).trim(), 'base64').toString('utf8'));
  } catch (_error) {
    throw new Error('Gói dữ liệu gửi vào không hợp lệ.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Gói dữ liệu gửi vào không hợp lệ.');
  }
  if (parsed.skip === true) return { skip: true, text: '' };
  return { skip: false, text: typeof parsed.text === 'string' ? parsed.text : '' };
}

module.exports = { PREFIX, encode, decode };
