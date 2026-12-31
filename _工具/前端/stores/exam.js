// 全真模考：组卷、恢复试卷、逐题作答、交卷计分。从 quiz.js 拆出的 Phase 3。
//
// 边界：本 store 只持有「模考数据」（state + getters）与「模考操作」（actions）。
// 模考视图编排（renderExamView / setExamStatus）在 view store 输出结构化模型，由 ExamPanel.vue 模板渲染
// 并直接绑定事件；「交卷后切模式 / 跳题」入口（afterExam*）仍在 quiz 核心编排。
// 需要落盘 / 重绘 / 取题库集合口径时，本 store 通过 quizHost 回调核心，
// 保持「quiz → exam」单向静态依赖，不出现反向 import。
import { defineStore } from 'pinia';
import { getApiAdapter } from '../apis/index.js';
import { examRatioOf, friendlyBankError, normalizeQuestion, displayToCanonical } from '../utils/quiz.js';
import { examRowView } from '../utils/render.js';
import { globalConfirm } from '../utils/runtime.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore } from './progress.js';
import { useFiltersStore } from './filters.js';
import { useUiStore } from './ui.js';
import { getQuizHost } from './quizHost.js';
import { getCollectionPolicy } from '../domain/collections.js';

// 非响应式资源：组卷 / 补拉的 AbortController、在途 Promise、题号→题目缓存。
let examController = null;
let examPromise = null;
let examMap = new Map();
// 模考独立种子盐：与题库随机排序盐（quiz.sessionSalt）分离，刷新 / 测试复位时重生成，
// 保证同一会话内多次组卷可复现、跨会话不撞车。
let examSalt = Date.now().toString(36) + Math.random().toString(36).slice(2);

// 一份干净的模考元状态（换科目时整体归零：round 重新计数）。
function freshExamMeta() {
  return { loading: false, error: null, empty: false, reqId: 0, round: 0, restoring: false };
}

