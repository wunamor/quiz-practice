<template>
  <div id="box" v-html="quiz.boxHtml" @click="onClick" @input="onInput"></div>
</template>

<script setup>
// 全真模考题卡容器：与 QuestionPanel 同一个 #box 位置，但交互走模考分发（选项 data-e-k、按钮 data-e）。
import { useQuizStore } from '../stores/quiz.js';

const quiz = useQuizStore();

function onClick(e) { quiz.boxClick(e.target); }
function onInput(e) { quiz.boxInput(e.target); }
</script>
