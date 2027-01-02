<template>
  <div
    id="aiAskModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="aiAskTitle"
    :hidden="ui.modal !== 'ai-ask'"
    @click.self="ai.closeAskDialog()"
  >
    <div class="modal ai-ask-modal">
      <div class="modal-head ai-ask-head">
        <h2 id="aiAskTitle">问 AI</h2>
        <div class="ai-ask-selectors">
          <select
            id="aiAskPlatformSelect"
            class="ai-ask-mini-select"
            aria-label="快速切换 API 平台"
            :disabled="ai.askStreaming"
            :value="ai.apiPlatformId"
            @change="onPlatformChange($event.target.value)"
          >
            <optgroup v-for="grp in groupedApiPresets" :key="grp.region" :label="grp.label">
              <option v-for="p in grp.items" :key="p.id" :value="p.id">{{ p.name }}</option>
            </optgroup>
          </select>
          <SelectDropdown
            v-if="hasModelOptions"
            control-id="aiAskModelSelect"
            aria-label="快速切换模型"
            class="ai-ask-model-sd"
            trigger-class="ai-ask-mini-select ai-ask-model-select"
            :disabled="ai.askStreaming"
            :model-value="ai.currentApiProfile.modelChoice"
            :options="modelOptions"
            placeholder="请选择模型…"
            panel-min-width="300px"
            panel-max-width="460px"
            search-placeholder="搜索模型 ID…"
            @update:model-value="onModelChange"
          />
          <span v-else class="tag">{{ ai.resolvedModel || '未选模型' }}</span>
        </div>
        <div class="ai-ask-head-actions">
          <button
            v-if="!ai.hasApiKey"
            type="button"
            id="aiAskConfigKeyBtn"
            class="link-btn ai-ask-config-key-btn"
            title="前往 AI 问答设置填写当前平台的 API Key"
            @click="openApiKeySettings"
          >配置 Key</button>
          <button
            type="button"
            id="aiAskClearBtn"
            class="link-btn"
            :disabled="!ai.askMessages.length && !ai.askStreaming"
            @click="onClearAndRestart"
          >清空重问</button>
          <button
            type="button"
            id="aiAskFallbackBtn"
            class="link-btn"
            title="遇到 CORS 限制或想切到网页版时使用"
            @click="ai.fallbackAskToBrowser()"
          >改用浏览器打开</button>
          <button
            type="button"
            id="aiAskClose"
            title="关闭"
            aria-label="关闭站内 AI 问答"
            @click="ai.closeAskDialog()"
          >×</button>
        </div>
      </div>

      <div v-if="ai.askQuestion" class="ai-ask-mobile-tabs" role="tablist" aria-label="AI 问答与原题视图切换">
        <button
          type="button"
          id="aiAskTabChat"
          role="tab"
          class="ai-ask-tab-btn"
          :class="{ active: mobileTab === 'chat' }"
          :aria-selected="mobileTab === 'chat' ? 'true' : 'false'"
          @click="mobileTab = 'chat'"
        >AI 对话</button>
        <button
          type="button"
          id="aiAskTabQuestion"
          role="tab"
          class="ai-ask-tab-btn"
          :class="{ active: mobileTab === 'question' }"
          :aria-selected="mobileTab === 'question' ? 'true' : 'false'"
          @click="mobileTab = 'question'"
        >查看原题 · 题 {{ ai.askQuestion.id }}</button>
      </div>

      <div
        class="ai-ask-main"
        :class="{
          'no-question': !ai.askQuestion,
          'is-tab-question': ai.askQuestion && mobileTab === 'question',
        }"
      >
        <aside v-if="ai.askQuestion" id="aiAskQuestionPane" class="ai-q-pane" aria-label="当前题目详情">
          <div class="ai-q-pane-head">
            <span class="ai-q-preview-tag">题 {{ ai.askQuestion.id }} · {{ qPreview.type }}</span>
          </div>
          <div class="ai-q-preview-stem"><MarkdownView :content="qPreview.stem" variant="compact" /></div>
          <ul v-if="qPreview.options.length" class="ai-q-preview-opts">
            <li
              v-for="o in qPreview.options"
              :key="o.key"
              :class="{ 'is-answer': o.isAnswer, 'is-user-wrong': o.isUserWrong }"
            >
              <span class="ai-q-opt-key">{{ o.key }}.</span>
              <span>{{ o.text }}</span>
            </li>
          </ul>
          <div class="ai-q-preview-meta">
            <AnswerAnalysisView
              compact
              readonly
              show-diff-in-answer
              show-user-answer
              answer-label="参考答案"
              :answer-text="qPreview.answer"
              :user-answer="qPreview.userAnswer"
              :has-user-answer="qPreview.hasUserAnswer"
              :answer-diff="qPreview.answerDiff"
              :diff-header="qPreview.diffHeader"
              :check-mode="progress.shortAnswerCheckMode"
              :explain-text="qPreview.explain"
              :explain-source-text="qPreview.explainSourceText"
              :sources="qPreview.sources"
              :note="qPreview.note"
            />
          </div>
        </aside>

        <section class="ai-chat-pane" aria-label="AI 流式对话">
          <div class="ai-chat-wrap">
        <div
          ref="chatBodyRef"
          class="ai-chat-body"
          role="log"
          aria-live="polite"
          @scroll="onScroll"
          @wheel.passive="onWheel"
          @touchstart.passive="onTouchStart"
          @touchmove.passive="onTouchMove"
          @touchend="onTouchEnd"
          @touchcancel="onTouchEnd"
        >
          <div v-if="!ai.askMessages.length && !ai.askError && !ai.askStreaming" class="stat ai-chat-empty ai-standby">
            <div class="ai-standby-title">想从哪里开始问本题？</div>
            <div class="ai-standby-hint">
              可直接在下方输入具体疑问（如某个选项的区别），发送时会自动附带本题完整上下文，无需重复粘贴题干。
            </div>
            <button
              v-if="ai.askQuestion"
              type="button"
              id="aiAskFullBtn"
              class="primary ai-standby-full-btn"
              :disabled="ai.askStreaming"
              @click="sendFullExplanation"
            >完整讲解本题</button>
          </div>

          <div
            v-for="msg in ai.askMessages"
            :key="msg.id"
            class="ai-msg"
            :class="msg.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'"
          >
            <div v-if="msg.role === 'assistant'" class="ai-msg-head">
              <span class="ai-msg-role">
                <span class="ai-msg-provider">{{ assistantProviderLabel(msg) }}</span>
                <template v-if="msg.model">
                  <span class="ai-msg-meta-sep" aria-hidden="true">·</span>
                  <span class="ai-msg-model">{{ msg.model }}</span>
                </template>
                <span v-if="msg.status === 'stopped' && hasMessageContent(msg)" class="ai-msg-status-tag">已停止</span>
              </span>
              <div class="ai-msg-actions">
                <button
                  type="button"
                  class="ai-msg-copy-btn ai-msg-regen-btn"
                  data-a="ai-regen-msg"
                  :disabled="ai.askStreaming"
                  title="保留该轮及之前的上下文，截断后续消息并重新生成"
                  @click="onRegenerate(msg.id)"
                >重新生成</button>
                <button
                  v-if="hasMessageContent(msg)"
                  type="button"
                  class="ai-msg-copy-btn"
                  data-a="ai-copy-msg"
                  title="复制该条回复的 Markdown 原文"
                  @click="onCopyReply(msg.content)"
                >复制</button>
              </div>
            </div>
            <div v-if="msg.isInitial" class="ai-msg-content ai-msg-initial">
              已带入当前题目【{{ ai.askQuestion ? ai.askQuestion.id : '' }}】的题干、选项、参考答案与作答上下文。
            </div>
            <div v-else-if="msg.role === 'user'" class="ai-msg-content">
              <div>{{ msg.content }}</div>
              <span v-if="msg.hasQuestionContext" class="ai-msg-ctx-tag">已附带本题上下文</span>
            </div>
            <div v-else-if="msg.status === 'stopped' && !hasMessageContent(msg)" class="ai-msg-content ai-msg-stopped-placeholder">
              已停止生成
            </div>
            <div v-else class="ai-msg-content">
              <MarkdownView :content="msg.content" variant="chat" />
            </div>
          </div>

          <div v-if="ai.askStreaming" class="ai-stream-bar">
            <span class="stat">正在流式生成回答…</span>
            <button type="button" id="aiAskStopBtn" class="link-btn" @click="ai.stopAskStream()">停止生成</button>
          </div>

          <div v-if="ai.askError" id="aiAskError" class="ai-ask-error" role="alert">
            <div>{{ ai.askError }}</div>
            <div class="ai-ask-error-actions">
              <button
                v-if="ai.askErrorCode === 'missing_key'"
                type="button"
                id="aiAskErrorConfigKeyBtn"
                class="link-btn ai-ask-config-key-btn"
                @click="openApiKeySettings"
              >去配置 Key</button>
              <button
                v-if="ai.askMessages.length"
                type="button"
                class="link-btn"
                data-a="ai-regen-error"
                :disabled="ai.askStreaming"
                @click="onRegenerateLast()"
              >重新生成</button>
              <button
                type="button"
                class="link-btn"
                @click="ai.fallbackAskToBrowser()"
              >改用浏览器打开</button>
            </div>
          </div>
        </div>

        <button
          v-if="showScrollBottomBtn"
          type="button"
          id="aiScrollBottomBtn"
          class="ai-scroll-bottom-btn"
          aria-label="回到底部并继续自动跟随"
          @click="onJumpToBottom"
        >↓ 回到底部</button>
      </div>

      <div class="ai-ask-footer">
        <div class="ai-quick-pills" aria-label="快捷追问">
          <button
            v-for="q in quickFollowUps"
            :key="q"
            type="button"
            class="ai-ph-pill"
            :disabled="ai.askStreaming"
            @click="sendQuick(q)"
          >{{ q }}</button>
        </div>

        <div class="ai-ask-input-row">
          <textarea
            ref="inputRef"
            id="aiAskInput"
            rows="1"
            placeholder="继续追问（Enter 发送，Shift+Enter 换行）…"
            aria-label="继续追问输入框"
            :value="ai.askDraft"
            @input="onInputDraft"
            @keydown.enter="onInputEnter"
          ></textarea>
          <button
            v-if="ai.askStreaming"
            type="button"
            class="ai-send-btn"
            @click="ai.stopAskStream()"
          >停止</button>
          <button
            v-else
            type="button"
            id="aiAskSendBtn"
            class="primary ai-send-btn"
            :disabled="!ai.askDraft.trim()"
            @click="sendDraft"
          >发送</button>
        </div>
      </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * 站内 API 流式 AI 问答弹窗（纯 Vue 模板渲染，复用公共 MarkdownView 组件）：
 * 支持流式输出、随时停止、单条复制 Markdown 原文、快捷追问胶囊、多轮追问、
 * 切题会话隔离与一键改用浏览器打开兜底。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import AnswerAnalysisView from './AnswerAnalysisView.vue';
