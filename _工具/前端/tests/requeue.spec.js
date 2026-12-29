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

  it('末题不足间隔时不原地连出，有其他题时在本轮结束前补出重练', async () => {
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

    // 答对重练题后不再重复，直接进入本轮结束页
    const rightKey = quiz.displayOptionsOf(quiz.currentQuestion).find(o => o.canon === 'A').key;
    quiz.chooseKey(rightKey);
    quiz.next();
    expect(quiz.activeRequeue).toBeNull();
    expect(quiz.filters.roundEnded).toBe(true);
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
