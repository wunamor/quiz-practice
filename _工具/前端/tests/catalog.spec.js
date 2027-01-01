// B1 动态科目目录回归：config.js 不含 subjects 时启动从 GET /api/cloud/subjects 拉取，
// 覆盖正常加载、过滤无效/planned/0题科目、URL/last-subject 恢复、失败错误卡与重试恢复、空列表提示。
import { afterEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { setApiAdapter } from '../apis/index.js';
import { LAST_SUBJECT_KEY } from '../utils/constants.js';
import { setRuntimeConfig } from '../utils/runtime.js';
import { resetRuntimesForTest, useCatalogStore } from '../stores/catalog.js';
import { resetCloudForTest } from '../stores/cloud.js';
import { resetQuizModuleForTest, useQuizStore } from '../stores/quiz.js';
import { useViewStore } from '../stores/view.js';
import { createFakeApi } from './helpers/fakeApi.js';
import { settle } from './helpers/harness.js';

function setupEmptyConfig(apiOpts = {}) {
  localStorage.clear();
  window.history.replaceState({}, '', '/quiz/');
  const api = createFakeApi(apiOpts);
  const previousFetch = globalThis.fetch;
  globalThis.fetch = api.fetchImpl;
  setApiAdapter(null);
  setRuntimeConfig({
    subjects: [],
    apiBase: '/api/cloud',
    uiConfig: { compact: true, modules: {}, compactModules: {} },
  });
  setActivePinia(createPinia());
  resetRuntimesForTest();
  resetCloudForTest();
  resetQuizModuleForTest();
  return {
    api,
    restore() {
      globalThis.fetch = previousFetch;
      setApiAdapter(null);
    },
  };
}

let env = null;
afterEach(() => {
  if (env) { env.restore(); env = null; }
  window.history.replaceState({}, '', '/quiz/');
});

describe('B1 动态加载科目目录', () => {
  it('config.js 无 subjects 时启动会请求 /api/cloud/subjects 并过滤 planned 与 0 题科目', async () => {
    env = setupEmptyConfig({
      subjects: [
        { key: 'bigdata', name: '大数据分析', status: 'active', questionCount: 70, counts: { single: 66, multi: 1, judge: 1, short: 2 } },
        { key: 'ai', name: '人工智能', status: 'planned', questionCount: 10 },
        { key: 'empty', name: '空科目', status: 'active', questionCount: 0 },
        { key: 'mysql', name: 'MySQL数据库', status: 'active', questionCount: 70, counts: { single: 66, multi: 1, judge: 1, short: 2 } },
      ],
    });
    const quiz = useQuizStore();
    const catalog = useCatalogStore();
    await quiz.bootstrap();
    await settle();

    expect(env.api.methodOf('/subjects').length).toBe(1);
    expect(catalog.subjects.map(s => s.key)).toEqual(['bigdata', 'mysql']);
    expect(catalog.activeKey).toBe('bigdata');
    expect(catalog.subjectsLoaded).toBe(true);
    expect(catalog.subjectsError).toBe('');
    expect(quiz.initialized).toBe(true);
  });

  it('动态加载后仍按 ?subject= 或 last-subject 选择初始科目', async () => {
    env = setupEmptyConfig({
      subjects: [
        { key: 'bigdata', name: '大数据分析', status: 'active', questionCount: 70 },
        { key: 'mysql', name: 'MySQL数据库', status: 'active', questionCount: 70 },
      ],
    });
    localStorage.setItem(LAST_SUBJECT_KEY, 'mysql');
    const quiz = useQuizStore();
    await quiz.bootstrap();
    await settle();
    expect(useCatalogStore().activeKey).toBe('mysql');

    env.restore();
    env = setupEmptyConfig({
      subjects: [
        { key: 'bigdata', name: '大数据分析', status: 'active', questionCount: 70 },
        { key: 'mysql', name: 'MySQL数据库', status: 'active', questionCount: 70 },
      ],
    });
    window.history.replaceState({}, '', '/quiz/?subject=bigdata');
    localStorage.setItem(LAST_SUBJECT_KEY, 'mysql');
    await useQuizStore().bootstrap();
    await settle();
    expect(useCatalogStore().activeKey).toBe('bigdata');
  });

  it('/subjects 请求失败时渲染错误卡，点击重试可恢复加载并切到首科', async () => {
    env = setupEmptyConfig({
      rejectSubjects: { status: 503, message: '云端维护中' },
      subjects: [
        { key: 'xi-econ', name: '习近平经济思想概论', status: 'active', questionCount: 70 },
      ],
    });
    const quiz = useQuizStore();
    const catalog = useCatalogStore();
    const view = useViewStore();

    await quiz.bootstrap();
    await settle();
    expect(catalog.subjectsError).toBe('云端维护中');
    expect(view.boxView.kind).toBe('bankError');
    expect(view.boxView.message).toBe('云端维护中');

    env.api.state.rejectSubjects = null;
    await quiz.retryBank();
    await settle();

    expect(env.api.methodOf('/subjects').length).toBe(2);
    expect(catalog.subjectsError).toBe('');
    expect(catalog.activeKey).toBe('xi-econ');
    expect(catalog.subjects.map(s => s.key)).toEqual(['xi-econ']);
  });

  it('/subjects 返回空数组时显示暂无已开放科目状态卡', async () => {
    env = setupEmptyConfig({ subjects: [] });
    const quiz = useQuizStore();
    const view = useViewStore();
    await quiz.bootstrap();
    await settle();

    expect(view.boxView.kind).toBe('status');
    expect(view.boxView.message).toContain('没有已开放');
    expect(quiz.initialized).toBe(true);
  });
});
