// 运行时配置：由 index.html 先加载的 ./config.js 注入 window.__QUIZ_CONFIG__。
import { LAST_SUBJECT_KEY } from './constants.js';

const DEFAULT_UI_CONFIG = {compact: true, modules: {}, compactModules: {}};

function normalizeSubjects(list) {
  return (Array.isArray(list) ? list : []).filter(s => s && typeof s.key === 'string' && s.key);
}

export function readRuntimeConfig() {
  const raw = (typeof window !== 'undefined' && window.__QUIZ_CONFIG__) || {};
  return {
    subjects: normalizeSubjects(raw.subjects),
    apiBase: typeof raw.apiBase === 'string' && raw.apiBase ? raw.apiBase : '/api/cloud',
    uiConfig: raw.uiConfig && typeof raw.uiConfig === 'object' ? raw.uiConfig : DEFAULT_UI_CONFIG,
  };
}

// 测试或本地调试可在初始化前整体替换配置。
export function setRuntimeConfig(partial) {
  if (typeof window === 'undefined') return;
  window.__QUIZ_CONFIG__ = Object.assign({}, window.__QUIZ_CONFIG__ || {}, partial || {});
}

// 当前环境是否允许发起题库请求：与旧模板 canFetch 同口径。
export function canFetch() {
  return typeof fetch === 'function';
}

// 只有 http(s) 页面才探测云端服务，file:// 离线打开保持纯本地。
export function canCloudProbe() {
  return canFetch() && typeof location !== 'undefined' && /^https?:$/.test(String(location.protocol || 'https:'));
}

export function getLocation() {
  try { if (typeof location !== 'undefined') return location; } catch (e) {}
  return (typeof window !== 'undefined' && window.location) || null;
}

export function getHistory() {
  try { if (typeof history !== 'undefined') return history; } catch (e) {}
  return (typeof window !== 'undefined' && window.history) || null;
}

export function isNarrowViewport() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(max-width: 760px)').matches;
}

export function hasPhysicalKeyboard() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

export function readSubjectFromUrl() {
  try {
    const loc = getLocation();
    const search = loc && loc.search ? String(loc.search) : '';
    const m = /[?&]subject=([^&#]*)/.exec(search);
    if (!m) return '';
    return decodeURIComponent(String(m[1]).replace(/\+/g, ' '));
  } catch (e) { return ''; }
}

// 读取上次答题的科目 key（仅本机 localStorage）；无记录或存储异常时返回空串。
export function readLastSubjectKey() {
  try {
    if (typeof localStorage === 'undefined') return '';
    const v = localStorage.getItem(LAST_SUBJECT_KEY);
    return typeof v === 'string' ? v.trim() : '';
  } catch (e) { return ''; }
}

// 记录上次答题的科目 key；空值与存储异常（隐私模式/配额拒绝）静默忽略。
export function writeLastSubjectKey(key) {
  try {
    const k = String(key == null ? '' : key).trim();
    if (!k || typeof localStorage === 'undefined') return false;
    localStorage.setItem(LAST_SUBJECT_KEY, k);
    return true;
  } catch (e) { return false; }
}

// 写回 ?subject=<key>：保留其余查询参数与 hash，旧链接格式不变。
export function writeSubjectUrl(key, push) {
  try {
    const loc = getLocation(), hist = getHistory();
    if (!loc || !hist) return;
    const pathname = String(loc.pathname || '/quiz/');
    const hash = String(loc.hash || '');
    const rawParts = String(loc.search || '').replace(/^\?/, '').split('&').filter(Boolean);
    const rest = rawParts.filter(part => {
      const rawKey = part.split('=')[0] || '';
      let k = rawKey;
      try { k = decodeURIComponent(rawKey); } catch (e) {}
      return k !== 'subject';
    });
    const query = ['subject=' + encodeURIComponent(key)].concat(rest).join('&');
    const url = pathname + '?' + query + hash;
    if (push && typeof hist.pushState === 'function') hist.pushState({subject: key}, '', url);
    else if (typeof hist.replaceState === 'function') hist.replaceState({subject: key}, '', url);
  } catch (e) {}
}

// 全局确认框：非浏览器环境默认放行。
export function globalConfirm(msg) {
  try { if (typeof confirm === 'function') return confirm(msg); } catch (e) {}
  return true;
}

export function globalPrompt(msg, def) {
  try { if (typeof prompt === 'function') return prompt(msg, def); } catch (e) {}
  return null;
}
