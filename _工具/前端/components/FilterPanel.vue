<template>
  <div id="filterFold" class="filter-fold" :hidden="!filters.filterOpen">
    <div class="controls">
      <div class="types" id="types" data-ui="types" role="group" aria-label="题型（可多选，不选=全部）">
        <span class="ctl-label">题型（多选，不选=全部）</span>
        <label v-for="([value, label]) in typeDefs" :key="value" class="chk">
          <input
            type="checkbox"
            class="type-cb"
            :value="value"
            :checked="(progress.st.types || []).includes(value)"
            @change="quiz.setTypeChecked(value, $event.target.checked)"
          ><span>{{ label }} <em data-type-count="value">{{ bank.typeCountsPending ? '…' : (bank.currentTypeCounts[value] || 0) }}</em></span>
        </label>
      </div>
      <div class="right-ctls">
        <label data-ui="collection">题目集合
          <select id="collection" aria-label="题目集合" :value="progress.st.collection" @change="quiz.setCollection($event.target.value)">
            <option value="all">全部题目</option>
            <option value="remain">剩余题</option>
            <option value="wrong">错题</option>
            <option value="wrongRemain">剩余错题</option>
            <option value="hot">高频题</option>
          </select>
        </label>
        <label data-ui="mode">模式
          <select id="mode" aria-label="刷题模式" :value="progress.st.mode" @change="onModeChange">
            <option value="mem">背题模式（只看答案）</option>
            <option value="quiz">刷题模式</option>
            <option value="exam">全真模考</option>
          </select>
        </label>
        <label data-ui="order">顺序
          <select id="order" aria-label="题目顺序" :value="progress.st.order" @change="quiz.setOrder($event.target.value)">
            <option value="seq">按题库顺序</option>
            <option value="rand">随机顺序</option>
          </select>
        </label>
        <label id="sortWrap" data-ui="sort" :hidden="!sortWrapVisible">排序
          <select id="sort" aria-label="错题排序" :value="progress.st.wrongSort" @change="quiz.setWrongSort($event.target.value)">
            <option value="wrong">错误次数 ↓</option>
            <option value="rate">错误率 ↓</option>
            <option value="recent">最近做错</option>
            <option value="id">题号顺序</option>
          </select>
        </label>
        <div class="shuffle-wrap" data-ui="shuffle">
          <span class="shuffle-label" aria-hidden="true">&nbsp;</span>
          <button id="shuffle" type="button" title="重新随机排列" @click="onShuffle">重排</button>
        </div>
      </div>
      <div id="tagFilter" class="tag-filter" :hidden="!tags.tagFilterVisible">
        <label class="chapter-select-wrap" title="按章节筛选（单选）">章节
          <select id="chapter" aria-label="章节筛选" :value="progress.st.chapter" @change="tags.setChapter($event.target.value)">
            <option value="">全部章节</option>
            <option v-for="c in tags.chapters" :key="c.key" :value="c.key">{{ c.name }}</option>
          </select>
        </label>
        <div class="point-picker">
          <div class="point-search-wrap">
            <input
              id="pointSearch"
              type="search"
              autocomplete="off"
              placeholder="搜索知识点或章节…"
              aria-label="搜索知识点或章节"
              :value="pointSearchInput"
              @input="onPointSearch"
            >
            <button type="button" id="pointSearchClear" title="清空知识点搜索" aria-label="清空知识点搜索" :hidden="!filters.pointSearch" @click="clearPointSearch">×</button>
          </div>
          <div id="pointPills" class="point-pills" role="group" aria-label="知识点多选（点击切换选中）">
            <template v-if="groups.length">
              <button
                v-for="g in groups"
                :key="g.keys.join(',')"
                type="button"
                class="point-pill"
                :class="{ on: g.on, part: g.part }"
                :data-point-key="g.keys.join(',')"
                :data-point-count="g.keys.length > 1 ? g.keys.length : undefined"
                :data-partial="g.part ? 'true' : undefined"
                :aria-pressed="g.on ? 'true' : 'false'"
                :title="pillTitle(g)"
                @click="tags.togglePointPill(g.keys.join(','))"
              >{{ g.name }}</button>
            </template>
            <span v-else class="stat point-empty">{{ filters.pointSearch ? '没有匹配的知识点' : '当前章节暂无知识点' }}</span>
          </div>
          <div class="point-pills-meta">
            <span id="pointListCount" class="stat">{{ listCountText }}</span>
            <span id="pointSelectedCount" class="stat">{{ selectedCountText }}</span>
          </div>
        </div>
      </div>
    </div>
    <div class="filter-practice">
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
            <!-- 标题与控件行分离：移动端 ? 跟随 select 所在行居中，不再相对整块标题+下拉居中。 -->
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
      <div class="practice-group practice-group-sync">
        <div class="practice-item practice-item-auto-sync">
          <label class="chk">
            <input type="checkbox" id="cfgAutoSync" :checked="autoSyncOn" @change="quiz.setAutoSync($event.target.checked)">
            <span>自动备份（本地快照 + 云端同步）</span>
          </label>
          <span id="syncInfo" class="filter-practice-note" role="status">{{ cloud.syncInfo }}</span>
        </div>
        <div class="practice-item practice-item-interval">
          <label class="filter-select">间隔
            <select id="cfgSyncEvery" aria-label="自动云备份间隔" :value="syncEveryValue" @change="quiz.setSyncEvery(Number($event.target.value))">
              <option value="1">1 分钟</option>
              <option value="5">5 分钟</option>
              <option value="15">15 分钟</option>
              <option value="30">30 分钟</option>
            </select>
          </label>
        </div>
        <div class="practice-item practice-item-now">
          <button type="button" id="syncNowBtn" class="link-btn" data-sync="now" @click="quiz.syncNowAction()">立即备份</button>
        </div>
        <div class="practice-item practice-item-reset">
          <button type="button" id="resetProgressBtn" class="link-btn" data-reset="open" @click="quiz.resetAction('open')">重新刷题…</button>
        </div>
      </div>
    </div>
    <div class="filter-actions">
      <button type="button" id="filterDone" class="primary" data-f="close" @click="ui.filterBarAction('close')">开始刷题 / 收起</button>
    </div>
  </div>
