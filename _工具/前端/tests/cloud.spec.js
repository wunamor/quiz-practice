// 云同步回归：健康探测门禁、登录态、同步/冲突三选一、管理员操作、自动备份。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import CloudPanel from '../components/CloudPanel.vue';
import { getApiAdapter, setApiAdapter } from '../apis/index.js';
import { setupApp } from './helpers/harness.js';
import { whenIdle } from './helpers/quizTestProbes.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useCloudStore, resetCloudForTest } from '../stores/cloud.js';
import { useProgressStore } from '../stores/progress.js';
import { useUiStore } from '../stores/ui.js';
import { useExamStore } from '../stores/exam.js';
import { useSettingsStore } from '../stores/settings.js';
import { optionOrder } from '../utils/quiz.js';

let env = null;
let quiz = null;
let cloud = null;
let ui = null;

async function boot(opts) {
  env = setupApp(opts);
  quiz = useQuizStore();
  cloud = useCloudStore();
  ui = useUiStore();
  await quiz.bootstrap();
  await whenIdle();
}

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => {
  if (env) env.restore();
  resetQuizModuleForTest();
  resetCloudForTest();
  vi.useRealTimers();
});

describe('健康探测门禁', () => {
  it('health 不可用时隐藏云同步入口且不探测会话', async () => {
    await boot({ healthOk: false });
    expect(cloud.available).toBe(false);
    expect(env.api.calls.some(c => c.path.endsWith('/health'))).toBe(true);
    expect(env.api.calls.some(c => c.path.endsWith('/me'))).toBe(false);
    expect(quiz.pcCloudEntryVisible).toBe(false);
    expect(quiz.pcCloudNoteText).toBe('云同步暂不可用');
  });

  it('health 通过但未登录时只显示本地快照口径', async () => {
    await boot();
    expect(cloud.available).toBe(true);
    expect(cloud.me).toBeFalsy();
    expect(quiz.pcCloudEntryVisible).toBe(true);
    expect(cloud.syncInfo).toContain('仅本地自动快照');
    expect(quiz.syncNowAction()).toBe(false);
    expect(ui.toast.text).toContain('请先在「云同步（可选）」登录账号');
  });

  it('界面配置关掉 cloud 后入口隐藏并收起浮层', async () => {
    await boot({ uiConfig: { compact: false, modules: { cloud: false }, compactModules: {} } });
    expect(cloud.available).toBe(true);
    expect(quiz.pcCloudEntryVisible).toBe(false);
    expect(quiz.pcCloudNoteText).toBe('云同步已在界面显示中关闭');
    expect(quiz.openPcCloud()).toBe(false);
  });
});

describe('登录与同步', () => {
  beforeEach(async () => { await boot(); });

  it('登录写入账号信息并建立同步元数据', async () => {
    await cloud.doAuth('tester', 'password123');
    expect(cloud.me.username).toBe('tester');
    expect(cloud.quotaText).toContain('5 MB');
    const meta = cloud.getManager().readMeta();
    expect(meta.user).toBe('tester');
    expect(meta.userId).toBe(1);
    // 空记录登录时不算「有未上传改动」，保存后才会标脏
    expect(meta.dirty).toBe(false);
    expect(cloud.syncStatusText).toBe('尚未同步');
  });

  it('缺少参数时给表单提示而不发请求', async () => {
    const before = env.api.calls.length;
    await cloud.doAuth('', 'x');
    expect(cloud.authMsg).toContain('请填写用户名和密码');
    cloud.setAuthMode('register');
    await cloud.doAuth('name', 'password123', '');
    expect(cloud.authMsg).toContain('注册需要填写邀请码');
    expect(env.api.calls.length).toBe(before);
  });

  it('登录失败按错误码给可读文案', async () => {
    env.restore();
    await boot({ loginFails: true });
    await cloud.doAuth('tester', 'bad-pass');
    expect(cloud.authMsg).toBe('用户名或密码错误');
    expect(cloud.me).toBeFalsy();
  });

  it('首次同步上传，再次同步显示已是最新', async () => {
    await cloud.doAuth('tester', 'password123');
    // 空记录时同步不会上传
    await cloud.runSync();
    expect(cloud.msg).toContain('云端还没有记录');
    quiz.save();
    await cloud.runSync();
    expect(cloud.syncInfo).toContain('最近云备份');
    expect(cloud.syncInfo).not.toContain('待上传');
    await cloud.runSync();
    expect(cloud.msg).toContain('已是最新');
  });

  it('保存记录会把元数据标脏', async () => {
    await cloud.doAuth('tester', 'password123');
    await cloud.runSync();
    quiz.save();
    expect(cloud.getManager().readMeta().dirty).toBe(true);
    expect(cloud.syncStatusText).toContain('本地有未上传改动');
  });

  it('顶栏「记录备份」在已登录时改为同步而不是开弹窗', async () => {
    await cloud.doAuth('tester', 'password123');
    quiz.openRecordAction();
    expect(ui.modal).toBe('');
    expect(env.api.calls.some(c => c.path.endsWith('/records/test'))).toBe(true);
  });

  it('未登录时「记录备份」照常打开本地备份弹窗', () => {
    quiz.openRecordAction();
    expect(ui.modal).toBe('record');
  });

  it('下载覆盖本机后重建题库窗口并按新状态渲染', async () => {
    await cloud.doAuth('tester', 'password123');
    const mgr = cloud.getManager();
    mgr.ensureMeta('tester', true, 1);
    env.api.state.records.set('test', { version: 3, size_bytes: 40, state: { idx: 2, kw: '题目 12', attempts: { 12: { total: 1, wrong: 0 } }, right: { 12: 1 } } });
    cloud.me = Object.assign({}, cloud.me);
    const beforeLoads = env.api.methodOf('/questions').length;
    await cloud.runDownload();
    await whenIdle();
    expect(env.api.methodOf('/questions').length).toBeGreaterThan(beforeLoads);
    expect(quiz.st.kw).toBe('题目 12');
    expect(quiz.filters.kw).toBe('题目 12');
    expect(quiz.st.right[12]).toBe(1);
    expect(cloud.syncInfo).toContain('最近云备份');
  });
});

