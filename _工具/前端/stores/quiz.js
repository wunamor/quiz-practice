// 刷题主流程：题库分页窗口、锚定恢复、判题与导航、模考、题号跳转、备份与重置。
import { nextTick } from 'vue';
import { defineStore } from 'pinia';
import { getApiAdapter, getQuestionIndexPage } from '../apis/index.js';
import {
  ANCHOR_LEAD, COLL_NAME, DEFAULT_EXAM_RATIO, INDEX_LIMIT, MAX_FILTER_IDS,
  MODE_NAME, PAGE_SIZE, SORT_NAME, TYPE_DEFS,
} from '../utils/constants.js';
import {
  anchorOffsetFor, answerMatches, answerModeName, answerNoteText, canonicalToDisplay, currentTypeCountsOf,
  displayOptions, displayToCanonical, effectiveTagCatalog, friendlyBankError, groupTagPoints, inAns,
  isShort, normalizeIndexItem, normalizeQuestion, normalizeTagCatalog, questionBadgeText, questionTypeLabel,
  rateLabel, rateText, sanitizeTagState, typeGroup, wrongSortList, wrongStat,
} from '../utils/quiz.js';
import { renderRichText, renderInlineText } from '../utils/rich.js';
import { formatWrongBookText, downloadRecordText, downloadWrongBook } from '../utils/backup.js';
import {
  isNarrowViewport, readSubjectFromUrl, writeSubjectUrl, globalConfirm, hasPhysicalKeyboard,
} from '../utils/runtime.js';
import { effectiveUiOf } from '../utils/uiConfig.js';
import { QuizCore } from '../utils/storage/core.js';
import {
  bankErrorCardHtml, cardHtml, contextHtml, doneCardHtml, doneCardWithNote, emptyCardHtml,
  emptyPoolMessageHtml, examCardHtml, examFooterHtml, examResultHtml, examStatusHtml,
  moreErrorCardHtml, questionTagHtml, statsBodyHtml, statusCardHtml,
} from '../utils/render.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore, setAfterSaveHook } from './progress.js';
import { useFiltersStore } from './filters.js';
import { useUiStore } from './ui.js';
import { useCloudStore, setCloudHooks, stopAutoSyncTimerForTest } from './cloud.js';
import { setQuizHost, getQuizHost, resetQuizHost } from './quizHost.js';
import { useBackupStore } from './backup.js';
import { useExamStore, resetExamForTest } from './exam.js';
import { useJumpStore, resetJumpForTest } from './jump.js';

let sessionSalt = Date.now().toString(36) + Math.random().toString(36).slice(2);

function freshBank() {
  return {
    items: [], total: 0, nextOffset: 0, hasMore: false, baseOffset: 0, bankVersion: 0,
    typeCounts: null, loadedOnce: false, loading: false, loadingMore: false, error: null, moreError: null,
    querySig: null, queryDesc: null, queryParams: null, needReload: true, reqId: 0,
  };
}

// 非响应式资源：AbortController、在途 Promise、定时器与标签请求序号。
let bankController = null;
let bankFirstPromise = null;
let bankMorePromise = null;
let bankWindowPromise = null;
let tagReqSeq = 0;
const tagAborts = new Map();
const tagPending = new Map();
let endHint = { sig: '', at: 0 };
// 当前已经“进入”过的题（科目 + 题号）。用来区分“同一题重绘”和“翻走再回来/刷新重进”。
let preparedQuestionKey = '';
// 模式切换确认弹窗里待执行的闭包（与旧模板 pendingModeRun 同语义，不进响应式状态）。
let pendingModeRun = null;

function setBank(store, patch) { Object.assign(store.bank, patch); }
function cloneParams(p) { return p ? Object.assign({}, p) : null; }

// 取一道题「当前展示态」的答案文本：选择题用已选字母，填空/简答用输入框草稿。
function currentAnswerText(q, st) {
  if (!q || !st) return '';
  if (isShort(q)) return String((st.notes || {})[q.id] || '');
  return ((st.picks || {})[q.id] || []).join('');
}

