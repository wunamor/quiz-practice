<template>
  <div
    id="aiSettingsModal"
    class="modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="aiSettingsTitle"
    :hidden="ui.modal !== 'ai-settings'"
    @click.self="closeDialog"
  >
    <div class="modal practice-settings-modal ai-settings-modal">
      <div class="modal-head">
        <h2 id="aiSettingsTitle">AI 问答</h2>
        <button
          type="button"
          id="aiSettingsClose"
          title="关闭"
          aria-label="关闭 AI 问答设置"
          @click="closeDialog"
        >×</button>
      </div>

      <div class="filter-practice practice-modal-body ai-modal-body">
        <section class="practice-section">
          <div class="practice-section-title">使用方式</div>
          <div class="ai-mode-switch" role="radiogroup" aria-label="AI 问答模式">
            <label class="chk ai-mode-opt" :class="{ active: ai.mode === 'browser' }">
              <input
                type="radio"
                id="cfgAiModeBrowser"
                name="aiMode"
                value="browser"
                :checked="ai.mode === 'browser'"
                @change="ai.setMode('browser')"
              >
              <span>浏览器跳转（免 Key）</span>
            </label>
            <label class="chk ai-mode-opt" :class="{ active: ai.mode === 'api' }">
              <input
                type="radio"
                id="cfgAiModeApi"
                name="aiMode"
                value="api"
                :checked="ai.mode === 'api'"
                @change="ai.setMode('api')"
              >
              <span>API Key 直连（站内流式问答）</span>
            </label>
          </div>
          <div class="filter-practice-note">
            浏览器跳转与 API 直连分别独立记忆平台与配置，切换模式互不覆盖。
          </div>
        </section>

        <!-- 浏览器跳转平台配置 -->
        <section v-if="ai.mode === 'browser'" class="practice-section">
          <div class="practice-section-title">网页平台</div>
          <div class="ai-form-grid">
            <label class="ai-field ai-field-full" for="cfgAiPlatform">
              <span>AI 网页平台</span>
              <select id="cfgAiPlatform" :value="ai.browserPlatformId" @change="onBrowserPlatformChange">
                <optgroup v-for="grp in groupedWebPresets" :key="grp.region" :label="grp.label">
                  <option v-for="p in grp.items" :key="p.id" :value="p.id">{{ p.name }}</option>
                </optgroup>
              </select>
            </label>
          </div>
          <div v-if="ai.currentWebPreset.supportsQueryPrefill" class="filter-practice-note">
            当前平台新开会话支持 URL <code>?q=</code> 自动预填（原始长度 &lt; 1800 字符且编码后 &lt; 8000 字符时自动填入，同时复制到剪贴板兜底）。
          </div>
        </section>

        <!-- 浏览器跳转偏好 -->
        <section v-if="ai.mode === 'browser'" class="practice-section">
          <div class="practice-section-title">浏览器跳转偏好</div>
          <div class="ai-browser-opts">
            <div class="practice-item-head">
              <label class="chk">
                <input
                  type="checkbox"
                  id="cfgAiAlwaysNewSession"
                  :checked="ai.alwaysNewSession"
                  @change="ai.setAlwaysNewSession($event.target.checked)"
                >
                <span>每次都新开会话</span>
              </label>
              <HelpTip
                label="每次都新开会话说明"
                content="关闭时优先复用下方保存的旧会话链接或已有 AI 会话标签页；旧会话可能因 7 天限额、对话被删除或登录过期而失效，失效时可清空链接或开启本开关重开。"
              />
            </div>

            <div class="ai-field ai-field-full">
              <div class="practice-item-head">
                <label class="ai-field-label" for="cfgAiSavedSessionUrl">复用会话链接（可选）</label>
                <HelpTip
                  label="复用会话链接说明"
                  content="因浏览器跨域限制无法自动抓取对话链接，可手动粘入一次以跨刷新/跨设备复用；若遇 7 天限额或对话被删点清空即可重开。"
                  :width="270"
                />
              </div>
              <div class="ai-session-url-row">
                <input
                  id="cfgAiSavedSessionUrl"
                  type="url"
                  autocomplete="off"
                  :placeholder="sessionUrlPlaceholder"
                  :value="sessionUrlDraft"
                  @input="sessionUrlDraft = $event.target.value"
                  @blur="commitSessionUrl"
                  @keydown.enter.prevent="commitSessionUrl"
                >
                <button
                  type="button"
                  id="aiClearSessionUrlBtn"
                  :disabled="!ai.hasSavedSessionUrl && !sessionUrlDraft.trim()"
                  @click="clearSessionUrl"
                >清空/新开</button>
              </div>
            </div>

            <div class="practice-item-head">
              <label class="chk">
                <input
                  type="checkbox"
                  id="cfgAiCompactOnReuse"
                  :checked="ai.compactOnReuse"
                  @change="ai.setCompactOnReuse($event.target.checked)"
                >
                <span>复用会话时使用精简提示词</span>
              </label>
              <HelpTip
                label="复用会话精简提示词说明"
                content="开启后，复用已有会话窗口或保存的旧会话链接时，自动使用「复用旧会话」精简模板；首次新开会话仍发送「首次/新开会话」完整模板。"
                :width="270"
              />
            </div>

            <div class="practice-item-head">
              <label class="chk">
                <input
                  type="checkbox"
                  id="cfgAiSkipNotice"
                  :checked="ai.skipBrowserNotice"
                  @change="ai.setSkipBrowserNotice($event.target.checked)"
                >
                <span>跳转前不再显示注意事项弹窗</span>
              </label>
            </div>
          </div>
        </section>

        <!-- API 直连平台配置（按平台独立隔离，按需显示 Base URL 与自定义模型输入框） -->
        <section v-else class="practice-section">
          <div class="practice-section-title">API 平台与模型</div>
          <div class="ai-form-grid">
            <label class="ai-field" for="cfgAiApiPlatform">
              <span>API 平台</span>
              <select id="cfgAiApiPlatform" :value="ai.apiPlatformId" @change="onApiPlatformChange">
                <optgroup v-for="grp in groupedApiPresets" :key="grp.region" :label="grp.label">
                  <option v-for="p in grp.items" :key="p.id" :value="p.id">{{ p.name }}</option>
                </optgroup>
              </select>
            </label>

            <div class="ai-field">
              <label class="ai-field-label" for="cfgAiModelPreset">常用模型</label>
              <div class="ai-model-select-row">
                <SelectDropdown
                  control-id="cfgAiModelPreset"
                  aria-label="常用模型"
                  :model-value="ai.currentApiProfile.modelChoice"
                  :options="modelPresetOptions"
                  placeholder="请选择模型…"
                  panel-min-width="280px"
                  panel-max-width="460px"
                  search-placeholder="搜索模型 ID…"
                  @update:model-value="onModelChoiceChange"
                />
                <button
                  type="button"
                  id="aiFetchModelsBtn"
                  class="ai-fetch-models-btn"
                  :disabled="fetchingModels"
                  title="调用 GET /models 拉取当前账号可用模型并合并到下拉列表"
                  @click="onFetchModels"
                >{{ fetchingModels ? '拉取中…' : '拉取' }}</button>
              </div>
            </div>

            <label v-if="isCustomApiPlatform" class="ai-field ai-field-full" for="cfgAiBaseUrl">
              <span>API Base URL（必填）</span>
              <input
                id="cfgAiBaseUrl"
                type="url"
                autocomplete="off"
                placeholder="https://api.example.com/v1"
                :value="ai.currentApiProfile.customBaseUrl"
                @change="ai.setApiCustomBaseUrl($event.target.value)"
              >
            </label>

            <label v-if="showCustomModelInput" class="ai-field ai-field-full" for="cfgAiModel">
              <span>模型名称</span>
              <input
                id="cfgAiModel"
                type="text"
                autocomplete="off"
                :placeholder="ai.currentApiPreset.defaultModel || '请输入模型 ID，例如 deepseek-flash'"
                :value="ai.currentApiProfile.customModel"
                @change="ai.setApiCustomModel($event.target.value)"
              >
            </label>
          </div>

          <div class="practice-item-head ai-api-auto-ask-row">
            <label class="chk">
              <input
                type="checkbox"
                id="cfgAiAutoAskOnOpen"
                :checked="ai.autoAskOnOpen"
                @change="ai.setAutoAskOnOpen($event.target.checked)"
              >
              <span>打开「问 AI」时自动发送完整讲解</span>
            </label>
            <HelpTip
              label="自动发送完整讲解说明"
              content="关闭（默认）时，打开无历史对话的题目会先停在「待提问」状态并聚焦输入框，方便先问局部选项或疑惑，也可一键点击「完整讲解本题」，更省 Token。"
              :width="270"
            />
          </div>

          <div class="ai-key-section">
            <div class="ai-key-head">
              <span class="ai-key-title">API Key（{{ ai.currentApiPreset.name }}）</span>
            </div>

            <div class="ai-key-box">
              <template v-if="!editingKey">
                <div class="ai-key-mask-row">
                  <code id="aiApiKeyMasked" class="ai-key-mask">{{ ai.hasApiKey ? ai.maskedCurrentApiKey : '尚未配置' }}</code>
                  <div class="ai-key-actions">
                    <button type="button" id="aiKeyEditBtn" @click="startEditKey">{{ ai.hasApiKey ? '编辑' : '编写' }}</button>
                    <button
                      type="button"
                      id="aiTestConnBtn"
                      :disabled="testingConn"
                      @click="onTestConnection"
                    >{{ testingConn ? '测试中…' : '测试连接' }}</button>
                    <button v-if="ai.hasApiKey" type="button" id="aiKeyClearBtn" @click="clearKey">清除</button>
                  </div>
                </div>
              </template>
              <template v-else>
                <div class="ai-key-edit-row">
                  <input
                    ref="keyInputRef"
                    id="cfgAiApiKey"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="粘贴本平台的 API Key（编辑时明文显示，保存后脱敏）"
                    :value="keyDraft"
                    @input="keyDraft = $event.target.value"
                    @keydown.enter.prevent="saveKey"
                    @keydown.esc.stop.prevent="cancelEditKey"
                  >
                  <button type="button" id="aiKeySaveBtn" class="primary" @click="saveKey">保存</button>
                  <button type="button" id="aiKeyCancelBtn" @click="cancelEditKey">取消</button>
                </div>
              </template>

              <div
                v-if="connResult"
                id="aiTestConnResult"
                class="ai-conn-result"
                :class="connResult.ok ? 'ok' : 'warn'"
                role="status"
              >{{ connResult.message }}</div>

              <div v-if="ai.isCurrentApiProxied" id="aiPrivacyNotice" class="ai-key-warning" role="alert">
                <strong>隐私与安全提示（经本站反代）：</strong>API Key <strong>默认仅存本机</strong>（独立键 <code>xxtquiz::ai-secrets</code>，按平台隔离）；若主动使用加密云同步，仅上传浏览器端经您个人口令加密后的密文，口令绝不离开本机。该平台官方接口不支持浏览器跨域（CORS），请求将通过本站轻量反代转发至官方接口；服务端<strong>不记录日志、不存储 API Key 及对话内容</strong>。如介意密钥经本站中转，可改用支持浏览器直连的平台或点击「改用浏览器打开」。
              </div>
              <div v-else id="aiPrivacyNotice" class="ai-key-warning" role="alert">
                <strong>隐私与安全提示（浏览器直连）：</strong>API Key <strong>默认仅存本机</strong>（独立键 <code>xxtquiz::ai-secrets</code>，按平台隔离）；若主动使用加密云同步，仅上传浏览器端经您个人口令加密后的密文，口令绝不离开本机。请求由浏览器<strong>直连官方接口，不经过本站服务器</strong>，也不会进入学习记录备份导出。请勿在公共电脑填写，并建议在平台后台为该 Key 配置消费额度上限。
              </div>
            </div>

            <!-- 零知识端到端加密云同步区块（仅手动触发） -->
            <div id="aiVaultSection" class="ai-vault-box">
              <div class="ai-vault-head">
                <span class="ai-vault-title">API Key 加密云同步</span>
                <span class="ai-vault-badge">零知识端到端</span>
              </div>

              <div v-if="!cloud.isLoggedIn" id="aiVaultLoginHint" class="filter-practice-note ai-vault-note">
                登录云账号后可用
              </div>
              <template v-else>
                <div id="aiVaultStatus" class="ai-vault-status">{{ vaultStatusText }}</div>
                <div class="ai-vault-actions">
                  <button
                    type="button"
                    id="aiVaultUploadBtn"
                    :disabled="ai.vaultBusy || ai.vaultLoading"
                    @click="openVaultDialog('upload')"
                  >加密上传到云端</button>
                  <button
                    type="button"
                    id="aiVaultDownloadBtn"
                    :disabled="!ai.vaultExists || ai.vaultBusy || ai.vaultLoading"
                    @click="openVaultDialog('download')"
                  >从云端解密拉取</button>
                  <button
                    type="button"
                    id="aiVaultDeleteBtn"
                    :disabled="!ai.vaultExists || ai.vaultBusy || ai.vaultLoading"
                    @click="requestDeleteVault"
                  >清空云端密文</button>
                </div>

                <div
                  v-if="deleteVaultConfirmOpen"
                  id="aiVaultDeleteConfirmBox"
                  class="ai-reset-confirm"
                  role="alertdialog"
                  aria-label="确认清空云端密文"
                >
                  <span class="ai-reset-confirm-text">
                    确定清空云端加密备份吗？本机已保存的 API Key 不会被删除。
                  </span>
                  <div class="ai-reset-confirm-actions">
                    <button type="button" id="aiVaultDeleteCancel" :disabled="ai.vaultBusy" @click="deleteVaultConfirmOpen = false">取消</button>
                    <button type="button" id="aiVaultDeleteConfirm" class="primary" :disabled="ai.vaultBusy" @click="confirmDeleteVault">确认清空</button>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </section>

        <!-- 双提示词模板编辑器 -->
        <section class="practice-section">
          <div class="practice-section-title-row ai-prompt-head">
            <span class="practice-section-title">提示词模板</span>
            <HelpTip
              label="提示词占位符说明"
              :content="placeholderHelpText"
              :width="340"
            />
            <button
              type="button"
              id="aiPromptReset"
              class="link-btn ai-prompt-reset"
              @click="resetPrompt"
            >恢复默认</button>
          </div>

          <div v-if="resetConfirmOpen" id="aiPromptResetConfirmBox" class="ai-reset-confirm" role="alertdialog" aria-label="确认恢复默认提示词模板">
            <span class="ai-reset-confirm-text">
              确定恢复默认「{{ activePromptTabLabel }}」提示词模板吗？当前自定义内容将被覆盖。
            </span>
            <div class="ai-reset-confirm-actions">
              <button type="button" id="aiPromptResetCancel" @click="cancelResetPrompt">取消</button>
              <button type="button" id="aiPromptResetConfirm" class="primary" @click="confirmResetPrompt">确认恢复</button>
            </div>
          </div>

          <div class="ai-prompt-tabs" role="tablist" aria-label="提示词模板类型">
            <button
              type="button"
              id="aiPromptTabFirst"
              role="tab"
              class="ai-prompt-tab"
              :class="{ active: activePromptTab === 'first' }"
              :aria-selected="activePromptTab === 'first' ? 'true' : 'false'"
              @click="switchPromptTab('first')"
            >首次/新开会话</button>
            <button
              type="button"
              id="aiPromptTabFollowUp"
              role="tab"
              class="ai-prompt-tab"
              :class="{ active: activePromptTab === 'followUp' }"
              :aria-selected="activePromptTab === 'followUp' ? 'true' : 'false'"
              @click="switchPromptTab('followUp')"
            >复用旧会话</button>
          </div>

          <div class="ai-placeholder-pills" aria-label="常用占位符快捷插入">
            <button
              v-for="ph in placeholders"
              :key="ph.key"
              type="button"
              class="ai-ph-pill"
              :title="ph.desc + '（点击插入到光标位置）'"
              :data-ph="ph.token"
              @click="insertPlaceholder(ph.token)"
            >+ {{ ph.label }}</button>
          </div>

          <textarea
            ref="promptRef"
            id="aiPromptTemplate"
            class="ai-prompt-textarea"
            rows="8"
            :aria-label="activePromptTab === 'followUp' ? '复用旧会话提示词模板' : '首次/新开会话提示词模板'"
            :value="promptDraft"
            @input="onPromptInput"
            @blur="commitPrompt"
          ></textarea>
        </section>
      </div>

      <div class="modal-bar">
        <button type="button" id="aiSettingsDone" class="primary" @click="closeDialog">完成</button>
      </div>
    </div>

    <AiVaultDialog
      :open="vaultDialogOpen"
      :mode="vaultDialogMode"
      :busy="ai.vaultBusy"
      :error-message="vaultDialogError"
      @close="closeVaultDialog"
      @submit="onVaultDialogSubmit"
    />
  </div>
