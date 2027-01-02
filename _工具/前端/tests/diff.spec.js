import { describe, expect, it } from 'vitest';
import { buildAnswerDiff, shouldShowCompactAnswerDiff } from '../utils/diff.js';
import { questionView } from '../utils/render.js';

describe('Anki 风格逐词对照 diff', () => {
  it('英文翻译题正确标出误写、漏词槽与参考缺失词', () => {
    const diff = buildAnswerDiff(
      'I am taken aback his rude and blushed with anger.',
      'I was taken aback by his rudeness and blushed with anger.',
      'lenient',
    );
    expect(diff).toBeTruthy();
    expect(diff.exact).toBe(false);
    expect(diff.matched).toBe(8);
    expect(diff.total).toBe(11);
    const dels = diff.userTokens.filter(t => t.kind === 'del').map(t => t.text);
    const ins = diff.refTokens.filter(t => t.kind === 'ins').map(t => t.text);
    const gaps = diff.userTokens.filter(t => t.kind === 'gap');
    expect(dels).toEqual(['am', 'rude']);
    expect(ins).toEqual(['was', 'by', 'rudeness']);
    expect(gaps.length).toBe(1);
  });

  it('宽松模式忽略大小写与标点，严格模式区分大小写与标点', () => {
    const lenient = buildAnswerDiff(
      'i was taken aback by his rudeness and blushed with anger',
      'I was taken aback by his rudeness and blushed with anger.',
      'lenient',
    );
    expect(lenient.exact).toBe(true);

    const strict = buildAnswerDiff(
      'i was taken aback by his rudeness and blushed with anger',
      'I was taken aback by his rudeness and blushed with anger.',
      'strict',
    );
    expect(strict.exact).toBe(false);
    expect(strict.delCount).toBe(1);
    expect(strict.insCount).toBe(2);
  });

  it('中文简答题按字粒度对照', () => {
    const diff = buildAnswerDiff('经济定期循环', '经济总是在繁荣中定期循环', 'lenient');
    expect(diff.exact).toBe(false);
    expect(diff.matched).toBe(6);
    expect(diff.refTokens.filter(t => t.kind === 'ins').map(t => t.text).join('')).toBe('总是在繁荣中');
  });

  it('仅简答题在显示答案且有草稿时产出 answerDiff，填空题不产出', () => {
    const baseCtx = {
      st: { picks: {}, done: {}, revealed: { 1: 1, 2: 1 }, wrong: {}, right: {}, attempts: {}, notes: {} },
      eff: null,
      subjectKey: 'english',
      verdict: null,
      answerHiddenId: 0,
      dropWrongOnCorrect: true,
      answerMode: 'lenient',
      pos: 1,
      total: 2,
      locked: false,
    };
    const shortQ = { id: 1, type: 'short', stem: '测试翻译', options: [], answer: 'I am happy.', sources: ['s'] };
    const blankQ = { id: 2, type: 'blank', stem: 'I am ____.', options: [], answer: 'happy', sources: ['s'] };

    const shortVm = questionView(shortQ, 'quiz', Object.assign({}, baseCtx, { draft: 'I was happy.' }));
    expect(shortVm.answerDiff).toBeTruthy();
    expect(shortVm.answerDiff.modeName).toBe('宽松模式');

    const emptyDraftVm = questionView(shortQ, 'quiz', Object.assign({}, baseCtx, { draft: '   ' }));
    expect(emptyDraftVm.answerDiff).toBeNull();

    const blankVm = questionView(blankQ, 'quiz', Object.assign({}, baseCtx, { draft: 'sad' }));
    expect(blankVm.answerDiff).toBeNull();
  });

  it('shouldShowCompactAnswerDiff 仅对英语/短句简答题开启，过滤长篇中文论述与非简答题', () => {
    const shortQ = { id: 1, type: 'short', answer: 'I like apples.' };
    const blankQ = { id: 2, type: 'blank', answer: 'apples' };
    expect(shouldShowCompactAnswerDiff(shortQ, 'I apples.', 'I like apples.', 'english')).toBe(true);
    expect(shouldShowCompactAnswerDiff(blankQ, 'apple', 'apples', 'english')).toBe(false);
    expect(shouldShowCompactAnswerDiff(shortQ, 'Create table users', 'Create table users and orders', 'mysql')).toBe(true);
    expect(shouldShowCompactAnswerDiff(shortQ, '以人民为中心的发展思想', '坚持以人民为中心的发展思想', 'xi-econ')).toBe(true);
    const longCn = '社会主义市场经济体制是中国特色社会主义的重大理论和实践创新。'.repeat(5);
    expect(shouldShowCompactAnswerDiff(shortQ, '市场经济体制', longCn, 'xi-econ')).toBe(false);
    expect(shouldShowCompactAnswerDiff(shortQ, '第一段\n\n第二段', '第一段\n\n第二段参考', 'xi-econ')).toBe(false);
  });
});
