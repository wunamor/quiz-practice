<template>
  <div
    ref="rootRef"
    class="sd"
    :class="{
      'is-open': open,
      'is-disabled': disabled,
      'is-multiple': multiple,
      'is-align-right': panelAlign === 'right',
    }"
  >
    <button
      :id="controlId || null"
      ref="triggerRef"
      type="button"
      class="sd-trigger"
      :class="triggerClass"
      :disabled="disabled"
      :aria-expanded="open ? 'true' : 'false'"
      aria-haspopup="listbox"
      :aria-label="ariaLabel || placeholder"
      :title="triggerTitle"
      @click="toggleOpen"
      @keydown="onTriggerKeydown"
    >
      <span v-if="multiple" class="sd-values">
        <template v-if="visibleSelected.length">
          <span
            v-for="item in visibleSelected"
            :key="item.value"
            class="sd-tag"
          >{{ item.label }}</span>
          <span v-if="hiddenCount > 0" class="sd-tag sd-tag-more">+{{ hiddenCount }}</span>
        </template>
        <span v-else class="sd-placeholder">{{ placeholder }}</span>
      </span>
      <span v-else class="sd-label" :class="{ 'is-placeholder': !hasDisplayValue }">
        {{ hasDisplayValue ? displayLabel : placeholder }}
      </span>
      <span class="sd-arrow" aria-hidden="true">▾</span>
    </button>

    <div
      v-if="open"
      class="sd-panel"
      :style="panelStyle"
      role="listbox"
      :aria-multiselectable="multiple ? 'true' : undefined"
      :aria-label="ariaLabel || placeholder"
      @keydown="onPanelKeydown"
    >
      <div v-if="showSearch || multiple" class="sd-toolbar">
        <div v-if="showSearch" class="sd-search-wrap">
          <input
            ref="searchRef"
            v-model="keyword"
            type="search"
            class="sd-search"
            :placeholder="searchPlaceholder"
            aria-label="搜索选项"
            @keydown="onSearchKeydown"
          >
          <button
            v-if="keyword"
            type="button"
            class="sd-search-clear"
            aria-label="清空搜索"
            title="清空搜索"
            @click="clearKeyword"
          >×</button>
        </div>
        <span v-if="showSearch && !multiple" class="sd-meta" role="status" aria-live="polite">{{ metaText }}</span>
        <div v-if="multiple" class="sd-actions">
          <button
            type="button"
            class="sd-action-btn"
            data-sd="all"
            @click="selectAllFiltered"
          >全选</button>
          <button
            type="button"
            class="sd-action-btn"
            data-sd="clear"
            @click="clearAllSelected"
          >清空</button>
        </div>
      </div>

      <div ref="listRef" class="sd-list">
        <template v-for="sec in groupedSections" :key="sec.group || '__ungrouped'">
          <div v-if="sec.group" class="sd-group-label">{{ sec.group }}</div>

          <template v-if="multiple">
            <label
              v-for="opt in sec.items"
              :key="opt.value"
              class="sd-option is-multi"
              :class="{
                'is-checked': selectedSet.has(opt.value),
                'is-active': opt.flatIndex === activeIndex,
              }"
              :data-value="opt.value"
              :title="opt.desc ? `${opt.label} · ${opt.desc}` : opt.label"
              @mouseenter="activeIndex = opt.flatIndex"
            >
              <input
                type="checkbox"
                :value="opt.value"
                :checked="selectedSet.has(opt.value)"
                @change="toggleMultiOption(opt.value, $event.target.checked)"
              >
              <span class="sd-option-body">
                <span class="sd-option-label">{{ opt.label }}</span>
                <span v-if="opt.desc" class="sd-option-desc">{{ opt.desc }}</span>
              </span>
            </label>
          </template>

          <template v-else>
            <button
              v-for="opt in sec.items"
              :key="opt.value"
              type="button"
              role="option"
              class="sd-option is-single"
              :class="{
                'is-selected': hasModelValue && opt.value === currentValueStr,
                'is-active': opt.flatIndex === activeIndex,
              }"
              :aria-selected="hasModelValue && opt.value === currentValueStr ? 'true' : 'false'"
              :data-value="opt.value"
              :title="opt.desc ? `${opt.label} · ${opt.desc}` : opt.label"
              @mouseenter="activeIndex = opt.flatIndex"
              @click="selectSingleOption(opt.value)"
            >
              <span class="sd-option-body">
                <span class="sd-option-label">{{ opt.label }}</span>
                <span v-if="opt.desc" class="sd-option-desc">{{ opt.desc }}</span>
              </span>
              <span v-if="hasModelValue && opt.value === currentValueStr" class="sd-check" aria-hidden="true">✓</span>
            </button>
          </template>
        </template>

        <div v-if="!orderedFilteredOptions.length" class="sd-empty">{{ emptyText }}</div>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * 统一公共下拉选择组件（合并原 SearchableSelect 与 MultiSelectDropdown）。
 * - multiple=false（默认）：单选模式，选中立即更新 v-model、触发 change 并关闭面板；
 * - multiple=true：多选模式，展示已选胶囊与 +N 溢出，顶部提供「全选 / 清空」，勾选不关面板；
 * - 内置 utils/searchMatch.js 的半角/全角空格多关键词 AND 匹配（顺序无关、不区分大小写）；
 * - searchable='auto' 时多选 > 6 项、单选 > 8 项自动显示并聚焦搜索框；
 * - 支持限高滚动、已选项定位、分组、desc 副文案、独立面板宽幅、键盘 ↑/↓/Enter、Esc 防冒泡与外部点击关闭。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { matchesKeywords, tokenizeQuery } from '../utils/searchMatch.js';

