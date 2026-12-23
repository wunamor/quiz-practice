// 会话级筛选状态：关键词、知识点搜索、heldId、答案临时隐藏、判题反馈、筛选面板折叠、会话保留集。
import { defineStore } from 'pinia';
import { LS_PREFIX } from '../utils/constants.js';

// 会话保留集：`<key>:<id>`，故意不持久化（刷新后剩余题自然消失）。
const sessionKept = new Set();
let filterOpenKey = '';

export const useFiltersStore = defineStore('filters', {
  state: () => ({
    kw: '',
    pointSearch: '',
    heldId: 0,
    answerHiddenId: 0,
    filterOpen: false,
    // 判题即时反馈（旧模板 window.__v）：{id, ok, picked, ans, text?, mode?}
    verdict: null,
    restoreLastIdPending: false,
    anchorRestore: 0,
    summaryTotal: 0,
    // 会话保留集是普通 Set（不持久化），改动时自增该计数，让依赖它的 getter 重新求值。
    keptTick: 0,
  }),
  actions: {
    sessionKeptAdd(subjectKey, id) {
      if (subjectKey && Number.isInteger(id)) {
        sessionKept.add(`${subjectKey}:${id}`);
        this.keptTick += 1;
      }
    },
    sessionKeptHas(subjectKey, id) {
      return this.keptTick >= 0 && !!subjectKey && sessionKept.has(`${subjectKey}:${id}`);
    },
    clearSessionKeptFor(key) {
      const prefix = String(key || '') + ':';
      if (prefix === ':') return 0;
      let n = 0;
      Array.from(sessionKept).forEach(k => { if (String(k).startsWith(prefix)) { sessionKept.delete(k); n++; } });
      if (n) this.keptTick += 1;
      return n;
    },
    clearAllSessionKept() {
      const n = sessionKept.size;
      sessionKept.clear();
      if (n) this.keptTick += 1;
      return n;
    },
    resetPointSearch() { this.pointSearch = ''; },
    filterOpenKeyFor(key) { return LS_PREFIX + 'filter-open::' + key; },
    loadFilterOpen(key) {
      if (!key) return false;
      try { return localStorage.getItem(LS_PREFIX + 'filter-open::' + key) === '1'; } catch (e) { return false; }
    },
    saveFilterOpen(open, key) {
      const k = key || filterOpenKey;
      if (!k) return;
      try { localStorage.setItem(LS_PREFIX + 'filter-open::' + k, open ? '1' : '0'); } catch (e) { /* 忽略 */ }
    },
    setFilterOpen(open, opts) {
      opts = opts || {};
      filterOpenKey = opts.key || filterOpenKey;
      this.filterOpen = !!open;
      if (opts.persist !== false) this.saveFilterOpen(this.filterOpen, filterOpenKey);
      return this.filterOpen;
    },
    clearTransient() {
      this.verdict = null;
      this.heldId = 0;
      this.answerHiddenId = 0;
    },
  },
});