export const useQuizStore = defineStore('quiz', {
  state: () => ({
    bank: freshBank(),
    tagCatalogs: {},
    judgedLock: { sig: '', id: 0 },
    resetHard: false,
    resetBackup: true,
    pendingMode: '',
    modeTipNo: false,
    focusTick: 0,
    focusId: 0,
    initialized: false,
    // 标签请求在途计数：tagPending/tagAborts 是模块级非响应式资源，用它顶住 getter 失效（见 AGENTS 约定 5）。
    tagBusy: 0,
    // 视图渲染产物（与旧模板 render() 写的四处 DOM 一一对应）：草稿输入只在 input 事件里落盘，
    // 不触发这里的字符串重算，避免打字时光标被 v-html 重建打断。
    boxHtml: '',
    statText: '',
    contextHtml: '',
    progWidth: '0',
  }),
  getters: {
    catalog() { return useCatalogStore(); },
    progress() { return useProgressStore(); },
    filters() { return useFiltersStore(); },
    ui() { return useUiStore(); },
    active() { return this.catalog.activeRuntime; },
    subject() { return this.catalog.activeSubject; },
    st() { return this.progress.st; },
    activeKey() { return this.catalog.activeKey; },
    effectiveTags(s) {
      const data = s.tagCatalogs[s.activeKey];
      return data ? effectiveTagCatalog(data) : null;
    },
    effectiveUi() { return effectiveUiOf(this.ui.uiConfig, this.st.ui); },
    answerMode() { return this.st.opts && this.st.opts.answerMode === 'strict' ? 'strict' : 'lenient'; },
    judgeSig(s) {
      const key = s.activeKey || '';
      const m = s.st.mode;
      if (m === 'exam') {
        const list = this.examList;
        const q = s.st.exam ? list[s.st.exam.no] : null;
        return `exam:${key}:${s.st.exam ? s.st.exam.no : -1}:${q ? q.id : 0}`;
      }
      const q = this.poolList[s.st.idx];
      return `quiz:${key}:${s.st.idx}:${q ? q.id : 0}`;
    },
    poolList(s) {
      const st = s.st;
      let a = s.bank.items.slice();
      if (st.types.length) a = a.filter(q => st.types.includes(typeGroup(q)));
      if (st.chapter) a = a.filter(q => q.chapter === st.chapter);
      if (st.points && st.points.length) {
        const sel = st.points;
        a = a.filter(q => Array.isArray(q.points) && q.points.some(k => sel.includes(k)));
      }
      if (st.collection !== 'all') {
        const coll = st.collection;
        const dynamic = coll === 'remain' || coll === 'wrong' || coll === 'wrongRemain';
        a = a.filter(q => {
          let hit;
          if (coll === 'remain') hit = s.filters.sessionKeptHas(s.activeKey, q.id) || (!st.right[q.id] && !st.wrong[q.id]);
          else if (coll === 'wrong') hit = !!st.wrong[q.id];
          else if (coll === 'wrongRemain') hit = !!st.wrong[q.id] && !st.right[q.id];
          else if (coll === 'hot') hit = q.count > 1;
          else hit = true;
          return hit || (dynamic && q.id === s.filters.heldId);
        });
      }
      const kw = (s.filters.kw || '').trim().toLowerCase();
      if (kw) a = a.filter(q => (q.stem || '').toLowerCase().includes(kw));
      return a;
    },
    currentQuestion() { return this.poolList[this.st.idx] || null; },
    isDynamicCollection() { return ['remain', 'wrong', 'wrongRemain'].includes(this.st.collection); },
    // 当前出场位置（1 起）：非动态集合为已加载窗口起点 + 窗口内下标 + 1；
    // 随机顺序下这就是当前 retRanList 中的位置，也是卡片题号、进度条与到达末尾提示的统一口径。
    orderPos(s) {
      if (this.isDynamicCollection || s.st.mode === 'exam') return Math.max(1, (s.st.idx || 0) + 1);
      return s.bank.baseOffset + (s.st.idx || 0) + 1;
    },
    // 题号：随机顺序与顺序模式一致，都取当前出场列表（随机结果 retRanList）中的位置。
    posNum() {
      return this.orderPos;
    },
    totalCount(s) {
      if (s.st.mode === 'exam') return this.examList.length;
      return Math.max(Number(s.bank.total) || 0, this.poolList.length || 0, this.posNum);
    },
    currentJudgedLocked() {
      const q = this.currentQuestion;
      return !!(q && this.judgedLock.id === q.id && this.judgedLock.sig === this.judgeSig);
    },
    roundFinished() {
      if (this.st.mode !== 'quiz') return false;
      if (!['remain', 'wrongRemain'].includes(this.st.collection)) return false;
      if ((this.filters.kw || '').trim() || this.poolList.length) return false;
      return this.bank.loadedOnce && !this.bank.loading && !this.bank.error;
    },
    endReached() {
      if (this.st.mode !== 'quiz' || this.isDynamicCollection) return false;
      const b = this.bank;
      if (!b.loadedOnce || b.loading || b.loadingMore || b.error || b.moreError || b.hasMore) return false;
      const a = this.poolList;
      if (!a.length || this.st.idx !== a.length - 1) return false;
      return this.currentJudgedLocked;
    },
    // 模考数据（examQuestions/examMeta/examList/…）已下沉到 exam store，这里全部只读转发，
    // 让 renderExamView / judgeSig / totalCount / jumpView 及组件、测试对 quiz.xxx 的读取契约保持不变。
    examList() { return useExamStore().examList; },
    currentExamQuestion() { return useExamStore().currentExamQuestion; },
    examQuestions() { return useExamStore().examQuestions; },
    examMeta() { return useExamStore().examMeta; },
    currentTypeCounts(s) { return currentTypeCountsOf(s.bank, s.subject); },
    filterSummaryText(s) {
      if (!s.subject) return '';
      const st = s.st;
      const parts = [s.subject.name];
      if (st.collection && st.collection !== 'all') parts.push(COLL_NAME[st.collection] || st.collection);
      if (st.mode && st.mode !== 'quiz') parts.push(MODE_NAME[st.mode] || st.mode);
      if (st.order === 'rand') parts.push('随机顺序');
      if (st.chapter) {
        const eff = s.effectiveTags;
        const ch = eff && eff.chapters.find(c => c.key === st.chapter);
        parts.push(ch ? (ch.name || ch.key) : st.chapter);
      }
      if (st.points && st.points.length) parts.push('知识点 ' + st.points.length + ' 个');
      const typesCn = st.types && st.types.length
        ? st.types.map(v => (TYPE_DEFS.find(x => x[0] === v) || [v, v])[1]).join('/') : '全部题型';
      parts.push(typesCn);
      parts.push('共' + s.summaryTotal + '题');
      return parts.join(' · ');
    },
    summaryTotal(s) {
      if (s.bank.loadedOnce) return Math.max(0, Number(s.bank.total) || 0);
      if (s.filters.summaryTotal > 0) return s.filters.summaryTotal;
      return Math.max(0, Number(s.subject && s.subject.questionCount) || 0);
    },
    chapterStats(s) {
      const eff = s.effectiveTags;
      if (!eff) return [];
      const attempts = s.st.attempts || {};
      const right = s.st.right || {};
      const counts = new Map();
      eff.chapters.forEach(ch => counts.set(ch.key, { total: 0, practiced: 0, correct: 0 }));
      Object.keys(eff.questions).forEach(id => {
        const q = eff.questions[id];
        const c = counts.get(q.chapter);
        if (!c) return;
        c.total += 1;
        const a = attempts[id];
        if (a && +a.total > 0) {
          c.practiced += 1;
          if (right[id]) c.correct += 1;
        }
      });
      return eff.chapters.map(ch => {
        const c = counts.get(ch.key) || { total: 0, practiced: 0, correct: 0 };
        return {
          key: ch.key, name: ch.name || ch.key, total: c.total, practiced: c.practiced, correct: c.correct,
          rate: c.practiced > 0 ? Math.round(c.correct / c.practiced * 100) : null,
        };
      });
    },
    statsOverview(s) {
      const stats = s.chapterStats;
      const attempts = s.st.attempts || {};
      const right = s.st.right || {};
      let total = 0, practiced = 0, correct = 0;
      if (stats.length) {
        stats.forEach(x => { total += x.total; practiced += x.practiced; correct += x.correct; });
      } else {
        total = Math.max(Number(s.bank.total) || 0, Number(s.subject && s.subject.questionCount) || 0);
        const eff = s.effectiveTags;
        const validIds = eff ? new Set(Object.keys(eff.questions)) : null;
        Object.keys(attempts).forEach(id => {
          const a = attempts[id];
          if (!(a && +a.total > 0)) return;
          if (validIds && validIds.size && !validIds.has(id)) return;
          practiced += 1;
          if (right[id]) correct += 1;
        });
      }
      return {
        total, practiced, correct,
        rate: practiced > 0 ? Math.round(correct / practiced * 100) : null,
        wrong: Object.keys(s.st.wrong || {}).length,
      };
    },
    // 知识点胶囊分组与计数，供筛选面板直接渲染。
    pointGroups(s) {
      const eff = s.effectiveTags;
      if (!eff) return { groups: [], allGroups: [], candidates: [], merged: false, totalSelected: 0, selectedGroups: 0, chByKey: new Map() };
      const chByKey = new Map(eff.chapters.map(c => [c.key, c.name || c.key]));
      const needle = (s.filters.pointSearch || '').trim().toLowerCase();
      const selected = new Set(Array.isArray(s.st.points) ? s.st.points : []);
      const candidates = eff.points.filter(p => !s.st.chapter || p.chapter === s.st.chapter);
      const allGroups = groupTagPoints(candidates);
      const merged = allGroups.some(g => g.keys.length > 1);
      const groups = (needle ? allGroups.filter(g => g.name.toLowerCase().includes(needle)
        || g.chapters.some(ch => String(chByKey.get(ch) || ch || '').toLowerCase().includes(needle))) : allGroups)
        .map(g => {
          const keys = g.keys.filter(k => candidates.some(p => p.key === k));
          const picked = keys.filter(k => selected.has(k)).length;
          return {
            name: g.name, keys, chapters: g.chapters, count: keys.length, picked,
            on: picked === keys.length, part: picked > 0 && picked < keys.length,
            chapterText: g.chapters.map(ch => chByKey.get(ch) || ch).filter(Boolean).join(' / '),
          };
        });
      const totalSelected = candidates.filter(p => selected.has(p.key)).length;
      const selectedGroups = groups.filter(g => g.on).length;
      return { groups, allGroups, candidates, merged, totalSelected, selectedGroups, chByKey, needle };
    },
    // 题号跳转（jump 态与网格计算）已下沉到 jump store，这里只读转发；需 poolList/bank 的计算在 jump 内经 quizHost 取。
    jump() { this.ensureQuizHost(); return useJumpStore().jump; },
    jumpEntries() { this.ensureQuizHost(); return useJumpStore().jumpEntries; },
    jumpFiltered() { this.ensureQuizHost(); return useJumpStore().jumpFiltered; },
    jumpTypeCounts() { this.ensureQuizHost(); return useJumpStore().jumpTypeCounts; },
    modeIsExam() { return useExamStore().modeIsExam; },
    kwTrimmed(s) { return (s.filters.kw || '').trim(); },
    isWrongCollection() { return ['wrong', 'wrongRemain'].includes(this.st.collection); },
    // 顶栏交卷入口：只在「模考进行中（已组卷、未交卷）」时出现。
    examTopVisible() { return useExamStore().examTopVisible; },
    sortWrapVisible() { return this.isWrongCollection; },
    wrongToolsVisible() { return this.isWrongCollection; },
    modeSwitchText(s) {
      const from = MODE_NAME[s.st.mode] || s.st.mode;
      const to = MODE_NAME[s.pendingMode] || s.pendingMode;
      return `从「${from}」切到「${to}」会清空当前题号、进度条、当前选择和已显示答案；错题记录和历史答题统计会保留。`;
    },
    examRows() { return useExamStore().examRows; },
    examJumpEntries() { return useExamStore().examJumpEntries; },
    // 题号跳转弹窗的整块 HTML：计算已下沉到 jump store，这里转发并确保宿主已绑定。
    jumpView() { this.ensureQuizHost(); return useJumpStore().jumpView; },
    statsHtml(s) { return statsBodyHtml(s.statsOverview, s.chapterStats, s.st.chapter); },
    // 云同步入口：桌面设置菜单里的「云同步（可选）」是否可用。
    pcCloudEntryVisible(s) {
      const cloud = useCloudStore();
      return cloud.available && !!s.effectiveUi.modules.cloud;
    },
    pcCloudNoteText(s) {
      const cloud = useCloudStore();
      if (cloud.available && !s.effectiveUi.modules.cloud) return '云同步已在界面显示中关闭';
      return '云同步暂不可用';
    },
    tagFilterVisible(s) {
      const eff = s.effectiveTags;
      return !!(s.active && eff && eff.chapters.length);
    },
    chapters(s) {
      const eff = s.effectiveTags;
      return eff ? eff.chapters.map(c => ({ key: c.key, name: c.name || c.key })) : [];
    },
    // 自动同步运行态已下沉到 cloud，这里转发保持 `quiz.autoSync.on/.owner` 的读取契约不变。
    autoSync() { return useCloudStore().autoSync; },
    // 备份/快照展示态已下沉到 backup，这里只读转发；写入走 setRecordText/recordAction 等 action（见下）。
    recordText() { return useBackupStore().recordText; },
    recordMsg() { return useBackupStore().recordMsg; },
    recordMsgCls() { return useBackupStore().recordMsgCls; },
    recordSnaps() { return useBackupStore().recordSnaps; },
  },
  actions: {
    // ---------- 宿主桥绑定 ----------
    // 幂等绑定宿主桥：把核心能力（保存/重绘/分页窗口/模考与跳转缓存重置）注入 quizHost，
    // 供后续拆出的子 store 回调，避免「核心 ↔ 子 store」静态循环依赖。
    // 不只在 bootstrap 调用——switchSubject 也调用，确保单测跳过 bootstrap 或 reset 后直接切科时同样已绑定。
    ensureQuizHost() {
      const cur = getQuizHost();
      if (cur && cur.store === this) return;
      setQuizHost({
        store: this,
        save: () => this.save(),
        saveLocalOnly: () => this.saveLocalOnly(),
        syncView: () => this.syncView(),
        resetView: (clearPicks) => this.resetView(clearPicks),
        cancelExamLoad: () => this.cancelExamLoad(),
        resetExamState: () => this.resetExamState(),
        invalidateJumpIndex: () => this.invalidateJumpIndex(),
        // 备份/快照导入回灌核心：backup store 拿到解析后的 state，经此调 quiz 的状态重放逻辑。
        applyImportedState: (nextState) => this.applyImportedState(nextState),
        buildBankQuery: () => this.buildBankQuery(),
        ensureWindowAt: (globalIdx, totalHint) => this.ensureWindowAt(globalIdx, totalHint),
        remainExcludeForQuery: () => this.remainExcludeForQuery(),
        wrongIdsFor: (collection) => this.wrongIdsFor(collection),
        // 题号跳转（jump.js）需要读当前题库窗口 / poolList，并在定位后落盘重绘、复用弹窗焦点辅助。
        getPoolList: () => this.poolList,
        getBank: () => this.bank,
        focusEl: (id) => this.focusEl(id),
      });
    },
    // ---------- 初始化与科目 ----------
    async bootstrap() {
      this.ensureQuizHost();
      const catalog = useCatalogStore();
      const progress = useProgressStore();
      const filters = useFiltersStore();
      const ui = useUiStore();
      const cloud = useCloudStore();
      catalog.init();
      setAfterSaveHook(() => {
        try { cloud.markDirty(); cloud.refreshSyncInfo(); } catch (e) { /* 忽略 */ }
      });
      setCloudHooks({
        onAuthChange: () => { this.applyAutoSync(); cloud.refreshSyncInfo(); },
        onSyncDone: () => { cloud.refreshSyncInfo(); },
        onApplied: () => {
          this.sanitizeActiveTags();
          filters.kw = this.st.kw || '';
          filters.clearTransient();
          filters.restoreLastIdPending = true;
          preparedQuestionKey = '';
          this.bank.needReload = true;
          this.resetExamState();
          this.applyUiDom();
          this.syncView();
        },
        sanitize: (rt) => { this.sanitizeSubjectTagState(rt); },
      });
      let key = readSubjectFromUrl();
      if (!catalog.findSubject(key)) key = catalog.subjects[0] ? catalog.subjects[0].key : '';
      if (!key) { this.initialized = true; return; }
      catalog.setActiveKey(key);
      this.switchSubject(key, { history: false, initial: true });
      this.initialized = true;
      await this.initCloud();
    },
    initCloud() {
      const cloud = useCloudStore();
      return cloud.init().then(() => {
        if (!cloud.available) return;
        this.applyAutoSync();
        cloud.refreshSyncInfo();
      }).catch(() => {});
    },
    findSubject(key) { return this.catalog.findSubject(key); },
    switchSubject(key, opts) {
      opts = opts || {};
      this.ensureQuizHost();
      const catalog = useCatalogStore();
      const progress = useProgressStore();
      const filters = useFiltersStore();
      const subject = catalog.findSubject(key);
      if (!subject) return false;
      const same = catalog.activeKey === key && catalog.activeRuntime;
      if (same && !opts.force) {
        if (!opts.history) writeSubjectUrl(key, false);
        return true;
      }
      this.cancelTagLoad();
      this.cancelBankLoad();
      this.cancelExamLoad();
      catalog.setActiveKey(key);
      const rt = catalog.ensureRuntime(subject);
      progress.loadFor(rt);
      preparedQuestionKey = '';
      this.sanitizeSubjectTagState(rt);
      filters.kw = this.st.kw || '';
      filters.pointSearch = '';
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      filters.summaryTotal = 0;
      filters.verdict = null;
      filters.restoreLastIdPending = true;
      filters.anchorRestore = 0;
      filters.setFilterOpen(filters.loadFilterOpen(key), { key, persist: false });
      this.bank = freshBank();
      // 换科目：模考数据与元状态整体归零（round 重新计数），走 exam store。
      useExamStore().resetExamForSwitch();
      // 换科目复位题号跳转缓存（jump state + 在途索引请求），走 jump store。
      useJumpStore().invalidateJumpIndex();
      this.judgeReset();
      this.stopAutoSyncTimer();
      writeSubjectUrl(key, !!opts.history);
      this.applyUiDom();
      this.ui.setSaveHint('记录保存在本机浏览器', 'ok');
      try { document.title = subject.name + ' · 期末刷题'; } catch (e) {}
      this.startTagLoad();
      this.applyAutoSync();
      // 换科目后云同步管理器与「最近备份」提示都要按新科目重算。
      const cloud = useCloudStore();
      if (cloud.available) { cloud.refreshForSubject(); cloud.refreshSyncInfo(); }
      this.syncView();
      this.ensureBankLoaded();
      return true;
    },
    // ---------- 标签目录 ----------
    cancelTagLoad() {
      tagAborts.forEach(c => { try { c.abort(); } catch (e) {} });
      tagAborts.clear();
      tagPending.clear();
      tagReqSeq += 1;
      this.tagBusy = 0;
    },
    sanitizeSubjectTagState(rt) {
      if (!rt) return false;
      const data = this.tagCatalogs[rt.key];
      if (!data) return false;
      const eff = effectiveTagCatalog(data);
      if (!eff) return false;
      const s = rt.st || this.st;
      const changed = sanitizeTagState(s, eff);
      if (changed) { try { rt.adapter.save(s); } catch (e) {} }
      return changed;
    },
    sanitizeActiveTags() { return this.sanitizeSubjectTagState(this.active); },
    startTagLoad() {
      const rt = this.active;
      if (!rt || this.tagCatalogs[rt.key]) return Promise.resolve();
      const api = getApiAdapter();
      if (!api || typeof fetch !== 'function') return Promise.resolve();
      if (tagPending.has(rt.key)) return tagPending.get(rt.key);
      const reqId = ++tagReqSeq;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (ctrl) tagAborts.set(rt.key, ctrl);
      this.tagBusy += 1;
      const p = api.getTags(rt.key, ctrl ? { signal: ctrl.signal } : undefined).then(data => {
        tagAborts.delete(rt.key);
        tagPending.delete(rt.key);
        this.tagBusy = Math.max(0, this.tagBusy - 1);
        if (reqId !== tagReqSeq || rt !== this.active) return;
        this.tagCatalogs[rt.key] = normalizeTagCatalog(data);
        const changed = this.sanitizeSubjectTagState(rt);
        if (changed && rt === this.active) {
          this.progress.setSt(rt.st);
          this.resetView();
          this.save();
        }
        // 标签目录到位后重绘：章节名、知识点胶囊与统计口径都依赖它。
        if (rt === this.active) this.syncView();
      }, () => {
        tagAborts.delete(rt.key);
        tagPending.delete(rt.key);
        this.tagBusy = Math.max(0, this.tagBusy - 1);
      });
      tagPending.set(rt.key, p);
      return p;
    },
    resetPointSearch() {
      this.filters.pointSearch = '';
    },
    setChapter(value) {
      const eff = this.effectiveTags;
      this.st.chapter = value || '';
      this.resetPointSearch();
      if (eff && this.st.chapter) {
        const pointChapter = new Map(eff.points.map(p => [p.key, p.chapter]));
        this.st.points = (this.st.points || []).filter(k => pointChapter.get(k) === this.st.chapter);
      }
      this.resetView();
      this.save();
      this.syncView();
    },
    setPointsSelected(keys, add) {
      const eff = this.effectiveTags;
      const list = Array.isArray(keys) ? keys : [];
      if (!eff || !list.length) return false;
      const byKey = new Map(eff.points.map(p => [p.key, p]));
      const targets = list.filter(k => {
        const p = byKey.get(k);
        return !!p && (!this.st.chapter || p.chapter === this.st.chapter);
      });
      if (!targets.length) return false;
      const cur = Array.isArray(this.st.points) ? this.st.points.slice() : [];
      const next = add ? cur.concat(targets.filter(k => cur.indexOf(k) < 0)) : cur.filter(k => targets.indexOf(k) < 0);
      if (next.join(',') === cur.join(',')) return false;
      this.st.points = next;
      this.resetView();
      this.save();
      this.syncView();
      return true;
    },
    setPointSelected(key, add) { return this.setPointsSelected([key], add); },
    togglePointPill(raw) {
      const keys = String(raw == null ? '' : raw).split(',').map(s => s.trim()).filter(Boolean);
      if (!keys.length) return false;
      const selected = new Set(Array.isArray(this.st.points) ? this.st.points : []);
      const allOn = keys.every(k => selected.has(k));
      return this.setPointsSelected(keys, !allOn);
    },

    // ---------- 保存与记录 ----------
    save() {
      const progress = useProgressStore();
      const catalog = useCatalogStore();
      progress.save();
      if (catalog.activeRuntime) catalog.activeRuntime.st = progress.st;
      this.ui.setSaveHint('已保存到本机浏览器', 'ok');
    },
    saveLocalOnly() {
      const progress = useProgressStore();
      const catalog = useCatalogStore();
      progress.saveLocalOnly();
      if (catalog.activeRuntime) catalog.activeRuntime.st = progress.st;
    },
    recordAttempt(q, ok, pickStr) { useProgressStore().recordAttempt(q, ok, pickStr); },
    applyUiDom() {
      const eff = this.effectiveUi;
      const hide = Object.keys(eff.modules).filter(k => !eff.modules[k]);
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('ui-compact', eff.compact && !isNarrowViewport());
        document.body.setAttribute('data-ui-hide', hide.join(' '));
      }
      // 云同步入口被界面配置隐藏时收起浮层，避免留下悬空的 fixed 面板。
      if (!this.pcCloudEntryVisible) this.ui.closePcCloud();
    },
    setUiCompact(checked) {
      const base = this.ui.presetUi(!!checked);
      this.st.ui = { compact: !!checked, modules: base.modules, updatedAt: Date.now() };
      this.save();
      this.applyUiDom();
    },
    setUiModule(key, checked) {
      const eff = this.effectiveUi;
      this.st.ui = { compact: eff.compact, modules: Object.assign({}, eff.modules, { [key]: !!checked }), updatedAt: Date.now() };
      this.save();
      this.applyUiDom();
    },
    resetUi() {
      this.st.ui = null;
      this.save();
      this.applyUiDom();
    },
    // ---- 刷题行为设置（st.opts / st.sync，跨设备按 optsAt / syncAt 新者胜） ----
    setDropWrongOnCorrect(checked) {
      this.st.opts = Object.assign({}, this.st.opts, { dropWrongOnCorrect: !!checked, optsAt: Date.now() });
      this.save();
      // 剩余题/错题集合的成员会随开关变化，必须重拉。
      this.bank.needReload = true;
      this.syncView();
    },
    setAnswerMode(mode) {
      this.st.opts = Object.assign({}, this.st.opts, {
        answerMode: mode === 'strict' ? 'strict' : 'lenient', optsAt: Date.now(),
      });
      this.save();
      this.syncView();
    },
    setAutoSync(on) {
      this.st.sync = QuizCore.normalizeSync(Object.assign({}, this.st.sync, { auto: !!on, syncAt: Date.now() }));
      this.save();
      this.applyAutoSync();
    },
    setSyncEvery(min) {
      this.st.sync = QuizCore.normalizeSync(Object.assign({}, this.st.sync, { everyMin: Number(min) || 5, syncAt: Date.now() }));
      this.save();
      this.applyAutoSync();
    },

    // ---------- 题库查询与分页窗口 ----------
    masteredIds() {
      return Object.keys(this.st.right || {}).map(Number).filter(id => Number.isInteger(id) && id > 0 && this.st.right[id]);
    },
    remainExcludeIds() {
      const ids = new Set(this.masteredIds());
      Object.keys(this.st.wrong || {}).forEach(k => {
        const id = Number(k);
        if (Number.isInteger(id) && id > 0 && this.st.wrong[k]) ids.add(id);
      });
      return Array.from(ids).sort((a, b) => a - b);
    },
    remainExcludeForQuery() {
      const key = this.activeKey;
      return this.remainExcludeIds().filter(id => !this.filters.sessionKeptHas(key, id));
    },
    wrongIdsFor(collection) {
      const ids = Object.keys(this.st.wrong || {}).map(Number).filter(id => {
        if (!Number.isInteger(id) || id <= 0 || !this.st.wrong[id]) return false;
        if (collection === 'wrongRemain') return !this.st.right[id];
        return true;
      });
      return wrongSortList(ids.map(id => ({ id })), this.st.wrongSort, this.st).map(q => q.id);
    },
    sortWrongIds(ids) { return wrongSortList(ids.map(id => ({ id })), this.st.wrongSort, this.st).map(q => q.id); },
    buildBankQuery() {
      const key = this.activeKey;
      const st = this.st;
      const coll = st.collection;
      const chapter = st.chapter || '';
      const points = Array.isArray(st.points) ? st.points.slice().sort() : [];
      const desc = {
        subjectKey: key, collection: coll, types: (st.types || []).slice().sort(),
        kw: this.filters.kw || '', chapter, points,
        order: st.order === 'rand' ? 'rand' : 'seq', seed: '', ids: [], exclude: [], hot: coll === 'hot',
        empty: false, emptyReason: '', limit: PAGE_SIZE,
      };
      const params = { limit: PAGE_SIZE };
      if (desc.types.length) params.types = desc.types.join(',');
      if (desc.kw) params.kw = desc.kw;
      if (desc.chapter) params.chapter = desc.chapter;
      if (desc.points.length) params.points = desc.points.join(',');
      if (coll === 'wrong' || coll === 'wrongRemain') {
        const ids = this.wrongIdsFor(coll);
        desc.ids = ids;
        if (!ids.length) {
          desc.empty = true; desc.emptyReason = coll;
          desc.sig = JSON.stringify([key, coll, desc.types, desc.kw, desc.chapter, desc.points, 'empty', ids, PAGE_SIZE]);
          return { params: null, desc };
        }
        desc.order = 'ids'; params.order = 'ids';
        params.ids = ids.slice(0, MAX_FILTER_IDS).map(id => `${key}:${id}`).join(',');
      } else {
        if (coll === 'remain') {
          const excl = this.remainExcludeForQuery();
          desc.exclude = excl;
          if (excl.length) params.exclude = excl.slice(0, MAX_FILTER_IDS).map(id => `${key}:${id}`).join(',');
        }
        if (coll === 'hot') params.hot = 1;
        if (desc.order === 'rand') {
          desc.seed = `${key}:${st.shuffleNonce || 0}:${sessionSalt}`;
          params.order = 'rand'; params.seed = desc.seed;
        } else params.order = 'seq';
      }
      desc.sig = JSON.stringify([key, coll, desc.types, desc.kw, desc.chapter, desc.points, desc.order, desc.seed, desc.ids, desc.exclude, desc.hot, PAGE_SIZE]);
      return { params, desc };
    },
    cancelBankLoad() {
      this.bank.reqId += 1;
      if (bankController) { try { bankController.abort(); } catch (e) {} bankController = null; }
      bankFirstPromise = null; bankMorePromise = null; bankWindowPromise = null;
      setBank(this, { loading: false, loadingMore: false });
    },
    ensureBankLoaded() {
      if (!this.active) return;
      if (this.bank.needReload || !this.bank.querySig) this.startBankReload();
    },
    // 消费「首次加载需按 lastId 恢复」标记：随机顺序每次重载都是新的 retRanList，
    // 刷新/切回时直接回到第 1 题（下标 0）；顺序模式仍允许按 lastId 恢复。
    consumeRestoreLastId(desc) {
      const pending = this.filters.restoreLastIdPending;
      this.filters.restoreLastIdPending = false;
      if (!pending) return false;
      if (desc && desc.order === 'rand') {
        this.st.idx = 0;
        return false;
      }
      return true;
    },
    startBankReload() {
      this.cancelBankLoad();
      this.filters.anchorRestore = 0;
      this.invalidateJumpIndex();
      const rt = this.active;
      if (!rt) return Promise.resolve();
      const built = this.buildBankQuery();
      const myReq = this.bank.reqId;
      const wantLastId = this.consumeRestoreLastId(built.desc);
      const bank = this.bank;
      bank.needReload = false;
      bank.queryDesc = built.desc;
      bank.querySig = built.desc.sig;
      bank.queryParams = built.params;
      Object.assign(bank, {
        items: [], total: 0, nextOffset: 0, hasMore: false, baseOffset: 0,
        typeCounts: null, error: null, moreError: null, loadedOnce: false, loading: false, loadingMore: false,
      });
      bankFirstPromise = null; bankMorePromise = null;
      if (built.desc.empty || !built.params) {
        bank.typeCounts = { single: 0, multi: 0, judge: 0, short: 0 };
        bank.loadedOnce = true;
        this.filters.summaryTotal = 0;
        this.syncView();
        return Promise.resolve();
      }
      const api = getApiAdapter();
      if (!api || typeof fetch !== 'function') {
        bank.loadedOnce = true;
        bank.error = { message: '当前环境无法访问题库接口' };
        this.syncView();
        return Promise.resolve();
      }
      bank.loading = true;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      bankController = ctrl;
      const query = Object.assign({}, built.params, { offset: 0 });
      const p = api.getQuestions(rt.key, query, ctrl ? { signal: ctrl.signal } : undefined).then(async data => {
        if (myReq !== this.bank.reqId || rt !== this.active) return;
        this.applyBankPage(data, true, query);
        await this.restoreStoredIdx(rt, wantLastId);
        if (rt !== this.active) return;
        this.syncView();
        this.maybePrefetch();
      }, err => {
        if (myReq !== this.bank.reqId || rt !== this.active) return;
        if (err && err.name === 'AbortError') return;
        if (wantLastId) this.filters.restoreLastIdPending = true;
        setBank(this, { loading: false, loadedOnce: true, error: { message: friendlyBankError(err) } });
        this.syncView();
      });
      bankFirstPromise = p;
      return p;
    },
    applyBankPage(data, replace, query) {
      const key = this.activeKey;
      const items = (data && Array.isArray(data.items) ? data.items : [])
        .map(q => normalizeQuestion(q, key)).filter(q => Number.isInteger(q.id));
      const ver = Number(data && data.version);
      if (Number.isFinite(ver)) this.bank.bankVersion = ver;
      const tc = data && data.typeCounts;
      if (tc && typeof tc === 'object' && !Array.isArray(tc)) {
        this.bank.typeCounts = {
          single: Math.max(0, Number(tc.single) || 0), multi: Math.max(0, Number(tc.multi) || 0),
          judge: Math.max(0, Number(tc.judge) || 0), short: Math.max(0, Number(tc.short) || 0),
        };
      }
      if (replace) {
        this.bank.baseOffset = Math.max(0, Number(query && query.offset) || 0);
        this.bank.items = [];
      }
      const seen = new Set(this.bank.items.map(q => q.id));
      items.forEach(q => { if (!seen.has(q.id)) { seen.add(q.id); this.bank.items.push(q); } });
      const total = Number(data && data.total);
      this.bank.total = Number.isFinite(total) ? Math.max(0, total) : this.bank.items.length;
      const appendedEnd = this.bank.baseOffset + this.bank.items.length;
      const nextOffset = Number(data && data.nextOffset);
      this.bank.nextOffset = Number.isFinite(nextOffset) ? Math.max(0, nextOffset) : appendedEnd;
      this.bank.hasMore = data && data.hasMore !== undefined ? !!data.hasMore : (appendedEnd < this.bank.total);
      this.filters.summaryTotal = this.bank.total;
      this.bank.loading = false;
      this.bank.loadingMore = false;
      this.bank.loadedOnce = true;
      this.bank.error = null;
      this.bank.moreError = null;
    },
    loadMore() {
      const rt = this.active;
      const api = getApiAdapter();
      const bank = this.bank;
      if (!rt || !api || typeof fetch !== 'function') return Promise.resolve();
      if (bank.loading || bank.loadingMore || !bank.hasMore || !bank.loadedOnce || bank.error || bank.moreError) {
        return bankMorePromise || bankFirstPromise || Promise.resolve();
      }
      if (!bank.queryParams) return Promise.resolve();
      const myReq = bank.reqId;
      const query = Object.assign({}, bank.queryParams, { offset: bank.baseOffset + bank.items.length });
      bank.loadingMore = true;
      bank.moreError = null;
      const p = api.getQuestions(rt.key, query, bankController ? { signal: bankController.signal } : undefined).then(data => {
        if (myReq !== this.bank.reqId || rt !== this.active) return;
        this.applyBankPage(data, false, query);
        this.syncView();
        this.maybePrefetch();
      }, err => {
        if (myReq !== this.bank.reqId || rt !== this.active) return;
        if (err && err.name === 'AbortError') return;
        setBank(this, { loadingMore: false, moreError: { message: friendlyBankError(err) } });
      });
      bankMorePromise = p;
      return p;
    },
    maybePrefetch() {
      const b = this.bank;
      if (!this.active || !b.hasMore || b.loading || b.loadingMore || b.moreError || !b.loadedOnce) return false;
      if (this.st.mode === 'exam') return false;
      const a = this.poolList;
      if (!a.length) return false;
      const threshold = Math.floor(a.length * 0.65);
      const remaining = a.length - 1 - this.st.idx;
      if (this.st.idx >= threshold || remaining <= 8) { this.loadMore(); return true; }
      return false;
    },
    async ensureWindowAt(globalIdx, totalHint) {
      const rt = this.active;
      const api = getApiAdapter();
      const bank = this.bank;
      if (!rt || !api || typeof fetch !== 'function' || !bank.queryParams) return false;
      if (globalIdx >= bank.baseOffset && globalIdx < bank.baseOffset + bank.items.length) return true;
      if (bankWindowPromise) return bankWindowPromise;
      const myReq = ++bank.reqId;
      if (bankController) { try { bankController.abort(); } catch (e) {} }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      bankController = ctrl;
      bank.loading = true;
      const query = Object.assign({}, bank.queryParams, { offset: anchorOffsetFor(globalIdx, totalHint || bank.total) });
      const p = (async () => {
        try {
          const data = await api.getQuestions(rt.key, query, ctrl ? { signal: ctrl.signal } : undefined);
          if (myReq !== this.bank.reqId || rt !== this.active) return false;
          this.applyBankPage(data, true, query);
          this.syncView();
          return globalIdx >= this.bank.baseOffset && globalIdx < this.bank.baseOffset + this.bank.items.length;
        } catch (err) {
          if (myReq !== this.bank.reqId || rt !== this.active) return false;
          if (err && err.name === 'AbortError') return false;
          this.bank.loading = false;
          return false;
        } finally {
          if (myReq === this.bank.reqId) bankWindowPromise = null;
        }
      })();
      bankWindowPromise = p;
      return p;
    },
    async findIndexEntry(rt, params, targetId, keepItems) {
      const out = [];
      let total = 0;
      for (let offset = 0; ; offset += INDEX_LIMIT) {
        const data = await getQuestionIndexPage(rt.key, Object.assign({}, params, { offset, limit: INDEX_LIMIT }));
        if (rt !== this.active) return null;
        const items = (data && Array.isArray(data.items) ? data.items : [])
          .map(normalizeIndexItem).filter(it => Number.isInteger(it.id) && it.id > 0);
        const t = Number(data && data.total);
        if (Number.isFinite(t)) total = t;
        if (keepItems) items.forEach(it => out.push(it));
        const at = items.findIndex(it => it.id === targetId);
        if (at >= 0) return { found: true, index: offset + at, total: Math.max(total, offset + items.length), items: out };
        if (!data || !data.hasMore || !items.length) break;
      }
      return { found: false, index: -1, total: Math.max(total, out.length), items: out };
    },
    async focusIndexEntry(rt, hit) {
      if (hit.index >= this.bank.baseOffset && hit.index < this.bank.baseOffset + this.bank.items.length) {
        this.st.idx = hit.index - this.bank.baseOffset;
        this.saveLocalOnly();
        return true;
      }
      const loaded = await this.ensureWindowAt(hit.index, hit.total);
      if (!loaded || rt !== this.active) return false;
      this.st.idx = Math.max(0, Math.min(hit.index - this.bank.baseOffset, this.poolList.length - 1));
      this.saveLocalOnly();
      return true;
    },
    async restoreRemainAfterGone(rt, lastId, params) {
      const baseParams = Object.assign({}, params);
      delete baseParams.exclude; delete baseParams.seed;
      baseParams.order = 'seq';
      const base = await this.findIndexEntry(rt, baseParams, lastId, true);
      if (!base || !base.found || rt !== this.active) return false;
      const posOf = new Map(base.items.map((it, i) => [it.id, i]));
      const lastPos = posOf.get(lastId);
      const cur = await this.findIndexEntry(rt, params, -1, true);
      if (!cur || rt !== this.active) return false;
      const targetAt = cur.items.findIndex(it => (posOf.get(it.id) || -1) > lastPos);
      const target = targetAt >= 0 ? targetAt : Math.max(0, cur.items.length - 1);
      if (!cur.items.length) return false;
      const ok = await this.focusIndexEntry(rt, { found: true, index: target, total: cur.total });
      if (ok) this.ui.showToast('上次题目已离开「剩余题」，已定位到其后一题', 'ok');
      return ok;
    },
    async restoreFromLastId(rt, lastId) {
      const params = cloneParams(this.bank.queryParams);
      delete params.limit; delete params.offset;
      try {
        const hit = await this.findIndexEntry(rt, params, lastId, false);
        if (!hit || rt !== this.active) return false;
        if (hit.found) return await this.focusIndexEntry(rt, hit);
        if (this.st.collection === 'remain') return await this.restoreRemainAfterGone(rt, lastId, params);
      } catch (e) { return false; }
      return false;
    },
    async restoreLegacyIdx(rt) {
      if (rt !== this.active || this.bank.error || this.isDynamicCollection || !this.bank.queryParams) return;
      const g = this.st.idx;
      if (g < this.bank.items.length) return;
      const shrunk = g >= this.bank.total;
      const target = shrunk ? this.bank.total - 1 : g;
      if (target < 0) return;
      if (!shrunk && !this.bank.hasMore) return;
      this.filters.anchorRestore = g;
      const loaded = await this.ensureWindowAt(target);
      if (this.filters.anchorRestore !== g) return;
      this.filters.anchorRestore = 0;
      if (loaded) {
        this.st.idx = Math.max(0, Math.min(target - this.bank.baseOffset, this.poolList.length - 1));
        this.save();
        if (shrunk) this.ui.showToast('存档题号超出当前题库（题目已删减），已跳到列表末尾', 'warn');
      } else if (!shrunk) {
        this.st.idx = Math.max(0, this.poolList.length - 1);
        this.save();
        this.ui.showToast('存档位置对应的题目暂时取不到，已跳到当前可载入的末尾', 'warn');
      }
    },
    async restoreStoredIdx(rt, allowLastId) {
      if (rt !== this.active || this.bank.error || !this.bank.queryParams) return;
      if (allowLastId !== false && this.st.lastId > 0) {
        const ok = await this.restoreFromLastId(rt, this.st.lastId);
        if (rt !== this.active || ok || this.bank.error || !this.bank.queryParams) return;
      }
      await this.restoreLegacyIdx(rt);
    },

    // ---------- 视图状态、判题锁与导航 ----------
    // 是否已处理：做过判定、自评，或按过显示答案/空格揭示答案。只按 done/revealed 判断，
    // 不用 attempts.total，避免历史记录把「本轮未提交的草稿」也误清掉。
    isQuestionHandled(q) {
      if (!q) return false;
      const st = this.st;
      return !!(st.revealed && st.revealed[q.id])
        || !!(st.done && Object.prototype.hasOwnProperty.call(st.done, q.id));
    },
    // 清空重做态前，把当前答案文本兜底写进 attempts.lastPick；已有正式作答记录时不覆盖历史 lastPick。
    archiveHandledAnswer(q) {
      const st = this.st;
      const current = currentAnswerText(q, st);
      if (!current) return;
      st.attempts = st.attempts || {};
      const id = q.id;
      const a = st.attempts[id] || { total: 0, wrong: 0, lastWrongAt: 0, lastPick: '' };
      if (!String(a.lastPick || '').trim()) a.lastPick = current;
      st.attempts[id] = a;
    },
    // 进入题目时的一次性清理：同一题重绘不触发；翻题、刷新、切科回到该题时清掉旧答案与旧输入。
    prepareQuestionForRedo(q) {
      if (!q || this.st.mode !== 'quiz') return false;
      const key = `${this.activeKey}:${q.id}`;
      if (preparedQuestionKey === key) return false;
      const handled = this.isQuestionHandled(q);
      preparedQuestionKey = key;
      if (!handled) return false;

      const st = this.st;
      const filters = useFiltersStore();
      this.archiveHandledAnswer(q);
      if (st.picks) delete st.picks[q.id];
      if (st.done) delete st.done[q.id];
      if (st.revealed) delete st.revealed[q.id];
      if (st.notes) delete st.notes[q.id];
      filters.verdict = null;
      filters.answerHiddenId = 0;
      this.save();
      return true;
    },
    // 渲染上下文：把散在各 store 的会话态打包给 utils/render.js 的纯函数。
    viewCtx(extra) {
      return Object.assign({
        st: this.st,
        eff: this.effectiveTags,
        subjectKey: this.activeKey,
        verdict: this.filters.verdict,
        answerHiddenId: this.filters.answerHiddenId,
        dropWrongOnCorrect: this.progress.dropWrongOnCorrect,
        answerMode: this.answerMode,
        pos: this.posNum,
        total: this.totalCount,
      }, extra || {});
    },
    // 与旧模板 render() 等价：算出 #box / #stat / #context / #prog 四处内容写回状态。
    // 注意：这里读到的草稿是渲染那一刻的快照，输入事件不再触发重算（旧模板同样只 save 不 render）。
    renderView() {
      const st = this.st;
      const m = st.mode;
      if (m === 'exam') { this.renderExamView(); return; }
      this.ensureBankLoaded();
      const b = this.bank;
      if (b.loading && !b.loadedOnce) { this.setStatusView(m, '正在加载题库…', '加载中…', '正在加载题库…'); return; }
      if (b.error && !b.items.length) {
        const msg = b.error.message || '题库加载失败';
        this.contextHtml = contextHtml(st, m, '加载失败', this.effectiveTags);
        this.statText = `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · 加载失败`;
        this.progWidth = '0';
        this.boxHtml = bankErrorCardHtml(msg);
        return;
      }
      const a = this.poolList;
      if (!a.length) { this.renderEmptyView(m); return; }
      if (this.filters.anchorRestore > 0 && st.idx >= a.length) {
        this.setStatusView(m, '正在恢复存档进度…', '正在恢复存档进度…', '正在恢复存档进度…');
        return;
      }
      if (st.idx >= a.length) st.idx = a.length - 1;
      if (st.idx < 0) st.idx = 0;
      const cur = a[st.idx];
      // 进入题目先执行一次性重做清理；之后才更新 lastId / 聚焦，避免把刚判完的当前题也清掉。
      this.prepareQuestionForRedo(cur);
      // 换题判定：写 lastId（只落本地，不制造快照脏数据）+ 触发填空题自动聚焦。
      if (cur && st.lastId !== cur.id) {
        st.lastId = cur.id;
        this.saveLocalOnly();
        this.focusTick += 1;
        this.focusId = cur.id;
      }
      this.contextHtml = contextHtml(st, m, b.loadingMore ? '正在预取下一页…' : '', this.effectiveTags);
      let stat = `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · 错题 ${Object.keys(st.wrong || {}).length}`;
      if (b.hasMore) stat += ` · 已载入 ${b.items.length} 题`;
      this.statText = stat;
      this.progWidth = (100 * this.orderPos / Math.max(1, this.totalCount)) + '%';
      const q = cur || {};
      let html = cardHtml(cur, m, this.viewCtx({ locked: this.isJudgeLocked(cur), draft: (st.notes || {})[q.id] || '' }));
      if (b.moreError) html += moreErrorCardHtml(b.moreError.message || '请重试');
      this.boxHtml = html;
      this.maybePrefetch();
    },
    renderEmptyView(m) {
      const st = this.st;
      const finished = m === 'quiz' && this.roundFinished;
      this.contextHtml = contextHtml(st, m, finished ? '本轮已刷完' : '', this.effectiveTags);
      this.statText = finished
        ? `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · 本轮已刷完 · 错题 ${Object.keys(st.wrong || {}).length}`
        : `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · 0 题`;
      this.progWidth = finished ? '100%' : '0';
      this.boxHtml = finished
        ? doneCardWithNote(st, this.kwTrimmed)
        : emptyCardHtml(emptyPoolMessageHtml(st, this.kwTrimmed));
    },
    setStatusView(m, tag, pos, message) {
      const st = this.st;
      this.contextHtml = contextHtml(st, m, pos, this.effectiveTags);
      this.statText = `${COLL_NAME[st.collection]} · ${MODE_NAME[m]} · ${tag}`;
      this.progWidth = '0';
      this.boxHtml = statusCardHtml(message);
    },
    // 与旧模板 renderExam() 等价：状态卡 / 恢复中 / 进行中 / 已交卷四种视图。
    renderExamView() {
      const st = this.st;
      const meta = this.examMeta;
      if (!st.exam) {
        if (meta.error) {
          this.setExamStatus(meta.error, '<button type="button" data-e="retry-exam">重试组卷</button>');
          return;
        }
        if (meta.empty) {
          this.setExamStatus('当前筛选条件下没有可用于模考的客观题（单选/多选/判断）。');
          return;
        }
        if (!meta.loading) this.startExam();
        if (meta.error) { this.renderExamView(); return; }
        if (meta.empty) { this.renderExamView(); return; }
        this.setExamStatus('正在按当前筛选条件组卷…');
        return;
      }
      const ids = Array.isArray(st.exam.ids) ? st.exam.ids.map(Number).filter(id => Number.isInteger(id) && id > 0) : [];
      if (!ids.length) {
        this.setExamStatus('本场模考没有可用题目，请重新开始。', '<button type="button" data-e="restart-exam">重新开始模考</button>');
        return;
      }
      const missing = ids.filter(id => !this.examQuestions[Number(id)]);
      if (missing.length) {
        if (meta.error) {
          this.setExamStatus(meta.error, '<button type="button" data-e="retry-restore">重试加载试卷</button><button type="button" data-e="restart-exam">重新开始模考</button>');
          return;
        }
        if (!meta.loading) this.restoreExamQuestions(missing);
        if (!meta.loading && meta.error) { this.renderExamView(); return; }
        this.setExamStatus('正在恢复本场模考试卷…');
        return;
      }
      const list = this.examList;
      if (!list.length) {
        this.setExamStatus('本场模考没有可用题目，请重新开始。', '<button type="button" data-e="restart-exam">重新开始模考</button>');
        return;
      }
      if (st.exam.submit) {
        this.scoreExamIfNeeded();
        const rows = this.examRows;
        let sc = 0, full = 0;
        rows.forEach(r => { full += r.score; if (r.ok) sc += r.score; });
        this.contextHtml = contextHtml(st, 'exam', `已交卷 · ${list.length} 题`, this.effectiveTags);
        this.statText = `${COLL_NAME[st.collection]} · 全真模考 · 得分 ${sc} / ${full}`;
        this.progWidth = '100%';
        this.boxHtml = examResultHtml({
          collName: COLL_NAME[st.collection], count: list.length, full, score: sc,
          minutes: Math.round((Date.now() - (st.exam.start || Date.now())) / 60000),
        }, rows);
        return;
      }
      const q = list[st.exam.no];
      if (!q) { st.exam.submit = true; this.save(); this.renderExamView(); return; }
      const answered = list.filter(item => (st.exam.picks[item.id] || []).length).length;
      this.contextHtml = contextHtml(st, 'exam', '', this.effectiveTags);
      this.statText = `${COLL_NAME[st.collection]} · 全真模考 · 已作答 ${answered} 题`;
      this.progWidth = (100 * (st.exam.no + 1) / list.length) + '%';
      this.boxHtml = examCardHtml(q, this.viewCtx({ pos: st.exam.no + 1, total: list.length }));
    },
    setExamStatus(message, buttons) {
      const st = this.st;
      this.contextHtml = contextHtml(st, 'exam', '全真模考', this.effectiveTags);
      this.statText = `${COLL_NAME[st.collection]} · 全真模考 · ${message}`;
      this.progWidth = '0';
      this.boxHtml = examStatusHtml(message, buttons);
    },
    syncView() {
      if (!this.active) return;
      const sig = this.judgeSig;
      if (sig !== this.judgedLock.sig) this.judgedLock = { sig, id: 0 };
      this.renderView();
    },
    resetView(clearPicks) {
      const filters = useFiltersStore();
      filters.verdict = null;
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      filters.restoreLastIdPending = false;
      this.st.idx = 0;
      this.st.exam = null;
      if (clearPicks) this.st.picks = {};
      // 清当前试卷：cancelExamLoad + 题号缓存 + 错误/空态（保留 reqId/round 递增），走 exam store。
      useExamStore().resetExamState();
      this.bank.needReload = true;
    },
    judgeReset() { this.judgedLock = { sig: '', id: 0 }; },
    lockJudge(q) { if (q) this.judgedLock = { sig: this.judgeSig, id: q.id }; },
    isJudgeLocked(q) { return !!(q && this.judgedLock.id === q.id && this.judgedLock.sig === this.judgeSig); },
    chooseKey(displayKey) {
      const q = this.currentQuestion;
      const m = this.st.mode;
      if (!q || m === 'mem' || m === 'exam' || this.isJudgeLocked(q)) return;
      const k = displayToCanonical(q, displayKey, this.activeKey);
      if (!k) return;
      const multi = q.type === 'multi';
      let p = this.st.picks[q.id] || [];
      if (multi) p = p.includes(k) ? p.filter(x => x !== k) : [...p, k].sort();
      else p = [k];
      this.st.picks[q.id] = p;
      this.filters.verdict = null;
      this.filters.answerHiddenId = 0;
      this.save();
      if (!multi) this.judge(p); else this.syncView();
    },
    judge(p) {
      const rt = this.active;
      const q = this.currentQuestion;
      if (!q || this.isJudgeLocked(q)) return;
      const filters = useFiltersStore();
      if (!q.answerLetters && !q.answer) {
        filters.verdict = { id: q.id, ok: null, picked: p.join(''), ans: q.answerSource === '原页无答案' ? '（原页未提供答案）' : '（未标注，以课本为准）' };
        this.st.revealed[q.id] = 1;
        this.lockJudge(q);
        this.save();
        this.syncView();
        return;
      }
      const ok = p.join('') === (q.answerLetters || '').split('').sort().join('');
      this.recordAttempt(q, ok, p.join(''));
      this.lockJudge(q);
      this.st.revealed[q.id] = 1;
      if (this.st.collection === 'remain') filters.sessionKeptAdd(this.activeKey, q.id);
      else if (['wrong', 'wrongRemain'].includes(this.st.collection)) filters.heldId = ok ? q.id : 0;
      filters.verdict = { id: q.id, ok, picked: p.join(''), ans: q.answerLetters || q.answer || '' };
      this.save();
      this.syncView();
      if (ok) setTimeout(() => {
        if (rt !== this.active) return;
        if (filters.verdict && filters.verdict.id === q.id) this.next();
      }, 650);
    },
    judgeBlank(q, text) {
      if (!q) return;
      const rt = this.active;
      const filters = useFiltersStore();
      const input = String(text == null ? '' : text);
      if (!input.trim()) { this.reveal(q); return; }
      if (this.isJudgeLocked(q)) return;
      const mode = this.answerMode;
      const matched = answerMatches(q, input, mode);
      if (matched === null) {
        filters.verdict = { id: q.id, ok: null, picked: input, ans: q.answer || '（原页未提供答案）', text: true, mode };
        this.st.revealed[q.id] = 1;
        this.save();
        this.syncView();
        return;
      }
      const ok = matched === true;
      this.recordAttempt(q, ok, input);
      this.lockJudge(q);
      this.st.revealed[q.id] = 1;
      if (this.st.collection === 'remain') filters.sessionKeptAdd(this.activeKey, q.id);
      else if (['wrong', 'wrongRemain'].includes(this.st.collection)) filters.heldId = ok ? q.id : 0;
      filters.verdict = { id: q.id, ok, picked: input, ans: q.answer || '', text: true, mode };
      this.save();
      this.syncView();
      if (ok) setTimeout(() => {
        if (rt !== this.active) return;
        if (filters.verdict && filters.verdict.id === q.id) this.next();
      }, 650);
    },
    markMastered(q) {
      if (!q) return;
      delete this.st.wrong[q.id];
      this.st.right[q.id] = 1;
      this.filters.verdict = null;
      this.filters.heldId = 0;
      this.save();
      this.syncView();
    },
    markStar(q) {
      if (!q) return;
      const pickStr = (this.st.picks[q.id] || []).join('');
      this.st.wrong[q.id] = { pick: pickStr, at: Date.now() };
      delete this.st.right[q.id];
      this.filters.verdict = null;
      this.filters.heldId = 0;
      this.save();
      this.syncView();
    },
    markByKey(ok) {
      const oldIdx = this.st.idx;
      const q = this.currentQuestion;
      if (!q || this.isJudgeLocked(q)) return;
      // 简答题没有「提交答案」动作，C/X 自评时把输入框正文一并写入 attempts.lastPick，避免重做清空草稿后无记录可查。
      this.recordAttempt(q, ok, currentAnswerText(q, this.st));
      this.lockJudge(q);
      this.filters.verdict = null;
      if (this.st.collection === 'remain') this.filters.sessionKeptAdd(this.activeKey, q.id);
      else this.filters.heldId = 0;
      this.filters.answerHiddenId = 0;
      const a = this.poolList;
      if (ok && !a.some(x => x.id === q.id)) this.st.idx = a.length ? Math.min(oldIdx, a.length - 1) : 0;
      else this.st.idx = a.length ? Math.max(0, Math.min(a.length - 1, oldIdx + 1)) : 0;
      this.save();
      this.syncView();
    },
    reveal(q) {
      if (!q) return;
      this.filters.answerHiddenId = 0;
      this.st.revealed[q.id] = 1;
      this.save();
      this.syncView();
    },
    toggleReveal(q) {
      if (!q) return;
      if (this.st.mode === 'exam' || this.st.mode === 'mem') return;
      if (this.filters.answerHiddenId === q.id) { this.filters.answerHiddenId = 0; this.syncView(); return; }
      const v = this.filters.verdict;
      const visible = !!(this.st.revealed[q.id] || (v && v.id === q.id) || this.st.done[q.id]);
      if (visible) { this.filters.answerHiddenId = q.id; this.syncView(); return; }
      this.reveal(q);
    },
    toggleWrongSet(q) {
      if (!q) return;
      if (this.st.wrong && this.st.wrong[q.id]) this.markMastered(q);
      else this.markStar(q);
    },
    currentIsHeld() {
      const id = this.filters.heldId;
      return !!(id && this.currentQuestion && this.currentQuestion.id === id);
    },
    showEndHint() {
      const round = this.roundFinished;
      if (!round && !this.endReached) return false;
      const sig = (round ? 'round:' : 'end:') + this.st.collection + ':' + this.orderPos;
      const now = Date.now();
      if (endHint.sig === sig && now - endHint.at < 4000) return true;
      endHint = { sig, at: now };
      const name = this.st.collection === 'wrongRemain' ? '剩余错题' : '剩余题';
      const total = Math.max(this.bank.total || 0, this.poolList.length);
      this.ui.showToast(round
        ? `${name}已刷完，可切到「全部题目」或去「错题集」复习`
        : `已经到最后一题（当前筛选共 ${total} 题）`, 'ok');
      return true;
    },
    advanceAfterMore(rt, token, oldIdx) {
      if (rt !== this.active || token !== this.bank.reqId) return;
      const b = this.poolList;
      if (b.length > oldIdx + 1) { this.st.idx = oldIdx + 1; this.save(); this.syncView(); return; }
      if (this.bank.hasMore && !this.bank.error && !this.bank.moreError) {
        const pending = (this.bank.loading || this.bank.loadingMore) ? (bankMorePromise || bankFirstPromise) : this.loadMore();
        if (pending) { Promise.resolve(pending).then(() => this.advanceAfterMore(rt, token, oldIdx)); return; }
      }
      this.syncView();
    },
    next() {
      const filters = useFiltersStore();
      const heldQ = this.currentIsHeld() ? this.currentQuestion : null;
      filters.verdict = null;
      filters.answerHiddenId = 0;
      if (heldQ) {
        const oldIdx = this.st.idx;
        filters.heldId = 0;
        const a = this.poolList;
        if (a.some(x => x.id === heldQ.id)) {
          if (oldIdx + 1 < a.length) { this.st.idx = oldIdx + 1; this.save(); this.syncView(); return; }
          if (this.bank.hasMore && !this.bank.error && !this.bank.moreError) {
            const rt = this.active, token = this.bank.reqId;
            this.st.idx = Math.min(oldIdx, a.length - 1);
            this.save(); this.syncView();
            const pending = (this.bank.loading || this.bank.loadingMore) ? (bankMorePromise || bankFirstPromise) : this.loadMore();
            if (pending) Promise.resolve(pending).then(() => this.advanceAfterMore(rt, token, oldIdx));
            return;
          }
          this.st.idx = a.length ? a.length - 1 : 0;
          this.save(); this.syncView();
          if (!a.length || oldIdx >= a.length - 1) this.showEndHint();
          return;
        }
        this.st.idx = a.length ? Math.min(oldIdx, a.length - 1) : 0;
        this.save(); this.syncView();
        if (!a.length || (this.st.idx >= a.length - 1 && !(this.bank.hasMore && !this.bank.error && !this.bank.moreError))) this.showEndHint();
        return;
      }
      const a = this.poolList;
      if (this.st.idx < a.length - 1) { this.st.idx += 1; this.save(); this.syncView(); return; }
      if (this.bank.hasMore && !this.bank.error && !this.bank.moreError) {
        const rt = this.active, token = this.bank.reqId, oldIdx = this.st.idx;
        this.save(); this.syncView();
        const pending = (this.bank.loading || this.bank.loadingMore) ? (bankMorePromise || bankFirstPromise) : this.loadMore();
        if (pending) Promise.resolve(pending).then(() => this.advanceAfterMore(rt, token, oldIdx));
        return;
      }
      this.syncView();
      this.showEndHint();
    },
    prev() {
      const filters = useFiltersStore();
      const wasHeld = this.currentIsHeld();
      filters.verdict = null;
      filters.answerHiddenId = 0;
      if (wasHeld) {
        const oldIdx = this.st.idx;
        filters.heldId = 0;
        const a = this.poolList;
        this.st.idx = a.length ? Math.max(0, Math.min(oldIdx - 1, a.length - 1)) : 0;
        this.save(); this.syncView();
        return;
      }
      if (this.st.idx > 0) { this.st.idx -= 1; this.save(); this.syncView(); }
    },
    setCollection(col) {
      if (!COLL_NAME[col]) return false;
      if (this.st.collection !== col) {
        this.st.collection = col;
        this.resetView();
        this.save();
      }
      this.syncView();
      return true;
    },
    setTypeChecked(type, checked) {
      const cur = new Set(this.st.types || []);
      if (checked) cur.add(type); else cur.delete(type);
      this.st.types = Array.from(cur);
      this.resetView(); this.save(); this.syncView();
    },
    setOrder(order) {
      this.st.order = order === 'rand' ? 'rand' : 'seq';
      this.resetView(); this.save(); this.syncView();
    },
    setWrongSort(sort) {
      this.st.wrongSort = SORT_NAME[sort] ? sort : 'wrong';
      this.resetView(); this.save(); this.syncView();
    },
    shuffle() {
      this.st.order = 'rand'; this.st.shuffleNonce++; this.resetView(); this.save(); this.syncView();
    },
    setKeyword(value) {
      const v = String(value || '').trim();
      this.filters.kw = v;
      this.st.kw = v;
      this.resetView(); this.save(); this.syncView();
    },
    retryBank() { this.bank.needReload = true; this.startBankReload(); this.syncView(); },
    retryMore() { this.bank.moreError = null; this.loadMore(); this.syncView(); },
    // S：加/移出错题集（S 不做题，只标记）。
    clearWrong() {
      if (!globalConfirm('清空全部错题记录？（答题次数统计保留）')) return;
      this.st.wrong = {};
      this.save();
      this.bank.needReload = true;
      this.syncView();
    },
    async exportBook() {
      const rt = this.active;
      const ids = this.sortWrongIds(Object.keys(this.st.wrong || {}).map(Number).filter(id => Number.isInteger(id) && id > 0 && this.st.wrong[id]));
      let sorted = [];
      if (ids.length) {
        try { sorted = await this.fetchQuestionsByIds(ids); }
        catch (err) { this.ui.showToast('错题集导出失败：' + friendlyBankError(err), 'warn'); return null; }
        if (rt !== this.active) return null;
      }
      const text = formatWrongBookText(sorted, {
        subjectName: rt.subject.name, state: this.st, wrongSort: this.st.wrongSort, subjectKey: rt.key,
      });
      downloadWrongBook(text, rt.subject.name);
      return text;
    },
    async fetchQuestionsByIds(ids) {
      const api = getApiAdapter();
      const rt = this.active;
      if (!Array.isArray(ids) || !ids.length || !rt || !api) return [];
      const out = [];
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const data = await api.getQuestions(rt.key, {
          ids: chunk.map(id => `${rt.key}:${id}`).join(','), order: 'ids', limit: chunk.length, offset: 0,
        });
        const byId = new Map((data && Array.isArray(data.items) ? data.items : [])
          .map(q => normalizeQuestion(q, rt.key)).map(q => [q.id, q]));
        chunk.forEach(id => { if (byId.has(id)) out.push(byId.get(id)); });
      }
      return out;
    },

    // ---------- 模式切换与重置 ----------
    hasModeProgress() {
      return this.st.idx > 0 || Object.keys(this.st.picks || {}).length > 0
        || Object.keys(this.st.revealed || {}).length > 0 || Object.keys(this.st.done || {}).length > 0
        || !!this.st.exam || !!this.filters.verdict;
    },
    requestModeSwitch(nextMode, runAfter) {
      if (!['mem', 'quiz', 'exam'].includes(nextMode)) return false;
      if (nextMode === this.st.mode) {
        if (runAfter) { runAfter(); this.save(); this.syncView(); }
        return true;
      }
      const proceed = () => {
        pendingModeRun = null;
        if (runAfter) runAfter();
        this.applyModeSwitch(nextMode);
      };
      if (!this.hasModeProgress() || this.st.modeTipDismissed) { proceed(); return true; }
      // 有进度且没勾「以后不再提示」：开确认弹窗，proceed 交棒给 modeModalAction。
      if (!this.ui.openModal('mode')) return false;
      this.pendingMode = nextMode;
      this.modeTipNo = false;
      pendingModeRun = proceed;
      return false;
    },
    modeModalAction(action) {
      if (!this.pendingMode) return;
      if (action === 'cancel') {
        pendingModeRun = null;
        this.pendingMode = '';
        this.ui.closeModal('mode');
        return;
      }
      if (action === 'confirm') {
        const next = this.pendingMode;
        const run = pendingModeRun;
        pendingModeRun = null;
        if (this.modeTipNo) this.st.modeTipDismissed = true;
        this.pendingMode = '';
        this.ui.closeModal('mode');
        if (run) run(); else this.applyModeSwitch(next);
      }
    },
    applyModeSwitch(nextMode) {
      if (!['mem', 'quiz', 'exam'].includes(nextMode)) return;
      const filters = useFiltersStore();
      pendingModeRun = null;
      this.pendingMode = '';
      this.ui.closeModal('mode');
      filters.verdict = null;
      this.judgeReset();
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      this.st.idx = 0;
      this.st.picks = {};
      this.st.revealed = {};
      this.st.done = {};
      this.st.exam = null;
      filters.restoreLastIdPending = false;
      preparedQuestionKey = '';
      useExamStore().resetExamState();
      this.st.mode = nextMode;
      this.save();
      this.syncView();
    },
    resetProgress(hard) {
      if (!this.active) return false;
      const filters = useFiltersStore();
      filters.clearSessionKeptFor(this.activeKey);
      this.st.done = {};
      this.st.revealed = {};
      this.st.picks = {};
      this.st.notes = {};
      this.st.idx = 0;
      this.st.lastId = 0;
      this.st.exam = null;
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      filters.verdict = null;
      this.judgeReset();
      preparedQuestionKey = '';
      if (hard) { this.st.attempts = {}; this.st.right = {}; this.st.wrong = {}; }
      this.resetView();
      this.save();
      this.syncView();
      return true;
    },
    finalizeReset(hard, backup) {
      if (hard && !globalConfirm('彻底重置会清空全部答题统计、已掌握和错题本，确定继续？')) return false;
      if (backup) {
        try { downloadRecordText(this.buildRecordText(), this.subject ? this.subject.name : ''); } catch (e) {}
      }
      this.ui.closeModal('reset');
      const ok = this.resetProgress(!!hard);
      if (ok) this.ui.showToast(hard
        ? '已彻底重置本机刷题记录（答题统计、已掌握和错题本已清空）'
        : '已重新开始刷题（答题统计、已掌握和错题本已保留）', 'ok');
      return ok;
    },
    restartRound() { return this.resetProgress(false); },

    // ---------- 模考（实现已下沉到 exam.js，这里保留同名门面） ----------
    // 转发前确保宿主已绑定：exam store 的异步回调要靠 quizHost 回核心取 save/syncView 与集合口径。
    cancelExamLoad() { this.ensureQuizHost(); return useExamStore().cancelExamLoad(); },
    resetExamState() { this.ensureQuizHost(); return useExamStore().resetExamState(); },
    buildExamPayload(seed) { this.ensureQuizHost(); return useExamStore().buildExamPayload(seed); },
    startExam() { this.ensureQuizHost(); return useExamStore().startExam(); },
    restoreExamQuestions(ids) { this.ensureQuizHost(); return useExamStore().restoreExamQuestions(ids); },
    examPick(q, displayKey) { this.ensureQuizHost(); return useExamStore().examPick(q, displayKey); },
    isExamCurrent(q) { return useExamStore().isExamCurrent(q); },
    examMove(delta) { this.ensureQuizHost(); return useExamStore().examMove(delta); },
    examUnansweredCount() { return useExamStore().examUnansweredCount(); },
    requestExamSubmit() { this.ensureQuizHost(); return useExamStore().requestExamSubmit(); },
    scoreExamIfNeeded() { this.ensureQuizHost(); return useExamStore().scoreExamIfNeeded(); },
    retryExam() { this.ensureQuizHost(); return useExamStore().retryExam(); },
    retryExamRestore() { this.ensureQuizHost(); return useExamStore().retryExamRestore(); },
    restartExam() { this.ensureQuizHost(); return useExamStore().restartExam(); },
    // 交卷卡片的三个入口：再来一轮 / 背题看 / 去看错题集合（后两者走模式切换确认流程）。
    afterExamAgain() { this.restartExam(); },
    afterExamMem() { this.requestModeSwitch('mem'); },
    afterExamWrong() { this.requestModeSwitch('quiz', () => { this.st.collection = 'wrong'; }); },
    // 模考视图的按钮/选项分发（旧模板点击事件里 data-e / data-e-k 那一段）。
    examClick(target) {
      if (!target) return;
      const k = target.dataset && target.dataset.eK;
      if (k) {
        const id = Number(target.dataset && target.dataset.eId);
        this.examPick(this.examQuestions[id], k);
        return;
      }
      const a = target.dataset && target.dataset.e;
      if (!a) return;
      if (a === 'jump') { this.openJumpModal(); return; }
      if (a === 'prev') { this.examMove(-1); return; }
      if (a === 'next') { this.examMove(1); return; }
      if (a === 'submit') { this.requestExamSubmit(); return; }
      if (a === 'again') { this.afterExamAgain(); return; }
      if (a === 'retry-exam') { this.retryExam(); return; }
      if (a === 'retry-restore') { this.retryExamRestore(); return; }
      if (a === 'restart-exam') { this.restartExam(); return; }
      if (a === 'mem') { this.afterExamMem(); return; }
      if (a === 'wrong') { this.afterExamWrong(); return; }
      this.save();
      this.syncView();
    },

    // ---------- 题号跳转（实现已下沉到 jump.js，这里保留同名薄门面） ----------
    // 转发前确保宿主已绑定：jump store 的网格计算 / 定位要靠 quizHost 取 poolList/bank/ensureWindowAt/save/syncView。
    invalidateJumpIndex() { this.ensureQuizHost(); return useJumpStore().invalidateJumpIndex(); },
    openJumpModal() { this.ensureQuizHost(); return useJumpStore().openJumpModal(); },
    focusJumpCurrent() { this.ensureQuizHost(); return useJumpStore().focusJumpCurrent(); },
    closeJumpModal() { return useJumpStore().closeJumpModal(); },
    loadJumpIndex() { this.ensureQuizHost(); return useJumpStore().loadJumpIndex(); },
    jumpStatusOf(id) { this.ensureQuizHost(); return useJumpStore().jumpStatusOf(id); },
    jumpGridAction(action, gotoValue) { this.ensureQuizHost(); return useJumpStore().jumpGridAction(action, gotoValue); },
    jumpGotoNumber(raw) { this.ensureQuizHost(); return useJumpStore().jumpGotoNumber(raw); },
    jumpTo(idx) { this.ensureQuizHost(); return useJumpStore().jumpTo(idx); },
    jumpToLocalId(id) { this.ensureQuizHost(); return useJumpStore().jumpToLocalId(id); },
    jumpClick(target, gotoValue) { this.ensureQuizHost(); return useJumpStore().jumpClick(target, gotoValue); },

    // ---------- 弹窗与面板开关（与旧模板同名函数的行为一致） ----------
    anyModalOpen() {
      const cloud = useCloudStore();
      return !!this.ui.modal || !!cloud.pendingConflict;
    },
    openHelp() {
      if (!this.ui.openModal('help')) return false;
      this.focusEl('helpClose');
      return true;
    },
    closeHelp() { this.ui.closeModal('help'); },
    openStatsModal() {
      if (!this.ui.openModal('stats')) return false;
      this.focusEl('statsClose');
      return true;
    },
    closeStatsModal() { this.ui.closeModal('stats'); },
    statsAction(action) { if (action === 'close') this.closeStatsModal(); },
    openResetModal() {
      if (!this.ui.openModal('reset')) return false;
      this.resetHard = false;
      this.resetBackup = true;
      this.focusEl('resetCancel');
      return true;
    },
    closeResetModal() { this.ui.closeModal('reset'); },
    resetAction(action) {
      if (action === 'open') return this.openResetModal();
      if (action === 'cancel' || action === 'close') { this.closeResetModal(); return false; }
      if (action !== 'confirm') return false;
      return this.finalizeReset(this.resetHard, this.resetBackup);
    },
    openUiModal() {
      if (!this.ui.openModal('ui')) return false;
      this.focusEl('uiClose');
      return true;
    },
    closeUiModal() { this.ui.closeModal('ui'); },
    uiAction(action) {
      if (action === 'open') return this.openUiModal();
      if (action === 'close') { this.closeUiModal(); return; }
      if (action === 'reset') { this.resetUi(); return; }
      if (action === 'help') { this.closeUiModal(); this.openHelp(); }
    },
    // 顶栏摘要栏 / 抽屉内的「展开筛选」：窄屏时先打开设置抽屉。
    filterBarAction(action) {
      const ui = this.ui;
      const filters = this.filters;
      if (action === 'toggle') {
        if (isNarrowViewport() && !ui.panelOpen) {
          filters.setFilterOpen(true);
          this.openPanel();
          return;
        }
        filters.setFilterOpen(!filters.filterOpen);
        return;
      }
      if (action === 'close') {
        filters.setFilterOpen(false);
        if (isNarrowViewport() && ui.panelOpen) this.closePanel();
      }
    },
    // ---- 移动端设置抽屉（body.panel-open 锁滚动，与旧模板 lockBodyScroll 同语义） ----
    openPanel() {
      if (!isNarrowViewport()) return false;
      if (this.anyModalOpen()) return false;
      if (!this.ui.openPanel()) return false;
      if (typeof document !== 'undefined' && document.body) document.body.classList.add('panel-open');
      this.focusEl('panelClose');
      return true;
    },
    closePanel() {
      const was = this.ui.panelOpen;
      this.ui.closePanel();
      if (typeof document !== 'undefined' && document.body) document.body.classList.remove('panel-open');
      if (was && isNarrowViewport()) this.focusEl('panelToggle');
      return was;
    },
    panelAction(action) {
      if (action === 'toggle') { if (this.ui.panelOpen) this.closePanel(); else this.openPanel(); }
      else if (action === 'open') this.openPanel();
      else if (action === 'close') this.closePanel();
    },
    // ---- 桌面端设置浮层 / 云同步浮层 ----
    openPcSettings() {
      if (isNarrowViewport()) return false;
      this.ui.closePcCloud();
      this.ui.openPcSettings();
      return true;
    },
    closePcSettings() { this.ui.closePcSettings(); },
    togglePcSettings() {
      if (this.ui.pcSettingsOpen) this.closePcSettings(); else this.openPcSettings();
    },
    openPcCloud() {
      if (isNarrowViewport()) return false;
      if (!this.pcCloudEntryVisible) return false;
      this.ui.closePcSettings();
      this.ui.openPcCloud();
      this.positionPcCloud();
      return true;
    },
    closePcCloud() { this.ui.closePcCloud(); },
    closePcLayers() { this.ui.closePcSettings(); this.ui.closePcCloud(); },
    // 把桌面云浮层锚定到齿轮按钮正下方（坐标由 JS 给，避免相对整个顶栏定位偏离）。
    positionPcCloud() {
      if (typeof document === 'undefined') return;
      const fold = document.getElementById('cloudFold');
      const btn = document.getElementById('pcSettingsBtn');
      if (!fold) return;
      if (!btn || typeof btn.getBoundingClientRect !== 'function' || typeof window.innerWidth !== 'number') {
        fold.style.top = '58px';
        fold.style.right = '14px';
        return;
      }
      const rect = btn.getBoundingClientRect();
      fold.style.top = Math.round(rect.bottom + 6) + 'px';
      fold.style.right = Math.max(10, Math.round(window.innerWidth - rect.right)) + 'px';
    },
    // 弹窗/抽屉打开后的焦点落点（对应旧模板各处的 .focus()）。
    focusEl(id) {
      if (typeof document === 'undefined' || !id) return;
      nextTick(() => {
        const el = document.getElementById(id);
        if (el && typeof el.focus === 'function') el.focus();
      });
    },
    // 错题工具栏：导出 txt / 清空错题记录。
    wrongAction(action) {
      if (action === 'clear') this.clearWrong();
      else if (action === 'export') this.exportBook();
    },
    // 顶栏「记录备份」：宽屏且已登录时先走云端同步（与旧模板 openRecordAction 一致）。
    openRecordAction() {
      const cloud = useCloudStore();
      if (!isNarrowViewport() && cloud.me && cloud.handleRecordAction()) return;
      this.openRecordModal();
    },
    // 「立即备份」：未登录只提示，不静默失败。
    syncNowAction() {
      const cloud = useCloudStore();
      if (!cloud.me) {
        this.ui.showToast('请先在「云同步（可选）」登录账号，再使用云端立即备份', 'warn');
        return false;
      }
      cloud.syncNow('record');
      return true;
    },
    // 路由预设：/#/practice 等只映射模式与集合，科目仍由 ?subject=<key> 决定。
    applyRoutePreset(preset) {
      if (!preset) return false;
      const nextMode = preset.mode;
      const apply = () => {
        if (preset.collection) this.st.collection = preset.collection;
        this.resetView();
        this.save();
      };
      if (nextMode && nextMode !== this.st.mode) return this.requestModeSwitch(nextMode, apply);
      apply();
      this.syncView();
      return true;
    },

    // ---------- 题卡事件委托入口 ----------
    // #box 内点击：模考走 data-e / data-e-k，刷题走 .opt 与 data-a。
    boxClick(target) {
      if (!target) return;
      if (this.st.mode === 'exam') { this.examClick(target); return; }
      const opt = target.closest ? target.closest('.opt') : null;
      if (opt) {
        if (this.st.mode !== 'mem') this.chooseKey(opt.dataset.k);
        return;
      }
      const b = target.closest ? target.closest('[data-a]') : null;
      if (!b) return;
      const a = b.dataset.a;
      if (a === 'retry') { this.retryBank(); return; }
      if (a === 'retry-more') { this.retryMore(); return; }
      if (a === 'jump') { this.openJumpModal(); return; }
      if (a === 'done-wrong') { this.setCollection('wrong'); return; }
      if (a === 'done-all') { this.setCollection('all'); return; }
      if (a === 'done-again') { this.restartRound(); this.syncView(); return; }
      if (a === 'prev') { this.prev(); return; }
      if (a === 'next') { this.next(); return; }
      const q = this.currentQuestion;
      if (!q) return;
      if (a === 'reveal') this.toggleReveal(q);
      else if (a === 'check-blank') this.judgeBlank(q, this.st.notes[q.id] || '');
      else if (a === 'submit') { if (q.type === 'multi') this.judge(this.st.picks[q.id] || []); }
      else if (a === 'self-ok') this.markByKey(true);
      else if (a === 'self-no') this.markByKey(false);
      else if (a === 'master') this.markMastered(q);
      else if (a === 'star') this.markStar(q);
    },
    // 草稿输入：只落盘不重绘（与旧模板 input 事件同语义）。
    boxInput(target) {
      if (!target || target.tagName !== 'TEXTAREA') return;
      if (!target.dataset || !target.dataset.note) return;
      useProgressStore().syncNoteInput(target);
    },
    syncNoteInput(target) { return useProgressStore().syncNoteInput(target); },
    saveNoteDraft(id, value) { return useProgressStore().saveNoteDraft(id, value); },
    // 填空题换题自动聚焦：桌面实体键盘、非背题/模考、未判定、焦点不在别的输入框。
    noteInputFor(q) {
      if (typeof document === 'undefined' || !q) return null;
      const box = document.getElementById('box');
      const el = box && typeof box.querySelector === 'function' ? box.querySelector('textarea[data-note]') : null;
      if (!el || !el.dataset || String(el.dataset.note) !== String(q.id)) return null;
      return el;
    },
    focusNoteInput(q) {
      if (!q || q.type !== 'blank' || !hasPhysicalKeyboard()) return false;
      const m = this.st.mode;
      if (m === 'mem' || m === 'exam') return false;
      if (this.isJudgeLocked(q)) return false;
      const ae = typeof document !== 'undefined' ? document.activeElement : null;
      if (ae && ae.tagName === 'INPUT') return false;
      const el = this.noteInputFor(q);
      if (!el || typeof el.focus !== 'function') return false;
      el.focus();
      return true;
    },
    // 换题后按 focusTick 触发聚焦（同一题重绘不抢光标）。
    applyAutoFocus() {
      const q = this.currentQuestion;
      if (q && this.focusId === q.id) return this.focusNoteInput(q);
      return false;
    },

    // ---------- 记录备份与本地快照（实现已下沉到 backup.js，这里保留同名门面） ----------
    buildRecordText() { return useBackupStore().buildRecordText(); },
    parseRecordText(text) { return useBackupStore().parseRecordText(text); },
    // RecordDialog 的双向绑定改走此 setter（不再允许对 quiz.recordText 直接赋值——它现在是只读 getter）。
    setRecordText(v) { return useBackupStore().setRecordText(v); },
    setRecordMsg(text, cls) { return useBackupStore().setRecordMsg(text, cls); },
    refreshRecordSnaps() { return useBackupStore().refreshRecordSnaps(); },
    // 下面三个动作可能经 quizHost 回灌核心（applyImportedState），转发前先确保宿主已绑定。
    openRecordModal() { this.ensureQuizHost(); return useBackupStore().openRecordModal(); },
    recordAction(action, text) { this.ensureQuizHost(); return useBackupStore().recordAction(action, text); },
    restoreSnapshot(slot) { this.ensureQuizHost(); return useBackupStore().restoreSnapshot(slot); },
    // applyImportedState 属核心状态重放（清 bank/exam/视图 + 落盘 + 重绘），保留在 quiz，供 backup 经宿主回调。
    applyImportedState(nextState) {
      const progress = useProgressStore();
      const filters = useFiltersStore();
      progress.setSt(QuizCore.normalizeState(nextState));
      this.sanitizeActiveTags();
      filters.kw = this.st.kw || '';
      filters.pointSearch = '';
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      filters.summaryTotal = 0;
      filters.verdict = null;
      filters.restoreLastIdPending = true;
      preparedQuestionKey = '';
      useExamStore().resetExamState();
      this.bank.needReload = true;
      this.save();
      this.syncView();
    },

    // ---------- 自动云同步（实现已下沉到 cloud.js，这里保留同名薄门面，调用方与测试零改动） ----------
    stopAutoSyncTimer() { return useCloudStore().stopAutoSyncTimer(); },
    applyAutoSync() { return useCloudStore().applyAutoSync(); },
    async triggerAutoSyncNow() { return useCloudStore().triggerAutoSyncNow(); },

    // ---------- 渲染辅助（模板可直接调用的纯函数） ----------
    answerModeLabel(mode) { return answerModeName(mode); },
    renderRich(t) { return renderRichText(t); },
    renderInline(t) { return renderInlineText(t); },
    displayOptionsOf(q) { return displayOptions(q, this.activeKey); },
    answerText(q) {
      if (q.type === 'judge') return ({ A: '正确 √', B: '错误 ×' }[q.answerLetters]) || renderInlineText(q.answer || (q.answerSource === '原页无答案' ? '（原页未提供答案）' : '（未标注，以课本为准）'));
      if (q.answerLetters) {
        const disp = canonicalToDisplay(q, q.answerLetters, this.activeKey) || q.answerLetters;
        return disp + '　' + displayOptions(q, this.activeKey).filter(o => q.answerLetters.includes(o.canon)).map(o => renderInlineText(o.text)).join(' / ');
      }
      return renderInlineText(q.answer || (q.answerSource === '原页无答案' ? '（原页未提供答案）' : '（未标注，以课本为准）'));
    },
    answerNote(q) { return answerNoteText(q); },
    badgeText(q) { return questionBadgeText(q); },
    questionTag(q) { return questionTagHtml(q, this.effectiveTags); },
    questionLabel(q) { return questionTypeLabel(q); },
    inAnswer(q, canon) { return inAns(q, canon); },
    rateTextOf(s) { return rateText(s); },
    wrongOf(q) { return wrongStat(q, this.st); },
    judgeModeLocked(sig) { return this.judgedLock.sig === sig; },

    // ---------- 自动化测试辅助（对应旧模板 window.__api 的探针） ----------
    autoSyncTick() { return useCloudStore().autoSyncTick(); },
    autoSyncStateInfo() { return useCloudStore().autoSyncStateInfo(); },
    bankState() {
      const b = this.bank;
      return {
        items: b.items.slice(), total: b.total, nextOffset: b.nextOffset, hasMore: b.hasMore,
        baseOffset: b.baseOffset, bankVersion: b.bankVersion,
        typeCounts: b.typeCounts ? Object.assign({}, b.typeCounts) : null,
        loadedOnce: b.loadedOnce, loading: b.loading, loadingMore: b.loadingMore,
        error: b.error, moreError: b.moreError, query: b.queryDesc, params: b.queryParams, querySig: b.querySig,
      };
    },
    pendingPromises() {
      const list = [];
      if (bankFirstPromise) list.push(bankFirstPromise);
      if (bankMorePromise) list.push(bankMorePromise);
      if (bankWindowPromise) list.push(bankWindowPromise);
      // 模考在途 Promise 已迁到 exam store，聚合其 pendingList（examPromise）。
      useExamStore().pendingList().forEach(p => list.push(p));
      // 题号索引在途 Promise 已迁到 jump store，聚合其 pendingList（jumpPromise）。
      useJumpStore().pendingList().forEach(p => list.push(p));
      tagPending.forEach(p => list.push(p));
      return list;
    },
    // 等异步题库/组卷/标签请求与自动跳题定时器收尾（假 DOM 回归用）。
    async whenIdle() {
      for (let i = 0; i < 100; i++) {
        const pending = this.pendingPromises();
        if (pending.length) await Promise.all(pending.map(p => Promise.resolve(p).catch(() => {})));
        if (!this.bank.loading && !this.bank.loadingMore && !this.examMeta.loading && this.tagBusy === 0) {
          await new Promise(r => setTimeout(r, 0));
          if (!this.bank.loading && !this.bank.loadingMore && !this.examMeta.loading && this.tagBusy === 0) break;
        } else {
          await new Promise(r => setTimeout(r, 0));
        }
      }
    },
    setKeywordRaw(value) { this.filters.kw = String(value == null ? '' : value); },
    setState(next) {
      const progress = useProgressStore();
      progress.setSt(QuizCore.normalizeState(next));
      this.filters.kw = this.st.kw || '';
      this.filters.clearTransient();
      this.filters.summaryTotal = 0;
      this.filters.restoreLastIdPending = true;
      this.bank.needReload = true;
      this.cancelExamLoad();
      this.resetExamState();
      this.applyUiDom();
      this.syncView();
    },
  },
});

export function resetQuizModuleForTest() {
  sessionSalt = Math.random().toString(36).slice(2);
  bankController = null; bankFirstPromise = null; bankMorePromise = null; bankWindowPromise = null;
  // 模考的 AbortController / 在途 Promise / 题号缓存 / 组卷盐已迁到 exam.js，统一由 resetExamForTest() 清理。
  resetExamForTest();
  tagReqSeq = 0; tagAborts.clear(); tagPending.clear();
  // 题号跳转的在途请求 / 去重键已迁到 jump.js，统一由 resetJumpForTest() 清理。
  resetJumpForTest();
  preparedQuestionKey = '';
  endHint = { sig: '', at: 0 };
  // 自动同步定时器已下沉到 cloud.js，但部分单测只调本函数、不调 resetCloudForTest()，这里兜底清一次。
  stopAutoSyncTimerForTest();
  // 复位宿主桥，避免跨用例拿到上一个 store 实例的能力闭包。
  resetQuizHost();
}
