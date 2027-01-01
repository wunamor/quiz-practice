<template>
  <div
    id="helpModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="helpTitle"
    :hidden="ui.modal !== 'help'"
    @click.self="ui.closeHelp()"
  >
    <div class="modal help">
      <div class="modal-head">
        <h2 id="helpTitle">快捷键说明大全</h2>
        <button type="button" id="helpClose" data-h="close" title="关闭" aria-label="关闭快捷键说明" @click="ui.closeHelp()">×</button>
      </div>
      <p class="help-note">选项字母按选项乱序后的当前显示顺序计算；搜索框、简答作答框等输入框里打字时不会触发快捷键。点击题卡顶部「1 / N 题」可打开题号网格快速跳题。</p>
      <h3 class="help-sec">通用</h3>
      <dl class="kbd-grid">
        <dt><kbd>?</kbd></dt><dd>打开 / 关闭本快捷键大全</dd>
        <dt><kbd>Esc</kbd></dt><dd>关闭弹窗；收起展开的筛选面板；切换模式确认框里等于「取消」</dd>
        <dt><kbd>←</kbd> / <kbd>K</kbd>　<kbd>→</kbd> / <kbd>J</kbd></dt><dd>上一题 / 下一题</dd>
        <dt><kbd>Q</kbd></dt><dd>向 AI 提问当前题目（刷题 / 背题模式）</dd>
      </dl>
      <h3 class="help-sec">刷题模式</h3>
      <dl class="kbd-grid">
        <dt><kbd>A</kbd>~<kbd>F</kbd> / <kbd>1</kbd>~<kbd>6</kbd></dt><dd>选择当前显示的选项（单选、判断选完自动判题；多选可反复勾选）</dd>
        <dt><kbd>Space</kbd> / <kbd>Enter</kbd></dt><dd>提交已选答案（多选用它判定）；填空题有草稿时按 Enter 同口径检查答案；已判题时进入下一题；未作答时显示答案</dd>
        <dt><kbd>Ctrl+Enter</kbd></dt><dd>显示 / 隐藏答案（非输入状态）</dd>
        <dt><kbd>S</kbd></dt><dd>加入 / 移出错题集</dd>
        <dt><kbd>C</kbd></dt><dd>自评判对（会）</dd>
        <dt><kbd>X</kbd></dt><dd>自评判错（不会）</dd>
      </dl>
      <h3 class="help-sec">背题模式</h3>
      <dl class="kbd-grid">
        <dt><kbd>←</kbd> / <kbd>K</kbd>　<kbd>→</kbd> / <kbd>J</kbd></dt><dd>上一题 / 下一题</dd>
        <dt>其他键</dt><dd>选项字母、数字和判题键在背题模式不生效，避免误计分（<kbd>Q</kbd> 可问 AI）</dd>
      </dl>
      <template v-if="ENABLE_EXAM_MODE">
        <h3 class="help-sec">全真模考</h3>
        <dl class="kbd-grid">
          <dt><kbd>A</kbd>~<kbd>F</kbd> / <kbd>1</kbd>~<kbd>6</kbd></dt><dd>选择选项；单选、判断选完自动跳下一题，多选可反复勾选</dd>
          <dt><kbd>←</kbd> / <kbd>K</kbd>　<kbd>→</kbd> / <kbd>J</kbd></dt><dd>上一题 / 下一题</dd>
          <dt><kbd>Space</kbd> / <kbd>Enter</kbd></dt><dd>交卷并批改（先弹二次确认，未做完会提示剩余题数）</dd>
        </dl>
      </template>
      <ul class="help-list">
        <li>切换模式确认框、题号跳转弹窗打开时，答题和翻题快捷键暂停，<kbd>Esc</kbd> 关闭当前弹窗。</li>
        <li>快捷键说明弹窗打开时，答题和翻题快捷键暂停。</li>
        <li>{{ ENABLE_EXAM_MODE ? '模考交卷后快捷键暂停；背题模式不支持选答和判题。' : '背题模式不支持选答和判题。' }}</li>
      </ul>
      <div class="modal-bar help-bar">
        <label class="chk"><input v-model="ui.helpDismissChecked" type="checkbox" id="helpDismissChk"><span>以后不再自动显示</span></label>
        <button type="button" class="primary" data-h="close" @click="ui.closeHelp()">知道了</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 快捷键大全：纯静态文案，弹窗开关与「以后不再自动显示」勾选态直连 ui store。
import { ENABLE_EXAM_MODE } from '../utils/constants.js';
import { useUiStore } from '../stores/ui.js';

const ui = useUiStore();
</script>
