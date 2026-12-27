// 弹窗与流程回归：模式切换确认、题号跳转、全真模考、记录备份、重新刷题、界面显示配置。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupApp } from './helpers/harness.js';
import { makeQuestion } from './helpers/fakeApi.js';
import { whenIdle } from './helpers/quizTestProbes.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useExamStore } from '../stores/exam.js';
import { useProgressStore } from '../stores/progress.js';
import { useUiStore } from '../stores/ui.js';
import { useJumpStore } from '../stores/jump.js';
import { useBackupStore } from '../stores/backup.js';
import { ANCHOR_LEAD } from '../utils/constants.js';

let env = null;
let quiz = null;
let ui = null;

async function boot(opts) {
  env = setupApp(opts);
  quiz = useQuizStore();
  ui = useUiStore();
  await quiz.bootstrap();
  await whenIdle();
  quiz.applyModeSwitch('quiz');
  await whenIdle();
}

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { if (env) env.restore(); resetQuizModuleForTest(); vi.useRealTimers(); });

describe('模式切换确认框', () => {
  beforeEach(async () => { await boot(); });

  it('无进度时直接切换，不弹确认', () => {
    expect(quiz.requestModeSwitch('mem')).toBe(true);
    expect(ui.modal).toBe('');
    expect(quiz.st.mode).toBe('mem');
  });

  it('有进度时弹确认，取消不改模式', () => {
    const q = quiz.currentQuestion;
    quiz.st.picks[q.id] = ['A'];
    quiz.st.idx = 3;
    expect(quiz.requestModeSwitch('mem')).toBe(false);
    expect(ui.modal).toBe('mode');
    expect(quiz.modeSwitchText).toContain('从「刷题模式」切到「背题模式」');
    expect(quiz.st.mode).toBe('quiz');
    quiz.modeModalAction('cancel');
    expect(ui.modal).toBe('');
    expect(quiz.st.mode).toBe('quiz');
  });

  it('确定切换后清空本轮进度，勾「以后不再提示」后不再弹', () => {
    const q = quiz.currentQuestion;
    quiz.st.picks[q.id] = ['A'];
    quiz.st.idx = 2;
    quiz.requestModeSwitch('mem');
    quiz.modeTipNo = true;
    quiz.modeModalAction('confirm');
    expect(quiz.st.mode).toBe('mem');
    expect(quiz.st.picks).toEqual({});
    expect(quiz.st.idx).toBe(0);
    expect(quiz.st.modeTipDismissed).toBe(true);
    quiz.applyModeSwitch('quiz');
    const q2 = quiz.currentQuestion;
    quiz.st.picks[q2.id] = ['A'];
    quiz.st.idx = 4;
    expect(quiz.requestModeSwitch('mem')).toBe(true);
    expect(ui.modal).toBe('');
  });
});

