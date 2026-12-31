// 答题 AOP 插件管线与内置切面插件单元测试 + 热插拔扩展集成用例。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAnswerPipeline } from '../domain/answerPipeline.js';
import { getCollectionPolicy } from '../domain/collections.js';
import {
  createLockGuardPlugin,
  createSessionKeepPlugin,
  createRequeueController,
  createRequeuePlugin,
  createWrongBookPlugin,
  createPersistPlugin,
  createViewAndAutoNextPlugin,
  AUTO_NEXT_DELAY_MS,
  AUTO_NEXT_SPEECH_PAD_MS,
  AUTO_NEXT_SPEECH_TIMEOUT_MS,
} from '../domain/plugins/index.js';
import { readLastSubjectKey } from '../utils/runtime.js';
import { setupApp } from './helpers/harness.js';
import { whenIdle } from './helpers/quizTestProbes.js';
import {
  answerPipeline,
  registerAnswerPlugin,
  resetQuizModuleForTest,
  useQuizStore,
} from '../stores/quiz.js';

describe('createAnswerPipeline 同步生命周期', () => {
  it('严格按 before → coreMutate → after 顺序同步执行', () => {
    const events = [];
    const pipeline = createAnswerPipeline([
      {
        name: 'first',
        before() { events.push('before:first'); },
        after() { events.push('after:first'); },
      },
      {
        name: 'second',
        before() { events.push('before:second'); },
        after() { events.push('after:second'); },
      },
    ]);

    const res = pipeline.run({ ok: true }, () => { events.push('core'); });
    expect(res.aborted).toBe(false);
    expect(res.abortedBy).toBe('');
    expect(events).toEqual(['before:first', 'before:second', 'core', 'after:first', 'after:second']);
  });

  it('before 返回 false 或置 ctx.aborted=true 时立即短路中止', () => {
    const events = [];
    const pipeline = createAnswerPipeline([
      {
        name: 'blocker-false',
        before(ctx) {
          events.push('before:blocker-false');
          if (ctx.blockReturnFalse) return false;
          return true;
        },
        after() { events.push('after:blocker-false'); },
      },
      {
        name: 'blocker-flag',
        before(ctx) {
          events.push('before:blocker-flag');
          if (ctx.blockFlag) ctx.aborted = true;
        },
        after() { events.push('after:blocker-flag'); },
      },
      {
        name: 'tail',
        before() { events.push('before:tail'); },
        after() { events.push('after:tail'); },
      },
    ]);

    const r1 = pipeline.run({ blockReturnFalse: true }, () => { events.push('core'); });
    expect(r1.aborted).toBe(true);
    expect(r1.abortedBy).toBe('blocker-false');
    expect(events).toEqual(['before:blocker-false']);

    events.length = 0;
    const r2 = pipeline.run({ blockFlag: true }, () => { events.push('core'); });
    expect(r2.aborted).toBe(true);
    expect(r2.abortedBy).toBe('blocker-flag');
    expect(events).toEqual(['before:blocker-false', 'before:blocker-flag']);
  });

  it('支持同名覆盖保序、返回注销函数、remove 及非法名称校验', () => {
    const pipeline = createAnswerPipeline();
    expect(() => pipeline.use({ name: '   ' })).toThrow(TypeError);

    const log = [];
    const disposeA = pipeline.use({ name: 'a', after() { log.push('a-v1'); } });
    pipeline.use({ name: 'b', after() { log.push('b'); } });
    const disposeAV2 = pipeline.registerPlugin({ name: 'a', after() { log.push('a-v2'); } });
    expect(pipeline.getPlugins().map(p => p.name)).toEqual(['a', 'b']);

    pipeline.run({}, null);
    expect(log).toEqual(['a-v2', 'b']);

    // 旧注销闭包不得误删同名覆盖后的新插件
    log.length = 0;
    expect(disposeA()).toBe(false);
    expect(pipeline.getPlugins().map(p => p.name)).toEqual(['a', 'b']);
    expect(disposeAV2()).toBe(true);
    expect(pipeline.remove('missing')).toBe(false);
    pipeline.run({}, null);
    expect(log).toEqual(['b']);
  });

  it('after 阶段插件抛错会被隔离并记录日志，不阻断后续 persist 与 view 插件', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const executed = [];
    const boom = new Error('boom');
    const pipeline = createAnswerPipeline([
      {
        name: 'custom-throw',
        after() {
          executed.push('custom-throw');
          throw boom;
        },
      },
      {
        name: 'persist',
        after() { executed.push('persist'); },
      },
      {
        name: 'view-and-auto-next',
        after() { executed.push('view-and-auto-next'); },
      },
    ]);

    try {
      const res = pipeline.run({}, () => { executed.push('core'); });
      expect(res.aborted).toBe(false);
      expect(executed).toEqual(['core', 'custom-throw', 'persist', 'view-and-auto-next']);
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(errSpy.mock.calls[0][1]).toBe(boom);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('run() 基于快照遍历，插件执行期间动态增删不引起索引错位', () => {
    const calls = [];
    const pipeline = createAnswerPipeline();
    pipeline.use({
      name: 'first',
      before() {
        calls.push('before:first');
        pipeline.remove('first');
        pipeline.use({ name: 'late', after() { calls.push('after:late'); } });
      },
      after() { calls.push('after:first'); },
    });
    pipeline.use({
      name: 'second',
      before() { calls.push('before:second'); },
      after() { calls.push('after:second'); },
    });

    pipeline.run({}, () => { calls.push('core'); });
    expect(calls).toEqual(['before:first', 'before:second', 'core', 'after:first', 'after:second']);
    expect(pipeline.getPlugins().map(p => p.name)).toEqual(['second', 'late']);
  });

  it('resetQuizModuleForTest 会将 answerPipeline 恢复为默认内置插件', () => {
    const env = setupApp();
    try {
      registerAnswerPlugin({ name: 'leaked-test-plugin', after() {} });
      expect(answerPipeline.getPlugins().some(p => p.name === 'leaked-test-plugin')).toBe(true);

      resetQuizModuleForTest();
      expect(answerPipeline.getPlugins().map(p => p.name)).toEqual([
        'lock-guard',
        'session-keep',
        'requeue',
        'wrong-book',
        'persist',
        'view-and-auto-next',
      ]);
    } finally {
      answerPipeline.reset();
      env.restore();
    }
  });
});

describe('内置插件职责单测', () => {
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('默认 answerPipeline 严格保持 6 个内置插件顺序', () => {
    expect(answerPipeline.getPlugins().map(p => p.name)).toEqual([
      'lock-guard',
      'session-keep',
      'requeue',
      'wrong-book',
      'persist',
      'view-and-auto-next',
    ]);
  });

  it('lockGuardPlugin 拦截空题/模式不符/已锁定题，skipLockGuard 可放行', () => {
    const plugin = createLockGuardPlugin();
    const lockJudge = vi.fn();
    const quiz = { isJudgeLocked: vi.fn(() => true), lockJudge };

    const missingCtx = { q: null, quiz };
    expect(plugin.before(missingCtx)).toBe(false);
    expect(missingCtx.abortReason).toBe('missing-question');

    const modeCtx = { q: { id: 1 }, quiz, mode: 'exam', allowedModes: ['quiz'] };
    expect(plugin.before(modeCtx)).toBe(false);
    expect(modeCtx.abortReason).toBe('mode-guard');

    const lockCtx = { q: { id: 1 }, quiz, mode: 'quiz' };
    expect(plugin.before(lockCtx)).toBe(false);
    expect(lockCtx.abortReason).toBe('judge-locked');

    const skipCtx = { q: { id: 1 }, quiz, mode: 'quiz', skipLockGuard: true, lockAfter: true };
    expect(plugin.before(skipCtx)).toBe(true);
    plugin.after(skipCtx);
    expect(lockJudge).toHaveBeenCalledWith(skipCtx.q);
  });

  it('sessionKeepPlugin 仅在 useSessionKeep 与 policy.keepOnAction 同时为真时保留', () => {
    const plugin = createSessionKeepPlugin();
    const sessionKeptAdd = vi.fn();
    const quiz = { activeKey: 'test', filters: { sessionKeptAdd } };

    plugin.after({ quiz, q: { id: 1 }, useSessionKeep: true, policy: getCollectionPolicy('all') });
    expect(sessionKeptAdd).not.toHaveBeenCalled();

    plugin.after({ quiz, q: { id: 2 }, useSessionKeep: false, policy: getCollectionPolicy('remain') });
    expect(sessionKeptAdd).not.toHaveBeenCalled();

    plugin.after({ quiz, q: { id: 3 }, useSessionKeep: true, policy: getCollectionPolicy('wrongRemain') });
    expect(sessionKeptAdd).toHaveBeenCalledWith('test', 3);
  });

  it('requeuePlugin 处理答错入队、巩固升阶延迟入账、达标毕业与手动清除', () => {
    const ctrl = createRequeueController(() => ({
      collections: ['wrongRemain'],
      base: 2,
      mult: 2,
      target: 2,
    }));
    const plugin = createRequeuePlugin(ctrl);
    const q = { id: 10, options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }] };
    const quiz = { activeKey: 'test', activeRequeue: null, st: { mode: 'quiz', collection: 'wrongRemain' }, isJudgeLocked: () => false };

    // 常规题答错 -> level 0, gap 2 入队
    const ctxWrong = { quiz, q, ok: false, recordAttempt: true };
    plugin.after(ctxWrong);
    expect(ctxWrong.rqInfo.requeueGap).toBe(2);
    expect(ctxWrong.rqInfo.requeueLevel).toBe(0);
    expect(ctxWrong.rqInfo.inWrongRemain).toBe(true);

    // 推进 2 步后弹出并答对 -> level 1, deferMaster=true, gap=4
    ctrl.advanceStep();
    ctrl.advanceStep();
    const due1 = ctrl.popDue(99, false);
    expect(due1 && due1.id).toBe(10);
    ctrl.activate(quiz, due1, 0);

    const ctxHit1 = { quiz, q, ok: true, recordAttempt: true };
    plugin.after(ctxHit1);
    expect(ctxHit1.rqInfo.deferMaster).toBe(true);
    expect(ctxHit1.rqInfo.requeueLevel).toBe(1);
    expect(ctxHit1.rqInfo.requeueGap).toBe(4);

    // 再次答对 -> level 2 达标毕业，deferMaster=false
    quiz.activeRequeue = { q, id: 10, level: 1, target: 2, gap: 4, wrongHits: 0 };
    const ctxHit2 = { quiz, q, ok: true, recordAttempt: true };
    plugin.after(ctxHit2);
    expect(ctxHit2.rqInfo.requeueGraduated).toBe(true);
    expect(ctxHit2.rqInfo.deferMaster).toBe(false);

    // clearRequeue 清除
    ctrl.applyTransition({ activeRequeue: null, st: { mode: 'quiz', collection: 'wrongRemain' } }, q, false);
    plugin.after({ quiz, q, clearRequeue: true });
    expect(ctrl.popDue(99, true)).toBeNull();
  });

  it('requeuePlugin 遇到 activeRequeue.id 与当前题不一致时按非重练题处理，不串用进度', () => {
    const ctrl = createRequeueController(() => ({
      collections: ['wrongRemain'],
      base: 2,
      mult: 2,
      target: 2,
    }));
    const plugin = createRequeuePlugin(ctrl);
    const qA = { id: 101 };
    const qB = { id: 202 };
    const quiz = {
      activeKey: 'test',
      activeRequeue: { q: qA, id: 101, level: 1, target: 2, gap: 4, wrongHits: 0 },
      st: { mode: 'quiz', collection: 'wrongRemain' },
      isJudgeLocked: () => false,
    };

    // qB 答对但 activeRequeue 指向 qA：不应触发 qA 的毕业/升阶或延迟入账
    const ctxHitB = { quiz, q: qB, ok: true, recordAttempt: true };
    plugin.after(ctxHitB);
    expect(ctxHitB.rqInfo.deferMaster).toBe(false);
    expect(ctxHitB.rqInfo.requeueGraduated).toBe(false);
    expect(ctxHitB.rqInfo.requeueLevel).toBe(0);
    expect(ctxHitB.rqInfo.requeueGap).toBe(0);

    // qB 答错但 activeRequeue 指向 qA：应按新错题 level 0、gap 2 入队，而不是继承 qA 的 level 1
    const ctxWrongB = { quiz, q: qB, ok: false, recordAttempt: true };
    plugin.after(ctxWrongB);
    expect(ctxWrongB.rqInfo.requeueStepBack).toBe(false);
    expect(ctxWrongB.rqInfo.requeueLevel).toBe(0);
    expect(ctxWrongB.rqInfo.requeueGap).toBe(2);
  });

  it('wrongBookPlugin 按 deferMaster 入账、合成 verdict 并透传 afterAttempt 返回标记', () => {
    const plugin = createWrongBookPlugin();
    const recordAttempt = vi.fn();
    const quiz = { recordAttempt, filters: { verdict: null } };
    const ctx = {
      quiz,
      q: { id: 5 },
      ok: true,
      pickStr: 'A',
      recordAttempt: true,
      rqInfo: { deferMaster: true, requeueLevel: 1, requeueTarget: 2 },
      verdictBase: { id: 5, ok: true, picked: 'A', ans: 'A' },
      afterAttempt: () => ({ skipPersist: true, skipSyncView: true }),
    };

    plugin.after(ctx);
    expect(recordAttempt).toHaveBeenCalledWith(ctx.q, true, 'A', { deferMaster: true });
    expect(quiz.filters.verdict).toEqual({
      id: 5, ok: true, picked: 'A', ans: 'A', deferMaster: true, requeueLevel: 1, requeueTarget: 2,
    });
    expect(ctx.skipPersist).toBe(true);
    expect(ctx.skipSyncView).toBe(true);
  });

  it('persistPlugin 触发 save 与 last-subject 兜底写入，skipPersist 时跳过', () => {
    const plugin = createPersistPlugin();
    const save = vi.fn();
    const quiz = { activeKey: 'bigdata', save };

    plugin.after({ quiz, skipPersist: true });
    expect(save).not.toHaveBeenCalled();

    plugin.after({ quiz });
    expect(save).toHaveBeenCalledTimes(1);
    expect(readLastSubjectKey()).toBe('bigdata');
  });

  it('viewAndAutoNextPlugin 托管默认定时切题、朗读等待切题与答错朗读', () => {
    vi.useFakeTimers();
    let onWordDoneRef = null;
    const autoSpeak = vi.fn((_quiz, _q, opts) => {
      if (opts && opts.onWordDone) {
        onWordDoneRef = opts.onWordDone;
        return true;
      }
      return false;
    });
    const plugin = createViewAndAutoNextPlugin({ autoSpeak });
    const next = vi.fn();
    const syncView = vi.fn();
    const rt = { key: 'english' };
    const quiz = { active: rt, filters: { verdict: { id: 7 } }, next, syncView };

    // 默认 650ms 自动切题
    plugin.after({ quiz, rt, q: { id: 7 }, ok: true, autoNext: true });
    expect(syncView).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(AUTO_NEXT_DELAY_MS - 1);
    expect(next).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(next).toHaveBeenCalledTimes(1);

    // 朗读等待：播完后 +200ms 跳题
    next.mockClear();
    plugin.after({ quiz, rt, q: { id: 7 }, ok: true, autoNext: true, autoNextDelay: 'speech' });
    expect(typeof onWordDoneRef).toBe('function');
    vi.advanceTimersByTime(AUTO_NEXT_SPEECH_TIMEOUT_MS - 100);
    expect(next).not.toHaveBeenCalled();
    onWordDoneRef('ended');
    vi.advanceTimersByTime(AUTO_NEXT_SPEECH_PAD_MS);
    expect(next).toHaveBeenCalledTimes(1);

    // clearTimer 可撤销待执行切题
    next.mockClear();
    plugin.after({ quiz, rt, q: { id: 7 }, ok: true, autoNext: true });
    plugin.clearTimer();
    vi.advanceTimersByTime(AUTO_NEXT_DELAY_MS + 100);
    expect(next).not.toHaveBeenCalled();

    // clearTimer 后收到晚到 onWordDone('end') 不再挂载定时器、不再触发翻页
    next.mockClear();
    onWordDoneRef = null;
    plugin.after({ quiz, rt, q: { id: 7 }, ok: true, autoNext: true, autoNextDelay: 'speech' });
    expect(typeof onWordDoneRef).toBe('function');
    plugin.clearTimer();
    onWordDoneRef('end');
    vi.advanceTimersByTime(AUTO_NEXT_SPEECH_TIMEOUT_MS + AUTO_NEXT_DELAY_MS + 100);
    expect(next).not.toHaveBeenCalled();

    // 缺少 rt 时不得误放行自动翻页
    next.mockClear();
    plugin.after({ quiz, rt: null, q: { id: 7 }, ok: true, autoNext: true });
    vi.advanceTimersByTime(AUTO_NEXT_DELAY_MS + 100);
    expect(next).not.toHaveBeenCalled();

    // 答错触发朗读
    autoSpeak.mockClear();
    plugin.after({ quiz, rt, q: { id: 7 }, ok: false, speakOnWrong: true });
    expect(autoSpeak).toHaveBeenCalledTimes(1);
  });
});

