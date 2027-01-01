/**
 * AI 问答状态管理 store（网页/API 平台彻底拆分、配置与隐私严格隔离、站内流式对话）。
 * - 可同步非隐私配置存于 st.opts.ai（经 useSettingsStore 随 global-settings 与备份同步）：
 *   - 网页模式：`browserPlatformId` + `savedSessionUrls[browserPlatformId]`
 *   - API 模式：`apiPlatformId` + `apiProfiles[apiPlatformId]`（modelChoice/customModel/customBaseUrl）
 * - 各 API 平台密钥严格仅保存在本机 localStorage[AI_SECRETS_KEY]（按 apiPlatformId 隔离），
 *   绝不写入 st、本地快照、导出记录文本或云同步请求体。
 */
import { defineStore } from 'pinia';
import {
  CUSTOM_MODEL_VALUE,
  DEFAULT_API_PLATFORM_ID,
  DEFAULT_WEB_PLATFORM_ID,
  getApiAiPreset,
  getWebAiPreset,
  isAiProxyPreset,
  isValidApiPlatformId,
  isValidWebPlatformId,
  resolveAiApiBaseUrl,
  resolveAiModelFromProfile,
  resolveAiWebUrl,
  sanitizeHttpUrl,
} from '../domain/aiPresets.js';
import {
  buildQuestionPromptContext,
  renderAiPrompt,
  resolveFollowUpPromptTemplate,
  resolvePromptTemplate,
} from '../utils/aiPrompt.js';
import { fetchAvailableModels, streamChatCompletion, testAiConnection } from '../utils/aiClient.js';
import {
  deleteAiChatCache,
  getAiChatCache,
  makeAiChatCacheKey,
  setAiChatCache,
} from '../utils/aiChatCache.js';
import { decryptSecretsVault, encryptSecretsVault } from '../utils/secretVaultCrypto.js';
import { deleteSecretVault, fetchSecretVault, uploadSecretVault } from '../apis/secretVault.js';
import { copyText } from '../utils/backup.js';
import { AI_SECRETS_KEY, AI_WINDOW_NAME } from '../utils/constants.js';
import { QuizCore } from '../utils/storage/core.js';
import { useCatalogStore } from './catalog.js';
import { useFiltersStore } from './filters.js';
import { useProgressStore } from './progress.js';
import { useSettingsStore } from './settings.js';
import { useUiStore } from './ui.js';

/** 浏览器复用标签页句柄（仅内存会话态，不持久化）。 */
let reusedAiWindow = null;
/** 上次打开复用标签页的目标 URL。 */
let reusedAiWindowUrl = '';
/** 本机 API Key 是否已从 localStorage 装载。 */
let secretsLoaded = false;
/** 站内流式问答当前请求的 AbortController（非响应式）。 */
let askAbortController = null;

/**
 * 将明文 API Key 脱敏显示为掩码字符串。
 * @param {string} key 原始 API Key。
 * @returns {string} 脱敏掩码；空值返回空串。
 */
export function maskApiKey(key) {
  const s = String(key == null ? '' : key).trim();
  if (!s) return '';
  if (s.length >= 12) return `${s.slice(0, 3)}••••••••${s.slice(-4)}`;
  if (s.length >= 7) return `${s.slice(0, 2)}••••••${s.slice(-2)}`;
  return '••••••';
}

/**
 * 从 localStorage 安全读取各 API 平台密钥映射。
 * @returns {Record<string, string>}
 */
function readSecretsFromStorage() {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(AI_SECRETS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    Object.keys(parsed).forEach(k => {
      const v = parsed[k];
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    });
    return out;
  } catch (e) {
    return {};
  }
}

/**
 * 将 API Key 映射写回 localStorage[AI_SECRETS_KEY]；为空时移除键。
 * @param {Record<string, string>} secrets 平台 ID 到 API Key 映射。
 * @returns {boolean} 是否写入成功。
 */
function writeSecretsToStorage(secrets) {
  if (typeof localStorage === 'undefined') return false;
  try {
    const clean = {};
    Object.keys(secrets || {}).forEach(k => {
      const v = secrets[k];
      if (typeof v === 'string' && v.trim()) clean[k] = v.trim();
    });
    if (Object.keys(clean).length === 0) localStorage.removeItem(AI_SECRETS_KEY);
    else localStorage.setItem(AI_SECRETS_KEY, JSON.stringify(clean));
    return true;
  } catch (e) {
    return false;
  }
}

