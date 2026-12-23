<template>
  <div
    id="statsModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="statsTitle"
    :hidden="ui.modal !== 'stats'"
    @click.self="quiz.closeStatsModal()"
  >
    <div class="modal stats-modal">
      <div class="modal-head">
        <h2 id="statsTitle">学习统计</h2>
        <button type="button" id="statsClose" data-st="close" title="关闭" aria-label="关闭学习统计" @click="quiz.closeStatsModal()">×</button>
      </div>
      <div id="statsBody" v-html="quiz.statsHtml"></div>
    </div>
  </div>
</template>

<script setup>
// 学习统计弹窗：总览 + 按章节正确率（HTML 由 utils/render.js 生成，与旧模板同结构）。
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';

const quiz = useQuizStore();
const ui = useUiStore();
</script>
