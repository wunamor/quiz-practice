// 云同步面板与账号状态：登录/注册、同步、冲突三选一、改名改密、管理员用户与邀请码。
import { defineStore } from 'pinia';
import { getApiAdapter } from '../apis/index.js';
import { QuizCore } from '../utils/storage/core.js';
import { QuizHybrid } from '../utils/storage/hybrid.js';
import { globalConfirm, globalPrompt, canCloudProbe } from '../utils/runtime.js';
import { fmtBytes } from '../utils/format.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore } from './progress.js';
import { useSettingsStore } from './settings.js';
import { useUiStore } from './ui.js';

let manager = null;
let managerSubject = '';
// 自动云同步定时器（从 quiz.js 下沉）：cloud 已持有 catalog/progress/ui，无需回调 quiz 核心。
let autoTimer = null;
// 自动合并带回的 sync.auto / everyMin 与合并前不同：由 handleAutoSyncDone 统一重挂定时器。
let autoMergeSyncChanged = false;
// 页面切后台/离开与回前台共用的自动同步锁与时间节流：避免 hidden→pagehide→visible→pageshow 连发多轮请求。
let lifecycleSyncBusy = false;
let lastLifecycleSyncAt = 0;
const LIFECYCLE_SYNC_THROTTLE_MS = 10000;
const ADMIN_USER_SEARCH_LIMIT = 10;
let userSearchSeq = 0;
let hooks = { onAuthChange: null, onSyncDone: null, onApplied: null, sanitize: null };

export function setCloudHooks(next) {
  hooks = Object.assign({}, hooks, next || {});
}

export function syncResultText(res) {
  if (!res) return '同步完成';
  if (res.status === 'uploaded') return `已上传到云端（v${res.version}，${fmtBytes(res.sizeBytes)}）`;
  if (res.status === 'downloaded') return `已下载云端记录（v${res.version}，${fmtBytes(res.sizeBytes)}），本机记录已更新`;
  if (res.status === 'latest') return `已是最新（云端 v${res.version}）`;
  if (res.status === 'merged') return `已按题合并并上传（v${res.version}，${fmtBytes(res.sizeBytes)}）`;
  if (res.status === 'empty') return '云端还没有记录，本机也暂无学习记录';
  return '同步完成';
}

export function friendlyError(err) {
  if (!err) return '操作失败';
  if (err.code === 'network') return '网络不可用，请稍后再试';
  if (err.code === 'quota_exceeded') {
    const p = err.payload || {};
    return `云端容量不足：已用 ${fmtBytes(p.used)} / 配额 ${fmtBytes(p.quota)}，请清理记录或联系管理员扩容`;
  }
  if (err.code === 'conflict') return '云端记录已被其他设备更新';
  if (err.code === 'forbidden') return '需要管理员权限';
  if (err.code === 'invalid_current_password') return '当前密码不正确';
  if (err.code === 'username_taken') return '用户名已存在，请换一个';
  if (err.code === 'invalid_username' || err.code === 'invalid_password') return err.message || '输入格式不正确';
  if (err.code === 'empty_cloud') return '云端还没有学习记录';
  if (err.code === 'bad_origin') return '请求来源不被允许，请刷新页面重试';
  return err.message || '操作失败';
}

export function authErrorText(err) {
  if (err && err.status === 401) return '用户名或密码错误';
  if (err && err.code === 'invalid_invite') return '邀请码无效、已过期或次数已用完';
  if (err && err.code === 'account_disabled') return '账号已被禁用，请联系管理员';
  if (err && err.code === 'username_taken') return '用户名已存在，请换一个';
  if (err && err.code === 'login_locked') return '密码错误次数过多，请稍后再试';
  if (err && err.status === 400) return err.message || '输入格式不正确';
  return friendlyError(err);
}