import MarkdownView from './MarkdownView.vue';
import SelectDropdown from './SelectDropdown.vue';
import { API_AI_PRESETS, API_PRESET_GROUPS, getApiAiPreset, isValidApiPlatformId } from '../domain/aiPresets.js';
import { buildQuestionPromptContext } from '../utils/aiPrompt.js';
import { buildAnswerDiff, shouldShowCompactAnswerDiff } from '../utils/diff.js';
import { answerModeName, answerNoteText, displayOptions } from '../utils/quiz.js';
import { copyText } from '../utils/backup.js';
import { useAiStore } from '../stores/ai.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useFiltersStore } from '../stores/filters.js';
import { useProgressStore } from '../stores/progress.js';
import { useUiStore } from '../stores/ui.js';

const BOTTOM_RESUME_THRESHOLD = 32;
const SCROLL_UP_DETACH_THRESHOLD = 40;
const SCROLLABLE_MIN_DIFF = 8;
const INPUT_MIN_HEIGHT = 44;
const INPUT_MAX_HEIGHT = 180;

const ai = useAiStore();
const catalog = useCatalogStore();
const filters = useFiltersStore();
const progress = useProgressStore();
const ui = useUiStore();
const chatBodyRef = ref(null);
const inputRef = ref(null);
// 窄屏/移动端（< 960px）在「AI 对话」与「查看原题」之间切换；PC 宽屏左右分栏常显无需切换。
const mobileTab = ref('chat');

