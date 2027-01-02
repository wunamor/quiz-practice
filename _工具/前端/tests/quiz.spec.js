// 主流程回归：题库窗口、判题与锁、填空题、导航、锚定加载、恢复、标签筛选、统计。
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { setupApp, settle } from './helpers/harness.js';
import { whenIdle } from './helpers/quizTestProbes.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useProgressStore } from '../stores/progress.js';
import { useFiltersStore } from '../stores/filters.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useUiStore } from '../stores/ui.js';
import { useTagsStore } from '../stores/tags.js';
import { useBankStore } from '../stores/bank.js';
import { readLastSubjectKey } from '../utils/runtime.js';

let env = null;
let quiz = null;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  env = setupApp();
  quiz = useQuizStore();
  await quiz.bootstrap();
  await whenIdle();
  // 新存档默认是背题模式（与旧 normalizeState 一致）：多数用例要的是刷题态。
  quiz.applyModeSwitch('quiz');
  await whenIdle();
});

afterEach(() => {
  env.restore();
  resetQuizModuleForTest();
  vi.useRealTimers();
});

describe('题库首屏与渲染', () => {
  it('按当前科目请求分页题库并渲染题卡', () => {
    const calls = env.api.methodOf('/questions');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].query.limit).toBe('30');
    expect(calls[0].query.order).toBe('seq');
    expect(quiz.bank.items.length).toBe(30);
    expect(quiz.bank.total).toBe(70);
    expect(quiz.statText).toContain('全部题目');
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.boxView.pos).toBe(1);
    expect(quiz.boxView.total).toBe(70);
    expect(quiz.boxView.options.length).toBeGreaterThan(0);
  });

  it('题型多选与顶部摘要固定按 单选/多选/判断/简答/其他 排序', () => {
    quiz.setTypeChecked('judge', true);
    quiz.setTypeChecked('multi', true);
    quiz.setTypeChecked('short', true);
    quiz.setTypeChecked('single', true);
    expect(quiz.st.types).toEqual(['single', 'multi', 'judge', 'short']);
    expect(quiz.filterSummaryText).toContain('单选/多选/判断/简答/其他');
    // 兼容旧存档乱序 types：摘要同样按固定顺序输出。
    quiz.st.types = ['judge', 'multi', 'single', 'short'];
    expect(quiz.filterSummaryText).toContain('单选/多选/判断/简答/其他');
  });

  it('标签目录到位后暴露章节与合并后的知识点组', async () => {
    await whenIdle();
    expect(useTagsStore().chapters.map(c => c.key)).toEqual(['c01', 'c02']);
    // 两个章节下的同名知识点「知识点甲」合并为一组。
    const groups = useTagsStore().pointGroups;
    expect(groups.merged).toBe(true);
    expect(groups.groups.length).toBe(1);
    expect(groups.groups[0].keys).toEqual(['p01', 'p02']);
  });

  it('题型计数优先用后端 typeCounts', () => {
    expect(useBankStore().currentTypeCounts.single).toBe(66);
    expect(useBankStore().currentTypeCounts.short).toBe(2);
  });

  it('剩余题切换题型时保持剩余题计数，不闪回科目总题数', async () => {
    const progress = useProgressStore();
    const bank = useBankStore();
    progress.recordAttempt(quiz.currentQuestion, true, 'A');
    quiz.setCollection('remain');
    // 切换集合后、接口返回前：不展示全科总题数，显示待加载占位状态。
    expect(bank.typeCountsPending).toBe(true);
    expect(bank.currentTypeCounts.single).toBe(0);
    await whenIdle();
    expect(bank.currentTypeCounts).toEqual({ single: 65, multi: 1, judge: 1, short: 2 });
    quiz.setTypeChecked('single', true);
    expect(bank.typeCountsPending).toBe(false);
    expect(bank.currentTypeCounts).toEqual({ single: 65, multi: 1, judge: 1, short: 2 });
    await whenIdle();
    expect(bank.currentTypeCounts).toEqual({ single: 65, multi: 1, judge: 1, short: 2 });
  });

  it('加载失败给出可重试的状态卡', async () => {
    env.restore();
    const retry = setupApp({ rejectQuestions: { status: 503, code: 'boom', message: '后端炸了' } });
    const store = useQuizStore();
    await store.bootstrap();
    await whenIdle();
    expect(store.bank.error).toBeTruthy();
    expect(store.boxView.kind).toBe('bankError');
    expect(store.statText).toContain('加载失败');
    retry.restore();
    env = retry;
  });
});

