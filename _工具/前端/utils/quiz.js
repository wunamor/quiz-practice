// 统一刷题 SPA 的纯逻辑：选项乱序、填空匹配、考纲标签、错题排序、题号索引与模考配比。
import {
  ANCHOR_LEAD, DEFAULT_EXAM_RATIO, PAGE_SIZE, TYPE_DEFS, TYPE_SCORE,
} from './constants.js';
import { QuizCore } from './storage/core.js';

export function isShort(q) { return !['single', 'multi', 'judge'].includes(q && q.type); }
export function typeGroup(q) { return isShort(q) ? 'short' : q.type; }

// ---- 选项乱序：按题目 UID 固定，跨科目同题号不会共享顺序 ----
let OPT_SALT = Math.random().toString(36).slice(2);
let optShuffleEnabled = true;
const optOrderCache = new Map();

// 重刷/重新开启选项乱序时换盐并清缓存：同一会话内再次加载也会重新洗牌。
export function refreshOptionOrder() {
  OPT_SALT = Math.random().toString(36).slice(2);
  optOrderCache.clear();
}

// 当前选项乱序模块开关（供 store 同步时判断是否发生变化）。
export function isOptionShuffleOn() { return optShuffleEnabled; }

// 切换选项乱序开关：关闭时严格按题库原顺序；从关闭重新打开时换盐重洗。
export function setOptionShuffle(on) {
  const next = on !== false;
  if (next === optShuffleEnabled) return optShuffleEnabled;
  optShuffleEnabled = next;
  if (next) refreshOptionOrder();
  return optShuffleEnabled;
}

export function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function seededRng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function optionOrder(q, subjectKey) {
  const origin = (q.options || []).map(o => o.key);
  if (origin.length < 2 || q.type === 'judge' || !optShuffleEnabled) return origin;
  const cacheKey = q.uid || (subjectKey ? subjectKey + ':' : '') + q.id;
  if (optOrderCache.has(cacheKey)) return optOrderCache.get(cacheKey);
  const order = origin.slice();
  const rng = seededRng(hashSeed(OPT_SALT + ':' + cacheKey));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (order.join('') === origin.join('')) [order[0], order[1]] = [order[1], order[0]];
  optOrderCache.set(cacheKey, order);
  return order;
}

// 重练/巩固重新出题时，单题重新洗牌并避开上一次的顺序与正确选项字母（判断题与关闭乱序时保持不变）。
export function reshuffleQuestionOptions(q, subjectKey) {
  const origin = (q && q.options ? q.options : []).map(o => o.key);
  if (origin.length < 2 || q.type === 'judge' || !optShuffleEnabled) return origin;
  const cacheKey = q.uid || (subjectKey ? subjectKey + ':' : '') + q.id;
  const prevOrder = (optOrderCache.has(cacheKey) ? optOrderCache.get(cacheKey) : optionOrder(q, subjectKey)).slice();
  const prevSig = prevOrder.join('');
  const ansSet = new Set(String(q.answerLetters || '').split('').filter(Boolean));
  const checkAnsMoved = ansSet.size > 0 && ansSet.size < origin.length;
  const ansKeyOf = (ord) => ord
    .map((canon, i) => (ansSet.has(canon) ? String.fromCharCode(65 + i) : ''))
    .filter(Boolean).join('');
  const prevAnsKey = checkAnsMoved ? ansKeyOf(prevOrder) : '';
  let nextOrder = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    const candidate = origin.slice();
    for (let i = candidate.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidate[i], candidate[j]] = [candidate[j], candidate[i]];
    }
    if (candidate.join('') === prevSig) continue;
    if (checkAnsMoved && ansKeyOf(candidate) === prevAnsKey) continue;
    nextOrder = candidate;
    break;
  }
  if (!nextOrder) {
    nextOrder = prevOrder.slice();
    const inIdx = checkAnsMoved ? nextOrder.findIndex(k => ansSet.has(k)) : -1;
    const outIdx = checkAnsMoved ? nextOrder.findIndex(k => !ansSet.has(k)) : -1;
    if (inIdx >= 0 && outIdx >= 0) [nextOrder[inIdx], nextOrder[outIdx]] = [nextOrder[outIdx], nextOrder[inIdx]];
    else [nextOrder[0], nextOrder[1]] = [nextOrder[1], nextOrder[0]];
  }
  optOrderCache.set(cacheKey, nextOrder);
  return nextOrder;
}

