/**
 * AI 站内问答本地 LRU 对话缓存模块（仅存本机 localStorage）。
 * 隐私与同步隔离约定：
 * - 使用独立键 `xxtquiz::ai-chat-cache`，与 `xxtquiz::ai-secrets` 一样，
 *   绝不写入 st、本地快照、进度备份导出/导入或云端同步请求体。
 * - 按 `${subjectId}::${questionId}` 隔离每道题的对话历史，避免跨科目串题。
 * - 最多保留最近活跃的 MAX_ITEMS（30）道题；命中读取或更新写入均刷新 updatedAt，超限自动淘汰最久未使用条目。
 * - 仅持久化有效的完成消息（至少包含一条非空 assistant 回复，自动剥离空占位与末尾未完成提问）。
 * - 所有 localStorage 读取、JSON 解析与写入均做 try/catch 保护；遇 QuotaExceededError 自动逐步淘汰最旧条目后重试。
 */
import { AI_CHAT_CACHE_KEY } from './constants.js';

export { AI_CHAT_CACHE_KEY };

/** 本地 LRU 缓存最大保留题目数。 */
export const MAX_ITEMS = 30;
/** 缓存结构版本号。 */
const CACHE_VERSION = 1;

/**
 * 构造按科目与题号隔离的缓存键。
 * @param {string} subjectId 科目稳定 key（缺省回退 `'default'`）。
 * @param {string|number} questionId 题目 ID。
 * @returns {string} `${subjectId}::${questionId}`；无 questionId 时返回空串。
 */
export function makeAiChatCacheKey(subjectId, questionId) {
  const qid = questionId == null ? '' : String(questionId).trim();
  if (!qid) return '';
  const sid = String(subjectId == null ? '' : subjectId).trim() || 'default';
  return `${sid}::${qid}`;
}

/**
 * 判断错误是否为浏览器存储配额超限异常（兼容 Chromium / Firefox / Safari）。
 * @param {unknown} err 捕获的异常对象。
 * @returns {boolean}
 */
function isQuotaExceededError(err) {
  if (!err || typeof err !== 'object') return false;
  const e = /** @type {{ name?: string, code?: number }} */ (err);
  return e.name === 'QuotaExceededError'
    || e.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || e.code === 22
    || e.code === 1014;
}

/**
 * 过滤并规范化待持久化的消息列表：
 * - 仅保留 `user` / `assistant` 角色且含非空文本的消息；
 * - 去掉末尾尚未获得有效 assistant 回复的悬空 `user` 提问（如请求失败占位）；
 * - 若过滤后没有任何有效的 `assistant` 回复，返回空数组（不落盘）。
 * @param {Array<object>} rawMessages 原始消息列表。
 * @returns {Array<{ id: string, role: 'user'|'assistant', content: string, isInitial?: boolean, hasQuestionContext?: boolean, status?: 'stopped', providerId?: string, providerLabel?: string, model?: string }>}
 */
export function sanitizeCacheMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  const cleaned = [];
  rawMessages.forEach((m, idx) => {
    if (!m || typeof m !== 'object') return;
    const role = m.role === 'user' || m.role === 'assistant' ? m.role : '';
    const content = typeof m.content === 'string' ? m.content : '';
    if (!role || !content.trim()) return;
    const item = {
      id: typeof m.id === 'string' && m.id ? m.id : `${role[0]}-${idx}`,
      role,
      content,
    };
    if (m.isInitial) item.isInitial = true;
    if (m.hasQuestionContext) item.hasQuestionContext = true;
    if (role === 'assistant') {
      if (typeof m.providerId === 'string' && m.providerId.trim()) item.providerId = m.providerId.trim();
      if (typeof m.providerLabel === 'string' && m.providerLabel.trim()) item.providerLabel = m.providerLabel.trim();
      if (typeof m.model === 'string' && m.model.trim()) item.model = m.model.trim();
      if (m.status === 'stopped') item.status = 'stopped';
    }
    cleaned.push(item);
  });
  // 移除末尾尚未得到有效回复的 user 消息，避免把中断/报错态残缺轮次写进缓存。
  while (cleaned.length && cleaned[cleaned.length - 1].role === 'user') {
    cleaned.pop();
  }
  const hasAssistant = cleaned.some(m => m.role === 'assistant');
  return hasAssistant ? cleaned : [];
}

/**
 * 安全读取 localStorage 中的完整缓存映射；数据损坏或非合法结构时回退为空对象。
 * @returns {Record<string, { messages: Array<object>, updatedAt: number, provider: string, model: string }>}
 */
function readRawItems() {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(AI_CHAT_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const srcItems = parsed.items && typeof parsed.items === 'object' && !Array.isArray(parsed.items)
      ? parsed.items
      : {};
    const out = {};
    Object.keys(srcItems).forEach(key => {
      const entry = srcItems[key];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
      const messages = sanitizeCacheMessages(entry.messages);
      if (!messages.length) return;
      const updatedAt = Number(entry.updatedAt);
      out[key] = {
        messages,
        updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 1,
        provider: typeof entry.provider === 'string' ? entry.provider : '',
        model: typeof entry.model === 'string' ? entry.model : '',
      };
    });
    return out;
  } catch (e) {
    return {};
  }
}

/**
 * 生成单调递增时间戳，保证同一毫秒内连续读写时 LRU 淘汰顺序依然严格确定。
 * @param {Record<string, { updatedAt: number }>} items 当前缓存项集合。
 * @param {number} [now] 可选外部注入时间戳（默认 Date.now()）。
 * @returns {number}
 */
