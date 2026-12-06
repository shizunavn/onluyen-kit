'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_VAULT_FILE = path.join(ROOT, 'vault', 'accounts.enc.json');
const DEFAULT_KEY_FILE = path.join(ROOT, 'vault', '.master.key');
const DEFAULT_SITE = 'https://app.onluyen.vn/login';
const VAULT_AAD = 'onluyen-kit-vault-v1';
const DPAPI_ENTROPY_TEXT = 'onluyen-kit-vault-v1';
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

const dpapiKeyCache = new Map();

function runDpapiPowerShell(action, inputBuffer) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI chỉ hỗ trợ trên Windows.');
  }
  const method = action === 'protect' ? 'Protect' : 'Unprotect';
  const psScript = [
    "$ProgressPreference = 'SilentlyContinue'",
    'Add-Type -AssemblyName System.Security',
    '$raw = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    `$entropy = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY_TEXT}')`,
    `$out = [Security.Cryptography.ProtectedData]::${method}($raw, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))'
  ].join('; ');
  const encodedCommand = Buffer.from(psScript, 'utf16le').toString('base64');
  const stdout = childProcess.execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand],
    {
      input: Buffer.from(inputBuffer).toString('base64'),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000
    }
  );
  const trimmed = String(stdout || '').trim();
  if (!trimmed) {
    throw new Error(`Windows DPAPI ${method} không trả về dữ liệu.`);
  }
  return Buffer.from(trimmed, 'base64');
}

function dpapiProtect(rawBuffer) {
  return runDpapiPowerShell('protect', rawBuffer);
}

function dpapiUnprotect(protectedBuffer) {
  return runDpapiPowerShell('unprotect', protectedBuffer);
}

function resolveVaultFile(options = {}) {
  const raw = options.vaultFile || process.env.ONLUYEN_VAULT_FILE;
  if (!raw) return DEFAULT_VAULT_FILE;
  return path.isAbsolute(raw) ? raw : path.resolve(ROOT, raw);
}

function resolveKeyFile(options = {}, vaultFile = DEFAULT_VAULT_FILE) {
  const raw = options.keyFile || process.env.ONLUYEN_VAULT_KEY_FILE;
  if (raw) return path.isAbsolute(raw) ? raw : path.resolve(ROOT, raw);
  if (vaultFile === DEFAULT_VAULT_FILE) return DEFAULT_KEY_FILE;
  return path.join(path.dirname(vaultFile), `${path.basename(vaultFile)}.key`);
}

function resolvePassphrase(options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'passphrase') && options.passphrase !== undefined) {
    return options.passphrase ? String(options.passphrase) : '';
  }
  return process.env.ONLUYEN_VAULT_PASSWORD ? String(process.env.ONLUYEN_VAULT_PASSWORD) : '';
}

function resolveProtectionMode(options = {}) {
  if (options.keyProtection) return options.keyProtection;
  if (resolvePassphrase(options)) return 'scrypt';
  return process.platform === 'win32' ? 'dpapi' : 'keyfile';
}

function createKeyInfoForNewVault(options = {}, vaultFile = DEFAULT_VAULT_FILE) {
  const mode = resolveProtectionMode(options);
  if (mode === 'scrypt') {
    const passphrase = resolvePassphrase(options);
    if (!passphrase) {
      throw new Error('Cần mật khẩu chính (passphrase) cho chế độ mã hóa scrypt.');
    }
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT_PARAMS);
    return {
      keyProtection: 'scrypt',
      key,
      kdf: {
        algorithm: 'scrypt',
        salt: salt.toString('base64'),
        ...SCRYPT_PARAMS
      }
    };
  }
  if (mode === 'dpapi') {
    const rawKey = crypto.randomBytes(32);
    const wrappedKey = dpapiProtect(rawKey).toString('base64');
    dpapiKeyCache.set(wrappedKey, rawKey);
    return {
      keyProtection: 'dpapi',
      key: rawKey,
      wrappedKey
    };
  }
  if (mode === 'keyfile') {
    const keyFile = resolveKeyFile(options, vaultFile);
    let rawKey;
    if (fs.existsSync(keyFile)) {
      rawKey = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
    }
    if (!rawKey || rawKey.length !== 32) {
      rawKey = crypto.randomBytes(32);
      fs.mkdirSync(path.dirname(keyFile), { recursive: true });
      fs.writeFileSync(keyFile, `${rawKey.toString('base64')}\n`, { mode: 0o600 });
    }
    return {
      keyProtection: 'keyfile',
      key: rawKey
    };
  }
  throw new Error(`Chế độ bảo vệ khóa không hợp lệ: ${mode}`);
}

