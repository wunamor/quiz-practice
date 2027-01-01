/**
 * 轻量 OpenAI 兼容 `/chat/completions` 客户端。
 * 支持 SSE 流式响应回调、`AbortController` 随时中断、清晰的 401/429/CORS/网络错误提示，
 * 以及用于设置页自检的极短「测试连接」请求。
 */

/** 自定义 AI 客户端错误对象，携带机器可读错误码与中文用户提示。 */
export class AiClientError extends Error {
  /**
   * @param {string} code 错误码（invalid_url/missing_key/missing_model/unauthorized/rate_limit/bad_request/http_error/cors_or_network/aborted/empty_response）。
   * @param {string} message 面向用户的中文错误提示。
   * @param {number} [status] HTTP 状态码（如有）。
   */
  constructor(code, message, status) {
    super(message);
    this.name = 'AiClientError';
    this.code = code;
    this.status = Number.isFinite(status) ? status : 0;
  }
}

const AI_PROXY_BASE_PATH_RE = /^\/api\/ai-proxy\/[a-z0-9-]+$/i;

function isValidApiBaseUrl(clean) {
  return !!clean && (/^https?:\/\/[^\s]+$/i.test(clean) || AI_PROXY_BASE_PATH_RE.test(clean));
}

/**
 * 根据平台 Base URL 构造完整的 `/chat/completions` 请求地址。
 * @param {string} baseUrl 接口基础地址（如 `https://api.deepseek.com` 或同源 `/api/ai-proxy/zhipu`）。
 * @returns {string} 完整的 chat/completions URL。
 */
export function buildChatCompletionsUrl(baseUrl) {
  const clean = String(baseUrl == null ? '' : baseUrl).trim().replace(/\/+$/, '');
  if (!isValidApiBaseUrl(clean)) {
    throw new AiClientError('invalid_url', 'API Base URL 格式无效，请填写以 http:// 或 https:// 开头的合法地址。');
  }
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return `${clean}/chat/completions`;
}

/**
 * 从错误响应体中提取简短可读信息（JSON 的 error.message 或前 120 字符纯文本）。
 * @param {string} bodyText 原始响应体文本。
 * @returns {string} 摘要文本。
 */
function extractErrorDetail(bodyText) {
  const raw = String(bodyText == null ? '' : bodyText).trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    const msg = (parsed && parsed.error && parsed.error.message)
      || (parsed && parsed.message)
      || '';
    if (msg) return String(msg).trim().slice(0, 160);
  } catch (e) {
    /* 非 JSON 响应按纯文本截取 */
  }
  return raw.replace(/\s+/g, ' ').slice(0, 120);
}

/**
 * 将 HTTP 非 2xx 状态码映射为清晰的中文错误对象。
 * @param {number} status HTTP 状态码。
 * @param {string} [bodyText] 响应体文本。
 * @returns {AiClientError}
 */
export function formatAiHttpError(status, bodyText) {
  const detail = extractErrorDetail(bodyText);
  if (status === 401) {
    return new AiClientError('unauthorized', 'API Key 无效或已过期（401 鉴权失败），请检查本机配置的 Key 是否正确。', 401);
  }
  if (status === 403) {
    return new AiClientError('forbidden', '无权限访问该接口或模型（403），请检查账号权限或额度。', 403);
  }
  if (status === 404) {
    return new AiClientError('not_found', `接口地址或模型不存在（404）${detail ? '：' + detail : '，请检查 Base URL 与模型名称。'}`, 404);
  }
  if (status === 429) {
    return new AiClientError('rate_limit', '请求过于频繁或额度已用尽（429 限流），请稍后重试或检查账户余额。', 429);
  }
  if (status === 400) {
    const isModelErr = /model/i.test(detail);
    const prefix = isModelErr ? '模型名称无效或不受支持（400）' : '请求参数有误（400）';
    return new AiClientError('bad_request', `${prefix}${detail ? '：' + detail : ''}`, 400);
  }
  if (status === 503) {
    return new AiClientError('server_error', '模型服务端高负载排队（503），请稍后重试或切换其他模型。', 503);
  }
  if (status >= 500) {
    return new AiClientError('server_error', `AI 服务暂时不可用（HTTP ${status}），请稍后重试。`, status);
  }
  return new AiClientError('http_error', `请求失败（HTTP ${status}）${detail ? '：' + detail : ''}`, status);
}

/**
 * 将 fetch 异常（AbortError / CORS / 网络断连）统一转化为 AiClientError。
 * @param {unknown} err 原始异常对象。
 * @returns {AiClientError}
 */