const qPreview = computed(() => {
  const q = ai.askQuestion;
  if (!q) {
    return {
      type: '',
      stem: '',
      stemSummary: '',
      options: [],
      answer: '未标注',
      userAnswer: '',
      hasUserAnswer: false,
      explain: '',
      explainSourceText: '',
      sources: '',
      note: '',
      answerDiff: null,
      diffHeader: '',
    };
  }
  const subjectKey = catalog.activeKey || '';
  const ctx = buildQuestionPromptContext(q, {
    subjectName: catalog.activeSubject ? catalog.activeSubject.name : '',
    subjectKey,
    st: progress.st,
    verdict: filters.verdict,
  });
  const ansCanon = String(q.answerLetters || '').toUpperCase();
  const verdict = (filters.verdict && filters.verdict.id === q.id) ? filters.verdict : null;
  const picks = (progress.st && progress.st.picks && Array.isArray(progress.st.picks[q.id]))
    ? progress.st.picks[q.id].join('')
    : '';
  const userCanon = String((verdict && verdict.picked) || picks || '').toUpperCase();
  const dispOpts = displayOptions(q, subjectKey).map(o => ({
    key: o.key,
    text: o.text,
    isAnswer: !!ansCanon && ansCanon.includes(o.canon),
    isUserWrong: !!userCanon && userCanon.includes(o.canon) && !ansCanon.includes(o.canon),
  }));
  const stemText = String(q.stem || '').trim();
  const singleLine = stemText.replace(/\s+/g, ' ');
  const hasUserAnswer = !!(ctx.userAnswer && ctx.userAnswer !== '尚未作答');
  let answerDiff = null;
  let diffHeader = '';
  const checkMode = progress.shortAnswerCheckMode;
  if (hasUserAnswer && q.answer && checkMode !== 'off' && shouldShowCompactAnswerDiff(q, ctx.userAnswer, q.answer, subjectKey)) {
    const mode = checkMode === 'strict' ? 'strict' : 'lenient';
    const rawDiff = buildAnswerDiff(ctx.userAnswer, q.answer, mode);
    if (rawDiff) {
      const modeLabel = answerModeName(mode);
      answerDiff = Object.assign({}, rawDiff, { modeName: modeLabel });
      diffHeader = rawDiff.exact
        ? `逐词对照（${modeLabel} · 完全一致 ${rawDiff.matched} / ${rawDiff.total}）`
        : `逐词对照（${modeLabel} · 命中 ${rawDiff.matched} / ${rawDiff.total}）`;
    }
  }
  return {
    type: ctx.type || '题目',
    stem: stemText,
    stemSummary: singleLine || '（无题干文字）',
    options: dispOpts,
    answer: ctx.answer || '未标注',
    userAnswer: ctx.userAnswer || '',
    hasUserAnswer,
    explain: (ctx.explain && ctx.explain !== '无') ? ctx.explain : '',
    explainSourceText: q.explainSource ? `（${q.explainSource}）` : '',
    sources: Array.isArray(q.sources) ? q.sources.join(' , ') : '',
    note: answerNoteText(q) || '',
    answerDiff,
    diffHeader,
  };
});