describe('题号跳转', () => {
  beforeEach(async () => { await boot(); });

  it('打开弹窗拉全量索引并渲染网格', async () => {
    expect(quiz.openJumpModal()).toBe(true);
    await whenIdle();
    expect(env.api.calls.some(c => c.path.endsWith('/question-index'))).toBe(true);
    const view = useJumpStore().jumpView;
    expect(view.items.length).toBe(70);
    expect(view.items[0]).toMatchObject({ idx: 0, pos: 1, current: true });
    expect(view.note).toContain('当前筛选共 70 题');
    expect(quiz.jump.items.length).toBe(70);
  });

  it('题号网格按每屏 100 个分页并带本屏说明与筛选摘要', async () => {
    env.restore();
    env = setupApp({ questions: Array.from({ length: 120 }, (_, i) => makeQuestion(i + 1)) });
    quiz = useQuizStore();
    ui = useUiStore();
    await quiz.bootstrap();
    await whenIdle();
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    const progress = useProgressStore();
    progress.recordAttempt(quiz.poolList[1], true, 'A');
    progress.recordAttempt(quiz.poolList[2], false, 'B');
    quiz.openJumpModal();
    await whenIdle();
    const jump = useJumpStore();
    let view = jump.jumpView;
    expect(view.items.length).toBe(100);
    expect(view.items[0]).toMatchObject({ idx: 0, pos: 1, state: 'todo', current: true });
    expect(view.items[1].state).toBe('right');
    expect(view.items[2].state).toBe('wrong');
    expect(view.items.some(it => it.idx === 100)).toBe(false);
    expect(view.pagerVisible).toBe(true);
    expect(view.pages).toBe(2);
    expect(view.legend).toEqual([
      { key: 'todo', label: '未做', count: 98 },
      { key: 'right', label: '正确', count: 1 },
      { key: 'wrong', label: '错误', count: 1 },
      { key: 'current', label: '当前题', count: null },
    ]);
    expect(view.note).toContain('本屏显示题号 1–100');
    // 第二屏从 101 号开始，并把当前关键词/章节筛选写进说明行。
    jump.jump.page = 1;
    quiz.filters.kw = '代码';
    quiz.st.chapter = 'c01';
    view = jump.jumpView;
    expect(view.items.length).toBe(20);
    expect(view.items[0]).toMatchObject({ idx: 100, pos: 101 });
    expect(view.note).toContain('本屏显示题号 101–120');
    expect(view.note).toContain('关键词「代码」');
    expect(view.note).toContain('章节：c01');
  });

  it('索引未就绪与失败时说明行给降级文案', () => {
    const jump = useJumpStore();
    jump.jump = { key: '', items: [], total: 0, error: '', loading: true, types: [], page: 0 };
    expect(jump.jumpView.note).toContain('正在按当前筛选加载全量题号索引');
    jump.jump = { key: '', items: [], total: 0, error: '网络不可用', loading: false, types: [], page: 0 };
    expect(jump.jumpView.note).toContain('题号索引加载失败');
  });

  it('跳未载入的题号触发锚定加载并保持真实题号', async () => {
    quiz.openJumpModal();
    await whenIdle();
    const ok = await quiz.jumpTo(45);
    expect(ok).toBe(true);
    expect(ui.modal).toBe('');
    const calls = env.api.methodOf('/questions');
    const last = calls[calls.length - 1];
    // 锚定页 offset = 目标全局下标 - ANCHOR_LEAD（并夹到 total - PAGE_SIZE 内）
    expect(Number(last.query.offset)).toBe(45 - ANCHOR_LEAD);
    expect(quiz.currentQuestion.id).toBe(46);
    expect(quiz.posNum).toBe(46);
    expect(quiz.boxView.pos).toBe(46);
    expect(quiz.boxView.total).toBe(70);
  });

  it('题型胶囊过滤网格但不改集合筛选', async () => {
    quiz.openJumpModal();
    await whenIdle();
    quiz.jumpGridAction('type:blank');
    expect(quiz.jump.types).toEqual(['blank']);
    expect(useJumpStore().jumpView.items.some(it => it.idx === 0)).toBe(false);
    expect(quiz.st.types).toEqual([]);
    quiz.jumpGridAction('type:blank');
    expect(quiz.jump.types).toEqual([]);
  });

  it('定位输入超出列表时轻提示', async () => {
    quiz.openJumpModal();
    await whenIdle();
    expect(quiz.jumpGotoNumber(999)).toBe(false);
    expect(ui.toastVisible).toBe(true);
    expect(ui.toast.text).toContain('超出当前列表');
  });
});

