// HTTP 路由层：兼容 Node 原生 (req, res) 与 Express 风格响应对象。
// 所有接口挂在 /api/cloud 前缀下；路由前缀被平台保留或剥离时都能匹配。
import { AppError, badRequest, forbidden, notFound, toErrorResponse, unauthorized } from './errors.js';
import { buildClearCookie, buildSessionCookie, parseCookies, SESSION_COOKIE_NAME } from './auth.js';
import { loadConfig, MAX_VAULT_BYTES } from './service.js';
import { AI_PROXY_PREFIX, createAiProxyHandler } from './aiProxy.js';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SECRET_VAULT_PATH = '/api/ai-secrets-vault';
const MAX_VAULT_BODY_BYTES = MAX_VAULT_BYTES + 4096;

// 归一化请求路径：去查询串、去绝对 URL 前缀、去尾部斜杠、兼容 /api/cloud 前缀保留或剥离。
function normalizePath(rawUrl) {
  let p = String(rawUrl || '/');
  const q = p.indexOf('?');
  if (q >= 0) p = p.slice(0, q);
  const abs = p.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)?$/i);
  if (abs) p = abs[1] || '/';
  if (p.length > 1) p = p.replace(/\/+$/, '');
  if (p === '/api/cloud') p = '/';
  else if (p.startsWith('/api/cloud/')) p = p.slice('/api/cloud'.length);
  return p.startsWith('/') ? (p || '/') : '/' + p;
}

// 解析 URL 查询串为对象：重复参数取最后一个；值保持字符串（如 ?ids= 会得到空串）。
function parseQuery(rawUrl) {
  const out = {};
  try {
    const url = new URL(String(rawUrl || '/'), 'http://localhost');
    for (const [key, value] of url.searchParams.entries()) out[key] = value;
  } catch (e) {}
  return out;
}

// 把路径拆成已解码的片段；非法百分号编码按 400 处理。
function splitSegments(pathname) {
  return pathname.split('/').filter(Boolean).map(seg => {
    try { return decodeURIComponent(seg); } catch (e) { throw badRequest('路径编码不合法', 'invalid_path'); }
  });
}

// 取请求头，大小写不敏感（原生 Node 已转小写，Express 同）。
function getHeader(req, name) {
  const headers = (req && req.headers) || {};
  const key = name.toLowerCase();
  if (headers[key] !== undefined) return headers[key];
  for (const k of Object.keys(headers)) if (k.toLowerCase() === key) return headers[k];
  return undefined;
}

// 读取会话 token：优先 Cookie qsession，其次 Authorization: Bearer。
function readToken(req) {
  const cookies = parseCookies(getHeader(req, 'cookie'));
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME];
  const auth = String(getHeader(req, 'authorization') || '');
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function hasSessionCookie(req) {
  const cookies = parseCookies(getHeader(req, 'cookie'));
  return !!cookies[SESSION_COOKIE_NAME];
}

// 写请求的 Origin 校验：优先匹配 ALLOWED_ORIGINS 白名单与 Host；
// 仅在显式开启 TRUST_PROXY=1 时才信任 X-Forwarded-Host（取最左端首跳），防止客户端伪造请求头绕过校验。
// opts.required=true 时，缺失 Origin 头也直接拒绝（用于 Cookie 鉴权的敏感写接口防 CSRF）。
function checkOrigin(req, config, opts = {}) {
  const origin = getHeader(req, 'origin');
  if (!origin) {
    if (opts && opts.required) throw forbidden('缺少请求来源（Origin）', 'bad_origin');
    return;
  }
  const normalized = String(origin).trim().replace(/\/+$/, '').toLowerCase();
  if (!normalized || normalized === 'null') throw forbidden('请求来源不被允许', 'bad_origin');
  if ((config.allowedOrigins || []).includes(normalized)) return;
  let originHost = '';
  try { originHost = new URL(normalized).host.toLowerCase(); } catch (e) { originHost = ''; }
  const candidates = [];
  const host = getHeader(req, 'host');
  if (host) String(host).split(',').forEach(item => {
    const v = item.trim().toLowerCase();
    if (v) candidates.push(v);
  });
  if (config.trustProxy === true) {
    const fwd = getHeader(req, 'x-forwarded-host');
    if (fwd) {
      const first = String(fwd).split(',')[0].trim().toLowerCase();
      if (first) candidates.push(first);
    }
  }
  if (originHost && candidates.includes(originHost)) return;
  throw forbidden('请求来源不被允许', 'bad_origin');
}

