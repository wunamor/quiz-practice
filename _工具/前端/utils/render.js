// 视图模型生成：把状态上下文转换成结构化数据供 Vue 模板渲染，不再拼接 HTML 字符串。
// 这里的函数都是纯函数，不直接访问 DOM，文本转义交给 Vue 插值，富文本交给 RichText.vue。
import { COLL_NAME, MODE_NAME, SORT_NAME, TYPE_DEFS, TYPE_SCORE } from './constants.js';
import { parseInline, parseRich } from './rich.js';
import {
  answerMatches, answerModeName, answerNoteText, canonicalToDisplay, displayOptions, inAns,
  isShort, noAnswerText, questionBadgeText, rateText, selectedChaptersOf, sortTypeGroups,
} from './quiz.js';
import { buildEnglishSpeechTexts } from './speech.js';
import { buildAnswerDiff } from './diff.js';
import { getCollectionPolicy } from '../domain/collections.js';

// ---- 顶部上下文行：集合徽章 + 模式徽章 + 筛选摘要 ----
export function contextView(st, mode, extra, eff) {
  const types = sortTypeGroups(st.types || []);
  const typesCn = types.length
    ? types.map(v => (TYPE_DEFS.find(x => x[0] === v) || [v, v])[1]).join('、')
    : '全部题型';
  const tagParts = [];
  const chapters = selectedChaptersOf(st);
  if (chapters.length) {
    const names = chapters.map(key => {
      const ch = eff && eff.chapters.find(c => c.key === key);
      return ch ? (ch.name || ch.key) : key;
    });
    tagParts.push('章节：' + names.join('、'));
  }
  if (st.points && st.points.length) tagParts.push('知识点 ' + st.points.length + ' 个');
  const showWrongSort = getCollectionPolicy(st.collection).useWrongSort && st.order !== 'rand';
  const filter = [typesCn, (showWrongSort ? SORT_NAME[st.wrongSort] || '' : ''), ...tagParts].filter(Boolean).join(' · ');
  const pos = extra ? String(extra) : '';
  return {
    badge: COLL_NAME[st.collection],
    mode: MODE_NAME[mode] || mode,
    pos,
    filter,
    filterText: filter ? ((pos ? ' · ' : '') + filter) : '',
    hasSub: !!(pos || filter),
    lead: pos,
  };
}

// ---- 状态卡与完成卡 ----
export function statusCardView(message) {
  return { kind: 'status', message: String(message == null ? '' : message) };
}

export function bankErrorCardView(message) {
  return { kind: 'bankError', message: String(message == null ? '' : message) };
}

export function moreErrorCardView(message) {
  return { kind: 'moreError', message: String(message == null ? '' : message) };
}

// 空池提示按集合拆成多行（错题空池首条包含换行，模板用 <br v-if="i > 0"> 还原）。
export function emptyPoolLines(st, kw) {
  const policy = getCollectionPolicy(st.collection);
  const isWrong = policy.isWrongCollection;
  const wrongCount = Object.keys(st.wrong || {}).length;
  if (isWrong && !kw && !wrongCount) {
    return [
      '错题集合还是空的。',
      '切到「刷题模式」答题，答错的题会自动收进这里；也可以在题目上点「★ 加入错题集」。',
    ];
  }
  if (isWrong && !kw) {
    return [policy.excludeMastered
      ? '剩余错题已经刷完，错题集里的题都已掌握或移出。'
      : '错题集合里的题在当前筛选条件下没有可显示的内容。'];
  }
  if (policy.queryMode === 'exclude' && !kw && !(st.types || []).length) {
    return ['剩余题 = 没答对过、且不在错题集的题。当前题库里没有符合这个口径的题了（答对或收进错题集都会移出剩余题），可以切到「全部题目」复习，或换个题型 / 搜索条件。'];
  }
  return ['当前筛选条件下没有题目，换个题型或题目集合试试。'];
}

export function emptyCardView(st, kw) {
  return { kind: 'empty', lines: emptyPoolLines(st, kw) };
}