export function normalizeAiFetchError(err) {
  if (err instanceof AiClientError) return err;
  if (err && (err.name === 'AbortError' || err.code === 'aborted')) {
    return new AiClientError('aborted', '已停止生成。');
  }
  const msg = String((err && err.message) || '');
  if (err instanceof TypeError || /failed to fetch|networkerror|load failed|cors/i.test(msg)) {
    return new AiClientError(
      'cors_or_network',
      '请求被拦截或网络异常（可能是浏览器 CORS 跨域限制或连接失败）。可点击「改用浏览器打开」继续提问。',
    );
  }
  return new AiClientError('network_error', msg ? `请求异常：${msg}` : '请求异常，请稍后重试。');
}

/**
 * 增量解析 SSE 文本缓冲区中的 `data:` 行，并返回未消费完的尾行。
 * @param {string} buffer 当前累积缓冲区。
 * @param {(data: string) => void} onData 每条 `data:` 负载回调。
 * @returns {string} 尚未遇到换行符的剩余片段。
 */
export function consumeSseBuffer(buffer, onData) {
  const normalized = String(buffer == null ? '' : buffer).replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const remainder = lines.pop() || '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith(':') || !line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload) onData(payload);
  }
  return remainder;
}

/**
 * 从单条 SSE JSON 负载中提取增量文本。
 * @param {string} rawData 单条 `data:` 后的 JSON 字符串。
 * @returns {{ done: boolean, delta: string, model?: string }}
 */
function parseSseDataPayload(rawData) {
  if (rawData === '[DONE]') return { done: true, delta: '' };
  try {
    const obj = JSON.parse(rawData);
    const choice = obj && Array.isArray(obj.choices) ? obj.choices[0] : null;
    const delta = (choice && choice.delta && typeof choice.delta.content === 'string')
      ? choice.delta.content
      : (choice && choice.message && typeof choice.message.content === 'string')
        ? choice.message.content
        : '';
    return { done: false, delta, model: obj && obj.model ? String(obj.model) : undefined };
  } catch (e) {
    return { done: false, delta: '' };
  }
}

/**
 * 发起 OpenAI 兼容 `/chat/completions` 流式对话请求。
 * @param {object} params 请求参数。
 * @param {string} params.baseUrl 平台 Base URL。
 * @param {string} params.apiKey 本机 API Key。
 * @param {string} params.model 目标模型名称。
 * @param {Array<{role:'system'|'user'|'assistant', content:string}>} params.messages 对话消息列表。
 * @param {number} [params.maxTokens] 可选最大输出 token 数。
 * @param {AbortSignal} [params.signal] 用于中断请求的 AbortSignal。
 * @param {(delta: string, fullText: string) => void} [params.onDelta] 增量文本回调。
 * @param {typeof fetch} [params.fetchImpl] 可注入的 fetch 实现（方便单元测试）。
 * @returns {Promise<{ text: string, model: string }>}
 */
export async function streamChatCompletion(params) {
  const {
    baseUrl,
    apiKey,
    model,
    messages,
    maxTokens,
    signal,
    onDelta,
    fetchImpl,
  } = params || {};
  const url = buildChatCompletionsUrl(baseUrl);
  const key = String(apiKey == null ? '' : apiKey).trim();
  const mdl = String(model == null ? '' : model).trim();
  if (!key) throw new AiClientError('missing_key', '请先在设置中填写当前平台的 API Key。');
  if (!mdl) throw new AiClientError('missing_model', '请先选择或填写模型名称。');

  const body = {
    model: mdl,
    messages: Array.isArray(messages) ? messages : [],
    stream: true,
  };
  if (Number.isInteger(maxTokens) && maxTokens > 0) body.max_tokens = maxTokens;

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) throw new AiClientError('network_error', '当前环境不支持 fetch 请求。');

  let res;
  try {
    res = await doFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw normalizeAiFetchError(err);
  }

  if (!res.ok) {
    let errBody = '';
    try { errBody = await res.text(); } catch (e) { /* 忽略读取错误体失败 */ }
    throw formatAiHttpError(res.status, errBody);
  }

  const contentType = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
  let fullText = '';
  let resolvedModel = mdl;

  // 若服务端直接返回普通 JSON（部分代理不支持 SSE），自动兼容解析。
  if (contentType.includes('application/json') || !res.body || typeof res.body.getReader !== 'function') {
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      throw new AiClientError('empty_response', 'AI 接口返回了无法解析的响应内容。');
    }
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    const text = (choice && choice.message && typeof choice.message.content === 'string')
      ? choice.message.content
      : '';
    if (data && data.model) resolvedModel = String(data.model);
    if (text && typeof onDelta === 'function') onDelta(text, text);
    return { text, model: resolvedModel };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let streamDone = false;

  const handlePayload = (payload) => {
    const { done, delta, model: chunkModel } = parseSseDataPayload(payload);
    if (chunkModel) resolvedModel = chunkModel;
    if (done) {
      streamDone = true;
      return;
    }
    if (delta) {
      fullText += delta;
      if (typeof onDelta === 'function') onDelta(delta, fullText);
    }
  };

  try {
    while (!streamDone) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = consumeSseBuffer(buffer, handlePayload);
    }
    if (!streamDone) {
      buffer += decoder.decode();
      if (buffer.trim()) consumeSseBuffer(buffer + '\n', handlePayload);
    }
  } catch (err) {
    throw normalizeAiFetchError(err);
  } finally {
    try { reader.releaseLock(); } catch (e) { /* 忽略释放异常 */ }
  }

  return { text: fullText, model: resolvedModel };
}

