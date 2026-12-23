// 渲染层纯函数：HTML 结构必须与旧模板一致（legacy.css 与回归断言都依赖这些类名）。
import { describe, expect, it } from 'vitest';
import {
  ansText, cardHtml, contextHtml, doneCardHtml, emptyPoolMessageHtml, examFooterHtml,
  examStatusHtml, jumpHtml, questionTagHtml, statsBodyHtml,
} from '../utils/render.js';
import { defaultQuestions } from './helpers/fakeApi.js';
import { canonicalToDisplay } from '../utils/quiz.js';

const st = () => ({
  collection: 'all', mode: 'quiz', types: [], chapter: '', points: [], wrongSort: 'wrong',
  done: {}, picks: {}, revealed: {}, notes: {}, right: {}, wrong: {}, attempts: {},
});

const eff = {
  chapters: [{ key: 'c01', name: '第一章 总论' }, { key: 'c02', name: '第二章' }],
  points: [{ key: 'p01', name: '总论', chapter: 'c01' }, { key: 'p02', name: '分论', chapter: 'c02' }],
  questions: {},
};

const ctx = extra => Object.assign({
  st: st(), eff, subjectKey: 'test', verdict: null, answerHiddenId: 0, locked: false,
  dropWrongOnCorrect: true, answerMode: 'lenient', pos: 1, total: 10, draft: '',
}, extra);

describe('上下文行与状态卡', () => {
  it('徽章 + 模式 + 筛选明细', () => {
    const state = Object.assign(st(), { collection: 'wrong', wrongSort: 'rate', types: ['single'], chapter: 'c01', points: ['p01'] });
    const html = contextHtml(state, 'quiz', '正在预取下一页…', eff);
    expect(html).toContain('<span class="ctx-badge" data-ui="contextBadges">错题</span>');
    expect(html).toContain('<span class="ctx-mode" data-ui="contextBadges">刷题模式</span>');
    expect(html).toContain('<span class="ctx-pos">正在预取下一页…</span>');
    expect(html).toContain('章节：第一章 总论');
    expect(html).toContain('知识点 1 个');
    expect(html).toContain('按错误率');
  });

  it('无 extra 时不渲染状态位，但始终给出题型摘要', () => {
    const html = contextHtml(st(), 'mem', '', null);
    expect(html).not.toContain('ctx-pos');
    expect(html).toContain('<span class="ctx-filter" data-ui="contextFilter">全部题型</span>');
  });

  it('模考状态卡带操作按钮', () => {
    const html = examStatusHtml('组卷失败', '<button type="button" data-e="retry-exam">重试组卷</button>');
    expect(html).toContain('card empty');
    expect(html).toContain('data-e="retry-exam"');
  });

  it('完成卡片统计口径是本科目历史', () => {
    const state = Object.assign(st(), { attempts: { 1: { total: 2 }, 2: { total: 0 } }, right: { 1: 1 }, wrong: { 3: { pick: 'B' } } });
    const html = doneCardHtml(state);
    expect(html).toContain('本轮已刷完');
    expect(html).toContain('已做 1 题 · 正确 1 题 · 错题 1 题');
    expect(html).toContain('data-a="done-again"');
  });

  it('空池文案按集合区分', () => {
    expect(emptyPoolMessageHtml(Object.assign(st(), { collection: 'wrong' }), '')).toContain('错题集合还是空的');
    expect(emptyPoolMessageHtml(Object.assign(st(), { collection: 'wrong', wrong: { 1: { pick: '' } } }), '')).toContain('在当前筛选条件下没有可显示的内容');
    expect(emptyPoolMessageHtml(Object.assign(st(), { collection: 'wrongRemain', wrong: { 1: { pick: '' } } }), '')).toContain('剩余错题已经刷完');
    expect(emptyPoolMessageHtml(Object.assign(st(), { collection: 'remain' }), '')).toContain('剩余题 = 没答对过');
    expect(emptyPoolMessageHtml(st(), '关键词')).toContain('当前筛选条件下没有题目');
  });
});

