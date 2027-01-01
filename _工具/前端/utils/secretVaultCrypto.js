/**
 * API Key 零知识端到端加密模块（纯浏览器原生 Web Crypto API，零第三方依赖）。
 * - 加密算法：PBKDF2-SHA256（300000 次迭代）派生 256-bit AES-GCM 密钥；
 * - 每次加密生成全新随机 16 字节 salt 与 12 字节 iv；
 * - 信封结构：{ v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iterations: 300000, salt, iv, ciphertext }；
 * - 同步口令仅在内存中短暂停留并在派生完成后立即清零，绝不写入任何持久化存储、请求体或日志。
 */

export const VAULT_VERSION = 1;
export const VAULT_ALG = 'AES-256-GCM';
export const VAULT_KDF = 'PBKDF2-SHA256';
export const VAULT_ITERATIONS = 300000;
export const MIN_PASSPHRASE_LENGTH = 8;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const VAULT_MAX_BYTES = 32 * 1024;
const MIN_ALLOWED_ITERATIONS = 100000;
const MAX_ALLOWED_ITERATIONS = 2000000;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function makeVaultError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * 获取原生 Web Crypto API 实例；在非安全上下文（如非 HTTPS 且非 localhost）抛明确可读错误。
 * @returns {Crypto}
 */
export function getWebCrypto() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
    throw makeVaultError(
      'crypto_unavailable',
      '当前浏览器环境不支持 Web Crypto 加密（请使用 HTTPS 或 localhost 访问）',
    );
  }
  return c;
}

/**
 * 判断当前运行环境是否支持 Web Crypto API。
 * @returns {boolean}
 */
export function isWebCryptoSupported() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  return !!(c && c.subtle && typeof c.getRandomValues === 'function');
}

/**
 * 校验同步口令：至少 8 位且不能为纯空白。
 * @param {string} passphrase 用户输入的同步口令。
 * @returns {string}
 */
export function validateSyncPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH || !passphrase.trim()) {
    throw makeVaultError('invalid_passphrase', `同步口令长度至少为 ${MIN_PASSPHRASE_LENGTH} 位`);
  }
  return passphrase;
}

/**
 * 清洗 API Key 映射：仅保留普通对象中的非空字符串键值，并过滤原型污染键。
 * @param {unknown} raw 原始数据。
 * @returns {Record<string, string>}
 */
export function sanitizeSecretsMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  const out = {};
  Object.keys(raw).forEach(k => {
    if (UNSAFE_KEYS.has(k) || !k) return;
    const v = raw[k];
    if (typeof v === 'string' && v.trim()) {
      out[k] = v.trim();
    }
  });
  return out;
}

function bytesToBase64(bytes) {
  if (typeof btoa === 'function') {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  throw makeVaultError('crypto_unavailable', '当前环境缺少 Base64 编码支持');
}

function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || !b64 || !BASE64_RE.test(b64)) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  try {
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(b64, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  } catch (e) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  throw makeVaultError('crypto_unavailable', '当前环境缺少 Base64 解码支持');
}

function utf8ByteLength(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).byteLength;
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.byteLength(str, 'utf8');
  }
  return str.length;
}

/**
 * 校验密文信封基本结构与算法参数。
 * @param {unknown} raw 待校验信封对象。
 * @returns {{ v: number, alg: string, kdf: string, iterations: number, salt: string, iv: string, ciphertext: string }}
 */
export function validateVaultEnvelope(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  const e = /** @type {Record<string, unknown>} */ (raw);
  if (e.v !== VAULT_VERSION) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  if (e.alg !== undefined && e.alg !== VAULT_ALG) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  if (e.kdf !== undefined && e.kdf !== VAULT_KDF) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  const iterations = e.iterations === undefined ? VAULT_ITERATIONS : e.iterations;
  if (
    typeof iterations !== 'number'
    || !Number.isInteger(iterations)
    || iterations < MIN_ALLOWED_ITERATIONS
    || iterations > MAX_ALLOWED_ITERATIONS
  ) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  if (
    typeof e.salt !== 'string' || !e.salt || !BASE64_RE.test(e.salt)
    || typeof e.iv !== 'string' || !e.iv || !BASE64_RE.test(e.iv)
    || typeof e.ciphertext !== 'string' || !e.ciphertext || !BASE64_RE.test(e.ciphertext)
  ) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }
  return {
    v: VAULT_VERSION,
    alg: VAULT_ALG,
    kdf: VAULT_KDF,
    iterations,
    salt: e.salt,
    iv: e.iv,
    ciphertext: e.ciphertext,
  };
}

