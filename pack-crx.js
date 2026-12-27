#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const KEY_FILE = path.join(DIST, 'crx-key.pem');

const STATIC_FILES = [
  'manifest.json',
  'popup.html',
  'popup.js',
  'background.js',
  'content.js',
  'inject.js',
  'math-content.js',
  'thi-guard.js',
  'content-exam.js',
  'exam.html',
  'exam.js',
];
const GLOB_DIRS = ['core', 'adapters'];

const DOS_TIME = 0;
const DOS_DATE = 0x21; // 1980-01-01, keeps builds byte-stable
const CRX_VERSION = 3;

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function buildZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const stored = deflated.length >= raw.length;
    const body = stored ? raw : deflated;
    const method = stored ? 0 : 8;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    localChunks.push(local, name, body);
    centralChunks.push(central, name);
    offset += local.length + name.length + body.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, end]);
}

function varint(value) {
  const bytes = [];
  let n = value;
  while (n > 0x7f) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

function pbBytes(fieldNumber, value) {
  return Buffer.concat([varint((fieldNumber << 3) | 2), varint(value.length), value]);
}

function readVarint(buf, pos) {
  let result = 0;
  let shift = 0;
  for (;;) {
    const byte = buf[pos++];
    if (byte === undefined) throw new Error('Truncated varint in CRX header');
    result += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return [result, pos];
    shift += 7;
  }
}

function readField(buf, pos) {
  const [tag, next] = readVarint(buf, pos);
  const fieldNumber = tag >>> 3;
  const wireType = tag & 7;
  if (wireType !== 2) throw new Error(`Unexpected wire type ${wireType}`);
  const [length, start] = readVarint(buf, next);
  return { fieldNumber, value: buf.subarray(start, start + length), end: start + length };
}

function loadKeyPair() {
  if (fs.existsSync(KEY_FILE)) {
    const privateKey = crypto.createPrivateKey(fs.readFileSync(KEY_FILE));
    const publicKeyDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    return { privateKey, publicKeyDer, created: false };
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(KEY_FILE, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return {
    privateKey,
    publicKeyDer: publicKey.export({ type: 'spki', format: 'der' }),
    created: true,
  };
}

function signedPayload(signedHeaderData, zipBuffer) {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(signedHeaderData.length, 0);
  return Buffer.concat([
    Buffer.from('CRX3 SignedData\x00', 'binary'),
    prefix,
    signedHeaderData,
    zipBuffer,
  ]);
}

function crxIdFromPublicKey(publicKeyDer) {
  return crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16);
}

function extensionId(crxId) {
  let id = '';
  for (const byte of crxId) id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 0x0f));
  return id;
}

function buildCrx(zipBuffer, keyPair) {
  const crxId = crxIdFromPublicKey(keyPair.publicKeyDer);
  const signedHeaderData = pbBytes(1, crxId);
  const signature = crypto.sign('sha256', signedPayload(signedHeaderData, zipBuffer), keyPair.privateKey);
  const proof = Buffer.concat([pbBytes(1, keyPair.publicKeyDer), pbBytes(2, signature)]);
  const header = Buffer.concat([pbBytes(2, proof), pbBytes(10000, signedHeaderData)]);

  const prefix = Buffer.alloc(12);
  prefix.write('Cr24', 0, 'binary');
  prefix.writeUInt32LE(CRX_VERSION, 4);
  prefix.writeUInt32LE(header.length, 8);

  return { crx: Buffer.concat([prefix, header, zipBuffer]), crxId };
}

function verifyCrx(crxBuffer) {
  if (crxBuffer.subarray(0, 4).toString('binary') !== 'Cr24') throw new Error('Missing Cr24 magic');
  const headerLength = crxBuffer.readUInt32LE(8);
  const headerEnd = 12 + headerLength;
  if (headerEnd > crxBuffer.length) throw new Error('CRX header length exceeds file size');
  const header = crxBuffer.subarray(12, headerEnd);
  const zipBuffer = crxBuffer.subarray(headerEnd);

  let pos = 0;
  let publicKey = null;
  let signature = null;
  let signedHeaderData = null;
  while (pos < header.length) {
    const field = readField(header, pos);
    if (field.fieldNumber === 2) {
      let inner = 0;
      while (inner < field.value.length) {
        const sub = readField(field.value, inner);
        if (sub.fieldNumber === 1) publicKey = sub.value;
        if (sub.fieldNumber === 2) signature = sub.value;
        inner = sub.end;
      }
    } else if (field.fieldNumber === 10000) {
      signedHeaderData = field.value;
    }
    pos = field.end;
  }
  if (!publicKey || !signature || !signedHeaderData) throw new Error('Incomplete CRX3 header');

  const key = crypto.createPublicKey({ key: publicKey, format: 'der', type: 'spki' });
  const valid = crypto.verify('sha256', signedPayload(signedHeaderData, zipBuffer), key, signature);
  if (!valid) throw new Error('CRX signature does not verify');
  return { valid, crxId: crxIdFromPublicKey(publicKey), zipBuffer };
}

function collectEntries() {
  const names = [];
  for (const file of STATIC_FILES) names.push(file.replace(/\\/g, '/'));
  for (const dir of GLOB_DIRS) {
    for (const file of fs.readdirSync(path.join(ROOT, dir)).sort()) {
      if (file.endsWith('.js')) names.push(`${dir}/${file}`);
    }
  }

  const packages = [];
  const missing = [];
  for (const name of names) {
    const absolute = path.join(ROOT, name);
    if (!fs.existsSync(absolute)) {
      missing.push(name);
      continue;
    }
    packages.push({ name, data: fs.readFileSync(absolute) });
  }
  if (missing.length) throw new Error(`Missing extension files: ${missing.join(', ')}`);

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const referenced = [
    ...(manifest.content_scripts || []).flatMap((cs) => cs.js || []),
    manifest.background && manifest.background.service_worker,
    manifest.action && manifest.action.default_popup,
    ...(manifest.web_accessible_resources || []).flatMap((war) => war.resources || []),
  ].filter(Boolean);
  const packaged = new Set(packages.map((p) => p.name));
  const absent = referenced.filter((ref) => !packaged.has(ref));
  if (absent.length) throw new Error(`manifest.json references unpackageable files: ${absent.join(', ')}`);

  return { packages, manifest };
}

function main() {
  const { packages, manifest } = collectEntries();
  fs.mkdirSync(DIST, { recursive: true });

  const zipBuffer = buildZip(packages);
  const keyPair = loadKeyPair();
  const { crx } = buildCrx(zipBuffer, keyPair);
  const { crxId } = verifyCrx(crx);

  const base = `onluyen-kit-${manifest.version}`;
  const crxPath = path.join(DIST, `${base}.crx`);
  const zipPath = path.join(DIST, `${base}.zip`);
  fs.writeFileSync(crxPath, crx);
  fs.writeFileSync(zipPath, zipBuffer);

  const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
  console.log(`Extension ID: ${extensionId(crxId)}`);
  console.log(`Files: ${packages.length}`);
  console.log(`CRX3: dist/${base}.crx (${kb(crx.length)}, signature verified)`);
  console.log(`ZIP:  dist/${base}.zip (${kb(zipBuffer.length)})`);
  if (keyPair.created) console.log('Signing key created: dist/crx-key.pem (keep it, the extension ID depends on it)');
}

main();