describe('判题、判题锁与导航', () => {
  it('单选选完即判分，答对 650ms 后自动下一题', () => {
    const q = quiz.currentQuestion;
    const answer = q.options[0].key; // 原始顺序第一题答案是 A（显示顺序可能乱序）
    const disp = quiz.displayOptionsOf(q).find(o => o.canon === answer);
    quiz.chooseKey(disp.key);
    expect(quiz.filters.verdict.ok).toBe(true);
    expect(quiz.st.right[q.id]).toBe(1);
    expect(quiz.statText).toContain('刷题模式');
    vi.advanceTimersByTime(700);
    expect(quiz.st.idx).toBe(1);
  });

  it('同一题重复点击不再累计作答次数（判题锁）', () => {
    const q = quiz.currentQuestion;
    const disp = quiz.displayOptionsOf(q).find(o => o.canon === q.options[0].key);
    quiz.chooseKey(disp.key);
    const first = quiz.st.attempts[q.id].total;
    quiz.chooseKey(disp.key);
    quiz.chooseKey(quiz.displayOptionsOf(q)[3].key);
    expect(quiz.st.attempts[q.id].total).toBe(first);
    expect(quiz.currentJudgedLocked).toBe(true);
    expect(quiz.boxView.lockedBar).toBe(true);
  });

  it('剩余题答完（答对/答错/末题）后再次点击仍被判题锁拦截，不会重复作答', async () => {
    quiz.setCollection('remain');
    quiz.setTypeChecked('single', true);
    await whenIdle();

    // 答对后 650ms 内再点不会二次作答
    const q1 = quiz.currentQuestion;
    const right1 = quiz.displayOptionsOf(q1).find(o => o.canon === q1.options[0].key);
    const wrong1 = quiz.displayOptionsOf(q1).find(o => o.canon !== q1.options[0].key);
    quiz.chooseKey(right1.key);
    expect(quiz.currentJudgedLocked).toBe(true);
    expect(quiz.boxView.lockedBar).toBe(true);
    expect(quiz.st.attempts[q1.id].total).toBe(1);
    quiz.chooseKey(wrong1.key);
    quiz.chooseKey(right1.key);
    expect(quiz.st.attempts[q1.id].total).toBe(1);
    expect(quiz.st.right[q1.id]).toBe(1);

    // 切到下一题答错后停留在当前题，再次点击不会重复计错或重答
    quiz.next();
    const q2 = quiz.currentQuestion;
    const right2 = quiz.displayOptionsOf(q2).find(o => o.canon === q2.options[0].key);
    const wrong2 = quiz.displayOptionsOf(q2).find(o => o.canon !== q2.options[0].key);
    quiz.chooseKey(wrong2.key);
    expect(quiz.currentJudgedLocked).toBe(true);
    expect(quiz.boxView.lockedBar).toBe(true);
    expect(quiz.st.attempts[q2.id].total).toBe(1);
    expect(quiz.st.attempts[q2.id].wrong).toBe(1);
    quiz.chooseKey(right2.key);
    quiz.chooseKey(wrong2.key);
    expect(quiz.st.attempts[q2.id].total).toBe(1);
    expect(quiz.st.attempts[q2.id].wrong).toBe(1);
    expect(quiz.st.wrong[q2.id]).toBeTruthy();

    // 剩余题只有最后 1 题时同样锁死，不因 poolList 瞬移清空而解锁
    quiz.setTypeChecked('single', false);
    quiz.setTypeChecked('judge', true);
    await whenIdle();
    const only = quiz.currentQuestion;
    const wrongOnly = quiz.displayOptionsOf(only).find(o => o.canon !== only.options[0].key);
    quiz.chooseKey(wrongOnly.key);
    expect(quiz.currentJudgedLocked).toBe(true);
    expect(quiz.st.attempts[only.id].total).toBe(1);
    quiz.chooseKey(wrongOnly.key);
    expect(quiz.st.attempts[only.id].total).toBe(1);
  });

  it('剩余题填空题与错题集答对后同样保持判题锁', async () => {
    quiz.setShortAnswerCheckMode('loose');
    quiz.setCollection('remain');
    quiz.setTypeChecked('short', true);
    await whenIdle();
    const blank = quiz.poolList.find(q => q.type === 'blank');
    expect(blank).toBeTruthy();
    quiz.jumpToLocalId(blank.id);
    quiz.judgeBlank(blank, 'wrong-answer');
    expect(quiz.currentJudgedLocked).toBe(true);
    expect(quiz.st.attempts[blank.id].total).toBe(1);
    quiz.judgeBlank(blank, blank.answer || 'another');
    expect(quiz.st.attempts[blank.id].total).toBe(1);

    // 错题集答对（dropWrongOnCorrect 开启）后也不因会话保留滞后解锁
    useProgressStore().recordAttempt({ id: 1, type: 'single' }, false, 'B');
    quiz.setTypeChecked('short', false);
    quiz.setTypeChecked('single', true);
    quiz.setCollection('wrong');
    await whenIdle();
    const wq = quiz.currentQuestion;
    expect(wq).toBeTruthy();
    const rightW = quiz.displayOptionsOf(wq).find(o => o.canon === wq.options[0].key);
    const wrongW = quiz.displayOptionsOf(wq).find(o => o.canon !== wq.options[0].key);
    quiz.chooseKey(rightW.key);
    expect(quiz.currentJudgedLocked).toBe(true);
    expect(quiz.st.attempts[wq.id].total).toBe(2);
    quiz.chooseKey(wrongW.key);
    expect(quiz.st.attempts[wq.id].total).toBe(2);
  });

  it('答错停在当前题并计入错题集', () => {
    const q = quiz.currentQuestion;
    const wrong = quiz.displayOptionsOf(q).find(o => o.canon !== q.options[0].key);
    quiz.chooseKey(wrong.key);
    expect(quiz.filters.verdict.ok).toBe(false);
    expect(quiz.st.wrong[q.id]).toBeTruthy();
    expect(quiz.st.idx).toBe(0);
    expect(quiz.boxView.verdict.main).toContain('✘ 答错了');
  });

  it('多选题提交才判定', async () => {
    quiz.setKeyword('多选题干');
    await whenIdle();
    const q = quiz.currentQuestion;
    expect(q.type).toBe('multi');
    const disp = quiz.displayOptionsOf(q);
    const a = disp.find(o => o.canon === 'A');
    const b = disp.find(o => o.canon === 'B');
    quiz.chooseKey(a.key);
    expect(quiz.filters.verdict).toBeFalsy();
    quiz.chooseKey(b.key);
    expect(quiz.filters.verdict).toBeFalsy();
    quiz.judge(quiz.st.picks[q.id]);
    expect(quiz.filters.verdict.ok).toBe(true);
  });

  it('填空题自动判定 + 草稿落盘 + 判定后只读', async () => {
    quiz.setShortAnswerCheckMode('loose');
    quiz.setKeyword('填空');
    await whenIdle();
    const q = quiz.currentQuestion;
    expect(q.type).toBe('blank');
    const progress = useProgressStore();
    progress.saveNoteDraft(q.id, 'Communicative!');
    expect(quiz.st.notes[q.id]).toBe('Communicative!');
    quiz.judgeBlank(q, 'Communicative!');
    expect(quiz.filters.verdict.ok).toBe(true);
    expect(quiz.currentJudgedLocked).toBe(true);
    expect(quiz.boxView.note.readonly).toBe(true);
    expect(quiz.boxView.lockedBar).toBe(true);
  });

  it('严格模式下大小写与标点不再被忽略', async () => {
    quiz.setShortAnswerCheckMode('strict');
    quiz.setKeyword('填空');
    await whenIdle();
    const q = quiz.currentQuestion;
    quiz.judgeBlank(q, 'Communicative');
    expect(quiz.filters.verdict.ok).toBe(false);
    const tries = quiz.st.attempts[q.id].total;
    quiz.judgeBlank(q, 'Communicative');
    expect(quiz.st.attempts[q.id].total).toBe(tries);
    // 解锁后换宽松模式：忽略大小写与标点
    quiz.setShortAnswerCheckMode('loose');
    quiz.judgeReset();
    quiz.judgeBlank(q, 'COMMUNICATIVE。');
    expect(quiz.filters.verdict.ok).toBe(true);
  });

  it('自评 C / X 与显示答案', async () => {
    quiz.setKeyword('简答');
    await whenIdle();
    const q = quiz.currentQuestion;
    expect(q.type).toBe('short');
    quiz.reveal(q);
    expect(quiz.st.revealed[q.id]).toBe(1);
    expect(quiz.boxView.mainButtons.some(b => b.action === 'self-ok' && b.label === '✔ 我答对了')).toBe(true);
    quiz.markByKey(true);
    expect(quiz.st.right[q.id]).toBe(1);
    quiz.setKeyword('填空');
    await whenIdle();
    const blank = quiz.currentQuestion;
    quiz.reveal(blank);
    quiz.markByKey(false);
    expect(quiz.st.wrong[blank.id]).toBeTruthy();
  });

  it('S 键加入 / 移出错题集', () => {
    const q = quiz.currentQuestion;
    quiz.toggleWrongSet(q);
    expect(quiz.st.wrong[q.id]).toBeTruthy();
    expect(quiz.boxView.metaTags.some(t => t.text === '在错题集中')).toBe(true);
    quiz.toggleWrongSet(q);
    expect(quiz.st.wrong[q.id]).toBeFalsy();
    expect(quiz.st.right[q.id]).toBe(1);
  });

  it('翻到列表末尾时预取下一页', async () => {
    for (let i = 0; i < 24; i++) quiz.next();
    await whenIdle();
    const calls = env.api.methodOf('/questions');
    expect(calls.some(c => c.query.offset === '30')).toBe(true);
    expect(quiz.bank.items.length).toBeGreaterThan(30);
  });

  it('到最后一题继续 next 只给轻提示，不越界', () => {
    quiz.setCollection('all');
    quiz.st.idx = quiz.poolList.length - 1;
    quiz.syncView();
    const before = quiz.st.idx;
    quiz.next();
    expect(quiz.st.idx).toBeLessThanOrEqual(before);
  });
});

