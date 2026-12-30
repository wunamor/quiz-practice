<template>
  <component
    :is="embedded ? 'div' : 'details'"
    id="cloudFold"
    class="cloud-fold"
    data-ui="cloud"
    :hidden="!cloud.available"
    :class="{ 'pc-open': !embedded && ui.pcCloudOpen, 'cloud-fold-embedded': embedded }"
    :open="!embedded ? ui.pcCloudOpen : undefined"
  >
    <summary v-if="!embedded">云同步（可选）</summary>
    <div class="cloud-body">
      <div v-show="!cloud.me" id="cloudAuthBox" class="cloud-box cloud-auth-el">
        <el-tabs v-model="activeTab" stretch class="cloud-auth-tabs" @tab-change="onAuthTabChange">
          <el-tab-pane label="登录" name="login" />
          <el-tab-pane label="注册" name="register" />
        </el-tabs>
        <el-form label-position="top" class="cloud-auth-form" @submit.prevent="submitAuth">
          <el-form-item label="用户名">
            <el-input
              id="cloudUser"
              v-model="user"
              autocomplete="username"
              spellcheck="false"
              maxlength="32"
              clearable
              placeholder="3–32 位字母数字下划线"
            />
          </el-form-item>
          <el-form-item label="密码">
            <el-input
              id="cloudPass"
              v-model="pass"
              type="password"
              show-password
              autocomplete="current-password"
              maxlength="72"
              placeholder="8–72 位"
            />
          </el-form-item>
          <el-form-item v-show="cloud.authMode === 'register'" id="cloudInviteWrap" label="邀请码">
            <el-input
              id="cloudInvite"
              v-model="invite"
              autocomplete="off"
              spellcheck="false"
              maxlength="64"
              clearable
              placeholder="管理员提供的邀请码"
            />
          </el-form-item>
          <el-button
            id="cloudAuthBtn"
            type="primary"
            native-type="submit"
            :loading="cloud.busy"
            class="cloud-submit-btn"
          >{{ cloud.authMode === 'register' ? '注册并登录' : '登录' }}</el-button>
        </el-form>
        <el-alert
          v-if="cloud.authMsg"
          id="cloudAuthMsg"
          :type="authAlertType"
          :title="cloud.authMsg"
          show-icon
          :closable="false"
          class="cloud-auth-alert"
          role="status"
        />
      </div>
      <div v-show="cloud.me" id="cloudUserBox" class="cloud-box">
        <div class="cloud-who">已登录：<b id="cloudWho">{{ whoText }}</b></div>
        <div id="cloudQuota" class="stat">{{ cloud.quotaText }}</div>
        <div id="cloudStatus" class="stat">{{ cloud.syncStatusText }}</div>
        <div class="bar">
          <button type="button" class="primary" data-c="sync" :disabled="cloud.busy" @click="cloud.runSync()">同步</button>
          <button type="button" data-c="upload" :disabled="cloud.busy" @click="cloud.runUpload()">上传覆盖云端</button>
          <button type="button" data-c="download" :disabled="cloud.busy" @click="cloud.runDownload()">下载覆盖本地</button>
          <button type="button" data-c="logout" :disabled="cloud.busy" @click="logout">退出登录</button>
        </div>
        <div class="cloud-account">
          <div class="cloud-sec">账号设置</div>
          <div class="cloud-grid">
            <input id="cloudNewUser" v-model="newUser" type="text" maxlength="32" autocomplete="off" spellcheck="false" placeholder="新用户名（3–32 位字母数字下划线）">
            <button type="button" data-c="self-rename" :disabled="cloud.busy" @click="rename">修改用户名</button>
          </div>
          <p class="cloud-tip">修改登录用户名后，下次登录请使用新用户名；云端学习记录不会丢失。</p>
          <div class="cloud-grid" style="margin-top:8px">
            <input id="cloudCurPass" v-model="curPass" type="password" maxlength="72" autocomplete="current-password" placeholder="当前密码">
            <input id="cloudNewPass" v-model="newPass" type="password" maxlength="72" autocomplete="new-password" placeholder="新密码（8–72 位）">
            <button type="button" data-c="self-password" :disabled="cloud.busy" @click="changePass">修改密码</button>
          </div>
          <p class="cloud-tip">修改密码后当前设备保持登录，其他设备会被强制退出，需要用新密码重新登录。</p>
        </div>
        <details v-show="isAdmin" id="cloudAdminFold" class="cloud-admin">
          <summary>管理员：用户与邀请码</summary>
          <div class="cloud-sec">新建用户</div>
          <div class="cloud-grid fields">
            <label class="cloud-field">用户名
              <input id="caNewUser" v-model="caUser" type="text" autocomplete="off" spellcheck="false" maxlength="32" placeholder="3–32 位字母数字下划线" aria-label="新用户名">
            </label>
            <label class="cloud-field">初始密码
              <input id="caNewPass" v-model="caPass" type="password" autocomplete="new-password" maxlength="72" placeholder="8–72 位" aria-label="初始密码">
            </label>
            <label class="cloud-field">容量（MB）
              <input id="caNewQuota" v-model="caQuota" type="number" min="1" step="1" aria-label="容量（MB）">
            </label>
            <button type="button" data-c="admin-create-user" :disabled="cloud.busy" @click="createUser">创建用户</button>
          </div>
          <div class="cloud-sec">查找用户</div>
          <div class="cloud-search-wrap">
            <input
              id="caUserSearch"
              v-model="caUserSearch"
              type="search"
              autocomplete="off"
              spellcheck="false"
              maxlength="32"
              placeholder="输入用户名搜索用户…"
              aria-label="搜索用户"
              @input="onUserSearchInput"
              @keydown.enter.prevent="runUserSearchNow"
            >
            <button
              type="button"
              id="caUserSearchClear"
              title="清空用户搜索"
              aria-label="清空用户搜索"
              :hidden="!caUserSearch.trim()"
              @click="clearUserSearch"
            >×</button>
          </div>
          <div id="cloudUserList" class="cloud-list">
            <div v-if="!cloud.userSearchKw" class="stat">
              {{ cloud.usersTotalAll > 0 ? `共 ${cloud.usersTotalAll} 位用户，输入用户名搜索查看` : '暂无用户' }}
            </div>
            <div v-else-if="cloud.usersLoading" class="stat">正在搜索…</div>
            <div v-else-if="!cloud.users.length" class="stat">未找到匹配「{{ cloud.userSearchKw }}」的用户</div>
            <template v-else>
              <div v-if="cloud.usersHasMore" class="stat">
                共匹配 {{ cloud.usersTotal }} 位用户，仅显示前 {{ cloud.users.length }} 位，请输入更精确的用户名
              </div>
              <div v-for="u in cloud.users" :key="u.id" class="cloud-item cloud-user-card">
                <div class="cloud-item-head">
                  <span class="cloud-user-name">{{ u.username }}</span>
                  <span v-if="u.role === 'admin'" class="cloud-badge admin">管理员</span>
                  <span class="cloud-badge" :class="u.status === 'active' ? 'ok' : 'off'">{{ u.status === 'active' ? '正常' : '已禁用' }}</span>
                </div>
                <div class="cloud-item-meta">已用 {{ fmtBytes(u.used_bytes) }} / {{ fmtBytes(u.quota_bytes) }}</div>
                <div class="cloud-item-actions">
                  <button type="button" data-c="admin-reset" :data-id="u.id" @click="cloud.adminResetPassword(u.id)">重置密码</button>
                  <button type="button" data-c="admin-quota" :data-id="u.id" :data-quota="Number(u.quota_bytes) || 0" @click="cloud.adminEditQuota(u.id, u.quota_bytes)">改容量</button>
                  <button type="button" data-c="admin-toggle" :data-id="u.id" :data-status="u.status" @click="cloud.adminToggleStatus(u.id, u.status)">{{ u.status === 'active' ? '禁用' : '启用' }}</button>
                </div>
              </div>
            </template>
          </div>
          <div class="cloud-sec">生成邀请码</div>
          <div class="cloud-grid fields">
            <label class="cloud-field">可用次数（1–100）
              <input id="ciMaxUses" v-model="ciUses" type="number" min="1" max="100" step="1" aria-label="可用次数（1–100）">
            </label>
            <label class="cloud-field">有效天数（1–365）
              <input id="ciDays" v-model="ciDays" type="number" min="1" max="365" step="1" aria-label="有效天数（1–365）">
            </label>
            <button type="button" data-c="invite-create" :disabled="cloud.busy" @click="createInvite">生成邀请码</button>
          </div>
          <div id="cloudInviteResult" class="cloud-code">{{ inviteResult }}</div>
          <div class="bar"><button type="button" data-c="invite-copy" @click="cloud.copyInvite()">复制邀请码</button></div>
          <div id="cloudInviteList" class="cloud-list">
            <div v-if="!cloud.invites.length" class="stat">还没有邀请码</div>
            <div v-for="inv in cloud.invites" v-else :key="inv.id" class="cloud-item">
              <span class="cloud-item-main">尾号 {{ inv.code_hint }} · 已用 {{ inviteUsed(inv) }}/{{ inviteMax(inv) }} · {{ inviteExpiry(inv) }} · {{ inviteState(inv) }}</span>
              <button v-if="inviteState(inv) === '可用'" type="button" data-c="invite-revoke" :data-id="inv.id" @click="cloud.revokeInvite(inv.id)">吊销</button>
            </div>
          </div>
        </details>
      </div>
      <p id="cloudMsg" class="cloud-msg" :class="cloud.msgCls" role="status">{{ cloud.msg }}</p>
    </div>
  </component>
