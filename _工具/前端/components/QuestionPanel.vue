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
      <div :key="'q-' + v.id" class="card" :data-id="v.id" :data-subject="v.subjectKey || null">
        <div class="card-head">
          <span class="qhead-badges">
            <span class="qtype-badge" :data-qtype="v.type">{{ v.badge }}</span>
            <span v-if="v.requeueTarget > 0" class="tag hot requeue-badge" data-ui="requeueBadge">↺ {{ v.requeueLevel > 0 ? '巩固 ' : '重练 ' }}{{ v.requeueLevel }}/{{ v.requeueTarget }}</span>
          </span>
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
          <button
            type="button"
            class="ai-ask-btn qhead-ai-btn"
            :class="{ 'is-streaming': isAiStreaming }"
            data-a="ask-ai"
            :title="isAiStreaming ? 'AI 正在后台生成当前题回答（点击查看，Q）' : '向 AI 提问当前题目（Q）'"
            :aria-label="isAiStreaming ? 'AI 正在后台生成当前题回答' : '向 AI 提问当前题目'"
            @click="onAskAi(false)"
          ><span v-if="isAiStreaming" class="ai-ask-dot" aria-hidden="true"></span><span>{{ isAiStreaming ? '生成中' : '问 AI' }}</span><span class="kbd-hint">Q</span></button>
        </div>
        <div class="card-tags card-meta" data-ui="cardTags">
          <span v-for="(m, i) in v.metaTags" :key="i" :class="m.cls">{{ m.text }}</span>
        </div>
        <div class="stem rich-text" :class="{ 'has-speak': !!v.stemSpeech }"><span class="speak-row-text"><MarkdownView :content="v.stemText" variant="compact" /></span><button
            v-if="v.stemSpeech"
            type="button"
            class="speak-btn"
            :class="{ 'is-playing': isSpeaking('stem:' + v.id) }"
            :aria-pressed="isSpeaking('stem:' + v.id) ? 'true' : 'false'"
            :title="isSpeaking('stem:' + v.id) ? '停止朗读' : '朗读完整句子（美音）'"
            :aria-label="isSpeaking('stem:' + v.id) ? '停止朗读' : '朗读完整句子'"
            data-a="speak-stem"
            @click.stop="onSpeak('stem:' + v.id, v.stemSpeech)"
          ><svg v-if="isSpeaking('stem:' + v.id)" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect fill="currentColor" x="6" y="6" width="12" height="12" rx="2"/></svg><svg v-else viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54z"/></svg></button></div>
        <template v-if="v.options.length">
          <div
            v-for="o in v.options"
            :key="o.key"
            :class="o.cls"
            :data-k="o.key"
            @click="onOptionClick(o.key)"
          ><span class="k">{{ o.key }}</span><span class="opt-text rich-text"><MarkdownView :content="o.rawText" variant="inline" /></span><span v-if="o.tag" class="opt-tag" data-ui="optTag">{{ o.tag }}</span></div>
        </template>
        <template v-else-if="v.note">
          <div class="note-editor-head">
            <span class="stat note-editor-label">我的作答（支持 Markdown 预览）</span>
            <div class="note-mode-tabs" role="tablist" aria-label="作答编辑与预览切换">
              <button
                type="button"
                role="tab"
                class="note-mode-btn"
                :class="{ 'is-active': !notePreview }"
                :aria-selected="!notePreview ? 'true' : 'false'"
                data-a="note-edit"
                @click="setNotePreview(false)"
              >编辑</button>
              <button
                type="button"
                role="tab"
                class="note-mode-btn"
                :class="{ 'is-active': notePreview }"
                :aria-selected="notePreview ? 'true' : 'false'"
                data-a="note-preview"
                @click="setNotePreview(true)"
              >预览</button>
            </div>
          </div>
          <textarea
            v-show="!notePreview"
            ref="noteInput"
            :readonly="v.note.readonly"
            :aria-readonly="v.note.readonly ? 'true' : null"
            :placeholder="v.note.placeholder"
            aria-label="作答草稿"
            :data-note="v.note.id"
            @input="onNoteInput"
          ></textarea>
          <div v-if="notePreview" class="note-preview-box" data-ui="notePreview">
            <MarkdownView v-if="notePreviewText.trim()" :content="notePreviewText" variant="compact" />
            <span v-else class="stat note-preview-empty">暂无内容可预览</span>
          </div>
          <div v-if="v.canRecheck" class="note-recheck-bar" data-ui="recheckBar">
            <span class="stat note-recheck-hint">{{ recheckTip }}</span>
            <button
              type="button"
              class="recheck-btn"
              data-a="recheck-draft"
              title="按当前输入内容重新本地比对（不计入评分、不改错题集）"
              @click="onRecheckDraft"
            >重新检测</button>
          </div>
        </template>
        <div v-if="v.verdict" :class="v.verdict.cls" data-ui="verdict">{{ v.verdict.main }}<span>{{ v.verdict.detail }}</span></div>
        <div v-if="shownMatchHint" :class="shownMatchHint.cls" data-ui="matchHint">{{ shownMatchHint.text }}</div>
        <AnswerDiffView v-if="shownAnswerDiff" :diff="shownAnswerDiff" />
        <div v-if="v.lockedBar" class="bar"><span class="stat">本题已判定，翻题后可重做</span></div>
        <div class="ans" :style="{ display: v.ans.visible ? 'block' : 'none' }">
          <div class="ans-answer" :class="{ 'has-speak': !!v.ans.speechText }"><span class="speak-row-text"><b>答案：</b><MarkdownView :content="v.ans.answerText" variant="compact" /></span><button
              v-if="v.ans.speechText"
              type="button"
              class="speak-btn"
              :class="{ 'is-playing': isSpeaking('ans:' + v.id) }"
              :aria-pressed="isSpeaking('ans:' + v.id) ? 'true' : 'false'"
              :title="isSpeaking('ans:' + v.id) ? '停止朗读' : '朗读英文答案（美音）'"
              :aria-label="isSpeaking('ans:' + v.id) ? '停止朗读' : '朗读英文答案'"
              data-a="speak-ans"
              @click.stop="onSpeak('ans:' + v.id, v.ans.speechText)"
            ><svg v-if="isSpeaking('ans:' + v.id)" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect fill="currentColor" x="6" y="6" width="12" height="12" rx="2"/></svg><svg v-else viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54z"/></svg></button></div>
          <div v-if="v.ans.explain" class="ans-explain" data-ui="explain"><span class="stat">解析{{ v.ans.explainSourceText }}：</span><MarkdownView :content="v.ans.explainText" variant="compact" /></div>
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
// 草稿输入框不直接绑定 stale 的 :value 快照，改为仅在挂载、切题或 syncView() 产出新 v.note 时写入 DOM，
// 避免打字触发重绘丢光标，也避免播放/停止朗读等无关重绘把正在编写的内容重置为旧快照。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AnswerDiffView from './AnswerDiffView.vue';
import MarkdownView from './MarkdownView.vue';
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';
import { useViewStore } from '../stores/view.js';
import { useAiStore } from '../stores/ai.js';
import { buildDraftCheckView } from '../utils/render.js';
import { activeSpeechId, prefetchEnglishManifest, speechState, stopSpeech, toggleSpeak } from '../utils/speech.js';

