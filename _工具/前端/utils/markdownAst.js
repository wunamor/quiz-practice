/**
 * 纯函数只读 Markdown AST 解析器（零 DOM 依赖、零 HTML 字符串拼接）。
 * 支持常用只读语法：
 * - 块级：标题（#～####）、段落与软换行、围栏代码块、块级数学公式（$$...$$ / \[...\]）、
 *   无序列表（- / * / •）、有序列表（1.）、引用块（>）、分割线（---）、基础表格；
 * - 行内：加粗（**...**）、斜体（*...*）、行内代码（`...`）、行内数学公式（$...$ / \(...\)）、
 *   安全链接（仅放行 http:/https:/mailto: 及站内相对路径）、安全图片（仅放行 http:/https: 及站内相对路径）。
 *
 * 防误解析守卫：
 * - 不解析单下划线 _xxx_ 斜体（保护 user_id 等代码标识符）；
 * - 未闭合的 ** / ` / $ / $$ / \( / \[ 原样保留为纯文本（保护数学乘号 2 ** 3 与流式输出）；
 * - 行内 $...$ 不跨行、左 $ 后非空白、右 $ 前非空白且右 $ 后不紧跟数字，避免误伤 $10 to $20 等价格。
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
const OL_RE = /^ {0,3}(\d+)\.[ \t]+(.+)$/;
const TABLE_SEP_RE = /^ {0,3}\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/;
const MAX_NEST_DEPTH = 6;

const BLOCK_DOLLAR_OPEN_RE = /^ {0,3}\$\$(.*)$/;
const BLOCK_BRACKET_OPEN_RE = /^ {0,3}\\\[(.*)$/;

const LATEX_SYMBOL_MAP = Object.freeze({
  '\\rightarrow': '→',
  '\\to': '→',
  '\\leftarrow': '←',
  '\\Rightarrow': '⇒',
  '\\Leftarrow': '⇐',
  '\\leftrightarrow': '↔',
  '\\Leftrightarrow': '⇔',
  '\\times': '×',
  '\\div': '÷',
  '\\pm': '±',
  '\\le': '≤',
  '\\leq': '≤',
  '\\ge': '≥',
  '\\geq': '≥',
  '\\neq': '≠',
  '\\ne': '≠',
  '\\approx': '≈',
});

/**
 * 判断下标处字符是否被奇数个反斜杠转义。
 * @param {string} s 源字符串。
 * @param {number} idx 目标字符下标。
 * @returns {boolean}
 */
function isEscapedAt(s, idx) {
  let backslashes = 0;
  let k = idx - 1;
  while (k >= 0 && s[k] === '\\') {
    backslashes += 1;
    k -= 1;
  }
  return (backslashes % 2) === 1;
}

/**
 * 构造行内数学公式 AST 节点（常见单一符号附带 Unicode 回退文案，便于懒加载完成前平滑显示）。
 * @param {string} expr 去首尾空白后的 LaTeX 表达式。
 * @param {string} raw 原始含定界符文本。
 * @returns {object}
 */
function makeInlineMathNode(expr, raw) {
  const node = { type: 'math', expr, raw };
  if (Object.prototype.hasOwnProperty.call(LATEX_SYMBOL_MAP, expr)) {
    node.fallback = LATEX_SYMBOL_MAP[expr];
  }
  return node;
}

/**
 * 查找行内单美元公式 `$...$` 的合法闭合位置：
 * - 不跨行、不跨越反引号行内代码、未转义；
 * - 遇到不满足闭合条件（前有空白、后跟数字或另一个 `$`）的未转义 `$` 时立即中止，防止价格 `$10` 跨段误配后续公式；
 * - 闭合 `$` 前须非空白，后须不紧跟数字或另一个 `$`。
 * @param {string} s 单行文本。
 * @param {number} openIdx 开 `$` 下标。
 * @returns {number} 合法闭合 `$` 下标；未找到返回 -1。
 */
function findInlineDollarClose(s, openIdx) {
  for (let j = openIdx + 1; j < s.length; j += 1) {
    if (s[j] === '\n' || s[j] === '`') return -1;
    if (s[j] === '$' && !isEscapedAt(s, j)) {
      if (j === openIdx + 1) return -1;
      if (/\s/.test(s[j - 1])) return -1;
      const after = s[j + 1];
      if (after === '$' || (after && /\d/.test(after))) return -1;
      return s.slice(openIdx + 1, j).trim() ? j : -1;
    }
  }
  return -1;
}

/**
 * 查找行内双字符定界公式（`$$...$$` 或 `\(...\)`）的未转义闭合下标。
 * @param {string} s 单行文本。
 * @param {number} start 起始搜索下标。
 * @param {string} closeToken 闭合标记（`$$` 或 `\)`）。
 * @returns {number}
 */