</template>

<script setup>
// 云同步面板：登录/注册、同步与冲突入口、账号设置、管理员用户与邀请码。
// 根元素必须是 #cloudFold（桌面浮层由 legacy.css 的 #cloudFold.pc-open 定位）。
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { fmtBytes } from '../utils/format.js';
import { useCloudStore } from '../stores/cloud.js';
import { useUiStore } from '../stores/ui.js';

const props = defineProps({
  embedded: { type: Boolean, default: false },
});
const cloud = useCloudStore();
const ui = useUiStore();
const emit = defineEmits(['position']);

const user = ref('');
const pass = ref('');
const invite = ref('');
const newUser = ref('');
const curPass = ref('');
const newPass = ref('');
const caUser = ref('');
const caPass = ref('');
const caQuota = ref('5');
const caUserSearch = ref('');
let userSearchTimer = null;
const ciUses = ref('1');
const ciDays = ref('7');

const isAdmin = computed(() => !!cloud.me && cloud.me.role === 'admin');
const activeTab = computed({
  get: () => cloud.authMode || 'login',
  set: v => cloud.setAuthMode(v === 'register' ? 'register' : 'login'),
});
const authAlertType = computed(() => (cloud.authMsgCls === 'ok' ? 'success' : (cloud.authMsgCls === 'err' ? 'error' : 'warning')));
function onAuthTabChange(name) {
  cloud.setAuthMode(name === 'register' ? 'register' : 'login');
}
const whoText = computed(() => (cloud.me ? cloud.me.username + (cloud.me.role === 'admin' ? '（管理员）' : '') : ''));
const inviteResult = computed(() => (cloud.lastInviteCode ? `新邀请码：${cloud.lastInviteCode}（只显示这一次，请立即复制）` : ''));

