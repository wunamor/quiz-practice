<template>
  <div
    id="aiNoticeModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="aiNoticeTitle"
    :hidden="ui.modal !== 'ai-notice'"
    @click.self="ai.cancelBrowserNotice()"
  >
    <div class="modal ai-notice-modal">
      <div class="modal-head">
        <h2 id="aiNoticeTitle">前往 {{ ai.currentPreset.name }} 提问</h2>
        <button
          type="button"
          id="aiNoticeClose"
          title="关闭"
          aria-label="关闭 AI 跳转提示"
          @click="ai.cancelBrowserNotice()"
        >×</button>
      </div>

      <div class="ai-notice-subtitle">使用方式与注意事项</div>
      <ol class="ai-notice-list">
        <li><strong>提前登录</strong>：请先在浏览器中登录好目标 AI 平台（{{ ai.currentPreset.name }}）账号。</li>
        <li><strong>一键提问</strong>：点击「继续前往」（刷题时也可直接按键盘 <kbd>Q</kbd>）会自动复制本题提示词并打开页面，切过去直接 <kbd>Ctrl+V</kbd> 粘贴发送。</li>
        <li><strong>跨刷新复用旧会话</strong>：首次聊开后，可把浏览器地址栏的对话链接粘进「设置 → AI 问答 → 复用会话链接」，后续打开会直达该会话并自动使用精简续问模板（不同科目可共用同一会话）。</li>
        <li><strong>会话失效处理</strong>：如遇 7 天限额、对话被删或页面失效，点下方「新开会话前往」或在设置里清空复用链接即可。</li>
      </ol>

      <div v-if="ai.fallbackPrompt" class="ai-fallback-box">
        <div class="ai-fallback-title">
          自动复制失败或弹窗被拦截，请手动复制下方提示词：
          <a
            v-if="ai.fallbackUrl"
            :href="ai.fallbackUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="ai-fallback-link"
          >手动打开 {{ ai.currentPreset.name }} ↗</a>
        </div>
        <textarea
          id="aiFallbackPrompt"
          readonly
          rows="6"
          aria-label="待手动复制的提示词"
          :value="ai.fallbackPrompt"
          @focus="$event.target.select()"
        ></textarea>
      </div>

      <label class="chk ai-notice-skip">
        <input
          type="checkbox"
          id="aiNoticeSkip"
          :checked="ai.noticeSkipChecked"
          @change="ai.noticeSkipChecked = $event.target.checked"
        >
        <span>以后不再显示</span>
      </label>

      <div class="modal-bar">
        <button type="button" id="aiNoticeCancel" @click="ai.cancelBrowserNotice()">取消</button>
        <button
          v-if="!ai.noticeForceNew && !ai.alwaysNewSession"
          type="button"
          id="aiNoticeNewBtn"
          @click="ai.confirmBrowserNotice({ forceNew: true })"
        >新开会话前往</button>
        <button
          type="button"
          id="aiNoticeConfirm"
          class="primary"
          @click="ai.confirmBrowserNotice()"
        >{{ ai.noticeForceNew || ai.alwaysNewSession ? '新开会话前往' : '继续前往' }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * 浏览器跳转 AI 平台前的注意事项弹窗。
 * 提供「以后不再显示」持久化开关，以及剪贴板失败/窗口拦截时的手动复制兜底框。
 */
import { useAiStore } from '../stores/ai.js';
import { useUiStore } from '../stores/ui.js';

const ai = useAiStore();
const ui = useUiStore();
</script>
