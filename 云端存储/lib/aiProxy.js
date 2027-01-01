// 零日志、严格白名单制轻量 AI 跨域流式反代（仅收录实测浏览器 CORS 被阻挡的内置平台）。
// 严禁在此模块打印或持久化任何请求/响应日志、Authorization、API Key、提问正文与模型输出。

export const AI_PROXY_PREFIX = '/api/ai-proxy';
export const AI_PROXY_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const AI_PROXY_TIMEOUT_MS = 180000;
export const AI_PROXY_RATE_LIMIT_MAX = 60;
export const AI_PROXY_RATE_LIMIT_WINDOW_MS = 60000;
const AI_PROXY_RATE_LIMIT_MAX_BUCKETS = 10000;

/**
 * 反代上游白名单映射表（仅收录实测浏览器 CORS 预检被阻挡的内置平台）：
 * - deepseek / siliconflow / qwen / kimi / openrouter / openai / gemini 均实测放行 CORS，保持浏览器直连。
 * - zhipu 实测 OPTIONS 响应缺少 Access-Control-Allow-Origin 与 Access-Control-Allow-Headers，纳入白名单反代。
 */
export const AI_PROXY_PROVIDERS = Object.freeze({
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
});

/** 仅允许转发的受控子路径及对应 HTTP 方法。 */
export const AI_PROXY_ALLOWED_SUBPATHS = Object.freeze({
  '/chat/completions': Object.freeze(['POST']),
  '/models': Object.freeze(['GET']),
});

const ALLOWED_METHODS = new Set(['GET', 'POST', 'OPTIONS']);

function getHeader(req, name) {
  const headers = (req && req.headers) || {};
  const key = name.toLowerCase();
  if (headers[key] !== undefined) return headers[key];
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === key) return headers[k];
  }
  return undefined;
}

function sendProxyJson(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  const out = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  }, extraHeaders || {});
  try { res.statusCode = status; } catch (e) {}
  if (typeof res.setHeader === 'function') {
    for (const key of Object.keys(out)) {
      try { res.setHeader(key, out[key]); } catch (e) {}
    }
  } else if (typeof res.writeHead === 'function') {
    try { res.writeHead(status, out); } catch (e) {}
  }
  if (typeof res.end === 'function') res.end(body);
}

// 复用与主应用一致的 Origin 校验：空值/null 或不在白名单/同源 Host 中则拒绝。
function resolveOriginHeaders(req, config) {
  const rawOrigin = getHeader(req, 'origin');
  if (!rawOrigin) return { allowed: true, headers: {} };
  const normalized = String(rawOrigin).trim().replace(/\/+$/, '').toLowerCase();
  if (!normalized || normalized === 'null') return { allowed: false, headers: {} };

  const allowList = (config && Array.isArray(config.allowedOrigins)) ? config.allowedOrigins : [];
  let matched = allowList.includes(normalized);
  if (!matched) {
    let originHost = '';
    try { originHost = new URL(normalized).host.toLowerCase(); } catch (e) { originHost = ''; }
    const candidates = [];
    const host = getHeader(req, 'host');
    if (host) {
      String(host).split(',').forEach(item => {
        const v = item.trim().toLowerCase();
        if (v) candidates.push(v);
      });
    }
    if (config && config.trustProxy === true) {
      const fwd = getHeader(req, 'x-forwarded-host');
      if (fwd) {
        const first = String(fwd).split(',')[0].trim().toLowerCase();
        if (first) candidates.push(first);
      }
    }
    matched = !!(originHost && candidates.includes(originHost));
  }
  if (!matched) return { allowed: false, headers: {} };
  return {
    allowed: true,
    headers: {
      'Access-Control-Allow-Origin': normalized,
      'Vary': 'Origin',
    },
  };
}

