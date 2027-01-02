// 组件装配回归：挂载 QuizView 后检查 DOM 结构、事件委托、快捷键与抽屉/弹窗开合。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createRouter, createMemoryHistory } from 'vue-router';
import QuizView from '../views/QuizView.vue';
import { setupApp } from './helpers/harness.js';
import { makeQuestion } from './helpers/fakeApi.js';
import { whenIdle } from './helpers/quizTestProbes.js';
import { installWindowApi, removeWindowApi } from './helpers/windowApi.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';
import { useFiltersStore } from '../stores/filters.js';
import { useProgressStore } from '../stores/progress.js';
import { useBackupStore } from '../stores/backup.js';
import { resetCloudForTest, useCloudStore } from '../stores/cloud.js';
import { useSettingsStore } from '../stores/settings.js';
import { GLOBAL_SETTINGS_LS_KEY } from '../utils/constants.js';
import * as speechMod from '../utils/speech.js';

let env = null;
let wrapper = null;

function makeRouter() {
  return createRouter({
    history: createMemoryHistory('/quiz/'),
    routes: [{ path: '/:preset?', name: 'quiz', component: QuizView }],
  });
}

async function mountView(route = '/', opts = {}) {
  if (!opts.autoHelp && localStorage.getItem(GLOBAL_SETTINGS_LS_KEY) === null) {
    localStorage.setItem(GLOBAL_SETTINGS_LS_KEY, JSON.stringify({
      version: 1, shortcutHelpDismissed: true, shortcutHelpAt: 1,
    }));
  }
  setActivePinia(createPinia());
  // 兼容旧调试接口：测试挂载前安装 window.__api（生产 QuizView 不再暴露）。
  installWindowApi();
  const router = makeRouter();
  await router.push(route);
  await router.isReady();
  const app = mount(QuizView, { attachTo: document.body, global: { plugins: [router] } });
  const quiz = useQuizStore();
  await nextTick();
  await whenIdle();
  return { app, quiz, router };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  env = setupApp();
});

afterEach(async () => {
  if (wrapper) { wrapper.unmount(); wrapper = null; }
  removeWindowApi();
  document.body.innerHTML = '';
  document.body.className = '';
  document.body.removeAttribute('data-ui-hide');
  resetQuizModuleForTest();
  resetCloudForTest();
  env.restore();
  vi.useRealTimers();
});

describe('页面骨架', () => {
  it('渲染旧模板同款的 DOM 结构与 id', async () => {
    const r = await mountView();
    wrapper = r.app;
    const el = s => document.querySelector(s);
    expect(el('header .topbar')).toBeTruthy();
    expect(el('#appTitle').textContent).toBe('测试科目 · 期末刷题');
    expect(el('#subject')).toBeTruthy();
    expect(el('#subjectWrap')).toBeTruthy();
    expect(el('#filterBar .filter-summary')).toBeTruthy();
    expect(el('#settingsPanel').className).toContain('settings-panel');
    // 设置区必须是 #settingsPanel 的直接子元素（display:contents 的网格依赖这一点）
    expect(el('#settingsPanel > .search-wrap')).toBeTruthy();
    expect(el('#settingsPanel > .save-wrap')).toBeTruthy();
    expect(el('#settingsPanel > .panel-filter-bar')).toBeTruthy();
    expect(el('#settingsPanel > #filterFold')).toBeTruthy();
    expect(el('#settingsPanel > #cloudFold')).toBeNull();
    expect(el('#recordModal #cloudFold')).toBeTruthy();
    expect(el('#recordModal [data-w="export"]')).toBeTruthy();
    expect(el('#recordModal [data-w="clear"]')).toBeTruthy();
    expect(el('#settingsPanel > #stat')).toBeTruthy();
    expect(el('#settingsPanel > .hint#hint')).toBeTruthy();
    expect(el('header .prog > #prog')).toBeTruthy();
    expect(el('main > #context')).toBeTruthy();
    expect(el('main > #box .card')).toBeTruthy();
    expect(el('#cloudToast')).toBeTruthy();
    expect(el('#panelMask')).toBeTruthy();
    ['#modeModal', '#helpModal', '#statsModal', '#jumpModal', '#recordModal', '#resetModal', '#uiModal', '#cloudConflictModal']
      .forEach(id => expect(el(id)).toBeTruthy());
    expect(el('#modeModal').hidden).toBe(true);
    r.router;
  });

  it('首屏默认背题模式：答案直接可见', async () => {
    wrapper = (await mountView()).app;
    const quiz = useQuizStore();
    expect(quiz.st.mode).toBe('mem');
    expect(document.querySelector('#box .opt.readonly')).toBeTruthy();
    expect(document.querySelector('#box .ans').style.display).toBe('block');
    expect(document.querySelector('#box [data-a="reveal"]')).toBeNull();
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.boxView.mem).toBe(true);
  });

  it('路由预设切到刷题模式', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = useQuizStore();
    expect(quiz.st.mode).toBe('quiz');
    expect(document.querySelector('#box [data-a="reveal"]')).toBeTruthy();
  });

  it('测试 helper 安装并清理 window.__api 兼容接口', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    expect(window.__api).toBeTruthy();
    expect(window.__api.subjectKey()).toBe('test');
    expect(window.__api.bank().length).toBeGreaterThan(0);
    expect(window.__api.boxView().kind).toBe('question');
    expect(document.querySelector('#box .card')).toBeTruthy();
    expect(window.__api.pointGroups().groups.length).toBeGreaterThan(0);
    expect(window.__api.stores.quiz).toBe(r.quiz);
    removeWindowApi();
    expect(window.__api).toBeUndefined();
  });
});

