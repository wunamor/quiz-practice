/**
 * API Key 零知识加密密文库前端 API 封装。
 * 仅收发浏览器端已加密的密文信封，绝不传输同步口令或明文 API Key。
 * 运行时地址复用 resolveAiProxyOrigin(apiBase)：本地走同源 /api/ai-secrets-vault，
 * 线上（apiBase 为 https://api.774822.xyz/api/cloud）自动指向 https://api.774822.xyz/api/ai-secrets-vault。
 */
import { resolveAiProxyOrigin } from '../domain/aiPresets.js';

export const SECRET_VAULT_PATH = '/api/ai-secrets-vault';

/**
 * 解析当前环境下的密文库接口完整 URL。
 * @param {string} [apiBase] 运行时 config.js 中的 apiBase。
 * @returns {string}
 */
export function resolveSecretVaultUrl(apiBase) {
  const origin = resolveAiProxyOrigin(apiBase);
  return origin ? `${origin}${SECRET_VAULT_PATH}` : SECRET_VAULT_PATH;
}

function makeVaultApiError(status, payload, fallback) {
  const msg = (payload && payload.message) || fallback || `请求失败（HTTP ${status}）`;
  const err = new Error(msg);
  err.name = 'VaultApiError';
  err.status = status;
  err.code = (payload && payload.error) || `http_${status}`;
  return err;
}

async function vaultRequest(method, body, opts) {
  const options = opts || {};
  const doFetch = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw makeVaultApiError(0, { error: 'network', message: '当前环境无法访问网络接口' });
  }
  const url = resolveSecretVaultUrl(options.apiBase);
  const init = {
    method,
    credentials: 'include',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let resp;
  try {
    resp = await doFetch(url, init);
  } catch (e) {
    throw makeVaultApiError(0, { error: 'network', message: '网络不可用，请稍后再试' });
  }
  let payload = null;
  try { payload = await resp.json(); } catch (e) { payload = null; }
  if (!resp.ok) throw makeVaultApiError(resp.status, payload);
  return payload || {};
}

/**
 * 查询当前登录用户的云端密文备份状态与信封。
 * @param {{ apiBase?: string, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ exists: boolean, vault: object|null, updatedAt: number|null }>}
 */
export function fetchSecretVault(opts) {
  return vaultRequest('GET', undefined, opts);
}

/**
 * 上传或覆盖当前登录用户的云端密文信封。
 * @param {object} vault 浏览器端加密后的标准信封对象。
 * @param {{ apiBase?: string, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ exists: boolean, vault: object, updatedAt: number }>}
 */
export function uploadSecretVault(vault, opts) {
  return vaultRequest('PUT', { vault }, opts);
}

/**
 * 删除当前登录用户的云端密文备份（不影响本机 API Key）。
 * @param {{ apiBase?: string, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ ok: boolean, deleted: boolean }>}
 */
export function deleteSecretVault(opts) {
  return vaultRequest('DELETE', undefined, opts);
}