describe('冲突三选一', () => {
  beforeEach(async () => { await boot(); });

  async function makeConflict() {
    await cloud.doAuth('tester', 'password123');
    await cloud.runSync();
    // 云端被另一台设备更新，本机随后又有改动 → 同步进入冲突
    env.api.state.records.set('test', { version: 9, size_bytes: 80, state: { idx: 0, attempts: { 5: { total: 2, wrong: 1 } }, wrong: { 5: { pick: 'B', at: 9 } } } });
    quiz.save();
    await cloud.runSync();
    expect(cloud.pendingConflict).toBeTruthy();
  }

  it('同步冲突弹出三选一，取消不动本机', async () => {
    await makeConflict();
    expect(cloud.pendingConflictText).toContain('v9');
    await cloud.conflictAction('cancel');
    expect(cloud.pendingConflict).toBeFalsy();
    expect(cloud.msg).toContain('已取消同步');
  });

  it('云端覆盖本地', async () => {
    await makeConflict();
    const beforeLoads = env.api.methodOf('/questions').length;
    await cloud.conflictAction('cloud');
    await whenIdle();
    expect(env.api.methodOf('/questions').length).toBeGreaterThan(beforeLoads);
    expect(cloud.pendingConflict).toBeFalsy();
    expect(quiz.st.wrong[5]).toBeTruthy();
    expect(cloud.getManager().readMeta().version).toBe(9);
  });

  it('本地覆盖云端', async () => {
    await makeConflict();
    const local = JSON.parse(JSON.stringify(quiz.st));
    await cloud.conflictAction('local');
    const rec = env.api.state.records.get('test');
    expect(rec.version).toBe(10);
    expect(rec.state.attempts).toEqual(local.attempts);
  });

  it('按题合并保留两边答题进度', async () => {
    await makeConflict();
    const progress = useProgressStore();
    progress.recordAttempt(quiz.poolList[0], true, 'A');
    const mine = quiz.currentQuestion.id;
    const beforeLoads = env.api.methodOf('/questions').length;
    await cloud.conflictAction('merge');
    await whenIdle();
    expect(env.api.methodOf('/questions').length).toBeGreaterThan(beforeLoads);
    expect(quiz.st.wrong[5]).toBeTruthy();
    expect(quiz.st.right[mine]).toBe(1);
    expect(cloud.msg).toContain('已按题合并并上传');
  });

  it('冲突弹窗打开时阻塞题号跳转', async () => {
    await makeConflict();
    expect(quiz.openJumpModal()).toBe(false);
    cloud.closeConflict();
    expect(quiz.openJumpModal()).toBe(true);
  });
});

