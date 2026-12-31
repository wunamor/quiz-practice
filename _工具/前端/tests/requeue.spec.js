import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupApp } from './helpers/harness.js';
import { whenIdle } from './helpers/quizTestProbes.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useProgressStore } from '../stores/progress.js';

let env;
let quiz;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  env = setupApp();
  quiz = useQuizStore();
  await quiz.bootstrap();
  await whenIdle();
  quiz.applyModeSwitch('quiz');
  await whenIdle();
});

afterEach(() => {
  env.restore();
  resetQuizModuleForTest();
  vi.useRealTimers();
});

function seedWrongSingles(ids) {
  const progress = useProgressStore();
  ids.forEach(id => progress.recordAttempt({ id, type: 'single' }, false, 'B'));
}

function wrongKeyOf() {
  return quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
}

function rightKeyOf() {
  return quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
}

describe('会话内错题阶梯重练（答对升阶 ×n / 答错退阶 ÷n / 达标 M 次移出）', () => {
  it('默认 B=6、n=2、M=2：答错 -> 6 题后(0/2) -> 答对 -> 12 题后(1/2) -> 答对 -> 移出', async () => {
    const ids = [1, ...Array.from({ length: 24 }, (_, i) => 11 + i)];
    seedWrongSingles(ids);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    // 常规题答错 -> level=0, gap=6 (step 0 -> 6)
    quiz.chooseKey(wrongKeyOf());
    expect(quiz.filters.verdict.requeueGap).toBe(6);
    for (let i = 0; i < 5; i++) {
      quiz.next();
      expect(quiz.activeRequeue).toBeNull();
    }
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);
    expect(quiz.activeRequeue.level).toBe(0);
    expect(quiz.activeRequeue.target).toBe(2);
    expect(quiz.boxView.requeueLevel).toBe(0);
    expect(quiz.boxView.requeueTarget).toBe(2);

    // 第 1 次重练答对 -> 升至 1/2，间隔 6×2=12（step 6 -> 18），暂不移出
    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.deferMaster).toBe(true);
    expect(quiz.filters.verdict.requeueLevel).toBe(1);
    expect(quiz.filters.verdict.requeueGap).toBe(12);
    expect(quiz.st.wrong[1]).toBeTruthy();
    expect(quiz.st.right[1]).toBeFalsy();

    for (let i = 0; i < 11; i++) {
      quiz.next();
      expect(quiz.activeRequeue).toBeNull();
    }
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);
    expect(quiz.boxView.requeueLevel).toBe(1);
    expect(quiz.boxView.requeueTarget).toBe(2);

    // 第 2 次重练答对 -> 达标 2/2 正式移出
    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.requeueGraduated).toBe(true);
    expect(quiz.filters.verdict.deferMaster).toBe(false);
    expect(quiz.st.right[1]).toBe(1);
    expect(quiz.st.wrong[1]).toBeFalsy();
  });

  it('B=3、n=2、M=3：答对升阶（3->6->12），答错退回 1 阶并缩短 n 倍（12->6）', async () => {
    quiz.setRequeueBase(3);
    quiz.setRequeueMultiplier(2);
    quiz.setRequeueMaxRetries(3);
    const ids = [1, ...Array.from({ length: 40 }, (_, i) => 11 + i)];
    seedWrongSingles(ids);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    // 常规题答错 -> 0/3, gap=3
    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    quiz.next();
    quiz.next(); // step 3 -> 0/3
    expect(quiz.activeRequeue.level).toBe(0);

    // 对 -> 1/3, gap=6 (step 3 -> 9)
    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.requeueLevel).toBe(1);
    expect(quiz.filters.verdict.requeueGap).toBe(6);
    for (let i = 0; i < 5; i++) quiz.next();
    quiz.next(); // step 9 -> 1/3
    expect(quiz.activeRequeue.level).toBe(1);

    // 对 -> 2/3, gap=12 (step 9 -> 21)
    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.requeueLevel).toBe(2);
    expect(quiz.filters.verdict.requeueGap).toBe(12);
    for (let i = 0; i < 11; i++) quiz.next();
    quiz.next(); // step 21 -> 2/3
    expect(quiz.activeRequeue.level).toBe(2);

    // 在 2/3 答错 -> 退回 1/3，间隔缩短 n 倍回 6 (step 21 -> 27)
    quiz.chooseKey(wrongKeyOf());
    expect(quiz.filters.verdict.requeueStepBack).toBe(true);
    expect(quiz.filters.verdict.requeueLevel).toBe(1);
    expect(quiz.filters.verdict.requeueGap).toBe(6);
    for (let i = 0; i < 5; i++) {
      quiz.next();
      expect(quiz.activeRequeue).toBeNull();
    }
    quiz.next(); // step 27 -> 1/3
    expect(quiz.activeRequeue.level).toBe(1);

    // 对 -> 2/3, gap=12 (step 27 -> 39)
    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.requeueLevel).toBe(2);
    expect(quiz.filters.verdict.requeueGap).toBe(12);
    for (let i = 0; i < 11; i++) quiz.next();
    quiz.next(); // step 39 -> 2/3
    expect(quiz.activeRequeue.level).toBe(2);

    // 对 -> 达标 3/3 正式移出
    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.requeueGraduated).toBe(true);
    expect(quiz.st.right[1]).toBe(1);
    expect(quiz.st.wrong[1]).toBeFalsy();
  });

  it('达标次数 M=1：答错重练答对 1 次直接毕业移出', async () => {
    quiz.setRequeueBase(2);
    quiz.setRequeueMaxRetries(1);
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    quiz.next();
    expect(quiz.activeRequeue.level).toBe(0);
    expect(quiz.activeRequeue.target).toBe(1);

    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.requeueGraduated).toBe(true);
    expect(quiz.st.right[1]).toBe(1);
    expect(quiz.st.wrong[1]).toBeFalsy();
  });

  it('单步间隔钳位上限 200 题，防止超大参数溢出', async () => {
    quiz.setRequeueBase(50);
    quiz.setRequeueMultiplier(5);
    quiz.setRequeueMaxRetries(5);
    seedWrongSingles([1, 11, 12]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    quiz.next();
    quiz.next(); // 到末尾强制弹出 id=1 (0/5)
    expect(quiz.activeRequeue.level).toBe(0);

    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.requeueGap).toBe(200);
  });

  it('防死循环止损：单题在重练中累计答错 M+3 次后本轮不再重弹', async () => {
    quiz.setRequeueBase(2);
    quiz.setRequeueMaxRetries(1); // 止损阈值 = 1 + 3 = 4 次
    const ids = [1, ...Array.from({ length: 16 }, (_, i) => 11 + i)];
    seedWrongSingles(ids);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    for (let hit = 1; hit <= 4; hit++) {
      quiz.next();
      if (quiz.activeRequeue === null) quiz.next();
      expect(quiz.activeRequeue).toBeTruthy();
      expect(quiz.currentQuestion.id).toBe(1);
      quiz.chooseKey(wrongKeyOf());
      if (hit < 4) expect(quiz.filters.verdict.requeueStopped).toBe(false);
      else expect(quiz.filters.verdict.requeueStopped).toBe(true);
    }
    // 止损后不再重弹
    for (let i = 0; i < 4; i++) {
      quiz.next();
      expect(quiz.activeRequeue).toBeNull();
    }
    expect(quiz.st.wrong[1]).toBeTruthy();
  });

  it('末题不足间隔时不原地连出，短间隔重练答对后暂保留在剩余错题', async () => {
    seedWrongSingles([1, 11]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    expect(quiz.currentQuestion.id).toBe(11);

    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);

    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.deferMaster).toBe(true);
    expect(quiz.st.wrong[1]).toBeTruthy();
    expect(quiz.st.right[1]).toBeFalsy();
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.hasPendingWrongInPool()).toBe(true);
  });

  it('防扎堆：连续答错 2 题后，两道重练题之间至少隔 1 道正常题', async () => {
    quiz.setRequeueBase(2);
    seedWrongSingles([1, 11, 12, 13, 14, 15, 16]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf()); // id=1, dueStep=2
    quiz.next(); // -> 11, step=1
    quiz.chooseKey(wrongKeyOf()); // id=11, dueStep=3

    quiz.next(); // -> 重练 id=1
    expect(quiz.currentQuestion.id).toBe(1);

    quiz.next(); // 必回正常题
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(12);

    quiz.next(); // 再弹 id=11
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(11);
  });

  it('未作答的重练题按上一题回看时放回队头，回到来源题且不会丢题', async () => {
    quiz.setRequeueBase(2);
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    expect(quiz.currentQuestion.id).toBe(11);
    expect(quiz.st.idx).toBe(1);
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);

    quiz.prev();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(11);
    expect(quiz.st.idx).toBe(1);
    expect(JSON.parse(localStorage.getItem('xxtquiz::test')).idx).toBe(1);

    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);

    // 离开重练后正常下一题仍到 B（id=12）
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(12);
  });

  it('首题（idx=0）触发重练后按上一题回到首题，已作答重练题回看不再放回队头', async () => {
    quiz.setRequeueBase(1);
    seedWrongSingles([1, 11, 12, 13]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    // 在首题 id=1 答错入队（dueStep=1）
    quiz.chooseKey(wrongKeyOf());
    // 用 markByKey 路径触发重练？先验证首题 next() 直接推进后再回看
    quiz.next(); // -> 11, step=1（常规题 11 在 idx=1）
    expect(quiz.currentQuestion.id).toBe(11);
    // 回到 idx=0 并触发重练 F（origin=0）
    quiz.prev(); // idx=0, id=1
    expect(quiz.st.idx).toBe(0);
    // 再答错另一道题或直接再把 id=11 设为错题：从 idx=0 (id=1) 弹出已到期的 id=11
    quiz.chooseKey(wrongKeyOf()); // idx=0, id=1, step=1
    quiz.next(); // step=2 -> id=11 (not due) -> move to idx=1 (id=11)
    expect(quiz.st.idx).toBe(1);
    quiz.chooseKey(wrongKeyOf()); // id=11 dueStep=3
    quiz.prev(); // idx=0, id=1
    expect(quiz.st.idx).toBe(0);
    quiz.next(); // origin=0, step=3 -> 弹出重练 id=11！
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(11);

    // 在重练题上答对后 650ms 内按上一题：应回到 idx=0（id=1），取消自动跳题，且 id=11 不在队头（已按升阶重排）
    quiz.chooseKey(rightKeyOf());
    quiz.prev();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.st.idx).toBe(0);
    expect(quiz.currentQuestion.id).toBe(1);
    vi.advanceTimersByTime(700);
    expect(quiz.st.idx).toBe(0);
    expect(quiz.currentQuestion.id).toBe(1);
  });

  it('markByKey 触发重练后按一次上一题回到来源题', async () => {
    quiz.setRequeueBase(2);
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf()); // id=1, dueStep=2
    quiz.next(); // idx=1, id=11, step=1
    expect(quiz.currentQuestion.id).toBe(11);
    quiz.markByKey(true); // step=2 -> 触发重练 id=1（origin=1）
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);

    quiz.prev();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.st.idx).toBe(1);
    expect(quiz.currentQuestion.id).toBe(11);
  });

  it('末尾排空阶段连续重练后按一次上一题回到末尾常规题', async () => {
    quiz.setRequeueBase(10);
    seedWrongSingles([1, 11, 12]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf()); // id=1
    quiz.next(); // idx=1, id=11
    quiz.chooseKey(wrongKeyOf()); // id=11
    quiz.next(); // idx=2, id=12（末题）
    quiz.next(); // end drain -> 弹出第 1 道重练 F1（origin=2）
    expect(quiz.activeRequeue).toBeTruthy();
    const f1 = quiz.currentQuestion.id;
    quiz.next(); // end drain -> 弹出第 2 道重练 F2（保留 origin=2）
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).not.toBe(f1);

    quiz.prev(); // 回到末尾常规题 idx=2（id=12）
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.st.idx).toBe(2);
    expect(quiz.currentQuestion.id).toBe(12);
  });

  it('重练与升阶巩固出题时会重新打乱选项，且正确选项字母与上一次不同', async () => {
    quiz.setRequeueBase(3);
    seedWrongSingles([1, 11, 12, 13, 14, 15, 16, 17, 18]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    const firstRightKey = rightKeyOf();
    quiz.chooseKey(wrongKeyOf());
    expect(rightKeyOf()).toBe(firstRightKey);

    quiz.next();
    quiz.next();
    quiz.next(); // -> 0/2
    const retryRightKey = rightKeyOf();
    expect(retryRightKey).not.toBe(firstRightKey);

    quiz.chooseKey(retryRightKey);
    for (let i = 0; i < 5; i++) quiz.next();
    quiz.next(); // -> 1/2
    expect(quiz.activeRequeue.level).toBe(1);
    expect(rightKeyOf()).not.toBe(retryRightKey);
  });

  it('关闭选项乱序时重练保持原选项顺序', async () => {
    quiz.setRequeueBase(3);
    quiz.setShuffleOptions(false);
    seedWrongSingles([1, 11, 12]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    expect(rightKeyOf()).toBe('A');
    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    quiz.next();
    quiz.next();
    expect(rightKeyOf()).toBe('A');
  });

  it('手动标为已掌握会取消该题的后续重练', async () => {
    quiz.setRequeueBase(2);
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    quiz.next();
    quiz.chooseKey(rightKeyOf());
    quiz.markMastered(quiz.currentQuestion);
    quiz.next(); // -> 12
    quiz.next(); // -> 13
    quiz.next(); // -> 14
    quiz.next(); // -> 结束页（不再重练 id=1）
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
  });

  it('多选集合生效，且背题模式与关闭重练时清空不触发', async () => {
    quiz.setRequeueBase(2);
    quiz.setRequeueCollections(['remain', 'hot']);
    quiz.setTypeChecked('single', true);
    quiz.setCollection('all');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();

    quiz.setCollection('remain');
    await whenIdle();
    const id = quiz.currentQuestion.id;
    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(id);

    quiz.applyModeSwitch('mem');
    await whenIdle();
    expect(quiz.activeRequeue).toBeNull();
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
  });

  it('错题重练答对后与普通答对一致，650ms 自动跳到下一题', async () => {
    quiz.setRequeueBase(2);
    seedWrongSingles([1, 11, 12, 13]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);

    quiz.chooseKey(rightKeyOf());
    expect(quiz.filters.verdict.deferMaster).toBe(true);
    vi.advanceTimersByTime(649);
    expect(quiz.currentQuestion.id).toBe(1);
    vi.advanceTimersByTime(1);
    expect(quiz.currentQuestion.id).not.toBe(1);
    expect(quiz.activeRequeue).toBeNull();
  });

  it('未作答的重练题按下一题跳过后不会消失，隔 1 道正常题后再次弹出', async () => {
    quiz.setRequeueBase(2);
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf()); // id=1, dueStep=2
    quiz.next(); // idx=1, id=11, step=1
    quiz.next(); // step=2 -> 弹出重练 id=1
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);

    // 未作答直接进入下一题：先回正常题 id=12，但 id=1 留在队列中
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(12);

    // 再下一题：重练 id=1 重新弹出，且状态保留
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);
    expect(quiz.activeRequeue.level).toBe(0);
  });

  it('未作答的重练题仅查看答案后跳过，重新弹出时仍为干净未作答态', async () => {
    quiz.setRequeueBase(2);
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf()); // id=1, dueStep=2
    quiz.next(); // idx=1, id=11
    quiz.next(); // 弹出重练 id=1
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);

    // 只显示答案，未作答就跳过
    quiz.reveal(quiz.currentQuestion);
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(12);

    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);
    expect(quiz.st.revealed[1]).toBeFalsy();
  });

  it('末尾排空阶段跳过未作答重练题：多题时轮换不丢题，仅剩一题时留在当前题', async () => {
    quiz.setRequeueBase(10);
    seedWrongSingles([1, 11, 12]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf()); // id=1
    quiz.next(); // idx=1, id=11
    quiz.chooseKey(wrongKeyOf()); // id=11
    quiz.next(); // idx=2, id=12（末题）
    quiz.next(); // end drain -> 弹出第 1 道重练
    const f1 = quiz.currentQuestion.id;

    // 未作答跳过 F1 -> 切换到 F2，F1 保留在队中
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    const f2 = quiz.currentQuestion.id;
    expect(f2).not.toBe(f1);

    // 作答并完成 F2 止损/标掌握，让队列只剩 F1
    quiz.markMastered(quiz.currentQuestion);
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(f1);

    // 仅剩 F1 且未作答，按下一题留在当前题并提示，不提前结束
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(f1);
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.ui.toast.text).toContain('尚未作答');
  });

  it('重练题手动标为已掌握后按下一题或上一题都不会被误恢复', async () => {
    quiz.setRequeueBase(2);
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    // 路径 1：markMastered + next()
    quiz.chooseKey(wrongKeyOf()); // id=1, dueStep=2
    quiz.next(); // id=11, step=1
    quiz.next(); // step=2 -> 重练 id=1
    expect(quiz.currentQuestion.id).toBe(1);
    quiz.markMastered(quiz.currentQuestion);
    quiz.next(); // -> id=12
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(12);
    quiz.next(); // -> id=13（不再弹出 id=1）
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(13);

    // 路径 2：markMastered + prev()
    quiz.chooseKey(wrongKeyOf()); // id=13, dueStep=step+2
    quiz.next(); // id=14
    quiz.next(); // 末尾排空弹出重练 id=13
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(13);
    quiz.markMastered(quiz.currentQuestion);
    quiz.prev(); // 回到 id=14
    expect(quiz.activeRequeue).toBeNull();
    quiz.next(); // id=13 已掌握且移出队列，直接进入结束页
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
  });

  it('只有 1 道错题时不会原地无限重弹同一题', async () => {
    seedWrongSingles([1]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    quiz.chooseKey(wrongKeyOf());
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
  });
});