</template>

<script setup>
/**
 * AI 问答设置弹窗：
 * 彻底区分网页跳转平台与 API 直连平台，按平台独立隔离配置与密钥；
 * 内置 API 平台隐藏 Base URL，仅选择「自定义模型...」或自定义平台时显示模型名输入框；
 * 提供脱敏 API Key 编辑与「测试连接」自检按钮，以及双提示词模板 Tab 编辑。
 */
import { computed, nextTick, ref, watch } from 'vue';
import HelpTip from './HelpTip.vue';
import AiVaultDialog from './AiVaultDialog.vue';
import SelectDropdown from './SelectDropdown.vue';
import {
  API_AI_PRESETS,
  API_PRESET_GROUPS,
  CUSTOM_MODEL_VALUE,
  WEB_AI_PRESETS,
  WEB_PRESET_GROUPS,
} from '../domain/aiPresets.js';
import {
  AI_PROMPT_PLACEHOLDERS,
  DEFAULT_AI_COMPACT_PROMPT_TEMPLATE,
  DEFAULT_AI_PROMPT_TEMPLATE,
} from '../utils/aiPrompt.js';
import { useAiStore } from '../stores/ai.js';
import { useCloudStore } from '../stores/cloud.js';
import { useUiStore } from '../stores/ui.js';

