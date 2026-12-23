// 视图 HTML 生成：与旧 quiz_spa_template.html 的渲染函数逐字对齐，保证 legacy.css 的类名与层级不变。
// 这里的函数都是纯函数：第一个参数是状态上下文（Pinia store 实例或其派生对象），不直接访问 DOM。
import { COLL_NAME, JUMP_PAGE_SIZE, MODE_NAME, SORT_NAME, TYPE_DEFS, TYPE_SCORE } from './constants.js';
import { esc, renderInlineText, renderRichText } from './rich.js';
import {
  answerMatches, answerModeName, answerNoteText, canonicalToDisplay, displayOptions, inAns,
  isShort, noAnswerText, questionBadgeText, rateText,
} from './quiz.js';

// ---- 顶部上下文行：集合徽章 + 模式徽章 + 筛选摘要 ----
export function contextHtml(st, mode, extra, eff) {
  const types = st.types || [];
  const typesCn = types.length
    ? types.map(v => (TYPE_DEFS.find(x => x[0] === v) || [v, v])[1]).join('、')
    : '全部题型';
  const tagParts = [];
  if (st.chapter) {
    const ch = eff && eff.chapters.find(c => c.key === st.chapter);
    tagParts.push('章节：' + (ch ? (ch.name || ch.key) : st.chapter));
  }
  if (st.points && st.points.length) tagParts.push('知识点 ' + st.points.length + ' 个');
  const isWrong = st.collection === 'wrong' || st.collection === 'wrongRemain';
  const sub = [typesCn, (isWrong ? SORT_NAME[st.wrongSort] || '' : ''), ...tagParts].filter(Boolean).join(' · ');
  const lead = extra ? `<span class="ctx-pos">${esc(extra)}</span>` : '';
  const tail = sub ? `<span class="ctx-filter" data-ui="contextFilter">${lead ? ' · ' : ''}${esc(sub)}</span>` : '';
  return `<span class="ctx-badge" data-ui="contextBadges">${esc(COLL_NAME[st.collection])}</span>`
    + `<span class="ctx-mode" data-ui="contextBadges">${esc(MODE_NAME[mode] || mode)}</span>`
    + (lead || tail ? `<span class="ctx-sub">${lead}${tail}</span>` : '');
}

// ---- 状态卡（加载中 / 加载失败 / 锚定恢复中 / 空池） ----
export function statusCardHtml(message, html) {
  return `<div class="card empty">${html || esc(message)}</div>`;
}
export function bankErrorCardHtml(message) {
  return `<div class="card empty">${esc(message)}`
    + `<div class="bar" style="justify-content:center"><button type="button" data-a="retry">重试加载</button></div></div>`;
}
export function moreErrorCardHtml(message) {
  return `<div class="card pager-note">下一页加载失败：${esc(message)}`
    + `<button type="button" data-a="retry-more">重试加载下一页</button></div>`;
}
export function emptyPoolMessageHtml(st, kw) {
  const isWrong = st.collection === 'wrong' || st.collection === 'wrongRemain';
  const wrongCount = Object.keys(st.wrong || {}).length;
  if (isWrong && !kw && !wrongCount) {
    return '错题集合还是空的。<br>切到「刷题模式」答题，答错的题会自动收进这里；也可以在题目上点「★ 加入错题集」。';
  }
  if (isWrong && !kw) {
    return st.collection === 'wrongRemain'
      ? '剩余错题已经刷完，错题集里的题都已掌握或移出。'
      : '错题集合里的题在当前筛选条件下没有可显示的内容。';
  }
  if (st.collection === 'remain' && !kw && !(st.types || []).length) {
    return '剩余题 = 没答对过、且不在错题集的题。当前题库里没有符合这个口径的题了（答对或收进错题集都会移出剩余题），可以切到「全部题目」复习，或换个题型 / 搜索条件。';
  }
  if (st.collection === 'wrongRemain' && !kw) {
    return '剩余错题已经刷完，错题集里的题都已掌握或移出。';
  }
  return '当前筛选条件下没有题目，换个题型或题目集合试试。';
}
export function emptyCardHtml(inner) {
  return `<div class="card empty">${inner}</div>`;
}
export function doneCardHtml(st) {
  const attempts = st.attempts || {};
  const doneN = Object.keys(attempts).filter(id => +((attempts[id] || {}).total) > 0).length;
  const rightN = Object.keys(st.right || {}).length;
  const wrongN = Object.keys(st.wrong || {}).length;
  return `<div class="card empty done-card" data-ui="doneCard"><b>🎉 本轮已刷完</b>`
    + `<div class="stat" data-done-note>__EMPTY_POOL__</div>`
    + `<div class="stat" data-done-stats>已做 ${doneN} 题 · 正确 ${rightN} 题 · 错题 ${wrongN} 题</div>`
    + `<div class="bar" style="justify-content:center">`
    + `<button type="button" data-a="done-wrong">去错题集</button>`
    + `<button type="button" data-a="done-all">切到全部题目</button>`
    + `<button type="button" data-a="done-again">再刷一轮</button>`
    + `</div></div>`;
}
// 完成卡片里的说明文案含 <br>，单独替换而不是走 esc()，与旧模板一致。
export function doneCardWithNote(st, kw) {
  return doneCardHtml(st).replace('__EMPTY_POOL__', emptyPoolMessageHtml(st, kw));
}

