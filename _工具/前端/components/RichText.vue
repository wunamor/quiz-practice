<template>
  <template v-if="blocks">
    <template v-for="(b, i) in blocks" :key="i">
      <template v-if="b.type === 'text'">
        <template v-for="(n, j) in b.nodes" :key="j"><code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code><template v-else>{{ n.text }}</template></template>
      </template>
      <pre v-else class="code-block" :data-lang="b.lang || null"><code><template v-if="b.tokens"><template v-for="(t, k) in b.tokens" :key="k"><span v-if="t.kind" :class="'tok-' + t.kind">{{ t.text }}</span><template v-else>{{ t.text }}</template></template></template><template v-else>{{ b.raw }}</template></code></pre>
    </template>
  </template>
  <template v-else-if="inline">
    <template v-for="(n, j) in inline" :key="j"><code v-if="n.type === 'code'" class="inline-code">{{ n.text }}</code><template v-else>{{ n.text }}</template></template>
  </template>
</template>

<script setup>
// 无 v-html 的富文本渲染：消费 utils/rich.js 的 parseRich / parseInline 结构化 AST。
// 文本节点直接铺在父元素下，不额外套壳，避免破坏 legacy.css 对 .stem / .opt-text 子节点的排版约定。
defineProps({
  blocks: { type: Array, default: null },
  inline: { type: Array, default: null },
});
</script>
