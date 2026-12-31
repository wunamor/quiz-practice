/**
 * 内置插件：错题本入账与即时反馈合成（`wrongBookPlugin`）
 *
 * 职责与执行顺序（排在 `requeuePlugin` 之后、`persistPlugin` 之前）：
 * 1. 当 `ctx.recordAttempt === true` 且 `typeof ctx.ok === 'boolean'` 时，调用
 *    `quiz.recordAttempt(q, ok, pickStr, { deferMaster })`：
 *    - 答错自动记入错题本（`st.wrong[id]`）并清空 `st.right[id]`；
 *    - 答对时结合 `deferMaster` 与 `st.opts.dropWrongOnCorrect`（即 `autoRemoveWrong`）决定移出或保留错题。
 * 2. 若 `ctx.verdictBase` 存在，将基础判题字段与 `requeuePlugin` 产出的 `ctx.rqInfo` 合并后写入
 *    `quiz.filters.verdict`（无论是否有参考答案都会一致写入）。
 * 3. 若动作提供了 `ctx.afterAttempt` 回调（例如简答题 `markByKey` 自评后推进题号/弹出下一道到期重练题），
 *    在此处严格顺序执行；若回调返回 `{ skipPersist, skipSyncView }`，同步透传到 `ctx`。
 */

/**
 * 创建错题本入账与反馈合成插件。
 * @returns {import('../answerPipeline.js').AnswerPlugin}
 */
export function createWrongBookPlugin() {
  return {
    name: 'wrong-book',
    after(ctx) {
      if (!ctx || !ctx.quiz || !ctx.q) return;
      if (ctx.recordAttempt && typeof ctx.ok === 'boolean') {
        const deferMaster = !!(ctx.rqInfo && ctx.rqInfo.deferMaster);
        ctx.quiz.recordAttempt(ctx.q, ctx.ok, ctx.pickStr, deferMaster ? { deferMaster: true } : undefined);
      }
      if (ctx.verdictBase && ctx.quiz.filters) {
        ctx.quiz.filters.verdict = Object.assign({}, ctx.verdictBase, ctx.rqInfo || {});
      }
      if (typeof ctx.afterAttempt === 'function') {
        const res = ctx.afterAttempt(ctx);
        if (res && res.skipPersist) ctx.skipPersist = true;
        if (res && res.skipSyncView) ctx.skipSyncView = true;
      }
    },
  };
}
