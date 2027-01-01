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
        <div class="ai-ask-title-wrap">
          <h2 id="aiAskTitle">问 AI · {{ ai.currentApiPreset.name }}</h2>
          <span class="tag">{{ ai.resolvedModel || '未选模型' }}</span>
        </div>
        <div class="ai-ask-head-actions">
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
          <div v-if="!ai.askMessages.length && !ai.askError && !ai.askStreaming" class="stat ai-chat-empty">
            暂无对话，点击下方快捷追问或输入问题开始。
          </div>

          <div
            v-for="msg in ai.askMessages"
            :key="msg.id"
            class="ai-msg"
            :class="msg.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'"
          >
            <div class="ai-msg-head">
              <span class="ai-msg-role">{{ msg.role === 'user' ? '我' : ai.currentApiPreset.name }}</span>
              <div v-if="msg.role === 'assistant'" class="ai-msg-actions">
                <button
                  type="button"
                  class="ai-msg-copy-btn ai-msg-regen-btn"
                  data-a="ai-regen-msg"
                  :disabled="ai.askStreaming"
                  title="保留该轮及之前的上下文，截断后续消息并重新生成"
                  @click="onRegenerate(msg.id)"
                >重新生成</button>
                <button
                  v-if="msg.content"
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
              {{ msg.content }}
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
            id="aiAskInput"
            rows="1"
            placeholder="继续追问（Enter 发送，Shift+Enter 换行）…"
            aria-label="继续追问输入框"
            :value="ai.askDraft"
            @input="ai.askDraft = $event.target.value"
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
    </div>
  </div>
</template>

<script setup>
/**
 * 站内 API 流式 AI 问答弹窗（纯 Vue 模板渲染，复用公共 MarkdownView 组件）：
 * 支持流式输出、随时停止、单条复制 Markdown 原文、快捷追问胶囊、多轮追问、
 * 切题会话隔离与一键改用浏览器打开兜底。
 */
import { computed, nextTick, ref, watch } from 'vue';
import MarkdownView from './MarkdownView.vue';
import { copyText } from '../utils/backup.js';
import { useAiStore } from '../stores/ai.js';
import { useUiStore } from '../stores/ui.js';

const BOTTOM_RESUME_THRESHOLD = 32;
const SCROLL_UP_DETACH_THRESHOLD = 40;
const SCROLLABLE_MIN_DIFF = 8;

const ai = useAiStore();
const ui = useUiStore();
const chatBodyRef = ref(null);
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

watch(() => ui.modal, modal => {
  if (modal === 'ai-ask') resumeAndScrollBottom();
});

watch(() => ai.askQuestionKey, () => {
  resumeAndScrollBottom();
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
  ai.askDraft = '';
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
  if (q) {
    const initialPrompt = ai.renderPromptForQuestion(q, { compact: false });
    ai.sendAskMessage(initialPrompt, { isInitial: true });
  }
}
</script>
