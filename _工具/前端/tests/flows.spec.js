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
import {
  displayOptions, hashSeed, optionOrder, seededRng,
} from '../utils/quiz.js';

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
    expect(quiz.resetScope).toBe('all');
    const spy = vi.spyOn(globalThis.URL, 'createObjectURL');
    quiz.resetAction('confirm');
    expect(spy).toHaveBeenCalled();
    expect(ui.modal).toBe('');
    expect(Object.keys(quiz.st.attempts).length).toBe(1);
    spy.mockRestore();
  });

  it('仅错题集温和重置只清错题状态，不清普通已刷题进度', async () => {
    const progress = useProgressStore();
    const normal = quiz.poolList[0];
    const wrong = quiz.poolList[1];
    progress.recordAttempt(normal, true, 'A');
    progress.recordAttempt(wrong, false, 'B');
    quiz.st.done[normal.id] = 1;
    quiz.st.revealed[normal.id] = 1;
    quiz.st.picks[normal.id] = ['A'];
    quiz.st.notes[normal.id] = '普通题草稿';
    quiz.st.done[wrong.id] = 0;
    quiz.st.revealed[wrong.id] = 1;
    quiz.st.picks[wrong.id] = ['B'];
    quiz.st.notes[wrong.id] = '错题草稿';
    const attemptsBefore = JSON.parse(JSON.stringify(quiz.st.attempts));
    quiz.setCollection('wrong');
    await whenIdle();
    expect(quiz.resetAction('open')).toBe(true);
    expect(quiz.resetScope).toBe('wrong');
    quiz.resetBackup = false;
    expect(quiz.resetAction('confirm')).toBe(true);
    await whenIdle();
    expect(ui.modal).toBe('');
    // 错题集内：本轮状态清空，错题记录与答题统计保留。
    expect(quiz.st.done[wrong.id]).toBeUndefined();
    expect(quiz.st.revealed[wrong.id]).toBeUndefined();
    expect(quiz.st.picks[wrong.id]).toBeUndefined();
    expect(quiz.st.notes[wrong.id]).toBeUndefined();
    expect(quiz.st.wrong[wrong.id]).toBeTruthy();
    expect(quiz.st.attempts).toEqual(attemptsBefore);
    // 普通已刷题进度不受影响。
    expect(quiz.st.done[normal.id]).toBe(1);
    expect(quiz.st.revealed[normal.id]).toBe(1);
    expect(quiz.st.picks[normal.id]).toEqual(['A']);
    expect(quiz.st.notes[normal.id]).toBe('普通题草稿');
    expect(quiz.st.right[normal.id]).toBe(1);
  });

  it('仅错题集温和重置会清掉错题的已掌握标记，错题重新回到「剩余错题」', async () => {
    const progress = useProgressStore();
    const wrong = quiz.poolList[0];
    const normal = quiz.poolList[1];
    progress.recordAttempt(wrong, false, 'B');
    progress.recordAttempt(normal, true, 'A');
    // 模拟错题被答对但按设置仍保留在错题集里，此时它暂时不属于「剩余错题」。
    quiz.st.right[wrong.id] = 1;
    quiz.st.done[wrong.id] = 1;
    quiz.st.revealed[wrong.id] = 1;
    quiz.st.picks[wrong.id] = ['A'];
    quiz.st.notes[wrong.id] = '错题草稿';
    const attemptsBefore = JSON.parse(JSON.stringify(quiz.st.attempts));
    quiz.setCollection('wrong');
    await whenIdle();
    expect(quiz.poolList.map(q => q.id)).toContain(wrong.id);
    expect(quiz.resetAction('open')).toBe(true);
    expect(quiz.resetScope).toBe('wrong');
    quiz.resetBackup = false;
    expect(quiz.resetAction('confirm')).toBe(true);
    await whenIdle();
    expect(quiz.st.right[wrong.id]).toBeUndefined();
    expect(quiz.st.wrong[wrong.id]).toBeTruthy();
    expect(quiz.st.attempts).toEqual(attemptsBefore);
    expect(quiz.st.done[wrong.id]).toBeUndefined();
    expect(quiz.st.revealed[wrong.id]).toBeUndefined();
    expect(quiz.st.picks[wrong.id]).toBeUndefined();
    expect(quiz.st.notes[wrong.id]).toBeUndefined();
    // 普通题进度与已掌握标记不受影响。
    expect(quiz.st.right[normal.id]).toBe(1);
    expect(quiz.st.attempts[normal.id]).toBeTruthy();
    quiz.setCollection('wrongRemain');
    await whenIdle();
    expect(quiz.poolList.map(q => q.id)).toContain(wrong.id);
  });

  it('完成卡「再刷一轮」在错题集先弹确认，确认后错题回到剩余错题并保留题型', async () => {
    const progress = useProgressStore();
    const q = quiz.poolList[0];
    progress.recordAttempt(q, false, 'B');
    quiz.st.right[q.id] = 1;
    quiz.st.done[q.id] = 0;
    quiz.st.revealed[q.id] = 1;
    quiz.st.picks[q.id] = ['B'];
    quiz.st.notes[q.id] = '错题草稿';
    quiz.st.types = ['single'];
    quiz.setCollection('wrongRemain');
    await whenIdle();
    expect(quiz.poolList).toEqual([]);
    expect(quiz.roundFinished).toBe(true);
    expect(quiz.boxView.kind).toBe('done');
    const attemptsBefore = JSON.parse(JSON.stringify(quiz.st.attempts));
    expect(quiz.openDoneAgainModal()).toBe(true);
    expect(ui.modal).toBe('reset');
    expect(quiz.resetScope).toBe('wrong');
    expect(quiz.resetFromDone).toBe(true);
    // 取消不产生任何重置。
    expect(quiz.resetAction('cancel')).toBe(false);
    expect(ui.modal).toBe('');
    expect(quiz.resetFromDone).toBe(false);
    expect(quiz.st.collection).toBe('wrongRemain');
    expect(quiz.st.types).toEqual(['single']);
    expect(quiz.st.right[q.id]).toBe(1);
    // 再次打开并确认：切回「剩余错题」，错题重新可刷，题型筛选保留。
    expect(quiz.openDoneAgainModal()).toBe(true);
    quiz.resetBackup = false;
    expect(quiz.resetAction('confirm')).toBe(true);
    await whenIdle();
    expect(ui.modal).toBe('');
    expect(quiz.resetFromDone).toBe(false);
    expect(quiz.st.collection).toBe('wrongRemain');
    expect(quiz.st.types).toEqual(['single']);
    expect(quiz.st.wrong[q.id]).toBeTruthy();
    expect(quiz.st.attempts).toEqual(attemptsBefore);
    expect(quiz.st.right[q.id]).toBeUndefined();
    expect(quiz.st.done[q.id]).toBeUndefined();
    expect(quiz.st.revealed[q.id]).toBeUndefined();
    expect(quiz.st.picks[q.id]).toBeUndefined();
    expect(quiz.st.notes[q.id]).toBeUndefined();
    expect(quiz.poolList.map(x => x.id)).toContain(q.id);
    expect(quiz.boxView.kind).toBe('question');
    expect(ui.toast.text).toContain('剩余错题');
    expect(ui.toast.text).toContain('题型');
  });

  it('完成卡「再刷一轮」在剩余题默认重置全部并切到「剩余题」，保留题型', async () => {
    const progress = useProgressStore();
    const multi = quiz.poolList.find(q => q.type === 'multi');
    progress.recordAttempt(multi, true, 'AB');
    quiz.st.types = ['multi'];
    quiz.setCollection('remain');
    await whenIdle();
    expect(quiz.roundFinished).toBe(true);
    expect(quiz.openDoneAgainModal()).toBe(true);
    expect(quiz.resetScope).toBe('all');
    expect(quiz.resetFromDone).toBe(true);
    quiz.resetBackup = false;
    expect(quiz.resetAction('confirm')).toBe(true);
    await whenIdle();
    expect(quiz.st.collection).toBe('remain');
    expect(quiz.st.types).toEqual(['multi']);
    expect(quiz.st.right[multi.id]).toBe(1);
    expect(quiz.st.attempts[multi.id]).toBeTruthy();
    expect(quiz.st.done[multi.id]).toBeUndefined();
    expect(quiz.st.revealed[multi.id]).toBeUndefined();
    expect(ui.toast.text).toContain('剩余题');
    expect(ui.toast.text).toContain('题型');
  });

  it('仅错题集彻底重置只清错题统计，普通题进度与统计保留', async () => {
    const progress = useProgressStore();
    const normal = quiz.poolList[0];
    const wrong = quiz.poolList[1];
    progress.recordAttempt(normal, true, 'A');
    progress.recordAttempt(wrong, false, 'B');
    const normalAttempts = JSON.parse(JSON.stringify(quiz.st.attempts[normal.id]));
    window.__setConfirm(true);
    expect(quiz.resetProgress(true, 'wrong')).toBe(true);
    await whenIdle();
    expect(quiz.st.wrong[wrong.id]).toBeUndefined();
    expect(quiz.st.attempts[wrong.id]).toBeUndefined();
    expect(quiz.st.right[wrong.id]).toBeUndefined();
    expect(quiz.st.wrong[normal.id]).toBeUndefined();
    expect(quiz.st.right[normal.id]).toBe(1);
    expect(quiz.st.attempts[normal.id]).toEqual(normalAttempts);
    expect(Object.keys(quiz.st.wrong)).toEqual([]);
  });

  it('重新刷题刷新选项乱序缓存，打破同会话固定顺序', async () => {
    const q = quiz.poolList[0];
    const before = optionOrder(q, quiz.activeKey);
    expect(optionOrder(q, quiz.activeKey)).toBe(before);
    quiz.resetProgress(false);
    await whenIdle();
    const after = optionOrder(q, quiz.activeKey);
    expect(after).not.toBe(before);
    expect(optionOrder(q, quiz.activeKey)).toBe(after);
  });
});