function keyInfoFromEnvelope(envelope, options = {}, vaultFile = DEFAULT_VAULT_FILE) {
  const mode = envelope.keyProtection;
  if (mode === 'scrypt') {
    const passphrase = resolvePassphrase(options);
    if (!passphrase) {
      throw new Error('Kho tài khoản dùng mật khẩu chính (ONLUYEN_VAULT_PASSWORD hoặc --passphrase).');
    }
    const kdf = envelope.kdf || {};
    const salt = Buffer.from(String(kdf.salt || ''), 'base64');
    if (salt.length < 8) {
      throw new Error('Không giải mã được kho tài khoản (thiếu salt hợp lệ).');
    }
    const params = {
      N: Number(kdf.N) || SCRYPT_PARAMS.N,
      r: Number(kdf.r) || SCRYPT_PARAMS.r,
      p: Number(kdf.p) || SCRYPT_PARAMS.p
    };
    return {
      keyProtection: 'scrypt',
      key: crypto.scryptSync(passphrase, salt, 32, params),
      kdf
    };
  }
  if (mode === 'dpapi') {
    const wrappedKey = String(envelope.wrappedKey || '');
    if (!wrappedKey) {
      throw new Error('Không giải mã được kho tài khoản (thiếu khóa DPAPI).');
    }
    let rawKey = dpapiKeyCache.get(wrappedKey);
    if (!rawKey) {
      try {
        rawKey = dpapiUnprotect(Buffer.from(wrappedKey, 'base64'));
      } catch (_error) {
        throw new Error('Không giải mã được kho tài khoản (lỗi Windows DPAPI hoặc sai người dùng Windows).');
      }
      if (rawKey.length !== 32) {
        throw new Error('Không giải mã được kho tài khoản (độ dài khóa không hợp lệ).');
      }
      dpapiKeyCache.set(wrappedKey, rawKey);
    }
    return {
      keyProtection: 'dpapi',
      key: rawKey,
      wrappedKey
    };
  }
  if (mode === 'keyfile') {
    const keyFile = resolveKeyFile(options, vaultFile);
    if (!fs.existsSync(keyFile)) {
      throw new Error(`Không tìm thấy file khóa ${keyFile}.`);
    }
    const rawKey = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
    if (rawKey.length !== 32) {
      throw new Error('Không giải mã được kho tài khoản (khóa trong keyfile không hợp lệ).');
    }
    return {
      keyProtection: 'keyfile',
      key: rawKey
    };
  }
  throw new Error(`Chế độ bảo vệ khóa không được hỗ trợ: ${mode}`);
}

function encryptPayload(payload, keyInfo) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyInfo.key, iv);
  cipher.setAAD(Buffer.from(VAULT_AAD, 'utf8'));
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    schemaVersion: 1,
    cipher: 'aes-256-gcm',
    aad: VAULT_AAD,
    keyProtection: keyInfo.keyProtection,
    ...(keyInfo.wrappedKey ? { wrappedKey: keyInfo.wrappedKey } : {}),
    ...(keyInfo.kdf ? { kdf: keyInfo.kdf } : {}),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
    updatedAt: new Date().toISOString()
  };
}

function decryptEnvelope(envelope, options = {}, vaultFile = DEFAULT_VAULT_FILE) {
  if (!envelope || typeof envelope !== 'object' || envelope.schemaVersion !== 1 || envelope.cipher !== 'aes-256-gcm') {
    throw new Error('Định dạng file kho tài khoản không hợp lệ.');
  }
  const keyInfo = keyInfoFromEnvelope(envelope, options, vaultFile);
  const aad = Buffer.from(String(envelope.aad || VAULT_AAD), 'utf8');
  const iv = Buffer.from(String(envelope.iv || ''), 'base64');
  const authTag = Buffer.from(String(envelope.authTag || ''), 'base64');
  const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyInfo.key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const payload = JSON.parse(decrypted.toString('utf8'));
    return { payload, keyInfo };
  } catch (_error) {
    throw new Error('Không giải mã được kho tài khoản (sai mật khẩu hoặc dữ liệu đã bị thay đổi).');
  }
}

function emptyVaultPayload() {
  return {
    schemaVersion: 1,
    accounts: []
  };
}

