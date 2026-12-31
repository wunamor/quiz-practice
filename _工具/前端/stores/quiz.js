// 刷题主流程与各子 store 门面：判题与导航、视图渲染、模式切换与重置、备份与恢复。
import { defineStore } from 'pinia';
import {
  COLL_NAME, MODE_NAME, SORT_NAME, TYPE_DEFS,
} from '../utils/constants.js';
import {
  answerMatches, answerModeName, answerNoteText,
  displayOptions, displayToCanonical, friendlyBankError, inAns,
  isOptionShuffleOn, isShort, questionBadgeText, questionTypeLabel,
  rateText, refreshOptionOrder, reshuffleQuestionOptions, setOptionShuffle, sortTypeGroups, wrongStat,
} from '../utils/quiz.js';
import { formatWrongBookText, downloadRecordText, downloadWrongBook } from '../utils/backup.js';
import {
  isNarrowViewport, readSubjectFromUrl, writeSubjectUrl, globalConfirm, readLastSubjectKey, writeLastSubjectKey,
} from '../utils/runtime.js';
import {
  buildEnglishSpeechTexts, isEnglishSpeechSubject, playSpeak, stopSpeech,
} from '../utils/speech.js';
import { QuizCore } from '../utils/storage/core.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore, setAfterSaveHook } from './progress.js';
import { useSettingsStore, setSettingsHooks, resetSettingsForTest } from './settings.js';
import { useFiltersStore } from './filters.js';
import { useUiStore } from './ui.js';
import { useCloudStore, setCloudHooks, stopAutoSyncTimerForTest } from './cloud.js';
import { setQuizHost, getQuizHost, resetQuizHost } from './quizHost.js';
import { useBackupStore } from './backup.js';
import { useExamStore, resetExamForTest } from './exam.js';
import { useJumpStore, resetJumpForTest } from './jump.js';
import { useTagsStore, resetTagsForTest } from './tags.js';
import { useBankStore, resetBankForTest } from './bank.js';
import { useViewStore } from './view.js';

// 非响应式资源：定时器与题面缓存。
let endHint = { sig: '', at: 0 };
// 当前已经“进入”过的题（科目 + 题号）。用来区分“同一题重绘”和“翻走再回来/刷新重进”。
let preparedQuestionKey = '';
// 模式切换确认弹窗里待执行的闭包（与旧模板 pendingModeRun 同语义，不进响应式状态）。
let pendingModeRun = null;
// 判对后自动跳下一题的固定延迟：普通题与错题重练答对统一 650ms。
const AUTO_NEXT_DELAY_MS = 650;
// 英语填空答对自动朗读单词后的等待参数：播完留 200ms 缓冲，上限 2800ms 兜底防卡死。
const AUTO_NEXT_SPEECH_PAD_MS = 200;
const AUTO_NEXT_SPEECH_TIMEOUT_MS = 2800;
// 判对后自动跳下一题的定时器：切科/重置/重判前统一清理，避免旧回调跳到新题。
let autoNextTimer = null;

// 仅在英语科目刷题模式下按用户开关自动朗读；单词答对走 wordOnly + onWordDone，停留题面时可顺序读完词再读句。
function autoSpeakEnglish(quiz, q, opts) {
  if (!quiz || !q || quiz.st.mode !== 'quiz' || !isEnglishSpeechSubject(quiz.activeKey)) return false;
  const progress = useProgressStore();
  const wordOn = progress.autoSpeakWord;
  const sentOn = progress.autoSpeakSentence;
  if (!wordOn && !sentOn) return false;
  const { answerSpeech, stemSpeech } = buildEnglishSpeechTexts(q, quiz.activeKey, true);
  const allowSentence = !(opts && opts.wordOnly);
  if (q.type === 'blank') {
    if (wordOn && answerSpeech) {
      const onDone = opts && opts.onWordDone;
      const shouldChainSentence = allowSentence && sentOn && !!stemSpeech;
      playSpeak('ans:' + q.id, answerSpeech, {
        onDone: reason => {
          if (typeof onDone === 'function') onDone(reason);
          if (shouldChainSentence && reason === 'ended') {
            if (quiz.currentQuestion && quiz.currentQuestion.id === q.id && quiz.st.mode === 'quiz') {
              playSpeak('stem:' + q.id, stemSpeech);
            }
          }
        },
      });
      return true;
    }
    if (allowSentence && sentOn && stemSpeech) {
      playSpeak('stem:' + q.id, stemSpeech);
      return false;
    }
    return false;
  }
  if (allowSentence && sentOn && answerSpeech) {
    playSpeak('ans:' + q.id, answerSpeech);
    return false;
  }
  return false;
}
// 会话内错题间隔重刷队列（仅内存，刷新/切科/切集合/改筛选/重置即清空）：
// - 常规题答错：进入重练队列（level = 0，间隔 B，目标达标答对次数 M 默认 2、范围 1–5）；
// - 重练答对：level + 1；若达标（level >= M）正式毕业/移出，否则按 B × n^level（上限 200）重新排入；
// - 重练答错：level 退回 1 阶（Math.max(0, level - 1)），间隔按 B × n^level 缩短 n 倍；
// - 防死循环：单题单会话在重练中累计答错达 M + 3 次后本轮止损，留待下一轮继续练；
// - 防扎堆：离开重练回到常规题后，至少隔 1 道正常题再弹下一道（末尾排空除外）；
// - 生效范围由 opts.requeueCollections 多选控制（默认仅剩余错题，空数组=关闭），背题与模考绝不触发。
const REQUEUE_COLLECTION_KEYS = ['wrongRemain', 'remain', 'all', 'wrong', 'hot'];
const MAX_REQUEUE_GAP = 200;
let requeueQueue = [];
let requeueStats = new Map();
let requeueStep = 0;
let requeueEndPending = false;
// 进入当前重练/巩固前所在的常规题下标（-1 为未设置；0 为合法首题下标）。
let requeueOriginIdx = -1;

function calcRequeueGap(base, mult, level) {
  return Math.max(1, Math.min(MAX_REQUEUE_GAP, Math.round(base * Math.pow(mult, Math.max(0, level)))));
}

function requeueParams() {
  const progress = useProgressStore();
  const base = progress.requeueBase;
  const mult = progress.requeueMultiplier;
  const target = progress.requeueMaxRetries;
  return { collections: progress.requeueCollections, base, mult, target };
}

function resetRequeueState(quiz) {
  requeueQueue = [];
  requeueStats.clear();
  requeueStep = 0;
  requeueEndPending = false;
  requeueOriginIdx = -1;
  if (quiz) quiz.activeRequeue = null;
}

function isRequeueEnabled(quiz) {
  if (!quiz || quiz.st.mode !== 'quiz') return false;
  const { collections } = requeueParams();
  return Array.isArray(collections) && collections.includes(quiz.st.collection);
}

function scheduleRequeue(q, level, target, gap, wrongHits) {
  const id = Number(q.id);
  requeueStats.set(id, { level, wrongHits });
  requeueQueue = requeueQueue.filter(it => it.id !== id);
  requeueQueue.push({ q, id, level, target, gap, wrongHits, dueStep: requeueStep + gap });
}

function clearRequeueFor(id) {
  const num = Number(id);
  if (!num) return;
  requeueQueue = requeueQueue.filter(it => it.id !== num);
  requeueStats.delete(num);
}

