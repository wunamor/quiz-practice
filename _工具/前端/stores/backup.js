// 学习记录备份与本地快照：导出文本、复制/下载、导入解析、快照恢复。
// 这是 quiz.js 拆分计划的 Phase 2。本 store 只管「备份文档」本身——凡是要把一份状态灌回正在运行的
// 题库窗口 / 视图 / 存档，一律通过 quizHost.applyImportedState() 回调核心，避免 backup → quiz 的反向静态依赖。
// 依赖方向：quiz.js → backup.js（静态 import 做门面）；backup.js 只用叶子 store + 运行时注入的宿主闭包。
import { defineStore } from 'pinia';
import { buildRecordText, parseRecordText, downloadRecordText, copyText } from '../utils/backup.js';
import { globalConfirm } from '../utils/runtime.js';
import { RECORD_APP } from '../utils/constants.js';
import { useCatalogStore } from './catalog.js';
import { useProgressStore } from './progress.js';
import { useUiStore } from './ui.js';
import { useCloudStore } from './cloud.js';
import { getQuizHost } from './quizHost.js';

export const useBackupStore = defineStore('backup', {
  state: () => ({
    recordSnaps: [],
    recordText: '',
    recordMsg: '',
    recordMsgCls: '',
  }),
  actions: {
    // 生成当前记录备份文本（含只读账号信息，不含密码）；active 为当前科目 runtime。
    buildRecordText() {
      const catalog = useCatalogStore();
      return buildRecordText({
        active: catalog.activeRuntime,
        state: useProgressStore().st,
        account: useCloudStore().accountInfo(),
      });
    },
    // 解析并校验备份文本：非法 JSON / 跨科目 / 无学习记录字段都会返回 { error }。
    parseRecordText(text) { return parseRecordText(text, { active: useCatalogStore().activeRuntime }); },
    // textarea 双向绑定的写入点（RecordDialog 由直接赋值改用此 setter）。
    setRecordText(v) { this.recordText = v; },
    // 备份弹窗底部的状态提示（文本 + 样式类）。
    setRecordMsg(text, cls) { this.recordMsg = text || ''; this.recordMsgCls = cls || ''; },
    // 刷新本地滚动快照列表（数据来自当前科目 runtime 的 snapshot store）。
    refreshRecordSnaps() {
      const rt = useCatalogStore().activeRuntime;
      this.recordSnaps = rt && rt.snaps && typeof rt.snaps.list === 'function' ? rt.snaps.list() : [];
    },
    // 打开备份弹窗：切 UI 模态、生成文本、刷新快照列表。
    openRecordModal() {
      const ui = useUiStore();
      if (!ui.openModal('record')) return false;
      this.recordText = this.buildRecordText();
      this.setRecordMsg('已生成当前记录备份；换手机或清缓存前请先复制/下载保存。');
      this.refreshRecordSnaps();
      return true;
    },
    // 弹窗按钮分发：export / copy / download / import / close。import 与快照恢复都经宿主回灌核心。
    recordAction(action, text) {
      const ui = useUiStore();
      if (action === 'close') { ui.closeModal('record'); return; }
      if (action === 'export') {
        this.recordText = this.buildRecordText();
        this.setRecordMsg('已重新生成当前记录备份。', 'ok');
        return this.recordText;
      }
      if (action === 'copy') { this.doCopy(text); return; }
      if (action === 'download') { this.doDownload(text); return; }
      if (action === 'import') { this.doImport(text); }
    },
    // 复制备份文本到剪贴板；浏览器拒绝自动复制时给出手动提示。
    doCopy(t) {
      const text = String(t || '').trim();
      if (!text) { this.setRecordMsg('文本框是空的，请先点“生成备份”。', 'warn'); return; }
      copyText(text).then(() => this.setRecordMsg('备份文本已复制。', 'ok'))
        .catch(() => this.setRecordMsg('浏览器不允许自动复制，请长按文本框全选复制。', 'warn'));
    },
    // 下载备份文本为 .json。
    doDownload(t) {
      const text = String(t || '').trim();
      if (!text) { this.setRecordMsg('文本框是空的，请先点“生成备份”。', 'warn'); return; }
      const subject = useCatalogStore().activeSubject;
      downloadRecordText(text, subject ? subject.name : '');
      this.setRecordMsg('已开始下载备份文件。', 'ok');
    },
    // 导入：解析校验 → 二次确认 → 经宿主把状态灌回核心 → 关窗并提示。
    doImport(text) {
      const parsed = this.parseRecordText(text);
      if (parsed.error) { this.setRecordMsg(parsed.error, 'warn'); return; }
      if (!globalConfirm('确定用文本框里的备份覆盖当前学习记录吗？当前记录会被替换。')) return;
      const host = getQuizHost();
      if (!host || typeof host.applyImportedState !== 'function') return;
      host.applyImportedState(parsed.state);
      const ui = useUiStore();
      ui.closeModal('record');
      ui.setSaveHint('已导入并保存到本机浏览器', 'ok');
    },
    // 恢复某个本地快照：读取 → 包成备份格式 → 校验 → 二次确认 → 经宿主回灌核心 → 刷新快照列表。
    restoreSnapshot(slot) {
      const rt = useCatalogStore().activeRuntime;
      if (!rt || !rt.snaps) return false;
      const text = rt.snaps.readText(slot);
      if (!text) { this.setRecordMsg('这份快照已不存在或读取失败。', 'warn'); return false; }
      let raw = null;
      try { raw = JSON.parse(text); } catch (e) { raw = null; }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { this.setRecordMsg('快照内容已损坏，无法恢复。', 'warn'); return false; }
      const parsed = parseRecordText(JSON.stringify({ app: RECORD_APP, version: 1, subject: rt.subject.name, subjectKey: rt.key, state: raw }), { active: rt });
      if (parsed.error) { this.setRecordMsg(parsed.error, 'warn'); return false; }
      if (!globalConfirm('用这份本地快照覆盖当前学习记录吗？当前进度会被替换。')) return false;
      const host = getQuizHost();
      if (!host || typeof host.applyImportedState !== 'function') return false;
      host.applyImportedState(parsed.state);
      this.setRecordMsg('已从本地快照恢复并保存到本机浏览器。', 'ok');
      this.refreshRecordSnaps();
      return true;
    },
  },
});
