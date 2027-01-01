// 科目目录与每科运行时注册表：支持从 GET /api/cloud/subjects 动态加载（单一真源），
// 同时保留 window.__QUIZ_CONFIG__.subjects 作为本地测试或应急静态兜底。
import { defineStore } from 'pinia';
import { getApiAdapter } from '../apis/index.js';
import { canFetch, readRuntimeConfig } from '../utils/runtime.js';
import { LEGACY_SHARED_KEY, LS_PREFIX } from '../utils/constants.js';
import { QuizLocal } from '../utils/storage/local.js';
import { QuizCore } from '../utils/storage/core.js';

// 运行时注册表放在模块级：保存 adapter / snaps 等非响应式资源，键为科目 key。
const runtimes = new Map();
let pendingSubjectsPromise = null;

function normalizeActiveSubjects(list) {
  return (Array.isArray(list) ? list : []).filter(s => {
    if (!s || typeof s.key !== 'string' || !s.key) return false;
    if (s.status && s.status !== 'active') return false;
    if (typeof s.questionCount === 'number' && s.questionCount <= 0) return false;
    return true;
  });
}

export function lsKeyFor(subject) { return LS_PREFIX + subject.key; }

export function legacyLocalKeys(subject, catalog) {
  const keys = [LS_PREFIX + subject.name + ' · 期末刷题'];
  // 旧版生成器标题占位「期末考试 · 期末刷题」只属于最早的大数据分析。
  const first = catalog && catalog[0];
  if (subject.key === 'bigdata' || (first && subject.key === first.key)) keys.push(LEGACY_SHARED_KEY);
  return keys;
}

function copyStorageItem(storage, from, to) {
  if (!from || !to || from === to) return false;
  try {
    if (storage.getItem(to) != null) return false;
    const v = storage.getItem(from);
    if (v == null) return false;
    storage.setItem(to, v);
    return true;
  } catch (e) { return false; }
}

// 把旧单科页的中文标题存储键及对应 ::cloud 元数据复制到稳定 key；不删除旧键。
export function migrateLocalKeys(subject, storage, catalog) {
  const store = storage || localStorage;
  const target = lsKeyFor(subject);
  const moved = [];
  legacyLocalKeys(subject, catalog).forEach(oldKey => {
    if (copyStorageItem(store, oldKey, target)) moved.push(oldKey);
    if (copyStorageItem(store, oldKey + '::cloud', target + '::cloud')) moved.push(oldKey + '::cloud');
  });
  return moved;
}

export const useCatalogStore = defineStore('catalog', {
  state: () => ({
    subjects: [],
    activeKey: '',
    apiBase: '/api/cloud',
    rawUiConfig: { compact: true, modules: {}, compactModules: {} },
    ready: false,
    subjectsLoaded: false,
    subjectsLoading: false,
    subjectsError: '',
    // 运行时注册表是普通 Map（存 adapter / snaps 等非响应式资源）；
    // 新建科目运行时时自增该计数，驱动 activeRuntime 重新求值。
    runtimeTick: 0,
  }),
  getters: {
    activeSubject: s => s.subjects.find(x => x.key === s.activeKey) || null,
    activeRuntime(s) { return s.runtimeTick >= 0 ? (runtimes.get(s.activeKey) || null) : null; },
  },
  actions: {
    init() {
      const cfg = readRuntimeConfig();
      this.subjects = normalizeActiveSubjects(cfg.subjects);
      this.apiBase = cfg.apiBase;
      this.rawUiConfig = cfg.uiConfig;
      this.subjectsLoaded = this.subjects.length > 0;
      this.subjectsLoading = false;
      this.subjectsError = '';
      if (!this.activeKey) this.activeKey = this.subjects[0] ? this.subjects[0].key : '';
      this.ready = true;
    },
    // 从云端 GET /api/cloud/subjects 动态拉取 active 科目目录；
    // 若 runtime config 已注入非空 subjects（测试夹具或应急覆盖）且未传 force，直接复用避免多余请求。
    async loadSubjects(opts) {
      const force = !!(opts && opts.force);
      if (!force && this.subjects.length > 0) {
        this.subjectsLoaded = true;
        this.subjectsError = '';
        return this.subjects;
      }
      if (pendingSubjectsPromise) return pendingSubjectsPromise;
      if (!canFetch()) {
        this.subjectsError = '当前环境无法访问题库接口';
        this.subjectsLoaded = true;
        return [];
      }
      const api = getApiAdapter();
      if (!api || typeof api.getSubjects !== 'function') {
        this.subjectsError = '题库接口未就绪，请刷新重试';
        this.subjectsLoaded = true;
        return [];
      }
      this.subjectsLoading = true;
      this.subjectsError = '';
      pendingSubjectsPromise = Promise.resolve()
        .then(() => api.getSubjects())
        .then(data => {
          const list = normalizeActiveSubjects(data && data.subjects);
          this.subjects = list;
          this.subjectsError = '';
          this.subjectsLoaded = true;
          if (!this.subjects.some(s => s.key === this.activeKey)) {
            this.activeKey = list[0] ? list[0].key : '';
          }
          return list;
        })
        .catch(err => {
          this.subjectsError = (err && err.message) || '科目列表加载失败，请稍后重试';
          this.subjectsLoaded = true;
          return [];
        })
        .finally(() => {
          this.subjectsLoading = false;
          pendingSubjectsPromise = null;
        });
      return pendingSubjectsPromise;
    },
    findSubject(key) { return this.subjects.find(s => s.key === key) || null; },
    ensureRuntime(subject) {
      if (!subject) return null;
      if (runtimes.has(subject.key)) return runtimes.get(subject.key);
      migrateLocalKeys(subject, typeof localStorage !== 'undefined' ? localStorage : null, this.subjects);
      const lsKey = lsKeyFor(subject);
      const adapter = QuizLocal.createLocalAdapter(lsKey, localStorage);
      const snaps = typeof QuizCore.createSnapshotStore === 'function'
        ? QuizCore.createSnapshotStore(localStorage, lsKey) : null;
      const rt = { subject, key: subject.key, lsKey, adapter, snaps, st: QuizCore.normalizeState(adapter.load()) };
      runtimes.set(subject.key, rt);
      this.runtimeTick += 1;
      return rt;
    },
    runtimeOf(key) { return this.runtimeTick >= 0 ? (runtimes.get(key) || null) : null; },
    setActiveKey(key) { this.activeKey = key; },
  },
});

export function resetRuntimesForTest() {
  runtimes.clear();
  pendingSubjectsPromise = null;
}