const props = defineProps({
  modelValue: { type: [String, Number, Array], default: '' },
  multiple: { type: Boolean, default: false },
  options: { type: Array, default: () => [] },
  placeholder: { type: String, default: '请选择…' },
  maxVisibleTags: { type: Number, default: 2 },
  searchable: { type: [Boolean, String], default: 'auto' },
  disabled: { type: Boolean, default: false },
  ariaLabel: { type: String, default: '' },
  controlId: { type: String, default: '' },
  panelMinWidth: { type: String, default: '' },
  panelMaxWidth: { type: String, default: '' },
  panelAlign: { type: String, default: 'left' },
  triggerClass: { type: String, default: '' },
  searchPlaceholder: { type: String, default: '搜索选项…' },
  emptyText: { type: String, default: '无匹配项' },
});

const emit = defineEmits(['update:modelValue', 'change']);

const rootRef = ref(null);
const triggerRef = ref(null);
const searchRef = ref(null);
const listRef = ref(null);
const open = ref(false);
const keyword = ref('');
const activeIndex = ref(-1);

const normalizedOptions = computed(() => (
  Array.isArray(props.options)
    ? props.options
      .filter(o => o && o.value != null)
      .map(o => ({
        value: String(o.value),
        label: String(o.label == null ? o.value : o.label),
        desc: o.desc ? String(o.desc) : '',
        group: o.group ? String(o.group) : '',
      }))
    : []
));

// 单选态状态
const hasModelValue = computed(() => !props.multiple && props.modelValue != null);
const currentValueStr = computed(() => (hasModelValue.value ? String(props.modelValue) : ''));
const selectedOption = computed(() => (
  hasModelValue.value
    ? normalizedOptions.value.find(o => o.value === currentValueStr.value) || null
    : null
));
const hasDisplayValue = computed(() => (
  Boolean(selectedOption.value) || currentValueStr.value !== ''
));
const displayLabel = computed(() => (
  selectedOption.value ? selectedOption.value.label : currentValueStr.value
));

// 多选态状态
const selectedValues = computed(() => (
  props.multiple && Array.isArray(props.modelValue) ? props.modelValue.map(String) : []
));
const selectedSet = computed(() => new Set(selectedValues.value));
const selectedItems = computed(() => {
  const byVal = new Map(normalizedOptions.value.map(o => [o.value, o]));
  return selectedValues.value.map(v => byVal.get(v) || { value: v, label: v, desc: '', group: '' });
});
const tagLimit = computed(() => Math.max(1, Number(props.maxVisibleTags) || 2));
const visibleSelected = computed(() => selectedItems.value.slice(0, tagLimit.value));
const hiddenCount = computed(() => Math.max(0, selectedItems.value.length - tagLimit.value));

const triggerTitle = computed(() => {
  if (props.multiple) {
    return selectedItems.value.length
      ? selectedItems.value.map(item => item.label).join('、')
      : props.placeholder;
  }
  return hasDisplayValue.value ? displayLabel.value : props.placeholder;
});

const showSearch = computed(() => {
  if (typeof props.searchable === 'boolean') return props.searchable;
  const threshold = props.multiple ? 6 : 8;
  return normalizedOptions.value.length > threshold;
});

const panelStyle = computed(() => {
  const style = {};
  if (props.panelMinWidth) style.minWidth = `min(${props.panelMinWidth}, calc(100vw - 24px))`;
  if (props.panelMaxWidth) style.maxWidth = `min(${props.panelMaxWidth}, calc(100vw - 24px))`;
  return style;
});

const filteredOptions = computed(() => {
  if (!showSearch.value) return normalizedOptions.value;
  const kw = keyword.value;
  if (!tokenizeQuery(kw).length) return normalizedOptions.value;
  return normalizedOptions.value.filter(o => matchesKeywords([o.label, o.value, o.desc, o.group], kw));
});

const hasGroups = computed(() => normalizedOptions.value.some(o => o.group));

const groupedSections = computed(() => {
  const list = filteredOptions.value;
  if (!hasGroups.value) {
    return [{ group: '', items: list.map((o, i) => ({ ...o, flatIndex: i })) }];
  }
  const order = [];
  const byGroup = new Map();
  list.forEach(o => {
    const g = o.group || '';
    if (!byGroup.has(g)) {
      byGroup.set(g, []);
      order.push(g);
    }
    byGroup.get(g).push(o);
  });
  let idx = 0;
  return order.map(g => ({
    group: g,
    items: byGroup.get(g).map(o => ({ ...o, flatIndex: idx++ })),
  }));
});