// 完成卡统计口径保持本科目历史（attempts / right / wrong 全量）。
// 带关键词进入结束页时给筛选后的刷完文案，避免误用「当前筛选条件下没有题目」的空池提示。
export function doneCardView(st, kw) {
  const attempts = st.attempts || {};
  const doneN = Object.keys(attempts).filter(id => +((attempts[id] || {}).total) > 0).length;
  const rightN = Object.keys(st.right || {}).length;
  const wrongN = Object.keys(st.wrong || {}).length;
  const lines = kw
    ? ['当前筛选条件下的题目已刷完，可以切到「全部题目」或去「错题集」复习。']
    : emptyPoolLines(st, kw);
  return {
    kind: 'done',
    title: '🎉 本轮已刷完',
    lines,
    stats: `已做 ${doneN} 题 · 正确 ${rightN} 题 · 错题 ${wrongN} 题`,
  };
}

// ---- 题卡公共片段 ----
export function questionTags(q, eff) {
  if (!q || !eff) return [];
  const tags = [];
  const ch = q.chapter && eff.chapters.find(c => c.key === q.chapter);
  const chName = ch ? String(ch.name || ch.key) : '';
  if (ch) tags.push({ kind: 'chapter', key: ch.key, name: chName });
  if (Array.isArray(q.points) && q.points.length) {
    const byKey = new Map(eff.points.map(p => [p.key, p]));
    q.points.forEach(k => {
      const p = byKey.get(k);
      if (!p) return;
      const pName = String(p.name || p.key);
      // 知识点名已被章节名包含时不重复渲染，避免题头冗余。
      if (ch && chName && pName && chName.includes(pName)) return;
      tags.push({ kind: 'point', key: p.key, name: pName });
    });
  }
  return tags;
}

// 纯文本口径答案（供校验、调试及非富文本展示使用）。
export function ansText(q, subjectKey) {
  if (q.type === 'judge') {
    const m = { A: '正确 √', B: '错误 ×' }[q.answerLetters];
    return m || String(q.answer || noAnswerText(q));
  }
  if (q.answerLetters) {
    const disp = canonicalToDisplay(q, q.answerLetters, subjectKey) || q.answerLetters;
    const opts = displayOptions(q, subjectKey)
      .filter(o => q.answerLetters.includes(o.canon))
      .map(o => o.text)
      .join(' / ');
    return disp + '　' + opts;
  }
  return String(q.answer || noAnswerText(q));
}

// 同口径结构化 inline 节点（供 RichText :inline 渲染）。
export function ansInline(q, subjectKey) {
  if (q.type === 'judge') {
    const m = { A: '正确 √', B: '错误 ×' }[q.answerLetters];
    return m ? [{ type: 'text', text: m }] : parseInline(q.answer || noAnswerText(q));
  }
  if (q.answerLetters) {
    const disp = canonicalToDisplay(q, q.answerLetters, subjectKey) || q.answerLetters;
    const out = [{ type: 'text', text: disp + '　' }];
    const matched = displayOptions(q, subjectKey).filter(o => q.answerLetters.includes(o.canon));
    matched.forEach((o, i) => {
      if (i > 0) out.push({ type: 'text', text: ' / ' });
      out.push(...parseInline(o.text));
    });
    return out;
  }
  return parseInline(q.answer || noAnswerText(q));
}

function buildAnsView(q, visible, subjectKey, speechText) {
  return {
    visible: !!visible,
    answerInline: ansInline(q, subjectKey),
    answerText: ansText(q, subjectKey),
    speechText: speechText || '',
    explain: q.explain ? parseRich(q.explain) : null,
    explainText: q.explain ? String(q.explain) : '',
    explainSourceText: q.explainSource ? `（${q.explainSource}）` : '',
    sources: (q.sources || []).join(' , '),
    note: answerNoteText(q) || '',
  };
}