const ai = useAiStore();
const cloud = useCloudStore();
const ui = useUiStore();

const placeholders = AI_PROMPT_PLACEHOLDERS;
const placeholderHelpText = placeholders.map(p => `• ${p.token}：${p.desc}`).join('\n');

const groupedWebPresets = computed(() => (
  WEB_PRESET_GROUPS.map(g => ({
    region: g.region,
    label: g.label,
    items: WEB_AI_PRESETS.filter(p => p.region === g.region),
  }))
));

const groupedApiPresets = computed(() => (
  API_PRESET_GROUPS.map(g => ({
    region: g.region,
    label: g.label,
    items: API_AI_PRESETS.filter(p => p.region === g.region),
  }))
));

const isCustomApiPlatform = computed(() => ai.apiPlatformId === 'custom');
const hasModelOptions = computed(() => ai.availableModelsForCurrentApi.length > 0);
const modelPresetOptions = computed(() => [
  { value: '', label: `默认（${ai.currentApiPreset.defaultModel || '请先选择'}）` },
  ...ai.availableModelsForCurrentApi.map(m => ({ value: m, label: m })),
  { value: CUSTOM_MODEL_VALUE, label: '手动输入模型名称...' },
]);
const showCustomModelInput = computed(() => (
  !hasModelOptions.value || ai.currentApiProfile.modelChoice === CUSTOM_MODEL_VALUE
));

