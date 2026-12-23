// 测试夹具：每个用例一套干净的 pinia + 假后端 + 运行时配置。
import { createPinia, setActivePinia } from 'pinia';
import { setRuntimeConfig } from '../../utils/runtime.js';
import { setApiAdapter } from '../../apis/index.js';
import { resetRuntimesForTest } from '../../stores/catalog.js';
import { resetCloudForTest } from '../../stores/cloud.js';
import { resetQuizModuleForTest } from '../../stores/quiz.js';
import { createFakeApi } from './fakeApi.js';

export const DEFAULT_SUBJECT = { key: 'test', name: '测试科目', questionCount: 70, status: 'active', counts: { single: 66, multi: 1, judge: 1, short: 2 } };

export function setupApp(opts = {}) {
  localStorage.clear();
  const api = createFakeApi(opts);
  const previousFetch = globalThis.fetch;
  globalThis.fetch = api.fetchImpl;
  setApiAdapter(null);
  setRuntimeConfig({
    subjects: opts.subjects || [Object.assign({}, DEFAULT_SUBJECT, opts.subject || {})],
    apiBase: '/api/cloud',
    uiConfig: opts.uiConfig || { compact: true, modules: {}, compactModules: {} },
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

// 等 Promise 链与 Vue 渲染都跑完（题库首屏、标签、自动跳题的 setTimeout）。
export async function settle(times = 6) {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < times; i++) await Promise.resolve();
}
