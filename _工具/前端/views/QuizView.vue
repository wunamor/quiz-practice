<template>
  <AppLayout>
    <template #topbar><TopBar /></template>
    <ContextBar />
    <ExamPanel v-if="quiz.st.mode === 'exam'" />
    <QuestionPanel v-else />
    <template #overlays>
      <ModeSwitchDialog />
      <HelpDialog />
      <StatsDialog />
      <JumpDialog />
      <RecordDialog />
      <ResetDialog />
      <UiSettingsDialog />
      <CloudConflictDialog />
    </template>
  </AppLayout>
</template>

<script setup>
// 统一刷题页：装配顶栏 / 题卡 / 弹窗，负责全局快捷键、焦点、滚动重定位与路由预设。
import { nextTick, onBeforeUnmount, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import AppLayout from '../layouts/AppLayout.vue';
import TopBar from '../components/TopBar.vue';
import ContextBar from '../components/ContextBar.vue';
import QuestionPanel from '../components/QuestionPanel.vue';
import ExamPanel from '../components/ExamPanel.vue';
import ModeSwitchDialog from '../components/ModeSwitchDialog.vue';
import HelpDialog from '../components/HelpDialog.vue';
import StatsDialog from '../components/StatsDialog.vue';
import JumpDialog from '../components/JumpDialog.vue';
import RecordDialog from '../components/RecordDialog.vue';
import ResetDialog from '../components/ResetDialog.vue';
import UiSettingsDialog from '../components/UiSettingsDialog.vue';
import CloudConflictDialog from '../components/CloudConflictDialog.vue';
import { createShortcutHandler } from '../composables/useShortcuts.js';
import { ROUTE_PRESETS } from '../utils/constants.js';
import { isNarrowViewport, readSubjectFromUrl } from '../utils/runtime.js';
import { useQuizStore } from '../stores/quiz.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useUiStore } from '../stores/ui.js';
import { useFiltersStore } from '../stores/filters.js';
import { useCloudStore } from '../stores/cloud.js';

const quiz = useQuizStore();
const catalog = useCatalogStore();
const ui = useUiStore();
const filters = useFiltersStore();
const cloud = useCloudStore();
const route = useRoute();

const onKeydown = createShortcutHandler();
// 点空白处关闭桌面设置浮层（题卡、弹窗内部的点击交给各自处理器）。
function onDocumentClick(e) {
  if (!ui.pcSettingsOpen && !ui.pcCloudOpen) return;
  const t = e.target;
  if (t && t.closest && t.closest('[data-pc]')) return;
  const inside = sel => !!(t && t.closest && t.closest(sel));
  if (ui.pcSettingsOpen && !inside('#pcSettingsMenu')) quiz.closePcSettings();
  if (ui.pcCloudOpen && !inside('#cloudFold')) quiz.closePcCloud();
}
function onWindowResize() {
  if (isNarrowViewport()) {
    quiz.closePcSettings();
    quiz.closePcCloud();
  } else {
    quiz.closePanel();
  }
  if (ui.pcCloudOpen) quiz.positionPcCloud();
  quiz.applyUiDom();
}
function onWindowScroll() {
  if (ui.pcCloudOpen) quiz.positionPcCloud();
}
// 浏览器前进后退改写了 ?subject= 时同步切科（旧模板同样监听 popstate）。
function onPopState() {
  const key = readSubjectFromUrl();
  if (key && catalog.findSubject(key) && key !== catalog.activeKey) quiz.switchSubject(key, { history: false });
}
// 页面切到后台时补一次自动备份（不做 beforeunload 发请求，避免卸载打断上传）。
function onVisibilityChange() {
  const hidden = typeof document !== 'undefined' && (document.hidden === true || document.visibilityState === 'hidden');
  if (hidden) quiz.triggerAutoSyncNow();
}

watch(() => quiz.focusTick, () => { nextTick(() => quiz.applyAutoFocus()); });
watch(() => route.params.preset, preset => {
  const conf = ROUTE_PRESETS[preset];
  if (conf) quiz.applyRoutePreset(conf);
  if (preset === 'search') nextTick(() => {
    const el = typeof document !== 'undefined' ? document.getElementById('kw') : null;
    if (el) el.focus();
  });
});
watch(() => ui.pcCloudOpen, open => { if (open) nextTick(() => quiz.positionPcCloud()); });

onMounted(async () => {
  await quiz.bootstrap();
  const conf = ROUTE_PRESETS[route.params.preset];
  if (conf) quiz.applyRoutePreset(conf);
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('scroll', onWindowScroll, { passive: true });
    window.addEventListener('popstate', onPopState);
  }
  onWindowResize();
});

onBeforeUnmount(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('scroll', onWindowScroll);
    window.removeEventListener('popstate', onPopState);
  }
});

// 暴露给假 DOM 回归与本地调试：接口形态尽量沿用旧模板 window.__api。
if (typeof window !== 'undefined') {
  window.__api = {
    subjects: catalog.subjects,
    subject: () => quiz.subject,
    subjectKey: () => quiz.activeKey,
    switchSubject: key => quiz.switchSubject(key, { history: true }),
    st: () => quiz.st,
    bank: () => quiz.bank.items.slice(),
    bankState: () => quiz.bankState(),
    pool: () => quiz.poolList.slice(),
    render: () => quiz.syncView(),
    whenIdle: () => quiz.whenIdle(),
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
    buildRecordText: () => quiz.buildRecordText(),
    parseRecordText: t => quiz.parseRecordText(t),
    applyImportedState: s => quiz.applyImportedState(s),
    openRecordModal: () => quiz.openRecordModal(),
    recordAction: a => quiz.recordAction(a, quiz.recordText),
    restoreSnapshot: slot => quiz.restoreSnapshot(slot),
    exportBook: () => quiz.exportBook(),
    wrongAction: a => quiz.wrongAction(a),
    syncNowAction: () => quiz.syncNowAction(),
    applyAutoSync: () => quiz.applyAutoSync(),
    autoSyncTick: () => quiz.autoSyncTick(),
    autoSyncState: () => quiz.autoSyncStateInfo(),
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
    questionTagHtml: q => quiz.questionTag(q),
    pointGroups: () => quiz.pointGroups,
    togglePointPill: k => quiz.togglePointPill(k),
    cloudState: () => ({ available: cloud.available, me: cloud.me }),
    cloudConflictAction: a => cloud.conflictAction(a),
    toast: () => (ui.toastVisible ? ui.toast : null),
    boxHtml: () => quiz.boxHtml,
    statText: () => quiz.statText,
    stores: { quiz, catalog, ui, filters, cloud },
  };
}
</script>