const editingKey = ref(false);
const keyDraft = ref('');
const keyInputRef = ref(null);
const testingConn = ref(false);
const fetchingModels = ref(false);
const connResult = ref(null);

const vaultDialogOpen = ref(false);
const vaultDialogMode = ref('upload');
const vaultDialogError = ref('');
const deleteVaultConfirmOpen = ref(false);

const vaultStatusText = computed(() => {
  if (ai.vaultLoading) return '正在检查云端密文状态…';
  if (ai.vaultError && !ai.vaultLoaded) return ai.vaultError;
  if (!ai.vaultExists) return '云端状态：暂无加密备份';
  const ts = ai.vaultUpdatedAt ? new Date(ai.vaultUpdatedAt).toLocaleString() : '';
  return ts ? `云端状态：已有加密备份（更新于 ${ts}）` : '云端状态：已有加密备份';
});

const sessionUrlDraft = ref(ai.currentSavedSessionUrl);
const sessionUrlPlaceholder = computed(() => (
  `粘贴 ${ai.currentWebPreset.name} 旧对话链接以跨设备复用（留空则按平台默认）`
));

const promptRef = ref(null);
const activePromptTab = ref('first');
const promptDraft = ref(ai.effectivePromptTemplate);
const resetConfirmOpen = ref(false);