export function displayOptions(q, subjectKey) {
  const byKey = new Map((q.options || []).map(o => [o.key, o]));
  return optionOrder(q, subjectKey).map((canon, i) => ({
    key: String.fromCharCode(65 + i),
    canon,
    text: byKey.get(canon) ? byKey.get(canon).text : '',
  }));
}

export function canonicalToDisplay(q, canonical, subjectKey) {
  const map = new Map(displayOptions(q, subjectKey).map(o => [o.canon, o.key]));
  return (canonical || '').split('').map(c => map.get(c)).filter(Boolean).sort().join('');
}

export function displayToCanonical(q, display, subjectKey) {
  const map = new Map(displayOptions(q, subjectKey).map(o => [o.key, o.canon]));
  return (display || '').split('').map(c => map.get(c)).filter(Boolean).sort().join('');
}

// ---- 填空题答案匹配 ----
export function answerModeName(mode) {
  if (mode === 'off') return '已关闭';
  return mode === 'strict' ? '严格模式' : '宽松模式';
}

const LENIENT_PUNCT_RE = (() => {
  try { return new RegExp('[\\s\\p{P}]', 'gu'); }
  catch (e) { return /[\s.,;:!?'"`~()\[\]{}<>\/\\|@#$%^&*_+=—–…，。；：！？、“”‘’（）【】《》〈〉「」『』〔〕·-]/g; }
})();

export function normalizeAnswerText(text, mode) {
  const s = String(text == null ? '' : text);
  if (mode === 'strict') return s.replace(/\s+/g, ' ').trim();
  return s.toLowerCase().replace(LENIENT_PUNCT_RE, '');
}

export function blankAnswerParts(q) {
  const raw = String((q && q.answer) || '');
  if (!raw.trim()) return [];
  const parts = raw.split('/').map(s => s.trim()).filter(Boolean);
  return parts.length ? parts : [raw];
}

export function answerMatches(q, text, mode) {
  const refs = blankAnswerParts(q);
  if (!refs.length) return null;
  const m = mode === 'strict' ? 'strict' : 'lenient';
  const target = normalizeAnswerText(text, m);
  return refs.some(r => normalizeAnswerText(r, m) === target);
}

// ---- 题库题目归一化与错误文案 ----
export function normalizeQuestion(raw, subjectKey) {
  const id = Number(raw && raw.id);
  return {
    uid: (raw && raw.uid) || `${subjectKey}:${id}`,
    id,
    type: (raw && raw.type) || 'short',
    stem: (raw && raw.stem) || '',
    options: Array.isArray(raw && raw.options) ? raw.options.map(o => ({ key: String(o && o.key || ''), text: String(o && o.text || '') })) : [],
    answerLetters: (raw && raw.answerLetters) || '',
    answer: (raw && raw.answer) || '',
    answerSource: (raw && raw.answerSource) || '',
    count: Number(raw && raw.count) || 0,
    sources: Array.isArray(raw && raw.sources) ? raw.sources.map(String) : [],
    explain: (raw && raw.explain) || '',
    explainSource: (raw && raw.explainSource) || '',
    chapter: typeof (raw && raw.chapter) === 'string' ? raw.chapter : '',
    points: Array.isArray(raw && raw.points) ? raw.points.filter(p => typeof p === 'string' && p) : [],
  };
}

export function friendlyBankError(err) {
  if (!err) return '请求失败，请稍后重试';
  if (err.code === 'subject_not_found' || err.status === 404) return '该科目暂时没有可用题库（可能尚未导入）';
  if (err.code === 'network' || err.status === 0) return '题库服务不可用，请检查网络后重试';
  return err.message || '题库加载失败，请重试';
}

export function normalizeIndexItem(raw) {
  return {
    id: Number(raw && raw.id),
    type: (raw && typeof raw.type === 'string' && raw.type) || 'short',
    chapter: (raw && typeof raw.chapter === 'string') ? raw.chapter : '',
    points: (raw && Array.isArray(raw.points)) ? raw.points.filter(p => typeof p === 'string' && p) : [],
    count: Number(raw && raw.count) || 0,
  };
}

// ---- 考纲标签目录 ----
export function normalizeTagCatalog(raw) {
  const chapters = Array.isArray(raw && raw.chapters)
    ? raw.chapters.filter(c => c && typeof c.key === 'string' && c.key) : [];
  const points = Array.isArray(raw && raw.points)
    ? raw.points.filter(p => p && typeof p.key === 'string' && p.key) : [];
  const questions = (raw && raw.questions && typeof raw.questions === 'object' && !Array.isArray(raw.questions))
    ? raw.questions : {};
  return {
    chapters, points, questions,
    tagsVersion: Number(raw && raw.tagsVersion) || 0,
    version: Number(raw && raw.version) || 0,
  };
}

export function isQuestionInTagCatalog(q, chapterKeys, pointChapter) {
  if (!q || typeof q.chapter !== 'string' || !chapterKeys.has(q.chapter)) return false;
  const pts = Array.isArray(q.points) ? q.points : [];
  if (!pts.length) return false;
  return pts.every(k => pointChapter.get(k) === q.chapter);
}

export function effectiveTagCatalog(data) {
  if (!data) return null;
  const questions = (data.questions && typeof data.questions === 'object' && !Array.isArray(data.questions))
    ? data.questions : {};
  const declaredChapters = Array.isArray(data.chapters) ? data.chapters : [];
  const declaredPoints = Array.isArray(data.points) ? data.points : [];
  const chapterKeys = new Set(declaredChapters.map(c => c && c.key).filter(Boolean));
  const pointChapter = new Map();
  declaredPoints.forEach(p => { if (p && p.key) pointChapter.set(p.key, p.chapter); });
  const chapterCounts = new Map();
  const pointCounts = new Map();
  const validQuestions = {};
  Object.keys(questions).forEach(id => {
    const q = questions[id];
    if (!isQuestionInTagCatalog(q, chapterKeys, pointChapter)) return;
    validQuestions[id] = q;
    chapterCounts.set(q.chapter, (chapterCounts.get(q.chapter) || 0) + 1);
    q.points.forEach(k => pointCounts.set(k, (pointCounts.get(k) || 0) + 1));
  });
  const chapters = declaredChapters.filter(c => c && c.key && (chapterCounts.get(c.key) || 0) > 0);
  const visibleChapters = new Set(chapters.map(c => c.key));
  const points = declaredPoints.filter(p => p && p.key && visibleChapters.has(p.chapter)
    && (pointCounts.get(p.key) || 0) > 0);
  return { chapters, points, questions: validQuestions, chapterCounts, pointCounts };
}

// 读取当前状态已选章节 key 数组（兼容新版 chapters 多选数组与旧版 chapter 单值直接赋值）。
export function selectedChaptersOf(state) {
  if (!state || typeof state !== 'object') return [];
  const arr = Array.isArray(state.chapters)
    ? Array.from(new Set(state.chapters.filter(c => typeof c === 'string' && c)))
    : [];
  if (arr.length) return arr;
  if (typeof state.chapter === 'string' && state.chapter) return [state.chapter];
  return [];
}

// 清理状态里不属于当前有效考纲目录的章节/知识点筛选，返回是否发生变化。
export function sanitizeTagState(state, eff) {
  if (!state || !eff) return false;
  let changed = false;
  const chapterKeys = new Set(eff.chapters.map(c => c.key));
  const pointChapter = new Map(eff.points.map(p => [p.key, p.chapter]));
  const rawChapters = selectedChaptersOf(state);
  const nextChapters = rawChapters.filter(key => chapterKeys.has(key));
  if (nextChapters.length !== rawChapters.length) changed = true;
  const nextSingle = nextChapters.length === 1 ? nextChapters[0] : '';
  if (!Array.isArray(state.chapters) || state.chapters.join(',') !== nextChapters.join(',')) {
    state.chapters = nextChapters;
    changed = true;
  }
  if (state.chapter !== nextSingle) {
    state.chapter = nextSingle;
    changed = true;
  }
  const chapterSet = new Set(nextChapters);
  const nextPoints = [];
  (Array.isArray(state.points) ? state.points : []).forEach(key => {
    if (!pointChapter.has(key)) { changed = true; return; }
    if (chapterSet.size && !chapterSet.has(pointChapter.get(key))) { changed = true; return; }
    if (!nextPoints.includes(key)) nextPoints.push(key);
  });
  if (nextPoints.join(',') !== (Array.isArray(state.points) ? state.points.join(',') : '')) {
    state.points = nextPoints;
    changed = true;
  }
  return changed;
}

// 同名知识点合并（保持首次出现顺序），只影响显示与点击粒度。
export function groupTagPoints(points) {
  const list = Array.isArray(points) ? points : [];
  const groups = [];
  const byName = new Map();
  list.forEach(p => {
    if (!p || !p.key) return;
    const name = String(p.name || p.key).trim() || String(p.key);
    const gk = name.toLowerCase();
    let g = byName.get(gk);
    if (!g) {
      g = { name, keys: [], chapters: [] };
      byName.set(gk, g);
      groups.push(g);
    }
    g.keys.push(p.key);
    if (p.chapter && g.chapters.indexOf(p.chapter) < 0) g.chapters.push(p.chapter);
  });
  return groups;
}

// ---- 模考配比 ----
export function examRatioOf(subject) {
  const src = (subject && subject.exam && typeof subject.exam === 'object') ? subject.exam : {};
  const out = {};
  let sum = 0;
  ['single', 'multi', 'judge'].forEach(k => {
    const n = Number(src[k]);
    out[k] = Number.isInteger(n) && n >= 1 && n <= 200 ? n : DEFAULT_EXAM_RATIO[k];
    sum += out[k];
  });
  if (sum > 200) return Object.assign({}, DEFAULT_EXAM_RATIO);
  return out;
}

// ---- 锚定页 offset ----
export function anchorOffsetFor(globalIdx, total) {
  const max = Math.max(0, (Number(total) || 0) - PAGE_SIZE);
  return Math.max(0, Math.min(globalIdx - ANCHOR_LEAD, max));
}

// ---- 错题统计与排序 ----
export function wrongStat(q, state) {
  const a = (state && state.attempts && state.attempts[q.id]) || {};
  const total = Math.max(0, +a.total || 0);
  const wrong = Math.max(0, +a.wrong || 0);
  return { total, wrong, rate: total > 0 ? wrong / total : 0, lastWrongAt: +a.lastWrongAt || 0 };
}

export function rateText(s) { return s.total > 0 ? Math.round(s.rate * 100) + '%' : '—'; }

export function wrongSortList(arr, wrongSort, state) {
  const cmp = {
    wrong: (a, b) => { const x = wrongStat(a, state), y = wrongStat(b, state); return y.wrong - x.wrong || y.rate - x.rate || a.id - b.id; },
    rate: (a, b) => { const x = wrongStat(a, state), y = wrongStat(b, state); return y.rate - x.rate || y.wrong - x.wrong || a.id - b.id; },
    recent: (a, b) => wrongStat(b, state).lastWrongAt - wrongStat(a, state).lastWrongAt || b.id - a.id,
    id: (a, b) => a.id - b.id,
  };
  return arr.slice().sort(cmp[wrongSort] || cmp.wrong);
}

// ---- 文案 ----
export function rateLabel(s) { return s.total > 0 ? Math.round(s.rate * 100) + '%' : '—'; }

export function questionTypeLabel(q) {
  return ({ single: '单选', multi: '多选', judge: '判断', short: '简答/填空', blank: '填空', code: '阅读程序', compound: '综合', match: '连线', unknown: '其他' })[q && q.type] || '其他';
}

export function questionBadgeText(q) {
  const label = questionTypeLabel(q);
  return TYPE_SCORE[q && q.type] ? `${label} · ${TYPE_SCORE[q.type]}分` : label;
}

export function answerNoteText(q) {
  if (q.answerSource === '我的答案') return '⚠ 该答案取自作业作答记录，若作业被判错请以课本为准';
  if (q.answerSource === '人工校对') return 'ℹ 该答案由人工核对补充，原页没有教师标准答案';
  if (q.answerSource === '原页无答案') return '原页未提供答案，请结合课本或课件核对';
  return '';
}

export function noAnswerText(q) {
  return q.answerSource === '原页无答案' ? '（原页未提供答案）' : '（未标注，以课本为准）';
}

export function inAns(q, k) { return (q.answerLetters || '').includes(k); }

// 题型计数只受集合/关键词/标签等计数条件影响，不受 types/order/seed 影响；
// 生成计数口径签名，用于判断上次 count 是否仍适用于当前查询。
export function typeCountsKeyOf(desc) {
  if (!desc) return '';
  const sortedIds = arr => (Array.isArray(arr) ? arr.slice().sort((a, b) => a - b) : []);
  const chapters = selectedChaptersOf(desc).slice().sort();
  return JSON.stringify([
    desc.subjectKey || '', desc.collection || '', desc.kw || '', chapters.join(','),
    Array.isArray(desc.points) ? desc.points.slice().sort() : [],
    sortedIds(desc.ids), sortedIds(desc.exclude), !!desc.hot,
  ]);
}

// 统一把后端/科目计数规整为四题型非负整数。
function normalizeTypeCounts(tc) {
  const src = tc && typeof tc === 'object' ? tc : {};
  const n = v => Math.max(0, Number(v) || 0);
  return { single: n(src.single), multi: n(src.multi), judge: n(src.judge), short: n(src.short) };
}

// 当前题型计数与待加载状态：
// 计数签名匹配时用后端 typeCounts；仅首次无筛选的全部题目可用科目总数占位；
// 其余集合/筛选在响应到达前保持 pending，禁止回退成全科总题数（剩余题会显示错误总数）。
export function typeCountsViewOf(bank, subject) {
  const b = bank || {};
  const key = typeCountsKeyOf(b.queryDesc);
  if (b.typeCounts && b.typeCountsKey === key) return { counts: normalizeTypeCounts(b.typeCounts), pending: false };
  const desc = b.queryDesc;
  const initialAll = !desc || (desc.collection === 'all' && !desc.kw && !selectedChaptersOf(desc).length
    && !(Array.isArray(desc.points) && desc.points.length)
    && !(Array.isArray(desc.ids) && desc.ids.length)
    && !(Array.isArray(desc.exclude) && desc.exclude.length) && !desc.hot);
  if (initialAll && subject && subject.counts) {
    return { counts: normalizeTypeCounts(subject.counts), pending: false };
  }
  return { counts: normalizeTypeCounts(null), pending: !!b.loading };
}

export function currentTypeCountsOf(bank, subject) {
  return typeCountsViewOf(bank, subject).counts;
}

// 题型分组固定顺序（单选 → 多选 → 判断 → 简答/其他）：去重并按 TYPE_DEFS 排列（兼容数组与 Set）。
export function sortTypeGroups(types) {
  const order = new Map(TYPE_DEFS.map(([v], i) => [v, i]));
  const rank = v => (order.has(v) ? order.get(v) : 99);
  const items = types && typeof types[Symbol.iterator] === 'function' && typeof types !== 'string' ? types : [];
  return Array.from(new Set(items)).sort((a, b) => rank(a) - rank(b));
}

export function typeLabelOf(g) {
  const hit = TYPE_DEFS.find(x => x[0] === g);
  return hit ? hit[1] : g;
}

export function friendlyCloudAuthError(err) { return String((err && err.message) || '操作失败'); }

export { TYPE_DEFS, QuizCore };
