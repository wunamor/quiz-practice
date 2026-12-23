// 云端存储模块：只负责通过 HTTPS 调 /api/cloud/*，不接触 MySQL，也不依赖题库数据。
// 默认同源请求；跨源部署时由调用方传入完整 baseUrl 与 credentials: 'include'。
(function (global) {
  'use strict';

  // 把非 2xx 响应统一成带 status / code / payload 的错误对象，方便界面按错误码提示。
  function createCloudError(status, payload, fallback) {
    const message = (payload && payload.message) || fallback || ('请求失败（HTTP ' + status + '）');
    const err = new Error(message);
    err.name = 'CloudError';
    err.status = status;
    err.code = (payload && payload.error) || ('http_' + status);
    err.payload = payload || null;
    if (payload && payload.record !== undefined) err.record = payload.record;
    return err;
  }

  // 创建云端适配器：默认同源携带 Cookie，跨源部署时传 credentials: 'include'；body 用 JSON 传递。
  function createCloudAdapter(opts) {
    opts = opts || {};
    const base = (opts.baseUrl || '/api/cloud').replace(/\/+$/, '');
    const doFetch = opts.fetchImpl || global.fetch;
    const credentials = opts.credentials || 'same-origin';

    // 拼接查询串：跳过 undefined / null / 空字符串，避免出现无意义的参数。
    function buildQuery(query) {
      if (!query) return '';
      const pairs = Object.keys(query)
        .filter(k => query[k] !== undefined && query[k] !== null && query[k] !== '')
        .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(query[k]));
      return pairs.length ? ('?' + pairs.join('&')) : '';
    }

    // 发起请求并解析 JSON；网络失败和非 2xx 都转成 CloudError 抛出。
    // options.signal 透传给 fetch，供单页应用切换科目/搜索时取消过期请求。
    async function request(method, path, body, query, options) {
      const init = { method, credentials, cache: 'no-store', headers: {Accept: 'application/json'} };
      if (options && options.signal) init.signal = options.signal;
      if (body !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      let resp;
      try {
        resp = await doFetch(base + path + buildQuery(query), init);
      } catch (e) {
        if (e && (e.name === 'AbortError' || e.code === 20)) throw e;
        const err = new Error('网络不可用，请稍后再试');
        err.name = 'CloudError';
        err.status = 0;
        err.code = 'network';
        throw err;
      }
      let payload = null;
      try { payload = await resp.json(); } catch (e) { payload = null; }
      if (!resp.ok) throw createCloudError(resp.status, payload);
      return payload || {};
    }

    // 用户名、密码、邀请码只放在请求体里，不进 URL，避免出现在访问日志。
    return {
      baseUrl: base,
      health: () => request('GET', '/health').then(d => !!(d && d.ok)),
      setup: (payload) => request('POST', '/setup', payload),
      register: (payload) => request('POST', '/register', payload),
      login: (payload) => request('POST', '/login', payload),
      logout: () => request('POST', '/logout', {}),
      me: () => request('GET', '/me'),
      updateUsername: (username) => request('PATCH', '/me/username', {username}),
      changePassword: (payload) => request('PATCH', '/me/password', payload),
      getRecord: (subject) => request('GET', '/records/' + encodeURIComponent(subject)),
      putRecord: (subject, payload) => request('PUT', '/records/' + encodeURIComponent(subject), payload),
      // 统一题库公开接口：科目清单、分页题目与后端组卷模考。
      getSubjects: (options) => request('GET', '/subjects', undefined, undefined, options),
      // 科目考纲标签目录与逐题映射（章节/知识点筛选与按章正确率统计共用）。
      getTags: (subjectKey, options) =>
        request('GET', '/subjects/' + encodeURIComponent(subjectKey) + '/tags', undefined, undefined, options),
      getQuestions: (subjectKey, query, options) =>
        request('GET', '/subjects/' + encodeURIComponent(subjectKey) + '/questions', undefined, query, options),
      createExam: (subjectKey, payload, options) =>
        request('POST', '/subjects/' + encodeURIComponent(subjectKey) + '/exam', payload || {}, undefined, options),
      listUsers: () => request('GET', '/admin/users'),
      createUser: (payload) => request('POST', '/admin/users', payload),
      updateUser: (id, payload) => request('PATCH', '/admin/users/' + encodeURIComponent(id), payload),
      listInvites: () => request('GET', '/admin/invites'),
      createInvite: (payload) => request('POST', '/admin/invites', payload),
      revokeInvite: (id) => request('DELETE', '/admin/invites/' + encodeURIComponent(id)),
    };
  }

  global.QuizCloud = { createCloudAdapter, createCloudError };
})(typeof window !== 'undefined' ? window : globalThis);
