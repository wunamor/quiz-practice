// 重做清理回归：已判定或已显示答案的题翻走再回来时清空当前轮答案；只有草稿/半截选择的题保留。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupApp } from './helpers/harness.js';
import { whenIdle } from './helpers/quizTestProbes.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';

let env = null;
let quiz = null;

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

// 跳到指定题并等异步状态落定；测试只关心刷题模式，不通过 UI 点击重复触发快捷键。
async function goTo(q) {
  expect(quiz.jumpToLocalId(q.id)).toBe(true);
  await whenIdle();
}

describe('已处理题翻回重做', () => {
  it('选择题判定后翻走再回来会清空旧选择和旧答案，但保留答题统计', async () => {
    const q = quiz.poolList.find(x => x.type === 'single');
    const first = quiz.poolList.find(x => x.id !== q.id);
    await goTo(q);
    const disp = quiz.displayOptionsOf(q).find(o => o.canon === q.options[0].key);
    quiz.chooseKey(disp.key);
    expect(quiz.st.revealed[q.id]).toBe(1);
    expect(quiz.st.done[q.id]).toBe(1);

    await goTo(first);
    expect(quiz.st.picks[q.id]).toEqual([q.options[0].key]);

    await goTo(q);
    expect(quiz.st.picks[q.id]).toBeUndefined();
    expect(quiz.st.revealed[q.id]).toBeFalsy();
    expect(quiz.st.done[q.id]).toBeUndefined();
    expect(quiz.st.attempts[q.id].total).toBe(1);
    expect(quiz.boxView.options.some(o => o.cls.includes('sel') && o.cls.includes('right'))).toBe(false);
    expect(quiz.boxView.verdict).toBeNull();

    const wrong = quiz.displayOptionsOf(q).find(o => o.canon !== q.options[0].key);
    quiz.chooseKey(wrong.key);
    expect(quiz.st.attempts[q.id].total).toBe(2);
    expect(quiz.filters.verdict.ok).toBe(false);
  });

  it('填空题判定后翻走再回来会清空旧输入和参考答案', async () => {
    quiz.setShortAnswerCheckMode('loose');
    const q = quiz.poolList.find(x => x.type === 'blank');
    const first = quiz.poolList.find(x => x.id !== q.id);
    await goTo(q);
    quiz.saveNoteDraft(q.id, 'wrong-input');
    quiz.judgeBlank(q, 'wrong-input');
    expect(quiz.st.revealed[q.id]).toBe(1);
    expect(quiz.st.done[q.id]).toBe(0);
    expect(quiz.st.notes[q.id]).toBe('wrong-input');

    await goTo(first);
    await goTo(q);
    expect(quiz.st.notes[q.id]).toBeUndefined();
    expect(quiz.st.revealed[q.id]).toBeFalsy();
    expect(quiz.st.done[q.id]).toBeUndefined();
    expect(quiz.st.attempts[q.id].lastPick).toBe('wrong-input');
    expect(quiz.boxView.note.draft).toBe('');
    expect(quiz.boxView.matchHint).toBeNull();
    expect(quiz.boxView.ans.visible).toBe(false);
  });

  it('多选题只勾一半但未提交时翻走再回来仍保留草稿选择', async () => {
    const q = quiz.poolList.find(x => x.type === 'multi');
    const first = quiz.poolList.find(x => x.id !== q.id);
    await goTo(q);
    const a = quiz.displayOptionsOf(q).find(o => o.canon === 'A');
    quiz.chooseKey(a.key);
    expect(quiz.st.picks[q.id]).toEqual(['A']);
    expect(quiz.st.revealed[q.id]).toBeFalsy();

    await goTo(first);
    await goTo(q);
    expect(quiz.st.picks[q.id]).toEqual(['A']);
    expect(quiz.boxView.options.some(o => o.cls === 'opt sel')).toBe(true);
  });

  it('解答题只输入草稿但未显示答案时翻走再回来仍保留正文', async () => {
    const q = quiz.poolList.find(x => x.type === 'short');
    const first = quiz.poolList.find(x => x.id !== q.id);
    await goTo(q);
    quiz.saveNoteDraft(q.id, '要点草稿');

    await goTo(first);
    await goTo(q);
    expect(quiz.st.notes[q.id]).toBe('要点草稿');
    expect(quiz.boxView.note.draft).toBe('要点草稿');
  });

  it('只显示答案也算已处理：回来时清掉旧答案，并把解答题旧正文兜底写入 attempts.lastPick', async () => {
    const q = quiz.poolList.find(x => x.type === 'short');
    const first = quiz.poolList.find(x => x.id !== q.id);
    await goTo(q);
    quiz.saveNoteDraft(q.id, '历史正文');
    quiz.reveal(q);
    expect(quiz.st.revealed[q.id]).toBe(1);
    expect(quiz.st.attempts[q.id]).toBeFalsy();

    await goTo(first);
    await goTo(q);
    expect(quiz.st.notes[q.id]).toBeUndefined();
    expect(quiz.st.revealed[q.id]).toBeFalsy();
    expect(quiz.st.attempts[q.id].total).toBe(0);
    expect(quiz.st.attempts[q.id].lastPick).toBe('历史正文');
    expect(quiz.boxView.note.draft).toBe('');
  });
});
