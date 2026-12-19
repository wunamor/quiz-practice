// 认证相关工具：scrypt 密码哈希、随机会话 token、Cookie 读写、邀请码生成与哈希。
// 全部使用 Node 内置 crypto，不引入需要编译的原生依赖。
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const MAXMEM = 64 * 1024 * 1024;

export const SESSION_COOKIE_NAME = 'qsession';

// 生成 scrypt 密码哈希，格式：scrypt$N$r$p$saltHex$hashHex
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(String(password), salt, KEY_LEN, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAXMEM,
  });
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('hex'), derived.toString('hex')].join('$');
}

// 校验密码：解析存储的哈希并用 timingSafeEqual 比较；格式异常按不匹配处理。
export async function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(parts[4], 'hex');
    const expected = Buffer.from(parts[5], 'hex');
    if (!salt.length || !expected.length) return false;
    const derived = await scryptAsync(String(password), salt, expected.length, {N, r, p, maxmem: MAXMEM});
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch (e) {
    return false;
  }
}

// 会话 token：32 字节随机数，base64url 编码后写入 Cookie。
export function createSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

// 数据库只保存 token 的 SHA-256，数据库泄露也无法直接复用会话。
export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// 解析 Cookie 请求头为键值对象；非法转义原样保留，不抛异常。
export function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const key = part.slice(0, idx).trim();
    if (!key) return;
    let value = part.slice(idx + 1).trim();
    try { value = decodeURIComponent(value); } catch (e) {}
    out[key] = value;
  });
  return out;
}

// 构造覆盖用的过期 Cookie：Max-Age=0 且 Expires 设为过去时间。
export function buildClearCookie(opts = {}) {
  const segs = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT'];
  if (!opts.insecure) segs.push('Secure');
  return segs.join('; ');
}

// 构造登录态 Cookie：HttpOnly + SameSite=Lax，默认带 Secure；本地 http 测试可用 COOKIE_INSECURE=1。
export function buildSessionCookie(token, opts = {}) {
  const segs = [`${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  const maxAge = Math.max(0, Math.floor(Number(opts.maxAgeSec) || 0));
  if (maxAge > 0) segs.push(`Max-Age=${maxAge}`);
  if (!opts.insecure) segs.push('Secure');
  return segs.join('; ');
}

// 邀请码字符表：去掉 0/O/1/I 等容易看错的字符，12 位按 4-4-4 分组展示。
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateInviteCode() {
  const bytes = crypto.randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i++) chars += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

// 邀请码规范化：忽略大小写、空格和连字符，方便用户输入。
export function normalizeInviteCode(input) {
  return String(input == null ? '' : input).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// 邀请码只存哈希；明码仅在生成接口返回一次。
export function hashInviteCode(code) {
  return crypto.createHash('sha256').update(normalizeInviteCode(code)).digest('hex');
}

// 常量时间字符串比较：先各自做 SHA-256，避免长度差异泄露时序信息。
export function safeEqualText(a, b) {
  const ha = crypto.createHash('sha256').update(String(a == null ? '' : a)).digest();
  const hb = crypto.createHash('sha256').update(String(b == null ? '' : b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
