<template>
  <div
    id="uiModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="uiTitle"
    :hidden="ui.modal !== 'ui'"
    @click.self="quiz.closeUiModal()"
  >
    <div class="modal ui-modal">
      <div class="modal-head">
        <h2 id="uiTitle">界面显示</h2>
        <button type="button" id="uiClose" data-u="close" title="关闭" aria-label="关闭界面显示设置" @click="quiz.closeUiModal()">×</button>
      </div>
      <p class="help-note">只影响电脑宽屏；手机端保持原布局。配置会跟随学习记录一起同步。</p>
      <label class="chk">
        <input type="checkbox" id="uiCompact" :checked="eff.compact" @change="quiz.setUiCompact($event.target.checked)">
        <span>精简版（隐藏说明性文字，收紧间距）</span>
      </label>
      <div id="uiModules" class="ui-modules">
        <div v-for="grp in groups" :key="grp.name" class="ui-group">
          <div class="ui-group-title">{{ grp.name }}</div>
          <label v-for="def in grp.items" :key="def.key" class="chk">
            <input
              type="checkbox"
              class="ui-module-cb"
              :value="def.key"
              :checked="!!eff.modules[def.key]"
              @change="quiz.setUiModule(def.key, $event.target.checked)"
            ><span>{{ def.label }}</span>
          </label>
        </div>
      </div>
      <div class="modal-bar">
        <button type="button" data-u="help" @click="quiz.uiAction('help')">快捷键说明</button>
        <button type="button" data-u="reset" @click="quiz.uiAction('reset')">恢复默认</button>
        <button type="button" class="primary" data-u="close" @click="quiz.uiAction('close')">完成</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 桌面端界面显示设置：精简版预设 + 按模块显隐（写入 st.ui，随记录一起同步）。
import { computed } from 'vue';
import { UI_MODULE_DEFS } from '../utils/uiConfig.js';
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';

const quiz = useQuizStore();
const ui = useUiStore();
const eff = computed(() => quiz.effectiveUi);

// 按 UI_MODULE_DEFS 的 group 顺序分组渲染，与旧 renderUiModules 的 .ui-group 结构一致。
const groups = computed(() => {
  const out = [];
  UI_MODULE_DEFS.forEach(def => {
    let g = out[out.length - 1];
    if (!g || g.name !== def.group) { g = { name: def.group, items: [] }; out.push(g); }
    g.items.push(def);
  });
  return out;
});
</script>