function findUnescapedToken(s, start, closeToken) {
  let pos = start;
  while (pos < s.length) {
    const idx = s.indexOf(closeToken, pos);
    if (idx < 0) return -1;
    if (!isEscapedAt(s, idx)) return idx;
    pos = idx + 1;
  }
  return -1;
}

/**
 * 尝试在块级行数组中解析单行或多行块级公式（`$$...$$` 或 `\[...\]`）。
 * 流式尚未闭合时返回 null，交由段落逻辑原样显示文本，绝不吞掉后续内容。
 * @param {string[]} lines 全部行。
 * @param {number} startIdx 起始行下标。
 * @returns {{ block: object, nextIdx: number } | null}
 */
function parseBlockMath(lines, startIdx) {
  const line = lines[startIdx];
  let closeRe;
  let openMatch = BLOCK_DOLLAR_OPEN_RE.exec(line);
  if (openMatch) {
    closeRe = /^(.*?)\$\$[ \t]*$/;
  } else {
    openMatch = BLOCK_BRACKET_OPEN_RE.exec(line);
    if (!openMatch) return null;
    closeRe = /^(.*?)\\\][ \t]*$/;
  }

  const rest = openMatch[1];
  const singleClose = closeRe.exec(rest);
  if (singleClose) {
    const expr = singleClose[1].trim();
    if (!expr) return null;
    return {
      block: { type: 'mathBlock', expr, raw: line.trim() },
      nextIdx: startIdx + 1,
    };
  }

  for (let j = startIdx + 1; j < lines.length; j += 1) {
    const m = closeRe.exec(lines[j]);
    if (m) {
      const innerParts = [];
      if (rest.trim()) innerParts.push(rest);
      for (let k = startIdx + 1; k < j; k += 1) innerParts.push(lines[k]);
      if (m[1].trim()) innerParts.push(m[1]);
      const expr = innerParts.join('\n').trim();
      if (!expr) return null;
      return {
        block: { type: 'mathBlock', expr, raw: lines.slice(startIdx, j + 1).join('\n') },
        nextIdx: j + 1,
      };
    }
  }
  return null;
}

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
 * 查找单星号斜体的闭合位置（跳过行内代码段与成对双星号 `**`，避免误切分嵌套加粗或代码中的 `*`）。
 * @param {string} s 源字符串。
 * @param {number} openIdx 开星号下标。
 * @returns {number} 合法闭合单星号下标；未找到返回 -1。
 */
function findItalicClose(s, openIdx) {
  let j = openIdx + 1;
  while (j < s.length) {
    if (s[j] === '`') {
      const codeClose = s.indexOf('`', j + 1);
      if (codeClose > j) {
        j = codeClose + 1;
        continue;
      }
      return -1;
    }
    if (s[j] === '*') {
      if (s[j + 1] === '*') {
        // 跳过整段连续星号（** / *** 等），避免误把粗体或粗斜体分隔符拆成单星号闭合符
        while (j < s.length && s[j] === '*') j += 1;
        continue;
      }
      if (j > openIdx + 1 && !/\s/.test(s[j - 1])) {
        return j;
      }
    }
    j += 1;
  }
  return -1;
}

/**
 * 解析 Markdown 行内语法（加粗、斜体、粗斜体、行内代码、安全链接、安全图片）。
 * - 绝不解析 `_xxx_` 斜体（保护代码标识符与填空下划线 `____`）；
 * - 兼容中文/带圈序号紧贴的加粗（如 `①**...**：`），容错闭合 `**` 前误带多余空格（如 `**...（RACI） **`）；
 * - 单星号 `*...*` 仅在开星号后、闭星号前均为非空白字符时解析，保护 `2 * 3` 乘法表达式；
 * - 未闭合的 `` ` ``、`*` 或 `**` 原样保留为纯文本。
 * @param {string} input 单行文本。
 * @returns {Array<object>} 扁平行内 AST 节点列表。
 */