function pickEarliestDue(list, excludeId, maxStep) {
  let bestIdx = -1;
  let bestStep = Infinity;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (it.id === excludeId) continue;
    if (maxStep !== null && it.dueStep > maxStep) continue;
    if (it.dueStep < bestStep) {
      bestStep = it.dueStep;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function popDueRequeue(excludeId, forceAtEnd) {
  const rqIdx = pickEarliestDue(requeueQueue, excludeId, requeueStep);
  if (rqIdx >= 0) {
    const [item] = requeueQueue.splice(rqIdx, 1);
    return item;
  }
  if (forceAtEnd) {
    const endRqIdx = pickEarliestDue(requeueQueue, excludeId, null);
    if (endRqIdx >= 0) {
      const [item] = requeueQueue.splice(endRqIdx, 1);
      return item;
    }
  }
  return null;
}

function requeueAtHead(rq) {
  if (!rq || !rq.q) return;
  requeueQueue = [rq, ...requeueQueue.filter(it => it.id !== rq.id)];
}

// 跳过未作答的重练/巩固题后放回队尾，且至少排在当前步之后（不抢占其他已到期重练题；无其他到期题时隔 1 道正常题重出）。
function requeueAfterSkip(rq) {
  if (!rq || !rq.q) return;
  const dueStep = Math.max(rq.dueStep || 0, requeueStep + 1);
  requeueQueue = [...requeueQueue.filter(it => it.id !== rq.id), Object.assign({}, rq, { dueStep })];
}

// 离开未作答的重练/巩固题时是否需要放回队列：
// 排除已判定锁定（已答/已判）以及已被标掌握/止损/清除（requeueStats 中已不存在）的条目。
function shouldRestoreSkippedRequeue(quiz, rq) {
  return !!(rq && rq.q && !quiz.isJudgeLocked(rq.q) && requeueStats.has(rq.id));
}

function activateRequeue(quiz, due, originIdx) {
  if (!quiz || !due) return;
  if (typeof originIdx === 'number' && originIdx >= 0) requeueOriginIdx = originIdx;
  // 在重练/巩固真正切到当前题面时再洗牌：既不让上一张已判题面跳动，也避免答案还停留在原选项字母。
  if (due.q) reshuffleQuestionOptions(due.q, quiz.activeKey);
  quiz.activeRequeue = due;
}

// 统一处理「常规题 / 阶梯重练」的作答入账与队列流转：
// - 常规题答错：以 level=0、间隔 B 入队；
// - 重练答对：level+1，达标 M 毕业移出，否则按 B×n^level 重新入队（deferMaster=true）；
// - 重练答错：level 退回 1 阶、间隔缩短 n 倍，累计错误达 M+3 次则本轮止损不再重弹。
function applyAttemptWithRequeue(quiz, q, ok, pickStr) {
  const rq = quiz.activeRequeue;
  const enabled = isRequeueEnabled(quiz);
  const { base, mult, target } = requeueParams();
  const inWrongRemain = quiz.st.collection === 'wrongRemain';
  const info = {
    deferMaster: false,
    requeueGraduated: false,
    requeueStepBack: false,
    requeueStopped: false,
    requeueLevel: 0,
    requeueTarget: target,
    requeueGap: 0,
    inWrongRemain,
  };
  if (!rq) {
    quiz.recordAttempt(q, ok, pickStr);
    if (ok) {
      clearRequeueFor(q.id);
    } else if (enabled) {
      const gap = calcRequeueGap(base, mult, 0);
      scheduleRequeue(q, 0, target, gap, 0);
      info.requeueLevel = 0;
      info.requeueGap = gap;
    }
    return info;
  }
  const curTarget = rq.target || target;
  info.requeueTarget = curTarget;
  if (ok) {
    const nextLevel = rq.level + 1;
    if (!enabled || nextLevel >= curTarget) {
      quiz.recordAttempt(q, true, pickStr);
      clearRequeueFor(q.id);
      info.requeueGraduated = true;
      info.requeueLevel = nextLevel;
    } else {
      quiz.recordAttempt(q, true, pickStr, { deferMaster: true });
      const gap = calcRequeueGap(base, mult, nextLevel);
      scheduleRequeue(q, nextLevel, curTarget, gap, rq.wrongHits || 0);
      info.deferMaster = true;
      info.requeueLevel = nextLevel;
      info.requeueGap = gap;
    }
    return info;
  }
  quiz.recordAttempt(q, false, pickStr);
  const nextLevel = Math.max(0, rq.level - 1);
  const nextWrongHits = (rq.wrongHits || 0) + 1;
  info.requeueStepBack = rq.level > 0;
  info.requeueLevel = nextLevel;
  if (!enabled || nextWrongHits >= curTarget + 3) {
    clearRequeueFor(q.id);
    info.requeueStopped = true;
  } else {
    const gap = calcRequeueGap(base, mult, nextLevel);
    scheduleRequeue(q, nextLevel, curTarget, gap, nextWrongHits);
    info.requeueGap = gap;
  }
  return info;
}

function clearAutoNextTimer() {
  if (autoNextTimer !== null) clearTimeout(autoNextTimer);
  autoNextTimer = null;
}

// 取一道题「当前展示态」的答案文本：选择题用已选字母，填空/简答用输入框草稿。
function currentAnswerText(q, st) {
  if (!q || !st) return '';
  if (isShort(q)) return String((st.notes || {})[q.id] || '');
  return ((st.picks || {})[q.id] || []).join('');
}

// 动态集合（剩余题/错题/剩余错题）在当前会话保留题目：做对、自评、标星或标记掌握后
// 仍留在列表中可回看/撤销，刷新、切集合或重置后再按集合规则过滤。
const SESSION_KEPT_COLLECTIONS = ['remain', 'wrong', 'wrongRemain'];
function keepInSession(quiz, q) {
  if (!q || !SESSION_KEPT_COLLECTIONS.includes(quiz.st.collection)) return;
  quiz.filters.sessionKeptAdd(quiz.activeKey, q.id);
}

export const useQuizStore = defineStore('quiz', {
  state: () => ({
    judgedLock: { sig: '', id: 0 },
    resetHard: false,
    resetBackup: true,
    // 重新刷题范围：all=全部题目；wrong=仅当前错题集，默认值在打开弹窗时按当前集合决定。
    resetScope: 'all',
    // 完成卡「再刷一轮」入口：确认后额外联动切到 remain / wrongRemain 从第 1 题重刷。
    resetFromDone: false,
    // 当前正在展示的错题重练条目（仅内存会话态，{ q, id, times } | null）。
    activeRequeue: null,
    pendingMode: '',
    modeTipNo: false,
    initialized: false,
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
    // 题库窗口与集合口径已下沉到 bank store，这里只读转发保持 quiz.xxx 的读取契约不变。
    bank() { return useBankStore().bank; },
    poolList() { return useBankStore().poolList; },
    isDynamicCollection() { return useBankStore().isDynamicCollection; },
    summaryTotal() { return useBankStore().summaryTotal; },
    // 标签目录与筛选已下沉到 tags store，这里只读转发保持 quiz.xxx 的读取契约不变。
    tagCatalogs() { return useTagsStore().tagCatalogs; },
    tagBusy() { return useTagsStore().tagBusy; },
    effectiveTags() { return useTagsStore().effectiveTags; },
    // 界面配置已下沉到 ui store，这里只读转发保持 quiz.effectiveUi 的读取契约不变。
    effectiveUi() { return this.ui.effectiveUi; },
    // 视图渲染产物与填空聚焦态已下沉到 view store，这里只读转发保持组件/测试的读取契约不变。
    boxView() { return useViewStore().boxView; },
    statText() { return useViewStore().statText; },
    contextView() { return useViewStore().context; },
    progWidth() { return useViewStore().progWidth; },
    focusTick() { return useViewStore().focusTick; },
    focusId() { return useViewStore().focusId; },
    answerMode() { return useProgressStore().answerMode; },
    judgeSig(s) {
      const key = s.activeKey || '';
      const m = s.st.mode;
      if (m === 'exam') {
        const list = this.examList;
        const q = s.st.exam ? list[s.st.exam.no] : null;
        return `exam:${key}:${s.st.exam ? s.st.exam.no : -1}:${q ? q.id : 0}`;
      }
      const q = this.currentQuestion;
      const rq = s.activeRequeue
        ? `rq${s.activeRequeue.level}:${s.activeRequeue.wrongHits || 0}:${s.activeRequeue.target}`
        : 'n';
      return `quiz:${key}:${s.st.idx}:${rq}:${q ? q.id : 0}`;
    },
    currentQuestion() {
      if (this.activeRequeue && this.activeRequeue.q) return this.activeRequeue.q;
      return this.poolList[this.st.idx] || null;
    },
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
      const b = this.bank;
      if (!b.loadedOnce || b.loading || b.error) return false;
      // 最后一题继续下一题后显式进入的结束页：池内仍保留会话回看的题，但按本轮已刷完展示。
      if (this.filters.roundEnded) return true;
      if ((this.filters.kw || '').trim() || this.poolList.length) return false;
      return true;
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
        ? sortTypeGroups(st.types).map(v => (TYPE_DEFS.find(x => x[0] === v) || [v, v])[1]).join('/') : '全部题型';
      parts.push(typesCn);
      parts.push('共' + s.summaryTotal + '题');
      return parts.join(' · ');
    },
    // 章节统计 / 总览 / 知识点胶囊 / 统计 HTML 已下沉到 tags store，这里只读转发。
    chapterStats() { this.ensureQuizHost(); return useTagsStore().chapterStats; },
    statsOverview() { this.ensureQuizHost(); return useTagsStore().statsOverview; },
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
    wrongToolsVisible() { return this.isWrongCollection; },
    modeSwitchText(s) {
      const from = MODE_NAME[s.st.mode] || s.st.mode;
      const to = MODE_NAME[s.pendingMode] || s.pendingMode;
      return `从「${from}」切到「${to}」会清空当前题号、进度条、当前选择和已显示答案；错题记录和历史答题统计会保留。`;
    },
    examRows() { return useExamStore().examRows; },
    examJumpEntries() { return useExamStore().examJumpEntries; },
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
    // 自动同步运行态已下沉到 cloud，这里转发保持 `quiz.autoSync.on/.owner` 的读取契约不变。
    autoSync() { return useCloudStore().autoSync; },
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
        // 界面编排（ui.js）读取云同步入口可见性与弹窗互斥状态；云 store 留在 quiz 侧，避免 ui ↔ cloud 循环。
        isPcCloudEntryVisible: () => this.pcCloudEntryVisible,
        anyModalOpen: () => this.anyModalOpen(),
        // 视图渲染（view.js）依赖的核心状态机与计算口径。
        prepareQuestionForRedo: (q) => this.prepareQuestionForRedo(q),
        isJudgeLocked: (q) => this.isJudgeLocked(q),
        getOrderPos: () => this.orderPos,
        getPosNum: () => this.posNum,
        getTotalCount: () => this.totalCount,
        isRoundFinished: () => this.roundFinished,
        getCurrentQuestion: () => this.currentQuestion,
        getRequeueProgress: () => (this.activeRequeue
          ? { level: this.activeRequeue.level, target: this.activeRequeue.target }
          : null),
        isRequeueActive: () => !!this.activeRequeue,
      });
    },
    // 切科 / 云同步覆盖 / 备份导入 / setState 共用的会话瞬态复位：
    // 同步关键词、清判题反馈与待恢复标记并标记题库重载；pointSearch / summaryTotal / preparedQuestionKey 按调用方语义保留。
    resetTransientForReload(opts) {
      opts = opts || {};
      clearAutoNextTimer();
      resetRequeueState(this);
      const filters = useFiltersStore();
      filters.kw = this.st.kw || '';
      if (!opts.keepPointSearch) filters.pointSearch = '';
      if (opts.clearTransient !== false) filters.clearTransient();
      filters.roundEnded = false;
      if (!opts.keepSummaryTotal) filters.summaryTotal = 0;
      filters.restoreLastIdPending = true;
      if (!opts.keepPrepared) preparedQuestionKey = '';
      useBankStore().markNeedReload();
    },
    // ---------- 初始化与科目 ----------
    async bootstrap() {
      this.ensureQuizHost();
      const catalog = useCatalogStore();
      const cloud = useCloudStore();
      catalog.init();
      const settings = useSettingsStore();
      settings.init(catalog.subjects);
      setSettingsHooks({
        isCloudReady: () => cloud.available && !!cloud.me,
        applyToAll: () => {
          const progress = useProgressStore();
          settings.applyToState(progress.st);
          catalog.subjects.forEach(s => {
            const rt = catalog.runtimeOf(s.key);
            if (rt && rt.st) settings.applyToState(rt.st);
          });
        },
        persistLocalCurrent: () => {
          const progress = useProgressStore();
          progress.saveLocalOnly();
          if (catalog.activeRuntime) catalog.activeRuntime.st = progress.st;
        },
        onRemoteApplied: ({ shuffleChanged, syncChanged }) => {
          const progress = useProgressStore();
          settings.applyToState(progress.st);
          catalog.subjects.forEach(s => {
            const rt = catalog.runtimeOf(s.key);
            if (rt && rt.st) settings.applyToState(rt.st);
          });
          setOptionShuffle(progress.shuffleOptions);
          this.applyUiDom();
          if (syncChanged) this.applyAutoSync({ resetSchedule: true });
          if (shuffleChanged) this.syncView();
        },
      });
      setAfterSaveHook(() => {
        try { cloud.markDirty(); cloud.refreshSyncInfo(); } catch (e) { /* 忽略 */ }
      });
      setCloudHooks({
        onAuthChange: () => { this.applyAutoSync(); cloud.refreshSyncInfo(); },
        onSyncDone: () => { cloud.refreshSyncInfo(); },
        onApplied: (rt, info) => {
          // 云端覆盖/自动合并会直接改 progress.st，这里把远端 opts.shuffleOptions 同步给选项模块。
          const shuffleChanged = this.syncOptionShufflePref();
          if (info && info.source === 'auto-merge') {
            // 自动同步按题合并：applyCloudStateFor 已回写并清理标签，这里只同步界面显隐，
            // 不重置题号/题库窗口/模考状态，避免移动端自动备份时闪回加载态或第 1 题。
            this.applyUiDom();
            // 仅当选项乱序开关真的变化时才重绘题卡与历史回显；否则保持原 boxView 不重绘。
            if (shuffleChanged) this.syncView();
            return;
          }
          this.sanitizeActiveTags();
          this.resetTransientForReload({ keepPointSearch: true, keepSummaryTotal: true, clearTransient: true });
          this.resetExamState();
          this.applyUiDom();
          this.syncView();
        },
        sanitize: (rt) => { this.sanitizeSubjectTagState(rt); },
      });
      let key = readSubjectFromUrl();
      if (!catalog.findSubject(key)) {
        const lastKey = readLastSubjectKey();
        if (catalog.findSubject(lastKey)) key = lastKey;
      }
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
        writeLastSubjectKey(key);
        if (!opts.history) writeSubjectUrl(key, false);
        return true;
      }
      this.cancelTagLoad();
      this.cancelBankLoad();
      this.cancelExamLoad();
      catalog.setActiveKey(key);
      const rt = catalog.ensureRuntime(subject);
      progress.loadFor(rt);
      this.sanitizeSubjectTagState(rt);
      this.resetTransientForReload({ clearTransient: true });
      filters.anchorRestore = 0;
      filters.setFilterOpen(filters.loadFilterOpen(key), { key, persist: false });
      useBankStore().resetBankForSwitch();
      // 换科目：模考数据与元状态整体归零（round 重新计数），走 exam store。
      useExamStore().resetExamForSwitch();
      // 换科目复位题号跳转缓存（jump state + 在途索引请求），走 jump store。
      useJumpStore().invalidateJumpIndex();
      this.judgeReset();
      this.stopAutoSyncTimer();
      writeSubjectUrl(key, !!opts.history);
      writeLastSubjectKey(key);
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
    // ---------- 标签目录（实现已下沉到 tags.js，这里保留同名薄门面） ----------
    // 转发前确保宿主已绑定：tags store 的加载 / 筛选动作要靠 quizHost 回调 resetView/save/syncView。
    cancelTagLoad() { this.ensureQuizHost(); return useTagsStore().cancelTagLoad(); },
    sanitizeSubjectTagState(rt) { this.ensureQuizHost(); return useTagsStore().sanitizeSubjectTagState(rt); },
    sanitizeActiveTags() { this.ensureQuizHost(); return useTagsStore().sanitizeActiveTags(); },
    startTagLoad() { this.ensureQuizHost(); return useTagsStore().startTagLoad(); },
    setPointsSelected(keys, add) { this.ensureQuizHost(); return useTagsStore().setPointsSelected(keys, add); },
    setPointSelected(key, add) { this.ensureQuizHost(); return useTagsStore().setPointSelected(key, add); },

    // ---------- 保存与记录 ----------
    save() {
      const progress = useProgressStore();
      const catalog = useCatalogStore();
      progress.save();
      if (catalog.activeRuntime) catalog.activeRuntime.st = progress.st;
    },
    saveLocalOnly() {
      const progress = useProgressStore();
      const catalog = useCatalogStore();
      progress.saveLocalOnly();
      if (catalog.activeRuntime) catalog.activeRuntime.st = progress.st;
    },
    recordAttempt(q, ok, pickStr, opts) { useProgressStore().recordAttempt(q, ok, pickStr, opts); },
    // ---------- 界面显示配置与弹窗/抽屉/桌面浮层编排（实现已下沉到 ui.js，这里保留同名薄门面） ----------
    // 转发前确保宿主已绑定：ui store 经 quizHost 读取云入口可见性/弹窗互斥状态并落盘。
    applyUiDom() { this.ensureQuizHost(); return this.ui.applyUiDom(); },
    setUiCompact(checked) { this.ensureQuizHost(); return this.ui.setUiCompact(checked); },
    setUiModule(key, checked) { this.ensureQuizHost(); return this.ui.setUiModule(key, checked); },
    resetUi() { this.ensureQuizHost(); return this.ui.resetUi(); },
    // ---- 刷题行为设置（st.opts / st.sync，跨设备按 optsAt / syncAt 新者胜） ----
    // 把当前科目存档里的选项乱序开关同步到 utils/quiz 模块（切科/导入/云合并后也要调用）。
    // 返回开关是否发生变化，供云自动合并判断是否需要重绘题卡。
    syncOptionShufflePref() {
      const progress = useProgressStore();
      const before = isOptionShuffleOn();
      const after = setOptionShuffle(progress.shuffleOptions);
      return before !== after;
    },
    setShuffleOptions(checked) {
      useSettingsStore().patchOpts({ shuffleOptions: !!checked });
      setOptionShuffle(!!checked);
      // 选项顺序变化会影响当前题卡/历史回显/快捷键映射，重绘即可。
      this.syncView();
    },
    setDropWrongOnCorrect(checked) {
      useSettingsStore().patchOpts({ dropWrongOnCorrect: !!checked });
      // 该开关只影响后续判题是否移出错题集，不改变当前题池，本地重绘即可，不重拉题库。
      this.syncView();
    },
    setAnswerMode(mode) {
      useSettingsStore().patchOpts({ answerMode: mode === 'strict' ? 'strict' : 'lenient' });
      this.syncView();
    },
    setAutoSpeakWord(checked) {
      useSettingsStore().patchOpts({ autoSpeakWord: !!checked });
      this.syncView();
    },
    setAutoSpeakSentence(checked) {
      useSettingsStore().patchOpts({ autoSpeakSentence: !!checked });
      this.syncView();
    },
    setRequeueCollections(cols) {
      const next = Array.isArray(cols)
        ? Array.from(new Set(cols.filter(c => REQUEUE_COLLECTION_KEYS.includes(c))))
        : [];
      const scope = next.length === 0 ? 'off' : next.length === REQUEUE_COLLECTION_KEYS.length ? 'all' : 'wrongRemain';
      useSettingsStore().patchOpts({ requeueCollections: next, requeueScope: scope });
      if (!isRequeueEnabled(this)) resetRequeueState(this);
      this.syncView();
    },
    toggleRequeueCollection(col, checked) {
      if (!REQUEUE_COLLECTION_KEYS.includes(col)) return;
      const cur = new Set(useProgressStore().requeueCollections);
      if (checked) cur.add(col);
      else cur.delete(col);
      this.setRequeueCollections(Array.from(cur));
    },
    setRequeueScope(scope) {
      const nextCols = scope === 'off' ? []
        : scope === 'all' ? REQUEUE_COLLECTION_KEYS.slice()
        : ['wrongRemain'];
      this.setRequeueCollections(nextCols);
    },
    setRequeueBase(val) {
      const num = Number(val);
      const next = Number.isFinite(num) ? Math.min(50, Math.max(1, Math.round(num))) : 6;
      useSettingsStore().patchOpts({ requeueBase: next });
      this.syncView();
    },
    setRequeueMultiplier(val) {
      const num = Number(val);
      const next = Number.isFinite(num) ? Math.min(5, Math.max(1, Math.round(num * 10) / 10)) : 2;
      useSettingsStore().patchOpts({ requeueMultiplier: next });
      this.syncView();
    },
    setRequeueMaxRetries(val) {
      const num = Number(val);
      const next = Number.isFinite(num) ? Math.min(5, Math.max(1, Math.round(num))) : 2;
      useSettingsStore().patchOpts({ requeueMaxRetries: next });
      this.syncView();
    },
    setAutoSync(on) {
      useSettingsStore().patchSync({ auto: !!on });
      this.applyAutoSync();
    },
    setSyncEvery(min) {
      useSettingsStore().patchSync({ everyMin: Number(min) || 5 });
      this.applyAutoSync({ resetSchedule: true });
    },

    // ---------- 题库查询、分页窗口与锚定恢复（实现已下沉到 bank.js，这里保留同名薄门面） ----------
    // 转发前确保宿主已绑定：bank store 的分页 / 锚定恢复 / 重试会经 quizHost 回调核心 save/syncView/invalidateJumpIndex。
    masteredIds() { return useBankStore().masteredIds(); },
    remainExcludeIds() { return useBankStore().remainExcludeIds(); },
    remainExcludeForQuery() { return useBankStore().remainExcludeForQuery(); },
    wrongIdsFor(collection) { return useBankStore().wrongIdsFor(collection); },
    sortWrongIds(ids) { return useBankStore().sortWrongIds(ids); },
    buildBankQuery() { return useBankStore().buildBankQuery(); },
    cancelBankLoad() { return useBankStore().cancelBankLoad(); },
    ensureBankLoaded() { this.ensureQuizHost(); return useBankStore().ensureBankLoaded(); },
    consumeRestoreLastId(desc) { return useBankStore().consumeRestoreLastId(desc); },
    startBankReload() { this.ensureQuizHost(); return useBankStore().startBankReload(); },
    applyBankPage(data, replace, query) { return useBankStore().applyBankPage(data, replace, query); },
    loadMore() { this.ensureQuizHost(); return useBankStore().loadMore(); },
    maybePrefetch() { this.ensureQuizHost(); return useBankStore().maybePrefetch(); },
    ensureWindowAt(globalIdx, totalHint) { this.ensureQuizHost(); return useBankStore().ensureWindowAt(globalIdx, totalHint); },
    retryBank() { this.ensureQuizHost(); return useBankStore().retryBank(); },
    retryMore() { this.ensureQuizHost(); return useBankStore().retryMore(); },
    fetchQuestionsByIds(ids) { return useBankStore().fetchQuestionsByIds(ids); },
    findIndexEntry(rt, params, targetId, keepItems) { this.ensureQuizHost(); return useBankStore().findIndexEntry(rt, params, targetId, keepItems); },
    focusIndexEntry(rt, hit) { this.ensureQuizHost(); return useBankStore().focusIndexEntry(rt, hit); },
    restoreRemainAfterGone(rt, lastId, params) { this.ensureQuizHost(); return useBankStore().restoreRemainAfterGone(rt, lastId, params); },
    restoreFromLastId(rt, lastId) { this.ensureQuizHost(); return useBankStore().restoreFromLastId(rt, lastId); },
    restoreLegacyIdx(rt) { this.ensureQuizHost(); return useBankStore().restoreLegacyIdx(rt); },
    restoreStoredIdx(rt, allowLastId) { this.ensureQuizHost(); return useBankStore().restoreStoredIdx(rt, allowLastId); },
    markNeedReload() { return useBankStore().markNeedReload(); },
    resetBankForSwitch() { return useBankStore().resetBankForSwitch(); },
    getPendingLoadPromise() { return useBankStore().getPendingLoadPromise(); },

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
    // ---------- 渲染管线与填空聚焦（实现已下沉到 view.js，这里保留同名薄门面） ----------
    // 转发前确保宿主已绑定：view store 经 quizHost 回调重做清理 / 判题锁 / 题号口径 / 落盘。
    viewCtx(extra) { this.ensureQuizHost(); return useViewStore().viewCtx(extra); },
    renderView() { this.ensureQuizHost(); return useViewStore().renderView(); },
    renderEmptyView(m) { this.ensureQuizHost(); return useViewStore().renderEmptyView(m); },
    setStatusView(m, tag, pos, message) { this.ensureQuizHost(); return useViewStore().setStatusView(m, tag, pos, message); },
    renderExamView() { this.ensureQuizHost(); return useViewStore().renderExamView(); },
    setExamStatus(message, actions) { this.ensureQuizHost(); return useViewStore().setExamStatus(message, actions); },
    syncView() {
      if (!this.active) return;
      const sig = this.judgeSig;
      if (sig !== this.judgedLock.sig) this.judgedLock = { sig, id: 0 };
      this.renderView();
    },
    resetView(clearPicks) {
      clearAutoNextTimer();
      resetRequeueState(this);
      const filters = useFiltersStore();
      filters.verdict = null;
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      filters.roundEnded = false;
      filters.restoreLastIdPending = false;
      this.st.idx = 0;
      this.st.exam = null;
      if (clearPicks) this.st.picks = {};
      // 清当前试卷：cancelExamLoad + 题号缓存 + 错误/空态（保留 reqId/round 递增），走 exam store。
      useExamStore().resetExamState();
      useBankStore().markNeedReload();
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
      // 先写入会话保留再入账与加锁：避免动态集合（remain/wrong/wrongRemain）下 recordAttempt
      // 让 poolList 瞬移，导致 lockJudge 用下一题的 judgeSig 加锁并在 syncView 中误解锁。
      keepInSession(this, q);
      const rqInfo = applyAttemptWithRequeue(this, q, ok, p.join(''));
      this.lockJudge(q);
      this.st.revealed[q.id] = 1;
      filters.verdict = Object.assign({
        id: q.id, ok, picked: p.join(''), ans: q.answerLetters || q.answer || '',
      }, rqInfo);
      this.save();
      this.syncView();
      if (ok) {
        clearAutoNextTimer();
        autoNextTimer = setTimeout(() => {
          autoNextTimer = null;
          if (rt !== this.active) return;
          if (filters.verdict && filters.verdict.id === q.id) this.next();
        }, AUTO_NEXT_DELAY_MS);
      }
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
      // 先写入会话保留再入账与加锁，避免动态集合下 judgeSig 漂移导致判题锁失效。
      keepInSession(this, q);
      const rqInfo = applyAttemptWithRequeue(this, q, ok, input);
      this.lockJudge(q);
      this.st.revealed[q.id] = 1;
      filters.verdict = Object.assign({
        id: q.id, ok, picked: input, ans: q.answer || '', text: true, mode,
      }, rqInfo);
      this.save();
      this.syncView();
      if (ok) {
        clearAutoNextTimer();
        let advanced = false;
        let wordDoneFired = false;
        const doAdvance = () => {
          if (advanced) return;
          advanced = true;
          clearAutoNextTimer();
          if (rt !== this.active) return;
          if (filters.verdict && filters.verdict.id === q.id) this.next();
        };
        const wordStarted = autoSpeakEnglish(this, q, {
          wordOnly: true,
          onWordDone: reason => {
            wordDoneFired = true;
            if (advanced || reason === 'stopped') return;
            if (autoNextTimer !== null) clearTimeout(autoNextTimer);
            const wait = reason === 'error' ? AUTO_NEXT_DELAY_MS : AUTO_NEXT_SPEECH_PAD_MS;
            autoNextTimer = setTimeout(() => { autoNextTimer = null; doAdvance(); }, wait);
          },
        });
        if (wordStarted) {
          if (!advanced && !wordDoneFired) {
            autoNextTimer = setTimeout(() => { autoNextTimer = null; doAdvance(); }, AUTO_NEXT_SPEECH_TIMEOUT_MS);
          }
        } else {
          autoNextTimer = setTimeout(() => { autoNextTimer = null; doAdvance(); }, AUTO_NEXT_DELAY_MS);
        }
      } else {
        autoSpeakEnglish(this, q);
      }
    },
    markMastered(q) {
      if (!q) return;
      clearRequeueFor(q.id);
      delete this.st.wrong[q.id];
      this.st.right[q.id] = 1;
      keepInSession(this, q);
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
      // 任意动态集合（剩余题/错题/剩余错题）手动标星后当前会话仍留在列表，刷新后才按规则消失。
      keepInSession(this, q);
      this.filters.verdict = null;
      this.filters.heldId = 0;
      this.save();
      this.syncView();
    },
    markByKey(ok) {
      const oldIdx = this.st.idx;
      const q = this.currentQuestion;
      if (!q || this.isJudgeLocked(q)) return;
      const wasRequeue = !!this.activeRequeue;
      // 与剩余题一致先写入会话保留，再入账与加锁，避免动态集合下当前题瞬移导致 judgeSig 漂移或列表位移。
      keepInSession(this, q);
      // 简答题没有「提交答案」动作，C/X 自评时把输入框正文一并写入 attempts.lastPick，避免重做清空草稿后无记录可查。
      applyAttemptWithRequeue(this, q, ok, currentAnswerText(q, this.st));
      this.lockJudge(q);
      this.filters.verdict = null;
      this.filters.answerHiddenId = 0;
      const a = this.poolList;
      if (wasRequeue) {
        this.activeRequeue = null;
        requeueStep += 1;
        // 末尾排空阶段允许连续弹出剩余的重练/巩固题；常规阶段离开后必回正常题（防扎堆）。
        if (requeueEndPending) {
          const due = popDueRequeue(q.id, true);
          if (due) {
            activateRequeue(this, due);
            this.save(); this.syncView(); return;
          }
          requeueEndPending = false;
          requeueOriginIdx = -1;
          this.enterRoundEnd(); return;
        }
        requeueOriginIdx = -1;
        this.save(); this.syncView(); return;
      }
      if (isRequeueEnabled(this)) {
        requeueStep += 1;
        const atEnd = oldIdx >= a.length - 1 && !this.bank.hasMore;
        const due = popDueRequeue(q.id, atEnd);
        if (due) {
          if (oldIdx + 1 < a.length) this.st.idx = oldIdx + 1;
          else requeueEndPending = true;
          activateRequeue(this, due, oldIdx);
          this.save(); this.syncView(); return;
        }
      }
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
      autoSpeakEnglish(this, q);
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
    // 翻页边界（首题/末题/刷完）共用 4 秒节流槽：同一位置连续触发不反复重置 toast 计时。
    showEdgeHint(sig, text) {
      const now = Date.now();
      if (endHint.sig === sig && now - endHint.at < 4000) return true;
      endHint = { sig, at: now };
      this.ui.showToast(text, 'ok');
      return true;
    },
    // 第一题继续点上一题时的轻提示；空列表没有“第一题”，直接忽略避免误导。
    showStartHint() {
      if (!this.poolList.length) return false;
      const sig = 'first:' + this.activeKey + ':' + this.st.mode + ':' + this.st.collection;
      return this.showEdgeHint(sig, '已经是第一题');
    },
    // 列表末尾继续点下一题时的轻提示：不再要求“最后一题已判定”，
    // 动态集合（错题/剩余题）与各刷题模式均可提示；剩余题空池仍优先给“已刷完”。
    showEndHint() {
      const round = this.roundFinished;
      if (round) {
        const sig = 'round:' + this.activeKey + ':' + this.st.collection + ':' + this.orderPos;
        const name = this.st.collection === 'wrongRemain' ? '剩余错题' : '剩余题';
        return this.showEdgeHint(sig, `${name}已刷完，可切到「全部题目」或去「错题集」复习`);
      }
      const a = this.poolList;
      if (!a.length || this.st.idx < a.length - 1 || this.bank.hasMore) return false;
      const sig = 'end:' + this.activeKey + ':' + this.st.mode + ':' + this.st.collection + ':' + this.orderPos;
      const total = Math.max(this.bank.total || 0, a.length);
      return this.showEdgeHint(sig, `已经到最后一题（当前筛选共 ${total} 题）`);
    },
    // 剩余题 / 剩余错题在列表末尾且无更多分页可续载：满足时继续下一题直接进入本轮已刷完结束页。
    // 仍在加载或分页失败时不进入，避免把可续载的列表误判为刷完。
    canEnterRoundEnd() {
      const st = this.st;
      if (st.mode !== 'quiz') return false;
      if (!['remain', 'wrongRemain'].includes(st.collection)) return false;
      const b = this.bank;
      if (!b.loadedOnce || b.loading || b.loadingMore || b.error || b.moreError || b.hasMore) return false;
      const a = this.poolList;
      return a.length > 0 && st.idx >= a.length - 1;
    },
    // 进入本轮已刷完结束页：只置会话态 filters.roundEnded，并清零本轮位置下标，
    // 这样刷新浏览器会从第 1 题开始，而不是停在上一轮的最后一题。
    enterRoundEnd() {
      const filters = useFiltersStore();
      clearAutoNextTimer();
      resetRequeueState(this);
      filters.verdict = null;
      filters.answerHiddenId = 0;
      filters.roundEnded = true;
      this.st.idx = 0;
      this.st.lastId = 0;
      this.saveLocalOnly();
      this.syncView();
    },
    advanceAfterMore(rt, token, oldIdx) {
      if (rt !== this.active || token !== this.bank.reqId) return;
      const b = this.poolList;
      if (b.length > oldIdx + 1) { this.st.idx = oldIdx + 1; this.save(); this.syncView(); return; }
      if (this.bank.hasMore && !this.bank.error && !this.bank.moreError) {
        const pending = (this.bank.loading || this.bank.loadingMore) ? useBankStore().getPendingLoadPromise() : this.loadMore();
        if (pending) { Promise.resolve(pending).then(() => this.advanceAfterMore(rt, token, oldIdx)); return; }
      }
      // 续页没有带来新题且已无更多分页：动态集合末尾同样进入结束页。
      if (this.canEnterRoundEnd()) { this.enterRoundEnd(); return; }
      this.syncView();
    },
    next() {
      clearAutoNextTimer();
      stopSpeech();
      const filters = useFiltersStore();
      if (filters.roundEnded) {
        // 已在结束页再点下一题：只给刷完轻提示，不重复进入或改动当前题。
        filters.verdict = null;
        filters.answerHiddenId = 0;
        this.showEndHint();
        return;
      }
      if (this.activeRequeue) {
        const rq = this.activeRequeue;
        const prevId = rq.id;
        const shouldRestore = shouldRestoreSkippedRequeue(this, rq);
        // 末尾排空阶段允许连续弹出剩余的重练/巩固题；常规阶段离开后必回正常题（防扎堆）。
        if (requeueEndPending) {
          const due = popDueRequeue(prevId, true);
          if (due) {
            this.activeRequeue = null;
            filters.verdict = null;
            filters.answerHiddenId = 0;
            requeueStep += 1;
            if (shouldRestore) requeueAfterSkip(rq);
            activateRequeue(this, due);
            this.save(); this.syncView(); return;
          }
          if (shouldRestore) {
            // 末尾排空且仅剩当前这道未作答的重练题：不丢题、不提前进入结束页。
            filters.verdict = null;
            filters.answerHiddenId = 0;
            this.syncView();
            this.showEdgeHint(
              'requeue-unanswered:' + this.activeKey + ':' + prevId,
              '该重练错题尚未作答，已留在当前题',
            );
            return;
          }
          this.activeRequeue = null;
          filters.verdict = null;
          filters.answerHiddenId = 0;
          requeueStep += 1;
          requeueEndPending = false;
          requeueOriginIdx = -1;
          this.enterRoundEnd(); return;
        }
        this.activeRequeue = null;
        filters.verdict = null;
        filters.answerHiddenId = 0;
        requeueStep += 1;
        if (shouldRestore) requeueAfterSkip(rq);
        requeueOriginIdx = -1;
        this.save(); this.syncView(); return;
      }
      const heldQ = this.currentIsHeld() ? this.currentQuestion : null;
      filters.verdict = null;
      filters.answerHiddenId = 0;
      if (isRequeueEnabled(this) && !heldQ) {
        const curQ = this.currentQuestion;
        const a = this.poolList;
        const originIdx = this.st.idx;
        requeueStep += 1;
        const atEnd = a.length > 0 && this.st.idx >= a.length - 1 && !this.bank.hasMore;
        const due = popDueRequeue(curQ ? curQ.id : 0, atEnd);
        if (due) {
          if (this.st.idx + 1 < a.length) this.st.idx += 1;
          else requeueEndPending = true;
          activateRequeue(this, due, originIdx);
          this.save(); this.syncView(); return;
        }
      }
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
            const pending = (this.bank.loading || this.bank.loadingMore) ? useBankStore().getPendingLoadPromise() : this.loadMore();
            if (pending) Promise.resolve(pending).then(() => this.advanceAfterMore(rt, token, oldIdx));
            return;
          }
          this.st.idx = a.length ? a.length - 1 : 0;
          this.save();
          if (this.canEnterRoundEnd()) { this.enterRoundEnd(); return; }
          this.syncView();
          if (!a.length || oldIdx >= a.length - 1) this.showEndHint();
          return;
        }
        this.st.idx = a.length ? Math.min(oldIdx, a.length - 1) : 0;
        this.save();
        if (this.canEnterRoundEnd()) { this.enterRoundEnd(); return; }
        this.syncView();
        if (!a.length || (this.st.idx >= a.length - 1 && !(this.bank.hasMore && !this.bank.error && !this.bank.moreError))) this.showEndHint();
        return;
      }
      const a = this.poolList;
      if (this.st.idx < a.length - 1) { this.st.idx += 1; this.save(); this.syncView(); return; }
      if (this.bank.hasMore && !this.bank.error && !this.bank.moreError) {
        const rt = this.active, token = this.bank.reqId, oldIdx = this.st.idx;
        this.save(); this.syncView();
        const pending = (this.bank.loading || this.bank.loadingMore) ? useBankStore().getPendingLoadPromise() : this.loadMore();
        if (pending) Promise.resolve(pending).then(() => this.advanceAfterMore(rt, token, oldIdx));
        return;
      }
      if (this.canEnterRoundEnd()) { this.enterRoundEnd(); return; }
      this.syncView();
      this.showEndHint();
    },
    prev() {
      clearAutoNextTimer();
      stopSpeech();
      const filters = useFiltersStore();
      if (this.activeRequeue) {
        clearAutoNextTimer();
        const rq = this.activeRequeue;
        const originIdx = requeueOriginIdx;
        const shouldRestore = shouldRestoreSkippedRequeue(this, rq);
        this.activeRequeue = null;
        requeueEndPending = false;
        requeueOriginIdx = -1;
        // 未作答且未清除的重练/巩固题按上一题回看时放回队头，避免意外丢题。
        if (shouldRestore) requeueAtHead(rq);
        if (originIdx >= 0) {
          const a = this.poolList;
          this.st.idx = a.length ? Math.max(0, Math.min(a.length - 1, originIdx)) : 0;
        }
        filters.verdict = null;
        filters.answerHiddenId = 0;
        this.save();
        this.syncView();
        return;
      }
      if (filters.roundEnded) {
        // 从结束页按上一题 / 点上一题：退出结束页回到最后一题。
        filters.roundEnded = false;
        filters.verdict = null;
        filters.answerHiddenId = 0;
        const a = this.poolList;
        this.st.idx = a.length ? a.length - 1 : 0;
        this.saveLocalOnly();
        this.syncView();
        return;
      }
      const wasHeld = this.currentIsHeld();
      filters.verdict = null;
      filters.answerHiddenId = 0;
      if (wasHeld) {
        const oldIdx = this.st.idx;
        filters.heldId = 0;
        const a = this.poolList;
        this.st.idx = a.length ? Math.max(0, Math.min(oldIdx - 1, a.length - 1)) : 0;
        this.save(); this.syncView();
        // 被暂留的题已在第一位：清掉 held 后没有更前一题，补首题提示。
        if (oldIdx <= 0) this.showStartHint();
        return;
      }
      if (this.st.idx > 0) { this.st.idx -= 1; this.save(); this.syncView(); return; }
      this.showStartHint();
    },
    setCollection(col) {
      if (!COLL_NAME[col]) return false;
      if (this.st.collection !== col) {
        this.st.collection = col;
        // 主动切集合后不再保留上一集合的会话题目，新集合严格按持久化结果过滤。
        this.filters.clearSessionKeptFor(this.activeKey);
        this.resetView();
        this.save();
      }
      this.syncView();
      return true;
    },
    setTypeChecked(type, checked) {
      const cur = new Set(this.st.types || []);
      if (checked) cur.add(type); else cur.delete(type);
      this.st.types = sortTypeGroups(cur);
      this.resetView(); this.save(); this.syncView();
    },
    setOrder(order) {
      this.st.order = order === 'rand' ? 'rand' : 'seq';
      this.resetView(); this.save(); this.syncView();
    },
    setWrongSort(sort) {
      this.st.wrongSort = SORT_NAME[sort] ? sort : 'wrong';
      // 主动切换错题排序规则时退回顺序模式，避免被随机顺序覆盖。
      if (this.st.order === 'rand') this.st.order = 'seq';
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
    // S：加/移出错题集（S 不做题，只标记）。
    clearWrong() {
      if (!globalConfirm('清空全部错题记录？（答题次数统计保留）')) return;
      this.st.wrong = {};
      // 清空错题本同步撤销会话保留，避免错题集合里残留已清掉的题。
      this.filters.clearSessionKeptFor(this.activeKey);
      this.save();
      useBankStore().markNeedReload();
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
        if (this.modeTipNo) useSettingsStore().setModeTipDismissed(true);
        this.pendingMode = '';
        this.ui.closeModal('mode');
        if (run) run(); else this.applyModeSwitch(next);
      }
    },
    applyModeSwitch(nextMode) {
      if (!['mem', 'quiz', 'exam'].includes(nextMode)) return;
      const filters = useFiltersStore();
      clearAutoNextTimer();
      resetRequeueState(this);
      pendingModeRun = null;
      this.pendingMode = '';
      this.ui.closeModal('mode');
      filters.verdict = null;
      this.judgeReset();
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      filters.roundEnded = false;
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
    // 仅重置当前错题集题目的本轮状态；温和模式保留统计与错题本，彻底模式只清这些题的统计/错题记录。
    resetWrongProgress(hard) {
      clearAutoNextTimer();
      const filters = useFiltersStore();
      const st = this.st;
      const ids = Object.keys(st.wrong || {}).map(Number)
        .filter(id => Number.isInteger(id) && id > 0 && st.wrong[id]);
      ids.forEach(id => {
        delete st.done[id];
        delete st.revealed[id];
        delete st.picks[id];
        delete st.notes[id];
        if (hard) {
          delete st.attempts[id];
          delete st.right[id];
          delete st.wrong[id];
        } else {
          // 温和重置保留错题本与统计，但清掉已掌握标记，让错题重新回到「剩余错题」可刷。
          delete st.right[id];
        }
      });
      // 只释放错题相关的会话保留：停在错题集合时清空本会话暂留（含已做对移出错题的题），
      // 其它集合只剔除当前错题 id，避免波及普通剩余题的保留态。
      if (this.isWrongCollection) filters.clearSessionKeptFor(this.activeKey);
      else if (ids.length) filters.clearSessionKeptIds(this.activeKey, ids);
      // 正停在错题集合时回到第一题重新刷；其它集合保持当前题号、普通进度与模考状态。
      if (this.isWrongCollection) {
        st.idx = 0;
        if (ids.includes(Number(st.lastId))) st.lastId = 0;
      }
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      filters.roundEnded = false;
      filters.verdict = null;
      this.judgeReset();
      preparedQuestionKey = '';
      refreshOptionOrder();
      useBankStore().markNeedReload();
      this.invalidateJumpIndex();
      this.save();
      this.syncView();
      return true;
    },
    resetProgress(hard, scope) {
      clearAutoNextTimer();
      if (!this.active) return false;
      if (scope === 'wrong') return this.resetWrongProgress(!!hard);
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
      // 重刷同步换一组选项乱序盐，避免同会话再次刷到相同选项顺序。
      refreshOptionOrder();
      this.resetView();
      this.save();
      this.syncView();
      return true;
    },
    finalizeReset(hard, backup, scope) {
      const targetScope = scope === 'wrong' ? 'wrong' : 'all';
      const fromDone = !!this.resetFromDone;
      if (hard) {
        const tip = targetScope === 'wrong'
          ? '彻底重置仅会清空当前错题集内题目的答题统计、已掌握和错题记录，不影响其他题目，确定继续？'
          : '彻底重置会清空全部答题统计、已掌握和错题本，确定继续？';
        if (!globalConfirm(tip)) return false;
      }
      if (backup) {
        try { downloadRecordText(this.buildRecordText(), this.subject ? this.subject.name : ''); } catch (e) {}
      }
      this.resetFromDone = false;
      this.ui.closeModal('reset');
      const ok = this.resetProgress(!!hard, targetScope);
      // 完成卡「再刷一轮」：确认后按范围切回对应集合从第 1 题重刷，types/kw 等当前筛选保持不动。
      if (ok && fromDone) {
        const nextColl = targetScope === 'wrong' ? 'wrongRemain' : 'remain';
        if (this.st.collection !== nextColl) {
          this.st.collection = nextColl;
          this.filters.clearSessionKeptFor(this.activeKey);
        }
        this.resetView();
        this.save();
        this.syncView();
      }
      if (ok) {
        let msg = '已重新开始刷题（答题统计、已掌握和错题本已保留）';
        if (targetScope === 'wrong') {
          msg = hard
            ? '已彻底重置错题集记录（其他题目的进度与统计已保留）'
            : '已重置错题集刷题状态（错题已放回「剩余错题」，其他题目进度已保留）';
        } else if (hard) {
          msg = '已彻底重置本机刷题记录（答题统计、已掌握和错题本已清空）';
        }
        if (fromDone) {
          msg = targetScope === 'wrong'
            ? '已开始新一轮：错题已放回「剩余错题」，当前题型筛选已保留'
            : '已开始新一轮：已跳回「剩余题」，当前题型筛选已保留';
        }
        this.ui.showToast(msg, 'ok');
      }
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
    afterExamWrong() {
      this.requestModeSwitch('quiz', () => {
        this.filters.clearSessionKeptFor(this.activeKey);
        this.st.collection = 'wrong';
      });
    },

    // ---------- 题号跳转（实现已下沉到 jump.js，这里保留同名薄门面） ----------
    // 转发前确保宿主已绑定：jump store 的网格计算 / 定位要靠 quizHost 取 poolList/bank/ensureWindowAt/save/syncView。
    invalidateJumpIndex() { this.ensureQuizHost(); return useJumpStore().invalidateJumpIndex(); },
    openJumpModal() { this.ensureQuizHost(); return useJumpStore().openJumpModal(); },
    focusJumpCurrent() { this.ensureQuizHost(); return useJumpStore().focusJumpCurrent(); },
    loadJumpIndex() { this.ensureQuizHost(); return useJumpStore().loadJumpIndex(); },
    jumpStatusOf(id) { this.ensureQuizHost(); return useJumpStore().jumpStatusOf(id); },
    jumpGridAction(action, gotoValue) { this.ensureQuizHost(); return useJumpStore().jumpGridAction(action, gotoValue); },
    jumpGotoNumber(raw) { this.ensureQuizHost(); return useJumpStore().jumpGotoNumber(raw); },
    jumpTo(idx) { this.ensureQuizHost(); return useJumpStore().jumpTo(idx); },
    jumpToLocalId(id) { this.ensureQuizHost(); return useJumpStore().jumpToLocalId(id); },

    // ---------- 弹窗与面板开关（编排实现已下沉到 ui.js，这里保留同名薄门面） ----------
    // 云冲突弹窗状态依赖云 store，保留在 quiz 侧并经 quizHost 暴露给 ui.js。
    anyModalOpen() {
      const cloud = useCloudStore();
      return !!this.ui.modal || !!cloud.pendingConflict;
    },
    openHelp() { return this.ui.openHelp(); },
    openStatsModal() { return this.ui.openStatsModal(); },
    // 重置确认弹窗强耦合 resetHard/resetBackup/finalizeReset，保留在核心，复用 ui.focusEl 聚焦取消按钮。
    // opts.fromDone=true 表示来自完成卡「再刷一轮」，确认后按范围联动切回 remain / wrongRemain。
    openResetModal(opts) {
      if (!this.ui.openModal('reset')) return false;
      this.resetHard = false;
      this.resetBackup = true;
      // 当前正看错题/剩余错题时默认只重刷错题集，其余情况默认全部题目。
      this.resetScope = this.isWrongCollection ? 'wrong' : 'all';
      this.resetFromDone = !!(opts && opts.fromDone);
      this.focusEl('resetCancel');
      return true;
    },
    // 当前池内是否仍有错题本中未掌握的题：决定完成卡「再刷一轮」是直接续刷还是弹出重置确认。
    hasPendingWrongInPool() {
      if (!this.isWrongCollection) return false;
      const st = this.st;
      return this.poolList.some(q => {
        if (!q || !st.wrong || !st.wrong[q.id]) return false;
        return st.collection === 'wrongRemain' ? !st.right[q.id] : true;
      });
    },
    // 完成卡「再刷一轮」：若错题集合仍有未掌握错题，直接清掉会话暂留并从第 1 题续刷（不弹重置弹窗）；
    // 否则复用重置确认弹窗按当前集合预选范围。
    openDoneAgainModal() {
      if (this.hasPendingWrongInPool()) {
        clearAutoNextTimer();
        resetRequeueState(this);
        const filters = useFiltersStore();
        filters.clearSessionKeptFor(this.activeKey);
        filters.verdict = null;
        filters.heldId = 0;
        filters.answerHiddenId = 0;
        filters.roundEnded = false;
        this.st.idx = 0;
        this.st.lastId = 0;
        this.judgeReset();
        preparedQuestionKey = '';
        refreshOptionOrder();
        useBankStore().markNeedReload();
        this.invalidateJumpIndex();
        this.save();
        this.syncView();
        this.ui.showToast('还有未掌握的错题，已从第 1 题继续刷', 'ok');
        return true;
      }
      return this.openResetModal({ fromDone: true });
    },
    resetAction(action) {
      if (action === 'open') return this.openResetModal();
      if (action === 'cancel' || action === 'close') {
        this.resetFromDone = false;
        this.ui.closeModal('reset');
        return false;
      }
      if (action !== 'confirm') return false;
      return this.finalizeReset(this.resetHard, this.resetBackup, this.resetScope);
    },
    // uiAction('reset') 会经宿主落盘，转发前先确保宿主已绑定。
    openUiModal() { return this.ui.openUiModal(); },
    closeUiModal() { return this.ui.closeUiModal(); },
    openPracticeModal() { return this.ui.openPracticeModal(); },
    closePracticeModal() { return this.ui.closePracticeModal(); },
    uiAction(action) { this.ensureQuizHost(); return this.ui.uiAction(action); },
    // 顶栏摘要栏 / 抽屉内的「展开筛选」：窄屏时先打开设置抽屉。
    filterBarAction(action) { this.ensureQuizHost(); return this.ui.filterBarAction(action); },
    // ---- 移动端设置抽屉 / 桌面端设置菜单与云同步浮层 ----
    openPanel() { this.ensureQuizHost(); return this.ui.openPanel(); },
    closePanel() { return this.ui.closePanel(); },
    panelAction(action) { this.ensureQuizHost(); return this.ui.panelAction(action); },
    openPcSettings() { return this.ui.openPcSettings(); },
    closePcSettings() { return this.ui.closePcSettings(); },
    togglePcSettings() { return this.ui.togglePcSettings(); },
    openPcCloud() { this.ensureQuizHost(); return this.ui.openPcCloud(); },
    closePcCloud() { return this.ui.closePcCloud(); },
    closePcLayers() { return this.ui.closePcLayers(); },
    positionPcCloud() { return this.ui.positionPcCloud(); },
    // 弹窗/抽屉打开后的焦点落点（实现已下沉到 ui.js，jump 等子 store 仍经 quizHost 调用本门面）。
    focusEl(id) { return this.ui.focusEl(id); },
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
        if (preset.collection) {
          if (this.st.collection !== preset.collection) this.filters.clearSessionKeptFor(this.activeKey);
          this.st.collection = preset.collection;
        }
        this.resetView();
        this.save();
      };
      if (nextMode && nextMode !== this.st.mode) return this.requestModeSwitch(nextMode, apply);
      apply();
      this.syncView();
      return true;
    },

    // ---------- 草稿输入与填空自动聚焦（题卡事件已迁入模板） ----------
    syncNoteInput(target) { return useProgressStore().syncNoteInput(target); },
    saveNoteDraft(id, value) { return useProgressStore().saveNoteDraft(id, value); },
    // 填空题换题自动聚焦（实现已下沉到 view.js，这里保留同名薄门面）。
    noteInputFor(q) { this.ensureQuizHost(); return useViewStore().noteInputFor(q); },
    focusNoteInput(q, el) { this.ensureQuizHost(); return useViewStore().focusNoteInput(q, el); },
    applyAutoFocus(noteEl) { this.ensureQuizHost(); return useViewStore().applyAutoFocus(noteEl); },

    // ---------- 记录备份与本地快照（实现已下沉到 backup.js，这里保留仍被调用的门面） ----------
    buildRecordText() { return useBackupStore().buildRecordText(); },
    parseRecordText(text) { return useBackupStore().parseRecordText(text); },
    // 下面两个动作可能经 quizHost 回灌核心（applyImportedState），转发前先确保宿主已绑定。
    openRecordModal() { this.ensureQuizHost(); return useBackupStore().openRecordModal(); },
    // applyImportedState 属核心状态重放（清 bank/exam/视图 + 落盘 + 重绘），保留在 quiz，供 backup 经宿主回调。
    applyImportedState(nextState) {
      const progress = useProgressStore();
      const settings = useSettingsStore();
      settings.absorbFromState(nextState);
      progress.setSt(QuizCore.normalizeState(nextState));
      this.sanitizeActiveTags();
      this.resetTransientForReload({ clearTransient: true });
      useExamStore().resetExamState();
      this.save();
      this.syncView();
    },

    // ---------- 自动云同步（实现已下沉到 cloud.js，这里保留同名薄门面，调用方与测试零改动） ----------
    stopAutoSyncTimer() { return useCloudStore().stopAutoSyncTimer(); },
    applyAutoSync(opts) { return useCloudStore().applyAutoSync(opts); },
    async triggerAutoSyncNow() { return useCloudStore().triggerAutoSyncNow(); },
    triggerAutoSyncOnLeave() { return useCloudStore().triggerAutoSyncOnLeave(); },
    triggerAutoSyncOnResume() { return useCloudStore().triggerAutoSyncOnResume(); },

    // ---------- 渲染辅助（模板可直接调用的纯函数） ----------
    answerModeLabel(mode) { return answerModeName(mode); },
    displayOptionsOf(q) { return displayOptions(q, this.activeKey); },
    answerNote(q) { return answerNoteText(q); },
    badgeText(q) { return questionBadgeText(q); },
    questionLabel(q) { return questionTypeLabel(q); },
    inAnswer(q, canon) { return inAns(q, canon); },
    rateTextOf(s) { return rateText(s); },
    wrongOf(q) { return wrongStat(q, this.st); },
    judgeModeLocked(sig) { return this.judgedLock.sig === sig; },
  },
});