describe('题卡交互委托', () => {
  it('点击选项即判分并更新 DOM', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const q = quiz.currentQuestion;
    const disp = quiz.displayOptionsOf(q).find(o => o.canon === q.options[0].key);
    await document.querySelector('#box .opt[data-k="' + disp.key + '"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(quiz.filters.verdict.ok).toBe(true);
    expect(document.querySelector('#box .verdict.ok')).toBeTruthy();
    expect(document.querySelector('#box .opt.right')).toBeTruthy();
  });

  it('点击题号按钮打开跳转弹窗并在点空白时关闭', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const ui = useUiStore();
    await document.querySelector('#box .qpos-btn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    await whenIdle();
    await nextTick();
    expect(ui.modal).toBe('jump');
    expect(document.querySelector('#jumpModal').hidden).toBe(false);
    expect(document.querySelector('#jumpGrid .jump-item')).toBeTruthy();
    // 题型胶囊、图例与网格都由 Vue 模板渲染（不再走 v-html 字符串）。
    const shortPill = document.querySelector('#jumpTypes .jump-type-pill[data-jt="short"]');
    expect(shortPill).toBeTruthy();
    expect(shortPill.getAttribute('aria-pressed')).toBe('false');
    expect(shortPill.title).toContain('共 2 题');
    expect(document.querySelector('#jumpLegend .jdot.todo')).toBeTruthy();
    const first = document.querySelector('#jumpGrid .jump-item');
    expect(first.dataset.jumpIdx).toBe('0');
    expect(first.dataset.jumpId).toBe('1');
    expect(first.classList.contains('is-todo')).toBe(true);
    expect(first.classList.contains('is-current')).toBe(true);
    expect(first.getAttribute('aria-current')).toBe('true');
    expect(first.getAttribute('aria-label')).toBe('第 1 题，未做，当前题');
    expect(document.getElementById('jumpPager').hidden).toBe(true);
    const mask = document.querySelector('#jumpModal');
    mask.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('');
  });

  it('题型胶囊过滤网格并同步 aria-pressed 与当前题状态', async () => {
    wrapper = (await mountView('/practice')).app;
    const quiz = useQuizStore();
    quiz.openJumpModal();
    await whenIdle();
    await nextTick();
    document.querySelector('#jumpTypes .jump-type-pill[data-jt="short"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(quiz.jump.types).toEqual(['short']);
    const pressed = document.querySelector('#jumpTypes .jump-type-pill[data-jt="short"]');
    expect(pressed.getAttribute('aria-pressed')).toBe('true');
    expect(pressed.title).toContain('点击取消');
    const items = Array.from(document.querySelectorAll('#jumpGrid .jump-item'));
    expect(items.map(b => b.dataset.jumpIdx)).toEqual(['3', '4']);
    expect(items.map(b => b.dataset.jumpId)).toEqual(['4', '5']);
    expect(quiz.st.types).toEqual([]);
    // 再次点击取消过滤，恢复整屏题号。
    pressed.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(quiz.jump.types).toEqual([]);
    expect(document.querySelectorAll('#jumpGrid .jump-item').length).toBe(70);
  });

  it('分页、定位与点击题号跳转都由模板事件绑定驱动', async () => {
    env.restore();
    env = setupApp({ questions: Array.from({ length: 120 }, (_, i) => makeQuestion(i + 1)) });
    wrapper = (await mountView('/practice')).app;
    const quiz = useQuizStore();
    const ui = useUiStore();
    quiz.openJumpModal();
    await whenIdle();
    await nextTick();
    const pager = document.getElementById('jumpPager');
    expect(pager.hidden).toBe(false);
    expect(pager.querySelector('.jump-page-note').textContent).toContain('第 1 / 2 屏');
    expect(pager.querySelector('[data-jp="prev"]').disabled).toBe(true);
    expect(document.querySelectorAll('#jumpGrid .jump-item').length).toBe(100);
    // 下一页 → 第 2 屏从 101 号开始。
    pager.querySelector('[data-jp="next"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(document.querySelector('#jumpPager .jump-page-note').textContent).toContain('第 2 / 2 屏');
    expect(document.querySelector('#jumpPager [data-jp="next"]').disabled).toBe(true);
    expect(document.querySelectorAll('#jumpGrid .jump-item').length).toBe(20);
    expect(document.querySelector('#jumpGrid .jump-item').dataset.jumpIdx).toBe('100');
    // 上一页回到第 1 屏。
    document.querySelector('#jumpPager [data-jp="prev"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(quiz.jump.page).toBe(0);
    // 输入框 + 定位按钮：翻到 105 号所在第 2 屏。
    document.getElementById('jumpGoto').value = '105';
    document.querySelector('#jumpPager [data-jp="goto"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(quiz.jump.page).toBe(1);
    expect(document.querySelector('#jumpGrid .jump-item').dataset.jumpIdx).toBe('100');
    // 定位回第 1 屏后点击第 6 题（idx=5）应真正跳转并关闭弹窗。
    document.getElementById('jumpGoto').value = '5';
    document.querySelector('#jumpPager [data-jp="goto"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(quiz.jump.page).toBe(0);
    document.querySelector('#jumpGrid .jump-item[data-jump-idx="5"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await whenIdle();
    await nextTick();
    expect(ui.modal).toBe('');
    expect(quiz.currentQuestion.id).toBe(6);
    expect(quiz.posNum).toBe(6);
  });

  it('草稿输入落盘但不重绘（光标不被打断）', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.setKeyword('填空');
    await whenIdle();
    const ta = document.querySelector('#box textarea[data-note]');
    expect(ta).toBeTruthy();
    const html = document.querySelector('#box').innerHTML;
    ta.value = 'communicative';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(quiz.st.notes[quiz.currentQuestion.id]).toBe('communicative');
    // 输入不触发重绘：textarea 节点仍是同一个，草稿内容不会被快照覆盖
    expect(document.querySelector('#box textarea[data-note]')).toBe(ta);
    expect(document.querySelector('#box textarea[data-note]').value).toBe('communicative');
    expect(html).toContain('textarea');
  });

  it('填空题换题自动聚焦，Esc 退出聚焦', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.setKeyword('填空');
    await whenIdle();
    await nextTick();
    const ta = document.querySelector('#box textarea[data-note]');
    expect(document.activeElement).toBe(ta);
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(document.activeElement).not.toBe(ta);
  });

  it('填空题按 Enter 判题或显示答案后自动失焦，再按 Enter 直接进入下一题', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.setShortAnswerCheckMode('loose');
    // 默认题库 id=4 为填空、id=5 为简答，切到全部题 pool 后可严格验证翻到下一题
    quiz.st.idx = 3;
    quiz.syncView();
    await whenIdle();
    await nextTick();
    expect(quiz.currentQuestion.id).toBe(4);
    const ta1 = document.querySelector('#box textarea[data-note]');
    ta1.focus();
    ta1.value = 'wrong-answer';
    ta1.dispatchEvent(new Event('input', { bubbles: true }));
    ta1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    expect(quiz.filters.verdict.id).toBe(4);
    expect(quiz.filters.verdict.ok).toBe(false);
    expect(document.activeElement).not.toBe(ta1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    expect(quiz.currentQuestion.id).toBe(5);

    // 回到 id=4（重做清理后为空草稿）：Enter 显示答案并失焦，再按全局 Enter 直接翻到 id=5
    quiz.st.idx = 3;
    quiz.syncView();
    await nextTick();
    expect(quiz.currentQuestion.id).toBe(4);
    const ta2 = document.querySelector('#box textarea[data-note]');
    ta2.focus();
    ta2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    expect(quiz.st.revealed[4]).toBe(1);
    expect(quiz.filters.verdict).toBeNull();
    expect(document.activeElement).not.toBe(ta2);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    expect(quiz.currentQuestion.id).toBe(5);
  });
});

describe('快捷键', () => {
  function press(key, opts) {
    document.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key, bubbles: true }, opts || {})));
  }

  it('方向键翻题、Enter 判定、Ctrl+Enter 显隐答案', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const first = quiz.currentQuestion.id;
    press('ArrowRight');
    expect(quiz.currentQuestion.id).not.toBe(first);
    press('ArrowLeft');
    expect(quiz.currentQuestion.id).toBe(first);
    const q = quiz.currentQuestion;
    const disp = quiz.displayOptionsOf(q).find(o => o.canon !== q.options[0].key);
    press(disp.key.toLowerCase());
    expect(quiz.filters.verdict.ok).toBe(false);
    press('Enter');
    expect(quiz.st.idx).toBe(1);
    const q2 = quiz.currentQuestion;
    // Ctrl+Enter：第一次显示答案，第二次临时隐藏，第三次再显示
    press('Enter', { ctrlKey: true });
    expect(quiz.st.revealed[q2.id]).toBe(1);
    expect(quiz.filters.answerHiddenId).toBe(0);
    press('Enter', { ctrlKey: true });
    expect(quiz.filters.answerHiddenId).toBe(q2.id);
    press('Enter', { ctrlKey: true });
    expect(quiz.filters.answerHiddenId).toBe(0);
  });

  it('S 加入错题集、C/X 自评（无选项题）、? 打开帮助、Esc 关闭', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const ui = useUiStore();
    const q = quiz.currentQuestion;
    press('s');
    expect(quiz.st.wrong[q.id]).toBeTruthy();
    press('s');
    expect(quiz.st.wrong[q.id]).toBeFalsy();
    expect(quiz.st.right[q.id]).toBe(1);
    quiz.setKeyword('简答');
    await whenIdle();
    const short = quiz.currentQuestion;
    quiz.reveal(short);
    press('c');
    expect(quiz.st.right[short.id]).toBe(1);
    quiz.setKeyword('填空');
    await whenIdle();
    const blank = quiz.currentQuestion;
    quiz.reveal(blank);
    press('x');
    expect(quiz.st.wrong[blank.id]).toBeTruthy();
    press('?');
    expect(ui.modal).toBe('help');
    press('Escape');
    expect(ui.modal).toBe('');
  });

  it('填空题在全局按 Space 时按草稿提交，不再只是显示答案', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.setShortAnswerCheckMode('loose');
    quiz.setKeyword('填空');
    await whenIdle();
    const ta = document.querySelector('#box textarea[data-note]');
    ta.value = 'communicative';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.blur();
    press(' ');
    expect(quiz.filters.verdict.ok).toBe(true);
    expect(quiz.st.revealed[quiz.currentQuestion.id]).toBe(1);
  });

  it('输入框里打字不触发快捷键', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const before = quiz.st.idx;
    const input = document.getElementById('kw');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
    expect(quiz.st.idx).toBe(before);
    expect(Object.keys(quiz.st.wrong).length).toBe(0);
    // 草稿框里的 Shift+Enter 保留换行，不判题也不翻题
    quiz.setKeyword('简答');
    await whenIdle();
    const ta = document.querySelector('#box textarea[data-note]');
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    expect(quiz.filters.verdict).toBeFalsy();
  });

  it('弹窗打开时暂停答题快捷键', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.openHelp();
    const before = quiz.st.idx;
    press('ArrowRight');
    expect(quiz.st.idx).toBe(before);
  });
});

describe('抽屉与浮层', () => {
  it('窄屏打开设置抽屉并锁滚动，Esc 关闭', async () => {
    window.__setMediaMatches('(max-width: 760px)', true);
    const r = await mountView();
    wrapper = r.app;
    const ui = useUiStore();
    const filters = useFiltersStore();
    const ui2 = ui;
    document.getElementById('panelToggle').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui2.panelOpen).toBe(true);
    expect(document.body.classList.contains('panel-open')).toBe(true);
    expect(document.getElementById('settingsPanel').classList.contains('open')).toBe(true);
    expect(document.getElementById('panelMask').hidden).toBe(false);
    expect(document.activeElement).toBe(document.getElementById('panelClose'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(ui2.panelOpen).toBe(false);
    expect(document.body.classList.contains('panel-open')).toBe(false);
    expect(filters.filterOpen).toBe(false);
  });

  it('窄屏在弹窗打开时不叠放抽屉', async () => {
    window.__setMediaMatches('(max-width: 760px)', true);
    const r = await mountView();
    wrapper = r.app;
    const quiz = r.quiz;
    const ui = useUiStore();
    quiz.openRecordModal();
    expect(quiz.openPanel()).toBe(false);
    expect(ui.panelOpen).toBe(false);
  });

  it('宽屏设置菜单可开可关，点外部关闭', async () => {
    const r = await mountView();
    wrapper = r.app;
    const ui = useUiStore();
    document.getElementById('pcSettingsBtn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.pcSettingsOpen).toBe(true);
    expect(document.getElementById('pcSettingsMenu').hidden).toBe(false);
    document.getElementById('box').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.pcSettingsOpen).toBe(false);
    // 桌面设置菜单新增「本地导出 / 导入」，点击后收起菜单并直接打开备份弹窗。
    document.getElementById('pcSettingsBtn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    document.getElementById('pcRecordEntry').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.pcSettingsOpen).toBe(false);
    expect(ui.modal).toBe('record');
    expect(document.getElementById('recordModal').hidden).toBe(false);
  });

  it('备份与同步弹窗内嵌云同步账号管理，PC 与移动端不再跳转外层浮层', async () => {
    const r = await mountView();
    wrapper = r.app;
    const quiz = r.quiz;
    const ui = useUiStore();
    quiz.applyUiDom();
    document.getElementById('pcSettingsBtn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    document.getElementById('pcRecordEntry').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('record');
    const fold = document.getElementById('cloudFold');
    expect(fold.classList.contains('cloud-fold-embedded')).toBe(true);
    expect(fold.style.display).toBe('none');
    document.getElementById('recordCloudEntry').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('record');
    expect(ui.pcCloudOpen).toBe(false);
    expect(fold.style.display).not.toBe('none');
    const authBox = document.getElementById('cloudAuthBox');
    expect(authBox.querySelector('.el-tabs')).toBeTruthy();
    expect(authBox.querySelector('#cloudAuthBtn').classList.contains('el-button')).toBe(true);
    document.getElementById('recordCloudEntry').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(fold.style.display).toBe('none');
  });
});

describe('统计与记录弹窗', () => {
  it('统计按钮开弹窗并渲染章节卡', async () => {
    const r = await mountView();
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.applyModeSwitch('quiz');
    await whenIdle();
    useProgressStore().recordAttempt(quiz.currentQuestion, true, 'A');
    quiz.st.chapter = 'c01';
    document.getElementById('statsBtn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(document.getElementById('statsModal').hidden).toBe(false);
    const body = document.getElementById('statsBody');
    expect(body.querySelectorAll('.stats-ov').length).toBe(5);
    expect(body.querySelector('.stats-overview').textContent).toContain('总题数');
    expect(body.querySelector('.chapter-stats-head').textContent).toContain('按章节正确率');
    const c01 = body.querySelector('.chapter-stat[data-chapter="c01"]');
    expect(c01).toBeTruthy();
    expect(c01.classList.contains('active')).toBe(true);
    expect(c01.dataset.total).toBe('68');
    expect(c01.dataset.practiced).toBe('1');
    expect(c01.dataset.correct).toBe('1');
    expect(c01.dataset.rate).toBe('100');
    expect(c01.querySelector('.cs-name').textContent).toBe('第一章');
    expect(c01.querySelector('.cs-num').textContent).toContain('共 68 题 · 已练 1 · 做对 1');
    expect(c01.querySelector('.cs-rate').classList.contains('none')).toBe(false);
    expect(c01.querySelector('.cs-rate').textContent).toBe('100%');
    const c02 = body.querySelector('.chapter-stat[data-chapter="c02"]');
    expect(c02.classList.contains('active')).toBe(false);
    expect(c02.dataset.rate).toBe('');
    expect(c02.querySelector('.cs-rate').classList.contains('none')).toBe(true);
    expect(c02.querySelector('.cs-rate').textContent).toBe('—');
    document.getElementById('statsClose').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(document.getElementById('statsModal').hidden).toBe(true);
  });

  it('无标签科目统计弹窗退回总体进度', async () => {
    env.restore();
    env = setupApp({ tags: { chapters: [], points: [], questions: {} } });
    wrapper = (await mountView()).app;
    useQuizStore().openStatsModal();
    await nextTick();
    const body = document.getElementById('statsBody');
    expect(body.querySelectorAll('.stats-ov').length).toBe(5);
    expect(body.querySelector('.chapter-stats-grid')).toBeFalsy();
    expect(body.querySelector('.help-note').textContent).toContain('暂无考纲标签统计');
    expect(body.querySelector('.stats-overview').textContent).toContain('—');
  });

  it('备份弹窗生成文本并支持快照恢复', async () => {
    const r = await mountView();
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.save();
    expect(document.getElementById('recordBtn')).toBeNull();
    expect(document.getElementById('syncBtn')).not.toBeNull();
    document.getElementById('pcRecordEntry').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    const ta = document.getElementById('recordText');
    expect(ta.value).toContain('"app": "xxtquiz-record"');
    expect(document.querySelectorAll('#recordSnaps .snap-item').length).toBeGreaterThan(0);
    document.getElementById('recordExport').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(useBackupStore().recordMsg).toContain('已重新生成');
  });

  it('顶栏刷新图标触发手动同步，未登录提示登录', async () => {
    const r = await mountView();
    wrapper = r.app;
    const ui = useUiStore();
    document.getElementById('syncBtn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.toast.text).toContain('请先在「云同步（可选）」登录账号');
  });

  it('重新刷题弹窗带备份勾选态', async () => {
    const r = await mountView();
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.resetAction('open');
    await nextTick();
    expect(document.getElementById('resetModal').hidden).toBe(false);
    expect(document.getElementById('resetBackup').checked).toBe(true);
    expect(document.getElementById('resetHard').checked).toBe(false);
    expect(document.getElementById('resetScopeAll').checked).toBe(true);
    expect(document.getElementById('resetScopeWrong').checked).toBe(false);
    document.getElementById('resetCancel').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(useUiStore().modal).toBe('');
  });

  it('错题集打开重新刷题默认仅错题集并随范围更新文案', async () => {
    const r = await mountView();
    wrapper = r.app;
    const quiz = r.quiz;
    const progress = useProgressStore();
    progress.recordAttempt(quiz.currentQuestion, false, 'B');
    quiz.setCollection('wrong');
    await whenIdle();
    quiz.resetAction('open');
    await nextTick();
    expect(document.getElementById('resetScopeWrong').checked).toBe(true);
    expect(document.getElementById('resetScopeAll').checked).toBe(false);
    expect(document.getElementById('resetText').textContent).toContain('错题集');
    expect(document.getElementById('resetHard').closest('label').textContent).toContain('错题集内');
    const all = document.getElementById('resetScopeAll');
    all.checked = true;
    all.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(quiz.resetScope).toBe('all');
    expect(document.getElementById('resetText').textContent).toContain('当前科目');
    expect(document.getElementById('resetHard').closest('label').textContent).not.toContain('错题集内');
  });
});

describe('设置区下拉框单层边框', () => {
  it('填空判定/自动备份间隔外层为 filter-select，复选框仍为 chk', async () => {
    const r = await mountView();
    wrapper = r.app;
    const modeLabel = document.getElementById('cfgAnswerMode').closest('label');
    const everyLabel = document.getElementById('cfgSyncEvery').closest('label');
    expect(modeLabel.classList.contains('filter-select')).toBe(true);
    expect(modeLabel.classList.contains('chk')).toBe(false);
    expect(everyLabel.classList.contains('filter-select')).toBe(true);
    expect(everyLabel.classList.contains('chk')).toBe(false);
    expect(document.getElementById('cfgDropWrong').closest('label').classList.contains('chk')).toBe(true);
    expect(document.getElementById('cfgAutoSync').closest('label').classList.contains('chk')).toBe(true);
    const entryCss = readFileSync(path.resolve(process.cwd(), 'styles', 'legacy.css'), 'utf8');
    // 兼容按职责拆分的 @import 入口：按原级联顺序拼合所有样式子文件后再做契约断言。
    const imports = Array.from(entryCss.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)).map(x => x[1]);
    const css = imports.length
      ? imports.map(rel => readFileSync(path.resolve(process.cwd(), 'styles', rel), 'utf8')).join('\n')
      : entryCss;
    const m = /\.filter-select\s*\{([^}]*)\}/.exec(css);
    expect(m).toBeTruthy();
    expect(m[1]).toContain('inline-flex');
    expect(m[1]).not.toMatch(/\b(border|background)\s*:/);
    // 所有 select 外层均不得包在带边框的 .chk 内，且 select:focus-visible 不叠加 outline 双层焦点框。
    const selects = Array.from(document.querySelectorAll('select'));
    expect(selects.length).toBeGreaterThanOrEqual(8);
    selects.forEach(sel => {
      expect(sel.closest('.chk')).toBeNull();
    });
    const fv = /select:focus-visible\s*\{([^}]*)\}/.exec(css);
    expect(fv).toBeTruthy();
    expect(fv[1]).toMatch(/outline\s*:\s*none/);
    const tfv = /textarea:focus-visible[^{]*\{([^}]*)\}/.exec(css);
    expect(tfv).toBeTruthy();
    expect(tfv[1]).toMatch(/outline\s*:\s*none/);
    const taRule = /(?:^|\n)textarea\s*\{([^}]*)\}/.exec(css);
    expect(taRule).toBeTruthy();
    expect(taRule[1]).toMatch(/max-width\s*:\s*100%/);
    expect(taRule[1]).toMatch(/resize\s*:\s*vertical/);
    expect(css).toMatch(/\.filter-practice\s+select\s*\{[^}]*min-height\s*:\s*40px[^}]*font-size\s*:\s*(?:16px|var\(--fs-lg\))/s);
  });
});

