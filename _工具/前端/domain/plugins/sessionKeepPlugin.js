/**
 * 内置插件：动态集合会话保留（`sessionKeepPlugin`）
 *
 * 职责与执行顺序（排在 `lockGuardPlugin` 之后、`wrongBookPlugin` 之前）：
 * - 根据集合策略表 `ctx.policy.keepOnAction` 决定是否在当前会话保留集 `sessionKept` 中写入该题；
 * - **关键不变量**：必须在 `wrongBookPlugin` 写 `st.right`/`st.wrong` **之前**执行，
 *   否则在 `remain` / `wrong` / `wrongRemain` 等动态集合下，刚答完的题会从 `poolList` 中瞬移消失，
 *   导致用户无法回看/撤销或列表下标错位。
 * - `sessionKept` 仅存内存、不持久化：刷新浏览器、主动切集合或重置后自动按持久化规则过滤。
 */

/**
 * 创建会话保留插件。
 * @returns {import('../answerPipeline.js').AnswerPlugin}
 */
export function createSessionKeepPlugin() {
  return {
    name: 'session-keep',
    after(ctx) {
      if (!ctx || !ctx.useSessionKeep || !ctx.q || !ctx.quiz || !ctx.quiz.filters) return;
      if (!ctx.policy || !ctx.policy.keepOnAction) return;
      ctx.quiz.filters.sessionKeptAdd(ctx.quiz.activeKey, ctx.q.id);
    },
  };
}