describe('全真模考', () => {
  beforeEach(async () => { await boot({ subject: { exam: { single: 3, multi: 1, judge: 1 } } }); });

  it('按科目配比组卷并渲染模考卡', async () => {
    quiz.requestModeSwitch('exam');
    await whenIdle();
    const call = env.api.calls.filter(c => c.path.endsWith('/exam')).slice(-1)[0];
    expect(call.body.ratio).toEqual({ single: 3, multi: 1, judge: 1 });
    expect(quiz.st.exam.ids.length).toBe(3);
    expect(quiz.examTopVisible).toBe(true);
    expect(quiz.statText).toContain('全真模考');
    expect(quiz.boxView.kind).toBe('exam');
    expect(quiz.boxView.options.length).toBeGreaterThan(0);
    expect(Number(quiz.progWidth.replace('%', ''))).toBeCloseTo(100 / 3, 6);
  });

  it('单选选完自动下一题，交卷二次确认后才判分', () => {
    quiz.requestModeSwitch('exam');
    return whenIdle().then(() => {
      const list = quiz.examList;
      const q0 = list[0];
      const disp = quiz.displayOptionsOf(q0);
      quiz.examPick(q0, disp.find(o => o.canon === q0.options[0].key).key);
      expect(quiz.st.exam.no).toBe(1);
      window.__setConfirm(false);
      expect(quiz.requestExamSubmit()).toBe(false);
      expect(quiz.st.exam.submit).toBe(false);
      window.__setConfirm(true);
      expect(quiz.examUnansweredCount()).toBe(2);
      expect(quiz.requestExamSubmit()).toBe(true);
      expect(quiz.st.exam.submit).toBe(true);
      expect(quiz.st.exam.counted).toBe(true);
      expect(quiz.statText).toContain('得分');
      expect(quiz.boxView.kind).toBe('examResult');
      expect(quiz.boxView.headText).toContain('模考得分');
      expect(quiz.boxView.rows.length).toBe(3);
      expect(quiz.examTopVisible).toBe(false);
      expect(quiz.progWidth).toBe('100%');
    });
  });

  it('交卷后「去看错题集合」先过模式确认，确认后切集合', () => {
    quiz.requestModeSwitch('exam');
    return whenIdle().then(() => {
      quiz.st.exam.submit = true;
      quiz.afterExamWrong();
      expect(ui.modal).toBe('mode');
      quiz.modeModalAction('confirm');
      expect(quiz.st.mode).toBe('quiz');
      expect(quiz.st.collection).toBe('wrong');
    });
  });

  it('刷新后按存档题号补拉试卷题目', async () => {
    quiz.requestModeSwitch('exam');
    await whenIdle();
    const ids = quiz.st.exam.ids.slice();
    // examQuestions 已迁到 exam store：清空它模拟「存档题号需补拉」，再触发重绘。
    useExamStore().examQuestions = {};
    quiz.syncView();
    await whenIdle();
    expect(env.api.calls.filter(c => c.path.endsWith('/questions')).slice(-1)[0].query.order).toBe('ids');
    expect(quiz.examList.map(q => q.id)).toEqual(ids);
    expect(quiz.boxView.kind).toBe('exam');
    expect(quiz.boxView.options.length).toBeGreaterThan(0);
  });

  it('模考题号弹窗只区分已做 / 未做', async () => {
    quiz.requestModeSwitch('exam');
    await whenIdle();
    quiz.openJumpModal();
    const jump = useJumpStore();
    let view = jump.jumpView;
    expect(view.modeIsExam).toBe(true);
    expect(view.items.length).toBe(3);
    expect(view.items[0]).toMatchObject({ idx: 0, pos: 1, state: 'todo', current: true });
    expect(view.pillsVisible).toBe(false);
    expect(view.pagerVisible).toBe(false);
    expect(view.legend.map(l => l.label)).toEqual(['未做', '已做', '当前题']);
    expect(view.note).toContain('本场模考共 3 题');
    // 选中该题后，网格对应题号立即变为「已做」。
    quiz.st.exam.picks[view.items[0].id] = ['A'];
    view = jump.jumpView;
    expect(view.items[0].state).toBe('done');
  });

  it('模考第一题上一题与最后一题下一题给边界提示且不越界', async () => {
    quiz.requestModeSwitch('exam');
    await whenIdle();
    const lastNo = quiz.examList.length - 1;
    expect(quiz.st.exam.no).toBe(0);
    quiz.examMove(-1);
    expect(quiz.st.exam.no).toBe(0);
    expect(ui.toastVisible).toBe(true);
    expect(ui.toast.text).toBe('已经是第一题');
    quiz.st.exam.no = lastNo;
    quiz.examMove(1);
    expect(quiz.st.exam.no).toBe(lastNo);
    expect(ui.toast.text).toBe('已经是最后一题');
  });
});