function buildMetaTags(q, st, inWrong, dropWrongOnCorrect) {
  const a = (st.attempts || {})[q.id] || {};
  const ws = {
    total: Math.max(0, +a.total || 0),
    wrong: Math.max(0, +a.wrong || 0),
    rate: 0,
  };
  ws.rate = ws.total > 0 ? ws.wrong / ws.total : 0;
  const tags = [];
  if (q.count > 1) tags.push({ cls: 'tag hot', text: `出现 ×${q.count}` });
  if (ws.wrong > 0 || inWrong) {
    tags.push({ cls: 'tag err', text: `错 ${ws.wrong} / 共 ${ws.total}${ws.total ? ' · ' + rateText(ws) : ''}` });
  }
  if (inWrong) tags.push({ cls: 'tag ok', text: '在错题集中' });
  if (inWrong && st.right[q.id] && !dropWrongOnCorrect) {
    tags.push({ cls: 'tag', text: '已答对·按设置保留' });
  }
  if (q.answerSource && q.answerSource !== '正确答案') {
    const hot = q.answerSource === '我的答案' || q.answerSource === '原页无答案' ? ' hot' : '';
    tags.push({ cls: `tag${hot}`, text: `答案依据:${q.answerSource}` });
  }
  return tags;
}

function buildOptionsView(q, ctx, picked, showAns, done, mem, locked, hiddenAns) {
  if (!q.options || !q.options.length) return [];
  const checkMissed = !mem && q.type === 'multi' && picked.length > 0;
  return displayOptions(q, ctx.subjectKey).map(o => {
    let cls = 'opt' + (mem ? ' readonly' : '') + (locked ? ' locked' : '');
    let tag = '';
    if (!mem && picked.includes(o.canon)) cls += ' sel';
    if (!hiddenAns && (showAns || done || mem)) {
      if (inAns(q, o.canon)) {
        if (checkMissed && !picked.includes(o.canon)) {
          cls += ' missed';
          tag = '漏选';
        } else {
          cls += ' right';
        }
      } else if (!mem && picked.includes(o.canon)) cls += ' wrong';
    }
    return { key: o.key, canon: o.canon, cls, text: parseInline(o.text), rawText: String(o.text == null ? '' : o.text), tag };
  });
}

function buildNoteView(q, st, ctx, mem, locked) {
  if ((q.options && q.options.length) || !isShort(q) || mem) return null;
  const draft = ctx.draft == null ? (st.notes[q.id] || '') : ctx.draft;
  const readonly = q.type === 'blank' && locked;
  const placeholder = readonly ? '本题已判定，翻题后可重做'
    : q.type === 'blank' ? '填写答案，按 Enter 检查；Shift+Enter 换行'
    : '自己写下答案 / 程序运行结果，写完按 显示答案 对照';
  return { draft, readonly, placeholder, id: q.id };
}

