<template>
  <div
    id="jumpModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="jumpTitle"
    :hidden="ui.modal !== 'jump'"
    @click.self="quiz.closeJumpModal()"
  >
    <div class="modal jump-modal">
      <div class="modal-head">
        <h2 id="jumpTitle">题号跳转</h2>
        <button type="button" id="jumpClose" data-j="close" title="关闭" aria-label="关闭题号跳转" @click="quiz.closeJumpModal()">×</button>
      </div>
      <p id="jumpNote" class="help-note">{{ view.note }}</p>
      <div
        id="jumpTypes"
        class="jump-types"
        role="group"
        aria-label="题型筛选（多选，不选=全部）"
        :hidden="!view.pillsVisible"
        v-html="view.pills"
        @click="onJumpClick"
      ></div>
      <div class="jump-legend" id="jumpLegend" aria-hidden="true" v-html="view.legend"></div>
      <div id="jumpGrid" class="jump-grid" role="group" aria-label="题号网格" v-html="view.grid" @click="onJumpClick"></div>
      <div id="jumpPager" class="jump-pager" :hidden="!view.pagerVisible" v-html="view.pager" @click="onJumpClick"></div>
      <div class="modal-bar">
        <button type="button" class="primary" data-j="close" @click="quiz.closeJumpModal()">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 题号跳转弹窗：网格 / 题型胶囊 / 分页定位条都用 render.js 生成的 HTML，
// 点击统一委托给 quiz.jumpClick（题号 → 跳转，胶囊 → 过滤，分页 → 换屏）。
import { computed } from 'vue';
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';

const quiz = useQuizStore();
const ui = useUiStore();
const view = computed(() => quiz.jumpView);

function onJumpClick(e) {
  const t = e.target && e.target.closest ? e.target.closest('[data-jump-idx],[data-jt],[data-jp]') : null;
  if (!t) return;
  const input = typeof document !== 'undefined' ? document.getElementById('jumpGoto') : null;
  quiz.jumpClick(t, input && input.value);
}
</script>
