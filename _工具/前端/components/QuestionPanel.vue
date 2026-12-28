<template>
  <div id="box">
    <div v-if="v.kind === 'status'" class="card empty">{{ v.message }}</div>

    <div v-else-if="v.kind === 'bankError'" class="card empty">
      {{ v.message }}
      <div class="bar" style="justify-content:center">
        <button type="button" data-a="retry" @click="quiz.retryBank()">重试加载</button>
      </div>
    </div>

    <div v-else-if="v.kind === 'empty'" class="card empty">
      <template v-for="(line, i) in v.lines" :key="i"><br v-if="i > 0">{{ line }}</template>
    </div>

    <div v-else-if="v.kind === 'done'" class="card empty done-card" data-ui="doneCard">
      <b>{{ v.title }}</b>
      <div class="stat" data-done-note>
        <template v-for="(line, i) in v.lines" :key="i"><br v-if="i > 0">{{ line }}</template>
      </div>
      <div class="stat" data-done-stats>{{ v.stats }}</div>
      <div class="bar" style="justify-content:center">
        <button type="button" data-a="done-wrong" @click="quiz.setCollection('wrong')">去错题集</button>
        <button type="button" data-a="done-all" @click="quiz.setCollection('all')">切到全部题目</button>
        <button type="button" data-a="done-again" @click="onDoneAgain">再刷一轮</button>
      </div>
    </div>

    <template v-else-if="v.kind === 'question'">
      <div :key="'q-' + v.id" class="card" :data-id="v.id">
        <div class="card-head">
          <span class="qhead-badges"><span class="qtype-badge" :data-qtype="v.type">{{ v.badge }}</span></span>
          <span v-if="v.tags.length" class="q-tags" data-ui="cardTags">
            <span
              v-for="t in v.tags"
              :key="t.kind + ':' + t.key"
              :class="'tag ' + t.kind"
              :data-tag-chapter="t.kind === 'chapter' ? t.key : null"
              :data-tag-point="t.kind === 'point' ? t.key : null"
            >{{ t.name }}</span>
          </span>
          <span class="qhead-ops">
            <button
              type="button"
              class="qpos-btn"
              data-a="jump"
              title="点击打开题号跳转网格"
              :aria-label="'第 ' + v.pos + ' / ' + v.total + ' 题，点击打开题号跳转'"
              @click="quiz.openJumpModal()"
            ><span>{{ v.pos }} / {{ v.total }} 题</span><span class="qpos-icon" aria-hidden="true">▦</span></button>
            <button
              v-if="!v.mem && v.inWrong"
              type="button"
              class="star-btn starred qhead-star"
              data-a="master"
              aria-pressed="true"
              title="点击移出错题集（S）"
              aria-label="移出错题集"
              @click="onMainAction('master')"
            >★</button>
            <button
              v-else-if="!v.mem"
              type="button"
              class="star-btn qhead-star"
              data-a="star"
              aria-pressed="false"
              title="点击加入错题集（S）"
              aria-label="加入错题集"
              @click="onMainAction('star')"
            >☆</button>
          </span>
        </div>
        <div class="card-tags card-meta" data-ui="cardTags">
          <span v-for="(m, i) in v.metaTags" :key="i" :class="m.cls">{{ m.text }}</span>
        </div>
        <div class="stem rich-text"><RichText :blocks="v.stemBlocks" /></div>
        <template v-if="v.options.length">
          <div
            v-for="o in v.options"
            :key="o.key"
            :class="o.cls"
            :data-k="o.key"
            @click="onOptionClick(o.key)"
          ><span class="k">{{ o.key }}</span><span class="opt-text rich-text"><RichText :inline="o.text" /></span></div>
        </template>
        <textarea
          v-else-if="v.note"
          ref="noteInput"
          :value="v.note.draft"
          :readonly="v.note.readonly"
          :aria-readonly="v.note.readonly ? 'true' : null"
          :placeholder="v.note.placeholder"
          aria-label="作答草稿"
          :data-note="v.note.id"
          @input="onNoteInput"
        ></textarea>
        <div v-if="v.verdict" :class="v.verdict.cls" data-ui="verdict">{{ v.verdict.main }}<span>{{ v.verdict.detail }}</span></div>
        <div v-if="v.matchHint" :class="v.matchHint.cls" data-ui="matchHint">{{ v.matchHint.text }}</div>
        <div v-if="v.lockedBar" class="bar"><span class="stat">本题已判定，翻题后可重做</span></div>
        <div class="ans" :style="{ display: v.ans.visible ? 'block' : 'none' }">
          <div class="ans-answer"><b>答案：</b><RichText :inline="v.ans.answerInline" /></div>
          <div v-if="v.ans.explain" class="ans-explain" data-ui="explain"><span class="stat">解析{{ v.ans.explainSourceText }}：</span><RichText :blocks="v.ans.explain" /></div>
          <div class="ans-source" data-ui="source"><span class="stat">来源：{{ v.ans.sources }}</span></div>
          <div v-if="v.ans.note" class="ans-note" data-ui="answerNote"><span class="stat">{{ v.ans.note }}</span></div>
        </div>
        <div class="card-footer" data-ui="actions">
          <button type="button" class="nav-btn ghost" data-a="prev" title="上一题（←）" @click="quiz.prev()"><span>上一题</span><span class="kbd-hint">←</span></button>
          <div v-if="v.mainButtons.length" class="action-main">
            <button
              v-for="b in v.mainButtons"
              :key="b.action"
              type="button"
              :class="b.cls"
              :data-a="b.action"
              :aria-pressed="b.pressed"
              :title="b.title"
              @click="onMainAction(b.action)"
            >{{ b.label }}<span v-if="b.kbd" class="kbd-hint">{{ b.kbd }}</span></button>
          </div>
          <button type="button" :class="v.nextCls" data-a="next" title="下一题（→）" @click="quiz.next()"><span>下一题</span><span class="kbd-hint">→</span></button>
        </div>
      </div>
      <div class="q-dock" data-ui="actions" aria-label="底部操作栏">
        <button type="button" class="nav-btn ghost" data-a="prev" title="上一题（←）" @click="quiz.prev()"><span>上一题</span><span class="kbd-hint">←</span></button>
        <button type="button" class="nav-jump" data-a="jump" title="打开题号跳转网格" @click="quiz.openJumpModal()">题号</button>
        <button type="button" :class="v.nextCls" data-a="next" title="下一题（→）" @click="quiz.next()"><span>下一题</span><span class="kbd-hint">→</span></button>
      </div>
      <div v-if="v.moreError" class="card pager-note">
        下一页加载失败：{{ v.moreError.message }}
        <button type="button" data-a="retry-more" @click="quiz.retryMore()">重试加载下一页</button>
      </div>
    </template>
  </div>