const activePromptTabLabel = computed(() => (
  activePromptTab.value === 'followUp' ? '复用旧会话' : '首次/新开会话'
));

function currentDefaultTemplate() {
  return activePromptTab.value === 'followUp'
    ? DEFAULT_AI_COMPACT_PROMPT_TEMPLATE
    : DEFAULT_AI_PROMPT_TEMPLATE;
}

function currentEffectiveTemplate() {
  return activePromptTab.value === 'followUp'
    ? ai.effectiveFollowUpPromptTemplate
    : ai.effectivePromptTemplate;
}

watch(() => ui.modal, modal => {
  resetConfirmOpen.value = false;
  deleteVaultConfirmOpen.value = false;
  connResult.value = null;
  if (modal === 'ai-settings') {
    ai.ensureSecretsLoaded();
    editingKey.value = false;
    keyDraft.value = '';
    sessionUrlDraft.value = ai.currentSavedSessionUrl;
    promptDraft.value = currentEffectiveTemplate();
    if (ai.mode === 'api' && cloud.isLoggedIn) ai.refreshSecretVaultStatus();
  } else {
    editingKey.value = false;
    keyDraft.value = '';
    vaultDialogOpen.value = false;
    vaultDialogError.value = '';
  }
});

watch(() => ai.mode, mode => {
  if (ui.modal === 'ai-settings' && mode === 'api' && cloud.isLoggedIn && !ai.vaultLoaded && !ai.vaultLoading) {
    ai.refreshSecretVaultStatus();
  }
});

