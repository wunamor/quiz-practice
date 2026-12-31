/**
 * 轻量同步 AOP 答题动作管线（Answer Action Pipeline）
 *
 * 设计原则：
 * - **严格同步执行**：`before` / `coreMutate` / `after` 全链路保持同步，禁止引入 `async/await`，
 *   确保 Pinia 状态变更可预测、不引入异步竞态。
 * - **副作用后置**：延迟切题定时器、语音朗读、云同步上传等异步副作用只能在 `after` 末尾触发调度。
 * - **可插拔**：通过 `use(plugin)` / `registerPlugin(plugin)` 注册插件，支持按 `name` 覆盖去重、
 *   返回注销函数以及 `remove(name)` 移除，方便后续扩展音效、连对统计、复习间隔等功能。
 *
 * 固定执行顺序（`run(ctx, coreMutate)`）：
 * 1. 按注册顺序依次执行所有插件的 `before(ctx)`：
 *    - 只要任一插件返回 `false` 或把 `ctx.aborted` 设为 `true`，立即**短路中止**，
 *      不再执行后续插件的 `before`、`coreMutate` 与任何 `after` 钩子；
 *    - 返回 `{ aborted: true, abortedBy: plugin.name, ctx }`。
 * 2. 执行核心变更 `coreMutate(ctx)`（仅做题型判定与最小状态写入）。
 * 3. 按注册顺序依次执行所有插件的 `after(ctx)`（单插件抛错会被 `try/catch` 隔离并记录 `console.error`，
 *    不阻断后续插件执行）。
 *    提示：挂载在 `wrong-book` 之后的 `after` 插件看到的 `st.idx` / `activeRequeue` 可能已由 `afterAttempt` 推进。
 * 4. 返回 `{ aborted: false, ctx }`。
 *
 * 标准上下文对象结构（ActionContext）：
 * @typedef {Object} ActionContext
 * @property {'judge'|'judgeBlank'|'markByKey'|'markStar'|'markMastered'} action 动作类型。
 * @property {object} quiz                      当前 `useQuizStore()` 实例。
 * @property {object|null} rt                   发起动作时的科目 runtime（异步定时切题用于防串科）。
 * @property {object|null} q                    目标题目对象。
 * @property {boolean|null} ok                  判题结果：`true`=答对、`false`=答错、`null`=无参考答案。
 * @property {string} pickStr                   本次作答内容（选项字母串或文本草稿）。
 * @property {string} collection                当前集合键。
 * @property {Readonly<object>} policy          `getCollectionPolicy(collection)` 返回的集合策略。
 * @property {string} mode                      当前模式（`'quiz' | 'mem' | 'exam'`）。
 * @property {string[]} [allowedModes]          可选模式守卫白名单（如 `['quiz']`）。
 * @property {boolean} [skipLockGuard]          为 `true` 时跳过判题锁拦截（如手动标星/标记掌握）。
 * @property {boolean} [lockAfter]              为 `true` 时在 `after` 阶段给当前题加判题锁。
 * @property {boolean} [useSessionKeep]         为 `true` 时按 `policy.keepOnAction` 写入会话保留集。
 * @property {boolean} [recordAttempt]          为 `true` 时执行重练计算与错题本入账。
 * @property {boolean} [clearRequeue]           为 `true` 时清除该题的重练队列条目（如手动标记掌握）。
 * @property {object|null} [verdictBase]        判题即时反馈的基础字段（`id/ok/picked/ans/text/mode`）。
 * @property {object|null} [rqInfo]             由 `requeuePlugin` 产出的重练进度信息。
 * @property {(ctx: ActionContext) => (void|{skipPersist?:boolean,skipSyncView?:boolean})} [afterAttempt]
 *   可选的入账后回调（用于 `markByKey` 推进题号 / 弹出下一道到期重练题 / 进入结束页）。
 * @property {boolean} [skipPersist]            为 `true` 时跳过 `persistPlugin` 落盘（如结束页已自行落盘）。
 * @property {boolean} [skipSyncView]           为 `true` 时跳过 `viewAndAutoNextPlugin` 的 `syncView()`。
 * @property {boolean} [autoNext]               为 `true` 且 `ok === true` 时调度自动切题定时器。
 * @property {'default'|'speech'} [autoNextDelay] 自动切题延迟策略：默认 650ms，`'speech'` 等待英语单词朗读。
 * @property {boolean} [speakOnWrong]           填空答错时是否自动朗读英语。
 * @property {boolean} [aborted]                `before` 钩子置 `true` 可短路中止管线。
 * @property {string} [abortReason]             可选短路原因，便于调试与断言。
 *
 * 插件接口（AnswerPlugin）：
 * @typedef {Object} AnswerPlugin
 * @property {string} name                      插件唯一名称（同 `name` 再次注册会就地覆盖）。
 * @property {(ctx: ActionContext) => boolean|void} [before] 同步前置钩子；返回 `false` 或置 `ctx.aborted = true` 即中止。
 * @property {(ctx: ActionContext) => void} [after]          同步后置钩子。
 *
 * 自定义插件接入示例（例如“连对计数器”）：
 * ```js
 * const streakPlugin = {
 *   name: 'streak-counter',
 *   after(ctx) {
 *     if (ctx.action !== 'judge' && ctx.action !== 'judgeBlank') return;
 *     if (ctx.ok === true) streak += 1;
 *     else if (ctx.ok === false) streak = 0;
 *   },
 * };
 * const dispose = pipeline.use(streakPlugin);
 * // 需要卸载时调用 dispose() 或 pipeline.remove('streak-counter')。
 * ```
 */