function hasMessageContent(msg) {
  return !!(msg && typeof msg.content === 'string' && msg.content.trim());
}

function assistantProviderLabel(msg) {
  if (msg && typeof msg.providerLabel === 'string' && msg.providerLabel.trim()) {
    return msg.providerLabel.trim();
  }
  if (msg && typeof msg.providerId === 'string' && isValidApiPlatformId(msg.providerId)) {
    return getApiAiPreset(msg.providerId).name;
  }
  return 'AI';
}
// 顶栏快速切换：复用 API 预设分组与当前平台可用模型列表（含已保存的非预设模型）。
const groupedApiPresets = computed(() =>
  API_PRESET_GROUPS
    .map(g => ({ region: g.region, label: g.label, items: API_AI_PRESETS.filter(p => p.region === g.region) }))
    .filter(g => g.items.length > 0)
);
const hasModelOptions = computed(() => ai.availableModelsForCurrentApi.length > 0);
const modelOptions = computed(() => [
  { value: '', label: `默认（${ai.currentApiPreset.defaultModel || '请先选择'}）` },
  ...ai.availableModelsForCurrentApi.map(m => ({ value: m, label: m })),
]);
// 智能吸底状态：默认跟随底部；用户主动上滑离开底部后暂停下拉，滚回底部附近或主动发送时恢复。
const autoScroll = ref(true);
const isScrollable = ref(false);
const showScrollBottomBtn = computed(() => !autoScroll.value && isScrollable.value);

