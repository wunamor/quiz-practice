// 全局共用配置（跨所有科目共享一份，独立走 global-settings 记录多端同步）。
// 边界：只依赖 catalog 与 storage/core/hybrid/apis，不反向 import progress/ui/cloud/quiz，
// 需要触发 UI 重刷、选项乱序重绘、自动同步定时器重挂时通过运行时钩子回调。
import { defineStore } from 'pinia';
import { getApiAdapter } from '../apis/index.js';
import {
  GLOBAL_SETTINGS_KEY, GLOBAL_SETTINGS_LS_KEY, LEGACY_SHARED_KEY, LS_PREFIX,
} from '../utils/constants.js';
import { QuizCore } from '../utils/storage/core.js';
import { QuizHybrid } from '../utils/storage/hybrid.js';
import { useCatalogStore } from './catalog.js';

const SYNC_DEBOUNCE_MS = 800;

let loaded = false;
let mgr = null;
let pushTimer = null;
let initialSyncPromise = null;
let hooks = {
  isCloudReady: () => false,
  applyToAll: null,
  onRemoteApplied: null,
  persistLocalCurrent: null,
};

export function setSettingsHooks(next) {
  hooks = Object.assign({}, hooks, next || {});
}

function readRawJson(storage, key) {
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
  } catch (e) {
    return null;
  }
}

function writeRawJson(storage, key, val) {
  if (!storage || !key) return false;
  try {
    storage.setItem(key, JSON.stringify(val));
    return true;
  } catch (e) {
    return false;
  }
}

function settingsEqual(a, b) {
  return JSON.stringify(QuizCore.normalizeSettings(a)) === JSON.stringify(QuizCore.normalizeSettings(b));
}

// 从各科目已有存档（及旧共享标题键）合并迁移出一份全局配置，各分组按时间戳取最新，并收集各科显式保存的简答对照模式。
function migrateFromSubjects(storage, subjects) {
  let merged = QuizCore.normalizeSettings({});
  const keys = new Set();
  const bySubject = {};
  (Array.isArray(subjects) ? subjects : []).forEach(s => {
    if (s && s.key) {
      keys.add(LS_PREFIX + s.key);
      const sRaw = readRawJson(storage, LS_PREFIX + s.key);
      if (sRaw && sRaw.opts && (sRaw.opts.shortAnswerCheckMode === 'off' || +sRaw.opts.shortAnswerCheckModeAt > 0)) {
        bySubject[s.key] = QuizCore.normalizeShortAnswerCheckMode(sRaw.opts.shortAnswerCheckMode, sRaw.opts.answerMode);
      }
    }
    if (s && s.name) keys.add(LS_PREFIX + s.name + ' · 期末刷题');
  });
  keys.add(LEGACY_SHARED_KEY);
  keys.forEach(k => {
    const raw = readRawJson(storage, k);
    if (!raw) return;
    merged = QuizCore.mergeSettings(merged, {
      opts: raw.opts,
      sync: raw.sync,
      ui: raw.ui,
      uiAt: raw.ui && Number.isFinite(+raw.ui.updatedAt) ? +raw.ui.updatedAt : 0,
      modeTipDismissed: raw.modeTipDismissed,
      modeTipAt: raw.modeTipDismissed ? 1 : 0,
    });
  });
  if (Object.keys(bySubject).length) {
    merged.shortAnswerCheckBySubject = QuizCore.normalizeShortAnswerCheckBySubject(bySubject);
    merged.shortAnswerCheckBySubjectAt = 1;
  }
  return merged;
}

