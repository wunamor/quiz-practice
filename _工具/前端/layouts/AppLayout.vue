<template>
  <div class="app-layout">
    <header>
      <slot name="topbar" />
      <div class="prog" data-ui="progress">
        <i id="prog" :style="{ width: quiz.progWidth }"></i>
      </div>
    </header>
    <div
      id="cloudToast"
      class="cloud-toast"
      :class="ui.toast.cls"
      role="status"
      aria-live="polite"
      :hidden="!ui.toastVisible"
    >{{ ui.toast.text }}</div>
    <div id="panelMask" class="panel-mask" :hidden="!ui.panelOpen" @click="quiz.closePanel()"></div>
    <main>
      <slot />
    </main>
    <slot name="overlays" />
  </div>
</template>

<script setup>
// 页面骨架：sticky 顶栏 + 进度条 + 轻提示 + 抽屉遮罩 + 主内容 + 弹窗层。
// DOM 层级与旧 quiz_spa_template.html 保持一致，legacy.css 的选择器（.topbar>.brand 等）才能命中。
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';

const quiz = useQuizStore();
const ui = useUiStore();
</script>
