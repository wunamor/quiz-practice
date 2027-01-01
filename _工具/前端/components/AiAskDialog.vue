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

      <div ref="chatBodyRef" class="ai-chat-body" role="log" aria-live="polite">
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
                @click="ai.regenerateAssistantMessage(msg.id)"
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
              @click="ai.regenerateLastTurn()"
            >重新生成</button>
            <button
              type="button"
              class="link-btn"
              @click="ai.fallbackAskToBrowser()"
            >改用浏览器打开</button>
          </div>
        </div>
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
import { nextTick, ref, watch } from 'vue';
import MarkdownView from './MarkdownView.vue';
import { copyText } from '../utils/backup.js';
import { useAiStore } from '../stores/ai.js';
import { useUiStore } from '../stores/ui.js';

const ai = useAiStore();
const ui = useUiStore();
const chatBodyRef = ref(null);

const quickFollowUps = [
  '为什么我选的错了',
  '逐项拆解干扰项',
  '给个速记口诀',
];

function scrollToBottom() {
  nextTick(() => {
    const el = chatBodyRef.value;
    if (el && typeof el.scrollHeight === 'number') {
      el.scrollTop = el.scrollHeight;
    }
  });
}

watch(
  () => [
    ai.askMessages.length,
    ai.askMessages.length ? ai.askMessages[ai.askMessages.length - 1].content : '',
  ],
  scrollToBottom
);

function sendDraft() {
  const text = String(ai.askDraft || '').trim();
  if (!text || ai.askStreaming) return;
  ai.askDraft = '';
  ai.sendAskMessage(text);
}

function sendQuick(text) {
  if (ai.askStreaming) return;
  ai.sendAskMessage(text);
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
  if (q) {
    const initialPrompt = ai.renderPromptForQuestion(q, { compact: false });
    ai.sendAskMessage(initialPrompt, { isInitial: true });
  }
}
</script>