const orderedFilteredOptions = computed(() => (
  groupedSections.value.reduce((acc, sec) => acc.concat(sec.items), [])
));

const metaText = computed(() => {
  const total = normalizedOptions.value.length;
  const matched = orderedFilteredOptions.value.length;
  if (!tokenizeQuery(keyword.value).length) return `共 ${total} 项`;
  return matched ? `命中 ${matched} / ${total}` : '0 项匹配';
});

function scrollActiveIntoView(block = 'nearest') {
  const listEl = listRef.value;
  if (!listEl) return;
  const activeEl = listEl.querySelector('.sd-option.is-active');
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    activeEl.scrollIntoView({ block });
  }
}

function moveActive(step) {
  const list = orderedFilteredOptions.value;
  if (!list.length) {
    activeIndex.value = -1;
    return;
  }
  if (activeIndex.value < 0 || activeIndex.value >= list.length) {
    activeIndex.value = step > 0 ? 0 : list.length - 1;
  } else {
    activeIndex.value = (activeIndex.value + step + list.length) % list.length;
  }
  nextTick(() => scrollActiveIntoView('nearest'));
}

function confirmActive() {
  const list = orderedFilteredOptions.value;
  if (activeIndex.value < 0 || activeIndex.value >= list.length) return;
  const target = list[activeIndex.value];
  if (props.multiple) {
    toggleMultiOption(target.value, !selectedSet.value.has(target.value));
  } else {
    selectSingleOption(target.value);
  }
}

function emitMultiValues(next) {
  const unique = Array.from(new Set(next.map(String)));
  emit('update:modelValue', unique);
  emit('change', unique);
}

function toggleMultiOption(value, checked) {
  const set = new Set(selectedValues.value);
  if (checked) set.add(String(value));
  else set.delete(String(value));
  emitMultiValues(Array.from(set));
}

function selectAllFiltered() {
  const set = new Set(selectedValues.value);
  orderedFilteredOptions.value.forEach(o => set.add(o.value));
  emitMultiValues(Array.from(set));
}

function clearAllSelected() {
  emitMultiValues([]);
}

function selectSingleOption(value) {
  const nextVal = String(value);
  emit('update:modelValue', nextVal);
  emit('change', nextVal);
  closePanel(true);
}

function clearKeyword() {
  keyword.value = '';
  nextTick(() => {
    if (searchRef.value && typeof searchRef.value.focus === 'function') searchRef.value.focus();
  });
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
  const list = orderedFilteredOptions.value;
  const selectedIdx = props.multiple
    ? list.findIndex(o => selectedSet.value.has(o.value))
    : (hasModelValue.value ? list.findIndex(o => o.value === currentValueStr.value) : -1);
  activeIndex.value = selectedIdx >= 0 ? selectedIdx : (list.length ? 0 : -1);
  nextTick(() => {
    if (showSearch.value && searchRef.value && typeof searchRef.value.focus === 'function') {
      searchRef.value.focus();
    }
    scrollActiveIntoView('center');
  });
}

function closePanel(restoreFocus) {
  if (!open.value) return;
  open.value = false;
  keyword.value = '';
  activeIndex.value = -1;
  if (restoreFocus && triggerRef.value && typeof triggerRef.value.focus === 'function') {
    triggerRef.value.focus();
  }
}

function handleNavKeydown(e) {
  if (e.isComposing) return false;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    moveActive(1);
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    moveActive(-1);
    return true;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    confirmActive();
    return true;
  }
  if (e.key === 'Escape' || e.key === 'Esc') {
    e.preventDefault();
    e.stopPropagation();
    closePanel(true);
    return true;
  }
  return false;
}

function onTriggerKeydown(e) {
  if (props.disabled) return;
  if (!open.value) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openPanel();
    } else if (e.key === 'Escape' || e.key === 'Esc') {
      e.stopPropagation();
    }
    return;
  }
  handleNavKeydown(e);
}

function onSearchKeydown(e) {
  handleNavKeydown(e);
}

function onPanelKeydown(e) {
  if (e.target === searchRef.value) return;
  handleNavKeydown(e);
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

watch(keyword, () => {
  if (!open.value) return;
  const list = orderedFilteredOptions.value;
  activeIndex.value = list.length ? 0 : -1;
});

watch(orderedFilteredOptions, list => {
  if (!open.value) return;
  if (!list.length) {
    activeIndex.value = -1;
  } else if (activeIndex.value >= list.length) {
    activeIndex.value = list.length - 1;
  }
});

watch(() => props.disabled, isDisabled => {
  if (isDisabled) closePanel(false);
});

watch(open, isOpen => {
  if (isOpen) attachListeners();
  else detachListeners();
});

onBeforeUnmount(() => {
  detachListeners();
});
</script>
