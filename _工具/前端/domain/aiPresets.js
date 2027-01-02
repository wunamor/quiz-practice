/**
 * AI 问答平台预设注册表：彻底拆分为「网页跳转平台」与「API 直连平台」两套冻结配置。
 * 所有预设对象均通过 Object.freeze 冻结，避免运行时意外篡改。
 */

/** 「常用模型」下拉中触发自定义输入的选项值。 */
export const CUSTOM_MODEL_VALUE = '__custom__';

/** 默认选中的网页跳转平台 ID。 */
export const DEFAULT_WEB_PLATFORM_ID = 'deepseek';
/** 默认选中的 API 直连平台 ID。 */
export const DEFAULT_API_PLATFORM_ID = 'deepseek';
/** 兼容旧引用别名。 */
export const DEFAULT_AI_PLATFORM_ID = DEFAULT_WEB_PLATFORM_ID;

/**
 * 网页跳转平台预设定义。
 * @typedef {object} WebAiPlatformPreset
 * @property {string} id 平台唯一标识。
 * @property {string} name 平台显示名称。
 * @property {'cn'|'intl'} region 区域分组（国内 / 国际）。
 * @property {string} webUrl 网页版新会话地址。
 * @property {boolean} supportsQueryPrefill 是否支持 URL `?q=` 自动预填。
 * @property {string} [queryParam] 查询参数名（如 q）。
 */

/** @type {readonly WebAiPlatformPreset[]} */
export const WEB_AI_PRESETS = Object.freeze([
  // ---- 国内网页平台 ----
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    region: 'cn',
    webUrl: 'https://chat.deepseek.com/',
    supportsQueryPrefill: false,
  }),
  Object.freeze({
    id: 'doubao',
    name: '豆包',
    region: 'cn',
    webUrl: 'https://www.doubao.com/chat/',
    supportsQueryPrefill: false,
  }),
  Object.freeze({
    id: 'kimi',
    name: 'Kimi',
    region: 'cn',
    webUrl: 'https://kimi.moonshot.cn/',
    supportsQueryPrefill: false,
  }),
  Object.freeze({
    id: 'qwen',
    name: '通义千问',
    region: 'cn',
    webUrl: 'https://tongyi.aliyun.com/qianwen/',
    supportsQueryPrefill: false,
  }),

  // ---- 国际网页平台 ----
  Object.freeze({
    id: 'chatgpt',
    name: 'ChatGPT',
    region: 'intl',
    webUrl: 'https://chatgpt.com/',
    supportsQueryPrefill: true,
    queryParam: 'q',
  }),
  Object.freeze({
    id: 'claude',
    name: 'Claude',
    region: 'intl',
    webUrl: 'https://claude.ai/new',
    supportsQueryPrefill: true,
    queryParam: 'q',
  }),
  Object.freeze({
    id: 'gemini',
    name: 'Gemini',
    region: 'intl',
    webUrl: 'https://gemini.google.com/app',
    supportsQueryPrefill: false,
  }),
  Object.freeze({
    id: 'perplexity',
    name: 'Perplexity',
    region: 'intl',
    webUrl: 'https://www.perplexity.ai/',
    supportsQueryPrefill: true,
    queryParam: 'q',
  }),
]);

/**
 * API 直连平台预设定义（OpenAI 兼容接口）。
 * @typedef {object} ApiAiPlatformPreset
 * @property {string} id 平台唯一标识。
 * @property {string} name 平台显示名称。
 * @property {'cn'|'intl'|'custom'} region 区域分组（国内 / 国际 / 自定义）。
 * @property {string} apiBaseUrl OpenAI 兼容接口基础地址（不含 /chat/completions；反代平台使用同源 `/api/ai-proxy/<id>`）。
 * @property {boolean} [useProxy] 是否经本站零日志轻量反代转发（仅对实测浏览器 CORS 被阻挡的内置平台启用）。
 * @property {string} defaultModel 默认模型 ID。
 * @property {readonly string[]} models 常用模型候选列表。
 */