// ---- 题卡公共片段 ----
export function qheadHtml(o) {
  let h = '<div class="card-head">';
  h += `<span class="qhead-badges"><span class="qtype-badge" data-qtype="${esc(o.type)}">${esc(o.badge)}</span></span>`;
  if (o.tagHtml) h += `<span class="q-tags" data-ui="cardTags">${o.tagHtml}</span>`;
  h += '<span class="qhead-ops">'
    + `<button type="button" class="qpos-btn" ${o.jumpAttr}="${o.jumpAction}" title="点击打开题号跳转网格" aria-label="第 ${o.pos} / ${o.total} 题，点击打开题号跳转"><span>${o.pos} / ${o.total} 题</span><span class="qpos-icon" aria-hidden="true">▦</span></button>`
    + (o.starHtml || '') + '</span></div>';
  return h;
}
export function qheadStarHtml(q, st, mem) {
  if (mem) return '';
  if (st.wrong && st.wrong[q.id]) {
    return `<button type="button" class="star-btn starred qhead-star" data-a="master" aria-pressed="true" title="点击移出错题集（S）" aria-label="移出错题集">★</button>`;
  }
  return `<button type="button" class="star-btn qhead-star" data-a="star" aria-pressed="false" title="点击加入错题集（S）" aria-label="加入错题集">☆</button>`;
}
export function questionTagHtml(q, eff) {
  if (!q || !eff) return '';
  let h = '';
  const ch = q.chapter && eff.chapters.find(c => c.key === q.chapter);
  const chName = ch ? String(ch.name || ch.key) : '';
  if (ch) h += `<span class="tag chapter" data-tag-chapter="${esc(ch.key)}">${esc(chName)}</span>`;
  if (Array.isArray(q.points) && q.points.length) {
    const byKey = new Map(eff.points.map(p => [p.key, p]));
    q.points.forEach(k => {
      const p = byKey.get(k);
      if (!p) return;
      const pName = String(p.name || p.key);
      if (ch && chName && pName && chName.includes(pName)) return;
      h += `<span class="tag point" data-tag-point="${esc(p.key)}">${esc(pName)}</span>`;
    });
  }
  return h;
}
export function ansText(q, subjectKey) {
  if (q.type === 'judge') {
    const m = { A: '正确 √', B: '错误 ×' }[q.answerLetters];
    return m || renderInlineText(q.answer || noAnswerText(q));
  }
  if (q.answerLetters) {
    const disp = canonicalToDisplay(q, q.answerLetters, subjectKey) || q.answerLetters;
    return esc(disp) + '　' + displayOptions(q, subjectKey)
      .filter(o => q.answerLetters.includes(o.canon)).map(o => renderInlineText(o.text)).join(' / ');
  }
  return renderInlineText(q.answer || noAnswerText(q));
}
export function ansBlockHtml(q, visible, subjectKey) {
  const parts = [`<div class="ans-answer"><b>答案：</b>${ansText(q, subjectKey)}</div>`];
  if (q.explain) {
    const src = q.explainSource ? `（${esc(q.explainSource)}）` : '';
    parts.push(`<div class="ans-explain" data-ui="explain"><span class="stat">解析${src}：</span>${renderRichText(q.explain)}</div>`);
  }
  parts.push(`<div class="ans-source" data-ui="source"><span class="stat">来源：${esc((q.sources || []).join(' , '))}</span></div>`);
  const note = answerNoteText(q);
  if (note) parts.push(`<div class="ans-note" data-ui="answerNote"><span class="stat">${esc(note)}</span></div>`);
  return `<div class="ans" style="display:${visible ? 'block' : 'none'}">${parts.join('')}</div>`;
}