describe('设置区排版结构契约', () => {
  it('设置项与说明独立成组，填空判定选项文案精简', async () => {
    const r = await mountView();
    wrapper = r.app;
    const practice = document.querySelector('#practiceModal .filter-practice');
    expect(practice.querySelector('.practice-group-practice')).toBeTruthy();
    expect(document.querySelector('#recordModal .practice-group-sync')).toBeTruthy();
    const items = Array.from(practice.querySelectorAll('.practice-group-practice > .practice-item'));
    expect(items.length).toBe(3);
    const modeSelect = document.getElementById('cfgAnswerMode');
    const modeItem = modeSelect.closest('.practice-item');
    expect(modeItem).toBeTruthy();
    expect(modeItem.contains(modeSelect)).toBe(true);
    const modeTip = modeItem.querySelector('.help-tip-btn');
    expect(modeTip).toBeTruthy();
    expect(modeTip.getAttribute('aria-label')).toBe('填空判定说明');
    // 移动端 ? 与 select 同处控件行，不相对包含标题的整个 label 居中。
    expect(modeTip.parentElement.classList.contains('filter-select-row')).toBe(true);
    expect(modeTip.parentElement.contains(modeSelect)).toBe(true);
    expect(modeTip.closest('.filter-select')).toBeNull();
    expect(Array.from(modeSelect.options).map(o => o.textContent)).toEqual(['宽松（忽略大小写/标点/空白）', '严格（合并连续空白）']);
    const dropItem = document.getElementById('cfgDropWrong').closest('.practice-item');
    expect(dropItem.querySelector('.help-tip-btn').getAttribute('aria-label')).toBe('答对后自动移出错题集说明');
    expect(practice.querySelectorAll('.practice-group-practice .filter-practice-note').length).toBe(0);
    expect(practice.querySelectorAll('.practice-group-practice .help-tip-btn').length).toBe(3);
    const syncGroup = document.querySelector('.practice-group-sync');
    expect(syncGroup.contains(document.getElementById('cfgAutoSync'))).toBe(true);
    expect(syncGroup.contains(document.getElementById('syncInfo'))).toBe(true);
    expect(document.getElementById('cfgShuffleOptions').closest('.filter-practice')).toBe(practice);
    // 筛选面板只保留纯筛选条件；刷题设置独立到 #practiceModal，备份/同步/错题导出统一收口到 #recordModal。
    const filterFold = document.getElementById('filterFold');
    expect(filterFold.contains(document.getElementById('requeueScopeChecks'))).toBe(false);
    expect(filterFold.contains(document.getElementById('cfgAutoSync'))).toBe(false);
    expect(filterFold.contains(document.getElementById('cfgShuffleOptions'))).toBe(false);
    expect(document.getElementById('practiceModal').contains(document.getElementById('cfgAutoSync'))).toBe(false);
    expect(document.getElementById('recordModal').contains(document.getElementById('cfgAutoSync'))).toBe(true);
    expect(document.getElementById('recordModal').contains(document.getElementById('recordText'))).toBe(true);
    const practiceEntry = document.getElementById('pcPracticeEntry');
    expect(practiceEntry).toBeTruthy();
    practiceEntry.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(document.getElementById('practiceModal').hidden).toBe(false);
    const scopeTrigger = document.getElementById('requeueScopeChecks');
    expect(scopeTrigger).toBeTruthy();
    expect(scopeTrigger.tagName).toBe('BUTTON');
    scopeTrigger.click();
    await nextTick();
    const scopePanel = scopeTrigger.closest('.sd').querySelector('.sd-panel');
    expect(scopePanel.querySelectorAll('input[type="checkbox"]').length).toBe(4);
    expect(scopePanel.querySelector('input[value="hot"]')).toBeNull();
    scopeTrigger.click();
    await nextTick();
    expect(document.getElementById('cfgRequeueMaxRetries')).toBeTruthy();
  });

  it('HelpTip 为圆形 ? 按钮且不误触复选框，移动端点击切换并支持点外部关闭', async () => {
    const r = await mountView();
    wrapper = r.app;
    const cb = document.getElementById('cfgShuffleOptions');
    const btn = cb.closest('.practice-item').querySelector('.help-tip-btn');
    expect(btn.type).toBe('button');
    expect(btn.textContent).toBe('?');
    expect(btn.getAttribute('aria-label')).toBe('选项乱序说明');
    expect(cb.checked).toBe(true);
    window.__setMediaMatches('(hover: hover) and (pointer: fine)', false);
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(cb.checked).toBe(true);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).toContain('错题集共用此设置');
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(cb.checked).toBe(true);
  });

  it('样式包含移动端题型 2×2、下拉宽度约束与重排整行布局', () => {
    const entryCss = readFileSync(path.resolve(process.cwd(), 'styles', 'legacy.css'), 'utf8');
    const imports = Array.from(entryCss.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)).map(x => x[1]);
    const css = imports.map(rel => readFileSync(path.resolve(process.cwd(), 'styles', rel), 'utf8')).join('\n');
    expect(css).toMatch(/\.types\s*\{[^}]*grid-template-columns\s*:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s);
    expect(css).toMatch(/\.types>\.ctl-label\s*\{[^}]*grid-column\s*:\s*1\s*\/\s*-1/s);
    expect(css).toMatch(/\.shuffle-wrap\s*\{[^}]*grid-column\s*:\s*1\s*\/\s*-1/s);
    expect(css).toMatch(/\.filter-select\s*\{[^}]*min-width\s*:\s*0[^}]*max-width\s*:\s*100%/s);
    expect(css).toMatch(/\.filter-practice\s+select\s*\{[^}]*min-width\s*:\s*0[^}]*max-width\s*:\s*100%/s);
    expect(css).toMatch(/\.practice-group-practice\s*\{[^}]*grid-template-columns\s*:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s);
    expect(css).toMatch(/\.practice-item-auto-sync\s*\{[^}]*flex\s*:\s*0\s+0\s+auto/s);
    expect(css).toMatch(/\.practice-item-head-mode\s*\{[^}]*flex-direction\s*:\s*column/s);
    expect(css).toMatch(/\.filter-select-row\s*\{[^}]*align-items\s*:\s*center/s);
  });
});

