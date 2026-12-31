/**
 * 内置答题切面插件统一出口。
 *
 * 默认注册顺序（`before` 与 `after` 均严格按此顺序同步执行）：
 * 1. `lock-guard`         — `before`：判题锁/空题/模式守卫；`after`：加判题锁（在 `st.idx`/题池变更前锁住当前题）。
 * 2. `session-keep`       — `after`：按集合策略 `keepOnAction` 写入 `sessionKept`（防动态集合题池瞬移）。
 * 3. `requeue`            — `after`：计算阶梯重练状态转移并产出 `ctx.rqInfo`（含 `deferMaster`），或按需清理重练条目。
 * 4. `wrong-book`         — `after`：执行 `recordAttempt`（错题本入账/答对移出）、合成 `filters.verdict`、执行 `ctx.afterAttempt`。
 * 5. `persist`            — `after`：触发 `save()`（本机落盘 + 快照 + 云脏标记）及 `last-subject` 兜底写入。
 * 6. `view-and-auto-next` — `after`：刷新视图 `syncView()`，并在末尾调度 `autoNextTimer` 与英语朗读等异步副作用。
 *
 * 扩展自定义插件时，推荐在默认管线末尾通过 `pipeline.use(myPlugin)` 挂载，避免破坏上述内置不变量。
 */
export { createLockGuardPlugin } from './lockGuardPlugin.js';
export { createSessionKeepPlugin } from './sessionKeepPlugin.js';
export { createRequeueController, createRequeuePlugin, REQUEUE_COLLECTION_KEYS } from './requeuePlugin.js';
export { createWrongBookPlugin } from './wrongBookPlugin.js';
export { createPersistPlugin } from './persistPlugin.js';
export {
  createViewAndAutoNextPlugin,
  AUTO_NEXT_DELAY_MS,
  AUTO_NEXT_SPEECH_PAD_MS,
  AUTO_NEXT_SPEECH_TIMEOUT_MS,
} from './viewAndAutoNextPlugin.js';