/** @type {readonly ApiAiPlatformPreset[]} */
export const API_AI_PRESETS = Object.freeze([
  // ---- 国内 API 平台 ----
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    region: 'cn',
    apiBaseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    models: Object.freeze(['deepseek-flash', 'deepseek-v4-pro']),
  }),
  Object.freeze({
    id: 'siliconflow',
    name: '硅基流动',
    region: 'cn',
    apiBaseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen3-8B',
    models: Object.freeze([
      'Qwen/Qwen3-8B',
      'deepseek-ai/DeepSeek-V4-Flash',
      'Qwen/Qwen3-32B',
      'deepseek-ai/DeepSeek-R1',
    ]),
  }),
  Object.freeze({
    id: 'qwen',
    name: '通义千问',
    region: 'cn',
    apiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-flash',
    models: Object.freeze([
      'qwen-flash',
      'qwen3.7-flash',
      'qwen-plus',
      'qwen3.7-plus',
      'qwen-max',
      'qwen3.8-max',
    ]),
  }),
  Object.freeze({
    id: 'kimi',
    name: 'Kimi',
    region: 'cn',
    apiBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k3.2-flash',
    models: Object.freeze([
      'kimi-k3.2-flash',
      'kimi-k3.1-pro',
      'kimi-k3.1-pro-highspeed',
      'kimi-k3',
    ]),
  }),
  Object.freeze({
    id: 'zhipu',
    name: '智谱 GLM',
    region: 'cn',
    apiBaseUrl: '/api/ai-proxy/zhipu',
    useProxy: true,
    defaultModel: 'glm-4.7-flash',
    models: Object.freeze(['glm-4.7-flash', 'glm-4-flash-250414']),
  }),

  // ---- 国际 API 平台 ----
  Object.freeze({
    id: 'openrouter',
    name: 'OpenRouter',
    region: 'intl',
    apiBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    models: Object.freeze([
      'openai/gpt-4o-mini',
      'anthropic/claude-sonnet-4',
      'deepseek/deepseek-chat',
    ]),
  }),
  Object.freeze({
    id: 'openai',
    name: 'OpenAI',
    region: 'intl',
    apiBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6-luna',
    models: Object.freeze(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra']),
  }),
  Object.freeze({
    id: 'gemini',
    name: 'Gemini',
    region: 'intl',
    apiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.5-flash-lite',
    models: Object.freeze([
      'gemini-3.5-flash-lite',
      'gemma-4-26b-a4b-it',
      'gemma-4-31b-it',
      'gemini-helium',
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
    ]),
  }),

  // ---- 自定义 OpenAI 兼容 ----
  Object.freeze({
    id: 'custom',
    name: '自定义 OpenAI 兼容',
    region: 'custom',
    apiBaseUrl: '',
    defaultModel: '',
    models: Object.freeze([]),
  }),
]);

/** 网页跳转下拉分组元数据。 */
export const WEB_PRESET_GROUPS = Object.freeze([
  Object.freeze({ region: 'cn', label: '国内平台' }),
  Object.freeze({ region: 'intl', label: '国际平台' }),
]);

/** API 直连下拉分组元数据。 */
export const API_PRESET_GROUPS = Object.freeze([
  Object.freeze({ region: 'cn', label: '国内平台' }),
  Object.freeze({ region: 'intl', label: '国际平台' }),
  Object.freeze({ region: 'custom', label: '自定义' }),
]);

const WEB_PRESET_MAP = new Map(WEB_AI_PRESETS.map(p => [p.id, p]));
const API_PRESET_MAP = new Map(API_AI_PRESETS.map(p => [p.id, p]));

/**
 * 判断给定 ID 是否为有效的网页跳转平台。
 * @param {string} id 平台 ID。
 * @returns {boolean} 是否有效。
 */
export function isValidWebPlatformId(id) {
  return typeof id === 'string' && WEB_PRESET_MAP.has(id);
}

/**
 * 判断给定 ID 是否为有效的 API 直连平台。
 * @param {string} id 平台 ID。
 * @returns {boolean} 是否有效。
 */
export function isValidApiPlatformId(id) {
  return typeof id === 'string' && API_PRESET_MAP.has(id);
}

/**
 * 获取网页跳转平台预设；未知 ID 安全回退默认网页平台（DeepSeek）。
 * @param {string} id 网页平台 ID。
 * @returns {WebAiPlatformPreset}
 */
export function getWebAiPreset(id) {
  return WEB_PRESET_MAP.get(id) || WEB_PRESET_MAP.get(DEFAULT_WEB_PLATFORM_ID);
}

/**
 * 获取 API 直连平台预设；未知 ID 安全回退默认 API 平台（DeepSeek）。
 * @param {string} id API 平台 ID。
 * @returns {ApiAiPlatformPreset}
 */
export function getApiAiPreset(id) {
  return API_PRESET_MAP.get(id) || API_PRESET_MAP.get(DEFAULT_API_PLATFORM_ID);
}

/**
 * 校验并规范化外部 URL（仅允许 http/https）。
 * @param {string} raw 原始 URL 字符串。
 * @returns {string} 合法 URL（去除首尾空白），不合法时返回空串。
 */
export function sanitizeHttpUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (!/^https?:\/\/[^\s]+$/i.test(s)) return '';
  return s;
}

/** 判断给定 API 平台（或预设对象）是否经本站零日志轻量反代转发。 */
export function isAiProxyPreset(presetOrId) {
  const preset = typeof presetOrId === 'string' ? getApiAiPreset(presetOrId) : presetOrId;
  return !!(preset && preset.useProxy === true);
}