describe('记录备份与重新刷题', () => {
  beforeEach(async () => { await boot(); });

  it('导出文本带科目 key，跨科备份拒绝导入', () => {
    const progress = useProgressStore();
    progress.recordAttempt(quiz.currentQuestion, true, 'A');
    const text = quiz.buildRecordText();
    expect(text).toContain('"subjectKey": "test"');
    expect(quiz.parseRecordText(text).error).toBeFalsy();
    expect(quiz.parseRecordText('{"app":"xxtquiz-record","subjectKey":"other","state":{"idx":1}}').error).toContain('属于');
    expect(quiz.parseRecordText('不是 JSON').error).toContain('不是有效的 JSON');
    expect(quiz.parseRecordText('{"foo":1}').error).toContain('没有刷题学习记录字段');
  });

  it('导入覆盖当前记录并按 lastId 恢复位置', () => {
    quiz.openRecordModal();
    expect(ui.modal).toBe('record');
    expect(useBackupStore().recordText).toContain('"app": "xxtquiz-record"');
    useBackupStore().recordAction('import', JSON.stringify({ app: 'xxtquiz-record', subjectKey: 'test', state: { idx: 5, kw: '题目', notes: { 1: '草稿' } } }));
    expect(quiz.st.idx).toBe(5);
    expect(quiz.st.notes[1]).toBe('草稿');
    expect(quiz.filters.kw).toBe('题目');
    expect(ui.modal).toBe('');
  });

  it('本地快照列在备份弹窗里', () => {
    quiz.save();
    quiz.openRecordModal();
    expect(useBackupStore().recordSnaps.length).toBeGreaterThan(0);
    const slot = useBackupStore().recordSnaps[0].slot;
    expect(useBackupStore().restoreSnapshot(slot)).toBe(true);
  });

  it('温和重置保留统计，彻底重置清空', () => {
    const progress = useProgressStore();
    progress.recordAttempt(quiz.currentQuestion, false, 'B');
    progress.saveNoteDraft(quiz.currentQuestion.id, '草稿');
    window.__setConfirm(true);
    quiz.resetProgress(false);
    expect(Object.keys(quiz.st.attempts).length).toBe(1);
    expect(Object.keys(quiz.st.wrong).length).toBe(1);
    expect(quiz.st.notes).toEqual({});
    quiz.resetProgress(true);
    expect(quiz.st.attempts).toEqual({});
    expect(quiz.st.wrong).toEqual({});
  });

  it('重置弹窗默认先下载备份', () => {
    const progress = useProgressStore();
    progress.recordAttempt(quiz.currentQuestion, false, 'B');
    expect(quiz.resetAction('open')).toBe(true);
    expect(quiz.resetBackup).toBe(true);
    expect(quiz.resetHard).toBe(false);
    const spy = vi.spyOn(globalThis.URL, 'createObjectURL');
    quiz.resetAction('confirm');
    expect(spy).toHaveBeenCalled();
    expect(ui.modal).toBe('');
    expect(Object.keys(quiz.st.attempts).length).toBe(1);
    spy.mockRestore();
  });
});