watch(() => cloud.isLoggedIn, loggedIn => {
  if (!loggedIn) {
    vaultDialogOpen.value = false;
    vaultDialogError.value = '';
    deleteVaultConfirmOpen.value = false;
    ai.resetVaultStatus();
  } else if (ui.modal === 'ai-settings' && ai.mode === 'api') {
    ai.refreshSecretVaultStatus();
  }
});

watch(() => ai.browserPlatformId, () => {
  sessionUrlDraft.value = ai.currentSavedSessionUrl;
});

watch(() => ai.apiPlatformId, () => {
  editingKey.value = false;
  keyDraft.value = '';
  connResult.value = null;
});

watch(() => ai.currentSavedSessionUrl, val => {
  if (ui.modal === 'ai-settings') sessionUrlDraft.value = val;
});

watch(() => ai.promptTemplate, () => {
  if (ui.modal === 'ai-settings' && activePromptTab.value === 'first') {
    promptDraft.value = ai.effectivePromptTemplate;
  }
});

watch(() => ai.followUpPromptTemplate, () => {
  if (ui.modal === 'ai-settings' && activePromptTab.value === 'followUp') {
    promptDraft.value = ai.effectiveFollowUpPromptTemplate;
  }
});

function onBrowserPlatformChange(e) {
  ai.setBrowserPlatform(e.target.value);
}