</template>

<script setup>
// 刷题 / 背题题卡容器：依据 view.boxView 结构化视图模型模板渲染，事件直接绑定组件方法。
// 草稿输入框绑定渲染快照 :value="v.note.draft"，输入事件只写 st.notes 不改 boxView，避免打字重绘丢光标。
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import RichText from './RichText.vue';
import { useQuizStore } from '../stores/quiz.js';
import { useViewStore } from '../stores/view.js';

const quiz = useQuizStore();
const view = useViewStore();
const v = computed(() => view.boxView || { kind: 'none' });
const noteInput = ref(null);

function focusDraftIfNeeded() {
  nextTick(() => view.applyAutoFocus(noteInput.value));
}

watch(() => view.focusTick, focusDraftIfNeeded);
onMounted(() => {
  if (view.boxView && view.boxView.kind === 'question' && view.focusId === view.boxView.id) {
    focusDraftIfNeeded();
  }
});

function onOptionClick(key) {
  if (quiz.st.mode !== 'mem') quiz.chooseKey(key);
}

function onNoteInput(e) {
  quiz.syncNoteInput(e.target);
}

// 完成卡「再刷一轮」：不直接重置，先复用重置确认弹窗（按当前集合预选范围）。
function onDoneAgain() {
  quiz.openDoneAgainModal();
}

function onMainAction(action) {
  const q = quiz.currentQuestion;
  if (!q) return;
  if (action === 'reveal') quiz.toggleReveal(q);
  else if (action === 'check-blank') quiz.judgeBlank(q, quiz.st.notes[q.id] || '');
  else if (action === 'submit') { if (q.type === 'multi') quiz.judge(quiz.st.picks[q.id] || []); }
  else if (action === 'self-ok') quiz.markByKey(true);
  else if (action === 'self-no') quiz.markByKey(false);
  else if (action === 'master') quiz.markMastered(q);
  else if (action === 'star') quiz.markStar(q);
}
</script>