/**
 * 判断指定平台与模型是否属于 Gemini 思考模型（测试连接时附带 reasoning_effort: 'low' 提速）。
 * @param {string} [platformId] API 平台 ID。
 * @param {string} [baseUrl] API Base URL。
 * @param {string} [model] 模型 ID。
 * @returns {boolean}
 */
export function isGeminiThinkingModel(platformId, baseUrl, model) {
  const isGemini = platformId === 'gemini' || /generativelanguage\.googleapis\.com/i.test(String(baseUrl || ''));
  if (!isGemini) return false;
  return /^(gemini-helium|gemini-4-)/i.test(String(model || '').trim());
}

/**
 * 发送轻量流式探活请求，用于设置页「测试连接」按钮自检。
 * - 默认超时放宽到 30 秒，超时文案明确显示秒数；
 * - 改为 `stream: true` + `max_tokens: 256`：一旦收到 HTTP 200 且读到首个有效 SSE 数据块
 *   （或非流式 200 JSON），立即判定成功并 abort() 结束剩余生成；
 * - Gemini 思考模型（`gemini-helium`、`gemini-4-*`）默认附带 `reasoning_effort: 'low'` 提速；
 *   若服务端返回 400 提示不支持该参数，则自动去掉参数重试一次。
 * @param {object} params 测试参数。
 * @param {string} params.baseUrl 平台 Base URL。
 * @param {string} params.apiKey 本机 API Key。
 * @param {string} params.model 目标模型名称。
 * @param {string} [params.platformId] API 平台 ID。
 * @param {number} [params.timeoutMs] 超时毫秒数（默认 30000）。
 * @param {AbortSignal} [params.signal] 外部中断信号。
 * @param {typeof fetch} [params.fetchImpl] 可注入的 fetch 实现。
 * @returns {Promise<{ ok: true, model: string, latencyMs: number }>}
 */
