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
      <PracticeSettingsDialog />
      <ShortAnswerCheckModal />
      <UiSettingsDialog />
      <AiSettingsDialog />
      <AiNoticeDialog />
      <AiAskDialog />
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
import PracticeSettingsDialog from '../components/PracticeSettingsDialog.vue';
import ShortAnswerCheckModal from '../components/ShortAnswerCheckModal.vue';
import UiSettingsDialog from '../components/UiSettingsDialog.vue';
import AiSettingsDialog from '../components/AiSettingsDialog.vue';
import AiNoticeDialog from '../components/AiNoticeDialog.vue';
import AiAskDialog from '../components/AiAskDialog.vue';
import CloudConflictDialog from '../components/CloudConflictDialog.vue';
import { createShortcutHandler } from '../composables/useShortcuts.js';
import { ROUTE_PRESETS } from '../utils/constants.js';
import { hasPhysicalKeyboard, isNarrowViewport, readSubjectFromUrl } from '../utils/runtime.js';
import { useQuizStore } from '../stores/quiz.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useSettingsStore } from '../stores/settings.js';
import { useUiStore } from '../stores/ui.js';

const quiz = useQuizStore();
const catalog = useCatalogStore();
const settings = useSettingsStore();
const ui = useUiStore();
const route = useRoute();
let unmounted = false;
let userInteracted = false;
function markUserInteracted() { userInteracted = true; }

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
// 页面切到后台/离开（hidden + pagehide）：取消防抖落盘草稿+本地快照，已登录且开启自动备份时补一次同步；
// 不做 beforeunload 发请求，避免卸载打断上传。
function onPageLeave() {
  quiz.triggerAutoSyncOnLeave();
}
// 回到前台（visible + pageshow）：同样冲刷草稿后按节流补一次自动同步/备份。
function onPageResume() {
  quiz.triggerAutoSyncOnResume();
}
function onVisibilityChange() {
  const hidden = typeof document !== 'undefined' && (document.hidden === true || document.visibilityState === 'hidden');
  if (hidden) onPageLeave();
  else onPageResume();
}
function onPageHide() { onPageLeave(); }
function onPageShow() { onPageResume(); }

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
    document.addEventListener('keydown', markUserInteracted, { once: true, capture: true });
    document.addEventListener('pointerdown', markUserInteracted, { once: true, capture: true });
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('scroll', onWindowScroll, { passive: true });
    window.addEventListener('popstate', onPopState);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
  }
  onWindowResize();
  // 首次访问（含未登录与老用户）在宽屏且具实体键盘/鼠标设备上自动弹出快捷键说明；
  // 已登录用户静默等待 global-settings 初始同步完成，期间不阻塞答题，若用户已操作或已开弹窗则不打断。
  settings.waitForInitialSync().then(() => {
    if (unmounted || userInteracted) return;
    if (isNarrowViewport() || !hasPhysicalKeyboard()) return;
    if (settings.ensureLoaded().shortcutHelpDismissed) return;
    if (quiz.anyModalOpen() || ui.panelOpen || ui.pcSettingsOpen || ui.pcCloudOpen) return;
    if (quiz.filters.verdict) return;
    ui.openHelp();
  });
});

onBeforeUnmount(() => {
  unmounted = true;
  if (typeof document !== 'undefined') {
    document.removeEventListener('keydown', markUserInteracted, { capture: true });
    document.removeEventListener('pointerdown', markUserInteracted, { capture: true });
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('scroll', onWindowScroll);
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
  }
});
</script>
