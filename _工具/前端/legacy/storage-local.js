// 本地存储模块：localStorage 适配器 + 本地小服务（quiz_server.py /api/state）适配器。
(function (global) {
  'use strict';

  // 浏览器 localStorage 适配器：读写失败时不抛异常，避免隐身模式或超额写崩刷题页。
  function createLocalAdapter(key, storage) {
    const store = storage || global.localStorage;
    return {
      name: 'local',
      // 读取并解析存档；没有存档或 JSON 损坏时返回 null
      load() {
        try { return JSON.parse(store.getItem(key) || 'null'); } catch (e) { return null; }
      },
      // 写入存档；返回是否成功（超额等异常只返回 false）
      save(state) {
        try { store.setItem(key, JSON.stringify(state)); return true; } catch (e) { return false; }
      },
    };
  }

  // 本地小服务适配器：保持 刷题.html 原有的 /api/state 读写能力，与云端存储互不影响。
  function createFileAdapter(subject, fetchImpl) {
    const doFetch = fetchImpl || global.fetch;
    const url = '/api/state?subject=' + encodeURIComponent(subject);
    return {
      name: 'file',
      // 当前环境是否具备调用本地服务的能力（需要 fetch）
      canUse() { return typeof doFetch === 'function'; },
      // 从本地文件读取学习记录；返回 state 或 null
      load() {
        return doFetch(url, { cache: 'no-store' }).then(r => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        }).then(data => (data && data.state) ? data.state : null);
      },
      // 把学习记录写回本地文件
      save(state) {
        return doFetch(url, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(state),
        }).then(r => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return true;
        });
      },
    };
  }

  global.QuizLocal = { createLocalAdapter, createFileAdapter };
})(typeof window !== 'undefined' ? window : globalThis);
