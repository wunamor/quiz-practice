// 云端面板 UI：登录 / 注册 / 同步按钮 / 配额显示 / 冲突弹窗 / 管理员面板。
// 只通过注入的 adapter 与同步管理器操作数据，不直接读写 localStorage 或题库。
(function (global) {
  'use strict';

  let deps = null;
  let me = null;
  let authMode = 'login';
  let pendingConflict = null;
  let lastInviteCode = '';
  let busy = false;
  let listenerBound = false;

  // 当前科目的同步管理器：单页应用切换科目时会换新管理器，旧模板仍可直接传 manager。
  function currentManager() {
    if (!deps) return null;
    if (typeof deps.getManager === 'function') return deps.getManager();
    return deps.manager || null;
  }

  // 按 id 取元素；页面没有该节点时返回 null。
  function $(id) { return document.querySelector('#' + id); }

  // 转义服务端返回的文本，避免拼接 innerHTML 时被注入。
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  }

  // 把字节数格式化成 B / KB / MB，用于配额与记录大小显示。
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
    return (n / 1048576).toFixed(2).replace(/\.?0+$/, '') + ' MB';
  }

  // 把错误对象转成用户能看懂的中文提示。
  function friendlyError(err) {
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

  // 登录 / 注册接口的错误提示，区分凭据错误与邀请码问题。
  function authErrorText(err) {
    if (err && err.status === 401) return '用户名或密码错误';
    if (err && err.code === 'invalid_invite') return '邀请码无效、已过期或次数已用完';
    if (err && err.code === 'account_disabled') return '账号已被禁用，请联系管理员';
    if (err && err.code === 'username_taken') return '用户名已存在，请换一个';
    if (err && err.code === 'login_locked') return '密码错误次数过多，请稍后再试';
    if (err && err.status === 400) return err.message || '输入格式不正确';
    return friendlyError(err);
  }

  // 更新面板底部的操作消息；cls 支持 ok / warn。
  function setMsg(text, cls) {
    const el = $('cloudMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'cloud-msg' + (cls ? ' ' + cls : '');
  }

  // 页面级轻提示：记录备份按钮未打开云面板时也能看到同步结果。
  function notify(text, cls) {
    if (deps && typeof deps.notify === 'function') deps.notify(text || '', cls || '');
  }

  // 同时更新面板消息；记录按钮触发的操作额外弹轻提示。
  function feedback(text, cls, source) {
    setMsg(text, cls);
    if (source === 'record') notify(text, cls);
  }

  // 更新登录 / 注册表单的提示文字。
  function setAuthMsg(text, cls) {
    const el = $('cloudAuthMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'cloud-msg' + (cls ? ' ' + cls : '');
  }

  // 显示配额与已用容量。
  function renderQuota() {
    const el = $('cloudQuota');
    if (!el || !me) return;
    el.textContent = `已用 ${fmtBytes(me.used_bytes)} / 配额 ${fmtBytes(me.quota_bytes)}`;
  }

  // 同步元数据是否属于当前登录账号：优先按稳定的用户 ID 匹配，兼容只有用户名的旧元数据。
  function metaBelongsToMe(meta) {
    if (!meta || !me) return false;
    return (meta.userId && me.id) ? meta.userId === me.id : meta.user === me.username;
  }

  // 按当前账号刷新同步元数据；改名后会把旧用户名同步成新用户名，保留版本与脏标记。
  function ensureMetaForMe() {
    if (!me) return;
    const mgr = currentManager();
    if (!mgr) return;
    mgr.ensureMeta(me.username, global.QuizCore.hasData(deps.getState()), me.id);
  }

  // 根据同步元数据展示当前同步状态（未同步 / 有改动 / 已同步版本）。
  function renderSyncStatus() {
    const el = $('cloudStatus');
    if (!el || !me) return;
    const mgr = currentManager();
    if (!mgr) return;
    const meta = mgr.readMeta();
    let text = '尚未同步';
    if (metaBelongsToMe(meta)) {
      if (meta.dirty) text = `本地有未上传改动${meta.version ? '（已同步过 v' + meta.version + '）' : ''}`;
      else if (meta.version > 0) text = `已同步 v${meta.version} · ${new Date(meta.syncedAt || 0).toLocaleString()}`;
    }
    el.textContent = text;
  }

  // 清空账号设置里的密码输入框，避免退出、过期或修改成功后残留明文。
  function clearAccountInputs() {
    ['cloudCurPass', 'cloudNewPass'].forEach(id => { if ($(id)) $(id).value = ''; });
  }

  // 切换登录 / 注册表单显示状态。
  function renderAuthMode() {
    const isReg = authMode === 'register';
    const tabLogin = $('cloudTabLogin'), tabReg = $('cloudTabRegister');
    if (tabLogin) tabLogin.classList.toggle('on', !isReg);
    if (tabReg) tabReg.classList.toggle('on', isReg);
    if ($('cloudInviteWrap')) $('cloudInviteWrap').hidden = !isReg;
    if ($('cloudAuthBtn')) $('cloudAuthBtn').textContent = isReg ? '注册并登录' : '登录';
  }

  // 渲染已登录用户名与管理员标记，改用户名后复用。
  function renderWho() {
    if ($('cloudWho')) $('cloudWho').textContent = me ? me.username + (me.role === 'admin' ? '（管理员）' : '') : '';
  }

  // 切回未登录界面（会话过期或退出登录后调用）。
  function showLoggedOut() {
    const hadUser = !!me;
    me = null;
    clearAccountInputs();
    if ($('cloudAuthBox')) $('cloudAuthBox').hidden = false;
    if ($('cloudUserBox')) $('cloudUserBox').hidden = true;
    if ($('cloudAdminFold')) $('cloudAdminFold').hidden = true;
    renderAuthMode();
    // 只有从已登录变为未登录才通知宿主停掉自动备份（首次恢复会话失败不打扰）。
    if (hadUser && deps && typeof deps.onAuthChange === 'function') deps.onAuthChange(false);
  }

  // 进入已登录界面：记录同步元数据、刷新配额与管理员面板。
  function enterLoggedIn(user) {
    me = user;
    ensureMetaForMe();
    if ($('cloudAuthBox')) $('cloudAuthBox').hidden = true;
    if ($('cloudUserBox')) $('cloudUserBox').hidden = false;
    renderWho();
    if ($('cloudAdminFold')) {
      $('cloudAdminFold').hidden = me.role !== 'admin';
      if (me.role !== 'admin') $('cloudAdminFold').open = false;
    }
    renderQuota();
    renderSyncStatus();
    if (me.role === 'admin') loadAdmin();
    // 通知宿主页面登录态已建立（SPA 用它启动自动备份定时器）。
    if (deps && typeof deps.onAuthChange === 'function') deps.onAuthChange(true);
  }

  // 会话过期：清空界面登录态并提示重新登录。
  function sessionExpired() {
    showLoggedOut();
    setAuthMsg('登录已过期，请重新登录。', 'warn');
  }

  // 统一处理同步 / 下载 / 上传等已登录操作抛出的错误；记录按钮入口同时弹轻提示。
  function handleActionError(err, source) {
    if (err && err.status === 401) {
      sessionExpired();
      feedback('登录已过期，请重新登录。', 'warn', source);
      return;
    }
    feedback(friendlyError(err), 'warn', source);
  }

  // 同步结果对应的提示文字。
  function syncResultText(res) {
    if (res.status === 'uploaded') return `已上传到云端（v${res.version}，${fmtBytes(res.sizeBytes)}）`;
    if (res.status === 'downloaded') return `已下载云端记录（v${res.version}，${fmtBytes(res.sizeBytes)}），本机记录已更新`;
    if (res.status === 'latest') return `已是最新（云端 v${res.version}）`;
    if (res.status === 'merged') return `已按题合并并上传（v${res.version}，${fmtBytes(res.sizeBytes)}）`;
    if (res.status === 'empty') return '云端还没有记录，本机也暂无学习记录';
    return '同步完成';
  }

  // 重新拉取当前用户信息，更新已用容量显示；失败时忽略，不打断主流程。
  async function refreshMe() {
    try {
      const data = await deps.adapter.me();
      if (data && data.user) {
        me = data.user;
        renderWho();
        ensureMetaForMe();
        renderQuota();
      }
    } catch (err) {}
  }

  // 页面加载时尝试恢复登录态。
  async function restoreSession() {
    try {
      const data = await deps.adapter.me();
      enterLoggedIn(data.user);
    } catch (err) {
      showLoggedOut();
      if (err && err.status !== 401) setAuthMsg('云端服务暂时不可用：' + friendlyError(err), 'warn');
    }
  }

  // 执行登录或注册；成功后自动进入已登录界面。
  async function doAuth() {
    if (busy) return;
    const username = (($('cloudUser') || {}).value || '').trim();
    const password = (($('cloudPass') || {}).value || '');
    const invite = (($('cloudInvite') || {}).value || '').trim();
    if (!username || !password) return setAuthMsg('请填写用户名和密码。', 'warn');
    if (authMode === 'register' && !invite) return setAuthMsg('注册需要填写邀请码。', 'warn');
    busy = true;
    setAuthMsg(authMode === 'register' ? '正在注册…' : '正在登录…', '');
    try {
      const payload = {username, password};
      if (authMode === 'register') payload.invite_code = invite;
      const res = authMode === 'register' ? await deps.adapter.register(payload) : await deps.adapter.login(payload);
      if ($('cloudPass')) $('cloudPass').value = '';
      if ($('cloudInvite')) $('cloudInvite').value = '';
      setAuthMsg('', '');
      enterLoggedIn(res.user);
      setMsg('登录成功。点「同步」上传或拉取本机记录。', 'ok');
    } catch (err) {
      setAuthMsg(authErrorText(err), 'warn');
    } finally { busy = false; }
  }

  // 退出登录：清 Cookie 并回到未登录界面，本机学习记录保留不动。
  async function doLogout() {
    if (busy) return;
    busy = true;
    try {
      await deps.adapter.logout();
      showLoggedOut();
      setAuthMsg('已退出登录；本机学习记录保留。', 'ok');
      setMsg('', '');
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 智能同步：自动判断上传 / 下载 / 已是最新 / 冲突；source=record 时同步结果弹轻提示。
  async function runSync(source) {
    const mgr = currentManager();
    if (!me || busy || !mgr) return;
    busy = true;
    feedback('正在同步…', '', source);
    try {
      const res = await mgr.sync();
      if (res.status === 'conflict') {
        openConflict(res.cloudRecord, mgr);
        feedback('云端记录有更新，请选择冲突处理方式。', 'warn', source);
        return;
      }
      feedback(syncResultText(res), 'ok', source);
      renderSyncStatus();
      await refreshMe();
      if (deps && typeof deps.onSyncDone === 'function') deps.onSyncDone(res);
    } catch (err) { handleActionError(err, source); } finally { busy = false; }
  }

  // 顶栏「记录备份」在已登录且云端可用时改为直接同步；未登录返回 false 让页面照旧打开备份弹窗。
  function handleRecordAction() {
    if (!me) return false;
    if (busy) { notify('正在同步，请稍候…', ''); return true; }
    runSync('record');
    return true;
  }

  // 强制上传：确认后用本机记录覆盖云端。
  async function runUpload() {
    const mgr = currentManager();
    if (!me || busy || !mgr) return;
    if (!deps.confirmImpl('上传会用本机记录覆盖云端记录，确定继续吗？')) return;
    busy = true;
    try {
      const res = await mgr.upload();
      setMsg(syncResultText(res), 'ok');
      renderSyncStatus();
      await refreshMe();
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 强制下载：确认后用云端记录覆盖本机。
  async function runDownload() {
    const mgr = currentManager();
    if (!me || busy || !mgr) return;
    if (!deps.confirmImpl('下载会用云端记录覆盖本机记录，确定继续吗？')) return;
    busy = true;
    try {
      const res = await mgr.download();
      setMsg(syncResultText(res), 'ok');
      renderSyncStatus();
      await refreshMe();
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 打开冲突弹窗并记录云端记录与所属科目的同步管理器（切科后仍处理原科目冲突）。
  function openConflict(cloudRecord, manager) {
    pendingConflict = {cloudRecord, manager: manager || currentManager()};
    renderConflictText();
    if ($('cloudConflictModal')) $('cloudConflictModal').hidden = false;
  }

  // 刷新冲突弹窗里的文字（云端版本与大小）。
  function renderConflictText() {
    const el = $('cloudConflictText');
    const rec = pendingConflict && pendingConflict.cloudRecord;
    if (!el || !rec) return;
    el.textContent = `云端记录为 v${rec.version}（${fmtBytes(rec.size_bytes)}），本机也有未上传的改动。请选择保留哪一边，或按题合并。`;
  }

  // 关闭冲突弹窗并清空待处理冲突。
  function closeConflict() {
    pendingConflict = null;
    if ($('cloudConflictModal')) $('cloudConflictModal').hidden = true;
  }

  // 处理冲突弹窗按钮：cloud / local / merge / cancel。
  async function conflictAction(action) {
    if (action === 'cancel') { closeConflict(); setMsg('已取消同步，本机记录未变。', ''); return; }
    const mgr = (pendingConflict && pendingConflict.manager) || currentManager();
    if (!pendingConflict || busy || !mgr) return;
    busy = true;
    try {
      const res = await mgr.resolveConflict(action, pendingConflict);
      closeConflict();
      setMsg(syncResultText(res), 'ok');
      renderSyncStatus();
      await refreshMe();
      if (deps && typeof deps.onSyncDone === 'function') deps.onSyncDone(res);
    } catch (err) {
      // 上传 / 合并期间云端又被更新：保留弹窗，换成最新的云端记录让用户重新选择
      if (err && err.code === 'conflict' && err.record) {
        pendingConflict = {cloudRecord: err.record, manager: mgr};
        renderConflictText();
        setMsg('云端刚刚又被更新了，请重新选择处理方式。', 'warn');
      } else {
        closeConflict();
        handleActionError(err);
      }
    } finally { busy = false; }
  }

  // 用户自助修改登录用户名：确认后调用接口，并更新本地同步元数据保持同一账号。
  async function changeUsername() {
    if (!me || busy) return;
    const input = $('cloudNewUser');
    const username = (input ? input.value : '').trim();
    if (!username) return setMsg('请填写新的用户名。', 'warn');
    if (username.toLowerCase() === me.username) return setMsg('新用户名与当前用户名相同。', 'warn');
    if (!deps.confirmImpl('修改登录用户名后，下次登录需要使用新用户名；云端学习记录不会丢失。确定继续吗？')) return;
    busy = true;
    try {
      const res = await deps.adapter.updateUsername(username);
      me = Object.assign({}, me, res.user || {});
      if (input) input.value = '';
      renderWho();
      ensureMetaForMe();
      renderSyncStatus();
      setMsg(`用户名已修改为 ${me.username}，下次登录请使用新用户名。`, 'ok');
      if (me.role === 'admin') loadAdmin();
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 用户自助修改密码：校验当前密码，确认后提示其他设备会被强制退出。
  async function changePassword() {
    if (!me || busy) return;
    const cur = ($('cloudCurPass') || {}).value || '';
    const next = ($('cloudNewPass') || {}).value || '';
    if (!cur || !next) return setMsg('请填写当前密码和新密码。', 'warn');
    if (!deps.confirmImpl('修改密码后，当前设备保持登录，其他设备会被强制退出，需要用新密码重新登录。确定继续吗？')) return;
    busy = true;
    try {
      const res = await deps.adapter.changePassword({current_password: cur, new_password: next});
      if (res && res.user) me = Object.assign({}, me, res.user);
      clearAccountInputs();
      renderQuota();
      setMsg('密码已修改；其他设备已被退出，需要用新密码重新登录。', 'ok');
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 载入管理员数据：用户列表 + 邀请码列表。
  async function loadAdmin() {
    if (!me || me.role !== 'admin') return;
    try {
      const [u, inv] = await Promise.all([deps.adapter.listUsers(), deps.adapter.listInvites()]);
      renderUserList(u.users || []);
      renderInviteList(inv.invites || []);
    } catch (err) {
      if (err && err.status === 401) sessionExpired();
      else if (err && err.status === 403) { /* 权限被降级时静默隐藏 */ }
      else setMsg(friendlyError(err), 'warn');
    }
  }

  // 渲染用户列表：每行提供重置密码 / 改容量 / 禁用启用按钮。
  function renderUserList(users) {
    const box = $('cloudUserList');
    if (!box) return;
    if (!users.length) { box.innerHTML = '<div class="stat">暂无用户</div>'; return; }
    box.innerHTML = users.map(u => {
      const statusBtn = `<button type="button" data-c="admin-toggle" data-id="${u.id}" data-status="${esc(u.status)}">${u.status === 'active' ? '禁用' : '启用'}</button>`;
      return `<div class="cloud-item"><span class="cloud-item-main">${esc(u.username)} · ${u.role === 'admin' ? '管理员' : '普通用户'} · 已用 ${fmtBytes(u.used_bytes)} / ${fmtBytes(u.quota_bytes)} · ${u.status === 'active' ? '正常' : '已禁用'}</span>`
        + `<button type="button" data-c="admin-reset" data-id="${u.id}">重置密码</button>`
        + `<button type="button" data-c="admin-quota" data-id="${u.id}" data-quota="${Number(u.quota_bytes) || 0}">改容量</button>`
        + statusBtn + '</div>';
    }).join('');
  }

  // 渲染邀请码列表：显示尾号、次数、有效期与吊销按钮。
  function renderInviteList(invites) {
    const box = $('cloudInviteList');
    if (!box) return;
    if (!invites.length) { box.innerHTML = '<div class="stat">还没有邀请码</div>'; return; }
    box.innerHTML = invites.map(inv => {
      const used = Number(inv.used_count) || 0, max = Number(inv.max_uses) || 0;
      const expired = inv.expires_at_ms && Number(inv.expires_at_ms) <= Date.now();
      const state = inv.revoked_at_ms ? '已吊销' : (used >= max ? '已用完' : (expired ? '已过期' : '可用'));
      const expText = inv.expires_at_ms ? new Date(Number(inv.expires_at_ms)).toLocaleString() : '永不过期';
      const revoke = state === '可用' ? `<button type="button" data-c="invite-revoke" data-id="${inv.id}">吊销</button>` : '';
      return `<div class="cloud-item"><span class="cloud-item-main">尾号 ${esc(inv.code_hint)} · 已用 ${used}/${max} · ${expText} · ${state}</span>${revoke}</div>`;
    }).join('');
  }

  // 管理员新建用户：用户名 / 初始密码 / 容量（MB）。
  async function adminCreateUser() {
    if (busy) return;
    const username = (($('caNewUser') || {}).value || '').trim();
    const password = (($('caNewPass') || {}).value || '');
    const mb = Number((($('caNewQuota') || {}).value || '5'));
    if (!username || !password) return setMsg('请填写新用户名和初始密码。', 'warn');
    if (!isFinite(mb) || mb <= 0) return setMsg('容量需为大于 0 的 MB 数。', 'warn');
    busy = true;
    try {
      const res = await deps.adapter.createUser({username, password, quota_bytes: Math.round(mb * 1048576)});
      if ($('caNewUser')) $('caNewUser').value = '';
      if ($('caNewPass')) $('caNewPass').value = '';
      setMsg(`已创建用户 ${res.user && res.user.username ? res.user.username : username}。`, 'ok');
      await loadAdmin();
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 管理员重置某个用户的密码（用输入框收集新密码）。
  async function adminResetPassword(id) {
    if (busy) return;
    const pwd = deps.promptImpl('输入新密码（8–72 位）');
    if (pwd == null) return;
    busy = true;
    try {
      await deps.adapter.updateUser(id, {password: pwd});
      setMsg('密码已重置。', 'ok');
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 管理员修改某个用户的存储容量（输入 MB）。
  async function adminEditQuota(id, currentBytes) {
    if (busy) return;
    const curMb = Math.round((Number(currentBytes) / 1048576) * 100) / 100;
    const raw = deps.promptImpl('输入新的容量（MB）', String(curMb || 5));
    if (raw == null) return;
    const mb = Number(raw);
    if (!isFinite(mb) || mb <= 0) return setMsg('容量格式不正确。', 'warn');
    busy = true;
    try {
      await deps.adapter.updateUser(id, {quota_bytes: Math.round(mb * 1048576)});
      setMsg('容量已修改。', 'ok');
      await loadAdmin();
      await refreshMe();
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 管理员禁用或启用某个用户（需确认）。
  async function adminToggleStatus(id, status) {
    if (busy) return;
    const next = status === 'active' ? 'disabled' : 'active';
    if (!deps.confirmImpl(`确定${next === 'disabled' ? '禁用' : '启用'}该用户吗？`)) return;
    busy = true;
    try {
      await deps.adapter.updateUser(id, {status: next});
      setMsg(next === 'disabled' ? '用户已禁用。' : '用户已启用。', 'ok');
      await loadAdmin();
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 管理员生成邀请码：只在生成时显示一次明文，之后只能看到尾号。
  async function createInvite() {
    if (busy) return;
    const maxUses = parseInt((($('ciMaxUses') || {}).value || '1'), 10);
    const days = parseInt((($('ciDays') || {}).value || '7'), 10);
    busy = true;
    try {
      const res = await deps.adapter.createInvite({max_uses: maxUses, expires_days: isFinite(days) ? days : 7});
      lastInviteCode = (res.invite && res.invite.code) || '';
      if ($('cloudInviteResult')) $('cloudInviteResult').textContent = lastInviteCode ? `新邀请码：${lastInviteCode}（只显示这一次，请立即复制）` : '';
      setMsg('邀请码已生成。', 'ok');
      await loadAdmin();
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // 复制最近生成的邀请码到剪贴板。
  function copyInvite() {
    if (!lastInviteCode) return setMsg('还没有生成邀请码。', 'warn');
    const clip = global.navigator && global.navigator.clipboard;
    if (!clip || !clip.writeText) return setMsg(`请手动复制邀请码：${lastInviteCode}`, 'warn');
    clip.writeText(lastInviteCode).then(() => setMsg('邀请码已复制。', 'ok'))
      .catch(() => setMsg(`浏览器不允许自动复制，请手动复制：${lastInviteCode}`, 'warn'));
  }

  // 管理员吊销邀请码。
  async function revokeInvite(id) {
    if (busy) return;
    if (!deps.confirmImpl('确定吊销这个邀请码吗？已注册的账号不受影响。')) return;
    busy = true;
    try {
      await deps.adapter.revokeInvite(id);
      setMsg('邀请码已吊销。', 'ok');
      await loadAdmin();
    } catch (err) { handleActionError(err); } finally { busy = false; }
  }

  // data-c 按钮动作表：集中分发，避免把按钮 id 写得到处都是。
  const CLOUD_ACTIONS = {
    tab: btn => { authMode = btn.dataset.tab === 'register' ? 'register' : 'login'; renderAuthMode(); },
    auth: () => doAuth(),
    sync: () => runSync(),
    upload: () => runUpload(),
    download: () => runDownload(),
    logout: () => doLogout(),
    'self-rename': () => changeUsername(),
    'self-password': () => changePassword(),
    'admin-create-user': () => adminCreateUser(),
    'admin-reset': btn => adminResetPassword(btn.dataset.id),
    'admin-quota': btn => adminEditQuota(btn.dataset.id, btn.dataset.quota),
    'admin-toggle': btn => adminToggleStatus(btn.dataset.id, btn.dataset.status),
    'invite-create': () => createInvite(),
    'invite-copy': () => copyInvite(),
    'invite-revoke': btn => revokeInvite(btn.dataset.id),
  };

  // 只处理云端面板按钮与冲突弹窗按钮；其余点击交给页面主逻辑。
  function onDocumentClick(e) {
    const modal = $('cloudConflictModal');
    if (modal && !modal.hidden) {
      const cf = e.target.closest && e.target.closest('[data-cf]');
      if (cf) { e.preventDefault(); conflictAction(cf.dataset.cf); }
      else if (e.target === modal) conflictAction('cancel');
      return;
    }
    const btn = e.target.closest && e.target.closest('[data-c]');
    if (!btn || !deps) return;
    const handler = CLOUD_ACTIONS[btn.dataset.c];
    if (!handler) return;
    e.preventDefault();
    handler(btn);
  }

  // 初始化云端面板：显示折叠区、绑定事件并恢复登录态。
  function init(options) {
    deps = Object.assign({
      confirmImpl: m => global.confirm(m),
      promptImpl: (m, d) => global.prompt(m, d),
    }, options);
    const fold = $('cloudFold');
    if (!fold) return;
    fold.hidden = false;
    if (!listenerBound) {
      document.addEventListener('click', onDocumentClick);
      listenerBound = true;
    }
    renderAuthMode();
    if (me) {
      renderWho();
      renderQuota();
      ensureMetaForMe();
      renderSyncStatus();
    } else {
      restoreSession();
    }
  }

  // 切换科目或更换适配器后刷新面板：保留登录态，改用新科目的同步管理器并刷新状态。
  function refresh(options) {
    if (!deps) { init(options || {}); return; }
    deps = Object.assign({}, deps, options || {});
    if (!me) return;
    ensureMetaForMe();
    renderWho();
    renderQuota();
    renderSyncStatus();
  }

  // 返回当前登录账号的只读信息（用户名/角色），供备份导出等展示；不暴露密码、哈希或会话。
  function accountInfo() {
    if (!me) return null;
    return {username: me.username || '', role: me.role || 'user'};
  }

  // 暴露给宿主「立即备份」按钮：按 source 走同一套同步流程（冲突仍弹三选一）。
  function syncNow(source) { return runSync(source || 'record'); }

  global.QuizCloudUI = { init, refresh, conflictAction, handleRecordAction, accountInfo, syncNow };
})(typeof window !== 'undefined' ? window : globalThis);
