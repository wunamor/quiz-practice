<template>
  <div
    id="shortCheckModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="shortCheckTitle"
    :hidden="ui.modal !== 'short-check'"
    @click.self="ui.closeShortCheckModal()"
  >
    <div class="modal short-check-modal">
      <div class="modal-head">
        <h2 id="shortCheckTitle">各科目简答题对照配置</h2>
        <button type="button" id="shortCheckClose" title="关闭" aria-label="关闭各科目简答题对照配置" @click="ui.closeShortCheckModal()">×</button>
      </div>
      <div class="short-check-toolbar">
        <input
          id="shortCheckSearch"
          v-model="keyword"
          type="search"
          autocomplete="off"
          placeholder="搜索科目…"
          aria-label="搜索科目"
        >
        <div class="short-check-batch">
          <button type="button" data-batch="off" @click="applyBatch('off')">全部关闭</button>
          <button type="button" data-batch="loose" @click="applyBatch('loose')">全部宽松</button>
          <button type="button" data-batch="strict" @click="applyBatch('strict')">全部严格</button>
        </div>
      </div>
      <div class="short-check-table-wrap">
        <table class="short-check-table">
          <thead>
            <tr>
              <th>科目名称</th>
              <th>自动对照模式</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in filteredSubjects" :key="s.key" :data-subject-row="s.key">
              <td class="short-check-name">
                <span>{{ s.name }}</span>
                <span v-if="s.key === catalog.activeKey" class="tag ok short-check-current">当前</span>
              </td>
              <td class="short-check-ops">
                <div class="short-check-seg" role="radiogroup" :aria-label="s.name + ' 简答题自动对照模式'">
                  <button
                    v-for="opt in modeOptions"
                    :key="opt.value"
                    type="button"
                    role="radio"
                    class="short-check-btn"
                    :class="{ 'is-active': modeOf(s) === opt.value }"
                    :aria-checked="modeOf(s) === opt.value ? 'true' : 'false'"
                    :data-subject-key="s.key"
                    :data-mode="opt.value"
                    @click="setMode(s.key, opt.value)"
                  >{{ opt.label }}</button>
                </div>
              </td>
            </tr>
            <tr v-if="!filteredSubjects.length">
              <td colspan="2" class="short-check-empty">无匹配科目</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="modal-bar">
        <button type="button" class="primary" @click="ui.closeShortCheckModal()">完成</button>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * 各科目简答/填空自动对照集中管理弹窗（两列表格 + 搜索过滤 + 批量快捷设置）。
 * 数据读写统一走 global-settings.shortAnswerCheckBySubject，与当前科目下拉框实时双向同步。
 */
import { computed, ref } from 'vue';
import { QuizCore } from '../utils/storage/core.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useProgressStore } from '../stores/progress.js';
import { useQuizStore } from '../stores/quiz.js';
import { useSettingsStore } from '../stores/settings.js';
import { useUiStore } from '../stores/ui.js';

const modeOptions = [
  { value: 'off', label: '关闭' },
  { value: 'loose', label: '宽松' },
  { value: 'strict', label: '严格' },
];

const catalog = useCatalogStore();
const progress = useProgressStore();
const quiz = useQuizStore();
const settings = useSettingsStore();
const ui = useUiStore();

const keyword = ref('');

const subjects = computed(() => (
  Array.isArray(catalog.subjects) ? catalog.subjects : []
));

const filteredSubjects = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return subjects.value;
  return subjects.value.filter(s => (
    String(s.name || '').toLowerCase().includes(kw)
    || String(s.key || '').toLowerCase().includes(kw)
  ));
});

function modeOf(subject) {
  const key = subject && subject.key ? subject.key : '';
  const name = subject && subject.name ? subject.name : '';
  const rt = key && catalog.getRuntime ? catalog.getRuntime(key) : null;
  const subjectOpts = key === catalog.activeKey
    ? progress.st.opts
    : (rt && rt.st ? rt.st.opts : null);
  return QuizCore.resolveShortAnswerCheckMode(
    key,
    name,
    settings.data.shortAnswerCheckBySubject,
    subjectOpts,
  );
}

function setMode(subjectKey, mode) {
  quiz.setSubjectShortAnswerCheckMode(subjectKey, mode);
}

function applyBatch(mode) {
  const keys = filteredSubjects.value.map(s => s.key).filter(Boolean);
  if (!keys.length) return;
  quiz.setAllSubjectsShortAnswerCheckMode(keys, mode);
}
</script>
