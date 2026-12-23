// 主流程回归：题库窗口、判题与锁、填空题、导航、锚定加载、恢复、标签筛选、统计。
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { setupApp, settle } from './helpers/harness.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useProgressStore } from '../stores/progress.js';
import { useFiltersStore } from '../stores/filters.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useUiStore } from '../stores/ui.js';

let env = null;
let quiz = null;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  env = setupApp();
  quiz = useQuizStore();
  await quiz.bootstrap();
  await quiz.whenIdle();
  // 新存档默认是背题模式（与旧 normalizeState 一致）：多数用例要的是刷题态。
  quiz.applyModeSwitch('quiz');
  await quiz.whenIdle();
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
    expect(quiz.boxHtml).toContain('class="card"');
    expect(quiz.boxHtml).toContain('data-a="next"');
    expect(quiz.boxHtml).toContain('q-dock');
  });

  it('标签目录到位后暴露章节与合并后的知识点组', async () => {
    await quiz.whenIdle();
    expect(quiz.chapters.map(c => c.key)).toEqual(['c01', 'c02']);
    // 两个章节下的同名知识点「知识点甲」合并为一组。
    const groups = quiz.pointGroups;
    expect(groups.merged).toBe(true);
    expect(groups.groups.length).toBe(1);
    expect(groups.groups[0].keys).toEqual(['p01', 'p02']);
  });

  it('题型计数优先用后端 typeCounts', () => {
    expect(quiz.currentTypeCounts.single).toBe(66);
    expect(quiz.currentTypeCounts.short).toBe(2);
  });

  it('加载失败给出可重试的状态卡', async () => {
    env.restore();
    const retry = setupApp({ rejectQuestions: { status: 503, code: 'boom', message: '后端炸了' } });
    const store = useQuizStore();
    await store.bootstrap();
    await store.whenIdle();
    expect(store.bank.error).toBeTruthy();
    expect(store.boxHtml).toContain('重试加载');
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
    expect(quiz.boxHtml).toContain('本题已判定，翻题后可重做');
  });

  it('答错停在当前题并计入错题集', () => {
    const q = quiz.currentQuestion;
    const wrong = quiz.displayOptionsOf(q).find(o => o.canon !== q.options[0].key);
    quiz.chooseKey(wrong.key);
    expect(quiz.filters.verdict.ok).toBe(false);
    expect(quiz.st.wrong[q.id]).toBeTruthy();
    expect(quiz.st.idx).toBe(0);
    expect(quiz.boxHtml).toContain('✘ 答错了');
  });

  it('多选题提交才判定', async () => {
    quiz.setKeyword('多选题干');
    await quiz.whenIdle();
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
    quiz.setKeyword('填空');
    await quiz.whenIdle();
    const q = quiz.currentQuestion;
    expect(q.type).toBe('blank');
    const progress = useProgressStore();
    progress.saveNoteDraft(q.id, 'Communicative!');
    expect(quiz.st.notes[q.id]).toBe('Communicative!');
    quiz.judgeBlank(q, 'Communicative!');
    expect(quiz.filters.verdict.ok).toBe(true);
    expect(quiz.currentJudgedLocked).toBe(true);
    expect(quiz.boxHtml).toContain('readonly aria-readonly="true"');
    expect(quiz.boxHtml).toContain('本题已判定，翻题后可重做');
  });

  it('严格模式下大小写与标点不再被忽略', async () => {
    quiz.setAnswerMode('strict');
    quiz.setKeyword('填空');
    await quiz.whenIdle();
    const q = quiz.currentQuestion;
    quiz.judgeBlank(q, 'Communicative');
    expect(quiz.filters.verdict.ok).toBe(false);
    const tries = quiz.st.attempts[q.id].total;
    quiz.judgeBlank(q, 'Communicative');
    expect(quiz.st.attempts[q.id].total).toBe(tries);
    // 解锁后换宽松模式：忽略大小写与标点
    quiz.setAnswerMode('lenient');
    quiz.judgeReset();
    quiz.judgeBlank(q, 'COMMUNICATIVE。');
    expect(quiz.filters.verdict.ok).toBe(true);
  });

  it('自评 C / X 与显示答案', async () => {
    quiz.setKeyword('简答');
    await quiz.whenIdle();
    const q = quiz.currentQuestion;
    expect(q.type).toBe('short');
    quiz.reveal(q);
    expect(quiz.st.revealed[q.id]).toBe(1);
    expect(quiz.boxHtml).toContain('✔ 我答对了');
    quiz.markByKey(true);
    expect(quiz.st.right[q.id]).toBe(1);
    quiz.setKeyword('填空');
    await quiz.whenIdle();
    const blank = quiz.currentQuestion;
    quiz.reveal(blank);
    quiz.markByKey(false);
    expect(quiz.st.wrong[blank.id]).toBeTruthy();
  });

  it('S 键加入 / 移出错题集', () => {
    const q = quiz.currentQuestion;
    quiz.toggleWrongSet(q);
    expect(quiz.st.wrong[q.id]).toBeTruthy();
    expect(quiz.boxHtml).toContain('在错题集中');
    quiz.toggleWrongSet(q);
    expect(quiz.st.wrong[q.id]).toBeFalsy();
    expect(quiz.st.right[q.id]).toBe(1);
  });

  it('翻到列表末尾时预取下一页', async () => {
    for (let i = 0; i < 24; i++) quiz.next();
    await quiz.whenIdle();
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

describe('集合与筛选', () => {
  it('错题集合用 order=ids 且 id 带科目前缀', async () => {
    const progress = useProgressStore();
    const first = quiz.currentQuestion;
    progress.recordAttempt(first, false, 'B');
    quiz.setCollection('wrong');
    await quiz.whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.order).toBe('ids');
    expect(call.query.ids.startsWith('test:')).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(first.id);
    expect(quiz.sortWrapVisible).toBe(true);
    expect(quiz.wrongToolsVisible).toBe(true);
  });

  it('剩余题排除已掌握与错题，会话内答过的题仍可见', async () => {
    const progress = useProgressStore();
    const first = quiz.currentQuestion;
    progress.recordAttempt(first, false, 'B');
    quiz.setCollection('remain');
    await quiz.whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.exclude).toContain(`test:${first.id}`);
    expect(quiz.poolList.some(q => q.id === first.id)).toBe(false);
    const cur = quiz.currentQuestion;
    quiz.markByKey(true);
    expect(quiz.poolList.some(x => x.id === cur.id)).toBe(true);
  });

  it('关键词筛选改后端参数并重建窗口', async () => {
    quiz.setKeyword('题目 7');
    await quiz.whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.kw).toBe('题目 7');
    expect(quiz.poolList.length).toBeGreaterThan(0);
    expect(quiz.poolList.every(q => q.stem.includes('题目 7'))).toBe(true);
  });

  it('随机顺序带 seed，重排换 seed', async () => {
    quiz.shuffle();
    await quiz.whenIdle();
    const first = env.api.methodOf('/questions').slice(-1)[0];
    expect(first.query.order).toBe('rand');
    expect(first.query.seed).toContain('test:');
    quiz.shuffle();
    await quiz.whenIdle();
    const second = env.api.methodOf('/questions').slice(-1)[0];
    expect(second.query.seed).not.toBe(first.query.seed);
  });

  it('章节筛选清跨章知识点并按章拉题', async () => {
    const filters = useFiltersStore();
    quiz.togglePointPill('p01,p02');
    expect(quiz.st.points).toEqual(['p01', 'p02']);
    quiz.setChapter('c02');
    expect(quiz.st.points).toEqual(['p02']);
    expect(filters.pointSearch).toBe('');
    await quiz.whenIdle();
    const call = env.api.methodOf('/questions').slice(-1)[0];
    expect(call.query.chapter).toBe('c02');
    expect(call.query.points).toBe('p02');
  });

  it('知识点胶囊搜索只过滤不改已选', () => {
    quiz.togglePointPill('p01');
    const filters = useFiltersStore();
    filters.pointSearch = '不存在的知识点';
    expect(quiz.pointGroups.groups.length).toBe(0);
    expect(quiz.st.points).toEqual(['p01']);
    filters.pointSearch = '第一章';
    expect(quiz.pointGroups.groups.length).toBe(1);
  });

  it('统计弹窗给出总览与按章正确率', () => {
    const progress = useProgressStore();
    progress.recordAttempt(quiz.poolList[0], true, 'A');
    quiz.openStatsModal();
    expect(useUiStore().modal).toBe('stats');
    expect(quiz.statsHtml).toContain('stats-overview');
    expect(quiz.statsHtml).toContain('按章节正确率');
    expect(quiz.statsHtml).toContain('chapter-stat');
    quiz.statsAction('close');
    expect(useUiStore().modal).toBe('');
  });
});
