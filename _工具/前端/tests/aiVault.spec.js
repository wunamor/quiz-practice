/**
 * API Key 零知识端到端加密云同步单元测试：
 * - Web Crypto PBKDF2-SHA256 (300000) + AES-256-GCM 加解密往返
 * - 两次同明文同口令加密生成不同随机 salt / iv
 * - 错误口令与损坏密文抛出明确错误提示
 * - 非 HTTPS/无 crypto.subtle 环境返回可读错误
 * - 口令长度 <8 位与两次输入不一致拦截、显示/隐藏切换、关闭与提交后清空状态
 * - 解密按平台合并写入本机 xxtquiz::ai-secrets（覆盖同名、保留其他）且不污染进度导出
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { nextTick } from 'vue';
import QuizView from '../views/QuizView.vue';
import {
  MIN_PASSPHRASE_LENGTH,
  VAULT_ALG,
  VAULT_ITERATIONS,
  VAULT_KDF,
  VAULT_VERSION,
  decryptSecretsVault,
  encryptSecretsVault,
} from '../utils/secretVaultCrypto.js';
import { resolveSecretVaultUrl } from '../apis/secretVault.js';
import { AI_SECRETS_KEY } from '../utils/constants.js';
import { buildRecordText } from '../utils/backup.js';
import { useAiStore, resetAiForTest } from '../stores/ai.js';
import { useCloudStore } from '../stores/cloud.js';
import { useProgressStore } from '../stores/progress.js';
import { useUiStore } from '../stores/ui.js';
import { setupApp, settle } from './helpers/harness.js';
import { makeQuestion } from './helpers/fakeApi.js';

let env = null;
let wrapper = null;

function createVaultFetchMock() {
  const store = {
    exists: false,
    vault: null,
    updatedAt: null,
  };
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (String(url).includes('/api/ai-secrets-vault')) {
      if (method === 'GET') {
        return new Response(JSON.stringify({
          exists: store.exists,
          vault: store.vault,
          updatedAt: store.updatedAt,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (method === 'PUT') {
        store.exists = true;
        store.vault = body.vault;
        store.updatedAt = 1798800000000;
        return new Response(JSON.stringify({
          exists: true,
          vault: store.vault,
          updatedAt: store.updatedAt,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (method === 'DELETE') {
        const deleted = store.exists;
        store.exists = false;
        store.vault = null;
        store.updatedAt = null;
        return new Response(JSON.stringify({ ok: true, deleted }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
  };
  return { store, calls, fetchImpl };
}

beforeEach(() => {
  env = setupApp({
    subject: { key: 'bigdata', name: '大数据分析', questionCount: 2, status: 'active', counts: { single: 2, multi: 0, judge: 0, short: 0 } },
    questions: [makeQuestion(1), makeQuestion(2)],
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

describe('secretVaultCrypto 零知识加解密', () => {
  it('使用 PBKDF2-SHA256 300000 次与 AES-256-GCM 完成加解密往返，且每次随机生成 salt/iv', async () => {
    const secrets = {
      deepseek: 'sk-deepseek-roundtrip-123',
      gemini: 'AIza-gemini-roundtrip-456',
    };
    const pass = 'Strong-Pass-9876';

    const env1 = await encryptSecretsVault(secrets, pass);
    const env2 = await encryptSecretsVault(secrets, pass);

    expect(env1.v).toBe(VAULT_VERSION);
    expect(env1.alg).toBe(VAULT_ALG);
    expect(env1.kdf).toBe(VAULT_KDF);
    expect(env1.iterations).toBe(VAULT_ITERATIONS);
    expect(env1.salt).not.toBe(env2.salt);
    expect(env1.iv).not.toBe(env2.iv);
    expect(env1.ciphertext).not.toBe(env2.ciphertext);
    expect(JSON.stringify(env1)).not.toContain('sk-deepseek-roundtrip-123');
    expect(JSON.stringify(env1)).not.toContain(pass);

    const decrypted = await decryptSecretsVault(env1, pass);
    expect(decrypted).toEqual(secrets);
  });

  it('口令错误或密文被篡改时抛出统一可读错误', async () => {
    const env1 = await encryptSecretsVault({ deepseek: 'sk-test-1' }, 'CorrectPass123');
    await expect(decryptSecretsVault(env1, 'WrongPass123')).rejects.toThrow('同步口令错误或云端密文已损坏');

    const tampered = Object.assign({}, env1, {
      ciphertext: env1.ciphertext.slice(0, -4) + (env1.ciphertext.endsWith('AAAA') ? 'BBBB' : 'AAAA'),
    });
    await expect(decryptSecretsVault(tampered, 'CorrectPass123')).rejects.toThrow('同步口令错误或云端密文已损坏');

    // 解密前拦截越界 PBKDF2 iterations（防弱口令派生或 DoS 计算挂死）
    await expect(decryptSecretsVault(Object.assign({}, env1, { iterations: 1000 }), 'CorrectPass123')).rejects.toThrow('同步口令错误或云端密文已损坏');
    await expect(decryptSecretsVault(Object.assign({}, env1, { iterations: 99999999 }), 'CorrectPass123')).rejects.toThrow('同步口令错误或云端密文已损坏');
    await expect(decryptSecretsVault(Object.assign({}, env1, { iterations: '300000' }), 'CorrectPass123')).rejects.toThrow('同步口令错误或云端密文已损坏');
  });

  it('拦截不足 8 位的同步口令，并在缺少 crypto.subtle 时返回可读错误', async () => {
    await expect(encryptSecretsVault({ deepseek: 'sk-1' }, 'short')).rejects.toThrow(`至少为 ${MIN_PASSPHRASE_LENGTH} 位`);
    await expect(encryptSecretsVault({ deepseek: 'sk-1' }, '        ')).rejects.toThrow(`至少为 ${MIN_PASSPHRASE_LENGTH} 位`);

    const origCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
    try {
      await expect(encryptSecretsVault({ deepseek: 'sk-1' }, 'ValidPass123')).rejects.toThrow('Web Crypto');
    } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: origCrypto });
    }
  });

  it('resolveSecretVaultUrl 兼容本地同源与线上独立 API 域名', () => {
    expect(resolveSecretVaultUrl('/api/cloud')).toBe('/api/ai-secrets-vault');
    expect(resolveSecretVaultUrl('https://api.774822.xyz/api/cloud')).toBe('https://api.774822.xyz/api/ai-secrets-vault');
  });
});

describe('AiSettingsDialog 与 AiVaultDialog 加密同步交互', () => {
  it('未登录提示「登录云账号后可用」；登录后支持校验、显隐切换、清空口令、合并写入且不污染导出备份', async () => {
    const mock = createVaultFetchMock();
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: QuizView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(QuizView, { global: { plugins: [router] }, attachTo: document.body });
    await settle();

    const ai = useAiStore();
    const cloud = useCloudStore();
    const ui = useUiStore();
    const progress = useProgressStore();
    if (ui.modal) ui.closeModal();

    ai.setMode('api');
    ai.setApiPlatform('deepseek');
    ai.setApiKey('deepseek', 'sk-ds-old-0001');
    ai.setApiKey('gemini', 'AIza-local-only-9999');
    ui.openAiSettingsModal();
    await nextTick();

    // 1) 隐私提示包含加密云同步说明
    expect(document.getElementById('aiPrivacyNotice').textContent).toContain('若主动使用加密云同步');
    expect(document.getElementById('aiPrivacyNotice').textContent).toContain('口令绝不离开本机');

    // 2) 未登录时仅显示提示
    expect(document.getElementById('aiVaultLoginHint').textContent).toContain('登录云账号后可用');
    expect(document.getElementById('aiVaultUploadBtn')).toBeNull();

    // 3) 模拟登录并注入 vault fetch
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/api/ai-secrets-vault')) return mock.fetchImpl(url, init);
      return origFetch(url, init);
    };
    try {
      cloud.me = { id: 1, username: 'tester', role: 'user', used_bytes: 0, quota_bytes: 5 * 1048576 };
      await settle();

      expect(document.getElementById('aiVaultStatus').textContent).toContain('暂无加密备份');
      expect(document.getElementById('aiVaultDownloadBtn').disabled).toBe(true);
      expect(document.getElementById('aiVaultDeleteBtn').disabled).toBe(true);

      // 4) 打开上传弹窗：双输入框、autocomplete=new-password、显隐切换、长度与一致性实时校验
      document.getElementById('aiVaultUploadBtn').click();
      await nextTick();

      const passInput = document.getElementById('aiVaultPassInput');
      const confirmInput = document.getElementById('aiVaultConfirmInput');
      const submitBtn = document.getElementById('aiVaultSubmitBtn');
      expect(passInput.getAttribute('autocomplete')).toBe('new-password');
      expect(confirmInput.getAttribute('autocomplete')).toBe('new-password');
      expect(passInput.type).toBe('password');
      expect(confirmInput.type).toBe('password');
      expect(submitBtn.disabled).toBe(true);

      // 显示 / 隐藏切换
      document.getElementById('aiVaultPassToggle').click();
      document.getElementById('aiVaultConfirmToggle').click();
      await nextTick();
      expect(passInput.type).toBe('text');
      expect(confirmInput.type).toBe('text');

      // 不足 8 位拦截
      passInput.value = '12345';
      passInput.dispatchEvent(new Event('input'));
      await nextTick();
      expect(document.getElementById('aiVaultPassError').textContent).toContain('至少为 8 位');
      expect(submitBtn.disabled).toBe(true);

      // 两次输入不一致拦截
      passInput.value = 'VaultPass123';
      passInput.dispatchEvent(new Event('input'));
      confirmInput.value = 'VaultPass999';
      confirmInput.dispatchEvent(new Event('input'));
      await nextTick();
      expect(document.getElementById('aiVaultConfirmError').textContent).toContain('不一致');
      expect(submitBtn.disabled).toBe(true);

      // 关闭弹窗后状态清空且复位隐藏模式
      document.getElementById('aiVaultCancelBtn').click();
      await nextTick();
      document.getElementById('aiVaultUploadBtn').click();
      await nextTick();
      expect(document.getElementById('aiVaultPassInput').value).toBe('');
      expect(document.getElementById('aiVaultConfirmInput').value).toBe('');
      expect(document.getElementById('aiVaultPassInput').type).toBe('password');
      expect(document.getElementById('aiVaultConfirmInput').type).toBe('password');

      // 合法口令提交加密上传（请求体不含明文 Key 与口令）
      document.getElementById('aiVaultPassInput').value = 'VaultPass123';
      document.getElementById('aiVaultPassInput').dispatchEvent(new Event('input'));
      document.getElementById('aiVaultConfirmInput').value = 'VaultPass123';
      document.getElementById('aiVaultConfirmInput').dispatchEvent(new Event('input'));
      await nextTick();
      expect(document.getElementById('aiVaultSubmitBtn').disabled).toBe(false);

      document.getElementById('aiVaultSubmitBtn').click();
      await vi.waitFor(() => {
        expect(mock.calls.find(c => c.method === 'PUT')).toBeTruthy();
        expect(document.getElementById('aiVaultStatus').textContent).toContain('已有加密备份');
      }, { timeout: 5000 });

      const putCall = mock.calls.find(c => c.method === 'PUT');
      expect(putCall).toBeTruthy();
      expect(JSON.stringify(putCall.body)).not.toContain('sk-ds-old-0001');
      expect(JSON.stringify(putCall.body)).not.toContain('VaultPass123');
      expect(document.getElementById('aiVaultStatus').textContent).toContain('已有加密备份');
      expect(document.getElementById('aiVaultDownloadBtn').disabled).toBe(false);

      // 5) 模拟另一台设备场景：本机改写 deepseek、保留 openai 独有 Key，然后从云端解密合并
      ai.setApiKey('deepseek', 'sk-ds-temp-local');
      ai.setApiKey('openai', 'sk-openai-only-local');
      ai.clearApiKey('gemini');

      document.getElementById('aiVaultDownloadBtn').click();
      await nextTick();
      const dlInput = document.getElementById('aiVaultPassInput');
      dlInput.value = 'VaultPass123';
      dlInput.dispatchEvent(new Event('input'));
      await nextTick();
      document.getElementById('aiVaultSubmitBtn').click();
      await vi.waitFor(() => {
        const cur = JSON.parse(localStorage.getItem(AI_SECRETS_KEY) || '{}');
        expect(cur.deepseek).toBe('sk-ds-old-0001');
      }, { timeout: 5000 });

      const stored = JSON.parse(localStorage.getItem(AI_SECRETS_KEY) || '{}');
      expect(stored.deepseek).toBe('sk-ds-old-0001'); // 同名平台被云端覆盖
      expect(stored.gemini).toBe('AIza-local-only-9999'); // 云端独有平台拉回
      expect(stored.openai).toBe('sk-openai-only-local'); // 本机独有平台保留
      expect(document.getElementById('aiApiKeyMasked').textContent).toContain('0001');

      // 6) 学习记录导出 JSON 不包含明文 Key 或密文信封
      const exported = buildRecordText({
        active: { key: 'bigdata', subject: { name: '大数据分析' } },
        state: progress.st,
        account: { username: 'tester', role: 'user' },
      });
      expect(exported).not.toContain('sk-ds-old-0001');
      expect(exported).not.toContain('AIza-local-only-9999');
      expect(exported).not.toContain(mock.store.vault.ciphertext);
      expect(exported).not.toContain('VaultPass123');

      // 7) 清空云端密文（二次确认），不影响本机 Key
      document.getElementById('aiVaultDeleteBtn').click();
      await nextTick();
      expect(document.getElementById('aiVaultDeleteConfirmBox')).toBeTruthy();
      document.getElementById('aiVaultDeleteConfirm').click();
      await vi.waitFor(() => {
        expect(document.getElementById('aiVaultStatus').textContent).toContain('暂无加密备份');
      }, { timeout: 5000 });
      expect(JSON.parse(localStorage.getItem(AI_SECRETS_KEY) || '{}').deepseek).toBe('sk-ds-old-0001');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
