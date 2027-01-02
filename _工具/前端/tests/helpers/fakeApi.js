// 单元测试用的假后端：实现统一 SPA 会用到的 /api/cloud 端点最小子集（分页、索引、模考、标签、账号）。
// 目标是锁住前端请求口径与状态机，不验证后端真实行为（后端另有 云端存储\自测\api_test.js）。

export function makeQuestion(id, extra = {}) {
  return Object.assign({
    id,
    uid: `test:${id}`,
    type: 'single',
    stem: `题目 ${id}`,
    options: [
      { key: 'A', text: `甲${id}` },
      { key: 'B', text: `乙${id}` },
      { key: 'C', text: `丙${id}` },
      { key: 'D', text: `丁${id}` },
    ],
    answerLetters: 'A',
    answer: '',
    answerSource: '正确答案',
    count: 1,
    sources: ['作业-01'],
    explain: `第 ${id} 题解析`,
    explainSource: '原页解析',
    chapter: 'c01',
    points: ['p01'],
  }, extra);
}

// 默认题库：单选 / 多选 / 判断 / 填空 / 简答各一到，外加若干单选用于分页。
export function defaultQuestions() {
  const list = [
    makeQuestion(1),
    makeQuestion(2, { type: 'multi', answerLetters: 'AB', stem: '多选题干' }),
    makeQuestion(3, { type: 'judge', options: [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }], answerLetters: 'A', stem: '判断题干' }),
    makeQuestion(4, { type: 'blank', options: [], answerLetters: '', answer: 'communication/communicative', stem: '填空：用 `communicate` 的形容词形式填空' }),
    makeQuestion(5, { type: 'short', options: [], answerLetters: '', answer: '参考答案要点', stem: '简答题干' }),
    makeQuestion(6, { count: 3, chapter: 'c02', points: ['p02'] }),
    makeQuestion(7, { answerSource: '我的答案' }),
    makeQuestion(8, { answerSource: '原页无答案', answerLetters: '', answer: '' }),
    makeQuestion(9, { chapter: 'c02', points: ['p02'] }),
    makeQuestion(10),
  ];
  for (let id = 11; id <= 70; id++) list.push(makeQuestion(id));
  return list;
}

export function defaultTags() {
  return {
    chapters: [
      { key: 'c01', name: '第一章' },
      { key: 'c02', name: '第二章' },
    ],
    points: [
      { key: 'p01', name: '知识点甲', chapter: 'c01' },
      { key: 'p02', name: '知识点甲', chapter: 'c02' },
    ],
    questions: {},
    tagsVersion: 1,
    version: 1,
  };
}

function fillTags(questions) {
  const map = {};
  questions.forEach(q => { map[q.id] = { chapter: q.chapter, points: q.points }; });
  return map;
}

function groupOf(type) {
  return ['single', 'multi', 'judge'].includes(type) ? type : 'short';
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
    async text() { return JSON.stringify(body); },
  };
}

function parseUrl(url) {
  const u = new URL(url, 'http://localhost/');
  const query = {};
  u.searchParams.forEach((v, k) => { query[k] = v; });
  return { path: u.pathname, query };
}