describe('翻页边界提示', () => {
  it('第一题点上一题保持原位并提示已经是第一题', () => {
    const ui = useUiStore();
    expect(quiz.st.idx).toBe(0);
    quiz.prev();
    expect(quiz.st.idx).toBe(0);
    expect(ui.toastVisible).toBe(true);
    expect(ui.toast.text).toBe('已经是第一题');
  });

  it('最后一题未判定时点下一题也给提示，不要求判题锁', async () => {
    const ui = useUiStore();
    quiz.setKeyword('题目 70');
    await whenIdle();
    expect(quiz.poolList.length).toBe(1);
    expect(quiz.currentJudgedLocked).toBe(false);
    quiz.next();
    expect(quiz.st.idx).toBe(0);
    expect(ui.toastVisible).toBe(true);
    expect(ui.toast.text).toContain('已经到最后一题');
    expect(ui.toast.text).toContain('共 1 题');
  });

  it('动态剩余题集合的最后一题点下一题进入本轮已刷完结束页', async () => {
    const ui = useUiStore();
    quiz.setCollection('remain');
    await whenIdle();
    quiz.setKeyword('题目 70');
    await whenIdle();
    expect(quiz.isDynamicCollection).toBe(true);
    expect(quiz.poolList.length).toBe(1);
    quiz.next();
    expect(quiz.st.idx).toBe(0);
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.roundFinished).toBe(true);
    expect(quiz.boxView.kind).toBe('done');
    expect(quiz.boxView.title).toContain('本轮已刷完');
    expect(ui.toastVisible).toBe(false);
  });

  it('剩余题空池仍优先显示已刷完提示而非最后一题', async () => {
    const ui = useUiStore();
    quiz.st.right = Object.fromEntries(env.api.questions.map(q => [q.id, 1]));
    quiz.setCollection('remain');
    await whenIdle();
    expect(quiz.roundFinished).toBe(true);
    quiz.next();
    expect(ui.toastVisible).toBe(true);
    expect(ui.toast.text).toContain('剩余题已刷完');
  });
});

