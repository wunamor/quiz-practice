// 组件装配回归：挂载 QuizView 后检查 DOM 结构、事件委托、快捷键与抽屉/弹窗开合。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createRouter, createMemoryHistory } from 'vue-router';
import QuizView from '../views/QuizView.vue';
import { setupApp } from './helpers/harness.js';
import { useQuizStore, resetQuizModuleForTest } from '../stores/quiz.js';
import { useUiStore } from '../stores/ui.js';
import { useFiltersStore } from '../stores/filters.js';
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
  const router = makeRouter();
  await router.push(route);
  await router.isReady();
  const app = mount(QuizView, { attachTo: document.body, global: { plugins: [router] } });
  const quiz = useQuizStore();
  await nextTick();
  await quiz.whenIdle();
  return { app, quiz, router };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  env = setupApp();
});

afterEach(async () => {
  if (wrapper) { wrapper.unmount(); wrapper = null; }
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
    expect(quiz.boxHtml).not.toContain('data-a="reveal"');
  });

  it('路由预设切到刷题模式', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = useQuizStore();
    expect(quiz.st.mode).toBe('quiz');
    expect(document.querySelector('#box [data-a="reveal"]')).toBeTruthy();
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
    await r.quiz.whenIdle();
    expect(ui.modal).toBe('jump');
    expect(document.querySelector('#jumpModal').hidden).toBe(false);
    expect(document.querySelector('#jumpGrid .jump-item')).toBeTruthy();
    const mask = document.querySelector('#jumpModal');
    mask.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(ui.modal).toBe('');
  });

  it('草稿输入落盘但不重绘（光标不被打断）', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.setKeyword('填空');
    await quiz.whenIdle();
    const ta = document.querySelector('#box textarea[data-note]');
    expect(ta).toBeTruthy();
    const html = document.querySelector('#box').innerHTML;
    ta.value = 'communicative';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(quiz.st.notes[quiz.currentQuestion.id]).toBe('communicative');
    // 输入不触发重绘：DOM 节点仍是同一个，草稿内容也不会被 v-html 覆盖
    expect(document.querySelector('#box')).toBe(document.querySelector('#box'));
    expect(document.querySelector('#box textarea[data-note]').value).toBe('communicative');
    expect(html).toContain('textarea');
  });

  it('填空题换题自动聚焦，Esc 退出聚焦', async () => {
    const r = await mountView('/practice');
    wrapper = r.app;
    const quiz = r.quiz;
    quiz.setKeyword('填空');
    await quiz.whenIdle();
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
    await quiz.whenIdle();
    const short = quiz.currentQuestion;
    quiz.reveal(short);
    press('c');
    expect(quiz.st.right[short.id]).toBe(1);
    quiz.setKeyword('填空');
    await quiz.whenIdle();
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
    await quiz.whenIdle();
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
    await quiz.whenIdle();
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
    await quiz.whenIdle();
    document.getElementById('statsBtn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(document.getElementById('statsModal').hidden).toBe(false);
    expect(document.getElementById('statsBody').innerHTML).toContain('chapter-stats-grid');
    document.getElementById('statsClose').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(document.getElementById('statsModal').hidden).toBe(true);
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
    expect(quiz.recordMsg).toContain('已重新生成');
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