// 跨源请求只对 ALLOWED_ORIGINS 白名单回显 Origin；带 Cookie 时不能用通配符 *。
function buildCorsHeaders(req, config) {
  const raw = getHeader(req, 'origin');
  const origin = String(raw || '').trim().replace(/\/+$/, '').toLowerCase();
  if (!origin || origin === 'null' || !(config.allowedOrigins || []).includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Vary': 'Origin',
  };
}

// 读取并解析 JSON 请求体：兼容平台已解析的 req.body 与原生可读流，超限抛 413。
async function readJsonBody(req, maxBytes) {
  let raw = null;
  if (req.body !== undefined) {
    const body = req.body;
    if (Buffer.isBuffer(body)) raw = body;
    else if (typeof body === 'string') raw = Buffer.from(body, 'utf8');
    else if (body && typeof body === 'object') {
      const text = JSON.stringify(body);
      if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new AppError(413, 'payload_too_large', '请求体过大');
      }
      if (Array.isArray(body)) throw badRequest('请求体需为 JSON 对象', 'invalid_json');
      return body;
    } else if (body === null) return {};
  }
  if (raw === null) {
    const chunks = [];
    let total = 0;
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) throw new AppError(413, 'payload_too_large', '请求体过大');
        chunks.push(buf);
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw badRequest('读取请求体失败', 'invalid_body');
    }
    raw = Buffer.concat(chunks);
  }
  if (raw.length > maxBytes) throw new AppError(413, 'payload_too_large', '请求体过大');
  const text = raw.toString('utf8').trim();
  if (!text) return {};
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { throw badRequest('请求体不是合法 JSON', 'invalid_json'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw badRequest('请求体需为 JSON 对象', 'invalid_json');
  }
  return parsed;
}

// 统一 JSON 响应：禁止缓存、禁止类型嗅探；兼容 Express res 与原生 ServerResponse。
function sendJson(res, status, payload, headers) {
  const body = JSON.stringify(payload === undefined ? null : payload);
  const out = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  }, headers || {});
  try { res.statusCode = status; } catch (e) {
    try { console.error('[quiz-cloud] sendJson statusCode failed:', e && e.message ? e.message : e); } catch (logErr) {}
  }
  if (typeof res.setHeader === 'function') {
    for (const key of Object.keys(out)) {
      try { res.setHeader(key, out[key]); } catch (e) {
        try { console.error('[quiz-cloud] sendJson setHeader failed:', key, e && e.message ? e.message : e); } catch (logErr) {}
      }
    }
  } else if (typeof res.writeHead === 'function') {
    try { res.writeHead(status, out); } catch (e) {
      try { console.error('[quiz-cloud] sendJson writeHead failed:', e && e.message ? e.message : e); } catch (logErr) {}
    }
  }
  if (typeof res.end === 'function') res.end(body);
  else if (typeof res.send === 'function') res.send(body);
}

