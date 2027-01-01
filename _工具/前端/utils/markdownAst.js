/**
 * 纯函数只读 Markdown AST 解析器（零 DOM 依赖、零 HTML 字符串拼接）。
 * 支持常用只读语法：
 * - 块级：标题（#～####）、段落与软换行、围栏代码块、无序列表（- / * / •）、
 *   有序列表（1.）、引用块（>）、分割线（---）、基础表格；
 * - 行内：加粗（**...**）、行内代码（`...`）、安全链接（仅放行 http:/https:/mailto: 及站内相对路径）、安全图片（仅放行 http:/https: 及站内相对路径）。
 *
 * 防误解析守卫：
 * - 不解析单下划线 _xxx_ 斜体（保护 user_id 等代码标识符）；
 * - 未闭合的 ** / ` 原样保留为纯文本（保护数学乘号 2 ** 3 等）。
 */
import { tokenizeCode } from './rich.js';

const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s\\]/;
const EXPLICIT_SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
const SAFE_RELATIVE_PATH_RE = /^(?:\/(?!\/)|\.\.?\/|[a-z0-9_-]+\/)[^\s)]*$/i;
const SAFE_HASH_LINK_RE = /^#[^\s)]+$/;
const HR_RE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
const HEADING_RE = /^ {0,3}(#{1,4})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE_OPEN_RE = /^ {0,3}```[ \t]*([a-zA-Z0-9_+-]*)[ \t]*$/;
const FENCE_CLOSE_RE = /^ {0,3}```[ \t]*$/;
const QUOTE_RE = /^ {0,3}>[ \t]?(.*)$/;
const UL_RE = /^ {0,3}[-*•][ \t]+(.+)$/;
const OL_RE = /^ {0,3}\d+\.[ \t]+(.+)$/;
const TABLE_SEP_RE = /^ {0,3}\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/;

/**
 * 追加文本节点，若前一个节点也是文本则合并，保持 AST 紧凑。
 * @param {Array<object>} out 目标节点数组。
 * @param {string} text 待追加文本。
 */
function pushText(out, text) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') last.text += text;
  else out.push({ type: 'text', text });
}

function sanitizeUrlByPolicy(rawUrl, options) {
  const s = String(rawUrl == null ? '' : rawUrl).trim();
  if (!s || CONTROL_OR_SPACE_RE.test(s) || s.startsWith('//')) return '';
  const schemeMatch = EXPLICIT_SCHEME_RE.exec(s);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (!options.allowedSchemes.includes(scheme)) return '';
    try {
      const parsed = new URL(s);
      const proto = parsed.protocol.toLowerCase();
      if (proto !== `${scheme}:`) return '';
      if (scheme === 'mailto') {
        // mailto 必须包含非空收件人且不得含 // authority
        if (s.slice(7).startsWith('//') || !parsed.pathname || !parsed.pathname.trim()) return '';
        return s;
      }
      if (!/^https?:\/\//i.test(s)) return '';
      return s;
    } catch (e) {
      return '';
    }
  }
  if (options.allowHash && SAFE_HASH_LINK_RE.test(s)) return s;
  return SAFE_RELATIVE_PATH_RE.test(s) ? s : '';
}

/**
 * 安全校验超链接地址：严格白名单仅放行 http:、https:、mailto: 及站内相对路径（拒绝 // 协议相对、javascript:/data:/vbscript: 等）。
 * @param {string} rawUrl 原始链接。
 * @returns {string} 合法 URL；不安全则返回空串。
 */
export function sanitizeMarkdownUrl(rawUrl) {
  return sanitizeUrlByPolicy(rawUrl, {
    allowedSchemes: ['http', 'https', 'mailto'],
    allowHash: true,
  });
}

/**
 * 安全校验图片地址：严格白名单仅放行 http:、https: 及站内相对路径（拒绝 // 协议相对、mailto:/javascript:/data:/vbscript: 等）。
 * @param {string} rawUrl 原始图片 URL。
 * @returns {string} 合法地址；不安全则返回空串。
 */
export function sanitizeMarkdownImageUrl(rawUrl) {
  return sanitizeUrlByPolicy(rawUrl, {
    allowedSchemes: ['http', 'https'],
    allowHash: false,
  });
}

/**
 * 解析 Markdown 行内语法（加粗、行内代码、安全链接、安全图片）。
 * - 绝不解析 `_xxx_` 斜体（保护代码标识符与填空下划线 `____`）；
 * - 兼容中文/带圈序号紧贴的加粗（如 `①**...**：`），容错闭合 `**` 前误带多余空格（如 `**...（RACI） **`）；
 * - 未闭合的 `` ` `` 或 `**` 原样保留为纯文本。
 * @param {string} input 单行文本。
 * @returns {Array<object>} 扁平行内 AST 节点列表。
 */
export function parseMarkdownInline(input) {
  const s = String(input == null ? '' : input);
  const out = [];
  let i = 0;

  while (i < s.length) {
    // 1) 行内代码：`...`（未闭合时按纯文本保留）
    if (s[i] === '`') {
      const close = s.indexOf('`', i + 1);
      if (close > i + 1) {
        out.push({ type: 'code', text: s.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
      pushText(out, '`');
      i += 1;
      continue;
    }

    // 2) 安全图片：![alt](url)
    if (s[i] === '!' && s[i + 1] === '[') {
      const mid = s.indexOf('](', i + 2);
      if (mid > i + 2) {
        const close = s.indexOf(')', mid + 2);
        if (close > mid + 2) {
          const alt = s.slice(i + 2, mid);
          const src = sanitizeMarkdownImageUrl(s.slice(mid + 2, close));
          if (src) {
            out.push({ type: 'image', alt, src });
            i = close + 1;
            continue;
          }
          pushText(out, s.slice(i, close + 1));
          i = close + 1;
          continue;
        }
      }
      pushText(out, '!');
      i += 1;
      continue;
    }

    // 3) 加粗：**...**（兼容中文/序号紧贴及闭合 ** 前误带空格；仅两侧同时为空白时视为乘方运算符）
    if (s[i] === '*' && s[i + 1] === '*') {
      const close = s.indexOf('**', i + 2);
      if (close > i + 2) {
        const inner = s.slice(i + 2, close);
        const trimmed = inner.trim();
        const mathLike = /^\s/.test(inner) && /\s$/.test(inner);
        if (trimmed && !mathLike) {
          out.push({ type: 'strong', nodes: parseMarkdownInline(trimmed) });
          i = close + 2;
          continue;
        }
      }
      pushText(out, '**');
      i += 2;
      continue;
    }

    // 4) 链接：[label](url)（仅安全放行 http:// 与 https://）
    if (s[i] === '[') {
      const mid = s.indexOf('](', i + 1);
      if (mid > i + 1) {
        const close = s.indexOf(')', mid + 2);
        if (close > mid + 2) {
          const label = s.slice(i + 1, mid);
          const rawUrl = s.slice(mid + 2, close);
          const href = sanitizeMarkdownUrl(rawUrl);
          if (href) {
            out.push({ type: 'link', text: label, href });
            i = close + 1;
            continue;
          }
          // 危险或非 http(s) 协议（如 javascript:）降级为纯文本原样显示，绝不生成 <a>
          pushText(out, s.slice(i, close + 1));
          i = close + 1;
          continue;
        }
      }
      pushText(out, '[');
      i += 1;
      continue;
    }

    // 5) 普通字符（单次推进到下一个特殊触发符）
    let next = i + 1;
    while (next < s.length && s[next] !== '`' && s[next] !== '*' && s[next] !== '[' && s[next] !== '!') {
      next += 1;
    }
    pushText(out, s.slice(i, next));
    i = next;
  }

  return out;
}

/**
 * 拆分 Markdown 表格单行单元格（忽略首尾可选竖线）。
 * @param {string} line 表格行文本。
 * @returns {string[]} 单元格文本数组。
 */
function splitTableRow(line) {
  let trimmed = String(line || '').trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map(cell => cell.trim());
}

/**
 * 判断某一行是否开启一个非段落块级元素（用于结束当前段落累积）。
 * @param {string[]} lines 全部行。
 * @param {number} idx 当前行下标。
 * @returns {boolean}
 */
function isBlockStart(lines, idx) {
  const line = lines[idx];
  if (!line.trim()) return true;
  if (FENCE_OPEN_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (UL_RE.test(line)) return true;
  if (OL_RE.test(line)) return true;
  if (line.includes('|') && idx + 1 < lines.length && TABLE_SEP_RE.test(lines[idx + 1])) return true;
  return false;
}

/**
 * 将只读 Markdown 文本解析为块级 AST 数组。
 * 支持未闭合围栏代码块（便于 SSE 流式输出期间实时渲染）。
 * @param {string} source 原始 Markdown 字符串。
 * @returns {Array<object>} 块级 AST 节点列表。
 */
export function parseMarkdownBlocks(source) {
  const normalized = String(source == null ? '' : source).replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];
  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 跳过纯空行
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 1) 围栏代码块（支持流式未闭合）
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const lang = String(fenceMatch[1] || '').toLowerCase();
      const codeLines = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && FENCE_CLOSE_RE.test(lines[i])) i += 1;
      const code = codeLines.join('\n');
      const isPy = !lang || lang === 'python' || lang === 'py';
      blocks.push({
        type: 'code',
        lang,
        tokens: isPy ? tokenizeCode(code) : null,
        raw: code,
      });
      continue;
    }

    // 2) 分割线
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // 3) 标题（# ～ ####）
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        nodes: parseMarkdownInline(headingMatch[2]),
      });
      i += 1;
      continue;
    }

    // 4) 基础表格（表头 + 分隔行 + 若干数据行）
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const headers = splitTableRow(line).map(cell => parseMarkdownInline(cell));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const rawCells = splitTableRow(lines[i]);
        // 按表头列数对齐，避免缺失列导致错位
        const aligned = headers.map((_, colIdx) => parseMarkdownInline(rawCells[colIdx] || ''));
        rows.push(aligned);
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // 5) 引用块
    if (QUOTE_RE.test(line)) {
      const quoteLines = [];
      while (i < lines.length) {
        const qm = QUOTE_RE.exec(lines[i]);
        if (!qm) break;
        quoteLines.push(parseMarkdownInline(qm[1]));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // 6) 无序列表（- / * / •）
    if (UL_RE.test(line)) {
      const items = [];
      while (i < lines.length) {
        const um = UL_RE.exec(lines[i]);
        if (!um) break;
        items.push(parseMarkdownInline(um[1]));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 7) 有序列表（1.）
    if (OL_RE.test(line)) {
      const items = [];
      while (i < lines.length) {
        const om = OL_RE.exec(lines[i]);
        if (!om) break;
        items.push(parseMarkdownInline(om[1]));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 8) 普通段落（合并连续非空普通行，保留软换行）
    const paraLines = [];
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(parseMarkdownInline(lines[i]));
      i += 1;
    }
    if (paraLines.length) {
      blocks.push({ type: 'paragraph', lines: paraLines });
    } else {
      // 安全兜底，防止异常行死循环
      blocks.push({ type: 'paragraph', lines: [parseMarkdownInline(line)] });
      i += 1;
    }
  }

  return blocks;
}
