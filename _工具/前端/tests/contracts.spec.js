// 集合策略契约矩阵测试：直接基于 COLLECTION_POLICIES 用 describe.each 自动生成矩阵用例。
// 后续在 domain/collections.js 中新增集合时，本文件会自动覆盖全部公共与分支不变量，无需重复手写测试。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COLLECTION_POLICIES,
  getCollectionPolicy,
  listCollectionsBy,
  matchesCollectionQuestion,
} from '../domain/collections.js';
import { COLL_NAME } from '../utils/constants.js';
import {
  canonicalToDisplay,
  displayOptions,
  displayToCanonical,
  setOptionShuffle,
} from '../utils/quiz.js';
import { contextView } from '../utils/render.js';
import { setupApp } from './helpers/harness.js';
import { makeQuestion } from './helpers/fakeApi.js';
import { whenIdle } from './helpers/quizTestProbes.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useProgressStore } from '../stores/progress.js';
import { useFiltersStore } from '../stores/filters.js';

const ALL_POLICIES = listCollectionsBy();
const KEEP_ON_ACTION_POLICIES = listCollectionsBy(p => p.keepOnAction);
const END_PAGE_POLICIES = listCollectionsBy(p => p.endPageOnLastNext);
const NO_END_PAGE_POLICIES = listCollectionsBy(p => !p.endPageOnLastNext);

// 为所有集合（包括 hot / wrong / wrongRemain / remain / all）构造统一的最小测试题库。
function buildMatrixQuestions() {
  return [
    makeQuestion(1, { count: 3, answerLetters: 'A', stem: '高频单选一' }),
    makeQuestion(2, { count: 2, answerLetters: 'B', stem: '高频单选二' }),
    makeQuestion(3, { count: 2, type: 'short', options: [], answerLetters: '', answer: '简答要点', stem: '高频简答题' }),
  ];
}

// 将测试题库中的题目准备到对应集合，确保每个集合在刷题模式下都有可操作题目（含 2 道单选 + 1 道简答）。
async function prepareCollection(quiz, policy, opts = {}) {
  const progress = useProgressStore();
  if (policy.isWrongCollection) {
    // 错题类集合预先把 1、2、3 全部记为答错，确保池内有 2 道单选与 1 道简答。
    const qs = quiz.bank.items;
    qs.forEach(q => progress.recordAttempt(q, false, q.type === 'short' ? '' : 'C'));
    quiz.setWrongSort('id');
  }
  if (opts.onlySingle) {
    quiz.setTypeChecked('single', true);
  }
  quiz.setCollection(policy.key);
  await whenIdle();
  quiz.st.idx = 0;
  quiz.syncView();
}

let env = null;
let quiz = null;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  env = setupApp({
    questions: buildMatrixQuestions(),
    subject: { key: 'test', name: '契约测试', questionCount: 3, status: 'active', counts: { single: 2, multi: 0, judge: 0, short: 1 } },
  });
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

describe('集合策略注册表元不变量', () => {
  it('覆盖全部业务集合并与 COLL_NAME 一一对应，且策略对象不可变', () => {
    expect(Object.isFrozen(COLLECTION_POLICIES)).toBe(true);
    expect(ALL_POLICIES.map(p => p.key).sort()).toEqual(Object.keys(COLL_NAME).sort());
    ALL_POLICIES.forEach(p => {
      expect(Object.isFrozen(p)).toBe(true);
      expect(p.label).toBe(COLL_NAME[p.key]);
      expect(['all', 'wrong']).toContain(p.resetScope);
      expect(['remain', 'wrongRemain']).toContain(p.redoTarget);
      expect(['all', 'exclude', 'ids', 'hot']).toContain(p.queryMode);
    });
  });

  it('满足字段间耦合不变量', () => {
    ALL_POLICIES.forEach(p => {
      if (p.isWrongCollection) {
        expect(p.queryMode).toBe('ids');
        expect(p.resetScope).toBe('wrong');
        expect(p.redoTarget).toBe('wrongRemain');
      }
      if (p.endPageOnLastNext) {
        expect(p.keepOnAction).toBe(true);
      }
      if (p.useWrongSort) {
        expect(p.isWrongCollection).toBe(true);
      }
    });
  });

  it('getCollectionPolicy 对未知键安全回退到 all，listCollectionsBy 正确过滤', () => {
    expect(getCollectionPolicy('wrongRemain')).toBe(COLLECTION_POLICIES.wrongRemain);
    expect(getCollectionPolicy('__unknown__')).toBe(COLLECTION_POLICIES.all);
    expect(getCollectionPolicy('')).toBe(COLLECTION_POLICIES.all);
    expect(listCollectionsBy(p => p.isWrongCollection).map(p => p.key).sort()).toEqual(['wrong', 'wrongRemain']);
    expect(listCollectionsBy().length).toBe(ALL_POLICIES.length);
  });

  it('matchesCollectionQuestion 对空题对象安全返回 false', () => {
    const st = { right: { 1: 1 }, wrong: { 2: { at: 1 } } };
    ALL_POLICIES.forEach(policy => {
      expect(matchesCollectionQuestion(policy, null, st, false)).toBe(false);
      expect(matchesCollectionQuestion(policy, undefined, st, true)).toBe(false);
    });
    expect(matchesCollectionQuestion(null, null, st, false)).toBe(false);
  });
});

