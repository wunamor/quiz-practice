/**
 * AI 问答全量单元测试（网页/API 平台隔离重构 + 阶段 2 站内流式问答）：
 * - WEB_AI_PRESETS / API_AI_PRESETS 双冻结预设表、旧字段迁移与平台配置完全隔离
 * - 提示词双模板、乱序选项映射、无选项空块清理、答错追问
 * - API Key 仅存本地 xxtquiz::ai-secrets，绝不进入 st / 快照 / 导出备份 / 云同步请求体
 * - 按需表单（内置 API 隐藏 Base URL，仅选自定义模型/自定义平台时显示模型名输入框）+「测试连接」
 * - utils/aiClient.js SSE 流式解析、AbortController 中断、401/429/CORS/网络错误处理与探活
 * - AiAskDialog.vue（0 v-html 复用 RichText）、多轮追问、快捷追问、切题隔离、改用浏览器打开兜底
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { nextTick } from 'vue';
import QuizView from '../views/QuizView.vue';
import {
  API_AI_PRESETS,
  CUSTOM_MODEL_VALUE,
  WEB_AI_PRESETS,
  getApiAiPreset,
  getWebAiPreset,
  resolveAiApiBaseUrl,
  resolveAiModelFromProfile,
  resolveAiWebUrl,
  sanitizeHttpUrl,
} from '../domain/aiPresets.js';
import {
  AI_PROMPT_PLACEHOLDERS,
  DEFAULT_AI_COMPACT_PROMPT_TEMPLATE,
  DEFAULT_AI_PROMPT_TEMPLATE,
  buildQuestionPromptContext,
  renderAiFocusedQuestionPrompt,
  renderAiPrompt,
} from '../utils/aiPrompt.js';
import {
  buildChatCompletionsUrl,
  buildModelsUrl,
  consumeSseBuffer,
  fetchAvailableModels,
  streamChatCompletion,
  testAiConnection,
} from '../utils/aiClient.js';
import {
  AI_CHAT_CACHE_KEY,
  MAX_ITEMS,
  clearAiChatCache,
  deleteAiChatCache,
  getAiChatCache,
  makeAiChatCacheKey,
  sanitizeCacheMessages,
  setAiChatCache,
} from '../utils/aiChatCache.js';
import { AI_SECRETS_KEY, AI_WINDOW_NAME, GLOBAL_SETTINGS_LS_KEY } from '../utils/constants.js';
import { QuizCore } from '../utils/storage/core.js';
import { canonicalToDisplay, displayOptions, setOptionShuffle } from '../utils/quiz.js';
import { useAiStore, maskApiKey, resetAiForTest } from '../stores/ai.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useProgressStore } from '../stores/progress.js';
import { useQuizStore } from '../stores/quiz.js';
import { useSettingsStore } from '../stores/settings.js';
import { useUiStore } from '../stores/ui.js';
import { useCloudStore } from '../stores/cloud.js';
import { setupApp, settle } from './helpers/harness.js';
import { makeQuestion } from './helpers/fakeApi.js';

let env = null;
let wrapper = null;

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: QuizView },
      { path: '/:preset', component: QuizView },
    ],
  });
}

function makeSseResponse(chunks, contentType = 'text/event-stream; charset=utf-8') {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      chunks.forEach(c => controller.enqueue(enc.encode(c)));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': contentType },
  });
}

beforeEach(() => {
  env = setupApp({
    subject: { key: 'bigdata', name: '大数据分析', questionCount: 5, status: 'active', counts: { single: 3, multi: 0, judge: 1, short: 1 } },
    questions: [
      makeQuestion(1, {
        type: 'single',
        stem: '以下哪项属于非关系型数据库？',
        options: [
          { key: 'A', text: 'MySQL' },
          { key: 'B', text: 'MongoDB' },
          { key: 'C', text: 'Oracle' },
          { key: 'D', text: 'SQL Server' },
        ],
        answerLetters: 'B',
        answer: 'MongoDB',
        explain: 'MongoDB 属于文档型 NoSQL 数据库。',
      }),
      makeQuestion(2, {
        type: 'judge',
        stem: 'MapReduce 只适合流式实时计算。',
        options: [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }],
        answerLetters: 'B',
        answer: '错误',
        explain: '',
      }),
      makeQuestion(3, {
        type: 'blank',
        stem: 'Python 中用于数据分析的常用库是 ____。',
        options: [],
        answerLetters: '',
        answer: 'pandas',
        explain: '',
      }),
    ],
  });
  resetAiForTest();
});

afterEach(() => {
  if (wrapper) {
    wrapper.unmount();
    wrapper = null;
  }
  resetAiForTest();
  if (env) env.restore();
  vi.restoreAllMocks();
});

describe('domain/aiPresets 双预设表拆分与隔离', () => {
  it('WEB_AI_PRESETS 与 API_AI_PRESETS 彻底分离且全部冻结', () => {
    expect(Object.isFrozen(WEB_AI_PRESETS)).toBe(true);
    expect(Object.isFrozen(API_AI_PRESETS)).toBe(true);
    expect(WEB_AI_PRESETS.map(p => p.id)).toEqual(expect.arrayContaining([
      'deepseek', 'doubao', 'kimi', 'qwen', 'chatgpt', 'claude', 'gemini', 'perplexity',
    ]));
    expect(WEB_AI_PRESETS.find(p => p.id === 'siliconflow')).toBeUndefined();
    expect(WEB_AI_PRESETS.find(p => p.id === 'custom')).toBeUndefined();

    expect(API_AI_PRESETS.map(p => p.id)).toEqual(expect.arrayContaining([
      'deepseek', 'siliconflow', 'openrouter', 'qwen', 'kimi', 'zhipu', 'openai', 'gemini', 'custom',
    ]));
    expect(API_AI_PRESETS.find(p => p.id === 'doubao')).toBeUndefined();

    expect(getWebAiPreset('chatgpt').supportsQueryPrefill).toBe(true);
    expect(getWebAiPreset('claude').supportsQueryPrefill).toBe(true);
    expect(getWebAiPreset('perplexity').supportsQueryPrefill).toBe(true);
    expect(getWebAiPreset('deepseek').supportsQueryPrefill).toBe(false);
    expect(getWebAiPreset('doubao').supportsQueryPrefill).toBe(false);

    WEB_AI_PRESETS.forEach(p => expect(Object.isFrozen(p)).toBe(true));
    API_AI_PRESETS.forEach(p => {
      expect(Object.isFrozen(p)).toBe(true);
      expect(Object.isFrozen(p.models)).toBe(true);
    });
  });

  it('2026-12 最新官方模型预设正确，且内置 API 平台严格使用预设 Base URL；支持双阈值 ?q= 预填', () => {
    expect(getApiAiPreset('gemini')).toMatchObject({
      defaultModel: 'gemini-3.5-flash-lite',
      apiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      models: [
        'gemini-3.5-flash-lite',
        'gemma-4-26b-a4b-it',
        'gemma-4-31b-it',
        'gemini-helium',
        'gemini-4-neon',
        'gemini-4-carbon',
        'gemini-3.8-flash',
        'gemini-3.6-flash',
      ],
    });
    expect(getApiAiPreset('siliconflow')).toMatchObject({
      apiBaseUrl: 'https://api.siliconflow.cn/v1',
      defaultModel: 'Qwen/Qwen3-8B',
      models: [
        'Qwen/Qwen3-8B',
        'deepseek-ai/DeepSeek-V4-Flash',
        'Qwen/Qwen3-32B',
        'deepseek-ai/DeepSeek-R1',
      ],
    });
    expect(getApiAiPreset('deepseek')).toMatchObject({
      defaultModel: 'deepseek-flash',
      models: ['deepseek-flash', 'deepseek-v4-pro'],
    });
    expect(getApiAiPreset('kimi')).toMatchObject({
      defaultModel: 'kimi-k3.2-flash',
      models: ['kimi-k3.2-flash', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'],
    });
    expect(getApiAiPreset('openai')).toMatchObject({
      defaultModel: 'gpt-6-luna',
      models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'],
    });
    expect(getApiAiPreset('qwen')).toMatchObject({
      defaultModel: 'qwen-flash',
      models: ['qwen-flash', 'qwen3.7-flash', 'qwen-plus', 'qwen3.7-plus', 'qwen-max', 'qwen3.8-max'],
    });
    expect(getApiAiPreset('zhipu')).toMatchObject({
      apiBaseUrl: '/api/ai-proxy/zhipu',
      useProxy: true,
      defaultModel: 'glm-4.7-flash',
      models: ['glm-4.7-flash', 'glm-4-flash-250414'],
    });
    expect(resolveAiApiBaseUrl('zhipu', 'https://open.bigmodel.cn/api/paas/v4')).toBe('/api/ai-proxy/zhipu');
    expect(resolveAiApiBaseUrl('zhipu', '', { apiBase: '/api/cloud' })).toBe('/api/ai-proxy/zhipu');
    expect(resolveAiApiBaseUrl('zhipu', '', { apiBase: 'https://api.774822.xyz/api/cloud' })).toBe('https://api.774822.xyz/api/ai-proxy/zhipu');
    ['deepseek', 'siliconflow', 'qwen', 'kimi', 'openrouter', 'openai', 'gemini'].forEach(pid => {
      expect(getApiAiPreset(pid).useProxy).not.toBe(true);
      expect(resolveAiApiBaseUrl(pid, '')).toMatch(/^https:\/\//);
    });

    expect(sanitizeHttpUrl('javascript:alert(1)')).toBe('');
    expect(resolveAiApiBaseUrl('deepseek', 'https://ignored.example.com/v1')).toBe('https://api.deepseek.com');
    expect(resolveAiApiBaseUrl('custom', 'https://my-openai.example.com/v1/')).toBe('https://my-openai.example.com/v1');
    expect(resolveAiModelFromProfile('deepseek', {})).toBe('deepseek-flash');
    expect(resolveAiModelFromProfile('deepseek', { modelChoice: 'deepseek-v4-pro' })).toBe('deepseek-v4-pro');
    expect(resolveAiModelFromProfile('deepseek', { modelChoice: CUSTOM_MODEL_VALUE, customModel: 'my-ds' })).toBe('my-ds');
    expect(resolveAiModelFromProfile('custom', { customModel: 'local-llm' })).toBe('local-llm');
    expect(resolveAiModelFromProfile('custom', { modelChoice: 'qwen3.8-omni-flash', customModel: 'deepseek-v4.1-flash-1214' })).toBe('qwen3.8-omni-flash');
    expect(resolveAiModelFromProfile('custom', { modelChoice: CUSTOM_MODEL_VALUE, customModel: 'my-own-model' })).toBe('my-own-model');

    expect(resolveAiWebUrl('chatgpt', 'hello', { prefill: true })).toBe('https://chatgpt.com/?q=hello');
    expect(resolveAiWebUrl('claude', 'hi', { prefill: true })).toBe('https://claude.ai/new?q=hi');
    expect(resolveAiWebUrl('perplexity', 'hi', { prefill: true })).toBe('https://www.perplexity.ai/?q=hi');
    expect(resolveAiWebUrl('chatgpt', 'a'.repeat(1800), { prefill: true })).toBe('https://chatgpt.com/');
    expect(resolveAiWebUrl('chatgpt', '测'.repeat(1200), { prefill: true })).toBe('https://chatgpt.com/');
    expect(getApiAiPreset('nonexistent').id).toBe('deepseek');
  });
});

describe('utils/aiPrompt', () => {
  it('renderAiPrompt 支持全部 8 个占位符、乱序映射、无选项空块清理与跨学科双默认模板', () => {
    expect(AI_PROMPT_PLACEHOLDERS.map(p => p.token)).toEqual([
      '{{subject}}', '{{type}}', '{{stem}}', '{{options}}',
      '{{answer}}', '{{explain}}', '{{userAnswer}}', '{{wrongReasonHint}}',
    ]);
    const q = makeQuestion(101, {
      type: 'single',
      stem: '哪个协议是无连接的？',
      options: [
        { key: 'A', text: 'TCP' },
        { key: 'B', text: 'UDP' },
        { key: 'C', text: 'HTTP' },
        { key: 'D', text: 'FTP' },
      ],
      answerLetters: 'B',
      answer: 'UDP',
      explain: 'UDP 不建立连接。',
    });
    setOptionShuffle(true);
    const dispOpts = displayOptions(q, 'net');
    const dispAnsKey = canonicalToDisplay(q, 'B', 'net');
    const dispWrongKey = canonicalToDisplay(q, 'A', 'net');

    const ctx = buildQuestionPromptContext(q, {
      subjectName: '计算机网络',
      subjectKey: 'net',
      st: { picks: { 101: ['A'] }, done: { 101: 0 } },
      verdict: { id: 101, ok: false, picked: 'A', ans: 'B' },
    });
    expect(ctx.options).toBe(dispOpts.map(o => `${o.key}. ${o.text}`).join('\n'));
    expect(ctx.answer).toBe(`${dispAnsKey}. UDP`);
    expect(ctx.wrongReasonHint).toContain(`我选择了「${dispWrongKey}. TCP」`);

    const full = renderAiPrompt(DEFAULT_AI_PROMPT_TEMPLATE, ctx);
    expect(full).toContain('多学科');
    expect(full).toContain('讲透原理');
    expect(full).toContain('针对性拆解');
    expect(full).toContain('举一反三与速记');

    const blankCtx = buildQuestionPromptContext(makeQuestion(3, { type: 'blank', stem: '常用库？', options: [], answer: 'pandas' }), {
      subjectName: '大数据分析',
      subjectKey: 'bigdata',
      st: {},
      verdict: null,
    });
    const blankFull = renderAiPrompt(DEFAULT_AI_PROMPT_TEMPLATE, blankCtx);
    expect(blankFull).not.toContain('【选项】');
    expect(blankFull).not.toContain('\n\n\n');
    const blankCompact = renderAiPrompt(DEFAULT_AI_PROMPT_TEMPLATE, blankCtx, { compact: true });
    expect(blankCompact).toContain('下一题（独立题目');
    expect(blankCompact).not.toContain('【选项】');
    expect(blankCompact).not.toContain('你是一名耐心');
  });
});

describe('存储规范化、旧字段迁移与 API Key 严格隐私隔离', () => {
  it('normalizeAiOpts 拆分平台 ID、隔离 apiProfiles、迁移旧字段与已废弃模型并丢弃所有隐私键', () => {
    const migrated = QuizCore.normalizeOpts({
      ai: {
        mode: 'api',
        platformId: 'chatgpt',
        model: 'gpt-4o',
        customBaseUrl: 'https://proxy.example.com/v1',
        savedSessionUrls: { chatgpt: 'https://chatgpt.com/c/1', bad: 'javascript:bad' },
        apiKey: 'sk-LEAK-1',
        apiKeys: { openai: 'sk-LEAK-2' },
        secret: 'hidden',
      },
    });
    expect(migrated.ai.browserPlatformId).toBe('chatgpt');
    expect(migrated.ai.apiPlatformId).toBe('openai');
    expect(migrated.ai.apiProfiles).toEqual({
      openai: {
        modelChoice: 'gpt-6.1-terra',
        customModel: '',
        customBaseUrl: 'https://proxy.example.com/v1',
      },
    });
    expect(migrated.ai.savedSessionUrls).toEqual({ chatgpt: 'https://chatgpt.com/c/1' });
    expect(JSON.stringify(migrated)).not.toContain('LEAK');
    expect(JSON.stringify(migrated)).not.toContain('hidden');

    // 已下线旧模型 ID 自动安全迁移至 2026-12 新默认模型
    const legacyModels = QuizCore.normalizeOpts({
      ai: {
        apiProfiles: {
          gemini: { modelChoice: 'gemini-2.5-flash' },
          deepseek: { modelChoice: 'deepseek-chat' },
          kimi: { modelChoice: 'moonshot-v1-8k' },
          openai: { modelChoice: 'gpt-5-mini' },
          zhipu: { modelChoice: 'glm-4-flash' },
        },
      },
    });
    expect(legacyModels.ai.apiProfiles).toEqual({
      gemini: { modelChoice: 'gemini-3.5-flash-lite', customModel: '', customBaseUrl: '' },
      deepseek: { modelChoice: 'deepseek-flash', customModel: '', customBaseUrl: '' },
      kimi: { modelChoice: 'kimi-k3.2-flash', customModel: '', customBaseUrl: '' },
      openai: { modelChoice: 'gpt-6-luna', customModel: '', customBaseUrl: '' },
      zhipu: { modelChoice: 'glm-4.7-flash', customModel: '', customBaseUrl: '' },
    });

    // 智谱旧直连地址（含或不含末尾斜杠）自动迁移为同源反代默认地址；其他自定义地址不受影响。
    const zhipuMigrated = QuizCore.normalizeOpts({
      ai: {
        apiProfiles: {
          zhipu: { customBaseUrl: 'https://open.bigmodel.cn/api/paas/v4/' },
          custom: { customBaseUrl: 'https://my-gateway.example.com/v1' },
        },
      },
    });
    expect(zhipuMigrated.ai.apiProfiles.zhipu.customBaseUrl).toBe('/api/ai-proxy/zhipu');
    expect(zhipuMigrated.ai.apiProfiles.custom.customBaseUrl).toBe('https://my-gateway.example.com/v1');

    const zhipuLegacyFlat = QuizCore.normalizeOpts({
      ai: {
        apiPlatformId: 'zhipu',
        customBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      },
    });
    expect(zhipuLegacyFlat.ai.apiProfiles.zhipu.customBaseUrl).toBe('/api/ai-proxy/zhipu');

    const zhipuCustomKeep = QuizCore.normalizeOpts({
      ai: {
        apiProfiles: {
          zhipu: { customBaseUrl: 'https://custom-zhipu.example.com/v4' },
        },
      },
    });
    expect(zhipuCustomKeep.ai.apiProfiles.zhipu.customBaseUrl).toBe('https://custom-zhipu.example.com/v4');
  });

  it('API Key 仅存 xxtquiz::ai-secrets，切换网页/API 平台互不覆盖且绝不进入云同步或导出', async () => {
    const SECRET_DS = 'sk-DEEPSEEK-SECRET-1234567890';
    const SECRET_OR = 'sk-OPENROUTER-SECRET-0987654321';
    const capturedBodies = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (init && init.body) capturedBodies.push(String(init.body));
      return origFetch(url, init);
    };

    const quiz = useQuizStore();
    const ai = useAiStore();
    const settings = useSettingsStore();
    const cloud = useCloudStore();
    await quiz.bootstrap();
    await settle();

    // 独立设置网页平台与 API 平台，确认互不覆盖
    ai.setMode('browser');
    ai.setBrowserPlatform('doubao');
    ai.setMode('api');
    ai.setApiPlatform('deepseek');
    ai.setApiModelChoice('deepseek-v4-pro');
    ai.setApiKey('deepseek', SECRET_DS);
    ai.setApiPlatform('openrouter');
    ai.setApiModelChoice(CUSTOM_MODEL_VALUE);
    ai.setApiCustomModel('anthropic/claude-sonnet-4');
    ai.setApiKey('openrouter', SECRET_OR);

    expect(ai.browserPlatformId).toBe('doubao');
    expect(ai.apiPlatformId).toBe('openrouter');
    expect(ai.resolvedModel).toBe('anthropic/claude-sonnet-4');
    expect(ai.currentApiKey).toBe(SECRET_OR);

    ai.setApiPlatform('deepseek');
    expect(ai.resolvedModel).toBe('deepseek-v4-pro');
    expect(ai.currentApiKey).toBe(SECRET_DS);

    // 落盘、导出与推送云端
    quiz.save();
    const exportedText = quiz.buildRecordText();
    cloud.me = { id: 1, username: 'admin', role: 'admin' };
    cloud.available = true;
    settings.ensureMetaForUser(cloud.me);
    await settings.syncNow({ auto: false });
    await cloud.syncNow('manual').catch(() => {});

    expect(localStorage.getItem(AI_SECRETS_KEY)).toContain(SECRET_DS);
    expect(localStorage.getItem(AI_SECRETS_KEY)).toContain(SECRET_OR);
    expect(exportedText).not.toContain(SECRET_DS);
    expect(exportedText).not.toContain(SECRET_OR);
    expect(JSON.stringify(quiz.st)).not.toContain(SECRET_DS);
    expect(JSON.stringify(settings.data)).not.toContain(SECRET_OR);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k === AI_SECRETS_KEY) continue;
      const v = localStorage.getItem(k) || '';
      expect(v).not.toContain(SECRET_DS);
      expect(v).not.toContain(SECRET_OR);
    }
    capturedBodies.forEach(body => {
      expect(body).not.toContain(SECRET_DS);
      expect(body).not.toContain(SECRET_OR);
    });
    expect(maskApiKey(SECRET_DS)).toBe('sk-••••••••7890');
  });
});

describe('utils/aiClient SSE 流式、中断、报错与测试连接', () => {
  it('正确拼接 URL 并解析跨 chunk 的 SSE 流式数据', async () => {
    expect(buildChatCompletionsUrl('https://api.deepseek.com/')).toBe('https://api.deepseek.com/chat/completions');
    expect(buildChatCompletionsUrl('https://api.openai.com/v1/chat/completions')).toBe('https://api.openai.com/v1/chat/completions');

    const seen = [];
    const rem = consumeSseBuffer(': ping\ndata: {"a":1}\ndata: {"b"', d => seen.push(d));
    expect(seen).toEqual(['{"a":1}']);
    expect(rem).toBe('data: {"b"');

    const deltas = [];
    const res = await streamChatCompletion({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: (d, full) => deltas.push({ d, full }),
      fetchImpl: async () => makeSseResponse([
        'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"世界"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    });
    expect(res.text).toBe('你好世界');
    expect(deltas).toEqual([
      { d: '你好', full: '你好' },
      { d: '世界', full: '你好世界' },
    ]);
  });

  it('清晰映射 401/429/CORS/中断错误与测试连接', async () => {
    await expect(streamChatCompletion({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'bad',
      model: 'deepseek-chat',
      messages: [],
      fetchImpl: async () => new Response('{"error":{"message":"invalid key"}}', { status: 401 }),
    })).rejects.toMatchObject({ code: 'unauthorized', status: 401 });

    await expect(streamChatCompletion({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'k',
      model: 'deepseek-chat',
      messages: [],
      fetchImpl: async () => new Response('', { status: 429 }),
    })).rejects.toMatchObject({ code: 'rate_limit', status: 429 });

    await expect(streamChatCompletion({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: 'k',
      model: 'gemini-helium',
      messages: [],
      fetchImpl: async () => new Response('', { status: 503 }),
    })).rejects.toMatchObject({
      code: 'server_error',
      status: 503,
      message: expect.stringContaining('模型服务端高负载排队（503）'),
    });

    await expect(streamChatCompletion({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'k',
      model: 'deepseek-chat',
      messages: [],
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
    })).rejects.toMatchObject({ code: 'cors_or_network' });

    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
    await expect(streamChatCompletion({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'k',
      model: 'deepseek-chat',
      messages: [],
      fetchImpl: async () => { throw abortErr; },
    })).rejects.toMatchObject({ code: 'aborted' });

    const okConn = await testAiConnection({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'k',
      model: 'deepseek-flash',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        expect(body.stream).toBe(true);
        expect(body.max_tokens).toBe(256);
        expect(body.reasoning_effort).toBeUndefined();
        return makeSseResponse([
          'data: {"model":"deepseek-flash","choices":[{"delta":{"content":"hi"}}]}\n\n',
        ]);
      },
    });
    expect(okConn.ok).toBe(true);
    expect(okConn.model).toBe('deepseek-flash');

    // Gemini 思考模型附带 reasoning_effort: 'low'，若 400 不支持则自动去参重试一次
    const geminiBodies = [];
    const gemConn = await testAiConnection({
      platformId: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: 'k',
      model: 'gemini-helium',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        geminiBodies.push(body);
        if (geminiBodies.length === 1) {
          return new Response('{"error":{"message":"Unknown field: reasoning_effort"}}', { status: 400 });
        }
        return makeSseResponse([
          'data: {"model":"gemini-helium","choices":[{"delta":{"content":"ok"}}]}\n\n',
        ]);
      },
    });
    expect(gemConn.ok).toBe(true);
    expect(geminiBodies.length).toBe(2);
    expect(geminiBodies[0].reasoning_effort).toBe('low');
    expect(geminiBodies[1].reasoning_effort).toBeUndefined();

    // 首包读取后立即中止剩余生成（不等待流关闭）
    let abortedAfterFirst = false;
    const enc = new TextEncoder();
    const slowConn = await testAiConnection({
      platformId: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: 'k',
      model: 'gemini-4-neon',
      fetchImpl: async (_url, init) => {
        init.signal.addEventListener('abort', () => { abortedAfterFirst = true; });
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode('data: {"model":"gemini-4-neon","choices":[{"delta":{"content":"1"}}]}\n\n'));
            // 故意不 close，验证收到首包后主动 abort
          },
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
    expect(slowConn.ok).toBe(true);
    expect(abortedAfterFirst).toBe(true);

    // 超时提示包含具体秒数
    await expect(testAiConnection({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'k',
      model: 'deepseek-flash',
      timeoutMs: 1000,
      fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }),
    })).rejects.toMatchObject({ code: 'timeout', message: expect.stringContaining('1 秒未响应') });
  });

  it('fetchAvailableModels 解析 OpenAI 兼容 /models，去掉 Gemini models/ 前缀并过滤非对话模型', async () => {
    expect(buildModelsUrl('https://generativelanguage.googleapis.com/v1beta/openai/')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/models',
    );
    expect(buildModelsUrl('https://api.deepseek.com/chat/completions')).toBe(
      'https://api.deepseek.com/models',
    );

    const { models } = await fetchAvailableModels({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: 'sk-gem',
      fetchImpl: async (url, init) => {
        expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/models');
        expect(init.method).toBe('GET');
        return new Response(JSON.stringify({
          data: [
            { id: 'models/gemini-helium' },
            { id: 'models/gemini-4-neon' },
            { id: 'models/gemini-helium' },
            { id: 'models/text-embedding-004' },
            { id: 'models/imagen-3.0-generate' },
            { id: 'models/gemini-tts-preview' },
            { id: 'models/veo-2.0' },
          ],
        }), { status: 200 });
      },
    });
    expect(models).toEqual(['gemini-4-neon', 'gemini-helium']);

    await expect(fetchAvailableModels({
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
    })).rejects.toMatchObject({ code: 'missing_key' });
  });
});

describe('UI 集成：按需 API 表单、测试连接、AiAskDialog 流式多轮问答与浏览器兜底', () => {
  it('内置平台隐藏 Base URL 与模型名输入框；选择自定义模型或自定义平台才显示；测试连接可自检', async () => {
    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1,
      shortcutHelpDismissed: true,
      shortcutHelpAt: 1,
    }));
    const router = createTestRouter();
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const ai = useAiStore();
    const ui = useUiStore();
    const origFetch = globalThis.fetch;

    document.getElementById('pcAiEntry').click();
    await nextTick();
    expect(ui.modal).toBe('ai-settings');
    expect(document.getElementById('aiSettingsModal').textContent).not.toContain('阶段 2 启用');

    // 切到 API 模式（默认内置 DeepSeek）→ 隐藏 Base URL 与模型名输入框
    document.getElementById('cfgAiModeApi').click();
    document.getElementById('cfgAiModeApi').dispatchEvent(new Event('change'));
    await nextTick();
    expect(document.getElementById('cfgAiApiPlatform')).toBeTruthy();
    expect(document.getElementById('cfgAiModelPreset')).toBeTruthy();
    expect(document.getElementById('cfgAiModel')).toBeNull();
    expect(document.getElementById('cfgAiBaseUrl')).toBeNull();

    // 选择「自定义模型...」→ 显现模型名输入框（仍隐藏 Base URL）
    document.getElementById('cfgAiModelPreset').click();
    await nextTick();
    document.querySelector(`.sd-panel .sd-option[data-value="${CUSTOM_MODEL_VALUE}"]`).click();
    await nextTick();
    expect(document.getElementById('cfgAiModel')).toBeTruthy();
    expect(document.getElementById('cfgAiBaseUrl')).toBeNull();

    // 切换到自定义平台 → Base URL 与模型名输入框都显示
    const apiPlat = document.getElementById('cfgAiApiPlatform');
    apiPlat.value = 'custom';
    apiPlat.dispatchEvent(new Event('change'));
    await nextTick();
    expect(document.getElementById('cfgAiBaseUrl')).toBeTruthy();
    expect(document.getElementById('cfgAiModel')).toBeTruthy();

    // 切回 DeepSeek，保存 Key 并测试连接
    apiPlat.value = 'deepseek';
    apiPlat.dispatchEvent(new Event('change'));
    await nextTick();
    document.getElementById('aiKeyEditBtn').click();
    await nextTick();
    const keyInput = document.getElementById('cfgAiApiKey');
    keyInput.value = 'sk-DEMO-LOCAL-KEY-5678';
    keyInput.dispatchEvent(new Event('input'));
    await nextTick();
    document.getElementById('aiKeySaveBtn').click();
    await nextTick();
    expect(document.getElementById('aiApiKeyMasked').textContent).toBe('sk-••••••••5678');

    globalThis.fetch = async () => new Response(JSON.stringify({ model: 'deepseek-flash' }), { status: 200 });
    document.getElementById('aiTestConnBtn').click();
    await settle();
    expect(document.getElementById('aiTestConnResult').textContent).toContain('连接成功');

    // 拉取可用模型合并进下拉列表，失败时保留内置预设并轻提示
    globalThis.fetch = async () => new Response(JSON.stringify({
      data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-ultra' }, { id: 'text-embedding-3' }],
    }), { status: 200 });
    document.getElementById('aiFetchModelsBtn').click();
    await settle();
    document.getElementById('cfgAiModelPreset').click();
    await nextTick();
    const opts = Array.from(document.querySelectorAll('.sd-panel .sd-option')).map(o => o.getAttribute('data-value'));
    expect(opts).toContain('deepseek-flash');
    expect(opts).toContain('deepseek-v4-pro');
    expect(opts).toContain('deepseek-v4-ultra');
    expect(opts).not.toContain('text-embedding-3');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();

    globalThis.fetch = async () => new Response('', { status: 401 });
    document.getElementById('aiFetchModelsBtn').click();
    await settle();
    expect(ui.toast.cls).toBe('warn');
    document.getElementById('cfgAiModelPreset').click();
    await nextTick();
    expect(Array.from(document.querySelectorAll('.sd-panel .sd-option')).map(o => o.getAttribute('data-value'))).toContain('deepseek-flash');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    globalThis.fetch = origFetch;

    // 恢复默认二次确认
    const promptEl = document.getElementById('aiPromptTemplate');
    promptEl.value = '自定义：{{stem}}';
    promptEl.dispatchEvent(new Event('input'));
    await nextTick();
    document.getElementById('aiPromptReset').click();
    await nextTick();
    expect(document.getElementById('aiPromptResetConfirmBox')).toBeTruthy();
    document.getElementById('aiPromptResetCancel').click();
    await nextTick();
    expect(promptEl.value).toBe('自定义：{{stem}}');
    document.getElementById('aiPromptReset').click();
    await nextTick();
    document.getElementById('aiPromptResetConfirm').click();
    await nextTick();
    expect(promptEl.value).toBe(DEFAULT_AI_PROMPT_TEMPLATE);
    document.getElementById('aiSettingsDone').click();
    await nextTick();
    expect(ui.modal).toBe('');

    // 站内流式问答：首轮解答（开启 autoAskOnOpen 自动发送，Markdown 标题/加粗/代码经 MarkdownView 渲染）+ 单条复制 + 多轮追问 + 切题隔离
    ai.setAutoAskOnOpen(true);
    const quiz = useQuizStore();
    globalThis.fetch = async () => makeSseResponse([
      'data: {"choices":[{"delta":{"content":"### 解析\\n\\n**重点**：`SELECT 1`\\n```python\\nprint(1)\\n```"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    await ai.requestAskAi(quiz.currentQuestion);
    await settle();
    expect(ui.modal).toBe('ai-ask');
    expect(document.getElementById('aiAskModal').hidden).toBe(false);
    expect(document.querySelector('#aiAskModal .md-view h3').textContent).toBe('解析');
    expect(document.querySelector('#aiAskModal .md-view strong').textContent).toBe('重点');
    expect(document.querySelector('#aiAskModal code.inline-code').textContent).toBe('SELECT 1');
    expect(document.querySelector('#aiAskModal pre.code-block[data-lang="python"]')).toBeTruthy();

    // 单条复制按钮复制 Markdown 原文并轻提示「已复制」
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    document.querySelector('#aiAskModal [data-a="ai-copy-msg"]').click();
    await settle();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('### 解析'));
    expect(ui.toast.text).toBe('已复制');

    // 多轮追问
    globalThis.fetch = async () => makeSseResponse([
      'data: {"choices":[{"delta":{"content":"速记口诀：文档型选 Mongo。"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    const input = document.getElementById('aiAskInput');
    input.value = '给个速记口诀';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    document.getElementById('aiAskSendBtn').click();
    await settle();
    expect(document.getElementById('aiAskModal').textContent).toContain('速记口诀：文档型选 Mongo。');
    expect(ai.askMessages.length).toBe(4);

    // 切题隔离：打开第 2 题不应混入第 1 题历史消息
    ai.closeAskDialog();
    await nextTick();
    globalThis.fetch = async () => makeSseResponse([
      'data: {"choices":[{"delta":{"content":"这是第二题的回答"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    await ai.openAskDialog(quiz.poolList[1]);
    await settle();
    expect(ai.askMessages.length).toBe(2);
    expect(document.getElementById('aiAskModal').textContent).toContain('这是第二题的回答');
    expect(document.querySelector('#aiAskModal .ai-chat-body').textContent).not.toContain('文档型选 Mongo');

    // Esc 关闭弹窗
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('');

    // 无 Key 时 API 模式友好提示并打开设置弹窗
    ai.clearApiKey('deepseek');
    const missing = await ai.requestAskAi(quiz.currentQuestion);
    expect(missing).toEqual({ missingKey: true });
    expect(ui.modal).toBe('ai-settings');

    // 分场景隐私说明：直连平台提示不经过本站服务器；反代平台（智谱）明确提示零日志中转
    ai.setApiPlatform('deepseek');
    await nextTick();
    const directNotice = document.getElementById('aiPrivacyNotice').textContent;
    expect(directNotice).toContain('直连官方接口');
    expect(directNotice).toContain('不经过本站服务器');

    ai.setApiPlatform('zhipu');
    await nextTick();
    expect(ai.isCurrentApiProxied).toBe(true);
    expect(ai.resolvedApiBaseUrl).toBe('/api/ai-proxy/zhipu');
    const proxyNotice = document.getElementById('aiPrivacyNotice').textContent;
    expect(proxyNotice).toContain('CORS');
    expect(proxyNotice).toContain('不记录日志');
    expect(proxyNotice).toContain('不存储 API Key 及对话内容');
    expect(proxyNotice).toContain('改用浏览器打开');
    globalThis.fetch = origFetch;
  });

  it('浏览器模式保留窗口复用、savedSessionUrls 与 AI_WINDOW_NAME 行为', async () => {
    const quiz = useQuizStore();
    const ai = useAiStore();
    await quiz.bootstrap();
    await settle();

    ai.setMode('browser');
    ai.setBrowserPlatform('chatgpt');
    const saved = 'https://chatgpt.com/c/old-session-123';
    ai.setSavedSessionUrl('chatgpt', saved);
    const savedWin = { closed: false, focus: vi.fn() };
    const openSaved = vi.fn(() => savedWin);
    const rSaved = ai.openInBrowser({ promptText: '新题', windowOpen: openSaved });
    expect(rSaved).toMatchObject({ ok: true, reused: true, usedSavedUrl: true, prefilled: false, url: saved });
    expect(openSaved).toHaveBeenCalledWith(saved, AI_WINDOW_NAME);

    ai.clearSavedSessionUrl('chatgpt');
    const freshTab = { closed: false, focus: vi.fn(), location: { href: 'about:blank' } };
    const openFresh = vi.fn(() => freshTab);
    const rFresh = ai.openInBrowser({ promptText: 'hello', windowOpen: openFresh });
    expect(rFresh).toMatchObject({ ok: true, reused: false, usedSavedUrl: false, prefilled: true });
    expect(freshTab.location.href).toBe('https://chatgpt.com/?q=hello');
    expect(DEFAULT_AI_COMPACT_PROMPT_TEMPLATE).toContain('{{stem}}');
  });
});

describe('utils/aiChatCache 本地 LRU 对话缓存与隐私/同步隔离', () => {
  it('按 subjectId::questionId 隔离，过滤空占位与末尾未完成提问，刷新/读取均置新', () => {
    expect(AI_CHAT_CACHE_KEY).toBe('xxtquiz::ai-chat-cache');
    expect(MAX_ITEMS).toBe(30);

    const kBig = makeAiChatCacheKey('bigdata', 1);
    const kSql = makeAiChatCacheKey('mysql', 1);
    expect(kBig).toBe('bigdata::1');
    expect(kSql).toBe('mysql::1');

    // 只有空占位或只有 user 提问时拒绝落盘
    expect(setAiChatCache(kBig, [{ role: 'user', content: 'hi' }])).toBe(false);
    expect(setAiChatCache(kBig, [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '   ' },
    ])).toBe(false);
    expect(localStorage.getItem(AI_CHAT_CACHE_KEY)).toBeNull();

    // 末尾未完成 user 提问会被剔除，仅保留已完成轮次
    expect(sanitizeCacheMessages([
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2-failed' },
    ])).toHaveLength(2);

    expect(setAiChatCache(kBig, [
      { id: 'u1', role: 'user', content: '大数据第1题' },
      { id: 'a1', role: 'assistant', content: '大数据解析' },
    ], { provider: 'deepseek', model: 'deepseek-flash' })).toBe(true);

    expect(setAiChatCache(kSql, [
      { id: 'u2', role: 'user', content: 'MySQL第1题' },
      { id: 'a2', role: 'assistant', content: 'MySQL解析' },
    ], { provider: 'gemini', model: 'gemini-3.5-flash-lite' })).toBe(true);

    const hitBig = getAiChatCache(kBig);
    const hitSql = getAiChatCache(kSql);
    expect(hitBig.provider).toBe('deepseek');
    expect(hitBig.model).toBe('deepseek-flash');
    expect(hitBig.messages[1].content).toBe('大数据解析');
    expect(hitSql.messages[1].content).toBe('MySQL解析');
    expect(hitSql.updatedAt).toBeGreaterThan(hitBig.updatedAt);

    deleteAiChatCache(kBig);
    expect(getAiChatCache(kBig)).toBeNull();
    expect(getAiChatCache(kSql)).not.toBeNull();
    clearAiChatCache();
    expect(localStorage.getItem(AI_CHAT_CACHE_KEY)).toBeNull();
  });

  it('超出 30 题自动触发 LRU 淘汰，命中读取可刷新活跃度免遭淘汰', () => {
    for (let i = 1; i <= 30; i++) {
      setAiChatCache(makeAiChatCacheKey('bigdata', i), [
        { role: 'user', content: `q${i}` },
        { role: 'assistant', content: `a${i}` },
      ]);
    }
    // 命中读取第 1 题，将其置为最新活跃
    expect(getAiChatCache('bigdata::1')).not.toBeNull();
    // 写入第 31 题：最久未使用的第 2 题应被淘汰，第 1 题保留
    setAiChatCache('bigdata::31', [
      { role: 'user', content: 'q31' },
      { role: 'assistant', content: 'a31' },
    ]);
    const raw = JSON.parse(localStorage.getItem(AI_CHAT_CACHE_KEY));
    expect(Object.keys(raw.items)).toHaveLength(30);
    expect(raw.items['bigdata::1']).toBeTruthy();
    expect(raw.items['bigdata::2']).toBeUndefined();
    expect(raw.items['bigdata::31']).toBeTruthy();
  });

  it('localStorage 损坏 JSON 与 QuotaExceededError 自动淘汰降级，绝不抛错', () => {
    localStorage.setItem(AI_CHAT_CACHE_KEY, '{not-valid-json');
    expect(getAiChatCache('bigdata::1')).toBeNull();
    expect(setAiChatCache('bigdata::1', [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
    ])).toBe(true);
    setAiChatCache('bigdata::2', [
      { role: 'user', content: 'q2' },
      { role: 'assistant', content: 'a2' },
    ]);

    const origSetItem = Storage.prototype.setItem;
    let attempts = 0;
    Storage.prototype.setItem = function mockedSetItem(key, val) {
      if (key === AI_CHAT_CACHE_KEY && attempts < 2) {
        attempts += 1;
        const err = new Error('quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      return origSetItem.call(this, key, val);
    };
    try {
      // 写入 q3 触发前两次配额超限 → 自动淘汰 q1、q2 后写入成功
      const ok = setAiChatCache('bigdata::3', [
        { role: 'user', content: 'q3' },
        { role: 'assistant', content: 'a3' },
      ]);
      expect(ok).toBe(true);
      expect(attempts).toBe(2);
    } finally {
      Storage.prototype.setItem = origSetItem;
    }
    const raw = JSON.parse(localStorage.getItem(AI_CHAT_CACHE_KEY));
    expect(Object.keys(raw.items)).toEqual(['bigdata::3']);

    // 极端情况下即使清空也无法写入时返回 false 且不抛错
    Storage.prototype.setItem = function alwaysQuota(key, val) {
      if (key === AI_CHAT_CACHE_KEY) {
        const err = new Error('always full');
        err.name = 'QuotaExceededError';
        throw err;
      }
      return origSetItem.call(this, key, val);
    };
    try {
      expect(setAiChatCache('bigdata::4', [
        { role: 'user', content: 'q4' },
        { role: 'assistant', content: 'a4' },
      ])).toBe(false);
    } finally {
      Storage.prototype.setItem = origSetItem;
    }
  });

  it('store/UI 集成：刷新恢复免重发、「清空重问」清当前题缓存、绝不进入云同步/导出', async () => {
    const CACHE_MARKER = 'UNIQUE_CACHE_MARKER_DO_NOT_SYNC_9988';
    const capturedBodies = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (init && init.body) capturedBodies.push(String(init.body));
      return origFetch(url, init);
    };

    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1,
      shortcutHelpDismissed: true,
      shortcutHelpAt: 1,
    }));
    const router = createTestRouter();
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const quiz = useQuizStore();
    const ai = useAiStore();
    const settings = useSettingsStore();
    const cloud = useCloudStore();
    ai.setMode('api');
    ai.setAutoAskOnOpen(true);
    ai.setApiPlatform('deepseek');
    ai.setApiKey('deepseek', 'sk-CACHE-TEST-1234567890');

    // 1) 首轮请求成功后写入本地 LRU 缓存
    const fetchSpy = vi.fn(async () => makeSseResponse([
      `data: {"choices":[{"delta":{"content":"缓存验证 ${CACHE_MARKER}"}}]}\n\n`,
      'data: [DONE]\n\n',
    ]));
    await ai.openAskDialog(quiz.poolList[0], { fetchImpl: fetchSpy });
    await settle();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(AI_CHAT_CACHE_KEY)).toContain(CACHE_MARKER);

    // 2) 模拟错误请求：无正文时不得写入错误/空占位覆盖既有缓存
    const failSpy = vi.fn(async () => new Response('', { status: 429 }));
    await ai.sendAskMessage('失败追问', { fetchImpl: failSpy });
    await settle();
    const cachedAfterFail = getAiChatCache('bigdata::1');
    expect(cachedAfterFail.messages).toHaveLength(2);
    expect(cachedAfterFail.messages[1].content).toContain(CACHE_MARKER);

    // 3) 模拟刷新页面（重置内存状态但保留 localStorage）再打开同一题：直接恢复且不重复请求
    ai.askSessions = {};
    ai.askQuestion = null;
    ai.askQuestionKey = '';
    ai.askMessages = [];
    resetAiForTest();
    const reopenSpy = vi.fn(async () => makeSseResponse([
      'data: {"choices":[{"delta":{"content":"不应被调用"}}]}\n\n',
      'data: [DONE]\n\n',
    ]));
    const reopenRes = await ai.openAskDialog(quiz.poolList[0], { fetchImpl: reopenSpy });
    await settle();
    expect(reopenRes).toEqual({ openedAsk: true, reusedChat: true, standby: false });
    expect(reopenSpy).not.toHaveBeenCalled();
    expect(ai.askMessages[1].content).toContain(CACHE_MARKER);

    // 4) 缓存隔离：向另一题写入缓存，点击「清空重问」只清空当前题缓存并重新发起请求
    setAiChatCache('bigdata::2', [
      { role: 'user', content: 'q2' },
      { role: 'assistant', content: 'KEEP_Q2_CACHE' },
    ]);
    globalThis.fetch = async () => makeSseResponse([
      'data: {"choices":[{"delta":{"content":"重新生成的第1题回答"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    document.getElementById('aiAskClearBtn').click();
    await settle();
    const afterClear = JSON.parse(localStorage.getItem(AI_CHAT_CACHE_KEY));
    expect(afterClear.items['bigdata::1'].messages[1].content).toBe('重新生成的第1题回答');
    expect(afterClear.items['bigdata::1'].messages[1].content).not.toContain(CACHE_MARKER);
    expect(afterClear.items['bigdata::2'].messages[1].content).toBe('KEEP_Q2_CACHE');

    // 5) 绝不进入 st、settings、备份导出或云同步请求体
    globalThis.fetch = async (url, init) => {
      if (init && init.body) capturedBodies.push(String(init.body));
      return origFetch(url, init);
    };
    setAiChatCache('bigdata::9', [
      { role: 'user', content: 'sync-check' },
      { role: 'assistant', content: CACHE_MARKER },
    ]);
    quiz.save();
    const exportedText = quiz.buildRecordText();
    cloud.me = { id: 1, username: 'admin', role: 'admin' };
    cloud.available = true;
    settings.ensureMetaForUser(cloud.me);
    await settings.syncNow({ auto: false });
    await cloud.syncNow('manual').catch(() => {});

    expect(exportedText).not.toContain(CACHE_MARKER);
    expect(JSON.stringify(quiz.st)).not.toContain(CACHE_MARKER);
    expect(JSON.stringify(settings.data)).not.toContain(CACHE_MARKER);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k === AI_CHAT_CACHE_KEY) continue;
      expect(localStorage.getItem(k) || '').not.toContain(CACHE_MARKER);
    }
    capturedBodies.forEach(body => {
      expect(body).not.toContain(CACHE_MARKER);
      expect(body).not.toContain(AI_CHAT_CACHE_KEY);
    });
    globalThis.fetch = origFetch;
  });

  it('按条「重新生成」：截断后续分支、首轮发送完整真实上下文、流式态禁用、支持报错/残缺重试并同步更新缓存', async () => {
    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1,
      shortcutHelpDismissed: true,
      shortcutHelpAt: 1,
    }));
    const router = createTestRouter();
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const quiz = useQuizStore();
    const ai = useAiStore();
    ai.setMode('api');
    ai.setAutoAskOnOpen(true);
    ai.setApiPlatform('deepseek');
    ai.setApiKey('deepseek', 'sk-REGEN-TEST-1234567890');

    // 1) 首轮问答 + 第二轮追问
    await ai.openAskDialog(quiz.poolList[0], {
      fetchImpl: async () => makeSseResponse([
        'data: {"choices":[{"delta":{"content":"首轮旧回答"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    });
    await settle();
    await ai.sendAskMessage('第二轮追问', {
      fetchImpl: async () => makeSseResponse([
        'data: {"choices":[{"delta":{"content":"第二轮旧回答"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    });
    await settle();
    expect(ai.askMessages).toHaveLength(4);

    // 2) 验证「重新生成」按钮紧挨「复制」按钮渲染
    const regenBtns = document.querySelectorAll('#aiAskModal [data-a="ai-regen-msg"]');
    expect(regenBtns.length).toBe(2);
    expect(regenBtns[0].nextElementSibling.getAttribute('data-a')).toBe('ai-copy-msg');

    // 3) 模拟流式生成中：所有「重新生成」按钮必须禁用
    ai.askStreaming = true;
    await nextTick();
    document.querySelectorAll('#aiAskModal [data-a="ai-regen-msg"]').forEach(btn => {
      expect(btn.disabled).toBe(true);
    });
    const skipped = await ai.regenerateAssistantMessage(ai.askMessages[1].id);
    expect(skipped).toEqual({ skipped: true });
    ai.askStreaming = false;
    await nextTick();

    // 4) 中间/第一条 AI 回复原地重新生成（即使内存中首轮消息被篡改为 UI 摘要文案，也必须发完整题目上下文）
    ai.askMessages[0].content = '已带入当前题目【1】的题干、选项、参考答案与作答上下文。';
    let capturedPayload = null;
    await ai.regenerateAssistantMessage(ai.askMessages[1].id, {
      fetchImpl: async (_url, init) => {
        capturedPayload = JSON.parse(init.body);
        return makeSseResponse([
          'data: {"choices":[{"delta":{"content":"首轮全新回答"}}]}\n\n',
          'data: [DONE]\n\n',
        ]);
      },
    });
    await settle();
    // 后续第二轮分支已被截断
    expect(ai.askMessages).toHaveLength(2);
    expect(ai.askMessages[1].content).toBe('首轮全新回答');
    // 实际发给 API 的必须是完整题目上下文，而非 UI 摘要文案
    expect(capturedPayload.messages).toHaveLength(1);
    expect(capturedPayload.messages[0].content).toContain(quiz.poolList[0].stem);
    expect(capturedPayload.messages[0].content).not.toContain('已带入当前题目');
    // 本地 LRU 缓存已同步更新
    expect(getAiChatCache('bigdata::1').messages).toHaveLength(2);
    expect(getAiChatCache('bigdata::1').messages[1].content).toBe('首轮全新回答');

    // 5) 追问时无正文报错（503）：报错区渲染「重新生成」按钮，点击可原地重试
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('', { status: 503 });
    await ai.sendAskMessage('容易混淆的概念有哪些？');
    await settle();
    expect(ai.askError).toContain('503');
    const errRegenBtn = document.querySelector('#aiAskError [data-a="ai-regen-error"]');
    expect(errRegenBtn).toBeTruthy();

    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      expect(body.messages).toHaveLength(3);
      expect(body.messages[2].content).toBe('容易混淆的概念有哪些？');
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"重试成功回答"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    };
    errRegenBtn.click();
    await settle();
    expect(ai.askError).toBe('');
    expect(ai.askMessages).toHaveLength(4);
    expect(ai.askMessages[3].content).toBe('重试成功回答');
    expect(getAiChatCache('bigdata::1').messages[3].content).toBe('重试成功回答');

    // 6) 中止残缺回复也支持重新生成并覆盖缓存
    let abortCtrlRef = null;
    await ai.sendAskMessage('给我一个例子', {
      fetchImpl: async (_url, init) => {
        abortCtrlRef = init.signal;
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"生成到一半"}}]}\n\n'));
            setTimeout(() => {
              controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            }, 0);
          },
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
    await settle();
    expect(abortCtrlRef).toBeTruthy();
    expect(ai.askMessages[5].content).toBe('生成到一半');
    await ai.regenerateAssistantMessage(ai.askMessages[5].id, {
      fetchImpl: async () => makeSseResponse([
        'data: {"choices":[{"delta":{"content":"完整例子回答"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    });
    await settle();
    expect(ai.askMessages).toHaveLength(6);
    expect(ai.askMessages[5].content).toBe('完整例子回答');
    expect(getAiChatCache('bigdata::1').messages[5].content).toBe('完整例子回答');
    globalThis.fetch = origFetch;
  });

  it('AiAskDialog 智能吸底：默认跟随流式输出、上滑暂停、新 chunk 不拉回、回底/按钮/发新消息恢复跟随', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: QuizView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const ai = useAiStore();
    const ui = useUiStore();
    ai.setMode('api');
    ai.setApiPlatform('deepseek');
    ai.setApiKey('deepseek', 'sk-scroll-test');
    ui.openAiAskModal();
    ai.askQuestion = makeQuestion(99, { stem: '滚动测试题' });
    ai.askQuestionKey = 'bigdata::99';
    ai.askMessages = [
      { id: 'u1', role: 'user', content: '第一问' },
      { id: 'a1', role: 'assistant', content: '初始回答' },
    ];
    ai.askStreaming = true;
    await nextTick();

    const chatEl = document.querySelector('#aiAskModal .ai-chat-body');
    expect(chatEl).toBeTruthy();

    // 模拟可滚动容器尺寸（jsdom 默认 scrollHeight/clientHeight 为 0）
    let mockScrollHeight = 1000;
    const mockClientHeight = 300;
    Object.defineProperty(chatEl, 'scrollHeight', { configurable: true, get: () => mockScrollHeight });
    Object.defineProperty(chatEl, 'clientHeight', { configurable: true, get: () => mockClientHeight });
    let scrollToCalls = [];
    chatEl.scrollTo = ({ top, behavior }) => {
      scrollToCalls.push({ top, behavior });
      chatEl.scrollTop = top;
    };

    // 1) 流式新 chunk 撑高 scrollHeight：默认自动吸底，不误判为用户上滑
    mockScrollHeight = 1200;
    ai.askMessages = [
      ai.askMessages[0],
      Object.assign({}, ai.askMessages[1], { content: '初始回答 + 流式增量 1' }),
    ];
    await settle();
    expect(chatEl.scrollTop).toBe(1200);
    expect(document.getElementById('aiScrollBottomBtn')).toBeNull();

    // 2) 用户主动向上滚轮滚动：停止跟随并显示「↓ 回到底部」按钮
    chatEl.scrollTop = 200;
    chatEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    chatEl.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(document.getElementById('aiScrollBottomBtn')).toBeTruthy();
    expect(document.getElementById('aiScrollBottomBtn').textContent).toContain('回到底部');

    // 3) 离开底部时新流式 chunk 到达：保持在用户阅读位置，不被拉回底部
    mockScrollHeight = 1500;
    ai.askMessages = [
      ai.askMessages[0],
      Object.assign({}, ai.askMessages[1], { content: '初始回答 + 流式增量 1 + 增量 2' }),
    ];
    await settle();
    expect(chatEl.scrollTop).toBe(200);

    // 4) 用户滚回底部附近（<= 32px）：自动恢复跟随并隐藏按钮
    chatEl.scrollTop = 1500 - mockClientHeight - 20;
    chatEl.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(document.getElementById('aiScrollBottomBtn')).toBeNull();

    mockScrollHeight = 1700;
    ai.askMessages = [
      ai.askMessages[0],
      Object.assign({}, ai.askMessages[1], { content: '初始回答 + 增量 3' }),
    ];
    await settle();
    expect(chatEl.scrollTop).toBe(1700);

    // 5) 仅靠 scrollTop 减小且距底 >40px 同样断开跟随；点击「↓ 回到底部」平滑滚回并恢复跟随
    chatEl.scrollTop = 100;
    chatEl.dispatchEvent(new Event('scroll'));
    await nextTick();
    const jumpBtn = document.getElementById('aiScrollBottomBtn');
    expect(jumpBtn).toBeTruthy();
    scrollToCalls = [];
    jumpBtn.click();
    await settle();
    expect(scrollToCalls.some(c => c.top === 1700 && c.behavior === 'smooth')).toBe(true);
    expect(chatEl.scrollTop).toBe(1700);
    expect(document.getElementById('aiScrollBottomBtn')).toBeNull();

    // 6) 上滑后主动发送新追问：重新吸底并恢复自动跟随
    chatEl.scrollTop = 150;
    chatEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -80, bubbles: true }));
    await nextTick();
    expect(document.getElementById('aiScrollBottomBtn')).toBeTruthy();

    ai.askStreaming = false;
    await nextTick();
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => makeSseResponse([
      'data: {"choices":[{"delta":{"content":"新追问回复"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    mockScrollHeight = 1900;
    const input = document.getElementById('aiAskInput');
    input.value = '继续追问';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    document.getElementById('aiAskSendBtn').click();
    await settle();
    expect(chatEl.scrollTop).toBe(1900);
    expect(document.getElementById('aiScrollBottomBtn')).toBeNull();
    globalThis.fetch = origFetch;
  });

  it('刷新后若已保存的 modelChoice 不在当前预设列表（如拉取的模型或旧预设），下拉框仍保留并正常回显', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: QuizView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const ai = useAiStore();
    const ui = useUiStore();
    ai.setMode('api');
    ai.setApiPlatform('siliconflow');
    ai.setApiModelChoice('Pro/deepseek-ai/DeepSeek-V3');
    // 模拟刷新后内存中 fetchedModelsByPlatform 为空
    ai.fetchedModelsByPlatform = {};
    ui.openAiSettingsModal();
    await nextTick();

    const select = document.getElementById('cfgAiModelPreset');
    expect(select.textContent).toContain('Pro/deepseek-ai/DeepSeek-V3');
    select.click();
    await nextTick();
    const values = Array.from(document.querySelectorAll('.sd-panel .sd-option')).map(o => o.getAttribute('data-value'));
    expect(values).toContain('Pro/deepseek-ai/DeepSeek-V3');
    expect(document.querySelector('.sd-panel .sd-option.is-selected').getAttribute('data-value')).toBe('Pro/deepseek-ai/DeepSeek-V3');
  });

  it('AiAskDialog 支持顶栏快速切换平台/模型（流式态禁用），且提问输入框随内容自动增高并在清空后回缩', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: QuizView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const ai = useAiStore();
    const ui = useUiStore();
    if (ui.modal) ui.closeModal();
    ai.setMode('api');
    ai.setApiPlatform('gemini');
    ai.setApiKey('gemini', 'sk-gemini-test');
    ui.openAiAskModal();
    await nextTick();

    const platformSel = document.getElementById('aiAskPlatformSelect');
    const modelSel = document.getElementById('aiAskModelSelect');
    expect(platformSel).toBeTruthy();
    expect(modelSel).toBeTruthy();
    expect(platformSel.value).toBe('gemini');

    // 快速切换到 Gemma 4 模型
    modelSel.click();
    await nextTick();
    document.querySelector('#aiAskModal .sd-panel .sd-option[data-value="gemma-4-26b-a4b-it"]').click();
    await nextTick();
    expect(ai.resolvedModel).toBe('gemma-4-26b-a4b-it');

    // 快速切换到硅基流动（未配 Key 时给出提示并显示顶栏/报错条「配置 Key」快捷入口）
    platformSel.value = 'siliconflow';
    platformSel.dispatchEvent(new Event('change'));
    await nextTick();
    expect(ai.apiPlatformId).toBe('siliconflow');
    expect(ai.resolvedModel).toBe('Qwen/Qwen3-8B');
    expect(ui.toast.text).toContain('尚未配置 API Key');
    expect(document.getElementById('aiAskConfigKeyBtn')).toBeTruthy();

    // 报错码为 missing_key 时报错条内同样提供「去配置 Key」一键跳转设置
    ai.askError = '请先在设置中填写当前平台的 API Key。';
    ai.askErrorCode = 'missing_key';
    await nextTick();
    const errConfigBtn = document.getElementById('aiAskErrorConfigKeyBtn');
    expect(errConfigBtn).toBeTruthy();
    errConfigBtn.click();
    await nextTick();
    expect(ui.modal).toBe('ai-settings');
    ui.closeAiSettingsModal();
    ui.openAiAskModal();
    ai.askError = '';
    ai.askErrorCode = '';
    await nextTick();
    expect(ui.modal).toBe('ai-ask');

    // 大量模型（160+）时 SelectDropdown 自动启用搜索并可秒选；Esc 不误关弹窗
    ai.fetchedModelsByPlatform = {
      siliconflow: Array.from({ length: 165 }, (_, i) => (
        i === 120 ? 'Qwen/Qwen3-235B-A22B-Instruct-2507' : `vendor/model-${i}`
      )),
    };
    await nextTick();
    document.getElementById('aiAskModelSelect').click();
    await nextTick();
    const askSearch = document.querySelector('#aiAskModal .sd-search');
    expect(askSearch).toBeTruthy();
    askSearch.value = 'qwen3-235b';
    askSearch.dispatchEvent(new Event('input'));
    await nextTick();
    expect(document.querySelectorAll('#aiAskModal .sd-option')).toHaveLength(1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.querySelector('#aiAskModal .sd-panel')).toBeNull();
    expect(ui.modal).toBe('ai-ask');
    document.getElementById('aiAskModelSelect').click();
    await nextTick();
    const askSearch2 = document.querySelector('#aiAskModal .sd-search');
    askSearch2.value = 'qwen3-235b';
    askSearch2.dispatchEvent(new Event('input'));
    await nextTick();
    document.querySelector('#aiAskModal .sd-option[data-value="Qwen/Qwen3-235B-A22B-Instruct-2507"]').click();
    await nextTick();
    expect(ai.resolvedModel).toBe('Qwen/Qwen3-235B-A22B-Instruct-2507');

    // 流式生成时禁用快速切换下拉
    ai.askStreaming = true;
    await nextTick();
    expect(platformSel.disabled).toBe(true);
    expect(modelSel.disabled).toBe(true);
    ai.askStreaming = false;
    await nextTick();

    // 输入框自动增高（上限 180px，超长开启纵向滚动）并在清空后回缩到 44px
    // 同时校验用户气泡不再渲染冗余的「我」标题行
    ai.askMessages = [
      { id: 'u-1', role: 'user', content: '什么是心动周期？' },
      { id: 'a-1', role: 'assistant', content: '心脏一次收缩和舒张的过程。' },
    ];
    await nextTick();
    expect(document.querySelector('.ai-msg-user .ai-msg-head')).toBeNull();
    expect(document.querySelector('.ai-msg-assistant .ai-msg-role')).toBeTruthy();

    const input = document.getElementById('aiAskInput');
    let mockSh = 120;
    Object.defineProperty(input, 'scrollHeight', { configurable: true, get: () => mockSh });
    input.value = '一段较长的提问内容\n第二行\n第三行';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(input.style.height).toBe('120px');
    expect(input.style.overflowY).toBe('hidden');

    mockSh = 320;
    input.value = '超长提问'.repeat(120);
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(input.style.height).toBe('180px');
    expect(input.style.overflowY).toBe('auto');

    mockSh = 32;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(input.style.height).toBe('44px');
    expect(input.style.overflowY).toBe('hidden');
  });

  it('AiAskDialog 支持 PC 左右分栏原题面板与窄屏 Tab 切换，并跟随选项乱序且不挤压底部发送按钮', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: QuizView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const ai = useAiStore();
    const quiz = useQuizStore();
    const ui = useUiStore();
    if (ui.modal) ui.closeModal();
    setOptionShuffle(true);
    ai.setMode('api');
    ai.setApiPlatform('gemini');
    ai.setApiKey('gemini', 'sk-gemini-test');
    const q = quiz.currentQuestion;
    expect(q).toBeTruthy();
    ai.askQuestion = q;
    ai.askQuestionKey = `bigdata::${q.id}`;
    ui.openAiAskModal();
    await nextTick();

    const qPane = document.getElementById('aiAskQuestionPane');
    expect(qPane).toBeTruthy();
    const dispOpts = displayOptions(q, 'bigdata');
    const optTexts = Array.from(qPane.querySelectorAll('.ai-q-preview-opts li')).map(el => el.textContent.trim());
    expect(optTexts).toEqual(dispOpts.map(o => `${o.key}.${o.text}`));
    const expectedDispAns = canonicalToDisplay(q, 'B', 'bigdata');
    expect(qPane.textContent).toContain(`参考答案：${expectedDispAns}. MongoDB`);
    expect(qPane.textContent).toContain('MongoDB 属于文档型 NoSQL 数据库');

    // 窄屏 Tab 切换（默认 AI 对话，点击切换到查看原题，切回对话保持输入与消息挂载）
    const tabChat = document.getElementById('aiAskTabChat');
    const tabQuestion = document.getElementById('aiAskTabQuestion');
    const mainEl = document.querySelector('.ai-ask-main');
    expect(tabChat.getAttribute('aria-selected')).toBe('true');
    expect(tabQuestion.getAttribute('aria-selected')).toBe('false');
    expect(mainEl.classList.contains('is-tab-question')).toBe(false);

    tabQuestion.click();
    await nextTick();
    expect(tabQuestion.getAttribute('aria-selected')).toBe('true');
    expect(mainEl.classList.contains('is-tab-question')).toBe(true);

    tabChat.click();
    await nextTick();
    expect(tabChat.getAttribute('aria-selected')).toBe('true');
    expect(mainEl.classList.contains('is-tab-question')).toBe(false);
    expect(document.getElementById('aiAskSendBtn')).toBeTruthy();
  });

  it('首字前停止生成保留占位卡片与「重新生成」按钮、隐藏「复制」、不污染缓存，部分停止保留正文与标签', async () => {
    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1,
      shortcutHelpDismissed: true,
      shortcutHelpAt: 1,
    }));
    const router = createTestRouter();
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const quiz = useQuizStore();
    const ai = useAiStore();
    ai.setMode('api');
    ai.setApiPlatform('gemini');
    ai.setApiModelChoice('gemini-3.5-flash-lite');
    ai.setApiKey('gemini', 'sk-gem-stop-test');
    ai.setApiKey('zhipu', 'sk-zhipu-stop-test');

    // 1) 首轮成功生成并写入缓存
    await ai.openAskDialog(quiz.poolList[0], {
      autoSend: true,
      fetchImpl: async () => makeSseResponse([
        'data: {"choices":[{"delta":{"content":"已有历史回答"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    });
    await settle();
    expect(getAiChatCache('bigdata::1').messages).toHaveLength(2);

    // 2) 第 2 轮尚未收到首字即点击「停止生成」
    const sendPromise = ai.sendAskMessage('第二轮首字前停止', {
      fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }),
    });
    await nextTick();
    expect(ai.askStreaming).toBe(true);
    document.getElementById('aiAskStopBtn').click();
    const stopRes = await sendPromise;
    await settle();
    expect(stopRes).toEqual({ ok: false, aborted: true });

    // 卡片仍保留并标记 stopped，正文展示占位文案，「重新生成」可见可点，「复制」隐藏
    expect(ai.askMessages).toHaveLength(4);
    expect(ai.askMessages[3]).toMatchObject({
      role: 'assistant',
      content: '',
      status: 'stopped',
      providerLabel: 'Gemini',
      model: 'gemini-3.5-flash-lite',
    });
    const cards = document.querySelectorAll('#aiAskModal .ai-msg-assistant');
    expect(cards).toHaveLength(2);
    expect(cards[1].querySelector('.ai-msg-stopped-placeholder').textContent.trim()).toBe('已停止生成');
    const regenBtn = cards[1].querySelector('[data-a="ai-regen-msg"]');
    expect(regenBtn).toBeTruthy();
    expect(regenBtn.disabled).toBe(false);
    expect(cards[1].querySelector('[data-a="ai-copy-msg"]')).toBeNull();

    // 空占位条不写入本地缓存，已有历史消息完整保留
    const cachedAfterStop = getAiChatCache('bigdata::1');
    expect(cachedAfterStop.messages).toHaveLength(2);
    expect(cachedAfterStop.messages[1].content).toBe('已有历史回答');

    // 切换模型后点击该占位卡片的「重新生成」，原地重试成功并固化新厂商与模型
    ai.setApiPlatform('zhipu');
    ai.setApiModelChoice('glm-4.7-flash');
    await nextTick();
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => makeSseResponse([
      'data: {"choices":[{"delta":{"content":"智谱接管重试"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    regenBtn.click();
    await settle();
    expect(ai.askMessages).toHaveLength(4);
    expect(ai.askMessages[1]).toMatchObject({ providerLabel: 'Gemini', model: 'gemini-3.5-flash-lite' });
    expect(ai.askMessages[3]).toMatchObject({ content: '智谱接管重试', status: 'done', providerLabel: '智谱 GLM', model: 'glm-4.7-flash' });

    // 3) 已生成部分正文后点停止：保留正文并展示轻量「已停止」标记，保留「重新生成」与「复制」
    const partialPromise = ai.sendAskMessage('第三轮半途停止', {
      fetchImpl: async (_url, init) => {
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"半途而废的内容"}}]}\n\n'));
            init.signal.addEventListener('abort', () => {
              controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            });
          },
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
    await new Promise(r => setTimeout(r, 15));
    ai.stopAskStream();
    await partialPromise;
    await settle();

    const thirdCard = document.querySelectorAll('#aiAskModal .ai-msg-assistant')[2];
    expect(thirdCard.textContent).toContain('半途而废的内容');
    expect(thirdCard.querySelector('.ai-msg-status-tag').textContent.trim()).toBe('已停止');
    expect(thirdCard.querySelector('[data-a="ai-regen-msg"]')).toBeTruthy();
    expect(thirdCard.querySelector('[data-a="ai-copy-msg"]')).toBeTruthy();
    expect(getAiChatCache('bigdata::1').messages[5]).toMatchObject({ content: '半途而废的内容', status: 'stopped' });
    globalThis.fetch = origFetch;
  });

  it('每条 AI 回复固化厂商名与模型名：切换顶部下拉不篡改历史、缓存持久化且兼容旧缓存回退', async () => {
    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1,
      shortcutHelpDismissed: true,
      shortcutHelpAt: 1,
    }));
    const router = createTestRouter();
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const quiz = useQuizStore();
    const ai = useAiStore();
    ai.setMode('api');
    ai.setApiPlatform('gemini');
    ai.setApiModelChoice('gemini-3.5-flash-lite');
    ai.setApiKey('gemini', 'sk-gem-meta');
    ai.setApiKey('zhipu', 'sk-zhipu-meta');

    await ai.openAskDialog(quiz.poolList[0], {
      autoSend: true,
      fetchImpl: async () => makeSseResponse([
        'data: {"choices":[{"delta":{"content":"Gemini 回答"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    });
    await settle();

    // 切换顶部下拉到智谱 GLM，第 1 条历史消息标签必须纹丝不动
    ai.setApiPlatform('zhipu');
    ai.setApiModelChoice('glm-4.7-flash');
    await nextTick();
    const firstRoleBefore = document.querySelectorAll('#aiAskModal .ai-msg-assistant .ai-msg-role')[0];
    expect(firstRoleBefore.querySelector('.ai-msg-provider').textContent.trim()).toBe('Gemini');
    expect(firstRoleBefore.querySelector('.ai-msg-model').textContent.trim()).toBe('gemini-3.5-flash-lite');

    // 新发消息使用新的厂商与模型
    await ai.sendAskMessage('换模型追问', {
      fetchImpl: async () => makeSseResponse([
        'data: {"choices":[{"delta":{"content":"智谱回答"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    });
    await settle();
    const roleEls = document.querySelectorAll('#aiAskModal .ai-msg-assistant .ai-msg-role');
    expect(roleEls[0].querySelector('.ai-msg-provider').textContent.trim()).toBe('Gemini');
    expect(roleEls[0].querySelector('.ai-msg-model').textContent.trim()).toBe('gemini-3.5-flash-lite');
    expect(roleEls[1].querySelector('.ai-msg-provider').textContent.trim()).toBe('智谱 GLM');
    expect(roleEls[1].querySelector('.ai-msg-model').textContent.trim()).toBe('glm-4.7-flash');

    // 模拟刷新恢复缓存：每条消息的固化标签保持原样，不随当前下拉改变
    ai.setApiPlatform('deepseek');
    ai.askSessions = {};
    ai.askQuestion = null;
    ai.askQuestionKey = '';
    ai.askMessages = [];
    resetAiForTest();
    await ai.openAskDialog(quiz.poolList[0]);
    await settle();
    const restoredRoles = document.querySelectorAll('#aiAskModal .ai-msg-assistant .ai-msg-role');
    expect(restoredRoles[0].querySelector('.ai-msg-provider').textContent.trim()).toBe('Gemini');
    expect(restoredRoles[0].querySelector('.ai-msg-model').textContent.trim()).toBe('gemini-3.5-flash-lite');
    expect(restoredRoles[1].querySelector('.ai-msg-provider').textContent.trim()).toBe('智谱 GLM');
    expect(restoredRoles[1].querySelector('.ai-msg-model').textContent.trim()).toBe('glm-4.7-flash');

    // 兼容旧缓存（消息缺少 providerLabel/model 字段，仅外层条目带 provider/model）
    localStorage.setItem(AI_CHAT_CACHE_KEY, JSON.stringify({
      version: 1,
      items: {
        'bigdata::2': {
          provider: 'deepseek',
          model: 'deepseek-flash',
          updatedAt: Date.now(),
          messages: [
            { id: 'u-old', role: 'user', content: '旧缓存问' },
            { id: 'a-old', role: 'assistant', content: '旧缓存答' },
          ],
        },
      },
    }));
    ai.setApiPlatform('gemini');
    ai.askSessions = {};
    ai.askQuestion = null;
    ai.askQuestionKey = '';
    ai.askMessages = [];
    await ai.openAskDialog(quiz.poolList[1]);
    await settle();
    const legacyRole = document.querySelector('#aiAskModal .ai-msg-assistant .ai-msg-role');
    expect(legacyRole.querySelector('.ai-msg-provider').textContent.trim()).toBe('DeepSeek');
    expect(legacyRole.querySelector('.ai-msg-model').textContent.trim()).toBe('deepseek-flash');
  });

  it('AiAskDialog 右侧题目参考面板：英语/短句简答题逐词 Diff 高亮，长篇中文论述回退纯文本', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: QuizView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const ai = useAiStore();
    const ui = useUiStore();
    const progress = useProgressStore();
    const catalog = useCatalogStore();
    const prevKey = catalog.activeKey;
    catalog.activeKey = 'english';

    const engQ = makeQuestion(501, {
      type: 'short',
      stem: '翻译句子',
      options: [],
      answerLetters: '',
      answer: 'I was taken aback by his rudeness and blushed with anger.',
      explain: '',
    });
    progress.st.notes[501] = 'I was taken aback by his rudeness blushed with anger.';
    ai.askQuestion = engQ;
    ai.askQuestionKey = 'english::501';
    ui.openAiAskModal();
    await nextTick();

    const diffBox = document.querySelector('#aiAskQuestionPane [data-ui="aiAnswerDiff"]');
    expect(diffBox).toBeTruthy();
    expect(diffBox.querySelectorAll('.diff-tok.diff-gap')).toHaveLength(1);
    expect(Array.from(diffBox.querySelectorAll('.diff-tok.diff-ins')).map(el => el.textContent)).toEqual(['and']);
    expect(diffBox.textContent).toContain('我的作答');
    expect(diffBox.textContent).toContain('参考答案');

    // 长篇中文大段论述题：不启用逐词高亮，回退纯文本展示
    catalog.activeKey = prevKey;
    const longCnAnswer = '高质量发展是全面建设社会主义现代化国家的首要任务。'.repeat(6);
    const longCnQ = makeQuestion(502, {
      type: 'short',
      stem: '简述高质量发展的内涵',
      options: [],
      answerLetters: '',
      answer: longCnAnswer,
      explain: '',
    });
    progress.st.notes[502] = '高质量发展是首要任务。'.repeat(5);
    ai.askQuestion = longCnQ;
    ai.askQuestionKey = `${prevKey}::502`;
    await nextTick();

    expect(document.querySelector('#aiAskQuestionPane [data-ui="aiAnswerDiff"]')).toBeNull();
    expect(document.querySelector('#aiAskQuestionPane .ai-q-preview-meta').textContent).toContain('参考答案：');
    expect(document.querySelector('#aiAskQuestionPane .ai-q-preview-meta').textContent).toContain('我的作答：');
  });

  it('后台流式任务托管于 Store：关弹窗/切题不中断、多题并发不串题、重开无缝衔接、主按钮显示生成中、右侧面板渲染 Markdown', async () => {
    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1,
      shortcutHelpDismissed: true,
      shortcutHelpAt: 1,
    }));
    const router = createTestRouter();
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const quiz = useQuizStore();
    const ai = useAiStore();
    const ui = useUiStore();
    ai.setMode('api');
    ai.setApiPlatform('deepseek');
    ai.setApiKey('deepseek', 'sk-bg-stream-key');

    const enc = new TextEncoder();
    const controllers = {};
    const makeControlledStream = (key, firstChunk) => async (_url, init) => {
      const stream = new ReadableStream({
        start(controller) {
          init.signal.addEventListener('abort', () => {
            try { controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' })); } catch (e) { /* 忽略 */ }
          });
          controllers[key] = {
            push: txt => controller.enqueue(enc.encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(txt)}}}]}\n\n`)),
            close: () => {
              controller.enqueue(enc.encode('data: [DONE]\n\n'));
              controller.close();
            },
            signal: init.signal,
          };
          controller.enqueue(enc.encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(firstChunk)}}}]}\n\n`));
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };

    // 1) 打开第 1 题开始流式生成
    ai.setAutoAskOnOpen(true);
    const p1 = ai.openAskDialog(quiz.poolList[0], { fetchImpl: makeControlledStream('q1', 'Q1首段-') });
    await new Promise(r => setTimeout(r, 15));
    await nextTick();
    expect(ai.isAskStreamingFor('bigdata::1')).toBe(true);
    expect(controllers.q1.signal.aborted).toBe(false);

    // 2) 关闭弹窗：绝不 abort，主界面「问 AI」按钮显示呼吸小圆点与「生成中」
    ai.closeAskDialog();
    await nextTick();
    expect(ui.modal).toBe('');
    expect(controllers.q1.signal.aborted).toBe(false);
    expect(ai.isAskStreamingFor('bigdata::1')).toBe(true);
    const mainAskBtn = document.querySelector('#box [data-a="ask-ai"]');
    expect(mainAskBtn.classList.contains('is-streaming')).toBe(true);
    expect(mainAskBtn.querySelector('.ai-ask-dot')).toBeTruthy();
    expect(mainAskBtn.textContent).toContain('生成中');

    // 3) 切到第 2 题同时开启后台流：两题并发互不中断、互不串题
    const p2 = ai.openAskDialog(quiz.poolList[1], { fetchImpl: makeControlledStream('q2', 'Q2首段-') });
    await new Promise(r => setTimeout(r, 15));
    await nextTick();
    expect(controllers.q1.signal.aborted).toBe(false);
    expect(controllers.q2.signal.aborted).toBe(false);
    expect(ai.isAskStreamingFor('bigdata::1')).toBe(true);
    expect(ai.isAskStreamingFor('bigdata::2')).toBe(true);

    // 后台同时推送 chunk，校验各自只写自己的会话，当前弹窗（题 2）不混入题 1 内容
    controllers.q1.push('Q1后台续写');
    controllers.q2.push('Q2前台续写');
    await new Promise(r => setTimeout(r, 15));
    await nextTick();
    expect(ai.askMessages[1].content).toBe('Q2首段-Q2前台续写');
    expect(ai.askSessions['bigdata::1'].messages[1].content).toBe('Q1首段-Q1后台续写');

    // 题 1 在后台完成：自动写入本地 LRU 缓存，题 2 仍在流式生成
    controllers.q1.close();
    await p1;
    await settle();
    expect(ai.isAskStreamingFor('bigdata::1')).toBe(false);
    expect(ai.isAskStreamingFor('bigdata::2')).toBe(true);
    expect(getAiChatCache('bigdata::1').messages[1].content).toBe('Q1首段-Q1后台续写');

    // 4) 切回第 1 题重开弹窗：无缝看到后台已完成结果，不重发请求
    const noFetchSpy = vi.fn();
    await ai.openAskDialog(quiz.poolList[0], { fetchImpl: noFetchSpy });
    await nextTick();
    expect(noFetchSpy).not.toHaveBeenCalled();
    expect(ai.askMessages[1].content).toBe('Q1首段-Q1后台续写');

    // 5) 切回第 2 题重开弹窗：无缝接上实时流式输出，再主动点「停止」仅中止第 2 题
    await ai.openAskDialog(quiz.poolList[1]);
    await nextTick();
    expect(ai.askStreaming).toBe(true);
    expect(ai.askMessages[1].content).toBe('Q2首段-Q2前台续写');
    document.getElementById('aiAskStopBtn').click();
    await p2;
    await settle();
    expect(controllers.q2.signal.aborted).toBe(true);
    expect(ai.askStreaming).toBe(false);
    expect(ai.askMessages[1]).toMatchObject({ content: 'Q2首段-Q2前台续写', status: 'stopped' });
    expect(document.querySelector('#aiAskModal [data-a="ai-regen-msg"]')).toBeTruthy();

    // 6) 右侧参考面板 Markdown 渲染：题干、参考答案（非 Diff 场景）与解析均不裸露 **...**
    const mdQ = makeQuestion(777, {
      type: 'single',
      stem: '请选择包含 **`SELECT`** 的选项',
      options: [{ key: 'A', text: '选项一' }, { key: 'B', text: '选项二' }],
      answerLetters: '',
      answer: '**核心答案**：`MongoDB`',
      explain: '**关键原理**：非关系型数据库适合灵活文档。',
    });
    ai.askQuestion = mdQ;
    ai.askQuestionKey = 'bigdata::777';
    await nextTick();
    const qPane = document.getElementById('aiAskQuestionPane');
    expect(qPane.querySelector('.ai-q-preview-stem code.inline-code').textContent).toBe('SELECT');
    expect(qPane.querySelector('.ai-q-preview-meta .ans-answer .md-view strong').textContent).toBe('核心答案');
    expect(qPane.querySelector('.ai-q-preview-meta code.inline-code').textContent).toBe('MongoDB');
    expect(qPane.querySelector('.ai-q-preview-meta').textContent).not.toContain('**核心答案**');
    expect(qPane.querySelector('.ai-q-preview-meta .ans-explain .md-view strong').textContent).toBe('关键原理');
    expect(qPane.querySelector('.ai-q-preview-meta .ans-explain').textContent).not.toContain('**关键原理**');
  });

  it('autoAskOnOpen 默认 false 停在待提问引导态；支持完整讲解本题、首轮定向提问带上下文及重发不丢上下文', async () => {
    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1,
      shortcutHelpDismissed: true,
      shortcutHelpAt: 1,
    }));
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: QuizView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const quiz = useQuizStore();
    const ai = useAiStore();
    const ui = useUiStore();
    const origFetch = globalThis.fetch;

    // 1) 默认值 false，且纳入 global-settings 白名单
    expect(QuizCore.normalizeAiOpts({}).autoAskOnOpen).toBe(false);
    expect(QuizCore.normalizeAiOpts({ autoAskOnOpen: true }).autoAskOnOpen).toBe(true);
    expect(ai.autoAskOnOpen).toBe(false);

    ai.setMode('api');
    ai.setApiPlatform('deepseek');
    ai.setApiKey('deepseek', 'sk-STANDBY-TEST-1234567890');

    // 设置面板中存在 #cfgAiAutoAskOnOpen 开关并可持久化到 global-settings
    ui.openAiSettingsModal();
    await nextTick();
    const autoChk = document.getElementById('cfgAiAutoAskOnOpen');
    expect(autoChk).toBeTruthy();
    expect(autoChk.checked).toBe(false);
    autoChk.checked = true;
    autoChk.dispatchEvent(new Event('change'));
    await nextTick();
    expect(ai.autoAskOnOpen).toBe(true);
    expect(JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY)).opts.ai.autoAskOnOpen).toBe(true);
    autoChk.checked = false;
    autoChk.dispatchEvent(new Event('change'));
    await nextTick();
    expect(ai.autoAskOnOpen).toBe(false);
    expect(JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY)).opts.ai.autoAskOnOpen).toBe(false);
    ui.closeAiSettingsModal();
    await nextTick();

    // 2) autoAskOnOpen=false 打开无历史题目：不发起请求、展示待提问引导态与「完整讲解本题」、输入框自动聚焦
    const sentPayloads = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      sentPayloads.push(JSON.parse(init.body));
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"定向回复正文"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    });
    const openRes = await ai.requestAskAi(quiz.poolList[0]);
    await settle();
    expect(openRes).toMatchObject({ openedAsk: true, reusedChat: false, standby: true });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(document.querySelector('#aiAskModal .ai-standby')).toBeTruthy();
    expect(document.getElementById('aiAskFullBtn').textContent).toContain('完整讲解本题');
    expect(document.activeElement).toBe(document.getElementById('aiAskInput'));

    // 3) 首轮直接输入自定义问题：气泡显示用户原话 + 轻量上下文标签；实际 API 请求体包含完整题目上下文与定向指令
    const customQuestion = '解释一下 MySQL 和 MongoDB 的核心区别';
    const input = document.getElementById('aiAskInput');
    input.value = customQuestion;
    input.dispatchEvent(new Event('input'));
    await nextTick();
    document.getElementById('aiAskSendBtn').click();
    await settle();
    expect(sentPayloads).toHaveLength(1);
    const firstSentContent = sentPayloads[0].messages[0].content;
    expect(firstSentContent).toContain('大数据分析');
    expect(firstSentContent).toContain('以下哪项属于非关系型数据库？');
    expect(firstSentContent).toContain('MongoDB');
    expect(firstSentContent).toContain(customQuestion);
    expect(firstSentContent).toContain('请直接围绕我的具体问题作答，无需展开整题通用模板');
    const userBubble = document.querySelector('#aiAskModal .ai-msg-user');
    expect(userBubble.textContent).toContain(customQuestion);
    expect(userBubble.querySelector('.ai-msg-ctx-tag').textContent).toContain('已附带本题上下文');
    expect(ai.askMessages[0]).toMatchObject({ role: 'user', content: customQuestion, isInitial: false, hasQuestionContext: true });

    // 4) 模拟刷新恢复缓存后对该首轮回复点击「重新生成」：不丢失题目上下文与用户问题
    ai.askSessions = {};
    ai.askQuestion = null;
    ai.askQuestionKey = '';
    ai.askMessages = [];
    resetAiForTest();
    await ai.openAskDialog(quiz.poolList[0]);
    await settle();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#aiAskModal .ai-msg-ctx-tag')).toBeTruthy();

    document.querySelector('#aiAskModal [data-a="ai-regen-msg"]').click();
    await settle();
    expect(sentPayloads).toHaveLength(2);
    const regenContent = sentPayloads[1].messages[0].content;
    expect(regenContent).toContain('以下哪项属于非关系型数据库？');
    expect(regenContent).toContain(customQuestion);
    expect(regenContent).toContain('请直接围绕我的具体问题作答，无需展开整题通用模板');

    // 5) 清空重问（autoAskOnOpen=false 时）回到待提问引导态，点击「完整讲解本题」走完整模板
    document.getElementById('aiAskClearBtn').click();
    await nextTick();
    expect(sentPayloads).toHaveLength(2);
    expect(document.querySelector('#aiAskModal .ai-standby')).toBeTruthy();
    document.getElementById('aiAskFullBtn').click();
    await settle();
    expect(sentPayloads).toHaveLength(3);
    expect(sentPayloads[2].messages[0].content).toContain('1. 讲透原理');
    expect(ai.askMessages[0].isInitial).toBe(true);

    // 6) 定向快捷胶囊在空会话点击同样自动附带题目上下文；无选项题省略【选项】块
    document.getElementById('aiAskClearBtn').click();
    await nextTick();
    document.querySelector('#aiAskModal .ai-quick-pills .ai-ph-pill').click();
    await settle();
    expect(sentPayloads).toHaveLength(4);
    expect(sentPayloads[3].messages[0].content).toContain('以下哪项属于非关系型数据库？');
    expect(sentPayloads[3].messages[0].content).toContain('请直接围绕我的具体问题作答，无需展开整题通用模板');
    expect(ai.askMessages[0].hasQuestionContext).toBe(true);

    const focusedBlank = renderAiFocusedQuestionPrompt({
      subject: '大数据分析',
      type: '填空题',
      stem: '常用库是 ____',
      options: '无',
      answer: 'pandas',
      explain: '无',
      userAnswer: '尚未作答',
      wrongReasonHint: '',
    }, '为什么是 pandas？');
    expect(focusedBlank).not.toContain('【选项】');
    expect(focusedBlank).toContain('为什么是 pandas？');
    expect(focusedBlank).toContain('请直接围绕我的具体问题作答，无需展开整题通用模板');

    // 7) autoAskOnOpen=true 时打开空会话自动发送完整讲解
    ai.closeAskDialog();
    ai.setAutoAskOnOpen(true);
    await nextTick();
    await ai.openAskDialog(quiz.poolList[1]);
    await settle();
    expect(sentPayloads).toHaveLength(5);
    expect(sentPayloads[4].messages[0].content).toContain('MapReduce 只适合流式实时计算。');
    expect(sentPayloads[4].messages[0].content).toContain('1. 讲透原理');

    globalThis.fetch = origFetch;
  });

  it('自定义 OpenAI 兼容平台与内置平台统一两列布局，有模型列表时隐藏手动输入框并保持模型同步与持久化', async () => {
    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1,
      shortcutHelpDismissed: true,
      shortcutHelpAt: 1,
    }));
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: QuizView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const ai = useAiStore();
    const ui = useUiStore();
    const origFetch = globalThis.fetch;

    ai.setMode('api');
    ai.setApiPlatform('custom');
    ai.setApiCustomBaseUrl('https://relay.example.com/v1');
    ai.setApiKey('custom', 'sk-CUSTOM-SYNC-1234567890');

    // 1) 无可选模型时：顶部仍保持两列（API 平台不占整行），API Base URL 在两列行下方，模型名称输入框在其下方显示
    ui.openAiSettingsModal();
    await nextTick();
    const platformField = document.getElementById('cfgAiApiPlatform').closest('.ai-field');
    expect(platformField.classList.contains('ai-field-full')).toBe(false);
    expect(document.getElementById('cfgAiModelPreset')).toBeTruthy();
    expect(document.querySelectorAll('#aiSettingsModal #aiFetchModelsBtn')).toHaveLength(1);
    const baseUrlField = document.getElementById('cfgAiBaseUrl').closest('.ai-field');
    const modelField = document.getElementById('cfgAiModel').closest('.ai-field');
    expect(baseUrlField.classList.contains('ai-field-full')).toBe(true);
    expect(baseUrlField.compareDocumentPosition(modelField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 2) 拉取到模型列表后选中 qwen3.8-omni-flash：手动「模型名称」输入框自动隐藏，且 modelChoice/customModel/resolvedModel 全部同步
    ai.fetchedModelsByPlatform = {
      custom: ['deepseek-v4.1-flash-1214', 'qwen3.8-omni-flash'],
    };
    await nextTick();
    expect(document.getElementById('cfgAiModel')).toBeNull();

    document.getElementById('cfgAiModelPreset').click();
    await nextTick();
    document.querySelector('#aiSettingsModal .sd-panel .sd-option[data-value="qwen3.8-omni-flash"]').click();
    await nextTick();

    expect(ai.currentApiProfile.modelChoice).toBe('qwen3.8-omni-flash');
    expect(ai.currentApiProfile.customModel).toBe('qwen3.8-omni-flash');
    expect(ai.resolvedModel).toBe('qwen3.8-omni-flash');
    expect(document.getElementById('cfgAiModel')).toBeNull();
    expect(document.getElementById('cfgAiModelPreset').textContent).toContain('qwen3.8-omni-flash');

    // 3) 切换平台后再切回 custom，选中的模型仍正确持久化且不回退旧值、不重现多余输入框
    ai.setApiPlatform('deepseek');
    await nextTick();
    ai.setApiPlatform('custom');
    await nextTick();
    expect(ai.resolvedModel).toBe('qwen3.8-omni-flash');
    expect(document.getElementById('cfgAiModel')).toBeNull();
    expect(document.getElementById('cfgAiModelPreset').textContent).toContain('qwen3.8-omni-flash');

    // 4) 校验实际请求体发送的模型 ID 就是 qwen3.8-omni-flash
    const sentModels = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      sentModels.push(JSON.parse(init.body).model);
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    });
    ui.closeAiSettingsModal();
    await ai.openAskDialog(useQuizStore().poolList[0], { autoSend: true });
    await settle();
    expect(sentModels).toEqual(['qwen3.8-omni-flash']);

    // 5) 显式选择「手动输入模型名称...」兜底项时才展开输入框，编辑后同步生效
    ai.closeAskDialog();
    ui.openAiSettingsModal();
    await nextTick();
    document.getElementById('cfgAiModelPreset').click();
    await nextTick();
    document.querySelector(`#aiSettingsModal .sd-panel .sd-option[data-value="${CUSTOM_MODEL_VALUE}"]`).click();
    await nextTick();
    const manualInput = document.getElementById('cfgAiModel');
    expect(manualInput).toBeTruthy();
    manualInput.value = 'my-private-model-v2';
    manualInput.dispatchEvent(new Event('change'));
    await nextTick();
    expect(ai.currentApiProfile.customModel).toBe('my-private-model-v2');
    expect(ai.currentApiProfile.modelChoice).toBe(CUSTOM_MODEL_VALUE);
    expect(ai.resolvedModel).toBe('my-private-model-v2');

    globalThis.fetch = origFetch;
  });
});
