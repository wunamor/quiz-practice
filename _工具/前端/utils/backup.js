// 学习记录备份与错题集导出：文本构造、解析校验与浏览器下载。
import { RECORD_APP, SORT_NAME } from './constants.js';
import { QuizCore } from './storage/core.js';
import { canonicalToDisplay, displayOptions, wrongStat, rateLabel } from './quiz.js';

export function buildRecordText(ctx) {
  const { active, state, account } = ctx || {};
  const out = {
    app: RECORD_APP,
    version: 1,
    subject: active ? active.subject.name : '',
    subjectKey: active ? active.key : '',
    exportedAt: new Date().toISOString(),
  };
  // 已登录云同步时附带只读账号信息（仅用户名/角色），不包含密码或会话凭据。
  if (account && account.username) out.account = { username: account.username, role: account.role || 'user' };
  out.state = state;
  return JSON.stringify(out, null, 2);
}

const KNOWN_FIELDS = ['attempts', 'wrong', 'right', 'done', 'revealed', 'picks', 'notes', 'types', 'collection', 'mode', 'idx', 'order', 'wrongSort', 'kw', 'chapter', 'points', 'exam', 'ui', 'opts', 'sync', 'lastId'];

export function parseRecordText(text, ctx) {
  const active = ctx && ctx.active;
  let obj;
  try { obj = JSON.parse(String(text || '').trim()); }
  catch (e) { return { error: '不是有效的 JSON 文本' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: '备份内容格式不正确' };
  if (obj.app && obj.app !== RECORD_APP) return { error: '这不是本刷题页的备份文件' };
  if (obj.subjectKey && active && obj.subjectKey !== active.key) {
    return { error: `这份备份属于「${obj.subject || obj.subjectKey}」，当前页面是「${active.subject.name}」` };
  }
  if (!obj.subjectKey && obj.subject && active && obj.subject !== active.subject.name) {
    return { error: `这份备份属于「${obj.subject}」，当前页面是「${active.subject.name}」` };
  }
  const raw = (obj.state && typeof obj.state === 'object' && !Array.isArray(obj.state)) ? obj.state : obj;
  if (!KNOWN_FIELDS.some(k => k in raw)) return { error: '文本里没有刷题学习记录字段' };
  return { state: QuizCore.normalizeState(raw) };
}

// 错题集导出文本：按错题顺序输出，选项带「← 正确 / ← 你选的」标注。
export function formatWrongBookText(sorted, ctx) {
  const { subjectName, state, wrongSort, subjectKey } = ctx || {};
  const st = state || {};
  const dropWrongOnCorrect = !(st.opts && st.opts.dropWrongOnCorrect === false);
  let t = `${subjectName} · 错题集（${SORT_NAME[wrongSort] || wrongSort}）\n`;
  t += `导出时间：${new Date().toLocaleString()}\n\n`;
  sorted.forEach((q, i) => {
    const ws = wrongStat(q, st);
    const picked = (st.attempts[q.id] || {}).lastPick || (st.wrong[q.id] || {}).pick || '';
    const kept = (!dropWrongOnCorrect && st.right[q.id]) ? '　（已答对·按设置保留）' : '';
    t += `${i + 1}. [${q.type}] ${q.stem}${kept}\n`;
    displayOptions(q, subjectKey).forEach(o => {
      const correct = (q.answerLetters || '').includes(o.canon);
      const mine = !correct && picked.includes(o.canon);
      t += `   ${o.key}. ${o.text}${correct ? '   ← 正确' : ''}${mine ? '   ← 你选的' : ''}\n`;
    });
    const ansDisp = q.type === 'judge'
      ? ({ A: '正确 √', B: '错误 ×' }[q.answerLetters] || q.answer || '—')
      : (canonicalToDisplay(q, q.answerLetters, subjectKey) || q.answer || '—');
    t += `   答案：${ansDisp}   已错 ${ws.wrong} 次 / 共 ${ws.total} 次（错误率 ${rateLabel(ws)}）   来源：${(q.sources || []).join(' , ')}\n`;
    t += `   答案依据：${q.answerSource || '未标注'}\n`;
    if (q.explain) {
      const es = q.explainSource ? `（${q.explainSource}）` : '';
      t += `   解析${es}：${q.explain}\n`;
    }
    t += '\n';
  });
  return t;
}

function triggerDownload(blob, filename) {
  try {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  } catch (e) { /* 忽略下载失败 */ }
}

export function downloadRecordText(text, subjectName) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  triggerDownload(blob, `${subjectName}-学习记录-${new Date().toISOString().slice(0, 10)}.json`);
}

export function downloadWrongBook(text, subjectName) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  triggerDownload(blob, `${subjectName}-错题集.txt`);
  try {
    // 与旧模板一致：导出 txt 的同时顺手复制到剪贴板，失败不打扰用户。
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
  } catch (e) { /* 忽略剪贴板失败 */ }
}

export function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
  } catch (e) { /* 忽略 */ }
  return Promise.reject(new Error('clipboard_unavailable'));
}