describe('集合与筛选', () => {
  it('错题集合用 order=ids 且 id 带科目前缀', async () => {
    const progress = useProgressStore();
    const first = quiz.currentQuestion;
    progress.recordAttempt(first, false, 'B');
    quiz.setCollection('wrong');
    await whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.order).toBe('ids');
    expect(call.query.ids.startsWith('test:')).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(first.id);
    expect(quiz.isWrongCollection).toBe(true);
    expect(quiz.wrongToolsVisible).toBe(true);
  });

  it('剩余错题在随机顺序下发送 order=rand 且不被 wrongSort 覆盖，切换错题排序后退回 seq', async () => {
    const progress = useProgressStore();
    progress.recordAttempt(quiz.poolList[0], false, 'B');
    progress.recordAttempt(quiz.poolList[1], false, 'B');
    quiz.setCollection('wrongRemain');
    await whenIdle();
    quiz.setOrder('rand');
    await whenIdle();
    const randCall1 = env.api.methodOf('/questions').slice(-1)[0];
    expect(randCall1.query.order).toBe('rand');
    expect(randCall1.query.seed).toBeTruthy();
    expect(randCall1.query.ids).toContain('test:1');
    expect(randCall1.query.ids).toContain('test:2');

    // 点「重排」生成新的 seed
    quiz.shuffle();
    await whenIdle();
    const randCall2 = env.api.methodOf('/questions').slice(-1)[0];
    expect(randCall2.query.order).toBe('rand');
    expect(randCall2.query.seed).not.toBe(randCall1.query.seed);

    // 主动切换错题排序规则时退回 seq，重新发送 order=ids
    quiz.setWrongSort('rate');
    await whenIdle();
    expect(quiz.st.order).toBe('seq');
    const idsCall = env.api.methodOf('/questions').slice(-1)[0];
    expect(idsCall.query.order).toBe('ids');
  });

  it('剩余题排除已掌握与错题，会话内答过的题仍可见', async () => {
    const progress = useProgressStore();
    const first = quiz.currentQuestion;
    progress.recordAttempt(first, false, 'B');
    quiz.setCollection('remain');
    await whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.exclude).toContain(`test:${first.id}`);
    expect(quiz.poolList.some(q => q.id === first.id)).toBe(false);
    const cur = quiz.currentQuestion;
    quiz.markByKey(true);
    expect(quiz.poolList.some(x => x.id === cur.id)).toBe(true);
  });

  it('关键词筛选改后端参数并重建窗口', async () => {
    quiz.setKeyword('题目 7');
    await whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.kw).toBe('题目 7');
    expect(quiz.poolList.length).toBeGreaterThan(0);
    expect(quiz.poolList.every(q => q.stem.includes('题目') && q.stem.includes('7'))).toBe(true);
  });

  it('随机顺序带 seed，重排换 seed', async () => {
    quiz.shuffle();
    await whenIdle();
    const first = env.api.methodOf('/questions').slice(-1)[0];
    expect(first.query.order).toBe('rand');
    expect(first.query.seed).toContain('test:');
    quiz.shuffle();
    await whenIdle();
    const second = env.api.methodOf('/questions').slice(-1)[0];
    expect(second.query.seed).not.toBe(first.query.seed);
  });

  it('章节筛选清跨章知识点并按章拉题', async () => {
    const filters = useFiltersStore();
    useTagsStore().togglePointPill('p01,p02');
    expect(quiz.st.points).toEqual(['p01', 'p02']);
    useTagsStore().setChapter('c02');
    expect(quiz.st.points).toEqual(['p02']);
    expect(filters.pointSearch).toBe('');
    await whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.chapter).toBe('c02');
    expect(call.query.points).toBe('p02');
  });

  it('知识点胶囊搜索只过滤不改已选', () => {
    useTagsStore().togglePointPill('p01');
    const filters = useFiltersStore();
    filters.pointSearch = '不存在的知识点';
    expect(useTagsStore().pointGroups.groups.length).toBe(0);
    expect(quiz.st.points).toEqual(['p01']);
    filters.pointSearch = '第一章';
    expect(useTagsStore().pointGroups.groups.length).toBe(1);
  });

  it('统计弹窗给出总览与按章正确率', () => {
    const progress = useProgressStore();
    const ui = useUiStore();
    const tags = useTagsStore();
    progress.recordAttempt(quiz.poolList[0], true, 'A');
    quiz.openStatsModal();
    expect(ui.modal).toBe('stats');
    expect(tags.statsOverview).toMatchObject({ total: 70, practiced: 1, correct: 1, rate: 100 });
    expect(tags.chapterStats.map(c => c.key)).toEqual(['c01', 'c02']);
    expect(tags.chapterStats[0]).toMatchObject({ key: 'c01', name: '第一章', practiced: 1, correct: 1, rate: 100 });
    ui.statsAction('close');
    expect(ui.modal).toBe('');
  });
});