function buildVerdictView(q, v, ctx, mem) {
  if (!v || v.id !== q.id || mem) return null;
  const textQ = !(q.options && q.options.length);
  const subjectKey = ctx.subjectKey;
  const pickedText = q.type === 'judge' ? (v.picked || '') : (textQ ? (v.picked || '') : canonicalToDisplay(q, v.picked, subjectKey));
  const ansDisp = q.type === 'judge' ? (v.ans || '—') : (textQ ? (v.ans || '—') : (canonicalToDisplay(q, q.answerLetters, subjectKey) || v.ans || '—'));
  const nullTip = q.answerSource === '原页无答案' ? '原页未提供答案，请结合课本核对' : '这道题老师没标注答案，按作业答案对照';
  const modeTip = q.type === 'blank' && v.ok !== null && q.answer ? `（${answerModeName(v.mode || ctx.answerMode)}）` : '';
  const pickedLabel = textQ ? '你填' : '你选';
  let main;
  if (v.ok === true) {
    if (v.deferMaster) {
      main = `✔ 正确（进度 ${v.requeueLevel}/${v.requeueTarget}）—— 已排到 ${v.requeueGap} 题后巩固，达标后${v.inWrongRemain ? '移出剩余错题' : '完成巩固'}`;
    } else if (v.requeueGraduated) {
      main = `✔ 正确（已达标 ${v.requeueTarget}/${v.requeueTarget}）—— 自动进入下一题`;
    } else {
      main = '✔ 正确，自动进入下一题';
    }
  } else if (v.ok === false) {
    if (v.requeueStopped) {
      main = '✘ 答错了 —— 本轮已达止损上限，仍保留在错题集中，下一轮继续练';
    } else if (v.requeueStepBack) {
      main = `✘ 答错了（退回 ${v.requeueLevel}/${v.requeueTarget}）—— 间隔缩短为 ${v.requeueGap} 题后重练`;
    } else if (v.requeueGap > 0) {
      main = `✘ 答错了（${v.requeueLevel}/${v.requeueTarget}）—— ${v.requeueGap} 题后再重练`;
    } else {
      main = '✘ 答错了 —— 已加入错题集，看完解析再下一题';
    }
  } else {
    main = '⚠ ' + nullTip;
  }
  main += modeTip;
  const detail = `${pickedLabel}：${pickedText || (textQ ? '（未填）' : '（未选）')}　正确：${ansDisp}`;
  return { cls: 'verdict' + (v.ok ? ' ok' : (v.ok === null ? '' : ' no')), main, detail };
}

// 统一解析单科简答/填空自动对照模式：优先读 shortAnswerCheckMode（'off' | 'loose' | 'strict'），缺省兼容 answerMode。
function resolveEffectiveCheckMode(shortAnswerCheckMode, answerMode) {
  if (shortAnswerCheckMode === 'off') return 'off';
  if (shortAnswerCheckMode === 'strict') return 'strict';
  if (shortAnswerCheckMode === 'loose' || shortAnswerCheckMode === 'lenient') return 'lenient';
  return answerMode === 'strict' ? 'strict' : 'lenient';
}

// 纯函数：按指定草稿文本与判定模式生成匹配提示和逐词对照（供主视图与「重新检测」共用，不写任何评分状态）。
export function buildDraftCheckView(q, draft, answerMode, opts) {
  const options = opts || {};
  const text = String(draft == null ? '' : draft);
  if (answerMode === 'off' || !q || !isShort(q) || !text.trim() || !q.answer) {
    return { matchHint: null, answerDiff: null };
  }
  const mode = answerMode === 'strict' ? 'strict' : 'lenient';
  const modeName = answerModeName(mode);
  const recheckSuffix = options.recheck ? ' · 重新检测，不计入评分' : '';
  let matchHint = null;
  if (!options.hideMatchHint) {
    const matched = answerMatches(q, text, mode);
    if (matched !== null) {
      const extra = q.type === 'short' ? '，请自行判断' : '';
      const tip = options.recheck
        ? `${modeName}，重新检测，不计入评分${extra}`
        : `${modeName}，仅供参考${extra}`;
      matchHint = {
        cls: 'hint match-hint',
        text: `${matched ? '✔ 与参考答案匹配' : '✘ 与参考答案不匹配'}（${tip}）`,
      };
    }
  }
  let answerDiff = null;
  if (q.type === 'short') {
    const diff = buildAnswerDiff(text, q.answer, mode);
    if (diff) {
      answerDiff = Object.assign({}, diff, { modeName: modeName + recheckSuffix });
    }
  }
  return { matchHint, answerDiff };
}

function buildMatchHint(q, st, ctx, mem, ansVisible, verdictShown) {
  const checkMode = resolveEffectiveCheckMode(ctx.shortAnswerCheckMode, ctx.answerMode);
  if (checkMode === 'off') return null;
  const draft = ctx.draft == null ? (st.notes[q.id] || '') : ctx.draft;
  if (mem || !isShort(q) || !ansVisible || verdictShown || !String(draft).trim() || !q.answer) return null;
  return buildDraftCheckView(q, draft, checkMode).matchHint;
}

