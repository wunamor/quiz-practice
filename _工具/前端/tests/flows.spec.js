// 弹窗与流程回归：模式切换确认、题号跳转、全真模考、记录备份、重新刷题、界面显示配置。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupApp } from './helpers/harness.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useExamStore } from '../stores/exam.js';
import { useProgressStore } from '../stores/progress.js';
import { useUiStore } from '../stores/ui.js';
import { ANCHOR_LEAD } from '../utils/constants.js';

let env = null;
let quiz = null;
let ui = null;

async function boot(opts) {
  env = setupApp(opts);
  quiz = useQuizStore();
  ui = useUiStore();
  await quiz.bootstrap();
  await quiz.whenIdle();
  quiz.applyModeSwitch('quiz');
  await quiz.whenIdle();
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
    await quiz.whenIdle();
    expect(env.api.calls.some(c => c.path.endsWith('/question-index'))).toBe(true);
    const view = quiz.jumpView;
    expect(view.grid).toContain('jump-item');
    expect(view.note).toContain('当前筛选共 70 题');
    expect(quiz.jump.items.length).toBe(70);
  });

  it('跳未载入的题号触发锚定加载并保持真实题号', async () => {
    quiz.openJumpModal();
    await quiz.whenIdle();
    const ok = await quiz.jumpTo(45);
    expect(ok).toBe(true);
    expect(ui.modal).toBe('');
    const calls = env.api.methodOf('/questions');
    const last = calls[calls.length - 1];
    // 锚定页 offset = 目标全局下标 - ANCHOR_LEAD（并夹到 total - PAGE_SIZE 内）
    expect(Number(last.query.offset)).toBe(45 - ANCHOR_LEAD);
    expect(quiz.currentQuestion.id).toBe(46);
    expect(quiz.posNum).toBe(46);
    expect(quiz.boxHtml).toContain('46 / 70 题');
  });

  it('题型胶囊过滤网格但不改集合筛选', async () => {
    quiz.openJumpModal();
    await quiz.whenIdle();
    quiz.jumpGridAction('type:blank');
    expect(quiz.jump.types).toEqual(['blank']);
    expect(quiz.jumpView.grid).not.toContain('data-jump-idx="0"');
    expect(quiz.st.types).toEqual([]);
    quiz.jumpGridAction('type:blank');
    expect(quiz.jump.types).toEqual([]);
  });

  it('定位输入超出列表时轻提示', async () => {
    quiz.openJumpModal();
    await quiz.whenIdle();
    expect(quiz.jumpGotoNumber(999)).toBe(false);
    expect(ui.toastVisible).toBe(true);
    expect(ui.toast.text).toContain('超出当前列表');
  });
});

describe('全真模考', () => {
  beforeEach(async () => { await boot({ subject: { exam: { single: 3, multi: 1, judge: 1 } } }); });

  it('按科目配比组卷并渲染模考卡', async () => {
    quiz.requestModeSwitch('exam');
    await quiz.whenIdle();
    const call = env.api.calls.filter(c => c.path.endsWith('/exam')).slice(-1)[0];
    expect(call.body.ratio).toEqual({ single: 3, multi: 1, judge: 1 });
    expect(quiz.st.exam.ids.length).toBe(3);
    expect(quiz.examTopVisible).toBe(true);
    expect(quiz.statText).toContain('全真模考');
    expect(quiz.boxHtml).toContain('data-e-k');
    expect(quiz.boxHtml).toContain('交卷并批改');
    expect(Number(quiz.progWidth.replace('%', ''))).toBeCloseTo(100 / 3, 6);
  });

  it('单选选完自动下一题，交卷二次确认后才判分', () => {
    quiz.requestModeSwitch('exam');
    return quiz.whenIdle().then(() => {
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
      expect(quiz.boxHtml).toContain('模考得分');
      expect(quiz.boxHtml).toContain('data-e="again"');
      expect(quiz.examTopVisible).toBe(false);
      expect(quiz.progWidth).toBe('100%');
    });
  });

  it('交卷后「去看错题集合」先过模式确认，确认后切集合', () => {
    quiz.requestModeSwitch('exam');
    return quiz.whenIdle().then(() => {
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
    await quiz.whenIdle();
    const ids = quiz.st.exam.ids.slice();
    // examQuestions 已迁到 exam store：清空它模拟「存档题号需补拉」，再触发重绘。
    useExamStore().examQuestions = {};
    quiz.syncView();
    await quiz.whenIdle();
    expect(env.api.calls.filter(c => c.path.endsWith('/questions')).slice(-1)[0].query.order).toBe('ids');
    expect(quiz.examList.map(q => q.id)).toEqual(ids);
    expect(quiz.boxHtml).toContain('data-e-k');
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
    expect(quiz.recordText).toContain('"app": "xxtquiz-record"');
    quiz.recordAction('import', JSON.stringify({ app: 'xxtquiz-record', subjectKey: 'test', state: { idx: 5, kw: '题目', notes: { 1: '草稿' } } }));
    expect(quiz.st.idx).toBe(5);
    expect(quiz.st.notes[1]).toBe('草稿');
    expect(quiz.filters.kw).toBe('题目');
    expect(ui.modal).toBe('');
  });

  it('本地快照列在备份弹窗里', () => {
    quiz.save();
    quiz.openRecordModal();
    expect(quiz.recordSnaps.length).toBeGreaterThan(0);
    const slot = quiz.recordSnaps[0].slot;
    expect(quiz.restoreSnapshot(slot)).toBe(true);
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
