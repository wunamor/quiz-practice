// 全局轻提示、保存状态提示、界面显示配置与弹窗/抽屉/桌面浮层编排。
import { nextTick } from 'vue';
import { defineStore } from 'pinia';
import { normalizeUiConfig, effectiveUiOf, presetUi } from '../utils/uiConfig.js';
import { UI_MODULE_KEYS } from '../utils/constants.js';
import { isNarrowViewport } from '../utils/runtime.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore, setProgressUiHooks } from './progress.js';
import { useFiltersStore } from './filters.js';
import { useSettingsStore } from './settings.js';
import { getQuizHost } from './quizHost.js';

let toastTimer = null;

// 弹窗互斥探测：云冲突弹窗状态随云 store 留在 quiz 宿主，这里经宿主桥读取；
// 宿主尚未绑定时退回本 store 的 modal 状态，避免 ui.js 反向静态依赖 quiz/cloud。
function hostAnyModalOpen(ui) {
  const host = getQuizHost();
  if (host && typeof host.anyModalOpen === 'function') return !!host.anyModalOpen();
  return !!ui.modal;
}

// 云同步入口可见性探测：经宿主桥读取 cloud.available + 界面模块开关，未绑定时只看界面模块开关。
function hostPcCloudEntryVisible(ui) {
  const host = getQuizHost();
  if (host && typeof host.isPcCloudEntryVisible === 'function') return !!host.isPcCloudEntryVisible();
  return !!ui.effectiveUi.modules.cloud;
}

// 界面配置落盘：宿主已绑定时走 quiz.save()（进度保存 + 保存提示 + 云脏标记），否则退回 progress.save()。
function saveUiConfig() {
  const host = getQuizHost();
  if (host && typeof host.save === 'function') host.save();
  else useProgressStore().save();
}

