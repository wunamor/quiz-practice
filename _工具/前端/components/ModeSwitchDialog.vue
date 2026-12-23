<template>
  <div
    id="modeModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="modeModalTitle"
    :hidden="ui.modal !== 'mode'"
    @click.self="quiz.modeModalAction('cancel')"
  >
    <div class="modal">
      <h2 id="modeModalTitle">切换模式会清空当前进度</h2>
      <p id="modeModalText">{{ quiz.modeSwitchText }}</p>
      <label class="chk"><input v-model="quiz.modeTipNo" type="checkbox" id="modeTipNo"><span>以后不再提示</span></label>
      <div class="modal-bar">
        <button type="button" id="modeCancel" data-m="cancel" @click="quiz.modeModalAction('cancel')">取消</button>
        <button type="button" id="modeConfirm" class="primary" data-m="confirm" @click="quiz.modeModalAction('confirm')">确定切换</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 切换模式确认框：文案与「以后不再提示」勾选态都由 quiz store 持有。
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';

const quiz = useQuizStore();
const ui = useUiStore();
</script>