describe('账号设置与管理员', () => {
  beforeEach(async () => {
    await boot({ role: 'admin' });
    await cloud.doAuth('admin', 'password123');
  });

  it('改名后元数据跟随新用户名', async () => {
    const ok = await cloud.changeUsername('admin2');
    expect(ok).toBe(true);
    expect(cloud.me.username).toBe('admin2');
    expect(cloud.getManager().readMeta().user).toBe('admin2');
    expect(cloud.msg).toContain('下次登录请使用新用户名');
  });

  it('取消确认框时不改名', async () => {
    window.__setConfirm(false);
    expect(await cloud.changeUsername('admin2')).toBe(false);
    expect(cloud.me.username).toBe('admin');
  });

  it('改密码需要当前密码与新密码', async () => {
    expect(await cloud.changePassword('', '')).toBe(false);
    expect(cloud.msg).toContain('请填写当前密码和新密码');
    expect(await cloud.changePassword('current', 'newpass123')).toBe(true);
    expect(cloud.msg).toContain('密码已修改');
  });

  it('管理员可建用户、生成并复制邀请码、吊销邀请码', async () => {
    expect(cloud.users.length).toBe(0);
    expect(await cloud.adminCreateUser('stu01', 'passw0rd!', 10)).toBe(true);
    expect(cloud.users[0].username).toBe('stu01');
    expect(cloud.users[0].quota_bytes).toBe(10 * 1048576);
    await cloud.createInvite(2, 7);
    expect(cloud.lastInviteCode).toBe('INV123456');
    cloud.copyInvite();
    await Promise.resolve();
    await Promise.resolve();
    expect(cloud.msg).toContain('邀请码已复制');
    window.__setConfirm(true);
    await cloud.revokeInvite(cloud.invites[0].id);
    expect(cloud.msg).toContain('邀请码已吊销');
  });

  it('重置密码与改容量走 prompt', async () => {
    await cloud.adminCreateUser('stu02', 'passw0rd!', 5);
    window.__setPrompt('brandnewpass');
    await cloud.adminResetPassword(cloud.users[0].id);
    expect(cloud.msg).toContain('密码已重置');
    window.__setPrompt('12');
    await cloud.adminEditQuota(cloud.users[0].id, 5 * 1048576);
    expect(cloud.users[0].quota_bytes).toBe(12 * 1048576);
    window.__setConfirm(true);
    await cloud.adminToggleStatus(cloud.users[0].id, 'active');
    expect(cloud.users[0].status).toBe('disabled');
  });

  it('默认只查总数不加载全部用户，支持搜索与限量', async () => {
    expect(cloud.users.length).toBe(0);
    expect(cloud.usersTotalAll).toBe(0);
    for (let i = 1; i <= 12; i++) {
      await cloud.adminCreateUser(`stu_${String(i).padStart(2, '0')}`, 'passw0rd!', 5);
    }
    expect(cloud.usersTotalAll).toBe(12);
    cloud.clearAdminUserSearch();
    expect(cloud.users.length).toBe(0);
    expect(cloud.userSearchKw).toBe('');
    await cloud.searchAdminUsers('STU_');
    expect(cloud.usersTotal).toBe(12);
    expect(cloud.users.length).toBe(10);
    expect(cloud.usersHasMore).toBe(true);
    await cloud.searchAdminUsers('stu_03');
    expect(cloud.usersTotal).toBe(1);
    expect(cloud.users.length).toBe(1);
    expect(cloud.users[0].username).toBe('stu_03');
    expect(cloud.usersHasMore).toBe(false);
    const searchCall = env.api.calls.filter(c => c.path.endsWith('/admin/users') && c.method === 'GET').pop();
    expect(searchCall.query.kw).toBe('stu_03');
    expect(searchCall.query.limit).toBe('10');
  });

  it('兼容忽略 kw/limit 的旧版后端：前端兜底隐藏、筛选并限量', async () => {
    const legacyUsers = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1, username: `legacy_${String(i + 1).padStart(2, '0')}`, role: 'user',
      status: 'active', used_bytes: 0, quota_bytes: 5 * 1048576,
    }));
    const realAdapter = getApiAdapter();
    setApiAdapter(Object.assign({}, realAdapter, {
      listUsers: async () => ({ users: legacyUsers }),
      listInvites: async () => ({ invites: [] }),
    }));
    try {
      cloud.clearAdminUserSearch();
      await cloud.loadAdmin();
      expect(cloud.users.length).toBe(0);
      expect(cloud.usersTotalAll).toBe(12);
      await cloud.searchAdminUsers('LEGACY_');
      expect(cloud.usersTotal).toBe(12);
      expect(cloud.users.length).toBe(10);
      expect(cloud.usersHasMore).toBe(true);
      await cloud.searchAdminUsers('legacy_07');
      expect(cloud.usersTotal).toBe(1);
      expect(cloud.users[0].username).toBe('legacy_07');
      expect(cloud.usersHasMore).toBe(false);
    } finally {
      setApiAdapter(realAdapter);
    }
  });

  it('CloudPanel 搜索框默认隐藏用户列表，支持防抖搜索与清空', async () => {
    await cloud.adminCreateUser('alice_01', 'passw0rd!', 5);
    await cloud.adminCreateUser('bob_01', 'passw0rd!', 5);
    cloud.clearAdminUserSearch();
    const w = mount(CloudPanel);
    await nextTick();
    expect(w.findAll('#cloudUserList .cloud-user-card').length).toBe(0);
    expect(w.find('#cloudUserList').text()).toContain('共 2 位用户，输入用户名搜索查看');
    const input = w.find('#caUserSearch');
    await input.setValue('ali');
    vi.advanceTimersByTime(260);
    await whenIdle();
    await nextTick();
    expect(w.findAll('#cloudUserList .cloud-user-card').length).toBe(1);
    expect(w.find('#cloudUserList').text()).toContain('alice_01');
    await w.find('#caUserSearchClear').trigger('click');
    await nextTick();
    expect(w.findAll('#cloudUserList .cloud-user-card').length).toBe(0);
    expect(w.find('#caUserSearch').element.value).toBe('');
    w.unmount();
  });
});

