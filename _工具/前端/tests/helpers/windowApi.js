// 兼容旧调试 / 回归接口 window.__api：原先由 views/QuizView.vue 在运行时挂载，生产代码不再暴露。
// 仅由测试 helper 在挂载 QuizView 前安装，接口形状与原 window.__api 一致，内部改走子 store + 测试探针。
import { useQuizStore } from '../../stores/quiz.js';
import { useCatalogStore } from '../../stores/catalog.js';
import { useUiStore } from '../../stores/ui.js';
import { useFiltersStore } from '../../stores/filters.js';
import { useCloudStore } from '../../stores/cloud.js';
import { useBackupStore } from '../../stores/backup.js';
import { useTagsStore } from '../../stores/tags.js';
import { questionTags } from '../../utils/render.js';
import {
  autoSyncStateInfo, autoSyncTick, bankState, whenIdle,
} from './quizTestProbes.js';

// 在当前 pinia 上建立 window.__api 兼容桥；需先 setActivePinia。
export function installWindowApi() {
  if (typeof window === 'undefined') return null;
  const quiz = useQuizStore();
  const catalog = useCatalogStore();
  const ui = useUiStore();
  const filters = useFiltersStore();
  const cloud = useCloudStore();
  const backup = useBackupStore();
  const tags = useTagsStore();
  // 子 store 的保存 / 重绘 / 导入回灌依赖宿主桥，先幂等绑定再暴露接口。
  quiz.ensureQuizHost();
  window.__api = {
    subjects: catalog.subjects,
    subject: () => quiz.subject,
    subjectKey: () => quiz.activeKey,
    switchSubject: key => quiz.switchSubject(key, { history: true }),
    st: () => quiz.st,
    bank: () => quiz.bank.items.slice(),
    bankState: () => bankState(),
    pool: () => quiz.poolList.slice(),
    render: () => quiz.syncView(),
    whenIdle: () => whenIdle(),
    setKeyword: v => quiz.setKeyword(v),
    setCollection: c => quiz.setCollection(c),
    chooseKey: k => quiz.chooseKey(k),
    judge: p => quiz.judge(p),
    judgeBlank: (q, t) => quiz.judgeBlank(q, t),
    next: () => quiz.next(),
    prev: () => quiz.prev(),
    reveal: q => quiz.reveal(q),
    markByKey: ok => quiz.markByKey(ok),
    isJudgeLocked: q => quiz.isJudgeLocked(q),
    syncNoteInput: el => quiz.syncNoteInput(el),
    focusNoteInput: q => quiz.focusNoteInput(q),
    saveNoteDraft: (id, v) => quiz.saveNoteDraft(id, v),
    roundFinished: () => quiz.roundFinished,
    endReached: () => quiz.endReached,
    startExam: () => quiz.startExam(),
    requestExamSubmit: () => quiz.requestExamSubmit(),
    requestModeSwitch: (m, run) => quiz.requestModeSwitch(m, run),
    modeModalAction: a => quiz.modeModalAction(a),
    openJumpModal: () => quiz.openJumpModal(),
    jumpTo: i => quiz.jumpTo(i),
    resetProgress: hard => quiz.resetProgress(hard),
    resetAction: a => quiz.resetAction(a),
    buildRecordText: () => backup.buildRecordText(),
    parseRecordText: t => backup.parseRecordText(t),
    applyImportedState: s => quiz.applyImportedState(s),
    openRecordModal: () => backup.openRecordModal(),
    recordAction: a => backup.recordAction(a, backup.recordText),
    restoreSnapshot: slot => backup.restoreSnapshot(slot),
    exportBook: () => quiz.exportBook(),
    wrongAction: a => quiz.wrongAction(a),
    syncNowAction: () => quiz.syncNowAction(),
    applyAutoSync: () => quiz.applyAutoSync(),
    autoSyncTick: () => autoSyncTick(),
    autoSyncState: () => autoSyncStateInfo(),
    triggerAutoSyncNow: () => quiz.triggerAutoSyncNow(),
    effectiveUi: () => quiz.effectiveUi,
    applyUi: () => quiz.applyUiDom(),
    setUiCompact: v => quiz.setUiCompact(v),
    setUiModule: (k, v) => quiz.setUiModule(k, v),
    openPanel: () => quiz.openPanel(),
    closePanel: () => quiz.closePanel(),
    panelIsOpen: () => ui.panelOpen,
    openPcSettings: () => quiz.openPcSettings(),
    closePcSettings: () => quiz.closePcSettings(),
    pcSettingsOpen: () => ui.pcSettingsOpen,
    openPcCloud: () => quiz.openPcCloud(),
    closePcCloud: () => quiz.closePcCloud(),
    pcCloudOpen: () => ui.pcCloudOpen,
    positionPcCloud: () => quiz.positionPcCloud(),
    filterOpen: () => filters.filterOpen,
    setFilterOpen: v => filters.setFilterOpen(v),
    filterBarAction: a => quiz.filterBarAction(a),
    filterSummary: () => quiz.filterSummaryText,
    questionTags: q => questionTags(q, quiz.effectiveTags),
    pointGroups: () => tags.pointGroups,
    togglePointPill: k => tags.togglePointPill(k),
    cloudState: () => ({ available: cloud.available, me: cloud.me }),
    cloudConflictAction: a => cloud.conflictAction(a),
    toast: () => (ui.toastVisible ? ui.toast : null),
    boxView: () => quiz.boxView,
    statText: () => quiz.statText,
    stores: { quiz, catalog, ui, filters, cloud },
  };
  return window.__api;
}

// 清掉测试安装的兼容桥，避免跨用例串用旧 pinia 的 store 引用。
export function removeWindowApi() {
  if (typeof window !== 'undefined' && window.__api) delete window.__api;
}
