<template>
  <div
    id="practiceModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="practiceTitle"
    :hidden="ui.modal !== 'practice'"
    @click.self="quiz.closePracticeModal()"
  >
    <div class="modal practice-settings-modal">
      <div class="modal-head">
        <h2 id="practiceTitle">刷题设置</h2>
        <button type="button" id="practiceClose" title="关闭" aria-label="关闭刷题设置" @click="quiz.closePracticeModal()">×</button>
      </div>
      <div class="filter-practice practice-modal-body">
        <section class="practice-section">
          <div class="practice-section-title">刷题偏好</div>
          <div class="practice-group practice-group-practice">
            <div class="practice-item">
              <div class="practice-item-head">
                <label class="chk">
                  <input type="checkbox" id="cfgShuffleOptions" :checked="progress.shuffleOptions" @change="quiz.setShuffleOptions($event.target.checked)">
                  <span>选项乱序</span>
                </label>
                <HelpTip
                  label="选项乱序说明"
                  content="默认开启；关闭后选项严格按题库原顺序展示（错题集共用此设置）"
                />
              </div>
            </div>
            <div class="practice-item">
              <div class="practice-item-head">
                <label class="chk">
                  <input type="checkbox" id="cfgDropWrong" :checked="progress.dropWrongOnCorrect" @change="quiz.setDropWrongOnCorrect($event.target.checked)">
                  <span>答对后自动移出错题集</span>
                </label>
                <HelpTip
                  label="答对后自动移出错题集说明"
                  content="关闭后答对仍计入「已掌握」，题目保留在错题集，可用 S 手动移出"
                />
              </div>
            </div>
            <div class="practice-item">
              <div class="practice-item-head practice-item-head-mode">
                <span class="filter-select-title">填空判定</span>
                <div class="filter-select-row">
                  <label class="filter-select">
                    <select id="cfgAnswerMode" aria-label="填空自动判定模式" :value="progress.answerMode" @change="quiz.setAnswerMode($event.target.value)">
                      <option value="lenient">宽松（忽略大小写/标点/空白）</option>
                      <option value="strict">严格（合并连续空白）</option>
                    </select>
                  </label>
                  <HelpTip
                    label="填空判定说明"
                    content="仅对填空题生效；答对自动进入下一题，答错加入错题集"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="practice-section">
          <div class="practice-section-title-row">
            <span class="practice-section-title">简答题自动对照（仅当前科目生效）</span>
            <HelpTip
              label="简答题自动对照说明"
              content="按科目独立保存，可在「管理全部科目」中集中批量配置。关闭后显示答案仅呈现参考答案与解析，隐藏匹配判定、逐词对照与重新检测按钮，由你自评"
            />
            <button
              type="button"
              id="openShortCheckManagerBtn"
              class="link-btn short-check-manage-btn"
              @click="openShortCheckManager"
            >管理全部科目</button>
          </div>
          <div class="practice-group practice-group-short-check">
            <div class="practice-item">
              <div class="practice-item-head practice-item-head-mode">
                <span class="filter-select-title">自动比对与逐词对照</span>
                <div class="filter-select-row">
                  <label class="filter-select">
                    <select
                      id="cfgShortAnswerCheckMode"
                      aria-label="简答题自动对照（仅当前科目生效）"
                      :value="progress.shortAnswerCheckMode"
                      @change="quiz.setShortAnswerCheckMode($event.target.value)"
                    >
                      <option value="off">关闭（仅展示答案与解析）</option>
                      <option value="loose">宽松（忽略大小写/标点/空白）</option>
                      <option value="strict">严格（保留大小写/标点对照）</option>
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="practice-section">
          <div class="practice-section-title-row">
            <span class="practice-section-title">英语自动发音</span>
            <HelpTip
              label="英语自动发音说明"
              :content="speechHelpContent"
            />
          </div>
          <div class="practice-group practice-group-speech">
            <div class="practice-item">
              <div class="practice-item-head">
                <label class="chk">
                  <input type="checkbox" id="cfgAutoSpeakWord" :checked="progress.autoSpeakWord" @change="quiz.setAutoSpeakWord($event.target.checked)">
                  <span>自动读单词</span>
                </label>
              </div>
            </div>
            <div class="practice-item">
              <div class="practice-item-head">
                <label class="chk">
                  <input type="checkbox" id="cfgAutoSpeakSentence" :checked="progress.autoSpeakSentence" @change="quiz.setAutoSpeakSentence($event.target.checked)">
                  <span>自动读句子</span>
                </label>
              </div>
            </div>
          </div>
        </section>

        <section class="practice-section">
          <div class="practice-section-title-row">
            <span class="practice-section-title">错题间隔重练</span>
            <HelpTip
              label="错题间隔重练说明"
              :content="requeueHelpContent"
            />
          </div>
          <div class="practice-group practice-group-requeue">
            <SelectDropdown
              control-id="requeueScopeChecks"
              multiple
              aria-label="生效范围（可多选）"
              :model-value="progress.requeueCollections"
              :options="scopeDropdownOptions"
              placeholder="已关闭（未勾选生效集合）"
              :max-visible-tags="2"
              searchable="auto"
              @update:model-value="quiz.setRequeueCollections($event)"
            />
            <div class="requeue-num-group">
              <label class="filter-select requeue-num-label" for="cfgRequeueBase">
                <span>重练基数 B</span>
                <span class="requeue-input-wrap">
                  <input
                    id="cfgRequeueBase"
                    type="number"
                    min="1"
                    max="50"
                    step="1"
                    :disabled="requeueOff"
                    :value="progress.requeueBase"
                    @change="onRequeueBaseChange"
                  >
                  <span>题</span>
                </span>
              </label>
              <label class="filter-select requeue-num-label" for="cfgRequeueMultiplier">
                <span>答对倍增 n</span>
                <span class="requeue-input-wrap">
                  <input
                    id="cfgRequeueMultiplier"
                    type="number"
                    min="1"
                    max="5"
                    step="0.5"
                    :disabled="requeueOff"
                    :value="progress.requeueMultiplier"
                    @change="onRequeueMultChange"
                  >
                  <span>倍</span>
                </span>
              </label>
              <label class="filter-select requeue-num-label" for="cfgRequeueMaxRetries">
                <span>达标答对</span>
                <span class="requeue-input-wrap">
                  <input
                    id="cfgRequeueMaxRetries"
                    type="number"
                    min="1"
                    max="5"
                    step="1"
                    :disabled="requeueOff"
                    :value="progress.requeueMaxRetries"
                    @change="onRequeueMaxChange"
                  >
                  <span>次</span>
                </span>
              </label>
            </div>
            <div id="requeueRuleHint" class="filter-practice-note requeue-rule-hint">{{ requeueRuleHint }}</div>
          </div>
        </section>
      </div>
      <div class="modal-bar practice-modal-bar">
        <button type="button" id="resetProgressBtn" class="link-btn" data-reset="open" @click="openResetFromPractice">重新刷题…</button>
        <button type="button" id="practiceDone" class="primary" @click="quiz.closePracticeModal()">完成</button>
      </div>
    </div>
  </div>