function onApiPlatformChange(e) {
  ai.setApiPlatform(e.target.value);
}

function onModelChoiceChange(val) {
  ai.setApiModelChoice(val);
  connResult.value = null;
  if (val === CUSTOM_MODEL_VALUE) {
    nextTick(() => {
      const el = typeof document !== 'undefined' ? document.getElementById('cfgAiModel') : null;
      if (el && typeof el.focus === 'function') el.focus();
    });
  }
}

function startEditKey() {
  keyDraft.value = ai.currentApiKey;
  editingKey.value = true;
  connResult.value = null;
  nextTick(() => {
    if (keyInputRef.value && typeof keyInputRef.value.focus === 'function') {
      keyInputRef.value.focus();
    }
  });
}

function cancelEditKey() {
  editingKey.value = false;
  keyDraft.value = '';
}

function saveKey() {
  const ok = ai.setApiKey(ai.apiPlatformId, keyDraft.value);
  editingKey.value = false;
  keyDraft.value = '';
  connResult.value = null;
  if (ok) ui.showToast('API Key 已仅保存到本机浏览器', 'ok');
  else ui.showToast('保存 API Key 失败，请检查浏览器存储权限', 'warn');
}

function clearKey() {
  ai.clearApiKey(ai.apiPlatformId);
  editingKey.value = false;
  keyDraft.value = '';
  connResult.value = null;
  ui.showToast('已清除当前平台的本机 API Key', 'ok');
}

function openVaultDialog(mode) {
  deleteVaultConfirmOpen.value = false;
  vaultDialogError.value = '';
  if (mode === 'upload') {
    ai.ensureSecretsLoaded();
    if (!ai.hasAnyApiKey) {
      ui.showToast('本机尚未配置任何平台的 API Key，请先添加至少一个 Key', 'warn');
      return;
    }
  }
  vaultDialogMode.value = mode === 'download' ? 'download' : 'upload';
  vaultDialogOpen.value = true;
}

function closeVaultDialog() {
  vaultDialogOpen.value = false;
  vaultDialogError.value = '';
}

async function onVaultDialogSubmit(passphrase) {
  vaultDialogError.value = '';
  if (vaultDialogMode.value === 'upload') {
    const res = await ai.uploadSecretsToVault(passphrase);
    if (!res.ok) {
      if (res.status === 401) cloud.sessionExpired();
      vaultDialogError.value = res.message;
      return;
    }
    closeVaultDialog();
    ui.showToast(`已加密上传 ${res.platformNames.length} 个平台的 API Key（${res.platformNames.join('、')}）`, 'ok');
    return;
  }
  const res = await ai.downloadSecretsFromVault(passphrase);
  if (!res.ok) {
    if (res.status === 401) cloud.sessionExpired();
    vaultDialogError.value = res.message;
    return;
  }
  closeVaultDialog();
  const label = res.platformNames.length ? res.platformNames.join('、') : '无新增平台';
  ui.showToast(`解密成功，已合并到本地：${label}`, 'ok');
}

function requestDeleteVault() {
  if (!ai.vaultExists || ai.vaultBusy) return;
  deleteVaultConfirmOpen.value = true;
}

async function confirmDeleteVault() {
  deleteVaultConfirmOpen.value = false;
  const res = await ai.clearSecretVault();
  if (!res.ok) {
    if (res.status === 401) cloud.sessionExpired();
    ui.showToast(res.message, 'warn');
    return;
  }
  ui.showToast('已清空云端密文备份，本机 API Key 未受影响', 'ok');
}

async function onFetchModels() {
  if (fetchingModels.value) return;
  fetchingModels.value = true;
  try {
    const res = await ai.fetchModelsForCurrentApi();
    ui.showToast(res.message, res.ok ? 'ok' : 'warn');
  } finally {
    fetchingModels.value = false;
  }
}

async function onTestConnection() {
  if (testingConn.value) return;
  testingConn.value = true;
  connResult.value = null;
  try {
    const res = await ai.testCurrentApiConnection();
    connResult.value = res;
    ui.showToast(res.message, res.ok ? 'ok' : 'warn');
  } finally {
    testingConn.value = false;
  }
}