describe('题卡渲染', () => {
  const q = defaultQuestions()[0];

  it('包含题头徽章、乱序选项、吸底栏与操作按钮', () => {
    const html = cardHtml(q, 'quiz', ctx());
    expect(html).toContain('<div class="card" data-id="1">');
    expect(html).toContain('qtype-badge" data-qtype="single"');
    expect(html).toContain('单选 · 1分');
    expect(html).toContain('data-a="jump"');
    expect(html).toContain('class="opt"');
    expect(html).toContain('data-k="A"');
    expect(html).toContain('data-a="reveal"');
    expect(html).toContain('data-a="next"');
    expect(html).toContain('q-dock');
    // 教师标准答案不需要额外标「答案依据」
    expect(html).not.toContain('答案依据');
    const mine = Object.assign({}, q, { answerSource: '我的答案' });
    expect(cardHtml(mine, 'quiz', ctx())).toContain('答案依据:我的答案');
  });

  it('背题模式：选项只读、答案直接可见、无判题操作', () => {
    const html = cardHtml(q, 'mem', ctx());
    expect(html).toContain('opt readonly right');
    expect(html).not.toContain('data-a="reveal"');
    expect(html).not.toContain('qhead-star');
  });

  it('判题锁：选项 locked 且给出提示行', () => {
    const pickedDisplay = canonicalToDisplay(q, 'B', 'test');
    const html = cardHtml(q, 'quiz', ctx({ locked: true, verdict: { id: 1, ok: false, picked: 'B', ans: 'A' } }));
    expect(html).toContain('opt locked');
    expect(html).toContain('本题已判定，翻题后可重做');
    expect(html).toContain('verdict no');
    expect(html).toContain(`你选：${pickedDisplay}`);
  });

  it('简答题渲染草稿输入框并回填内容', () => {
    const short = defaultQuestions()[4];
    const html = cardHtml(short, 'quiz', ctx({ draft: '我的要点', st: Object.assign(st(), { notes: { 5: '我的要点' } }) }));
    expect(html).toContain('textarea');
    expect(html).toContain('data-note="5"');
    expect(html).toContain('我的要点');
    expect(html).toContain('写完按 显示答案 对照');
  });

  it('填空题判定后输入框只读', () => {
    const blank = defaultQuestions()[3];
    const html = cardHtml(blank, 'quiz', ctx({ locked: true, st: Object.assign(st(), { revealed: { 4: 1 } }) }));
    expect(html).toContain('readonly aria-readonly="true"');
    expect(html).toContain('本题已判定，翻题后可重做');
    expect(html).not.toContain('data-a="check-blank"');
  });

  it('答案可见时给出参考匹配提示', () => {
    const blank = defaultQuestions()[3];
    const state = Object.assign(st(), { revealed: { 4: 1 }, notes: { 4: 'communicative' } });
    const html = cardHtml(blank, 'quiz', ctx({ st: state, draft: 'communicative', answerMode: 'lenient' }));
    expect(html).toContain('match-hint');
    expect(html).toContain('✔ 与参考答案匹配');
    expect(html).toContain('宽松模式');
  });

  it('临时隐藏答案时不显示答案块', () => {
    const html = cardHtml(q, 'quiz', ctx({ st: Object.assign(st(), { revealed: { 1: 1 } }), answerHiddenId: 1 }));
    expect(html).toContain('display:none');
    expect(html).not.toContain('verdict');
  });

  it('判断题答案显示为 正确 √ / 错误 ×', () => {
    expect(ansText(Object.assign(defaultQuestions()[2], { answerLetters: 'A' }), 'test')).toBe('正确 √');
    expect(ansText(Object.assign(defaultQuestions()[2], { answerLetters: 'B' }), 'test')).toBe('错误 ×');
  });

  it('题卡标签去重：知识点名被章节名包含时不重复渲染', () => {
    const tagged = Object.assign({}, q, { chapter: 'c01', points: ['p01'] });
    expect(questionTagHtml(tagged, eff)).toContain('第一章 总论');
    expect(questionTagHtml(tagged, eff)).not.toContain('tag point');
  });

  it('模考底部区含交卷按钮与吸底栏', () => {
    const html = examFooterHtml();
    expect(html).toContain('data-e="submit"');
    expect(html).toContain('exam-actions');
    expect(html).toContain('q-dock');
  });
});