</template>

<script setup>
// 纯刷题设置弹窗：刷题偏好、错题间隔重练与重新刷题；备份与同步已独立至 RecordDialog。
import { computed } from 'vue';
import HelpTip from './HelpTip.vue';
import SelectDropdown from './SelectDropdown.vue';
import { ENABLE_EXAM_MODE, ENABLE_HOT_COLLECTION } from '../utils/constants.js';
import { useQuizStore } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';
import { useProgressStore } from '../stores/progress.js';

const inactiveModesText = ENABLE_EXAM_MODE ? '背题与模考' : '背题模式';
const speechHelpContent = `仅在英语科目刷题模式显示答案或判题时生效；答对单词时会有限等待读音播完（上限 2.8 秒）再跳题，播放失败回退 650ms；${inactiveModesText}不自动朗读`;
const requeueHelpContent = `仅在刷题模式生效（${inactiveModesText}不触发）；可多选生效集合，全部取消即关闭。答错进入重练（0 阶，间隔 B）；每次答对升 1 阶且间隔 ×n，达标 M 次后移出；答错退 1 阶且间隔 ÷n（单题累计答错 M+3 次本轮止损）`;

const allScopeOptions = [
  { key: 'wrongRemain', label: '剩余错题' },
  { key: 'remain', label: '剩余题' },
  { key: 'all', label: '全部题目' },
  { key: 'wrong', label: '错题' },
  { key: 'hot', label: '高频题' },
];
const scopeOptions = ENABLE_HOT_COLLECTION
  ? allScopeOptions
  : allScopeOptions.filter(item => item.key !== 'hot');
const scopeDropdownOptions = scopeOptions.map(item => ({ value: item.key, label: item.label }));

const quiz = useQuizStore();
const ui = useUiStore();
const progress = useProgressStore();

const requeueOff = computed(() => progress.requeueCollections.length === 0);
const requeueRuleHint = computed(() => {
  if (requeueOff.value) return `未勾选生效集合，已关闭间隔重练（${inactiveModesText}始终不触发）`;
  const base = progress.requeueBase;
  const mult = progress.requeueMultiplier;
  const target = progress.requeueMaxRetries;
  const gapAt = lvl => Math.max(1, Math.min(200, Math.round(base * Math.pow(mult, lvl))));
  let steps;
  if (target <= 3) {
    steps = Array.from({ length: target }, (_, i) => `${gapAt(i)}(${i}/${target})`).join(' → ');
  } else {
    steps = `${gapAt(0)}(0/${target}) → ${gapAt(1)}(1/${target}) → … → ${gapAt(target - 1)}(${target - 1}/${target})`;
  }
  return `错 → ${steps} → 移出；答错退 1 阶且间隔 ÷${mult}`;
});

function onRequeueBaseChange(e) {
  quiz.setRequeueBase(e.target.value);
  e.target.value = String(progress.requeueBase);
}
function onRequeueMultChange(e) {
  quiz.setRequeueMultiplier(e.target.value);
  e.target.value = String(progress.requeueMultiplier);
}
function onRequeueMaxChange(e) {
  quiz.setRequeueMaxRetries(e.target.value);
  e.target.value = String(progress.requeueMaxRetries);
}
function openResetFromPractice() {
  quiz.closePracticeModal();
  quiz.resetAction('open');
}
function openShortCheckManager() {
  quiz.closePracticeModal();
  ui.openShortCheckModal();
}
</script>