describe('体验优化回归', () => {
  it('剩余题手动加错题集后当前会话内仍保留，翻页返回仍可见', async () => {
    quiz.setCollection('remain');
    await whenIdle();
    const q = quiz.currentQuestion;
    expect(q).toBeTruthy();
    quiz.toggleWrongSet(q);
    expect(quiz.st.wrong[q.id]).toBeTruthy();
    expect(quiz.filters.sessionKeptHas(quiz.activeKey, q.id)).toBe(true);
    expect(quiz.poolList.some(item => item.id === q.id)).toBe(true);
    expect(quiz.currentQuestion.id).toBe(q.id);
    quiz.next();
    await whenIdle();
    expect(quiz.currentQuestion.id).not.toBe(q.id);
    quiz.prev();
    await whenIdle();
    expect(quiz.currentQuestion.id).toBe(q.id);
  });

  it('清空会话保留并重载后剩余题从列表与 exclude 中消失', async () => {
    quiz.setCollection('remain');
    await whenIdle();
    const q = quiz.currentQuestion;
    quiz.markStar(q);
    expect(quiz.poolList.some(item => item.id === q.id)).toBe(true);
    // 模拟刷新：模块级 sessionKept 不持久化，重新加载会按错题规则排除该题。
    useFiltersStore().clearAllSessionKept();
    quiz.startBankReload();
    await whenIdle();
    expect(quiz.poolList.some(item => item.id === q.id)).toBe(false);
    expect(quiz.remainExcludeForQuery()).toContain(q.id);
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(String(call.query.exclude || '')).toContain(`test:${q.id}`);
  });

  it('切科与同科切换记录最后科目，且不把记录写进 st / 同步状态', async () => {
    env.restore();
    env = setupApp({ subjects: [
      { key: 'a', name: '科目甲', questionCount: 5 },
      { key: 'b', name: '科目乙', questionCount: 5 },
    ] });
    quiz = useQuizStore();
    await quiz.bootstrap();
    await whenIdle();
    expect(readLastSubjectKey()).toBe('a');
    const stBefore = JSON.stringify(quiz.st);
    expect(quiz.switchSubject('a', { history: false })).toBe(true);
    expect(readLastSubjectKey()).toBe('a');
    expect(JSON.stringify(quiz.st)).toBe(stBefore);
    expect(quiz.switchSubject('b', { history: false })).toBe(true);
    await whenIdle();
    expect(readLastSubjectKey()).toBe('b');
    expect(quiz.activeKey).toBe('b');
    expect(JSON.stringify(quiz.st)).not.toContain('last-subject');
    expect(JSON.stringify(quiz.st.sync)).not.toContain('last-subject');
    // 若本地存储中途被清空，开始答题保存时应补写回当前科目，且仍不污染 st。
    localStorage.removeItem('xxtquiz::last-subject');
    expect(readLastSubjectKey()).toBe('');
    quiz.saveLocalOnly();
    expect(readLastSubjectKey()).toBe('b');
    expect(JSON.stringify(quiz.st)).not.toContain('last-subject');
  });

  it('无参数 /quiz/ 启动优先恢复 xxtquiz::last-subject，失效时安全回退默认科目', async () => {
    const prevUrl = window.location.pathname + window.location.search + window.location.hash;
    const subjects = [
      { key: 'a', name: '科目甲', questionCount: 5 },
      { key: 'b', name: '科目乙', questionCount: 5 },
    ];
    try {
      // 场景 1：URL 无 ?subject=，localStorage 指向有效科目 b → 直接回到 b
      env.restore();
      window.history.replaceState(null, '', '/quiz/');
      env = setupApp({ subjects });
      localStorage.setItem('xxtquiz::last-subject', 'b');
      quiz = useQuizStore();
      await quiz.bootstrap();
      await whenIdle();
      expect(quiz.activeKey).toBe('b');
      expect(readLastSubjectKey()).toBe('b');

      // 场景 2：localStorage 指向已不存在的科目 → 安全回退默认首科 a 并修正记录
      env.restore();
      window.history.replaceState(null, '', '/quiz/');
      env = setupApp({ subjects });
      localStorage.setItem('xxtquiz::last-subject', 'removed-subject');
      quiz = useQuizStore();
      await quiz.bootstrap();
      await whenIdle();
      expect(quiz.activeKey).toBe('a');
      expect(readLastSubjectKey()).toBe('a');

      // 场景 3：URL 带无效 ?subject=，localStorage 有有效科目 b → 优先恢复 b
      env.restore();
      window.history.replaceState(null, '', '/quiz/?subject=removed-subject');
      env = setupApp({ subjects });
      localStorage.setItem('xxtquiz::last-subject', 'b');
      quiz = useQuizStore();
      await quiz.bootstrap();
      await whenIdle();
      expect(quiz.activeKey).toBe('b');
    } finally {
      window.history.replaceState(null, '', prevUrl);
    }
  });
});

