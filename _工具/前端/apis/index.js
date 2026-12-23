// 题库 API 封装：优先用 QuizCloud 适配器；题号索引端点直接 fetch 补齐。
import { QuizCloud } from '../utils/storage/cloud.js';
import { readRuntimeConfig, canFetch } from '../utils/runtime.js';

let adapter = null;

export function getApiAdapter() {
  if (adapter) return adapter;
  try {
    const cfg = readRuntimeConfig();
    adapter = QuizCloud.createCloudAdapter({ baseUrl: cfg.apiBase, credentials: 'include', fetchImpl: typeof fetch === 'function' ? fetch : undefined });
  } catch (e) { adapter = null; }
  return adapter;
}

// 测试或本地覆盖：传 null 重置。
export function setApiAdapter(next) { adapter = next || null; }

export function getQuestionIndexPage(key, query) {
  const api = getApiAdapter();
  const base = (api && api.baseUrl) || readRuntimeConfig().apiBase;
  const qs = Object.keys(query || {})
    .filter(k => query[k] !== undefined && query[k] !== null && query[k] !== '')
    .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(query[k]))
    .join('&');
  if (!canFetch()) return Promise.reject(Object.assign(new Error('当前环境无法访问题库接口'), { code: 'network', status: 0 }));
  return fetch(base + '/subjects/' + encodeURIComponent(key) + '/question-index?' + qs,
    { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' } })
    .then(async r => {
      let payload = null;
      try { payload = await r.json(); } catch (e) { payload = null; }
      if (!r.ok) {
        const err = new Error((payload && payload.message) || '题号索引加载失败');
        err.status = r.status;
        err.code = (payload && payload.error) || ('http_' + r.status);
        throw err;
      }
      return payload || {};
    }, err => {
      if (err && err.name === 'AbortError') throw err;
      const e = new Error('网络不可用，请稍后再试');
      e.code = 'network';
      e.status = 0;
      throw e;
    });
}