// ---- 刷题 / 背题题卡（含吸底操作栏） ----
// ctx: {st, eff, subjectKey, mode, verdict, answerHiddenId, locked, pos, total,
//       dropWrongOnCorrect, answerMode, draft}
export function cardHtml(q, m, ctx) {
  const st = ctx.st;
  const mem = m === 'mem';
  const v = ctx.verdict;
  const hiddenAns = ctx.answerHiddenId === q.id && !mem;
  const showAns = !hiddenAns && (mem || (v && v.id === q.id) || !!st.revealed[q.id]);
  const picked = st.picks[q.id] || [];
  const done = st.done[q.id];
  const locked = !mem && ctx.locked;
  const ansVisible = !hiddenAns && (showAns || !!done);
  const ws = { total: 0, wrong: 0, rate: 0 };
  const a = (st.attempts || {})[q.id] || {};
  ws.total = Math.max(0, +a.total || 0);
  ws.wrong = Math.max(0, +a.wrong || 0);
  ws.rate = ws.total > 0 ? ws.wrong / ws.total : 0;
  const inWrong = !!(st.wrong && st.wrong[q.id]);
  const total = ctx.total;
  const pos = Math.min(ctx.pos, total);
  const tagHtml = questionTagHtml(q, ctx.eff);
  let h = `<div class="card" data-id="${q.id}">` + qheadHtml({
    type: q.type, badge: questionBadgeText(q), tagHtml,
    pos, total, jumpAttr: 'data-a', jumpAction: 'jump', starHtml: qheadStarHtml(q, st, mem),
  });
  h += '<div class="card-tags card-meta" data-ui="cardTags">';
  if (q.count > 1) h += `<span class="tag hot">出现 ×${q.count}</span>`;
  if (ws.wrong > 0 || inWrong) h += `<span class="tag err">错 ${ws.wrong} / 共 ${ws.total}${ws.total ? ' · ' + rateText(ws) : ''}</span>`;
  if (inWrong) h += '<span class="tag ok">在错题集中</span>';
  if (inWrong && st.right[q.id] && !ctx.dropWrongOnCorrect) h += '<span class="tag">已答对·按设置保留</span>';
  if (q.answerSource && q.answerSource !== '正确答案') {
    const hot = q.answerSource === '我的答案' || q.answerSource === '原页无答案' ? ' hot' : '';
    h += `<span class="tag${hot}">答案依据:${esc(q.answerSource)}</span>`;
  }
  h += `</div><div class="stem rich-text">${renderRichText(q.stem)}</div>`;
  const subjectKey = ctx.subjectKey;
  const opts = displayOptions(q, subjectKey);
  if (q.options && q.options.length) {
    opts.forEach(o => {
      let cls = 'opt' + (mem ? ' readonly' : '') + (locked ? ' locked' : '');
      if (!mem && picked.includes(o.canon)) cls += ' sel';
      if (!hiddenAns && (showAns || done || mem)) {
        if (inAns(q, o.canon)) cls += ' right';
        else if (!mem && picked.includes(o.canon)) cls += ' wrong';
      }
      h += `<div class="${cls}" data-k="${o.key}"><span class="k">${o.key}</span><span class="opt-text rich-text">${renderInlineText(o.text)}</span></div>`;
    });
  } else if (isShort(q) && !mem) {
    const draft = ctx.draft == null ? (st.notes[q.id] || '') : ctx.draft;
    const noteRo = q.type === 'blank' && locked;
    const notePh = noteRo ? '本题已判定，翻题后可重做'
      : q.type === 'blank' ? '填写答案，按 Enter 检查；Shift+Enter 换行'
      : '自己写下答案 / 程序运行结果，写完按 显示答案 对照';
    h += `<textarea${noteRo ? ' readonly aria-readonly="true"' : ''} placeholder="${notePh}" aria-label="作答草稿" data-note="${q.id}">${esc(draft)}</textarea>`;
  }
  if (v && v.id === q.id && !mem) {
    const textQ = !(q.options && q.options.length);
    const pickedText = q.type === 'judge' ? (v.picked || '') : (textQ ? (v.picked || '') : canonicalToDisplay(q, v.picked, subjectKey));
    const ansDisp = q.type === 'judge' ? (v.ans || '—') : (textQ ? (v.ans || '—') : (canonicalToDisplay(q, q.answerLetters, subjectKey) || v.ans || '—'));
    const nullTip = q.answerSource === '原页无答案' ? '原页未提供答案，请结合课本核对' : '这道题老师没标注答案，按作业答案对照';
    const modeTip = q.type === 'blank' && v.ok !== null && q.answer ? `（${answerModeName(v.mode || ctx.answerMode)}）` : '';
    const pickedLabel = textQ ? '你填' : '你选';
    h += `<div class="verdict ${v.ok ? 'ok' : (v.ok === null ? '' : 'no')}" data-ui="verdict">`
      + `${v.ok === true ? '✔ 正确，自动进入下一题' : v.ok === false ? '✘ 答错了 —— 已加入错题集，看完解析再下一题' : '⚠ ' + nullTip}${modeTip}`
      + `<span>${pickedLabel}：${esc(pickedText || (textQ ? '（未填）' : '（未选）'))}　正确：${esc(ansDisp)}</span></div>`;
  }
  {
    const draft = ctx.draft == null ? (st.notes[q.id] || '') : ctx.draft;
    const verdictShown = !!(v && v.id === q.id);
    if (!mem && isShort(q) && ansVisible && !verdictShown && String(draft).trim() && q.answer) {
      const matched = answerMatches(q, draft, ctx.answerMode);
      if (matched !== null) {
        const extra = q.type === 'short' ? '，请自行判断' : '';
        h += `<div class="hint match-hint" data-ui="matchHint">${matched ? '✔ 与参考答案匹配' : '✘ 与参考答案不匹配'}（${answerModeName(ctx.answerMode)}，仅供参考${extra}）</div>`;
      }
    }
  }
  if (locked) h += '<div class="bar"><span class="stat">本题已判定，翻题后可重做</span></div>';
  h += ansBlockHtml(q, ansVisible, subjectKey);
  const btnsMain = [];
  const verdictShown = !!(v && v.id === q.id);
  if (!mem) {
    const canSubmit = q.type === 'multi' && picked.length && !verdictShown && !locked;
    if (!ansVisible) {
      if (q.type === 'blank' && !locked) {
        btnsMain.push('<button type="button" class="primary" data-a="check-blank" title="检查填空答案（Enter）">检查答案<span class="kbd-hint">Enter</span></button>');
      } else {
        const revealCls = canSubmit ? 'ghost' : 'primary';
        btnsMain.push(`<button type="button" class="${revealCls}" data-a="reveal" title="显示答案（Ctrl+Enter）">显示答案<span class="kbd-hint">Ctrl+Enter</span></button>`);
      }
    } else {
      btnsMain.push('<button type="button" class="ghost" data-a="reveal" title="隐藏答案（Ctrl+Enter）">隐藏答案<span class="kbd-hint">Ctrl+Enter</span></button>');
    }
    if (canSubmit) {
      btnsMain.push('<button type="button" class="primary" data-a="submit" title="提交多选判定（Enter）">提交判定<span class="kbd-hint">Enter</span></button>');
    }
    if (isShort(q) && ansVisible && !verdictShown && !locked) {
      btnsMain.push('<button type="button" data-a="self-ok">✔ 我答对了</button>');
      btnsMain.push('<button type="button" data-a="self-no">✘ 我答错了</button>');
    }
    if (inWrong) btnsMain.push('<button type="button" class="star-btn starred" data-a="master" aria-pressed="true" title="点击移出错题集（S）">★ 移出错题集<span class="kbd-hint">S</span></button>');
    else btnsMain.push('<button type="button" class="star-btn" data-a="star" aria-pressed="false" title="点击加入错题集（S）">☆ 加入错题集<span class="kbd-hint">S</span></button>');
  }
  const nextPrimary = mem || verdictShown || ansVisible;
  const prevBtn = '<button type="button" class="nav-btn ghost" data-a="prev" title="上一题（←）"><span>上一题</span><span class="kbd-hint">←</span></button>';
  const nextBtn = `<button type="button" class="nav-btn${nextPrimary ? ' primary' : ''}" data-a="next" title="下一题（→）"><span>下一题</span><span class="kbd-hint">→</span></button>`;
  h += `<div class="card-footer" data-ui="actions">${prevBtn}${btnsMain.length ? `<div class="action-main">${btnsMain.join('')}</div>` : ''}${nextBtn}</div></div>`;
  const jumpDock = '<button type="button" class="nav-jump" data-a="jump" title="打开题号跳转网格">题号</button>';
  h += `<div class="q-dock" data-ui="actions" aria-label="底部操作栏">${prevBtn}${jumpDock}${nextBtn}</div>`;
  return h;
}

