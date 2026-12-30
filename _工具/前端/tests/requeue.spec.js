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

describe('剩余错题会话内间隔重刷', () => {
  it('第 1 次答错 3 题后插入重练，第 2 次间隔 6 题，最多重练 2 次', async () => {
    seedWrongSingles([1, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    // 第 1 题答错，排入重刷队列（dueStep = 0 + 3 = 3）
    const wrongKey1 = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey1);
    expect(quiz.filters.verdict.ok).toBe(false);

    // 正常翻到第 2、3 题，第 3 次 next() 弹出重练 id=1
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(11);

    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(12);

    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);
    expect(quiz.boxView.requeueTimes).toBe(1);

    // 重练第 1 次仍答错 -> 第 2 次间隔 6 题后再重出
    const wrongKey2 = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey2);
    for (let i = 0; i < 5; i++) {
      quiz.next();
      expect(quiz.activeRequeue).toBeNull();
    }
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);
    expect(quiz.boxView.requeueTimes).toBe(2);

    // 重练第 2 次仍答错 -> 达到上限，不再入队
    const wrongKey3 = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey3);
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(18);
  });

  it('末题不足间隔时不原地连出，短间隔重练答对后暂保留在剩余错题', async () => {
    seedWrongSingles([1, 11]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    const wrongKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey);
    quiz.next();
    expect(quiz.currentQuestion.id).toBe(11);

    // 到第 2 题末尾：强制提前弹出 id=1 作为本轮结束前重练
    quiz.next();
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.currentQuestion.id).toBe(1);
    expect(quiz.boxView.requeueTimes).toBe(1);

    // 答对短间隔重练题后不立刻移出剩余错题，也不原地重复弹出，进入本轮结束页
    const rightKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    quiz.chooseKey(rightKey);
    expect(quiz.filters.verdict.deferMaster).toBe(true);
    expect(quiz.st.wrong[1]).toBeTruthy();
    expect(quiz.st.right[1]).toBeFalsy();
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.hasPendingWrongInPool()).toBe(true);
  });

  it('重练答对后排到本轮末尾巩固，巩固答对才移出剩余错题', async () => {
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    // 第 1 题答错 -> 排入重练
    const wrongKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey);
    quiz.next(); // -> 11
    quiz.next(); // -> 12
    quiz.next(); // -> 重练 id=1
    expect(quiz.activeRequeue.kind).toBe('retry');
    expect(quiz.currentQuestion.id).toBe(1);

    // 重练答对 -> 不立刻标已掌握，排到末尾巩固
    const rightKey1 = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    quiz.chooseKey(rightKey1);
    expect(quiz.filters.verdict.deferMaster).toBe(true);
    expect(quiz.st.wrong[1]).toBeTruthy();
    expect(quiz.st.right[1]).toBeFalsy();

    // 刷完剩余常规题 13、14 -> 末尾弹出巩固 id=1
    quiz.next(); // -> 13
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(13);
    quiz.next(); // -> 14
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.currentQuestion.id).toBe(14);
    quiz.next(); // -> 末尾巩固 id=1
    expect(quiz.activeRequeue).toBeTruthy();
    expect(quiz.activeRequeue.kind).toBe('consolidate');
    expect(quiz.boxView.requeueKind).toBe('consolidate');
    expect(quiz.currentQuestion.id).toBe(1);

    // 巩固答对 -> 正式移出剩余错题
    const rightKey2 = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    quiz.chooseKey(rightKey2);
    expect(quiz.filters.verdict.deferMaster).toBe(false);
    expect(quiz.st.right[1]).toBe(1);
    expect(quiz.st.wrong[1]).toBeFalsy();
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
  });

  it('末尾巩固答错后留在剩余错题，不无限重弹', async () => {
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    const wrongKey1 = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey1);
    quiz.next();
    quiz.next();
    quiz.next(); // -> 重练 id=1
    const rightKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    quiz.chooseKey(rightKey);
    quiz.next(); // -> 13
    quiz.next(); // -> 14
    quiz.next(); // -> 末尾巩固 id=1
    expect(quiz.activeRequeue.kind).toBe('consolidate');

    const wrongKey2 = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey2);
    expect(quiz.filters.verdict.consolidateWrong).toBe(true);
    expect(quiz.st.wrong[1]).toBeTruthy();
    expect(quiz.st.right[1]).toBeFalsy();
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
  });

  it('手动标为已掌握会取消该题的末尾巩固', async () => {
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    const wrongKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey);
    quiz.next();
    quiz.next();
    quiz.next(); // -> 重练 id=1
    const rightKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    quiz.chooseKey(rightKey);
    quiz.markMastered(quiz.currentQuestion);
    quiz.next(); // -> 13
    quiz.next(); // -> 14
    quiz.next(); // -> 结束页（不再巩固 id=1）
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
  });

  it('重练与巩固出题时会重新打乱选项，且正确选项字母与上一次不同', async () => {
    seedWrongSingles([1, 11, 12, 13, 14]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    const firstRightKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    const wrongKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey);
    // 刚判完时当前题选项不能原地跳动
    expect(quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key).toBe(firstRightKey);

    quiz.next(); // -> 11
    quiz.next(); // -> 12
    quiz.next(); // -> 重练 id=1
    expect(quiz.currentQuestion.id).toBe(1);
    const retryRightKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    expect(retryRightKey).not.toBe(firstRightKey);

    quiz.chooseKey(retryRightKey);
    quiz.next(); // -> 13
    quiz.next(); // -> 14
    quiz.next(); // -> 巩固 id=1
    expect(quiz.activeRequeue.kind).toBe('consolidate');
    const consolidateRightKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    expect(consolidateRightKey).not.toBe(retryRightKey);
  });

  it('关闭选项乱序时重练保持原选项顺序', async () => {
    quiz.setShuffleOptions(false);
    seedWrongSingles([1, 11, 12]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    const firstRightKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    expect(firstRightKey).toBe('A');
    const wrongKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey);
    quiz.next();
    quiz.next();
    quiz.next(); // -> 重练 id=1
    expect(quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key).toBe('A');
  });

  it('只有 1 道错题时不会原地无限重弹同一题', async () => {
    seedWrongSingles([1]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    const wrongKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey);
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
  });

  it('切换集合或重刷时清空重练队列', async () => {
    seedWrongSingles([1, 11, 12]);
    quiz.setWrongSort('id');
    quiz.setCollection('wrongRemain');
    await whenIdle();

    const wrongKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon !== 'A').key;
    quiz.chooseKey(wrongKey);
    quiz.setCollection('all');
    await whenIdle();
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
  });
});
