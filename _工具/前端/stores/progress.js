// 本科目学习记录状态：规范化、localStorage 落盘、滚动快照、草稿防抖与作答记录。
import { defineStore } from 'pinia';
import { NOTE_SAVE_DEBOUNCE } from '../utils/constants.js';
import { QuizCore } from '../utils/storage/core.js';
import { useCatalogStore } from './catalog.js';
import { useUiStore } from './ui.js';

let noteSaveTimer = null;
let afterSaveHook = null;

// 由主流程注册：保存后通知云同步标记 dirty 并刷新同步信息。
export function setAfterSaveHook(fn) { afterSaveHook = fn || null; }

export const useProgressStore = defineStore('progress', {
  state: () => ({
    st: QuizCore.normalizeState({}),
  }),
  getters: {
    dropWrongOnCorrect: s => !(s.st.opts && s.st.opts.dropWrongOnCorrect === false),
    answerMode: s => (s.st.opts && s.st.opts.answerMode === 'strict' ? 'strict' : 'lenient'),
  },
  actions: {
    loadFor(runtime) {
      if (!runtime) { this.st = QuizCore.normalizeState({}); return this.st; }
      const next = QuizCore.normalizeState(runtime.adapter.load());
      runtime.st = next;
      this.st = next;
      return next;
    },
    setSt(next) {
      this.st = QuizCore.normalizeState(next);
      const catalog = useCatalogStore();
      const rt = catalog.activeRuntime;
      if (rt) rt.st = this.st;
      return this.st;
    },
    saveLocalOnly() {
      const catalog = useCatalogStore();
      const rt = catalog.activeRuntime;
      if (!rt) return false;
      rt.st = this.st;
      return rt.adapter.save(this.st);
    },
    snapshotLocal() {
      const catalog = useCatalogStore();
      const rt = catalog.activeRuntime;
      if (!rt || !rt.snaps) return null;
      let res = null;
      try { res = rt.snaps.write(this.st); } catch (e) { res = null; }
      if (res && res.degraded && res.added) {
        useUiStore().showToast('浏览器存储空间不足，本地自动快照已降级为保留最近 3 份', 'warn');
      }
      return res;
    },
    save() {
      const ok = this.saveLocalOnly();
      this.snapshotLocal();
      if (afterSaveHook) { try { afterSaveHook(); } catch (e) { /* 忽略云标记失败 */ } }
      useUiStore().setSaveHint('已保存到本机浏览器', 'ok');
      return ok;
    },
    saveNoteDraft(id, value) {
      if (!id) return;
      const text = String(value == null ? '' : value);
      if (text) this.st.notes[id] = text; else delete this.st.notes[id];
      this.saveLocalOnly();
      if (noteSaveTimer) clearTimeout(noteSaveTimer);
      noteSaveTimer = setTimeout(() => {
        noteSaveTimer = null;
        this.save();
      }, NOTE_SAVE_DEBOUNCE);
    },
    // 从输入框同步草稿到状态，返回题号或 null。
    syncNoteInput(t) {
      if (!t || t.tagName !== 'TEXTAREA' || !t.dataset || !t.dataset.note) return null;
      const id = Number(t.dataset.note);
      if (!Number.isFinite(id) || id <= 0) return null;
      this.saveNoteDraft(id, t.value);
      return id;
    },
    cancelNoteTimer() {
      if (noteSaveTimer) clearTimeout(noteSaveTimer);
      noteSaveTimer = null;
    },
    // 记录一次真实作答（刷题判题 / 模考交卷 / 键盘 C、X），同时维护错题集合。
    recordAttempt(q, ok, pickStr) {
      const st = this.st;
      const a = st.attempts[q.id] || { total: 0, wrong: 0, lastWrongAt: 0, lastPick: '' };
      a.total = Math.max(0, +a.total || 0) + 1;
      a.lastPick = pickStr || '';
      if (ok) {
        st.right[q.id] = 1;
        if (this.dropWrongOnCorrect) delete st.wrong[q.id];
      } else {
        a.wrong = Math.max(0, +a.wrong || 0) + 1;
        a.lastWrongAt = Date.now();
        a.lastPick = pickStr || '';
        st.wrong[q.id] = { pick: pickStr || '', at: a.lastWrongAt };
        delete st.right[q.id];
      }
      st.attempts[q.id] = a;
      st.done[q.id] = ok ? 1 : 0;
    },
  },
});