export function parseMarkdownInline(input) {
  const s = String(input == null ? '' : input);
  const out = [];
  let i = 0;

  while (i < s.length) {
    // 1) 行内代码：`...`（未闭合时按纯文本保留；优先处理以保护代码中的 $ / * 等）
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

    // 1.2) 转义美元符 \$ -> 普通 $
    if (s[i] === '\\' && s[i + 1] === '$') {
      pushText(out, '$');
      i += 2;
      continue;
    }

    // 1.3) 行内 \(...\) 数学公式
    if (s[i] === '\\' && s[i + 1] === '(') {
      const close = findUnescapedToken(s, i + 2, '\\)');
      if (close > i + 2) {
        const inner = s.slice(i + 2, close).trim();
        if (inner) {
          out.push(makeInlineMathNode(inner, s.slice(i, close + 2)));
          i = close + 2;
          continue;
        }
      }
      pushText(out, '\\(');
      i += 2;
      continue;
    }

    // 1.4) 行内 $$...$$ 数学公式（兼容列表项或句内嵌入单行双美元公式）
    if (s[i] === '$' && s[i + 1] === '$') {
      const close = findUnescapedToken(s, i + 2, '$$');
      if (close > i + 2) {
        const inner = s.slice(i + 2, close).trim();
        if (inner) {
          out.push(makeInlineMathNode(inner, s.slice(i, close + 2)));
          i = close + 2;
          continue;
        }
      }
      pushText(out, '$$');
      i += 2;
      continue;
    }

    // 1.5) 行内 $...$ 数学公式（防误伤：左 $ 后非空白、右 $ 前非空白、右 $ 后不紧跟数字、不跨行）
    if (s[i] === '$') {
      if (s[i + 1] && !/\s/.test(s[i + 1])) {
        const close = findInlineDollarClose(s, i);
        if (close > i + 1) {
          const inner = s.slice(i + 1, close).trim();
          if (inner) {
            out.push(makeInlineMathNode(inner, s.slice(i, close + 1)));
            i = close + 1;
            continue;
          }
        }
      }
      pushText(out, '$');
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

    // 3) 粗斜体：***...***
    if (s[i] === '*' && s[i + 1] === '*' && s[i + 2] === '*') {
      const close = s.indexOf('***', i + 3);
      if (close > i + 3) {
        const inner = s.slice(i + 3, close);
        if (inner.trim() && !/^\s/.test(inner) && !/\s$/.test(inner)) {
          out.push({
            type: 'strong',
            nodes: [{ type: 'em', nodes: parseMarkdownInline(inner) }],
          });
          i = close + 3;
          continue;
        }
      }
      pushText(out, '***');
      i += 3;
      continue;
    }

    // 4) 加粗：**...**（兼容中文/序号紧贴及闭合 ** 前误带空格；仅两侧同时为空白时视为乘方运算符）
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

    // 5) 斜体：*...*（开星号后、闭星号前须为非空白字符，保护 `2 * 3` 乘法表达式与未闭合 `*`）
    if (s[i] === '*' && s[i + 1] && !/\s/.test(s[i + 1])) {
      const close = findItalicClose(s, i);
      if (close > i + 1) {
        const inner = s.slice(i + 1, close);
        if (inner.trim()) {
          out.push({ type: 'em', nodes: parseMarkdownInline(inner) });
          i = close + 1;
          continue;
        }
      }
      pushText(out, '*');
      i += 1;
      continue;
    }

    // 6) 链接：[label](url)（仅安全放行 http:// 与 https://）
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
    while (next < s.length && s[next] !== '`' && s[next] !== '$' && s[next] !== '\\' && s[next] !== '*' && s[next] !== '[' && s[next] !== '!') {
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
  if (parseBlockMath(lines, idx)) return true;
  if (HR_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (UL_RE.test(line)) return true;
  if (OL_RE.test(line)) return true;
  if (line.includes('|') && idx + 1 < lines.length && TABLE_SEP_RE.test(lines[idx + 1])) return true;
  return false;
}

/**
 * 计算行的前导缩进宽度（空格计 1，Tab 计 4）。
 * @param {string} line 单行文本。
 * @returns {number}
 */
function measureIndent(line) {
  let width = 0;
  for (let idx = 0; idx < line.length; idx += 1) {
    const ch = line[idx];
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4;
    else break;
  }
  return width;
}

/**
 * 从单行开头剥离指定列宽的缩进（保留剩余文本）。
 * @param {string} line 单行文本。
 * @param {number} count 待剥离缩进宽度。
 * @returns {string}
 */
function stripIndent(line, count) {
  let removed = 0;
  let idx = 0;
  while (idx < line.length && removed < count) {
    const ch = line[idx];
    if (ch === ' ') {
      removed += 1;
      idx += 1;
    } else if (ch === '\t') {
      removed += 4;
      idx += 1;
    } else {
      break;
    }
  }
  return line.slice(idx);
}

/**
 * 剥离一组子块的公共最小前导缩进并递归解析为块级 AST。
 * @param {string[]} childLines 原始缩进子行。
 * @param {number} depth 当前递归深度。
 * @returns {Array<object>}
 */
function parseIndentedChildren(childLines, depth) {
  if (!childLines.length) return [];
  let minIndent = Infinity;
  childLines.forEach(cl => {
    if (!cl.trim()) return;
    const ind = measureIndent(cl);
    if (ind < minIndent) minIndent = ind;
  });
  if (!Number.isFinite(minIndent)) return [];
  const dedented = childLines.map(cl => (cl.trim() ? stripIndent(cl, minIndent) : ''));
  if (depth >= MAX_NEST_DEPTH) {
    return dedented
      .filter(dl => dl.trim())
      .map(dl => ({ type: 'paragraph', lines: [parseMarkdownInline(dl)] }));
  }
  return parseBlocksFromLines(dedented, depth + 1);
}

/**
 * 解析一个无序或有序列表块，支持列表项下方 2–4+ 空格缩进的嵌套子列表与缩进引用块。
 * @param {string[]} lines 全部行。
 * @param {number} startIdx 列表首行下标。
 * @param {'ul'|'ol'} kind 列表类型。
 * @param {number} depth 当前递归深度。
 * @returns {{ block: object, nextIdx: number }}
 */
function parseListBlock(lines, startIdx, kind, depth) {
  const matcher = kind === 'ul' ? UL_RE : OL_RE;
  const baseIndent = measureIndent(lines[startIdx]);
  const firstMatch = matcher.exec(lines[startIdx]);
  const parsedStart = kind === 'ol' && firstMatch ? parseInt(firstMatch[1], 10) : 1;
  const start = Number.isFinite(parsedStart) && parsedStart >= 0 ? parsedStart : 1;

  const items = [];
  let i = startIdx;

  while (i < lines.length) {
    const curLine = lines[i];
    if (!curLine.trim()) break;
    const curIndent = measureIndent(curLine);
    if (curIndent !== baseIndent) break;
    const m = matcher.exec(curLine);
    if (!m) break;

    const itemText = kind === 'ul' ? m[1] : m[2];
    const itemNodes = parseMarkdownInline(itemText);
    i += 1;

    // 收集该列表项下方缩进（至少比当前层深 2 个空格）的子行，支持嵌套子列表与缩进引用块
    const childLines = [];
    while (i < lines.length) {
      const nextLine = lines[i];
      if (!nextLine.trim()) {
        // 前瞻空行后是否仍是当前列表项的缩进子行
        let k = i + 1;
        while (k < lines.length && !lines[k].trim()) k += 1;
        if (k < lines.length && measureIndent(lines[k]) >= baseIndent + 2) {
          childLines.push('');
          i += 1;
          continue;
        }
        break;
      }
      if (measureIndent(nextLine) >= baseIndent + 2) {
        childLines.push(nextLine);
        i += 1;
        continue;
      }
      break;
    }

    const children = parseIndentedChildren(childLines, depth);
    items.push({ nodes: itemNodes, children });
  }

  const block = kind === 'ol'
    ? { type: 'ol', start, items }
    : { type: 'ul', items };
  return { block, nextIdx: i };
}

/**
 * 内部递归块级解析函数。
 * @param {string[]} lines 已按 \n 切分的行数组。
 * @param {number} depth 当前递归深度。
 * @returns {Array<object>}
 */
function parseBlocksFromLines(lines, depth) {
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

    // 1.5) 块级数学公式（单行/多行 $$...$$ 与 \[...\]；未闭合流式公式交由段落原样显示）
    const mathBlock = parseBlockMath(lines, i);
    if (mathBlock) {
      blocks.push(mathBlock.block);
      i = mathBlock.nextIdx;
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

    // 6) 无序列表（- / * / •，支持缩进嵌套子列表与缩进引用块）
    if (UL_RE.test(line)) {
      const parsed = parseListBlock(lines, i, 'ul', depth);
      blocks.push(parsed.block);
      i = parsed.nextIdx;
      continue;
    }

    // 7) 有序列表（保留起始序号供 <ol start> 使用，支持缩进嵌套子列表与缩进引用块）
    if (OL_RE.test(line)) {
      const parsed = parseListBlock(lines, i, 'ol', depth);
      blocks.push(parsed.block);
      i = parsed.nextIdx;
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

/**
 * 将只读 Markdown 文本解析为块级 AST 数组。
 * 支持未闭合围栏代码块（便于 SSE 流式输出期间实时渲染）、列表嵌套子块与常见行内 LaTeX 符号美化。
 * @param {string} source 原始 Markdown 字符串。
 * @returns {Array<object>} 块级 AST 节点列表。
 */
export function parseMarkdownBlocks(source) {
  const normalized = String(source == null ? '' : source).replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];
  return parseBlocksFromLines(normalized.split('\n'), 0);
}