describe('自动备份', () => {
  it('登录后按 st.sync 间隔挂定时器', async () => {
    await boot();
    await cloud.doAuth('tester', 'password123');
    expect(quiz.autoSync.on).toBe(true);
    expect(quiz.autoSync.owner).toBe('test');
    expect(cloud.autoSyncStateInfo().on).toBe(true);
  });

  it('关闭自动备份后定时器停掉且不上传', async () => {
    await boot();
    await cloud.doAuth('tester', 'password123');
    quiz.setAutoSync(false);
    expect(quiz.autoSync.on).toBe(false);
    expect(quiz.st.sync.auto).toBe(false);
    const uploaded = env.api.calls.filter(c => c.method === 'PUT' && c.path.endsWith('/records/test')).length;
    await quiz.triggerAutoSyncNow();
    expect(env.api.calls.filter(c => c.method === 'PUT' && c.path.endsWith('/records/test')).length).toBe(uploaded);
  });

  it('切科后旧定时器让位给新科目', async () => {
    env.restore();
    env = setupApp({ subjects: [
      { key: 'a', name: '科目甲', questionCount: 5 },
      { key: 'b', name: '科目乙', questionCount: 5 },
    ] });
    quiz = useQuizStore();
    cloud = useCloudStore();
    await quiz.bootstrap();
    await whenIdle();
    await cloud.doAuth('tester', 'password123');
    expect(quiz.autoSync.owner).toBe('a');
    quiz.switchSubject('b', { history: false });
    await whenIdle();
    expect(quiz.autoSync.owner).toBe('b');
    expect(quiz.activeKey).toBe('b');
  });

  it('关闭自动备份会同时停掉管理器内部定时器，到点不再上传', async () => {
    await boot();
    await cloud.doAuth('tester', 'password123');
    quiz.save();
    expect(cloud.getManager().readMeta().dirty).toBe(true);
    quiz.setAutoSync(false);
    const before = env.api.calls.filter(c => c.path.endsWith('/records/test')).length;
    await vi.advanceTimersByTimeAsync(31 * 60000);
    await whenIdle();
    expect(env.api.calls.filter(c => c.path.endsWith('/records/test')).length).toBe(before);
  });

  it('切科后旧科目管理器内部定时器已停，不再用旧科发请求', async () => {
    env.restore();
    env = setupApp({ subjects: [
      { key: 'a', name: '科目甲', questionCount: 5 },
      { key: 'b', name: '科目乙', questionCount: 5 },
    ] });
    quiz = useQuizStore();
    cloud = useCloudStore();
    ui = useUiStore();
    await quiz.bootstrap();
    await whenIdle();
    await cloud.doAuth('tester', 'password123');
    quiz.save();
    expect(cloud.getManager().readMeta().dirty).toBe(true);
    quiz.switchSubject('b', { history: false });
    await whenIdle();
    const before = env.api.calls.filter(c => c.path.includes('/records/a')).length;
    await vi.advanceTimersByTimeAsync(31 * 60000);
    await whenIdle();
    expect(env.api.calls.filter(c => c.path.includes('/records/a')).length).toBe(before);
  });

  it('自动同步冲突按题合并保持随机题号、题库窗口与题卡，不触发重载', async () => {
    await boot();
    await cloud.doAuth('tester', 'password123');
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    quiz.shuffle();
    await whenIdle();
    quiz.save();
    await cloud.runSync();
    expect(cloud.getManager().readMeta().version).toBe(1);
    quiz.st.idx = 6;
    quiz.syncView();
    const beforeId = quiz.currentQuestion.id;
    const beforeItems = quiz.bank.items.map(q => q.id);
    const beforeBox = quiz.boxView;
    const beforeLoads = env.api.methodOf('/questions').length;
    env.api.state.records.set('test', {
      version: 2, size_bytes: 80,
      state: {
        attempts: { 9: { total: 2, wrong: 1, lastWrongAt: 5, lastPick: 'B' } },
        wrong: { 9: { pick: 'B', at: 5 } },
        done: { 9: 0 },
      },
    });
    quiz.st.notes[55] = '本机草稿';
    quiz.save();
    expect(cloud.getManager().readMeta().dirty).toBe(true);
    await quiz.triggerAutoSyncNow();
    await whenIdle();
    expect(cloud.getManager().readMeta().version).toBe(3);
    expect(cloud.getManager().readMeta().dirty).toBe(false);
    expect(quiz.st.wrong[9]).toBeTruthy();
    expect(quiz.st.attempts[9].total).toBe(2);
    expect(quiz.st.notes[55]).toBe('本机草稿');
    expect(quiz.st.idx).toBe(6);
    expect(quiz.currentQuestion.id).toBe(beforeId);
    expect(quiz.bank.items.map(q => q.id)).toEqual(beforeItems);
    expect(quiz.bank.needReload).toBe(false);
    expect(quiz.filters.restoreLastIdPending).toBe(false);
    expect(quiz.boxView).toBe(beforeBox);
    expect(env.api.methodOf('/questions').length).toBe(beforeLoads);
    expect(ui.toast.text).toContain('自动备份：已按题合并并上传');
  });

  it('自动同步冲突合并保持进行中的模考状态与试卷题目', async () => {
    await boot({ subject: { exam: { single: 3, multi: 1, judge: 1 } } });
    await cloud.doAuth('tester', 'password123');
    quiz.requestModeSwitch('exam');
    await whenIdle();
    expect(quiz.st.mode).toBe('exam');
    const exam = quiz.st.exam;
    const ids = exam.ids.slice();
    const no = exam.no;
    const examQuestions = useExamStore().examQuestions;
    const examListIds = quiz.examList.map(q => q.id);
    const beforeBox = quiz.boxView;
    quiz.save();
    await cloud.runSync();
    env.api.state.records.set('test', {
      version: 2, size_bytes: 80,
      state: {
        attempts: { 9: { total: 1, wrong: 1, lastWrongAt: 5, lastPick: 'B' } },
        wrong: { 9: { pick: 'B', at: 5 } },
      },
    });
    quiz.st.notes[55] = '本机草稿';
    quiz.save();
    await quiz.triggerAutoSyncNow();
    await whenIdle();
    expect(quiz.st.mode).toBe('exam');
    expect(quiz.st.exam.ids).toEqual(ids);
    expect(quiz.st.exam.no).toBe(no);
    expect(quiz.st.exam.submit).toBe(false);
    expect(useExamStore().examQuestions).toBe(examQuestions);
    expect(quiz.examList.map(q => q.id)).toEqual(examListIds);
    expect(quiz.boxView).toBe(beforeBox);
    expect(quiz.st.wrong[9]).toBeTruthy();
  });

  it('自动合并带回 sync.auto=false 时停用自动备份定时器', async () => {
    await boot();
    await cloud.doAuth('tester', 'password123');
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    quiz.save();
    await cloud.runSync();
    env.api.state.records.set('test', {
      version: 2, size_bytes: 80,
      state: { sync: { auto: false, everyMin: 5, snaps: 10, syncAt: 999 } },
    });
    quiz.st.notes[55] = '本机';
    quiz.save();
    await quiz.triggerAutoSyncNow();
    await whenIdle();
    expect(quiz.st.sync.auto).toBe(false);
    expect(cloud.autoSync.on).toBe(false);
    quiz.save();
    const before = env.api.calls.filter(c => c.path.endsWith('/records/test')).length;
    await vi.advanceTimersByTimeAsync(31 * 60000);
    await whenIdle();
    expect(env.api.calls.filter(c => c.path.endsWith('/records/test')).length).toBe(before);
  });

  it('自动合并带回新 everyMin 时按新间隔重挂定时器', async () => {
    await boot();
    await cloud.doAuth('tester', 'password123');
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    quiz.save();
    await cloud.runSync();
    env.api.state.records.set('test', {
      version: 2, size_bytes: 80,
      state: { sync: { auto: true, everyMin: 15, snaps: 10, syncAt: 999 } },
    });
    quiz.st.notes[55] = '本机';
    quiz.save();
    await quiz.triggerAutoSyncNow();
    await whenIdle();
    expect(quiz.st.sync.everyMin).toBe(15);
    expect(cloud.autoSync.on).toBe(true);
    quiz.st.notes[56] = '再改';
    quiz.save();
    const puts = () => env.api.calls.filter(c => c.method === 'PUT').length;
    const before = puts();
    await vi.advanceTimersByTimeAsync(6 * 60000);
    await whenIdle();
    expect(puts()).toBe(before);
    await vi.advanceTimersByTimeAsync(9 * 60000 + 1000);
    await whenIdle();
    expect(puts()).toBe(before + 1);
  });

  it('自动合并带回远端 st.ui 时立即同步界面显隐且不重绘题卡', async () => {
    await boot();
    await cloud.doAuth('tester', 'password123');
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    quiz.save();
    await cloud.runSync();
    const beforeBox = quiz.boxView;
    expect(document.body.getAttribute('data-ui-hide') || '').not.toContain('stat');
    env.api.state.records.set('test', {
      version: 2, size_bytes: 80,
      state: { ui: { compact: false, modules: { stat: false }, updatedAt: 9999 } },
    });
    quiz.st.notes[55] = '本机';
    quiz.save();
    await quiz.triggerAutoSyncNow();
    await whenIdle();
    expect(quiz.effectiveUi.modules.stat).toBe(false);
    expect(document.body.getAttribute('data-ui-hide') || '').toContain('stat');
    expect(quiz.boxView).toBe(beforeBox);
  });
});