/**
 * 创建一条独立的同步 AOP 答题动作管线实例。
 * @param {Array<AnswerPlugin>} [initialPlugins] 初始插件列表（按数组顺序执行）。
 */
export function createAnswerPipeline(initialPlugins = []) {
  /** @type {Array<AnswerPlugin>} */
  const plugins = [];
  // 保存初始默认插件引用，供 reset() 在测试隔离或复位时恢复默认内置插件顺序。
  const defaults = Array.isArray(initialPlugins) ? initialPlugins.slice() : [];

  /**
   * 注册插件（按 `name` 去重；若同名已存在则原地替换以保持原有执行位置）。
   * @param {AnswerPlugin} plugin 插件对象，必须包含非空字符串 `name`。
   * @returns {() => boolean} 仅当当前槽位仍指向本次注册引用时才移除的注销函数。
   */
  function registerPlugin(plugin) {
    if (!plugin || typeof plugin.name !== 'string' || !plugin.name.trim()) {
      throw new TypeError('AnswerPipeline plugin 必须提供非空 name 字符串');
    }
    const name = plugin.name.trim();
    const normalized = Object.assign({}, plugin, { name });
    const at = plugins.findIndex(p => p.name === name);
    if (at >= 0) plugins.splice(at, 1, normalized);
    else plugins.push(normalized);
    return () => {
      // 校验槽位仍为本次注册的引用，防止旧注销闭包误删同名覆盖后的新插件。
      const curAt = plugins.findIndex(p => p.name === name);
      if (curAt < 0 || plugins[curAt] !== normalized) return false;
      plugins.splice(curAt, 1);
      return true;
    };
  }

  /**
   * 按名称移除插件。
   * @param {string} name 插件名称。
   * @returns {boolean} 是否成功移除。
   */
  function remove(name) {
    const at = plugins.findIndex(p => p.name === name);
    if (at < 0) return false;
    plugins.splice(at, 1);
    return true;
  }

  /**
   * 原地重置插件列表（默认恢复为创建管线时的初始内置插件），供测试隔离使用。
   * @param {Array<AnswerPlugin>} [nextPlugins] 可选的替换插件列表。
   */
  function reset(nextPlugins = defaults) {
    plugins.length = 0;
    if (Array.isArray(nextPlugins)) {
      nextPlugins.forEach(p => registerPlugin(p));
    }
  }

  /**
   * 返回当前已注册插件的只读浅拷贝（便于测试与调试观测执行顺序）。
   * @returns {Array<AnswerPlugin>}
   */
  function getPlugins() {
    return plugins.slice();
  }

  /**
   * 按固定生命周期同步执行一次答题动作：
   * `before`（可短路） → `coreMutate` → `after`。
   * @param {ActionContext} ctx 动作上下文对象。
   * @param {(ctx: ActionContext) => void} [coreMutate] 核心状态写入闭包。
   * @returns {{ aborted: boolean, abortedBy: string, ctx: ActionContext }}
   */
  function run(ctx, coreMutate) {
    const actionCtx = ctx || {};
    // 遍历前取快照，避免插件执行期间动态增删引起索引错位或漏执行/重复执行。
    const snapshot = plugins.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const p = snapshot[i];
      if (typeof p.before !== 'function') continue;
      const res = p.before(actionCtx);
      if (res === false || actionCtx.aborted === true) {
        actionCtx.aborted = true;
        return { aborted: true, abortedBy: p.name, ctx: actionCtx };
      }
    }

    if (typeof coreMutate === 'function') {
      coreMutate(actionCtx);
    }

    for (let i = 0; i < snapshot.length; i++) {
      const p = snapshot[i];
      if (typeof p.after !== 'function') continue;
      try {
        p.after(actionCtx);
      } catch (err) {
        // 隔离单个 after 插件异常，确保后续 persist（落盘）与 view-and-auto-next（刷新视图）不被阻断。
        console.error(`[AnswerPipeline] after 插件 "${p.name}" 执行失败:`, err);
      }
    }

    return { aborted: false, abortedBy: '', ctx: actionCtx };
  }

  if (defaults.length) {
    defaults.forEach(p => registerPlugin(p));
  }

  return {
    use: registerPlugin,
    registerPlugin,
    remove,
    reset,
    getPlugins,
    run,
  };
}