let lastScrollTop = 0;
let programmaticScroll = false;
let touchStartY = null;

const quickFollowUps = [
  '为什么我选的错了',
  '逐项拆解干扰项',
  '给个速记口诀',
];

function distanceFromBottom(el) {
  if (!el) return 0;
  return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
}

function updateScrollable(el) {
  isScrollable.value = !!(el && el.scrollHeight - el.clientHeight > SCROLLABLE_MIN_DIFF);
}

function clearProgrammaticFlagSoon() {
  const clear = () => { programmaticScroll = false; };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(clear);
  else setTimeout(clear, 0);
}

function scrollToBottom(opts) {
  const smooth = !!(opts && opts.smooth);
  const force = !!(opts && opts.force);
  if (!force && !autoScroll.value) {
    updateScrollable(chatBodyRef.value);
    return;
  }
  nextTick(() => {
    const el = chatBodyRef.value;
    if (!el) return;
    updateScrollable(el);
    if (!force && !autoScroll.value) return;
    programmaticScroll = true;
    if (smooth && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      lastScrollTop = el.scrollTop;
      // 平滑滚动期间会连续触发 scroll，待抵达底部附近或被用户手势中断时清标志。
    } else {
      el.scrollTop = el.scrollHeight;
      lastScrollTop = el.scrollTop;
      clearProgrammaticFlagSoon();
    }
  });
}

function detachAutoScroll() {
  const el = chatBodyRef.value;
  if (!el) return;
  updateScrollable(el);
  if (!isScrollable.value) return;
  programmaticScroll = false;
  autoScroll.value = false;
}

function onWheel(e) {
  if (e && e.deltaY < 0) detachAutoScroll();
}

function onTouchStart(e) {
  touchStartY = e && e.touches && e.touches[0] ? e.touches[0].clientY : null;
}

function onTouchMove(e) {
  if (touchStartY == null || !e || !e.touches || !e.touches[0]) return;
  // 手指向下滑动（clientY 增大）表示浏览上方历史内容。
  if (e.touches[0].clientY - touchStartY > 4) detachAutoScroll();
}

function onTouchEnd() {
  touchStartY = null;
}

function onScroll() {
  const el = chatBodyRef.value;
  if (!el) return;
  updateScrollable(el);
  const curTop = el.scrollTop;
  const dist = distanceFromBottom(el);
  if (dist <= BOTTOM_RESUME_THRESHOLD) {
    autoScroll.value = true;
    programmaticScroll = false;
    lastScrollTop = curTop;
    return;
  }
  if (programmaticScroll) {
    // 程序自动滚底只会让 scrollTop 增大或贴近底部；若此时检测到 scrollTop 明显减小且远离底部，
    // 说明用户在自动滚动帧内主动上滑（如拖动滚动条/按 PageUp），必须立即让位并停止跟随。
    if (curTop < lastScrollTop && dist > SCROLL_UP_DETACH_THRESHOLD) {
      programmaticScroll = false;
      autoScroll.value = false;
    }
    lastScrollTop = curTop;
    return;
  }
  // 仅在 scrollTop 实际减小且距底超过阈值时断开跟随，避免新流式文本撑高 scrollHeight 误判上滑。
  if (curTop < lastScrollTop && dist > SCROLL_UP_DETACH_THRESHOLD) {
    autoScroll.value = false;
  }
  lastScrollTop = curTop;
}

function resumeAndScrollBottom(opts) {
  autoScroll.value = true;
  scrollToBottom({ smooth: !!(opts && opts.smooth), force: true });
}

function onJumpToBottom() {
  resumeAndScrollBottom({ smooth: true });
}