describe('剩余题最后一题进入结束页', () => {
  const smallQuestions = () => [1, 2, 3].map(id => makeQuestion(id));
  async function bootSmall() {
    await boot({ questions: smallQuestions(), subject: { questionCount: 3 } });
  }

  it('remain 最后一题点下一题进入结束页，往前回看与筛选/集合/跳转/重置复位正常', async () => {
    await bootSmall();
    quiz.setCollection('remain');
    await whenIdle();
    expect(quiz.poolList.length).toBe(3);
    quiz.st.idx = 2;
    quiz.syncView();
    quiz.next();
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.roundFinished).toBe(true);
    expect(quiz.boxView.kind).toBe('done');
    expect(quiz.boxView.title).toContain('本轮已刷完');
    // 结束页再点下一题只给轻提示，不离开结束页。
    quiz.next();
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.boxView.kind).toBe('done');
    expect(ui.toast.text).toContain('剩余题已刷完');
    // 上一题退出结束页回到最后一题。
    quiz.prev();
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.currentQuestion.id).toBe(3);
    // 切换集合复位结束页。
    quiz.st.idx = 2; quiz.syncView(); quiz.next();
    expect(quiz.boxView.kind).toBe('done');
    quiz.setCollection('all');
    await whenIdle();
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.boxView.kind).toBe('question');
    // 修改筛选复位结束页。
    quiz.setCollection('remain');
    await whenIdle();
    quiz.st.idx = quiz.poolList.length - 1;
    quiz.syncView();
    quiz.next();
    expect(quiz.boxView.kind).toBe('done');
    quiz.setTypeChecked('single', true);
    await whenIdle();
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.boxView.kind).toBe('question');
    // 跳转题号复位结束页。
    quiz.st.idx = quiz.poolList.length - 1;
    quiz.syncView();
    quiz.next();
    expect(quiz.boxView.kind).toBe('done');
    expect(quiz.jumpToLocalId(1)).toBe(true);
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.currentQuestion.id).toBe(1);
    // 重置复位结束页。
    quiz.st.idx = quiz.poolList.length - 1;
    quiz.syncView();
    quiz.next();
    expect(quiz.boxView.kind).toBe('done');
    quiz.resetProgress(false);
    await whenIdle();
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.boxView.kind).toBe('question');
  });

  it('wrongRemain 最后一题点下一题进入结束页并清零下标；仍有未掌握错题时「再刷一轮」直接续刷不弹重置', async () => {
    await bootSmall();
    const progress = useProgressStore();
    progress.recordAttempt(quiz.poolList[0], false, 'B');
    progress.recordAttempt(quiz.poolList[1], false, 'B');
    quiz.setTypeChecked('single', true);
    quiz.setCollection('wrongRemain');
    await whenIdle();
    expect(quiz.poolList.length).toBe(2);
    quiz.st.idx = 1;
    quiz.syncView();
    quiz.next();
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.st.idx).toBe(0);
    expect(quiz.st.lastId).toBe(0);
    expect(quiz.boxView.kind).toBe('done');
    expect(quiz.boxView.title).toContain('本轮已刷完');
    expect(quiz.poolList.length).toBe(2);
    expect(quiz.openDoneAgainModal()).toBe(true);
    await whenIdle();
    expect(ui.modal).toBe('');
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.st.collection).toBe('wrongRemain');
    expect(quiz.st.types).toEqual(['single']);
    expect(quiz.st.idx).toBe(0);
    expect(quiz.st.wrong[1]).toBeTruthy();
    expect(quiz.st.wrong[2]).toBeTruthy();
    expect(quiz.st.right[1]).toBeUndefined();
    expect(quiz.st.right[2]).toBeUndefined();
    expect(quiz.poolList.map(q => q.id)).toEqual([1, 2]);
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.currentQuestion.id).toBe(1);
    expect(ui.toast.text).toContain('继续刷');
  });

  it('wrongRemain 本轮掌握部分错题后点「再刷一轮」，直接从第 1 题只刷仍未掌握的错题', async () => {
    await bootSmall();
    const progress = useProgressStore();
    progress.recordAttempt(quiz.poolList[0], false, 'B');
    progress.recordAttempt(quiz.poolList[1], false, 'B');
    quiz.setCollection('wrongRemain');
    await whenIdle();
    // 第 1 题答对移出（本会话暂留），第 2 题仍错。
    quiz.markMastered(quiz.poolList[0]);
    quiz.st.idx = 1;
    quiz.syncView();
    quiz.next();
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.st.idx).toBe(0);
    expect(quiz.st.lastId).toBe(0);
    expect(quiz.openDoneAgainModal()).toBe(true);
    await whenIdle();
    expect(ui.modal).toBe('');
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.poolList.map(q => q.id)).toEqual([2]);
    expect(quiz.currentQuestion.id).toBe(2);
  });

  it('remain 最后一题答对后自动下一题进入结束页', async () => {
    await bootSmall();
    quiz.setCollection('remain');
    await whenIdle();
    quiz.st.idx = 2;
    quiz.syncView();
    const q = quiz.currentQuestion;
    expect(q.id).toBe(3);
    const disp = quiz.displayOptionsOf(q).find(o => o.canon === q.options[0].key);
    quiz.chooseKey(disp.key);
    expect(quiz.filters.verdict.ok).toBe(true);
    expect(quiz.filters.roundEnded).toBe(false);
    vi.advanceTimersByTime(700);
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.boxView.kind).toBe('done');
    expect(quiz.boxView.title).toContain('本轮已刷完');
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

  it('错题集合在随机模式下走 order=rand（带 ids），题号仍按当前列表位置', async () => {
    const progress = useProgressStore();
    progress.recordAttempt(quiz.currentQuestion, false, 'B');
    quiz.setCollection('wrong');
    await whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.order).toBe('rand');
    expect(call.query.ids).toBeTruthy();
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

describe('答对后自动移出错题集开关', () => {
  beforeEach(async () => { await boot(); });

  it('切换开关只保存偏好并本地重绘，不重新请求题目列表', async () => {
    const before = env.api.methodOf('/questions').length;
    const currentId = quiz.currentQuestion.id;
    quiz.setDropWrongOnCorrect(false);
    await whenIdle();
    expect(quiz.st.opts.dropWrongOnCorrect).toBe(false);
    expect(JSON.parse(localStorage.getItem('xxtquiz::test')).opts.dropWrongOnCorrect).toBe(false);
    expect(quiz.bank.needReload).toBe(false);
    expect(env.api.methodOf('/questions').length).toBe(before);
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.currentQuestion.id).toBe(currentId);
    quiz.setDropWrongOnCorrect(true);
    await whenIdle();
    expect(quiz.st.opts.dropWrongOnCorrect).toBe(true);
    expect(env.api.methodOf('/questions').length).toBe(before);
  });
});

describe('选项乱序开关', () => {
  beforeEach(async () => { await boot(); });

  it('默认开启并按题固定乱序；关闭后严格原序并持久化，刷新恢复', async () => {
    const q = quiz.currentQuestion;
    expect(quiz.st.opts.shuffleOptions).toBe(true);
    const order = optionOrder(q, quiz.activeKey);
    expect(order).not.toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.displayOptionsOf(q).map(o => o.canon)).toEqual(order);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(order);

    quiz.setShuffleOptions(false);
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(optionOrder(q, quiz.activeKey)).toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(['A', 'B', 'C', 'D']);
    const saved = localStorage.getItem('xxtquiz::test');
    expect(JSON.parse(saved).opts.shuffleOptions).toBe(false);

    // 模拟整页刷新：保留存档后重新装配模块，关闭状态与原序应一起恢复。
    env.restore();
    env = setupApp();
    localStorage.setItem('xxtquiz::test', saved);
    quiz = useQuizStore();
    ui = useUiStore();
    await quiz.bootstrap();
    await whenIdle();
    const q2 = quiz.currentQuestion;
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(optionOrder(q2, quiz.activeKey)).toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('错题集共用选项乱序开关', async () => {
    const progress = useProgressStore();
    const q = quiz.currentQuestion;
    quiz.setShuffleOptions(false);
    progress.recordAttempt(q, false, 'B');
    quiz.setCollection('wrong');
    await whenIdle();
    const cur = quiz.currentQuestion;
    expect(cur.id).toBe(q.id);
    expect(optionOrder(cur, quiz.activeKey)).toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(['A', 'B', 'C', 'D']);
    quiz.setShuffleOptions(true);
    expect(quiz.st.opts.shuffleOptions).toBe(true);
    const order = optionOrder(cur, quiz.activeKey);
    expect(order).not.toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(order);
  });

  it('重新开启乱序会换盐并清缓存，同会话按新盐重洗', () => {
    const q = quiz.currentQuestion;
    quiz.setShuffleOptions(false);
    expect(optionOrder(q, quiz.activeKey)).toEqual(['A', 'B', 'C', 'D']);
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0.987654321);
    try {
      quiz.setShuffleOptions(true);
    } finally {
      spy.mockRestore();
    }
    const salt = (0.987654321).toString(36).slice(2);
    const cacheKey = q.uid || `${quiz.activeKey}:${q.id}`;
    const origin = q.options.map(o => o.key);
    const expected = origin.slice();
    const rng = seededRng(hashSeed(salt + ':' + cacheKey));
    for (let i = expected.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [expected[i], expected[j]] = [expected[j], expected[i]];
    }
    if (expected.join('') === origin.join('')) [expected[0], expected[1]] = [expected[1], expected[0]];
    const order = optionOrder(q, quiz.activeKey);
    expect(order).toEqual(expected);
    expect(order).not.toEqual(origin);
    expect(optionOrder(q, quiz.activeKey)).toBe(order);
  });

  it('乱序下 chooseKey / judge / 展示 / 历史回显 / 错题导出都按展示字母映射', async () => {
    const q = quiz.currentQuestion;
    const disp = quiz.displayOptionsOf(q);
    const wrongOpt = disp.find(o => o.canon !== 'A' && o.key !== o.canon);
    expect(wrongOpt).toBeTruthy();
    const correctKey = disp.find(o => o.canon === 'A').key;
    quiz.chooseKey(wrongOpt.key);
    expect(quiz.st.picks[q.id]).toEqual([wrongOpt.canon]);
    expect(quiz.filters.verdict).toMatchObject({ id: q.id, ok: false, picked: wrongOpt.canon, ans: 'A' });
    expect(quiz.boxView.verdict.detail).toContain(`你选：${wrongOpt.key}`);
    expect(quiz.boxView.verdict.detail).toContain(`正确：${correctKey}`);

    const text = await quiz.exportBook();
    expect(text).toBeTruthy();
    disp.forEach(o => {
      const line = `   ${o.key}. ${o.text}${o.canon === 'A' ? '   ← 正确' : ''}${o.canon === wrongOpt.canon ? '   ← 你选的' : ''}`;
      expect(text).toContain(line);
    });
    expect(text).toContain(`   答案：${correctKey}`);

    // 关掉乱序后历史回显立即按原序重绘。
    quiz.setShuffleOptions(false);
    expect(quiz.boxView.verdict.detail).toContain(`你选：${wrongOpt.canon}`);
    expect(quiz.boxView.verdict.detail).toContain('正确：A');
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('切科时按目标科目存档同步选项乱序开关', async () => {
    env.restore();
    env = setupApp({
      subjects: [
        { key: 'a', name: '科目甲', questionCount: 70, status: 'active' },
        { key: 'b', name: '科目乙', questionCount: 70, status: 'active' },
      ],
    });
    localStorage.setItem('xxtquiz::a', JSON.stringify({ opts: { shuffleOptions: true, optsAt: 10 } }));
    localStorage.setItem('xxtquiz::b', JSON.stringify({ opts: { shuffleOptions: false, optsAt: 20 } }));
    quiz = useQuizStore();
    ui = useUiStore();
    await quiz.bootstrap();
    await whenIdle();
    // 首次迁移取各科目最新时间戳（b 的 optsAt:20 > a 的 optsAt:10），随后所有科目共用同一份配置。
    expect(quiz.activeKey).toBe('a');
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(optionOrder(quiz.currentQuestion, 'a')).toEqual(['A', 'B', 'C', 'D']);
    quiz.switchSubject('b', { history: false });
    await whenIdle();
    expect(quiz.activeKey).toBe('b');
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(optionOrder(quiz.currentQuestion, 'b')).toEqual(['A', 'B', 'C', 'D']);
    // 在科目 b 开启选项乱序后，切回科目 a 也立即共用新配置。
    quiz.setShuffleOptions(true);
    quiz.switchSubject('a', { history: false });
    await whenIdle();
    expect(quiz.activeKey).toBe('a');
    expect(quiz.st.opts.shuffleOptions).toBe(true);
    expect(optionOrder(quiz.currentQuestion, 'a')).not.toEqual(['A', 'B', 'C', 'D']);
  });

  it('导入记录覆盖 opts.shuffleOptions 时同步模块开关并重绘题卡', async () => {
    const backup = useBackupStore();
    expect(optionOrder(quiz.currentQuestion, quiz.activeKey)).not.toEqual(['A', 'B', 'C', 'D']);
    backup.recordAction('import', JSON.stringify({
      app: 'xxtquiz-record', subjectKey: 'test',
      state: { idx: 0, opts: { shuffleOptions: false, optsAt: 99 } },
    }));
    await whenIdle();
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(optionOrder(quiz.currentQuestion, quiz.activeKey)).toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(['A', 'B', 'C', 'D']);
    backup.recordAction('import', JSON.stringify({
      app: 'xxtquiz-record', subjectKey: 'test',
      state: { idx: 0, opts: { shuffleOptions: true, optsAt: 100 } },
    }));
    await whenIdle();
    expect(quiz.st.opts.shuffleOptions).toBe(true);
    const order = optionOrder(quiz.currentQuestion, quiz.activeKey);
    expect(order).not.toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(order);
  });
});