describe('阶段 3B 模板化渲染契约', () => {
  it('ContextBar 三段徽章与 .q-dock 三按钮结构正确', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const ctx = document.getElementById('context');
    expect(ctx.querySelector('.ctx-badge').textContent).toBe('全部题目');
    expect(ctx.querySelector('.ctx-mode').textContent).toBe('刷题模式');
    expect(ctx.querySelector('.ctx-filter').textContent).toBe('全部题型');
    const dockBtns = document.querySelectorAll('#box .q-dock > button');
    expect(dockBtns.length).toBe(3);
    expect(dockBtns[0].dataset.a).toBe('prev');
    expect(dockBtns[1].dataset.a).toBe('jump');
    expect(dockBtns[2].dataset.a).toBe('next');
  });

  it('RichText 正确渲染内联代码与 Python/非 Python 代码块高亮', async () => {
    env.restore();
    const richQ = makeQuestion(1, {
      stem: '运行 `x=1`：\n```python\n# hi\nif x == 1: print("ok")\n```\n```sql\nSELECT 1\n```',
      options: [{ key: 'A', text: '返回 `ok`' }, { key: 'B', text: '报错' }],
      answerLetters: 'A',
      answer: '返回 `ok`',
    });
    env = setupApp({ questions: [richQ] });
    wrapper = (await mountView('/practice')).app;
    const stem = document.querySelector('#box .stem.rich-text');
    expect(stem.querySelector('code.inline-code').textContent).toBe('x=1');
    const pyPre = stem.querySelector('pre.code-block[data-lang="python"]');
    expect(pyPre).toBeTruthy();
    expect(pyPre.querySelector('.tok-com').textContent).toBe('# hi');
    expect(pyPre.querySelector('.tok-kw').textContent).toBe('if');
    expect(pyPre.querySelector('.tok-num').textContent).toBe('1');
    expect(pyPre.querySelector('.tok-str').textContent).toBe('"ok"');
    const sqlPre = stem.querySelector('pre.code-block[data-lang="sql"]');
    expect(sqlPre).toBeTruthy();
    expect(sqlPre.textContent).toBe('SELECT 1');
    expect(sqlPre.querySelector('span')).toBeNull();
    expect(document.querySelector('#box .opt-text code.inline-code').textContent).toBe('ok');
  });

  it('简答题参考答案、题干单换行与作答区编辑/预览切换', async () => {
    env.restore();
    const shortQ1 = makeQuestion(1, {
      type: 'short',
      options: [],
      stem: '①背景说明\n②请结合 `RACI` 回答',
      answer: '①**立即重新明确分工与责任矩阵（RACI） **\n②定期同步进度',
      answerLetters: '',
      explain: '包含 <stdio.h> 与 user_id 不误解析',
    });
    const shortQ2 = makeQuestion(2, {
      type: 'short',
      options: [],
      stem: '第二题题干',
      answer: '第二题答案',
      answerLetters: '',
    });
    env = setupApp({ questions: [shortQ1, shortQ2] });
    const r = await mountView('/practice');
    wrapper = r.app;

    // 题干保留单换行 <br> 与内联代码
    const stem = document.querySelector('#box .stem.rich-text');
    expect(stem.querySelectorAll('br').length).toBeGreaterThanOrEqual(1);
    expect(stem.querySelector('code.inline-code').textContent).toBe('RACI');

    // 显示答案后，参考答案正确渲染宽松加粗与换行，不出现裸 **
    document.querySelector('#box [data-a="reveal"]').click();
    await nextTick();
    const ansEl = document.querySelector('#box .ans-answer');
    expect(ansEl.querySelector('strong').textContent).toBe('立即重新明确分工与责任矩阵（RACI）');
    expect(ansEl.textContent).not.toContain('**');
    expect(ansEl.querySelectorAll('br').length).toBeGreaterThanOrEqual(1);
    const explainEl = document.querySelector('#box .ans-explain');
    expect(explainEl.textContent).toContain('<stdio.h>');
    expect(explainEl.textContent).toContain('user_id');

    // 空内容切到预览显示占位提示
    const previewBtn = document.querySelector('#box [data-a="note-preview"]');
    const editBtn = document.querySelector('#box [data-a="note-edit"]');
    const ta = document.querySelector('#box textarea[data-note]');
    expect(previewBtn).toBeTruthy();
    expect(editBtn).toBeTruthy();
    previewBtn.click();
    await nextTick();
    expect(document.querySelector('#box [data-ui="notePreview"]').textContent).toContain('暂无内容可预览');
    expect(ta.style.display).toBe('none');

    // 切回编辑输入 Markdown，再切到预览应渲染加粗与代码并保留草稿
    editBtn.click();
    await nextTick();
    expect(ta.style.display).not.toBe('none');
    ta.value = '**我的要点**：使用 `SELECT` 查询';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    previewBtn.click();
    await nextTick();
    const previewBox = document.querySelector('#box [data-ui="notePreview"]');
    expect(previewBox.querySelector('strong').textContent).toBe('我的要点');
    expect(previewBox.querySelector('code.inline-code').textContent).toBe('SELECT');
    expect(ta.value).toBe('**我的要点**：使用 `SELECT` 查询');

    // 切题自动重置回编辑模式
    document.querySelector('#box .card-footer [data-a="next"]').click();
    await nextTick();
    expect(document.querySelector('#box [data-ui="notePreview"]')).toBeNull();
    expect(document.querySelector('#box textarea[data-note]').style.display).not.toBe('none');
  });

  it('简答题作答框自动增高、上限滚动、清空/切题重置与自动折行样式契约', async () => {
    env.restore();
    const shortQ1 = makeQuestion(1, { type: 'short', options: [], stem: '第一题', answer: '答案一', answerLetters: '' });
    const shortQ2 = makeQuestion(2, { type: 'short', options: [], stem: '第二题', answer: '答案二', answerLetters: '' });
    env = setupApp({ questions: [shortQ1, shortQ2] });
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    try {
      wrapper = (await mountView('/practice')).app;
      const ta = document.querySelector('#box textarea[data-note]');
      let mockScroll = 260;
      Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => mockScroll });

      // 1) 中等长文本：增高到 scrollHeight（260px）且隐藏多余纵向滚动条
      ta.value = '第一行\n'.repeat(10);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      expect(ta.style.height).toBe('260px');
      expect(ta.style.overflowY).toBe('hidden');

      // 2) 超出 min(55vh=440, 520) 上限：钳位在 440px 并开启垂直滚动
      mockScroll = 900;
      ta.value = '很长内容\n'.repeat(40);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      expect(ta.style.height).toBe('440px');
      expect(ta.style.overflowY).toBe('auto');

      // 3) 从预览切回编辑后保留草稿并按实时 scrollHeight 重算高度
      document.querySelector('#box [data-a="note-preview"]').click();
      await nextTick();
      mockScroll = 210;
      document.querySelector('#box [data-a="note-edit"]').click();
      await nextTick();
      await nextTick();
      expect(ta.value).toBe('很长内容\n'.repeat(40));
      expect(ta.style.height).toBe('210px');
      expect(ta.style.overflowY).toBe('hidden');

      // 4) 清空内容恢复默认高度（清除行内 height，交给 CSS min-height: 130px）
      ta.value = '';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      expect(ta.style.height).toBe('');

      // 5) 再次撑高后切题（目标题无草稿）应恢复默认高度
      mockScroll = 300;
      ta.value = '切题前内容';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      expect(ta.style.height).toBe('300px');
      document.querySelector('#box .card-footer [data-a="next"]').click();
      await nextTick();
      await nextTick();
      const ta2 = document.querySelector('#box textarea[data-note]');
      expect(ta2.style.height).toBe('');

      // 6) CSS 契约：自动折行、无横向滚动条、全科目统一跟随全局字号 Token，不得出现按科目写死的 [data-subject=...] 覆盖
      const qCss = readFileSync(path.resolve(process.cwd(), 'styles', 'question.css'), 'utf8');
      const mdCss = readFileSync(path.resolve(process.cwd(), 'styles', 'markdown.css'), 'utf8');
      const respCss = readFileSync(path.resolve(process.cwd(), 'styles', 'responsive.css'), 'utf8');
      expect(qCss).toMatch(/\.stem\s*\{[^}]*font-size:\s*var\(--fs-lg\)[^}]*line-height:\s*1\.75/s);
      expect(qCss).toMatch(/textarea\[data-note\]\s*\{[^}]*min-height:\s*130px[^}]*max-height:\s*min\(55vh,\s*520px\)[^}]*font-family:\s*inherit[^}]*font-size:\s*var\(--fs-lg\)[^}]*line-height:\s*1\.65[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*break-word[^}]*overflow-x:\s*hidden/s);
      expect(qCss).toMatch(/textarea\[data-note\]::placeholder\s*\{[^}]*font-size:\s*inherit[^}]*line-height:\s*inherit/s);
      expect(qCss).toMatch(/\.note-preview-box\s*\{[^}]*min-height:\s*130px[^}]*max-height:\s*60vh[^}]*overflow-y:\s*auto[^}]*font-size:\s*var\(--fs-lg\)[^}]*line-height:\s*1\.65/s);
      expect(qCss).toMatch(/\.anki-diff\s*\{[^}]*font-size:\s*var\(--fs-lg\)[^}]*line-height:\s*1\.65/s);
      expect(qCss).not.toMatch(/\[data-subject=/);
      expect(mdCss).not.toMatch(/\[data-subject=/);
      expect(respCss).not.toMatch(/\[data-subject=/);
      expect(mdCss).toMatch(/\.note-preview-box\s+\.md-view\.md-compact\s*\{[^}]*font-size:\s*inherit[^}]*line-height:\s*inherit/s);

      // 7) 全局字号缩放（修改根节点 --fs-scale）时自动重新触发 auto-grow 高度计算，避免字体变大后裁切
      const prevQ = document.querySelector('#box textarea[data-note]');
      let scaledScroll = 340;
      Object.defineProperty(prevQ, 'scrollHeight', { configurable: true, get: () => scaledScroll });
      prevQ.value = '字号缩放测试内容';
      prevQ.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      expect(prevQ.style.height).toBe('340px');
      scaledScroll = 410;
      document.documentElement.style.setProperty('--fs-scale', '1.15');
      await new Promise(r => setTimeout(r, 0));
      await nextTick();
      expect(prevQ.style.height).toBe('410px');
      document.documentElement.style.removeProperty('--fs-scale');
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
    }
  });

  it('下一页加载失败时渲染 .card.pager-note 兄弟节点', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    r.quiz.bank.moreError = new Error('网络中断');
    r.quiz.syncView();
    await nextTick();
    const boxChildren = Array.from(document.getElementById('box').children);
    expect(boxChildren.map(el => el.className)).toEqual(['card', 'q-dock', 'card pager-note']);
    expect(boxChildren[2].querySelector('[data-a="retry-more"]')).toBeTruthy();
  });

  it('模考选项点击、交卷与结果卡按钮均由模板事件驱动', async () => {
    env.restore();
    env = setupApp({ subject: { exam: { single: 3, multi: 1, judge: 1 } } });
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.requestModeSwitch('exam');
    await whenIdle();
    await nextTick();
    expect(document.querySelector('#box .qhead-star')).toBeNull();
    expect(document.querySelector('#box .card-meta')).toBeNull();
    expect(document.querySelector('#box .exam-submit-btn')).toBeTruthy();
    expect(document.querySelectorAll('#box .q-dock > button').length).toBe(3);
    const firstOpt = document.querySelector('#box .opt[data-e-k]');
    expect(firstOpt).toBeTruthy();
    firstOpt.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(quiz.st.exam.no).toBe(1);
    window.__setConfirm(true);
    document.querySelector('#box [data-e="submit"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(quiz.st.exam.submit).toBe(true);
    expect(document.querySelector('#box [data-e="again"]')).toBeTruthy();
    expect(document.querySelector('#box [data-e="mem"]')).toBeTruthy();
    expect(document.querySelector('#box [data-e="wrong"]')).toBeTruthy();
  });
});

