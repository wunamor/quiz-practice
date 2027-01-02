<template>
  <div
    id="statsModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="statsTitle"
    :hidden="ui.modal !== 'stats'"
    @click.self="ui.closeStatsModal()"
  >
    <div class="modal stats-modal">
      <div class="modal-head">
        <h2 id="statsTitle">学习统计</h2>
        <button type="button" id="statsClose" data-st="close" title="关闭" aria-label="关闭学习统计" @click="ui.closeStatsModal()">×</button>
      </div>
      <div id="statsBody">
        <div class="stats-overview">
          <div v-for="card in overviewCards" :key="card.label" class="stats-ov"><span class="stat">{{ card.label }}</span><b>{{ card.value }}</b></div>
        </div>
        <template v-if="tags.chapterStats.length">
          <div class="chapter-stats-head"><b>按章节正确率</b><span class="stat">做对题数 ÷ 已练题数（仅统计已作答题目）</span></div>
          <div class="chapter-stats-grid">
            <div
              v-for="s in tags.chapterStats"
              :key="s.key"
              class="chapter-stat"
              :class="{ active: tags.selectedChapters.includes(s.key) }"
              :data-chapter="s.key"
              :data-total="s.total"
              :data-practiced="s.practiced"
              :data-correct="s.correct"
              :data-rate="s.rate === null ? '' : s.rate"
            >
              <div class="cs-top"><span class="cs-name">{{ s.name }}</span></div>
              <div class="cs-bottom"><span class="cs-num">共 {{ s.total }} 题 · 已练 {{ s.practiced }} · 做对 {{ s.correct }}</span><span class="cs-rate" :class="{ none: s.rate === null }">{{ s.rate === null ? '—' : s.rate + '%' }}</span></div>
            </div>
          </div>
        </template>
        <p v-else class="help-note">当前科目暂无考纲标签统计，以上为总体进度。</p>
      </div>
    </div>
  </div>
</template>

<script setup>
// 学习统计弹窗：总览 + 按章节正确率直接由 Vue 模板渲染（结构、类名与旧 statsBodyHtml 对齐）。
// 展示数据直连 tags store，弹窗开关直连 ui store，避免经 quiz 核心门面转发。
import { computed } from 'vue';
import { useTagsStore } from '../stores/tags.js';
import { useUiStore } from '../stores/ui.js';

const tags = useTagsStore();
const ui = useUiStore();
// 顶部五张总览卡：文案与格式保持旧模板口径（无作答时正确率显示破折号）。
const overviewCards = computed(() => {
  const o = tags.statsOverview;
  return [
    { label: '总题数', value: String(o.total) },
    { label: '已练', value: String(o.practiced) },
    { label: '做对', value: String(o.correct) },
    { label: '正确率', value: o.rate === null ? '—' : o.rate + '%' },
    { label: '错题集', value: String(o.wrong) },
  ];
});
</script>