export function createFakeApi(opts = {}) {
  const questions = opts.questions || defaultQuestions();
  const tags = Object.assign({}, opts.tags || defaultTags(), { questions: fillTags(questions) });
  const calls = [];
  const state = {
    version: 7,
    examCount: 3,
    me: null,
    users: [],
    invites: [],
    records: new Map(),
    rejectQuestions: opts.rejectQuestions || null,
    rejectSubjects: opts.rejectSubjects || null,
    subjects: Array.isArray(opts.subjects) ? opts.subjects : [],
    questionsDelay: 0,
  };

  function filtered(query) {
    let list = questions.slice();
    if (query.ids) {
      const ids = String(query.ids).split(',').map(s => Number(String(s).split(':').pop()));
      list = ids.map(id => list.find(q => q.id === id)).filter(Boolean);
    }
    if (query.types) {
      const types = String(query.types).split(',');
      list = list.filter(q => types.includes(groupOf(q.type)));
    }
    if (query.kw) {
      const tokens = String(query.kw).trim().toLowerCase().split(/[\s\u3000]+/).filter(Boolean);
      if (tokens.length) {
        list = list.filter(q => {
          const stem = String(q.stem || '').toLowerCase();
          return tokens.every(tok => stem.includes(tok));
        });
      }
    }
    if (query.chapter) list = list.filter(q => q.chapter === query.chapter);
    if (query.points) {
      const sel = String(query.points).split(',');
      list = list.filter(q => (q.points || []).some(k => sel.includes(k)));
    }
    if (query.hot === '1' || query.hot === 'true') list = list.filter(q => q.count > 1);
    if (query.exclude) {
      const ex = new Set(String(query.exclude).split(',').map(s => Number(String(s).split(':').pop())));
      list = list.filter(q => !ex.has(q.id));
    }
    if (query.order === 'rand') {
      const seed = String(query.seed || '0');
      let h = 2166136261 >>> 0;
      for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
      list = list.slice().sort((a, b) => ((a.id * 7 + h) % 97) - ((b.id * 7 + h) % 97));
    }
    return list;
  }

  async function fetchImpl(url, init = {}) {
    const method = (init.method || 'GET').toUpperCase();
    const { path, query } = parseUrl(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path, query, body, headers: init.headers || {} });
    if (init.signal && init.signal.aborted) {
      const err = new Error('aborted'); err.name = 'AbortError'; throw err;
    }

    if (path.endsWith('/health')) return jsonResponse({ ok: opts.healthOk !== false });
    if (path.endsWith('/subjects')) {
      if (state.rejectSubjects) {
        return jsonResponse(
          { error: state.rejectSubjects.code || 'boom', message: state.rejectSubjects.message || '科目接口炸了' },
          state.rejectSubjects.status || 500
        );
      }
      return jsonResponse({ subjects: state.subjects });
    }
    if (/^\/api\/cloud\/subjects\/[^/]+\/tags$/.test(path) && method === 'GET') return jsonResponse(tags);
    if (/^\/api\/cloud\/subjects\/[^/]+\/question-index$/.test(path) && method === 'GET') {
      const list = filtered(query);
      const offset = Number(query.offset) || 0;
      const limit = Number(query.limit) || 1000;
      const slice = list.slice(offset, offset + limit);
      return jsonResponse({
        total: list.length,
        items: slice.map(q => ({ id: q.id, type: groupOf(q.type), chapter: q.chapter, points: q.points, count: q.count })),
        hasMore: offset + slice.length < list.length,
      });
    }
    if (/^\/api\/cloud\/subjects\/[^/]+\/exam$/.test(path) && method === 'POST') {
      const list = filtered(query).filter(q => ['single', 'multi', 'judge'].includes(groupOf(q.type)));
      return jsonResponse({ items: list.slice(0, state.examCount), total: list.length, version: state.version });
    }
    if (/^\/api\/cloud\/subjects\/[^/]+\/questions$/.test(path) && method === 'GET') {
      if (state.rejectQuestions) {
        return jsonResponse({ error: state.rejectQuestions.code || 'boom', message: state.rejectQuestions.message || '炸了' }, state.rejectQuestions.status || 500);
      }
      const list = filtered(query);
      const offset = Number(query.offset) || 0;
      const limit = Number(query.limit) || 30;
      const slice = list.slice(offset, offset + limit);
      const countQuery = Object.assign({}, query);
      delete countQuery.types;
      const countList = filtered(countQuery);
      const counts = { single: 0, multi: 0, judge: 0, short: 0 };
      countList.forEach(q => { counts[groupOf(q.type)] += 1; });
      return jsonResponse({
        total: list.length,
        items: slice,
        offset,
        nextOffset: offset + slice.length,
        hasMore: offset + slice.length < list.length,
        version: state.version,
        typeCounts: counts,
      });
    }
    // ---- 账号与记录 ----
    if (path.endsWith('/login') || path.endsWith('/register')) {
      if (opts.loginFails) return jsonResponse({ error: 'bad_credentials', message: '用户名或密码错误' }, 401);
      state.me = { id: 1, username: (body && body.username) || 'tester', role: opts.role || 'user', used_bytes: 100, quota_bytes: 5 * 1048576 };
      return jsonResponse({ user: state.me });
    }
    if (path.endsWith('/logout')) { state.me = null; return jsonResponse({ ok: true }); }
    if (path.endsWith('/me')) {
      if (!state.me) return jsonResponse({ error: 'unauthorized' }, 401);
      return jsonResponse({ user: state.me });
    }
    const recordMatch = /^\/api\/cloud\/records\/([^/]+)$/.exec(path);
    if (recordMatch) {
      const key = decodeURIComponent(recordMatch[1]);
      if (method === 'GET') {
        const rec = state.records.get(key);
        if (!rec) return jsonResponse({ record: null });
        return jsonResponse({ record: rec });
      }
      if (method === 'PUT') {
        const prev = state.records.get(key);
        if (opts.conflictOnPut && !prev) opts.conflictOnPut = false;
        if (prev && opts.conflictOnPut) {
          return jsonResponse({ error: 'conflict', message: '版本冲突', record: { version: prev.version, size_bytes: prev.size_bytes } }, 409);
        }
        const next = { version: (prev ? prev.version : 0) + 1, state: body && body.state, size_bytes: JSON.stringify(body || {}).length };
        state.records.set(key, next);
        if (state.me) state.me = Object.assign({}, state.me, { used_bytes: next.size_bytes });
        return jsonResponse({ record: next });
      }
      if (method === 'DELETE') { state.records.delete(key); return jsonResponse({ ok: true }); }
    }
    if (path.endsWith('/admin/users') && method === 'GET') {
      const hasKw = query.kw !== undefined && query.kw !== null && String(query.kw).trim() !== '';
      const hasLimit = query.limit !== undefined && query.limit !== null && String(query.limit).trim() !== '';
      if (!hasKw && !hasLimit) return jsonResponse({ users: state.users, total: state.users.length, hasMore: false });
      const kw = String(query.kw || '').trim().toLowerCase();
      const limit = hasLimit ? Number(query.limit) : 20;
      const filteredUsers = state.users.filter(u => !kw || String(u.username || '').toLowerCase().includes(kw));
      const total = filteredUsers.length;
      if (limit === 0) return jsonResponse({ users: [], total, hasMore: total > 0 });
      const slice = filteredUsers.slice(0, limit);
      return jsonResponse({ users: slice, total, hasMore: slice.length < total });
    }
    if (path.endsWith('/admin/users') && method === 'POST') {
      const u = { id: state.users.length + 1, username: body.username, role: 'user', status: 'active', used_bytes: 0, quota_bytes: body.quota_bytes };
      state.users.push(u);
      return jsonResponse({ user: u });
    }
    if (path.endsWith('/admin/invites') && method === 'GET') return jsonResponse({ invites: state.invites });
    if (path.endsWith('/admin/invites') && method === 'POST') {
      const inv = { id: state.invites.length + 1, code: 'INV123456', code_hint: '1234', max_uses: body.max_uses, used_count: 0, expires_at_ms: Date.now() + 86400000 };
      state.invites.push(inv);
      return jsonResponse({ invite: inv });
    }
    const userPatch = /^\/api\/cloud\/admin\/users\/(\d+)$/.exec(path);
    if (userPatch && method === 'PATCH') {
      const idx = state.users.findIndex(u => u.id === Number(userPatch[1]));
      if (idx >= 0) state.users[idx] = Object.assign({}, state.users[idx], body);
      return jsonResponse({ user: state.users[idx] || null });
    }
    const inviteRevoke = /^\/api\/cloud\/admin\/invites\/(\d+)$/.exec(path);
    if (inviteRevoke && method === 'DELETE') {
      const idx = state.invites.findIndex(i => i.id === Number(inviteRevoke[1]));
      if (idx >= 0) state.invites[idx] = Object.assign({}, state.invites[idx], { revoked_at_ms: Date.now() });
      return jsonResponse({ ok: true });
    }
    if (path.endsWith('/me/username') && method === 'PATCH') {
      state.me = Object.assign({}, state.me, { username: body.username });
      return jsonResponse({ user: state.me });
    }
    if (path.endsWith('/me/password') && method === 'PATCH') return jsonResponse({ user: state.me });
    return jsonResponse({ error: 'not_found' }, 404);
  }

  return {
    fetchImpl,
    calls,
    state,
    tags,
    questions,
    methodOf(suffix) { return calls.filter(c => c.path.endsWith(suffix)); },
  };
}

export function installFetch(api) {
  const previous = globalThis.fetch;
  globalThis.fetch = api.fetchImpl;
  return () => { globalThis.fetch = previous; };
}
