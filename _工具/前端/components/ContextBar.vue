<template>
  <div id="context" class="context" v-html="quiz.contextHtml"></div>
</template>

<script setup>
// 顶部上下文行：集合徽章 + 模式徽章 + 筛选明细（HTML 由 utils/render.js 生成，保持旧 DOM 结构）。
// 手机端由 legacy.css 隐藏 #context，桌面端显示；组件本身不做条件渲染，避免布局跳动。
import { useQuizStore } from '../stores/quiz.js';

const quiz = useQuizStore();
</script>