function nextMonotonicTimestamp(items, now) {
  const base = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  let maxTs = 0;
  Object.keys(items || {}).forEach(k => {
    const ts = Number(items[k] && items[k].updatedAt) || 0;
    if (ts > maxTs) maxTs = ts;
  });
  return base > maxTs ? base : maxTs + 1;
}

/**
 * 按 updatedAt 升序（最久未使用优先）返回键名列表。
 * @param {Record<string, { updatedAt: number }>} items 缓存映射。
 * @returns {string[]}
 */
function keysByOldest(items) {
  return Object.keys(items).sort((a, b) => (items[a].updatedAt || 0) - (items[b].updatedAt || 0));
}

/**
 * 将缓存映射按 MAX_ITEMS 裁剪后安全写回 localStorage；
 * 若遇到 QuotaExceededError，自动逐步淘汰最旧条目并重试，绝不向外抛错。
 * @param {Record<string, { messages: Array<object>, updatedAt: number, provider: string, model: string }>} items 待写入映射。
 * @param {number} [maxItems] 最大条数上限。
 * @returns {boolean} 是否写入成功。
 */
function writeRawItems(items, maxItems = MAX_ITEMS) {
  if (typeof localStorage === 'undefined') return false;
  const limit = Math.max(1, Number(maxItems) || MAX_ITEMS);
  const copy = Object.assign({}, items);
  // 1) 超出容量上限时优先淘汰最久未使用条目。
  const ordered = keysByOldest(copy);
  while (ordered.length > limit) {
    const oldestKey = ordered.shift();
    delete copy[oldestKey];
  }
  const remainingKeys = Object.keys(copy);
  if (!remainingKeys.length) {
    try { localStorage.removeItem(AI_CHAT_CACHE_KEY); return true; } catch (e) { return false; }
  }
  // 2) 写入时若遇配额不足，按最旧顺序逐条淘汰后重试。
  const evictOrder = keysByOldest(copy);
  while (true) {
    try {
      const payload = JSON.stringify({ version: CACHE_VERSION, items: copy });
      localStorage.setItem(AI_CHAT_CACHE_KEY, payload);
      return true;
    } catch (err) {
      if (!isQuotaExceededError(err) || !evictOrder.length) return false;
      const oldestKey = evictOrder.shift();
      delete copy[oldestKey];
      if (!Object.keys(copy).length) {
        try { localStorage.removeItem(AI_CHAT_CACHE_KEY); } catch (e) { /* 忽略 */ }
        return false;
      }
    }
  }
}

/**
 * 按缓存键读取某道题的 AI 对话历史；命中时自动刷新 updatedAt（LRU 置新）。
 * @param {string} key `${subjectId}::${questionId}` 缓存键。
 * @param {{ now?: number }} [opts] 可选时间参数。
 * @returns {{ messages: Array<object>, updatedAt: number, provider: string, model: string } | null}
 */
export function getAiChatCache(key, opts) {
  const k = String(key == null ? '' : key).trim();
  if (!k) return null;
  const items = readRawItems();
  const hit = items[k];
  if (!hit) return null;
  const nextTs = nextMonotonicTimestamp(items, opts && opts.now);
  items[k] = Object.assign({}, hit, { updatedAt: nextTs });
  writeRawItems(items);
  return {
    messages: hit.messages.map(m => Object.assign({}, m)),
    updatedAt: nextTs,
    provider: hit.provider || '',
    model: hit.model || '',
  };
}

/**
 * 写入或更新某道题的 AI 对话缓存，刷新 updatedAt 并在超出 MAX_ITEMS 时淘汰最旧条目。
 * 仅在过滤后存在有效完成消息（含非空 assistant 回复）时落盘。
 * @param {string} key `${subjectId}::${questionId}` 缓存键。
 * @param {Array<object>} messages 对话消息数组。
 * @param {{ provider?: string, model?: string, now?: number, maxItems?: number }} [meta] 元信息与选项。
 * @returns {boolean} 是否实际写入成功。
 */
export function setAiChatCache(key, messages, meta) {
  const k = String(key == null ? '' : key).trim();
  if (!k) return false;
  const cleaned = sanitizeCacheMessages(messages);
  if (!cleaned.length) return false;
  const options = meta || {};
  const items = readRawItems();
  const nextTs = nextMonotonicTimestamp(items, options.now);
  items[k] = {
    messages: cleaned,
    updatedAt: nextTs,
    provider: typeof options.provider === 'string' ? options.provider : '',
    model: typeof options.model === 'string' ? options.model : '',
  };
  return writeRawItems(items, options.maxItems);
}

/**
 * 删除指定题目的本地 AI 对话缓存条目。
 * @param {string} key `${subjectId}::${questionId}` 缓存键。
 * @returns {boolean}
 */
export function deleteAiChatCache(key) {
  const k = String(key == null ? '' : key).trim();
  if (!k) return false;
  const items = readRawItems();
  if (!Object.prototype.hasOwnProperty.call(items, k)) return true;
  delete items[k];
  return writeRawItems(items);
}

/**
 * 清空全部本地 AI 对话缓存。
 * @returns {boolean}
 */
export function clearAiChatCache() {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.removeItem(AI_CHAT_CACHE_KEY);
    return true;
  } catch (e) {
    return false;
  }
}
