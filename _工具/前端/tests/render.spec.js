// 渲染层与富文本解析纯函数：校验结构化视图模型字段与类名契约（legacy.css 与模板依赖这些数据）。
import { describe, expect, it } from 'vitest';
import {
  ansInline, ansText, bankErrorCardView, contextView, doneCardView, emptyPoolLines,
  examQuestionView, examResultView, examRowView, examStatusView, moreErrorCardView,
  questionTags, questionView, statusCardView,
} from '../utils/render.js';
import { parseInline, parseRich, tokenizeCode } from '../utils/rich.js';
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
    const vm = contextView(state, 'quiz', '正在预取下一页…', eff);
    expect(vm.badge).toBe('错题');
    expect(vm.mode).toBe('刷题模式');
    expect(vm.pos).toBe('正在预取下一页…');
    expect(vm.hasSub).toBe(true);
    expect(vm.filter).toContain('章节：第一章 总论');
    expect(vm.filter).toContain('知识点 1 个');
    expect(vm.filter).toContain('按错误率');
    expect(vm.filterText.startsWith(' · ')).toBe(true);
  });

  it('无 extra 时不渲染状态位，但始终给出题型摘要', () => {
    const vm = contextView(st(), 'mem', '', null);
    expect(vm.pos).toBe('');
    expect(vm.filter).toBe('全部题型');
    expect(vm.filterText).toBe('全部题型');
  });

  it('多选题型摘要固定按 单选、多选、判断、简答/其他 排序', () => {
    const state = Object.assign(st(), { types: ['judge', 'multi', 'short', 'single'] });
    const vm = contextView(state, 'quiz', '', null);
    expect(vm.filter).toBe('单选、多选、判断、简答/其他');
  });

  it('模考状态卡带结构化操作按钮', () => {
    const vm = examStatusView('组卷失败', [{ action: 'retry-exam', label: '重试组卷' }]);
    expect(vm.kind).toBe('examStatus');
    expect(vm.message).toBe('组卷失败');
    expect(vm.actions).toEqual([{ action: 'retry-exam', label: '重试组卷' }]);
    expect(statusCardView('加载中')).toEqual({ kind: 'status', message: '加载中' });
    expect(bankErrorCardView('失败')).toEqual({ kind: 'bankError', message: '失败' });
    expect(moreErrorCardView('下一页失败')).toEqual({ kind: 'moreError', message: '下一页失败' });
  });

  it('完成卡片统计口径是本科目历史', () => {
    const state = Object.assign(st(), { attempts: { 1: { total: 2 }, 2: { total: 0 } }, right: { 1: 1 }, wrong: { 3: { pick: 'B' } } });
    const vm = doneCardView(state, '');
    expect(vm.kind).toBe('done');
    expect(vm.title).toContain('本轮已刷完');
    expect(vm.stats).toBe('已做 1 题 · 正确 1 题 · 错题 1 题');
    expect(vm.lines.length).toBeGreaterThan(0);
    const filtered = doneCardView(Object.assign(st(), { collection: 'remain' }), '题目 70');
    expect(filtered.lines.join('')).toContain('题目已刷完');
  });

  it('空池文案按集合拆分多行', () => {
    const emptyWrong = emptyPoolLines(Object.assign(st(), { collection: 'wrong' }), '');
    expect(emptyWrong.length).toBe(2);
    expect(emptyWrong.join('\n')).toContain('错题集合还是空的');
    expect(emptyPoolLines(Object.assign(st(), { collection: 'wrong', wrong: { 1: { pick: '' } } }), '')[0])
      .toContain('在当前筛选条件下没有可显示的内容');
    expect(emptyPoolLines(Object.assign(st(), { collection: 'wrongRemain', wrong: { 1: { pick: '' } } }), '')[0])
      .toContain('剩余错题已经刷完');
    expect(emptyPoolLines(Object.assign(st(), { collection: 'remain' }), '')[0])
      .toContain('剩余题 = 没答对过');
    expect(emptyPoolLines(st(), '关键词')[0]).toContain('当前筛选条件下没有题目');
  });
});