// 简答/翻译题在显示答案且有草稿时产出 Anki 风格逐词对照；填空题走自动判题，不重复显示。
function buildAnswerDiffView(q, st, ctx, mem, ansVisible) {
  const checkMode = resolveEffectiveCheckMode(ctx.shortAnswerCheckMode, ctx.answerMode);
  if (checkMode === 'off') return null;
  if (mem || !q || q.type !== 'short' || !ansVisible || !q.answer) return null;
  const draft = ctx.draft == null ? (st.notes[q.id] || '') : ctx.draft;
  if (!String(draft).trim()) return null;
  return buildDraftCheckView(q, draft, checkMode).answerDiff;
}

function buildMainButtons(q, mem, ansVisible, locked, canSubmit, verdictShown, inWrong, checkMode) {
  if (mem) return [];
  const btns = [];
  if (!ansVisible) {
    if (q.type === 'blank' && !locked && checkMode !== 'off') {
      btns.push({ action: 'check-blank', cls: 'primary', title: '检查填空答案（Enter）', label: '检查答案', kbd: 'Enter', pressed: null });
    } else {
      btns.push({ action: 'reveal', cls: canSubmit ? 'ghost' : 'primary', title: '显示答案（Ctrl+Enter）', label: '显示答案', kbd: 'Ctrl+Enter', pressed: null });
    }
  } else {
    btns.push({ action: 'reveal', cls: 'ghost', title: '隐藏答案（Ctrl+Enter）', label: '隐藏答案', kbd: 'Ctrl+Enter', pressed: null });
  }
  if (canSubmit) {
    btns.push({ action: 'submit', cls: 'primary', title: '提交多选判定（Enter）', label: '提交判定', kbd: 'Enter', pressed: null });
  }
  if (isShort(q) && ansVisible && !verdictShown && !locked) {
    btns.push({ action: 'self-ok', cls: null, title: null, label: '✔ 我答对了', kbd: null, pressed: null });
    btns.push({ action: 'self-no', cls: null, title: null, label: '✘ 我答错了', kbd: null, pressed: null });
  }
  if (inWrong) {
    btns.push({ action: 'master', cls: 'star-btn starred', title: '点击移出错题集（S）', label: '★ 移出错题集', kbd: 'S', pressed: 'true' });
  } else {
    btns.push({ action: 'star', cls: 'star-btn', title: '点击加入错题集（S）', label: '☆ 加入错题集', kbd: 'S', pressed: 'false' });
  }
  return btns;
}

// ---- 刷题 / 背题题卡视图模型 ----
export function questionView(q, m, ctx) {
  const st = ctx.st;
  const mem = m === 'mem';
  const v = ctx.verdict;
  const verdictShown = !!(v && v.id === q.id);
  const hiddenAns = ctx.answerHiddenId === q.id && !mem;
  const showAns = !hiddenAns && (mem || verdictShown || !!st.revealed[q.id]);
  const picked = st.picks[q.id] || [];
  const done = st.done[q.id];
  const locked = !mem && ctx.locked;
  const ansVisible = !hiddenAns && (showAns || !!done);
  const inWrong = !!(st.wrong && st.wrong[q.id]);
  const canSubmit = q.type === 'multi' && picked.length > 0 && !verdictShown && !locked;
  const nextPrimary = mem || verdictShown || ansVisible;
  const speech = buildEnglishSpeechTexts(q, ctx.subjectKey, ansVisible);
  const checkMode = resolveEffectiveCheckMode(ctx.shortAnswerCheckMode, ctx.answerMode);
  return {
    kind: 'question',
    id: q.id,
    subjectKey: ctx.subjectKey || '',
    type: q.type,
    requeueLevel: typeof ctx.requeueLevel === 'number' ? ctx.requeueLevel : -1,
    requeueTarget: Number(ctx.requeueTarget) || 0,
    badge: questionBadgeText(q),
    tags: questionTags(q, ctx.eff),
    pos: Math.min(ctx.pos, ctx.total),
    total: ctx.total,
    mem,
    inWrong,
    metaTags: buildMetaTags(q, st, inWrong, ctx.dropWrongOnCorrect),
    stemBlocks: parseRich(q.stem),
    stemText: String(q.stem == null ? '' : q.stem),
    stemSpeech: speech.stemSpeech,
    options: buildOptionsView(q, ctx, picked, showAns, done, mem, locked, hiddenAns),
    note: buildNoteView(q, st, ctx, mem, locked),
    canRecheck: checkMode !== 'off' && !mem && isShort(q) && ansVisible && !!q.answer && !(q.type === 'blank' && locked),
    verdict: buildVerdictView(q, v, ctx, mem),
    matchHint: buildMatchHint(q, st, ctx, mem, ansVisible, verdictShown),
    answerDiff: buildAnswerDiffView(q, st, ctx, mem, ansVisible),
    lockedBar: locked,
    ans: buildAnsView(q, ansVisible, ctx.subjectKey, speech.answerSpeech),
    mainButtons: buildMainButtons(q, mem, ansVisible, locked, canSubmit, verdictShown, inWrong, checkMode),
    nextCls: 'nav-btn' + (nextPrimary ? ' primary' : ''),
    moreError: null,
  };
}

