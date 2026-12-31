<template>
  <div class="topbar">
    <div class="brand">
      <LogoIcon :size="24" />
      <h1 id="appTitle">{{ titleText }}</h1>
      <label id="subjectWrap" class="subject-wrap" title="切换科目（局部刷新，不重载页面）">
        <span class="subject-label">科目</span>
        <select id="subject" aria-label="选择科目" :value="quiz.activeKey" @change="onSubject">
          <option v-for="s in catalog.subjects" :key="s.key" :value="s.key">{{ s.name }}</option>
        </select>
      </label>
      <button
        v-if="ENABLE_EXAM_MODE"
        type="button"
        id="examSubmitTop"
        class="exam-submit-btn"
        data-e="submit"
        aria-label="交卷并批改"
        :hidden="!quiz.examTopVisible"
        @click="quiz.requestExamSubmit()"
      >交卷</button>
      <button
        type="button"
        id="panelToggle"
        class="panel-toggle"
        data-p="toggle"
        aria-controls="settingsPanel"
        :aria-expanded="ui.panelOpen ? 'true' : 'false'"
        :aria-label="ui.panelOpen ? '关闭设置' : '打开设置'"
        title="设置"
        @click="quiz.panelAction('toggle')"
      ><GearIcon :size="21" /></button>
    </div>
    <div id="filterBar" class="filter-bar">
      <div class="filter-summary" aria-live="polite">
        <span class="filter-sum-icon" aria-hidden="true">⚙</span>
        <span id="filterSummary" :title="summary">{{ summary || '筛选加载中…' }}</span>
      </div>
      <button
        type="button"
        id="filterToggle"
        class="filter-toggle-btn"
        data-f="toggle"
        aria-controls="filterFold"
        :aria-expanded="filters.filterOpen ? 'true' : 'false'"
        @click="quiz.filterBarAction('toggle')"
      >{{ filters.filterOpen ? '收起筛选 ▴' : '展开筛选 ▾' }}</button>
    </div>
    <SettingsPanel />
  </div>
</template>

<script setup>
// 顶栏：科目切换、模考交卷入口、移动端抽屉开关、筛选摘要与设置区。
import GearIcon from './GearIcon.vue';
import LogoIcon from './LogoIcon.vue';
import SettingsPanel from './SettingsPanel.vue';
import { computed } from 'vue';
import { ENABLE_EXAM_MODE } from '../utils/constants.js';
import { useQuizStore } from '../stores/quiz.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useUiStore } from '../stores/ui.js';
import { useFiltersStore } from '../stores/filters.js';

const quiz = useQuizStore();
const catalog = useCatalogStore();
const ui = useUiStore();
const filters = useFiltersStore();

const titleText = computed(() => (quiz.subject ? quiz.subject.name + ' · 期末刷题' : '期末刷题'));
const summary = computed(() => quiz.filterSummaryText);

function onSubject(e) {
  const ok = quiz.switchSubject(e.target.value, { history: true });
  if (!ok) e.target.value = quiz.activeKey;
}
</script>
