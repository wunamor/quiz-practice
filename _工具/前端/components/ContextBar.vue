<template>
  <div id="context" class="context">
    <template v-if="ctx">
      <span class="ctx-badge" data-ui="contextBadges">{{ ctx.badge }}</span><span class="ctx-mode" data-ui="contextBadges">{{ ctx.mode }}</span><span v-if="ctx.hasSub" class="ctx-sub"><span v-if="ctx.pos" class="ctx-pos">{{ ctx.pos }}</span><span v-if="ctx.filter" class="ctx-filter" data-ui="contextFilter">{{ ctx.filterText }}</span></span>
    </template>
  </div>
</template>

<script setup>
// 顶部上下文行：集合徽章 + 模式徽章 + 筛选明细（结构化视图模型直接模板渲染，无 v-html）。
// 手机端由 legacy.css 隐藏 #context，桌面端显示；组件本身不做条件渲染，避免布局跳动。
import { computed } from 'vue';
import { useViewStore } from '../stores/view.js';

const view = useViewStore();
const ctx = computed(() => view.context);
</script>
