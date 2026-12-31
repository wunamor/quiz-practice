/**
 * 内置插件：会话内错题间隔阶梯重练（`requeuePlugin`）
 *
 * 模块内聚两部分：
 * 1. `createRequeueController(getParams)`：封装会话内重练队列内存态（`queue / stats / step / endPending / originIdx`）
 *    与阶梯调度算法（答错入队 level 0 间隔 B、答对升阶 B×n^level、达标 M 毕业、答错退 1 阶且间隔 ÷n、M+3 止损）。
 * 2. `createRequeuePlugin(controller)`：接入 AOP 管线的 `after` 插件（排在 `sessionKeepPlugin` 之后、`wrongBookPlugin` 之前）。
 *
 * 执行顺序与协作约定：
 * - 在 `after` 阶段只读取 `ctx.quiz.activeRequeue` 与当前集合策略计算 `ctx.rqInfo`（含 `deferMaster`），
 *   并同步更新内存态重练队列；**不直接修改 `st.right`/`st.wrong` 或 `st.idx`**。
 * - 随后的 `wrongBookPlugin` 会读取 `ctx.rqInfo.deferMaster`，决定答对时是延迟入账（继续巩固）还是正式毕业写入 `right`。
 * - `markMastered` 这类手动移出错题集的动作只需设置 `ctx.clearRequeue = true`，本插件会自动清理该题的重练条目。
 *
 * 未来若要替换为新的间隔算法（如 SM-2 / FSRS）：
 * 实现同样接口的控制器并传入 `createRequeuePlugin(newController)`，或在自定义插件中重写 `ctx.rqInfo` 即可，无需改动 `stores/quiz.js`。
 */
import { reshuffleQuestionOptions } from '../../utils/quiz.js';
import { getCollectionPolicy } from '../collections.js';

/** 生效范围白名单（与设置弹窗及 `normalizeOpts` 保持一致）。 */
export const REQUEUE_COLLECTION_KEYS = ['wrongRemain', 'remain', 'all', 'wrong', 'hot'];

/** 单次重练间隔题数上限，避免指数爆炸导致本轮永不重现。 */
const MAX_REQUEUE_GAP = 200;

function calcRequeueGap(base, mult, level) {
  return Math.max(1, Math.min(MAX_REQUEUE_GAP, Math.round(base * Math.pow(mult, Math.max(0, level)))));
}

/**
 * 创建会话内错题间隔重练控制器（纯内存，刷新/切科/切集合/改筛选/重置即清空）。
 * @param {() => { collections: string[], base: number, mult: number, target: number }} getParams 参数读取回调。
 */
