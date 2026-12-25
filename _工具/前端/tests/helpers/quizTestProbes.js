// 测试探针：原先挂在 stores/quiz.js 末尾、仅测试使用的 whenIdle / bankState / 自动同步探针 /
// setState 等辅助，改由本 helper 直接经各子 store 读取，避免生产 store 携带测试入口。
// 所有函数都在调用时按当前 pinia 动态解析 store，语义与原 quiz.js 上的探针保持一致。
import { QuizCore } from '../../utils/storage/core.js';
import { useQuizStore } from '../../stores/quiz.js';
import { useProgressStore } from '../../stores/progress.js';
import { useFiltersStore } from '../../stores/filters.js';
import { useUiStore } from '../../stores/ui.js';
import { useCloudStore } from '../../stores/cloud.js';
import { useBankStore } from '../../stores/bank.js';
import { useExamStore } from '../../stores/exam.js';
import { useJumpStore } from '../../stores/jump.js';
import { useTagsStore } from '../../stores/tags.js';

// 聚合各子 store 的在途请求 Promise（题库窗口 / 模考 / 题号索引 / 标签目录）。
export function pendingPromises() {
  const list = [];
  useBankStore().pendingList().forEach(p => list.push(p));
  useExamStore().pendingList().forEach(p => list.push(p));
  useJumpStore().pendingList().forEach(p => list.push(p));
  useTagsStore().pendingList().forEach(p => list.push(p));
  return list;
}

// 当前是否已无在途请求与加载态（库窗口 / 模考 / 标签目录）。
function isIdle() {
  const bank = useBankStore().bank;
  return !bank.loading && !bank.loadingMore
    && !useExamStore().examMeta.loading && useTagsStore().tagBusy === 0;
}

// 等异步题库 / 组卷 / 标签请求与自动跳题定时器收尾（假 DOM 回归用）。
export async function whenIdle() {
  for (let i = 0; i < 100; i++) {
    const pending = pendingPromises();
    if (pending.length) await Promise.all(pending.map(p => Promise.resolve(p).catch(() => {})));
    if (isIdle()) {
      await new Promise(r => setTimeout(r, 0));
      if (isIdle()) break;
    } else {
      await new Promise(r => setTimeout(r, 0));
    }
  }
}

// 直接触发一次底层自动同步 tick（cloud store 探针）。
export function autoSyncTick() { return useCloudStore().autoSyncTick(); }

// 自动同步运行态快照（cloud store 探针，保留原 quiz.autoSyncStateInfo() 语义）。
export function autoSyncStateInfo() { return useCloudStore().autoSyncStateInfo(); }

// 当前题库窗口快照（bank store 探针）。
export function bankState() { return useBankStore().bankState(); }

// 直接改筛选关键词（不落盘、不重绘，保持原 setKeywordRaw 语义）。
export function setKeywordRaw(value) { useFiltersStore().kw = String(value == null ? '' : value); }

// 直接灌入一份存档状态并复位视图：步骤与顺序沿用原 quiz.setState()。
export function setState(next) {
  const quiz = useQuizStore();
  quiz.ensureQuizHost();
  const progress = useProgressStore();
  progress.setSt(QuizCore.normalizeState(next));
  // 保留知识点搜索与已进入题标记，只清会话瞬态并标记题库重载。
  quiz.resetTransientForReload({ keepPointSearch: true, keepPrepared: true, clearTransient: true });
  useExamStore().cancelExamLoad();
  useExamStore().resetExamState();
  useUiStore().applyUiDom();
  quiz.syncView();
}
