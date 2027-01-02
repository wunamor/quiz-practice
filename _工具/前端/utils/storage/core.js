// 存储核心模块：学习记录的结构规范化、按题合并算法与序列化大小计算。
// 不访问 localStorage / 网络，方便在 Node 里单独做单元测试。
const global = globalThis;
  'use strict';
  const TYPE_DEFS = [['single', '单选'], ['multi', '多选'], ['judge', '判断'], ['short', '简答/其他']];
  // 考纲标签 key 格式：与服务端/导入校验保持一致；只接受合法章节与知识点标识。
  const CHAPTER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  const POINT_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  // 桌面端可配置模块的稳定 ID；模板负责文案与 DOM 标记，这里负责存档校验与同步合并。
  const UI_MODULE_KEYS = [
    'search', 'saveState', 'record', 'cloud', 'progress',
    'types', 'collection', 'mode', 'order', 'sort', 'shuffle',
    'wrongTools', 'stat', 'shortcutHint',
    'contextBadges', 'contextFilter',
    'cardTags', 'verdict', 'explain', 'source', 'answerNote', 'actions',
  ];

  // 只保留需要的字段并做深拷贝，避免旧存档字段互相污染。
  function objCopy(v) {
    return (v && typeof v === 'object' && !Array.isArray(v)) ? JSON.parse(JSON.stringify(v)) : {};
  }

  // 桌面端界面配置：只保留已知模块的布尔值，丢弃未知键和脏数据；旧存档没有 ui 时返回 null。
  function normalizeUi(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const srcModules = (raw.modules && typeof raw.modules === 'object' && !Array.isArray(raw.modules)) ? raw.modules : {};
    const modules = {};
    let hasModule = false;
    UI_MODULE_KEYS.forEach(key => {
      if (typeof srcModules[key] === 'boolean') { modules[key] = srcModules[key]; hasModule = true; }
    });
    const updatedAt = Number.isFinite(+raw.updatedAt) ? Math.max(0, +raw.updatedAt) : 0;
    if (!hasModule && typeof raw.compact !== 'boolean' && !updatedAt) return null;
    return {compact: !!raw.compact, modules, updatedAt};
  }

  const REQUEUE_COLLECTION_KEYS = ['wrongRemain', 'remain', 'all', 'wrong', 'hot'];
  const AI_PLATFORM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  const UNSAFE_OBJ_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  /**
   * 规范化各平台手动保存的复用会话链接（仅保留合法 http/https 地址，不含任何密钥）。
   * @param {object} [raw] 平台 ID 到会话 URL 的原始映射。
   * @returns {Record<string, string>} 清洗后的映射对象。
   */
  function normalizeSavedSessionUrls(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach(pid => {
      if (UNSAFE_OBJ_KEYS.has(pid) || !AI_PLATFORM_ID_RE.test(pid)) return;
      const v = typeof raw[pid] === 'string' ? raw[pid].trim() : '';
      if (!v || !/^https?:\/\/[^\s]+$/i.test(v)) return;
      out[pid] = v.slice(0, 500);
    });
    return out;
  }

  // 已下线/旧默认 API 模型 ID 安全迁移表（防止旧存档继续请求返回 404）。
  const LEGACY_API_MODEL_MAP = {
    gemini: {
      'gemini-2.5-flash': 'gemini-3.5-flash-lite',
      'gemini-2.5-pro': 'gemini-4-neon',
    },
    deepseek: {
      'deepseek-chat': 'deepseek-flash',
      'deepseek-reasoner': 'deepseek-v4-pro',
    },
    kimi: {
      'moonshot-v1-8k': 'kimi-k3.2-flash',
      'moonshot-v1-32k': 'kimi-k3.2-flash',
      'kimi-k2-0711-preview': 'kimi-k3.2-flash',
    },
    openai: {
      'gpt-4o-mini': 'gpt-6-luna',
      'gpt-4o': 'gpt-6.1-terra',
      'o4-mini': 'gpt-6-luna',
      'o3': 'gpt-6.2-sol',
      'o3-mini': 'gpt-6-luna',
    },
    zhipu: {
      'glm-4-flash': 'glm-4.7-flash',
      'glm-4-plus': 'glm-5.4',
      'glm-z1-flash': 'glm-4.7-flash',
    },
  };

  // 智谱 GLM 旧直连地址（浏览器实测 CORS 被阻挡），自动迁移为本站同源零日志反代路径。
  const LEGACY_ZHIPU_BASE_URL_RE = /^https:\/\/open\.bigmodel\.cn\/api\/paas\/v4\/?$/i;
  const ZHIPU_PROXY_BASE_URL = '/api/ai-proxy/zhipu';
  const AI_PROXY_BASE_PATH_RE = /^\/api\/ai-proxy\/[a-z0-9-]+$/i;

  function isValidStoredBaseUrl(rawUrl) {
    return !!rawUrl && (/^https?:\/\/[^\s]+$/i.test(rawUrl) || AI_PROXY_BASE_PATH_RE.test(rawUrl));
  }

  function migrateLegacyApiBaseUrl(pid, baseUrl) {
    if (pid === 'zhipu' && baseUrl && LEGACY_ZHIPU_BASE_URL_RE.test(baseUrl)) {
      return ZHIPU_PROXY_BASE_URL;
    }
    return baseUrl;
  }

  function migrateLegacyApiModel(pid, modelId) {
    const table = LEGACY_API_MODEL_MAP[pid];
    if (!table || !modelId) return modelId;
    if (Object.prototype.hasOwnProperty.call(table, modelId)) return table[modelId];
    // 兼容 OpenAI 已下线的 gpt-5* / o3* 系列前缀旧值
    if (pid === 'openai' && /^(gpt-5|o3)/i.test(modelId)) return 'gpt-6-luna';
    if (pid === 'kimi' && /^(moonshot-v1|kimi-k2)/i.test(modelId)) return 'kimi-k3.2-flash';
    return modelId;
  }

  /**
   * 规范化各 API 平台的独立非隐私配置（严格白名单，严禁写入 apiKey/secret/token）。
   * 对已下线的旧模型 ID 自动安全迁移至 2026-12 最新官方默认模型。
   * @param {object} [raw] 平台 ID 到 profile 的原始映射。
   * @returns {Record<string, {modelChoice:string, customModel:string, customBaseUrl:string}>}
   */
  function normalizeApiProfiles(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach(pid => {
      if (UNSAFE_OBJ_KEYS.has(pid) || !AI_PLATFORM_ID_RE.test(pid)) return;
      const item = raw[pid];
      if (!item || typeof item !== 'object' || Array.isArray(item)) return;
      let modelChoice = typeof item.modelChoice === 'string' ? item.modelChoice.trim().slice(0, 120) : '';
      let customModel = typeof item.customModel === 'string' ? item.customModel.trim().slice(0, 120) : '';
      const rawUrl = typeof item.customBaseUrl === 'string' ? item.customBaseUrl.trim() : '';
      const validUrl = isValidStoredBaseUrl(rawUrl) ? rawUrl.slice(0, 300) : '';
      const customBaseUrl = migrateLegacyApiBaseUrl(pid, validUrl);
      if (modelChoice && modelChoice !== '__custom__') {
        modelChoice = migrateLegacyApiModel(pid, modelChoice);
      }
      if (customModel) {
        const migrated = migrateLegacyApiModel(pid, customModel);
        if (migrated !== customModel) {
          modelChoice = migrated;
          customModel = '';
        }
      }
      if (!modelChoice && !customModel && !customBaseUrl) return;
      out[pid] = { modelChoice, customModel, customBaseUrl };
    });
    return out;
  }

  /**
   * 规范化可同步的 AI 问答非隐私配置（严格白名单）。
   * - 彻底拆分 `browserPlatformId` 与 `apiPlatformId`（兼容迁移旧字段 `platformId`）；
   * - 按平台隔离 `savedSessionUrls`（网页模式）与 `apiProfiles`（API 模式，兼容迁移旧扁平 `model` / `customBaseUrl`）；
   * - 任何 apiKey / apiKeys / secret / token 等隐私字段都会被丢弃，绝不进入 st、快照、备份或云同步。
   * @param {object} [raw] 原始 AI 配置对象。
   * @returns {{mode:'browser'|'api', browserPlatformId:string, apiPlatformId:string, apiProfiles:Record<string, {modelChoice:string, customModel:string, customBaseUrl:string}>, promptTemplate:string, followUpPromptTemplate:string, alwaysNewSession:boolean, skipBrowserNotice:boolean, compactOnReuse:boolean, autoAskOnOpen:boolean, savedSessionUrls:Record<string, string>}}
   */
  function normalizeAiOpts(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const legacyPid = typeof src.platformId === 'string' && AI_PLATFORM_ID_RE.test(src.platformId)
      ? src.platformId
      : '';
    const browserPlatformId = typeof src.browserPlatformId === 'string' && AI_PLATFORM_ID_RE.test(src.browserPlatformId)
      ? src.browserPlatformId
      : (legacyPid || 'deepseek');
    const migratedApiPid = legacyPid === 'chatgpt' ? 'openai' : legacyPid;
    const apiPlatformId = typeof src.apiPlatformId === 'string' && AI_PLATFORM_ID_RE.test(src.apiPlatformId)
      ? src.apiPlatformId
      : (migratedApiPid || 'deepseek');

    const apiProfiles = normalizeApiProfiles(src.apiProfiles);
    // 兼容旧扁平字段：仅在未提供新版 apiProfiles 时迁移至 apiPlatformId 名下（同时迁移已下线旧模型 ID）。
    if (!Object.keys(apiProfiles).length) {
      const legacyModel = typeof src.model === 'string' ? src.model.trim().slice(0, 120) : '';
      const rawUrl = typeof src.customBaseUrl === 'string' ? src.customBaseUrl.trim() : '';
      const validBaseUrl = isValidStoredBaseUrl(rawUrl) ? rawUrl.slice(0, 300) : '';
      const legacyBaseUrl = migrateLegacyApiBaseUrl(apiPlatformId, validBaseUrl);
      if (legacyModel || legacyBaseUrl) {
        const migratedModel = legacyModel ? migrateLegacyApiModel(apiPlatformId, legacyModel) : '';
        const modelMigrated = !!(legacyModel && migratedModel !== legacyModel);
        apiProfiles[apiPlatformId] = {
          modelChoice: modelMigrated ? migratedModel : (legacyModel ? '__custom__' : ''),
          customModel: modelMigrated ? '' : legacyModel,
          customBaseUrl: legacyBaseUrl,
        };
      }
    }

    const promptTemplate = typeof src.promptTemplate === 'string' ? src.promptTemplate.slice(0, 8000) : '';
    const followUpPromptTemplate = typeof src.followUpPromptTemplate === 'string' ? src.followUpPromptTemplate.slice(0, 8000) : '';
    return {
      mode: src.mode === 'api' ? 'api' : 'browser',
      browserPlatformId,
      apiPlatformId,
      apiProfiles,
      promptTemplate,
      followUpPromptTemplate,
      alwaysNewSession: src.alwaysNewSession === true,
      skipBrowserNotice: src.skipBrowserNotice === true,
      compactOnReuse: typeof src.compactOnReuse === 'boolean' ? src.compactOnReuse : true,
      autoAskOnOpen: src.autoAskOnOpen === true,
      savedSessionUrls: normalizeSavedSessionUrls(src.savedSessionUrls),
    };
  }

  // 规范化单科独立的简答/填空自动对照模式：'off' | 'loose' | 'strict'。
  // 兼容旧值 'lenient' -> 'loose'；缺失时从旧字段 answerMode 平滑迁移（默认 'loose'）。
  function normalizeShortAnswerCheckMode(rawMode, fallbackAnswerMode) {
    if (rawMode === 'off' || rawMode === 'loose' || rawMode === 'strict') return rawMode;
    if (rawMode === 'lenient') return 'loose';
    return fallbackAnswerMode === 'strict' ? 'strict' : 'loose';
  }

  // 未显式配置时的科目默认简答/填空自动对照模式：英语科目默认 'strict'，其余所有科目默认 'off'。
  function defaultShortAnswerCheckModeForSubject(subjectKey, subjectName) {
    const k = typeof subjectKey === 'string' ? subjectKey.trim().toLowerCase() : '';
    const n = typeof subjectName === 'string' ? subjectName : '';
    if (k === 'english' || n.includes('英语')) return 'strict';
    return 'off';
  }

  // 统一解析某科目的生效简答/填空自动对照模式（单一真源，供设置下拉与管理表格共用）：
  // 1) global-settings.shortAnswerCheckBySubject[subjectKey]（最高优先级）
  // 2) 旧版按科目显式保存的 st.opts.shortAnswerCheckMode（shortAnswerCheckModeAt > 0 或显式 'off'）
  // 3) 科目默认回退（英语 -> 'strict'，其余 -> 'off'）
  function resolveShortAnswerCheckMode(subjectKey, subjectName, bySubjectMap, subjectOpts) {
    const fallback = defaultShortAnswerCheckModeForSubject(subjectKey, subjectName);
    const key = typeof subjectKey === 'string' ? subjectKey.trim() : '';
    if (key && bySubjectMap && typeof bySubjectMap === 'object'
      && Object.prototype.hasOwnProperty.call(bySubjectMap, key)) {
      return normalizeShortAnswerCheckMode(bySubjectMap[key], fallback);
    }
    if (subjectOpts && typeof subjectOpts === 'object') {
      const modeAt = Number.isFinite(+subjectOpts.shortAnswerCheckModeAt) ? Math.max(0, +subjectOpts.shortAnswerCheckModeAt) : 0;
      if (modeAt > 0 || subjectOpts.shortAnswerCheckMode === 'off') {
        return normalizeShortAnswerCheckMode(subjectOpts.shortAnswerCheckMode, subjectOpts.answerMode);
      }
    }
    return fallback;
  }

  const SUBJECT_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

  // 规范化 global-settings 中按科目 ID 存储的简答/填空自动对照映射表。
  function normalizeShortAnswerCheckBySubject(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach(key => {
      if (UNSAFE_OBJ_KEYS.has(key) || !SUBJECT_KEY_RE.test(key)) return;
      const v = raw[key];
      if (v === 'off' || v === 'loose' || v === 'strict') out[key] = v;
      else if (v === 'lenient') out[key] = 'loose';
    });
    return out;
  }

  // 剔除只允许按科目独立保存的配置字段，确保绝不进入 global-settings 本地存储或云同步。
  function stripSubjectOnlyOpts(opts) {
    const out = Object.assign({}, opts);
    delete out.shortAnswerCheckMode;
    delete out.shortAnswerCheckModeAt;
    return out;
  }

  // 刷题行为配置：「答对后自动移出错题集」「选项乱序」「英语自动读单词」开关默认开启，「自动读句子」默认关闭；填空判定模式默认宽松。
  // 错题间隔重练支持按集合多选（默认剩余错题 + 剩余题，空数组=关闭）、基数 B=6 题、答对倍增 n=2、最多重练 2 次（1–5）。
  // 兼容旧字段 requeueScope：未提供 requeueCollections 时自动映射。
  // shortAnswerCheckMode / shortAnswerCheckModeAt 为按科目独立配置（绝不进入 global-settings）。
  function normalizeOpts(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const rqBase = Number(src.requeueBase);
    const rqMult = Number(src.requeueMultiplier);
    const rqMax = Number(src.requeueMaxRetries);
    let cols;
    if (Array.isArray(src.requeueCollections)) {
      cols = Array.from(new Set(src.requeueCollections.filter(c => REQUEUE_COLLECTION_KEYS.includes(c))));
    } else if (src.requeueScope === 'off') {
      cols = [];
    } else if (src.requeueScope === 'all') {
      cols = REQUEUE_COLLECTION_KEYS.slice();
    } else {
      cols = ['wrongRemain', 'remain'];
    }
    const derivedScope = cols.length === 0 ? 'off'
      : cols.length === REQUEUE_COLLECTION_KEYS.length ? 'all'
      : 'wrongRemain';
    const answerMode = src.answerMode === 'strict' ? 'strict' : 'lenient';
    return {
      dropWrongOnCorrect: typeof src.dropWrongOnCorrect === 'boolean' ? src.dropWrongOnCorrect : true,
      answerMode,
      shortAnswerCheckMode: normalizeShortAnswerCheckMode(src.shortAnswerCheckMode, answerMode),
      shortAnswerCheckModeAt: Number.isFinite(+src.shortAnswerCheckModeAt) ? Math.max(0, +src.shortAnswerCheckModeAt) : 0,
      shuffleOptions: typeof src.shuffleOptions === 'boolean' ? src.shuffleOptions : true,
      autoSpeakWord: typeof src.autoSpeakWord === 'boolean' ? src.autoSpeakWord : true,
      autoSpeakSentence: typeof src.autoSpeakSentence === 'boolean' ? src.autoSpeakSentence : false,
      requeueScope: derivedScope,
      requeueCollections: cols,
      requeueBase: Number.isInteger(rqBase) && rqBase >= 1 && rqBase <= 50 ? rqBase : 6,
      requeueMultiplier: Number.isFinite(rqMult) && rqMult >= 1 && rqMult <= 5 ? Math.round(rqMult * 10) / 10 : 2,
      requeueMaxRetries: Number.isInteger(rqMax) && rqMax >= 1 && rqMax <= 5 ? rqMax : 2,
      ai: normalizeAiOpts(src.ai),
      optsAt: Number.isFinite(+src.optsAt) ? Math.max(0, +src.optsAt) : 0,
    };
  }

  // 答题草稿：按题号保存输入框文本，只保留非空字符串，忽略脏键和脏值。
  function normalizeNotes(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const out = {};
    Object.keys(src).forEach(id => {
      const v = src[id];
      if (typeof v === 'string' && v.length > 0) out[id] = v;
    });
    return out;
  }

  // 自动备份设置（本地滚动快照 + 定时云同步）：默认开启、每 5 分钟、保留 10 份快照；
  // everyMin 只接受 1/5/15/30，snaps 限制 1–10，脏数据一律回落默认值。
  function normalizeSync(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const every = Number(src.everyMin);
    const snaps = Number(src.snaps);
    return {
      auto: typeof src.auto === 'boolean' ? src.auto : true,
      everyMin: [1, 5, 15, 30].includes(every) ? every : 5,
      snaps: Number.isInteger(snaps) && snaps >= 1 && snaps <= 10 ? snaps : 10,
      syncAt: Number.isFinite(+src.syncAt) ? Math.max(0, +src.syncAt) : 0,
    };
  }

  // 兼容旧版 localStorage 的 wrong:{id:{n,pick,at}} / wrong:{id:n} 结构，统一迁移到新版状态。
  function normalizeState(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const s = {
      version: 2,
      attempts: objCopy(src.attempts),
      wrong: {},
      right: objCopy(src.right),
      done: objCopy(src.done),
      revealed: objCopy(src.revealed),
      types: Array.isArray(src.types) ? src.types.filter(t => TYPE_DEFS.some(x => x[0] === t)) : [],
      collection: ['all', 'remain', 'wrong', 'wrongRemain', 'hot'].includes(src.collection) ? src.collection : 'all',
      mode: ['mem', 'quiz', 'exam'].includes(src.mode) ? src.mode : 'mem',
      kw: typeof src.kw === 'string' ? src.kw : '',
      // 章节筛选支持多选 chapters 数组（同时兼容旧单值 chapter）；知识点筛选为多选数组，过滤非法 key 并去重（顺序保留）。
      chapter: '',
      chapters: Array.isArray(src.chapters)
        ? Array.from(new Set(src.chapters.filter(c => typeof c === 'string' && CHAPTER_KEY_RE.test(c))))
        : (typeof src.chapter === 'string' && CHAPTER_KEY_RE.test(src.chapter) ? [src.chapter] : []),
      points: Array.isArray(src.points)
        ? Array.from(new Set(src.points.filter(p => typeof p === 'string' && POINT_KEY_RE.test(p))))
        : [],
      modeTipDismissed: !!src.modeTipDismissed,
      idx: Number.isFinite(+src.idx) ? Math.max(0, +src.idx) : 0,
      // 最近一次展示的题目 id（刷新后按它定位全局题号；0 表示还没有记录）。
      lastId: Number.isFinite(+src.lastId) ? Math.max(0, Math.floor(+src.lastId)) : 0,
      picks: objCopy(src.picks),
      // 解答/填空输入草稿（按题号保存文本），重绘与刷新后回填，避免输入内容被清空。
      notes: normalizeNotes(src.notes),
      order: src.order === 'rand' ? 'rand' : 'seq',
      wrongSort: ['wrong', 'rate', 'recent', 'id'].includes(src.wrongSort) ? src.wrongSort : 'wrong',
      exam: src.exam && typeof src.exam === 'object' ? src.exam : null,
      shuffleNonce: Number.isFinite(+src.shuffleNonce) ? +src.shuffleNonce : 0,
      ui: normalizeUi(src.ui),
      // 刷题行为配置（答对是否移出错题集），随记录同步。
      opts: normalizeOpts(src.opts),
      // 自动备份设置（开关/间隔/快照份数/最近备份时间）。
      sync: normalizeSync(src.sync),
    };
    s.chapter = s.chapters.length === 1 ? s.chapters[0] : '';
    migrateLegacyWrong(src, s);
    normalizeAttempts(s);
    return s;
  }

  // 旧存档里 wrong 条目可能是数字或 {n,pick,at}，迁移为新结构并补齐尝试次数。
  function migrateLegacyWrong(src, s) {
    const oldWrong = (src.wrong && typeof src.wrong === 'object') ? src.wrong : {};
    Object.keys(oldWrong).forEach(id => {
      const v = oldWrong[id];
      const legacy = typeof v === 'number' || (v && typeof v === 'object' && 'n' in v);
      const n = typeof v === 'number' ? v : (v && +v.n) || 0;
      const at = (v && v.at) || 0;
      const pick = (v && v.pick) || '';
      s.wrong[id] = {pick, at};
      if (legacy) {
        const oldAttempt = s.attempts[id];
        if (!oldAttempt || !oldAttempt.total) {
          s.attempts[id] = {total: Math.max(n, 0), wrong: Math.max(n, 0), lastWrongAt: at, lastPick: pick};
        }
      }
    });
  }

  // 所有 attempts 条目都补齐四个字段并转成非负数字，避免脏数据导致统计出错。
  function normalizeAttempts(s) {
    Object.keys(s.attempts).forEach(id => {
      const a = s.attempts[id] || {};
      s.attempts[id] = {
        total: Math.max(0, +a.total || 0),
        wrong: Math.max(0, +a.wrong || 0),
        lastWrongAt: +a.lastWrongAt || 0,
        lastPick: a.lastPick || '',
      };
    });
  }

  // 是否已有真实学习数据（作答次数、错题、草稿、界面配置或本科目独立简答对照配置），用于判断首次同步要不要上传。
  function hasData(s) {
    return !!(s && (Object.keys(s.attempts || {}).length > 0 || Object.keys(s.wrong || {}).length > 0
      || Object.keys(s.notes || {}).length > 0 || (s.ui && +s.ui.updatedAt > 0)
      || (s.opts && +s.opts.shortAnswerCheckModeAt > 0)));
  }

  // 手动计算 UTF-8 字节数，避免依赖 TextEncoder（旧浏览器 / 假 DOM 测试环境没有）。
  function utf8ByteLength(str) {
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xD800 && code <= 0xDBFF) { bytes += 4; i++; } // 代理对算一个 4 字节字符
      else bytes += 3;
    }
    return bytes;
  }

  // 状态 JSON 的 UTF-8 字节数，与服务端配额计算口径保持一致。
  function stateSizeBytes(state) {
    return utf8ByteLength(JSON.stringify(state));
  }

  // 合并同一道题的作答统计：次数与最近错题时间取较大值，最后选择跟随最近一次作答。
  function mergeAttempt(x, y) {
    if (!x) return Object.assign({}, y);
    if (!y) return Object.assign({}, x);
    const newer = y.lastWrongAt > x.lastWrongAt ? y : x;
    return {
      total: Math.max(x.total, y.total),
      wrong: Math.max(x.wrong, y.wrong),
      lastWrongAt: Math.max(x.lastWrongAt, y.lastWrongAt),
      lastPick: newer.lastPick || x.lastPick || '',
    };
  }

  // 深拷贝界面配置，避免合并后两端对象互相引用。
  function copyUi(ui) {
    return ui ? {compact: !!ui.compact, modules: Object.assign({}, ui.modules), updatedAt: +ui.updatedAt || 0} : null;
  }

  // 合并界面配置：updatedAt 更新的一边生效；时间相同保留本机。
  function pickNewerUi(localUi, cloudUi) {
    if (!localUi) return copyUi(cloudUi);
    if (!cloudUi) return copyUi(localUi);
    return (+cloudUi.updatedAt || 0) > (+localUi.updatedAt || 0) ? copyUi(cloudUi) : copyUi(localUi);
  }

  // 深拷贝行为配置，保留全部规范化字段（含重练与发音设置），避免合并后丢失或互相引用。
  function copyOpts(o) {
    return normalizeOpts(o);
  }

  // 合并行为配置：optsAt 更新的一边生效；时间相同保留本机（与 pickNewerUi 同策略）。
  function pickNewerOpts(localOpts, cloudOpts) {
    const a = normalizeOpts(localOpts);
    const b = normalizeOpts(cloudOpts);
    return b.optsAt > a.optsAt ? copyOpts(b) : copyOpts(a);
  }

  // 深拷贝自动备份设置，避免合并后两端对象互相引用。
  function copySync(s) {
    const n = normalizeSync(s);
    return {auto: n.auto, everyMin: n.everyMin, snaps: n.snaps, syncAt: n.syncAt};
  }

  // 合并自动备份设置：syncAt 更新的一边生效；时间相同保留本机，避免覆盖本机刚改的间隔。
  function pickNewerSync(localSync, cloudSync) {
    const a = normalizeSync(localSync);
    const b = normalizeSync(cloudSync);
    return b.syncAt > a.syncAt ? copySync(b) : copySync(a);
  }

  // 全局共用配置（跨所有科目共享，并单独走 global-settings 云记录同步）。
  // uiAt 独立记录界面配置的最后修改时间（含「恢复默认」置 null），避免旧设备覆盖重置操作。
  // shortAnswerCheckBySubject 按科目 ID 集中存储简答/填空自动对照模式，仍严格剔除单科 opts 旧字段。
  function normalizeSettings(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const ui = normalizeUi(src.ui);
    const uiAt = Number.isFinite(+src.uiAt) ? Math.max(0, +src.uiAt) : (ui ? ui.updatedAt : 0);
    return {
      version: 1,
      opts: stripSubjectOnlyOpts(normalizeOpts(src.opts)),
      sync: normalizeSync(src.sync),
      ui,
      uiAt,
      modeTipDismissed: !!src.modeTipDismissed,
      modeTipAt: Number.isFinite(+src.modeTipAt) ? Math.max(0, +src.modeTipAt) : 0,
      shortcutHelpDismissed: !!src.shortcutHelpDismissed,
      shortcutHelpAt: Number.isFinite(+src.shortcutHelpAt) ? Math.max(0, +src.shortcutHelpAt) : 0,
      shortAnswerCheckBySubject: normalizeShortAnswerCheckBySubject(src.shortAnswerCheckBySubject),
      shortAnswerCheckBySubjectAt: Number.isFinite(+src.shortAnswerCheckBySubjectAt) ? Math.max(0, +src.shortAnswerCheckBySubjectAt) : 0,
    };
  }

  function hasSettingsData(s) {
    if (!s || typeof s !== 'object') return false;
    return !!((s.opts && +s.opts.optsAt > 0)
      || (s.sync && +s.sync.syncAt > 0)
      || (s.ui && +s.ui.updatedAt > 0)
      || (+s.uiAt > 0)
      || (+s.modeTipAt > 0)
      || s.modeTipDismissed
      || (+s.shortcutHelpAt > 0)
      || s.shortcutHelpDismissed
      || (+s.shortAnswerCheckBySubjectAt > 0)
      || Object.keys(s.shortAnswerCheckBySubject || {}).length > 0);
  }

  // 按各分组时间戳独立取较新值，避免在手机改界面、在电脑改乱序开关时互相覆盖。
  function mergeSettings(localRaw, cloudRaw) {
    const a = normalizeSettings(localRaw);
    const b = normalizeSettings(cloudRaw);
    let ui = a.ui;
    let uiAt = a.uiAt;
    if (b.uiAt > a.uiAt) {
      ui = copyUi(b.ui);
      uiAt = b.uiAt;
    } else if (a.uiAt === b.uiAt) {
      ui = pickNewerUi(a.ui, b.ui);
    }
    let modeTipDismissed = a.modeTipDismissed;
    let modeTipAt = a.modeTipAt;
    if (b.modeTipAt > a.modeTipAt) {
      modeTipDismissed = b.modeTipDismissed;
      modeTipAt = b.modeTipAt;
    } else if (a.modeTipAt === 0 && b.modeTipAt === 0) {
      modeTipDismissed = a.modeTipDismissed || b.modeTipDismissed;
    }
    let shortcutHelpDismissed = a.shortcutHelpDismissed;
    let shortcutHelpAt = a.shortcutHelpAt;
    if (b.shortcutHelpAt > a.shortcutHelpAt) {
      shortcutHelpDismissed = b.shortcutHelpDismissed;
      shortcutHelpAt = b.shortcutHelpAt;
    } else if (a.shortcutHelpAt === 0 && b.shortcutHelpAt === 0) {
      shortcutHelpDismissed = a.shortcutHelpDismissed || b.shortcutHelpDismissed;
    }
    let shortAnswerCheckBySubject = Object.assign({}, a.shortAnswerCheckBySubject);
    let shortAnswerCheckBySubjectAt = a.shortAnswerCheckBySubjectAt;
    if (b.shortAnswerCheckBySubjectAt > a.shortAnswerCheckBySubjectAt) {
      shortAnswerCheckBySubject = Object.assign({}, a.shortAnswerCheckBySubject, b.shortAnswerCheckBySubject);
      shortAnswerCheckBySubjectAt = b.shortAnswerCheckBySubjectAt;
    } else if (a.shortAnswerCheckBySubjectAt === b.shortAnswerCheckBySubjectAt) {
      shortAnswerCheckBySubject = Object.assign({}, b.shortAnswerCheckBySubject, a.shortAnswerCheckBySubject);
    }
    return {
      version: 1,
      opts: stripSubjectOnlyOpts(pickNewerOpts(a.opts, b.opts)),
      sync: pickNewerSync(a.sync, b.sync),
      ui,
      uiAt,
      modeTipDismissed,
      modeTipAt,
      shortcutHelpDismissed,
      shortcutHelpAt,
      shortAnswerCheckBySubject,
      shortAnswerCheckBySubjectAt,
    };
  }

  // 按题合并本机与云端记录：进度统计取并集；界面/当前题号等设置保留本机，界面配置取最近修改的一边。
  function mergeStates(localRaw, cloudRaw) {
    const a = normalizeState(localRaw);
    const b = normalizeState(cloudRaw);
    const out = normalizeState(a);
    // 1) attempts：统计取较大值
    new Set([...Object.keys(a.attempts), ...Object.keys(b.attempts)]).forEach(id => {
      out.attempts[id] = mergeAttempt(a.attempts[id], b.attempts[id]);
    });
    // 先定行为配置：规则 2 的错题丢弃策略依赖合并后的 dropWrongOnCorrect。
    // shortAnswerCheckMode 为按科目独立字段，按 shortAnswerCheckModeAt 单独取较新值，避免被全局 optsAt 覆盖。
    out.opts = pickNewerOpts(a.opts, b.opts);
    const localModeAt = Number.isFinite(+a.opts.shortAnswerCheckModeAt) ? Math.max(0, +a.opts.shortAnswerCheckModeAt) : 0;
    const cloudModeAt = Number.isFinite(+b.opts.shortAnswerCheckModeAt) ? Math.max(0, +b.opts.shortAnswerCheckModeAt) : 0;
    if (cloudModeAt > localModeAt) {
      out.opts.shortAnswerCheckMode = b.opts.shortAnswerCheckMode;
      out.opts.shortAnswerCheckModeAt = cloudModeAt;
    } else {
      out.opts.shortAnswerCheckMode = a.opts.shortAnswerCheckMode;
      out.opts.shortAnswerCheckModeAt = localModeAt;
    }
    // 2) wrong / right：任一端已标记「会」就算已掌握；错题条目是否随答对丢弃取决于设置开关
    out.wrong = {};
    out.right = {};
    new Set([...Object.keys(a.wrong), ...Object.keys(b.wrong), ...Object.keys(a.right), ...Object.keys(b.right)]).forEach(id => {
      if (a.right[id] || b.right[id]) {
        out.right[id] = 1;
        // 「答对后自动移出错题集」开启（默认）才丢弃 wrong 条目；
        // 关闭时保留较新的 wrong 条目，否则跨设备同步会抹掉用户想保留的错题。
        if (out.opts.dropWrongOnCorrect) return;
      }
      const wa = a.wrong[id];
      const wb = b.wrong[id];
      if (!wa && !wb) return;
      out.wrong[id] = Object.assign({}, (wb && (!wa || (wb.at || 0) > (wa.at || 0))) ? wb : wa);
    });
    // 3) done：优先级 1（答对）> 'reveal'（已看答案）> 0（答错）
    const doneRank = v => v === 1 ? 3 : (v === 'reveal' ? 2 : (v === 0 ? 1 : 0));
    out.done = {};
    new Set([...Object.keys(a.done), ...Object.keys(b.done)]).forEach(id => {
      out.done[id] = doneRank(b.done[id]) > doneRank(a.done[id]) ? b.done[id] : a.done[id];
    });
    // 4) revealed：取并集
    out.revealed = Object.assign({}, a.revealed, b.revealed);
    // 5) notes：答题草稿按题号取并集，同一题以本机为准，避免覆盖当前设备正在输入的内容
    out.notes = Object.assign({}, b.notes, a.notes);
    // 6) ui：界面配置取最近修改的一边，避免合并时丢失另一台设备刚改的设置
    out.ui = pickNewerUi(a.ui, b.ui);
    // 7) sync：自动备份设置按 syncAt 取较新的一边（未改过时保留本机默认值）
    out.sync = pickNewerSync(a.sync, b.sync);
    return out;
  }

  // ---- 本地滚动快照：按内容去重、环形保留最近 N 份；空间不足时降级保留最近 3 份 ----
  // 存储键：<lsKey>::snap::<slot> 存状态 JSON，<lsKey>::snapIndex 存 {next, slots:[{slot,at,bytes,summary}]}。
  const SNAP_MAX = 10;
  const SNAP_MIN = 3;

  // 把任意异常都视为存储写入失败（配额满、隐私模式等），不向上抛出打断刷题。
  function trySet(storage, key, value) {
    try { storage.setItem(key, value); return true; } catch (e) { return false; }
  }
  function tryRemove(storage, key) {
    try { storage.removeItem(key); } catch (e) {}
  }

  // 创建某科目存档的本地快照仓库；所有方法都不抛异常，失败时返回 null / false。
  // 参数：storage 需实现 getItem/setItem/removeItem；lsKey 科目存档键。返回：读写/列表/恢复方法。
  function createSnapshotStore(storage, lsKey) {
    const prefix = lsKey + '::snap::';
    const indexKey = lsKey + '::snapIndex';

    // 读取快照索引：只保留形状合法的条目，损坏时返回空索引。
    function readIndex() {
      let idx = null;
      try { idx = JSON.parse(storage.getItem(indexKey) || 'null'); } catch (e) { idx = null; }
      const slots = idx && Array.isArray(idx.slots) ? idx.slots.filter(it =>
        it && Number.isInteger(+it.slot) && +it.slot >= 0 && +it.slot < SNAP_MAX
      ).map(it => ({
        slot: +it.slot, at: Math.max(0, +it.at || 0), bytes: Math.max(0, +it.bytes || 0),
        summary: (it.summary && typeof it.summary === 'object') ? it.summary : {},
      })) : [];
      return {next: Math.max(0, Math.floor(+((idx && idx.next) || 0))), slots};
    }

    // 取最近一份快照正文，用于内容去重。
    function latestText(idx) {
      if (!idx.slots.length) return null;
      try { return storage.getItem(prefix + idx.slots[0].slot); } catch (e) { return null; }
    }

    // 写入索引（失败时返回 false）。
    function writeIndex(idx) {
      return trySet(storage, indexKey, JSON.stringify(idx));
    }

    // 列出快照元数据（最新在前），供记录备份弹窗展示。
    function list() {
      return readIndex().slots.slice();
    }

    // 写入一份状态快照：内容与最新一份相同则跳过；配额不足时裁剪到最近 3 份降级保存。
    // 返回：{added, slot, degraded, skipped}；不抛异常。
    function write(state) {
      let text;
      try { text = JSON.stringify(state); } catch (e) { return {added: false, slot: -1, degraded: false, skipped: true}; }
      const idx = readIndex();
      if (latestText(idx) === text) return {added: false, slot: idx.slots[0].slot, degraded: false, skipped: true};
      const entry = {
        slot: 0, at: Date.now(), bytes: text.length,
        summary: {
          done: Object.keys((state && state.done) || {}).length,
          right: Object.keys((state && state.right) || {}).length,
          wrong: Object.keys((state && state.wrong) || {}).length,
          idx: Math.max(0, Number(state && state.idx) || 0),
        },
      };
      // 环形分配 slot：优先用未占用的小编号，占满后按 next 轮转覆盖最旧的一份。
      const used = new Set(idx.slots.map(s => s.slot));
      let slot = -1;
      for (let i = 0; i < SNAP_MAX; i++) if (!used.has(i)) { slot = i; break; }
      if (slot < 0) slot = idx.next % SNAP_MAX;
      entry.slot = slot;
      const key = prefix + slot;
      const oldText = (() => { try { return storage.getItem(key); } catch (e) { return null; } })();
      if (!trySet(storage, key, text)) {
        // 空间不足：先降到 3 份再重试，仍失败就放弃本次快照（不影响刷题记录）。
        const keep = idx.slots.filter(s => s.slot !== slot).slice(0, SNAP_MIN - 1);
        idx.slots.forEach(s => { if (!keep.some(k => k.slot === s.slot) && s.slot !== slot) tryRemove(storage, prefix + s.slot); });
        const degradedIdx = {next: idx.next + 1, slots: keep};
        if (!trySet(storage, key, text)) {
          if (oldText != null) trySet(storage, key, oldText);
          return {added: false, slot: -1, degraded: true, skipped: false};
        }
        degradedIdx.slots = [{slot, at: entry.at, bytes: entry.bytes, summary: entry.summary}].concat(keep);
        writeIndex(degradedIdx);
        return {added: true, slot, degraded: true, skipped: false};
      }
      // 正常写入：把新条目放到最前，超出上限的最旧快照删除。
      const slots = [entry].concat(idx.slots.filter(s => s.slot !== slot)).slice(0, SNAP_MAX);
      idx.slots.filter(s => !slots.some(k => k.slot === s.slot)).forEach(s => tryRemove(storage, prefix + s.slot));
      writeIndex({next: idx.next + 1, slots});
      return {added: true, slot, degraded: false, skipped: false};
    }

    // 读取指定 slot 的快照状态 JSON 文本；没有或损坏返回 null。
    function readText(slot) {
      if (!Number.isInteger(+slot) || +slot < 0 || +slot >= SNAP_MAX) return null;
      try {
        const v = storage.getItem(prefix + +slot);
        return v == null ? null : v;
      } catch (e) { return null; }
    }

    return {indexKey, readIndex, list, write, readText};
  }

  export const QuizCore = {
    TYPE_DEFS, UI_MODULE_KEYS, objCopy, normalizeUi, normalizeAiOpts,
    normalizeShortAnswerCheckMode, defaultShortAnswerCheckModeForSubject, resolveShortAnswerCheckMode,
    normalizeShortAnswerCheckBySubject, stripSubjectOnlyOpts, normalizeOpts, normalizeSync, normalizeState,
    normalizeSettings, hasSettingsData, mergeSettings, hasData,
    utf8ByteLength, stateSizeBytes, mergeStates, SNAP_MAX, SNAP_MIN, createSnapshotStore,
  };