function onPromptInput(e) {
  promptDraft.value = e.target.value;
}

function commitPrompt() {
  const val = String(promptDraft.value || '');
  const defTpl = currentDefaultTemplate();
  const isDefault = !val.trim() || val.trim() === defTpl.trim();
  if (activePromptTab.value === 'followUp') {
    ai.setFollowUpPromptTemplate(isDefault ? '' : val);
  } else {
    ai.setPromptTemplate(isDefault ? '' : val);
  }
  if (isDefault) promptDraft.value = defTpl;
}

function switchPromptTab(tab) {
  const next = tab === 'followUp' ? 'followUp' : 'first';
  if (next === activePromptTab.value) return;
  resetConfirmOpen.value = false;
  commitPrompt();
  activePromptTab.value = next;
  promptDraft.value = currentEffectiveTemplate();
}

function resetPrompt() {
  const curVal = String(promptDraft.value || '').trim();
  const defVal = currentDefaultTemplate().trim();
  if (!curVal || curVal === defVal) {
    resetConfirmOpen.value = false;
    ui.showToast('当前已是默认模板', 'ok');
    return;
  }
  resetConfirmOpen.value = true;
}

function cancelResetPrompt() {
  resetConfirmOpen.value = false;
}

function confirmResetPrompt() {
  resetConfirmOpen.value = false;
  if (activePromptTab.value === 'followUp') {
    ai.resetFollowUpPromptTemplate();
    promptDraft.value = DEFAULT_AI_COMPACT_PROMPT_TEMPLATE;
    ui.showToast('已恢复默认「复用旧会话」提示词模板', 'ok');
  } else {
    ai.resetPromptTemplate();
    promptDraft.value = DEFAULT_AI_PROMPT_TEMPLATE;
    ui.showToast('已恢复默认「首次/新开会话」提示词模板', 'ok');
  }
}

function insertPlaceholder(token) {
  const el = promptRef.value;
  const cur = String(promptDraft.value || '');
  if (el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
    const start = el.selectionStart;
    const end = el.selectionEnd;
    promptDraft.value = cur.slice(0, start) + token + cur.slice(end);
    commitPrompt();
    nextTick(() => {
      try {
        el.focus();
        const pos = start + token.length;
        el.setSelectionRange(pos, pos);
      } catch (e) { /* 忽略 */ }
    });
    return;
  }
  promptDraft.value = cur ? `${cur}\n${token}` : token;
  commitPrompt();
}

function commitSessionUrl() {
  const raw = String(sessionUrlDraft.value || '').trim();
  if (raw === ai.currentSavedSessionUrl) return;
  const res = ai.setSavedSessionUrl(ai.browserPlatformId, raw);
  if (!res.ok) {
    ui.showToast('请输入以 http:// 或 https:// 开头的合法会话链接', 'warn');
    return;
  }
  sessionUrlDraft.value = res.url;
  if (res.cleared) ui.showToast('已清空保存的会话链接', 'ok');
  else ui.showToast('已保存复用会话链接（随账号同步）', 'ok');
}

function clearSessionUrl() {
  ai.clearSavedSessionUrl(ai.browserPlatformId);
  sessionUrlDraft.value = '';
  ui.showToast('已清空保存的会话链接，下次将打开新会话', 'ok');
}

function closeDialog() {
  commitPrompt();
  const rawUrl = String(sessionUrlDraft.value || '').trim();
  if (!rawUrl || /^https?:\/\/[^\s]+$/i.test(rawUrl)) {
    if (rawUrl !== ai.currentSavedSessionUrl) ai.setSavedSessionUrl(ai.browserPlatformId, rawUrl);
  }
  editingKey.value = false;
  keyDraft.value = '';
  resetConfirmOpen.value = false;
  deleteVaultConfirmOpen.value = false;
  vaultDialogOpen.value = false;
  vaultDialogError.value = '';
  ui.closeAiSettingsModal();
}
</script>