describe('错题集会话保留回归', () => {
  it('错题集做对后保留可回看，切集合并重载后才过滤', async () => {
    const progress = useProgressStore();
    const filters = useFiltersStore();
    const q1 = quiz.poolList[0];
    const q2 = quiz.poolList[8];
    progress.recordAttempt(q1, false, 'B');
    progress.recordAttempt(q2, false, 'B');
    quiz.setWrongSort('id');
    quiz.setCollection('wrong');
    await whenIdle();
    expect(quiz.poolList.map(q => q.id)).toEqual([q1.id, q2.id]);
    quiz.st.idx = 0;
    quiz.syncView();
    quiz.judge(q1.answerLetters.split(''));
    expect(quiz.st.wrong[q1.id]).toBeFalsy();
    expect(filters.sessionKeptHas(quiz.activeKey, q1.id)).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(q1.id);
    expect(quiz.currentQuestion.id).toBe(q1.id);
    quiz.next();
    await whenIdle();
    expect(quiz.currentQuestion.id).toBe(q2.id);
    quiz.prev();
    await whenIdle();
    expect(quiz.currentQuestion.id).toBe(q1.id);
    // 主动切集合清空会话保留；回到错题集时已做对的题按持久化结果移出。
    quiz.setCollection('all');
    await whenIdle();
    expect(filters.sessionKeptHas(quiz.activeKey, q1.id)).toBe(false);
    quiz.setCollection('wrong');
    await whenIdle();
    expect(quiz.poolList.map(q => q.id)).not.toContain(q1.id);
    expect(quiz.poolList.map(q => q.id)).toContain(q2.id);
  });

  it('剩余错题填空题做对后保留，重载查询仍显式带回该题', async () => {
    quiz.setShortAnswerCheckMode('loose');
    const progress = useProgressStore();
    const filters = useFiltersStore();
    const blank = quiz.poolList.find(q => q.type === 'blank');
    progress.recordAttempt(blank, false, '错填');
    quiz.setCollection('wrongRemain');
    await whenIdle();
    expect(quiz.currentQuestion.id).toBe(blank.id);
    quiz.judgeBlank(blank, 'communicative');
    expect(filters.sessionKeptHas(quiz.activeKey, blank.id)).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(blank.id);
    expect(useBankStore().wrongIdsFor('wrongRemain')).toContain(blank.id);
    quiz.startBankReload();
    await whenIdle();
    expect(quiz.poolList.map(q => q.id)).toContain(blank.id);
    // 仅错题集重刷必须清掉这类已移出错题但会话暂留的题，避免重置后仍残留在剩余错题列表。
    quiz.resetProgress(false, 'wrong');
    await whenIdle();
    expect(filters.sessionKeptHas(quiz.activeKey, blank.id)).toBe(false);
    expect(quiz.poolList.map(q => q.id)).not.toContain(blank.id);
  });

  it('错题集 markByKey 自评后不瞬移消失，可翻到下一题再返回', async () => {
    const progress = useProgressStore();
    const filters = useFiltersStore();
    const first = quiz.poolList.find(q => q.id === 1);
    const last = quiz.poolList.find(q => q.id === 9);
    const short = quiz.poolList.find(q => q.type === 'short');
    progress.recordAttempt(first, false, 'B');
    progress.recordAttempt(short, false, '');
    progress.recordAttempt(last, false, 'B');
    quiz.setWrongSort('id');
    quiz.setCollection('wrong');
    await whenIdle();
    expect(quiz.poolList.map(q => q.id)).toEqual([1, 5, 9]);
    quiz.st.idx = 1;
    quiz.syncView();
    expect(quiz.currentQuestion.id).toBe(short.id);
    quiz.markByKey(true);
    expect(quiz.st.right[short.id]).toBe(1);
    expect(filters.sessionKeptHas(quiz.activeKey, short.id)).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(short.id);
    expect(quiz.currentQuestion.id).toBe(last.id);
    quiz.prev();
    await whenIdle();
    expect(quiz.currentQuestion.id).toBe(short.id);
  });

  it('错题集标记掌握与手动标星均写入会话保留', async () => {
    const progress = useProgressStore();
    const filters = useFiltersStore();
    const q1 = quiz.poolList[0];
    const q2 = quiz.poolList[1];
    progress.recordAttempt(q1, false, 'B');
    progress.recordAttempt(q2, false, 'B');
    quiz.setWrongSort('id');
    quiz.setCollection('wrong');
    await whenIdle();
    quiz.st.idx = 0;
    quiz.syncView();
    quiz.markMastered(q1);
    expect(quiz.st.wrong[q1.id]).toBeFalsy();
    expect(filters.sessionKeptHas(quiz.activeKey, q1.id)).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(q1.id);
    quiz.st.idx = 1;
    quiz.syncView();
    expect(quiz.currentQuestion.id).toBe(q2.id);
    quiz.markStar(q2);
    expect(filters.sessionKeptHas(quiz.activeKey, q2.id)).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(q2.id);
  });

  it('剩余题标记掌握后当前会话也保留', async () => {
    const filters = useFiltersStore();
    quiz.setCollection('remain');
    await whenIdle();
    const q = quiz.currentQuestion;
    quiz.markMastered(q);
    expect(filters.sessionKeptHas(quiz.activeKey, q.id)).toBe(true);
    expect(quiz.poolList.map(item => item.id)).toContain(q.id);
  });

  it('会话保留按题号精确清除，不影响同科其它保留题', () => {
    const filters = useFiltersStore();
    filters.sessionKeptAdd('test', 1);
    filters.sessionKeptAdd('test', 2);
    expect(filters.sessionKeptIdsFor('test')).toEqual([1, 2]);
    expect(filters.clearSessionKeptIds('test', [1])).toBe(1);
    expect(filters.sessionKeptIdsFor('test')).toEqual([2]);
    expect(filters.sessionKeptHas('test', 1)).toBe(false);
    expect(filters.sessionKeptHas('test', 2)).toBe(true);
  });
});
