/**
 * 内置插件：判题锁与模式守卫（`lockGuardPlugin`）
 *
 * 职责与执行顺序（必须作为管线第 1 个插件注册）：
 * - **`before(ctx)`**：
 *   1. 若 `ctx.q` 为空，短路中止（`abortReason = 'missing-question'`）；
 *   2. 若 `ctx.allowedModes` 指定了模式白名单且当前 `ctx.mode` 不在其中，短路中止（`abortReason = 'mode-guard'`）；
 *   3. 若未设置 `ctx.skipLockGuard` 且当前题已被判题锁锁定（`quiz.isJudgeLocked(ctx.q)`），
 *      短路中止（`abortReason = 'judge-locked'`），防止重复点击或键盘连按累计作答次数。
 * - **`after(ctx)`**：
 *   - 若 `ctx.lockAfter === true`，立即调用 `quiz.lockJudge(ctx.q)`。
 *   - **关键不变量**：本插件排在 `wrongBookPlugin` 与任何会改动 `st.idx` 的回调之前，
 *     保证加锁瞬间 `judgeSig`（包含 `idx` 与当前题 ID）绝不漂移到下一题。
 *
 * 自定义扩展示例：
 * 若后续需要增加「只读回看态禁止提交」之类的全局守卫，可在自定义插件的 `before` 中设置
 * `ctx.aborted = true; ctx.abortReason = 'readonly-review'; return false;`。
 */

/**
 * 创建判题锁与模式守卫插件。
 * @returns {import('../answerPipeline.js').AnswerPlugin}
 */
export function createLockGuardPlugin() {
  return {
    name: 'lock-guard',
    before(ctx) {
      if (!ctx || !ctx.q) {
        if (ctx) ctx.abortReason = 'missing-question';
        return false;
      }
      if (Array.isArray(ctx.allowedModes) && ctx.allowedModes.length > 0 && !ctx.allowedModes.includes(ctx.mode)) {
        ctx.abortReason = 'mode-guard';
        return false;
      }
      if (!ctx.skipLockGuard && ctx.quiz && typeof ctx.quiz.isJudgeLocked === 'function' && ctx.quiz.isJudgeLocked(ctx.q)) {
        ctx.abortReason = 'judge-locked';
        return false;
      }
      return true;
    },
    after(ctx) {
      if (ctx.lockAfter && ctx.quiz && typeof ctx.quiz.lockJudge === 'function') {
        ctx.quiz.lockJudge(ctx.q);
      }
    },
  };
}
