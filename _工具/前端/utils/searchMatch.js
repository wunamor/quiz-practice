/**
 * 公共多关键词搜索匹配工具：
 * - 按半角/全角空白字符切分为小写词元；
 * - 支持单字段或字段数组，顺序无关、不区分大小写的 AND 匹配。
 */

const WHITESPACE_SPLIT_RE = /[\s\u3000]+/;

/**
 * 将搜索词按半角/全角空白字符切分为非空小写词元数组。
 * @param {unknown} query 原始搜索字符串。
 * @returns {string[]} 规范化后的词元数组。
 */
export function tokenizeQuery(query) {
  const raw = query == null ? '' : String(query);
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return [];
  return trimmed.split(WHITESPACE_SPLIT_RE).filter(Boolean);
}

/**
 * 判断目标文本（单个字符串或字符串数组）是否命中查询词中的每一个词元（AND、顺序无关、忽略大小写）。
 * @param {unknown} targets 目标字符串或字符串数组。
 * @param {unknown} query 原始搜索字符串。
 * @returns {boolean} 词元为空时返回 true；否则每个词元均至少出现在一个目标字段中时返回 true。
 */
export function matchesKeywords(targets, query) {
  const tokens = tokenizeQuery(query);
  if (!tokens.length) return true;
  const list = (Array.isArray(targets) ? targets : [targets])
    .filter(item => item != null)
    .map(item => String(item).toLowerCase());
  if (!list.length) return false;
  return tokens.every(tok => list.some(text => text.includes(tok)));
}
