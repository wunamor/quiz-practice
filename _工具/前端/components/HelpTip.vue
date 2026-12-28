<template>
  <el-popover
    :visible="open"
    :placement="placement"
    :width="width"
    :show-arrow="true"
    :teleported="true"
    trigger="click"
    role="dialog"
    popper-class="help-tip-popper"
  >
    <!-- role=dialog 让 Element Plus 触发器自动写入 aria-haspopup / aria-expanded / aria-controls。 -->
    <template #reference>
      <button
        ref="btnRef"
        type="button"
        class="help-tip-btn"
        :aria-label="ariaLabel"
        @click.stop.prevent="onClick"
        @mousedown.stop
        @pointerdown.stop
        @mouseenter="onMouseEnter"
        @mouseleave="onMouseLeave"
        @keydown.esc.stop="close"
      >?</button>
    </template>
    <div class="help-tip-content">{{ content }}</div>
  </el-popover>
</template>

<script setup>
// 轻量帮助提示：桌面悬停显示、触屏点击切换，点外部自动关闭；阻止冒泡/默认行为避免误触相邻复选框。
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { hasPhysicalKeyboard } from '../utils/runtime.js';

const props = defineProps({
  content: { type: String, default: '' },
  label: { type: String, default: '' },
  placement: { type: String, default: 'top' },
  width: { type: [Number, String], default: 240 },
});

const open = ref(false);
const btnRef = ref(null);
const ariaLabel = computed(() => props.label || `说明：${props.content}`);

// 桌面端用悬停开关，触屏/无精细指针设备改为点击切换，避免触摸时 mouseenter 抢先常开。
function canHover() {
  return hasPhysicalKeyboard();
}
function close() {
  open.value = false;
}
function onMouseEnter() {
  if (canHover()) open.value = true;
}
function onMouseLeave() {
  if (canHover()) open.value = false;
}
function onClick() {
  if (canHover()) open.value = true;
  else open.value = !open.value;
}

// 点外部关闭：捕获阶段先收起当前提示，按钮自身与弹层内部点击不误关。
function onDocClick(e) {
  if (!open.value) return;
  const target = e.target;
  const btn = btnRef.value;
  if (btn && target instanceof Node && btn.contains(target)) return;
  if (target instanceof Element && target.closest('.help-tip-popper')) return;
  open.value = false;
}

watch(open, val => {
  if (typeof document === 'undefined') return;
  if (val) document.addEventListener('click', onDocClick, true);
  else document.removeEventListener('click', onDocClick, true);
});
onBeforeUnmount(() => {
  if (typeof document !== 'undefined') document.removeEventListener('click', onDocClick, true);
});
</script>