// ---- 全真模考 ----
export function examStatusHtml(message, buttons) {
  return `<div class="card empty">${esc(message)}${buttons ? `<div class="bar" style="justify-content:center">${buttons}</div>` : ''}</div>`;
}
export function examCardHtml(q, ctx) {
  const st = ctx.st;
  const p = (st.exam && st.exam.picks[q.id]) || [];
  const tagHtml = questionTagHtml(q, ctx.eff);
  const head = qheadHtml({
    type: q.type, badge: questionBadgeText(q),
    pos: ctx.pos, total: ctx.total, jumpAttr: 'data-e', jumpAction: 'jump',
  });
  let h = `<div class="card">${head}${tagHtml ? `<div class="card-tags" data-ui="cardTags">${tagHtml}</div>` : ''}`
    + `<div class="stem rich-text">${renderRichText(q.stem)}</div>`;
  displayOptions(q, ctx.subjectKey).forEach(o => {
    h += `<div class="opt ${p.includes(o.canon) ? 'sel' : ''}" data-e-k="${o.key}" data-e-id="${q.id}"><span class="k">${o.key}</span><span class="opt-text rich-text">${renderInlineText(o.text)}</span></div>`;
  });
  return h + '</div>' + examFooterHtml()
    + '<div class="hint" data-ui="shortcutHint">⌨ <kbd>A</kbd>~<kbd>D</kbd>/<kbd>1</kbd>~<kbd>6</kbd> 选项（单选、判断选完自动跳下一题）· <kbd>←</kbd><kbd>→</kbd> 翻题 · <kbd>Enter</kbd> 交卷</div>';
}
export function examFooterHtml() {
  const prev = '<button type="button" class="nav-btn ghost" data-e="prev" title="上一题（←）">← 上一题</button>';
  const jump = '<button type="button" class="nav-jump" data-e="jump" title="打开题号跳转网格">题号</button>';
  const next = '<button type="button" class="nav-btn primary" data-e="next" title="下一题（→）">下一题 →</button>';
  const submit = '<button type="button" class="exam-submit-btn" data-e="submit" title="交卷并批改（Space / Enter）">交卷并批改</button>';
  return `<div class="card-footer exam-actions" data-ui="actions">${prev}<div class="action-main">${submit}</div>${next}</div>`
    + `<div class="q-dock" data-ui="actions" aria-label="底部操作栏">${prev}${jump}${next}</div>`;
}
// 交卷后的得分卡 + 逐题解析明细。rows 由 store 的 examRows 生成（已含显示态字母）。
export function examResultHtml(ctx, rows) {
  const { collName, count, full, score, minutes } = ctx;
  const head = `<div class="card"><b>${esc(collName)} · 模考得分（客观题 ${count} 题，满分 ${full}）：${score}</b>`
    + `<div class="stat">用时 ${minutes} 分钟。阅读程序等主观题不计入自动判分，请另按复习指南手写练习。</div>`
    + '<div class="bar"><button type="button" data-e="again">再来一轮</button> <button type="button" data-e="mem">背题看</button> <button type="button" data-e="wrong">📕 去看错题集合</button></div></div>';
  const detail = rows.map(r => `<div class="card"><span class="tag">${r.typeLabel}</span> ${r.no}. ${renderRichText(r.stem)}`
    + `<div class="ans"><b>你的答案：${r.pDisp || '（未作答）'}</b>　<b>正确：${r.ansDisp}</b> `
    + `${r.ok ? '<span style="color:var(--ok)">✔</span>' : '<span style="color:var(--no)">✘</span>'}<br>${renderRichText(r.optsDisp)}</div></div>`).join('');
  return head + detail;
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

// ---- 题号跳转弹窗 ----
function jumpTypeLabel(g) { return (TYPE_DEFS.find(x => x[0] === g) || [g, g])[1]; }
function jumpItemBtn(idx, pos, id, state, cur, exam) {
  const stateClass = { right: 'is-right', wrong: 'is-wrong', done: 'is-done', todo: 'is-todo' };
  const cls = ['jump-item', stateClass[state] || 'is-todo'];
  if (cur) cls.push('is-current');
  const stateText = exam
    ? (state === 'done' ? '已做' : '未做')
    : (state === 'right' ? '正确' : state === 'wrong' ? '错误' : '未做');
  const aria = `第 ${pos} 题，${stateText}${cur ? '，当前题' : ''}`;
  return `<button type="button" class="${cls.join(' ')}" data-jump-idx="${idx}" data-jump-id="${id}" aria-label="${aria}"${cur ? ' aria-current="true"' : ''}>${pos}</button>`;
}
function legendHtml(items, counts) {
  return items.map(([k, label]) => {
    const n = counts && Object.prototype.hasOwnProperty.call(counts, k) ? ' ' + counts[k] : '';
    return `<span><i class="jdot ${k}"></i>${label}${n}</span>`;
  }).join('');
}
// ctx: {modeIsExam, entries, filtered, types, page, loading, error, hasIndex, total,
//       statusOf(id), currentId, kw, chapter, stateCounts}
export function jumpHtml(ctx) {
  if (ctx.modeIsExam) {
    const entries = ctx.entries || [];
    let grid = '';
    entries.forEach((e, i) => { grid += jumpItemBtn(i, i + 1, e.id, ctx.statusOf(e.id), i === ctx.currentIdx, true); });
    return {
      grid: grid || '<span class="stat point-empty">当前筛选条件下没有可跳转的题目</span>',
      pills: '', pillsVisible: false,
      legend: legendHtml([['todo', '未做'], ['done', '已做'], ['current', '当前题']]),
      pager: '', pagerVisible: false,
      note: `本场模考共 ${entries.length} 题，点击题号直接跳转。`,
    };
  }
  const entries = ctx.filtered || [];
  const pages = Math.max(1, Math.ceil(entries.length / JUMP_PAGE_SIZE));
  const page = Math.max(0, Math.min(ctx.page, pages - 1));
  const slice = entries.slice(page * JUMP_PAGE_SIZE, (page + 1) * JUMP_PAGE_SIZE);
  const counts = { todo: 0, right: 0, wrong: 0 };
  let grid = '';
  slice.forEach(e => {
    const state = ctx.statusOf(e.id);
    counts[state] = (counts[state] || 0) + 1;
    grid += jumpItemBtn(e.pos, e.pos + 1, e.id, state, e.id === ctx.currentId, false);
  });
  const pills = (ctx.hasIndex && (ctx.typeCounts || []).length)
    ? ctx.typeCounts.map(([g, n]) => `<button type="button" class="jump-type-pill" data-jt="${esc(g)}" aria-pressed="${ctx.types.includes(g) ? 'true' : 'false'}" title="${esc(jumpTypeLabel(g))}（共 ${n} 题，点击${ctx.types.includes(g) ? '取消' : '筛选'}）">${esc(jumpTypeLabel(g))} ${n}</button>`).join('')
    : '';
  const pager = pages > 1
    ? `<button type="button" data-jp="prev"${page <= 0 ? ' disabled' : ''} title="上一屏题号">‹ 上一页</button>`
      + `<span class="jump-page-note">第 ${page + 1} / ${pages} 屏</span>`
      + `<button type="button" data-jp="next"${page >= pages - 1 ? ' disabled' : ''} title="下一屏题号">下一页 ›</button>`
      + '<label class="stat">跳转到题号 <input id="jumpGoto" type="number" min="1" step="1" placeholder="题号" aria-label="跳转到题号"></label>'
      + '<button type="button" data-jp="goto" title="定位到该题号所在屏（也可回车）">定位</button>'
    : '';
  let note;
  if (ctx.error) {
    note = `题号索引加载失败：${ctx.error}。暂时只列出已载入的 ${entries.length} 个题号，关闭后重开可重试，不影响继续刷题。`;
  } else if (!ctx.hasIndex && ctx.loading) {
    note = `正在按当前筛选加载全量题号索引，暂时显示已载入的 ${entries.length} 个题号…`;
  } else if (!ctx.hasIndex) {
    note = `当前列表共 ${entries.length} 题，点击题号直接跳转。`;
  } else {
    if (!entries.length) note = `当前筛选共 ${ctx.total} 题，没有可跳转的题号。`;
    else {
      const start = page * JUMP_PAGE_SIZE;
      const end = Math.min(start + JUMP_PAGE_SIZE, entries.length) - 1;
      note = `当前筛选共 ${ctx.total} 题，本屏显示题号 ${entries[start].pos + 1}–${entries[end].pos + 1}（第 ${page + 1}/${pages} 屏），点击题号直接跳转。`;
    }
    const parts = [];
    if (ctx.kw) parts.push(`关键词「${ctx.kw}」`);
    if (ctx.chapter) parts.push('章节：' + ctx.chapter);
    if (ctx.types.length) parts.push('题型：' + ctx.types.map(jumpTypeLabel).join('/'));
    if (parts.length) note += ' 生效筛选：' + parts.join(' · ') + '。';
  }
  return {
    grid: grid || '<span class="stat point-empty">当前筛选条件下没有可跳转的题目</span>',
    pills, pillsVisible: !!pills,
    legend: legendHtml([['todo', '未做'], ['right', '正确'], ['wrong', '错误'], ['current', '当前题']], counts),
    pager, pagerVisible: pages > 1,
    note, page, pages,
  };
}

// ---- 统计弹窗 ----
export function statsBodyHtml(overview, stats, activeChapter) {
  const ovCards = [
    ['总题数', String(overview.total)],
    ['已练', String(overview.practiced)],
    ['做对', String(overview.correct)],
    ['正确率', overview.rate === null ? '—' : overview.rate + '%'],
    ['错题集', String(overview.wrong)],
  ].map(([label, value]) => `<div class="stats-ov"><span class="stat">${label}</span><b>${value}</b></div>`).join('');
  let html = `<div class="stats-overview">${ovCards}</div>`;
  if (stats && stats.length) {
    const cards = stats.map(s => {
      const label = s.rate === null ? '—' : s.rate + '%';
      return `<div class="chapter-stat${activeChapter === s.key ? ' active' : ''}" data-chapter="${esc(s.key)}" data-total="${s.total}" data-practiced="${s.practiced}" data-correct="${s.correct}" data-rate="${s.rate === null ? '' : s.rate}">`
        + `<div class="cs-top"><span class="cs-name">${esc(s.name)}</span></div>`
        + `<div class="cs-bottom"><span class="cs-num">共 ${s.total} 题 · 已练 ${s.practiced} · 做对 ${s.correct}</span>`
        + `<span class="cs-rate${s.rate === null ? ' none' : ''}">${label}</span></div></div>`;
    }).join('');
    html += '<div class="chapter-stats-head"><b>按章节正确率</b><span class="stat">做对题数 ÷ 已练题数（仅统计已作答题目）</span></div>'
      + `<div class="chapter-stats-grid">${cards}</div>`;
  } else {
    html += '<p class="help-note">当前科目暂无考纲标签统计，以上为总体进度。</p>';
  }
  return html;
}
