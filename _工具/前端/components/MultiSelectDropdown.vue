<template>
  <div ref="rootRef" class="msd" :class="{ 'is-open': open, 'is-disabled': disabled }">
    <button
      :id="controlId || null"
      ref="triggerRef"
      type="button"
      class="msd-trigger"
      :disabled="disabled"
      :aria-expanded="open ? 'true' : 'false'"
      aria-haspopup="listbox"
      :aria-label="ariaLabel || placeholder"
      @click="toggleOpen"
      @keydown.esc.stop.prevent="closePanel(true)"
    >
      <span class="msd-values">
        <template v-if="visibleSelected.length">
          <span
            v-for="item in visibleSelected"
            :key="item.value"
            class="msd-tag"
          >{{ item.label }}</span>
          <span v-if="hiddenCount > 0" class="msd-tag msd-tag-more">+{{ hiddenCount }}</span>
        </template>
        <span v-else class="msd-placeholder">{{ placeholder }}</span>
      </span>
      <span class="msd-arrow" aria-hidden="true">▾</span>
    </button>

    <div
      v-if="open"
      class="msd-panel"
      :style="panelStyle"
      role="listbox"
      aria-multiselectable="true"
      :aria-label="ariaLabel || placeholder"
      @keydown.esc.stop.prevent="closePanel(true)"
    >
      <div class="msd-toolbar">
        <input
          v-if="showSearch"
          ref="searchRef"
          v-model="keyword"
          type="search"
          class="msd-search"
          placeholder="搜索选项…"
          aria-label="搜索选项"
          @keydown.esc.stop.prevent="closePanel(true)"
        >
        <div class="msd-actions">
          <button
            type="button"
            class="msd-action-btn"
            data-msd="all"
            @click="selectAll"
          >全选</button>
          <button
            type="button"
            class="msd-action-btn"
            data-msd="clear"
            @click="clearAll"
          >清空</button>
        </div>
      </div>

      <div class="msd-list">
        <label
          v-for="opt in filteredOptions"
          :key="opt.value"
          class="msd-option"
          :class="{ 'is-checked': selectedSet.has(opt.value) }"
        >
          <input
            type="checkbox"
            :value="opt.value"
            :checked="selectedSet.has(opt.value)"
            @change="toggleOption(opt.value, $event.target.checked)"
          >
          <span class="msd-option-body">
            <span class="msd-option-label">{{ opt.label }}</span>
            <span v-if="opt.desc" class="msd-option-desc">{{ opt.desc }}</span>
          </span>
        </label>
        <div v-if="!filteredOptions.length" class="msd-empty">无匹配选项</div>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * 通用多选下拉组件（供错题重练集合、学科/题型/集合筛选等场景复用）。
 * - 收起态单行展示前 maxVisibleTags 个胶囊，超出折叠为 +N，未选展示 placeholder；
 * - 展开态固定最大高度可滚动勾选列表，顶部提供全选/清空与按需搜索框（searchable='auto' 时选项 > 6 自动显示）；
 * - 支持点击外部与按 Esc 收起（捕获阶段阻止 Esc 误关外层弹窗）。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  options: { type: Array, default: () => [] },
  placeholder: { type: String, default: '请选择…' },
  maxVisibleTags: { type: Number, default: 2 },
  searchable: { type: [Boolean, String], default: 'auto' },
  disabled: { type: Boolean, default: false },
  ariaLabel: { type: String, default: '' },
  controlId: { type: String, default: '' },
  panelMinWidth: { type: String, default: '' },
  panelMaxWidth: { type: String, default: '' },
});

const emit = defineEmits(['update:modelValue', 'change']);

const rootRef = ref(null);
const triggerRef = ref(null);
const searchRef = ref(null);
const open = ref(false);
const keyword = ref('');

const normalizedOptions = computed(() => (
  Array.isArray(props.options)
    ? props.options.filter(o => o && o.value != null).map(o => ({
      value: String(o.value),
      label: String(o.label == null ? o.value : o.label),
      desc: o.desc ? String(o.desc) : '',
    }))
    : []
));

const selectedValues = computed(() => (
  Array.isArray(props.modelValue) ? props.modelValue.map(String) : []
));
const selectedSet = computed(() => new Set(selectedValues.value));

const selectedItems = computed(() => {
  const byVal = new Map(normalizedOptions.value.map(o => [o.value, o]));
  return selectedValues.value.map(v => byVal.get(v) || { value: v, label: v, desc: '' });
});

const tagLimit = computed(() => Math.max(1, Number(props.maxVisibleTags) || 2));
const visibleSelected = computed(() => selectedItems.value.slice(0, tagLimit.value));
const hiddenCount = computed(() => Math.max(0, selectedItems.value.length - tagLimit.value));

const showSearch = computed(() => {
  if (typeof props.searchable === 'boolean') return props.searchable;
  return normalizedOptions.value.length > 6;
});

const panelStyle = computed(() => {
  const style = {};
  if (props.panelMinWidth) style.minWidth = `min(${props.panelMinWidth}, calc(100vw - 24px))`;
  if (props.panelMaxWidth) style.maxWidth = `min(${props.panelMaxWidth}, calc(100vw - 24px))`;
  return style;
});

const filteredOptions = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw || !showSearch.value) return normalizedOptions.value;
  return normalizedOptions.value.filter(o => (
    o.label.toLowerCase().includes(kw)
    || o.value.toLowerCase().includes(kw)
    || o.desc.toLowerCase().includes(kw)
  ));
});

function emitValues(next) {
  const unique = Array.from(new Set(next.map(String)));
  emit('update:modelValue', unique);
  emit('change', unique);
}

function toggleOption(value, checked) {
  const set = new Set(selectedValues.value);
  if (checked) set.add(String(value));
  else set.delete(String(value));
  emitValues(Array.from(set));
}

function selectAll() {
  const set = new Set(selectedValues.value);
  filteredOptions.value.forEach(o => set.add(o.value));
  emitValues(Array.from(set));
}

function clearAll() {
  emitValues([]);
}

function toggleOpen() {
  if (props.disabled) return;
  if (open.value) closePanel(false);
  else openPanel();
}

function openPanel() {
  if (props.disabled) return;
  open.value = true;
  keyword.value = '';
  if (showSearch.value) {
    nextTick(() => {
      if (searchRef.value && typeof searchRef.value.focus === 'function') searchRef.value.focus();
    });
  }
}

function closePanel(restoreFocus) {
  if (!open.value) return;
  open.value = false;
  keyword.value = '';
  if (restoreFocus && triggerRef.value && typeof triggerRef.value.focus === 'function') {
    triggerRef.value.focus();
  }
}

function onDocumentPointerDown(e) {
  if (!open.value) return;
  const root = rootRef.value;
  if (root && e.target && root.contains(e.target)) return;
  closePanel(false);
}

function onDocumentKeydown(e) {
  if (!open.value) return;
  if (e.key === 'Escape' || e.key === 'Esc') {
    e.preventDefault();
    e.stopPropagation();
    closePanel(true);
  }
}

function attachListeners() {
  if (typeof document === 'undefined') return;
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  document.addEventListener('keydown', onDocumentKeydown, true);
}

function detachListeners() {
  if (typeof document === 'undefined') return;
  document.removeEventListener('pointerdown', onDocumentPointerDown, true);
  document.removeEventListener('keydown', onDocumentKeydown, true);
}

watch(open, isOpen => {
  if (isOpen) attachListeners();
  else detachListeners();
});

onBeforeUnmount(() => {
  detachListeners();
});
</script>
