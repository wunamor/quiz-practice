// 题库查询、分页窗口与锚定恢复。从 quiz.js 拆出的 Phase 6。
//
// 边界：本 store 只持有「题库窗口数据」（state + getters）与「题库查询 / 分页 / 锚定恢复动作」。
// 需要保存 / 重绘 / 作废题号跳转缓存时一律通过 quizHost 回调核心，保持 quiz → bank 单向静态依赖，
// 不反向 import quiz.js，避免出现核心 ↔ 子 store 的循环依赖。
import { defineStore } from 'pinia';
import { getApiAdapter, getQuestionIndexPage } from '../apis/index.js';
import { INDEX_LIMIT, MAX_FILTER_IDS, PAGE_SIZE } from '../utils/constants.js';
import {
  anchorOffsetFor, friendlyBankError, normalizeIndexItem, normalizeQuestion,
  selectedChaptersOf, typeCountsKeyOf, typeCountsViewOf, typeGroup, wrongSortList,
} from '../utils/quiz.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore } from './progress.js';
import { useFiltersStore } from './filters.js';
import { useTagsStore } from './tags.js';
import { useUiStore } from './ui.js';
import { getQuizHost } from './quizHost.js';
import { getCollectionPolicy, matchesCollectionQuestion } from '../domain/collections.js';
import { matchesKeywords, tokenizeQuery } from '../utils/searchMatch.js';

// 随机顺序种子盐：刷新 / 测试复位时重生成，保证同一会话内多次重拉可复现、跨会话不撞车。
let sessionSalt = Date.now().toString(36) + Math.random().toString(36).slice(2);

// 一份干净的题库窗口态（换科目时整体替换）。
function freshBank() {
  return {
    items: [], total: 0, nextOffset: 0, hasMore: false, baseOffset: 0, bankVersion: 0,
    typeCounts: null, typeCountsKey: '', loadedOnce: false, loading: false, loadingMore: false, error: null, moreError: null,
    querySig: null, queryDesc: null, queryParams: null, needReload: true, reqId: 0,
  };
}

// 非响应式资源：AbortController 与在途 Promise。
let bankController = null;
let bankFirstPromise = null;
let bankMorePromise = null;
let bankWindowPromise = null;

function setBank(store, patch) { Object.assign(store.bank, patch); }
function cloneParams(p) { return p ? Object.assign({}, p) : null; }