describe('题号跳转与统计弹窗', () => {
  it('刷题网格按每屏 100 个分页并着色', () => {
    const entries = Array.from({ length: 120 }, (_, i) => ({ pos: i, id: i + 1, type: 'single' }));
    const view = jumpHtml({
      modeIsExam: false, entries, filtered: entries, types: [], page: 0,
      loading: false, error: '', hasIndex: true, total: 120,
      typeCounts: [['single', 120]], statusOf: id => (id === 1 ? 'right' : id === 2 ? 'wrong' : 'todo'),
      currentId: 3, kw: '', chapter: '',
    });
    expect(view.grid).toContain('jump-item is-todo');
    expect(view.grid).toContain('data-jump-idx="0"');
    expect(view.grid).not.toContain('data-jump-idx="100"');
    expect(view.grid).toContain('is-current');
    expect(view.grid).toContain('is-right');
    expect(view.pagerVisible).toBe(true);
    expect(view.pager).toContain('第 1 / 2 屏');
    expect(view.legend).toContain('jdot right');
    expect(view.note).toContain('本屏显示题号 1–100');
  });

  it('刷题网格第二屏从 101 号开始', () => {
    const entries = Array.from({ length: 120 }, (_, i) => ({ pos: i, id: i + 1, type: 'single' }));
    const view = jumpHtml({
      modeIsExam: false, entries, filtered: entries, types: [], page: 1,
      loading: false, error: '', hasIndex: true, total: 120, typeCounts: [['single', 120]],
      statusOf: () => 'todo', currentId: 0, kw: '代码', chapter: 'c01',
    });
    expect(view.grid).toContain('data-jump-idx="100"');
    expect(view.note).toContain('本屏显示题号 101–120');
    expect(view.note).toContain('关键词「代码」');
    expect(view.note).toContain('章节：c01');
  });

  it('索引未就绪时说明行给降级文案', () => {
    const view = jumpHtml({
      modeIsExam: false, entries: [], filtered: [], types: [], page: 0,
      loading: true, error: '', hasIndex: false, total: 0, typeCounts: [],
      statusOf: () => 'todo', currentId: 0, kw: '', chapter: '',
    });
    expect(view.note).toContain('正在按当前筛选加载全量题号索引');
  });

  it('索引失败时提示可重试', () => {
    const view = jumpHtml({
      modeIsExam: false, entries: [{ pos: 0, id: 1 }], filtered: [{ pos: 0, id: 1 }], types: [], page: 0,
      loading: false, error: '网络不可用', hasIndex: false, total: 0, typeCounts: [],
      statusOf: () => 'todo', currentId: 1, kw: '', chapter: '',
    });
    expect(view.note).toContain('题号索引加载失败');
  });

  it('模考网格只区分已做 / 未做', () => {
    const view = jumpHtml({
      modeIsExam: true, entries: [{ id: 1 }, { id: 2 }], filtered: [], types: [], page: 0,
      loading: false, error: '', hasIndex: false, total: 0, typeCounts: [],
      statusOf: () => 'todo', currentIdx: 0, kw: '', chapter: '',
    });
    expect(view.grid).toContain('is-current');
    expect(view.pillsVisible).toBe(false);
    expect(view.note).toContain('本场模考共 2 题');
    expect(view.legend).toContain('已做');
  });

  it('统计弹窗含总览卡与章节卡', () => {
    const html = statsBodyHtml(
      { total: 10, practiced: 4, correct: 3, rate: 75, wrong: 1 },
      [{ key: 'c01', name: '第一章', total: 6, practiced: 4, correct: 3, rate: 75 }],
      'c01',
    );
    expect(html).toContain('stats-ov');
    expect(html).toContain('chapter-stat active');
    expect(html).toContain('共 6 题 · 已练 4 · 做对 3');
    expect(html).toContain('75%');
  });

  it('无标签科目退回总体进度', () => {
    const html = statsBodyHtml({ total: 10, practiced: 0, correct: 0, rate: null, wrong: 0 }, [], '');
    expect(html).toContain('暂无考纲标签统计');
    expect(html).toContain('—');
  });
});