export const useExamStore = defineStore('exam', {
  state: () => ({
    examQuestions: {},
    examMeta: freshExamMeta(),
  }),
  getters: {
    // 跨 store 只读取数（避免依赖 quiz 核心）：st/subject/activeKey 来自 progress + catalog，filters 用于组卷筛选。
    st() { return useProgressStore().st; },
    active() { return useCatalogStore().activeRuntime; },
    activeKey() { return useCatalogStore().activeKey; },
    subject() { return useCatalogStore().activeSubject; },
    filters() { return useFiltersStore(); },
    modeIsExam() { return this.st.mode === 'exam'; },
    examList() {
      const ex = this.st.exam;
      if (!ex || !Array.isArray(ex.ids)) return [];
      return ex.ids.map(id => this.examQuestions[Number(id)]).filter(Boolean);
    },
    currentExamQuestion() {
      if (!this.st.exam) return null;
      return this.examList[this.st.exam.no] || null;
    },
    // 顶栏交卷入口：只在「模考进行中（已组卷、未交卷）」时出现。
    examTopVisible() {
      const st = this.st;
      return st.mode === 'exam' && !!st.exam && !st.exam.submit;
    },
    examRows() {
      const ex = this.st.exam;
      if (!ex) return [];
      const key = this.activeKey;
      return this.examList.map((q, i) => Object.assign(examRowView(q, (ex.picks || {})[q.id], key), { no: i + 1 }));
    },
    examJumpEntries() { return this.examList.map((q, i) => ({ pos: i, id: q.id, type: q.type })); },
  },
  actions: {
    // 组卷 / 补拉在途 Promise，供测试探针 pendingPromises 聚合、whenIdle 等待。
    pendingList() { return examPromise ? [examPromise] : []; },
    // 终止在途组卷 / 补拉请求并复位 loading / restoring（reqId 递增让旧回调作废）。
    cancelExamLoad() {
      this.examMeta.reqId += 1;
      if (examController) { try { examController.abort(); } catch (e) {} examController = null; }
      examPromise = null;
      this.examMeta.loading = false;
      this.examMeta.restoring = false;
    },
    // 清掉当前试卷数据，但保留 reqId / round 递增序列（切集合、重做、导入回灌时用）。
    resetExamState() {
      this.cancelExamLoad();
      examMap = new Map();
      this.examQuestions = {};
      this.examMeta.error = null;
      this.examMeta.empty = false;
    },
    // 换科目专用：examMeta 整体归零（round 重新计数），AbortController / Promise 一并释放。
    resetExamForSwitch() {
      examController = null; examPromise = null; examMap = new Map();
      this.examQuestions = {};
      this.examMeta = freshExamMeta();
    },
    // 按当前筛选组装 POST /exam 的 payload；wrong/wrongRemain 走本地错题 id，remain 走排除集，空集返回 empty。
    buildExamPayload(seed) {
      const st = this.st;
      const host = getQuizHost();
      const coll = st.collection;
      const policy = getCollectionPolicy(coll);
      const payload = { seed, ratio: examRatioOf(this.subject) };
      const desc = { collection: coll, empty: false };
      if (!host) { desc.empty = true; return { payload: null, desc }; }
      if (st.types.length) payload.types = st.types.slice().sort();
      if (this.filters.kw) payload.kw = this.filters.kw;
      if (st.chapter) payload.chapter = st.chapter;
      if (st.points && st.points.length) payload.points = st.points.slice().sort();
      if (policy.isWrongCollection) {
        const ids = host.wrongIdsFor(coll);
        if (!ids.length) { desc.empty = true; return { payload: null, desc }; }
        payload.ids = ids.map(id => `${this.activeKey}:${id}`);
      } else if (policy.queryMode === 'exclude') {
        const excl = host.remainExcludeForQuery();
        if (excl.length) payload.exclude = excl.map(id => `${this.activeKey}:${id}`);
      } else if (policy.queryMode === 'hot') payload.hot = true;
      return { payload, desc };
    },
    // 发起组卷；成功后写入 st.exam 与试卷题目缓存。返回在途 Promise，重复调用（已有卷 / 正在拉）直接复用。
    startExam() {
      if (this.st.exam || this.examMeta.loading) return examPromise || Promise.resolve();
      const rt = this.active;
      if (!rt) return Promise.resolve();
      const host = getQuizHost();
      const seed = `${rt.key}:exam:${examSalt}:${this.examMeta.round++}`;
      const built = this.buildExamPayload(seed);
      this.examMeta.error = null;
      this.examMeta.empty = false;
      if (built.desc.empty || !built.payload) { this.examMeta.empty = true; if (host) host.syncView(); return Promise.resolve(); }
      const api = getApiAdapter();
      if (!api || typeof fetch !== 'function') { this.examMeta.error = '当前环境无法访问模考接口'; if (host) host.syncView(); return Promise.resolve(); }
      const reqId = ++this.examMeta.reqId;
      if (examController) { try { examController.abort(); } catch (e) {} }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      examController = ctrl;
      this.examMeta.loading = true;
      const p = api.createExam(rt.key, built.payload, ctrl ? { signal: ctrl.signal } : undefined).then(data => {
        if (reqId !== this.examMeta.reqId || rt !== this.active) return;
        this.examMeta.loading = false;
        const items = (data && Array.isArray(data.items) ? data.items : [])
          .map(q => normalizeQuestion(q, rt.key)).filter(q => Number.isInteger(q.id));
        if (!items.length) { this.examMeta.empty = true; if (host) host.syncView(); return; }
        examMap = new Map(items.map(q => [q.id, q]));
        this.examQuestions = Object.fromEntries(examMap);
        this.st.exam = { ids: items.map(q => q.id), picks: {}, no: 0, start: Date.now(), submit: false, counted: false, seed };
        if (host) { host.save(); host.syncView(); }
      }, err => {
        if (reqId !== this.examMeta.reqId || rt !== this.active) return;
        if (err && err.name === 'AbortError') return;
        this.examMeta.loading = false;
        this.examMeta.error = friendlyBankError(err);
        if (host) host.syncView();
      });
      examPromise = p;
      return p;
    },
    // 刷新恢复：按存档 st.exam.ids 里缺失的题号补拉试卷（order=ids，每批 ≤200）。
    restoreExamQuestions(ids) {
      if (this.examMeta.loading) return examPromise || Promise.resolve();
      const rt = this.active;
      const api = getApiAdapter();
      if (!rt || !api || typeof fetch !== 'function') { this.examMeta.error = '当前环境无法访问题库接口'; return Promise.resolve(); }
      const host = getQuizHost();
      const reqId = ++this.examMeta.reqId;
      if (examController) { try { examController.abort(); } catch (e) {} }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      examController = ctrl;
      this.examMeta.loading = true;
      this.examMeta.restoring = true;
      this.examMeta.error = null;
      const limit = Math.min(200, Math.max(1, ids.length));
      const query = { ids: ids.map(id => `${rt.key}:${id}`).join(','), order: 'ids', limit, offset: 0 };
      const p = api.getQuestions(rt.key, query, ctrl ? { signal: ctrl.signal } : undefined).then(data => {
        if (reqId !== this.examMeta.reqId || rt !== this.active) return;
        this.examMeta.loading = false;
        this.examMeta.restoring = false;
        const items = (data && Array.isArray(data.items) ? data.items : [])
          .map(q => normalizeQuestion(q, rt.key)).filter(q => Number.isInteger(q.id));
        items.forEach(q => { examMap.set(q.id, q); this.examQuestions[q.id] = q; });
        // 补拉后仍有题号取不到：给一次明确错误，避免每次重绘都重新发同一个请求。
        const still = ids.filter(id => !examMap.has(Number(id)));
        if (!items.length) this.examMeta.error = '模考题目已不存在或已下线，请重新开始模考';
        else if (still.length) this.examMeta.error = '本场模考有题目已下线，请重新开始模考';
        if (host) host.syncView();
      }, err => {
        if (reqId !== this.examMeta.reqId || rt !== this.active) return;
        if (err && err.name === 'AbortError') return;
        this.examMeta.loading = false;
        this.examMeta.restoring = false;
        this.examMeta.error = friendlyBankError(err);
        if (host) host.syncView();
      });
      examPromise = p;
      return p;
    },
    // 选中选项（多选切换、单选自动跳下一题），只作用于当前题。
    examPick(q, displayKey) {
      if (!q || !this.st.exam) return;
      if (!this.isExamCurrent(q)) return;
      const k = displayToCanonical(q, displayKey, this.activeKey);
      if (!k) return;
      let p = this.st.exam.picks[q.id] || [];
      if (q.type === 'multi') p = p.includes(k) ? p.filter(x => x !== k) : [...p, k].sort();
      else p = [k];
      this.st.exam.picks[q.id] = p;
      const list = this.examList;
      if (q.type !== 'multi' && this.st.exam.no < list.length - 1) this.st.exam.no += 1;
      const host = getQuizHost();
      if (host) { host.save(); host.syncView(); }
    },
    isExamCurrent(q) { return this.st.mode === 'exam' && this.currentExamQuestion && this.currentExamQuestion.id === q.id; },
    // 模考内上一题 / 下一题：夹在 [0, 题数-1]；已在首/末题时保持不变并给出轻提示。
    examMove(delta) {
      if (!this.st.exam || !delta) return;
      const list = this.examList.length ? this.examList.length : (this.st.exam.ids || []).length;
      const cur = this.st.exam.no || 0;
      const next = Math.max(0, Math.min(list - 1, cur + delta));
      if (next === cur) {
        if (list > 0) useUiStore().showToast(delta < 0 ? '已经是第一题' : '已经是最后一题', 'ok');
        return;
      }
      this.st.exam.no = next;
      const host = getQuizHost();
      if (host) { host.save(); host.syncView(); }
    },
    examUnansweredCount() {
      if (!this.st.exam) return 0;
      let n = 0;
      this.examList.forEach(q => { if (!(this.st.exam.picks[q.id] || []).length) n += 1; });
      return n;
    },
    // 交卷：二次确认后置 submit、落盘、计分、重绘。
    requestExamSubmit() {
      if (!this.st.exam || this.st.exam.submit) return false;
      const n = this.examUnansweredCount();
      const msg = n > 0 ? `还有 ${n} 题未做，确认交卷？` : '全部题目已作答，确认交卷？';
      if (!globalConfirm(msg)) return false;
      this.st.exam.submit = true;
      const host = getQuizHost();
      if (host) host.save();
      this.scoreExamIfNeeded();
      if (host) host.syncView();
      return true;
    },
    // 交卷后一次性计分：逐题写 attempts（counted 守卫防重复累计）。
    scoreExamIfNeeded() {
      const st = this.st;
      if (!st.exam || !st.exam.submit || st.exam.counted) return;
      const list = this.examList;
      st.exam.counted = true;
      const progress = useProgressStore();
      list.forEach(q => {
        const p = (st.exam.picks[q.id] || []).join('');
        const ok = p === (q.answerLetters || '').split('').sort().join('');
        progress.recordAttempt(q, ok, p);
      });
      const host = getQuizHost();
      if (host) host.save();
    },
    // 组卷失败重试：清错误 / 空态后重挂（下一次 renderExamView 会重新 startExam）。
    retryExam() {
      this.examMeta.error = null;
      this.examMeta.empty = false;
      this.cancelExamLoad();
      const host = getQuizHost(); if (host) host.syncView();
    },
    retryExamRestore() {
      this.examMeta.error = null;
      this.cancelExamLoad();
      const host = getQuizHost(); if (host) host.syncView();
    },
    // 重新开始模考：清空当前卷与作答，回到「未组卷」态。
    restartExam() {
      this.st.exam = null; this.st.picks = {};
      examMap = new Map(); this.examQuestions = {};
      this.examMeta.error = null; this.examMeta.empty = false;
      this.cancelExamLoad();
      const host = getQuizHost();
      if (host) { host.save(); host.syncView(); }
    },
  },
});

// 测试复位：重生成组卷种子盐 + 释放 AbortController / 在途 Promise / 题号缓存。
// 响应式 examQuestions / examMeta 随新建 pinia 自然复位，无需在此处理。
export function resetExamForTest() {
  examSalt = Math.random().toString(36).slice(2);
  examController = null; examPromise = null; examMap = new Map();
}
