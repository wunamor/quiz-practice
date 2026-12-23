<template>
  <div id="box" v-html="quiz.boxHtml" @click="onClick" @input="onInput"></div>
</template>

<script setup>
// 刷题 / 背题题卡容器：卡片 HTML 由 utils/render.js 生成（保持旧 DOM 结构与类名），
// 点击与草稿输入统一委托给 store，避免为每个选项单独绑事件。
import { useQuizStore } from '../stores/quiz.js';

const quiz = useQuizStore();

function onClick(e) { quiz.boxClick(e.target); }
function onInput(e) { quiz.boxInput(e.target); }
</script>