// 创建可调用的应用：export default (req, res)。service 可为对象或返回 Promise 的函数。
export function createApp(opts = {}) {
  const config = Object.assign(loadConfig({}), opts.config || {});
  const serviceSource = opts.service;
  const aiProxy = createAiProxyHandler(Object.assign({ config }, opts.aiProxy || {}));

  return async function app(req, res) {
    // 零日志轻量 AI 跨域反代：优先拦截 /api/ai-proxy/*，不经数据库初始化、JSON 解析或外层日志。
    let rawUrlPath = String((req && req.url) || '').split('?')[0];
    const absMatch = rawUrlPath.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)?$/i);
    if (absMatch) rawUrlPath = absMatch[1] || '/';
    if (rawUrlPath === AI_PROXY_PREFIX || rawUrlPath.startsWith(AI_PROXY_PREFIX + '/')) {
      await aiProxy(req, res);
      return;
    }
    let isSecretVaultPath = false;
    try {
      const method = String((req && req.method) || 'GET').toUpperCase();
      const rawCleanPath = rawUrlPath.length > 1 ? rawUrlPath.replace(/\/+$/, '') : rawUrlPath;
      isSecretVaultPath = rawCleanPath === SECRET_VAULT_PATH;
      const pathname = normalizePath(req && req.url);
      const query = parseQuery(req && req.url);
      const corsHeaders = buildCorsHeaders(req, config);
      if (corsHeaders && res && typeof res.setHeader === 'function') {
        for (const key of Object.keys(corsHeaders)) res.setHeader(key, corsHeaders[key]);
      }

      // 浏览器跨源预检：只放行白名单 Origin，并声明允许的方法与请求头。
      if (method === 'OPTIONS') {
        if (!corsHeaders) {
          sendJson(res, 403, {error: 'bad_origin', message: '请求来源不被允许'});
          return;
        }
        const preflight = {
          'Access-Control-Allow-Methods': isSecretVaultPath ? 'GET,PUT,DELETE,OPTIONS' : 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type,Accept,Authorization,X-Setup-Token',
          'Access-Control-Max-Age': '600',
          'Content-Length': '0',
        };
        try { res.statusCode = 204; } catch (e) {}
        if (typeof res.setHeader === 'function') {
          for (const key of Object.keys(preflight)) res.setHeader(key, preflight[key]);
        }
        if (typeof res.end === 'function') res.end();
        else if (typeof res.send === 'function') res.send('');
        return;
      }

      // 健康检查完全不依赖数据库与环境配置，方便静态页与部署探活。
      if (method === 'GET' && !isSecretVaultPath && pathname === '/health') {
        sendJson(res, 200, {ok: true, service: 'quiz-cloud', time: Date.now()});
        return;
      }

      if (WRITE_METHODS.has(method)) {
        // 密文库 Cookie 鉴权写请求（PUT/DELETE）强制要求 Origin 头，严防无 Origin 场景 CSRF。
        const requireOrigin = isSecretVaultPath && (method === 'PUT' || method === 'DELETE') && hasSessionCookie(req);
        checkOrigin(req, config, { required: requireOrigin });
      }
      const bodyLimit = isSecretVaultPath ? MAX_VAULT_BODY_BYTES : config.maxBodyBytes;
      const body = (method === 'POST' || method === 'PUT' || method === 'PATCH')
        ? await readJsonBody(req, bodyLimit) : {};

      const service = typeof serviceSource === 'function' ? await serviceSource() : serviceSource;
      if (!service) throw new AppError(500, 'internal_error', '服务未初始化');
      const segments = splitSegments(pathname);
      const head = segments[0] || '';

      // 认证辅助：未登录统一 401。
      async function requireUser() {
        const token = readToken(req);
        const user = token ? await service.authenticate(token) : null;
        if (!user) throw unauthorized('请先登录');
        return user;
      }

      // 零知识加密 API Key 密文库：GET / PUT / DELETE /api/ai-secrets-vault（严禁打印密文日志）。
      if (isSecretVaultPath) {
        if (method === 'GET') {
          const user = await requireUser();
          sendJson(res, 200, await service.getSecretVault(user));
          return;
        }
        if (method === 'PUT') {
          const user = await requireUser();
          sendJson(res, 200, await service.putSecretVault(user, body));
          return;
        }
        if (method === 'DELETE') {
          const user = await requireUser();
          sendJson(res, 200, await service.deleteSecretVault(user));
          return;
        }
        throw new AppError(405, 'method_not_allowed', '请求方法不被允许');
      }

      // 公开：初始化管理员。
      if (method === 'POST' && head === 'setup' && segments.length === 1) {
        const result = await service.setup({
          username: body.username, password: body.password,
          setupToken: String(getHeader(req, 'x-setup-token') || ''),
        });
        sendJson(res, 200, result);
        return;
      }

      // 公开：邀请码注册，成功后直接写入会话 Cookie。
      if (method === 'POST' && head === 'register' && segments.length === 1) {
        const result = await service.register(body);
        const cookie = buildSessionCookie(result.token, {maxAgeSec: result.maxAgeSec, insecure: config.cookieInsecure});
        sendJson(res, 201, {user: result.user}, {'Set-Cookie': cookie});
        return;
      }

      // 公开：登录，成功后写入会话 Cookie。
      if (method === 'POST' && head === 'login' && segments.length === 1) {
        const result = await service.login(body);
        const cookie = buildSessionCookie(result.token, {maxAgeSec: result.maxAgeSec, insecure: config.cookieInsecure});
        sendJson(res, 200, {user: result.user}, {'Set-Cookie': cookie});
        return;
      }

      // 退出登录：删除服务端会话并立即过期 Cookie（未登录也返回成功）。
      if (method === 'POST' && head === 'logout' && segments.length === 1) {
        await service.logout(readToken(req));
        const cookie = buildClearCookie({insecure: config.cookieInsecure});
        sendJson(res, 200, {ok: true}, {'Set-Cookie': cookie});
        return;
      }

      // 当前登录用户信息（含已用容量）。
      if (method === 'GET' && head === 'me' && segments.length === 1) {
        const user = await requireUser();
        sendJson(res, 200, await service.me(user));
        return;
      }

      // 自助修改登录用户名；学习记录按 user_id 绑定，不随改名丢失。
      if (method === 'PATCH' && head === 'me' && segments.length === 2 && segments[1] === 'username') {
        const user = await requireUser();
        sendJson(res, 200, await service.updateUsername(user, body));
        return;
      }

      // 自助修改密码：需当前密码，成功后保留当前会话并踢掉其他会话。
      if (method === 'PATCH' && head === 'me' && segments.length === 2 && segments[1] === 'password') {
        const user = await requireUser();
        sendJson(res, 200, await service.updatePassword(user, body, readToken(req)));
        return;
      }

      // 公开：统一题库科目列表（active 且有题库）与分页题目查询。
      if (head === 'subjects' && segments.length === 1 && method === 'GET') {
        sendJson(res, 200, await service.listSubjects());
        return;
      }
      if (head === 'subjects' && segments.length === 3 && segments[2] === 'questions' && method === 'GET') {
        sendJson(res, 200, await service.listQuestions(segments[1], query));
        return;
      }
      // 公开：题号索引（只含 id/type/chapter/points/count，供全量题号网格与刷新定位）。
      if (head === 'subjects' && segments.length === 3 && segments[2] === 'question-index' && method === 'GET') {
        sendJson(res, 200, await service.getQuestionIndex(segments[1], query));
        return;
      }
      // 公开：科目考纲标签目录与题目标签映射（供章节/知识点筛选与按章正确率统计）。
      if (head === 'subjects' && segments.length === 3 && segments[2] === 'tags' && method === 'GET') {
        sendJson(res, 200, await service.getSubjectTags(segments[1]));
        return;
      }
      // 公开：全真模考由后端按当前筛选池组卷。
      if (head === 'subjects' && segments.length === 3 && segments[2] === 'exam' && method === 'POST') {
        sendJson(res, 200, await service.createExam(segments[1], body));
        return;
      }

      // 学习记录：GET /records/:subject、PUT /records/:subject。
      if (head === 'records' && segments.length === 2) {
        const subject = segments[1];
        if (method === 'GET') {
          const user = await requireUser();
          sendJson(res, 200, await service.getRecord(user, subject));
          return;
        }
        if (method === 'PUT') {
          const user = await requireUser();
          sendJson(res, 200, await service.putRecord(user, subject, body));
          return;
        }
      }

      // 管理员：用户管理。
      if (head === 'admin') {
        if (segments[1] === 'users' && segments.length === 2) {
          const user = await requireUser();
          if (method === 'GET') { sendJson(res, 200, await service.listUsers(user, query)); return; }
          if (method === 'POST') { sendJson(res, 201, await service.adminCreateUser(user, body)); return; }
        }
        if (segments[1] === 'users' && segments.length === 3 && method === 'PATCH') {
          const user = await requireUser();
          sendJson(res, 200, await service.adminUpdateUser(user, segments[2], body, readToken(req)));
          return;
        }
        if (segments[1] === 'invites' && segments.length === 2) {
          const user = await requireUser();
          if (method === 'GET') { sendJson(res, 200, await service.listInvites(user)); return; }
          if (method === 'POST') { sendJson(res, 201, await service.createInvite(user, body)); return; }
        }
        if (segments[1] === 'invites' && segments.length === 3 && method === 'DELETE') {
          const user = await requireUser();
          sendJson(res, 200, await service.revokeInvite(user, segments[2]));
          return;
        }
      }

      throw notFound('接口不存在', 'not_found');
    } catch (err) {
      const {status, payload} = toErrorResponse(err);
      if (status >= 500) {
        try {
          if (isSecretVaultPath) {
            console.error('[quiz-cloud] secret-vault error:', err && err.name ? err.name : 'Error', err && err.code ? err.code : '');
          } else {
            console.error('[quiz-cloud]', err && err.stack ? err.stack : err);
          }
        } catch (e) {}
      }
      try { sendJson(res, status, payload); } catch (sendErr) {
        try { console.error('[quiz-cloud] failed to send error response:', sendErr && sendErr.message ? sendErr.message : sendErr); } catch (logErr) {}
      }
    }
  };
}

export { sendJson, normalizePath, parseQuery };