export const useSettingsStore = defineStore('settings', {
  state: () => ({
    data: QuizCore.normalizeSettings({}),
  }),
  actions: {
    getManager() {
      if (mgr) return mgr;
      const api = getApiAdapter();
      const storage = typeof localStorage !== 'undefined' ? localStorage : null;
      if (!api || !storage) return null;
      mgr = QuizHybrid.createSyncManager({
        adapter: api,
        subject: GLOBAL_SETTINGS_KEY,
        localKey: GLOBAL_SETTINGS_LS_KEY,
        getState: () => this.data,
        applyState: next => this.applyRemote(next),
        storage,
        normalize: QuizCore.normalizeSettings,
        merge: QuizCore.mergeSettings,
        hasData: QuizCore.hasSettingsData,
      });
      return mgr;
    },
    init(subjects) {
      const storage = typeof localStorage !== 'undefined' ? localStorage : null;
      const raw = readRawJson(storage, GLOBAL_SETTINGS_LS_KEY);
      if (raw) {
        this.data = QuizCore.normalizeSettings(raw);
      } else {
        this.data = migrateFromSubjects(storage, subjects || useCatalogStore().subjects);
        writeRawJson(storage, GLOBAL_SETTINGS_LS_KEY, this.data);
      }
      loaded = true;
      return this.data;
    },
    ensureLoaded() {
      if (!loaded) this.init(useCatalogStore().subjects);
      return this.data;
    },
    saveLocal() {
      const storage = typeof localStorage !== 'undefined' ? localStorage : null;
      return writeRawJson(storage, GLOBAL_SETTINGS_LS_KEY, this.data);
    },
    applyToState(st) {
      if (!st || typeof st !== 'object') return st;
      const s = this.ensureLoaded();
      const prevOpts = (st.opts && typeof st.opts === 'object') ? st.opts : {};
      const prevModeAt = Number.isFinite(+prevOpts.shortAnswerCheckModeAt) ? Math.max(0, +prevOpts.shortAnswerCheckModeAt) : 0;
      const nextOpts = QuizCore.stripSubjectOnlyOpts(s.opts);
      // 保留单科独立的简答/填空自动对照配置，绝不被 global-settings 覆盖。
      if (prevModeAt > 0 || prevOpts.shortAnswerCheckMode === 'off') {
        nextOpts.shortAnswerCheckMode = QuizCore.normalizeShortAnswerCheckMode(prevOpts.shortAnswerCheckMode, prevOpts.answerMode);
        nextOpts.shortAnswerCheckModeAt = prevModeAt;
      } else {
        nextOpts.shortAnswerCheckMode = QuizCore.normalizeShortAnswerCheckMode(undefined, nextOpts.answerMode);
        nextOpts.shortAnswerCheckModeAt = 0;
      }
      st.opts = nextOpts;
      st.sync = Object.assign({}, s.sync);
      st.ui = s.ui ? { compact: !!s.ui.compact, modules: Object.assign({}, s.ui.modules), updatedAt: +s.ui.updatedAt || 0 } : null;
      st.modeTipDismissed = !!s.modeTipDismissed;
      return st;
    },
    commitLocalChange() {
      this.saveLocal();
      const m = this.getManager();
      if (m && typeof m.markDirty === 'function') m.markDirty();
      if (typeof hooks.applyToAll === 'function') hooks.applyToAll();
      if (typeof hooks.persistLocalCurrent === 'function') hooks.persistLocalCurrent();
      this.schedulePush();
    },
    schedulePush() {
      if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
      if (!hooks.isCloudReady()) return;
      pushTimer = setTimeout(() => {
        pushTimer = null;
        this.syncNow({ auto: true });
      }, SYNC_DEBOUNCE_MS);
    },
    patchOpts(patch) {
      this.ensureLoaded();
      this.data.opts = QuizCore.stripSubjectOnlyOpts(
        QuizCore.normalizeOpts(Object.assign({}, this.data.opts, patch || {}, { optsAt: Date.now() }))
      );
      this.commitLocalChange();
      return this.data.opts;
    },
    patchSync(patch) {
      this.ensureLoaded();
      this.data.sync = QuizCore.normalizeSync(Object.assign({}, this.data.sync, patch || {}, { syncAt: Date.now() }));
      this.commitLocalChange();
      return this.data.sync;
    },
    setUi(uiObj) {
      this.ensureLoaded();
      const next = QuizCore.normalizeUi(uiObj);
      this.data.ui = next;
      this.data.uiAt = next && next.updatedAt ? next.updatedAt : Date.now();
      this.commitLocalChange();
      return this.data.ui;
    },
    resetUi() {
      this.ensureLoaded();
      this.data.ui = null;
      this.data.uiAt = Date.now();
      this.commitLocalChange();
      return null;
    },
    setModeTipDismissed(val) {
      this.ensureLoaded();
      this.data.modeTipDismissed = !!val;
      this.data.modeTipAt = Date.now();
      this.commitLocalChange();
      return this.data.modeTipDismissed;
    },
    setShortcutHelpDismissed(val) {
      this.ensureLoaded();
      this.data.shortcutHelpDismissed = !!val;
      this.data.shortcutHelpAt = Date.now();
      this.commitLocalChange();
      return this.data.shortcutHelpDismissed;
    },
    // 按科目集中设置简答/填空自动对照模式，写入 global-settings.shortAnswerCheckBySubject 并触发同步。
    setShortAnswerCheckForSubject(subjectKey, mode) {
      this.ensureLoaded();
      const key = typeof subjectKey === 'string' ? subjectKey.trim() : '';
      if (!key) return '';
      const normalized = QuizCore.normalizeShortAnswerCheckMode(mode, 'lenient');
      this.data.shortAnswerCheckBySubject = QuizCore.normalizeShortAnswerCheckBySubject(
        Object.assign({}, this.data.shortAnswerCheckBySubject, { [key]: normalized })
      );
      this.data.shortAnswerCheckBySubjectAt = Date.now();
      this.commitLocalChange();
      return normalized;
    },
    // 批量设置指定科目列表的简答/填空自动对照模式。
    setShortAnswerCheckForAllSubjects(subjectKeys, mode) {
      this.ensureLoaded();
      const keys = Array.isArray(subjectKeys) ? subjectKeys.filter(k => typeof k === 'string' && k.trim()) : [];
      if (!keys.length) return this.data.shortAnswerCheckBySubject;
      const normalized = QuizCore.normalizeShortAnswerCheckMode(mode, 'lenient');
      const next = Object.assign({}, this.data.shortAnswerCheckBySubject);
      keys.forEach(k => { next[k.trim()] = normalized; });
      this.data.shortAnswerCheckBySubject = QuizCore.normalizeShortAnswerCheckBySubject(next);
      this.data.shortAnswerCheckBySubjectAt = Date.now();
      this.commitLocalChange();
      return this.data.shortAnswerCheckBySubject;
    },
    // 记录登录后首轮静默 global-settings 同步 Promise，供 QuizView 在不阻塞答题的前提下等待结果。
    trackInitialSync(promise) {
      if (!promise || typeof promise.then !== 'function') return null;
      const wrapped = Promise.resolve(promise).catch(() => null);
      initialSyncPromise = wrapped;
      return wrapped;
    },
    waitForInitialSync() {
      return initialSyncPromise || Promise.resolve(null);
    },
    // 吸收来自科目云同步 / 备份导入里的配置字段（按各分组时间戳取较新值，避免旧科目覆盖全局新配置）。
    absorbFromState(rawState, opts) {
      this.ensureLoaded();
      if (!rawState || typeof rawState !== 'object') return false;
      const incoming = {
        opts: rawState.opts,
        sync: rawState.sync,
        ui: rawState.ui,
        uiAt: rawState.ui && Number.isFinite(+rawState.ui.updatedAt) ? +rawState.ui.updatedAt : 0,
        modeTipDismissed: rawState.modeTipDismissed,
        modeTipAt: rawState.modeTipDismissed ? 1 : 0,
      };
      const merged = QuizCore.mergeSettings(this.data, incoming);
      const changed = !settingsEqual(this.data, merged);
      if (changed) {
        this.data = merged;
        this.saveLocal();
        if (!opts || opts.markDirty !== false) {
          const m = this.getManager();
          if (m && typeof m.markDirty === 'function') m.markDirty();
        }
      }
      return changed;
    },
    applyRemote(next) {
      const prev = QuizCore.normalizeSettings(this.data);
      const normalized = QuizCore.normalizeSettings(next);
      this.data = normalized;
      this.saveLocal();
      const shuffleChanged = prev.opts.shuffleOptions !== normalized.opts.shuffleOptions;
      const syncChanged = prev.sync.auto !== normalized.sync.auto || prev.sync.everyMin !== normalized.sync.everyMin;
      if (typeof hooks.onRemoteApplied === 'function') {
        hooks.onRemoteApplied({ shuffleChanged, syncChanged });
      }
    },
    ensureMetaForUser(user) {
      if (!user) return null;
      const m = this.getManager();
      if (!m) return null;
      return m.ensureMeta(user.username, QuizCore.hasSettingsData(this.data), user.id);
    },
    async syncNow(opts) {
      if (!hooks.isCloudReady()) return null;
      const m = this.getManager();
      if (!m) return null;
      if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
      try {
        let res = await m.sync();
        if (res && res.status === 'conflict') {
          res = await m.resolveConflict('merge', res, { auto: !(opts && opts.auto === false) });
        }
        return res;
      } catch (e) {
        return null;
      }
    },
    async autoSyncTick() {
      if (!hooks.isCloudReady()) return null;
      const m = this.getManager();
      if (!m) return null;
      try {
        return await m.autoSyncTick();
      } catch (e) {
        return null;
      }
    },
  },
});

export function resetSettingsForTest() {
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
  mgr = null;
  loaded = false;
  initialSyncPromise = null;
  hooks = {
    isCloudReady: () => false,
    applyToAll: null,
    onRemoteApplied: null,
    persistLocalCurrent: null,
  };
}