/** 校验合法的同源 AI 反代路径（仅允许 `/api/ai-proxy/<provider>`，防止任意相对路径或穿越）。 */
const AI_PROXY_BASE_PATH_RE = /^\/api\/ai-proxy\/[a-z0-9-]+$/i;

/** 从运行时 apiBase 提取反代服务 origin；同源相对路径（如 /api/cloud）返回空串。 */
export function resolveAiProxyOrigin(apiBase) {
  const raw = String(apiBase == null ? '' : apiBase).trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  try { return new URL(raw).origin; } catch (e) { return ''; }
}

/**
 * 解析当前 API 平台的接口基础地址（去除末尾斜杠）。
 * 仅自定义平台（id === 'custom'）使用用户填写的 customBaseUrl，内置平台严格使用预设地址。
 * 反代平台在传入绝对 apiBase（如线上 https://api.774822.xyz/api/cloud）时自动拼上对应 origin，
 * 本地同源（/api/cloud）时保持相对路径 `/api/ai-proxy/<provider>`。
 * @param {ApiAiPlatformPreset|string} presetOrId API 预设对象或 ID。
 * @param {string} [customBaseUrl] 自定义接口地址。
 * @param {{ apiBase?: string }} [opts] 可选运行时参数。
 * @returns {string} 规范化后的 API 基础地址；无有效地址返回空串。
 */
export function resolveAiApiBaseUrl(presetOrId, customBaseUrl, opts) {
  const preset = typeof presetOrId === 'string' ? getApiAiPreset(presetOrId) : (presetOrId || getApiAiPreset(DEFAULT_API_PLATFORM_ID));
  if (preset.id === 'custom') {
    return sanitizeHttpUrl(customBaseUrl).replace(/\/+$/, '');
  }
  const raw = String(preset.apiBaseUrl || '').trim().replace(/\/+$/, '');
  if (preset.useProxy && AI_PROXY_BASE_PATH_RE.test(raw)) {
    const origin = resolveAiProxyOrigin(opts && opts.apiBase);
    return origin ? (origin + raw) : raw;
  }
  return sanitizeHttpUrl(raw).replace(/\/+$/, '');
}

/** URL ?q= 自动预填安全阈值：原始提示词字符数上限与编码后 URL 总长上限（兼容常见 8KB 请求行限制）。 */
const MAX_PREFILL_PROMPT_CHARS = 1800;
const MAX_PREFILL_URL_LENGTH = 8000;

/**
 * 解析网页跳转目标 URL。
 * 若平台支持 ?q= 预填且 opts.prefill 为 true，仅在原始提示词长度小于 1800 字符
 * 且编码后总长度小于 8000 字符时附加查询参数，避免超长 URL 被截断或拒收。
 * @param {WebAiPlatformPreset|string} presetOrId 网页平台预设对象或 ID。
 * @param {string} [promptText] 渲染后的提示词正文。
 * @param {{ prefill?: boolean }} [opts] 可选参数。
 * @returns {string} 目标网页 URL；无有效地址返回空串。
 */
export function resolveAiWebUrl(presetOrId, promptText, opts) {
  const preset = typeof presetOrId === 'string' ? getWebAiPreset(presetOrId) : (presetOrId || getWebAiPreset(DEFAULT_WEB_PLATFORM_ID));
  const base = sanitizeHttpUrl(preset.webUrl);
  if (!base) return '';
  if (opts && opts.prefill && preset.supportsQueryPrefill && promptText) {
    const text = String(promptText);
    if (text.length >= MAX_PREFILL_PROMPT_CHARS) return base;
    const param = preset.queryParam || 'q';
    try {
      const u = new URL(base);
      u.searchParams.set(param, text);
      const candidate = u.toString();
      if (candidate.length < MAX_PREFILL_URL_LENGTH) return candidate;
    } catch (e) {
      return base;
    }
  }
  return base;
}

/**
 * 根据平台预设与独立 profile 解析最终生效的模型名称。
 * @param {ApiAiPlatformPreset|string} presetOrId API 预设对象或 ID。
 * @param {{ modelChoice?: string, customModel?: string }} [profile] 该平台独立配置。
 * @returns {string} 生效模型名称。
 */
export function resolveAiModelFromProfile(presetOrId, profile) {
  const preset = typeof presetOrId === 'string' ? getApiAiPreset(presetOrId) : (presetOrId || getApiAiPreset(DEFAULT_API_PLATFORM_ID));
  const prof = profile && typeof profile === 'object' ? profile : {};
  const choice = String(prof.modelChoice || '').trim();
  const custom = String(prof.customModel || '').trim();
  if (preset.id === 'custom') {
    if (choice === CUSTOM_MODEL_VALUE) return custom;
    return choice || custom || '';
  }
  if (choice === CUSTOM_MODEL_VALUE) return custom || preset.defaultModel || '';
  if (choice) return choice;
  return preset.defaultModel || '';
}