// 云端记录覆盖指定科目的本机状态；meta.source === 'auto-merge' 为自动同步按题合并，
// 只回写状态并由 onApplied 轻量处理，不触发题号/题库窗口/模考状态重建。
function applyCloudStateFor(rt, nextState, meta) {
  if (!rt) return;
  const settings = useSettingsStore();
  const next = QuizCore.normalizeState(nextState);
  const autoMerge = !!(meta && meta.source === 'auto-merge');
  const progress = useProgressStore();
  const prevSync = autoMerge ? QuizCore.normalizeSync(progress.st && progress.st.sync) : null;
  // 按时间戳吸收远端科目记录里可能较新的配置字段，再把全局共用配置回填到本科目状态。
  settings.absorbFromState(next);
  settings.applyToState(next);
  rt.st = next;
  rt.adapter.save(next);
  if (typeof hooks.sanitize === 'function') hooks.sanitize(rt);
  const catalog = useCatalogStore();
  if (catalog.activeKey !== rt.key) return;
  progress.st = next;
  if (autoMerge) {
    const nextSync = QuizCore.normalizeSync(next.sync);
    if (prevSync.auto !== nextSync.auto || prevSync.everyMin !== nextSync.everyMin) autoMergeSyncChanged = true;
  }
  if (typeof hooks.onApplied === 'function') hooks.onApplied(rt, { source: autoMerge ? 'auto-merge' : 'full' });
}

function consumeAutoMergeSyncChanged() {
  const changed = autoMergeSyncChanged;
  autoMergeSyncChanged = false;
  return changed;
}

// 停掉当前同步管理器内部的自动同步定时器（hybrid.scheduleAutoSync 所挂）。
function stopManagerAutoSync() {
  if (manager && typeof manager.stopAutoSync === 'function') { try { manager.stopAutoSync(); } catch (e) {} }
}

function makeManager(rt) {
  const api = getApiAdapter();
  if (!api || !rt) return null;
  return QuizHybrid.createSyncManager({
    adapter: api,
    subject: rt.key,
    localKey: rt.lsKey,
    getState: () => rt.st,
    applyState: (nextState, meta) => applyCloudStateFor(rt, nextState, meta),
    storage: localStorage,
    normalize: QuizCore.normalizeState,
  });
}