</template>

<script setup>
// 筛选面板：题型胶囊、集合/模式/顺序/排序、考纲章节与知识点、刷题行为与自动备份设置。
// 只读展示与筛选状态直连对应子 store；改题型/集合/顺序/模式切换/设置项等核心编排仍走 quiz。
import { computed, ref, watch } from 'vue';
import { TYPE_DEFS } from '../utils/constants.js';
import HelpTip from './HelpTip.vue';
import { useQuizStore } from '../stores/quiz.js';
import { useFiltersStore } from '../stores/filters.js';
import { useProgressStore } from '../stores/progress.js';
import { useCloudStore } from '../stores/cloud.js';
import { useTagsStore } from '../stores/tags.js';
import { useBankStore } from '../stores/bank.js';
import { useUiStore } from '../stores/ui.js';

const quiz = useQuizStore();
const filters = useFiltersStore();
const progress = useProgressStore();
const cloud = useCloudStore();
const tags = useTagsStore();
const bank = useBankStore();
const ui = useUiStore();

const typeDefs = TYPE_DEFS;
const groups = computed(() => tags.pointGroups.groups);
const autoSyncOn = computed(() => !(progress.st.sync && progress.st.sync.auto === false));
const syncEveryValue = computed(() => String((progress.st.sync && progress.st.sync.everyMin) || 5));
// 错题排序只在错题集合且非随机顺序下显示；随机顺序时隐藏，避免与「随机顺序」语义冲突。
const sortWrapVisible = computed(() =>
  ['wrong', 'wrongRemain'].includes(progress.st.collection) && progress.st.order !== 'rand'
);

// 模式切换：确认弹窗打开时把下拉恢复到当前模式（与旧模板 openModeModal 里的回填一致）。
function onModeChange(e) {
  const next = e.target.value;
  const ok = quiz.requestModeSwitch(next);
  if (!ok) e.target.value = progress.st.mode;
}
function onShuffle(e) {
  const sel = document.getElementById('order');
  if (sel) sel.value = 'rand';
  quiz.shuffle();
}

// 知识点搜索：输入即刻过滤胶囊，但不改已选状态（旧模板 renderPointPills 同语义）。
const pointSearchInput = ref(filters.pointSearch || '');
watch(() => filters.pointSearch, v => { pointSearchInput.value = v; });
function onPointSearch(e) {
  pointSearchInput.value = e.target.value;
  filters.pointSearch = String(e.target.value).trim();
}
function clearPointSearch() {
  tags.resetPointSearch();
  const el = document.getElementById('pointSearch');
  if (el) el.focus();
}
function pillTitle(g) {
  const state = g.on ? '（已选，点击取消）'
    : g.part ? `（已选 ${g.picked}/${g.count}，点击补齐）`
    : g.count > 1 ? `（点击选中 ${g.count} 个知识点）` : '（点击选中）';
  return g.name + (g.chapterText ? ' · ' + g.chapterText : '') + state;
}
const listCountText = computed(() => {
  const g = tags.pointGroups;
  if (g.merged) {
    return g.needle
      ? `匹配 ${g.groups.length} / ${g.allGroups.length} 类知识点（${g.candidates.length} 个）`
      : `共 ${g.allGroups.length} 类知识点（${g.candidates.length} 个）`;
  }
  return g.needle
    ? `匹配 ${g.groups.length} / ${g.candidates.length} 个知识点`
    : `共 ${g.candidates.length} 个知识点`;
});
const selectedCountText = computed(() => {
  const g = tags.pointGroups;
  return g.merged && g.selectedGroups
    ? `已选 ${g.selectedGroups} 类 / ${g.totalSelected} 个`
    : `已选 ${g.totalSelected} 个`;
});
</script>
