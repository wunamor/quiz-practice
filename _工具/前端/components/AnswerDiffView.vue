<template>
  <div v-if="diff" class="anki-diff" :class="{ 'is-compact': compact }" :data-ui="dataUi || null">
    <div class="anki-diff-head">
      <span class="stat">{{ resolvedHeader }}</span>
    </div>
    <div class="anki-diff-row">
      <span class="anki-diff-label">{{ userLabel }}</span>
      <span class="anki-diff-tokens"><template v-for="(t, i) in diff.userTokens" :key="'u' + i">{{ t.space }}<span :class="'diff-tok diff-' + t.kind">{{ t.text }}</span></template></span>
    </div>
    <div v-if="!diff.exact || showRefOnExact" class="anki-diff-row">
      <span class="anki-diff-label">{{ refLabel }}</span>
      <span class="anki-diff-tokens"><template v-for="(t, i) in diff.refTokens" :key="'r' + i">{{ t.space }}<span :class="'diff-tok diff-' + t.kind">{{ t.text }}</span></template></span>
    </div>
  </div>
</template>

<script setup>
/**
 * 公共逐词对照高亮组件（纯 Vue 模板转义渲染，无原生 HTML 注入）。
 * 供主答题页 QuestionPanel 与 AI 弹窗右侧原题面板共同复用。
 */
import { computed } from 'vue';

const props = defineProps({
  /** buildAnswerDiff() 产出的结构化逐词对照结果。 */
  diff: { type: Object, default: null },
  /** 紧凑模式（用于 AI 弹窗右侧窄栏）。 */
  compact: { type: Boolean, default: false },
  /** 用户作答行标签。 */
  userLabel: { type: String, default: '你填' },
  /** 参考答案行标签。 */
  refLabel: { type: String, default: '参考' },
  /** 自定义标题文案；留空时沿用主答题页默认口径。 */
  headerText: { type: String, default: '' },
  /** 完全一致时是否仍展示参考答案行（AI 右侧栏替代纯文本参考答案时开启）。 */
  showRefOnExact: { type: Boolean, default: false },
  /** 可选 data-ui 标记。 */
  dataUi: { type: String, default: 'answerDiff' },
});

const resolvedHeader = computed(() => {
  if (props.headerText) return props.headerText;
  if (!props.diff) return '';
  return `逐词对照（${props.diff.modeName} · 命中 ${props.diff.matched} / ${props.diff.total}，请手动判定）`;
});
</script>
