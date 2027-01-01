<template>
  <div
    v-if="open"
    id="aiVaultModal"
    class="modal-mask ai-vault-modal-mask"
    role="dialog"
    aria-modal="true"
    aria-labelledby="aiVaultModalTitle"
    @click.self="onClose"
    @keydown.esc.stop.prevent="onClose"
  >
    <div class="modal ai-vault-modal">
      <div class="modal-head">
        <h2 id="aiVaultModalTitle">{{ isUpload ? '加密上传 API Key 到云端' : '从云端解密拉取 API Key' }}</h2>
        <button
          type="button"
          id="aiVaultModalClose"
          title="关闭"
          aria-label="关闭同步口令弹窗"
          @click="onClose"
        >×</button>
      </div>

      <form class="ai-vault-form" autocomplete="off" @submit.prevent="onSubmit">
        <div v-if="isUpload" class="ai-key-warning ai-vault-notice" role="alert">
          <strong>重要提醒：</strong>请勿使用本站登录密码，口令不存云端、忘记无法找回。口令仅在当前浏览器内存中用于 PBKDF2 + AES-256-GCM 加密，不会发送到服务器。
        </div>
        <div v-else class="filter-practice-note ai-vault-notice">
          请输入上传时设置的同步口令。解密仅在浏览器本地完成；成功后按平台合并写入本机（覆盖同名平台，保留本机其他平台 Key）。
        </div>

        <div v-if="!cryptoSupported" id="aiVaultCryptoWarn" class="ai-conn-result warn" role="alert">
          当前浏览器环境不支持 Web Crypto 加密（请使用 HTTPS 或 localhost 访问）。
        </div>

        <label class="ai-field ai-field-full" for="aiVaultPassInput">
          <span>同步口令（至少 {{ MIN_PASSPHRASE_LENGTH }} 位）</span>
          <div class="ai-vault-input-row">
            <input
              ref="passInputRef"
              id="aiVaultPassInput"
              :type="showPass ? 'text' : 'password'"
              autocomplete="new-password"
              spellcheck="false"
              :disabled="busy || !cryptoSupported"
              placeholder="输入至少 8 位的同步口令"
              :value="passphrase"
              @input="passphrase = $event.target.value"
            >
            <button
              type="button"
              id="aiVaultPassToggle"
              class="ai-vault-toggle-btn"
              :aria-pressed="showPass ? 'true' : 'false'"
              :aria-label="showPass ? '隐藏同步口令' : '显示同步口令'"
              @click="showPass = !showPass"
            >{{ showPass ? '隐藏' : '显示' }}</button>
          </div>
          <span v-if="passError" id="aiVaultPassError" class="ai-vault-inline-error" role="alert">{{ passError }}</span>
        </label>

        <label v-if="isUpload" class="ai-field ai-field-full" for="aiVaultConfirmInput">
          <span>确认同步口令</span>
          <div class="ai-vault-input-row">
            <input
              id="aiVaultConfirmInput"
              :type="showConfirm ? 'text' : 'password'"
              autocomplete="new-password"
              spellcheck="false"
              :disabled="busy || !cryptoSupported"
              placeholder="再次输入相同的同步口令"
              :value="confirmPassphrase"
              @input="confirmPassphrase = $event.target.value"
            >
            <button
              type="button"
              id="aiVaultConfirmToggle"
              class="ai-vault-toggle-btn"
              :aria-pressed="showConfirm ? 'true' : 'false'"
              :aria-label="showConfirm ? '隐藏确认口令' : '显示确认口令'"
              @click="showConfirm = !showConfirm"
            >{{ showConfirm ? '隐藏' : '显示' }}</button>
          </div>
          <span v-if="confirmError" id="aiVaultConfirmError" class="ai-vault-inline-error" role="alert">{{ confirmError }}</span>
        </label>

        <div v-if="errorMessage" id="aiVaultSubmitError" class="ai-conn-result warn" role="alert">
          {{ errorMessage }}
        </div>

        <div class="ai-vault-modal-actions">
          <button type="button" id="aiVaultCancelBtn" :disabled="busy" @click="onClose">取消</button>
          <button
            type="submit"
            id="aiVaultSubmitBtn"
            class="primary"
            :disabled="!canSubmit || busy"
          >{{ submitLabel }}</button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup>
/**
 * 零知识加密同步口令弹窗：
 * - 上传模式含两个口令框（输入 + 确认），实时校验 >=8 位与两次一致性；
 * - 下载模式含单个口令框；
 * - 全部输入框设置 autocomplete="new-password" 并默认密码掩码，带显示/隐藏切换；
 * - 提交后或关闭时立即清空内存中的口令并复位为隐藏模式。
 */
import { computed, nextTick, ref, watch } from 'vue';
import { isWebCryptoSupported, MIN_PASSPHRASE_LENGTH } from '../utils/secretVaultCrypto.js';

const props = defineProps({
  open: { type: Boolean, default: false },
  mode: { type: String, default: 'upload' },
  busy: { type: Boolean, default: false },
  errorMessage: { type: String, default: '' },
});

const emit = defineEmits(['close', 'submit']);

const passInputRef = ref(null);
const passphrase = ref('');
const confirmPassphrase = ref('');
const showPass = ref(false);
const showConfirm = ref(false);

const isUpload = computed(() => props.mode === 'upload');
const cryptoSupported = computed(() => isWebCryptoSupported());

const passError = computed(() => {
  const val = passphrase.value;
  if (!val) return '';
  if (!val.trim()) return '同步口令不能为纯空白字符';
  if (val.length < MIN_PASSPHRASE_LENGTH) return `同步口令长度至少为 ${MIN_PASSPHRASE_LENGTH} 位`;
  return '';
});

const confirmError = computed(() => {
  if (!isUpload.value) return '';
  const confirmVal = confirmPassphrase.value;
  if (!confirmVal) return '';
  if (confirmVal !== passphrase.value) return '两次输入的同步口令不一致';
  return '';
});

const canSubmit = computed(() => {
  if (!cryptoSupported.value) return false;
  const val = passphrase.value;
  if (!val || !val.trim() || val.length < MIN_PASSPHRASE_LENGTH) return false;
  if (isUpload.value && confirmPassphrase.value !== val) return false;
  return true;
});

const submitLabel = computed(() => {
  if (props.busy) return isUpload.value ? '正在加密上传…' : '正在解密拉取…';
  return isUpload.value ? '加密并上传' : '解密并合并';
});

function clearFormState() {
  passphrase.value = '';
  confirmPassphrase.value = '';
  showPass.value = false;
  showConfirm.value = false;
}

watch(() => props.open, isOpen => {
  clearFormState();
  if (isOpen) {
    nextTick(() => {
      if (passInputRef.value && typeof passInputRef.value.focus === 'function') {
        passInputRef.value.focus();
      }
    });
  }
});

watch(() => props.mode, () => {
  clearFormState();
});

function onClose() {
  if (props.busy) return;
  clearFormState();
  emit('close');
}

function onSubmit() {
  if (!canSubmit.value || props.busy) return;
  const captured = passphrase.value;
  // 提交瞬间立即清空响应式表单与可见状态，避免口令驻留在 DOM / 组件状态中。
  clearFormState();
  emit('submit', captured);
}
</script>