describe('随机顺序题号', () => {
  beforeEach(async () => {
    await boot();
    quiz.shuffle();
    await whenIdle();
  });

  it('题号按当前随机列表 retRanList 的下标（1 起），进度条同步推进', () => {
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.order).toBe('rand');
    expect(env.api.methodOf('/question-index').length).toBe(0);
    // 取一个「出场位置 ≠ 题库序号」的位置，确认题号跟随当前随机列表下标而非题目 id。
    const d = quiz.bank.items.findIndex((q, i) => i < 29 && q.id !== i + 1);
    expect(d).toBeGreaterThanOrEqual(0);
    quiz.st.idx = d;
    quiz.syncView();
    const q = quiz.currentQuestion;
    expect(q.id).toBe(quiz.bank.items[d].id);
    expect(quiz.orderPos).toBe(d + 1);
    expect(quiz.posNum).toBe(d + 1);
    expect(quiz.boxView.pos).toBe(d + 1);
    expect(quiz.boxView.total).toBe(70);
    expect(Number(quiz.progWidth.replace('%', ''))).toBeCloseTo(100 * (d + 1) / 70, 6);
    // 下一题：题号按当前随机列表下标 +1。
    quiz.next();
    expect(quiz.currentQuestion.id).toBe(quiz.bank.items[d + 1].id);
    expect(quiz.orderPos).toBe(d + 2);
    expect(quiz.posNum).toBe(d + 2);
    expect(quiz.boxView.pos).toBe(d + 2);
    expect(quiz.boxView.total).toBe(70);
    expect(Number(quiz.progWidth.replace('%', ''))).toBeCloseTo(100 * (d + 2) / 70, 6);
  });

  it('重排后回到新随机列表的第 1 题，题号重新从 1 开始', async () => {
    const seedBefore = quiz.bank.queryParams.seed;
    quiz.shuffle();
    await whenIdle();
    expect(quiz.bank.queryParams.seed).not.toBe(seedBefore);
    expect(quiz.st.idx).toBe(0);
    expect(quiz.currentQuestion.id).toBe(quiz.bank.items[0].id);
    expect(quiz.posNum).toBe(1);
    expect(quiz.boxView.pos).toBe(1);
    expect(quiz.boxView.total).toBe(70);
    expect(env.api.methodOf('/question-index').length).toBe(0);
  });

  it('刷新后随机模式不按 lastId 恢复，直接访问新 retRanList 第一题', async () => {
    quiz.st.idx = 12;
    quiz.syncView();
    const oldId = quiz.currentQuestion.id;
    expect(quiz.st.idx).toBe(12);
    expect(quiz.st.lastId).toBe(oldId);
    quiz.save();
    const saved = localStorage.getItem('xxtquiz::test');
    const oldSeed = quiz.bank.queryParams.seed;
    expect(saved).toBeTruthy();

    // 模拟整页刷新：重新装配前端模块（sessionSalt 改变 → 新随机 seed），保留 localStorage 存档。
    env.restore();
    env = setupApp();
    localStorage.setItem('xxtquiz::test', saved);
    quiz = useQuizStore();
    ui = useUiStore();
    await quiz.bootstrap();
    await whenIdle();

    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.order).toBe('rand');
    expect(call.query.offset).toBe('0');
    expect(quiz.bank.queryParams.seed).not.toBe(oldSeed);
    expect(quiz.st.idx).toBe(0);
    expect(quiz.currentQuestion.id).toBe(quiz.bank.items[0].id);
    expect(quiz.posNum).toBe(1);
    expect(quiz.boxView.pos).toBe(1);
    expect(quiz.boxView.total).toBe(70);
    expect(env.api.methodOf('/question-index').length).toBe(0);
  });

  it('题号弹窗按当前随机列表 1..N 排列，点击按 retRanList 下标锚定跳转', async () => {
    quiz.openJumpModal();
    await whenIdle();
    const idxCalls = env.api.methodOf('/question-index');
    expect(idxCalls.length).toBe(1);
    expect(idxCalls[0].query.order).toBe('rand');
    expect(idxCalls[0].query.seed).toBe(quiz.bank.queryParams.seed);
    const view = useJumpStore().jumpView;
    const items = view.items;
    expect(items.length).toBe(70);
    expect(items.map(it => it.id)).toEqual(quiz.jump.items.map(it => it.id));
    expect(items[0]).toMatchObject({ idx: 0, pos: 1 });
    expect(items[29]).toMatchObject({ idx: 29, pos: 30 });
    // 点击随机列表最后一题（下标 69），应按出场下标 69 锚定拉窗（offset 40）。
    const targetId = quiz.jump.items[69].id;
    const before = env.api.methodOf('/questions').length;
    await useJumpStore().jumpTo(69);
    await whenIdle();
    expect(ui.modal).toBe('');
    expect(env.api.methodOf('/questions').length).toBeGreaterThan(before);
    const last = env.api.methodOf('/questions').slice(-1)[0];
    expect(last.query.order).toBe('rand');
    expect(Number(last.query.offset)).toBe(40);
    expect(quiz.st.idx).toBe(29);
    expect(quiz.currentQuestion.id).toBe(targetId);
    expect(quiz.posNum).toBe(70);
    expect(quiz.boxView.pos).toBe(70);
    expect(quiz.boxView.total).toBe(70);
  });

  it('定位题号按当前随机列表下标找屏（超过一屏）且越界提示', async () => {
    env.restore();
    env = setupApp({ questions: Array.from({ length: 120 }, (_, i) => makeQuestion(i + 1)) });
    quiz = useQuizStore();
    ui = useUiStore();
    await quiz.bootstrap();
    await whenIdle();
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    quiz.shuffle();
    await whenIdle();
    quiz.openJumpModal();
    await whenIdle();
    expect(quiz.jumpGotoNumber(105)).toBe(true);
    expect(quiz.jump.page).toBe(1);
    const view = useJumpStore().jumpView;
    const entries = quiz.jump.items;
    expect(view.items.length).toBe(20);
    expect(view.items[0]).toMatchObject({ idx: 100, pos: 101, id: entries[100].id });
    expect(view.items[19]).toMatchObject({ idx: 119, pos: 120, id: entries[119].id });
    expect(view.items.some(it => it.idx === 0)).toBe(false);
    expect(quiz.jumpGotoNumber(999)).toBe(false);
    expect(ui.toastVisible).toBe(true);
    expect(ui.toast.text).toContain('超出当前列表');
  });

  it('错题集合固定 order=ids，题号仍按当前列表位置', async () => {
    const progress = useProgressStore();
    progress.recordAttempt(quiz.currentQuestion, false, 'B');
    quiz.setCollection('wrong');
    await whenIdle();
    expect(env.api.methodOf('/questions').slice(-1)[0].query.order).toBe('ids');
    expect(quiz.posNum).toBe(1);
    expect(quiz.boxView.pos).toBe(1);
    expect(quiz.boxView.total).toBe(1);
  });

  it('剩余题随机模式下的题号按剩余结果 retRanList 的下标计算', async () => {
    const progress = useProgressStore();
    progress.recordAttempt({ id: 5 }, true, 'A');
    quiz.setCollection('remain');
    await whenIdle();
    quiz.shuffle();
    await whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.order).toBe('rand');
    expect(call.query.exclude).toContain('test:5');
    const ids = quiz.bank.items.map(q => q.id);
    expect(ids.length).toBe(30);
    expect(ids).not.toContain(5);
    const d = ids.findIndex((id, i) => i < 29 && id !== i + 1);
    expect(d).toBeGreaterThanOrEqual(0);
    quiz.st.idx = d;
    quiz.syncView();
    const cur = quiz.currentQuestion;
    expect(cur.id).toBe(ids[d]);
    expect(quiz.posNum).toBe(d + 1);
    expect(quiz.boxView.pos).toBe(d + 1);
    expect(quiz.boxView.total).toBe(69);
    expect(Number(quiz.progWidth.replace('%', ''))).toBeCloseTo(100 * (d + 1) / 69, 6);
    expect(env.api.methodOf('/question-index').length).toBe(0);
  });
});