export const useBankStore = defineStore('bank', {
  state: () => ({
    bank: freshBank(),
  }),
  getters: {
    // 叶子 store 只读引用：题库窗口依赖当前科目 runtime、进度状态与会话筛选态。
    active() { return useCatalogStore().activeRuntime; },
    activeKey() { return useCatalogStore().activeKey; },
    subject() { return useCatalogStore().activeSubject; },
    st() { return useProgressStore().st; },
    filters() { return useFiltersStore(); },
    poolList(s) {
      const st = s.st;
      let a = s.bank.items.slice();
      if (st.types.length) a = a.filter(q => st.types.includes(typeGroup(q)));
      const chapters = selectedChaptersOf(st);
      if (chapters.length) a = a.filter(q => chapters.includes(q.chapter));
      if (st.points && st.points.length) {
        const sel = st.points;
        a = a.filter(q => Array.isArray(q.points) && q.points.some(k => sel.includes(k)));
      }
      if (st.collection !== 'all') {
        const policy = getCollectionPolicy(st.collection);
        a = a.filter(q => {
          // 策略声明 keepOnAction 的动态集合把本会话保留的题继续留在池内，刷新或切集合后才过滤。
          const kept = policy.keepOnAction ? s.filters.sessionKeptHas(s.activeKey, q.id) : false;
          return matchesCollectionQuestion(policy, q, st, kept);
        });
      }
      const kw = s.filters.kw || '';
      if (tokenizeQuery(kw).length) a = a.filter(q => matchesKeywords(q.stem || '', kw));
      return a;
    },
    isDynamicCollection() { return getCollectionPolicy(this.st.collection).keepOnAction; },
    currentTypeCounts(s) { return typeCountsViewOf(s.bank, s.subject).counts; },
    typeCountsPending(s) { return typeCountsViewOf(s.bank, s.subject).pending; },
    summaryTotal(s) {
      if (s.bank.loadedOnce) return Math.max(0, Number(s.bank.total) || 0);
      if (s.filters.summaryTotal > 0) return s.filters.summaryTotal;
      return Math.max(0, Number(s.subject && s.subject.questionCount) || 0);
    },
  },
  actions: {
    // 显式写入口：供 quiz 核心替代直接写 bank 状态（切科 / 需重载标记）。
    markNeedReload() { this.bank.needReload = true; },
    // 切科时保留递增的请求序号，避免旧科目在途请求与重置后的 reqId 撞车。
    resetBankForSwitch() {
      const nextReqId = (this.bank.reqId || 0) + 1;
      this.bank = freshBank();
      this.bank.reqId = nextReqId;
    },
    // 供 quiz 的 next() / advanceAfterMore() 等待在途分页请求。
    getPendingLoadPromise() { return bankMorePromise || bankFirstPromise; },
    // 在途题库 Promise，供测试探针 pendingPromises 聚合、whenIdle 等待。
    pendingList() { return [bankFirstPromise, bankMorePromise, bankWindowPromise].filter(Boolean); },
    // 测试探针：当前题库窗口快照。
    bankState() {
      const b = this.bank;
      return {
        items: b.items.slice(), total: b.total, nextOffset: b.nextOffset, hasMore: b.hasMore,
        baseOffset: b.baseOffset, bankVersion: b.bankVersion,
        typeCounts: b.typeCounts ? Object.assign({}, b.typeCounts) : null,
        loadedOnce: b.loadedOnce, loading: b.loading, loadingMore: b.loadingMore,
        error: b.error, moreError: b.moreError, query: b.queryDesc, params: b.queryParams, querySig: b.querySig,
      };
    },

    // ---------- 集合口径与错题排序 ----------
    masteredIds() {
      return Object.keys(this.st.right || {}).map(Number).filter(id => Number.isInteger(id) && id > 0 && this.st.right[id]);
    },
    remainExcludeIds() {
      const ids = new Set(this.masteredIds());
      Object.keys(this.st.wrong || {}).forEach(k => {
        const id = Number(k);
        if (Number.isInteger(id) && id > 0 && this.st.wrong[k]) ids.add(id);
      });
      return Array.from(ids).sort((a, b) => a - b);
    },
    remainExcludeForQuery() {
      const key = this.activeKey;
      return this.remainExcludeIds().filter(id => !this.filters.sessionKeptHas(key, id));
    },
    wrongIdsFor(collection) {
      const key = this.activeKey;
      const policy = getCollectionPolicy(collection);
      const ids = new Set();
      Object.keys(this.st.wrong || {}).map(Number).forEach(id => {
        if (!Number.isInteger(id) || id <= 0 || !this.st.wrong[id]) return;
        if (policy.excludeMastered && this.st.right[id]) return;
        ids.add(id);
      });
      // 本会话刚做对/标记掌握而被移出错题集的题仍按显式 ids 保留，直到刷新、切集合或重置。
      this.filters.sessionKeptIdsFor(key).forEach(id => ids.add(id));
      return wrongSortList(Array.from(ids).map(id => ({ id })), this.st.wrongSort, this.st).map(q => q.id);
    },
    sortWrongIds(ids) { return wrongSortList(ids.map(id => ({ id })), this.st.wrongSort, this.st).map(q => q.id); },

    // ---------- 题库查询与分页窗口 ----------
    buildBankQuery() {
      const key = this.activeKey;
      const st = this.st;
      const coll = st.collection;
      const policy = getCollectionPolicy(coll);
      const chapters = selectedChaptersOf(st).slice().sort();
      const chapter = chapters.length === 1 ? chapters[0] : '';
      const rawPoints = Array.isArray(st.points) ? st.points.slice().sort() : [];
      // 后端 /questions 仅接受单值 chapter，多章节时用有效目录中对应章节的全部 points 做 OR 查询，保持 100% 后端兼容。
      let queryPoints = rawPoints;
      if (chapters.length > 1) {
        const eff = useTagsStore().effectiveTags;
        if (eff && Array.isArray(eff.points)) {
          const chSet = new Set(chapters);
          const chPts = eff.points.filter(p => chSet.has(p.chapter)).map(p => p.key);
          queryPoints = rawPoints.length
            ? rawPoints.filter(k => chPts.includes(k))
            : Array.from(new Set(chPts)).sort();
        }
      }
      const desc = {
        subjectKey: key, collection: coll, types: (st.types || []).slice().sort(),
        kw: this.filters.kw || '', chapter, chapters, points: rawPoints,
        order: st.order === 'rand' ? 'rand' : 'seq', seed: '', ids: [], exclude: [], hot: policy.queryMode === 'hot',
        empty: false, emptyReason: '', limit: PAGE_SIZE,
      };
      const params = { limit: PAGE_SIZE };
      if (desc.types.length) params.types = desc.types.join(',');
      if (desc.kw) params.kw = desc.kw;
      if (chapters.length === 1) params.chapter = chapters[0];
      if (queryPoints.length) params.points = queryPoints.join(',');
      if (policy.isWrongCollection) {
        const ids = this.wrongIdsFor(coll);
        desc.ids = ids;
        if (!ids.length) {
          desc.empty = true; desc.emptyReason = coll;
          desc.sig = JSON.stringify([key, coll, desc.types, desc.kw, chapters, desc.points, 'empty', ids, PAGE_SIZE]);
          return { params: null, desc };
        }
        params.ids = ids.slice(0, MAX_FILTER_IDS).map(id => `${key}:${id}`).join(',');
        if (desc.order === 'rand') {
          desc.seed = `${key}:${st.shuffleNonce || 0}:${sessionSalt}`;
          params.order = 'rand'; params.seed = desc.seed;
        } else {
          desc.order = 'ids'; params.order = 'ids';
        }
      } else {
        if (policy.queryMode === 'exclude') {
          const excl = this.remainExcludeForQuery();
          desc.exclude = excl;
          if (excl.length) params.exclude = excl.slice(0, MAX_FILTER_IDS).map(id => `${key}:${id}`).join(',');
        }
        if (policy.queryMode === 'hot') params.hot = 1;
        if (desc.order === 'rand') {
          desc.seed = `${key}:${st.shuffleNonce || 0}:${sessionSalt}`;
          params.order = 'rand'; params.seed = desc.seed;
        } else params.order = 'seq';
      }
      desc.sig = JSON.stringify([key, coll, desc.types, desc.kw, chapters, desc.points, desc.order, desc.seed, desc.ids, desc.exclude, desc.hot, PAGE_SIZE]);
      return { params, desc };
    },
    cancelBankLoad() {
      this.bank.reqId += 1;
      if (bankController) { try { bankController.abort(); } catch (e) {} bankController = null; }
      bankFirstPromise = null; bankMorePromise = null; bankWindowPromise = null;
      setBank(this, { loading: false, loadingMore: false });
    },
    ensureBankLoaded() {
      if (!this.active) return;
      if (this.bank.needReload || !this.bank.querySig) this.startBankReload();
    },
    // 消费「首次加载需按 lastId 恢复」标记：随机顺序每次重载都是新的 retRanList，
    // 刷新/切回时直接回到第 1 题（下标 0）；顺序模式仍允许按 lastId 恢复。
    consumeRestoreLastId(desc) {
      const pending = this.filters.restoreLastIdPending;
      this.filters.restoreLastIdPending = false;
      if (!pending) return false;
      if (desc && desc.order === 'rand') {
        this.st.idx = 0;
        return false;
      }
      return true;
    },
    startBankReload() {
      this.cancelBankLoad();
      this.filters.anchorRestore = 0;
      {
        const host = getQuizHost();
        if (host) host.invalidateJumpIndex();
      }
      const rt = this.active;
      if (!rt) return Promise.resolve();
      const built = this.buildBankQuery();
      const myReq = this.bank.reqId;
      const wantLastId = this.consumeRestoreLastId(built.desc);
      const bank = this.bank;
      bank.needReload = false;
      bank.queryDesc = built.desc;
      bank.querySig = built.desc.sig;
      bank.queryParams = built.params;
      const countKey = typeCountsKeyOf(built.desc);
      const keepCounts = !!(bank.typeCounts && bank.typeCountsKey === countKey);
      Object.assign(bank, {
        items: [], total: 0, nextOffset: 0, hasMore: false, baseOffset: 0,
        typeCounts: keepCounts ? bank.typeCounts : null,
        typeCountsKey: keepCounts ? countKey : '',
        error: null, moreError: null, loadedOnce: false, loading: false, loadingMore: false,
      });
      bankFirstPromise = null; bankMorePromise = null;
      if (built.desc.empty || !built.params) {
        bank.typeCounts = { single: 0, multi: 0, judge: 0, short: 0 };
        bank.typeCountsKey = countKey;
        bank.loadedOnce = true;
        this.filters.summaryTotal = 0;
        const host = getQuizHost();
        if (host) host.syncView();
        return Promise.resolve();
      }
      const api = getApiAdapter();
      if (!api || typeof fetch !== 'function') {
        bank.loadedOnce = true;
        bank.error = { message: '当前环境无法访问题库接口' };
        const host = getQuizHost();
        if (host) host.syncView();
        return Promise.resolve();
      }
      bank.loading = true;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      bankController = ctrl;
      const query = Object.assign({}, built.params, { offset: 0 });
      const p = api.getQuestions(rt.key, query, ctrl ? { signal: ctrl.signal } : undefined).then(async data => {
        if (myReq !== this.bank.reqId || rt !== this.active) return;
        this.applyBankPage(data, true, query);
        await this.restoreStoredIdx(rt, wantLastId);
        if (rt !== this.active) return;
        const host = getQuizHost();
        if (host) host.syncView();
        this.maybePrefetch();
      }, err => {
        if (myReq !== this.bank.reqId || rt !== this.active) return;
        if (err && err.name === 'AbortError') return;
        if (wantLastId) this.filters.restoreLastIdPending = true;
        setBank(this, { loading: false, loadedOnce: true, error: { message: friendlyBankError(err) } });
        const host = getQuizHost();
        if (host) host.syncView();
      });
      bankFirstPromise = p;
      return p;
    },
    applyBankPage(data, replace, query) {
      const key = this.activeKey;
      const items = (data && Array.isArray(data.items) ? data.items : [])
        .map(q => normalizeQuestion(q, key)).filter(q => Number.isInteger(q.id));
      const ver = Number(data && data.version);
      if (Number.isFinite(ver)) this.bank.bankVersion = ver;
      const tc = data && data.typeCounts;
      if (tc && typeof tc === 'object' && !Array.isArray(tc)) {
        this.bank.typeCounts = {
          single: Math.max(0, Number(tc.single) || 0), multi: Math.max(0, Number(tc.multi) || 0),
          judge: Math.max(0, Number(tc.judge) || 0), short: Math.max(0, Number(tc.short) || 0),
        };
        this.bank.typeCountsKey = typeCountsKeyOf(this.bank.queryDesc);
      }
      if (replace) {
        this.bank.baseOffset = Math.max(0, Number(query && query.offset) || 0);
        this.bank.items = [];
      }
      const seen = new Set(this.bank.items.map(q => q.id));
      items.forEach(q => { if (!seen.has(q.id)) { seen.add(q.id); this.bank.items.push(q); } });
      const total = Number(data && data.total);
      this.bank.total = Number.isFinite(total) ? Math.max(0, total) : this.bank.items.length;
      const appendedEnd = this.bank.baseOffset + this.bank.items.length;
      const nextOffset = Number(data && data.nextOffset);
      this.bank.nextOffset = Number.isFinite(nextOffset) ? Math.max(0, nextOffset) : appendedEnd;
      this.bank.hasMore = data && data.hasMore !== undefined ? !!data.hasMore : (appendedEnd < this.bank.total);
      this.filters.summaryTotal = this.bank.total;
      this.bank.loading = false;
      this.bank.loadingMore = false;
      this.bank.loadedOnce = true;
      this.bank.error = null;
      this.bank.moreError = null;
    },
    loadMore() {
      const rt = this.active;
      const api = getApiAdapter();
      const bank = this.bank;
      if (!rt || !api || typeof fetch !== 'function') return Promise.resolve();
      if (bank.loading || bank.loadingMore || !bank.hasMore || !bank.loadedOnce || bank.error || bank.moreError) {
        return bankMorePromise || bankFirstPromise || Promise.resolve();
      }
      if (!bank.queryParams) return Promise.resolve();
      const myReq = bank.reqId;
      const query = Object.assign({}, bank.queryParams, { offset: bank.baseOffset + bank.items.length });
      bank.loadingMore = true;
      bank.moreError = null;
      const p = api.getQuestions(rt.key, query, bankController ? { signal: bankController.signal } : undefined).then(data => {
        if (myReq !== this.bank.reqId || rt !== this.active) return;
        this.applyBankPage(data, false, query);
        const host = getQuizHost();
        if (host) host.syncView();
        this.maybePrefetch();
      }, err => {
        if (myReq !== this.bank.reqId || rt !== this.active) return;
        if (err && err.name === 'AbortError') return;
        setBank(this, { loadingMore: false, moreError: { message: friendlyBankError(err) } });
      });
      bankMorePromise = p;
      return p;
    },
    maybePrefetch() {
      const b = this.bank;
      if (!this.active || !b.hasMore || b.loading || b.loadingMore || b.moreError || !b.loadedOnce) return false;
      if (this.st.mode === 'exam') return false;
      const a = this.poolList;
      if (!a.length) return false;
      const threshold = Math.floor(a.length * 0.65);
      const remaining = a.length - 1 - this.st.idx;
      if (this.st.idx >= threshold || remaining <= 8) { this.loadMore(); return true; }
      return false;
    },
    async ensureWindowAt(globalIdx, totalHint) {
      const rt = this.active;
      const api = getApiAdapter();
      const bank = this.bank;
      if (!rt || !api || typeof fetch !== 'function' || !bank.queryParams) return false;
      if (globalIdx >= bank.baseOffset && globalIdx < bank.baseOffset + bank.items.length) return true;
      if (bankWindowPromise) return bankWindowPromise;
      const myReq = ++bank.reqId;
      if (bankController) { try { bankController.abort(); } catch (e) {} }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      bankController = ctrl;
      bank.loading = true;
      const query = Object.assign({}, bank.queryParams, { offset: anchorOffsetFor(globalIdx, totalHint || bank.total) });
      const p = (async () => {
        try {
          const data = await api.getQuestions(rt.key, query, ctrl ? { signal: ctrl.signal } : undefined);
          if (myReq !== this.bank.reqId || rt !== this.active) return false;
          this.applyBankPage(data, true, query);
          const host = getQuizHost();
          if (host) host.syncView();
          return globalIdx >= this.bank.baseOffset && globalIdx < this.bank.baseOffset + this.bank.items.length;
        } catch (err) {
          if (myReq !== this.bank.reqId || rt !== this.active) return false;
          if (err && err.name === 'AbortError') return false;
          this.bank.loading = false;
          return false;
        } finally {
          if (myReq === this.bank.reqId) bankWindowPromise = null;
        }
      })();
      bankWindowPromise = p;
      return p;
    },
    retryBank() {
      this.markNeedReload();
      this.startBankReload();
      const host = getQuizHost();
      if (host) host.syncView();
    },
    retryMore() {
      this.bank.moreError = null;
      this.loadMore();
      const host = getQuizHost();
      if (host) host.syncView();
    },
    async fetchQuestionsByIds(ids) {
      const api = getApiAdapter();
      const rt = this.active;
      if (!Array.isArray(ids) || !ids.length || !rt || !api) return [];
      const out = [];
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const data = await api.getQuestions(rt.key, {
          ids: chunk.map(id => `${rt.key}:${id}`).join(','), order: 'ids', limit: chunk.length, offset: 0,
        });
        const byId = new Map((data && Array.isArray(data.items) ? data.items : [])
          .map(q => normalizeQuestion(q, rt.key)).map(q => [q.id, q]));
        chunk.forEach(id => { if (byId.has(id)) out.push(byId.get(id)); });
      }
      return out;
    },

    // ---------- 锚定恢复（按 lastId / 旧下标定位） ----------
    async findIndexEntry(rt, params, targetId, keepItems) {
      const out = [];
      let total = 0;
      for (let offset = 0; ; offset += INDEX_LIMIT) {
        const data = await getQuestionIndexPage(rt.key, Object.assign({}, params, { offset, limit: INDEX_LIMIT }));
        if (rt !== this.active) return null;
        const items = (data && Array.isArray(data.items) ? data.items : [])
          .map(normalizeIndexItem).filter(it => Number.isInteger(it.id) && it.id > 0);
        const t = Number(data && data.total);
        if (Number.isFinite(t)) total = t;
        if (keepItems) items.forEach(it => out.push(it));
        const at = items.findIndex(it => it.id === targetId);
        if (at >= 0) return { found: true, index: offset + at, total: Math.max(total, offset + items.length), items: out };
        if (!data || !data.hasMore || !items.length) break;
      }
      return { found: false, index: -1, total: Math.max(total, out.length), items: out };
    },
    async focusIndexEntry(rt, hit) {
      if (hit.index >= this.bank.baseOffset && hit.index < this.bank.baseOffset + this.bank.items.length) {
        this.st.idx = hit.index - this.bank.baseOffset;
        const host = getQuizHost();
        if (host) host.saveLocalOnly();
        return true;
      }
      const loaded = await this.ensureWindowAt(hit.index, hit.total);
      if (!loaded || rt !== this.active) return false;
      this.st.idx = Math.max(0, Math.min(hit.index - this.bank.baseOffset, this.poolList.length - 1));
      const host = getQuizHost();
      if (host) host.saveLocalOnly();
      return true;
    },
    async restoreRemainAfterGone(rt, lastId, params) {
      const baseParams = Object.assign({}, params);
      delete baseParams.exclude; delete baseParams.seed;
      baseParams.order = 'seq';
      const base = await this.findIndexEntry(rt, baseParams, lastId, true);
      if (!base || !base.found || rt !== this.active) return false;
      const posOf = new Map(base.items.map((it, i) => [it.id, i]));
      const lastPos = posOf.get(lastId);
      const cur = await this.findIndexEntry(rt, params, -1, true);
      if (!cur || rt !== this.active) return false;
      const targetAt = cur.items.findIndex(it => (posOf.get(it.id) || -1) > lastPos);
      const target = targetAt >= 0 ? targetAt : Math.max(0, cur.items.length - 1);
      if (!cur.items.length) return false;
      const ok = await this.focusIndexEntry(rt, { found: true, index: target, total: cur.total });
      if (ok) useUiStore().showToast('上次题目已离开「剩余题」，已定位到其后一题', 'ok');
      return ok;
    },
    async restoreFromLastId(rt, lastId) {
      const params = cloneParams(this.bank.queryParams);
      delete params.limit; delete params.offset;
      try {
        const hit = await this.findIndexEntry(rt, params, lastId, false);
        if (!hit || rt !== this.active) return false;
        if (hit.found) return await this.focusIndexEntry(rt, hit);
        if (getCollectionPolicy(this.st.collection).restoreRemainOnMissing) return await this.restoreRemainAfterGone(rt, lastId, params);
      } catch (e) { return false; }
      return false;
    },
    async restoreLegacyIdx(rt) {
      if (rt !== this.active || this.bank.error || this.isDynamicCollection || !this.bank.queryParams) return;
      const g = this.st.idx;
      if (g < this.bank.items.length) return;
      const shrunk = g >= this.bank.total;
      const target = shrunk ? this.bank.total - 1 : g;
      if (target < 0) return;
      if (!shrunk && !this.bank.hasMore) return;
      this.filters.anchorRestore = g;
      const loaded = await this.ensureWindowAt(target);
      if (this.filters.anchorRestore !== g) return;
      this.filters.anchorRestore = 0;
      if (loaded) {
        this.st.idx = Math.max(0, Math.min(target - this.bank.baseOffset, this.poolList.length - 1));
        const host = getQuizHost();
        if (host) host.save();
        if (shrunk) useUiStore().showToast('存档题号超出当前题库（题目已删减），已跳到列表末尾', 'warn');
      } else if (!shrunk) {
        this.st.idx = Math.max(0, this.poolList.length - 1);
        const host = getQuizHost();
        if (host) host.save();
        useUiStore().showToast('存档位置对应的题目暂时取不到，已跳到当前可载入的末尾', 'warn');
      }
    },
    async restoreStoredIdx(rt, allowLastId) {
      if (rt !== this.active || this.bank.error || !this.bank.queryParams) return;
      if (allowLastId !== false && this.st.lastId > 0) {
        const ok = await this.restoreFromLastId(rt, this.st.lastId);
        if (rt !== this.active || ok || this.bank.error || !this.bank.queryParams) return;
      }
      await this.restoreLegacyIdx(rt);
    },
  },
});

// 测试复位：重生成随机排序盐，安全中止并清空在途 AbortController / Promise。
// 响应式 bank 随新建 pinia 自然复位，无需在此处理。
export function resetBankForTest() {
  sessionSalt = Math.random().toString(36).slice(2);
  if (bankController) { try { bankController.abort(); } catch (e) {} }
  bankController = null;
  bankFirstPromise = null; bankMorePromise = null; bankWindowPromise = null;
}