const quiz = useQuizStore();
const ui = useUiStore();
const view = useViewStore();
const ai = useAiStore();
const v = computed(() => view.boxView || { kind: 'none' });
const isAiStreaming = computed(() => ai.isAskStreamingFor(quiz.currentQuestion));
const noteInput = ref(null);
// 解答/填空题输入区的 Markdown 预览开关与预览文本快照（保留 textarea 常驻以维持草稿与重新检测兼容）。
const notePreview = ref(false);
const notePreviewText = ref('');
// 仅保存当前题的「重新检测」临时预览结果（纯本地比对，绝不写入 attempts/right/wrong/verdict）。
const recheckPreview = ref(null);

const activeRecheck = computed(() => {
  const r = recheckPreview.value;
  if (!r || !v.value || v.value.kind !== 'question' || !v.value.ans || !v.value.ans.visible) return null;
  return r.id === v.value.id ? r : null;
});
const shownMatchHint = computed(() => (activeRecheck.value ? activeRecheck.value.matchHint : v.value.matchHint));
const shownAnswerDiff = computed(() => (activeRecheck.value ? activeRecheck.value.answerDiff : v.value.answerDiff));
const recheckTip = computed(() => (activeRecheck.value
  ? '已按当前输入重新检测（仅对照，不计入评分）'
  : '修改后可重新检测（仅对照，不计入评分）'));