export const useUiStore = defineStore('ui', {
  state: () => ({
    toast: { text: '', cls: '' },
    toastVisible: false,
    saveHint: { text: '', cls: '' },
    // 弹窗互斥：同一时间只打开一个模态框。
    modal: '',
    // 快捷键说明弹窗「以后不再自动显示」勾选态（打开时从全局设置回显）。
    helpDismissChecked: false,
    // 移动端设置抽屉 / 桌面设置菜单 / 桌面云浮层。
    panelOpen: false,
    pcSettingsOpen: false,
    pcCloudOpen: false,
    cloudFoldOpen: false,
  }),
  getters: {
    uiConfig() {
      const catalog = useCatalogStore();
      return normalizeUiConfig(catalog.rawUiConfig);
    },
    // 生效界面配置：运行时预设 + 当前科目学习记录里保存的 st.ui；读取 progress 是单向依赖。
    effectiveUi() {
      return effectiveUiOf(this.uiConfig, useProgressStore().st.ui);
    },
  },
  actions: {
    showToast(text, cls) {
      this.toast = { text: text || '', cls: cls || '' };
      this.toastVisible = !!text;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = null;
      if (text) {
        toastTimer = setTimeout(() => { this.toastVisible = false; toastTimer = null; }, 3600);
      }
    },
    hideToast() { this.toastVisible = false; },
    setSaveHint(text, cls) { this.saveHint = { text: text || '', cls: cls || '' }; },
    presetUi(compact) { return presetUi(this.uiConfig, compact); },
    // ---------- 界面显示配置（compact / 模块显隐） ----------
    // 把生效配置同步到 body：窄屏不强加 ui-compact，模块显隐走 data-ui-hide；云入口隐藏时顺手收起浮层。
    applyUiDom() {
      const eff = this.effectiveUi;
      const hide = Object.keys(eff.modules).filter(k => !eff.modules[k]);
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('ui-compact', eff.compact && !isNarrowViewport());
        document.body.setAttribute('data-ui-hide', hide.join(' '));
      }
      if (!hostPcCloudEntryVisible(this)) this.closePcCloud();
    },
    // 切换精简版预设：写入全局共用配置并同步到所有科目与云端。
    setUiCompact(checked) {
      const base = this.presetUi(!!checked);
      useSettingsStore().setUi({ compact: !!checked, modules: base.modules, updatedAt: Date.now() });
      this.applyUiDom();
    },
    // 切换单个界面模块显隐：以当前生效配置为基底覆盖，写入全局共用配置。
    setUiModule(key, checked) {
      const eff = this.effectiveUi;
      useSettingsStore().setUi({
        compact: eff.compact,
        modules: Object.assign({}, eff.modules, { [key]: !!checked }),
        updatedAt: Date.now(),
      });
      this.applyUiDom();
    },
    // 恢复默认界面配置：清空全局 ui 并更新 uiAt 时间戳，防止旧设备同步时覆盖重置。
    resetUi() {
      useSettingsStore().resetUi();
      this.applyUiDom();
    },
    // ---------- 弹窗与焦点编排 ----------
    // 弹窗/抽屉打开后的焦点落点（等下一帧 DOM 可见后聚焦）。
    focusEl(id) {
      if (typeof document === 'undefined' || !id) return;
      nextTick(() => {
        const el = document.getElementById(id);
        if (el && typeof el.focus === 'function') el.focus();
      });
    },
    openHelp() {
      if (!this.openModal('help')) return false;
      this.helpDismissChecked = !!useSettingsStore().ensureLoaded().shortcutHelpDismissed;
      this.focusEl('helpClose');
      return true;
    },
    closeHelp() {
      if (this.modal === 'help') {
        const settings = useSettingsStore();
        const prev = !!settings.ensureLoaded().shortcutHelpDismissed;
        const next = !!this.helpDismissChecked;
        if (prev !== next) settings.setShortcutHelpDismissed(next);
      }
      this.closeModal('help');
    },
    openStatsModal() {
      if (!this.openModal('stats')) return false;
      this.focusEl('statsClose');
      return true;
    },
    closeStatsModal() { this.closeModal('stats'); },
    statsAction(action) { if (action === 'close') this.closeStatsModal(); },
    openUiModal() {
      if (!this.openModal('ui')) return false;
      this.focusEl('uiClose');
      return true;
    },
    closeUiModal() { this.closeModal('ui'); },
    openPracticeModal() {
      if (!this.openModal('practice')) return false;
      this.focusEl('practiceClose');
      return true;
    },
    closePracticeModal() { this.closeModal('practice'); },
    openShortCheckModal() {
      if (!this.openModal('short-check')) return false;
      this.focusEl('shortCheckClose');
      return true;
    },
    closeShortCheckModal() { this.closeModal('short-check'); },
    openAiSettingsModal() {
      if (!this.openModal('ai-settings')) return false;
      this.focusEl('aiSettingsClose');
      return true;
    },
    closeAiSettingsModal() { this.closeModal('ai-settings'); },
    openAiNoticeModal() {
      if (!this.openModal('ai-notice')) return false;
      this.focusEl('aiNoticeConfirm');
      return true;
    },
    closeAiNoticeModal() { this.closeModal('ai-notice'); },
    openAiAskModal() {
      if (!this.openModal('ai-ask')) return false;
      this.focusEl('aiAskInput');
      return true;
    },
    closeAiAskModal() { this.closeModal('ai-ask'); },
    uiAction(action) {
      if (action === 'open') return this.openUiModal();
      if (action === 'close') { this.closeUiModal(); return; }
      if (action === 'reset') { this.resetUi(); return; }
      if (action === 'help') { this.closeUiModal(); this.openHelp(); }
    },
    // 顶栏摘要栏 / 抽屉内的「展开筛选」：窄屏时先打开设置抽屉。
    filterBarAction(action) {
      const filters = useFiltersStore();
      if (action === 'toggle') {
        if (isNarrowViewport() && !this.panelOpen) {
          filters.setFilterOpen(true);
          this.openPanel();
          return;
        }
        filters.setFilterOpen(!filters.filterOpen);
        return;
      }
      if (action === 'close') {
        filters.setFilterOpen(false);
        if (isNarrowViewport() && this.panelOpen) this.closePanel();
      }
    },
    // 弹窗互斥：其它模态打开时返回 false。
    openModal(name) {
      if (this.modal && this.modal !== name) return false;
      this.modal = name;
      this.pcSettingsOpen = false;
      this.pcCloudOpen = false;
      return true;
    },
    closeModal(name) { if (!name || this.modal === name) this.modal = ''; },
    closeAllTransient() {
      this.pcSettingsOpen = false;
      this.pcCloudOpen = false;
      this.panelOpen = false;
      if (typeof document !== 'undefined' && document.body) document.body.classList.remove('panel-open');
    },
    hiddenClassList(eff) {
      return UI_MODULE_KEYS.filter(k => !eff.modules[k]);
    },
    // ---- 移动端设置抽屉（body.panel-open 锁滚动） ----
    openPanel() {
      if (!isNarrowViewport()) return false;
      if (hostAnyModalOpen(this)) return false;
      this.panelOpen = true;
      this.pcSettingsOpen = false;
      this.pcCloudOpen = false;
      if (typeof document !== 'undefined' && document.body) document.body.classList.add('panel-open');
      this.focusEl('panelClose');
      return true;
    },
    closePanel() {
      const was = this.panelOpen;
      this.panelOpen = false;
      if (typeof document !== 'undefined' && document.body) document.body.classList.remove('panel-open');
      if (was && isNarrowViewport()) this.focusEl('panelToggle');
      return was;
    },
    panelAction(action) {
      if (action === 'toggle') { if (this.panelOpen) this.closePanel(); else this.openPanel(); }
      else if (action === 'open') this.openPanel();
      else if (action === 'close') this.closePanel();
    },
    // ---- 桌面端设置菜单 / 云同步浮层 ----
    openPcSettings() {
      if (isNarrowViewport()) return false;
      this.closePcCloud();
      this.pcSettingsOpen = true;
      return true;
    },
    closePcSettings() { this.pcSettingsOpen = false; },
    togglePcSettings() {
      if (this.pcSettingsOpen) this.closePcSettings(); else this.openPcSettings();
    },
    openPcCloud() {
      if (isNarrowViewport()) return false;
      if (!hostPcCloudEntryVisible(this)) return false;
      this.closePcSettings();
      this.pcCloudOpen = true;
      this.cloudFoldOpen = true;
      this.positionPcCloud();
      return true;
    },
    closePcCloud() { this.pcCloudOpen = false; },
    closePcLayers() { this.closePcSettings(); this.closePcCloud(); },
    // 把桌面云浮层锚定到齿轮按钮正下方（坐标由 JS 给，避免相对整个顶栏定位偏离）。
    positionPcCloud() {
      if (typeof document === 'undefined') return;
      const fold = document.getElementById('cloudFold');
      const btn = document.getElementById('pcSettingsBtn');
      if (!fold) return;
      if (!btn || typeof btn.getBoundingClientRect !== 'function' || typeof window.innerWidth !== 'number') {
        fold.style.top = '58px';
        fold.style.right = '14px';
        return;
      }
      const rect = btn.getBoundingClientRect();
      fold.style.top = Math.round(rect.bottom + 6) + 'px';
      fold.style.right = Math.max(10, Math.round(window.innerWidth - rect.right)) + 'px';
    },
  },
});

// 注册界面提示钩子：progress store 通过它弹快照降级提示与保存提示，从而无需反向静态 import ui.js。
setProgressUiHooks({
  showToast: (text, cls) => useUiStore().showToast(text, cls),
  setSaveHint: (text, cls) => useUiStore().setSaveHint(text, cls),
});