describe('热插拔自定义插件集成用例', () => {
  it('无需修改 stores/quiz.js 即可动态挂载“连对统计” after 插件并在注销后失效', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const env = setupApp();
    let streak = 0;
    const history = [];
    const dispose = registerAnswerPlugin({
      name: 'streak-counter-test',
      after(ctx) {
        if (ctx.action !== 'judge' || typeof ctx.ok !== 'boolean') return;
        streak = ctx.ok ? streak + 1 : 0;
        history.push({ id: ctx.q.id, ok: ctx.ok, streak });
      },
    });

    try {
      const quiz = useQuizStore();
      await quiz.bootstrap();
      await whenIdle();
      quiz.applyModeSwitch('quiz');
      await whenIdle();

      // 题 1 答对 -> 连对 1
      const q1 = quiz.currentQuestion;
      quiz.judge(q1.answerLetters.split(''));
      // 锁定后重复点击被 lock-guard 短路，自定义插件不得被二次触发
      quiz.judge(q1.answerLetters.split(''));
      expect(streak).toBe(1);

      // 切到题 2（跳过多选，直接定位第 3 题判断题）答对 -> 连对 2
      quiz.st.idx = 2;
      quiz.syncView();
      const q3 = quiz.currentQuestion;
      quiz.judge(q3.answerLetters.split(''));
      expect(streak).toBe(2);

      // 切到题 10（单选）答错 -> 连对归 0
      quiz.st.idx = 9;
      quiz.syncView();
      quiz.judge(['D']);
      expect(streak).toBe(0);
      expect(history).toEqual([
        { id: q1.id, ok: true, streak: 1 },
        { id: q3.id, ok: true, streak: 2 },
        { id: 10, ok: false, streak: 0 },
      ]);

      // 卸载插件后继续作答，不再累计
      dispose();
      quiz.st.idx = 10;
      quiz.syncView();
      const q11 = quiz.currentQuestion;
      quiz.judge(q11.answerLetters.split(''));
      expect(history.length).toBe(3);
    } finally {
      dispose();
      env.restore();
      resetQuizModuleForTest();
      vi.useRealTimers();
    }
  });
});