async function deriveAesKey(cryptoApi, passphrase, saltBytes, iterations, usage) {
  const encoder = new TextEncoder();
  const passBytes = encoder.encode(passphrase);
  let keyMaterial;
  try {
    keyMaterial = await cryptoApi.subtle.importKey(
      'raw',
      passBytes,
      'PBKDF2',
      false,
      ['deriveKey'],
    );
    return await cryptoApi.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations,
        hash: 'SHA-256',
      },
      keyMaterial,
      {
        name: 'AES-GCM',
        length: 256,
      },
      false,
      [usage],
    );
  } finally {
    // 立即擦除内存中的口令字节缓冲。
    passBytes.fill(0);
  }
}

/**
 * 使用同步口令在浏览器端加密 `xxtquiz::ai-secrets` 对象，产出标准零知识密文信封。
 * @param {Record<string, string>} secrets 各平台 API Key 映射。
 * @param {string} passphrase 用户手动输入的同步口令（至少 8 位）。
 * @returns {Promise<{ v: number, alg: string, kdf: string, iterations: number, salt: string, iv: string, ciphertext: string }>}
 */
export async function encryptSecretsVault(secrets, passphrase) {
  const cryptoApi = getWebCrypto();
  const validPass = validateSyncPassphrase(passphrase);
  const clean = sanitizeSecretsMap(secrets);
  if (!Object.keys(clean).length) {
    throw makeVaultError('empty_secrets', '本机尚未配置任何平台的 API Key');
  }

  const salt = cryptoApi.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = cryptoApi.getRandomValues(new Uint8Array(IV_BYTES));
  const encoder = new TextEncoder();
  const plainBytes = encoder.encode(JSON.stringify(clean));

  try {
    const key = await deriveAesKey(cryptoApi, validPass, salt, VAULT_ITERATIONS, 'encrypt');
    const cipherBuf = await cryptoApi.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      plainBytes,
    );
    const envelope = {
      v: VAULT_VERSION,
      alg: VAULT_ALG,
      kdf: VAULT_KDF,
      iterations: VAULT_ITERATIONS,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
    };
    if (utf8ByteLength(JSON.stringify(envelope)) > VAULT_MAX_BYTES) {
      throw makeVaultError('payload_too_large', '加密后的密文体积超过 32KB 上限');
    }
    return envelope;
  } finally {
    plainBytes.fill(0);
  }
}

/**
 * 使用同步口令在浏览器端解密云端密文信封，返回各平台 API Key 映射。
 * 口令错误或密文损坏时统一抛出「同步口令错误或云端密文已损坏」。
 * @param {object} envelope 云端返回的密文信封。
 * @param {string} passphrase 用户手动输入的同步口令（至少 8 位）。
 * @returns {Promise<Record<string, string>>}
 */
export async function decryptSecretsVault(envelope, passphrase) {
  const cryptoApi = getWebCrypto();
  const validPass = validateSyncPassphrase(passphrase);
  const validEnv = validateVaultEnvelope(envelope);
  const salt = base64ToBytes(validEnv.salt);
  const iv = base64ToBytes(validEnv.iv);
  const cipherBytes = base64ToBytes(validEnv.ciphertext);
  if (salt.byteLength < 8 || iv.byteLength !== IV_BYTES || cipherBytes.byteLength < 16) {
    throw makeVaultError('corrupt_vault', '同步口令错误或云端密文已损坏');
  }

  let plainBytes = null;
  try {
    const key = await deriveAesKey(cryptoApi, validPass, salt, validEnv.iterations, 'decrypt');
    const plainBuf = await cryptoApi.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      cipherBytes,
    );
    plainBytes = new Uint8Array(plainBuf);
    const text = new TextDecoder().decode(plainBytes);
    const parsed = JSON.parse(text);
    return sanitizeSecretsMap(parsed);
  } catch (err) {
    if (err && (err.code === 'invalid_passphrase' || err.code === 'crypto_unavailable')) {
      throw err;
    }
    throw makeVaultError('decrypt_failed', '同步口令错误或云端密文已损坏');
  } finally {
    if (plainBytes) plainBytes.fill(0);
  }
}