const NOTE_MIN_HEIGHT = 130;
const NOTE_MAX_HEIGHT = 520;

/**
 * 计算作答输入框允许的最大自动增高像素（对齐 CSS min(55vh, 520px)）。
 * @returns {number} 最大高度（px）。
 */
function getNoteMaxHeight() {
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 0;
  return vh > 0
    ? Math.max(NOTE_MIN_HEIGHT, Math.min(Math.round(vh * 0.55), NOTE_MAX_HEIGHT))
    : NOTE_MAX_HEIGHT;
}

/**
 * 根据内容 scrollHeight 自适应调整作答框高度：
 * - 空内容或切题重置时清除行内 height，恢复 CSS min-height（130px）；
 * - 内容超出 max-height（min(55vh, 520px)）后锁定上限并开启内部垂直滚动；
 * - 预览态（textarea 隐藏）跳过测量，避免读到 0 覆盖真实高度。
 */
function autoResizeNote() {
  const el = noteInput.value;
  if (!el || notePreview.value) return;
  if (!String(el.value || '').length) {
    el.style.height = '';
    el.style.overflowY = 'hidden';
    return;
  }
  el.style.height = 'auto';
  const rawScroll = Number(el.scrollHeight) || 0;
  if (rawScroll <= 0) {
    el.style.height = '';
    el.style.overflowY = 'auto';
    return;
  }
  const borderY = (el.offsetHeight > 0 && el.clientHeight > 0)
    ? Math.max(0, el.offsetHeight - el.clientHeight)
    : 0;
  const target = rawScroll + borderY;
  const maxH = getNoteMaxHeight();
  const nextH = Math.min(Math.max(target, NOTE_MIN_HEIGHT), maxH);
  el.style.height = `${nextH}px`;
  el.style.overflowY = target > maxH ? 'auto' : 'hidden';
}

function syncNoteDom() {
  const el = noteInput.value;
  const note = v.value && v.value.note;
  if (!el || !note) return;
  const nextDraft = note.draft == null ? '' : String(note.draft);
  if (el.value !== nextDraft) el.value = nextDraft;
  autoResizeNote();
}

function isSpeaking(id) {
  return activeSpeechId.value === id && speechState.value !== 'idle';
}

function onSpeak(id, text) {
  toggleSpeak(id, text, () => ui.showToast('发音播放失败，请检查网络或浏览器语音支持', 'warn'));
}

function focusDraftIfNeeded() {
  nextTick(() => view.applyAutoFocus(noteInput.value));
}

let layoutMutationObserver = null;
let noteResizeObserver = null;
let lastObservedNoteEl = null;

function scheduleAutoResizeNote() {
  nextTick(() => autoResizeNote());
}

function bindNoteResizeObserver(el) {
  if (!noteResizeObserver || el === lastObservedNoteEl) return;
  if (lastObservedNoteEl) noteResizeObserver.unobserve(lastObservedNoteEl);
  lastObservedNoteEl = el || null;
  if (el) noteResizeObserver.observe(el);
}

