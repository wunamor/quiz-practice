<template>
  <div v-if="displayMode" class="md-math-block" :class="{ 'is-fallback': !rendered }">
    <span v-show="rendered" ref="mathEl" class="md-math-render"></span>
    <span v-if="!rendered" class="md-math-fallback">{{ fallbackText }}</span>
  </div>
  <span v-else class="md-math-inline" :class="{ 'is-fallback': !rendered }">
    <span v-show="rendered" ref="mathEl" class="md-math-render"></span>
    <span v-if="!rendered" class="md-math-fallback">{{ fallbackText }}</span>
  </span>
</template>

<script setup>
/**
 * 按需懒加载的 KaTeX 数学公式渲染组件。
 * - 仅当页面实际出现公式节点时才动态加载 katex JS 与样式，纯文字页面零首屏开销；
 * - 使用模块级 Promise 缓存复用实例，避免重复加载；
 * - 通过 template ref 调用 katex.render（trust: false, throwOnError: false, strict: 'ignore'），绝不使用原始 HTML 模板注入；
 * - 加载中、加载失败或流式残缺/非法公式时平滑回退为可读原文。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

let cachedKatex = null;
let katexLoadPromise = null;

function resolveKatexApi(mod) {
  if (mod && typeof mod.render === 'function') return mod;
  if (mod && mod.default && typeof mod.default.render === 'function') return mod.default;
  return null;
}

function loadKatex() {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  if (!katexLoadPromise) {
    const cssPromise = import('katex/dist/katex.min.css').catch(() => null);
    katexLoadPromise = Promise.all([
      import('katex'),
      cssPromise,
    ]).then(([mod]) => {
      const api = resolveKatexApi(mod);
      if (api) cachedKatex = api;
      else katexLoadPromise = null;
      return api;
    }).catch(() => {
      katexLoadPromise = null;
      return null;
    });
  }
  return katexLoadPromise;
}

const props = defineProps({
  /** LaTeX 表达式正文（不含定界符）。 */
  expr: { type: String, default: '' },
  /** 原始含定界符文本，作为加载中/异常时的回退展示。 */
  raw: { type: String, default: '' },
  /** 可选友好回退文案（如常见单一箭头符号在加载前显示 Unicode）。 */
  fallback: { type: String, default: '' },
  /** 是否为块级公式（displayMode）。 */
  displayMode: { type: Boolean, default: false },
});

const mathEl = ref(null);
const rendered = ref(false);
let unmounted = false;
let renderSeq = 0;

const fallbackText = computed(() => {
  if (props.fallback) return props.fallback;
  if (props.raw) return props.raw;
  return props.expr;
});

async function renderFormula() {
  const seq = ++renderSeq;
  const expr = String(props.expr == null ? '' : props.expr).trim();
  if (!expr) {
    rendered.value = false;
    return;
  }
  const katex = await loadKatex();
  if (unmounted || seq !== renderSeq) return;
  const el = mathEl.value;
  if (!katex || !el) {
    rendered.value = false;
    return;
  }
  try {
    katex.render(expr, el, {
      displayMode: !!props.displayMode,
      throwOnError: false,
      trust: false,
      strict: 'ignore',
    });
    rendered.value = true;
  } catch (e) {
    if (el) el.textContent = '';
    rendered.value = false;
  }
}

onMounted(() => {
  renderFormula();
});

watch([() => props.expr, () => props.displayMode, () => props.raw], () => {
  renderFormula();
});

onBeforeUnmount(() => {
  unmounted = true;
  renderSeq += 1;
});
</script>