describe('选项边框与答案解析对比度', () => {
  it('hover 仅对未命中状态生效并受 hover 媒体查询保护，.ans 使用高对比边框', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'styles', 'question.css'), 'utf8');
    const media = /@media\s*\(hover:\s*hover\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(media).toBeTruthy();
    const hoverBlock = media[1];
    expect(hoverBlock).toContain('.opt:not(.right):not(.wrong):not(.sel):not(.missed):hover');
    expect(hoverBlock).toContain('.opt.locked:not(.right):not(.wrong):not(.sel):not(.missed):hover');
    expect(hoverBlock).toContain('.opt.readonly:not(.right):not(.wrong):not(.sel):not(.missed):hover');
    expect(css).toMatch(/\.opt\.missed\s*\{[^}]*border-color:\s*var\(--warn\)[^}]*border-style:\s*dashed/);
    // 旧的高优先级 locked/readonly hover 规则已移除，且媒体块外不再残留选项 hover 描边规则。
    expect(css).not.toMatch(/\.opt\.locked:hover\s*\{/);
    expect(css).not.toMatch(/\.opt\.readonly:hover\s*\{/);
    const outside = css.replace(media[0], '');
    expect(outside).not.toMatch(/\.opt[^\n{]*:hover\s*\{/);
    const ans = /\.ans\s*\{([^}]*)\}/.exec(css);
    expect(ans).toBeTruthy();
    expect(ans[1]).toMatch(/border\s*:\s*1px solid var\(--bd-strong\)/);
  });
});

describe('选项乱序、完成卡与页面生命周期装配', () => {
  function pressKey(key) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  }

  it('完成卡「再刷一轮」在错题集先弹确认，取消不重置，确认后回到剩余错题并保留题型', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const ui = useUiStore();
    const progress = useProgressStore();
    const q = quiz.currentQuestion;
    progress.recordAttempt(q, false, 'B');
    quiz.st.right[q.id] = 1;
    quiz.st.done[q.id] = 0;
    quiz.st.revealed[q.id] = 1;
    quiz.st.picks[q.id] = ['B'];
    quiz.st.notes[q.id] = '错题草稿';
    quiz.st.types = ['single'];
    quiz.setCollection('wrongRemain');
    await whenIdle();
    await nextTick();
    expect(document.querySelector('#box .done-card')).toBeTruthy();
    document.querySelector('#box [data-a="done-again"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('reset');
    expect(document.getElementById('resetModal').hidden).toBe(false);
    const note = document.getElementById('resetDoneNote');
    expect(note).toBeTruthy();
    expect(note.textContent).toContain('剩余错题');
    expect(document.getElementById('resetScopeWrong').checked).toBe(true);
    // 取消：不重置也不切集合。
    document.getElementById('resetCancel').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('');
    expect(document.getElementById('resetModal').hidden).toBe(true);
    expect(quiz.st.right[q.id]).toBe(1);
    expect(quiz.st.collection).toBe('wrongRemain');
    // 再次打开并确认。
    document.querySelector('#box [data-a="done-again"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(document.getElementById('resetScopeWrong').checked).toBe(true);
    quiz.resetBackup = false;
    document.getElementById('resetConfirm').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await whenIdle();
    await nextTick();
    expect(ui.modal).toBe('');
    expect(quiz.st.types).toEqual(['single']);
    expect(quiz.st.collection).toBe('wrongRemain');
    expect(quiz.st.right[q.id]).toBeUndefined();
    expect(quiz.st.done[q.id]).toBeUndefined();
    expect(document.querySelector('#box .done-card')).toBeNull();
    expect(document.querySelector('#box .card[data-id="' + q.id + '"]')).toBeTruthy();
  });

  it('完成卡「再刷一轮」在剩余题默认重置全部并切到剩余题，保留题型', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const ui = useUiStore();
    const progress = useProgressStore();
    const multi = quiz.poolList.find(q => q.type === 'multi');
    progress.recordAttempt(multi, true, 'AB');
    quiz.st.types = ['multi'];
    quiz.setCollection('remain');
    await whenIdle();
    await nextTick();
    expect(document.querySelector('#box .done-card')).toBeTruthy();
    document.querySelector('#box [data-a="done-again"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(document.getElementById('resetDoneNote').textContent).toContain('剩余题');
    expect(document.getElementById('resetScopeAll').checked).toBe(true);
    quiz.resetBackup = false;
    document.getElementById('resetConfirm').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await whenIdle();
    await nextTick();
    expect(ui.modal).toBe('');
    expect(quiz.st.collection).toBe('remain');
    expect(quiz.st.types).toEqual(['multi']);
    expect(quiz.st.right[multi.id]).toBe(1);
    expect(quiz.st.attempts[multi.id]).toBeTruthy();
    expect(quiz.st.done[multi.id]).toBeUndefined();
    expect(quiz.st.revealed[multi.id]).toBeUndefined();
  });

  it('剩余题最后一题点下一题/键盘下一题进入结束页，完成卡按钮可用且快捷键不误改题目', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.setCollection('remain');
    await whenIdle();
    quiz.setKeyword('题目 7');
    await whenIdle();
    const poolCount = quiz.poolList.length;
    expect(poolCount).toBeGreaterThanOrEqual(2);
    const last = quiz.poolList[poolCount - 1];
    quiz.st.idx = poolCount - 1;
    quiz.syncView();
    await nextTick();
    // 按钮点击进入结束页（池内仍保留会话回看的题）。
    document.querySelector('#box .q-dock [data-a="next"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(quiz.filters.roundEnded).toBe(true);
    expect(quiz.poolList.length).toBe(poolCount);
    expect(document.querySelector('#box .done-card')).toBeTruthy();
    expect(document.querySelector('#box .done-card').textContent).toContain('本轮已刷完');
    // 结束页按答题键不会误判最后一题。
    pressKey('a');
    expect(quiz.st.picks[last.id]).toBeUndefined();
    expect(quiz.st.revealed[last.id]).toBeUndefined();
    // 键盘上一题退出结束页回到最后一题，键盘下一题再进入结束页。
    pressKey('ArrowLeft');
    await nextTick();
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.boxView.kind).toBe('question');
    expect(quiz.currentQuestion.id).toBe(last.id);
    pressKey('ArrowRight');
    await nextTick();
    expect(quiz.filters.roundEnded).toBe(true);
    expect(document.querySelector('#box .done-card')).toBeTruthy();
    // 「去错题集」按钮可用并复位结束页。
    document.querySelector('#box [data-a="done-wrong"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await whenIdle();
    await nextTick();
    expect(quiz.st.collection).toBe('wrong');
    expect(quiz.filters.roundEnded).toBe(false);
    expect(quiz.boxView.kind).not.toBe('done');
  });

  it('#cfgShuffleOptions 位于筛选设置区，默认勾选，取消后 DOM 选项严格按原序', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const cb = document.getElementById('cfgShuffleOptions');
    expect(cb).toBeTruthy();
    expect(cb.checked).toBe(true);
    expect(cb.closest('label.chk')).toBeTruthy();
    expect(cb.closest('.filter-practice')).toBeTruthy();
    const q = quiz.currentQuestion;
    expect(quiz.boxView.options.map(o => o.canon)).not.toEqual(['A', 'B', 'C', 'D']);
    cb.checked = false;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(quiz.st.opts.shuffleOptions).toBe(false);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(['A', 'B', 'C', 'D']);
    expect(Array.from(document.querySelectorAll('#box .opt')).map(el => el.dataset.k)).toEqual(['A', 'B', 'C', 'D']);
    expect(Array.from(document.querySelectorAll('#box .opt .k')).map(el => el.textContent.trim())).toEqual(['A', 'B', 'C', 'D']);
    // 重新开启：状态恢复且选项按新乱序渲染。
    cb.checked = true;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(quiz.st.opts.shuffleOptions).toBe(true);
    const order = quiz.displayOptionsOf(q).map(o => o.canon);
    expect(order).not.toEqual(['A', 'B', 'C', 'D']);
    expect(quiz.boxView.options.map(o => o.canon)).toEqual(order);
    expect(Array.from(document.querySelectorAll('#box .opt')).map(el => el.dataset.k)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('乱序下数字键按展示位置映射到 canonical 选项并正确判分', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const q = quiz.currentQuestion;
    const disp = quiz.displayOptionsOf(q);
    const wrongOpt = disp.find(o => o.canon !== 'A' && o.key !== o.canon);
    expect(wrongOpt).toBeTruthy();
    const pos = disp.findIndex(o => o.key === wrongOpt.key);
    pressKey(String(pos + 1));
    expect(quiz.st.picks[q.id]).toEqual([wrongOpt.canon]);
    expect(quiz.filters.verdict).toMatchObject({ id: q.id, ok: false, picked: wrongOpt.canon, ans: 'A' });
    expect(quiz.boxView.verdict.detail).toContain(`你选：${wrongOpt.key}`);
    expect(quiz.boxView.verdict.detail).toContain(`正确：${disp.find(o => o.canon === 'A').key}`);
  });

  it('关闭乱序后数字键按原序映射（2 对应 B）', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.setShuffleOptions(false);
    await nextTick();
    const q = quiz.currentQuestion;
    expect(q.id).toBe(1);
    pressKey('2');
    expect(quiz.st.picks[q.id]).toEqual(['B']);
    expect(quiz.filters.verdict).toMatchObject({ id: q.id, ok: false, picked: 'B', ans: 'A' });
    expect(quiz.boxView.verdict.detail).toContain('你选：B');
    expect(quiz.boxView.verdict.detail).toContain('正确：A');
  });

  it('切换乱序开关后历史答题回显按新顺序重绘', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    const q = quiz.currentQuestion;
    const disp = quiz.displayOptionsOf(q);
    const movedWrong = disp.find(o => o.canon !== 'A' && o.key !== o.canon);
    expect(movedWrong).toBeTruthy();
    quiz.chooseKey(movedWrong.key);
    await nextTick();
    expect(document.querySelector('#box .verdict').textContent).toContain(`你选：${movedWrong.key}`);
    quiz.setShuffleOptions(false);
    await nextTick();
    const detail = document.querySelector('#box .verdict').textContent;
    expect(detail).toContain(`你选：${movedWrong.canon}`);
    expect(detail).toContain('正确：A');
    expect(quiz.boxView.verdict.detail).toContain(`你选：${movedWrong.canon}`);
  });

  it('QuizView 监听 pagehide/pageshow/visibilitychange 并同步自动备份，卸载时移除监听', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const cloud = useCloudStore();
    const leave = vi.spyOn(cloud, 'triggerAutoSyncOnLeave').mockResolvedValue(null);
    const resume = vi.spyOn(cloud, 'triggerAutoSyncOnResume').mockResolvedValue(null);
    window.dispatchEvent(new Event('pagehide'));
    expect(leave).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('pageshow'));
    expect(resume).toHaveBeenCalledTimes(1);
    const origHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    const origState = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(leave).toHaveBeenCalledTimes(2);
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(resume).toHaveBeenCalledTimes(2);
    } finally {
      if (origHidden) Object.defineProperty(document, 'hidden', origHidden); else delete document.hidden;
      if (origState) Object.defineProperty(document, 'visibilityState', origState); else delete document.visibilityState;
    }
    wrapper.unmount();
    wrapper = null;
    window.dispatchEvent(new Event('pagehide'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(leave).toHaveBeenCalledTimes(2);
    expect(resume).toHaveBeenCalledTimes(2);
  });
});

