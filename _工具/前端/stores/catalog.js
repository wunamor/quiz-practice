// 科目目录与每科运行时注册表：localStorage 适配器、滚动快照仓库、旧键迁移。
import { defineStore } from 'pinia';
import { readRuntimeConfig } from '../utils/runtime.js';
import { LEGACY_SHARED_KEY, LS_PREFIX } from '../utils/constants.js';
import { QuizLocal } from '../utils/storage/local.js';
import { QuizCore } from '../utils/storage/core.js';

// 运行时注册表放在模块级：保存 adapter / snaps 等非响应式资源，键为科目 key。
const runtimes = new Map();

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
      this.subjects = cfg.subjects;
      this.apiBase = cfg.apiBase;
      this.rawUiConfig = cfg.uiConfig;
      if (!this.activeKey) this.activeKey = this.subjects[0] ? this.subjects[0].key : '';
      this.ready = true;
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

export function resetRuntimesForTest() { runtimes.clear(); }
