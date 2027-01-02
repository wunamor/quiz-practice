// Anki 风格逐词对照工具：用于简答/翻译题显示答案后自动标出正确、误写、缺失位置。
// 只产纯结构化视图数据（无 HTML 字符串），最终交由 Vue 模板转义渲染；不参与自动判分。

const TOKEN_RE = /([A-Za-z0-9]+(?:['\u2019-][A-Za-z0-9]+)*)|([\u4e00-\u9fff])|(\s+)|([^\s])/g;
const MAX_DP_CELLS = 40000;
const COMPACT_CJK_REF_MAX_LEN = 80;
const COMPACT_CJK_USER_MAX_LEN = 120;

/**
 * 判断某道简答/英语默写题在紧凑参考面板（如 AI 弹窗右侧栏）中是否适合开启逐词高亮：
 * - 沿用主答题页仅针对 `type === 'short'` 且双方非空的触发规则；
 * - 英语科目或以英文单词为主的句子直接开启；
 * - 中文为主的简答题仅在短句阈值内且不含多段换行论述时开启，避免长篇论述题满屏花眼。
 * @param {object} q 题目对象。
 * @param {string} userAnswer 用户作答文本。
 * @param {string} reference 参考答案文本。
 * @param {string} [subjectKey] 科目稳定 key。
 * @returns {boolean}
 */
export function shouldShowCompactAnswerDiff(q, userAnswer, reference, subjectKey = '') {
  if (!q || q.type !== 'short') return false;
  const userTrim = String(userAnswer == null ? '' : userAnswer).trim();
  const refTrim = String(reference == null ? '' : reference).trim();
  if (!userTrim || !refTrim) return false;
  if (subjectKey === 'english') return true;
  const latinMatches = refTrim.match(/[A-Za-z]/g) || [];
  const cjkMatches = refTrim.match(/[\u4e00-\u9fff]/g) || [];
  if (latinMatches.length > 0 && latinMatches.length >= cjkMatches.length) {
    return true;
  }
  if (/\n\s*\n/.test(refTrim) || /\n\s*\n/.test(userTrim)) {
    return false;
  }
  return refTrim.length <= COMPACT_CJK_REF_MAX_LEN && userTrim.length <= COMPACT_CJK_USER_MAX_LEN;
}

function normalizeQuote(s) {
  return String(s == null ? '' : s).replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
}

function isWordLike(token) {
  return /^[A-Za-z0-9]/.test(token);
}

function isCjk(token) {
  return /^[\u4e00-\u9fff]$/.test(token);
}

export function tokenizeForDiff(text) {
  const src = normalizeQuote(text);
  const out = [];
  let pendingSpace = false;
  TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_RE.exec(src)) !== null) {
    if (m[3]) {
      pendingSpace = true;
      continue;
    }
    const raw = m[0];
    const isWord = !!m[1];
    const isChar = !!m[2];
    const isPunct = !isWord && !isChar;
    out.push({
      raw,
      isWord,
      isChar,
      isPunct,
      hadSpaceBefore: pendingSpace && out.length > 0,
    });
    pendingSpace = false;
  }
  return out;
}

function tokenKey(tok, mode) {
  return mode === 'strict' ? tok.raw : tok.raw.toLowerCase();
}

function needsSpace(prev, cur) {
  if (!prev || !cur) return false;
  if (cur.hadSpaceBefore) return true;
  if (prev.isWord && cur.isWord) return true;
  return false;
}

function lcsOps(a, b, mode) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const ka = tokenKey(a[i], mode);
    for (let j = n - 1; j >= 0; j--) {
      if (ka === tokenKey(b[j], mode)) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (tokenKey(a[i], mode) === tokenKey(b[j], mode)) {
      ops.push({ type: 'eq', a: a[i], b: b[j] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'del', a: a[i] });
      i += 1;
    } else {
      ops.push({ type: 'ins', b: b[j] });
      j += 1;
    }
  }
  while (i < m) { ops.push({ type: 'del', a: a[i++] }); }
  while (j < n) { ops.push({ type: 'ins', b: b[j++] }); }
  return ops;
}

function filterComparable(tokens, mode) {
  if (mode === 'strict') return tokens;
  return tokens.filter(t => !t.isPunct);
}

// 生成两行对齐的 Anki 逐词对照：userTokens 显示你填的内容（正确绿 / 误写红删 / 纯漏填短虚线），
// refTokens 显示参考答案（正确绿 / 缺失或需替换高亮）。
export function buildAnswerDiff(draft, reference, mode = 'lenient') {
  const userRaw = String(draft == null ? '' : draft).trim();
  const refRaw = String(reference == null ? '' : reference).trim();
  if (!userRaw || !refRaw) return null;

  const cmpMode = mode === 'strict' ? 'strict' : 'lenient';
  const a = filterComparable(tokenizeForDiff(userRaw), cmpMode);
  const b = filterComparable(tokenizeForDiff(refRaw), cmpMode);
  if (!a.length && !b.length) return null;
  if (a.length * b.length > MAX_DP_CELLS) return null;

  const ops = lcsOps(a, b, cmpMode);
  const userTokens = [];
  const refTokens = [];
  let matched = 0;
  let delCount = 0;
  let insCount = 0;
  let prevUser = null;
  let prevRef = null;
  let pendingIns = 0;
  let hadDelBeforeEq = false;

  const flushPureGap = () => {
    // 只有「纯漏词（没有同时删掉对应误写词）」时才在你填行补一个短虚线槽，方便一眼看出漏了 by 之类小词。
    if (pendingIns > 0 && !hadDelBeforeEq) {
      userTokens.push({
        text: '___',
        kind: 'gap',
        space: prevUser && !(prevUser.isChar && !prevUser.hadSpaceBefore) ? ' ' : '',
      });
      prevUser = { isWord: true, isChar: false, hadSpaceBefore: false };
    }
    pendingIns = 0;
    hadDelBeforeEq = false;
  };

  for (const op of ops) {
    if (op.type === 'eq') {
      flushPureGap();
      userTokens.push({ text: op.a.raw, kind: 'eq', space: needsSpace(prevUser, op.a) ? ' ' : '' });
      refTokens.push({ text: op.b.raw, kind: 'eq', space: needsSpace(prevRef, op.b) ? ' ' : '' });
      prevUser = op.a;
      prevRef = op.b;
      matched += 1;
    } else if (op.type === 'del') {
      hadDelBeforeEq = true;
      userTokens.push({ text: op.a.raw, kind: 'del', space: needsSpace(prevUser, op.a) ? ' ' : '' });
      prevUser = op.a;
      delCount += 1;
    } else {
      pendingIns += 1;
      refTokens.push({ text: op.b.raw, kind: 'ins', space: needsSpace(prevRef, op.b) ? ' ' : '' });
      prevRef = op.b;
      insCount += 1;
    }
  }
  flushPureGap();

  const total = b.length;
  const exact = delCount === 0 && insCount === 0;
  return {
    exact,
    matched,
    total,
    delCount,
    insCount,
    mode: cmpMode,
    userTokens,
    refTokens,
  };
}