describe('前后台切换自动备份与选项开关云合并', () => {
  async function loginAndSync() {
    await boot();
    await cloud.doAuth('tester', 'password123');
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    quiz.save();
    await cloud.runSync();
  }
  const puts = () => env.api.calls.filter(c => c.method === 'PUT').length;

  it('切后台 pagehide 会取消草稿防抖并立即落盘快照；未到 nextSyncAt 不上传，到期后才同步', async () => {
    await loginAndSync();
    expect(puts()).toBeGreaterThan(0);
    const beforePuts = puts();
    const beforeSnaps = quiz.active.snaps.list().length;
    quiz.saveNoteDraft(1, '手机后台草稿');
    await quiz.triggerAutoSyncOnLeave();
    await whenIdle();
    expect(JSON.parse(localStorage.getItem('xxtquiz::test')).notes['1']).toBe('手机后台草稿');
    expect(quiz.active.snaps.list().length).toBeGreaterThan(beforeSnaps);
    // 刚同步完 nextSyncAt 仍在未来：不重复 PUT。
    expect(puts()).toBe(beforePuts);
    expect(cloud.getManager().readMeta().dirty).toBe(true);
    // 推进到 nextSyncAt 到期后再切后台，立即上传并清空 dirty。
    await vi.advanceTimersByTimeAsync(5 * 60000 + 100);
    await quiz.triggerAutoSyncOnLeave();
    await whenIdle();
    expect(puts()).toBe(beforePuts + 1);
    const rec = env.api.state.records.get('test');
    expect(rec.version).toBe(2);
    expect(rec.state.notes['1']).toBe('手机后台草稿');
    expect(cloud.getManager().readMeta().dirty).toBe(false);
    // 草稿防抖已被取消：时间推进不再补发一次保存/上传。
    await vi.advanceTimersByTimeAsync(1000);
    await whenIdle();
    expect(puts()).toBe(beforePuts + 1);
    expect(cloud.getManager().readMeta().dirty).toBe(false);
  });

  it('未登录时切后台只落盘并写本地快照，不上传云端', async () => {
    await boot();
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    const beforePuts = puts();
    const beforeSnaps = quiz.active.snaps.list().length;
    quiz.saveNoteDraft(1, '未登录草稿');
    await quiz.triggerAutoSyncOnLeave();
    await whenIdle();
    expect(JSON.parse(localStorage.getItem('xxtquiz::test')).notes['1']).toBe('未登录草稿');
    expect(quiz.active.snaps.list().length).toBeGreaterThan(beforeSnaps);
    expect(puts()).toBe(beforePuts);
  });

  it('关闭自动备份后前后台切换只落盘/快照，不触发云端同步', async () => {
    await loginAndSync();
    quiz.setAutoSync(false);
    await whenIdle();
    const beforePuts = puts();
    const beforeSnaps = quiz.active.snaps.list().length;
    quiz.saveNoteDraft(1, '关闭自动备份草稿');
    await quiz.triggerAutoSyncOnLeave();
    await quiz.triggerAutoSyncOnResume();
    await whenIdle();
    expect(JSON.parse(localStorage.getItem('xxtquiz::test')).notes['1']).toBe('关闭自动备份草稿');
    expect(quiz.active.snaps.list().length).toBeGreaterThan(beforeSnaps);
    expect(puts()).toBe(beforePuts);
  });

  it('前后台切换严格遵守 nextSyncAt：未到期不上传，到期后可同步', async () => {
    await loginAndSync();
    const base = puts();
    // 模拟已到期，触发第一次同步。
    cloud.getManager().setNextSyncAt(Date.now() - 1000);
    quiz.st.notes[1] = '第一次';
    quiz.save();
    await quiz.triggerAutoSyncOnLeave();
    await whenIdle();
    expect(puts()).toBe(base + 1);
    // 刚同步完，nextSyncAt 已推进到 5 分钟后：即便超过 10 秒切回/切走也不重复上传。
    quiz.st.notes[1] = '第二次';
    quiz.save();
    await vi.advanceTimersByTimeAsync(15000);
    await quiz.triggerAutoSyncOnResume();
    await quiz.triggerAutoSyncOnLeave();
    await whenIdle();
    expect(puts()).toBe(base + 1);
    expect(JSON.parse(localStorage.getItem('xxtquiz::test')).notes['1']).toBe('第二次');
    // 推进到 nextSyncAt 到期后再切回前台，触发第二次同步。
    await vi.advanceTimersByTimeAsync(5 * 60000);
    await quiz.triggerAutoSyncOnResume();
    await whenIdle();
    expect(puts()).toBe(base + 2);
    expect(env.api.state.records.get('test').state.notes['1']).toBe('第二次');
  });

  it('离开与恢复并发触发时防重锁只发一轮同步', async () => {
    await loginAndSync();
    const base = puts();
    cloud.getManager().setNextSyncAt(Date.now() - 1000);
    quiz.st.notes[1] = '并发';
    quiz.save();
    const p1 = quiz.triggerAutoSyncOnLeave();
    const p2 = quiz.triggerAutoSyncOnResume();
    await Promise.all([p1, p2]);
    await whenIdle();
    expect(puts()).toBe(base + 1);
  });

  it('自动合并带回远端 opts.shuffleOptions=false 时关闭乱序并立即按原序重绘题卡', async () => {
    await loginAndSync();
    const beforeBox = quiz.boxView;
    const q = quiz.currentQuestion;
    expect(q.id).toBe(1);
    expect(optionOrder(q, 'test')).not.toEqual(['A', 'B', 'C', 'D']);
    expect(beforeBox.options.map(o => o.canon)).not.toEqual(['A', 'B', 'C', 'D']);
    env.api.state.records.set('test', {
      version: 2, size_bytes: 80,
      state: {
        opts: { shuffleOptions: false, dropWrongOnCorrect: true, answerMode: 'lenient', optsAt: 9999 },
      },
    });
    quiz.st.notes[55] = '本机';
    quiz.save();
    await quiz.triggerAutoSyncNow();
    await whenIdle();
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(quiz.st.notes[55]).toBe('本机');
    expect(optionOrder(q, 'test')).toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView).not.toBe(beforeBox);
  });

  it('全局共用配置独立同步到 /records/global-settings 并跨科/跨端生效', async () => {
    env.restore();
    env = setupApp({ subjects: [
      { key: 'a', name: '科目甲', questionCount: 5 },
      { key: 'b', name: '科目乙', questionCount: 5 },
    ] });
    quiz = useQuizStore();
    cloud = useCloudStore();
    await quiz.bootstrap();
    await whenIdle();
    await cloud.doAuth('tester', 'password123');
    // 预设云端已有另一台设备写入的全局配置
    env.api.state.records.set('global-settings', {
      version: 2,
      size_bytes: 120,
      state: {
        version: 1,
        opts: { dropWrongOnCorrect: false, answerMode: 'strict', shuffleOptions: false, optsAt: Date.now() + 10000 },
        sync: { auto: true, everyMin: 15, snaps: 10, syncAt: Date.now() + 10000 },
        ui: { compact: false, modules: { shortcutHint: false }, updatedAt: Date.now() + 10000 },
        uiAt: Date.now() + 10000,
        modeTipDismissed: true,
        modeTipAt: Date.now() + 10000,
        shortcutHelpDismissed: true,
        shortcutHelpAt: Date.now() + 10000,
      },
    });
    await cloud.runSync();
    await whenIdle();
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(quiz.st.opts.dropWrongOnCorrect).toBe(false);
    expect(quiz.st.opts.answerMode).toBe('strict');
    expect(quiz.st.sync.everyMin).toBe(15);
    expect(quiz.st.ui.modules.shortcutHint).toBe(false);
    expect(quiz.st.modeTipDismissed).toBe(true);
    expect(useSettingsStore().data.shortcutHelpDismissed).toBe(true);
    // 切到另一科目，立即共用同一份全局配置
    quiz.switchSubject('b', { history: false });
    await whenIdle();
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(quiz.st.opts.answerMode).toBe('strict');
    expect(quiz.st.sync.everyMin).toBe(15);
    expect(quiz.st.ui.modules.shortcutHint).toBe(false);
    expect(quiz.st.modeTipDismissed).toBe(true);
    // 恢复默认界面配置时记录 uiAt，防止旧云端覆盖重置
    quiz.resetUi();
    expect(quiz.st.ui).toBeNull();
    await vi.advanceTimersByTimeAsync(900);
    await whenIdle();
    const remote = env.api.state.records.get('global-settings');
    expect(remote.state.ui).toBeNull();
    expect(remote.state.uiAt).toBeGreaterThan(0);
  });

  it('localStorage nextSyncAt 已过期且有改动时重新挂载会立即补传', async () => {
    await loginAndSync();
    const base = puts();
    quiz.st.notes[1] = '超期草稿';
    quiz.save();
    cloud.getManager().setNextSyncAt(Date.now() - 1000);
    cloud.applyAutoSync();
    await vi.advanceTimersByTimeAsync(50);
    await whenIdle();
    expect(puts()).toBe(base + 1);
    expect(cloud.getManager().readMeta().dirty).toBe(false);
    expect(cloud.getManager().readMeta().nextSyncAt).toBeGreaterThan(Date.now());
  });

  it('localStorage nextSyncAt 未到期时重挂只等待剩余时间而不重置整周期', async () => {
    await loginAndSync();
    const base = puts();
    quiz.st.notes[1] = '剩余时间草稿';
    quiz.save();
    cloud.getManager().setNextSyncAt(Date.now() + 20 * 1000);
    cloud.applyAutoSync();
    await vi.advanceTimersByTimeAsync(15 * 1000);
    await whenIdle();
    expect(puts()).toBe(base);
    await vi.advanceTimersByTimeAsync(6 * 1000);
    await whenIdle();
    expect(puts()).toBe(base + 1);
    expect(cloud.getManager().readMeta().dirty).toBe(false);
  });

  it('其他标签页推进 nextSyncAt 后本页定时器跳过重复上传', async () => {
    await loginAndSync();
    const base = puts();
    quiz.st.notes[1] = '多标签草稿';
    quiz.save();
    cloud.getManager().setNextSyncAt(Date.now() + 10 * 1000);
    cloud.applyAutoSync();
    // 模拟另一标签页在到点前抢先同步并推进了 nextSyncAt（这里先直接改 localStorage）
    const meta = cloud.getManager().readMeta();
    meta.nextSyncAt = Date.now() + 4 * 60000;
    localStorage.setItem(cloud.getManager().metaKey, JSON.stringify(meta));
    await vi.advanceTimersByTimeAsync(12 * 1000);
    await whenIdle();
    expect(puts()).toBe(base);
  });
});