export function resetQuizModuleForTest() {
  clearAutoNextTimer();
  resetRequeueState(null);
  // 会话保留集是 filters.js 的模块级 Set，不随 Pinia 重建，跨用例必须手动清空。
  useFiltersStore().clearAllSessionKept();
  // 选项乱序开关、盐与缓存同样属于模块级资源，跨用例复位避免顺序串扰。
  setOptionShuffle(true);
  refreshOptionOrder();
  // 题库窗口的随机排序盐 / AbortController / 在途 Promise 已迁到 bank.js，统一由 resetBankForTest() 清理。
  resetBankForTest();
  // 模考的 AbortController / 在途 Promise / 题号缓存 / 组卷盐已迁到 exam.js，统一由 resetExamForTest() 清理。
  resetExamForTest();
  // 标签目录请求序号 / AbortController / 在途 Promise 已迁到 tags.js，统一由 resetTagsForTest() 清理。
  resetTagsForTest();
  // 题号跳转的在途请求 / 去重键已迁到 jump.js，统一由 resetJumpForTest() 清理。
  resetJumpForTest();
  preparedQuestionKey = '';
  pendingModeRun = null;
  endHint = { sig: '', at: 0 };
  // 自动同步定时器已下沉到 cloud.js，但部分单测只调本函数、不调 resetCloudForTest()，这里兜底清一次。
  stopAutoSyncTimerForTest();
  // 复位全局配置 store 的模块级缓存/定时器。
  resetSettingsForTest();
  // 复位宿主桥，避免跨用例拿到上一个 store 实例的能力闭包。
  resetQuizHost();
}
