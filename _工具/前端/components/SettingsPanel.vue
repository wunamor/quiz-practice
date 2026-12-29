<template>
  <div id="settingsPanel" class="settings-panel" :class="{ open: ui.panelOpen }">
    <div class="panel-head">
      <h2>设置</h2>
      <button type="button" id="panelClose" data-p="close" aria-label="关闭设置" title="关闭" @click="quiz.closePanel()">×</button>
    </div>
    <div class="search-wrap" data-ui="search">
      <input
        id="kw"
        type="search"
        autocomplete="off"
        placeholder="搜索题干…"
        aria-label="搜索题干"
        :value="kwInput"
        @input="onKwInput"
      >
      <button id="kwClear" type="button" title="清空搜索" :hidden="!kwInput" @click="clearKw">×</button>
    </div>
    <div class="save-wrap">
      <span id="saveState" class="stat" :class="ui.saveHint.cls" data-ui="saveState">{{ ui.saveHint.text }}</span>
      <button type="button" id="recordBtn" data-rec="open" data-ui="record" @click="quiz.openRecordAction()">记录备份</button>
      <button type="button" id="statsBtn" data-st="open" @click="quiz.openStatsModal()">统计</button>
      <button
        type="button"
        id="pcSettingsBtn"
        class="pc-settings-btn"
        data-pc="toggle"
        aria-controls="pcSettingsMenu"
        :aria-expanded="ui.pcSettingsOpen ? 'true' : 'false'"
        :aria-label="ui.pcSettingsOpen ? '关闭设置' : '打开设置'"
        title="设置"
        @click="quiz.togglePcSettings()"
      ><GearIcon :size="19" /></button>
      <div id="pcSettingsMenu" class="pc-settings-menu" role="menu" aria-label="设置" :hidden="!ui.pcSettingsOpen">
        <button type="button" role="menuitem" id="pcUiEntry" data-u="open" @click="openUiFromMenu">界面显示</button>
        <button type="button" role="menuitem" id="pcRecordEntry" data-rec="modal" @click="openRecordFromMenu">本地导出 / 导入</button>
        <button
          type="button"
          role="menuitem"
          id="pcCloudEntry"
          data-pc="cloud"
          aria-controls="cloudFold"
          :aria-expanded="ui.pcCloudOpen ? 'true' : 'false'"
          :hidden="!quiz.pcCloudEntryVisible"
          @click="quiz.openPcCloud()"
        >云同步（可选）</button>
        <span id="pcCloudUnavailable" class="pc-settings-note" :hidden="quiz.pcCloudEntryVisible">{{ quiz.pcCloudNoteText }}</span>
      </div>
    </div>
    <div class="panel-filter-bar">
      <span class="panel-filter-label">筛选条件</span>
      <button
        type="button"
        id="panelFilterToggle"
        class="filter-toggle-btn"
        data-f="toggle"
        aria-controls="filterFold"
        :aria-expanded="filters.filterOpen ? 'true' : 'false'"
        @click="quiz.filterBarAction('toggle')"
      >{{ filters.filterOpen ? '收起筛选 ▴' : '展开筛选 ▾' }}</button>
    </div>
    <FilterPanel />
    <CloudPanel @position="quiz.positionPcCloud()" />
    <div id="wrongBar" class="row" data-ui="wrongTools" :hidden="!quiz.wrongToolsVisible" style="margin-top:6px">
      <button type="button" data-w="export" @click="quiz.wrongAction('export')">⤓ 导出 错题集.txt</button>
      <button type="button" data-w="clear" @click="quiz.wrongAction('clear')">✖ 清空错题记录</button>
      <span class="stat">错题统计会一直保留在本地学习记录里</span>
    </div>
    <div id="stat" class="stat" data-ui="stat" style="margin-top:4px">{{ quiz.statText }}</div>
    <div class="hint" id="hint" data-ui="shortcutHint">
      ⌨ <kbd>A</kbd>~<kbd>F</kbd> / <kbd>1</kbd>~<kbd>6</kbd> 选项 · <kbd>←</kbd><kbd>→</kbd> 翻题 ·
      <kbd>Space</kbd>/<kbd>Enter</kbd> 判题/检查/下一题 · <kbd>Ctrl+Enter</kbd> 显隐答案 · <kbd>S</kbd> 加入/移出错题集 · <kbd>C</kbd> 会 · <kbd>X</kbd> 不会 ·
      <button type="button" id="shortcutBtn" class="hint-btn" data-h="open" @click="quiz.openHelp()">快捷键大全（?）</button>
    </div>
  </div>
</template>

<script setup>
// 设置区：搜索、保存状态与桌面设置菜单、筛选面板、云同步面板、错题工具栏、状态与快捷键提示。
// 必须是 #settingsPanel 的直接子元素序列，legacy.css 的 .settings-panel>xxx 与 display:contents 布局才生效。
import { computed, ref, watch } from 'vue';
import GearIcon from './GearIcon.vue';
import FilterPanel from './FilterPanel.vue';
import CloudPanel from './CloudPanel.vue';
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';
import { useFiltersStore } from '../stores/filters.js';
import { useProgressStore } from '../stores/progress.js';

const quiz = useQuizStore();
const ui = useUiStore();
const filters = useFiltersStore();
const progress = useProgressStore();

// 搜索框保留用户原始输入（含未 trim 的空格），只在提交给状态时 trim，与旧模板一致。
const kwInput = ref(filters.kw || '');
watch(() => filters.kw, v => { if (v.trim() !== kwInput.value.trim()) kwInput.value = v; });
let kwTimer = null;
function onKwInput(e) {
  kwInput.value = e.target.value;
  if (kwTimer) clearTimeout(kwTimer);
  // 输入即刻落状态并重建窗口（旧模板同样是 oninput 直接 resetView+save+render）。
  kwTimer = setTimeout(() => {
    kwTimer = null;
    quiz.setKeyword(kwInput.value);
  }, 0);
}
function clearKw() {
  kwInput.value = '';
  quiz.setKeyword('');
  const el = typeof document !== 'undefined' ? document.getElementById('kw') : null;
  if (el) el.focus();
}
function openUiFromMenu() {
  quiz.closePcSettings();
  quiz.uiAction('open');
}
function openRecordFromMenu() {
  quiz.closePcSettings();
  quiz.openRecordModal();
}

// 刷题行为设置：答对移出错题集 / 填空判定模式 / 自动备份开关与间隔。
const dropWrong = computed({
  get: () => progress.dropWrongOnCorrect,
  set: v => quiz.setDropWrongOnCorrect(v),
});
const answerModeSel = computed({
  get: () => progress.answerMode,
  set: v => quiz.setAnswerMode(v),
});
const autoSync = computed({
  get: () => !(quiz.st.sync && quiz.st.sync.auto === false),
  set: v => quiz.setAutoSync(v),
});
const syncEvery = computed({
  get: () => String((quiz.st.sync && quiz.st.sync.everyMin) || 5),
  set: v => quiz.setSyncEvery(Number(v) || 5),
});
</script>
