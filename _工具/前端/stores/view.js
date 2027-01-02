// 视图渲染管线与填空自动聚焦：从 quiz.js 拆出的 Phase 8。
//
// 边界：本 store 只持有四处渲染产物（boxView / statText / context / progWidth）与填空聚焦态
// （focusTick / focusId），负责把各 store 的状态转成结构化视图模型供 Vue 模板渲染。
// 依赖核心状态机与计算口径的部分（重做清理、判题锁、题号/总数、本轮完成、当前题、落盘）
// 一律经 quizHost 回调核心，保持「quiz → view」单向静态依赖，绝不反向 import quiz.js。
import { defineStore } from 'pinia';
import { COLL_NAME, MODE_NAME } from '../utils/constants.js';
import {
  bankErrorCardView, contextView, doneCardView, emptyCardView,
  examQuestionView, examResultView, examStatusView,
  moreErrorCardView, questionView, statusCardView,
} from '../utils/render.js';
import { hasPhysicalKeyboard } from '../utils/runtime.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore } from './progress.js';
import { useFiltersStore } from './filters.js';
import { useTagsStore } from './tags.js';
import { useBankStore } from './bank.js';
import { useExamStore } from './exam.js';
import { getQuizHost } from './quizHost.js';

// 模考未组卷：按组卷状态机（失败 / 空池 / 进行中）驱动 startExam 并渲染对应状态卡。
function renderExamPending(view, meta) {
  if (meta.error) {
    view.setExamStatus(meta.error, [{ action: 'retry-exam', label: '重试组卷' }]);
    return;
  }
  if (meta.empty) {
    view.setExamStatus('当前筛选条件下没有可用于模考的客观题（单选/多选/判断）。', []);
    return;
  }
  if (!meta.loading) useExamStore().startExam();
  if (meta.error) { view.renderExamView(); return; }
  if (meta.empty) { view.renderExamView(); return; }
  view.setExamStatus('正在按当前筛选条件组卷…', []);
}

// 试卷题目缺失：按恢复状态机（失败重试 / 正在补拉）渲染对应状态卡。
function renderExamRestore(view, meta, missing) {
  if (meta.error) {
    view.setExamStatus(meta.error, [
      { action: 'retry-restore', label: '重试加载试卷' },
      { action: 'restart-exam', label: '重新开始模考' },
    ]);
    return;
  }
  if (!meta.loading) useExamStore().restoreExamQuestions(missing);
  if (!meta.loading && meta.error) { view.renderExamView(); return; }
  view.setExamStatus('正在恢复本场模考试卷…', []);
}

// 模考已交卷：一次性计分后渲染得分卡与逐题统计。
function renderExamFinished(view, st, list) {
  const exam = useExamStore();
  exam.scoreExamIfNeeded();
  const rows = exam.examRows;
  let sc = 0, full = 0;
  rows.forEach(r => { full += r.score; if (r.ok) sc += r.score; });
  view.context = contextView(st, 'exam', `已交卷 · ${list.length} 题`, useTagsStore().effectiveTags);
  view.statText = `${COLL_NAME[st.collection]} · 全真模考 · 得分 ${sc} / ${full}`;
  view.progWidth = '100%';
  view.boxView = examResultView({
    collName: COLL_NAME[st.collection], count: list.length, full, score: sc,
    minutes: Math.round((Date.now() - (st.exam.start || Date.now())) / 60000),
  }, rows);
}

// 模考进行中：渲染当前题；题号越界时标记交卷并落盘重绘。
function renderExamQuestion(view, st, list) {
  const q = list[st.exam.no];
  if (!q) {
    st.exam.submit = true;
    const host = getQuizHost();
    if (host && typeof host.save === 'function') host.save();
    view.renderExamView();
    return;
  }
  const answered = list.filter(item => (st.exam.picks[item.id] || []).length).length;
  view.context = contextView(st, 'exam', '', useTagsStore().effectiveTags);
  view.statText = `${COLL_NAME[st.collection]} · 全真模考 · 已作答 ${answered} 题`;
  view.progWidth = (100 * (st.exam.no + 1) / list.length) + '%';
  view.boxView = examQuestionView(q, view.viewCtx({ pos: st.exam.no + 1, total: list.length }));
}