// 提取并严格校验 /api/ai-proxy/:provider/<subpath>，拒绝编码绕过与目录穿越。
export function parseAiProxyPath(rawUrl) {
  const raw = String(rawUrl || '');
  let pathname = raw;
  const qIdx = pathname.indexOf('?');
  if (qIdx >= 0) pathname = pathname.slice(0, qIdx);
  const abs = pathname.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)?$/i);
  if (abs) pathname = abs[1] || '/';
  if (pathname !== AI_PROXY_PREFIX && !pathname.startsWith(AI_PROXY_PREFIX + '/')) return null;

  // 在解码前拦截常见路径穿越、二次编码、双斜杠、反斜杠与控制字符。
  const restRaw = pathname.slice(AI_PROXY_PREFIX.length);
  if (/\\|%5c|%2e|%2f|%25|\/\/|[\u0000-\u001f\u007f]/i.test(restRaw)) {
    return { errorStatus: 403, errorCode: 'path_not_allowed', errorMessage: '非法请求路径' };
  }
  const cleanRest = restRaw.replace(/\/+$/, '');
  const parts = cleanRest.split('/').filter(Boolean);
  if (parts.length < 2) {
    return { errorStatus: 404, errorCode: 'path_not_allowed', errorMessage: '反代仅允许白名单接口路径' };
  }
  let provider;
  let subParts;
  try {
    provider = decodeURIComponent(parts[0]).toLowerCase();
    subParts = parts.slice(1).map(seg => decodeURIComponent(seg));
  } catch (e) {
    return { errorStatus: 400, errorCode: 'invalid_path', errorMessage: '路径编码不合法' };
  }
  if (subParts.some(s => !s || s === '.' || s === '..' || s.includes('\\') || s.includes('/'))) {
    return { errorStatus: 403, errorCode: 'path_not_allowed', errorMessage: '非法请求路径' };
  }
  const subpath = '/' + subParts.join('/');
  return { provider, subpath };
}

async function readRawBody(req, maxBytes) {
  if (req && req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > maxBytes) return { tooLarge: true };
      return { buf: req.body };
    }
    const buf = typeof req.body === 'string'
      ? Buffer.from(req.body, 'utf8')
      : Buffer.from(JSON.stringify(req.body), 'utf8');
    if (buf.length > maxBytes) return { tooLarge: true };
    return { buf };
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) return { tooLarge: true };
    chunks.push(buf);
  }
  return { buf: Buffer.concat(chunks) };
}

function resolveClientIp(req, config) {
  if (config && config.trustProxy === true) {
    const fwd = getHeader(req, 'x-forwarded-for');
    if (fwd) {
      const first = String(fwd).split(',')[0].trim();
      if (first) return first.slice(0, 64);
    }
  }
  const remote = req && req.socket && req.socket.remoteAddress;
  return remote ? String(remote).slice(0, 64) : 'unknown';
}

function createRateLimiter(maxRequests, windowMs) {
  const buckets = new Map();
  let lastPruneAt = 0;

  return function check(key, nowMs) {
    if (nowMs - lastPruneAt >= windowMs || buckets.size >= AI_PROXY_RATE_LIMIT_MAX_BUCKETS) {
      for (const [k, entry] of buckets.entries()) {
        if (entry.resetAt <= nowMs) buckets.delete(k);
      }
      lastPruneAt = nowMs;
      if (buckets.size >= AI_PROXY_RATE_LIMIT_MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
    }
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= nowMs) {
      entry = { count: 1, resetAt: nowMs + windowMs };
      buckets.set(key, entry);
      return { allowed: true, retryAfterSec: 0 };
    }
    if (entry.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }
    entry.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  };
}

/**
 * 创建零日志轻量 AI 反代处理函数。
 * @param {object} [opts]
 * @param {object} [opts.config] 应用配置（含 allowedOrigins / trustProxy）。
 * @param {Record<string, string>} [opts.providers] 可覆盖的白名单映射（仅供单测注入）。
 * @param {typeof fetch} [opts.fetchImpl] 可注入的 fetch（仅供单测使用）。
 * @param {number} [opts.maxBodyBytes] 请求体上限字节数（默认 2MB）。
 * @param {number} [opts.timeoutMs] 上游超时毫秒数（默认 180s）。
 * @param {number} [opts.rateLimitMax] 单 IP 时间窗内最大请求数（默认 60）。
 * @param {number} [opts.rateLimitWindowMs] 限流时间窗毫秒数（默认 60000）。
 */
