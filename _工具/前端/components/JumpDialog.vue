<template>
  <div
    id="jumpModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="jumpTitle"
    :hidden="ui.modal !== 'jump'"
    @click.self="jump.closeJumpModal()"
  >
    <div class="modal jump-modal">
      <div class="modal-head">
        <h2 id="jumpTitle">题号跳转</h2>
        <button type="button" id="jumpClose" data-j="close" title="关闭" aria-label="关闭题号跳转" @click="jump.closeJumpModal()">×</button>
      </div>
      <p id="jumpNote" class="help-note">{{ view.note }}</p>
      <div
        id="jumpTypes"
        class="jump-types"
        role="group"
        aria-label="题型筛选（多选，不选=全部）"
        :hidden="!view.pillsVisible"
      >
        <button
          v-for="p in view.pills"
          :key="p.g"
          type="button"
          class="jump-type-pill"
          :data-jt="p.g"
          :aria-pressed="p.pressed ? 'true' : 'false'"
          :title="p.title"
          @click="jump.jumpGridAction('type:' + p.g)"
        >{{ p.label }} {{ p.n }}</button>
      </div>
      <div class="jump-legend" id="jumpLegend" aria-hidden="true">
        <span v-for="l in view.legend" :key="l.key"><i class="jdot" :class="l.key"></i>{{ l.label }}{{ l.count === null ? '' : ' ' + l.count }}</span>
      </div>
      <div id="jumpGrid" class="jump-grid" role="group" aria-label="题号网格">
        <span v-if="!view.items.length" class="stat point-empty">当前筛选条件下没有可跳转的题目</span>
        <template v-else>
          <button
            v-for="item in view.items"
            :key="item.idx"
            type="button"
            :class="itemClass(item)"
            :data-jump-idx="item.idx"
            :data-jump-id="item.id"
            :aria-label="itemAria(item)"
            :aria-current="item.current ? 'true' : null"
            @click="jump.jumpTo(item.idx)"
          >{{ item.pos }}</button>
        </template>
      </div>
      <div id="jumpPager" class="jump-pager" :hidden="!view.pagerVisible">
        <template v-if="view.pagerVisible">
          <button type="button" data-jp="prev" :disabled="view.page <= 0" title="上一屏题号" @click="jump.jumpGridAction('prev')">‹ 上一页</button>
          <span class="jump-page-note">第 {{ view.page + 1 }} / {{ view.pages }} 屏</span>
          <button type="button" data-jp="next" :disabled="view.page >= view.pages - 1" title="下一屏题号" @click="jump.jumpGridAction('next')">下一页 ›</button>
          <label class="stat">跳转到题号 <input id="jumpGoto" ref="gotoInput" type="number" min="1" step="1" placeholder="题号" aria-label="跳转到题号"></label>
          <button type="button" data-jp="goto" title="定位到该题号所在屏（也可回车）" @click="gotoJump">定位</button>
        </template>
      </div>
      <div class="modal-bar">
        <button type="button" class="primary" data-j="close" @click="jump.closeJumpModal()">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 题号跳转弹窗：题型胶囊 / 图例 / 网格 / 分页定位条全部由 Vue 模板渲染，
// 点击事件直接绑定到 jump store 动作（不再做 HTML 字符串拼接和事件委托）。
import { computed, ref } from 'vue';
import { useJumpStore } from '../stores/jump.js';
import { useUiStore } from '../stores/ui.js';

const jump = useJumpStore();
const ui = useUiStore();
const view = computed(() => jump.jumpView);
// 定位输入框保持非受控，键盘 Enter 仍由 useShortcuts 读取同一元素。
const gotoInput = ref(null);

const STATE_CLASS = { right: 'is-right', wrong: 'is-wrong', done: 'is-done', todo: 'is-todo' };

// 网格题号按钮的类名：状态色 + 当前题高亮。
function itemClass(item) {
  return 'jump-item ' + (STATE_CLASS[item.state] || 'is-todo') + (item.current ? ' is-current' : '');
}

// 网格题号的无障碍标签：模考区分已做/未做，刷题区分正确/错误/未做。
function itemAria(item) {
  const s = item.state;
  const stateText = view.value.modeIsExam
    ? (s === 'done' ? '已做' : '未做')
    : (s === 'right' ? '正确' : s === 'wrong' ? '错误' : '未做');
  return `第 ${item.pos} 题，${stateText}${item.current ? '，当前题' : ''}`;
}

// 分页条「定位」按钮：读取输入框当前值交给 jumpGridAction('goto')。
function gotoJump() {
  jump.jumpGridAction('goto', gotoInput.value ? gotoInput.value.value : '');
}
</script>
