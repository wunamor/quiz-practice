// 统一刷题 SPA 的常量与文案映射：与旧模板保持同一口径，改这里即可影响全站。
import { QuizCore } from './storage/core.js';

export const PAGE_SIZE = 30;
export const PREFETCH_RATIO = 0.65;
export const PREFETCH_REMAIN = 8;
export const MAX_FILTER_IDS = 1000;
export const INDEX_LIMIT = 1000;
export const JUMP_PAGE_SIZE = 100;
export const ANCHOR_LEAD = 15;
export const NOTE_SAVE_DEBOUNCE = 600;
export const LS_PREFIX = 'xxtquiz::';
// 最近一次实际答题的科目 key：仅本机 localStorage 记录，不进 st / 备份 / 云同步。
export const LAST_SUBJECT_KEY = LS_PREFIX + 'last-subject';
// AI 平台 API Key 本地隐私存储键：仅存本机浏览器，严禁写入 st / 快照 / 备份导出 / 云同步请求体。
export const AI_SECRETS_KEY = LS_PREFIX + 'ai-secrets';
// AI 站内问答本地 LRU 对话缓存键：仅存本机浏览器，严禁写入 st / 快照 / 备份导出 / 云同步请求体。
export const AI_CHAT_CACHE_KEY = LS_PREFIX + 'ai-chat-cache';
// 浏览器跳转复用旧会话时的固定窗口名。
export const AI_WINDOW_NAME = 'xxtquiz_ai_tab';
// 跨科目共用的全局配置（刷题选项 / 自动备份 / 界面显示 / 提示开关），走独立云记录键同步。
export const GLOBAL_SETTINGS_KEY = 'global-settings';
export const GLOBAL_SETTINGS_LS_KEY = LS_PREFIX + GLOBAL_SETTINGS_KEY;
export const LEGACY_SHARED_KEY = 'xxtquiz::期末考试 · 期末刷题';
export const RECORD_APP = 'xxtquiz-record';

export const TYPE_DEFS = QuizCore.TYPE_DEFS;
export const UI_MODULE_KEYS = QuizCore.UI_MODULE_KEYS;

export const COLL_NAME = {all: '全部题目', remain: '剩余题', wrong: '错题', wrongRemain: '剩余错题', hot: '高频题'};
export const MODE_NAME = {mem: '背题模式', quiz: '刷题模式', exam: '全真模考'};
export const SORT_NAME = {wrong: '按错误次数', rate: '按错误率', recent: '按最近做错', id: '按题号顺序'};

// 暂缓开放功能的显式特性开关：底层 stores/exam.js 与 domain/collections.js 能力完整保留，
// 后续需要恢复「高频题」或「全真模考」入口时只需将对应开关改为 true。
export const ENABLE_HOT_COLLECTION = false;
export const ENABLE_EXAM_MODE = false;

/**
 * 将当前被特性开关隐藏的 collection / mode 安全回退到可用默认值（remain / quiz）。
 * @param {object} st 学习状态对象。
 * @returns {boolean} 是否发生了回退修改。
 */
export function sanitizeDisabledFeatures(st) {
  if (!st || typeof st !== 'object') return false;
  let changed = false;
  if (!ENABLE_HOT_COLLECTION && st.collection === 'hot') {
    st.collection = 'remain';
    changed = true;
  }
  if (!ENABLE_EXAM_MODE && st.mode === 'exam') {
    st.mode = 'quiz';
    changed = true;
  }
  return changed;
}

export const TYPE_SCORE = {single: 1, multi: 2, judge: 1};
export const DEFAULT_EXAM_RATIO = {single: 60, multi: 5, judge: 10};

// 快捷键映射：A~F 与 1~6 都映射到当前显示顺序的选项下标。
export const KEYMAP = {a: 0, b: 1, c: 2, d: 3, e: 4, f: 5, '1': 0, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5};

// 题型筛选只列客观题四组；各科注册表 counts 也按这四组统计。
export const TYPE_GROUPS = ['single', 'multi', 'judge', 'short'];

export const ROUTE_PRESETS = {
  practice: {mode: 'quiz', collection: 'all'},
  memory: {mode: 'mem', collection: 'all'},
  exam: {mode: 'exam', collection: 'all'},
  wrong: {mode: 'quiz', collection: 'wrong'},
  'wrong-book': {mode: 'mem', collection: 'wrong'},
  hot: {mode: 'quiz', collection: 'hot'},
  search: {mode: 'quiz', collection: 'all', focusSearch: true},
};
