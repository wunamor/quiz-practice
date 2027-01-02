// 考纲标签目录、章节/知识点筛选与统计口径。从 quiz.js 拆出的 Phase 5。
//
// 边界：本 store 只持有「标签目录数据」（state + getters）与「标签筛选操作」（actions）。
// 需要保存 / 重绘 / 重置视图时一律通过 quizHost 回调核心，保持 quiz → tags 单向静态依赖，
// 不反向 import quiz.js，避免出现核心 ↔ 子 store 的循环依赖。
import { defineStore } from 'pinia';
import { getApiAdapter } from '../apis/index.js';
import {
  effectiveTagCatalog, groupTagPoints, normalizeTagCatalog, sanitizeTagState, selectedChaptersOf,
} from '../utils/quiz.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore } from './progress.js';
import { useFiltersStore } from './filters.js';
import { getQuizHost } from './quizHost.js';
import { matchesKeywords, tokenizeQuery } from '../utils/searchMatch.js';

// 非响应式资源：标签请求序号、AbortController 与在途 Promise（按科目 key 索引）。
let tagReqSeq = 0;
const tagAborts = new Map();
const tagPending = new Map();

export const useTagsStore = defineStore('tags', {
  state: () => ({
    tagCatalogs: {},
    // 标签请求在途计数：tagPending/tagAborts 是模块级非响应式资源，用它顶住 getter 失效（见 AGENTS 约定 5）。
    tagBusy: 0,
  }),
  getters: {
    // 叶子 store 只读引用：章节/知识点筛选依赖当前科目 runtime、进度状态与会话筛选态。
    active() { return useCatalogStore().activeRuntime; },
    activeKey() { return useCatalogStore().activeKey; },
    subject() { return useCatalogStore().activeSubject; },
    st() { return useProgressStore().st; },
    filters() { return useFiltersStore(); },
    effectiveTags(s) {
      const data = s.tagCatalogs[s.activeKey];
      return data ? effectiveTagCatalog(data) : null;
    },
    // 当前科目有效章节列表（筛选下拉与外部展示用）。
    chapters(s) {
      const eff = s.effectiveTags;
      return eff ? eff.chapters.map(c => ({ key: c.key, name: c.name || c.key })) : [];
    },
    // 当前已选章节 key 数组（兼容旧版 chapter 单值与新版 chapters 多选数组）。
    selectedChapters(s) {
      return selectedChaptersOf(s.st);
    },
    // 无有效章节目录的科目隐藏标签筛选区。
    tagFilterVisible(s) {
      const eff = s.effectiveTags;
      return !!(s.active && eff && eff.chapters.length);
    },
    // 知识点胶囊分组与计数，供筛选面板直接渲染。
    pointGroups(s) {
      const eff = s.effectiveTags;
      if (!eff) return { groups: [], allGroups: [], candidates: [], merged: false, totalSelected: 0, selectedGroups: 0, chByKey: new Map() };
      const chByKey = new Map(eff.chapters.map(c => [c.key, c.name || c.key]));
      const rawNeedle = s.filters.pointSearch || '';
      const needleTokens = tokenizeQuery(rawNeedle);
      const needle = needleTokens.join(' ');
      const selected = new Set(Array.isArray(s.st.points) ? s.st.points : []);
      const chList = selectedChaptersOf(s.st);
      const chSet = new Set(chList);
      const candidates = eff.points.filter(p => !chSet.size || chSet.has(p.chapter));
      const allGroups = groupTagPoints(candidates);
      const merged = allGroups.some(g => g.keys.length > 1);
      const groups = (needleTokens.length
        ? allGroups.filter(g => matchesKeywords(
          [g.name, ...g.chapters.map(ch => String(chByKey.get(ch) || ch || ''))],
          rawNeedle,
        ))
        : allGroups)
        .map(g => {
          const keys = g.keys.filter(k => candidates.some(p => p.key === k));
          const picked = keys.filter(k => selected.has(k)).length;
          return {
            name: g.name, keys, chapters: g.chapters, count: keys.length, picked,
            on: picked === keys.length, part: picked > 0 && picked < keys.length,
            chapterText: g.chapters.map(ch => chByKey.get(ch) || ch).filter(Boolean).join(' / '),
          };
        });
      const totalSelected = candidates.filter(p => selected.has(p.key)).length;
      const selectedGroups = groups.filter(g => g.on).length;
      return { groups, allGroups, candidates, merged, totalSelected, selectedGroups, chByKey, needle };
    },
    // 按章节聚合已练题数 / 正确数（只统计有效目录内、有作答记录的题）。
    chapterStats(s) {
      const eff = s.effectiveTags;
      if (!eff) return [];
      const attempts = s.st.attempts || {};
      const right = s.st.right || {};
      const counts = new Map();
      eff.chapters.forEach(ch => counts.set(ch.key, { total: 0, practiced: 0, correct: 0 }));
      Object.keys(eff.questions).forEach(id => {
        const q = eff.questions[id];
        const c = counts.get(q.chapter);
        if (!c) return;
        c.total += 1;
        const a = attempts[id];
        if (a && +a.total > 0) {
          c.practiced += 1;
          if (right[id]) c.correct += 1;
        }
      });
      return eff.chapters.map(ch => {
        const c = counts.get(ch.key) || { total: 0, practiced: 0, correct: 0 };
        return {
          key: ch.key, name: ch.name || ch.key, total: c.total, practiced: c.practiced, correct: c.correct,
          rate: c.practiced > 0 ? Math.round(c.correct / c.practiced * 100) : null,
        };
      });
    },
    // 统计弹窗顶部总览：无标签目录的科目退化为按科目题量 + 本地作答历史估算。
    statsOverview(s) {
      const stats = s.chapterStats;
      const attempts = s.st.attempts || {};
      const right = s.st.right || {};
      let total = 0, practiced = 0, correct = 0;
      if (stats.length) {
        stats.forEach(x => { total += x.total; practiced += x.practiced; correct += x.correct; });
      } else {
        // bank 在 quiz 核心，经宿主桥读取；宿主未绑定时只回落到科目声明题量。
        const host = getQuizHost();
        const bankTotal = host && typeof host.getBank === 'function' ? (host.getBank().total || 0) : 0;
        total = Math.max(Number(bankTotal) || 0, Number(s.subject && s.subject.questionCount) || 0);
        const eff = s.effectiveTags;
        const validIds = eff ? new Set(Object.keys(eff.questions)) : null;
        Object.keys(attempts).forEach(id => {
          const a = attempts[id];
          if (!(a && +a.total > 0)) return;
          if (validIds && validIds.size && !validIds.has(id)) return;
          practiced += 1;
          if (right[id]) correct += 1;
        });
      }
      return {
        total, practiced, correct,
        rate: practiced > 0 ? Math.round(correct / practiced * 100) : null,
        wrong: Object.keys(s.st.wrong || {}).length,
      };
    },
  },
  actions: {
    // 在途标签 Promise，供测试探针 pendingPromises 聚合、whenIdle 等待。
    pendingList() { return Array.from(tagPending.values()); },
    // 终止在途标签请求并作废旧回调（换科目 / 测试复位前调用）。
    cancelTagLoad() {
      tagAborts.forEach(c => { try { c.abort(); } catch (e) {} });
      tagAborts.clear();
      tagPending.clear();
      tagReqSeq += 1;
      this.tagBusy = 0;
    },
    // 按当前有效考纲目录清理存档里的章节/知识点筛选，清理后落盘并返回是否变化。
    sanitizeSubjectTagState(rt) {
      if (!rt) return false;
      const data = this.tagCatalogs[rt.key];
      if (!data) return false;
      const eff = effectiveTagCatalog(data);
      if (!eff) return false;
      const s = rt.st || this.st;
      const changed = sanitizeTagState(s, eff);
      if (changed) { try { rt.adapter.save(s); } catch (e) {} }
      return changed;
    },
    // 清理当前科目存档里的过期筛选。
    sanitizeActiveTags() { return this.sanitizeSubjectTagState(this.active); },
    // 拉取当前科目的标签目录（同科在途去重）；成功后清理过期筛选并按需落盘 / 重绘。
    startTagLoad() {
      const rt = this.active;
      if (!rt || this.tagCatalogs[rt.key]) return Promise.resolve();
      const api = getApiAdapter();
      if (!api || typeof fetch !== 'function') return Promise.resolve();
      if (tagPending.has(rt.key)) return tagPending.get(rt.key);
      const reqId = ++tagReqSeq;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (ctrl) tagAborts.set(rt.key, ctrl);
      this.tagBusy += 1;
      const p = api.getTags(rt.key, ctrl ? { signal: ctrl.signal } : undefined).then(data => {
        if (reqId === tagReqSeq) {
          tagAborts.delete(rt.key);
          tagPending.delete(rt.key);
          this.tagBusy = Math.max(0, this.tagBusy - 1);
        }
        if (reqId !== tagReqSeq || rt !== this.active) return;
        this.tagCatalogs[rt.key] = normalizeTagCatalog(data);
        const changed = this.sanitizeSubjectTagState(rt);
        if (changed && rt === this.active) {
          useProgressStore().setSt(rt.st);
          // 回灌宿主核心：清当前视图与题库窗口，再落盘并重绘。
          const host = getQuizHost();
          if (host) { host.resetView(); host.save(); }
        }
        // 标签目录到位后重绘：章节名、知识点胶囊与统计口径都依赖它。
        if (rt === this.active) {
          const host = getQuizHost();
          if (host) host.syncView();
        }
      }, () => {
        if (reqId !== tagReqSeq) return;
        tagAborts.delete(rt.key);
        tagPending.delete(rt.key);
        this.tagBusy = Math.max(0, this.tagBusy - 1);
      });
      tagPending.set(rt.key, p);
      return p;
    },
    // 清空知识点搜索词（不改变已选知识点）。
    resetPointSearch() {
      this.filters.pointSearch = '';
    },
    // 切换章节（多选）：空数组等价「全部章节」，自动剔除跨章已选知识点并重置视图 / 落盘 / 重绘。
    setChapters(values) {
      const eff = this.effectiveTags;
      const validSet = eff ? new Set(eff.chapters.map(c => c.key)) : null;
      const raw = Array.isArray(values) ? values : (values ? [values] : []);
      const next = Array.from(new Set(raw.filter(v => typeof v === 'string' && v && (!validSet || validSet.has(v)))));
      this.st.chapters = next;
      this.st.chapter = next.length === 1 ? next[0] : '';
      this.resetPointSearch();
      if (eff && next.length) {
        const chSet = new Set(next);
        const pointChapter = new Map(eff.points.map(p => [p.key, p.chapter]));
        this.st.points = (this.st.points || []).filter(k => chSet.has(pointChapter.get(k)));
      }
      const host = getQuizHost();
      if (host) { host.resetView(); host.save(); host.syncView(); }
    },
    // 兼容旧单值调用入口。
    setChapter(value) {
      this.setChapters(value ? [value] : []);
    },
    // 按知识点 key 列表整组选中 / 取消（仅保留当前选中章节内有效的 key），无实际变化返回 false。
    setPointsSelected(keys, add) {
      const eff = this.effectiveTags;
      const list = Array.isArray(keys) ? keys : [];
      if (!eff || !list.length) return false;
      const byKey = new Map(eff.points.map(p => [p.key, p]));
      const chSet = new Set(selectedChaptersOf(this.st));
      const targets = list.filter(k => {
        const p = byKey.get(k);
        return !!p && (!chSet.size || chSet.has(p.chapter));
      });
      if (!targets.length) return false;
      const cur = Array.isArray(this.st.points) ? this.st.points.slice() : [];
      const next = add ? cur.concat(targets.filter(k => cur.indexOf(k) < 0)) : cur.filter(k => targets.indexOf(k) < 0);
      if (next.join(',') === cur.join(',')) return false;
      this.st.points = next;
      const host = getQuizHost();
      if (host) { host.resetView(); host.save(); host.syncView(); }
      return true;
    },
    // 单个知识点胶囊开关。
    setPointSelected(key, add) { return this.setPointsSelected([key], add); },
    // 整批替换已选知识点列表（供知识点多选下拉使用，空数组=全部知识点）。
    setPoints(keys) {
      const eff = this.effectiveTags;
      if (!eff) return false;
      const byKey = new Map(eff.points.map(p => [p.key, p]));
      const chSet = new Set(selectedChaptersOf(this.st));
      const raw = Array.isArray(keys) ? keys : [];
      const next = Array.from(new Set(raw.filter(k => {
        if (typeof k !== 'string' || !k) return false;
        const p = byKey.get(k);
        return !!p && (!chSet.size || chSet.has(p.chapter));
      })));
      const cur = Array.isArray(this.st.points) ? this.st.points : [];
      if (next.length === cur.length && next.every((k, i) => k === cur[i])) return false;
      this.st.points = next;
      const host = getQuizHost();
      if (host) { host.resetView(); host.save(); host.syncView(); }
      return true;
    },
    // 同名知识点合并后的胶囊点击：整组已全选则取消，否则补齐整组。
    togglePointPill(raw) {
      const keys = String(raw == null ? '' : raw).split(',').map(s => s.trim()).filter(Boolean);
      if (!keys.length) return false;
      const selected = new Set(Array.isArray(this.st.points) ? this.st.points : []);
      const allOn = keys.every(k => selected.has(k));
      return this.setPointsSelected(keys, !allOn);
    },
  },
});

// 测试复位：作废在途标签请求与去重记录（响应式 tagCatalogs / tagBusy 随新建 pinia 自然复位）。
export function resetTagsForTest() {
  tagReqSeq = 0;
  tagAborts.clear();
  tagPending.clear();
}