// ---- 全真模考视图模型 ----
export function examStatusView(message, actions) {
  return {
    kind: 'examStatus',
    message: String(message == null ? '' : message),
    actions: Array.isArray(actions) ? actions : [],
  };
}

export function examQuestionView(q, ctx) {
  const st = ctx.st;
  const p = (st.exam && st.exam.picks[q.id]) || [];
  return {
    kind: 'exam',
    id: q.id,
    type: q.type,
    badge: questionBadgeText(q),
    tags: questionTags(q, ctx.eff),
    pos: ctx.pos,
    total: ctx.total,
    stemBlocks: parseRich(q.stem),
    stemText: String(q.stem == null ? '' : q.stem),
    options: displayOptions(q, ctx.subjectKey).map(o => ({
      key: o.key,
      canon: o.canon,
      cls: 'opt' + (p.includes(o.canon) ? ' sel' : ''),
      text: parseInline(o.text),
      rawText: String(o.text == null ? '' : o.text),
    })),
  };
}

// 交卷后的得分卡 + 逐题解析明细。rows 由 exam store 的 examRows 生成。
export function examResultView(ctx, rows) {
  return {
    kind: 'examResult',
    headText: `${ctx.collName} · 模考得分（客观题 ${ctx.count} 题，满分 ${ctx.full}）：${ctx.score}`,
    minutes: ctx.minutes,
    rows: rows.map(r => ({
      id: r.id,
      no: r.no,
      typeLabel: r.typeLabel,
      ok: r.ok,
      pDisp: r.pDisp,
      ansDisp: r.ansDisp,
      stemBlocks: parseRich(r.stem),
      stemText: String(r.stem == null ? '' : r.stem),
      optsBlocks: parseRich(r.optsDisp),
      optsText: String(r.optsDisp == null ? '' : r.optsDisp),
    })),
  };
}

export function examRowView(q, picked, subjectKey) {
  const p = (picked || []).join('');
  const ok = p === (q.answerLetters || '').split('').sort().join('');
  return {
    id: q.id,
    typeLabel: q.type === 'single' ? '单选' : q.type === 'multi' ? '多选' : '判断',
    score: TYPE_SCORE[q.type] || 1,
    ok,
    stem: q.stem,
    pDisp: q.type === 'judge' ? p : canonicalToDisplay(q, p, subjectKey),
    ansDisp: q.type === 'judge' ? (q.answerLetters || '-')
      : (canonicalToDisplay(q, q.answerLetters, subjectKey) || q.answerLetters || '-'),
    optsDisp: displayOptions(q, subjectKey).map(o => o.key + '. ' + o.text).join('\n'),
  };
}
