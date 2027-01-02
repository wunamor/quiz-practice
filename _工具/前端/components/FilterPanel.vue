<template>
  <div id="filterFold" class="filter-fold" :hidden="!filters.filterOpen">
    <div class="controls">
      <div class="types" id="types" data-ui="types" role="group" aria-label="题型（可多选，不选=全部）">
        <span class="ctl-label">题型（多选，不选=全部）</span>
        <label v-for="([value, label]) in typeDefs" :key="value" class="chk">
          <input
            type="checkbox"
            class="type-cb"
            :value="value"
            :checked="(progress.st.types || []).includes(value)"
            @change="quiz.setTypeChecked(value, $event.target.checked)"
          ><span>{{ label }} <em data-type-count="value">{{ bank.typeCountsPending ? '…' : (bank.currentTypeCounts[value] || 0) }}</em></span>
        </label>
      </div>
      <div class="right-ctls">
        <label data-ui="collection">题目集合
          <select id="collection" aria-label="题目集合" :value="progress.st.collection" @change="quiz.setCollection($event.target.value)">
            <option value="all">全部题目</option>
            <option value="remain">剩余题</option>
            <option value="wrong">错题</option>
            <option value="wrongRemain">剩余错题</option>
            <option v-if="ENABLE_HOT_COLLECTION" value="hot">高频题</option>
          </select>
        </label>
        <label data-ui="mode">模式
          <select id="mode" aria-label="刷题模式" :value="progress.st.mode" @change="onModeChange">
            <option value="mem">背题模式（只看答案）</option>
            <option value="quiz">刷题模式</option>
            <option v-if="ENABLE_EXAM_MODE" value="exam">全真模考</option>
          </select>
        </label>
        <label data-ui="order">顺序
          <select id="order" aria-label="题目顺序" :value="progress.st.order" @change="quiz.setOrder($event.target.value)">
            <option value="seq">按题库顺序</option>
            <option value="rand">随机顺序</option>
          </select>
        </label>
        <label id="sortWrap" data-ui="sort" :hidden="!sortWrapVisible">排序
          <select id="sort" aria-label="错题排序" :value="progress.st.wrongSort" @change="quiz.setWrongSort($event.target.value)">
            <option value="wrong">错误次数 ↓</option>
            <option value="rate">错误率 ↓</option>
            <option value="recent">最近做错</option>
            <option value="id">题号顺序</option>
          </select>
        </label>
        <div class="shuffle-wrap" data-ui="shuffle">
          <span class="shuffle-label" aria-hidden="true">&nbsp;</span>
          <button id="shuffle" type="button" title="重新随机排列" @click="onShuffle">重排</button>
        </div>
      </div>
      <div id="tagFilter" class="tag-filter" :hidden="!tags.tagFilterVisible">
        <label class="chapter-select-wrap" title="按章节筛选（可多选，不选=全部）">章节
          <SelectDropdown
            control-id="chapter"
            multiple
            aria-label="章节筛选"
            :model-value="tags.selectedChapters"
            :options="chapterDropdownOptions"
            placeholder="全部章节"
            :max-visible-tags="1"
            searchable="auto"
            panel-min-width="280px"
            panel-max-width="380px"
            search-placeholder="搜索章节…"
            @update:model-value="tags.setChapters($event)"
          />
        </label>
        <label class="point-select-wrap" title="按知识点筛选（可多选，不选=全部）">知识点
          <SelectDropdown
            control-id="pointSelect"
            multiple
            aria-label="知识点筛选"
            :model-value="selectedPointGroupKeys"
            :options="pointDropdownOptions"
            placeholder="全部知识点"
            :max-visible-tags="1"
            searchable="auto"
            panel-min-width="300px"
            panel-max-width="440px"
            search-placeholder="搜索知识点或章节…"
            @update:model-value="onPointDropdownChange"
          />
        </label>
      </div>
    </div>
    <div class="filter-actions">
      <button type="button" id="filterDone" class="primary" data-f="close" @click="ui.filterBarAction('close')">开始刷题 / 收起</button>
    </div>
  </div>
</template>

<script setup>
// 筛选面板：仅保留纯筛选条件（题型胶囊、集合/模式/顺序/排序、考纲章节与知识点多选下拉）。
// 刷题偏好、错题间隔重练与自动备份已独立至 PracticeSettingsDialog。
import { computed } from 'vue';
import SelectDropdown from './SelectDropdown.vue';
import { ENABLE_EXAM_MODE, ENABLE_HOT_COLLECTION, TYPE_DEFS } from '../utils/constants.js';
import { useQuizStore } from '../stores/quiz.js';
import { useFiltersStore } from '../stores/filters.js';
import { useProgressStore } from '../stores/progress.js';
import { useTagsStore } from '../stores/tags.js';
import { useBankStore } from '../stores/bank.js';
import { useUiStore } from '../stores/ui.js';
import { getCollectionPolicy } from '../domain/collections.js';

const quiz = useQuizStore();
const filters = useFiltersStore();
const progress = useProgressStore();
const tags = useTagsStore();
const bank = useBankStore();
const ui = useUiStore();

const typeDefs = TYPE_DEFS;
const chapterDropdownOptions = computed(() => tags.chapters.map(c => ({ value: c.key, label: c.name })));
// 知识点多选下拉选项：按同名合并分组，副文案带上所属章节名称以支持跨字段搜索。
const pointDropdownOptions = computed(() => {
  const g = tags.pointGroups;
  const list = Array.isArray(g.allGroups) ? g.allGroups : [];
  const chByKey = g.chByKey || new Map();
  return list.map(item => ({
    value: item.keys.join(','),
    label: item.name,
    desc: item.chapters.map(ch => chByKey.get(ch) || ch).filter(Boolean).join(' / '),
  }));
});
const selectedPointGroupKeys = computed(() => {
  const selected = new Set(Array.isArray(progress.st.points) ? progress.st.points : []);
  if (!selected.size) return [];
  const list = Array.isArray(tags.pointGroups.allGroups) ? tags.pointGroups.allGroups : [];
  return list
    .filter(item => item.keys.every(k => selected.has(k)))
    .map(item => item.keys.join(','));
});
function onPointDropdownChange(groupVals) {
  const flatKeys = [];
  (Array.isArray(groupVals) ? groupVals : []).forEach(v => {
    String(v || '').split(',').map(s => s.trim()).filter(Boolean).forEach(k => flatKeys.push(k));
  });
  tags.setPoints(flatKeys);
}
// 错题排序只在启用 wrongSort 的错题集合且非随机顺序下显示；随机顺序时隐藏，避免与「随机顺序」语义冲突。
const sortWrapVisible = computed(() =>
  getCollectionPolicy(progress.st.collection).useWrongSort && progress.st.order !== 'rand'
);

// 模式切换：确认弹窗打开时把下拉恢复到当前模式（与旧模板 openModeModal 里的回填一致）。
function onModeChange(e) {
  const next = e.target.value;
  const ok = quiz.requestModeSwitch(next);
  if (!ok) e.target.value = progress.st.mode;
}
function onShuffle() {
  const sel = document.getElementById('order');
  if (sel) sel.value = 'rand';
  quiz.shuffle();
}
</script>