describe('界面显示配置', () => {
  beforeEach(async () => {
    await boot({
      uiConfig: { compact: true, modules: {}, compactModules: { shortcutHint: false, stat: false, search: false } },
    });
  });

  it('精简版按运行时预设隐藏模块并写 body 属性', () => {
    quiz.setUiCompact(true);
    expect(document.body.classList.contains('ui-compact')).toBe(true);
    expect(document.body.getAttribute('data-ui-hide')).toContain('shortcutHint');
    expect(document.body.getAttribute('data-ui-hide')).toContain('search');
    expect(quiz.st.ui.compact).toBe(true);
    quiz.setUiModule('shortcutHint', true);
    expect(document.body.getAttribute('data-ui-hide')).not.toContain('shortcutHint');
    quiz.setUiCompact(false);
    expect(document.body.classList.contains('ui-compact')).toBe(false);
    expect(document.body.getAttribute('data-ui-hide')).toBe('');
  });

  it('恢复默认后回到运行时预设', () => {
    quiz.setUiModule('record', false);
    expect(document.body.getAttribute('data-ui-hide')).toContain('record');
    quiz.resetUi();
    expect(quiz.st.ui).toBeFalsy();
    expect(document.body.getAttribute('data-ui-hide')).not.toContain('record');
  });

  it('窄屏不加 ui-compact', () => {
    window.__setMediaMatches('(max-width: 760px)', true);
    quiz.setUiCompact(true);
    expect(document.body.classList.contains('ui-compact')).toBe(false);
  });
});
