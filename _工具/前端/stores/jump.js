// 题号跳转：全量题号索引拉取、网格分页 / 题型过滤 / 定位，以及按当前出场顺序下标跳转。
// 随机顺序下当前出场顺序就是 retRanList，因此网格题号、定位与跳转统一使用 retRanList 下标。
//
// 边界与依赖方向：
//   - 模考分支（modeIsExam / examList / examJumpEntries）直接 import useExamStore()，保持 quiz → jump → exam 单向、无静态环；
//   - 题库窗口与核心状态（bank 的 baseOffset/items/total/bankVersion/queryDesc/queryParams、poolList、
//     buildBankQuery、ensureWindowAt、save、syncView、focusEl）通过 quizHost 回调核心；
//   - jump 自己只持有「索引缓存 + 网格 UI 态」（jump state）与拉取用的模块级 Promise / reqId。
import { nextTick } from 'vue';
import { defineStore } from 'pinia';
import { getApiAdapter, getQuestionIndexPage } from '../apis/index.js';
import { INDEX_LIMIT, JUMP_PAGE_SIZE, TYPE_DEFS } from '../utils/constants.js';
import { friendlyBankError, normalizeIndexItem, selectedChaptersOf, typeGroup } from '../utils/quiz.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore } from './progress.js';
import { useFiltersStore } from './filters.js';
import { useUiStore } from './ui.js';
import { useCloudStore } from './cloud.js';
import { useExamStore } from './exam.js';
import { getQuizHost } from './quizHost.js';

// 非响应式资源：索引全量拉取的在途 Promise、请求序号与「同键在途去重」用的请求键。
let jumpReqId = 0;
let jumpPromise = null;
let jumpRequestedKey = '';

// 一份空的 jump 网格态（换科目 / 筛选变化 / 重拉前都会复位到这里）。
function freshJump() {
  return { key: '', items: [], total: 0, error: '', loading: false, types: [], page: 0 };
}

// 题型分组 key → 中文名（题型胶囊与说明行文案）。
function jumpTypeLabel(g) { return (TYPE_DEFS.find(x => x[0] === g) || [g, g])[1]; }

// 拼题号弹窗说明行：索引失败 / 加载中降级 / 本屏范围 / 生效筛选，口径与旧 jumpHtml 一致。
function jumpNoteText(ctx) {
  if (ctx.error) {
    return `题号索引加载失败：${ctx.error}。暂时只列出已载入的 ${ctx.entries.length} 个题号，关闭后重开可重试，不影响继续刷题。`;
  }
  if (!ctx.hasIndex && ctx.loading) {
    return `正在按当前筛选加载全量题号索引，暂时显示已载入的 ${ctx.entries.length} 个题号…`;
  }
  if (!ctx.hasIndex) return `当前列表共 ${ctx.entries.length} 题，点击题号直接跳转。`;
  let note;
  if (!ctx.entries.length) note = `当前筛选共 ${ctx.total} 题，没有可跳转的题号。`;
  else {
    const start = ctx.page * JUMP_PAGE_SIZE;
    const end = Math.min(start + JUMP_PAGE_SIZE, ctx.entries.length) - 1;
    note = `当前筛选共 ${ctx.total} 题，本屏显示题号 ${ctx.entries[start].pos + 1}–${ctx.entries[end].pos + 1}（第 ${ctx.page + 1}/${ctx.pages} 屏），点击题号直接跳转。`;
  }
  const parts = [];
  if (ctx.kw) parts.push(`关键词「${ctx.kw}」`);
  if (ctx.chapter) parts.push('章节：' + ctx.chapter);
  if (ctx.types.length) parts.push('题型：' + ctx.types.map(jumpTypeLabel).join('/'));
  if (parts.length) note += ' 生效筛选：' + parts.join(' · ') + '。';
  return note;
}