export const useAiStore = defineStore('ai', {
  state: () => ({
    /** 本地隐私 API Key 映射（按 apiPlatformId 存储），严禁同步或导出。 */
    secrets: {},
    /** 浏览器注意事项弹窗会话态。 */
    noticeForceNew: false,
    noticeSkipChecked: false,
    noticePendingQuestion: null,
    noticePendingPrompt: '',
    /** 剪贴板写入失败时的手动复制兜底提示词。 */
    fallbackPrompt: '',
    fallbackUrl: '',
    /** 站内流式问答弹窗会话态（按 questionKey 隔离）。 */
    askQuestion: null,
    askQuestionKey: '',
    askMessages: [],
    askStreaming: false,
    askError: '',
    askErrorCode: '',
    askDraft: '',
    /** 按 API 平台缓存本会话拉取到的可用模型列表（非持久化，不污染云同步）。 */
    fetchedModelsByPlatform: {},
    /** 零知识加密密文库状态（仅保存元数据，绝不存储同步口令）。 */
    vaultLoading: false,
    vaultBusy: false,
    vaultExists: false,
    vaultUpdatedAt: null,
    vaultLoaded: false,
    vaultError: '',
  }),
  getters: {
    /** 当前生效的可同步非隐私 AI 配置。 */
    config() {
      const settings = useSettingsStore();
      settings.ensureLoaded();
      return QuizCore.normalizeAiOpts(settings.data.opts && settings.data.opts.ai);
    },
    mode() { return this.config.mode; },
    browserPlatformId() { return this.config.browserPlatformId; },
    apiPlatformId() { return this.config.apiPlatformId; },
    promptTemplate() { return this.config.promptTemplate; },
    effectivePromptTemplate() { return resolvePromptTemplate(this.config.promptTemplate); },
    followUpPromptTemplate() { return this.config.followUpPromptTemplate; },
    effectiveFollowUpPromptTemplate() { return resolveFollowUpPromptTemplate(this.config.followUpPromptTemplate); },
    alwaysNewSession() { return this.config.alwaysNewSession; },
    skipBrowserNotice() { return this.config.skipBrowserNotice; },
    compactOnReuse() { return this.config.compactOnReuse !== false; },

    /** 网页跳转当前平台预设。 */
    currentWebPreset() { return getWebAiPreset(this.config.browserPlatformId); },
    /** API 直连当前平台预设。 */
    currentApiPreset() { return getApiAiPreset(this.config.apiPlatformId); },
    /** 兼容当前模式下的活跃平台预设（网页模式返回网页预设，API 模式返回 API 预设）。 */
    currentPreset() {
      return this.config.mode === 'api' ? this.currentApiPreset : this.currentWebPreset;
    },

    /** 网页模式各平台保存的旧会话链接映射。 */
    savedSessionUrls() { return this.config.savedSessionUrls || {}; },
    /** 当前网页平台已保存的复用会话链接。 */
    currentSavedSessionUrl() { return this.savedSessionUrls[this.config.browserPlatformId] || ''; },
    /** 当前网页平台是否已保存合法的复用会话链接。 */
    hasSavedSessionUrl() { return !!this.currentSavedSessionUrl; },

    /** API 模式各平台独立 profile 映射。 */
    apiProfiles() { return this.config.apiProfiles || {}; },
    /** 当前 API 平台的独立 profile（未配置时返回空对象形状）。 */
    currentApiProfile() {
      const p = this.apiProfiles[this.config.apiPlatformId];
      return p
        ? { modelChoice: p.modelChoice || '', customModel: p.customModel || '', customBaseUrl: p.customBaseUrl || '' }
        : { modelChoice: '', customModel: '', customBaseUrl: '' };
    },
    /** 当前 API 平台最终生效的模型名称。 */
    resolvedModel() {
      return resolveAiModelFromProfile(this.currentApiPreset, this.currentApiProfile);
    },
    /** 当前 API 平台下拉候选模型列表（内置预设 + 已选中的非预设/旧模型 + 本会话拉取结果，去重保序）。 */
    availableModelsForCurrentApi(s) {
      const presetModels = this.currentApiPreset.models || [];
      const fetched = (s.fetchedModelsByPlatform && s.fetchedModelsByPlatform[this.config.apiPlatformId]) || [];
      const savedChoice = String(this.currentApiProfile.modelChoice || '').trim();
      const extra = (savedChoice && savedChoice !== CUSTOM_MODEL_VALUE) ? [savedChoice] : [];
      const out = [];
      const seen = new Set();
      presetModels.concat(extra, fetched).forEach(m => {
        const id = String(m || '').trim();
        if (!id || seen.has(id)) return;
        seen.add(id);
        out.push(id);
      });
      return out;
    },
    /** 当前 API 平台最终生效的接口 Base URL（仅 custom 使用 customBaseUrl；反代平台随线上 apiBase 自动指向 API 服务源）。 */
    resolvedApiBaseUrl() {
      const catalog = useCatalogStore();
      return resolveAiApiBaseUrl(this.currentApiPreset, this.currentApiProfile.customBaseUrl, {
        apiBase: catalog.apiBase,
      });
    },
    /** 当前 API 平台是否经本站零日志轻量反代转发。 */
    isCurrentApiProxied() {
      return isAiProxyPreset(this.currentApiPreset);
    },

    /** 当前 API 平台已保存的本机 API Key。 */
    currentApiKey(s) {
      const pid = this.config.apiPlatformId;
      if (!secretsLoaded) return readSecretsFromStorage()[pid] || '';
      return s.secrets[pid] || '';
    },
    /** 当前 API 平台是否已配置非空 API Key。 */
    hasApiKey() { return !!this.currentApiKey; },
    /** 当前 API 平台 API Key 的脱敏掩码。 */
    maskedCurrentApiKey() { return maskApiKey(this.currentApiKey); },
    /** 本机已配置非空 API Key 的平台 ID 列表。 */
    configuredSecretPlatformIds(s) {
      const src = secretsLoaded ? (s.secrets || {}) : readSecretsFromStorage();
      return Object.keys(src).filter(k => typeof src[k] === 'string' && src[k].trim());
    },
    /** 本机是否至少配置了 1 个平台的 API Key。 */
    hasAnyApiKey() { return this.configuredSecretPlatformIds.length > 0; },
  },
  actions: {
    // ---------- 本地隐私 API Key ----------
    /** 初始化本地 API Key 缓存（只读 AI_SECRETS_KEY）。 */
    initSecrets() {
      this.secrets = readSecretsFromStorage();
      secretsLoaded = true;
      return this.secrets;
    },
    ensureSecretsLoaded() {
      if (!secretsLoaded) this.initSecrets();
      return this.secrets;
    },
    /**
     * 获取指定 API 平台的本地 API Key。
     * @param {string} [platformId] API 平台 ID（缺省为当前 apiPlatformId）。
     * @returns {string}
     */
    getApiKey(platformId) {
      this.ensureSecretsLoaded();
      const pid = platformId || this.config.apiPlatformId;
      return this.secrets[pid] || '';
    },
    /**
     * 保存指定 API 平台的 API Key 到独立本地键 AI_SECRETS_KEY（绝不写入 st 或触发云同步）。
     * @param {string} platformId API 平台 ID。
     * @param {string} rawKey 明文 API Key（空串表示清除）。
     * @returns {boolean}
     */
    setApiKey(platformId, rawKey) {
      this.ensureSecretsLoaded();
      const pid = isValidApiPlatformId(platformId)
        ? platformId
        : (String(platformId || '').trim() || DEFAULT_API_PLATFORM_ID);
      const val = String(rawKey == null ? '' : rawKey).trim();
      const next = Object.assign({}, this.secrets);
      if (val) next[pid] = val;
      else delete next[pid];
      this.secrets = next;
      return writeSecretsToStorage(next);
    },
    /** 清除指定 API 平台的本地 API Key。 */
    clearApiKey(platformId) {
      return this.setApiKey(platformId || this.config.apiPlatformId, '');
    },

    // ---------- 零知识加密云同步（仅手动触发，绝不接入自动同步） ----------
    /** 重置云端密文库状态元数据（登出时调用）。 */
    resetVaultStatus() {
      this.vaultLoading = false;
      this.vaultBusy = false;
      this.vaultExists = false;
      this.vaultUpdatedAt = null;
      this.vaultLoaded = false;
      this.vaultError = '';
    },
    /** 查询云端密文备份状态（仅元数据与密文存在性，不触碰本机 Key）。 */
    async refreshSecretVaultStatus(opts) {
      const options = opts || {};
      const catalog = useCatalogStore();
      this.vaultLoading = true;
      this.vaultError = '';
      try {
        const res = await fetchSecretVault({
          apiBase: catalog.apiBase,
          fetchImpl: options.fetchImpl,
        });
        this.vaultExists = !!(res && res.exists && res.vault);
        this.vaultUpdatedAt = (res && res.exists && Number.isFinite(Number(res.updatedAt)))
          ? Number(res.updatedAt)
          : null;
        this.vaultLoaded = true;
        return { ok: true, exists: this.vaultExists, updatedAt: this.vaultUpdatedAt };
      } catch (err) {
        this.vaultError = (err && err.message) ? err.message : '获取云端密文状态失败';
        return { ok: false, code: err && err.code ? err.code : 'error', status: err && err.status ? err.status : 0, message: this.vaultError };
      } finally {
        this.vaultLoading = false;
      }
    },
    /** 使用用户输入的同步口令在浏览器端加密本机全部 API Key 并手动上传。 */
    async uploadSecretsToVault(passphrase, opts) {
      const options = opts || {};
      this.ensureSecretsLoaded();
      const platformIds = this.configuredSecretPlatformIds;
      if (!platformIds.length) {
        return { ok: false, code: 'empty_secrets', message: '本机尚未配置任何平台的 API Key' };
      }
      const catalog = useCatalogStore();
      this.vaultBusy = true;
      this.vaultError = '';
      try {
        const envelope = await encryptSecretsVault(this.secrets, passphrase);
        const res = await uploadSecretVault(envelope, {
          apiBase: catalog.apiBase,
          fetchImpl: options.fetchImpl,
        });
        this.vaultExists = true;
        this.vaultUpdatedAt = (res && Number.isFinite(Number(res.updatedAt))) ? Number(res.updatedAt) : Date.now();
        this.vaultLoaded = true;
        return {
          ok: true,
          platforms: platformIds,
          platformNames: platformIds.map(id => getApiAiPreset(id).name),
          updatedAt: this.vaultUpdatedAt,
        };
      } catch (err) {
        const message = (err && err.message) ? err.message : '加密上传失败，请稍后重试';
        this.vaultError = message;
        return { ok: false, code: err && err.code ? err.code : 'error', status: err && err.status ? err.status : 0, message };
      } finally {
        this.vaultBusy = false;
      }
    },
    /** 拉取云端密文并在浏览器端解密，按平台合并写入本机 `xxtquiz::ai-secrets`（覆盖同名、保留其他）。 */
    async downloadSecretsFromVault(passphrase, opts) {
      const options = opts || {};
      this.ensureSecretsLoaded();
      const catalog = useCatalogStore();
      this.vaultBusy = true;
      this.vaultError = '';
      try {
        const fetched = await fetchSecretVault({
          apiBase: catalog.apiBase,
          fetchImpl: options.fetchImpl,
        });
        if (!fetched || !fetched.exists || !fetched.vault) {
          this.vaultExists = false;
          this.vaultUpdatedAt = null;
          this.vaultLoaded = true;
          return { ok: false, code: 'empty_vault', message: '云端暂无加密备份' };
        }
        const decrypted = await decryptSecretsVault(fetched.vault, passphrase);
        const syncedIds = Object.keys(decrypted);
        const merged = Object.assign({}, this.secrets, decrypted);
        const saved = writeSecretsToStorage(merged);
        if (!saved) {
          return { ok: false, code: 'storage_error', message: '写入本机浏览器存储失败，请检查存储权限' };
        }
        this.secrets = merged;
        this.vaultExists = true;
        this.vaultUpdatedAt = Number.isFinite(Number(fetched.updatedAt)) ? Number(fetched.updatedAt) : this.vaultUpdatedAt;
        this.vaultLoaded = true;
        return {
          ok: true,
          platforms: syncedIds,
          platformNames: syncedIds.map(id => getApiAiPreset(id).name),
          updatedAt: this.vaultUpdatedAt,
        };
      } catch (err) {
        const message = (err && err.message) ? err.message : '解密拉取失败，请稍后重试';
        this.vaultError = message;
        return { ok: false, code: err && err.code ? err.code : 'error', status: err && err.status ? err.status : 0, message };
      } finally {
        this.vaultBusy = false;
      }
    },
    /** 清空云端密文备份（不影响本机 API Key）。 */
    async clearSecretVault(opts) {
      const options = opts || {};
      const catalog = useCatalogStore();
      this.vaultBusy = true;
      this.vaultError = '';
      try {
        const res = await deleteSecretVault({
          apiBase: catalog.apiBase,
          fetchImpl: options.fetchImpl,
        });
        this.vaultExists = false;
        this.vaultUpdatedAt = null;
        this.vaultLoaded = true;
        return { ok: true, deleted: !!(res && res.deleted) };
      } catch (err) {
        const message = (err && err.message) ? err.message : '清空云端密文失败，请稍后重试';
        this.vaultError = message;
        return { ok: false, code: err && err.code ? err.code : 'error', status: err && err.status ? err.status : 0, message };
      } finally {
        this.vaultBusy = false;
      }
    },

    // ---------- 可同步配置 ----------
    /**
     * 局部更新可同步的 AI 非隐私配置（经 settings.patchOpts 白名单过滤并同步至各科 st.opts.ai）。
     * @param {object} patch 待更新的非隐私字段补丁。
     * @returns {object}
     */
    updateConfig(patch) {
      const settings = useSettingsStore();
      const merged = Object.assign({}, this.config, patch || {});
      const normalized = QuizCore.normalizeAiOpts(merged);
      settings.patchOpts({ ai: normalized });
      return normalized;
    },
    /** 切换工作模式（browser / api）；两种模式的平台 ID 各自独立保留。 */
    setMode(mode) { return this.updateConfig({ mode: mode === 'api' ? 'api' : 'browser' }); },
    /** 切换网页跳转平台。 */
    setBrowserPlatform(platformId) {
      const nextId = isValidWebPlatformId(platformId) ? platformId : DEFAULT_WEB_PLATFORM_ID;
      if (nextId !== this.config.browserPlatformId) {
        reusedAiWindow = null;
        reusedAiWindowUrl = '';
      }
      return this.updateConfig({ browserPlatformId: nextId });
    },
    /** 切换 API 直连平台。 */
    setApiPlatform(platformId) {
      const nextId = isValidApiPlatformId(platformId) ? platformId : DEFAULT_API_PLATFORM_ID;
      return this.updateConfig({ apiPlatformId: nextId });
    },
    /**
     * 更新指定 API 平台的独立 profile（modelChoice / customModel / customBaseUrl）。
     * @param {string} [platformId] API 平台 ID。
     * @param {object} patch 待更新字段。
     * @returns {object}
     */
    setApiProfile(platformId, patch) {
      const pid = isValidApiPlatformId(platformId) ? platformId : this.config.apiPlatformId;
      const nextProfiles = Object.assign({}, this.apiProfiles);
      const cur = nextProfiles[pid] || { modelChoice: '', customModel: '', customBaseUrl: '' };
      const merged = {
        modelChoice: typeof (patch && patch.modelChoice) === 'string' ? patch.modelChoice.trim() : (cur.modelChoice || ''),
        customModel: typeof (patch && patch.customModel) === 'string' ? patch.customModel.trim() : (cur.customModel || ''),
        customBaseUrl: typeof (patch && patch.customBaseUrl) === 'string' ? patch.customBaseUrl.trim() : (cur.customBaseUrl || ''),
      };
      if (!merged.modelChoice && !merged.customModel && !merged.customBaseUrl) {
        delete nextProfiles[pid];
      } else {
        nextProfiles[pid] = merged;
      }
      return this.updateConfig({ apiProfiles: nextProfiles });
    },
    setApiModelChoice(choice) {
      return this.setApiProfile(this.config.apiPlatformId, { modelChoice: String(choice == null ? '' : choice) });
    },
    setApiCustomModel(model) {
      return this.setApiProfile(this.config.apiPlatformId, { customModel: String(model == null ? '' : model) });
    },
    setApiCustomBaseUrl(url) {
      return this.setApiProfile(this.config.apiPlatformId, { customBaseUrl: String(url == null ? '' : url) });
    },
    /** 更新首次/新开会话提示词模板（空串表示使用默认教学版模板）。 */
    setPromptTemplate(tpl) { return this.updateConfig({ promptTemplate: typeof tpl === 'string' ? tpl : '' }); },
    /** 恢复默认首次/新开会话提示词模板。 */
    resetPromptTemplate() { return this.updateConfig({ promptTemplate: '' }); },
    /** 更新复用旧会话提示词模板（空串表示使用默认精简续问模板）。 */
    setFollowUpPromptTemplate(tpl) { return this.updateConfig({ followUpPromptTemplate: typeof tpl === 'string' ? tpl : '' }); },
    /** 恢复默认复用旧会话提示词模板。 */
    resetFollowUpPromptTemplate() { return this.updateConfig({ followUpPromptTemplate: '' }); },
    /** 设置是否每次浏览器跳转都新开会话。 */
    setAlwaysNewSession(val) { return this.updateConfig({ alwaysNewSession: !!val }); },
    /** 设置是否跳过浏览器跳转前注意事项弹窗。 */
    setSkipBrowserNotice(val) { return this.updateConfig({ skipBrowserNotice: !!val }); },
    /** 设置复用旧会话时是否自动使用精简提示词。 */
    setCompactOnReuse(val) { return this.updateConfig({ compactOnReuse: !!val }); },

    /**
     * 保存指定网页平台的复用会话链接（仅接受 http/https，空串表示清除）。
     * @param {string} [platformId] 网页平台 ID（缺省为当前 browserPlatformId）。
     * @param {string} rawUrl 用户粘贴的旧会话 URL。
     * @returns {{ ok: boolean, cleared: boolean, url: string }}
     */
    setSavedSessionUrl(platformId, rawUrl) {
      const pid = isValidWebPlatformId(platformId) ? platformId : this.config.browserPlatformId;
      const trimmed = String(rawUrl == null ? '' : rawUrl).trim();
      const nextMap = Object.assign({}, this.savedSessionUrls);
      if (!trimmed) {
        delete nextMap[pid];
        if (pid === this.config.browserPlatformId) {
          reusedAiWindow = null;
          reusedAiWindowUrl = '';
        }
        this.updateConfig({ savedSessionUrls: nextMap });
        return { ok: true, cleared: true, url: '' };
      }
      const clean = sanitizeHttpUrl(trimmed);
      if (!clean) return { ok: false, cleared: false, url: '' };
      nextMap[pid] = clean.slice(0, 500);
      if (pid === this.config.browserPlatformId && reusedAiWindowUrl && reusedAiWindowUrl !== nextMap[pid]) {
        reusedAiWindow = null;
        reusedAiWindowUrl = '';
      }
      this.updateConfig({ savedSessionUrls: nextMap });
      return { ok: true, cleared: false, url: nextMap[pid] };
    },
    /** 清空指定网页平台的复用会话链接并复位窗口句柄。 */
    clearSavedSessionUrl(platformId) {
      return this.setSavedSessionUrl(platformId || this.config.browserPlatformId, '');
    },

    // ---------- 提示词渲染 ----------
    /**
     * 判断本次浏览器跳转是否属于「复用已有会话」。
     * @param {boolean} [forceNew] 是否强制新开会话。
     * @returns {boolean}
     */
    isReusingExistingSession(forceNew) {
      if (forceNew || this.config.alwaysNewSession) return false;
      if (sanitizeHttpUrl(this.currentSavedSessionUrl)) return true;
      return !!(reusedAiWindow && !reusedAiWindow.closed);
    },
    /**
     * 基于当前题目、科目及选项展示顺序渲染提示词。
     * @param {object} q 题目对象。
     * @param {{ compact?: boolean, forceNew?: boolean }} [opts] 渲染选项。
     * @returns {string}
     */
    renderPromptForQuestion(q, opts) {
      const options = opts || {};
      const useCompact = typeof options.compact === 'boolean'
        ? options.compact
        : (this.compactOnReuse && this.isReusingExistingSession(!!options.forceNew));
      const catalog = useCatalogStore();
      const progress = useProgressStore();
      const filters = useFiltersStore();
      const ctx = buildQuestionPromptContext(q, {
        subjectName: catalog.activeSubject ? catalog.activeSubject.name : '',
        subjectKey: catalog.activeKey || '',
        st: progress.st,
        verdict: filters.verdict,
      });
      return renderAiPrompt(this.config.promptTemplate, ctx, {
        compact: useCompact,
        followUpTemplate: this.config.followUpPromptTemplate,
      });
    },

    /**
     * 拉取当前 API 平台账号实际可用的对话模型列表，并合并到当前平台下拉选项（失败保留内置预设）。
     * @param {{ fetchImpl?: typeof fetch, apiKeyOverride?: string }} [opts]
     * @returns {Promise<{ ok: boolean, models?: string[], addedCount?: number, message: string, code?: string }>}
     */
    async fetchModelsForCurrentApi(opts) {
      const options = opts || {};
      const pid = this.config.apiPlatformId;
      const key = typeof options.apiKeyOverride === 'string'
        ? options.apiKeyOverride.trim()
        : this.currentApiKey;
      try {
        const { models } = await fetchAvailableModels({
          baseUrl: this.resolvedApiBaseUrl,
          apiKey: key,
          fetchImpl: options.fetchImpl,
        });
        const presetSet = new Set(this.currentApiPreset.models || []);
        const addedCount = models.filter(m => !presetSet.has(m)).length;
        this.fetchedModelsByPlatform = Object.assign({}, this.fetchedModelsByPlatform, {
          [pid]: models,
        });
        return {
          ok: true,
          models,
          addedCount,
          message: models.length
            ? `已拉取 ${models.length} 个可用模型${addedCount > 0 ? `（新增 ${addedCount} 个）` : ''}`
            : '接口未返回可用的对话模型，已保留内置预设',
        };
      } catch (err) {
        return {
          ok: false,
          code: err && err.code ? err.code : 'error',
          message: (err && err.message) ? err.message : '拉取模型失败，已保留内置预设。',
        };
      }
    },

    // ---------- API 测试连接 ----------
    /**
     * 测试当前 API 平台连接可用性（发送极短 max_tokens=1 请求）。
     * @param {{ fetchImpl?: typeof fetch, apiKeyOverride?: string }} [opts] 可选覆盖参数。
     * @returns {Promise<{ ok: boolean, model?: string, latencyMs?: number, message: string, code?: string }>}
     */
    async testCurrentApiConnection(opts) {
      const options = opts || {};
      const key = typeof options.apiKeyOverride === 'string'
        ? options.apiKeyOverride.trim()
        : this.currentApiKey;
      try {
        const res = await testAiConnection({
          platformId: this.config.apiPlatformId,
          baseUrl: this.resolvedApiBaseUrl,
          apiKey: key,
          model: this.resolvedModel,
          fetchImpl: options.fetchImpl,
        });
        return {
          ok: true,
          model: res.model,
          latencyMs: res.latencyMs,
          message: `连接成功（${res.model} · ${res.latencyMs}ms）`,
        };
      } catch (err) {
        return {
          ok: false,
          code: err && err.code ? err.code : 'error',
          message: (err && err.message) ? err.message : '连接失败，请检查配置。',
        };
      }
    },

    // ---------- 浏览器跳转模式 ----------
    /**
     * 在浏览器中打开或复用当前网页平台会话标签页。
     * 优先级：1) 强制新开 / alwaysNewSession → _blank（支持时带 ?q=）；
     * 2) 当前网页平台保存的 savedSessionUrl → 直达旧链接（不拼 ?q=）；
     * 3) 同名窗口 AI_WINDOW_NAME 聚焦复用或新建。
     * @param {object} [opts]
     * @returns {{ ok: boolean, reused: boolean, blocked: boolean, url: string, prefilled?: boolean, usedSavedUrl?: boolean, missingUrl?: boolean }}
     */
    openInBrowser(opts) {
      const options = opts || {};
      const forceNew = !!options.forceNew;
      const promptText = options.promptText || '';
      const baseUrl = resolveAiWebUrl(this.currentWebPreset, '', { prefill: false });
      const newSessionUrl = resolveAiWebUrl(this.currentWebPreset, promptText, { prefill: true });
      const prefilled = !!(newSessionUrl && baseUrl && newSessionUrl !== baseUrl);
      const savedUrl = sanitizeHttpUrl(this.currentSavedSessionUrl);

      const winOpen = typeof options.windowOpen === 'function'
        ? options.windowOpen
        : (typeof window !== 'undefined' && typeof window.open === 'function' ? window.open.bind(window) : null);

      if (forceNew || this.config.alwaysNewSession) {
        if (!newSessionUrl) {
          return { ok: false, reused: false, blocked: false, missingUrl: true, prefilled: false, usedSavedUrl: false, url: '' };
        }
        if (!winOpen) {
          return { ok: false, reused: false, blocked: true, prefilled, usedSavedUrl: false, url: newSessionUrl };
        }
        const win = winOpen(newSessionUrl, '_blank', 'noopener,noreferrer');
        return { ok: !!win, reused: false, blocked: !win, prefilled, usedSavedUrl: false, url: newSessionUrl };
      }

      if (savedUrl) {
        if (!winOpen) {
          return { ok: false, reused: false, blocked: true, prefilled: false, usedSavedUrl: true, url: savedUrl };
        }
        if (reusedAiWindow && !reusedAiWindow.closed && reusedAiWindowUrl === savedUrl) {
          try { if (typeof reusedAiWindow.focus === 'function') reusedAiWindow.focus(); } catch (e) { /* 忽略 */ }
          return { ok: true, reused: true, blocked: false, prefilled: false, usedSavedUrl: true, url: savedUrl };
        }
        const win = winOpen(savedUrl, AI_WINDOW_NAME);
        if (!win) {
          return { ok: false, reused: false, blocked: true, prefilled: false, usedSavedUrl: true, url: savedUrl };
        }
        reusedAiWindow = win;
        reusedAiWindowUrl = savedUrl;
        try { if (typeof win.focus === 'function') win.focus(); } catch (e) { /* 忽略 */ }
        return { ok: true, reused: true, blocked: false, prefilled: false, usedSavedUrl: true, url: savedUrl };
      }

      if (!newSessionUrl) {
        return { ok: false, reused: false, blocked: false, missingUrl: true, prefilled: false, usedSavedUrl: false, url: '' };
      }
      if (!winOpen) {
        return { ok: false, reused: false, blocked: true, prefilled, usedSavedUrl: false, url: newSessionUrl };
      }

      if (reusedAiWindow && !reusedAiWindow.closed) {
        try { if (typeof reusedAiWindow.focus === 'function') reusedAiWindow.focus(); } catch (e) { /* 忽略 */ }
        return { ok: true, reused: true, blocked: false, prefilled: false, usedSavedUrl: false, url: baseUrl };
      }

      const win = winOpen('', AI_WINDOW_NAME);
      if (!win) {
        return { ok: false, reused: false, blocked: true, prefilled, usedSavedUrl: false, url: newSessionUrl };
      }
      let isExistingExternal = false;
      let isBlank = false;
      try {
        const href = win.location && win.location.href;
        isBlank = !href || href === 'about:blank';
      } catch (e) {
        isExistingExternal = true;
      }

      reusedAiWindow = win;
      if (isExistingExternal) {
        try { if (typeof win.focus === 'function') win.focus(); } catch (e) { /* 忽略 */ }
        return { ok: true, reused: true, blocked: false, prefilled: false, usedSavedUrl: false, url: baseUrl };
      }
      if (isBlank) {
        reusedAiWindowUrl = newSessionUrl;
        try {
          if (win.location && typeof win.location.href === 'string') win.location.href = newSessionUrl;
          else winOpen(newSessionUrl, AI_WINDOW_NAME);
        } catch (e) {
          winOpen(newSessionUrl, AI_WINDOW_NAME);
        }
        try { if (typeof win.focus === 'function') win.focus(); } catch (e) { /* 忽略 */ }
        return { ok: true, reused: false, blocked: false, prefilled, usedSavedUrl: false, url: newSessionUrl };
      }
      try { if (typeof win.focus === 'function') win.focus(); } catch (e) { /* 忽略 */ }
      return { ok: true, reused: true, blocked: false, prefilled: false, usedSavedUrl: false, url: baseUrl };
    },

    /** 执行浏览器跳转提问（自动复制提示词 + 打开/复用网页平台）。 */
    async executeBrowserAsk(q, opts) {
      const options = opts || {};
      const ui = useUiStore();
      const forceNew = !!options.forceNew;
      const reusing = this.isReusingExistingSession(forceNew);
      const compactUsed = reusing && this.compactOnReuse;
      const promptText = this.renderPromptForQuestion(q, { compact: compactUsed });
      const copyFn = typeof options.copyFn === 'function' ? options.copyFn : copyText;
      let copied = false;
      try {
        await copyFn(promptText);
        copied = true;
      } catch (e) {
        copied = false;
      }

      const openRes = this.openInBrowser({
        promptText,
        forceNew,
        windowOpen: options.windowOpen,
      });

      if (openRes.missingUrl) {
        this.fallbackPrompt = promptText;
        this.fallbackUrl = '';
        ui.showToast('当前网页平台地址无效，请检查设置', 'warn');
        return Object.assign({ copied, promptText, compactUsed }, openRes);
      }

      if (!copied || openRes.blocked) {
        this.fallbackPrompt = promptText;
        this.fallbackUrl = openRes.url;
        this.noticeForceNew = forceNew;
        this.noticeSkipChecked = this.skipBrowserNotice;
        ui.openAiNoticeModal();
        if (!copied) ui.showToast('自动复制失败，请在弹窗中手动复制提示词', 'warn');
        else if (openRes.blocked) ui.showToast('浏览器拦截了新窗口，请点击弹窗内链接手动打开', 'warn');
      } else {
        this.fallbackPrompt = '';
        this.fallbackUrl = '';
        if (openRes.usedSavedUrl) {
          ui.showToast('提示词已复制，已打开你保存的旧会话链接，直接粘贴即可', 'ok');
        } else if (openRes.prefilled) {
          ui.showToast(`已打开 ${this.currentWebPreset.name} 新会话并预填提问（提示词已同步复制）`, 'ok');
        } else {
          const actionTip = openRes.reused ? '已切换到之前的 AI 会话标签页' : `已打开 ${this.currentWebPreset.name} 新会话`;
          ui.showToast(`提示词已复制，${actionTip}，直接粘贴即可`, 'ok');
        }
      }
      return Object.assign({ copied, promptText, compactUsed }, openRes);
    },

    // ---------- 站内 API 流式问答模式 ----------
    /** 生成按科目与题号隔离的缓存键（`${subjectId}::${questionId}`）。 */
    questionKeyOf(q) {
      if (!q) return '';
      const catalog = useCatalogStore();
      return makeAiChatCacheKey(catalog.activeKey, q.id);
    },
    /** 仅将当前题目的有效完成对话持久化到独立 localStorage LRU 缓存。 */
    persistCurrentChatCache() {
      if (!this.askQuestionKey) return false;
      return setAiChatCache(this.askQuestionKey, this.askMessages, {
        provider: this.config.apiPlatformId,
        model: this.resolvedModel,
      });
    },
    /** 停止当前正在进行的流式生成。 */
    stopAskStream() {
      if (askAbortController) {
        try { askAbortController.abort(); } catch (e) { /* 忽略 */ }
        askAbortController = null;
      }
      this.askStreaming = false;
    },
    /** 清空当前题目的站内对话、同步移除本地缓存并中止在途请求。 */
    clearAskChat() {
      this.stopAskStream();
      this.askMessages = [];
      this.askError = '';
      this.askErrorCode = '';
      if (this.askQuestionKey) deleteAiChatCache(this.askQuestionKey);
    },
    /** 打开站内流式问答弹窗；命中本地 LRU 缓存时直接恢复对话且不自动重发首次请求。 */
    async openAskDialog(q, opts) {
      if (!q) return false;
      const options = opts || {};
      const ui = useUiStore();
      const qKey = this.questionKeyOf(q);
      if (this.askQuestionKey !== qKey) {
        // 切题前若上一题已有有效部分输出且仍在流式生成，先落盘再中止。
        if (this.askStreaming && this.askQuestionKey) this.persistCurrentChatCache();
        this.stopAskStream();
        this.askQuestion = q;
        this.askQuestionKey = qKey;
        this.askError = '';
        this.askErrorCode = '';
        this.askDraft = '';
        const cached = getAiChatCache(qKey);
        this.askMessages = cached ? cached.messages.map(m => Object.assign({}, m)) : [];
      } else {
        this.askQuestion = q;
        if (!this.askMessages.length) {
          const cached = getAiChatCache(qKey);
          if (cached) this.askMessages = cached.messages.map(m => Object.assign({}, m));
        }
      }
      ui.openAiAskModal();
      if (!this.askMessages.length && options.autoSend !== false) {
        const initialPrompt = this.renderPromptForQuestion(q, { compact: false });
        return this.sendAskMessage(initialPrompt, { isInitial: true, fetchImpl: options.fetchImpl });
      }
      return { openedAsk: true, reusedChat: this.askMessages.length > 0 };
    },
    /**
     * 内部公共流式请求执行器：供发送新消息与按条重新生成复用。
     * 仅在流式正常完成或中断/报错但已有非空正文时写入本地 LRU 缓存。
     */
    async _runAskStream(opts) {
      const options = opts || {};
      const activeKey = this.askQuestionKey;
      const targetIdx = options.targetIdx;
      const payloadMessages = options.payloadMessages || [];

      const ctrl = new AbortController();
      askAbortController = ctrl;
      this.askStreaming = true;

      try {
        const res = await streamChatCompletion({
          baseUrl: this.resolvedApiBaseUrl,
          apiKey: this.currentApiKey,
          model: this.resolvedModel,
          messages: payloadMessages,
          signal: ctrl.signal,
          fetchImpl: options.fetchImpl,
          onDelta: (_delta, fullText) => {
            if (this.askQuestionKey !== activeKey) return;
            const list = this.askMessages.slice();
            if (list[targetIdx]) {
              list[targetIdx] = Object.assign({}, list[targetIdx], { content: fullText });
              this.askMessages = list;
            }
          },
        });
        if (this.askQuestionKey === activeKey) {
          this.persistCurrentChatCache();
        }
        return { ok: true, text: res.text, model: res.model };
      } catch (err) {
        if (this.askQuestionKey !== activeKey) return { ok: false, stale: true };
        const hasPartial = !!(this.askMessages[targetIdx] && String(this.askMessages[targetIdx].content || '').trim());
        if (err && err.code === 'aborted') {
          if (hasPartial) {
            this.persistCurrentChatCache();
          } else if (this.askMessages[targetIdx]) {
            this.askMessages = this.askMessages.slice(0, targetIdx);
          }
          return { ok: false, aborted: true };
        }
        this.askError = (err && err.message) ? err.message : '请求失败，请稍后重试。';
        this.askErrorCode = (err && err.code) ? err.code : 'error';
        // 若还未输出任何正文，移除空的 assistant 占位气泡，避免界面留白且不覆盖既有缓存。
        if (!hasPartial && this.askMessages[targetIdx]) {
          this.askMessages = this.askMessages.slice(0, targetIdx);
        } else if (hasPartial) {
          this.persistCurrentChatCache();
        }
        return { ok: false, code: this.askErrorCode, error: this.askError };
      } finally {
        if (askAbortController === ctrl) askAbortController = null;
        if (this.askQuestionKey === activeKey) this.askStreaming = false;
      }
    },
    /** 发送一轮站内 API 流式消息（仅在完成或带有效内容中止时写入本地缓存）。 */
    async sendAskMessage(rawText, opts) {
      const options = opts || {};
      const text = String(rawText == null ? '' : rawText).trim();
      if (!text || this.askStreaming) return { skipped: true };

      this.stopAskStream();
      this.askError = '';
      this.askErrorCode = '';

      const userMsg = {
        id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        content: text,
        isInitial: !!options.isInitial,
      };
      const assistantMsg = {
        id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: '',
      };
      this.askMessages = [...this.askMessages, userMsg, assistantMsg];

      const payloadMessages = this.askMessages
        .slice(0, -1)
        .map(m => ({ role: m.role, content: m.content }));

      return this._runAskStream({
        targetIdx: this.askMessages.length - 1,
        payloadMessages,
        fetchImpl: options.fetchImpl,
      });
    },
    /**
     * 按条重新生成指定 AI 回复：
     * - 保留该条回复对应的用户提问及之前全部上下文，截断其之后的后续消息；
     * - 若对应的是第一轮（isInitial），强制使用当前题目完整真实上下文（绝不发送 UI 摘要文案）；
     * - 流式生成中禁止并发重发；完成或带有效内容中止后同步更新本地 LRU 缓存。
     * @param {string} targetMsgId 目标 AI 消息 ID。
     * @param {{ fetchImpl?: typeof fetch }} [opts]
     */
    async regenerateAssistantMessage(targetMsgId, opts) {
      if (this.askStreaming) return { skipped: true };
      const idx = this.askMessages.findIndex(m => m && m.id === targetMsgId && m.role === 'assistant');
      if (idx < 0) return { skipped: true };

      let userIdx = -1;
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (this.askMessages[i] && this.askMessages[i].role === 'user') {
          userIdx = i;
          break;
        }
      }
      if (userIdx < 0) return { skipped: true };

      const options = opts || {};
      let keptMessages = this.askMessages.slice(0, userIdx + 1).map(m => Object.assign({}, m));
      const targetUserMsg = keptMessages[userIdx];
      // 防错：首轮 UI 只展示摘要，重发时始终确保请求体携带完整真实题目上下文。
      if (targetUserMsg.isInitial && this.askQuestion) {
        targetUserMsg.content = this.renderPromptForQuestion(this.askQuestion, { compact: false });
      }

      this.askError = '';
      this.askErrorCode = '';
      const assistantMsg = {
        id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: '',
      };
      this.askMessages = [...keptMessages, assistantMsg];

      const payloadMessages = keptMessages.map(m => ({ role: m.role, content: m.content }));
      return this._runAskStream({
        targetIdx: keptMessages.length,
        payloadMessages,
        fetchImpl: options.fetchImpl,
      });
    },
    /**
     * 当上一轮请求未输出任何正文就报错（末尾停在 user 消息）时，重试该轮生成。
     * @param {{ fetchImpl?: typeof fetch }} [opts]
     */
    async regenerateLastTurn(opts) {
      if (this.askStreaming) return { skipped: true };
      const len = this.askMessages.length;
      if (!len) return { skipped: true };
      const last = this.askMessages[len - 1];
      if (last && last.role === 'assistant') {
        return this.regenerateAssistantMessage(last.id, opts);
      }
      if (!last || last.role !== 'user') return { skipped: true };

      const options = opts || {};
      const keptMessages = this.askMessages.map(m => Object.assign({}, m));
      const targetUserMsg = keptMessages[keptMessages.length - 1];
      if (targetUserMsg.isInitial && this.askQuestion) {
        targetUserMsg.content = this.renderPromptForQuestion(this.askQuestion, { compact: false });
      }

      this.askError = '';
      this.askErrorCode = '';
      const assistantMsg = {
        id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: '',
      };
      this.askMessages = [...keptMessages, assistantMsg];

      const payloadMessages = keptMessages.map(m => ({ role: m.role, content: m.content }));
      return this._runAskStream({
        targetIdx: keptMessages.length,
        payloadMessages,
        fetchImpl: options.fetchImpl,
      });
    },
    /** 关闭站内流式问答弹窗并中止在途生成。 */
    closeAskDialog() {
      this.stopAskStream();
      useUiStore().closeAiAskModal();
    },
    /** 站内 API 受限（如 CORS/网络）时，一键改用网页跳转兜底。 */
    async fallbackAskToBrowser(opts) {
      const q = this.askQuestion;
      this.closeAskDialog();
      if (!q) return false;
      return this.executeBrowserAsk(q, opts);
    },

    // ---------- 题卡「问 AI」/ Q 键统一入口 ----------
    /**
     * 题卡点击「问 AI」或按 `Q` 的统一入口：
     * - API 模式且当前平台已填 Key：直接打开 AiAskDialog 站内流式问答；
     * - API 模式但未填 Key：友好提示去设置填写或切换浏览器跳转，并打开设置弹窗；
     * - 浏览器模式：遵循 skipBrowserNotice 开关弹注意事项或直接跳转。
     * @param {object} q 题目对象。
     * @param {{ forceNew?: boolean, forceBrowser?: boolean, fetchImpl?: typeof fetch }} [opts]
     * @returns {Promise<object|boolean>}
     */
    async requestAskAi(q, opts) {
      if (!q) return false;
      const options = opts || {};
      const ui = useUiStore();
      if (this.mode === 'api' && !options.forceBrowser) {
        if (this.hasApiKey) {
          return this.openAskDialog(q, { fetchImpl: options.fetchImpl });
        }
        ui.showToast(`尚未配置「${this.currentApiPreset.name}」的 API Key，请前往设置填写或改用浏览器跳转`, 'warn');
        ui.openAiSettingsModal();
        return { missingKey: true };
      }
      if (!this.skipBrowserNotice) {
        this.fallbackPrompt = '';
        this.fallbackUrl = '';
        this.noticeForceNew = !!options.forceNew;
        this.noticeSkipChecked = false;
        this.noticePendingQuestion = q;
        this.noticePendingPrompt = this.renderPromptForQuestion(q, { forceNew: !!options.forceNew });
        ui.openAiNoticeModal();
        return { openedNotice: true };
      }
      return this.executeBrowserAsk(q, { forceNew: !!options.forceNew });
    },
    /** 在注意事项弹窗点击「继续前往 / 新开会话前往」后执行跳转。 */
    async confirmBrowserNotice(opts) {
      const options = opts || {};
      const ui = useUiStore();
      const skip = typeof options.skipNext === 'boolean' ? options.skipNext : this.noticeSkipChecked;
      if (skip) this.setSkipBrowserNotice(true);
      const q = this.noticePendingQuestion;
      const forceNew = typeof options.forceNew === 'boolean' ? options.forceNew : this.noticeForceNew;
      if (!q) {
        ui.closeAiNoticeModal();
        return false;
      }
      const res = await this.executeBrowserAsk(q, {
        forceNew,
        copyFn: options.copyFn,
        windowOpen: options.windowOpen,
      });
      if (res.copied && res.ok) {
        this.noticePendingQuestion = null;
        this.noticePendingPrompt = '';
        ui.closeAiNoticeModal();
      }
      return res;
    },
    /** 关闭并清理浏览器注意事项弹窗会话态。 */
    cancelBrowserNotice() {
      this.noticePendingQuestion = null;
      this.noticePendingPrompt = '';
      this.fallbackPrompt = '';
      this.fallbackUrl = '';
      useUiStore().closeAiNoticeModal();
    },
  },
});

/** 测试夹具：复位模块级窗口句柄、密钥缓存与站内流式对话状态。 */
export function resetAiForTest() {
  if (askAbortController) {
    try { askAbortController.abort(); } catch (e) { /* 忽略 */ }
    askAbortController = null;
  }
  reusedAiWindow = null;
  reusedAiWindowUrl = '';
  secretsLoaded = false;
}