// 未登录 / 退出后清掉残留的明文密码，与旧面板 showLoggedOut→clearAccountInputs 一致。
watch(() => cloud.me, m => {
  if (!m) {
    pass.value = ''; invite.value = ''; curPass.value = ''; newPass.value = '';
    if (userSearchTimer) { clearTimeout(userSearchTimer); userSearchTimer = null; }
    caUserSearch.value = '';
  }
});
// store 侧因创建用户或登出更新关键词时同步到输入框。
watch(() => cloud.userSearchKw, v => {
  const next = String(v || '');
  if (caUserSearch.value.trim().toLowerCase() !== next) caUserSearch.value = next;
});
onBeforeUnmount(() => {
  if (userSearchTimer) { clearTimeout(userSearchTimer); userSearchTimer = null; }
});
function onUserSearchInput() {
  if (userSearchTimer) { clearTimeout(userSearchTimer); userSearchTimer = null; }
  const raw = String(caUserSearch.value || '').trim();
  if (!raw) {
    cloud.clearAdminUserSearch();
    return;
  }
  userSearchTimer = setTimeout(() => {
    userSearchTimer = null;
    cloud.searchAdminUsers(raw);
  }, 250);
}
function runUserSearchNow() {
  if (userSearchTimer) { clearTimeout(userSearchTimer); userSearchTimer = null; }
  cloud.searchAdminUsers(caUserSearch.value);
}
function clearUserSearch() {
  if (userSearchTimer) { clearTimeout(userSearchTimer); userSearchTimer = null; }
  caUserSearch.value = '';
  cloud.clearAdminUserSearch();
  const el = document.getElementById('caUserSearch');
  if (el) el.focus();
}

async function submitAuth() {
  const ok = await cloud.doAuth(user.value, pass.value, invite.value);
  if (ok) { pass.value = ''; invite.value = ''; }
}
async function logout() {
  await cloud.doLogout();
  curPass.value = '';
  newPass.value = '';
}
async function rename() {
  const ok = await cloud.changeUsername(newUser.value);
  if (ok) newUser.value = '';
}
async function changePass() {
  const ok = await cloud.changePassword(curPass.value, newPass.value);
  if (ok) { curPass.value = ''; newPass.value = ''; }
}
async function createUser() {
  const ok = await cloud.adminCreateUser(caUser.value, caPass.value, Number(caQuota.value));
  if (ok) { caUser.value = ''; caPass.value = ''; }
}
async function createInvite() {
  await cloud.createInvite(parseInt(ciUses.value, 10) || 1, parseInt(ciDays.value, 10));
}
const inviteMax = inv => Number(inv.max_uses) || 0;
const inviteUsed = inv => Number(inv.used_count) || 0;
const inviteExpiry = inv => (inv.expires_at_ms ? new Date(Number(inv.expires_at_ms)).toLocaleString() : '永不过期');
function inviteState(inv) {
  const used = inviteUsed(inv), max = inviteMax(inv);
  const expired = inv.expires_at_ms && Number(inv.expires_at_ms) <= Date.now();
  return inv.revoked_at_ms ? '已吊销' : (used >= max ? '已用完' : (expired ? '已过期' : '可用'));
}

// 浮层打开时把面板锚定到齿轮按钮正下方（嵌入模式不触发定位）。
watch(() => ui.pcCloudOpen, open => { if (!props.embedded && open) nextTick(() => emit('position')); });
</script>