export const useJumpStore = defineStore('jump', {
  state: () => ({
    jump: freshJump(),
  }),
  getters: {
    st() { return useProgressStore().st; },
    filters() { return useFiltersStore(); },
    // 网格条目：优先用已拉取的全量索引（jump.items），否则回退当前题库窗口 poolList。
    // 两种来源的 pos 都是当前出场顺序的全局下标（随机模式即 retRanList 下标）。
    jumpEntries() {
      const host = getQuizHost();
      const j = this.jump;
      if (j.key && j.items.length) return j.items.map((it, i) => ({ pos: i, id: it.id, type: it.type || 'short' }));
      const poolList = host ? host.getPoolList() : [];
      const base = host ? (host.getBank().baseOffset || 0) : 0;
      return poolList.map((q, i) => ({ pos: base + i, id: q.id, type: typeGroup(q) }));
    },
    // 按题型胶囊过滤后的网格条目。
    jumpFiltered() {
      const all = this.jumpEntries;
      return this.jump.types.length ? all.filter(e => this.jump.types.includes(e.type)) : all;
    },
    // 索引里实际存在的题型计数（供题型胶囊文案）。
    jumpTypeCounts() {
      if (!this.jump.items.length) return [];
      const counts = new Map();
      this.jump.items.forEach(it => { const g = it.type || 'short'; counts.set(g, (counts.get(g) || 0) + 1); });
      const known = TYPE_DEFS.map(([v]) => v).filter(v => counts.has(v));
      const extra = Array.from(counts.keys()).filter(k => !TYPE_DEFS.some(x => x[0] === k));
      return known.concat(extra).map(v => [v, counts.get(v)]);
    },
    // 题号弹窗的结构化视图数据（不含 HTML 字符串，由 JumpDialog.vue 模板渲染）：
    // 模考用本地试卷、刷题用窗口/索引；状态色取自 jumpStatusOf。
    jumpView() {
      const host = getQuizHost();
      const exam = useExamStore();
      const st = this.st;
      const poolList = host ? host.getPoolList() : [];
      const current = exam.modeIsExam
        ? (st.exam ? st.exam.no : -1)
        : ((poolList[st.idx] || {}).id || 0);
      const j = this.jump;
      // 模考分支：仅按已做/未做着色，无题型胶囊与分页。
      if (exam.modeIsExam) {
        const entries = exam.examJumpEntries || [];
        const items = entries.map((e, i) => ({
          idx: i, pos: i + 1, id: e.id, state: this.jumpStatusOf(e.id).state, current: i === current,
        }));
        return {
          modeIsExam: true,
          items,
          pills: [],
          pillsVisible: false,
          legend: [
            { key: 'todo', label: '未做', count: null },
            { key: 'done', label: '已做', count: null },
            { key: 'current', label: '当前题', count: null },
          ],
          pagerVisible: false,
          page: 0,
          pages: 1,
          note: `本场模考共 ${entries.length} 题，点击题号直接跳转。`,
        };
      }
      // 刷题分支：按每屏 JUMP_PAGE_SIZE 分页，并对本屏条目统计图例数量。
      const entries = this.jumpFiltered;
      const pages = Math.max(1, Math.ceil(entries.length / JUMP_PAGE_SIZE));
      const page = Math.max(0, Math.min(j.page, pages - 1));
      const slice = entries.slice(page * JUMP_PAGE_SIZE, (page + 1) * JUMP_PAGE_SIZE);
      const counts = { todo: 0, right: 0, wrong: 0 };
      const items = slice.map(e => {
        const state = this.jumpStatusOf(e.id).state;
        counts[state] = (counts[state] || 0) + 1;
        return { idx: e.pos, pos: e.pos + 1, id: e.id, state, current: e.id === current };
      });
      const hasIndex = !!(j.key && j.items.length);
      const typeCounts = this.jumpTypeCounts;
      const pills = (hasIndex && typeCounts.length)
        ? typeCounts.map(([g, n]) => {
            const label = jumpTypeLabel(g);
            const pressed = j.types.includes(g);
            return { g, n, label, pressed, title: `${label}（共 ${n} 题，点击${pressed ? '取消' : '筛选'}）` };
          })
        : [];
      const filters = this.filters;
      const note = jumpNoteText({
        error: j.error, hasIndex, loading: j.loading, total: j.total, entries, page, pages,
        kw: (filters.kw || '').trim(), chapter: selectedChaptersOf(st).join('、'), types: j.types,
      });
      return {
        modeIsExam: false,
        items,
        pills,
        pillsVisible: !!pills.length,
        legend: [
          { key: 'todo', label: '未做', count: counts.todo },
          { key: 'right', label: '正确', count: counts.right },
          { key: 'wrong', label: '错误', count: counts.wrong },
          { key: 'current', label: '当前题', count: null },
        ],
        pagerVisible: pages > 1,
        page,
        pages,
        note,
      };
    },
  },
  actions: {
    // 在途索引 Promise，供测试探针 pendingPromises 聚合、whenIdle 等待。
    pendingList() { return jumpPromise ? [jumpPromise] : []; },
    // 复位网格态并作废旧的在途索引请求（换科目 / 筛选变化 / 重拉前调用）。
    invalidateJumpIndex() {
      jumpReqId += 1; jumpPromise = null; jumpRequestedKey = '';
      this.jump = freshJump();
    },
    // 每题着色：模考按已选/未选，刷题按错题/正确/未做。
    jumpStatusOf(id) {
      const st = this.st;
      if (useExamStore().modeIsExam) {
        const picked = !!(st.exam && st.exam.picks && (st.exam.picks[id] || []).length);
        return { state: picked ? 'done' : 'todo' };
      }
      if (st.wrong && st.wrong[id]) return { state: 'wrong' };
      const a = st.attempts && st.attempts[id];
      const right = !!(st.right && st.right[id]) || !!(a && +a.total > 0 && +a.wrong === 0) || !!(st.done && st.done[id] === 1);
      return { state: right ? 'right' : 'todo' };
    },
    // 打开弹窗：云冲突时禁止；模考直接用本地试卷网格，刷题先拉全量索引，再把焦点落到当前题。
    openJumpModal() {
      const catalog = useCatalogStore();
      const ui = useUiStore();
      if (!catalog.activeRuntime) return false;
      if (useCloudStore().pendingConflict) return false;
      if (!ui.openModal('jump')) return false;
      this.jump.page = 0;
      if (this.st.mode === 'exam') {
        // 模考网格固定用本地试卷，不拉索引：清掉上次留下的筛选/分页态。
        this.jump.types = []; this.jump.error = '';
        this.focusJumpCurrent();
        return true;
      }
      this.loadJumpIndex();
      this.focusJumpCurrent();
      return true;
    },
    closeJumpModal() { useUiStore().closeModal('jump'); },
    // 打开弹窗后把焦点落在当前题号上（取不到再退到关闭按钮），与旧模板一致。
    focusJumpCurrent() {
      const host = getQuizHost();
      nextTick(() => {
        if (typeof document === 'undefined') return;
        const modal = document.getElementById('jumpModal');
        const cur = modal && modal.querySelector ? modal.querySelector('.jump-item.is-current') : null;
        if (cur && typeof cur.focus === 'function') cur.focus();
        else if (host) host.focusEl('jumpClose');
      });
    },
    // 拉取当前筛选条件下的全量题号索引（分批 ≤5000，同键在途不重发）。
    loadJumpIndex() {
      this.jump.error = '';
      const api = getApiAdapter();
      const host = getQuizHost();
      const catalog = useCatalogStore();
      if (!catalog.activeRuntime || !api || typeof fetch !== 'function' || !host) return Promise.resolve();
      const built = host.buildBankQuery();
      const bank = host.getBank();
      // 优先用当前窗口实际生效的查询，保证「索引下标 ↔ 窗口锚定请求」同一口径。
      const desc = bank.queryDesc || built.desc;
      const params = bank.queryParams || built.params;
      const key = catalog.activeKey;
      if (desc.empty || !params) {
        this.jump.key = ''; this.jump.items = []; this.jump.total = 0;
        return Promise.resolve();
      }
      const cacheKey = [key, bank.bankVersion, desc.sig || ''].join('|');
      // 缓存命中 / 同键在途：都不重发（R4-1「同一筛选条件下重复打开不重拉」）。
      if (this.jump.key === cacheKey) return Promise.resolve();
      if (jumpPromise && jumpRequestedKey === cacheKey) return jumpPromise;
      jumpRequestedKey = cacheKey;
      this.jump.loading = true;
      const myId = ++jumpReqId;
      const out = [];
      let total = 0;
      const fetchAll = async (offset) => {
        const data = await getQuestionIndexPage(key, Object.assign({}, params, { offset, limit: INDEX_LIMIT }));
        if (myId !== jumpReqId || !catalog.activeRuntime) return null;
        const items = (data && Array.isArray(data.items) ? data.items : [])
          .map(normalizeIndexItem).filter(it => Number.isInteger(it.id) && it.id > 0);
        const t = Number(data && data.total); if (Number.isFinite(t)) total = Math.max(total, t);
        items.forEach(it => out.push(it));
        const more = data && data.hasMore && items.length;
        if (more && offset + items.length < 5000) return fetchAll(offset + items.length);
        return { key: cacheKey, total: Math.max(total, out.length), items: out };
      };
      const p = fetchAll(0).then(idx => {
        if (myId !== jumpReqId || !catalog.activeRuntime) return;
        jumpPromise = null;
        if (!idx) return;
        this.jump = {
          key: idx.key, items: idx.items, total: idx.total, error: '', loading: false,
          // 新索引下不再存在的题型胶囊自动摘掉，避免筛选出空网格。
          types: this.jump.types.filter(t => idx.items.some(e => e.type === t)), page: 0,
        };
      }, err => {
        if (myId !== jumpReqId || !catalog.activeRuntime) return;
        jumpPromise = null;
        this.jump.loading = false;
        this.jump.key = ''; this.jump.items = []; this.jump.total = 0;
        this.jump.error = friendlyBankError(err) || '题号索引加载失败';
      });
      jumpPromise = p;
      return p;
    },
    // 网格分页 / 题型胶囊 / 定位输入的统一动作。
    jumpGridAction(action, gotoValue) {
      const entries = this.jumpFiltered;
      const pages = Math.max(1, Math.ceil(entries.length / JUMP_PAGE_SIZE));
      if (action === 'prev') this.jump.page = Math.max(0, this.jump.page - 1);
      else if (action === 'next') this.jump.page = Math.min(pages - 1, this.jump.page + 1);
      else if (action === 'goto') return this.jumpGotoNumber(gotoValue);
      else if (action && action.indexOf('type:') === 0) {
        const t = action.slice(5);
        this.jump.types = this.jump.types.includes(t) ? this.jump.types.filter(x => x !== t) : this.jump.types.concat([t]);
        this.jump.page = 0;
      }
      return true;
    },
    // 跳到当前筛选列表的第 N 号（1 起）：先在网格内找屏并翻页；跨屏且已拉索引则按出场下标真正跳转。
    jumpGotoNumber(raw) {
      const ui = useUiStore();
      const n = Math.floor(Number(raw));
      if (!Number.isInteger(n) || n < 1) return false;
      const pos = n - 1;
      const entries = this.jumpFiltered;
      const at = entries.findIndex(e => e.pos === pos);
      if (at >= 0) { this.jump.page = Math.floor(at / JUMP_PAGE_SIZE); return true; }
      if (this.jump.types.length) { this.jump.types = []; return this.jumpGotoNumber(raw); }
      if (this.jump.key && pos < this.jump.total) return this.jumpTo(pos);
      ui.showToast('题号 ' + n + ' 超出当前列表', 'warn');
      return false;
    },
    // 真正定位到某个出场全局下标：模考改 exam.no；刷题若窗口内直接跳，否则先锚定拉窗再跳。
    async jumpTo(idx) {
      const n = Number(idx);
      if (!Number.isInteger(n) || n < 0) return false;
      const ui = useUiStore();
      const exam = useExamStore();
      const host = getQuizHost();
      if (exam.modeIsExam) {
        const list = exam.examList;
        if (!this.st.exam || n >= list.length) { ui.closeModal('jump'); return false; }
        this.st.exam.no = n; if (host) host.save(); ui.closeModal('jump'); return true;
      }
      const target = this.jumpEntries.find(e => e.pos === n);
      if (!target) { ui.closeModal('jump'); return false; }
      const bank = host ? host.getBank() : {};
      const base = bank.baseOffset || 0;
      const inWindow = target.pos >= base && target.pos < base + (bank.items ? bank.items.length : 0);
      if (inWindow) return this.jumpToLocalId(target.id);
      const catalog = useCatalogStore();
      const rtBefore = catalog.activeRuntime;
      const loaded = await host.ensureWindowAt(target.pos, this.jump.key ? this.jump.total : bank.total);
      if (rtBefore !== catalog.activeRuntime) return false;
      if (!loaded) { ui.showToast('题号定位失败：该页题目暂时拉不到，请稍后重试', 'warn'); return false; }
      return this.jumpToLocalId(target.id);
    },
    // 目标题已在当前窗口内：直接定位 idx、关窗、重绘。
    jumpToLocalId(id) {
      const host = getQuizHost();
      const ui = useUiStore();
      const filters = useFiltersStore();
      const poolList = host ? host.getPoolList() : [];
      const pIdx = poolList.findIndex(q => q.id === id);
      if (pIdx < 0) { ui.closeModal('jump'); return false; }
      filters.verdict = null;
      filters.heldId = 0;
      filters.answerHiddenId = 0;
      filters.roundEnded = false;
      this.st.idx = pIdx;
      if (host) { host.save(); host.syncView(); }
      ui.closeModal('jump');
      return true;
    },
  },
});

// 测试复位：作废在途索引请求与去重键（响应式 jump 随新建 pinia 自然复位）。
export function resetJumpForTest() {
  jumpReqId = 0; jumpPromise = null; jumpRequestedKey = '';
}