describe('快捷键说明自动弹出', () => {
  function press(key, extra = {}) {
    document.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key, bubbles: true, cancelable: true }, extra)));
  }
  async function flushMicrotasks() {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await nextTick();
  }

  it('首次访问 PC 宽屏（含未登录）自动弹出，未勾选关闭后下次仍弹', async () => {
    const r = await mountView('/practice', { autoHelp: true });
    wrapper = r.app;
    await flushMicrotasks();
    const ui = useUiStore();
    const settings = useSettingsStore();
    expect(ui.modal).toBe('help');
    expect(document.getElementById('helpDismissChk').checked).toBe(false);

    press('Escape');
    await nextTick();
    expect(ui.modal).toBe('');
    expect(settings.data.shortcutHelpDismissed).toBe(false);
    expect(settings.data.shortcutHelpAt).toBe(0);

    // 重新挂载模拟下次访问
    wrapper.unmount();
    resetQuizModuleForTest();
    const r2 = await mountView('/practice', { autoHelp: true });
    wrapper = r2.app;
    await flushMicrotasks();
    expect(useUiStore().modal).toBe('help');
  });

  it('勾选「以后不再自动显示」并关闭后持久化，下次不再弹；手动 ? 默认选中且不误改，取消勾选可重新启用', async () => {
    const r = await mountView('/practice', { autoHelp: true });
    wrapper = r.app;
    await flushMicrotasks();
    const ui = useUiStore();
    expect(ui.modal).toBe('help');

    const chk = document.getElementById('helpDismissChk');
    chk.checked = true;
    chk.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    document.querySelector('#helpModal button.primary').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('');
    const savedAt = JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY)).shortcutHelpAt;
    expect(JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY)).shortcutHelpDismissed).toBe(true);
    expect(savedAt).toBeGreaterThan(0);

    // 下次访问不再自动弹出
    wrapper.unmount();
    resetQuizModuleForTest();
    const r2 = await mountView('/practice', { autoHelp: true });
    wrapper = r2.app;
    await flushMicrotasks();
    const ui2 = useUiStore();
    expect(ui2.modal).toBe('');

    // 手动按 ? 打开：复选项默认选中，直接关闭不改写时间戳
    press('?');
    await nextTick();
    expect(ui2.modal).toBe('help');
    expect(document.getElementById('helpDismissChk').checked).toBe(true);
    vi.advanceTimersByTime(50);
    press('Escape');
    await nextTick();
    expect(ui2.modal).toBe('');
    expect(JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY)).shortcutHelpDismissed).toBe(true);
    expect(JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY)).shortcutHelpAt).toBe(savedAt);

    // 手动打开并取消勾选后关闭：重新启用自动弹出
    press('?');
    await nextTick();
    const chk2 = document.getElementById('helpDismissChk');
    chk2.checked = false;
    chk2.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    document.getElementById('helpClose').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY)).shortcutHelpDismissed).toBe(false);

    wrapper.unmount();
    resetQuizModuleForTest();
    const r3 = await mountView('/practice', { autoHelp: true });
    wrapper = r3.app;
    await flushMicrotasks();
    expect(useUiStore().modal).toBe('help');
  });

  it('窄屏或无实体键盘/悬停设备不自动弹出', async () => {
    window.__setMediaMatches('(max-width: 760px)', true);
    const r1 = await mountView('/practice', { autoHelp: true });
    wrapper = r1.app;
    await flushMicrotasks();
    expect(useUiStore().modal).toBe('');

    wrapper.unmount();
    resetQuizModuleForTest();
    window.__setMediaMatches('(max-width: 760px)', false);
    window.__setMediaMatches('(hover: hover) and (pointer: fine)', false);
    const r2 = await mountView('/practice', { autoHelp: true });
    wrapper = r2.app;
    await flushMicrotasks();
    expect(useUiStore().modal).toBe('');
  });

  it('已登录且远端 global-settings 已关闭时，静默等待同步完成后不闪弹', async () => {
    env.api.state.me = { id: 1, username: 'tester', role: 'user', status: 'active', used_bytes: 0, quota_bytes: 5 * 1048576 };
    env.api.state.records.set('global-settings', {
      version: 2,
      size_bytes: 100,
      state: { version: 1, shortcutHelpDismissed: true, shortcutHelpAt: Date.now() + 10000 },
    });
    const r = await mountView('/practice', { autoHelp: true });
    wrapper = r.app;
    await flushMicrotasks();
    expect(useSettingsStore().data.shortcutHelpDismissed).toBe(true);
    expect(useUiStore().modal).toBe('');
  });

  it('静默同步期间用户已开始交互时不强行弹出', async () => {
    let releaseSync = null;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      if (String(url).includes('/records/global-settings')) {
        return new Promise(resolve => { releaseSync = () => resolve(realFetch(url, init)); });
      }
      return realFetch(url, init);
    };
    env.api.state.me = { id: 1, username: 'tester', role: 'user', status: 'active', used_bytes: 0, quota_bytes: 5 * 1048576 };
    try {
      const r = await mountView('/practice', { autoHelp: true });
      wrapper = r.app;
      await flushMicrotasks();
      expect(useUiStore().modal).toBe('');
      // 同步尚未返回，用户按键交互
      press('ArrowRight');
      if (releaseSync) releaseSync();
      await flushMicrotasks();
      expect(useUiStore().modal).toBe('');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('英语自动发音开关与答对有限等待跳题', () => {
  it('刷题设置默认开启自动读单词与剩余题间隔重练，默认关闭自动读句子，并可切换', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.openPracticeModal();
    await nextTick();
    const wordChk = document.getElementById('cfgAutoSpeakWord');
    const sentChk = document.getElementById('cfgAutoSpeakSentence');
    const scopeTrigger = document.getElementById('requeueScopeChecks');
    expect(wordChk.checked).toBe(true);
    expect(sentChk.checked).toBe(false);
    expect(scopeTrigger.textContent).toContain('剩余错题');
    expect(scopeTrigger.textContent).toContain('剩余题');
    scopeTrigger.click();
    await nextTick();
    const scopePanel = scopeTrigger.closest('.sd').querySelector('.sd-panel');
    const remainChk = scopePanel.querySelector('input[value="remain"]');
    const wrChk = scopePanel.querySelector('input[value="wrongRemain"]');
    expect(wrChk.checked).toBe(true);
    expect(remainChk.checked).toBe(true);
    // 取消勾选「剩余题」验证状态同步
    remainChk.checked = false;
    remainChk.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(useSettingsStore().data.opts.requeueCollections).toEqual(['wrongRemain']);
    scopeTrigger.click();
    await nextTick();

    wordChk.checked = false;
    wordChk.dispatchEvent(new Event('change', { bubbles: true }));
    sentChk.checked = true;
    sentChk.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(useSettingsStore().data.opts.autoSpeakWord).toBe(false);
    expect(useSettingsStore().data.opts.autoSpeakSentence).toBe(true);
  });

  it('英语填空答对时等待单词播完+200ms再跳，失败回退650ms，超时2800ms兜底；非英语不发音', async () => {
    const spy = vi.spyOn(speechMod, 'playSpeak');
    try {
      // 非英语科目：不触发自动发音
      const rNon = await mountView('/practice');
      wrapper = rNon.app;
      rNon.quiz.setKeyword('填空');
      await whenIdle();
      rNon.quiz.judgeBlank(rNon.quiz.currentQuestion, 'communication');
      expect(spy).not.toHaveBeenCalled();
      wrapper.unmount();
      wrapper = null;
      resetQuizModuleForTest();
      env.restore();

      // 英语科目
      env = setupApp({
        subjects: [{ key: 'english', name: '英语', questionCount: 2, status: 'active', counts: { single: 0, multi: 0, judge: 0, short: 2 } }],
        questions: [
          makeQuestion(1, { type: 'blank', options: [], answerLetters: '', answer: 'communication', stem: 'Good ________ matters. (communicate)' }),
          makeQuestion(2, { type: 'blank', options: [], answerLetters: '', answer: 'identification', stem: 'The ________ took time. (identify)' }),
        ],
      });
      const rEn = await mountView('/practice');
      wrapper = rEn.app;
      const quiz = rEn.quiz;

      // 场景 1：单词 900ms 播完 -> 1100ms（900+200）跳题
      let doneCb = null;
      spy.mockImplementationOnce((id, text, opts) => { doneCb = opts && opts.onDone; return true; });
      quiz.judgeBlank(quiz.currentQuestion, 'communication');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]).toBe('communication');
      vi.advanceTimersByTime(650);
      expect(quiz.currentQuestion.id).toBe(1);
      vi.advanceTimersByTime(250);
      doneCb('ended');
      vi.advanceTimersByTime(199);
      expect(quiz.currentQuestion.id).toBe(1);
      vi.advanceTimersByTime(1);
      expect(quiz.currentQuestion.id).toBe(2);

      // 场景 2：播放失败（同步 error）-> 回退 650ms 跳题
      spy.mockImplementationOnce((id, text, opts) => { if (opts && opts.onDone) opts.onDone('error'); return true; });
      quiz.judgeBlank(quiz.currentQuestion, 'identification');
      expect(quiz.st.idx).toBe(1);
      vi.advanceTimersByTime(649);
      expect(quiz.filters.verdict.id).toBe(2);
      vi.advanceTimersByTime(1);
      expect(quiz.filters.verdict).toBeNull();

      // 场景 3：音频卡住不回调 -> 2800ms 上限兜底推进
      quiz.prev();
      spy.mockImplementationOnce(() => true);
      quiz.judgeBlank(quiz.currentQuestion, 'communication');
      vi.advanceTimersByTime(2799);
      expect(quiz.currentQuestion.id).toBe(1);
      vi.advanceTimersByTime(1);
      expect(quiz.currentQuestion.id).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('隐藏高频题与全真模考入口及安全回退', () => {
  it('默认 UI 不渲染高频题、全真模考入口与相关文案', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    await nextTick();

    const collectionValues = Array.from(document.querySelectorAll('#collection option')).map(o => o.value);
    const collectionLabels = Array.from(document.querySelectorAll('#collection option')).map(o => o.textContent.trim());
    expect(collectionValues).not.toContain('hot');
    expect(collectionLabels).not.toContain('高频题');

    const modeValues = Array.from(document.querySelectorAll('#mode option')).map(o => o.value);
    const modeLabels = Array.from(document.querySelectorAll('#mode option')).map(o => o.textContent.trim());
    expect(modeValues).not.toContain('exam');
    expect(modeLabels).not.toContain('全真模考');

    const scopeTrigger = document.getElementById('requeueScopeChecks');
    scopeTrigger.click();
    await nextTick();
    expect(scopeTrigger.closest('.sd').querySelector('input[value="hot"]')).toBeNull();
    scopeTrigger.click();
    await nextTick();
    expect(document.getElementById('examSubmitTop')).toBeNull();
    expect(document.getElementById('helpModal').textContent).not.toContain('全真模考');
  });

  it('启动加载、切科与导入旧存档带 hot/exam 时安全回退到 remain/quiz', async () => {
    localStorage.setItem('xxtquiz::test', JSON.stringify({
      version: 2,
      collection: 'hot',
      mode: 'exam',
      exam: { ids: [1, 2], no: 1, picks: {}, submit: false },
    }));
    const r = await mountView('/');
    wrapper = r.app;
    await whenIdle();
    await nextTick();

    expect(r.quiz.st.collection).toBe('remain');
    expect(r.quiz.st.mode).toBe('quiz');
    expect(r.quiz.st.exam).toBeNull();
    expect(document.getElementById('collection').value).toBe('remain');
    expect(document.getElementById('mode').value).toBe('quiz');

    // 导入旧备份带 hot/exam 同样安全回退
    r.quiz.applyImportedState({
      version: 2,
      collection: 'hot',
      mode: 'exam',
      exam: { ids: [1], no: 0, picks: {}, submit: false },
    });
    await whenIdle();
    expect(r.quiz.st.collection).toBe('remain');
    expect(r.quiz.st.mode).toBe('quiz');
    expect(r.quiz.st.exam).toBeNull();
  });

  it('切科到带 hot/exam 旧存档的科目及访问 /hot /exam 预设时安全回退', async () => {
    env.restore();
    env = setupApp({
      subjects: [
        { key: 's1', name: '科目一', status: 'active', questionCount: 5 },
        { key: 's2', name: '科目二', status: 'active', questionCount: 5 },
      ],
    });
    localStorage.setItem('xxtquiz::s2', JSON.stringify({
      version: 2,
      collection: 'hot',
      mode: 'exam',
      exam: { ids: [1], no: 0, picks: {}, submit: false },
    }));
    const r = await mountView('/hot');
    wrapper = r.app;
    await whenIdle();
    expect(r.quiz.st.collection).toBe('remain');
    expect(r.quiz.st.mode).toBe('quiz');

    r.quiz.applyRoutePreset({ mode: 'exam', collection: 'hot' });
    await whenIdle();
    expect(r.quiz.st.collection).toBe('remain');
    expect(r.quiz.st.mode).toBe('quiz');

    r.quiz.switchSubject('s2', { history: false });
    await whenIdle();
    expect(r.quiz.st.collection).toBe('remain');
    expect(r.quiz.st.mode).toBe('quiz');
    expect(r.quiz.st.exam).toBeNull();
  });
});

describe('英语解答题听听力不重置草稿与非评分重新检测', () => {
  it('显示答案后编辑草稿并播放/结束朗读不重置输入；点击重新检测刷新对照且不计入评分', async () => {
    env.restore();
    env = setupApp({
      subject: { key: 'english', name: '英语', questionCount: 1, status: 'active', counts: { single: 0, multi: 0, judge: 0, short: 1 } },
      questions: [
        makeQuestion(1, {
          type: 'short',
          options: [],
          answerLetters: '',
          stem: '请将句子译为英文：我喜欢学习编程。',
          answer: 'I love learning programming.',
          explain: '参考译文示例。',
        }),
      ],
    });
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    await whenIdle();
    await nextTick();

    // 先填写旧句子并显示答案，快照里保存的是旧句子
    const ta = document.querySelector('#box textarea[data-note]');
    expect(ta).toBeTruthy();
    ta.value = 'I like code.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    quiz.reveal(quiz.currentQuestion);
    await nextTick();

    // 确认重新检测按钮已出现，且当前未计分
    const recheckBtn = document.querySelector('#box [data-a="recheck-draft"]');
    expect(recheckBtn).toBeTruthy();
    expect(document.querySelector('#box [data-ui="matchHint"]').textContent).toContain('不匹配');

    // 继续编辑为新句子，不触发 syncView()
    ta.value = 'I love learning programming.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    // 模拟点击听听力并播放结束（activeSpeechId/speechState 变化会触发 QuestionPanel 重绘）
    const speech = await import('../utils/speech.js');
    speech.activeSpeechId.value = 'ans:1';
    speech.speechState.value = 'playing';
    await nextTick();
    speech.activeSpeechId.value = '';
    speech.speechState.value = 'idle';
    await nextTick();

    // 听完后输入框内容不得被重置为旧快照 'I like code.'
    expect(document.querySelector('#box textarea[data-note]').value).toBe('I love learning programming.');

    // 记录评分状态快照，点击「重新检测」应刷新对照且绝不修改评分
    const beforeAttempts = JSON.stringify(quiz.st.attempts);
    const beforeRight = JSON.stringify(quiz.st.right);
    const beforeWrong = JSON.stringify(quiz.st.wrong);
    const beforeDone = JSON.stringify(quiz.st.done);
    const beforeVerdict = quiz.filters.verdict;
    const beforeLocked = quiz.isJudgeLocked(quiz.currentQuestion);

    recheckBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();

    const hintText = document.querySelector('#box [data-ui="matchHint"]').textContent;
    expect(hintText).toContain('匹配');
    expect(hintText).toContain('重新检测');
    expect(hintText).toContain('不计入评分');
    const diffText = document.querySelector('#box [data-ui="answerDiff"]').textContent;
    expect(diffText).toContain('严格模式');
    expect(diffText).toContain('不计入评分');
    expect(diffText).toContain('命中 5 / 5');
    expect(diffText).toContain('I love learning programming.');

    // 评分相关状态 100% 未被修改
    expect(JSON.stringify(quiz.st.attempts)).toBe(beforeAttempts);
    expect(JSON.stringify(quiz.st.right)).toBe(beforeRight);
    expect(JSON.stringify(quiz.st.wrong)).toBe(beforeWrong);
    expect(JSON.stringify(quiz.st.done)).toBe(beforeDone);
    expect(quiz.filters.verdict).toBe(beforeVerdict);
    expect(quiz.isJudgeLocked(quiz.currentQuestion)).toBe(beforeLocked);
  });
});

describe('题头右上角「问 AI」按钮与 Q 快捷键', () => {
  it('题头右上角渲染「问 AI」按钮且底部操作栏不再包含，HelpDialog 展示 Q 键说明', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const headBtn = document.querySelector('#box .card-head .qhead-ai-btn[data-a="ask-ai"]');
    expect(headBtn).toBeTruthy();
    expect(headBtn.querySelector('.kbd-hint').textContent).toBe('Q');
    expect(document.querySelector('#box .card-footer [data-a="ask-ai"]')).toBeNull();
    expect(document.getElementById('helpModal').textContent).toContain('向 AI 提问当前题目');
  });

  it('正常看题时按 Q 触发「问 AI」，输入草稿框/搜索框/结束页内不误触', async () => {
    env.restore();
    env = setupApp({
      questions: [makeQuestion(1, { type: 'short', stem: '简答题', options: [], answerLetters: '', answer: '答案' })],
    });
    const r = await mountView('/practice');
    wrapper = r.app;
    const { quiz } = r;
    const ui = quiz.ui;

    // 若自动弹出了快捷键说明，先关闭
    if (ui.modal === 'help') { ui.closeHelp(); await nextTick(); }
    expect(ui.modal).toBe('');

    // 草稿 textarea 内按 q 不触发
    const ta = document.querySelector('#box textarea[data-note]');
    expect(ta).toBeTruthy();
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('');

    // Ctrl+Q 组合键不触发
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', ctrlKey: true, bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('');

    // 刷题模式正常看题按 q 触发
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('ai-notice');
    ui.closeAiNoticeModal();
    await nextTick();

    // 结束页不触发
    quiz.filters.roundEnded = true;
    await nextTick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('');
  });

  it('HelpTip popover 支持 pre-line 换行且占位符说明逐行展示；AiAskDialog 与解析区复用 MarkdownView（零 v-html）', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'styles', 'element-overrides.css'), 'utf8');
    expect(css).toMatch(/\.help-tip-popper\s+\.help-tip-content\s*\{[^}]*white-space:\s*pre-line/);
    expect(css).toMatch(/\.help-tip-popper\s+\.help-tip-content\s*\{[^}]*line-height:\s*1\.6/);
    const dialogSrc = readFileSync(path.resolve(process.cwd(), 'components', 'AiSettingsDialog.vue'), 'utf8');
    expect(dialogSrc).toContain("join('\\n')");
    expect(dialogSrc).toContain(':width="340"');
    const askSrc = readFileSync(path.resolve(process.cwd(), 'components', 'AiAskDialog.vue'), 'utf8');
    expect(askSrc).not.toContain('v-html');
    expect(askSrc).toContain('MarkdownView');
    const qSrc = readFileSync(path.resolve(process.cwd(), 'components', 'QuestionPanel.vue'), 'utf8');
    expect(qSrc).not.toContain('v-html');
    expect(qSrc).toContain('MarkdownView');
    expect(qSrc).toContain('compact');
  });

  it('简答/填空自动对照三档开关按科目独立隔离，并同步联动题卡与 AI 弹窗右侧面板', async () => {
    env.restore();
    env = setupApp({
      subjects: [
        { key: 'english', name: '英语', questionCount: 1, status: 'active', counts: { single: 0, multi: 0, judge: 0, short: 1 } },
        { key: 'medical-basics', name: '医学基础', questionCount: 1, status: 'active', counts: { single: 0, multi: 0, judge: 0, short: 1 } },
      ],
      questions: [
        makeQuestion(1, {
          type: 'short',
          options: [],
          answerLetters: '',
          answer: 'Good communication helps.',
          answerSource: '人工校对',
          stem: 'Translate into English.',
          explain: '**答题建议**：注意主谓一致与用词。',
          explainSource: 'AI整理',
        }),
      ],
    });
    const r = await mountView('/practice?subject=english');
    wrapper = r.app;
    await whenIdle();
    await nextTick();
    const quiz = r.quiz;
    const progress = useProgressStore();
    const ui = useUiStore();

    // 0) 初始未显式配置时：英语默认 strict，医学基础默认 off；设置下拉与管理弹窗表格保持完全一致
    expect(progress.shortAnswerCheckMode).toBe('strict');
    expect(document.getElementById('cfgShortAnswerCheckMode').value).toBe('strict');
    document.getElementById('openShortCheckManagerBtn').click();
    await nextTick();
    expect(document.querySelector('#shortCheckModal button[data-subject-key="english"][data-mode="strict"]').getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('#shortCheckModal button[data-subject-key="medical-basics"][data-mode="off"]').getAttribute('aria-checked')).toBe('true');
    ui.closeShortCheckModal();
    await nextTick();

    // 简答题标题栏已移除冗余三档快捷开关，仅保留 [编辑 | 预览]
    expect(document.querySelector('#box .note-check-tabs')).toBeNull();
    expect(Array.from(document.querySelectorAll('#box .note-mode-tabs .note-mode-btn')).map(b => b.textContent.trim())).toEqual(['编辑', '预览']);

    // 1) 在科目 english 通过刷题设置弹窗切到 strict
    const modeSelect = document.getElementById('cfgShortAnswerCheckMode');
    expect(modeSelect).toBeTruthy();
    modeSelect.value = 'strict';
    modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(progress.shortAnswerCheckMode).toBe('strict');
    expect(modeSelect.value).toBe('strict');

    // 输入草稿并显示答案，验证严格模式出现匹配提示、逐词对照、重新检测按钮以及 (AI整理) + 答题建议 + 人工校对提示
    const taEn = document.querySelector('#box textarea[data-note]');
    taEn.value = 'good communication helps';
    taEn.dispatchEvent(new Event('input', { bubbles: true }));
    quiz.reveal(quiz.currentQuestion);
    await nextTick();
    expect(document.querySelector('#box [data-ui="matchHint"]').textContent).toContain('严格模式');
    expect(document.querySelector('#box .anki-diff')).toBeTruthy();
    expect(document.querySelector('#box [data-ui="recheckBar"]')).toBeTruthy();
    const mainAnsText = document.querySelector('#box .answer-analysis').textContent;
    expect(mainAnsText).toContain('解析（AI整理）：');
    expect(mainAnsText).toContain('答题建议');
    expect(mainAnsText).toContain('该答案由人工核对补充');

    // global-settings 已通过 shortAnswerCheckBySubject 按科目集中保存，但绝不含旧单科 opts.shortAnswerCheckMode
    const globalObj = JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY) || '{}');
    expect(globalObj.shortAnswerCheckBySubject.english).toBe('strict');
    expect(Object.prototype.hasOwnProperty.call(globalObj.opts || {}, 'shortAnswerCheckMode')).toBe(false);

    // 2) 切换到 medical-basics（新科目默认背题模式，切到刷题模式后测试作答区），通过设置弹窗切到 off
    await quiz.switchSubject('medical-basics');
    await whenIdle();
    quiz.applyModeSwitch('quiz');
    await nextTick();
    expect(progress.shortAnswerCheckMode).not.toBe('strict');
    modeSelect.value = 'off';
    modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(progress.shortAnswerCheckMode).toBe('off');

    const taMed = document.querySelector('#box textarea[data-note]');
    taMed.value = 'good communication';
    taMed.dispatchEvent(new Event('input', { bubbles: true }));
    quiz.reveal(quiz.currentQuestion);
    await nextTick();
    expect(document.querySelector('#box [data-ui="matchHint"]')).toBeNull();
    expect(document.querySelector('#box .anki-diff')).toBeNull();
    expect(document.querySelector('#box [data-ui="recheckBar"]')).toBeNull();

    // 3) 修改全局设置（如选项乱序）不得覆盖当前科目的 off 配置
    quiz.setShuffleOptions(false);
    await nextTick();
    expect(progress.shortAnswerCheckMode).toBe('off');
    const globalAfter = JSON.parse(localStorage.getItem(GLOBAL_SETTINGS_LS_KEY) || '{}');
    expect(globalAfter.shortAnswerCheckBySubject['medical-basics']).toBe('off');
    expect(globalAfter.shortAnswerCheckBySubject.english).toBe('strict');
    expect(Object.prototype.hasOwnProperty.call(globalAfter.opts || {}, 'shortAnswerCheckMode')).toBe(false);

    // 4) AI 弹窗右侧面板复用 AnswerAnalysisView：off 时隐藏 Diff 但完整显示 (AI整理)、答题建议、来源提示；loose/strict 时显示 Diff
    const { useAiStore } = await import('../stores/ai.js');
    const ai = useAiStore();
    ai.askQuestion = quiz.currentQuestion;
    ui.openAiAskModal();
    await nextTick();
    expect(document.querySelector('#aiAskQuestionPane [data-ui="aiAnswerDiff"]')).toBeNull();
    const aiPaneText = document.querySelector('#aiAskQuestionPane .answer-analysis').textContent;
    expect(aiPaneText).toContain('参考答案：');
    expect(aiPaneText).toContain('我的作答：');
    expect(aiPaneText).toContain('解析（AI整理）：');
    expect(aiPaneText).toContain('答题建议');
    expect(aiPaneText).toContain('该答案由人工核对补充');

    // 切到 loose -> AI 弹窗立即出现宽松模式逐词对照
    quiz.setShortAnswerCheckMode('loose');
    await nextTick();
    expect(document.querySelector('#aiAskQuestionPane [data-ui="aiAnswerDiff"]')).toBeTruthy();
    expect(document.querySelector('#aiAskQuestionPane [data-ui="aiAnswerDiff"]').textContent).toContain('宽松模式');

    // 切回 off，再切回 english 验证科目互不干扰
    quiz.setShortAnswerCheckMode('off');
    await nextTick();
    expect(document.querySelector('#aiAskQuestionPane [data-ui="aiAnswerDiff"]')).toBeNull();
    ui.closeAiAskModal();

    await quiz.switchSubject('english');
    await whenIdle();
    await nextTick();
    expect(progress.shortAnswerCheckMode).toBe('strict');
    expect(document.getElementById('cfgShortAnswerCheckMode').value).toBe('strict');

    // 5) 在 english 打开「管理全部科目」弹窗，修改 medical-basics 为 loose 并验证切过去立即生效、双向同步及批量操作
    document.getElementById('openShortCheckManagerBtn').click();
    await nextTick();
    const modal = document.getElementById('shortCheckModal');
    expect(modal.hidden).toBe(false);
    expect(modal.querySelector('[data-subject-row="english"] .short-check-current')).toBeTruthy();
    modal.querySelector('button[data-subject-key="medical-basics"][data-mode="loose"]').click();
    await nextTick();

    // 顶部搜索过滤后只显示匹配科目
    const searchEl = document.getElementById('shortCheckSearch');
    searchEl.value = '医学';
    searchEl.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(modal.querySelectorAll('tbody tr[data-subject-row]')).toHaveLength(1);
    searchEl.value = '';
    searchEl.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    // 在弹窗内修改当前科目 english 立即同步到 #cfgShortAnswerCheckMode
    modal.querySelector('button[data-subject-key="english"][data-mode="off"]').click();
    await nextTick();
    expect(progress.shortAnswerCheckMode).toBe('off');
    expect(document.getElementById('cfgShortAnswerCheckMode').value).toBe('off');

    // 批量设为 strict 后 english / medical-basics 均为 strict
    modal.querySelector('button[data-batch="strict"]').click();
    await nextTick();
    expect(progress.shortAnswerCheckMode).toBe('strict');

    // 单独将 medical-basics 改回 off 后切到 medical-basics 验证立即生效
    modal.querySelector('button[data-subject-key="medical-basics"][data-mode="off"]').click();
    await nextTick();
    ui.closeShortCheckModal();
    await quiz.switchSubject('medical-basics');
    await whenIdle();
    await nextTick();
    expect(progress.shortAnswerCheckMode).toBe('off');
    expect(document.getElementById('cfgShortAnswerCheckMode').value).toBe('off');
  });

  it('筛选栏章节与知识点多选（SelectDropdown multiple）支持空选=全部、单选/多选与下拉搜索过滤', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    await whenIdle();
    await nextTick();
    const { useTagsStore } = await import('../stores/tags.js');
    const tags = useTagsStore();
    const trigger = document.getElementById('chapter');
    expect(trigger).toBeTruthy();
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.textContent).toContain('全部章节');

    // 单选 c01
    tags.setChapters(['c01']);
    await whenIdle();
    await nextTick();
    expect(r.quiz.st.chapters).toEqual(['c01']);
    expect(r.quiz.st.chapter).toBe('c01');
    expect(r.quiz.bank.queryParams.chapter).toBe('c01');

    // 多选 c01 + c02（后端无多 chapter 参数，应自动映射为对应章节 points 并集且不传 chapter）
    tags.setChapters(['c01', 'c02']);
    await whenIdle();
    await nextTick();
    expect(r.quiz.st.chapters).toEqual(['c01', 'c02']);
    expect(r.quiz.st.chapter).toBe('');
    expect(r.quiz.bank.queryParams.chapter).toBeUndefined();
    expect(r.quiz.bank.queryParams.points).toContain('p01');
    expect(r.quiz.bank.queryParams.points).toContain('p02');
    const { useViewStore } = await import('../stores/view.js');
    expect(useViewStore().context.filter).toContain('第一章');
    expect(useViewStore().context.filter).toContain('第二章');

    // 清空等价「全部章节」
    tags.setChapters([]);
    await whenIdle();
    await nextTick();
    expect(r.quiz.st.chapters).toEqual([]);
    expect(r.quiz.st.chapter).toBe('');
    expect(r.quiz.bank.queryParams.chapter).toBeUndefined();
    expect(trigger.textContent).toContain('全部章节');

    // 知识点已收进 SelectDropdown multiple（#pointSelect），不再平铺 #pointPills / #pointSearch
    expect(document.getElementById('pointPills')).toBeNull();
    expect(document.getElementById('pointSearch')).toBeNull();
    const pointTrigger = document.getElementById('pointSelect');
    expect(pointTrigger).toBeTruthy();
    expect(pointTrigger.textContent).toContain('全部知识点');

    pointTrigger.click();
    await nextTick();
    const pointPanel = pointTrigger.closest('.sd').querySelector('.sd-panel');
    const firstPointCb = pointPanel.querySelector('input[type="checkbox"]');
    firstPointCb.checked = true;
    firstPointCb.dispatchEvent(new Event('change', { bubbles: true }));
    await whenIdle();
    await nextTick();
    expect(r.quiz.st.points.length).toBeGreaterThan(0);

    // 清空等价「全部知识点」
    pointPanel.querySelector('[data-sd="clear"]').click();
    await whenIdle();
    await nextTick();
    expect(r.quiz.st.points).toEqual([]);
    expect(pointTrigger.textContent).toContain('全部知识点');
  });
});
