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
    // 剩余题 / 剩余错题在最后一题继续下一题后显式进入结束页的会话态；不持久化，改筛选/重置等路径复位。
    roundEnded: false,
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
    // 列出某科目当前会话保留的题号：错题集合查询需把这些题继续作为显式 ids 补回。
    sessionKeptIdsFor(subjectKey) {
      if (!subjectKey || this.keptTick < 0) return [];
      const prefix = `${subjectKey}:`;
      const out = [];
      sessionKept.forEach(k => {
        const raw = String(k);
        if (!raw.startsWith(prefix)) return;
        const id = Number(raw.slice(prefix.length));
        if (Number.isInteger(id) && id > 0) out.push(id);
      });
      return out.sort((a, b) => a - b);
    },
    // 按题号剔除会话保留项：仅重刷错题集时只释放错题相关的保留态，不影响普通剩余题。
    clearSessionKeptIds(subjectKey, ids) {
      if (!subjectKey || !Array.isArray(ids) || !ids.length) return 0;
      let n = 0;
      ids.forEach(id => {
        if (sessionKept.delete(`${subjectKey}:${id}`)) n++;
      });
      if (n) this.keptTick += 1;
      return n;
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
      this.roundEnded = false;
    },
  },
});