export function createAiProxyHandler(opts = {}) {
  const config = opts.config || {};
  const providers = opts.providers && typeof opts.providers === 'object' ? opts.providers : AI_PROXY_PROVIDERS;
  const doFetch = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  const maxBodyBytes = Number.isInteger(opts.maxBodyBytes) && opts.maxBodyBytes > 0
    ? opts.maxBodyBytes
    : AI_PROXY_MAX_BODY_BYTES;
  const timeoutMs = Number.isInteger(opts.timeoutMs) && opts.timeoutMs > 0
    ? opts.timeoutMs
    : AI_PROXY_TIMEOUT_MS;
  const rateLimitMax = Number.isInteger(opts.rateLimitMax) && opts.rateLimitMax > 0
    ? opts.rateLimitMax
    : AI_PROXY_RATE_LIMIT_MAX;
  const rateLimitWindowMs = Number.isInteger(opts.rateLimitWindowMs) && opts.rateLimitWindowMs > 0
    ? opts.rateLimitWindowMs
    : AI_PROXY_RATE_LIMIT_WINDOW_MS;
  const checkRateLimit = createRateLimiter(rateLimitMax, rateLimitWindowMs);

  return async function handleAiProxy(req, res) {
    const originCheck = resolveOriginHeaders(req, config);
    const corsHeaders = originCheck.headers;
    const method = String((req && req.method) || 'GET').toUpperCase();

    if (!ALLOWED_METHODS.has(method)) {
      sendProxyJson(res, 405, { error: 'method_not_allowed', message: '请求方法不被允许' }, Object.assign({
        Allow: 'GET, POST, OPTIONS',
      }, corsHeaders));
      return;
    }

    if (!originCheck.allowed) {
      sendProxyJson(res, 403, { error: 'bad_origin', message: '请求来源不被允许' });
      return;
    }

    const parsed = parseAiProxyPath(req && req.url);
    if (!parsed) {
      sendProxyJson(res, 404, { error: 'not_found', message: '接口不存在' }, corsHeaders);
      return;
    }
    if (parsed.errorStatus) {
      sendProxyJson(res, parsed.errorStatus, { error: parsed.errorCode, message: parsed.errorMessage }, corsHeaders);
      return;
    }

    if (!Object.prototype.hasOwnProperty.call(providers, parsed.provider)) {
      sendProxyJson(res, 403, { error: 'provider_not_allowed', message: '该平台未启用反代或不在白名单内' }, corsHeaders);
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(AI_PROXY_ALLOWED_SUBPATHS, parsed.subpath)) {
      sendProxyJson(res, 404, { error: 'path_not_allowed', message: '反代仅允许白名单接口路径' }, corsHeaders);
      return;
    }

    const allowedForPath = AI_PROXY_ALLOWED_SUBPATHS[parsed.subpath];

    if (method === 'OPTIONS') {
      const preflight = Object.assign({
        'Access-Control-Allow-Methods': allowedForPath.concat(['OPTIONS']).join(', '),
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
        'Access-Control-Max-Age': '600',
        'Cache-Control': 'no-store',
        'Content-Length': '0',
      }, corsHeaders);
      try { res.statusCode = 204; } catch (e) {}
      if (typeof res.setHeader === 'function') {
        for (const key of Object.keys(preflight)) {
          try { res.setHeader(key, preflight[key]); } catch (e) {}
        }
      }
      if (typeof res.end === 'function') res.end();
      return;
    }

    if (!allowedForPath.includes(method)) {
      sendProxyJson(res, 405, { error: 'method_not_allowed', message: '该反代路径不支持当前 HTTP 方法' }, Object.assign({
        Allow: allowedForPath.concat(['OPTIONS']).join(', '),
      }, corsHeaders));
      return;
    }

    // 零日志单 IP 固定窗口限流：兼容免登录纯本地使用模式，同时防止开放代理滥用。
    const rateRes = checkRateLimit(resolveClientIp(req, config), Date.now());
    if (!rateRes.allowed) {
      sendProxyJson(res, 429, { error: 'rate_limited', message: '反代请求过于频繁，请稍后再试' }, Object.assign({
        'Retry-After': String(rateRes.retryAfterSec),
      }, corsHeaders));
      return;
    }

    const base = String(providers[parsed.provider] || '').replace(/\/+$/, '');
    const targetUrl = base + parsed.subpath;

    let bodyBuf = null;
    if (method === 'POST') {
      try {
        const bodyRes = await readRawBody(req, maxBodyBytes);
        if (bodyRes.tooLarge) {
          sendProxyJson(res, 413, { error: 'payload_too_large', message: '请求体过大（上限 2MB）' }, corsHeaders);
          return;
        }
        bodyBuf = bodyRes.buf;
      } catch (e) {
        sendProxyJson(res, 400, { error: 'invalid_body', message: '读取请求体失败' }, corsHeaders);
        return;
      }
    }

    const upstreamHeaders = {};
    const auth = getHeader(req, 'authorization');
    if (auth) upstreamHeaders['Authorization'] = String(auth);
    const accept = getHeader(req, 'accept');
    if (accept) upstreamHeaders['Accept'] = String(accept);
    if (method === 'POST') {
      const ct = getHeader(req, 'content-type');
      upstreamHeaders['Content-Type'] = ct ? String(ct) : 'application/json';
    }

    const ctrl = new AbortController();
    let timedOut = false;
    let clientClosed = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    // 注意：仅监听 res 的 close 且尚未 writableEnded，避免 POST 请求体读完触发 req.close 误中止上游。
    const onResClose = () => {
      if (!res.writableEnded && !ctrl.signal.aborted) {
        clientClosed = true;
        try { ctrl.abort(); } catch (e) {}
      }
    };
    if (res && typeof res.on === 'function') res.on('close', onResClose);

    try {
      const init = {
        method,
        headers: upstreamHeaders,
        redirect: 'manual',
        signal: ctrl.signal,
      };
      if (method === 'POST' && bodyBuf && bodyBuf.length) init.body = bodyBuf;

      const upstream = await doFetch(targetUrl, init);
      // 禁用自动跟随重定向，且对 3xx 统一返回脱敏 502（不泄露 Location / Cookie）。
      if (upstream.status >= 300 && upstream.status < 400) {
        if (upstream.body && typeof upstream.body.cancel === 'function') {
          try { await upstream.body.cancel(); } catch (e) {}
        }
        sendProxyJson(res, 502, { error: 'upstream_redirect', message: '上游 AI 服务返回了异常重定向，已拒绝跟随' }, corsHeaders);
        return;
      }
      const outHeaders = Object.assign({
        'Content-Type': (upstream.headers && upstream.headers.get && upstream.headers.get('content-type')) || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
      }, corsHeaders);

      try { res.statusCode = upstream.status; } catch (e) {}
      if (typeof res.setHeader === 'function') {
        for (const key of Object.keys(outHeaders)) {
          try { res.setHeader(key, outHeaders[key]); } catch (e) {}
        }
      } else if (typeof res.writeHead === 'function') {
        try { res.writeHead(upstream.status, outHeaders); } catch (e) {}
      }
      if (typeof res.flushHeaders === 'function') {
        try { res.flushHeaders(); } catch (e) {}
      }

      if (!upstream.body || typeof upstream.body.getReader !== 'function') {
        const text = typeof upstream.text === 'function' ? await upstream.text() : '';
        if (!res.writableEnded) res.end(text);
        return;
      }

      const reader = upstream.body.getReader();
      let streamDone = false;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            streamDone = true;
            break;
          }
          if (clientClosed || res.writableEnded || res.destroyed) break;
          if (value && value.byteLength) res.write(Buffer.from(value));
        }
      } finally {
        if (!streamDone) {
          // Node 24 下 fetch 已被 AbortController 中止时，reader.cancel() 返回的 Promise 会拒绝为 AbortError；
          // 必须 await/catch 吞掉，否则会触发 unhandledRejection 导致整个服务进程崩溃。
          try { await reader.cancel(); } catch (e) {}
        }
        try { reader.releaseLock(); } catch (e) {}
      }
      if (!res.writableEnded && !res.destroyed) res.end();
    } catch (err) {
      // 零日志原则：严禁打印异常详情、请求头、Authorization 或响应体。
      if (clientClosed || res.writableEnded || res.destroyed) return;
      if (!res.headersSent) {
        if (timedOut) {
          sendProxyJson(res, 504, { error: 'upstream_timeout', message: '上游 AI 服务响应超时' }, corsHeaders);
        } else {
          sendProxyJson(res, 502, { error: 'upstream_error', message: '上游 AI 服务连接失败' }, corsHeaders);
        }
      } else {
        try { res.end(); } catch (e) {}
      }
    } finally {
      clearTimeout(timer);
      if (res && typeof res.off === 'function') res.off('close', onResClose);
      else if (res && typeof res.removeListener === 'function') res.removeListener('close', onResClose);
    }
  };
}
