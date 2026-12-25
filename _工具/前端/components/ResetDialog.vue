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
      <p id="resetText">会清空当前科目的本轮进度（已做标记、已显示解析、当前选择与题号），保留答题统计、已掌握和错题本；默认先自动下载一份 .json 备份。</p>
      <label class="chk"><input v-model="quiz.resetHard" type="checkbox" id="resetHard"><span>彻底重置：同时清空答题统计、已掌握和错题本（需再次确认）</span></label>
      <label class="chk"><input v-model="quiz.resetBackup" type="checkbox" id="resetBackup"><span>重置前先下载当前记录备份（.json）</span></label>
      <div class="modal-bar">
        <button type="button" id="resetCancel" data-reset="cancel" @click="quiz.resetAction('cancel')">取消</button>
        <button type="button" id="resetConfirm" class="primary" data-reset="confirm" @click="quiz.resetAction('confirm')">确定重新刷题</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 重新刷题确认框：温和 / 彻底两档 + 重置前自动下载备份；关闭动作直连 ui store，
// 重置确认/取消仍走 quiz 核心编排（强耦合 resetHard/resetBackup 与 finalizeReset）。
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';

const quiz = useQuizStore();
const ui = useUiStore();
</script>
