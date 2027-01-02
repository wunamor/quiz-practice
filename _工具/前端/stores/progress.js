// 本科目学习记录状态：规范化、localStorage 落盘、滚动快照、草稿防抖与作答记录。
import { defineStore } from 'pinia';
import { NOTE_SAVE_DEBOUNCE } from '../utils/constants.js';
import { QuizCore } from '../utils/storage/core.js';
import { setOptionShuffle } from '../utils/quiz.js';
import { useCatalogStore } from './catalog.js';
import { useSettingsStore } from './settings.js';
import { writeLastSubjectKey } from '../utils/runtime.js';

let noteSaveTimer = null;
let afterSaveHook = null;
// 界面提示钩子：由 ui.js 注册（ui → progress 单向依赖），避免 progress 反向 import ui.js 形成静态循环。
let uiHooks = { showToast: null, setSaveHint: null };

// 由主流程注册：保存后通知云同步标记 dirty 并刷新同步信息。
export function setAfterSaveHook(fn) { afterSaveHook = fn || null; }
// 由 ui.js 注册：快照降级 / 保存提示需要写 ui store，但 progress 不能反向静态依赖 ui。
export function setProgressUiHooks(next) { uiHooks = Object.assign({}, uiHooks, next || {}); }

export const useProgressStore = defineStore('progress', {
  state: () => ({
    st: QuizCore.normalizeState({}),
  }),
  getters: {
    dropWrongOnCorrect: s => !(s.st.opts && s.st.opts.dropWrongOnCorrect === false),
    answerMode: s => (s.st.opts && s.st.opts.answerMode === 'strict' ? 'strict' : 'lenient'),
    // 按科目独立的简答/填空自动对照模式：
    // 1) global-settings.shortAnswerCheckBySubject[activeKey] 优先
    // 2) 回退旧版显式保存的 st.opts.shortAnswerCheckMode
    // 3) 默认：英语科目 -> 'strict'，其余科目 -> 'off'
    shortAnswerCheckMode: s => {
      const catalog = useCatalogStore();
      const subj = catalog.activeSubject;
      return QuizCore.resolveShortAnswerCheckMode(
        catalog.activeKey,
        subj ? subj.name : '',
        useSettingsStore().data.shortAnswerCheckBySubject,
        s.st.opts,
      );
    },
    // 选项乱序默认开启；旧存档没有该字段时按 true 处理。
    shuffleOptions: s => !(s.st.opts && s.st.opts.shuffleOptions === false),
    // 英语自动发音：默认仅自动读单词，句子默认不自动读。
    autoSpeakWord: s => !(s.st.opts && s.st.opts.autoSpeakWord === false),
    autoSpeakSentence: s => !!(s.st.opts && s.st.opts.autoSpeakSentence === true),
    requeueScope: s => (s.st.opts && ['off', 'wrongRemain', 'all'].includes(s.st.opts.requeueScope) ? s.st.opts.requeueScope : 'wrongRemain'),
    requeueCollections: s => (s.st.opts && Array.isArray(s.st.opts.requeueCollections) ? s.st.opts.requeueCollections : ['wrongRemain', 'remain']),
    requeueBase: s => {
      const n = Number(s.st.opts && s.st.opts.requeueBase);
      return Number.isInteger(n) && n >= 1 && n <= 50 ? n : 6;
    },
    requeueMultiplier: s => {
      const n = Number(s.st.opts && s.st.opts.requeueMultiplier);
      return Number.isFinite(n) && n >= 1 && n <= 5 ? Math.round(n * 10) / 10 : 2;
    },
    requeueMaxRetries: s => {
      const n = Number(s.st.opts && s.st.opts.requeueMaxRetries);
      return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 2;
    },
  },
  actions: {
    loadFor(runtime) {
      const settings = useSettingsStore();
      settings.ensureLoaded();
      if (!runtime) {
        this.st = settings.applyToState(QuizCore.normalizeState({}));
        setOptionShuffle(this.shuffleOptions);
        return this.st;
      }
      const next = settings.applyToState(QuizCore.normalizeState(runtime.adapter.load()));
      runtime.st = next;
      this.st = next;
      // 切科/启动加载后把全局共用乱序开关同步给选项渲染模块。
      setOptionShuffle(this.shuffleOptions);
      return next;
    },
    setSt(next) {
      const settings = useSettingsStore();
      settings.ensureLoaded();
      this.st = settings.applyToState(QuizCore.normalizeState(next));
      setOptionShuffle(this.shuffleOptions);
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
      if (catalog.activeKey === rt.key) writeLastSubjectKey(rt.key);
      return rt.adapter.save(this.st);
    },
    snapshotLocal() {
      const catalog = useCatalogStore();
      const rt = catalog.activeRuntime;
      if (!rt || !rt.snaps) return null;
      let res = null;
      try { res = rt.snaps.write(this.st); } catch (e) { res = null; }
      if (res && res.degraded && res.added && uiHooks.showToast) {
        uiHooks.showToast('浏览器存储空间不足，本地自动快照已降级为保留最近 3 份', 'warn');
      }
      return res;
    },
    save() {
      const ok = this.saveLocalOnly();
      this.snapshotLocal();
      if (afterSaveHook) { try { afterSaveHook(); } catch (e) { /* 忽略云标记失败 */ } }
      if (uiHooks.setSaveHint) uiHooks.setSaveHint('已保存到本机浏览器', 'ok');
      return ok;
    },
    // 页面隐藏/离开前同步落盘：取消防抖定时器，把状态与草稿写入 localStorage、补本地快照并标脏。
    flushPendingSave() {
      const hadPending = !!noteSaveTimer;
      this.cancelNoteTimer();
      const ok = this.saveLocalOnly();
      this.snapshotLocal();
      // 只有确实冲刷了未落盘草稿防抖时才标脏，避免切前后台把已同步状态误标为 dirty。
      if (hadPending && afterSaveHook) { try { afterSaveHook(); } catch (e) { /* 忽略云标记失败 */ } }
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
    // opts.deferMaster=true 用于「剩余错题」会话内重练答对：只记作答次数与 done，不提前写 right 或删 wrong，
    // 等本轮末尾「↺ 巩固」再确认一次（或下一轮重刷）通过后再移出。
    recordAttempt(q, ok, pickStr, opts) {
      const deferMaster = !!(opts && opts.deferMaster);
      const st = this.st;
      const a = st.attempts[q.id] || { total: 0, wrong: 0, lastWrongAt: 0, lastPick: '' };
      a.total = Math.max(0, +a.total || 0) + 1;
      a.lastPick = pickStr || '';
      if (ok) {
        if (!deferMaster) {
          st.right[q.id] = 1;
          if (this.dropWrongOnCorrect) delete st.wrong[q.id];
        }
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
