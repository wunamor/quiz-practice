/**
 * 内置插件：本地落盘、`last-subject` 兜底写入与云同步标脏（`persistPlugin`）
 *
 * 职责与执行顺序（排在 `wrongBookPlugin` 之后、`viewAndAutoNextPlugin` 之前）：
 * - 若 `ctx.skipPersist !== true`，统一触发 `ctx.quiz.save()`：
 *   1. `saveLocalOnly()` 写入本机 `localStorage` 并刷新 `xxtquiz::last-subject`；
 *   2. `snapshotLocal()` 写入滚动本地快照；
 *   3. `afterSaveHook` 触发云同步 dirty 标记（同步标脏，异步上传由 `cloud.js` 调度）。
 * - 即使单测或特殊路径跳过/覆写了 `save()`，只要 `ctx.quiz.activeKey` 非空，
 *   仍会兜底调用一次 `writeLastSubjectKey(ctx.quiz.activeKey)`，保证根跳转页记忆可靠。
 */
import { writeLastSubjectKey } from '../../utils/runtime.js';

/**
 * 创建持久化与云同步标脏插件。
 * @returns {import('../answerPipeline.js').AnswerPlugin}
 */
export function createPersistPlugin() {
  return {
    name: 'persist',
    after(ctx) {
      if (!ctx || !ctx.quiz || ctx.skipPersist) return;
      if (typeof ctx.quiz.save === 'function') {
        ctx.quiz.save();
      }
      if (ctx.quiz.activeKey) {
        writeLastSubjectKey(ctx.quiz.activeKey);
      }
    },
  };
}
