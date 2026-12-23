// 全局轻提示、保存状态提示与桌面端界面显示配置。
import { defineStore } from 'pinia';
import { normalizeUiConfig, effectiveUiOf, presetUi } from '../utils/uiConfig.js';
import { UI_MODULE_KEYS } from '../utils/constants.js';
import { useCatalogStore } from './catalog.js';

let toastTimer = null;

export const useUiStore = defineStore('ui', {
  state: () => ({
    toast: { text: '', cls: '' },
    toastVisible: false,
    saveHint: { text: '', cls: '' },
    // 弹窗互斥：同一时间只打开一个模态框。
    modal: '',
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
    effectiveUi(savedUi) { return effectiveUiOf(this.uiConfig, savedUi || null); },
    presetUi(compact) { return presetUi(this.uiConfig, compact); },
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
    },
    hiddenClassList(eff) {
      return UI_MODULE_KEYS.filter(k => !eff.modules[k]);
    },
    // ---- 移动端设置抽屉 ----
    openPanel() {
      this.panelOpen = true;
      this.pcSettingsOpen = false;
      this.pcCloudOpen = false;
      return true;
    },
    closePanel() {
      const was = this.panelOpen;
      this.panelOpen = false;
      return was;
    },
    panelAction(action) {
      if (action === 'toggle') { if (this.panelOpen) this.closePanel(); else this.openPanel(); }
      else if (action === 'open') this.openPanel();
      else if (action === 'close') this.closePanel();
    },
    // ---- 桌面端设置浮层 ----
    openPcSettings() {
      this.pcSettingsOpen = true;
      this.pcCloudOpen = false;
    },
    closePcSettings() { this.pcSettingsOpen = false; },
    togglePcSettings() {
      if (this.pcSettingsOpen) this.closePcSettings(); else this.openPcSettings();
    },
    openPcCloud() {
      this.pcCloudOpen = true;
      this.pcSettingsOpen = false;
      this.cloudFoldOpen = true;
    },
    closePcCloud() { this.pcCloudOpen = false; },
  },
});