watch(noteInput, el => {
  bindNoteResizeObserver(el);
  syncNoteDom();
}, { flush: 'post' });
watch(
  [() => v.value && v.value.id, () => v.value && v.value.note],
  syncNoteDom,
  { flush: 'post' }
);
watch(() => quiz.effectiveUi && quiz.effectiveUi.compact, scheduleAutoResizeNote);
watch(() => view.focusTick, focusDraftIfNeeded);
watch(() => v.value.id, () => {
  recheckPreview.value = null;
  notePreview.value = false;
  notePreviewText.value = '';
  stopSpeech();
  nextTick(() => {
    syncNoteDom();
    autoResizeNote();
  });
  if (v.value && (v.value.stemSpeech || (v.value.ans && v.value.ans.speechText))) {
    prefetchEnglishManifest();
  }
});
onBeforeUnmount(() => {
  stopSpeech();
  if (layoutMutationObserver) {
    layoutMutationObserver.disconnect();
    layoutMutationObserver = null;
  }
  if (noteResizeObserver) {
    noteResizeObserver.disconnect();
    noteResizeObserver = null;
    lastObservedNoteEl = null;
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', scheduleAutoResizeNote);
  }
});
onMounted(() => {
  syncNoteDom();
  if (typeof ResizeObserver === 'function') {
    noteResizeObserver = new ResizeObserver(scheduleAutoResizeNote);
    bindNoteResizeObserver(noteInput.value);
  }
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    // 监听根节点 / body 的 style 与 class 变化（如调整 --fs-scale、切换字号档位或 ui-compact），及时重算输入框高度避免裁切。
    layoutMutationObserver = new MutationObserver(scheduleAutoResizeNote);
    const observeOpts = { attributes: true, attributeFilter: ['style', 'class', 'data-font-size', 'data-fs-scale'] };
    if (document.documentElement) layoutMutationObserver.observe(document.documentElement, observeOpts);
    if (document.body) layoutMutationObserver.observe(document.body, observeOpts);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', scheduleAutoResizeNote, { passive: true });
  }
  if (typeof document !== 'undefined' && document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
    document.fonts.ready.then(scheduleAutoResizeNote);
  }
  if (view.boxView && view.boxView.kind === 'question' && view.focusId === view.boxView.id) {
    focusDraftIfNeeded();
  }
  if (v.value && (v.value.stemSpeech || (v.value.ans && v.value.ans.speechText))) {
    prefetchEnglishManifest();
  }
});

function onOptionClick(key) {
  if (quiz.st.mode !== 'mem') quiz.chooseKey(key);
}

function onNoteInput(e) {
  quiz.syncNoteInput(e.target);
  autoResizeNote();
  if (notePreview.value) notePreviewText.value = String(e.target.value || '');
}

/**
 * 切换简答/填空作答区的「编辑 / 预览」模式：
 * 切到预览时同步 live textarea 草稿并保存，切回编辑保留原输入光标状态并重新计算高度。
 * @param {boolean} next 是否启用预览模式。
 */
function setNotePreview(next) {
  const enable = !!next;
  const el = noteInput.value;
  if (enable) {
    if (el) quiz.syncNoteInput(el);
    const live = el ? el.value : (v.value && v.value.note ? v.value.note.draft : '');
    notePreviewText.value = String(live == null ? '' : live);
  }
  notePreview.value = enable;
  if (!enable) {
    nextTick(() => {
      autoResizeNote();
      if (noteInput.value && typeof noteInput.value.focus === 'function') {
        noteInput.value.focus();
      }
    });
  }
}

// 重新检测当前输入的答案：只做纯本地比对刷新 matchHint / answerDiff，不计分、不锁题、不改错题集。
function onRecheckDraft() {
  const q = quiz.currentQuestion;
  if (!q || !v.value || !v.value.canRecheck) return;
  const el = noteInput.value;
  if (el) quiz.syncNoteInput(el);
  const text = el ? el.value : (quiz.st.notes[q.id] || '');
  if (!String(text).trim()) {
    recheckPreview.value = null;
    ui.showToast('请先在作答框中输入内容后再重新检测', 'warn');
    return;
  }
  const res = buildDraftCheckView(q, text, quiz.answerMode, { recheck: true });
  recheckPreview.value = { id: q.id, matchHint: res.matchHint, answerDiff: res.answerDiff };
}

// 完成卡「再刷一轮」：不直接重置，先复用重置确认弹窗（按当前集合预选范围）。
function onDoneAgain() {
  quiz.openDoneAgainModal();
}

function onAskAi(forceNew) {
  const q = quiz.currentQuestion;
  if (!q) return;
  ai.requestAskAi(q, { forceNew: !!forceNew });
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
