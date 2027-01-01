// 全局键盘快捷键：顺序与旧 quiz_spa_template.html 的 keydown 监听逐段对齐。
// 弹窗优先 → 浮层/抽屉 → 筛选 Esc → 草稿框 Esc/Enter → 输入控件早退 → 模考 → 背题 → 刷题。
import { KEYMAP } from '../utils/constants.js';
import { displayOptions, isShort } from '../utils/quiz.js';
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';
import { useJumpStore } from '../stores/jump.js';
import { useFiltersStore } from '../stores/filters.js';
import { useCloudStore } from '../stores/cloud.js';
import { useAiStore } from '../stores/ai.js';

// 老版本这些按钮聚焦时不拦截快捷键，交给浏览器原生 click。
const PASSTHROUGH_IDS = [
  'shortcutBtn', 'recordBtn', 'pcSettingsBtn', 'pcUiEntry', 'pcCloudEntry', 'pcAiEntry', 'uiClose',
  'panelToggle', 'panelClose', 'panelAiBtn', 'statsBtn', 'statsClose', 'pointSearchClear',
  'filterToggle', 'panelFilterToggle', 'filterDone', 'jumpClose', 'aiSettingsClose', 'aiNoticeClose', 'aiAskClose',
];

export function createShortcutHandler() {
  return function onKeydown(e) {
    const quiz = useQuizStore();
    const ui = useUiStore();
    const jump = useJumpStore();
    const filters = useFiltersStore();
    const cloud = useCloudStore();
    const isCtrlEnter = !e.altKey && (e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'enter';
    if ((e.ctrlKey || e.metaKey || e.altKey) && !isCtrlEnter) return;
    const modal = ui.modal;
    if (modal === 'mode') {
      if (e.key === 'Escape') { e.preventDefault(); quiz.modeModalAction('cancel'); }
      return;
    }
    if (modal === 'help') {
      if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); ui.closeHelp(); }
      return;
    }
    if (modal === 'record') {
      if (e.key === 'Escape') { e.preventDefault(); ui.closeModal('record'); }
      return;
    }
    if (modal === 'reset') {
      if (e.key === 'Escape') { e.preventDefault(); ui.closeModal('reset'); }
      return;
    }
    if (modal === 'ui') {
      if (e.key === 'Escape') { e.preventDefault(); quiz.closeUiModal(); }
      return;
    }
    if (modal === 'stats') {
      if (e.key === 'Escape') { e.preventDefault(); ui.closeStatsModal(); }
      return;
    }
    if (modal === 'practice') {
      if (e.key === 'Escape') { e.preventDefault(); ui.closePracticeModal(); }
      return;
    }
    if (modal === 'ai-settings') {
      if (e.key === 'Escape') { e.preventDefault(); ui.closeAiSettingsModal(); }
      return;
    }
    if (modal === 'ai-notice') {
      if (e.key === 'Escape') { e.preventDefault(); useAiStore().cancelBrowserNotice(); }
      return;
    }
    if (modal === 'ai-ask') {
      if (e.key === 'Escape') { e.preventDefault(); useAiStore().closeAskDialog(); }
      return;
    }
    if (modal === 'jump') {
      if (e.key === 'Escape') { e.preventDefault(); jump.closeJumpModal(); return; }
      const t = e.target;
      const inGoto = t && (t.id === 'jumpGoto' || (t.closest && t.closest('#jumpGoto')));
      if (inGoto && e.key === 'Enter') {
        e.preventDefault();
        const input = typeof document !== 'undefined' ? document.getElementById('jumpGoto') : null;
        quiz.jumpGotoNumber((t && t.value) || (input && input.value));
      }
      return;
    }
    if (cloud.pendingConflict) {
      if (e.key === 'Escape') { e.preventDefault(); cloud.conflictAction('cancel'); }
      return;
    }
    if (ui.pcSettingsOpen || ui.pcCloudOpen) {
      if (e.key === 'Escape') { e.preventDefault(); quiz.closePcLayers(); }
      return;
    }
    if (ui.panelOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (filters.filterOpen) filters.setFilterOpen(false);
        quiz.closePanel();
      }
      return;
    }
    if (e.key === 'Escape' && filters.filterOpen) { e.preventDefault(); filters.setFilterOpen(false); return; }
    const nt = e.target;
    // 草稿输入框里按 Esc 退出聚焦：把翻页/自评快捷键交还给页面。
    if (nt && e.key === 'Escape' && nt.tagName === 'TEXTAREA' && nt.dataset && nt.dataset.note) {
      e.preventDefault();
      if (typeof nt.blur === 'function') nt.blur();
      return;
    }
    if (nt && nt.tagName === 'TEXTAREA' && nt.dataset && nt.dataset.note
        && (e.key === 'Enter' || e.keyCode === 13) && !e.isComposing && !e.shiftKey
        && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const mNow = quiz.st.mode;
      if (mNow !== 'mem' && mNow !== 'exam') {
        const nq = quiz.currentQuestion;
        if (nq && String(nq.id) === String(nt.dataset.note) && nq.type === 'blank') {
          e.preventDefault();
          quiz.syncNoteInput(nt);
          const cur = quiz.currentQuestion;
          if (!cur) return;
          const vv = filters.verdict;
          const ansShown = filters.answerHiddenId !== cur.id && !!quiz.st.revealed[cur.id];
          // 已判定：Enter 不再判第二次，直接翻下一题（与选项锁定同口径）。
          if ((vv && vv.id === cur.id) || quiz.isJudgeLocked(cur)) { quiz.next(); return; }
          if ((quiz.st.notes[cur.id] || '').trim()) quiz.judgeBlank(cur, quiz.st.notes[cur.id] || '');
          else if (ansShown) { quiz.next(); return; }
          else quiz.reveal(cur);
          // 显示答案或判题后立即退出聚焦，后续再按 Enter / 方向键可直接翻题或使用全局快捷键。
          if (typeof nt.blur === 'function') nt.blur();
          return;
        }
      }
    }
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT'
      || (t.id && PASSTHROUGH_IDS.indexOf(t.id) >= 0))) return;
    if (t && t.closest && t.closest('button') && (e.key === ' ' || e.key === 'Enter')) return;
    const m = quiz.st.mode;
    const k = (e.key || '').toLowerCase();
    if (isCtrlEnter) {
      if (m !== 'exam' && m !== 'mem') {
        e.preventDefault();
        const q = quiz.currentQuestion;
        if (q) quiz.toggleReveal(q);
      }
      return;
    }
    if (e.key === '?' || (e.shiftKey && e.key === '/')) { e.preventDefault(); quiz.openHelp(); return; }
    if (m === 'exam') {
      const ex = quiz.st.exam;
      if (!ex || ex.submit) return;
      const list = quiz.examList;
      const q = list[ex.no];
      if (!q) return;
      const dispOpts = displayOptions(q, quiz.activeKey);
      if (Object.prototype.hasOwnProperty.call(KEYMAP, k) && dispOpts[KEYMAP[k]]) {
        e.preventDefault();
        quiz.examPick(q, dispOpts[KEYMAP[k]].key);
        return;
      }
      if (k === 'arrowright' || k === 'j') { e.preventDefault(); quiz.examMove(1); }
      else if (k === 'arrowleft' || k === 'k') { e.preventDefault(); quiz.examMove(-1); }
      else if (k === 'enter' || k === ' ') { e.preventDefault(); quiz.requestExamSubmit(); }
      return;
    }
    if (m === 'mem') {
      if (k === 'arrowright' || k === 'j') { e.preventDefault(); quiz.next(); }
      else if (k === 'arrowleft' || k === 'k') { e.preventDefault(); quiz.prev(); }
      else if (k === 'q') {
        const q = quiz.currentQuestion;
        if (q) { e.preventDefault(); useAiStore().requestAskAi(q); }
      }
      return;
    }
    if (filters.roundEnded) {
      // 剩余题/剩余错题结束页：左右方向键沿用刷题页翻页语义，其余答题快捷键不误改最后一题。
      if (k === 'arrowright' || k === 'j') { e.preventDefault(); quiz.next(); }
      else if (k === 'arrowleft' || k === 'k') { e.preventDefault(); quiz.prev(); }
      return;
    }
    const q = quiz.currentQuestion;
    if (!q) {
      // 空池（本轮已刷完）下 →/j 仍走 next()，由完成态判定给轻提示。
      if (k === 'arrowright' || k === 'j') { e.preventDefault(); quiz.next(); }
      return;
    }
    const dispOpts = displayOptions(q, quiz.activeKey);
    if (Object.prototype.hasOwnProperty.call(KEYMAP, k) && dispOpts.length) {
      const o = dispOpts[KEYMAP[k]];
      if (o) { e.preventDefault(); quiz.chooseKey(o.key); }
      return;
    }
    if (k === 'arrowright' || k === 'j') { e.preventDefault(); quiz.next(); }
    else if (k === 'arrowleft' || k === 'k') { e.preventDefault(); quiz.prev(); }
    else if (k === 's') { e.preventDefault(); quiz.toggleWrongSet(q); }
    else if (k === 'c') { e.preventDefault(); quiz.markByKey(true); }
    else if (k === 'x') { e.preventDefault(); quiz.markByKey(false); }
    else if (k === 'q') { e.preventDefault(); useAiStore().requestAskAi(q); }
    // Space 与 Enter 完全等价：选择题有选择就判定；填空题有草稿就按 Enter 同口径检查；
    // 其它未作答情况显示答案。显示答案也算“已处理”，翻走再回来会自动进入干净重做态。
    else if (k === 'enter' || k === ' ') {
      e.preventDefault();
      const v = filters.verdict;
      const ansShown = filters.answerHiddenId !== q.id
        && !!(quiz.st.revealed[q.id] || (quiz.st.done && quiz.st.done[q.id]));
      if ((v && v.id === q.id) || quiz.isJudgeLocked(q) || ansShown) { quiz.next(); return; }
      if (q.type === 'single' || q.type === 'judge' || q.type === 'multi') {
        const p = quiz.st.picks[q.id] || [];
        p.length ? quiz.judge(p) : quiz.reveal(q);
      } else if (q.type === 'blank') {
        const draft = (quiz.st.notes || {})[q.id] || '';
        String(draft).trim() ? quiz.judgeBlank(q, draft) : quiz.reveal(q);
      } else if (!isShort(q) || q.options.length) {
        const p = quiz.st.picks[q.id] || [];
        p.length ? quiz.judge(p) : quiz.reveal(q);
      } else quiz.reveal(q);
    }
  };
}

export function isNarrow() { return isNarrowViewport(); }
