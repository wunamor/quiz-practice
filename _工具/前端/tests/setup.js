// Vitest 环境补丁：jsdom 缺少的浏览器 API 与可控制的确认框/媒体查询。
import { beforeEach, vi } from 'vitest';

// 媒体查询：默认按「桌面 + 有实体键盘」返回，测试里可用 setMatches 改写。
const queries = new Map();
function mq(query) {
  if (!queries.has(query)) queries.set(query, false);
  const listeners = new Set();
  const obj = {
    media: query,
    get matches() { return queries.get(query); },
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
    onchange: null,
    dispatch: () => listeners.forEach(fn => fn(obj)),
  };
  return obj;
}
const mqls = new Map();
window.matchMedia = q => {
  if (!mqls.has(q)) mqls.set(q, mq(q));
  return mqls.get(q);
};
window.__setMediaMatches = (q, on) => {
  queries.set(q, !!on);
  if (mqls.has(q)) mqls.get(q).dispatch();
};

// 下载与剪贴板：createObjectURL 在 jsdom 里不存在，clipboard 也不一定可用。
window.URL.createObjectURL = vi.fn(() => 'blob:fake');
window.URL.revokeObjectURL = vi.fn();
if (!navigator.clipboard) Object.defineProperty(navigator, 'clipboard', { value: {}, configurable: true });
navigator.clipboard.writeText = navigator.clipboard.writeText || (() => Promise.resolve());

// 布局相关 API 在 jsdom 里缺失，组件里有调用点。
window.ResizeObserver = window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
window.IntersectionObserver = window.IntersectionObserver || class { observe() {} unobserve() {} disconnect() {} };
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
if (!Window.prototype.scrollTo) Window.prototype.scrollTo = function () {};

// confirm / prompt：默认放行，测试可覆盖返回值。
let confirmAnswer = true;
let promptAnswer = null;
window.__setConfirm = v => { confirmAnswer = v; };
window.__setPrompt = v => { promptAnswer = v; };
window.confirm = () => confirmAnswer;
window.prompt = () => promptAnswer;
globalThis.confirm = window.confirm;
globalThis.prompt = window.prompt;

beforeEach(() => {
  localStorage.clear();
  window.__setMediaMatches('(max-width: 760px)', false);
  window.__setMediaMatches('(hover: hover) and (pointer: fine)', true);
  window.__setConfirm(true);
  window.__setPrompt(null);
  document.body.className = '';
  document.body.removeAttribute('data-ui-hide');
});