function readEnvelopeIfExists(vaultFile) {
  if (!fs.existsSync(vaultFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(vaultFile, 'utf8'));
  } catch (error) {
    throw new Error(`Không đọc được file kho tài khoản: ${error.message}`);
  }
}

function vaultExists(options = {}) {
  return fs.existsSync(resolveVaultFile(options));
}

function loadVault(options = {}) {
  const vaultFile = resolveVaultFile(options);
  const envelope = readEnvelopeIfExists(vaultFile);
  if (!envelope) {
    return {
      exists: false,
      vaultFile,
      keyInfo: null,
      data: emptyVaultPayload()
    };
  }
  const { payload, keyInfo } = decryptEnvelope(envelope, options, vaultFile);
  const data = {
    schemaVersion: 1,
    accounts: Array.isArray(payload.accounts) ? payload.accounts : []
  };
  return {
    exists: true,
    vaultFile,
    keyInfo,
    data
  };
}

function saveVault(data, options = {}, existingKeyInfo = null) {
  const vaultFile = resolveVaultFile(options);
  let keyInfo = existingKeyInfo;
  if (!keyInfo) {
    const envelope = readEnvelopeIfExists(vaultFile);
    if (envelope) {
      keyInfo = keyInfoFromEnvelope(envelope, options, vaultFile);
    } else {
      keyInfo = createKeyInfoForNewVault(options, vaultFile);
    }
  }
  const payload = {
    schemaVersion: 1,
    accounts: Array.isArray(data?.accounts) ? data.accounts : []
  };
  const envelope = encryptPayload(payload, keyInfo);
  fs.mkdirSync(path.dirname(vaultFile), { recursive: true });
  const tmpFile = `${vaultFile}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpFile, vaultFile);
  return { vaultFile, keyProtection: keyInfo.keyProtection };
}

function normalizeNote(note) {
  const trimmed = String(note ?? '').trim();
  if (!trimmed || /^no note added$/i.test(trimmed)) return '';
  return trimmed;
}

function normalizeSite(site) {
  const trimmed = String(site ?? '').trim();
  return trimmed || DEFAULT_SITE;
}

function deriveAlias(username, existingAccounts = [], ignoreId = null) {
  const local = String(username || '').split('@')[0].toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'account';
  const taken = new Set(
    existingAccounts
      .filter(acc => acc && acc.id !== ignoreId)
      .map(acc => String(acc.label || acc.id || '').toLowerCase())
      .filter(Boolean)
  );
  if (!taken.has(local)) return local;
  let suffix = 2;
  while (taken.has(`${local}-${suffix}`)) suffix++;
  return `${local}-${suffix}`;
}

function publicAccountView(account) {
  if (!account) return null;
  const { password, ...rest } = account;
  return {
    ...rest,
    hasPassword: !!password,
    passwordMask: password ? '••••••••' : ''
  };
}

function normalizeSelector(value) {
  return String(value || '').trim().toLowerCase();
}

function findAccountIndex(accounts, selector) {
  const target = normalizeSelector(selector);
  if (!target) return -1;
  return accounts.findIndex(acc =>
    normalizeSelector(acc.id) === target
    || normalizeSelector(acc.label) === target
    || normalizeSelector(acc.username) === target
  );
}

function upsertAccounts(entries, options = {}) {
  const list = Array.isArray(entries) ? entries : [entries];
  if (!list.length) {
    throw new Error('Không có tài khoản nào để lưu.');
  }
  const state = loadVault(options);
  const accounts = [...state.data.accounts];
  const results = [];
  const now = new Date().toISOString();

  for (const entry of list) {
    const username = String(entry?.username || '').trim();
    const password = String(entry?.password ?? '');
    if (!username || !password) {
      throw new Error('Mỗi tài khoản phải có đủ username và password.');
    }
    const existingIndex = accounts.findIndex(acc =>
      acc.username.toLowerCase() === username.toLowerCase()
      || (entry.id && acc.id.toLowerCase() === String(entry.id).trim().toLowerCase())
    );
    const existing = existingIndex >= 0 ? accounts[existingIndex] : null;
    const requestedAlias = String(entry.label || entry.alias || '').trim();
    const label = requestedAlias || existing?.label || deriveAlias(username, accounts, existing?.id);
    const record = {
      id: existing?.id || label || crypto.randomUUID(),
      label,
      username,
      password,
      site: normalizeSite(entry.site ?? existing?.site),
      note: entry.note !== undefined ? normalizeNote(entry.note) : (existing?.note || ''),
      enabled: entry.enabled !== undefined ? Boolean(entry.enabled) : (existing ? existing.enabled !== false : true),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      lastLoginAt: existing?.lastLoginAt || null,
      lastLoginOk: existing?.lastLoginOk ?? null,
      lastError: existing?.lastError || null
    };
    if (existingIndex >= 0) {
      accounts[existingIndex] = record;
    } else {
      accounts.push(record);
    }
    results.push({ action: existing ? 'updated' : 'added', account: publicAccountView(record) });
  }

  const saved = saveVault({ ...state.data, accounts }, options, state.keyInfo);
  return {
    vaultFile: saved.vaultFile,
    keyProtection: saved.keyProtection,
    results
  };
}

function upsertAccount(entry, options = {}) {
  const res = upsertAccounts([entry], options);
  return { ...res, result: res.results[0] };
}

function removeAccount(selector, options = {}) {
  const state = loadVault(options);
  if (!state.exists) throw new Error('Chưa có kho tài khoản.');
  const idx = findAccountIndex(state.data.accounts, selector);
  if (idx < 0) throw new Error(`Không tìm thấy tài khoản: ${selector}`);
  const [removed] = state.data.accounts.splice(idx, 1);
  saveVault(state.data, options, state.keyInfo);
  return publicAccountView(removed);
}

function setAccountEnabled(selector, enabled, options = {}) {
  const state = loadVault(options);
  if (!state.exists) throw new Error('Chưa có kho tài khoản.');
  const idx = findAccountIndex(state.data.accounts, selector);
  if (idx < 0) throw new Error(`Không tìm thấy tài khoản: ${selector}`);
  const account = state.data.accounts[idx];
  account.enabled = Boolean(enabled);
  account.updatedAt = new Date().toISOString();
  saveVault(state.data, options, state.keyInfo);
  return publicAccountView(account);
}

function listAccounts(options = {}) {
  const state = loadVault(options);
  return state.data.accounts.map(publicAccountView);
}

function resolveAccounts(selectors = [], options = {}) {
  const state = loadVault(options);
  if (!state.exists || !state.data.accounts.length) {
    throw new Error('Kho tài khoản chưa có tài khoản nào. Hãy thêm bằng: node cli/accounts.js add');
  }
  const accounts = state.data.accounts;
  if (options.all) {
    const enabled = accounts.filter(acc => acc.enabled !== false);
    if (!enabled.length) throw new Error('Không có tài khoản nào đang ở trạng thái bật (enabled).');
    return enabled.map(acc => ({ ...acc }));
  }
  const wanted = (Array.isArray(selectors) ? selectors : [selectors]).map(s => String(s || '').trim()).filter(Boolean);
  if (!wanted.length) {
    const enabled = accounts.filter(acc => acc.enabled !== false);
    if (!enabled.length) throw new Error('Không có tài khoản nào đang ở trạng thái bật (enabled).');
    return enabled.map(acc => ({ ...acc }));
  }
  const selected = [];
  const seenUsernames = new Set();
  for (const selector of wanted) {
    const idx = findAccountIndex(accounts, selector);
    if (idx < 0) throw new Error(`Không tìm thấy tài khoản "${selector}" trong kho.`);
    const acc = accounts[idx];
    if (acc.enabled === false && !options.includeDisabled) {
      throw new Error(`Tài khoản "${acc.label}" (${acc.username}) đang bị tắt.`);
    }
    const key = acc.username.toLowerCase();
    if (!seenUsernames.has(key)) {
      seenUsernames.add(key);
      selected.push({ ...acc });
    }
  }
  return selected;
}

function updateAccountStatus(username, patch = {}, options = {}) {
  if (!username || !vaultExists(options)) return null;
  const state = loadVault(options);
  const idx = findAccountIndex(state.data.accounts, username);
  if (idx < 0) return null;
  const account = state.data.accounts[idx];
  if (Object.prototype.hasOwnProperty.call(patch, 'lastLoginAt')) account.lastLoginAt = patch.lastLoginAt;
  if (Object.prototype.hasOwnProperty.call(patch, 'lastLoginOk')) account.lastLoginOk = patch.lastLoginOk;
  if (Object.prototype.hasOwnProperty.call(patch, 'lastError')) account.lastError = patch.lastError;
  account.updatedAt = new Date().toISOString();
  saveVault(state.data, options, state.keyInfo);
  return publicAccountView(account);
}

function rekeyVault(options = {}) {
  const vaultFile = resolveVaultFile(options);
  const state = loadVault({ ...options, vaultFile });
  if (!state.exists) throw new Error('Chưa có kho tài khoản để đổi khóa.');
  const newOptions = {
    vaultFile,
    keyFile: options.keyFile,
    keyProtection: options.newMode || options.keyProtection,
    passphrase: options.newPassphrase !== undefined ? options.newPassphrase : options.passphrase
  };
  const newKeyInfo = createKeyInfoForNewVault(newOptions, vaultFile);
  return saveVault(state.data, newOptions, newKeyInfo);
}

function parseAccountBlocks(rawText) {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
  const trimmedNonEmpty = lines.map(line => line.trim()).filter(Boolean);
  const isBlockFormat = trimmedNonEmpty.some(line => /^(account name|username|password|site|note):?$/i.test(line));

  if (isBlockFormat) {
    const accounts = [];
    let current = {};
    let pendingField = null;
    const flush = () => {
      if (current.username || current.password) {
        if (!current.username || !current.password) {
          throw new Error(`Bản ghi tài khoản thiếu username hoặc password (${current.username || 'không rõ'}).`);
        }
        accounts.push({
          username: current.username,
          password: current.password,
          site: normalizeSite(current.site),
          note: normalizeNote(current.note),
          ...(current.label ? { label: current.label } : {})
        });
      }
      current = {};
      pendingField = null;
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const inlineMatch = line.match(/^(account name|username|email|site|url|password|note|alias|label)\s*:\s*(.+)$/i);
      if (inlineMatch) {
        const field = inlineMatch[1].toLowerCase();
        const val = inlineMatch[2].trim();
        if ((field === 'account name' || field === 'username' || field === 'email') && current.username && current.password) {
          flush();
        }
        if (field === 'account name' || field === 'username' || field === 'email') current.username = val;
        else if (field === 'site' || field === 'url') current.site = val;
        else if (field === 'password') current.password = val;
        else if (field === 'note') current.note = val;
        else if (field === 'alias' || field === 'label') current.label = val;
        pendingField = null;
        continue;
      }

      const headerMatch = line.match(/^(account name|username|email|site|url|password|note|alias|label):?$/i);
      if (headerMatch) {
        const field = headerMatch[1].toLowerCase();
        if ((field === 'account name' || field === 'username' || field === 'email') && current.username && current.password) {
          flush();
        }
        pendingField = field;
        continue;
      }

      if (pendingField) {
        if (pendingField === 'account name' || pendingField === 'username' || pendingField === 'email') current.username = line;
        else if (pendingField === 'site' || pendingField === 'url') current.site = line;
        else if (pendingField === 'password') current.password = line;
        else if (pendingField === 'note') current.note = line;
        else if (pendingField === 'alias' || pendingField === 'label') current.label = line;
        pendingField = null;
        continue;
      }

      if (current.username && current.password) {
        flush();
      }
    }
    flush();
    return accounts;
  }

  const accounts = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    let username = '';
    let password = '';
    let label = '';
    let note = '';
    if (line.includes('|')) {
      const parts = line.split('|').map(p => p.trim());
      username = parts[0] || '';
      password = parts[1] || '';
      label = parts[2] || '';
      note = parts[3] || '';
    } else {
      const match = line.match(/^(\S+)\s+(.+)$/);
      if (match) {
        username = match[1].trim();
        password = match[2].trim();
      }
    }
    if (!username || !password) {
      throw new Error(`Dòng tài khoản không hợp lệ: ${line}`);
    }
    accounts.push({
      username,
      password,
      site: DEFAULT_SITE,
      note: normalizeNote(note),
      ...(label ? { label } : {})
    });
  }
  return accounts;
}

module.exports = {
  DEFAULT_VAULT_FILE,
  DEFAULT_KEY_FILE,
  DEFAULT_SITE,
  VAULT_AAD,
  resolveVaultFile,
  resolveKeyFile,
  vaultExists,
  loadVault,
  saveVault,
  upsertAccount,
  upsertAccounts,
  removeAccount,
  setAccountEnabled,
  listAccounts,
  resolveAccounts,
  updateAccountStatus,
  rekeyVault,
  parseAccountBlocks,
  publicAccountView,
  deriveAlias,
  dpapiProtect,
  dpapiUnprotect
};
