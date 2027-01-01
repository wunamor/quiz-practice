<template>
  <div id="box">
    <div v-if="v.kind === 'examStatus'" class="card empty">
      {{ v.message }}
      <div v-if="v.actions && v.actions.length" class="bar" style="justify-content:center">
        <button
          v-for="btn in v.actions"
          :key="btn.action"
          type="button"
          :data-e="btn.action"
          @click="onStatusAction(btn.action)"
        >{{ btn.label }}</button>
      </div>
    </div>

    <template v-else-if="v.kind === 'exam'">
      <div class="card">
        <div class="card-head">
          <span class="qhead-badges"><span class="qtype-badge" :data-qtype="v.type">{{ v.badge }}</span></span>
          <span class="qhead-ops">
            <button
              type="button"
              class="qpos-btn"
              data-e="jump"
              title="点击打开题号跳转网格"
              :aria-label="'第 ' + v.pos + ' / ' + v.total + ' 题，点击打开题号跳转'"
              @click="quiz.openJumpModal()"
            ><span>{{ v.pos }} / {{ v.total }} 题</span><span class="qpos-icon" aria-hidden="true">▦</span></button>
          </span>
        </div>
        <div v-if="v.tags.length" class="card-tags" data-ui="cardTags">
          <span
            v-for="t in v.tags"
            :key="t.kind + ':' + t.key"
            :class="'tag ' + t.kind"
            :data-tag-chapter="t.kind === 'chapter' ? t.key : null"
            :data-tag-point="t.kind === 'point' ? t.key : null"
          >{{ t.name }}</span>
        </div>
        <div class="stem rich-text"><MarkdownView :content="v.stemText" variant="compact" /></div>
        <div
          v-for="o in v.options"
          :key="o.key"
          :class="o.cls"
          :data-e-k="o.key"
          :data-e-id="v.id"
          @click="onPick(v.id, o.key)"
        ><span class="k">{{ o.key }}</span><span class="opt-text rich-text"><MarkdownView :content="o.rawText" variant="inline" /></span></div>
      </div>
      <div class="card-footer exam-actions" data-ui="actions">
        <button type="button" class="nav-btn ghost" data-e="prev" title="上一题（←）" @click="quiz.examMove(-1)">← 上一题</button>
        <div class="action-main">
          <button type="button" class="exam-submit-btn" data-e="submit" title="交卷并批改（Space / Enter）" @click="quiz.requestExamSubmit()">交卷并批改</button>
        </div>
        <button type="button" class="nav-btn primary" data-e="next" title="下一题（→）" @click="quiz.examMove(1)">下一题 →</button>
      </div>
      <div class="q-dock" data-ui="actions" aria-label="底部操作栏">
        <button type="button" class="nav-btn ghost" data-e="prev" title="上一题（←）" @click="quiz.examMove(-1)">← 上一题</button>
        <button type="button" class="nav-jump" data-e="jump" title="打开题号跳转网格" @click="quiz.openJumpModal()">题号</button>
        <button type="button" class="nav-btn primary" data-e="next" title="下一题（→）" @click="quiz.examMove(1)">下一题 →</button>
      </div>
      <div class="hint" data-ui="shortcutHint">⌨ <kbd>A</kbd>~<kbd>D</kbd>/<kbd>1</kbd>~<kbd>6</kbd> 选项（单选、判断选完自动跳下一题）· <kbd>←</kbd><kbd>→</kbd> 翻题 · <kbd>Enter</kbd> 交卷</div>
    </template>

    <template v-else-if="v.kind === 'examResult'">
      <div class="card">
        <b>{{ v.headText }}</b>
        <div class="stat">用时 {{ v.minutes }} 分钟。阅读程序等主观题不计入自动判分，请另按复习指南手写练习。</div>
        <div class="bar">
          <button type="button" data-e="again" @click="quiz.afterExamAgain()">再来一轮</button>
          <button type="button" data-e="mem" @click="quiz.afterExamMem()">背题看</button>
          <button type="button" data-e="wrong" @click="quiz.afterExamWrong()">📕 去看错题集合</button>
        </div>
      </div>
      <div v-for="r in v.rows" :key="r.id" class="card">
        <span class="tag">{{ r.typeLabel }}</span> {{ r.no }}. <MarkdownView :content="r.stemText" variant="compact" />
        <div class="ans">
          <b>你的答案：{{ r.pDisp || '（未作答）' }}</b>　<b>正确：{{ r.ansDisp }}</b>
          <span v-if="r.ok" style="color:var(--ok)">✔</span><span v-else style="color:var(--no)">✘</span><br>
          <MarkdownView :content="r.optsText" variant="compact" />
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
// 全真模考题卡容器：依据 view.boxView 结构化视图模型模板渲染，事件直接绑定组件方法，不再走 store 委托。
import { computed } from 'vue';
import MarkdownView from './MarkdownView.vue';
import { useQuizStore } from '../stores/quiz.js';
import { useViewStore } from '../stores/view.js';

const quiz = useQuizStore();
const view = useViewStore();
const v = computed(() => view.boxView || { kind: 'none' });

function onPick(id, key) {
  quiz.examPick(quiz.examQuestions[id], key);
}

function onStatusAction(action) {
  if (action === 'retry-exam') quiz.retryExam();
  else if (action === 'retry-restore') quiz.retryExamRestore();
  else if (action === 'restart-exam') quiz.restartExam();
}
</script>