export function createRequeueController(getParams) {
  let requeueQueue = [];
  let requeueStats = new Map();
  let requeueStep = 0;
  let requeueEndPending = false;
  // 进入当前重练/巩固前所在的常规题下标（-1 为未设置；0 为合法首题下标）。
  let requeueOriginIdx = -1;

  function readParams() {
    return typeof getParams === 'function'
      ? getParams()
      : { collections: [], base: 6, mult: 2, target: 2 };
  }

  function reset(quiz) {
    requeueQueue = [];
    requeueStats.clear();
    requeueStep = 0;
    requeueEndPending = false;
    requeueOriginIdx = -1;
    if (quiz) quiz.activeRequeue = null;
  }

  function isEnabled(quiz) {
    if (!quiz || quiz.st.mode !== 'quiz') return false;
    const { collections } = readParams();
    return Array.isArray(collections) && collections.includes(quiz.st.collection);
  }

  function schedule(q, level, target, gap, wrongHits) {
    const id = Number(q.id);
    requeueStats.set(id, { level, wrongHits });
    requeueQueue = requeueQueue.filter(it => it.id !== id);
    requeueQueue.push({ q, id, level, target, gap, wrongHits, dueStep: requeueStep + gap });
  }

  function clearFor(id) {
    const num = Number(id);
    if (!num) return;
    requeueQueue = requeueQueue.filter(it => it.id !== num);
    requeueStats.delete(num);
  }

  function pickEarliestDue(list, excludeId, maxStep) {
    let bestIdx = -1;
    let bestStep = Infinity;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it.id === excludeId) continue;
      if (maxStep !== null && it.dueStep > maxStep) continue;
      if (it.dueStep < bestStep) {
        bestStep = it.dueStep;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function popDue(excludeId, forceAtEnd) {
    const rqIdx = pickEarliestDue(requeueQueue, excludeId, requeueStep);
    if (rqIdx >= 0) {
      const [item] = requeueQueue.splice(rqIdx, 1);
      return item;
    }
    if (forceAtEnd) {
      const endRqIdx = pickEarliestDue(requeueQueue, excludeId, null);
      if (endRqIdx >= 0) {
        const [item] = requeueQueue.splice(endRqIdx, 1);
        return item;
      }
    }
    return null;
  }

  function requeueAtHead(rq) {
    if (!rq || !rq.q) return;
    requeueQueue = [rq, ...requeueQueue.filter(it => it.id !== rq.id)];
  }

  /** 跳过未作答的重练/巩固题后放回队尾，至少排在当前步之后（防抢占其他到期题）。 */
  function requeueAfterSkip(rq) {
    if (!rq || !rq.q) return;
    const dueStep = Math.max(rq.dueStep || 0, requeueStep + 1);
    requeueQueue = [...requeueQueue.filter(it => it.id !== rq.id), Object.assign({}, rq, { dueStep })];
  }

  /** 离开未作答的重练/巩固题时是否需要放回队列（排除已锁定或已止损/已掌握条目）。 */
  function shouldRestoreSkipped(quiz, rq) {
    return !!(rq && rq.q && !quiz.isJudgeLocked(rq.q) && requeueStats.has(rq.id));
  }

  /** 真正切换到某道重练/巩固题面时重新洗牌选项，避免题面跳动与原字母记忆干扰。 */
  function activate(quiz, due, originIdx) {
    if (!quiz || !due) return;
    if (typeof originIdx === 'number' && originIdx >= 0) requeueOriginIdx = originIdx;
    if (due.q) reshuffleQuestionOptions(due.q, quiz.activeKey);
    quiz.activeRequeue = due;
  }

  /**
   * 计算本次作答对重练队列的状态转移，返回供 `wrongBookPlugin` 与判题横幅使用的 `rqInfo`。
   * @param {object} quiz 当前 quiz store。
   * @param {object} q 目标题目。
   * @param {boolean} ok 本次是否答对。
   */
  function applyTransition(quiz, q, ok) {
    const rq = quiz.activeRequeue;
    // 同题校验：异常路径下 activeRequeue 若与当前 ctx.q 不一致，按非重练题处理，避免跨题污染重练阶梯。
    const isSameRequeue = !!(rq && rq.id === Number(q.id));
    const enabled = isEnabled(quiz);
    const { base, mult, target } = readParams();
    const collPolicy = getCollectionPolicy(quiz.st.collection);
    const inWrongRemain = collPolicy.isWrongCollection && collPolicy.excludeMastered;
    const info = {
      deferMaster: false,
      requeueGraduated: false,
      requeueStepBack: false,
      requeueStopped: false,
      requeueLevel: 0,
      requeueTarget: target,
      requeueGap: 0,
      inWrongRemain,
    };
    if (!isSameRequeue) {
      if (ok) {
        clearFor(q.id);
      } else if (enabled) {
        const gap = calcRequeueGap(base, mult, 0);
        schedule(q, 0, target, gap, 0);
        info.requeueLevel = 0;
        info.requeueGap = gap;
      }
      return info;
    }
    const curTarget = rq.target || target;
    info.requeueTarget = curTarget;
    if (ok) {
      const nextLevel = rq.level + 1;
      if (!enabled || nextLevel >= curTarget) {
        clearFor(q.id);
        info.requeueGraduated = true;
        info.requeueLevel = nextLevel;
      } else {
        const gap = calcRequeueGap(base, mult, nextLevel);
        schedule(q, nextLevel, curTarget, gap, rq.wrongHits || 0);
        info.deferMaster = true;
        info.requeueLevel = nextLevel;
        info.requeueGap = gap;
      }
      return info;
    }
    const nextLevel = Math.max(0, rq.level - 1);
    const nextWrongHits = (rq.wrongHits || 0) + 1;
    info.requeueStepBack = rq.level > 0;
    info.requeueLevel = nextLevel;
    if (!enabled || nextWrongHits >= curTarget + 3) {
      clearFor(q.id);
      info.requeueStopped = true;
    } else {
      const gap = calcRequeueGap(base, mult, nextLevel);
      schedule(q, nextLevel, curTarget, gap, nextWrongHits);
      info.requeueGap = gap;
    }
    return info;
  }

  return {
    reset,
    isEnabled,
    clearFor,
    popDue,
    requeueAtHead,
    requeueAfterSkip,
    shouldRestoreSkipped,
    activate,
    applyTransition,
    advanceStep() { requeueStep += 1; },
    isEndPending() { return requeueEndPending; },
    setEndPending(v) { requeueEndPending = !!v; },
    getOriginIdx() { return requeueOriginIdx; },
    setOriginIdx(idx) { requeueOriginIdx = typeof idx === 'number' ? idx : -1; },
    resetOriginIdx() { requeueOriginIdx = -1; },
  };
}

/**
 * 创建错题间隔重练 AOP 插件。
 * @param {ReturnType<typeof createRequeueController>} controller 重练控制器实例。
 * @returns {import('../answerPipeline.js').AnswerPlugin}
 */
export function createRequeuePlugin(controller) {
  return {
    name: 'requeue',
    after(ctx) {
      if (!controller || !ctx || !ctx.q || !ctx.quiz) return;
      if (ctx.clearRequeue) {
        controller.clearFor(ctx.q.id);
        return;
      }
      if (!ctx.recordAttempt || typeof ctx.ok !== 'boolean') return;
      ctx.rqInfo = controller.applyTransition(ctx.quiz, ctx.q, ctx.ok);
    },
  };
}
