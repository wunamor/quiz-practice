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
  renderAiFocusedQuestionPrompt,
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
/** 站内流式问答各题目并发请求的 AbortController 映射（非响应式，按 cacheKey 隔离并带 runId 防竞态）。 */
const askAbortControllers = new Map();
/** 单调递增的流式任务运行 ID。 */
let askRunSeq = 0;

/**
 * 创建空的单题会话对象。
 * @param {object|null} question 题目对象。
 */
function createAskSession(question) {
  return {
    question: question || null,
    messages: [],
    streaming: false,
    error: '',
    errorCode: '',
    draft: '',
  };
}

/**
 * 创建一条固化当前厂商名与模型名的 assistant 占位消息。
 * 后续切换顶部下拉框绝不会影响该条消息的标签。
 * @param {{ id?: string, name?: string } | null} preset 创建时的 API 平台预设。
 * @param {string} model 创建时的模型名。
 */
function createAssistantMessage(preset, model) {
  const providerId = preset && typeof preset.id === 'string' ? preset.id.trim() : '';
  const providerLabel = preset && typeof preset.name === 'string' ? preset.name.trim() : '';
  const modelName = typeof model === 'string' ? model.trim() : '';
  return {
    id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'assistant',
    content: '',
    status: 'streaming',
    providerId,
    providerLabel,
    model: modelName,
  };
}

/**
 * 从本地缓存恢复消息列表，兼容旧缓存缺少 providerLabel / model 字段的回退显示：
 * 仅回退到该条缓存条目自身的 provider/model 元信息，绝不读取当前顶栏下拉框状态。
 * @param {{ messages?: Array<object>, provider?: string, model?: string } | null} cached
 * @returns {Array<object>}
 */
function hydrateCachedMessages(cached) {
  if (!cached || !Array.isArray(cached.messages)) return [];
  const fallbackProviderId = (typeof cached.provider === 'string' && isValidApiPlatformId(cached.provider))
    ? cached.provider
    : '';
  const fallbackProviderLabel = fallbackProviderId ? getApiAiPreset(fallbackProviderId).name : '';
  const fallbackModel = typeof cached.model === 'string' ? cached.model.trim() : '';

  return cached.messages.map(m => {
    const copy = Object.assign({}, m);
    if (copy.role === 'assistant') {
      if (!copy.providerLabel) {
        if (copy.providerId && isValidApiPlatformId(copy.providerId)) {
          copy.providerLabel = getApiAiPreset(copy.providerId).name;
        } else if (fallbackProviderLabel) {
          copy.providerLabel = fallbackProviderLabel;
        }
      }
      if (!copy.providerId && fallbackProviderId) {
        copy.providerId = fallbackProviderId;
      }
      if (!copy.model && fallbackModel) {
        copy.model = fallbackModel;
      }
    }
    return copy;
  });
}

/**
 * 过滤构造发给 API 的对话消息，剔除空内容的占位/已停止助手消息。
 * @param {Array<object>} messages
 * @returns {Array<{ role: string, content: string }>}
 */
function toApiPayloadMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: m.role, content: m.content }));
}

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
    /** 站内流式问答弹窗会话态（askSessions 按 cacheKey 托管全部并发会话；ask* 字段为当前选中题目的响应式投影）。 */
    askSessions: {},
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
    autoAskOnOpen() { return this.config.autoAskOnOpen === true; },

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
      const nextChoice = String(choice == null ? '' : choice).trim();
      const patch = { modelChoice: nextChoice };
      if (this.config.apiPlatformId === 'custom' && nextChoice !== CUSTOM_MODEL_VALUE) {
        patch.customModel = nextChoice;
      }
      return this.setApiProfile(this.config.apiPlatformId, patch);
    },
    setApiCustomModel(model) {
      const nextModel = String(model == null ? '' : model).trim();
      const patch = { customModel: nextModel };
      if (this.config.apiPlatformId === 'custom') {
        const available = this.availableModelsForCurrentApi || [];
        patch.modelChoice = available.includes(nextModel)
          ? nextModel
          : (nextModel ? CUSTOM_MODEL_VALUE : '');
      }
      return this.setApiProfile(this.config.apiPlatformId, patch);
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
    /** 设置打开「问 AI」弹窗（无历史且非生成中）时是否自动发送完整讲解。 */
    setAutoAskOnOpen(val) { return this.updateConfig({ autoAskOnOpen: !!val }); },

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
     * 渲染首轮「定向提问」实际发送内容（完整题目上下文 + 用户具体问题 + 不展开通用模板指令）。
     * @param {object} q 题目对象。
     * @param {string} userQuestion 用户输入的局部问题或定向快捷胶囊文案。
     * @returns {string}
     */
    renderFocusedPromptForQuestion(q, userQuestion) {
      const catalog = useCatalogStore();
      const progress = useProgressStore();
      const filters = useFiltersStore();
      const ctx = buildQuestionPromptContext(q, {
        subjectName: catalog.activeSubject ? catalog.activeSubject.name : '',
        subjectKey: catalog.activeKey || '',
        st: progress.st,
        verdict: filters.verdict,
      });
      return renderAiFocusedQuestionPrompt(ctx, userQuestion);
    },

    /**
     * 构造真正发送给 API 的消息列表：
     * - `isInitial` 首轮：强制重建完整「首次/新开会话」模板内容；
     * - `hasQuestionContext` 定向首轮：保留用户气泡文案展示，请求体重建完整题目上下文 + 用户问题。
     * @param {Array<object>} messages 历史消息数组。
     * @param {object|null} qRef 当前题目对象。
     * @returns {Array<{ role: string, content: string }>}
     */
    _buildApiPayloadMessages(messages, qRef) {
      const out = [];
      (Array.isArray(messages) ? messages : []).forEach(m => {
        if (!m || (m.role !== 'user' && m.role !== 'assistant')) return;
        const rawContent = typeof m.content === 'string' ? m.content : '';
        if (!rawContent.trim()) return;
        let content = rawContent;
        if (m.role === 'user' && m.isInitial && qRef) {
          content = this.renderPromptForQuestion(qRef, { compact: false });
        } else if (m.role === 'user' && m.hasQuestionContext && qRef) {
          content = this.renderFocusedPromptForQuestion(qRef, rawContent);
        }
        out.push({ role: m.role, content });
      });
      return out;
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
    /** 查询指定题目（或 cacheKey）当前是否在后台/前台流式生成中。 */
    isAskStreamingFor(qOrKey) {
      const key = typeof qOrKey === 'string' ? qOrKey : this.questionKeyOf(qOrKey);
      if (!key) return false;
      const session = this.askSessions && this.askSessions[key];
      return !!(session && session.streaming);
    },
    /** 获取或初始化指定 cacheKey 的内存会话对象。 */
    _ensureAskSession(key, question) {
      if (!key) return null;
      const existing = this.askSessions[key];
      if (existing) {
        if (question) existing.question = question;
        return existing;
      }
      const created = createAskSession(question);
      this.askSessions = Object.assign({}, this.askSessions, { [key]: created });
      return created;
    },
    /** 更新指定 cacheKey 的会话字段；若恰为当前选中题目则同步投影到 ask* 字段。 */
    _patchAskSession(key, patch) {
      if (!key) return null;
      const base = this.askSessions[key] || createAskSession(key === this.askQuestionKey ? this.askQuestion : null);
      const next = Object.assign({}, base, patch || {});
      this.askSessions = Object.assign({}, this.askSessions, { [key]: next });
      if (key === this.askQuestionKey) {
        this.askQuestion = next.question;
        this.askMessages = next.messages;
        this.askStreaming = next.streaming;
        this.askError = next.error;
        this.askErrorCode = next.errorCode;
        this.askDraft = next.draft;
      }
      return next;
    },
    /**
     * 兼容调用方或测试直接赋值 `ai.askMessages = ...` / `ai.askDraft = ...`：
     * 在当前未处于流式请求时，将顶层镜像同步回当前 `askQuestionKey` 会话。
     */
    _syncActiveMirrorIntoSession() {
      const key = this.askQuestionKey;
      if (!key) return;
      const cur = this.askSessions[key];
      if (!cur) {
        this._patchAskSession(key, {
          question: this.askQuestion,
          messages: Array.isArray(this.askMessages) ? this.askMessages : [],
          streaming: !!this.askStreaming,
          error: this.askError || '',
          errorCode: this.askErrorCode || '',
          draft: this.askDraft || '',
        });
        return;
      }
      if (!askAbortControllers.has(key)) {
        cur.question = this.askQuestion || cur.question;
        cur.messages = Array.isArray(this.askMessages) ? this.askMessages : [];
        cur.error = this.askError || '';
        cur.errorCode = this.askErrorCode || '';
        cur.draft = this.askDraft || '';
      }
    },
    /** 将指定 cacheKey 的有效对话持久化到独立 localStorage LRU 缓存。 */
    persistChatCache(targetKey, metaOverride) {
      const key = targetKey || this.askQuestionKey;
      if (!key) return false;
      const session = this.askSessions[key];
      const messages = session
        ? session.messages
        : (key === this.askQuestionKey ? this.askMessages : []);
      const meta = metaOverride || {};
      return setAiChatCache(key, messages, {
        provider: typeof meta.provider === 'string' && meta.provider ? meta.provider : this.config.apiPlatformId,
        model: typeof meta.model === 'string' && meta.model ? meta.model : this.resolvedModel,
      });
    },
    /** 仅将当前题目的有效完成对话持久化到独立 localStorage LRU 缓存。 */
    persistCurrentChatCache() {
      return this.persistChatCache(this.askQuestionKey);
    },
    /** 更新当前题目草稿（按 cacheKey 隔离，切题后返回仍保留）。 */
    setAskDraft(text) {
      const val = typeof text === 'string' ? text : '';
      this.askDraft = val;
      if (this.askQuestionKey) {
        this._patchAskSession(this.askQuestionKey, { draft: val });
      }
    },
    /** 仅中止指定题目（缺省为当前打开题目）的流式生成，不影响其他题目后台任务。 */
    stopAskStream(targetKey) {
      const key = typeof targetKey === 'string' && targetKey ? targetKey : this.askQuestionKey;
      if (!key) return;
      const entry = askAbortControllers.get(key);
      if (entry && entry.ctrl) {
        try { entry.ctrl.abort(); } catch (e) { /* 忽略 */ }
      }
      if (this.askSessions[key]) {
        this._patchAskSession(key, { streaming: false });
      } else if (key === this.askQuestionKey) {
        this.askStreaming = false;
      }
    },
    /** 清空指定题目（缺省为当前题）的站内对话、同步移除本地缓存并中止该题在途请求。 */
    clearAskChat(targetKey) {
      const key = typeof targetKey === 'string' && targetKey ? targetKey : this.askQuestionKey;
      if (!key) return;
      this.stopAskStream(key);
      // 主动清理旧任务句柄，避免随后立即重问时竞态。
      askAbortControllers.delete(key);
      deleteAiChatCache(key);
      this._patchAskSession(key, {
        messages: [],
        streaming: false,
        error: '',
        errorCode: '',
      });
    },
    /** 打开站内流式问答弹窗；不中止其他题目后台流；优先接上内存会话（含实时流式输出），其次恢复本地 LRU 缓存。 */
    async openAskDialog(q, opts) {
      if (!q) return false;
      const options = opts || {};
      const ui = useUiStore();
      const qKey = this.questionKeyOf(q);

      if (this.askQuestionKey !== qKey) {
        // 切题绝不中止上一题正在进行的后台流；只把上一题未在流式中的镜像同步保存。
        this._syncActiveMirrorIntoSession();
        this.askQuestionKey = qKey;
        const existing = this.askSessions[qKey];
        if (existing) {
          this._patchAskSession(qKey, { question: q });
        } else {
          const cached = getAiChatCache(qKey);
          this._patchAskSession(qKey, {
            question: q,
            messages: cached ? hydrateCachedMessages(cached) : [],
            streaming: false,
            error: '',
            errorCode: '',
            draft: '',
          });
        }
      } else {
        const existing = this.askSessions[qKey];
        if (existing) {
          // 若同一题在后台仍生成中或已有消息，直接无缝接上实时状态，不覆盖、不重发。
          if (!existing.messages.length && !existing.streaming) {
            const cached = getAiChatCache(qKey);
            this._patchAskSession(qKey, {
              question: q,
              messages: cached ? hydrateCachedMessages(cached) : [],
            });
          } else {
            this._patchAskSession(qKey, { question: q });
          }
        } else {
          const cached = getAiChatCache(qKey);
          this._patchAskSession(qKey, {
            question: q,
            messages: cached ? hydrateCachedMessages(cached) : [],
            streaming: false,
            error: '',
            errorCode: '',
            draft: '',
          });
        }
      }

      ui.openAiAskModal();
      const activeSession = this.askSessions[qKey];
      const hasHistory = !!(activeSession && activeSession.messages.length > 0);
      const isStreaming = this.isAskStreamingFor(qKey);
      const shouldAutoSend = typeof options.autoSend === 'boolean'
        ? options.autoSend
        : this.autoAskOnOpen;
      if (!hasHistory && !isStreaming && shouldAutoSend) {
        const initialPrompt = this.renderPromptForQuestion(q, { compact: false });
        return this.sendAskMessage(initialPrompt, { isInitial: true, fetchImpl: options.fetchImpl });
      }
      return {
        openedAsk: true,
        reusedChat: hasHistory,
        standby: !hasHistory && !isStreaming,
      };
    },
    /**
     * 内部公共流式请求执行器：按 cacheKey 与 runId 独立托管，支持多题并发后台生成互不串写。
     * - 仅在完成或带非空部分正文中断/报错时写入本地 LRU 缓存；
     * - 结束后立即从 askAbortControllers 释放句柄避免内存泄漏；
     * - 若该题已被新一轮请求取代（runId 不匹配），旧流静默退出不覆盖新状态。
     */
    async _runAskStream(opts) {
      const options = opts || {};
      const activeKey = options.sessionKey || this.askQuestionKey;
      const targetIdx = options.targetIdx;
      const payloadMessages = options.payloadMessages || [];
      const reqBaseUrl = options.baseUrl || this.resolvedApiBaseUrl;
      const reqApiKey = typeof options.apiKey === 'string' ? options.apiKey : this.currentApiKey;
      const reqModel = options.model || this.resolvedModel;
      const reqProviderId = options.providerId || this.config.apiPlatformId;

      if (!activeKey) return { skipped: true };

      // 同一题启动新请求前，先中止该题仍在进行的旧流。
      const prevEntry = askAbortControllers.get(activeKey);
      if (prevEntry && prevEntry.ctrl) {
        try { prevEntry.ctrl.abort(); } catch (e) { /* 忽略 */ }
      }

      const ctrl = new AbortController();
      const runId = (askRunSeq += 1);
      askAbortControllers.set(activeKey, { ctrl, runId });
      this._patchAskSession(activeKey, { streaming: true });

      const isCurrentRun = () => {
        const cur = askAbortControllers.get(activeKey);
        return !!(cur && cur.runId === runId);
      };

      try {
        const res = await streamChatCompletion({
          baseUrl: reqBaseUrl,
          apiKey: reqApiKey,
          model: reqModel,
          messages: payloadMessages,
          signal: ctrl.signal,
          fetchImpl: options.fetchImpl,
          onDelta: (_delta, fullText) => {
            if (!isCurrentRun()) return;
            const session = this.askSessions[activeKey];
            if (!session || !session.messages[targetIdx]) return;
            const list = session.messages.slice();
            list[targetIdx] = Object.assign({}, list[targetIdx], { content: fullText });
            this._patchAskSession(activeKey, { messages: list });
          },
        });
        if (!isCurrentRun()) return { ok: false, stale: true };
        const session = this.askSessions[activeKey];
        if (session && session.messages[targetIdx]) {
          const list = session.messages.slice();
          list[targetIdx] = Object.assign({}, list[targetIdx], { status: 'done' });
          this._patchAskSession(activeKey, { messages: list, streaming: false });
        } else {
          this._patchAskSession(activeKey, { streaming: false });
        }
        this.persistChatCache(activeKey, { provider: reqProviderId, model: reqModel });
        return { ok: true, text: res.text, model: res.model };
      } catch (err) {
        if (!isCurrentRun()) return { ok: false, stale: true };
        const session = this.askSessions[activeKey];
        const targetMsg = session && session.messages[targetIdx];
        const hasPartial = !!(targetMsg && String(targetMsg.content || '').trim());
        if (err && err.code === 'aborted') {
          if (session && targetMsg) {
            const list = session.messages.slice();
            list[targetIdx] = Object.assign({}, targetMsg, { status: 'stopped' });
            this._patchAskSession(activeKey, { messages: list, streaming: false });
          } else {
            this._patchAskSession(activeKey, { streaming: false });
          }
          // 仅在已有非空部分正文时持久化；空「已停止生成」占位条不写入本地缓存，保留既有历史消息。
          if (hasPartial) {
            this.persistChatCache(activeKey, { provider: reqProviderId, model: reqModel });
          }
          return { ok: false, aborted: true };
        }
        const errMsg = (err && err.message) ? err.message : '请求失败，请稍后重试。';
        const errCode = (err && err.code) ? err.code : 'error';
        if (session && !hasPartial && targetMsg) {
          this._patchAskSession(activeKey, {
            messages: session.messages.slice(0, targetIdx),
            error: errMsg,
            errorCode: errCode,
            streaming: false,
          });
        } else {
          this._patchAskSession(activeKey, {
            error: errMsg,
            errorCode: errCode,
            streaming: false,
          });
          if (hasPartial) {
            this.persistChatCache(activeKey, { provider: reqProviderId, model: reqModel });
          }
        }
        return { ok: false, code: errCode, error: errMsg };
      } finally {
        const cur = askAbortControllers.get(activeKey);
        if (cur && cur.runId === runId) {
          askAbortControllers.delete(activeKey);
          if (this.askSessions[activeKey] && this.askSessions[activeKey].streaming) {
            this._patchAskSession(activeKey, { streaming: false });
          }
        }
      }
    },
    /** 发送一轮站内 API 流式消息（仅在完成或带有效内容中止时写入本地缓存）。 */
    async sendAskMessage(rawText, opts) {
      const options = opts || {};
      const text = String(rawText == null ? '' : rawText).trim();
      const targetKey = options.sessionKey || this.askQuestionKey;
      if (!text || !targetKey || this.isAskStreamingFor(targetKey) || (targetKey === this.askQuestionKey && this.askStreaming)) return { skipped: true };

      this._syncActiveMirrorIntoSession();
      const session = this._ensureAskSession(targetKey, targetKey === this.askQuestionKey ? this.askQuestion : null);
      const qRef = (session && session.question) || (targetKey === this.askQuestionKey ? this.askQuestion : null);
      const attachQuestionContext = !options.isInitial && session.messages.length === 0 && !!qRef;
      const userMsg = {
        id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        content: text,
        isInitial: !!options.isInitial,
      };
      if (attachQuestionContext) userMsg.hasQuestionContext = true;
      const preset = this.currentApiPreset;
      const model = this.resolvedModel;
      const assistantMsg = createAssistantMessage(preset, model);
      const nextMessages = [...session.messages, userMsg, assistantMsg];

      this._patchAskSession(targetKey, {
        messages: nextMessages,
        error: '',
        errorCode: '',
      });

      const payloadMessages = this._buildApiPayloadMessages(nextMessages.slice(0, -1), qRef);
      return this._runAskStream({
        sessionKey: targetKey,
        targetIdx: nextMessages.length - 1,
        payloadMessages,
        baseUrl: this.resolvedApiBaseUrl,
        apiKey: this.currentApiKey,
        model,
        providerId: preset.id,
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
      const targetKey = (opts && opts.sessionKey) || this.askQuestionKey;
      if (!targetKey || this.isAskStreamingFor(targetKey) || (targetKey === this.askQuestionKey && this.askStreaming)) return { skipped: true };
      this._syncActiveMirrorIntoSession();
      const session = this.askSessions[targetKey];
      const sourceMessages = session ? session.messages : [];
      const idx = sourceMessages.findIndex(m => m && m.id === targetMsgId && m.role === 'assistant');
      if (idx < 0) return { skipped: true };

      let userIdx = -1;
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (sourceMessages[i] && sourceMessages[i].role === 'user') {
          userIdx = i;
          break;
        }
      }
      if (userIdx < 0) return { skipped: true };

      const options = opts || {};
      const keptMessages = sourceMessages.slice(0, userIdx + 1).map(m => Object.assign({}, m));
      const qRef = (session && session.question) || (targetKey === this.askQuestionKey ? this.askQuestion : null);

      const preset = this.currentApiPreset;
      const model = this.resolvedModel;
      const assistantMsg = createAssistantMessage(preset, model);
      const nextMessages = [...keptMessages, assistantMsg];

      this._patchAskSession(targetKey, {
        messages: nextMessages,
        error: '',
        errorCode: '',
      });

      // 防错：首轮完整讲解或首轮定向提问在重发时始终重建真实题目上下文。
      const payloadMessages = this._buildApiPayloadMessages(keptMessages, qRef);
      return this._runAskStream({
        sessionKey: targetKey,
        targetIdx: keptMessages.length,
        payloadMessages,
        baseUrl: this.resolvedApiBaseUrl,
        apiKey: this.currentApiKey,
        model,
        providerId: preset.id,
        fetchImpl: options.fetchImpl,
      });
    },
    /**
     * 当上一轮请求未输出任何正文就报错（末尾停在 user 消息）时，重试该轮生成。
     * @param {{ fetchImpl?: typeof fetch }} [opts]
     */
    async regenerateLastTurn(opts) {
      const targetKey = (opts && opts.sessionKey) || this.askQuestionKey;
      if (!targetKey || this.isAskStreamingFor(targetKey) || (targetKey === this.askQuestionKey && this.askStreaming)) return { skipped: true };
      this._syncActiveMirrorIntoSession();
      const session = this.askSessions[targetKey];
      const sourceMessages = session ? session.messages : [];
      const len = sourceMessages.length;
      if (!len) return { skipped: true };
      const last = sourceMessages[len - 1];
      if (last && last.role === 'assistant') {
        return this.regenerateAssistantMessage(last.id, opts);
      }
      if (!last || last.role !== 'user') return { skipped: true };

      const options = opts || {};
      const keptMessages = sourceMessages.map(m => Object.assign({}, m));
      const qRef = (session && session.question) || (targetKey === this.askQuestionKey ? this.askQuestion : null);

      const preset = this.currentApiPreset;
      const model = this.resolvedModel;
      const assistantMsg = createAssistantMessage(preset, model);
      const nextMessages = [...keptMessages, assistantMsg];

      this._patchAskSession(targetKey, {
        messages: nextMessages,
        error: '',
        errorCode: '',
      });

      const payloadMessages = this._buildApiPayloadMessages(keptMessages, qRef);
      return this._runAskStream({
        sessionKey: targetKey,
        targetIdx: keptMessages.length,
        payloadMessages,
        baseUrl: this.resolvedApiBaseUrl,
        apiKey: this.currentApiKey,
        model,
        providerId: preset.id,
        fetchImpl: options.fetchImpl,
      });
    },
    /** 关闭站内流式问答弹窗（不中止后台流式生成，完成后自动写入本地缓存）。 */
    closeAskDialog() {
      this._syncActiveMirrorIntoSession();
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

/** 测试夹具：复位模块级窗口句柄、密钥缓存与全部站内流式控制器。 */
export function resetAiForTest() {
  askAbortControllers.forEach(entry => {
    if (entry && entry.ctrl) {
      try { entry.ctrl.abort(); } catch (e) { /* 忽略 */ }
    }
  });
  askAbortControllers.clear();
  reusedAiWindow = null;
  reusedAiWindowUrl = '';
  secretsLoaded = false;
}
