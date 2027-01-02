<template>
  <div
    class="ans answer-analysis"
    :class="{ 'is-compact': compact, 'is-readonly': readonly }"
    :style="{ display: visible ? 'block' : 'none' }"
  >
    <template v-if="showDiffBlock">
      <AnswerDiffView
        :diff="answerDiff"
        :compact="compact"
        :show-ref-on-exact="compact"
        user-label="我的作答"
        ref-label="参考答案"
        :header-text="diffHeader"
        :data-ui="compact ? 'aiAnswerDiff' : 'answerDiff'"
      />
    </template>
    <template v-else>
      <div class="ans-answer" :class="{ 'has-speak': !readonly && !!speechText }">
        <span class="speak-row-text"><b>{{ answerLabel }}：</b><MarkdownView :content="answerText" variant="compact" /></span>
        <button
          v-if="!readonly && speechText"
          type="button"
          class="speak-btn"
          :class="{ 'is-playing': isSpeaking }"
          :aria-pressed="isSpeaking ? 'true' : 'false'"
          :title="isSpeaking ? '停止朗读' : '朗读英文答案（美音）'"
          :aria-label="isSpeaking ? '停止朗读' : '朗读英文答案'"
          data-a="speak-ans"
          @click.stop="emit('speak', speechId, speechText)"
        >
          <svg v-if="isSpeaking" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect fill="currentColor" x="6" y="6" width="12" height="12" rx="2"/></svg>
          <svg v-else viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54z"/></svg>
        </button>
      </div>
      <div v-if="showUserAnswer && hasUserAnswer" class="ans-user-line">
        <b>我的作答：</b>{{ userAnswer }}
      </div>
    </template>

    <div v-if="explainText" class="ans-explain" data-ui="explain">
      <span class="stat">解析{{ explainSourceText }}：</span><MarkdownView :content="explainText" variant="compact" />
    </div>
    <div v-if="showSource && sources" class="ans-source" data-ui="source">
      <span class="stat">来源：{{ sources }}</span>
    </div>
    <div v-if="note" class="ans-note" data-ui="answerNote">
      <span class="stat">{{ note }}</span>
    </div>
  </div>
</template>

<script setup>
/**
 * 公共答案解析展示组件：统一主答题页与 AI 问答弹窗右侧参考面板的渲染口径。
 * - 统一输出参考答案、按当前科目 shortAnswerCheckMode 联动的逐词对照、完整解析（含来源标记如（AI整理））、来源行及答题建议/来源提示；
 * - 所有正文统一走 MarkdownView（支持 Markdown 与 KaTeX 懒加载公式），零原始 HTML 注入；
 * - 通过 compact / readonly 区分 AI 右侧紧凑只读面板与主答题页完整交互态（含朗读按钮）。
 */
import { computed } from 'vue';
import AnswerDiffView from './AnswerDiffView.vue';
import MarkdownView from './MarkdownView.vue';

const props = defineProps({
  answerText: { type: String, default: '' },
  answerLabel: { type: String, default: '答案' },
  userAnswer: { type: String, default: '' },
  hasUserAnswer: { type: Boolean, default: false },
  showUserAnswer: { type: Boolean, default: false },
  answerDiff: { type: Object, default: null },
  diffHeader: { type: String, default: '' },
  showDiffInAnswer: { type: Boolean, default: false },
  checkMode: { type: String, default: 'loose' },
  explainText: { type: String, default: '' },
  explainSourceText: { type: String, default: '' },
  sources: { type: String, default: '' },
  note: { type: String, default: '' },
  speechText: { type: String, default: '' },
  speechId: { type: String, default: '' },
  isSpeaking: { type: Boolean, default: false },
  visible: { type: Boolean, default: true },
  compact: { type: Boolean, default: false },
  readonly: { type: Boolean, default: false },
  showSource: { type: Boolean, default: true },
});

const emit = defineEmits(['speak']);

const showDiffBlock = computed(() => (
  !!props.showDiffInAnswer && props.checkMode !== 'off' && !!props.answerDiff
));
</script>