describe.each(ALL_POLICIES.map(p => [p.key, p]))('集合 [%s] 公共不变量', (_key, policy) => {
  it('判题后锁定防二次触发，切题后自动解锁', async () => {
    await prepareCollection(quiz, policy, { onlySingle: true });
    const q1 = quiz.currentQuestion;
    expect(q1).toBeTruthy();
    expect(quiz.isJudgeLocked(q1)).toBe(false);
    const beforeTotal = (quiz.st.attempts[q1.id] || {}).total || 0;

    quiz.judge(q1.answerLetters.split(''));
    expect(quiz.isJudgeLocked(q1)).toBe(true);
    expect(quiz.st.attempts[q1.id].total).toBe(beforeTotal + 1);

    // 锁定状态下再次触发 judge 不得重复累计作答次数。
    quiz.judge(['C']);
    expect(quiz.st.attempts[q1.id].total).toBe(beforeTotal + 1);

    // 切到下一题后判题锁自动解除。
    quiz.next();
    await whenIdle();
    const q2 = quiz.currentQuestion;
    expect(q2.id).not.toBe(q1.id);
    expect(quiz.isJudgeLocked(q2)).toBe(false);
  });

  it('默认选项乱序下展示键与规范键映射可逆且判题准确', async () => {
    setOptionShuffle(true);
    await prepareCollection(quiz, policy, { onlySingle: true });
    const q = quiz.currentQuestion;
    const opts = displayOptions(q, quiz.activeKey);
    expect(opts.length).toBe(q.options.length);
    const dispKey = canonicalToDisplay(q, q.answerLetters, quiz.activeKey);
    expect(dispKey).toBeTruthy();
    expect(displayToCanonical(q, dispKey, quiz.activeKey)).toBe(q.answerLetters);

    quiz.chooseKey(dispKey);
    expect(quiz.filters.verdict && quiz.filters.verdict.ok).toBe(true);
    expect(quiz.isJudgeLocked(q)).toBe(true);
  });

  it('isWrongCollection 与 useWrongSort 策略与 store/render 表现一致', async () => {
    await prepareCollection(quiz, policy);
    expect(quiz.isWrongCollection).toBe(policy.isWrongCollection);
    const ctx = contextView(quiz.st, 'quiz', '', null);
    if (policy.useWrongSort) {
      expect(ctx.filter).toContain('按题号顺序');
    } else {
      expect(ctx.filter).not.toContain('按题号顺序');
    }
  });
});