function autoResizeInput() {
  const el = inputRef.value;
  if (!el) return;
  el.style.height = 'auto';
  const rawH = Number(el.scrollHeight) || 0;
  if (rawH > 0) {
    const nextH = Math.min(Math.max(rawH, INPUT_MIN_HEIGHT), INPUT_MAX_HEIGHT);
    el.style.height = `${nextH}px`;
    el.style.overflowY = rawH > INPUT_MAX_HEIGHT ? 'auto' : 'hidden';
  } else {
    el.style.height = `${INPUT_MIN_HEIGHT}px`;
    el.style.overflowY = 'hidden';
  }
}

function onInputDraft(e) {
  ai.setAskDraft(e.target.value);
  nextTick(autoResizeInput);
}

function onPlatformChange(platformId) {
  if (ai.askStreaming) return;
  ai.setApiPlatform(platformId);
  if (!ai.hasApiKey) {
    ui.showToast(`「${ai.currentApiPreset.name}」尚未配置 API Key，请先在设置中填写`, 'warn');
  }
}

function onModelChange(modelChoice) {
  if (ai.askStreaming) return;
  ai.setApiModelChoice(modelChoice);
}

function openApiKeySettings() {
  // 不中止后台正在进行的流式任务；仅切换至设置弹窗。
  ui.closeAiAskModal();
  ui.openAiSettingsModal();
}

watch(() => ai.askDraft, () => {
  nextTick(autoResizeInput);
});

function focusInputSoon() {
  nextTick(() => {
    const el = inputRef.value;
    if (el && typeof el.focus === 'function') el.focus();
  });
}

function sendFullExplanation() {
  const q = ai.askQuestion;
  if (!q || ai.askStreaming) return;
  resumeAndScrollBottom();
  const initialPrompt = ai.renderPromptForQuestion(q, { compact: false });
  ai.sendAskMessage(initialPrompt, { isInitial: true });
}

watch(() => ui.modal, modal => {
  if (modal === 'ai-ask') {
    mobileTab.value = 'chat';
    resumeAndScrollBottom();
    nextTick(autoResizeInput);
    if (!ai.askMessages.length && !ai.askStreaming && !ai.askError) {
      focusInputSoon();
    }
  }
});

onMounted(autoResizeInput);

watch(() => ai.askQuestionKey, () => {
  mobileTab.value = 'chat';
  resumeAndScrollBottom();
  if (ui.modal === 'ai-ask' && !ai.askMessages.length && !ai.askStreaming && !ai.askError) {
    focusInputSoon();
  }
});

watch(
  () => [
    ai.askMessages.length,
    ai.askMessages.length ? ai.askMessages[ai.askMessages.length - 1].content : '',
  ],
  () => {
    nextTick(() => {
      updateScrollable(chatBodyRef.value);
      if (autoScroll.value) scrollToBottom();
    });
  }
);

function sendDraft() {
  const text = String(ai.askDraft || '').trim();
  if (!text || ai.askStreaming) return;
  ai.setAskDraft('');
  resumeAndScrollBottom();
  ai.sendAskMessage(text);
}

function sendQuick(text) {
  if (ai.askStreaming) return;
  resumeAndScrollBottom();
  ai.sendAskMessage(text);
}

function onRegenerate(msgId) {
  if (ai.askStreaming) return;
  resumeAndScrollBottom();
  ai.regenerateAssistantMessage(msgId);
}

function onRegenerateLast() {
  if (ai.askStreaming) return;
  resumeAndScrollBottom();
  ai.regenerateLastTurn();
}

function onInputEnter(e) {
  if (e.shiftKey || e.isComposing) return;
  e.preventDefault();
  sendDraft();
}

async function onCopyReply(rawMarkdown) {
  try {
    await copyText(String(rawMarkdown || ''));
    ui.showToast('已复制', 'ok');
  } catch (e) {
    ui.showToast('复制失败，请手动选中复制', 'warn');
  }
}

function onClearAndRestart() {
  const q = ai.askQuestion;
  ai.clearAskChat();
  resumeAndScrollBottom();
  if (q && ai.autoAskOnOpen) {
    const initialPrompt = ai.renderPromptForQuestion(q, { compact: false });
    ai.sendAskMessage(initialPrompt, { isInitial: true });
    return;
  }
  focusInputSoon();
}
</script>
