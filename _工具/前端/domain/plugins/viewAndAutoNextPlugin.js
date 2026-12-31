/**
 * 内置插件：视图刷新与自动切题定时器托管（`viewAndAutoNextPlugin`）
 *
 * 职责与执行顺序（管线最后一个内置插件）：
 * 1. 若 `ctx.skipSyncView !== true`，同步调用 `ctx.quiz.syncView()` 刷新题卡/进度/状态栏视图模型。
 * 2. **异步副作用严格收口在本插件末尾调度**（不在管线内使用 `async/await`）：
 *    - 当 `ctx.autoNext === true` 且 `ctx.ok === true`：
 *      - 默认等待 `delayMs`（650ms）后校验科目未切换且反馈仍停留在当前题，再执行 `quiz.next()`；
 *      - 当 `ctx.autoNextDelay === 'speech'`（英语填空答对）且 `autoSpeak` 启动了单词朗读时，
 *        优先等待单词播完 + `speechPadMs`（200ms），并以 `speechTimeoutMs`（2800ms）上限兜底防卡死。
 *    - 当 `ctx.speakOnWrong === true` 且 `ctx.ok === false`，触发答错自动朗读。
 * 3. 通过插件实例返回的 `clearTimer()` 供 `resetView` / `next` / `prev` / 切科 / 测试复位统一清理定时器。
 */

/** 判对后自动跳下一题默认延迟（毫秒）。 */
export const AUTO_NEXT_DELAY_MS = 650;
/** 英语填空答对朗读单词播完后的缓冲延迟（毫秒）。 */
export const AUTO_NEXT_SPEECH_PAD_MS = 200;
/** 英语填空答对朗读等待兜底超时（毫秒）。 */
export const AUTO_NEXT_SPEECH_TIMEOUT_MS = 2800;

/**
 * 创建视图刷新与自动切题托管插件。
 * @param {Object} [options]
 * @param {(quiz: object, q: object, opts?: object) => boolean} [options.autoSpeak] 自动朗读回调；返回 `true` 表示启动了单词朗读。
 * @param {number} [options.delayMs] 默认自动切题延迟。
 * @param {number} [options.speechPadMs] 朗读播完后的额外缓冲。
 * @param {number} [options.speechTimeoutMs] 朗读等待兜底超时。
 */
export function createViewAndAutoNextPlugin(options = {}) {
  const autoSpeak = typeof options.autoSpeak === 'function' ? options.autoSpeak : () => false;
  const delayMs = Number.isFinite(options.delayMs) ? options.delayMs : AUTO_NEXT_DELAY_MS;
  const speechPadMs = Number.isFinite(options.speechPadMs) ? options.speechPadMs : AUTO_NEXT_SPEECH_PAD_MS;
  const speechTimeoutMs = Number.isFinite(options.speechTimeoutMs) ? options.speechTimeoutMs : AUTO_NEXT_SPEECH_TIMEOUT_MS;

  let autoNextTimer = null;

  function clearTimer() {
    if (autoNextTimer !== null) {
      clearTimeout(autoNextTimer);
      autoNextTimer = null;
    }
  }

  function scheduleDefaultNext(quiz, rt, q) {
    clearTimer();
    autoNextTimer = setTimeout(() => {
      autoNextTimer = null;
      if (rt && rt !== quiz.active) return;
      const v = quiz.filters && quiz.filters.verdict;
      if (v && v.id === q.id && typeof quiz.next === 'function') {
        quiz.next();
      }
    }, delayMs);
  }

  function scheduleSpeechNext(quiz, rt, q) {
    clearTimer();
    let advanced = false;
    let wordDoneFired = false;
    const doAdvance = () => {
      if (advanced) return;
      advanced = true;
      clearTimer();
      if (rt && rt !== quiz.active) return;
      const v = quiz.filters && quiz.filters.verdict;
      if (v && v.id === q.id && typeof quiz.next === 'function') {
        quiz.next();
      }
    };
    const wordStarted = autoSpeak(quiz, q, {
      wordOnly: true,
      onWordDone: reason => {
        wordDoneFired = true;
        if (advanced || reason === 'stopped') return;
        clearTimer();
        const wait = reason === 'error' ? delayMs : speechPadMs;
        autoNextTimer = setTimeout(() => {
          autoNextTimer = null;
          doAdvance();
        }, wait);
      },
    });
    if (wordStarted) {
      if (!advanced && !wordDoneFired) {
        autoNextTimer = setTimeout(() => {
          autoNextTimer = null;
          doAdvance();
        }, speechTimeoutMs);
      }
    } else {
      autoNextTimer = setTimeout(() => {
        autoNextTimer = null;
        doAdvance();
      }, delayMs);
    }
  }

  return {
    name: 'view-and-auto-next',
    clearTimer,
    after(ctx) {
      if (!ctx || !ctx.quiz) return;
      if (!ctx.skipSyncView && typeof ctx.quiz.syncView === 'function') {
        ctx.quiz.syncView();
      }
      if (!ctx.q) return;
      if (ctx.autoNext && ctx.ok === true) {
        if (ctx.autoNextDelay === 'speech') {
          scheduleSpeechNext(ctx.quiz, ctx.rt, ctx.q);
        } else {
          scheduleDefaultNext(ctx.quiz, ctx.rt, ctx.q);
        }
      } else if (ctx.speakOnWrong && ctx.ok === false) {
        autoSpeak(ctx.quiz, ctx.q);
      }
    },
  };
}