describe.each(KEEP_ON_ACTION_POLICIES.map(p => [p.key, p]))('集合 [%s] 会话保留契约（keepOnAction=true）', (_key, policy) => {
  it('做对单选后保留可回看，模拟刷新清空会话保留后移出', async () => {
    const filters = useFiltersStore();
    await prepareCollection(quiz, policy, { onlySingle: true });
    const q1 = quiz.currentQuestion;
    const q2 = quiz.poolList[1];
    expect(q1 && q2).toBeTruthy();

    quiz.judge(q1.answerLetters.split(''));
    expect(filters.sessionKeptHas(quiz.activeKey, q1.id)).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(q1.id);

    // 翻到下一题再退回，当前会话内仍可回看。
    quiz.next();
    await whenIdle();
    expect(quiz.currentQuestion.id).toBe(q2.id);
    quiz.prev();
    await whenIdle();
    expect(quiz.currentQuestion.id).toBe(q1.id);

    // 模拟刷新：清空不持久化的 sessionKept 并重新拉取集合。
    filters.clearAllSessionKept();
    quiz.startBankReload();
    await whenIdle();
    expect(quiz.poolList.map(q => q.id)).not.toContain(q1.id);
  });

  it('手动标星后写入会话保留，当前会话内不瞬移', async () => {
    const filters = useFiltersStore();
    await prepareCollection(quiz, policy, { onlySingle: true });
    const q1 = quiz.currentQuestion;
    quiz.markStar(q1);
    expect(filters.sessionKeptHas(quiz.activeKey, q1.id)).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(q1.id);
  });

  it('简答题自评通过后写入会话保留并可回看', async () => {
    const filters = useFiltersStore();
    await prepareCollection(quiz, policy);
    const shortIdx = quiz.poolList.findIndex(q => q.type === 'short');
    expect(shortIdx).toBeGreaterThanOrEqual(0);
    const shortQ = quiz.poolList[shortIdx];
    quiz.st.idx = shortIdx;
    quiz.syncView();

    quiz.markByKey(true);
    expect(filters.sessionKeptHas(quiz.activeKey, shortQ.id)).toBe(true);
    expect(quiz.poolList.map(q => q.id)).toContain(shortQ.id);
  });
});

describe.each(END_PAGE_POLICIES.map(p => [p.key, p]))('集合 [%s] 结束页契约（endPageOnLastNext=true）', (_key, policy) => {
  it('最后一题再 next() 进入结束页，prev() 退回最后一题', async () => {
    const filters = useFiltersStore();
    await prepareCollection(quiz, policy, { onlySingle: true });
    const lastIdx = quiz.poolList.length - 1;
    const lastId = quiz.poolList[lastIdx].id;
    quiz.st.idx = lastIdx;
    quiz.syncView();

    quiz.next();
    await whenIdle();
    expect(filters.roundEnded).toBe(true);
    expect(quiz.roundFinished).toBe(true);
    expect(quiz.boxView.kind).toBe('done');

    quiz.prev();
    await whenIdle();
    expect(filters.roundEnded).toBe(false);
    expect(quiz.roundFinished).toBe(false);
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.currentQuestion.id).toBe(lastId);
  });
});

describe.each(NO_END_PAGE_POLICIES.map(p => [p.key, p]))('集合 [%s] 非结束页契约（endPageOnLastNext=false）', (_key, policy) => {
  it('最后一题再 next() 停留在末尾且不进入结束页', async () => {
    const filters = useFiltersStore();
    await prepareCollection(quiz, policy, { onlySingle: true });
    const lastIdx = quiz.poolList.length - 1;
    const lastId = quiz.poolList[lastIdx].id;
    quiz.st.idx = lastIdx;
    quiz.syncView();

    quiz.next();
    await whenIdle();
    expect(filters.roundEnded).toBe(false);
    expect(quiz.roundFinished).toBe(false);
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.currentQuestion.id).toBe(lastId);
  });
});

describe.each(ALL_POLICIES.map(p => [p.key, p]))('集合 [%s] 「再刷一轮」策略契约', (_key, policy) => {
  it('按 resetScope 预选范围，确认后跳转到 redoTarget 并保留 st.types', async () => {
    await prepareCollection(quiz, policy, { onlySingle: true });
    expect(quiz.st.types).toEqual(['single']);

    expect(quiz.openResetModal({ fromDone: true })).toBe(true);
    expect(quiz.resetScope).toBe(policy.resetScope);

    const ok = quiz.finalizeReset(false, false, quiz.resetScope);
    await whenIdle();
    expect(ok).toBe(true);
    expect(quiz.st.collection).toBe(policy.redoTarget);
    expect(quiz.st.types).toEqual(['single']);
    expect(quiz.st.idx).toBe(0);
    expect(useFiltersStore().roundEnded).toBe(false);
  });
});
