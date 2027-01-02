<template>
  <template v-for="(n, ni) in nodes" :key="ni">
    <code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code>
    <MathFormula
      v-else-if="n.type === 'math'"
      :expr="n.expr"
      :raw="n.raw"
      :fallback="n.fallback || ''"
      :display-mode="false"
    />
    <strong v-else-if="n.type === 'strong'">
      <MarkdownInlineNodes :nodes="n.nodes" />
    </strong>
    <em v-else-if="n.type === 'em'">
      <MarkdownInlineNodes :nodes="n.nodes" />
    </em>
    <a v-else-if="n.type === 'link'" class="md-link" :href="n.href" target="_blank" rel="noopener noreferrer">{{ n.text }}</a>
    <img v-else-if="n.type === 'image'" class="md-img" :src="n.src" :alt="n.alt" loading="lazy">
    <template v-else>{{ n.text }}</template>
  </template>
</template>

<script setup>
/**
 * 递归渲染 Markdown 行内 AST 节点（零额外包裹 DOM，支持加粗/斜体嵌套与行内公式）。
 */
import MathFormula from './MathFormula.vue';

defineProps({
  nodes: { type: Array, default: () => [] },
});
</script>