export async function testAiConnection(params) {
  const {
    baseUrl,
    apiKey,
    model,
    platformId,
    timeoutMs = 30000,
    signal,
    fetchImpl,
  } = params || {};
  const url = buildChatCompletionsUrl(baseUrl);
  const key = String(apiKey == null ? '' : apiKey).trim();
  const mdl = String(model == null ? '' : model).trim();
  if (!key) throw new AiClientError('missing_key', '请先填写并保存当前平台的 API Key。');
  if (!mdl) throw new AiClientError('missing_model', '请先选择或填写模型名称。');

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) throw new AiClientError('network_error', '当前环境不支持 fetch 请求。');

  const effectiveTimeoutMs = Math.max(1000, Number(timeoutMs) || 30000);
  const timeoutSec = Math.max(1, Math.round(effectiveTimeoutMs / 1000));
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, effectiveTimeoutMs);
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  const startedAt = Date.now();
  const performAttempt = async (withLowReasoning) => {
    const body = {
      model: mdl,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 256,
      stream: true,
    };
    if (withLowReasoning) body.reasoning_effort = 'low';
    return doFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  };

  try {
    const useLowReasoning = isGeminiThinkingModel(platformId, baseUrl, mdl);
    let res = await performAttempt(useLowReasoning);

    // 若服务端返回 400 且提示不支持 reasoning_effort，自动去掉该参数重试一次。
    if (!res.ok && res.status === 400 && useLowReasoning) {
      let errBody = '';
      try { errBody = await res.text(); } catch (e) { /* 忽略 */ }
      if (/reasoning_effort|unknown|unrecognized|not supported|invalid argument/i.test(errBody)) {
        res = await performAttempt(false);
      } else {
        throw formatAiHttpError(res.status, errBody);
      }
    }

    if (!res.ok) {
      let errBody = '';
      try { errBody = await res.text(); } catch (e) { /* 忽略 */ }
      throw formatAiHttpError(res.status, errBody);
    }

    let resolvedModel = mdl;
    const contentType = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();

    if (contentType.includes('application/json') || !res.body || typeof res.body.getReader !== 'function') {
      let data = null;
      try { data = await res.json(); } catch (e) { data = null; }
      if (data && data.model) resolvedModel = String(data.model);
      return {
        ok: true,
        model: resolvedModel,
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let gotFirstPacket = false;

    try {
      while (!gotFirstPacket) {
        const { value, done } = await reader.read();
        if (done) {
          gotFirstPacket = true;
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        buffer = consumeSseBuffer(buffer, payload => {
          if (gotFirstPacket) return;
          if (payload === '[DONE]') {
            gotFirstPacket = true;
            return;
          }
          const parsed = parseSseDataPayload(payload);
          if (parsed.model) resolvedModel = parsed.model;
          gotFirstPacket = true;
        });
      }
    } finally {
      try { reader.cancel(); } catch (e) { /* 忽略 */ }
      try { reader.releaseLock(); } catch (e) { /* 忽略 */ }
      // 读到首个有效包即主动中止剩余生成，节省 token 与等待时间。
      try { ctrl.abort(); } catch (e) { /* 忽略 */ }
    }

    return {
      ok: true,
      model: resolvedModel,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  } catch (err) {
    if (timedOut) {
      throw new AiClientError('timeout', `连接超时（${timeoutSec} 秒未响应），请检查网络状况或 API Base URL。`);
    }
    throw normalizeAiFetchError(err);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
}

/** 过滤明显的非对话模型（embedding / tts / image / video / audio / moderation 等）。 */
const NON_CHAT_MODEL_RE = /(embed|embedding|tts|whisper|audio|realtime|transcribe|speech|imagen|image|dall-e|veo|video|moderation|rerank|bison|gecko)/i;

/**
 * 根据平台 Base URL 构造 OpenAI 兼容 `/models` 接口地址。
 * @param {string} baseUrl 平台接口基础地址。
 * @returns {string} 完整的 models URL。
 */
export function buildModelsUrl(baseUrl) {
  const clean = String(baseUrl == null ? '' : baseUrl).trim().replace(/\/+$/, '');
  if (!isValidApiBaseUrl(clean)) {
    throw new AiClientError('invalid_url', 'API Base URL 格式无效，请填写以 http:// 或 https:// 开头的合法地址。');
  }
  if (/\/chat\/completions$/i.test(clean)) return clean.replace(/\/chat\/completions$/i, '/models');
  if (/\/models$/i.test(clean)) return clean;
  return `${clean}/models`;
}

/**
 * 调用 OpenAI 兼容 `GET {baseUrl}/models` 拉取当前账号实际可用的对话模型列表。
 * 自动兼容 Gemini 返回的 `models/` 前缀并过滤非对话模型（embedding/tts/image 等）。
 * @param {object} params 请求参数。
 * @param {string} params.baseUrl 平台 Base URL。
 * @param {string} params.apiKey 本机 API Key。
 * @param {number} [params.timeoutMs] 超时毫秒数（默认 15000）。
 * @param {AbortSignal} [params.signal] 外部中断信号。
 * @param {typeof fetch} [params.fetchImpl] 可注入的 fetch 实现。
 * @returns {Promise<{ models: string[] }>}
 */
export async function fetchAvailableModels(params) {
  const {
    baseUrl,
    apiKey,
    timeoutMs = 15000,
    signal,
    fetchImpl,
  } = params || {};
  const url = buildModelsUrl(baseUrl);
  const key = String(apiKey == null ? '' : apiKey).trim();
  if (!key) throw new AiClientError('missing_key', '请先填写并保存当前平台的 API Key，再拉取可用模型。');

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) throw new AiClientError('network_error', '当前环境不支持 fetch 请求。');

  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, Math.max(1000, Number(timeoutMs) || 15000));
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  try {
    const res = await doFetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
      },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      let errBody = '';
      try { errBody = await res.text(); } catch (e) { /* 忽略 */ }
      throw formatAiHttpError(res.status, errBody);
    }
    let data = null;
    try { data = await res.json(); } catch (e) {
      throw new AiClientError('empty_response', '模型列表返回了无法解析的响应内容。');
    }
    const rawList = Array.isArray(data && data.data) ? data.data : (Array.isArray(data) ? data : []);
    const seen = new Set();
    const models = [];
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      const rawId = typeof item === 'string' ? item : (item && typeof item.id === 'string' ? item.id : '');
      const cleanId = rawId.trim().replace(/^models\//i, '');
      if (!cleanId || NON_CHAT_MODEL_RE.test(cleanId) || seen.has(cleanId)) continue;
      seen.add(cleanId);
      models.push(cleanId);
    }
    models.sort((a, b) => a.localeCompare(b));
    return { models };
  } catch (err) {
    if (timedOut) {
      throw new AiClientError('timeout', '拉取模型超时，请检查网络状况或 API Base URL。');
    }
    throw normalizeAiFetchError(err);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
}