export const useCloudStore = defineStore('cloud', {
  state: () => ({
    available: false,
    me: null,
    authMode: 'login',
    authMsg: '',
    authMsgCls: '',
    msg: '',
    msgCls: '',
    busy: false,
    // 同步元数据（localStorage 里的 ::cloud 键）不是响应式的：每次读写后自增，驱动面板重算。
    metaTick: 0,
    pendingConflict: null,
    lastInviteCode: '',
    users: [],
    userSearchKw: '',
    usersTotal: 0,
    usersTotalAll: 0,
    usersHasMore: false,
    usersLoading: false,
    invites: [],
    syncInfo: '',
    // 自动同步运行态（从 quiz.js 下沉）：{on, owner}，owner 为挂载定时器时的科目 key。
    autoSync: { on: false, owner: '' },
  }),
  getters: {
    isLoggedIn: s => !!s.me,
    quotaText: s => (s.me ? `已用 ${fmtBytes(s.me.used_bytes)} / 配额 ${fmtBytes(s.me.quota_bytes)}` : ''),
    syncStatusText(s) {
      if (s.metaTick < 0) return '';
      if (!s.me) return '';
      const mgr = this.getManager();
      if (!mgr) return '尚未同步';
      const meta = mgr.readMeta();
      const mine = meta && ((meta.userId && s.me.id) ? meta.userId === s.me.id : meta.user === s.me.username);
      if (!mine) return '尚未同步';
      if (meta.dirty) return `本地有未上传改动${meta.version ? '（已同步过 v' + meta.version + '）' : ''}`;
      if (meta.version > 0) return `已同步 v${meta.version} · ${new Date(meta.syncedAt || 0).toLocaleString()}`;
      return '尚未同步';
    },
    pendingConflictText: s => {
      const rec = s.pendingConflict && s.pendingConflict.cloudRecord;
      if (!rec) return '云端记录与本机记录不一致。';
      return `云端记录为 v${rec.version}（${fmtBytes(rec.size_bytes)}），本机也有未上传的改动。请选择保留哪一边，或按题合并。`;
    },
  },
  actions: {
    getManager() {
      const catalog = useCatalogStore();
      const rt = catalog.activeRuntime;
      if (!rt) return null;
      if (!manager || managerSubject !== rt.key) {
        stopManagerAutoSync();
        manager = makeManager(rt);
        managerSubject = rt.key;
      }
      return manager;
    },
    markDirty() {
      const mgr = this.getManager();
      if (mgr && typeof mgr.markDirty === 'function') mgr.markDirty();
      this.metaTick += 1;
    },
    notify(text, cls) { useUiStore().showToast(text || '', cls || ''); },
    setMsg(text, cls) { this.msg = text || ''; this.msgCls = cls || ''; },
    setAuthMsg(text, cls) { this.authMsg = text || ''; this.authMsgCls = cls || ''; },
    feedback(text, cls, source) {
      this.setMsg(text, cls);
      if (source === 'record') this.notify(text, cls);
    },
    ensureMetaForMe() {
      if (!this.me) return;
      const mgr = this.getManager();
      if (!mgr) return;
      mgr.ensureMeta(this.me.username, QuizCore.hasData(useProgressStore().st), this.me.id);
      this.metaTick += 1;
    },
    async refreshMe() {
      const api = getApiAdapter();
      if (!api) return;
      try {
        const data = await api.me();
        if (data && data.user) {
          this.me = data.user;
          this.ensureMetaForMe();
        }
      } catch (err) { /* 忽略 */ }
    },
    showLoggedOut() {
      const hadUser = !!this.me;
      this.me = null;
      this.users = [];
      this.userSearchKw = '';
      this.usersTotal = 0;
      this.usersTotalAll = 0;
      this.usersHasMore = false;
      this.usersLoading = false;
      userSearchSeq += 1;
      if (hadUser && typeof hooks.onAuthChange === 'function') hooks.onAuthChange(false);
    },
    enterLoggedIn(user) {
      this.me = user;
      this.ensureMetaForMe();
      const settings = useSettingsStore();
      settings.ensureMetaForUser(user);
      settings.trackInitialSync(settings.syncNow({ auto: true }));
      if (user.role === 'admin') this.loadAdmin();
      if (typeof hooks.onAuthChange === 'function') hooks.onAuthChange(true);
    },
    sessionExpired() {
      this.showLoggedOut();
      this.setAuthMsg('登录已过期，请重新登录。', 'warn');
    },
    handleActionError(err, source) {
      if (err && err.status === 401) {
        this.sessionExpired();
        this.feedback('登录已过期，请重新登录。', 'warn', source);
        return;
      }
      this.feedback(friendlyError(err), 'warn', source);
    },
    // 探测云端服务：只有 http(s) 环境且 /health 通过才显示云同步入口，file:// 与离线保持纯本地。
    async init() {
      const api = getApiAdapter();
      if (!canCloudProbe() || !api) { this.available = false; return; }
      try {
        const ok = await api.health();
        if (!ok) { this.available = false; return; }
      } catch (e) {
        this.available = false;
        return;
      }
      this.available = true;
      if (this.me) this.ensureMetaForMe();
      else await this.restoreSession();
    },
    async restoreSession() {
      const api = getApiAdapter();
      if (!api) return;
      try {
        const data = await api.me();
        this.enterLoggedIn(data.user);
      } catch (err) {
        this.showLoggedOut();
        if (err && err.status !== 401) this.setAuthMsg('云端服务暂时不可用：' + friendlyError(err), 'warn');
      }
    },
    refreshForSubject() {
      if (!this.me) return;
      this.ensureMetaForMe();
      this.refreshSyncInfo();
    },
    refreshSyncInfo() {
      const catalog = useCatalogStore();
      const rt = catalog.activeRuntime;
      if (!rt) { this.syncInfo = ''; return; }
      const local = rt.snaps ? rt.snaps.list().length : 0;
      const mgr = this.getManager();
      if (!mgr || !this.isLoggedIn) { this.syncInfo = `仅本地自动快照：${local} 份`; return; }
      const meta = typeof mgr.readMeta === 'function' ? mgr.readMeta() : null;
      const at = meta && meta.syncedAt ? new Date(meta.syncedAt).toLocaleString() : '';
      const dirty = meta && meta.dirty ? ' · 有改动待上传' : '';
      this.syncInfo = (at ? `最近云备份：${at}${dirty}` : '尚未备份到云端') + ` · 本地快照 ${local} 份`;
      this.metaTick += 1;
    },
    // ---------- 自动云同步（从 quiz.js 下沉；cloud 已持有 catalog/progress/ui，无需宿主桥） ----------
    // 停掉自动备份的云定时器与当前管理器内部定时器（切科/退出/关闭自动备份时调用）。
    stopAutoSyncTimer() {
      if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
      stopManagerAutoSync();
      this.autoSync = { on: false, owner: '' };
    },
    // 按 st.sync 配置为当前科目挂自动备份定时器：仅「云端可用 + 已登录 + 开启 auto」三者齐备才挂。
    // opts.resetSchedule=true 时按新间隔重新计算 nextSyncAt（如调整 everyMin 后）。
    applyAutoSync(opts) {
      this.stopAutoSyncTimer();
      const catalog = useCatalogStore();
      const rt = catalog.activeRuntime;
      if (!rt || !this.available || !this.me) return;
      const sync = useProgressStore().st.sync;
      if (!sync || !sync.auto) return;
      const mgr = this.getManager();
      if (!mgr || typeof mgr.scheduleAutoSync !== 'function') return;
      const key = rt.key;
      const ms = (Number(sync.everyMin) || 5) * 60000;
      const reset = !!(opts && opts.resetSchedule);
      let scheduled = null;
      try { scheduled = mgr.scheduleAutoSync({ intervalMs: ms, reset, onResult: (err, res) => this.handleAutoSyncDone(err, res, key) }); } catch (e) { scheduled = null; }
      // 只有管理器没有真正挂上定时器时才用自有定时器兜底，避免两套定时器同时触发。
      if (scheduled == null) autoTimer = setInterval(() => { this.triggerAutoSyncNow(); }, Math.max(1000, ms));
      this.autoSync = { on: true, owner: key };
      this.refreshSyncInfo();
    },
    // 一次自动同步结果的回写：仅当发起科目仍是当前科目才弹提示，避免切科后弹旧科目的 toast。
    async handleAutoSyncDone(err, res, key) {
      const catalog = useCatalogStore();
      const syncChanged = consumeAutoMergeSyncChanged();
      if (err) {
        const text = (err && err.status === 401) ? '自动备份失败：登录已过期，请重新登录' : ('自动备份失败：' + (err && err.message ? err.message : '网络不可用'));
        if (catalog.activeKey === key) this.notify(text, 'warn');
        if (syncChanged) this.applyAutoSync({ resetSchedule: true });
        this.refreshSyncInfo();
        return;
      }
      if (!res) { if (syncChanged) this.applyAutoSync({ resetSchedule: true }); return; }
      const label = ({ uploaded: '已上传云端', downloaded: '已拉取云端更新', merged: '已按题合并并上传', latest: '已是最新', empty: '暂无记录' })[res.status] || '已同步';
      if (catalog.activeKey === key) this.notify('自动备份：' + label, 'ok');
      if (syncChanged) this.applyAutoSync({ resetSchedule: true });
      this.refreshSyncInfo();
    },
    // 页面隐藏/离开（visibilitychange hidden 或 pagehide）：取消草稿防抖并同步落盘 + 本地快照标脏，
    // 再在「已登录 + 自动备份开启」时补一次云端同步；不做 beforeunload 发请求。
    triggerAutoSyncOnLeave() {
      const progress = useProgressStore();
      progress.flushPendingSave();
      return this.runLifecycleSync();
    },
    // 回到前台（visibilitychange visible 或 pageshow）：先冲刷待落盘草稿，再按节流/防重锁补一次自动同步。
    triggerAutoSyncOnResume() {
      const progress = useProgressStore();
      progress.flushPendingSave();
      return this.runLifecycleSync();
    },
    // 生命周期自动同步（方案 A）：统一遵守 localStorage 中的 nextSyncAt 时间戳，
    // 未到期时不请求云端也不弹提示；到期或首次无时间戳且有未上传改动时才同步并推进时间戳。
    runLifecycleSync() {
      if (lifecycleSyncBusy) return Promise.resolve(null);
      const now = Date.now();
      if (now - lastLifecycleSyncAt < LIFECYCLE_SYNC_THROTTLE_MS) return Promise.resolve(null);
      const catalog = useCatalogStore();
      const progress = useProgressStore();
      const sync = progress.st && progress.st.sync;
      if (!this.me || !sync || sync.auto === false || !catalog.activeRuntime) return Promise.resolve(null);
      const mgr = this.getManager();
      if (!mgr || typeof mgr.readMeta !== 'function') return Promise.resolve(null);
      const meta = mgr.readMeta();
      if (!meta || !meta.dirty) return Promise.resolve(null);
      const nextAt = Number(meta.nextSyncAt) || 0;
      if (nextAt && now < nextAt) return Promise.resolve(null);
      const intervalMs = Math.max(1000, (Number(sync.everyMin) || 5) * 60000);
      if (typeof mgr.setNextSyncAt === 'function') mgr.setNextSyncAt(now + intervalMs);
      lifecycleSyncBusy = true;
      lastLifecycleSyncAt = now;
      return Promise.resolve()
        .then(() => this.triggerAutoSyncNow())
        .catch(() => {})
        .finally(() => { lifecycleSyncBusy = false; });
    },
    // 立即执行一次自动同步 tick（定时器到点与页面隐藏时调用）。
    async triggerAutoSyncNow() {
      const catalog = useCatalogStore();
      if (!catalog.activeRuntime) return;
      const sync = useProgressStore().st.sync;
      if (!sync || !sync.auto || !this.me) return;
      const mgr = this.getManager();
      if (!mgr || typeof mgr.autoSyncTick !== 'function') return;
      const key = catalog.activeKey;
      try {
        const res = await mgr.autoSyncTick();
        await useSettingsStore().autoSyncTick();
        if (res) await this.handleAutoSyncDone(null, res, key);
      } catch (err) { await this.handleAutoSyncDone(err, null, key); }
    },
    // 直接触发一次底层同步 tick（quiz 门面与测试用）。
    autoSyncTick() {
      const mgr = this.getManager();
      return mgr && typeof mgr.autoSyncTick === 'function' ? mgr.autoSyncTick() : Promise.resolve(null);
    },
    // 自动同步运行态快照（保留原 quiz.autoSyncStateInfo() 语义，供测试探针/回归断言）。
    autoSyncStateInfo() { return { on: this.autoSync.on, owner: this.autoSync.owner }; },
    setAuthMode(mode) { this.authMode = mode === 'register' ? 'register' : 'login'; this.setAuthMsg('', ''); },
    // 登录 / 注册；成功返回 true（供组件清空密码框）。
    async doAuth(username, password, invite) {
      if (this.busy) return false;
      const api = getApiAdapter();
      const name = String(username || '').trim();
      const pass = String(password || '');
      const code = String(invite || '').trim();
      if (!name || !pass) { this.setAuthMsg('请填写用户名和密码。', 'warn'); return false; }
      if (this.authMode === 'register' && !code) { this.setAuthMsg('注册需要填写邀请码。', 'warn'); return false; }
      this.busy = true;
      this.setAuthMsg(this.authMode === 'register' ? '正在注册…' : '正在登录…', '');
      try {
        const payload = { username: name, password: pass };
        if (this.authMode === 'register') payload.invite_code = code;
        const res = this.authMode === 'register' ? await api.register(payload) : await api.login(payload);
        this.setAuthMsg('', '');
        this.enterLoggedIn(res.user);
        this.setMsg('登录成功。点「同步」上传或拉取本机记录。', 'ok');
        return true;
      } catch (err) {
        this.setAuthMsg(authErrorText(err), 'warn');
        return false;
      } finally { this.busy = false; }
    },
    async doLogout() {
      if (this.busy) return;
      const api = getApiAdapter();
      if (!api) return;
      this.busy = true;
      try {
        await api.logout();
        this.showLoggedOut();
        this.setAuthMsg('已退出登录；本机学习记录保留。', 'ok');
        this.setMsg('', '');
      } catch (err) { this.handleActionError(err); } finally { this.busy = false; }
    },
    async runSync(source) {
      const mgr = this.getManager();
      if (!this.me || this.busy || !mgr) return;
      this.busy = true;
      this.feedback('正在同步…', '', source);
      try {
        const res = await mgr.sync();
        if (res.status === 'conflict') {
          this.pendingConflict = { cloudRecord: res.cloudRecord, manager: mgr };
          this.feedback('云端记录有更新，请选择冲突处理方式。', 'warn', source);
          return;
        }
        await useSettingsStore().syncNow({ auto: true });
        this.feedback(syncResultText(res), 'ok', source);
        await this.refreshMe();
        this.refreshSyncInfo();
        if (typeof hooks.onSyncDone === 'function') hooks.onSyncDone(res);
      } catch (err) { this.handleActionError(err, source); } finally { this.busy = false; }
    },
    handleRecordAction() {
      if (!this.me) return false;
      if (this.busy) { this.notify('正在同步，请稍候…', ''); return true; }
      this.runSync('record');
      return true;
    },
    async runUpload() {
      const mgr = this.getManager();
      if (!this.me || this.busy || !mgr) return;
      if (!globalConfirm('上传会用本机记录覆盖云端记录，确定继续吗？')) return;
      this.busy = true;
      try {
        const res = await mgr.upload();
        this.setMsg(syncResultText(res), 'ok');
        await this.refreshMe();
        this.refreshSyncInfo();
      } catch (err) { this.handleActionError(err); } finally { this.busy = false; }
    },
    async runDownload() {
      const mgr = this.getManager();
      if (!this.me || this.busy || !mgr) return;
      if (!globalConfirm('下载会用云端记录覆盖本机记录，确定继续吗？')) return;
      this.busy = true;
      try {
        const res = await mgr.download();
        this.setMsg(syncResultText(res), 'ok');
        await this.refreshMe();
        this.refreshSyncInfo();
      } catch (err) { this.handleActionError(err); } finally { this.busy = false; }
    },
    closeConflict() { this.pendingConflict = null; },
    async conflictAction(action) {
      if (action === 'cancel') { this.closeConflict(); this.setMsg('已取消同步，本机记录未变。', ''); return; }
      const mgr = (this.pendingConflict && this.pendingConflict.manager) || this.getManager();
      if (!this.pendingConflict || this.busy || !mgr) return;
      this.busy = true;
      try {
        const res = await mgr.resolveConflict(action, this.pendingConflict);
        this.closeConflict();
        await useSettingsStore().syncNow({ auto: true });
        this.setMsg(syncResultText(res), 'ok');
        await this.refreshMe();
        this.refreshSyncInfo();
        if (typeof hooks.onSyncDone === 'function') hooks.onSyncDone(res);
      } catch (err) {
        if (err && err.code === 'conflict' && err.record) {
          this.pendingConflict = { cloudRecord: err.record, manager: mgr };
          this.setMsg('云端刚刚又被更新了，请重新选择处理方式。', 'warn');
        } else {
          this.closeConflict();
          this.handleActionError(err);
        }
      } finally { this.busy = false; }
    },
    async changeUsername(username) {
      if (!this.me || this.busy) return false;
      const name = String(username || '').trim();
      if (!name) { this.setMsg('请填写新的用户名。', 'warn'); return false; }
      if (name.toLowerCase() === String(this.me.username || '').toLowerCase()) { this.setMsg('新用户名与当前用户名相同。', 'warn'); return false; }
      if (!globalConfirm('修改登录用户名后，下次登录需要使用新用户名；云端学习记录不会丢失。确定继续吗？')) return false;
      const api = getApiAdapter();
      this.busy = true;
      try {
        const res = await api.updateUsername(name);
        this.me = Object.assign({}, this.me, res.user || {});
        this.ensureMetaForMe();
        this.setMsg(`用户名已修改为 ${this.me.username}，下次登录请使用新用户名。`, 'ok');
        if (this.me.role === 'admin') this.loadAdmin();
        return true;
      } catch (err) { this.handleActionError(err); return false; } finally { this.busy = false; }
    },
    async changePassword(cur, next) {
      if (!this.me || this.busy) return false;
      if (!cur || !next) { this.setMsg('请填写当前密码和新密码。', 'warn'); return false; }
      if (!globalConfirm('修改密码后，当前设备保持登录，其他设备会被强制退出，需要用新密码重新登录。确定继续吗？')) return false;
      const api = getApiAdapter();
      this.busy = true;
      try {
        const res = await api.changePassword({ current_password: cur, new_password: next });
        if (res && res.user) this.me = Object.assign({}, this.me, res.user);
        this.setMsg('密码已修改；其他设备已被退出，需要用新密码重新登录。', 'ok');
        return true;
      } catch (err) { this.handleActionError(err); return false; } finally { this.busy = false; }
    },
    async loadAdmin() {
      if (!this.me || this.me.role !== 'admin') return;
      const api = getApiAdapter();
      try {
        const [u, inv] = await Promise.all([api.listUsers({ limit: 0 }), api.listInvites()]);
        const rawUsers = Array.isArray(u.users) ? u.users : [];
        this.usersTotalAll = Number.isFinite(Number(u.total)) ? Number(u.total) : rawUsers.length;
        this.invites = inv.invites || [];
        if (String(this.userSearchKw || '').trim()) {
          await this.searchAdminUsers(this.userSearchKw, { silent: true });
        } else {
          this.users = [];
          this.usersTotal = 0;
          this.usersHasMore = false;
        }
      } catch (err) {
        if (err && err.status === 401) this.sessionExpired();
        else if (err && err.status === 403) { /* 权限被降级时静默隐藏 */ }
        else this.setMsg(friendlyError(err), 'warn');
      }
    },
    async searchAdminUsers(rawKw, opts) {
      if (!this.me || this.me.role !== 'admin') return;
      const kw = String(rawKw == null ? '' : rawKw).trim().toLowerCase();
      this.userSearchKw = kw;
      const seq = ++userSearchSeq;
      if (!kw) {
        this.users = [];
        this.usersTotal = 0;
        this.usersHasMore = false;
        this.usersLoading = false;
        return;
      }
      const api = getApiAdapter();
      const limit = (opts && Number.isInteger(opts.limit) && opts.limit > 0) ? opts.limit : ADMIN_USER_SEARCH_LIMIT;
      if (!(opts && opts.silent)) this.usersLoading = true;
      try {
        const res = await api.listUsers({ kw, limit });
        if (seq !== userSearchSeq) return;
        const rawUsers = Array.isArray(res.users) ? res.users : [];
        const hasServerTotal = Number.isFinite(Number(res.total));
        if (hasServerTotal) {
          this.users = rawUsers;
          this.usersTotal = Number(res.total);
          this.usersHasMore = Boolean(res.hasMore) || this.usersTotal > rawUsers.length;
        } else {
          // 兼容尚未升级的旧版后端（忽略 kw/limit 返回全量）：前端兜底按用户名筛选并限量。
          const filtered = rawUsers.filter(u => String(u && u.username || '').toLowerCase().includes(kw));
          this.usersTotalAll = rawUsers.length;
          this.usersTotal = filtered.length;
          this.users = filtered.slice(0, limit);
          this.usersHasMore = filtered.length > limit;
        }
      } catch (err) {
        if (seq !== userSearchSeq) return;
        if (err && err.status === 401) this.sessionExpired();
        else if (err && err.status === 403) { /* 权限被降级时静默隐藏 */ }
        else this.setMsg(friendlyError(err), 'warn');
      } finally {
        if (seq === userSearchSeq) this.usersLoading = false;
      }
    },
    clearAdminUserSearch() {
      userSearchSeq += 1;
      this.userSearchKw = '';
      this.users = [];
      this.usersTotal = 0;
      this.usersHasMore = false;
      this.usersLoading = false;
    },
    async adminCreateUser(username, password, mb) {
      if (this.busy) return false;
      const name = String(username || '').trim();
      if (!name || !password) { this.setMsg('请填写新用户名和初始密码。', 'warn'); return false; }
      if (!isFinite(mb) || mb <= 0) { this.setMsg('容量需为大于 0 的 MB 数。', 'warn'); return false; }
      const api = getApiAdapter();
      this.busy = true;
      try {
        const res = await api.createUser({ username: name, password, quota_bytes: Math.round(mb * 1048576) });
        const createdName = res.user && res.user.username ? res.user.username : name;
        this.userSearchKw = String(createdName).trim().toLowerCase();
        this.setMsg(`已创建用户 ${createdName}。`, 'ok');
        await this.loadAdmin();
        return true;
      } catch (err) { this.handleActionError(err); return false; } finally { this.busy = false; }
    },
    async adminResetPassword(id) {
      if (this.busy) return;
      const pwd = globalPrompt('输入新密码（8–72 位）');
      if (pwd == null) return;
      const api = getApiAdapter();
      this.busy = true;
      try {
        await api.updateUser(id, { password: pwd });
        this.setMsg('密码已重置。', 'ok');
      } catch (err) { this.handleActionError(err); } finally { this.busy = false; }
    },
    async adminEditQuota(id, currentBytes) {
      if (this.busy) return;
      const curMb = Math.round((Number(currentBytes) / 1048576) * 100) / 100;
      const raw = globalPrompt('输入新的容量（MB）', String(curMb || 5));
      if (raw == null) return;
      const mb = Number(raw);
      if (!isFinite(mb) || mb <= 0) { this.setMsg('容量格式不正确。', 'warn'); return; }
      const api = getApiAdapter();
      this.busy = true;
      try {
        await api.updateUser(id, { quota_bytes: Math.round(mb * 1048576) });
        this.setMsg('容量已修改。', 'ok');
        await this.loadAdmin();
        await this.refreshMe();
      } catch (err) { this.handleActionError(err); } finally { this.busy = false; }
    },
    async adminToggleStatus(id, status) {
      if (this.busy) return;
      const next = status === 'active' ? 'disabled' : 'active';
      if (!globalConfirm(`确定${next === 'disabled' ? '禁用' : '启用'}该用户吗？`)) return;
      const api = getApiAdapter();
      this.busy = true;
      try {
        await api.updateUser(id, { status: next });
        this.setMsg(next === 'disabled' ? '用户已禁用。' : '用户已启用。', 'ok');
        await this.loadAdmin();
      } catch (err) { this.handleActionError(err); } finally { this.busy = false; }
    },
    async createInvite(maxUses, days) {
      if (this.busy) return;
      const api = getApiAdapter();
      this.busy = true;
      try {
        const res = await api.createInvite({ max_uses: maxUses, expires_days: isFinite(days) ? days : 7 });
        this.lastInviteCode = (res.invite && res.invite.code) || '';
        this.setMsg('邀请码已生成。', 'ok');
        await this.loadAdmin();
      } catch (err) { this.handleActionError(err); } finally { this.busy = false; }
    },
    copyInvite() {
      if (!this.lastInviteCode) { this.setMsg('还没有生成邀请码。', 'warn'); return; }
      const clip = typeof navigator !== 'undefined' && navigator.clipboard;
      if (!clip || !clip.writeText) { this.setMsg(`请手动复制邀请码：${this.lastInviteCode}`, 'warn'); return; }
      clip.writeText(this.lastInviteCode).then(() => this.setMsg('邀请码已复制。', 'ok'))
        .catch(() => this.setMsg(`浏览器不允许自动复制，请手动复制：${this.lastInviteCode}`, 'warn'));
    },
    async revokeInvite(id) {
      if (this.busy) return;
      if (!globalConfirm('确定吊销这个邀请码吗？已注册的账号不受影响。')) return;
      const api = getApiAdapter();
      this.busy = true;
      try {
        await api.revokeInvite(id);
        this.setMsg('邀请码已吊销。', 'ok');
        await this.loadAdmin();
      } catch (err) { this.handleActionError(err); } finally { this.busy = false; }
    },
    accountInfo() {
      if (!this.me) return null;
      return { username: this.me.username || '', role: this.me.role || 'user' };
    },
    syncNow(source) { return this.runSync(source || 'record'); },
  },
});

export function resetCloudForTest() {
  stopAutoSyncTimerForTest();
  manager = null;
  managerSubject = '';
  autoMergeSyncChanged = false;
  lifecycleSyncBusy = false;
  lastLifecycleSyncAt = 0;
  userSearchSeq = 0;
  hooks = { onAuthChange: null, onSyncDone: null, onApplied: null, sanitize: null };
}

// 只停掉下沉进来的自动同步定时器（不触碰 manager/hooks/其它云状态）。
// 供 quiz 的 resetQuizModuleForTest() 兜底调用：有些单测只调 quiz 复位、不调 resetCloudForTest()，
// 而 autoTimer 现在是 cloud 的模块级变量，若不清会跨用例泄漏（reactive autoSync 随新 pinia 复位，但 setInterval 句柄不会）。
export function stopAutoSyncTimerForTest() {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  stopManagerAutoSync();
}