describe('题卡视图模型', () => {
  const q = defaultQuestions()[0];

  it('包含题头徽章、乱序选项、操作按钮与元数据', () => {
    const vm = questionView(q, 'quiz', ctx());
    expect(vm.kind).toBe('question');
    expect(vm.id).toBe(1);
    expect(vm.type).toBe('single');
    expect(vm.badge).toBe('单选 · 1分');
    expect(vm.pos).toBe(1);
    expect(vm.total).toBe(10);
    expect(vm.options.length).toBeGreaterThan(0);
    expect(vm.options[0].key).toBe('A');
    expect(vm.options[0].cls).toBe('opt');
    expect(vm.mainButtons.map(b => b.action)).toContain('reveal');
    expect(vm.mainButtons.map(b => b.action)).toContain('star');
    expect(vm.nextCls).toBe('nav-btn');
    // 教师标准答案不需要额外标「答案依据」
    expect(vm.metaTags.some(t => t.text.includes('答案依据'))).toBe(false);
    const mine = Object.assign({}, q, { answerSource: '我的答案' });
    const mineVm = questionView(mine, 'quiz', ctx());
    expect(mineVm.metaTags.some(t => t.cls === 'tag hot' && t.text === '答案依据:我的答案')).toBe(true);
  });

  it('背题模式：选项只读、答案直接可见、无判题操作', () => {
    const vm = questionView(q, 'mem', ctx());
    expect(vm.mem).toBe(true);
    expect(vm.options.some(o => o.cls === 'opt readonly right')).toBe(true);
    expect(vm.ans.visible).toBe(true);
    expect(vm.mainButtons).toEqual([]);
    expect(vm.nextCls).toBe('nav-btn primary');
  });

  it('判题锁：选项 locked 且给出判定与提示行', () => {
    const pickedDisplay = canonicalToDisplay(q, 'B', 'test');
    const vm = questionView(q, 'quiz', ctx({ locked: true, verdict: { id: 1, ok: false, picked: 'B', ans: 'A' } }));
    expect(vm.options.every(o => o.cls.includes('opt locked'))).toBe(true);
    expect(vm.lockedBar).toBe(true);
    expect(vm.verdict.cls).toBe('verdict no');
    expect(vm.verdict.main).toContain('✘ 答错了');
    expect(vm.verdict.detail).toContain(`你选：${pickedDisplay}`);
    // 单选答错时，未选的正确答案仍为 right，不标 missed/漏选。
    const ansOpt = vm.options.find(o => o.canon === 'A');
    expect(ansOpt.cls).toContain('right');
    expect(ansOpt.cls).not.toContain('missed');
    expect(ansOpt.tag).toBe('');
  });

  it('多选题漏选/误选/全错/未选看答案与背题模式样式口径', () => {
    const multi = defaultQuestions()[1]; // answerLetters: 'AB'
    const byCanon = (vm, c) => vm.options.find(o => o.canon === c);

    // 部分选对 + 漏选 + 误选：A=right, B=missed(漏选), C=wrong, D=默认
    const partial = questionView(multi, 'quiz', ctx({
      locked: true,
      verdict: { id: 2, ok: false, picked: 'AC', ans: 'AB' },
      st: Object.assign(st(), { picks: { 2: ['A', 'C'] }, revealed: { 2: 1 } }),
    }));
    expect(byCanon(partial, 'A').cls).toBe('opt locked sel right');
    expect(byCanon(partial, 'A').tag).toBe('');
    expect(byCanon(partial, 'B').cls).toBe('opt locked missed');
    expect(byCanon(partial, 'B').tag).toBe('漏选');
    expect(byCanon(partial, 'C').cls).toBe('opt locked sel wrong');
    expect(byCanon(partial, 'C').tag).toBe('');
    expect(byCanon(partial, 'D').cls).toBe('opt locked');
    expect(byCanon(partial, 'D').tag).toBe('');

    // 全错（只选了 C）：A、B 同样标为 missed(漏选)，C 为 wrong
    const allWrong = questionView(multi, 'quiz', ctx({
      locked: true,
      verdict: { id: 2, ok: false, picked: 'C', ans: 'AB' },
      st: Object.assign(st(), { picks: { 2: ['C'] }, revealed: { 2: 1 } }),
    }));
    expect(byCanon(allWrong, 'A').cls).toBe('opt locked missed');
    expect(byCanon(allWrong, 'A').tag).toBe('漏选');
    expect(byCanon(allWrong, 'B').cls).toBe('opt locked missed');
    expect(byCanon(allWrong, 'B').tag).toBe('漏选');
    expect(byCanon(allWrong, 'C').cls).toBe('opt locked sel wrong');

    // 未作答直接点「显示答案」：正常标 right，不标 missed
    const noPickReveal = questionView(multi, 'quiz', ctx({
      st: Object.assign(st(), { revealed: { 2: 1 } }),
    }));
    expect(byCanon(noPickReveal, 'A').cls).toBe('opt right');
    expect(byCanon(noPickReveal, 'A').tag).toBe('');
    expect(byCanon(noPickReveal, 'B').cls).toBe('opt right');
    expect(byCanon(noPickReveal, 'B').tag).toBe('');

    // 背题模式：即使有旧 picks 也正常标 right，不标 missed
    const memView = questionView(multi, 'mem', ctx({
      st: Object.assign(st(), { picks: { 2: ['A'] } }),
    }));
    expect(byCanon(memView, 'A').cls).toBe('opt readonly right');
    expect(byCanon(memView, 'B').cls).toBe('opt readonly right');
    expect(byCanon(memView, 'B').tag).toBe('');

    // 临时隐藏答案：不显示 right / missed / wrong
    const hidden = questionView(multi, 'quiz', ctx({
      answerHiddenId: 2,
      st: Object.assign(st(), { picks: { 2: ['A', 'C'] }, revealed: { 2: 1 } }),
    }));
    expect(byCanon(hidden, 'A').cls).toBe('opt sel');
    expect(byCanon(hidden, 'B').cls).toBe('opt');
    expect(byCanon(hidden, 'B').tag).toBe('');
    expect(byCanon(hidden, 'C').cls).toBe('opt sel');
  });

  it('简答题渲染草稿快照并回填内容', () => {
    const short = defaultQuestions()[4];
    const vm = questionView(short, 'quiz', ctx({ draft: '我的要点', st: Object.assign(st(), { notes: { 5: '我的要点' } }) }));
    expect(vm.options).toEqual([]);
    expect(vm.note).toMatchObject({
      id: 5,
      draft: '我的要点',
      readonly: false,
      placeholder: '自己写下答案 / 程序运行结果，写完按 显示答案 对照',
    });
  });

  it('填空题判定后输入框只读且隐藏检查答案按钮', () => {
    const blank = defaultQuestions()[3];
    const vm = questionView(blank, 'quiz', ctx({ locked: true, st: Object.assign(st(), { revealed: { 4: 1 } }) }));
    expect(vm.note.readonly).toBe(true);
    expect(vm.note.placeholder).toBe('本题已判定，翻题后可重做');
    expect(vm.mainButtons.some(b => b.action === 'check-blank')).toBe(false);
  });

  it('答案可见时给出参考匹配提示', () => {
    const blank = defaultQuestions()[3];
    const state = Object.assign(st(), { revealed: { 4: 1 }, notes: { 4: 'communicative' } });
    const vm = questionView(blank, 'quiz', ctx({ st: state, draft: 'communicative', answerMode: 'lenient' }));
    expect(vm.matchHint).toEqual({
      cls: 'hint match-hint',
      text: '✔ 与参考答案匹配（宽松模式，仅供参考）',
    });
  });

  it('shortAnswerCheckMode=off 隐藏匹配提示、逐词对照与重新检测按钮，填空主按钮回退显示答案；loose/strict 正常生效', () => {
    const blank = defaultQuestions()[3];
    const shortQ = { id: 5, type: 'short', stem: '简答题', options: [], answer: 'The quick brown fox.', explain: '解析' };
    const offStateShort = Object.assign(st(), { revealed: { 5: 1 }, notes: { 5: 'The brown fox.' } });
    const vmOffShort = questionView(shortQ, 'quiz', ctx({ st: offStateShort, draft: 'The brown fox.', shortAnswerCheckMode: 'off' }));
    expect(vmOffShort.matchHint).toBeNull();
    expect(vmOffShort.answerDiff).toBeNull();
    expect(vmOffShort.canRecheck).toBe(false);
    expect(vmOffShort.ans.visible).toBe(true);

    const vmOffBlankHidden = questionView(blank, 'quiz', ctx({ st: st(), shortAnswerCheckMode: 'off' }));
    expect(vmOffBlankHidden.mainButtons.some(b => b.action === 'reveal')).toBe(true);
    expect(vmOffBlankHidden.mainButtons.some(b => b.action === 'check-blank')).toBe(false);

    const vmLoose = questionView(shortQ, 'quiz', ctx({ st: offStateShort, draft: 'the quick brown fox', shortAnswerCheckMode: 'loose' }));
    expect(vmLoose.matchHint.text).toContain('宽松模式');
    expect(vmLoose.answerDiff.modeName).toBe('宽松模式');
    expect(vmLoose.canRecheck).toBe(true);

    const vmStrict = questionView(shortQ, 'quiz', ctx({ st: offStateShort, draft: 'the quick brown fox', shortAnswerCheckMode: 'strict' }));
    expect(vmStrict.matchHint.text).toContain('严格模式');
    expect(vmStrict.answerDiff.modeName).toBe('严格模式');
    expect(vmStrict.canRecheck).toBe(true);
  });

  it('临时隐藏答案时不显示答案块与判定', () => {
    const vm = questionView(q, 'quiz', ctx({ st: Object.assign(st(), { revealed: { 1: 1 } }), answerHiddenId: 1 }));
    expect(vm.ans.visible).toBe(false);
    expect(vm.verdict).toBeNull();
  });

  it('判断题答案显示为 正确 √ / 错误 ×（纯文本与 inline 同口径）', () => {
    const jA = Object.assign({}, defaultQuestions()[2], { answerLetters: 'A' });
    const jB = Object.assign({}, defaultQuestions()[2], { answerLetters: 'B' });
    expect(ansText(jA, 'test')).toBe('正确 √');
    expect(ansText(jB, 'test')).toBe('错误 ×');
    expect(ansInline(jA, 'test')).toEqual([{ type: 'text', text: '正确 √' }]);
    expect(ansInline(jB, 'test')).toEqual([{ type: 'text', text: '错误 ×' }]);
  });

  it('题卡标签去重：知识点名被章节名包含时不重复输出', () => {
    const tagged = Object.assign({}, q, { chapter: 'c01', points: ['p01'] });
    expect(questionTags(tagged, eff)).toEqual([{ kind: 'chapter', key: 'c01', name: '第一章 总论' }]);
    const diff = Object.assign({}, q, { chapter: 'c01', points: ['p02'] });
    expect(questionTags(diff, eff)).toEqual([
      { kind: 'chapter', key: 'c01', name: '第一章 总论' },
      { kind: 'point', key: 'p02', name: '分论' },
    ]);
  });

  it('模考题卡与结果卡返回结构化模型', () => {
    const examVm = examQuestionView(q, ctx({ pos: 2, total: 5, st: Object.assign(st(), { exam: { picks: { 1: ['A'] } } }) }));
    expect(examVm.kind).toBe('exam');
    expect(examVm.pos).toBe(2);
    expect(examVm.total).toBe(5);
    expect(examVm.options.some(o => o.cls === 'opt sel')).toBe(true);
    const row = Object.assign(examRowView(q, ['A'], 'test'), { no: 1 });
    const res = examResultView({ collName: '全部题目', count: 1, full: 1, score: 1, minutes: 3 }, [row]);
    expect(res.kind).toBe('examResult');
    expect(res.headText).toBe('全部题目 · 模考得分（客观题 1 题，满分 1）：1');
    expect(res.minutes).toBe(3);
    expect(res.rows[0].ok).toBe(true);
    expect(Array.isArray(res.rows[0].stemBlocks)).toBe(true);
    expect(Array.isArray(res.rows[0].optsBlocks)).toBe(true);
  });
});

