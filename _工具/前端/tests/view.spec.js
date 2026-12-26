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
import { resetCloudForTest } from '../stores/cloud.js';

let env = null;
let wrapper = null;

function makeRouter() {
  return createRouter({
    history: createMemoryHistory('/quiz/'),
    routes: [{ path: '/:preset?', name: 'quiz', component: QuizView }],
  });
}

async function mountView(route = '/') {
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
    expect(el('#settingsPanel > #cloudFold')).toBeTruthy();
    expect(el('#settingsPanel > #wrongBar')).toBeTruthy();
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
  });

  it('云同步浮层锚定到齿轮按钮下方', async () => {
    const r = await mountView();
    wrapper = r.app;
    const quiz = r.quiz;
    const ui = useUiStore();
    quiz.applyUiDom();
    // health 通过后云入口可用
    expect(ui.pcCloudOpen).toBe(false);
    const opened = quiz.openPcCloud();
    await nextTick();
    expect(opened).toBe(true);
    const fold = document.getElementById('cloudFold');
    expect(fold.classList.contains('pc-open')).toBe(true);
    expect(fold.style.top).toMatch(/px$/);
    expect(fold.style.right).toMatch(/px$/);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(ui.pcCloudOpen).toBe(false);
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
    document.getElementById('recordBtn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    const ta = document.getElementById('recordText');
    expect(ta.value).toContain('"app": "xxtquiz-record"');
    expect(document.querySelectorAll('#recordSnaps .snap-item').length).toBeGreaterThan(0);
    document.getElementById('recordExport').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(useBackupStore().recordMsg).toContain('已重新生成');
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
    document.getElementById('resetCancel').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(useUiStore().modal).toBe('');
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
    expect(css).toMatch(/\.filter-practice\s+select\s*\{[^}]*min-height\s*:\s*40px[^}]*font-size\s*:\s*16px/s);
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
    const r = await mountView('/exam');
    wrapper = r.app;
    const quiz = r.quiz;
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