export const useViewStore = defineStore('view', {
  state: () => ({
    // 视图渲染产物（与旧模板 render() 写的四处 DOM 一一对应）：草稿输入只在 input 事件里落盘，
    // 不更新 boxView，避免打字时触发模板重绘、打断光标。
    boxView: { kind: 'none' },
    statText: '',
    context: null,
    progWidth: '0',
    // 填空自动聚焦：换题自增 focusTick，并记下应聚焦的题号；同一题重绘不抢光标。
    focusTick: 0,
    focusId: 0,
  }),
  actions: {
    // 渲染上下文：把散在各 store 的会话态打包给 utils/render.js 的纯函数。
    viewCtx(extra) {
      const progress = useProgressStore();
      const filters = useFiltersStore();
      const host = getQuizHost();
      return Object.assign({
        st: progress.st,
        eff: useTagsStore().effectiveTags,
        subjectKey: useCatalogStore().activeKey,
        verdict: filters.verdict,
        answerHiddenId: filters.answerHiddenId,
        dropWrongOnCorrect: progress.dropWrongOnCorrect,
        answerMode: progress.answerMode,
        shortAnswerCheckMode: progress.shortAnswerCheckMode,
        pos: host && typeof host.getPosNum === 'function' ? host.getPosNum() : 1,
        total: host && typeof host.getTotalCount === 'function' ? host.getTotalCount() : 0,
      }, extra || {});
    },
    // 与旧模板 render() 等价：算出 #box / #stat / #context / #prog 四处内容写回状态。
    // 注意：这里读到的草稿是渲染那一刻的快照，输入事件不再触发重算（模板只绑定快照 :value）。
    renderView() {
      const st = useProgressStore().st;
      const m = st.mode;
      if (m === 'exam') { this.renderExamView(); return; }
      const bank = useBankStore();
      bank.ensureBankLoaded();
      const b = bank.bank;
      const eff = useTagsStore().effectiveTags;
      const host = getQuizHost();
      if (b.loading && !b.loadedOnce) { this.setStatusView(m, '正在加载题库…', '加载中…', '正在加载题库…'); return; }
      if (b.error && !b.items.length) {
        const msg = b.error.message || '题库加载失败';
        this.context = contextView(st, m, '加载失败', eff);
        this.statText = `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · 加载失败`;
        this.progWidth = '0';
        this.boxView = bankErrorCardView(msg);
        return;
      }
      const a = bank.poolList;
      const filters = useFiltersStore();
      // 剩余题/剩余错题在最后一题继续下一题后显式置 roundEnded：池内仍有会话回看的题，但视图按结束页渲染。
      if (filters.roundEnded && host && typeof host.isRoundFinished === 'function' && host.isRoundFinished()) {
        this.renderEmptyView(m);
        return;
      }
      if (!a.length) { this.renderEmptyView(m); return; }
      if (filters.anchorRestore > 0 && st.idx >= a.length) {
        this.setStatusView(m, '正在恢复存档进度…', '正在恢复存档进度…', '正在恢复存档进度…');
        return;
      }
      if (st.idx >= a.length) st.idx = a.length - 1;
      if (st.idx < 0) st.idx = 0;
      const isRq = !!(host && typeof host.isRequeueActive === 'function' && host.isRequeueActive());
      const cur = (isRq && typeof host.getCurrentQuestion === 'function' ? host.getCurrentQuestion() : null) || a[st.idx];
      // 进入题目先执行一次性重做清理；之后才更新 lastId / 聚焦，避免把刚判完的当前题也清掉。
      if (host && typeof host.prepareQuestionForRedo === 'function') host.prepareQuestionForRedo(cur);
      // 换题判定：写 lastId（仅非重练题落本地，不破坏刷新后的正常位置）+ 触发填空题自动聚焦。
      if (cur && (isRq || st.lastId !== cur.id)) {
        if (!isRq) {
          st.lastId = cur.id;
          if (host && typeof host.saveLocalOnly === 'function') host.saveLocalOnly();
        }
        this.focusTick += 1;
        this.focusId = cur.id;
      }
      this.context = contextView(st, m, b.loadingMore ? '正在预取下一页…' : '', eff);
      let stat = `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · 错题 ${Object.keys(st.wrong || {}).length}`;
      if (b.hasMore) stat += ` · 已载入 ${b.items.length} 题`;
      this.statText = stat;
      const orderPos = host && typeof host.getOrderPos === 'function' ? host.getOrderPos() : 1;
      const totalCount = host && typeof host.getTotalCount === 'function' ? host.getTotalCount() : 1;
      this.progWidth = (100 * orderPos / Math.max(1, totalCount)) + '%';
      const q = cur || {};
      const locked = host && typeof host.isJudgeLocked === 'function' ? host.isJudgeLocked(cur) : false;
      const rqProg = host && typeof host.getRequeueProgress === 'function' ? host.getRequeueProgress() : null;
      const vm = questionView(cur, m, this.viewCtx({
        locked,
        requeueLevel: rqProg ? rqProg.level : -1,
        requeueTarget: rqProg ? rqProg.target : 0,
        draft: (st.notes || {})[q.id] || '',
      }));
      if (b.moreError) vm.moreError = moreErrorCardView(b.moreError.message || '请重试');
      this.boxView = vm;
      bank.maybePrefetch();
    },
    // 空池视图：区分「本轮已刷完」与普通无题目状态。
    renderEmptyView(m) {
      const st = useProgressStore().st;
      const host = getQuizHost();
      const finished = m === 'quiz' && !!(host && typeof host.isRoundFinished === 'function' && host.isRoundFinished());
      const eff = useTagsStore().effectiveTags;
      const kw = (useFiltersStore().kw || '').trim();
      this.context = contextView(st, m, finished ? '本轮已刷完' : '', eff);
      this.statText = finished
        ? `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · 本轮已刷完 · 错题 ${Object.keys(st.wrong || {}).length}`
        : `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · 0 题`;
      this.progWidth = finished ? '100%' : '0';
      this.boxView = finished ? doneCardView(st, kw) : emptyCardView(st, kw);
    },
    // 通用状态卡（加载中 / 恢复存档进度等）。
    setStatusView(m, tag, pos, message) {
      const st = useProgressStore().st;
      this.context = contextView(st, m, pos, useTagsStore().effectiveTags);
      this.statText = `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · ${tag}`;
      this.progWidth = '0';
      this.boxView = statusCardView(message);
    },
    // 与旧模板 renderExam() 等价：状态卡 / 恢复中 / 进行中 / 已交卷四种视图。
    renderExamView() {
      const st = useProgressStore().st;
      const exam = useExamStore();
      const meta = exam.examMeta;
      if (!st.exam) { renderExamPending(this, meta); return; }
      const ids = Array.isArray(st.exam.ids) ? st.exam.ids.map(Number).filter(id => Number.isInteger(id) && id > 0) : [];
      if (!ids.length) {
        this.setExamStatus('本场模考没有可用题目，请重新开始。', [{ action: 'restart-exam', label: '重新开始模考' }]);
        return;
      }
      const missing = ids.filter(id => !exam.examQuestions[Number(id)]);
      if (missing.length) { renderExamRestore(this, meta, missing); return; }
      const list = exam.examList;
      if (!list.length) {
        this.setExamStatus('本场模考没有可用题目，请重新开始。', [{ action: 'restart-exam', label: '重新开始模考' }]);
        return;
      }
      if (st.exam.submit) { renderExamFinished(this, st, list); return; }
      renderExamQuestion(this, st, list);
    },
    // 模考状态卡（组卷中 / 恢复中 / 失败重试 / 重新开始）。
    setExamStatus(message, actions) {
      const st = useProgressStore().st;
      this.context = contextView(st, 'exam', '全真模考', useTagsStore().effectiveTags);
      this.statText = `${COLL_NAME[st.collection]} · 全真模考 · ${message}`;
      this.progWidth = '0';
      this.boxView = examStatusView(message, actions);
    },
    // 填空题换题自动聚焦：找到 #box 内与题号匹配的作答草稿框（供未传模板 ref 时回退）。
    noteInputFor(q) {
      if (typeof document === 'undefined' || !q) return null;
      const box = document.getElementById('box');
      const el = box && typeof box.querySelector === 'function' ? box.querySelector('textarea[data-note]') : null;
      if (!el || !el.dataset || String(el.dataset.note) !== String(q.id)) return null;
      return el;
    },
    // 填空题换题自动聚焦：桌面实体键盘、非背题/模考、未判定、焦点不在别的输入框。
    // 优先使用 QuestionPanel 传入的模板 ref，缺省回退 DOM 查询。
    focusNoteInput(q, el) {
      if (!q || q.type !== 'blank' || !hasPhysicalKeyboard()) return false;
      const st = useProgressStore().st;
      const m = st.mode;
      if (m === 'mem' || m === 'exam') return false;
      const host = getQuizHost();
      if (!host || typeof host.isJudgeLocked !== 'function' || host.isJudgeLocked(q)) return false;
      if (st.revealed && st.revealed[q.id] && useFiltersStore().answerHiddenId !== q.id) return false;
      const ae = typeof document !== 'undefined' ? document.activeElement : null;
      if (ae && ae.tagName === 'INPUT') return false;
      const target = el || this.noteInputFor(q);
      if (!target || !target.dataset || String(target.dataset.note) !== String(q.id)) return false;
      if (typeof target.focus !== 'function') return false;
      target.focus();
      return true;
    },
    // 换题后按 focusTick 触发聚焦（同一题重绘不抢光标）。
    applyAutoFocus(noteEl) {
      const host = getQuizHost();
      const q = host && typeof host.getCurrentQuestion === 'function' ? host.getCurrentQuestion() : null;
      if (q && this.focusId === q.id) return this.focusNoteInput(q, noteEl);
      return false;
    },
  },
});
