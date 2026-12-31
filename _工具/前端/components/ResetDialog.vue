<template>
  <div
    id="resetModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="resetTitle"
    :hidden="ui.modal !== 'reset'"
    @click.self="ui.closeModal('reset')"
  >
    <div class="modal">
      <h2 id="resetTitle">重新刷题</h2>
      <p id="resetText">{{ resetText }}</p>
      <p v-if="quiz.resetFromDone" id="resetDoneNote" class="reset-done-note">{{ doneNote }}</p>
      <div class="reset-scope" role="radiogroup" aria-label="重新刷题范围">
        <span class="ctl-label">重刷范围</span>
        <label class="chk"><input v-model="quiz.resetScope" type="radio" name="resetScope" id="resetScopeAll" value="all"><span>全部题目</span></label>
        <label class="chk"><input v-model="quiz.resetScope" type="radio" name="resetScope" id="resetScopeWrong" value="wrong"><span>仅错题集</span></label>
      </div>
      <label class="chk"><input v-model="quiz.resetHard" type="checkbox" id="resetHard"><span>{{ hardLabel }}</span></label>
      <label class="chk"><input v-model="quiz.resetBackup" type="checkbox" id="resetBackup"><span>重置前先下载当前记录备份（.json）</span></label>
      <div class="modal-bar">
        <button type="button" id="resetCancel" data-reset="cancel" @click="quiz.resetAction('cancel')">取消</button>
        <button type="button" id="resetConfirm" class="primary" data-reset="confirm" @click="quiz.resetAction('confirm')">确定重新刷题</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 重新刷题确认框：选择重刷范围（全部题目 / 仅错题集）与温和 / 彻底两档，并支持重置前自动下载备份。
// 关闭动作直连 ui store，重置确认/取消仍走 quiz 核心编排（resetScope/resetHard/resetBackup → finalizeReset）。
import { computed } from 'vue';
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';
import { getCollectionPolicy } from '../domain/collections.js';

const quiz = useQuizStore();
const ui = useUiStore();

const isWrongScope = computed(() => quiz.resetScope === 'wrong');
// 目标跳转集合与文案统一从集合策略表派生，避免在弹窗里硬编码集合名。
const targetLabel = computed(() => {
  const scopePolicy = getCollectionPolicy(isWrongScope.value ? 'wrong' : 'all');
  return getCollectionPolicy(scopePolicy.redoTarget).label;
});
const resetText = computed(() => {
  if (isWrongScope.value) {
    return quiz.resetHard
      ? '将彻底重置当前错题集内题目的本轮进度、答题统计、已掌握与错题记录；不会清空其他题目的普通已刷题进度与统计，详细操作需再次确认。'
      : '仅重置当前错题集内题目的本轮进度（已做标记、已显示解析、当前选择与草稿），并让错题重新回到「剩余错题」等待重刷；保留答题统计、错题本及其他题目的普通进度，错题自身的已掌握标记会被清除；默认先下载一份 .json 备份。';
  }
  return quiz.resetHard
    ? '会清空当前科目的全部进度与答题统计、已掌握和错题本（需再次确认），并让重刷选项重新洗牌；默认先自动下载一份 .json 备份。'
    : '会清空当前科目的本轮进度（已做标记、已显示解析、当前选择与题号），保留答题统计、已掌握和错题本，并让重刷选项重新洗牌；默认先自动下载一份 .json 备份。';
});
// 完成卡「再刷一轮」的联动说明：明确告知确认后会切到哪个集合、是否保留题型筛选。
const doneNote = computed(() => (isWrongScope.value
  ? `确认后会重置错题集本轮进度，错题重新放回「${targetLabel.value}」，并自动切换到「${targetLabel.value}」从第 1 题开始（当前题型筛选保留）。`
  : `确认后会重置全部题目本轮进度，并自动切换到「${targetLabel.value}」从第 1 题开始（当前题型筛选保留）。`));
const hardLabel = computed(() => (isWrongScope.value
  ? '彻底重置：同时清空错题集内题目的答题统计、已掌握和错题记录（需再次确认，不影响其他题目）'
  : '彻底重置：同时清空答题统计、已掌握和错题本（需再次确认）'));
</script>