describe('富文本 AST 解析', () => {
  it('parseInline 拆分内联代码与纯文本', () => {
    expect(parseInline('执行 `print(1)` 即可')).toEqual([
      { type: 'text', text: '执行 ' },
      { type: 'code', text: 'print(1)' },
      { type: 'text', text: ' 即可' },
    ]);
  });

  it('tokenizeCode 识别 Python 注释、字符串、数字与关键字', () => {
    const toks = tokenizeCode('# 注释\nx = "hi" + 1\nif x: print(x)');
    expect(toks.some(t => t.kind === 'com' && t.text === '# 注释')).toBe(true);
    expect(toks.some(t => t.kind === 'str' && t.text === '"hi"')).toBe(true);
    expect(toks.some(t => t.kind === 'num' && t.text === '1')).toBe(true);
    expect(toks.some(t => t.kind === 'kw' && t.text === 'if')).toBe(true);
  });

  it('parseRich 区分 Python 与非 Python 代码块并归一换行', () => {
    const blocks = parseRich('说明 `a`\r\n```python\r\nx = 1\r\n```\n```sql\nSELECT 1\n```');
    expect(blocks[0]).toEqual({
      type: 'text',
      nodes: [{ type: 'text', text: '说明 ' }, { type: 'code', text: 'a' }, { type: 'text', text: '\r\n' }],
    });
    expect(blocks[1].type).toBe('code');
    expect(blocks[1].lang).toBe('python');
    expect(Array.isArray(blocks[1].tokens)).toBe(true);
    expect(blocks[1].raw).toBe('x = 1');
    expect(blocks[3]).toEqual({
      type: 'code',
      lang: 'sql',
      tokens: null,
      raw: 'SELECT 1',
    });
  });
});
