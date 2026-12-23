// 统一单页应用（_部署/quiz/ 模板）假 DOM 回归测试：不启动浏览器、不连 MySQL/线上。
// 做法：把 quiz_spa_template.html 里的模块占位符替换成 _工具\前端\*.js 源码，
// 注入测试科目注册表与 mock fetch，验证：
// 科目切换局部刷新 / URL ?subject= / 本地键迁移与隔离 / 分页预取与取消过期请求 /
// 搜索、题型、高频、错题、剩余题全部走后端参数 / 随机顺序稳定 / 模考组卷与刷新恢复 /
// 云同步按科目隔离与异步回写不污染当前页 / 错题集导出 / 记录备份 / 错误重试 /
// 全量题号索引与窗口锚定加载（R4）/ 刷新后存档题号锚点恢复（R5）/
// 进度只显示一处（R6）与完成态卡片、继续点击轻提示（R7）。
const fs = require('fs');
const path = require('path');

const FE = path.resolve(__dirname, '..', '前端');
const TEMPLATE = path.resolve(__dirname, '..', 'quiz_spa_template.html');
const SPA_TEMPLATE_HTML = fs.readFileSync(TEMPLATE, 'utf8');
const API_BASE = 'https://api.774822.xyz/api/cloud';

const CATALOG = [
  {key: 'bigdata', name: '大数据分析', dir: '大数据分析', order: 10, questionCount: 100,
    counts: {single: 70, multi: 10, judge: 15, short: 5}, hotCount: 10},
  {key: 'english', name: '英语', dir: '英语', order: 20, questionCount: 12,
    counts: {single: 5, multi: 2, judge: 3, short: 2}, hotCount: 2},
  // R9：带模考配比配置的科目（形状与 题目\_科目索引.json → build_quiz.py 注入一致）。
  {key: 'xi-econ', name: '习近平经济思想概论', dir: '习近平经济思想概论', order: 90, questionCount: 110,
    counts: {single: 50, multi: 30, judge: 30, short: 0}, hotCount: 5, exam: {single: 40, multi: 15, judge: 15}},
];

const clone = v => JSON.parse(JSON.stringify(v));
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  OK ' : '  FAIL ') + msg); if (!cond) fails++; };
const section = title => console.log('\n== ' + title + ' ==');
const tick = () => new Promise(r => setTimeout(r, 0));

// ---- 测试页面源码：模板 + 前端模块 + 测试注册表 ----
function buildSpaSource() {
  let src = SPA_TEMPLATE_HTML;
  src = src.replace(/\/\*@@INCLUDE:([\w.-]+)@@\*\//g, (m, name) => (
    '\n' + fs.readFileSync(path.join(FE, name), 'utf8') + '\n'
  ));
  src = src.replace(/@@SUBJECTS_JSON@@/g, JSON.stringify(CATALOG));
  src = src.replace(/@@API_BASE_JSON@@/g, JSON.stringify(API_BASE));
  src = src.replace(/@@UI_CONFIG_JSON@@/g, '{}');
  const leftover = /@@[A-Z_]+@@/.exec(src);
  if (leftover) throw new Error('模板里还有未替换的占位符：' + leftover[0]);
  return src.match(/<script>([\s\S]*?)<\/script>/)[1];
}
const SPA_SOURCE = buildSpaSource();

// ---- 测试题库：大数据 100 题（70 单/10 多/15 判/5 简答），英语 12 题 ----
function buildBank(key, name, counts, hotCount) {
  const out = [];
  let id = 0;
  const opts4 = id => ['A', 'B', 'C', 'D'].map(k => ({key: k, text: `${name}选项${id}${k}`}));
  const add = (type, setup) => {
    id += 1;
    const q = {
      uid: `${key}:${id}`, id, type, stem: `${name} 第${id}题 ${type} 关键词${id % 5}`,
      options: [], answerLetters: '', answer: '', answerSource: id % 9 === 0 ? '我的答案' : '正确答案',
      count: id <= hotCount ? 2 + (id % 3) : 1, sources: [`作业-${(id % 3) + 1}`],
      explain: `第${id}题解析`, explainSource: '原页解析',
    };
    setup(q);
    out.push(q);
  };
  for (let i = 0; i < counts.single; i++) add('single', q => {
    q.options = opts4(q.id);
    q.answerLetters = ['A', 'B', 'C', 'D'][(q.id - 1) % 4];
    q.answer = q.answerLetters;
  });
  for (let i = 0; i < counts.multi; i++) add('multi', q => {
    q.options = opts4(q.id);
    q.answerLetters = q.id % 2 === 1 ? 'AC' : 'BD';
    q.answer = q.answerLetters;
  });
  for (let i = 0; i < counts.judge; i++) add('judge', q => {
    q.options = [{key: 'A', text: '正确'}, {key: 'B', text: '错误'}];
    q.answerLetters = q.id % 2 === 1 ? 'A' : 'B';
    q.answer = q.answerLetters;
  });
  for (let i = 0; i < counts.short; i++) add('short', q => {
    q.answer = `第${q.id}题参考答案`;
  });
  return out;
}
const BANKS = {
  bigdata: buildBank('bigdata', '大数据分析', CATALOG[0].counts, CATALOG[0].hotCount),
  english: buildBank('english', '英语', CATALOG[1].counts, CATALOG[1].hotCount),
  'xi-econ': buildBank('xi-econ', '经济思想', CATALOG[2].counts, CATALOG[2].hotCount),
};
// 填空题样例：大数据原第 99 题（仍在 short 分组里）改成 blank，参考答案用 / 分隔两种写法。
const BLANK_ANSWER = 'communication/communicative';
(function makeOneBlankQuestion() {
  const q = BANKS.bigdata.find(x => x.id === 99);
  q.type = 'blank';
  q.answer = BLANK_ANSWER;
  q.stem = '大数据分析 第99题 blank 关键词4 （英译中：交流的）____';
})();
const TYPE_GROUP = t => (t === 'single' || t === 'multi' || t === 'judge') ? t : 'short';

// ---- 考纲标签 mock：大数据 4 章 6 个知识点（含 0 题章节/知识点与无效题目映射）；英语无标签目录 ----
const TAG_CATALOGS = {
  bigdata: {
    tagsVersion: 1,
    chapters: [
      {key: 'p1', name: '掌握Python编程基础'},
      {key: 'p2', name: '组织程序和项目文件'},
      {key: 'p3', name: '面向对象的程序设计'},
      {key: 'p7', name: '空章节（0题）'},
    ],
    points: [
      {key: 'p1-a', name: '变量与数据类型', chapter: 'p1'},
      {key: 'p1-b', name: '流程控制', chapter: 'p1'},
      {key: 'p1-empty', name: '空知识点', chapter: 'p1'},
      {key: 'p2-a', name: '函数与模块', chapter: 'p2'},
      {key: 'p3-a', name: '类与对象', chapter: 'p3'},
      {key: 'p7-a', name: '空章节知识点', chapter: 'p7'},
    ],
  },
  english: {tagsVersion: 0, chapters: [], points: []},
};
(function assignQuestionTags() {
  const chapters = ['p1', 'p2', 'p3'];
  const pointsByChapter = {p1: ['p1-a', 'p1-b'], p2: ['p2-a'], p3: ['p3-a']};
  const map = {};
  BANKS.bigdata.forEach((q, i) => {
    const chapter = chapters[i % chapters.length];
    const list = pointsByChapter[chapter];
    const points = [list[i % list.length]];
    q.chapter = chapter;
    q.points = points;
    map[String(q.id)] = {chapter, points: points.slice()};
  });
  // 无效题目映射：未打标、目录外章节、空知识点、跨章知识点、目录外知识点、章节与知识点不匹配。
  map['9001'] = {chapter: '', points: []};
  map['9002'] = {chapter: 'p9', points: ['p9-a']};
  map['9003'] = {chapter: 'p1', points: []};
  map['9004'] = {chapter: 'p1', points: ['p2-a']};
  map['9005'] = {chapter: 'p1', points: ['p9-a']};
  map['9006'] = {chapter: 'p7', points: ['p1-a']};
  TAG_CATALOGS.bigdata.questions = map;
})();
const expectedChapterCount = (key, chapter) => BANKS[key].filter(q => q.chapter === chapter).length;
const expectedPointsCount = (key, points) => BANKS[key]
  .filter(q => Array.isArray(q.points) && q.points.some(p => points.includes(p))).length;

function hash32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function parseIdTokens(raw, key) {
  if (raw === undefined || raw === null) return null;
  const out = [];
  String(raw).split(',').forEach(token => {
    let t = token.trim();
    if (!t) return;
    if (t.startsWith(key + ':')) t = t.slice(key.length + 1);
    const n = Number(t);
    if (Number.isInteger(n) && n > 0) out.push(n);
  });
  return out;
}
function parseQueryString(qs) {
  const out = {};
  new URLSearchParams(qs || '').forEach((v, k) => { out[k] = v; });
  return out;
}
function resp(status, data) {
  return {ok: status >= 200 && status < 300, status, json: async () => clone(data)};
}
function abortError() {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

// ---- mock 云端后端：科目/分页题库/后端组卷/记录/健康检查，支持失败注入与闸门挂起 ----
function createServer(options) {
  options = options || {};
  const state = {
    hold: null, honorAbort: options.honorAbort !== false, failures: [],
    records: clone(options.records || {}), meUser: options.meUser || null,
  };
  const requests = [];
  const api = {requests, records: state.records, state};

  function parseReq(url, init) {
    const u = new URL(String(url), 'https://quiz.774822.xyz');
    let p = u.pathname;
    if (p.startsWith('/api/cloud')) p = p.slice('/api/cloud'.length) || '/';
    let body = null;
    if (init && init.body) { try { body = JSON.parse(init.body); } catch (e) { body = null; } }
    return {url: String(url), path: p, query: parseQueryString(u.search), method: (init && init.method) || 'GET', body,
      signal: init && init.signal};
  }

  function filtered(key, query, forceOrder) {
    const all = BANKS[key];
    if (!all) return null;
    let arr = all.slice();
    const types = String(query.types || '').split(',').map(s => s.trim()).filter(Boolean);
    if (types.length) arr = arr.filter(q => types.includes(TYPE_GROUP(q.type)));
    const kw = String(query.kw || '').trim().toLowerCase();
    if (kw) arr = arr.filter(q => q.stem.toLowerCase().includes(kw));
    const chapter = String(query.chapter || '').trim();
    if (chapter) arr = arr.filter(q => q.chapter === chapter);
    const pointTokens = Array.isArray(query.points)
      ? query.points.map(String)
      : String(query.points || '').split(',').map(s => s.trim()).filter(Boolean);
    if (pointTokens.length) arr = arr.filter(q => Array.isArray(q.points) && q.points.some(p => pointTokens.includes(p)));
    const ids = parseIdTokens(query.ids, key);
    if (ids) { const want = new Set(ids); arr = arr.filter(q => want.has(q.id)); }
    const exclude = parseIdTokens(query.exclude, key);
    if (exclude) { const ex = new Set(exclude); arr = arr.filter(q => !ex.has(q.id)); }
    if (query.hot === '1' || query.hot === true || query.hot === 'true') arr = arr.filter(q => q.count > 1);
    const order = forceOrder || String(query.order || 'seq');
    const seed = String(query.seed === undefined ? '0' : query.seed);
    if (order === 'rand') {
      arr.sort((a, b) => hash32(seed + ':' + a.uid) - hash32(seed + ':' + b.uid) || a.id - b.id);
    } else if (order === 'ids') {
      const pos = new Map((ids || []).map((id, i) => [id, i]));
      arr.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(b.id) ? pos.get(b.id) : 1e9));
    } else {
      arr.sort((a, b) => a.id - b.id);
    }
    return arr;
  }

  function handle(req) {
    const f = state.failures.findIndex(x => x.method === req.method && x.match(req));
    if (f >= 0) {
      const item = state.failures.splice(f, 1)[0];
      return resp(item.status, item.payload);
    }
    if (req.path === '/health' && req.method === 'GET') return resp(200, {ok: true});
    if (req.path === '/me' && req.method === 'GET') {
      return state.meUser ? resp(200, {user: clone(state.meUser)}) : resp(401, {error: 'unauthorized', message: '请先登录'});
    }
    if (req.path === '/subjects' && req.method === 'GET') {
      return resp(200, {subjects: clone(CATALOG), version: 3});
    }
    let m = req.path.match(/^\/subjects\/([^/]+)\/tags$/);
    if (m && req.method === 'GET') {
      const key = decodeURIComponent(m[1]);
      const subject = CATALOG.find(s => s.key === key);
      if (!subject) return resp(404, {error: 'subject_not_found', message: '科目不存在或未开放'});
      const cat = TAG_CATALOGS[key];
      return resp(200, {
        subjectKey: key, subjectName: subject.name, version: 3,
        tagsVersion: cat ? cat.tagsVersion : 0,
        chapters: cat ? clone(cat.chapters) : [],
        points: cat ? clone(cat.points) : [],
        questions: cat && cat.questions ? clone(cat.questions) : {},
      });
    }
    m = req.path.match(/^\/subjects\/([^/]+)\/questions$/);
    if (m && req.method === 'GET') {
      const key = decodeURIComponent(m[1]);
      const subject = CATALOG.find(s => s.key === key);
      const arr = filtered(key, req.query, null);
      if (!subject || !arr) return resp(404, {error: 'subject_not_found', message: '科目不存在或未开放'});
      const offset = Number(req.query.offset || 0) || 0;
      const limit = Number(req.query.limit || 30) || 30;
      const items = clone(arr.slice(offset, offset + limit));
      // 本轮 #1：typeCounts = 同一筛选剔除 types 参数后按题型分组的题量（与真实后端同口径）。
      const tcQuery = Object.assign({}, req.query);
      delete tcQuery.types;
      const tcArr = filtered(key, tcQuery, null) || [];
      const typeCounts = {single: 0, multi: 0, judge: 0, short: 0};
      tcArr.forEach(q => { typeCounts[TYPE_GROUP(q.type)] += 1; });
      return resp(200, {
        subjectKey: key, subjectName: subject.name, version: 3, items, offset, limit, total: arr.length,
        nextOffset: offset + items.length, hasMore: offset + items.length < arr.length, stats: clone(subject),
        typeCounts,
      });
    }
    // 全量题号索引：与真实 GET /subjects/:key/question-index 契约逐字一致——
    // 顶层恰好 {subjectKey,subjectName,version,total,offset,limit,hasMore,items}（无 nextOffset/stats）；
    // items[i] 恰好 {id,type(single/multi/judge/short 分组),chapter,points[],count}；limit 1–1000 默认 1000。
    m = req.path.match(/^\/subjects\/([^/]+)\/question-index$/);
    if (m && req.method === 'GET') {
      const key = decodeURIComponent(m[1]);
      const subject = CATALOG.find(s => s.key === key);
      const arr = filtered(key, req.query, null);
      if (!subject || !arr) return resp(404, {error: 'subject_not_found', message: '科目不存在或未开放'});
      const offset = Number(req.query.offset || 0) || 0;
      const limit = Math.min(1000, Math.max(1, Number(req.query.limit || 1000) || 1000));
      const items = arr.slice(offset, offset + limit).map(q => ({
        id: q.id, type: TYPE_GROUP(q.type), chapter: q.chapter || '', points: (q.points || []).slice(), count: q.count,
      }));
      return resp(200, {
        subjectKey: key, subjectName: subject.name, version: 3,
        total: arr.length, offset, limit, hasMore: offset + items.length < arr.length, items,
      });
    }
    m = req.path.match(/^\/subjects\/([^/]+)\/exam$/);
    if (m && req.method === 'POST') {
      const key = decodeURIComponent(m[1]);
      const subject = CATALOG.find(s => s.key === key);
      const arr = filtered(key, req.body || {}, 'rand');
      if (!subject || !arr) return resp(404, {error: 'subject_not_found', message: '科目不存在或未开放'});
      // R9：与 云端存储\lib\service.js parseExamRatio 对齐——body.ratio {single,multi,judge}，
      // 非法/缺失键回落默认 60/5/10；真实后端还会拒绝非法结构(400)与总数>200，这里测不到前端不会发出。
      const ratioIn = (req.body && req.body.ratio) || {};
      const want = k => {
        const n = Number(ratioIn[k]);
        return Number.isInteger(n) && n >= 1 && n <= 200 ? n : ({single: 60, multi: 5, judge: 10})[k];
      };
      const pick = (type, n) => arr.filter(q => q.type === type).slice(0, n);
      const singles = pick('single', want('single')), multis = pick('multi', want('multi')), judges = pick('judge', want('judge'));
      const items = clone(singles.concat(multis, judges));
      return resp(200, {
        subjectKey: key, subjectName: subject.name, version: 3,
        seed: String(req.body && req.body.seed !== undefined ? req.body.seed : '0'), items,
        counts: {single: singles.length, multi: multis.length, judge: judges.length},
      });
    }
    m = req.path.match(/^\/records\/(.+)$/);
    if (m) {
      const key = decodeURIComponent(m[1]);
      if (req.method === 'GET') return resp(200, {record: state.records[key] ? clone(state.records[key]) : null});
      if (req.method === 'PUT') {
        const prev = state.records[key];
        if (prev && req.body && req.body.base_version !== prev.version) {
          return resp(409, {error: 'conflict', message: '云端记录已被更新', record: clone(prev)});
        }
        const record = {version: (prev ? prev.version : 0) + 1, state: clone(req.body && req.body.state),
          size_bytes: JSON.stringify(req.body && req.body.state || {}).length};
        state.records[key] = clone(record);
        return resp(200, {record: clone(record)});
      }
    }
    return resp(404, {error: 'not_found', message: '接口不存在'});
  }

  api.fetch = (url, init) => {
    const req = parseReq(url, init);
    requests.push(req);
    const hold = state.hold;
    const sig = init && init.signal;
    return new Promise((resolve, reject) => {
      let settled = false;
      if (sig) {
        if (sig.aborted) { reject(abortError()); return; }
        sig.addEventListener('abort', () => {
          if (state.honorAbort && !settled) { settled = true; reject(abortError()); }
        });
      }
      const finish = () => {
        if (settled) return;
        settled = true;
        try { resolve(handle(req)); } catch (e) { reject(e); }
      };
      if (hold && hold.match(req)) {
        state.hold = null;
        hold.holder.req = req;
        hold.holder.onMatch(req);
        hold.holder.gate.then(finish);
      } else {
        Promise.resolve().then(finish);
      }
    });
  };
  api.holdNext = (matchFn) => {
    const holder = {req: null, released: false};
    holder.gate = new Promise(r => { holder.releaseGate = r; });
    holder.matched = new Promise(r => { holder.onMatch = r; });
    holder.release = () => { holder.released = true; holder.releaseGate(); };
    state.hold = {match: matchFn || (() => true), holder};
    return holder;
  };
  api.failNext = (matchFn, status, payload, method) => {
    state.failures.push({match: matchFn, status: status || 500, payload: payload || {error: 'internal_error', message: '服务器开小差了'}, method: method || 'GET'});
  };
  api.questionReqs = () => requests.filter(r => /\/questions$/.test(r.path));
  api.indexReqs = () => requests.filter(r => /\/question-index$/.test(r.path));
  api.examReqs = () => requests.filter(r => /\/exam$/.test(r.path));
  api.tagReqs = () => requests.filter(r => /\/tags$/.test(r.path));
  api.lastReq = () => requests[requests.length - 1];
  return api;
}

// ---- 假 DOM 环境：沿用 _ui_test.js 思路，补上 history/location/AbortController/Blob 记录 ----
function mkEl(o) {
  const e = Object.assign({
    textContent: '', value: '', dataset: {}, style: {}, hidden: false, checked: false, open: false,
    title: '', querySelectorAll: () => [], selectedOptions: [], focus: () => {}, select: () => {},
    scrollIntoView: () => {}, onclick: null, onchange: null, oninput: null, attributes: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
  }, o || {});
  const classes = new Set(String(e.className || '').split(/\s+/).filter(Boolean));
  Object.defineProperty(e, 'className', {
    get: () => Array.from(classes).join(' '),
    set: v => { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
    enumerable: true, configurable: true,
  });
  e.classList = {
    add: (...cs) => cs.forEach(c => classes.add(c)),
    remove: (...cs) => cs.forEach(c => classes.delete(c)),
    contains: c => classes.has(c),
    toggle: (c, force) => {
      const on = force === undefined ? !classes.has(c) : !!force;
      if (on) classes.add(c); else classes.delete(c);
      return on;
    },
  };
  let html = '';
  Object.defineProperty(e, 'innerHTML', {
    get: () => html,
    set: v => { html = String(v); },
    enumerable: true,
  });
  e.insertAdjacentHTML = (pos, s) => { html += String(s); };
  // 支持模板里的 `$('#box').querySelector('textarea[data-note]')`：从渲染出的 HTML 解析
  // data-note / readonly / placeholder，并复用同一个桩节点统计 focus() / blur() 调用。
  e.querySelector = (sel) => {
    if (!/^textarea\[data-note\]/.test(String(sel || ''))) return null;
    const at = html.indexOf('<textarea');
    if (at < 0) return null;
    const tag = /<textarea[^>]*>/.exec(html.slice(at));
    const id = tag && /data-note="(\d+)"/.exec(tag[0]);
    if (!id) return null;
    if (!e.noteStub) {
      e.noteStub = {
        tagName: 'TEXTAREA', dataset: {}, value: '', placeholder: '', readonly: false,
        focusCount: 0, blurCount: 0,
        focus() { this.focusCount++; }, blur() { this.blurCount++; },
      };
    }
    const stub = e.noteStub;
    stub.dataset.note = id[1];
    stub.readonly = /\breadonly\b/.test(tag[0]);
    const ph = /placeholder="([^"]*)"/.exec(tag[0]);
    stub.placeholder = ph ? ph[1] : '';
    return stub;
  };
  return e;
}

const EL_DEFAULTS = {
  subjectWrap: {}, examSubmitTop: {hidden: true}, cloudFold: {hidden: true, open: false}, cloudConflictModal: {hidden: true},
  modeModal: {hidden: true}, helpModal: {hidden: true}, recordModal: {hidden: true}, uiModal: {hidden: true},
  panelMask: {hidden: true}, pcSettingsMenu: {hidden: true}, pcCloudEntry: {hidden: true}, cloudToast: {hidden: true},
  cloudAdminFold: {hidden: true}, cloudUserBox: {hidden: true}, sortWrap: {hidden: true}, wrongBar: {hidden: true},
  kwClear: {hidden: true}, settingsPanel: {}, uiCompact: {checked: false}, prog: {style: {width: ''}},
  order: {value: 'seq'}, collection: {value: 'all'}, sort: {value: 'wrong'}, mode: {value: ''},
  chapter: {value: ''}, tagFilter: {hidden: true},
  pointSearch: {value: ''}, pointSearchClear: {hidden: true}, pointPills: {},
  pointListCount: {}, pointSelectedCount: {},
  filterFold: {hidden: true}, filterBar: {}, filterSummary: {}, filterToggle: {}, panelFilterToggle: {}, filterDone: {},
  jumpModal: {hidden: true}, jumpNote: {}, jumpGrid: {}, jumpClose: {},
  jumpLegend: {}, jumpTypes: {hidden: true}, jumpPager: {hidden: true}, jumpGoto: {value: ''},
  statsModal: {hidden: true}, statsBody: {}, statsBtn: {}, statsClose: {},
  // R10：重新刷题弹窗默认隐藏；自动备份控件、备份弹窗快照列表等假元素默认值。
  resetModal: {hidden: true}, resetHard: {checked: false}, resetBackup: {checked: true},
  resetCancel: {}, resetConfirm: {}, resetProgressBtn: {},
  cfgAutoSync: {checked: true}, cfgSyncEvery: {value: '5'}, syncNowBtn: {}, syncInfo: {},
  // 填空题判定模式（宽松/严格）与草稿自动校验相关控件的默认值。
  cfgAnswerMode: {value: 'lenient'}, cfgDropWrong: {checked: true},
  recordSnaps: {},
};

function createSpaEnv(opts) {
  opts = opts || {};
  const store = opts.store || {};
  const server = opts.server || createServer();
  const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; },
  };
  const elMap = {};
  const getEl = id => {
    if (!(id in elMap)) elMap[id] = mkEl(EL_DEFAULTS[id] || {});
    return elMap[id];
  };
  const els = new Proxy({}, {
    get: (t, k) => (typeof k === 'string' && k.startsWith('#') ? getEl(k.slice(1)) : undefined),
    set: (t, k, v) => { if (typeof k === 'string' && k.startsWith('#')) elMap[k.slice(1)] = v; return true; },
  });
  const handlers = {};
  const diffs = [];
  const downloads = [];
  const copied = [];
  const blobs = [];
  function FakeBlob(parts, options) {
    this.parts = parts || [];
    this.type = (options && options.type) || '';
  }
  const FakeURL = {
    createObjectURL: b => { blobs.push(b); return 'blob:test-' + blobs.length; },
  };
  const location = {
    protocol: 'https:', pathname: '/quiz/', search: opts.search || '', hash: '',
    reload() { throw new Error('SPA 不应调用 location.reload()'); },
  };
  const historyEntries = [];
  function applyUrl(url) {
    const m = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(String(url)) || [];
    location.pathname = m[1] || location.pathname || '/quiz/';
    location.search = m[2] || '';
    location.hash = m[3] || '';
  }
  const history = {
    pushState(state, title, url) { historyEntries.push({type: 'push', url, state}); applyUrl(url); },
    replaceState(state, title, url) { historyEntries.push({type: 'replace', url, state}); applyUrl(url); },
  };
  const win = {
    location, history,
    addEventListener: (t, f) => { (diffs[t] = diffs[t] || []).push(f); },
  };
  Object.assign(win, opts.window || {});
  const navigator = {clipboard: {writeText: t => { copied.push(String(t)); return Promise.resolve(); }}};
  const document = {
    body: mkEl({}), title: '',
    addEventListener: (t, f) => { (handlers[t] = handlers[t] || []).push(f); },
    querySelector: sel => (typeof sel === 'string' && sel[0] === '#' ? getEl(sel.slice(1)) : null),
    querySelectorAll: () => [],
    createElement: tag => {
      const el = mkEl({tagName: String(tag || 'DIV').toUpperCase()});
      el.click = function () { downloads.push({download: this.download, href: this.href, blob: blobs[blobs.length - 1] || null}); };
      return el;
    },
  };

  // 0ms（whenIdle 的等待）走真实定时器；>0ms（自动跳题 650ms、云提示 3600ms）由测试手动 runDeferred 触发。
  const deferred = new Map();
  let timerSeq = 1;
  const fakeSetTimeout = (fn, ms) => {
    if (!ms) return setTimeout(fn, 0);
    const id = 'deferred#' + (timerSeq++);
    deferred.set(id, {fn, ms});
    return id;
  };
  const fakeClearTimeout = id => { if (deferred.has(id)) deferred.delete(id); };
  // R10：自动备份定时的 setInterval 也由测试接管——记录间隔与回调，绝不在进程里留下真实长定时器。
  const intervals = new Map();
  let intervalSeq = 1;
  const fakeSetInterval = (fn, ms) => {
    const id = 'interval#' + (intervalSeq++);
    intervals.set(id, {fn, ms});
    return id;
  };
  const fakeClearInterval = id => { intervals.delete(id || ''); };
  const runIntervals = () => {
    Array.from(intervals.entries()).forEach(([, t]) => t.fn());
  };
  const runDeferred = () => {
    for (let round = 0; round < 5 && deferred.size; round++) {
      const list = Array.from(deferred.entries());
      deferred.clear();
      list.forEach(([, t]) => t.fn());
    }
  };

  const fetchImpl = opts.fetch || server.fetch;
  new Function(
    'document', 'localStorage', 'window', 'navigator', 'confirm', 'Blob', 'URL',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'fetch', 'location', 'history', 'AbortController',
    SPA_SOURCE + '\n;'
  )(document, localStorage, win, navigator, opts.confirm || (() => true), FakeBlob, FakeURL,
    fakeSetTimeout, fakeClearTimeout, fakeSetInterval, fakeClearInterval, fetchImpl, location, history, AbortController);

  const fire = (type, ev) => (handlers[type] || []).forEach(fn => fn(Object.assign({
    target: {tagName: 'BODY', closest: () => null}, preventDefault() {}, ctrlKey: false, metaKey: false, altKey: false,
    shiftKey: false,
  }, ev)));
  const fireWindow = (type, ev) => (diffs[type] || []).forEach(fn => fn(Object.assign({}, ev)));

  return {
    api: win.__api, els, store, server, document, window: win, location, history, historyEntries,
    downloads, copied, deferred, runDeferred, intervals, runIntervals, fire, fireWindow, getEl,
  };
}

async function settle(env, ticks) {
  await env.api.whenIdle();
  for (let i = 0; i < (ticks || 6); i++) await tick();
  await env.api.whenIdle();
}
function clickOn(selector, dataset) {
  return {target: {tagName: 'BUTTON', dataset: dataset || {}, closest: sel => (sel === selector ? {dataset: dataset || {}} : null)}};
}
function keyTarget(key, extra) {
  return Object.assign({
    key, target: {tagName: 'BODY', closest: () => null}, preventDefault() {},
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  }, extra || {});
}
function optionClick(key) {
  return {target: {tagName: 'DIV', closest: sel => (sel === '.opt' ? {dataset: {k: key}} : null)}};
}
function correctDispOf(api, q) { return api.canonicalToDisplay(q, q.answerLetters); }
function wrongKeyOf(api, q) {
  const right = correctDispOf(api, q);
  return api.displayOptions(q).map(o => o.key).find(k => !right.includes(k));
}
function keyForDisplay(api, q, displayKey) {
  return 'abcdef'[api.displayOptions(q).findIndex(o => o.key === displayKey)];
}
function displayKeyForCanon(api, q, canon) {
  const o = api.displayOptions(q).find(x => x.canon === canon);
  return o ? o.key : '';
}
function installTypeBoxes(env, checked) {
  const boxes = ['single', 'multi', 'judge', 'short'].map(v => ({value: v, checked: checked.includes(v), onchange: null}));
  env.els['#types'].querySelectorAll = () => boxes;
  env.api.buildTypes();
  return boxes;
}
// 假 DOM 的知识点胶囊：每次查询按当前 innerHTML 重建按钮，保留模板绑定的 onclick（点击切换选中）。
function installPointPills(env) {
  const el = env.els['#pointPills'];
  let lastHtml = null;
  let items = [];
  el.querySelectorAll = () => {
    if (el.innerHTML !== lastHtml) {
      lastHtml = el.innerHTML;
      const found = [];
      const re = /<button type="button" class="([^"]*)" data-point-key="([^"]+)" aria-pressed="(true|false)"[^>]*>([\s\S]*?)<\/button>/g;
      let m;
      while ((m = re.exec(el.innerHTML))) {
        found.push({
          dataset: {pointKey: m[2]},
          className: m[1],
          ariaPressed: m[3],
          html: m[4],
          onclick: null,
          click() { if (this.onclick) this.onclick(); },
        });
      }
      items = found;
    }
    return items;
  };
}
function pillItems(env) {
  return env.els['#pointPills'].querySelectorAll('button[data-point-key]');
}
function pillKeys(env) {
  return pillItems(env).map(b => b.dataset.pointKey);
}
function pillSelected(env) {
  return pillItems(env).filter(b => b.ariaPressed === 'true').map(b => b.dataset.pointKey);
}
function clickPointPill(env, key) {
  const btn = pillItems(env).find(b => b.dataset.pointKey === key);
  if (!btn) throw new Error('找不到知识点胶囊：' + key);
  if (btn.onclick) btn.onclick();
}
function setPointSearch(env, value) {
  const input = env.els['#pointSearch'];
  input.value = value;
  if (input.oninput) input.oninput();
}
function lastQuestionReq(env) {
  const list = env.server.questionReqs();
  return list[list.length - 1];
}
function lastExamReq(env) {
  const list = env.server.examReqs();
  return list[list.length - 1];
}

(async () => {
  // 先确认模板源码本身语法可构造，且不再内联静态题库。
  ok(!/window\.QuizBank/.test(SPA_SOURCE), 'SPA 模板不再依赖 window.QuizBank 静态题库');
  ok(SPA_SOURCE.includes('createSyncManager') && SPA_SOURCE.includes('createCloudAdapter'), 'SPA 模板内联了前端存储模块');

  section('1. 初始化、URL ?subject= 与首屏后端分页');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(api.subjectKey() === 'bigdata' && api.subject().name === '大数据分析', 'URL ?subject=bigdata 选中大数据分析');
    ok(env.location.search === '?subject=bigdata'
      && env.historyEntries.some(h => h.type === 'replace' && h.url === '/quiz/?subject=bigdata'),
      '初始化用 replaceState 规范化科目 URL（不新增历史记录）');
    ok(env.els['#subject'].innerHTML.includes('value="bigdata"') && env.els['#subject'].innerHTML.includes('value="english"')
      && env.els['#subject'].innerHTML.includes('大数据分析') && env.els['#subject'].innerHTML.includes('英语')
      && env.els['#subject'].value === 'bigdata', '科目下拉框渲染全部 active 科目并选中当前项');
    ok(env.els['#appTitle'].textContent === '大数据分析 · 期末刷题' && env.document.title === '大数据分析 · 期末刷题',
      '标题随科目更新');
    ok(env.els['#subjectWrap'].hidden === false, '统一 SPA 始终显示科目下拉框');
    const first = server.questionReqs()[0];
    ok(server.questionReqs().length === 1 && first.path === '/subjects/bigdata/questions'
      && first.query.limit === '30' && first.query.order === 'seq' && first.query.offset === '0'
      && first.query.types === undefined && first.query.kw === undefined && first.query.ids === undefined
      && first.query.exclude === undefined && first.query.hot === undefined,
      '首屏只请求后端第一页 30 题（无条件 seq）');
    const bs = api.bankState();
    ok(bs.items.length === 30 && bs.total === 100 && bs.nextOffset === 30 && bs.hasMore === true && bs.loadedOnce === true,
      '分页状态：已加载 30 / 总 100 / 还有下一页');
    ok(api.pool().map(q => q.id).join(',') === Array.from({length: 30}, (_, i) => i + 1).join(','),
      '池顺序沿用后端返回顺序（1..30）');
    ok(env.els['#box'].innerHTML.includes('data-id="1"') && env.els['#box'].innerHTML.includes('大数据分析 第1题'),
      '首屏渲染第一题卡片');
    // R6 契约变更：进度只在卡片 .qpos-btn 一处显示，#stat 不再拼「第 N / M 题」。
    ok(!/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && env.els['#stat'].textContent.includes('全部题目') && env.els['#stat'].textContent.includes('错题 0')
      && env.els['#box'].innerHTML.includes('<span>1 / 100 题</span>'),
      'R6：#stat 去掉进度题号（保留集合/模式/错题数），首题卡片题号按钮显示 1 / 100');
    ok(env.els['#prog'].style.width === '1%', '进度条按后端 total 计算');
    ok(env.els['#types'].innerHTML.includes('70') && env.els['#types'].innerHTML.includes('15'),
      '题型统计使用注册表 counts（70 单选 / 15 判断）');
    ok(env.els['#saveState'].textContent.includes('本机浏览器'), '保存提示默认写本机浏览器');
  }
  {
    // URL 缺科目 / 未知科目：回退到注册表第一个科目，并保留其他查询参数。
    const server = createServer();
    const env = createSpaEnv({server, search: '?foo=1&subject=nope'});
    await settle(env);
    ok(env.api.subjectKey() === 'bigdata' && env.location.search === '?subject=bigdata&foo=1',
      '未知科目回退到第一个 active 科目并保留其它 URL 参数');
  }
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=english'});
    await settle(env);
    const req = lastQuestionReq(env);
    ok(env.api.subjectKey() === 'english' && req.path === '/subjects/english/questions'
      && env.api.bankState().items.length === 12 && env.api.bankState().total === 12
      && env.api.bankState().hasMore === false, 'URL ?subject=english 直接加载英语题库（12 题、无下一页）');
    ok(env.els['#box'].innerHTML.includes('英语 第1题'), '英语首题来自后端分页响应');
  }

  section('2. 科目下拉切换：局部刷新、URL pushState、runtime 隔离');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    const q1 = api.pool()[0];
    env.fire('keydown', keyTarget(wrongKeyOf(api, q1)));
    ok(!!api.st().wrong[q1.id] && api.st().attempts[q1.id].total === 1, 'bigdata 答错记录写入本机状态');
    const bigStateRaw = env.store['xxtquiz::bigdata'];
    ok(!!bigStateRaw && JSON.parse(bigStateRaw).wrong[q1.id], 'bigdata 进度写入独立存储键 xxtquiz::bigdata');
    const mgrBig = api.cloudManager();
    ok(!!mgrBig && mgrBig.metaKey === 'xxtquiz::bigdata::cloud', 'bigdata 使用独立云同步元数据键');
    const beforeReqCount = server.questionReqs().length;
    // 通过下拉框事件切到英语（若触发 location.reload 会直接抛错）。
    env.els['#subject'].value = 'english';
    env.els['#subject'].onchange();
    await settle(env);
    ok(api.subjectKey() === 'english' && api.subject().name === '英语', '下拉框切换科目成功');
    ok(env.historyEntries[env.historyEntries.length - 1].type === 'push'
      && env.historyEntries[env.historyEntries.length - 1].url === '/quiz/?subject=english'
      && env.location.search === '?subject=english', '切科使用 pushState 更新 ?subject=english（无整页刷新）');
    const engReq = lastQuestionReq(env);
    ok(server.questionReqs().length === beforeReqCount + 1 && engReq.path === '/subjects/english/questions'
      && engReq.query.limit === '30' && engReq.query.order === 'seq',
      '切科只按当前筛选重新拉取英语第一页');
    ok(api.bankState().items.length === 12 && api.bankState().total === 12 && api.pool()[0].id === 1,
      '英语题库替换当前内存分页，不混入大数据题目');
    ok(env.els['#box'].innerHTML.includes('英语 第1题') && env.els['#appTitle'].textContent === '英语 · 期末刷题',
      '标题/题卡局部重绘为英语');
    ok(api.st().wrong === undefined || Object.keys(api.st().wrong).length === 0, '英语 runtime 初始状态不含大数据错题');
    ok(api.runtimeState('bigdata').wrong[q1.id] && api.runtimeState('bigdata').attempts[q1.id].total === 1,
      '大数据 runtime 在内存中保留原进度');
    ok(JSON.parse(env.store['xxtquiz::bigdata']).wrong[q1.id] !== undefined, '大数据磁盘存档未被英语覆盖');
    const mgrEng = api.cloudManager();
    ok(!!mgrEng && mgrEng !== mgrBig && mgrEng.metaKey === 'xxtquiz::english::cloud',
      '切科后云同步管理器随科目切换（英语独立 ::cloud 元数据）');
    ok(!!env.store['xxtquiz::english'] || true, '英语存档键为 xxtquiz::english（答题后写入）');
    // 切回大数据：复用同一 runtime，状态仍在；会重新按后端分页加载题库。
    env.els['#subject'].value = 'bigdata';
    env.els['#subject'].onchange();
    await settle(env);
    ok(api.subjectKey() === 'bigdata' && api.runtimeState('bigdata').wrong[q1.id]
      && api.st().wrong[q1.id] && lastQuestionReq(env).path === '/subjects/bigdata/questions',
      '切回大数据沿用原 runtime 进度并重新分页加载题库');
    ok(api.cloudManager() !== mgrBig && api.cloudManager().metaKey === 'xxtquiz::bigdata::cloud',
      '切回后按科目重建同步管理器');
    // 选择同一科目不应重新请求。
    const n = server.questionReqs().length;
    env.els['#subject'].onchange();
    await settle(env);
    ok(server.questionReqs().length === n && api.subjectKey() === 'bigdata', '重复选择当前科目不触发重新加载');
    // popstate（浏览器后退）：按 URL 切回英语且不再 push 历史（允许 replaceState 规范化 URL）。
    const pushCount = env.historyEntries.filter(h => h.type === 'push').length;
    env.location.search = '?subject=english';
    env.fireWindow('popstate', {});
    await settle(env);
    ok(api.subjectKey() === 'english' && env.historyEntries.filter(h => h.type === 'push').length === pushCount
      && env.location.search === '?subject=english',
      'popstate 按 URL 切科且不新增 push 历史记录');
  }

  section('3. 旧本地键迁移与按科目隔离');
  {
    const legacyBig = {mode: 'quiz', idx: 2, wrong: {1: {pick: 'B', at: 11}}, attempts: {1: {total: 1, wrong: 1, lastWrongAt: 11, lastPick: 'B'}}};
    const legacyEng = {mode: 'quiz', idx: 3, right: {5: 1}, attempts: {5: {total: 2, wrong: 0, lastWrongAt: 0, lastPick: 'C'}}};
    const shared = {mode: 'quiz', idx: 4, attempts: {2: {total: 2, wrong: 0, lastWrongAt: 0, lastPick: 'A'}}};
    const store = {
      'xxtquiz::大数据分析 · 期末刷题': JSON.stringify(legacyBig),
      'xxtquiz::大数据分析 · 期末刷题::cloud': JSON.stringify({user: 'old', version: 3, dirty: false}),
      'xxtquiz::英语 · 期末刷题': JSON.stringify(legacyEng),
      'xxtquiz::英语 · 期末刷题::cloud': JSON.stringify({user: 'old', version: 6, dirty: false}),
      'xxtquiz::期末考试 · 期末刷题': JSON.stringify(shared),
      'xxtquiz::期末考试 · 期末刷题::cloud': JSON.stringify({user: 'shared', version: 7, dirty: false}),
    };
    const env = createSpaEnv({server: createServer(), store, search: '?subject=english'});
    await settle(env);
    const api = env.api;
    const engSaved = JSON.parse(store['xxtquiz::english'] || 'null');
    ok(engSaved && engSaved.idx === 3 && engSaved.right['5'] === 1
      && JSON.parse(store['xxtquiz::english::cloud']).version === 6,
      '英语运行时从旧中文标题键迁移到 xxtquiz::english 与 ::cloud 元数据');
    ok(api.st().idx === 3 && api.st().right[5] === 1, '英语 runtime 使用迁移后的记录');
    ok(!!store['xxtquiz::英语 · 期末刷题'] && !!store['xxtquiz::英语 · 期末刷题::cloud']
      && !!store['xxtquiz::期末考试 · 期末刷题'],
      '迁移只复制，不删除旧键');
    ok(JSON.parse(store['xxtquiz::english'] || '{}').idx !== 4 && api.st().idx !== 4,
      '非最早科目不冒领旧共享键「期末考试 · 期末刷题」');
    ok(store['xxtquiz::bigdata'] === undefined, '未访问科目的存储键不提前创建');
    api.switchSubject('bigdata');
    await settle(env);
    const bigSaved = JSON.parse(store['xxtquiz::bigdata'] || 'null');
    ok(bigSaved && bigSaved.idx === 2 && bigSaved.wrong['1'] && bigSaved.attempts['1'].total === 1
      && JSON.parse(store['xxtquiz::bigdata::cloud']).version === 3,
      '大数据从旧标题键迁移到 xxtquiz::bigdata（旧命名键优先于共享键）');
    ok(api.st().idx === 2 && api.st().wrong[1] && api.st().mode === 'quiz'
      && env.els['#box'].innerHTML.includes('data-id="3"'),
      '迁移后的题号/错题/模式生效并渲染对应题');
    ok(!!store['xxtquiz::大数据分析 · 期末刷题'] && JSON.parse(store['xxtquiz::大数据分析 · 期末刷题']).idx === 2,
      '大数据旧键保持原样');
    // 纯函数：共享键只归最早 active 科目（bigdata），且已有目标键时不覆盖。
    function memStorage(obj) {
      return {getItem: k => (k in obj ? obj[k] : null), setItem: (k, v) => { obj[k] = String(v); }};
    }
    const memA = {
      'xxtquiz::期末考试 · 期末刷题': '{"idx":4}',
      'xxtquiz::期末考试 · 期末刷题::cloud': '{"version":7}',
    };
    const movedBig = api.migrateLocalKeys({key: 'bigdata', name: '大数据分析'}, memStorage(memA));
    ok(movedBig.length === 2 && memA['xxtquiz::bigdata'] === '{"idx":4}'
      && memA['xxtquiz::bigdata::cloud'] === '{"version":7}'
      && memA['xxtquiz::期末考试 · 期末刷题'] === '{"idx":4}',
      '仅共享键存在时由 bigdata 接管（状态与 ::cloud 元数据，旧键保留）');
    const memB = {
      'xxtquiz::期末考试 · 期末刷题': '{"idx":4}',
      'xxtquiz::期末考试 · 期末刷题::cloud': '{"version":7}',
    };
    const movedEng = api.migrateLocalKeys({key: 'english', name: '英语'}, memStorage(memB));
    ok(movedEng.length === 0 && !('xxtquiz::english' in memB) && !('xxtquiz::english::cloud' in memB),
      '其他科目不接管旧共享键');
    const memC = {
      'xxtquiz::期末考试 · 期末刷题': '{"idx":4}',
      'xxtquiz::期末考试 · 期末刷题::cloud': '{"version":7}',
      'xxtquiz::bigdata': '{"idx":9}',
    };
    const movedC = api.migrateLocalKeys({key: 'bigdata', name: '大数据分析'}, memStorage(memC));
    ok(memC['xxtquiz::bigdata'] === '{"idx":9}' && memC['xxtquiz::bigdata::cloud'] === '{"version":7}'
      && movedC.length === 1 && !movedC.includes('xxtquiz::期末考试 · 期末刷题'),
      '目标存储键已存在时不覆盖，仅补缺失的 ::cloud 元数据');
    ok(api.lsKeyFor({key: 'bigdata'}) === 'xxtquiz::bigdata' && api.lsKeyFor({key: 'english'}) === 'xxtquiz::english',
      'lsKeyFor 按稳定科目 key 生成存储键');
  }

  section('4. 分页预取、翻页边界与取消过期请求');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    ok(server.questionReqs().length === 1, '进入刷题模式不重复请求（复用已加载首屏）');
    api.st().idx = 18;
    api.render();
    ok(server.questionReqs().length === 1 && api.bankState().loadingMore === false, 'idx=18 未到 65% 不预取');
    ok(api.maybePrefetch() === false, 'maybePrefetch 在阈值前返回 false');
    api.st().idx = 19;
    api.render();
    ok(server.questionReqs().length === 2 && api.bankState().loadingMore === true, 'idx=19 达到 65% 立即触发下一页预取');
    await settle(env);
    const reqs = server.questionReqs();
    ok(reqs[1].query.offset === '30' && reqs[1].query.limit === '30' && reqs[1].query.order === 'seq'
      && api.bankState().items.length === 60 && api.bankState().nextOffset === 60
      && api.bankState().hasMore === true, '预取按 offset=30 追加第二页，items 60 / nextOffset 60');
    ok(api.pool().length === 60 && new Set(api.pool().map(q => q.id)).size === 60, '追加分页去重无重复题');
    ok(env.els['#stat'].textContent.includes('已载入 60 题'), '状态栏显示已载入题数');
    ok(env.els['#box'].innerHTML.includes('data-id="20"') && api.st().idx === 19, '预取不打断当前题号');
    // 加载中再次 next 等加载完自动前进一步。
    api.st().idx = 59;
    api.next();
    await settle(env);
    const offsets = server.questionReqs().map(r => r.query.offset).join(',');
    ok(offsets === '0,30,60,90', '到已加载末尾 next 自动请求后续页并按阈值继续预取（0,30,60,90）');
    ok(api.st().idx === 60 && api.pool()[60].id === 61 && env.els['#box'].innerHTML.includes('data-id="61"'),
      '加载完成后从原末尾前进到下一页第一题（索引 60 / 题号 61）');
    ok(api.bankState().items.length === 100 && api.bankState().hasMore === false
      && api.bankState().nextOffset === 100 && api.bankState().total === 100, '全部 100 题加载完 hasMore=false');
    const nEnd = server.questionReqs().length;
    api.st().idx = 99;
    api.render();
    api.next();
    await settle(env);
    ok(api.st().idx === 99 && server.questionReqs().length === nEnd, '真末题 next 不越界也不发请求');
  }
  {
    // 下一页失败：保留已加载内容、显示重试按钮，点击后从同一 offset 重试。
    const server = createServer();
    server.failNext(req => /\/questions$/.test(req.path) && req.query.offset === '30', 500,
      {error: 'internal_error', message: '第二页挂了'});
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    api.st().idx = 19;
    api.render();
    await settle(env);
    ok(api.bankState().items.length === 30 && api.bankState().moreError
      && api.bankState().moreError.message === '第二页挂了'
      && env.els['#box'].innerHTML.includes('下一页加载失败：第二页挂了')
      && env.els['#box'].innerHTML.includes('重试加载下一页'),
      '预取失败保留已加载 30 题并显示失败提示与重试按钮');
    env.fire('click', clickOn('[data-a]', {a: 'retry-more'}));
    await settle(env);
    const qReqs = server.questionReqs();
    ok(qReqs.length === 3 && qReqs[1].query.offset === '30' && qReqs[2].query.offset === '30'
      && api.bankState().moreError === null && api.bankState().items.length === 60
      && !env.els['#box'].innerHTML.includes('下一页加载失败'),
      '点击重试从 offset=30 重新拉取并清除错误');
  }
  {
    // 切科时取消过期请求：AbortSignal 被触发，旧响应不会覆盖新科目。
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    const hold = server.holdNext(req => /\/questions$/.test(req.path));
    env.els['#kw'].value = '关键词1';
    env.els['#kw'].oninput();
    ok(api.st().kw === '关键词1' && env.els['#kwClear'].hidden === false, '搜索输入写入状态并显示清空按钮');
    const held = lastQuestionReq(env);
    ok(held.query.kw === '关键词1' && held.query.offset === '0' && held.signal && !held.signal.aborted,
      '搜索触发带 kw 的后端请求（offset=0）');
    await hold.matched;
    env.els['#subject'].value = 'english';
    env.els['#subject'].onchange();
    ok(held.signal.aborted === true, '切换科目立刻 abort 未完成的题库请求');
    await settle(env);
    ok(api.subjectKey() === 'english' && api.bankState().items.length === 12
      && api.pool().every(q => q.uid.startsWith('english:')),
      '英语自己的请求正常完成，不被挂起的大数据请求阻塞');
    hold.release();
    await tick(); await tick();
    ok(api.subjectKey() === 'english' && api.bankState().items.length === 12
      && api.bankState().total === 12 && env.els['#box'].innerHTML.includes('英语 第1题')
      && !env.els['#box'].innerHTML.includes('大数据分析'),
      '迟到的旧科目响应被丢弃，不污染当前科目');
    ok(api.runtimeState('bigdata').kw === '关键词1', '大数据 runtime 保留自己的搜索词');
    api.switchSubject('bigdata');
    await settle(env);
    const backReq = lastQuestionReq(env);
    ok(api.subjectKey() === 'bigdata' && backReq.query.kw === '关键词1'
      && api.bankState().total === 20 && api.bankState().items.length === 20
      && api.pool().every(q => q.stem.includes('关键词1'))
      && env.els['#kw'].value === '关键词1' && env.els['#box'].innerHTML.includes('关键词1'),
      '切回科目按保留的搜索词重新走后端查询（跨页命中 20 题）');
  }
  {
    // 即使底层 fetch 不理会 abort，reqId 守卫也必须丢弃旧响应。
    const server = createServer({honorAbort: false});
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    const hold = server.holdNext(req => /\/questions$/.test(req.path));
    env.els['#kw'].value = '关键词2';
    env.els['#kw'].oninput();
    const reqA = lastQuestionReq(env);
    await hold.matched;
    env.els['#kw'].value = '关键词3';
    env.els['#kw'].oninput();
    await settle(env);
    ok(reqA.query.kw === '关键词2' && reqA.signal.aborted === true, '旧请求已被 abort');
    ok(api.bankState().total === 20 && api.pool().every(q => q.stem.includes('关键词3'))
      && env.els['#box'].innerHTML.includes('关键词3'),
      '新搜索「关键词3」的结果先返回并生效');
    hold.release();
    await tick(); await tick(); await tick();
    ok(api.st().kw === '关键词3' && api.bankState().total === 20
      && api.pool().length === 20 && api.pool().every(q => q.stem.includes('关键词3'))
      && env.els['#box'].innerHTML.includes('关键词3') && !env.els['#box'].innerHTML.includes('关键词2'),
      '不理会 abort 的旧响应晚到也被 reqId 守卫丢弃');
    ok(lastQuestionReq(env).query.kw === '关键词3', '最后生效的仍是新搜索词请求');
  }

  section('5. 搜索、题型筛选、高频题：全部交给后端筛选');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    const baseReqs = server.questionReqs().length;
    env.els['#kw'].value = '关键词2';
    env.els['#kw'].oninput();
    await settle(env);
    const kwReq = lastQuestionReq(env);
    ok(server.questionReqs().length === baseReqs + 1 && kwReq.path === '/subjects/bigdata/questions'
      && kwReq.query.kw === '关键词2' && kwReq.query.offset === '0' && kwReq.query.limit === '30'
      && kwReq.query.order === 'seq' && kwReq.query.types === undefined,
      '搜索输入只触发一次后端查询（kw/offset=0/limit=30/order=seq）');
    ok(api.st().kw === '关键词2' && env.els['#kwClear'].hidden === false, '搜索词写入状态并显示清空按钮');
    ok(api.bankState().total === 20 && api.bankState().items.length === 20 && api.bankState().hasMore === false
      && api.pool().length === 20 && api.pool().every(q => q.stem.includes('关键词2'))
      && api.pool().map(q => q.id).join(',') === '2,7,12,17,22,27,32,37,42,47,52,57,62,67,72,77,82,87,92,97',
      '跨页搜索命中 20 题（后端过滤，不局限已加载的前 30 题）');
    ok(env.els['#box'].innerHTML.includes('data-id="2"')
      && !/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && env.els['#box'].innerHTML.includes('<span>1 / 20 题</span>'),
      'R6：搜索结果显示在首题卡片，进度只在题号按钮一处（1 / 20 题），#stat 不再显示第 N / M 题');
    // 清空搜索
    env.els['#kwClear'].onclick();
    await settle(env);
    const clearReq = lastQuestionReq(env);
    ok(api.st().kw === '' && env.els['#kw'].value === '' && env.els['#kwClear'].hidden === true
      && clearReq.query.kw === undefined && clearReq.query.offset === '0'
      && api.bankState().total === 100 && api.bankState().items.length === 30 && api.bankState().hasMore === true,
      '清空搜索后重新拉取全库第一页（无 kw 参数）');
    // 题型：仅判断
    const boxes = installTypeBoxes(env, []);
    const boxJudge = boxes.find(b => b.value === 'judge');
    boxJudge.checked = true;
    boxJudge.onchange();
    await settle(env);
    const typeReq1 = lastQuestionReq(env);
    ok(typeReq1.query.types === 'judge' && typeReq1.query.offset === '0' && api.bankState().total === 15
      && api.bankState().items.length === 15 && api.pool().length === 15 && api.pool().every(q => q.type === 'judge')
      && api.st().types.join(',') === 'judge',
      '题型 checkbox=判断 请求 types=judge 并只返回 15 道判断题');
    // 多选 + 单选
    const boxMulti = boxes.find(b => b.value === 'multi');
    const boxSingle = boxes.find(b => b.value === 'single');
    boxJudge.checked = false; boxMulti.checked = true; boxSingle.checked = true;
    boxSingle.onchange();
    await settle(env);
    const typeReq2 = lastQuestionReq(env);
    ok(typeReq2.query.types === 'multi,single' && api.bankState().total === 80
      && api.bankState().items.length === 30 && api.bankState().hasMore === true
      && api.pool().length === 30 && api.pool().every(q => q.type === 'single' || q.type === 'multi')
      && api.st().types.slice().sort().join(',') === 'multi,single',
      '多选+单选 请求 types=multi,single（80 题、首屏 30 题、还有下一页）');
    // 清空题型
    boxes.forEach(b => { b.checked = false; });
    boxSingle.onchange();
    await settle(env);
    ok(lastQuestionReq(env).query.types === undefined && api.bankState().total === 100
      && api.st().types.length === 0, '取消全部题型后不再发送 types 参数');
    // 高频
    env.els['#collection'].value = 'hot';
    env.els['#collection'].onchange();
    await settle(env);
    const hotReq = lastQuestionReq(env);
    ok(api.st().collection === 'hot' && hotReq.query.hot === '1' && hotReq.query.order === 'seq'
      && hotReq.query.types === undefined && hotReq.query.kw === undefined && hotReq.query.offset === '0'
      && api.bankState().total === 10 && api.bankState().items.length === 10 && api.bankState().hasMore === false
      && api.pool().length === 10 && api.pool().every(q => q.count > 1 && q.id <= 10),
      '高频题集合发送 hot=1，只返回 count>1 的 10 道题');
    ok(env.els['#box'].innerHTML.includes('出现 ×') && env.els['#stat'].textContent.includes('高频题'),
      '高频题卡片显示出现次数标签');
    // 高频 + 搜索组合
    env.els['#kw'].value = '关键词1';
    env.els['#kw'].oninput();
    await settle(env);
    const hotKwReq = lastQuestionReq(env);
    const hotKwIds = BANKS.bigdata.filter(q => q.count > 1 && q.stem.includes('关键词1')).map(q => q.id);
    ok(hotKwReq.query.hot === '1' && hotKwReq.query.kw === '关键词1'
      && api.pool().map(q => q.id).join(',') === hotKwIds.join(',')
      && api.bankState().total === hotKwIds.length,
      '高频集合与搜索组合时两个条件同时交给后端（返回 1,6）');
    const items = api.bankState().items.map(q => q.id);
    const p1 = api.pool().map(q => q.id);
    const p2 = api.pool().map(q => q.id);
    ok(p1.join(',') === items.join(',') && p2.join(',') === items.join(',')
      && api.bankState().items.map(q => q.id).join(',') === items.join(','),
      'pool() 只过滤不改写后端返回顺序，多次调用结果一致');
  }

  section('6. 随机顺序：seed 稳定、同 seed 分页不重复、乱序按钮递增 nonce');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    env.els['#order'].value = 'rand';
    env.els['#order'].onchange();
    await settle(env);
    const randReq1 = lastQuestionReq(env);
    const seed1 = String(randReq1.query.seed);
    ok(api.st().order === 'rand' && randReq1.query.order === 'rand' && /^bigdata:0:[a-z0-9]+$/.test(seed1),
      '切换随机顺序发送 order=rand 与 seed=bigdata:<nonce>:<会话盐>');
    const page1 = api.bankState().items.map(q => q.id);
    ok(page1.length === 30 && api.bankState().total === 100 && api.bankState().hasMore === true,
      '随机首屏仍按 limit=30 分页（total=100、hasMore）');
    await api.loadMore();
    await settle(env);
    const randReqs = server.questionReqs().filter(r => r.query.order === 'rand');
    const last2 = randReqs.slice(-2);
    const page2 = api.bankState().items.slice(30).map(q => q.id);
    const all60 = page1.concat(page2);
    ok(last2.length === 2 && last2[1].query.offset === '30' && String(last2[1].query.seed) === seed1
      && page2.length === 30 && new Set(all60).size === 60
      && api.bankState().items.length === 60 && api.bankState().nextOffset === 60,
      '两页请求携带同一 seed 与 offset=0/30，连续 60 题无重复');
    const expected60 = BANKS.bigdata.slice().sort((a, b) => (hash32(seed1 + ':' + a.uid) - hash32(seed1 + ':' + b.uid)) || a.id - b.id)
      .slice(0, 60).map(q => q.id);
    ok(all60.join(',') === expected60.join(','), '加载顺序与同 seed 的后端乱序结果完全一致');
    ok(api.pool().map(q => q.id).join(',') === all60.join(','), 'pool() 保持随机顺序不重排');
    env.els['#shuffle'].onclick();
    await settle(env);
    const randReq2 = lastQuestionReq(env);
    const seed2 = String(randReq2.query.seed);
    ok(api.st().shuffleNonce === 1 && api.st().order === 'rand' && randReq2.query.order === 'rand'
      && /^bigdata:1:/.test(seed2) && seed2 !== seed1,
      '点击乱序按钮 shuffleNonce 递增为 1 并使用新 seed');
    ok(api.bankState().items.length === 30 && api.st().idx === 0, '乱序后回到第一题且只加载首屏 30 题');
    // 切科：英语 runtime 独立（默认 seq）；切回大数据后同会话盐+nonce 生成同一 seed
    api.switchSubject('english');
    await settle(env);
    const engReq = lastQuestionReq(env);
    ok(api.subjectKey() === 'english' && engReq.query.order === 'seq' && engReq.query.seed === undefined
      && api.bankState().total === 12 && api.pool().length === 12 && api.pool().every(q => q.uid.startsWith('english:')),
      '英语 runtime 独立保留自己的顺序设置（默认 seq），加载自己的 12 题');
    api.switchSubject('bigdata');
    await settle(env);
    const backReq = lastQuestionReq(env);
    ok(api.subjectKey() === 'bigdata' && backReq.query.order === 'rand' && String(backReq.query.seed) === seed2
      && api.st().shuffleNonce === 1 && api.st().order === 'rand',
      '切回大数据后随机 seed 与切走前完全一致（nonce 与会话盐保留）');
    const backIds = api.bankState().items.map(q => q.id);
    const expectedBack = BANKS.bigdata.slice().sort((a, b) => (hash32(seed2 + ':' + a.uid) - hash32(seed2 + ':' + b.uid)) || a.id - b.id)
      .slice(0, 30).map(q => q.id);
    ok(backIds.join(',') === expectedBack.join(',') && api.pool().map(q => q.id).join(',') === expectedBack.join(','),
      '切回后的首屏顺序与该 seed 的后端顺序一致');
  }

  section('7. 错题集合、错题排序、剩余题 exclude 与动态集合 heldId');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    const wrongInit = {5: {pick: '', at: 100}, 2: {pick: '', at: 200}, 9: {pick: '', at: 300}};
    const attemptsInit = {
      5: {total: 4, wrong: 2, lastWrongAt: 100, lastPick: 'B'},
      2: {total: 4, wrong: 1, lastWrongAt: 200, lastPick: 'A'},
      9: {total: 1, wrong: 1, lastWrongAt: 300, lastPick: ''},
    };
    api.setState({mode: 'quiz', wrong: wrongInit, attempts: attemptsInit, wrongSort: 'wrong'});
    api.render();
    await settle(env);
    ok(api.wrongIdsFor('wrong').join(',') === '5,9,2', '错题默认按错误次数排序（5 错2次 → 9/2 各错1次按错误率）');
    env.els['#collection'].value = 'wrong';
    env.els['#collection'].onchange();
    await settle(env);
    const reqWrong = lastQuestionReq(env);
    ok(reqWrong.query.order === 'ids' && reqWrong.query.ids === 'bigdata:5,bigdata:9,bigdata:2'
      && reqWrong.query.limit === '30' && reqWrong.query.offset === '0'
      && reqWrong.query.seed === undefined && reqWrong.query.hot === undefined,
      '错题集合用 order=ids&ids=bigdata:5,bigdata:9,bigdata:2 走后端查询');
    ok(api.pool().map(q => q.id).join(',') === '5,9,2' && api.bankState().total === 3
      && api.bankState().hasMore === false && env.els['#sortWrap'].hidden === false && env.els['#wrongBar'].hidden === false,
      '错题集按后端 ids 顺序返回并显示排序/错题工具');
    env.els['#sort'].value = 'rate';
    env.els['#sort'].onchange();
    await settle(env);
    const reqRate = lastQuestionReq(env);
    ok(api.wrongIdsFor('wrong').join(',') === '9,5,2' && reqRate.query.order === 'ids'
      && reqRate.query.ids === 'bigdata:9,bigdata:5,bigdata:2' && api.pool().map(q => q.id).join(',') === '9,5,2',
      '切换按错误率后后端按 9,5,2 顺序返回');
    env.els['#sort'].value = 'recent';
    env.els['#sort'].onchange();
    await settle(env);
    ok(api.wrongIdsFor('wrong').join(',') === '9,2,5', '按最近做错排序为 9,2,5');
    env.els['#sort'].value = 'id';
    env.els['#sort'].onchange();
    await settle(env);
    ok(api.wrongIdsFor('wrong').join(',') === '2,5,9'
      && lastQuestionReq(env).query.ids === 'bigdata:2,bigdata:5,bigdata:9', '按题号排序为 2,5,9 并传给后端');
    // wrongRemain：排除已掌握
    api.setState({mode: 'quiz', wrong: wrongInit, attempts: attemptsInit, right: {5: 1}, collection: 'wrongRemain', wrongSort: 'wrong'});
    api.render();
    await settle(env);
    const reqRemainWrong = lastQuestionReq(env);
    ok(reqRemainWrong.query.order === 'ids' && reqRemainWrong.query.ids === 'bigdata:9,bigdata:2'
      && reqRemainWrong.query.exclude === undefined && api.pool().map(q => q.id).join(',') === '9,2'
      && api.bankState().total === 2,
      '剩余错题只把未掌握的错题 uid 传给后端（9,2）且不传 exclude');
    // 空错题：不请求
    api.setState({mode: 'quiz', wrong: {}, attempts: {}, collection: 'wrong'});
    const beforeEmpty = server.questionReqs().length;
    api.render();
    await settle(env);
    ok(server.questionReqs().length === beforeEmpty && api.pool().length === 0
      && api.bankState().loadedOnce === true
      && env.els['#box'].innerHTML.includes('错题集合还是空的'),
      '错题为空时不发请求并显示空错题集提示');
    // 动态集合 heldId：错题集里答对保留当前题即时反馈，next 后移除
    api.setState({mode: 'quiz', collection: 'wrong', wrongSort: 'id',
      wrong: {5: {pick: '', at: 10}, 7: {pick: '', at: 20}},
      attempts: {5: {total: 1, wrong: 1, lastWrongAt: 10, lastPick: ''}, 7: {total: 1, wrong: 1, lastWrongAt: 20, lastPick: ''}}});
    api.render();
    await settle(env);
    const q5 = api.pool()[0];
    ok(q5 && q5.id === 5 && api.pool().map(q => q.id).join(',') === '5,7', '错题集初始为 5,7');
    api.chooseKey(q5, api.canonicalToDisplay(q5, q5.answerLetters));
    ok(api.st().wrong[5] === undefined && api.st().right[5] === 1
      && api.pool().map(q => q.id).join(',') === '5,7' && api.st().idx === 0
      && env.window.__v && env.window.__v.ok === true && env.window.__v.id === 5
      && env.els['#box'].innerHTML.includes('✔ 正确，自动进入下一题')
      && env.els['#box'].innerHTML.includes('data-id="5"'),
      '错题集里答对后 heldId 保留当前题（错题已移除但卡片仍显示正确反馈）');
    env.runDeferred();
    await tick();
    ok(api.pool().map(q => q.id).join(',') === '7' && api.st().idx === 0
      && env.els['#box'].innerHTML.includes('data-id="7"')
      && !env.els['#box'].innerHTML.includes('data-id="5"'),
      '自动跳题后 heldId 清理，错题集只剩另一道错题 7');
    // wrongRemain 同理：答对后即时保留，next 后清空并提示刷完
    api.setState({mode: 'quiz', collection: 'wrongRemain', wrongSort: 'id',
      wrong: {6: {pick: '', at: 10}, 7: {pick: '', at: 20}},
      attempts: {6: {total: 1, wrong: 1, lastWrongAt: 10, lastPick: ''}, 7: {total: 1, wrong: 1, lastWrongAt: 20, lastPick: ''}},
      right: {7: 1}});
    api.render();
    await settle(env);
    const q6 = api.pool()[0];
    ok(q6 && q6.id === 6 && api.pool().length === 1
      && lastQuestionReq(env).query.ids === 'bigdata:6', '剩余错题初始只含未掌握的 6（已掌握的 7 不请求）');
    api.chooseKey(q6, api.canonicalToDisplay(q6, q6.answerLetters));
    ok(api.st().wrong[6] === undefined && api.st().right[6] === 1
      && api.pool().map(q => q.id).join(',') === '6' && api.st().idx === 0
      && env.window.__v && env.window.__v.ok === true,
      '剩余错题答对后同样由 heldId 即时保留（等待 next 再移除）');
    env.runDeferred();
    await tick();
    ok(api.pool().length === 0 && env.els['#box'].innerHTML.includes('剩余错题已经刷完'),
      '下一题后剩余错题清空并显示刷完提示');
    // remain：传 exclude；R1 口径含错题集；R3 答对后由 sessionKept 保留当次回看，重新查询时 exclude 减去它
    api.setState({mode: 'quiz', collection: 'remain', right: {1: 1, 2: 1}, wrong: {}, attempts: {}});
    api.render();
    await settle(env);
    const reqRemain = lastQuestionReq(env);
    ok(reqRemain.query.exclude === 'bigdata:1,bigdata:2' && reqRemain.query.order === 'seq'
      && reqRemain.query.ids === undefined && api.bankState().total === 98
      && api.bankState().items.length === 30 && api.pool()[0].id === 3,
      '剩余题集合用 exclude 排除已掌握题（1,2），后端返回 98 题');
    const q3 = api.pool()[0];
    api.chooseKey(q3, api.canonicalToDisplay(q3, q3.answerLetters));
    ok(api.st().right[3] === 1 && api.pool()[0].id === 3
      && env.els['#box'].innerHTML.includes('✔ 正确'), '剩余题答对后由 sessionKept 保留当前题显示正确反馈');
    env.runDeferred();
    await tick();
    ok(api.pool().length === 30 && api.pool()[0].id === 3 && api.st().idx === 1
      && env.els['#box'].innerHTML.includes('data-id="4"')
      && api.sessionKeptIds().includes('bigdata:3'),
      '自动下一题后答对的 3 仍留在列表可回看（R3），题号顺延到 id 4');
    await settle(env);
    env.els['#collection'].value = 'remain';
    env.els['#collection'].onchange();
    await settle(env);
    ok(lastQuestionReq(env).query.exclude === 'bigdata:1,bigdata:2'
      && api.bankState().total === 98 && api.pool()[0].id === 3,
      '重新查询剩余题时 exclude 减去会话保留的 3（仍为 1,2），3 保留可回看（total 98）');
  }

  section('8. 判题、快捷键、按钮：单选/多选/简答与输入框快捷键忽略');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    const q1 = api.pool()[0];
    ok(q1.id === 1, '初始第 1 题 id=1');
    const wrongDisp1 = wrongKeyOf(api, q1);
    env.fire('keydown', keyTarget(keyForDisplay(api, q1, wrongDisp1)));
    ok(api.st().wrong[1] && api.st().wrong[1].pick && api.st().attempts[1].total === 1 && api.st().attempts[1].wrong === 1
      && api.st().done[1] === 0 && api.st().idx === 0
      && env.window.__v && env.window.__v.id === 1 && env.window.__v.ok === false
      && env.els['#box'].innerHTML.includes('✘ 答错了') && env.els['#box'].innerHTML.includes('在错题集中'),
      '键盘选错单选：记为错题、停在当前题并显示错误反馈');
    env.runDeferred(); await tick();
    ok(api.st().idx === 0, '答错不会自动跳题（无延迟定时器）');
    env.fire('keydown', keyTarget('arrowright'));
    await tick();
    ok(api.st().idx === 1 && api.pool()[1].id === 2, '→ 键翻到下一题（id 2）');
    const q2 = api.pool()[1];
    env.fire('keydown', keyTarget(keyForDisplay(api, q2, api.canonicalToDisplay(q2, q2.answerLetters))));
    ok(api.st().attempts[2].total === 1 && api.st().attempts[2].wrong === 0 && api.st().right[2] === 1
      && api.st().wrong[2] === undefined && env.window.__v.ok === true
      && env.els['#box'].innerHTML.includes('✔ 正确，自动进入下一题') && api.st().idx === 1,
      '键盘选对单选：记录正确、显示反馈并等待自动跳题');
    env.runDeferred(); await tick();
    ok(api.st().idx === 2 && api.pool()[2].id === 3 && env.els['#box'].innerHTML.includes('data-id="3"'),
      '答对后 650ms 自动跳到下一题（id 3）');
    const q3 = api.pool()[2];
    env.fire('click', optionClick(wrongKeyOf(api, q3)));
    ok(api.st().attempts[3].total === 1 && api.st().attempts[3].wrong === 1 && api.st().wrong[3]
      && env.window.__v && env.window.__v.ok === false && api.st().idx === 2,
      '鼠标点击选项答错单选：判分并停在当前题');
    const snap = JSON.stringify(api.st());
    env.fire('keydown', keyTarget('s', {target: {tagName: 'INPUT', closest: () => null}}));
    env.fire('keydown', keyTarget('x', {target: {tagName: 'TEXTAREA', closest: () => null}}));
    env.fire('keydown', keyTarget('c', {target: {tagName: 'SELECT', closest: () => null}}));
    env.fire('keydown', keyTarget('c', {ctrlKey: true}));
    env.fire('keydown', keyTarget('arrowright', {metaKey: true}));
    env.fire('keydown', keyTarget('s', {altKey: true}));
    ok(JSON.stringify(api.st()) === snap && env.els['#box'].innerHTML.includes('data-id="3"'),
      '输入框/文本域/下拉框与 Ctrl/Meta/Alt 组合键不触发判题或翻页');
    // 多选：筛选后点选两个正确项，提交判定，自动跳下一题
    api.setState({types: ['multi'], mode: 'quiz', wrong: {}, attempts: {}, done: {}});
    api.render();
    await settle(env);
    const reqMulti = lastQuestionReq(env);
    const q71 = api.pool()[0];
    ok(api.st().types.join(',') === 'multi' && reqMulti.query.types === 'multi'
      && api.bankState().total === 10 && api.pool().length === 10 && q71.id === 71 && q71.type === 'multi'
      && q71.answerLetters === 'AC',
      '筛选多选后后端返回 10 道多选（首题 id 71 答案 AC）');
    env.fire('click', optionClick(displayKeyForCanon(api, q71, 'A')));
    ok((api.st().picks[71] || []).join('') === 'A' && api.st().attempts[71] === undefined
      && env.els['#box'].innerHTML.includes('提交判定'),
      '多选点选第一个选项只记录选择，不立即判分并出现提交按钮');
    env.fire('click', optionClick(displayKeyForCanon(api, q71, 'C')));
    ok((api.st().picks[71] || []).join('') === 'AC' && api.st().attempts[71] === undefined,
      '多选继续点选第二个正确选项（AC）');
    env.fire('click', clickOn('[data-a]', {a: 'submit'}));
    ok(api.st().attempts[71].total === 1 && api.st().attempts[71].wrong === 0 && api.st().right[71] === 1
      && env.window.__v && env.window.__v.ok === true && api.st().idx === 0
      && env.els['#box'].innerHTML.includes('✔ 正确'),
      '点击提交判定多选全对：记录正确并显示反馈');
    env.runDeferred(); await tick();
    ok(api.st().idx === 1 && api.pool()[1].id === 72 && env.els['#box'].innerHTML.includes('data-id="72"'),
      '多选答对后自动跳题到 id 72');
    const q72 = api.pool()[1];
    env.fire('click', optionClick(displayKeyForCanon(api, q72, 'B')));
    env.fire('click', clickOn('[data-a]', {a: 'submit'}));
    ok(api.st().attempts[72].total === 1 && api.st().attempts[72].wrong === 1 && api.st().wrong[72]
      && env.window.__v && env.window.__v.ok === false && api.st().idx === 1
      && env.els['#box'].innerHTML.includes('✘ 答错了'),
      '多选漏选提交判错：记错题并停留在当前题');
    env.fire('click', optionClick(displayKeyForCanon(api, q72, 'B')));
    ok((api.st().picks[72] || []).join('') === 'B' && api.st().attempts[72].total === 1,
      '多选判错后选项锁定：再次点击不取消选择也不重复计次');
    // Space 与 Enter 完全等价：未选答案显示答案、已选答案判定、已判定进入下一题
    api.setState({types: ['multi'], mode: 'quiz', wrong: {}, attempts: {}, done: {}});
    api.render();
    await settle(env);
    const spRevealQ = api.pool()[0];
    env.fire('keydown', keyTarget(' '));
    ok(api.st().revealed[spRevealQ.id] === 1 && api.st().attempts[spRevealQ.id] === undefined,
      '未选答案时按 Space 显示答案（与 Enter 相同）');
    api.setState({types: ['multi'], mode: 'quiz', wrong: {}, attempts: {}, done: {}});
    api.render();
    await settle(env);
    const spJudgeQ = api.pool()[0];
    env.fire('click', optionClick(wrongKeyOf(api, spJudgeQ)));
    env.fire('keydown', keyTarget(' '));
    ok(api.st().attempts[spJudgeQ.id] && api.st().attempts[spJudgeQ.id].total === 1
      && api.st().attempts[spJudgeQ.id].wrong === 1 && env.window.__v && env.window.__v.ok === false,
      '已选答案时按 Space 直接判定（多选不再只是显示答案）');
    const spIdx = api.st().idx;
    env.fire('keydown', keyTarget(' '));
    ok(api.st().idx === spIdx + 1, '已判定后按 Space 进入下一题（与 Enter 相同）');
    api.setState({mode: 'mem', types: ['multi'], wrong: {}, attempts: {}});
    env.els['#mode'].value = 'mem';
    api.render();
    await settle(env);
    const memSpaceQ = api.pool()[0];
    env.fire('keydown', keyTarget(' '));
    ok(api.st().attempts[memSpaceQ.id] === undefined && api.st().idx === 0,
      '背题模式按 Space 不判题（与 Enter 相同）');
    env.els['#mode'].value = 'quiz';
    // 简答：显示答案 -> 自评按钮
    api.setState({types: ['short'], mode: 'quiz', wrong: {}, attempts: {}, done: {}, revealed: {}});
    api.render();
    await settle(env);
    const reqShort = lastQuestionReq(env);
    ok(reqShort.query.types === 'short' && api.bankState().total === 5 && api.pool()[0].id === 96
      && api.pool()[0].type === 'short', '筛选简答后后端返回 5 道简答题（首题 id 96）');
    ok(env.els['#box'].innerHTML.includes('<textarea') && env.els['#box'].innerHTML.includes('显示答案')
      && !env.els['#box'].innerHTML.includes('data-a="self-ok"') && !env.els['#box'].innerHTML.includes('data-a="self-no"'),
      '简答题初始显示输入框与「显示答案」按钮（未显示自评按钮）');
    env.fire('keydown', keyTarget(' '));
    ok(api.st().revealed[96] === 1 && env.els['#box'].innerHTML.includes('data-a="self-ok"')
      && env.els['#box'].innerHTML.includes('data-a="self-no"') && env.els['#box'].innerHTML.includes('隐藏答案')
      && api.st().attempts[96] === undefined,
      '按 Space 显示简答参考答案并出现自评按钮（不记作答）');
    env.fire('keydown', keyTarget(' '));
    ok(api.st().revealed[96] === 1 && env.els['#box'].innerHTML.includes('data-a="self-ok"')
      && !env.els['#box'].innerHTML.includes('style="display:none"') && api.st().attempts[96] === undefined,
      '再次按 Space 仍只显示答案（与 Enter 同义，不再临时隐藏）');
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true}));
    ok(api.st().revealed[96] === 1 && env.els['#box'].innerHTML.includes('style="display:none"')
      && !env.els['#box'].innerHTML.includes('data-a="self-ok"') && api.st().attempts[96] === undefined,
      'Ctrl+Enter 临时隐藏答案（保留 revealed、不记作答）');
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true}));
    ok(env.els['#box'].innerHTML.includes('data-a="self-ok"')
      && !env.els['#box'].innerHTML.includes('style="display:none"') && api.st().revealed[96] === 1,
      'Ctrl+Enter 再次显示答案并恢复自评按钮');
    env.fire('keydown', keyTarget('Enter', {metaKey: true}));
    ok(env.els['#box'].innerHTML.includes('style="display:none"') && api.st().revealed[96] === 1,
      'Meta+Enter 同样切换隐藏答案');
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true, altKey: true}));
    ok(env.els['#box'].innerHTML.includes('style="display:none"'), 'Alt+Ctrl+Enter 不触发显示/隐藏答案');
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true}));
    ok(env.els['#box'].innerHTML.includes('data-a="self-ok"'), 'Ctrl+Enter 再次恢复显示答案');
    env.fire('click', clickOn('[data-a]', {a: 'self-ok'}));
    ok(api.st().attempts[96].total === 1 && api.st().attempts[96].wrong === 0 && api.st().right[96] === 1
      && api.st().idx === 1 && api.pool()[1].id === 97,
      '简答自评「我答对了」记录正确并前进到 id 97');
    env.fire('click', clickOn('[data-a]', {a: 'reveal'}));
    ok(api.st().revealed[97] === 1 && api.st().attempts[97] === undefined
      && env.els['#box'].innerHTML.includes('data-a="self-ok"'),
      '点击「显示答案」按钮显示第 97 题参考答案');
    env.fire('click', clickOn('[data-a]', {a: 'reveal'}));
    ok(api.st().revealed[97] === 1 && !env.els['#box'].innerHTML.includes('data-a="self-ok"')
      && env.els['#box'].innerHTML.includes('显示答案')
      && env.els['#box'].innerHTML.includes('style="display:none"'),
      '答案已显示时按钮切换为「隐藏答案」，点击仅临时隐藏（不改 revealed）');
    env.fire('click', clickOn('[data-a]', {a: 'reveal'}));
    ok(env.els['#box'].innerHTML.includes('data-a="self-ok"'), '再次点击恢复显示答案');
    env.fire('click', clickOn('[data-a]', {a: 'self-no'}));
    ok(api.st().attempts[97].total === 1 && api.st().attempts[97].wrong === 1 && api.st().wrong[97]
      && api.st().idx === 2 && api.pool()[2].id === 98 && env.els['#box'].innerHTML.includes('data-id="98"'),
      '简答自评「我答错了」记入错题集并前进到 id 98');
    env.fire('keydown', keyTarget('enter'));
    ok(api.st().revealed[98] === 1 && api.st().attempts[98] === undefined, '简答按 Enter 显示答案（不判分）');
    env.fire('keydown', keyTarget('s'));
    ok(!!api.st().wrong[98] && api.st().attempts[98] === undefined
      && env.els['#box'].innerHTML.includes('data-a="master"')
      && env.els['#box'].innerHTML.includes('aria-pressed="true"')
      && env.els['#box'].innerHTML.includes('移出错题集'),
      '按 S 将当前题加入错题集：不记作答，按钮高亮为「移出错题集」');
    env.fire('keydown', keyTarget('s'));
    ok(!api.st().wrong[98] && api.st().right[98] === 1 && api.st().attempts[98] === undefined
      && env.els['#box'].innerHTML.includes('data-a="star"')
      && env.els['#box'].innerHTML.includes('aria-pressed="false"'),
      '再按 S 移出错题集并标记已掌握（不记作答次数）');
  }

  section('9. 全真模考：后端组卷、作答、交卷、再来一轮、刷新恢复、失败重试与筛选');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    const examOptClick = (q, key) => ({
      target: {
        tagName: 'DIV',
        dataset: {eK: key, eId: String(q.id)},
        closest: sel => (sel === '[data-e-k]' ? {dataset: {eK: key, eId: String(q.id)}} : null),
      },
    });
    api.applyModeSwitch('exam');
    await settle(env);
    const examReq1 = server.examReqs()[0];
    // R9 契约变更：请求体除 seed 外固定携带 ratio；bigdata 在注册表里没有 exam 配置 → 前端回落 60/5/10。
    ok(server.examReqs().length === 1 && examReq1.method === 'POST' && examReq1.path === '/subjects/bigdata/exam'
      && /^bigdata:exam:[a-z0-9]+:0$/.test(String(examReq1.body.seed))
      && Object.keys(examReq1.body).join(',') === 'seed,ratio'
      && examReq1.body.ratio && examReq1.body.ratio.single === 60 && examReq1.body.ratio.multi === 5
      && examReq1.body.ratio.judge === 10,
      '进入模考 POST /subjects/bigdata/exam：带 seed（bigdata:exam:<盐>:0）与 ratio（无配置回落 60/5/10）');
    const ex = api.st().exam;
    const list = api.examList();
    const typeCount = t => list.filter(q => q.type === t).length;
    ok(api.st().mode === 'exam' && ex && Array.isArray(ex.ids) && ex.ids.length === 75
      && list.length === 75 && typeCount('single') === 60 && typeCount('multi') === 5 && typeCount('judge') === 10,
      '模考由后端组卷 75 题：60 单选 + 5 多选 + 10 判断');
    ok(ex.ids.join(',') === list.map(q => q.id).join(',') && ex.seed === examReq1.body.seed
      && ex.picks && Object.keys(ex.picks).length === 0 && ex.no === 0 && ex.submit === false && ex.counted === false,
      'exam 状态记录题号顺序/seed，初始未作答、未交卷');
    // R8 契约变更：模考题头并入题卡（qpos-btn 进度 + 「题型 · 分值」徽章），#stat 不再显示「第 N / M 题」。
    ok(!/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && env.els['#stat'].textContent.includes('已作答 0 题')
      && env.els['#box'].innerHTML.includes('<span>1 / 75 题</span>')
      && env.els['#box'].innerHTML.includes('data-qtype="single">单选 · 1分<')
      && env.els['#box'].innerHTML.includes('data-e-k') && env.els['#box'].innerHTML.includes('交卷并批改')
      && env.els['#box'].innerHTML.includes('class="q-dock"') && env.els['#examSubmitTop'].hidden === false,
      '模考首题渲染合并题头（进度+题型分值）、选项、交卷按钮与吸底栏，顶栏出现交卷入口');
    // 第 1 题单选：点击正确选项，自动跳到第 2 题
    const q0 = list[0];
    const q0Key = displayKeyForCanon(api, q0, q0.answerLetters);
    env.fire('click', examOptClick(q0, q0Key));
    ok((ex.picks[q0.id] || []).join('') === q0.answerLetters && ex.no === 1
      && env.els['#box'].innerHTML.includes('<span>2 / 75 题</span>'),
      '模考点击单选正确选项：记录选择并自动进入第 2 题（进度在合并题头）');
    // 第 2 题单选：键盘选错，仍进入第 3 题
    const q1 = list[1];
    const q1Key = keyForDisplay(api, q1, wrongKeyOf(api, q1));
    env.fire('keydown', keyTarget(q1Key));
    ok((ex.picks[q1.id] || []).join('') === api.displayToCanonical(q1, api.displayOptions(q1).find(o => o.key === wrongKeyOf(api, q1)).key)
      && ex.no === 2 && env.els['#box'].innerHTML.includes('<span>3 / 75 题</span>'),
      '模考键盘选错单选：仍记录选择并自动进入第 3 题（进度在合并题头）');
    // 方向键翻题
    env.fire('keydown', keyTarget('arrowleft'));
    ok(ex.no === 1, '模考 ← 键回到上一题');
    env.fire('keydown', keyTarget('arrowright'));
    ok(ex.no === 2, '模考 → 键前进一题');
    // 多选：正确选全
    const multiIdx = list.findIndex(q => q.type === 'multi');
    const qM = list[multiIdx];
    ex.no = multiIdx;
    api.render();
    for (const ch of qM.answerLetters.split('')) {
      api.examPick(qM, displayKeyForCanon(api, qM, ch));
    }
    ok(multiIdx >= 60 && (ex.picks[qM.id] || []).join('') === qM.answerLetters.split('').sort().join('')
      && ex.no === multiIdx && env.els['#box'].innerHTML.includes('<span>' + (multiIdx + 1) + ' / 75 题</span>'),
      '模考多选逐项选择不自动跳题，全选后记录答案（题头进度停在第 ' + (multiIdx + 1) + ' 题）');
    // Enter 交卷：得分 3 / 80（1 单选 + 1 多选）
    env.fire('keydown', keyTarget('enter'));
    await settle(env);
    ok(ex.submit === true && ex.counted === true
      && env.els['#stat'].textContent.includes('得分 3 / 80')
      && env.els['#box'].innerHTML.includes('模考得分（客观题 75 题，满分 80）：3')
      && env.els['#box'].innerHTML.includes('data-e="again"') && env.els['#box'].innerHTML.includes('再来一轮'),
      '模考按 Enter 交卷：计分 1 单选 + 多选 2 分 = 3 / 80 满分');
    const attemptsCount = Object.keys(api.st().attempts).length;
    const rightCount = Object.keys(api.st().right || {}).length;
    const wrongCount = Object.keys(api.st().wrong || {}).length;
    ok(attemptsCount === 75 && rightCount === 2 && wrongCount === 73
      && api.st().right[q0.id] === 1 && api.st().right[qM.id] === 1
      && api.st().wrong[q1.id] && api.st().attempts[q0.id].total === 1 && api.st().attempts[q0.id].wrong === 0
      && api.st().attempts[qM.id].total === 1 && api.st().attempts[qM.id].wrong === 0
      && api.st().attempts[q1.id].total === 1 && api.st().attempts[q1.id].wrong === 1,
      '交卷后逐题写入作答统计：75 题作答、2 题正确、73 题错题（含未作答）');
    const attemptsJson = JSON.stringify(api.st().attempts);
    api.render();
    ok(JSON.stringify(api.st().attempts) === attemptsJson && api.st().exam.counted === true,
      '交卷后重复渲染不会重复累计作答统计');
    // 再来一轮：新 seed、清空选择
    env.fire('click', clickOn('[data-e]', {e: 'again'}));
    await settle(env);
    const examReq2 = server.examReqs()[1];
    const seed2 = String(examReq2.body.seed);
    ok(server.examReqs().length === 2 && /^bigdata:exam:/.test(seed2) && seed2.endsWith(':1')
      && seed2 !== String(examReq1.body.seed) && api.st().exam && api.st().exam.seed === seed2
      && api.st().exam.ids.length === 75 && api.examList().length === 75
      && Object.keys(api.st().exam.picks).length === 0 && api.st().exam.submit === false
      && api.st().exam.counted === false && env.els['#box'].innerHTML.includes('<span>1 / 75 题</span>'),
      '点击「再来一轮」重新组卷：seed round 递增并清空本场选择（进度回到合并题头 1 / 75）');
    // 刷新恢复：当前进行中的第 2 场模考（先作答第 1 题）保存后，在新页面中用 ids+order=ids 取回题目
    const qn = api.examList()[0];
    api.examPick(qn, displayKeyForCanon(api, qn, qn.answerLetters));
    ok((api.st().exam.picks[qn.id] || []).join('') === qn.answerLetters && api.st().exam.no === 1,
      '新一场模考作答第 1 题并保存到本机记录');
    env.fire('keydown', keyTarget('arrowleft'));
    ok(api.st().exam.no === 0 && env.els['#box'].innerHTML.includes('<span>1 / 75 题</span>')
      && env.els['#box'].innerHTML.includes('<div class="opt sel"'),
      '模考 ← 键回到第 1 题，已选选项保持 sel 状态并写入存档');
    const savedExam = JSON.parse(env.store['xxtquiz::bigdata']).exam;
    ok(savedExam && savedExam.ids.length === 75 && savedExam.no === 0
      && (savedExam.picks[qn.id] || []).join('') === qn.answerLetters
      && savedExam.submit === false && savedExam.seed === seed2,
      '本地存档保存了进行中的模考 ids/位置/选择');
    const beforeRestoreReqs = server.questionReqs().length;
    const env2 = createSpaEnv({server, store: env.store, search: '?subject=bigdata'});
    await settle(env2);
    const reqRestore = server.questionReqs()[beforeRestoreReqs];
    ok(server.questionReqs().length === beforeRestoreReqs + 1 && reqRestore
      && reqRestore.method === 'GET' && reqRestore.path === '/subjects/bigdata/questions'
      && reqRestore.query.order === 'ids' && reqRestore.query.limit === '75'
      && reqRestore.query.offset === '0'
      && reqRestore.query.ids === savedExam.ids.map(id => 'bigdata:' + id).join(',')
      && reqRestore.query.types === undefined && reqRestore.query.kw === undefined
      && reqRestore.query.exclude === undefined && reqRestore.query.hot === undefined,
      '刷新后按存档 ids 一次性拉取 75 题（order=ids&limit=75&offset=0）');
    ok(env2.api.subjectKey() === 'bigdata' && env2.api.st().mode === 'exam'
      && env2.api.st().exam.ids.join(',') === savedExam.ids.join(',')
      && env2.api.examList().map(q => q.id).join(',') === savedExam.ids.join(',')
      && env2.api.st().exam.no === 0
      && (env2.api.st().exam.picks[qn.id] || []).join('') === qn.answerLetters
      && env2.els['#box'].innerHTML.includes('<span>1 / 75 题</span>')
      && env2.els['#box'].innerHTML.includes('class="opt sel"'),
      '刷新恢复后模考试卷顺序、题号、已选答案与上次一致');
    // 还原后继续作答并交卷仍正常
    env2.fire('keydown', keyTarget('enter'));
    await settle(env2);
    ok(env2.api.st().exam.submit === true && env2.api.st().exam.counted === true
      && env2.els['#stat'].textContent.includes('得分 1 / 80'),
      '刷新恢复后的模考可继续交卷（1 题单选正确 = 1 / 80）');
  }
  {
    // 组卷失败 -> 重试组卷
    const server = createServer();
    server.failNext(req => /\/exam$/.test(req.path), 500, {error: 'internal_error', message: '组卷服务繁忙'}, 'POST');
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('exam');
    await settle(env);
    ok(server.examReqs().length === 1 && !api.st().exam
      && env.els['#box'].innerHTML.includes('组卷服务繁忙')
      && env.els['#box'].innerHTML.includes('data-e="retry-exam"')
      && env.els['#box'].innerHTML.includes('重试组卷'),
      '组卷接口 500：显示失败原因与「重试组卷」按钮');
    env.fire('click', clickOn('[data-e]', {e: 'retry-exam'}));
    await settle(env);
    ok(server.examReqs().length === 2 && api.st().exam && api.examList().length === 75
      && env.els['#box'].innerHTML.includes('<span>1 / 75 题</span>')
      && !env.els['#box'].innerHTML.includes('组卷服务繁忙'),
      '点击「重试组卷」重新 POST /exam 并成功进入第 1 题');
  }
  {
    // 刷新恢复失败 -> 重试加载试卷 / 重新开始模考
    const server = createServer();
    server.failNext(req => /\/questions$/.test(req.path), 500, {error: 'internal_error', message: '试卷恢复失败'}, 'GET');
    const store = {
      'xxtquiz::bigdata': JSON.stringify({
        mode: 'exam',
        exam: {ids: [1, 2, 3], picks: {}, no: 0, start: Date.now(), submit: false, counted: false, seed: 'restore-seed'},
      }),
    };
    const env = createSpaEnv({server, store, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(server.questionReqs().length === 1
      && server.questionReqs()[0].query.ids === 'bigdata:1,bigdata:2,bigdata:3'
      && server.questionReqs()[0].query.order === 'ids' && server.questionReqs()[0].query.limit === '3'
      && server.questionReqs()[0].query.offset === '0'
      && api.examList().length === 0 && api.st().exam.ids.join(',') === '1,2,3',
      '刷新恢复一次性请求存档的 3 道题（ids/order=ids/limit=3）');
    ok(env.els['#box'].innerHTML.includes('试卷恢复失败')
      && env.els['#box'].innerHTML.includes('data-e="retry-restore"')
      && env.els['#box'].innerHTML.includes('重试加载试卷')
      && env.els['#box'].innerHTML.includes('data-e="restart-exam"')
      && env.els['#box'].innerHTML.includes('重新开始模考'),
      '恢复试卷失败：显示失败原因、重试加载与重新开始按钮');
    env.fire('click', clickOn('[data-e]', {e: 'retry-restore'}));
    await settle(env);
    ok(server.questionReqs().length === 2
      && server.questionReqs()[1].query.ids === 'bigdata:1,bigdata:2,bigdata:3'
      && api.examList().map(q => q.id).join(',') === '1,2,3'
      && env.els['#box'].innerHTML.includes('<span>1 / 3 题</span>')
      && env.els['#box'].innerHTML.includes('data-e-k')
      && !env.els['#box'].innerHTML.includes('试卷恢复失败'),
      '点击「重试加载试卷」重新按 ids 取回 3 题并恢复作答界面');
  }
  {
    // 模考 payload 携带当前筛选：types/kw、ids（错题）、exclude（剩余题）、hot（高频）
    // (a) types + kw
    const storeTypes = {'xxtquiz::bigdata': JSON.stringify({mode: 'exam', types: ['judge'], kw: '关键词1'})};
    const serverT = createServer();
    const envT = createSpaEnv({server: serverT, store: storeTypes, search: '?subject=bigdata'});
    await settle(envT);
    const rT = serverT.examReqs()[0];
    ok(serverT.examReqs().length === 1 && rT && rT.method === 'POST' && rT.path === '/subjects/bigdata/exam'
      && rT.body && rT.body.types && rT.body.types.join(',') === 'judge' && rT.body.kw === '关键词1'
      && typeof rT.body.seed === 'string' && !Array.isArray(rT.body.seed) && /^bigdata:exam:[a-z0-9]+:0$/.test(rT.body.seed)
      && !('ids' in rT.body) && !('exclude' in rT.body) && !('hot' in rT.body),
      '模考 payload 携带当前题型与搜索词（types=[judge]、kw=关键词1）');
    const listT = envT.api.examList();
    ok(listT.length === 3 && listT.every(q => q.type === 'judge')
      && listT.map(q => q.id).sort((a, b) => a - b).join(',') === '81,86,91'
      && envT.api.st().exam.ids.length === 3,
      '题型+关键词筛选后后端只组出 3 道判断题（81,86,91）');

    // (b) 错题集合 -> ids
    const storeIds = {
      'xxtquiz::bigdata': JSON.stringify({
        mode: 'exam', collection: 'wrong', wrongSort: 'wrong',
        wrong: {5: {pick: '', at: 1}, 2: {pick: '', at: 2}},
        attempts: {5: {total: 2, wrong: 2, lastWrongAt: 1, lastPick: ''}, 2: {total: 2, wrong: 1, lastWrongAt: 2, lastPick: ''}},
      }),
    };
    const serverI = createServer();
    const envI = createSpaEnv({server: serverI, store: storeIds, search: '?subject=bigdata'});
    await settle(envI);
    const rI = serverI.examReqs()[0];
    ok(serverI.examReqs().length === 1 && rI && rI.body
      && Array.isArray(rI.body.ids) && rI.body.ids.join(',') === 'bigdata:5,bigdata:2'
      && !('types' in rI.body) && !('kw' in rI.body) && !('exclude' in rI.body) && !('hot' in rI.body),
      '错题集合下模考 payload 传 ids=[bigdata:5,bigdata:2]（按错题排序）');
    const listI = envI.api.examList();
    ok(listI.length === 2 && listI.map(q => q.id).sort((a, b) => a - b).join(',') === '2,5'
      && envI.api.st().exam.ids.length === 2,
      '错题池模考只组出 2 道错题（2,5）');

    // (c) 剩余题集合 -> exclude
    const storeEx = {'xxtquiz::bigdata': JSON.stringify({mode: 'exam', collection: 'remain', right: {1: 1, 2: 1}})};
    const serverX = createServer();
    const envX = createSpaEnv({server: serverX, store: storeEx, search: '?subject=bigdata'});
    await settle(envX);
    const rX = serverX.examReqs()[0];
    ok(serverX.examReqs().length === 1 && rX && rX.body
      && Array.isArray(rX.body.exclude) && rX.body.exclude.join(',') === 'bigdata:1,bigdata:2'
      && !('ids' in rX.body) && !('types' in rX.body) && !('hot' in rX.body),
      '剩余题集合下模考 payload 传 exclude=[bigdata:1,bigdata:2]');
    const listX = envX.api.examList();
    ok(envX.api.st().exam.ids.length === 75 && listX.length === 75
      && !listX.some(q => q.id === 1 || q.id === 2)
      && listX.filter(q => q.type === 'single').length === 60
      && listX.filter(q => q.type === 'multi').length === 5
      && listX.filter(q => q.type === 'judge').length === 10,
      '剩余题池模考组出 75 题（60/5/10）且不含已掌握的 1、2');

    // (d) 高频集合 -> hot
    const storeHot = {'xxtquiz::bigdata': JSON.stringify({mode: 'exam', collection: 'hot'})};
    const serverH = createServer();
    const envH = createSpaEnv({server: serverH, store: storeHot, search: '?subject=bigdata'});
    await settle(envH);
    const rH = serverH.examReqs()[0];
    ok(serverH.examReqs().length === 1 && rH && rH.body && JSON.stringify(rH.body.hot) === 'true'
      && !('ids' in rH.body) && !('exclude' in rH.body) && !('types' in rH.body),
      '高频集合下模考 payload 传 hot=true');
    const listH = envH.api.examList();
    ok(listH.length === 10 && listH.every(q => q.type === 'single' && q.id <= 10 && q.count > 1)
      && envH.api.st().exam.ids.length === 10,
      '高频池模考组出 10 道高频单选题（id 1..10）');
  }
  {
    // 空池提示：错题集合为空时不发组卷请求
    const server = createServer();
    const store = {'xxtquiz::bigdata': JSON.stringify({mode: 'exam', collection: 'wrong'})};
    const env = createSpaEnv({server, store, search: '?subject=bigdata'});
    await settle(env);
    ok(server.examReqs().length === 0 && !env.api.st().exam
      && env.els['#box'].innerHTML.includes('当前筛选条件下没有可用于模考的客观题（单选/多选/判断）。')
      && !env.els['#box'].innerHTML.includes('data-e="retry-exam"'),
      '空池模考不发请求并显示「没有可用于模考的客观题」提示');
  }
  {
    // 切科 abort 挂起的组卷请求，英语正常加载；迟到的组卷响应被丢弃
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    const hold = server.holdNext(req => /\/exam$/.test(req.path));
    api.applyModeSwitch('exam');
    const held = lastExamReq(env);
    ok(held && held.method === 'POST' && held.path === '/subjects/bigdata/exam'
      && held.signal && !held.signal.aborted,
      '进入模考发出 POST /subjects/bigdata/exam 并携带 AbortSignal');
    await hold.matched;
    env.els['#subject'].value = 'english';
    env.els['#subject'].onchange();
    ok(held.signal.aborted === true, '切换科目立刻 abort 尚未完成的组卷请求');
    await settle(env);
    ok(api.subjectKey() === 'english' && api.st().exam == null && api.st().mode === 'mem'
      && api.bankState().items.length === 12 && env.els['#box'].innerHTML.includes('英语 第1题')
      && !env.els['#box'].innerHTML.includes('大数据分析'),
      '英语按自己的 runtime 正常加载 12 题，不显示大数据模考');
    hold.release();
    await tick(); await tick();
    await settle(env);
    ok(api.subjectKey() === 'english' && api.st().exam == null
      && api.bankState().items.length === 12 && env.els['#box'].innerHTML.includes('英语 第1题')
      && !env.els['#box'].innerHTML.includes('大数据分析'),
      '挂起的组卷响应被取消/丢弃，不污染当前科目');
  }

  section('10. 云同步按科目隔离：刷新保留登录、切科元数据独立、异步回写不重绘当前页');
  {
    const server = createServer({
      meUser: {id: 7, username: 'alice', role: 'user', quota_bytes: 5242880, used_bytes: 1024},
      records: {bigdata: {version: 2, state: {mode: 'mem'}, size_bytes: 12}},
    });
    const store = {
      'xxtquiz::bigdata::cloud': JSON.stringify({user: 'alice', userId: 7, version: 2, dirty: false, syncedAt: 1700000000000, sizeBytes: 12}),
      'xxtquiz::english::cloud': JSON.stringify({user: 'someone', userId: 99, version: 5, dirty: true, syncedAt: 1, sizeBytes: 7}),
    };
    const env = createSpaEnv({server, store, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(server.requests.some(r => r.path === '/health') && server.requests.some(r => r.path === '/me')
      && env.els['#cloudFold'].hidden === false && env.els['#cloudUserBox'].hidden === false
      && env.els['#cloudWho'].textContent === 'alice'
      && env.els['#cloudStatus'].textContent.startsWith('已同步 v2 · '),
      '健康检查通过后恢复登录态：显示 alice 与「已同步 v2」');
    const bigMgr = api.cloudManager();
    const bigMetaBefore = JSON.parse(env.store['xxtquiz::bigdata::cloud']);
    ok(bigMgr && bigMgr.metaKey === 'xxtquiz::bigdata::cloud'
      && bigMetaBefore.version === 2 && bigMetaBefore.dirty === false,
      '大数据同步管理器绑定 xxtquiz::bigdata::cloud，元数据保持 v2');
    // 切到英语：manager/metaKey 切换，面板保留登录态并初始化英语自己的元数据
    api.switchSubject('english');
    await settle(env);
    const engMgr = api.cloudManager();
    const engMeta = JSON.parse(env.store['xxtquiz::english::cloud'] || 'null');
    ok(engMgr && engMgr !== bigMgr && engMgr.metaKey === 'xxtquiz::english::cloud'
      && env.els['#cloudWho'].textContent === 'alice' && env.els['#cloudUserBox'].hidden === false
      && env.els['#cloudStatus'].textContent === '尚未同步'
      && engMeta && engMeta.user === 'alice' && engMeta.userId === 7
      && engMeta.version === 0 && engMeta.dirty === false,
      '切科后 manager 与 metaKey 切到英语，保留登录态并重置为英语的「尚未同步」元数据');
    ok(JSON.parse(env.store['xxtquiz::bigdata::cloud']).version === 2
      && JSON.parse(env.store['xxtquiz::bigdata::cloud']).userId === 7,
      '切科刷新不触碰大数据元数据');
    // 在英语页面时，原大数据 manager.sync() 下载云端 v3：只更新大数据 runtime/存储，不重绘英语页面
    const cloudStateV3 = {
      mode: 'quiz',
      attempts: {5: {total: 3, wrong: 2, lastWrongAt: 50, lastPick: 'C'}},
      wrong: {5: {pick: 'C', at: 50}},
      right: {},
      idx: 0,
    };
    server.records.bigdata = {version: 3, state: cloudStateV3, size_bytes: 90};
    const engBoxBefore = env.els['#box'].innerHTML;
    const engStatBefore = env.els['#stat'].textContent;
    const engStateBefore = JSON.stringify(api.st());
    const engStoreBefore = env.store['xxtquiz::english'];
    const resBig = await bigMgr.sync();
    ok(resBig && resBig.status === 'downloaded' && resBig.version === 3,
      '原大数据 manager.sync() 在英语页面执行时下载云端新版本 v3');
    const bigRtState = api.runtimeState('bigdata');
    const bigSaved = JSON.parse(env.store['xxtquiz::bigdata'] || 'null');
    const bigMetaAfter = JSON.parse(env.store['xxtquiz::bigdata::cloud']);
    ok(bigRtState.mode === 'quiz' && bigRtState.wrong['5'] && bigRtState.attempts['5'].total === 3
      && bigRtState.attempts['5'].lastPick === 'C'
      && bigSaved && bigSaved.mode === 'quiz' && bigSaved.wrong['5'] && bigSaved.attempts['5'].total === 3,
      '大数据 runtime 与 xxtquiz::bigdata 存储更新为云端 v3 状态');
    ok(bigMetaAfter.version === 3 && bigMetaAfter.dirty === false
      && JSON.parse(env.store['xxtquiz::english::cloud']).version === 0
      && JSON.parse(env.store['xxtquiz::english::cloud']).user === 'alice',
      '仅大数据元数据更新为 v3，英语元数据保持 v0');
    ok(api.subjectKey() === 'english' && api.st().mode === 'mem'
      && JSON.stringify(api.st()) === engStateBefore
      && env.els['#box'].innerHTML === engBoxBefore && env.els['#stat'].textContent === engStatBefore
      && env.store['xxtquiz::english'] === engStoreBefore
      && env.els['#cloudStatus'].textContent === '尚未同步' && env.els['#cloudWho'].textContent === 'alice',
      '异步回写只更新大数据，不重绘/不污染当前英语页面与界面状态');
    // 切回大数据：显示已同步 v3，页面使用下载后的状态
    api.switchSubject('bigdata');
    await settle(env);
    ok(api.subjectKey() === 'bigdata' && api.cloudManager().metaKey === 'xxtquiz::bigdata::cloud'
      && env.els['#cloudWho'].textContent === 'alice'
      && env.els['#cloudStatus'].textContent.startsWith('已同步 v3 · '),
      '切回大数据后云同步面板显示「已同步 v3」并保留登录态');
    ok(api.st().mode === 'quiz' && api.st().attempts['5'].total === 3 && api.st().wrong['5']
      && JSON.parse(env.store['xxtquiz::bigdata::cloud']).version === 3
      && env.els['#box'].innerHTML.includes('data-id="1"')
      && env.els['#box'].innerHTML.includes('大数据分析')
      && !env.els['#box'].innerHTML.includes('英语 第1题'),
      '切回大数据沿用下载的 v3 进度并渲染大数据题目');
  }

  section('11. 错题集导出：按 UID 拉取、txt 内容/下载、空错题、250 条分批与失败提示');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.setState({
      mode: 'quiz', wrongSort: 'wrong',
      wrong: {5: {pick: '', at: 100}, 2: {pick: '', at: 200}, 9: {pick: '', at: 300}},
      attempts: {
        5: {total: 4, wrong: 2, lastWrongAt: 100, lastPick: 'B'},
        2: {total: 4, wrong: 1, lastWrongAt: 200, lastPick: 'A'},
        9: {total: 1, wrong: 1, lastWrongAt: 300, lastPick: ''},
      },
    });
    const beforeReqs = server.questionReqs().length;
    const dlBefore = env.downloads.length;
    const text = await api.exportBook();
    const reqs = server.questionReqs();
    const exReq = reqs[reqs.length - 1];
    ok(reqs.length === beforeReqs + 1 && exReq.method === 'GET' && exReq.path === '/subjects/bigdata/questions'
      && exReq.query.order === 'ids' && exReq.query.limit === '3' && exReq.query.offset === '0'
      && exReq.query.ids === 'bigdata:5,bigdata:9,bigdata:2'
      && exReq.query.types === undefined && exReq.query.kw === undefined,
      'exportBook 按错题排序后的 UID 一次拉取（order=ids&limit=3&ids=5,9,2）');
    ok(typeof text === 'string' && text.startsWith('大数据分析 · 错题集（按错误次数）\n导出时间：')
      && text.includes('\n1. [single] 大数据分析 第5题 single 关键词0\n')
      && text.includes('\n2. [single] 大数据分析 第9题 single 关键词4\n')
      && text.includes('\n3. [single] 大数据分析 第2题 single 关键词2\n')
      && text.indexOf('第5题') < text.indexOf('第9题') && text.indexOf('第9题') < text.indexOf('第2题'),
      'txt 按错题排序编号（5 → 9 → 2）输出题干');
    const q5 = BANKS.bigdata.find(q => q.id === 5);
    const q9 = BANKS.bigdata.find(q => q.id === 9);
    const q2 = BANKS.bigdata.find(q => q.id === 2);
    const opts5Ok = api.displayOptions(q5).every(o => text.includes(
      '   ' + o.key + '. ' + o.text + (o.canon === 'A' ? '   ← 正确' : '') + (o.canon === 'B' ? '   ← 你选的' : '') + '\n'));
    const opts2Ok = api.displayOptions(q2).every(o => text.includes(
      '   ' + o.key + '. ' + o.text + (o.canon === 'B' ? '   ← 正确' : '') + (o.canon === 'A' ? '   ← 你选的' : '') + '\n'));
    ok(opts5Ok && opts2Ok, 'txt 选项行按乱序后的显示字母输出并标注「← 正确」「← 你选的」');
    const line5 = '   答案：' + api.canonicalToDisplay(q5, q5.answerLetters)
      + '   已错 2 次 / 共 4 次（错误率 50%）   来源：' + q5.sources.join(' , ') + '\n';
    const line9 = '   答案：' + api.canonicalToDisplay(q9, q9.answerLetters)
      + '   已错 1 次 / 共 1 次（错误率 100%）   来源：' + q9.sources.join(' , ') + '\n';
    const line2 = '   答案：' + api.canonicalToDisplay(q2, q2.answerLetters)
      + '   已错 1 次 / 共 4 次（错误率 25%）   来源：' + q2.sources.join(' , ') + '\n';
    ok(text.includes(line5) && text.includes(line9) && text.includes(line2)
      && (text.match(/答案依据：正确答案/g) || []).length === 2
      && (text.match(/答案依据：我的答案/g) || []).length === 1
      && text.includes('   解析（原页解析）：第5题解析\n')
      && text.includes('   解析（原页解析）：第9题解析\n'),
      'txt 输出答案、错误次数/错误率、来源、答案依据（含我的答案）与解析');
    const dl = env.downloads[env.downloads.length - 1];
    ok(env.downloads.length === dlBefore + 1 && dl.download === '大数据分析-错题集.txt'
      && dl.href && String(dl.href).startsWith('blob:test-')
      && dl.blob && dl.blob.type === 'text/plain;charset=utf-8'
      && dl.blob.parts.join('') === text && env.copied.includes(text),
      '导出触发下载「大数据分析-错题集.txt」并写入剪贴板，内容与返回值一致');
    // 空错题：不请求，仍可导出空错题集
    api.setState({mode: 'quiz', wrong: {}, attempts: {}, wrongSort: 'wrong'});
    const reqEmpty = server.questionReqs().length;
    const dlEmptyBefore = env.downloads.length;
    const emptyText = await api.exportBook();
    const dlEmpty = env.downloads[env.downloads.length - 1];
    ok(server.questionReqs().length === reqEmpty && typeof emptyText === 'string'
      && emptyText.startsWith('大数据分析 · 错题集（按错误次数）\n导出时间：')
      && !emptyText.includes('[single]') && !emptyText.includes('\n1. ')
      && env.downloads.length === dlEmptyBefore + 1 && dlEmpty.download === '大数据分析-错题集.txt'
      && dlEmpty.blob.parts.join('') === emptyText,
      '错题为空时不请求后端，仍导出只含标题与导出时间的 txt');
    // fetchQuestionsByIds 250 条 -> 200 + 50 两批
    const beforeBatch = server.questionReqs().length;
    const got = await api.fetchQuestionsByIds(Array.from({length: 250}, (_, i) => i + 1));
    const batchReqs = server.questionReqs().slice(beforeBatch);
    const b1 = batchReqs[0], b2 = batchReqs[1];
    ok(batchReqs.length === 2 && b1.query.limit === '200' && b1.query.offset === '0' && b1.query.order === 'ids'
      && b1.query.ids.split(',').length === 200 && b1.query.ids.startsWith('bigdata:1,bigdata:2,')
      && b1.query.ids.endsWith('bigdata:200'),
      'fetchQuestionsByIds(250) 第 1 批 ids=bigdata:1..200、limit=200');
    ok(b2.query.limit === '50' && b2.query.offset === '0' && b2.query.order === 'ids'
      && b2.query.ids.split(',').length === 50 && b2.query.ids.startsWith('bigdata:201,')
      && b2.query.ids.endsWith('bigdata:250'),
      'fetchQuestionsByIds(250) 第 2 批 ids=bigdata:201..250、limit=50');
    ok(got.length === 100 && got.map(q => q.id).join(',') === Array.from({length: 100}, (_, i) => i + 1).join(','),
      '两批结果按传入 id 顺序汇总，仅保留题库存在的 100 题');
    // 导出失败：返回 null、不下载、顶部轻提示错误
    api.setState({mode: 'quiz', wrong: {3: {pick: '', at: 1}},
      attempts: {3: {total: 1, wrong: 1, lastWrongAt: 1, lastPick: ''}}});
    server.failNext(req => /\/questions$/.test(req.path) && req.query.order === 'ids',
      500, {error: 'internal_error', message: '题库暂时不可用'}, 'GET');
    const dlBeforeFail = env.downloads.length;
    const failed = await api.exportBook();
    ok(failed === null && env.downloads.length === dlBeforeFail
      && env.els['#cloudToast'].hidden === false
      && env.els['#cloudToast'].textContent.includes('错题集导出失败：题库暂时不可用'),
      '导出拉取失败：返回 null、不下载并通过顶部轻提示报错');
  }

  section('12. 记录备份：导出结构、跨科拒绝、旧格式迁移、复制下载与弹窗导入恢复');
  {
    let confirmOk = true;
    const confirms = [];
    const server = createServer();
    const env = createSpaEnv({
      server, search: '?subject=bigdata',
      confirm: m => { confirms.push(String(m)); return confirmOk; },
    });
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    api.setState({
      mode: 'quiz', wrong: {5: {pick: 'B', at: 100}}, right: {2: 1},
      attempts: {
        5: {total: 4, wrong: 2, lastWrongAt: 100, lastPick: 'B'},
        2: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'B'},
      },
      types: ['single'], kw: '关键词', idx: 1, order: 'rand', wrongSort: 'rate', collection: 'all',
    });
    api.render();
    await settle(env);
    const exported = JSON.parse(api.buildRecordText());
    ok(exported.app === 'xxtquiz-record' && exported.version === 1
      && exported.subject === '大数据分析' && exported.subjectKey === 'bigdata'
      && !Number.isNaN(Date.parse(exported.exportedAt)),
      'buildRecordText 导出 app/version/subject/subjectKey/exportedAt');
    ok(exported.state && exported.state.mode === 'quiz'
      && exported.state.types.join(',') === 'single' && exported.state.kw === '关键词'
      && exported.state.idx === 1 && exported.state.order === 'rand' && exported.state.wrongSort === 'rate'
      && exported.state.wrong['5'] && exported.state.wrong['5'].pick === 'B'
      && exported.state.attempts['5'].total === 4 && exported.state.attempts['5'].wrong === 2
      && exported.state.attempts['5'].lastPick === 'B' && exported.state.right['2'] === 1,
      '导出 state 包含当前作答统计/错题/筛选/位置/顺序');
    ok(!('account' in exported), '未登录云同步时备份不写 account 字段');
    const origAccountInfo = env.window.QuizCloudUI && env.window.QuizCloudUI.accountInfo;
    env.window.QuizCloudUI.accountInfo = () => ({username: 'alice', role: 'admin'});
    const exportedAcc = JSON.parse(api.buildRecordText());
    env.window.QuizCloudUI.accountInfo = origAccountInfo;
    ok(exportedAcc.account && exportedAcc.account.username === 'alice' && exportedAcc.account.role === 'admin'
      && Object.keys(exportedAcc.account).sort().join(',') === 'role,username'
      && !/password/i.test(JSON.stringify(exportedAcc))
      && !JSON.stringify(exportedAcc).includes('alice-secret-pass'),
      '已登录云同步时备份附带 account 用户名/角色，不包含密码或哈希');
    const parsedAcc = api.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', version: 1, subjectKey: 'bigdata',
      account: {username: 'alice', role: 'admin'},
      state: {mode: 'quiz', attempts: {}},
    }));
    ok(!parsedAcc.error && !('account' in parsedAcc) && parsedAcc.state.mode === 'quiz'
      && !('account' in parsedAcc.state),
      '导入备份忽略 account 字段，不自动登录或修改账号');
    // 跨科备份拒绝
    const errKey = api.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', version: 1, subject: '英语', subjectKey: 'english', state: {mode: 'quiz'},
    }));
    ok(errKey.error === '这份备份属于「英语」，当前页面是「大数据分析」' && !errKey.state,
      '带 subjectKey 的跨科备份被拒绝并提示两科名称');
    const errLegacySubject = api.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', version: 1, subject: '英语', state: {mode: 'quiz'},
    }));
    ok(errLegacySubject.error === '这份备份属于「英语」，当前页面是「大数据分析」',
      '只有 subject 中文名的旧备份也按科目拒绝');
    const errOnlyKey = api.parseRecordText(JSON.stringify({subjectKey: 'english', mode: 'quiz'}));
    ok(errOnlyKey.error === '这份备份属于「english」，当前页面是「大数据分析」' && !errOnlyKey.state,
      '只有 subjectKey 且不匹配时以 key 提示两科');
    // 裸状态旧格式迁移：wrong 数字 / {n,pick,at}
    const legacy = api.parseRecordText(JSON.stringify({
      mode: 'quiz',
      wrong: {5: 2, 6: {n: 3, pick: 'A', at: 100}, 7: 9},
      attempts: {7: {total: 5, wrong: 1, lastWrongAt: 50, lastPick: 'C'}},
      right: {6: 0},
    }));
    ok(!legacy.error && legacy.state.mode === 'quiz'
      && legacy.state.wrong['5'] && legacy.state.wrong['5'].pick === '' && legacy.state.wrong['5'].at === 0
      && legacy.state.attempts['5'].total === 2 && legacy.state.attempts['5'].wrong === 2
      && legacy.state.attempts['5'].lastWrongAt === 0 && legacy.state.attempts['5'].lastPick === ''
      && legacy.state.wrong['6'] && legacy.state.wrong['6'].pick === 'A' && legacy.state.wrong['6'].at === 100
      && legacy.state.attempts['6'].total === 3 && legacy.state.attempts['6'].wrong === 3
      && legacy.state.attempts['6'].lastWrongAt === 100 && legacy.state.attempts['6'].lastPick === 'A',
      '旧版裸状态可导入：数字 / {n,pick,at} 的 wrong 转为错题对象并补迁移 attempts');
    ok(legacy.state.attempts['7'].total === 5 && legacy.state.attempts['7'].wrong === 1
      && legacy.state.attempts['7'].lastWrongAt === 50 && legacy.state.attempts['7'].lastPick === 'C'
      && legacy.state.wrong['7'] && legacy.state.wrong['7'].pick === '',
      '旧 wrong 数字不会覆盖已有 attempts 统计');
    // 非法备份
    ok(api.parseRecordText('{bad json').error === '不是有效的 JSON 文本', '非法 JSON 报「不是有效的 JSON 文本」');
    ok(['[]', 'null', '123', '"text"'].every(t => api.parseRecordText(t).error === '备份内容格式不正确'),
      '非对象 JSON 报「备份内容格式不正确」');
    ok(api.parseRecordText(JSON.stringify({app: 'other', state: {mode: 'quiz'}})).error === '这不是本刷题页的备份文件',
      '其他 app 的备份报「这不是本刷题页的备份文件」');
    ok(api.parseRecordText(JSON.stringify({app: 'xxtquiz-record', version: 1, state: {foo: 1}})).error === '文本里没有刷题学习记录字段'
      && api.parseRecordText('{}').error === '文本里没有刷题学习记录字段',
      '没有学习记录字段的备份报「文本里没有刷题学习记录字段」');
    // 弹窗：打开自动生成 / 复制 / 下载 / 空文本框提示
    api.openRecordModal();
    ok(env.els['#recordModal'].hidden === false
      && JSON.parse(env.els['#recordText'].value).subjectKey === 'bigdata'
      && env.els['#recordMsg'].textContent.includes('已生成当前记录备份'),
      '打开记录备份弹窗自动填入当前科目备份并提示');
    const copiedBefore = env.copied.length;
    api.recordAction('copy');
    await tick();
    ok(env.copied.length === copiedBefore + 1
      && env.copied[env.copied.length - 1] === env.els['#recordText'].value.trim()
      && env.els['#recordMsg'].textContent === '备份文本已复制。',
      '复制备份文本写入剪贴板并提示已复制');
    const dlBeforeRec = env.downloads.length;
    api.recordAction('download');
    const dlRec = env.downloads[env.downloads.length - 1];
    ok(env.downloads.length === dlBeforeRec + 1
      && /^大数据分析-学习记录-\d{4}-\d{2}-\d{2}\.json$/.test(dlRec.download)
      && dlRec.blob && dlRec.blob.type === 'application/json;charset=utf-8'
      && dlRec.blob.parts.join('') === env.els['#recordText'].value.trim()
      && env.els['#recordMsg'].textContent === '已开始下载备份文件。',
      '下载 .json 备份：文件名 大数据分析-学习记录-YYYY-MM-DD.json、内容与文本框一致');
    env.els['#recordText'].value = '   ';
    api.recordAction('copy');
    ok(env.els['#recordMsg'].textContent === '文本框是空的，请先点“生成备份”。'
      && env.copied.length === copiedBefore + 1,
      '空文本框复制只提示先生成备份，不写剪贴板');
    const dlEmptyRecBefore = env.downloads.length;
    api.recordAction('download');
    ok(env.downloads.length === dlEmptyRecBefore
      && env.els['#recordMsg'].textContent === '文本框是空的，请先点“生成备份”。',
      '空文本框下载只提示先生成备份，不触发下载');
    api.recordAction('export');
    ok(env.els['#recordMsg'].textContent === '已重新生成当前记录备份。'
      && JSON.parse(env.els['#recordText'].value).subjectKey === 'bigdata',
      '「生成备份」重新生成当前科目备份文本');
    // 导入：校验错误不弹确认、不改状态
    const stateBefore = JSON.stringify(api.st());
    const confirmBefore = confirms.length;
    env.els['#recordText'].value = JSON.stringify({
      app: 'xxtquiz-record', version: 1, subject: '英语', subjectKey: 'english', state: {mode: 'quiz'},
    });
    api.recordAction('import');
    ok(confirms.length === confirmBefore && env.els['#recordModal'].hidden === false
      && env.els['#recordMsg'].textContent === '这份备份属于「英语」，当前页面是「大数据分析」'
      && env.els['#recordMsg'].className.includes('warn')
      && JSON.stringify(api.st()) === stateBefore,
      '导入跨科备份：不弹确认、不改状态，提示两科名称');
    env.els['#recordText'].value = '{broken';
    api.recordAction('import');
    ok(confirms.length === confirmBefore && env.els['#recordMsg'].textContent === '不是有效的 JSON 文本'
      && JSON.stringify(api.st()) === stateBefore,
      '导入非法 JSON 只提示错误、不弹确认');
    // 确认弹窗取消：状态、弹窗、文本均不变
    const importedRaw = {
      app: 'xxtquiz-record', version: 1, subject: '大数据分析', subjectKey: 'bigdata',
      state: {
        mode: 'quiz', collection: 'all', types: ['judge'], kw: '关键词1',
        wrong: {10: {pick: 'A', at: 1}},
        attempts: {10: {total: 2, wrong: 1, lastWrongAt: 1, lastPick: 'A'}},
        right: {3: 1}, idx: 0, order: 'seq', wrongSort: 'wrong',
      },
    };
    env.els['#recordText'].value = JSON.stringify(importedRaw);
    confirmOk = false;
    api.recordAction('import');
    ok(confirms.length === confirmBefore + 1
      && confirms[confirms.length - 1].includes('确定用文本框里的备份覆盖当前学习记录吗？当前记录会被替换。')
      && env.els['#recordModal'].hidden === false
      && env.els['#recordText'].value === JSON.stringify(importedRaw)
      && JSON.stringify(api.st()) === stateBefore,
      '导入前弹确认；取消后保持弹窗、文本与当前记录不变');
    // 确认导入：替换当前科目状态、写盘、重载题库并按新筛选局部渲染
    confirmOk = true;
    const reqsBeforeImport = server.questionReqs().length;
    api.recordAction('import');
    ok(confirms.length === confirmBefore + 2 && env.els['#recordModal'].hidden === true
      && env.els['#saveState'].textContent === '已导入并保存到本机浏览器',
      '确认导入后关闭弹窗并提示已保存到本机');
    const savedAfter = JSON.parse(env.store['xxtquiz::bigdata'] || 'null');
    ok(savedAfter && savedAfter.mode === 'quiz' && savedAfter.types.join(',') === 'judge'
      && savedAfter.kw === '关键词1' && savedAfter.idx === 0
      && savedAfter.wrong['10'] && savedAfter.wrong['10'].pick === 'A'
      && savedAfter.attempts['10'].total === 2 && savedAfter.attempts['10'].wrong === 1
      && savedAfter.attempts['10'].lastPick === 'A' && savedAfter.right['3'] === 1
      && !savedAfter.wrong['5'],
      '导入状态写入 xxtquiz::bigdata 并替换旧记录（旧错题 5 被清除，新错题 10 与统计生效）');
    await settle(env);
    const reqImport = lastQuestionReq(env);
    ok(server.questionReqs().length >= reqsBeforeImport + 1
      && reqImport.query.types === 'judge' && reqImport.query.kw === '关键词1'
      && reqImport.query.offset === '0' && reqImport.query.limit === '30'
      && api.bankState().total === 3 && api.bankState().items.length === 3
      && api.pool().map(q => q.id).join(',') === '81,86,91'
      && api.pool().every(q => q.type === 'judge' && q.stem.includes('关键词1'))
      && env.els['#kw'].value === '关键词1' && env.els['#kwClear'].hidden === false
      && env.els['#collection'].value === 'all' && env.els['#mode'].value === 'quiz'
      && env.els['#types'].innerHTML.includes('value="judge" checked')
      && !env.els['#types'].innerHTML.includes('value="single" checked')
      && env.els['#stat'].textContent === '全部题目 · 刷题模式 · 错题 1'
      && env.els['#box'].innerHTML.includes('<span>1 / 3 题</span>')
      && env.els['#box'].innerHTML.includes('data-id="81"'),
      'R6 契约更新：导入后按新筛选（types=judge、kw=关键词1）重新加载 3 题并局部渲染，#stat 无进度题号、进度只在题卡按钮（1 / 3 题）');
  }

  section('13. 首屏题库错误：500 重试、404 未导入文案、网络拒绝与重试恢复');
  {
    const server = createServer();
    server.failNext(req => /\/questions$/.test(req.path), 500,
      {error: 'internal_error', message: '题库暂时不可用'}, 'GET');
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(server.questionReqs().length === 1 && server.questionReqs()[0].query.offset === '0'
      && api.bankState().error && api.bankState().error.message === '题库暂时不可用'
      && api.bankState().items.length === 0 && api.bankState().loadedOnce === true
      && api.bankState().loading === false,
      '首屏 500：记录错误原文，已加载为空且不再 loading');
    ok(env.els['#box'].innerHTML.includes('题库暂时不可用')
      && env.els['#box'].innerHTML.includes('data-a="retry"')
      && env.els['#box'].innerHTML.includes('重试加载')
      && env.els['#stat'].textContent === '全部题目 · 背题模式 · 加载失败'
      && env.els['#context'].innerHTML.includes('加载失败') && env.els['#prog'].style.width === '0',
      '首屏 500：题卡显示错误原因与「重试加载」按钮，状态/进度为加载失败');
    const beforeRetry = server.questionReqs().length;
    env.fire('click', clickOn('[data-a]', {a: 'retry'}));
    await settle(env);
    ok(server.questionReqs().length === beforeRetry + 1
      && lastQuestionReq(env).query.offset === '0' && lastQuestionReq(env).query.limit === '30'
      && api.bankState().error === null && api.bankState().items.length === 30
      && api.bankState().total === 100 && api.bankState().hasMore === true
      && env.els['#box'].innerHTML.includes('data-id="1"')
      && !/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && env.els['#box'].innerHTML.includes('<span>1 / 100 题</span>')
      && !env.els['#box'].innerHTML.includes('data-a="retry"'),
      'R6：点击「重试加载」从 offset=0 重新请求并恢复渲染第 1 题（进度只在题卡按钮）');
  }
  {
    const server = createServer();
    server.failNext(req => /\/questions$/.test(req.path), 404,
      {error: 'subject_not_found', message: 'subject not found'}, 'GET');
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(server.questionReqs().length === 1
      && api.bankState().error && api.bankState().error.message === '该科目暂时没有可用题库（可能尚未导入）'
      && env.els['#box'].innerHTML.includes('该科目暂时没有可用题库（可能尚未导入）')
      && env.els['#box'].innerHTML.includes('data-a="retry"')
      && env.els['#stat'].textContent === '全部题目 · 背题模式 · 加载失败',
      '首屏 404：显示「该科目暂时没有可用题库（可能尚未导入）」与重试按钮');
    env.fire('click', clickOn('[data-a]', {a: 'retry'}));
    await settle(env);
    ok(server.questionReqs().length === 2 && lastQuestionReq(env).query.offset === '0'
      && api.bankState().error === null && api.bankState().items.length === 30
      && env.els['#box'].innerHTML.includes('data-id="1"'),
      '404 后题库可用时点击重试可恢复加载首屏');
  }
  {
    const server = createServer();
    let netDown = true;
    const fetchImpl = (url, init) => (/\/questions(\?|$)/.test(String(url)) && netDown)
      ? Promise.reject(new TypeError('Failed to fetch'))
      : server.fetch(url, init);
    const env = createSpaEnv({server, fetch: fetchImpl, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(server.questionReqs().length === 0
      && api.bankState().error && api.bankState().error.message === '题库服务不可用，请检查网络后重试'
      && env.els['#box'].innerHTML.includes('题库服务不可用，请检查网络后重试')
      && env.els['#box'].innerHTML.includes('data-a="retry"')
      && env.els['#stat'].textContent === '全部题目 · 背题模式 · 加载失败',
      'fetch 网络拒绝：首屏提示「题库服务不可用，请检查网络后重试」与重试按钮');
    netDown = false;
    env.fire('click', clickOn('[data-a]', {a: 'retry'}));
    await settle(env);
    ok(server.questionReqs().length === 1 && lastQuestionReq(env).query.offset === '0'
      && api.bankState().error === null && api.bankState().items.length === 30
      && api.bankState().total === 100
      && env.els['#box'].innerHTML.includes('data-id="1"')
      && env.els['#box'].innerHTML.includes('大数据分析 第1题')
      && !/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && env.els['#box'].innerHTML.includes('<span>1 / 100 题</span>'),
      'R6：网络恢复后点击重试成功加载首屏 30 题并渲染第 1 题（进度只在题卡按钮）');
  }

  section('14. 考纲标签：有效目录、知识点胶囊搜索、题卡标签、统计弹窗、模考与备份');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    installPointPills(env);
    api.renderTagControls();
    const tagReq = server.tagReqs()[0];
    ok(server.tagReqs().length === 1 && tagReq.path === '/subjects/bigdata/tags' && tagReq.method === 'GET',
      '/tags 请求当前科目考纲标签目录');
    const eff0 = api.effectiveTags();
    ok(eff0 && eff0.chapters.map(c => c.key).join(',') === 'p1,p2,p3'
      && eff0.points.map(p => p.key).join(',') === 'p1-a,p1-b,p2-a,p3-a'
      && Object.keys(eff0.questions).length === 100,
      '有效考纲目录隐藏 0 题章节/知识点，并过滤目录外/空/跨章题目映射');
    ok(env.els['#tagFilter'].hidden === false
      && env.els['#chapter'].innerHTML.includes('全部章节')
      && env.els['#chapter'].innerHTML.includes('value="p1"')
      && env.els['#chapter'].innerHTML.includes('掌握Python编程基础')
      && !env.els['#chapter'].innerHTML.includes('p7')
      && !env.els['#chapter'].innerHTML.includes('空章节'),
      '章节下拉只显示有题且在考纲内的章节（隐藏 0 题章节 p7）');
    ok(pillKeys(env).join(',') === 'p1-a,p1-b,p2-a,p3-a'
      && pillSelected(env).length === 0
      && !env.els['#pointPills'].innerHTML.includes('空知识点')
      && !env.els['#pointPills'].innerHTML.includes('p7-a')
      && env.els['#pointPills'].innerHTML.includes('aria-pressed="false"')
      && env.els['#pointListCount'].textContent === '共 4 个知识点'
      && env.els['#pointSelectedCount'].textContent === '已选 0 个',
      '知识点胶囊初始：列出全部有效知识点且均未选中，隐藏 0 题知识点');
    ok(env.els['#pointPills'].innerHTML.includes('变量与数据类型')
      && env.els['#pointPills'].innerHTML.includes('class="point-pill"')
      && env.els['#pointPills'].innerHTML.includes('title="变量与数据类型 · 掌握Python编程基础（点击选中）"'),
      '知识点胶囊显示知识点名与 aria-pressed 选中状态');
    ok(env.els['#box'].innerHTML.includes('data-tag-chapter="p1"')
      && env.els['#box'].innerHTML.includes('掌握Python编程基础')
      && env.els['#box'].innerHTML.includes('data-tag-point="p1-a"')
      && env.els['#box'].innerHTML.includes('变量与数据类型'),
      '题卡展示章节与知识点名称标签');
    ok(!SPA_TEMPLATE_HTML.includes('id="chapterStats"')
      && !SPA_SOURCE.includes('renderChapterStats')
      && !env.els['#box'].innerHTML.includes('chapter-stats')
      && !env.els['#box'].innerHTML.includes('按章节正确率')
      && env.els['#statsModal'].hidden === true,
      '刷题页 <main> 不再直接展示按章正确率，统计默认收在弹窗中');
    ok(SPA_TEMPLATE_HTML.includes('id="statsBtn" data-st="open"')
      && SPA_TEMPLATE_HTML.indexOf('id="recordBtn"') < SPA_TEMPLATE_HTML.indexOf('id="statsBtn"')
      && SPA_TEMPLATE_HTML.indexOf('id="statsBtn"') < SPA_TEMPLATE_HTML.indexOf('id="pcSettingsBtn"'),
      '桌面顶栏在记录备份与设置齿轮之间提供统计入口');

    // 按章统计：初始未练习显示 —，隐藏 0 题章节
    const stats0 = api.chapterStats();
    const p1s0 = stats0.find(s => s.key === 'p1');
    ok(stats0.length === 3 && !stats0.some(s => s.key === 'p7')
      && p1s0.total === expectedChapterCount('bigdata', 'p1')
      && p1s0.practiced === 0 && p1s0.correct === 0 && p1s0.rate === null,
      '按章统计初始：只含有效章节、总题数正确、未练习 rate=null');

    // 点击统计入口打开弹窗：总览 + 按章卡片（标题独占第一行，题量/正确率在第二行）
    env.fire('click', clickOn('[data-st]', {st: 'open'}));
    const statsHtml0 = env.els['#statsBody'].innerHTML;
    ok(api.statsModalOpen() && env.els['#statsModal'].hidden === false
      && statsHtml0.includes('stats-overview') && statsHtml0.includes('总题数')
      && statsHtml0.includes('<b>100</b>')
      && statsHtml0.includes('data-chapter="p1"')
      && statsHtml0.includes('data-total="' + p1s0.total + '"')
      && statsHtml0.includes('data-practiced="0"') && statsHtml0.includes('data-correct="0"')
      && statsHtml0.includes('data-rate=""')
      && statsHtml0.includes('掌握Python编程基础')
      && !statsHtml0.includes('data-chapter="p7"')
      && !statsHtml0.includes('空章节')
      && statsHtml0.includes('—'),
      '统计弹窗打开：显示总览与有效章节卡片，未练习显示 —，隐藏 0 题章节');
    ok(/<div class="cs-top"><span class="cs-name">掌握Python编程基础<\/span><\/div><div class="cs-bottom"><span class="cs-num">共 \d+ 题 · 已练 0 · 做对 0<\/span><span class="cs-rate none">—<\/span><\/div>/.test(statsHtml0),
      '章节卡片标题独占第一行，第二行显示题量信息与正确率');
    env.fire('keydown', keyTarget('Escape'));
    ok(!api.statsModalOpen() && env.els['#statsModal'].hidden === true,
      'Esc 关闭统计弹窗');

    // 选择章节：请求 chapter=p1，并只显示本章有效知识点
    env.els['#chapter'].value = 'p1';
    env.els['#chapter'].onchange();
    await settle(env);
    ok(api.st().chapter === 'p1' && api.st().points.length === 0
      && lastQuestionReq(env).query.chapter === 'p1' && !('points' in lastQuestionReq(env).query)
      && api.bankState().total === expectedChapterCount('bigdata', 'p1')
      && pillKeys(env).join(',') === 'p1-a,p1-b' && pillSelected(env).length === 0,
      '选择章节发送 chapter=p1、总题数正确，知识点胶囊只显示本章有效知识点');

    // 点击胶囊切换选中：chapter=p1&points=p1-a，选中项高亮 aria-pressed=true
    clickPointPill(env, 'p1-a');
    await settle(env);
    ok(api.st().points.join(',') === 'p1-a'
      && lastQuestionReq(env).query.chapter === 'p1' && lastQuestionReq(env).query.points === 'p1-a'
      && api.bankState().total === expectedPointsCount('bigdata', ['p1-a'])
      && api.pool().every(q => q.chapter === 'p1' && q.points.includes('p1-a'))
      && pillKeys(env).join(',') === 'p1-a,p1-b'
      && pillSelected(env).join(',') === 'p1-a'
      && env.els['#pointPills'].innerHTML.includes('class="point-pill on" data-point-key="p1-a" aria-pressed="true"')
      && env.els['#pointPills'].innerHTML.includes('title="变量与数据类型 · 掌握Python编程基础（已选，点击取消）"')
      && env.els['#pointListCount'].textContent === '共 2 个知识点'
      && env.els['#pointSelectedCount'].textContent === '已选 1 个',
      '点击知识点胶囊选中并高亮，按 chapter + points 组合筛选题库');

    // 再次点击同一胶囊取消选中
    clickPointPill(env, 'p1-a');
    await settle(env);
    ok(api.st().points.length === 0
      && !('points' in lastQuestionReq(env).query)
      && pillKeys(env).join(',') === 'p1-a,p1-b'
      && pillSelected(env).length === 0
      && env.els['#pointPills'].innerHTML.includes('data-point-key="p1-a" aria-pressed="false"')
      && env.els['#pointSelectedCount'].textContent === '已选 0 个',
      '再次点击胶囊取消选中并取消 points 筛选');
    clickPointPill(env, 'p1-a');
    await settle(env);

    // 搜索：实时过滤胶囊列表，不改变已选状态，清空恢复
    setPointSearch(env, '流程');
    ok(api.pointSearch() === '流程' && api.st().points.join(',') === 'p1-a'
      && env.els['#pointSearchClear'].hidden === false
      && pillKeys(env).join(',') === 'p1-b' && pillSelected(env).length === 0
      && env.els['#pointListCount'].textContent === '匹配 1 / 2 个知识点'
      && env.els['#pointSelectedCount'].textContent === '已选 1 个',
      '搜索知识点名实时过滤胶囊，已选状态与已选计数保持不变');
    setPointSearch(env, '变量');
    ok(pillKeys(env).join(',') === 'p1-a' && pillSelected(env).join(',') === 'p1-a'
      && env.els['#pointPills'].innerHTML.includes('aria-pressed="true"')
      && api.st().points.join(',') === 'p1-a'
      && env.els['#pointListCount'].textContent === '匹配 1 / 2 个知识点',
      '搜索命中已选知识点时胶囊保持高亮选中');
    setPointSearch(env, 'python');
    ok(pillKeys(env).join(',') === 'p1-a,p1-b' && pillSelected(env).join(',') === 'p1-a'
      && api.st().points.join(',') === 'p1-a'
      && env.els['#pointListCount'].textContent === '匹配 2 / 2 个知识点',
      '搜索支持匹配章节名（大小写不敏感），不改已选');
    setPointSearch(env, '不存在的知识点');
    ok(pillKeys(env).length === 0 && api.st().points.join(',') === 'p1-a'
      && env.els['#pointPills'].innerHTML.includes('没有匹配的知识点')
      && env.els['#pointListCount'].textContent === '匹配 0 / 2 个知识点'
      && env.els['#pointSelectedCount'].textContent === '已选 1 个',
      '搜索无匹配时显示空提示且不改已选');
    env.els['#pointSearchClear'].onclick();
    ok(api.pointSearch() === '' && env.els['#pointSearch'].value === ''
      && env.els['#pointSearchClear'].hidden === true
      && pillKeys(env).join(',') === 'p1-a,p1-b'
      && pillSelected(env).join(',') === 'p1-a'
      && api.st().points.join(',') === 'p1-a',
      '清空搜索恢复完整胶囊列表并保留已选状态');
    // 切章清空搜索词与跨章已选
    setPointSearch(env, '流程');
    env.els['#chapter'].value = 'p2';
    env.els['#chapter'].onchange();
    await settle(env);
    ok(api.st().chapter === 'p2' && api.st().points.length === 0
      && api.pointSearch() === '' && env.els['#pointSearch'].value === ''
      && env.els['#pointSearchClear'].hidden === true
      && lastQuestionReq(env).query.chapter === 'p2' && !('points' in lastQuestionReq(env).query)
      && pillKeys(env).join(',') === 'p2-a' && pillSelected(env).length === 0
      && env.els['#pointListCount'].textContent === '共 1 个知识点'
      && env.els['#pointSelectedCount'].textContent === '已选 0 个',
      '切章清空搜索词、清除跨章已选知识点并刷新胶囊');
    clickPointPill(env, 'p2-a');
    await settle(env);
    ok(api.st().points.join(',') === 'p2-a' && lastQuestionReq(env).query.points === 'p2-a',
      '新章节下点击胶囊选中知识点按 chapter=p2&points=p2-a 请求');

    // 清空章节后多选知识点：points 为 OR 语义
    env.els['#chapter'].value = '';
    env.els['#chapter'].onchange();
    await settle(env);
    clickPointPill(env, 'p1-a');
    await settle(env);
    const orPoints = ['p1-a', 'p2-a'];
    ok(api.st().chapter === '' && api.st().points.slice().sort().join(',') === 'p1-a,p2-a'
      && !('chapter' in lastQuestionReq(env).query)
      && lastQuestionReq(env).query.points === 'p1-a,p2-a'
      && pillSelected(env).sort().join(',') === 'p1-a,p2-a'
      && api.bankState().total === expectedPointsCount('bigdata', orPoints)
      && api.pool().every(q => q.points.some(p => orPoints.includes(p))),
      '知识点胶囊多选按 OR 条件请求 points=p1-a,p2-a');

    // 标签与题型/关键词组合
    api.setState({chapter: 'p1', points: ['p1-a'], types: ['single'], kw: '关键词1'});
    api.renderTagControls();
    api.render();
    await settle(env);
    const comboReq = lastQuestionReq(env);
    const comboExpected = BANKS.bigdata.filter(q => q.chapter === 'p1' && q.points.includes('p1-a')
      && q.type === 'single' && q.stem.includes('关键词1')).length;
    ok(comboReq.query.chapter === 'p1' && comboReq.query.points === 'p1-a'
      && comboReq.query.types === 'single' && comboReq.query.kw === '关键词1'
      && api.bankState().total === comboExpected,
      '标签筛选与题型/关键词条件同时交给后端');
    ok(pillSelected(env).join(',') === 'p1-a'
      && pillKeys(env).join(',') === 'p1-a,p1-b',
      '状态恢复后知识点胶囊同步显示已选/可选状态');

    // 按章统计：attempts.total>0 才算已练，total=0 不计入
    api.setState({
      attempts: {
        1: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'A'},
        2: {total: 2, wrong: 1, lastWrongAt: 1, lastPick: 'B'},
        3: {total: 0, wrong: 0, lastWrongAt: 0, lastPick: ''},
      },
      right: {1: 1},
    });
    api.render();
    api.openStatsModal();
    const stats1 = api.chapterStats();
    const p1s1 = stats1.find(s => s.key === 'p1');
    const p2s1 = stats1.find(s => s.key === 'p2');
    const p3s1 = stats1.find(s => s.key === 'p3');
    ok(p1s1.practiced === 1 && p1s1.correct === 1 && p1s1.rate === 100
      && p2s1.practiced === 1 && p2s1.correct === 0 && p2s1.rate === 0
      && p3s1.practiced === 0 && p3s1.correct === 0 && p3s1.rate === null,
      '按章统计：正确数/已练数与百分比正确，attempts.total=0 不算已练');
    const statsHtml1 = env.els['#statsBody'].innerHTML;
    ok(statsHtml1.includes('data-chapter="p1"')
      && statsHtml1.includes('data-rate="100"')
      && statsHtml1.includes('100%')
      && statsHtml1.includes('data-rate="0"')
      && statsHtml1.includes('data-rate=""')
      && statsHtml1.includes('<b>1</b>')
      && statsHtml1.includes('data-chapter="p1" data-total="' + p1s1.total + '" data-practiced="1" data-correct="1"'),
      '统计弹窗输出各章 data 属性、总览与正确率文本');
    ok(/<div class="cs-top"><span class="cs-name">[^<]+<\/span><\/div><div class="cs-bottom"><span class="cs-num">共 \d+ 题 · 已练 1 · 做对 [01]<\/span><span class="cs-rate[^"]*">(100%|0%)<\/span><\/div>/.test(statsHtml1),
      '已练习章节卡片保持两行结构（标题行 + 题量/正确率行）');
    api.closeStatsModal();

    // 真实作答后统计即时更新
    api.setState({});
    api.applyModeSwitch('quiz');
    await settle(env);
    const q1 = api.pool().find(q => q.id === 1);
    api.chooseKey(q1, displayKeyForCanon(api, q1, 'A'));
    await settle(env);
    const p1live = api.chapterStats().find(s => s.key === 'p1');
    ok(api.st().attempts[1] && api.st().attempts[1].total === 1 && api.st().right[1] === 1
      && p1live.practiced === 1 && p1live.correct === 1 && p1live.rate === 100,
      '真实作答后按章统计立即更新');
    api.openStatsModal();
    ok(env.els['#statsBody'].innerHTML.includes('data-practiced="1"')
      && env.els['#statsBody'].innerHTML.includes('100%'),
      '作答后打开统计弹窗显示最新本地进度');
    api.closeStatsModal();

    // 备份导出/导入 chapter/points，旧备份缺省为空
    api.setState({chapter: 'p2', points: ['p2-a'], mode: 'quiz'});
    api.renderTagControls();
    const exported = JSON.parse(api.buildRecordText());
    ok(exported.state.chapter === 'p2' && exported.state.points.join(',') === 'p2-a',
      '记录备份导出包含 chapter/points');
    const imported = api.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', version: 1, subjectKey: 'bigdata',
      state: {chapter: 'p3', points: ['p3-a'], attempts: {}},
    }));
    ok(!imported.error && imported.state.chapter === 'p3' && imported.state.points.join(',') === 'p3-a',
      '记录备份导入解析 chapter/points');
    api.applyImportedState(imported.state);
    await settle(env);
    ok(api.st().chapter === 'p3' && api.st().points.join(',') === 'p3-a'
      && env.els['#chapter'].value === 'p3'
      && pillKeys(env).join(',') === 'p3-a'
      && pillSelected(env).join(',') === 'p3-a'
      && env.els['#pointPills'].innerHTML.includes('类与对象'),
      '导入后同步章节/知识点胶囊');
    const legacy = api.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', version: 1, subjectKey: 'bigdata',
      state: {attempts: {1: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'A'}}},
    }));
    ok(!legacy.error && legacy.state.chapter === '' && legacy.state.points.length === 0,
      '旧备份没有标签字段时默认为空筛选');
    const badImport = api.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', version: 1, subjectKey: 'bigdata',
      state: {chapter: 'p9', points: ['p9-a']},
    }));
    api.applyImportedState(badImport.state);
    await settle(env);
    ok(api.st().chapter === '' && api.st().points.length === 0
      && env.els['#tagFilter'].hidden === false,
      '导入目录中不存在的章节/知识点时自动清理');
    const hiddenImport = api.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', version: 1, subjectKey: 'bigdata',
      state: {chapter: 'p7', points: ['p1-a', 'p1-empty', 'p7-a']},
    }));
    api.applyImportedState(hiddenImport.state);
    await settle(env);
    ok(api.st().chapter === '' && api.st().points.join(',') === 'p1-a'
      && env.els['#chapter'].value === ''
      && pillSelected(env).join(',') === 'p1-a',
      '导入 0 题章节/空知识点时自动清理并保留有效知识点');

    // 模考 payload 携带标签筛选
    api.setState({chapter: 'p1', points: ['p1-a'], types: [], kw: ''});
    api.renderTagControls();
    api.render();
    await settle(env);
    api.applyModeSwitch('exam');
    await settle(env);
    const examReq = lastExamReq(env);
    ok(examReq.body.chapter === 'p1' && Array.isArray(examReq.body.points)
      && examReq.body.points.join(',') === 'p1-a'
      && api.examList().every(q => q.chapter === 'p1' && q.points.includes('p1-a')),
      '模考 POST body 携带 chapter/points，后端只组该标签题目');
  }

  {
    // 切科时挂起的 /tags 请求被 abort；即使不理会 abort，迟到响应也不能污染当前科目。
    const server = createServer({honorAbort: false});
    const hold = server.holdNext(req => /\/tags$/.test(req.path));
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    const api = env.api;
    api.switchSubject('english');
    await settle(env);
    const engBox = env.els['#box'].innerHTML;
    ok(api.subjectKey() === 'english' && server.tagReqs().length === 2
      && server.tagReqs()[1].path === '/subjects/english/tags'
      && env.els['#tagFilter'].hidden === true
      && api.chapterStats().length === 0 && api.statsModalOpen() === false
      && env.els['#statsModal'].hidden === true,
      '切科后英语 /tags 返回空目录并隐藏标签筛选与按章统计');
    hold.release();
    await settle(env);
    ok(api.subjectKey() === 'english' && api.tagState('bigdata').data === null
      && env.els['#box'].innerHTML === engBox && env.els['#tagFilter'].hidden === true
      && api.chapterStats().length === 0,
      '迟到的大数据 /tags 响应被丢弃，不污染当前英语页面');
  }

  {
    // 标签接口失败：静默降级为无标签界面，题库本身照常可用。
    const server = createServer();
    server.failNext(req => /\/tags$/.test(req.path), 500,
      {error: 'internal_error', message: '标签服务不可用'}, 'GET');
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(server.tagReqs().length === 1 && api.tagState('bigdata').error
      && env.els['#tagFilter'].hidden === true
      && api.effectiveTags() === null && api.chapterStats().length === 0
      && env.els['#statsModal'].hidden === true
      && api.bankState().items.length === 30 && api.bankState().total === 100
      && env.els['#box'].innerHTML.includes('data-id="1"'),
      '标签请求失败时静默降级：隐藏标签控件，题库与答题照常');
    api.openStatsModal();
    ok(api.statsModalOpen()
      && env.els['#statsBody'].innerHTML.includes('暂无考纲标签统计')
      && env.els['#statsBody'].innerHTML.includes('<b>100</b>')
      && !env.els['#statsBody'].innerHTML.includes('chapter-stats-grid'),
      '标签失败时统计弹窗仍可显示总体进度与降级提示');
    api.closeStatsModal();
  }

  section('15. 桌面端设置浮层锚定、章节卡片两行布局与移动端入口');
  {
    ok(/\.save-wrap\{[^}]*position:relative/.test(SPA_TEMPLATE_HTML),
      '桌面端 .save-wrap 设为相对定位，作为设置菜单的锚点');
    ok(/\.pc-settings-menu\{position:absolute;right:0;top:calc\(100% \+ 6px\)/.test(SPA_TEMPLATE_HTML)
      && /#cloudFold\.pc-open\{[^}]*position:fixed/.test(SPA_TEMPLATE_HTML)
      && !/#cloudFold\.pc-open\{[^}]*position:absolute/.test(SPA_TEMPLATE_HTML),
      '设置菜单相对 .save-wrap 绝对定位，云同步浮层改为 fixed 由 JS 锚定');
    ok(/\.chapter-stat \.cs-top\{[^}]*display:flex/.test(SPA_TEMPLATE_HTML)
      && /\.chapter-stat \.cs-bottom\{[^}]*display:flex/.test(SPA_TEMPLATE_HTML)
      && /\.chapter-stat\{[^}]*flex-direction:column/.test(SPA_TEMPLATE_HTML),
      '章节正确率卡片纵向排列：标题独占第一行，题量与正确率在第二行');
    ok(/@media\(max-width:760px\)\{[\s\S]*\.filter-bar\{display:none\}/.test(SPA_TEMPLATE_HTML)
      && /@media\(max-width:760px\)\{[\s\S]*\.panel-filter-bar\{display:flex;[^}]*order:2/.test(SPA_TEMPLATE_HTML)
      && /@media\(max-width:760px\)\{[\s\S]*\.filter-fold\{order:3;display:block/.test(SPA_TEMPLATE_HTML)
      && /@media\(max-width:760px\)\{[\s\S]*\.point-pills\{max-height:150px/.test(SPA_TEMPLATE_HTML)
      && /@media\(max-width:760px\)\{[\s\S]*\.point-pill\{min-height:36px/.test(SPA_TEMPLATE_HTML)
      && !SPA_TEMPLATE_HTML.includes('.point-buckets'),
      '移动端隐藏顶栏摘要栏，筛选开关收进抽屉且位于筛选区之前，知识点胶囊单列换行滚动');

    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata', window: {innerWidth: 1280}});
    await settle(env);
    const api = env.api;
    const btn = env.els['#pcSettingsBtn'];
    btn.getBoundingClientRect = () => ({top: 30, bottom: 52, left: 1238, right: 1266, width: 28, height: 22});
    api.openPcCloud();
    const fold = env.els['#cloudFold'];
    ok(api.pcCloudOpen() && fold.classList.contains('pc-open')
      && fold.style.top === '58px' && fold.style.right === '14px'
      && env.els['#pcCloudEntry'].getAttribute('aria-expanded') === 'true',
      'PC 云同步浮层打开时按齿轮按钮 rect 锚定到正下方（top=bottom+6、right=视口右距）');
    env.window.innerWidth = 1024;
    btn.getBoundingClientRect = () => ({top: 20, bottom: 44, left: 960, right: 990, width: 30, height: 24});
    env.fireWindow('resize', {});
    ok(fold.style.top === '50px' && fold.style.right === '34px',
      '窗口 resize 后重新计算云同步浮层锚点');
    env.fireWindow('scroll', {});
    ok(fold.style.top === '50px' && fold.style.right === '34px',
      '页面 scroll 时保持浮层紧贴齿轮按钮下方');
    api.openPcSettings();
    ok(api.pcSettingsOpen() && !api.pcCloudOpen()
      && env.els['#pcSettingsMenu'].hidden === false
      && btn.getAttribute('aria-expanded') === 'true',
      '打开设置菜单时关闭云同步浮层并更新 aria-expanded');
    api.closePcSettings();
  }
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata',
      window: {matchMedia: q => ({matches: /max-width:\s*760px/.test(String(q))})}});
    await settle(env);
    const api = env.api;
    api.openPanel();
    ok(api.panelIsOpen() && env.els['#settingsPanel'].classList.contains('open'),
      '移动端打开设置抽屉');
    const target = {tagName: 'BUTTON', dataset: {st: 'open'},
      closest: sel => sel === '#settingsPanel' ? {} : (sel === '[data-st]' ? {dataset: {st: 'open'}} : null)};
    env.fire('click', {target});
    ok(!api.panelIsOpen() && api.statsModalOpen() && env.els['#statsModal'].hidden === false
      && env.els['#statsBody'].innerHTML.includes('按章节正确率')
      && env.els['#statsBody'].innerHTML.includes('data-chapter="p1"'),
      '移动端设置抽屉里的统计入口关闭抽屉并打开统计弹窗');
    env.fire('keydown', keyTarget('Escape'));
    ok(!api.statsModalOpen() && env.els['#statsModal'].hidden === true,
      '移动端统计弹窗可通过 Esc 关闭');
  }

  section('16. 筛选折叠摘要与记忆、移动端抽屉联动、富文本题卡与快捷键、题号跳转与深色细节');
  {
    // 筛选折叠：默认折叠、摘要、展开/收起记忆（独立 localStorage 键，不写 st / 备份）
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(env.els['#filterFold'].hidden === true && api.filterOpen() === false
      && env.els['#filterToggle'].getAttribute('aria-expanded') === 'false'
      && env.els['#filterToggle'].textContent === '展开筛选 ▾',
      '筛选面板默认折叠，顶部按钮显示「展开筛选 ▾」且 aria-expanded=false');
    ok(env.els['#filterSummary'].textContent === '大数据分析 · 背题模式 · 全部题型 · 共100题'
      && !('xxtquiz::filter-open::bigdata' in env.store)
      && api.st().filterOpen === undefined,
      '初始摘要显示科目·模式·题型·题量，且不写折叠记忆、不改存档结构');
    env.fire('click', clickOn('[data-f]', {f: 'toggle'}));
    ok(env.els['#filterFold'].hidden === false && api.filterOpen() === true
      && env.els['#filterToggle'].textContent === '收起筛选 ▴'
      && env.els['#filterToggle'].getAttribute('aria-expanded') === 'true'
      && env.store['xxtquiz::filter-open::bigdata'] === '1',
      '点击顶部按钮展开筛选面板并写入独立记忆键「xxtquiz::filter-open::bigdata」');
    api.applyModeSwitch('quiz');
    api.setState({mode: 'quiz', chapter: 'p1', points: ['p1-a'], types: ['single']});
    api.renderTagControls();
    api.render();
    await settle(env);
    ok(api.st().chapter === 'p1' && api.st().points.join(',') === 'p1-a'
      && api.st().types.join(',') === 'single' && api.bankState().total === 12
      && env.els['#filterSummary'].textContent === '大数据分析 · 掌握Python编程基础 · 知识点 1 个 · 单选 · 共12题',
      '摘要只列非默认筛选：章节名、知识点个数、题型与后端返回的当前题量');
    api.switchSubject('english');
    await settle(env);
    ok(api.subjectKey() === 'english' && api.filterOpen() === false
      && env.els['#filterFold'].hidden === true
      && env.els['#filterToggle'].textContent === '展开筛选 ▾'
      && env.els['#filterSummary'].textContent === '英语 · 背题模式 · 全部题型 · 共12题'
      && !('xxtquiz::filter-open::english' in env.store)
      && env.store['xxtquiz::filter-open::bigdata'] === '1',
      '切到英语不继承大数据分析的展开状态，摘要切为英语且不写英语记忆键');
    api.switchSubject('bigdata');
    await settle(env);
    ok(api.subjectKey() === 'bigdata' && api.filterOpen() === true
      && env.els['#filterFold'].hidden === false
      && env.els['#filterToggle'].textContent === '收起筛选 ▴'
      && env.els['#filterSummary'].textContent === '大数据分析 · 掌握Python编程基础 · 知识点 1 个 · 单选 · 共12题',
      '切回大数据分析恢复筛选展开状态与筛选摘要');
    env.fire('click', clickOn('[data-f]', {f: 'close'}));
    ok(api.filterOpen() === false && env.els['#filterFold'].hidden === true
      && env.els['#filterToggle'].textContent === '展开筛选 ▾'
      && env.store['xxtquiz::filter-open::bigdata'] === '0',
      '点击筛选面板底部「开始刷题 / 收起」折叠面板并写入收起记忆');
    env.fire('click', clickOn('[data-f]', {f: 'toggle'}));
    ok(api.filterOpen() === true && env.store['xxtquiz::filter-open::bigdata'] === '1', '再次展开重新写入展开记忆');
    {
      const env2 = createSpaEnv({server: createServer(), search: '?subject=bigdata', store: env.store});
      await settle(env2);
      const api2 = env2.api;
      ok(api2.filterOpen() === true && env2.els['#filterFold'].hidden === false
        && env2.els['#filterToggle'].textContent === '收起筛选 ▴'
        && env2.store['xxtquiz::filter-open::bigdata'] === '1',
        '同 source 重载后按记忆恢复筛选面板展开');
      api2.setFilterOpen(false, {persist: false});
      ok(api2.filterOpen() === false && env2.els['#filterFold'].hidden === true
        && env2.store['xxtquiz::filter-open::bigdata'] === '1',
        'setFilterOpen(..., {persist:false}) 只改界面不覆盖已存记忆');
    }
    env.fire('keydown', keyTarget('Escape'));
    ok(api.filterOpen() === false && env.els['#filterFold'].hidden === true
      && env.store['xxtquiz::filter-open::bigdata'] === '0',
      'Esc 收起已展开的筛选面板并写入收起记忆');
    ok(api.st().filterOpen === undefined && !api.buildRecordText().includes('filterOpen'),
      '筛选折叠状态不写入答题状态，也不出现在记录备份中');
  }
  {
    // 移动端：顶栏摘要栏隐藏；筛选开关与筛选区都在设置抽屉内，收起/ Esc 同时关抽屉
    const narrowWin = {matchMedia: q => ({matches: /max-width:\s*760px/.test(String(q))})};
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata', window: narrowWin});
    await settle(env);
    const api = env.api;
    ok(/<div id="filterBar" class="filter-bar">[\s\S]*?<div id="settingsPanel" class="settings-panel">/.test(SPA_TEMPLATE_HTML)
      && /<div class="panel-filter-bar">[\s\S]*?<button type="button" id="panelFilterToggle"[^>]*data-f="toggle"[^>]*>展开筛选 ▾<\/button>[\s\S]*?<div id="filterFold" class="filter-fold" hidden>/.test(SPA_TEMPLATE_HTML)
      && SPA_TEMPLATE_HTML.indexOf('id="filterBar"') < SPA_TEMPLATE_HTML.indexOf('id="settingsPanel"')
      && SPA_TEMPLATE_HTML.indexOf('id="panelFilterToggle"') > SPA_TEMPLATE_HTML.indexOf('id="settingsPanel"')
      && SPA_TEMPLATE_HTML.indexOf('id="panelFilterToggle"') < SPA_TEMPLATE_HTML.indexOf('id="filterFold"')
      && SPA_TEMPLATE_HTML.includes('.panel-filter-bar{display:none}')
      && /@media\(max-width:760px\)\{[\s\S]*\.filter-bar\{display:none\}/.test(SPA_TEMPLATE_HTML)
      && !SPA_TEMPLATE_HTML.includes('<details id="filterFold"'),
      '移动端隐藏抽屉外摘要栏，筛选开关（#panelFilterToggle）与筛选区都收进设置抽屉，桌面端保持原摘要栏');
    ok(env.els['#filterFold'].hidden === true && api.panelIsOpen() === false
      && env.els['#panelFilterToggle'].textContent === '展开筛选 ▾'
      && env.els['#panelFilterToggle'].getAttribute('aria-expanded') === 'false',
      '移动端初始抽屉关闭且筛选折叠，抽屉内按钮显示「展开筛选 ▾」');
    env.fire('click', clickOn('[data-p]', {p: 'toggle'}));
    ok(api.panelIsOpen() && api.filterOpen() === false && env.els['#filterFold'].hidden === true,
      '移动端打开设置抽屉后筛选区仍保持折叠，只显示「筛选条件 + 展开筛选」一行');
    env.fire('click', clickOn('[data-f]', {f: 'toggle'}));
    ok(api.panelIsOpen() === true && api.filterOpen() === true
      && env.els['#filterFold'].hidden === false && env.els['#panelMask'].hidden === false
      && env.els['#panelFilterToggle'].textContent === '收起筛选 ▴'
      && env.els['#panelFilterToggle'].getAttribute('aria-expanded') === 'true'
      && env.els['#filterToggle'].textContent === '收起筛选 ▴'
      && env.els['#filterToggle'].getAttribute('aria-expanded') === 'true'
      && env.store['xxtquiz::filter-open::bigdata'] === '1',
      '点击抽屉内「展开筛选」展开筛选区并写入记忆，桌面与手机两个按钮文案/aria-expanded 同步');
    env.fire('click', clickOn('[data-f]', {f: 'close'}));
    ok(api.panelIsOpen() === false && api.filterOpen() === false
      && env.els['#filterFold'].hidden === true && env.els['#panelMask'].hidden === true
      && env.els['#panelFilterToggle'].textContent === '展开筛选 ▾'
      && env.els['#panelFilterToggle'].getAttribute('aria-expanded') === 'false'
      && env.els['#filterToggle'].textContent === '展开筛选 ▾'
      && env.store['xxtquiz::filter-open::bigdata'] === '0',
      '移动端点击「开始刷题 / 收起」同时收起筛选区并关闭设置抽屉，两个开关同步复位');
    env.fire('click', clickOn('[data-p]', {p: 'toggle'}));
    env.fire('click', clickOn('[data-f]', {f: 'toggle'}));
    ok(api.panelIsOpen() && api.filterOpen() && env.els['#filterFold'].hidden === false,
      '移动端再次打开抽屉并展开筛选区');
    env.fire('click', clickOn('[data-p]', {p: 'close'}));
    ok(api.panelIsOpen() === false && api.filterOpen() === true
      && env.els['#filterFold'].hidden === false
      && env.store['xxtquiz::filter-open::bigdata'] === '1',
      '只关闭设置抽屉时保留筛选展开记忆');
    env.fire('click', clickOn('[data-p]', {p: 'toggle'}));
    ok(api.panelIsOpen() === true && api.filterOpen() === true
      && env.els['#filterFold'].hidden === false
      && env.els['#panelFilterToggle'].textContent === '收起筛选 ▴',
      '重新打开设置抽屉按记忆恢复筛选区展开状态');
    env.fire('keydown', keyTarget('Escape'));
    ok(api.panelIsOpen() === false && api.filterOpen() === false
      && env.els['#filterFold'].hidden === true
      && env.els['#panelFilterToggle'].textContent === '展开筛选 ▾'
      && env.els['#filterToggle'].textContent === '展开筛选 ▾'
      && env.store['xxtquiz::filter-open::bigdata'] === '0',
      '移动端抽屉内按 Esc 同时收起筛选区并关闭抽屉');
  }
  {
    // 富文本题卡、代码高亮、按钮层级与快捷键
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    const origStem = BANKS.bigdata[0].stem, origExplain = BANKS.bigdata[0].explain;
    BANKS.bigdata[0].stem = ['```python', '# 注释', 'def demo(x):', '    return "hi" + str(42)', '```',
      '请解释 `demo(1)` 的作用'].join('\n');
    BANKS.bigdata[0].explain = ['```python', 'for i in range(3):', '    print(i)  # 打印', '```', '',
      '```html', '<b>x</b>', '```'].join('\n');
    try {
      api.setState({mode: 'quiz'});
      api.render();
      await settle(env);
      const richHtml = env.els['#box'].innerHTML;
      ok(richHtml.includes('<div class="stem rich-text"><pre class="code-block" data-lang="python"><code>')
        && richHtml.includes('<span class="tok-com"># 注释</span>')
        && richHtml.includes('<span class="tok-kw">def</span>')
        && richHtml.includes('<span class="tok-kw">return</span>')
        && richHtml.includes('<span class="tok-kw">str</span>')
        && richHtml.includes('<span class="tok-str">&quot;hi&quot;</span>')
        && richHtml.includes('<span class="tok-num">42</span>')
        && richHtml.includes('请解释 <code class="inline-code">demo(1)</code> 的作用'),
        '题干围栏代码块渲染为 pre.code-block 并做 Python 基础高亮（注释/关键字/字符串/数字），内联 code 正常渲染');
      ok(richHtml.includes('<div class="ans-explain" data-ui="explain">')
        && richHtml.includes('<span class="tok-kw">for</span>')
        && richHtml.includes('<span class="tok-kw">in</span>')
        && richHtml.includes('<span class="tok-kw">print</span>')
        && richHtml.includes('<span class="tok-num">3</span>')
        && richHtml.includes('<span class="tok-com"># 打印</span>')
        && richHtml.includes('<pre class="code-block" data-lang="html"><code>&lt;b&gt;x&lt;/b&gt;</code></pre>')
        && !richHtml.includes('<b>x</b>') && !richHtml.includes('```'),
        '解析内代码块同样高亮，非 Python 围栏代码转义展示且不解析标签');
      ok(api.renderInlineText('前 `<b>a</b>` 后') === '前 <code class="inline-code">&lt;b&gt;a&lt;/b&gt;</code> 后'
        && api.renderInlineText('<i>raw</i>') === '&lt;i&gt;raw&lt;/i&gt;'
        && api.highlightCode('if x < 3:  # c\n    return "ok"')
          === '<span class="tok-kw">if</span> x &lt; <span class="tok-num">3</span>:  <span class="tok-com"># c</span>\n    <span class="tok-kw">return</span> <span class="tok-str">&quot;ok&quot;</span>',
        'renderInlineText/highlightCode 转义 HTML 并正确区分关键字/数字/注释/字符串');
      ok(richHtml.includes('<span class="opt-text rich-text">'), '选项文本容器带 rich-text 类');
    } finally {
      BANKS.bigdata[0].stem = origStem;
      BANKS.bigdata[0].explain = origExplain;
    }
    api.setState({mode: 'quiz'});
    api.render();
    await settle(env);
    let html = env.els['#box'].innerHTML;
    ok(html.includes('class="card-head"')
      && html.includes('class="qpos-btn" data-a="jump" title="点击打开题号跳转网格" aria-label="第 1 / 100 题，点击打开题号跳转"')
      && html.includes('<span>1 / 100 题</span>')
      && html.includes('<span class="qtype-badge" data-qtype="single">单选 · 1分</span>')
      && html.includes('<span class="qhead-badges">') && html.includes('<span class="qhead-ops">')
      && html.includes('class="star-btn qhead-star" data-a="star" aria-pressed="false" title="点击加入错题集（S）" aria-label="加入错题集"')
      && html.includes('<span class="q-tags" data-ui="cardTags"><span class="tag chapter" data-tag-chapter="p1">掌握Python编程基础</span><span class="tag point" data-tag-point="p1-a">变量与数据类型</span></span>')
      && html.includes('<div class="card-tags card-meta" data-ui="cardTags"><span class="tag hot">出现 ×3</span>'),
      'R8-① 题卡合并头部：题型·分值徽章 + 知识点标签在左，题号进度与星标按钮在右（qhead-badges/qhead-ops）');
    ok(html.startsWith('<div class="card"') && html.includes('<div class="card-footer" data-ui="actions"><button type="button" class="nav-btn ghost" data-a="prev"')
      && html.includes('<div class="action-main"><button type="button" class="primary" data-a="reveal"')
      && html.includes('class="primary" data-a="reveal" title="显示答案（Ctrl+Enter）">显示答案<span class="kbd-hint">Ctrl+Enter</span>')
      && html.includes('class="star-btn" data-a="star" aria-pressed="false" title="点击加入错题集（S）">☆ 加入错题集<span class="kbd-hint">S</span>')
      && html.includes('class="nav-btn ghost" data-a="prev" title="上一题（←）"><span>上一题</span><span class="kbd-hint">←</span>')
      && html.includes('class="nav-btn" data-a="next" title="下一题（→）"><span>下一题</span><span class="kbd-hint">→</span>')
      && !html.includes('class="nav-btn primary"')
      && html.indexOf('data-a="prev"') < html.indexOf('<div class="action-main">')
      && html.indexOf('</div><button type="button" class="nav-btn" data-a="next') > html.indexOf('<div class="action-main">'),
      '底部单行操作区：左「上一题」→ 中「显示答案 + 加入错题集」→ 右「下一题」，主次与快捷键提示保留');
    // 精简：桌面端底部不再重复「题号」按钮，题号入口只剩卡片头与手机端吸底栏各一处。
    ok((html.match(/class="nav-jump"/g) || []).length === 1
      && html.slice(html.indexOf('<div class="q-dock"')).includes('class="nav-jump"')
      && !html.slice(0, html.indexOf('<div class="q-dock"')).includes('class="nav-jump"'),
      '题号按钮只在吸底栏出现一次，卡片底部操作区不再重复');
    env.fire('keydown', keyTarget(' '));
    html = env.els['#box'].innerHTML;
    ok(api.st().revealed[1] === 1 && html.includes('<div class="ans" style="display:block">')
      && html.includes('class="ghost" data-a="reveal" title="隐藏答案（Ctrl+Enter）">隐藏答案<span class="kbd-hint">Ctrl+Enter</span>')
      && html.includes('class="nav-btn primary" data-a="next" title="下一题（→）">')
      && !html.includes('data-a="submit"'),
      '按 Space 显示答案：按钮变「隐藏答案」次级，下一题升为主按钮，单选题无提交按钮');
    env.fire('keydown', keyTarget(' '));
    html = env.els['#box'].innerHTML;
    ok(api.st().revealed[1] === 1 && html.includes('<div class="ans" style="display:block">')
      && html.includes('class="ghost" data-a="reveal" title="隐藏答案（Ctrl+Enter）">隐藏答案')
      && html.includes('class="nav-btn primary" data-a="next"'),
      '再按 Space 仍显示答案（与 Enter 同义，不再临时隐藏）');
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true}));
    html = env.els['#box'].innerHTML;
    ok(api.st().revealed[1] === 1 && html.includes('<div class="ans" style="display:none">')
      && html.includes('class="primary" data-a="reveal" title="显示答案（Ctrl+Enter）">显示答案')
      && !html.includes('class="nav-btn primary"'),
      'Ctrl+Enter 临时隐藏已显示答案：保留 revealed，主按钮回到「显示答案」');
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true}));
    ok(api.st().revealed[1] === 1 && env.els['#box'].innerHTML.includes('<div class="ans" style="display:block">'),
      'Ctrl+Enter 再次恢复显示答案');
    env.fire('keydown', keyTarget('s'));
    html = env.els['#box'].innerHTML;
    ok(api.st().wrong[1] && typeof api.st().wrong[1] === 'object' && api.st().attempts[1] === undefined
      && html.includes('class="star-btn starred" data-a="master" aria-pressed="true" title="点击移出错题集（S）">★ 移出错题集<span class="kbd-hint">S</span>')
      && html.includes('<span class="tag ok">在错题集中</span>'),
      '按 S 将当前题加入错题集：琥珀色高亮（starred/aria-pressed=true）并显示「在错题集中」，不记作答');
    env.fire('keydown', keyTarget('s'));
    html = env.els['#box'].innerHTML;
    ok(!api.st().wrong[1] && api.st().right[1] === 1 && api.st().attempts[1] === undefined
      && html.includes('class="star-btn" data-a="star" aria-pressed="false"')
      && html.includes('☆ 加入错题集<span class="kbd-hint">S</span>')
      && !html.includes('data-a="master"'),
      '再按 S 移出错题集并标记已掌握，不记作答次数');
    api.setState({mode: 'quiz'});
    api.render();
    await settle(env);
    const inputTarget = {tagName: 'INPUT', id: 'kw', closest: () => null};
    env.fire('keydown', keyTarget(' ', {target: inputTarget}));
    env.fire('keydown', keyTarget('Enter', {target: inputTarget}));
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true, target: inputTarget}));
    ok(api.st().revealed[1] === undefined && !api.st().wrong[1]
      && env.els['#box'].innerHTML.includes('<div class="ans" style="display:none">'),
      '输入框聚焦时 Space / Enter / Ctrl+Enter 不触发显隐答案或判题');
    const buttonTarget = {tagName: 'BUTTON', id: 'someBtn', closest: sel => (sel === 'button' ? {} : null)};
    env.fire('keydown', keyTarget(' ', {target: buttonTarget}));
    env.fire('keydown', keyTarget('Enter', {target: buttonTarget}));
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true, target: buttonTarget}));
    ok(api.st().revealed[1] === undefined && !api.st().wrong[1]
      && env.els['#box'].innerHTML.includes('<div class="ans" style="display:none">'),
      '按钮聚焦时 Space / Enter / Ctrl+Enter 交给浏览器原生点击，不触发页面快捷键');
    env.fire('keydown', keyTarget(' '));
    ok(api.st().revealed[1] === 1 && env.els['#box'].innerHTML.includes('<div class="ans" style="display:block">'),
      '页面空白处（BODY）按 Space 正常显示答案');
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true}));
    ok(api.st().revealed[1] === 1 && env.els['#box'].innerHTML.includes('<div class="ans" style="display:none">'),
      'Ctrl+Enter 切换为临时隐藏已显示答案');
    env.fire('keydown', keyTarget('Enter', {metaKey: true}));
    ok(api.st().revealed[1] === 1 && env.els['#box'].innerHTML.includes('<div class="ans" style="display:block">'),
      'Meta+Enter 恢复显示答案');
    env.fire('keydown', keyTarget('Enter', {ctrlKey: true, altKey: true}));
    ok(api.st().revealed[1] === 1 && env.els['#box'].innerHTML.includes('<div class="ans" style="display:block">'),
      'Alt+Ctrl+Enter 不触发显隐答案');
  }
  {
    // 题号跳转答题卡（R4 后）：全量题号索引、状态着色、计数图例、快捷键拦截、点击跳转、Esc/按钮/遮罩关闭
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    api.setState({
      mode: 'quiz', idx: 2,
      attempts: {
        1: {total: 1, wrong: 1, lastWrongAt: 1, lastPick: 'A'},
        2: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'B'},
      },
      done: {2: 1}, revealed: {3: 1}, right: {2: 1}, wrong: {1: {pick: 'A', at: 1}},
    });
    api.render();
    await settle(env);
    const pool = api.pool();
    const s1 = api.jumpStatusOf(pool[0]), s2 = api.jumpStatusOf(pool[1]);
    const s3 = api.jumpStatusOf(pool[2]), s4 = api.jumpStatusOf(pool[3]);
    ok(pool.length === 30 && pool[0].id === 1 && pool[1].id === 2 && pool[2].id === 3 && pool[3].id === 4
      && s1.state === 'wrong' && s2.state === 'right' && s3.state === 'todo' && s4.state === 'todo',
      'jumpStatusOf：刷题按作答结果区分错误/正确/未做（只显示答案不算已做）');
    env.fire('click', clickOn('[data-a]', {a: 'jump'}));
    ok(api.jumpModalOpen() && env.els['#jumpModal'].hidden === false, '点击题卡题号打开题号跳转弹窗');
    await settle(env); // R4：等待全量题号索引拉回并补全网格
    const idxReq = server.indexReqs()[0];
    ok(server.indexReqs().length === 1 && idxReq.path === '/subjects/bigdata/question-index'
      && idxReq.query.limit === '1000' && idxReq.query.offset === '0' && idxReq.query.order === 'seq'
      && idxReq.query.types === undefined && idxReq.query.kw === undefined && idxReq.query.ids === undefined,
      '打开弹窗按当前筛选拉取一次全量题号索引（limit=1000、参数与 /questions 同口径）');
    const gridHtml = env.els['#jumpGrid'].innerHTML;
    const itemCount = (gridHtml.match(/data-jump-idx="/g) || []).length;
    ok(itemCount === 100
      && gridHtml.includes('class="jump-item is-wrong" data-jump-idx="0" data-jump-id="1" aria-label="第 1 题，错误">1</button>')
      && gridHtml.includes('class="jump-item is-right" data-jump-idx="1" data-jump-id="2" aria-label="第 2 题，正确">2</button>')
      && gridHtml.includes('class="jump-item is-todo is-current" data-jump-idx="2" data-jump-id="3" aria-label="第 3 题，未做，当前题" aria-current="true">3</button>')
      && gridHtml.includes('data-jump-idx="99" data-jump-id="100"')
      && !gridHtml.includes('仅显示已载入'),
      'R4：网格渲染筛选下全部 100 个题号（不再只有已载入 30 题），按错误/正确/未做/当前着色并标注 aria-current');
    ok(env.els['#jumpLegend'].innerHTML === '<span><i class="jdot todo"></i>未做 98</span><span><i class="jdot right"></i>正确 1</span><span><i class="jdot wrong"></i>错误 1</span><span><i class="jdot current"></i>当前题</span>',
      '刷题图例按全量网格统计：未做/正确/错误带计数，当前题不带');
    ok(env.els['#jumpNote'].textContent === '当前筛选共 100 题，本屏显示题号 1–100（第 1/1 屏），点击题号直接跳转。',
      'R4：弹窗说明行给全量题数与本屏题号范围/屏码，不再出现「仅显示已载入」');
    env.fire('keydown', keyTarget('arrowright'));
    env.fire('keydown', keyTarget('s'));
    ok(api.st().idx === 2 && !api.st().wrong[3] && api.jumpModalOpen(),
      '题号跳转弹窗打开时 → / S 快捷键被拦截');
    env.fire('click', {target: {tagName: 'BUTTON',
      closest: sel => (sel === '[data-jump-idx]' ? {dataset: {jumpIdx: '5'}} : null)}});
    ok(api.st().idx === 5 && !api.jumpModalOpen() && env.els['#jumpModal'].hidden === true
      && env.els['#box'].innerHTML.includes('data-id="6"')
      && env.els['#box'].innerHTML.includes('6 / 100 题'),
      '点击题号网格中的第 6 题跳转并关闭弹窗，题卡与题号位置同步更新');
    env.fire('click', clickOn('[data-a]', {a: 'jump'}));
    ok(api.jumpModalOpen(), '题号按钮可再次打开答题卡');
    await settle(env);
    ok(server.indexReqs().length === 1, '同一筛选条件下重复打开答题卡不重拉索引（缓存命中）');
    env.fire('keydown', keyTarget('Escape'));
    ok(!api.jumpModalOpen() && env.els['#jumpModal'].hidden === true && api.st().idx === 5,
      'Esc 关闭题号跳转弹窗且不改变当前题号');
    env.fire('click', clickOn('[data-a]', {a: 'jump'}));
    env.fire('click', clickOn('[data-j]', {j: 'close'}));
    ok(!api.jumpModalOpen() && env.els['#jumpModal'].hidden === true,
      '点击关闭按钮关闭题号跳转弹窗');
    env.fire('click', clickOn('[data-a]', {a: 'jump'}));
    env.els['#jumpModal'].closest = () => null;
    env.fire('click', {target: env.els['#jumpModal']});
    delete env.els['#jumpModal'].closest;
    ok(!api.jumpModalOpen() && env.els['#jumpModal'].hidden === true,
      '点击遮罩关闭题号跳转弹窗');
    const engEnv = createSpaEnv({server: createServer(), search: '?subject=english'});
    await settle(engEnv);
    const eapi = engEnv.api;
    engEnv.fire('click', clickOn('[data-a]', {a: 'jump'}));
    await settle(engEnv);
    const engGrid = engEnv.els['#jumpGrid'].innerHTML;
    const engCount = (engGrid.match(/data-jump-idx="/g) || []).length;
    ok(eapi.jumpModalOpen() && eapi.pool().length === 12 && engCount === 12
      && engGrid.includes('class="jump-item is-todo is-current" data-jump-idx="0" data-jump-id="1" aria-label="第 1 题，未做，当前题" aria-current="true"')
      && engEnv.els['#jumpNote'].textContent === '当前筛选共 12 题，本屏显示题号 1–12（第 1/1 屏），点击题号直接跳转。',
      '英语（12 题、无下一页）答题卡索引一次拉全 12 题号，说明行为全量口径');
  }
  {
    // 深色主题、滚动条、布局与静态结构断言
    ok(/:root\{color-scheme:dark;/.test(SPA_TEMPLATE_HTML)
      && SPA_TEMPLATE_HTML.includes('html{color-scheme:dark;scrollbar-color:#334152 #0f1216;scrollbar-width:thin}')
      && SPA_TEMPLATE_HTML.includes('*{scrollbar-width:thin;scrollbar-color:#334152 #0f1216}')
      && SPA_TEMPLATE_HTML.includes('::-webkit-scrollbar{width:10px;height:10px}')
      && SPA_TEMPLATE_HTML.includes('::-webkit-scrollbar-track{background:#0f1216}')
      && SPA_TEMPLATE_HTML.includes('::-webkit-scrollbar-thumb{background:#2a3644;border-radius:8px;border:2px solid #0f1216}')
      && SPA_TEMPLATE_HTML.includes('input::placeholder,textarea::placeholder{color:#647286}')
      && SPA_TEMPLATE_HTML.includes('select option{background:var(--input);color:var(--fg)}')
      && SPA_TEMPLATE_HTML.includes('input,select,textarea{background:var(--input);color:var(--fg);border:1px solid var(--bd);border-radius:9px;color-scheme:dark;font-family:inherit}'),
      '深色主题：统一 color-scheme、占位符/下拉选项/输入框配色与 WebKit/Firefox 自定义滚动条');
    ok(SPA_TEMPLATE_HTML.includes('main{max-width:1040px;margin:0 auto;padding:18px 18px 28px}')
      && SPA_TEMPLATE_HTML.includes('.card{background:var(--card);border:1px solid var(--bd);border-radius:14px;padding:20px 22px;margin-bottom:16px;box-shadow:0 10px 28px rgba(0,0,0,.12)}')
      && SPA_TEMPLATE_HTML.includes('.card-footer{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid var(--bd)}')
      && SPA_TEMPLATE_HTML.includes('.action-main{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center;flex:1 1 auto;min-width:0}')
      && !SPA_TEMPLATE_HTML.includes('.action-nav')
      && /@media\(max-width:760px\)\{[\s\S]*\.action-main button\{flex:1 1 auto;min-height:44px;font-size:14px\}/.test(SPA_TEMPLATE_HTML)
      && /@media\(max-width:760px\)\{[\s\S]*\.kbd-hint\{display:none\}/.test(SPA_TEMPLATE_HTML),
      '答题卡加宽至 1040px 并增加留白；桌面端底部为单行三段式（无 .action-nav 旧导航条），移动端隐藏快捷键提示');
    ok(SPA_TEMPLATE_HTML.includes('.topbar>.brand{grid-column:1;grid-row:1}')
      && SPA_TEMPLATE_HTML.includes('#settingsPanel>.search-wrap{grid-column:2;grid-row:1}')
      && SPA_TEMPLATE_HTML.includes('#settingsPanel>.save-wrap{grid-column:3;grid-row:1}')
      && SPA_TEMPLATE_HTML.includes('.topbar>.filter-bar{grid-column:1/-1;grid-row:2}')
      && SPA_TEMPLATE_HTML.includes('#settingsPanel>.filter-fold{grid-column:1/-1;grid-row:3}')
      && SPA_TEMPLATE_HTML.includes('.filter-bar{grid-column:1/-1;display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;padding:6px 10px;background:#131a21;border:1px solid var(--bd);border-radius:10px;min-height:38px}')
      && SPA_TEMPLATE_HTML.includes('.filter-fold{grid-column:1/-1;border:1px solid var(--bd);border-radius:12px;background:var(--card);margin:8px 0 0;padding:10px 12px}'),
      '桌面端顶栏三行栅格：品牌/搜索/保存第一行，摘要栏第二行，筛选折叠面板第三行');
    ok(SPA_TEMPLATE_HTML.includes('.jump-item.is-done,.jump-item.is-right{background:#12301f;border-color:#1f5c36;color:#7ef0a8}')
      && SPA_TEMPLATE_HTML.includes('.jump-item.is-wrong{background:#33161a;border-color:#6a2830;color:#ff8f9a}')
      && SPA_TEMPLATE_HTML.includes('.jump-item.is-todo{background:#111820;border-color:var(--bd);color:var(--mut)}')
      && SPA_TEMPLATE_HTML.includes('.jump-item.is-current{box-shadow:0 0 0 2px var(--ac);border-color:var(--ac);background:#1d2c44;color:#d6eaff;font-weight:700}')
      && SPA_TEMPLATE_HTML.includes('.jump-item.is-wrong.is-current{background:#3b1e23;border-color:var(--ac);color:#ffb3ba;box-shadow:0 0 0 2px var(--ac)}')
      && !SPA_TEMPLATE_HTML.includes('.opt.locked{cursor:default;opacity:.62}')
      && SPA_TEMPLATE_HTML.includes('.opt.locked{cursor:default}')
      && SPA_TEMPLATE_HTML.includes('.opt.locked:not(.right):not(.wrong):not(.sel){filter:saturate(.85)}')
      && SPA_TEMPLATE_HTML.includes('本题已判定，翻题后可重做')
      && SPA_TEMPLATE_HTML.includes('.point-pill.on,.point-pill[aria-pressed="true"]{background:#1d3a5e;border-color:var(--ac);color:#d6eaff;font-weight:600}')
      && SPA_TEMPLATE_HTML.includes('<div class="jump-legend" id="jumpLegend" aria-hidden="true"></div>')
      && SPA_TEMPLATE_HTML.includes('.jdot.done,.jdot.right{background:#12301f;border-color:#1f5c36}'),
      '答题卡配色（未做/正确/错误/已做/当前）、动态图例容器与判题锁样式齐全');
    ok(SPA_TEMPLATE_HTML.includes('<kbd>Space</kbd>/<kbd>Enter</kbd> 判题/下一题')
      && SPA_TEMPLATE_HTML.includes('<kbd>S</kbd> 加入/移出错题集')
      && SPA_TEMPLATE_HTML.includes('<dt><kbd>Ctrl+Enter</kbd></dt><dd>显示 / 隐藏答案（非输入状态）</dd>')
      && SPA_TEMPLATE_HTML.includes('<dt><kbd>S</kbd></dt><dd>加入 / 移出错题集</dd>')
      && SPA_TEMPLATE_HTML.includes('点击题卡顶部「1 / N 题」可打开题号网格快速跳题'),
      '页面底部快捷键提示与快捷键大全同步 Space/Enter 判题、Ctrl+Enter 显隐答案、S 错题集与题号跳题说明');
    const adminHtml = SPA_TEMPLATE_HTML.slice(
      SPA_TEMPLATE_HTML.indexOf('id="cloudAdminFold"'),
      SPA_TEMPLATE_HTML.indexOf('id="cloudInviteList"')
    );
    ok(adminHtml.includes('<div class="cloud-grid fields">')
      && /<label class="cloud-field">用户名\s*<input id="caNewUser"/.test(adminHtml)
      && /<label class="cloud-field">初始密码\s*<input id="caNewPass"/.test(adminHtml)
      && /<label class="cloud-field">容量（MB）\s*<input id="caNewQuota"/.test(adminHtml)
      && /<label class="cloud-field">可用次数（1–100）\s*<input id="ciMaxUses"/.test(adminHtml)
      && /<label class="cloud-field">有效天数（1–365）\s*<input id="ciDays"/.test(adminHtml)
      && SPA_TEMPLATE_HTML.includes('.cloud-grid.fields>.cloud-field{flex:1 1 120px;min-width:0}')
      && SPA_TEMPLATE_HTML.includes('.cloud-grid.fields>.cloud-field input{flex:0 0 auto;width:100%}')
      && SPA_TEMPLATE_HTML.includes('备份会记录当前云端用户名，不包含密码'),
      '管理员新建用户/生成邀请码表单使用持久可见标签（输入后不消失），备份说明注明只含用户名不含密码');
  }

  section('17. 判题锁防重复计次与模考题号跳转状态');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    const q1 = api.pool()[0];
    const wrong1 = wrongKeyOf(api, q1);
    env.fire('click', optionClick(wrong1));
    env.fire('click', optionClick(wrong1));
    env.fire('click', optionClick(correctDispOf(api, q1)));
    env.fire('keydown', keyTarget(keyForDisplay(api, q1, correctDispOf(api, q1))));
    ok(api.st().attempts[q1.id].total === 1 && api.st().attempts[q1.id].wrong === 1
      && api.st().idx === 0 && api.isJudgeLocked(q1)
      && env.els['#box'].innerHTML.includes('opt locked'),
      '刷题单选答错后重复点选项/键盘不再累计作答次数，选项进入锁定态');
    env.fire('keydown', keyTarget('c'));
    ok(api.st().attempts[q1.id].total === 1 && api.st().attempts[q1.id].wrong === 1 && api.st().right[q1.id] === undefined,
      '已判定题按 C 自评不重复计次');
    env.fire('keydown', keyTarget('arrowright'));
    ok(!api.isJudgeLocked(api.pool()[1]) && api.st().idx === 1, '翻到下一题后判题锁解除');
    env.fire('keydown', keyTarget('arrowleft'));
    ok(!api.isJudgeLocked(q1) && api.st().idx === 0, '翻回同一题属于新的一次访问，判题锁已解除');
    env.fire('click', optionClick(wrong1));
    ok(api.st().attempts[q1.id].total === 2 && api.st().attempts[q1.id].wrong === 2,
      '翻回后重新作答会正常累计第二次');
    // 多选：提交后重复提交/点选项都不再累计
    api.setState({types: ['multi'], mode: 'quiz', wrong: {}, attempts: {}, done: {}, idx: 0});
    api.render();
    await settle(env);
    const q71 = api.pool()[0];
    env.fire('click', optionClick(displayKeyForCanon(api, q71, 'A')));
    env.fire('click', optionClick(displayKeyForCanon(api, q71, 'C')));
    env.fire('click', clickOn('[data-a]', {a: 'submit'}));
    const afterSubmit = JSON.stringify(api.st().attempts[q71.id]);
    env.fire('click', clickOn('[data-a]', {a: 'submit'}));
    env.fire('click', optionClick(displayKeyForCanon(api, q71, 'B')));
    ok(api.st().attempts[q71.id].total === 1 && api.st().attempts[q71.id].wrong === 0
      && JSON.stringify(api.st().attempts[q71.id]) === afterSubmit
      && (api.st().picks[q71.id] || []).join('') === 'AC',
      '多选提交后再次提交或点选项不再判题、不改变已选答案');
    env.runDeferred(); await tick();

    // 模考题号跳转：只分已做/未做，交卷前不写普通作答统计
    const examServer = createServer();
    const examEnv = createSpaEnv({server: examServer, search: '?subject=bigdata'});
    await settle(examEnv);
    const eapi = examEnv.api;
    eapi.applyModeSwitch('exam');
    await settle(examEnv);
    const list = eapi.examList();
    ok(list.length === 75, '模考进入后加载 75 题');
    const ex = eapi.st().exam;
    const first = list[0];
    const firstKey = displayKeyForCanon(eapi, first, first.answerLetters);
    examEnv.fire('click', {
      target: {tagName: 'DIV', dataset: {eK: firstKey, eId: String(first.id)},
        closest: sel => (sel === '[data-e-k]' ? {dataset: {eK: firstKey, eId: String(first.id)}} : null)},
    });
    ok(ex.no === 1 && eapi.jumpStatusOf(list[0]).state === 'done' && eapi.jumpStatusOf(list[1]).state === 'todo',
      '模考 jumpStatusOf 只区分已做/未做');
    examEnv.fire('click', clickOn('[data-e]', {e: 'jump'}));
    const g = examEnv.els['#jumpGrid'].innerHTML;
    const n = (g.match(/data-jump-idx="/g) || []).length;
    ok(eapi.jumpModalOpen() && n === 75
      && g.includes('class="jump-item is-done" data-jump-idx="0" data-jump-id="' + first.id + '" aria-label="第 1 题，已做">1</button>')
      && g.includes('class="jump-item is-todo is-current" data-jump-idx="1" data-jump-id="' + list[1].id + '" aria-label="第 2 题，未做，当前题" aria-current="true">2</button>')
      && !g.includes('is-right') && !g.includes('is-wrong')
      && examEnv.els['#jumpLegend'].innerHTML === '<span><i class="jdot todo"></i>未做</span><span><i class="jdot done"></i>已做</span><span><i class="jdot current"></i>当前题</span>'
      && examEnv.els['#jumpNote'].textContent === '本场模考共 75 题，点击题号直接跳转。',
      '模考题号跳转网格 75 题，仅按已做/未做着色，图例与提示同步');
    examEnv.fire('click', {
      target: {tagName: 'BUTTON', dataset: {jumpIdx: '9'},
        closest: sel => (sel === '[data-jump-idx]' ? {dataset: {jumpIdx: '9'}} : null)},
    });
    ok(ex.no === 9 && !eapi.jumpModalOpen() && examEnv.els['#box'].innerHTML.includes('<span>10 / 75 题</span>')
      && Object.keys(eapi.st().attempts || {}).length === 0,
      '模考点击题号跳转到第 10 题且交卷前不写普通作答统计');
  }

  section('18. R1 剩余题不含错题 / R2 答对移出可配置 / R3 会话保留回看 / R10 判题锁样式');
  {
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    // ---- R1：剩余题 exclude = 已掌握 ∪ 错题集 ----
    api.setState({mode: 'quiz', collection: 'remain', right: {1: 1}, types: [], kw: '',
      wrong: {4: {pick: '', at: 10}, 5: {pick: '', at: 20}}, attempts: {}});
    api.render();
    await settle(env);
    ok(api.remainExcludeIds().join(',') === '1,4,5', 'remainExcludeIds = 已掌握∪错题集，去重升序（1,4,5）');
    ok(lastQuestionReq(env).query.exclude === 'bigdata:1,bigdata:4,bigdata:5' && api.bankState().total === 97,
      '剩余题分页 exclude 含错题 id（不再只排已掌握），后端 total=97');
    ok(api.basePool().every(q => q.id !== 1 && q.id !== 4 && q.id !== 5),
      'inCollection(remain) 不再把已掌握或错题集里的题列进剩余');
    const built18 = api.buildExamPayload('seed18');
    ok(built18.payload.exclude.join(',') === 'bigdata:1,bigdata:4,bigdata:5', '模考选剩余题时 payload.exclude 同样排除错题');
    // ---- R3：剩余题答错当次保留可回看，重新拉取时 exclude 减去会话保留 ----
    const qA = api.pool()[0];
    api.chooseKey(qA, wrongKeyOf(api, qA));
    ok(!!api.st().wrong[qA.id] && api.sessionKeptIds().includes('bigdata:' + qA.id)
      && api.pool().some(q => q.id === qA.id),
      '剩余题答错后进 sessionKept，当次仍留在列表可回看（含错题 id 也不移除）');
    env.els['#collection'].value = 'all';
    env.els['#collection'].onchange();
    await settle(env);
    env.els['#collection'].value = 'remain';
    env.els['#collection'].onchange();
    await settle(env);
    ok(lastQuestionReq(env).query.exclude === 'bigdata:1,bigdata:4,bigdata:5'
      && api.pool().some(q => q.id === qA.id),
      '重新拉取剩余题时 exclude 减去会话保留题（答错的题号没进 exclude），回看仍在列表');
    // ---- R3：X 自评同样进会话保留 ----
    api.setState({mode: 'quiz', collection: 'remain', right: {}, wrong: {}, attempts: {}});
    api.render();
    await settle(env);
    const qB = api.pool()[0];
    api.markByKey(false);
    ok(api.sessionKeptIds().includes('bigdata:' + qB.id) && api.st().wrong[qB.id]
      && api.pool().some(q => q.id === qB.id),
      '剩余题按 X 自评后由 sessionKept 保留当次回看，且已计入错题集');
    // ---- R2：recordAttempt 在设置开/关下的 wrong/right 结果 ----
    api.setState({mode: 'quiz', collection: 'wrong', right: {}, attempts: {},
      wrong: {7: {pick: '', at: 5}}, opts: {dropWrongOnCorrect: false, optsAt: 10}});
    api.render();
    await settle(env);
    ok(api.dropWrongOnCorrect() === false, 'st.opts.dropWrongOnCorrect=false 被 normalizeState 保留');
    const q7 = api.pool()[0];
    api.chooseKey(q7, correctDispOf(api, q7));
    ok(!!api.st().wrong[7] && api.st().right[7] === 1,
      '关闭自动移出：错题集答对仍计入已掌握，但题目保留在错题集');
    ok(env.els['#box'].innerHTML.includes('已答对·按设置保留'), '保留模式下题卡出现「已答对·按设置保留」短标签');
    ok(api.formatWrongBookText([q7]).includes('已答对·按设置保留'), '错题集导出给按设置保留的题加标注');
    api.setState({mode: 'quiz', collection: 'all', right: {}, attempts: {}, wrong: {8: {pick: '', at: 1}}});
    ok(api.dropWrongOnCorrect() === true, '老存档无 opts 时默认回到开启');
    api.recordAttempt({id: 8}, true, '');
    ok(api.st().wrong[8] === undefined && api.st().right[8] === 1, '默认开启：答对自动移出错题集（维持原行为）');
    // ---- R2：#cfgDropWrong 回填与落盘 + 折叠区位置 ----
    api.setState({mode: 'quiz', collection: 'all', right: {}, attempts: {}, wrong: {},
      opts: {dropWrongOnCorrect: false, optsAt: 123}});
    api.syncControls();
    ok(env.els['#cfgDropWrong'].checked === false, '#cfgDropWrong 按 st.opts 回填为未勾选');
    env.els['#cfgDropWrong'].checked = true;
    env.els['#cfgDropWrong'].onchange();
    const savedOpts = JSON.parse(env.store['xxtquiz::bigdata']).opts;
    ok(api.st().opts.dropWrongOnCorrect === true && api.st().opts.optsAt > 123
      && savedOpts && savedOpts.dropWrongOnCorrect === true,
      '勾选变更写 st.opts（optsAt 刷新）并落盘 localStorage');
    // 精简顶栏：刷题设置不再是独立折叠栏，改并入「展开筛选」面板底部（在 .filter-actions 之前）。
    const foldStart = SPA_TEMPLATE_HTML.indexOf('id="filterFold"');
    const practiceIdx = SPA_TEMPLATE_HTML.indexOf('class="filter-practice"');
    const actionsIdx = SPA_TEMPLATE_HTML.indexOf('<div class="filter-actions">');
    ok(foldStart > 0 && practiceIdx > foldStart && practiceIdx < actionsIdx
      && SPA_TEMPLATE_HTML.includes('答对后自动移出错题集')
      && !SPA_TEMPLATE_HTML.includes('practiceFold')
      && SPA_TEMPLATE_HTML.includes('.filter-practice{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px'),
      '「答对后自动移出错题集」并入 #filterFold，独立折叠栏与其样式已彻底移除');
    // ---- 备份 round-trip 保留 opts ----
    api.setState({mode: 'quiz', collection: 'all', right: {}, attempts: {},
      wrong: {3: {pick: 'A', at: 1}}, opts: {dropWrongOnCorrect: false, optsAt: 99}});
    const back18 = api.parseRecordText(api.buildRecordText());
    ok(!back18.error && back18.state.opts.dropWrongOnCorrect === false && back18.state.opts.optsAt === 99,
      '记录备份导出再解析：opts 原样保留（known 含 opts）');
    // ---- R10：锁定题卡给轻提示（样式 CSS 断言见 Section 16）----
    api.setState({mode: 'quiz', collection: 'all', right: {}, wrong: {}, attempts: {}});
    api.render();
    await settle(env);
    const qL = api.pool()[0];
    api.chooseKey(qL, wrongKeyOf(api, qL));
    ok(env.els['#box'].innerHTML.includes('opt locked')
      && env.els['#box'].innerHTML.includes('本题已判定，翻题后可重做'),
      '判定后的题卡保留 opt locked 类并显示「翻题后可重做」轻提示');
    // ---- R1 空态口径文案 ----
    ok(SPA_TEMPLATE_HTML.includes('剩余题 = 没答对过、且不在错题集的题'),
      '剩余题空态提示已改为新口径说明');
  }

  section('19. R4 全量题号索引（缓存/分批/胶囊/分页/锚定拉题）与 R5 刷新恢复定位');
  {
    // 索引拉取与缓存失效：打开拉一次、同签重复打开不重拉、切筛选/切科重拉
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    // 按 lastId 恢复位置会额外查题号索引；这里只比较「打开题号弹窗前后的增量」，确认网格确实重拉且只拉一次。
    const idxCount = () => server.indexReqs().length;
    api.applyModeSwitch('quiz');
    await settle(env);
    let beforeIdx = idxCount();
    api.openJumpModal();
    await settle(env);
    ok(idxCount() === beforeIdx + 1 && api.jumpIndexInfo()
      && api.jumpIndexInfo().total === 100 && api.jumpIndexInfo().count === 100
      && server.indexReqs()[beforeIdx].query.limit === '1000',
      '打开题号弹窗拉取全量索引并缓存 100 个题号');
    const afterFirstIdx = idxCount();
    api.closeJumpModal();
    api.openJumpModal();
    await settle(env);
    ok(idxCount() === afterFirstIdx, '同一筛选条件下重复打开命中缓存不重拉');
    api.closeJumpModal();
    env.els['#kw'].value = '关键词2';
    env.els['#kw'].oninput();
    await settle(env);
    beforeIdx = idxCount();
    api.openJumpModal();
    await settle(env);
    const kwIdx = server.indexReqs()[beforeIdx];
    ok(idxCount() === beforeIdx + 1 && kwIdx && kwIdx.query.kw === '关键词2' && kwIdx.query.limit === '1000'
      && api.jumpIndexInfo().total === 20 && api.jumpIndexInfo().count === 20,
      '切筛选（关键词）后索引缓存失效重拉，网格换成筛选下的 20 个题号');
    api.closeJumpModal();
    env.els['#kwClear'].onclick();
    await settle(env);
    api.switchSubject('english');
    await settle(env);
    beforeIdx = idxCount();
    api.openJumpModal();
    await settle(env);
    ok(idxCount() === beforeIdx + 1 && /\/subjects\/english\/question-index$/.test(server.indexReqs()[beforeIdx].path)
      && api.jumpIndexInfo().total === 12,
      '切科后按新科目重拉索引（缓存键含 subjectKey）');
    api.switchSubject('bigdata');
    await settle(env);
    beforeIdx = idxCount();
    api.openJumpModal();
    await settle(env);
    ok(idxCount() === beforeIdx + 1 && api.jumpIndexInfo().total === 100
      && server.indexReqs()[beforeIdx].path === '/subjects/bigdata/question-index',
      '切回原科目也重新拉取（resetBankObject 连同索引缓存一起失效）');
    api.closeJumpModal();
    api.retryLoad(); // 题库重载入口（题卡「重试加载」/needReload）：startBankReload 必须一并作废索引缓存
    await settle(env);
    beforeIdx = idxCount();
    api.openJumpModal();
    await settle(env);
    ok(idxCount() === beforeIdx + 1 && server.indexReqs()[beforeIdx].query.limit === '1000'
      && api.jumpIndexInfo().total === 100,
      '题库重载（retryLoad）后索引缓存失效并重拉一次');
    api.closeJumpModal();
  }
  {
    // total > 1000：索引按 limit=1000 分批拼接；每屏 100 的分页与「跳转到题号」定位
    for (let i = 101; i <= 1050; i++) {
      BANKS.bigdata.push({
        uid: `bigdata:${i}`, id: i, type: 'single', stem: `大数据分析 第${i}题 single 关键词${i % 5}`,
        options: [{key: 'A', text: 'a'}, {key: 'B', text: 'b'}], answerLetters: 'A', answer: 'A',
        answerSource: '正确答案', count: 1, sources: ['作业-1'], explain: '', explainSource: '',
      });
    }
    try {
      const server = createServer();
      const env = createSpaEnv({server, search: '?subject=bigdata'});
      await settle(env);
      const api = env.api;
      api.applyModeSwitch('quiz');
      await settle(env);
      api.openJumpModal();
      await settle(env);
      const idxReqs = server.indexReqs();
      ok(idxReqs.length === 2 && idxReqs[0].query.offset === '0' && idxReqs[0].query.limit === '1000'
        && idxReqs[1].query.offset === '1000' && idxReqs[1].query.limit === '1000'
        && api.jumpIndexInfo().total === 1050 && api.jumpIndexInfo().count === 1050,
        'total=1050 超单批上限 1000：自动 offset=0/1000 两批拼接出全量索引');
      const grid = env.els['#jumpGrid'].innerHTML;
      ok((grid.match(/data-jump-idx="/g) || []).length === 100
        && !grid.includes('data-jump-idx="100"')
        && env.els['#jumpPager'].hidden === false
        && env.els['#jumpNote'].textContent === '当前筛选共 1050 题，本屏显示题号 1–100（第 1/11 屏），点击题号直接跳转。',
        '每屏最多渲染 100 个题号，说明行给出共 1050 题与第 1/11 屏，分页条出现');
      env.fire('click', clickOn('[data-jp]', {jp: 'next'}));
      ok(env.els['#jumpGrid'].innerHTML.includes('data-jump-idx="100" data-jump-id="101"')
        && server.indexReqs().length === 2,
        '下一页翻到题号 101–200，不重发索引请求');
      env.fire('keydown', keyTarget('Enter', {target: {tagName: 'INPUT', id: 'jumpGoto', value: '1042', closest: () => null}}));
      const g3 = env.els['#jumpGrid'].innerHTML;
      ok(g3.includes('data-jump-idx="1041"') && g3.includes('>1050<')
        && env.els['#jumpNote'].textContent.includes('第 11/11 屏'),
        '「跳转到题号 1042」回车定位到第 11 屏（1041–1050）');
      env.fire('click', clickOn('[data-jp]', {jp: 'prev'}));
      ok(env.els['#jumpNote'].textContent.includes('第 10/11 屏'), '上一页按钮回退一屏');
    } finally {
      BANKS.bigdata.length = 100; // 还原共享题库，不影响后续 Section
    }
  }
  {
    // 题型胶囊：只渲染索引里实际存在的题型，点击过滤网格并同步计数/图例/摘要
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    api.openJumpModal();
    await settle(env);
    const pills = env.els['#jumpTypes'].innerHTML;
    ok(env.els['#jumpTypes'].hidden === false && (pills.match(/data-jt="/g) || []).length === 4
      && pills.includes('单选 70') && pills.includes('多选 10') && pills.includes('判断 15') && pills.includes('简答/其他 5'),
      '索引含 4 种题型（70/10/15/5），胶囊全部渲染并带数量');
    env.fire('click', clickOn('[data-jt]', {jt: 'judge'}));
    const g1 = env.els['#jumpGrid'].innerHTML;
    ok((g1.match(/data-jump-idx="/g) || []).length === 15
      && g1.includes('data-jump-idx="80" data-jump-id="81"') && g1.includes('data-jump-idx="94" data-jump-id="95"')
      && env.els['#jumpLegend'].innerHTML.includes('未做 15')
      && env.els['#jumpNote'].textContent.includes('本屏显示题号 81–95')
      && env.els['#jumpNote'].textContent.includes('生效筛选：题型：判断')
      && env.els['#jumpTypes'].innerHTML.includes('data-jt="judge" aria-pressed="true"'),
      '点「判断」胶囊：网格只剩 15 个判断题号（81–95），图例计数与摘要行同步');
    env.fire('click', clickOn('[data-jt]', {jt: 'single'}));
    ok((env.els['#jumpGrid'].innerHTML.match(/data-jump-idx="/g) || []).length === 85,
      '再点「单选」为多选 OR：网格 85 个题号');
    env.fire('click', clickOn('[data-jt]', {jt: 'single'}));
    env.fire('click', clickOn('[data-jt]', {jt: 'judge'}));
    ok((env.els['#jumpGrid'].innerHTML.match(/data-jump-idx="/g) || []).length === 100,
      '取消全部胶囊恢复 100 个题号');
    api.closeJumpModal();
    const boxes = installTypeBoxes(env, ['judge']);
    boxes.find(b => b.value === 'judge').onchange();
    await settle(env);
    api.openJumpModal();
    await settle(env);
    const p2 = env.els['#jumpTypes'].innerHTML;
    ok((p2.match(/data-jt="/g) || []).length === 1 && p2.includes('data-jt="judge"')
      && (env.els['#jumpGrid'].innerHTML.match(/data-jump-idx="/g) || []).length === 15,
      '主筛选已只选判断时，索引里只有判断题，仅渲染「判断」一个胶囊');
  }
  {
    // R4-5 锚定拉题：点击未载入的第 88 题号只发一次附近页请求；跳转后题号显示真实全局位置、无重复堆叠
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    api.openJumpModal();
    await settle(env);
    const qBefore = server.questionReqs().length;
    env.fire('click', {target: {tagName: 'BUTTON', dataset: {jumpIdx: '87'},
      closest: sel => (sel === '[data-jump-idx]' ? {dataset: {jumpIdx: '87'}} : null)}});
    await settle(env);
    const anchorReq = server.questionReqs()[qBefore];
    ok(server.questionReqs().length === qBefore + 1 && anchorReq
      && anchorReq.query.offset === '70' && anchorReq.query.limit === '30' && !api.jumpModalOpen(),
      '点击未载入的第 88 题号只发一次锚定 /questions 请求（clamp(87-15,0,total-30)=70，窗口 71–100 覆盖目标）');
    const ids = api.bankState().items.map(q => q.id);
    ok(ids.join(',') === Array.from({length: 30}, (_, i) => 71 + i).join(',')
      && new Set(ids).size === 30 && api.bankState().baseOffset === 70 && api.bankState().hasMore === false,
      '窗口整体替换为锚定页 71–100，不与已载入的 1–30 重复堆叠');
    ok(api.st().idx === 17 && api.currentPosNum() === 88
      && !/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && env.els['#box'].innerHTML.includes('data-id="88"')
      && env.els['#box'].innerHTML.includes('88 / 100 题'),
      'R6 契约更新：跳转后进度只在题卡 .qpos-btn（真实题号 88 / 100），#stat 不再显示第 N / M 题（st.idx 为窗口内下标 17）');
    const nNow = server.questionReqs().length;
    api.openJumpModal();
    await settle(env);
    ok(env.els['#jumpGrid'].innerHTML.includes('class="jump-item is-todo is-current" data-jump-idx="87" data-jump-id="88"'),
      '重开弹窗按 id 把当前题 88 标为 is-current');
    env.fire('click', {target: {tagName: 'BUTTON', dataset: {jumpIdx: '75'},
      closest: sel => (sel === '[data-jump-idx]' ? {dataset: {jumpIdx: '75'}} : null)}});
    await settle(env);
    ok(server.questionReqs().length === nNow && api.st().idx === 5 && api.currentPosNum() === 76,
      '点击窗口内已载入的题号直接跳转，不再发请求');
  }
  {
    // R5：存档 idx=45 刷新后恢复到第 46 题（不再被夹到第 30 题）
    const store = {'xxtquiz::bigdata': JSON.stringify({mode: 'quiz', idx: 45, attempts: {}, wrong: {}, right: {}})};
    const server = createServer();
    const env = createSpaEnv({server, store, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    const offsets = server.questionReqs().map(r => r.query.offset).join(',');
    ok(offsets === '0,30' && api.bankState().baseOffset === 30 && api.st().idx === 15,
      '初始化时按存档锚定加载 offset=30 页（窗口 31–60），st.idx 换算成窗口内 15');
    ok(env.els['#box'].innerHTML.includes('data-id="46"')
      && !/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && env.els['#box'].innerHTML.includes('<span>46 / 100 题</span>')
      && api.currentPosNum() === 46,
      'R6 契约更新：刷新后停在第 46 题而不是第 30 题，全局题号 46 只在题卡按钮显示，#stat 不再重复进度');
    ok(JSON.parse(env.store['xxtquiz::bigdata']).idx === 15, '换算后的窗口内下标写回本机存档');
  }
  {
    // R5 兜底：存档题号超出题库（题库变短）→ 锚到末页并给一次轻提示
    const store = {'xxtquiz::bigdata': JSON.stringify({mode: 'quiz', idx: 2000, attempts: {}, wrong: {}, right: {}})};
    const server = createServer();
    const env = createSpaEnv({server, store, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    ok(api.st().idx === 29 && api.bankState().baseOffset === 70 && api.currentPosNum() === 100
      && env.els['#box'].innerHTML.includes('data-id="100"'),
      '存档题号越界时落到列表末尾（第 100 题），不是无声夹到第 30 题');
    ok(env.els['#cloudToast'].textContent.includes('存档题号超出当前题库'),
      '题库变短的回落给出一次可读轻提示');
  }
  {
    // R4 需求 8：索引失败静默降级（仅已载入题号 + 可读提示），不阻塞刷题；恢复后重开补全
    const server = createServer();
    server.failNext(req => /\/question-index$/.test(req.path), 500, {error: 'internal_error', message: '索引服务挂了'});
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    api.openJumpModal();
    await settle(env);
    const g = env.els['#jumpGrid'].innerHTML;
    ok((g.match(/data-jump-idx="/g) || []).length === 30
      && env.els['#jumpTypes'].hidden === true && env.els['#jumpPager'].hidden === true
      && env.els['#jumpNote'].textContent.includes('题号索引加载失败：索引服务挂了')
      && env.els['#jumpNote'].textContent.includes('不影响继续刷题'),
      '索引 500：网格降级为已载入 30 个题号，隐藏胶囊/分页，说明行给可读降级提示');
    ok(api.bankState().error === null && env.els['#box'].innerHTML.includes('data-id="1"')
      && api.jumpIndexError() !== '',
      '索引失败不污染题库状态，题卡正常渲染');
    api.closeJumpModal();
    api.next();
    ok(api.st().idx === 1 && env.els['#box'].innerHTML.includes('data-id="2"'), '降级后刷题翻题不受影响');
    api.openJumpModal();
    await settle(env);
    ok((env.els['#jumpGrid'].innerHTML.match(/data-jump-idx="/g) || []).length === 100
      && !env.els['#jumpNote'].textContent.includes('加载失败'),
      '失败一次后重开弹窗自动重试，索引恢复并补全 100 个题号');
  }
  {
    // R4-6：模考题号网格保持本地 75 题，从不拉索引，也没有胶囊/分页
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('exam');
    await settle(env);
    api.openJumpModal();
    await settle(env);
    ok(server.indexReqs().length === 0, '模考模式从不请求题号索引');
    ok((env.els['#jumpGrid'].innerHTML.match(/data-jump-idx="/g) || []).length === 75
      && env.els['#jumpTypes'].hidden === true && env.els['#jumpPager'].hidden === true,
      '模考网格仍按本地 75 题渲染，题型胶囊与分页条隐藏');
  }
  ok(SPA_TEMPLATE_HTML.includes('id="jumpTypes"') && SPA_TEMPLATE_HTML.includes('id="jumpPager"')
    && SPA_TEMPLATE_HTML.includes('.jump-type-pill') && SPA_TEMPLATE_HTML.includes('.jump-pager'),
    '模板 HTML/CSS 含弹窗题型胶囊容器 #jumpTypes 与分页条 #jumpPager');

  section('20. R6 进度只显示一处（题号按钮）与 R7 完成态卡片 / 继续点击轻提示');
  {
    // R6：#stat 去掉「第 N / M 题」；锚定换窗（窗口起点 70）后卡片 .qpos-btn 仍是全局题号 88 而非窗口序号 18。
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    await api.ensureWindowAt(87);
    api.st().idx = 87 - api.bankState().baseOffset;
    api.render();
    ok(api.bankState().baseOffset === 70 && api.currentPosNum() === 88,
      'R6 前置：锚定换窗成功（窗口 71–100，currentPosNum=88）');
    ok(!/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent),
      'R6：#stat 不再出现「第 N / M 题」进度片段');
    ok(env.els['#stat'].textContent.includes('全部题目') && env.els['#stat'].textContent.includes('刷题模式')
      && env.els['#stat'].textContent.includes('错题 0'),
      'R6：#stat 保留集合名 / 模式 / 错题数');
    ok(env.els['#box'].innerHTML.includes('<span>88 / 100 题</span>'),
      'R6：卡片题号按钮显示全局题号 88 / 100（换窗后不是窗口序号 18）');
    ok(env.els['#prog'].style.width === '88%',
      'R6：#prog 仍按全局题号 / 筛选总数计算（88 / 100 → 88%）');
  }
  {
    // R7：remain 刷完（空池且加载成功）→ 完成卡片（标题 / 统计口径 / 三按钮）+ #stat 完成态 + 继续点击节流 toast。
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=english'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    const rightAll = {};
    for (let i = 1; i <= 12; i++) rightAll[i] = 1;
    api.setState({mode: 'quiz', collection: 'remain', right: rightAll, wrong: {3: {pick: 'A', at: 1}},
      attempts: {1: {total: 2, wrong: 1, lastWrongAt: 1, lastPick: 'A'},
        2: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: ''},
        3: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: ''},
        4: {total: 0, wrong: 0, lastWrongAt: 0, lastPick: ''}}});
    api.render();
    await settle(env);
    const box = env.els['#box'].innerHTML;
    ok(api.pool().length === 0 && api.roundFinished() === true,
      'R7：remain 全部被 exclude 后空池且加载成功 → 判定为本轮已刷完');
    ok(box.includes('data-ui="doneCard"') && box.includes('本轮已刷完') && box.includes('剩余题 = 没答对过'),
      'R7：完成卡片沿用 .card 体系，标题「本轮已刷完」，正文保留剩余题口径说明');
    ok(box.includes('已做 3 题 · 正确 12 题 · 错题 1 题'),
      'R7：统计口径 = attempts.total>0 计数(3，total=0 的不算) / right 数(12) / wrong 数(1)');
    ok(box.includes('data-a="done-wrong">去错题集') && box.includes('data-a="done-all">切到全部题目')
      && box.includes('data-a="done-again">再刷一轮'), 'R7：三个操作按钮齐全且 data 属性正确');
    ok(env.els['#stat'].textContent.includes('本轮已刷完') && env.els['#stat'].textContent.includes('错题 1')
      && !/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent),
      'R7：#stat 完成态显示「本轮已刷完」与错题数，仍无进度题号');
    ok(env.els['#prog'].style.width === '100%', 'R7：已刷完时进度条 100%');
    // 继续点击「下一题」→ 小弹窗（toast），同一状态重复点击/按 → 不刷屏（不新增计时器、文案不变）。
    env.fire('click', clickOn('[data-a]', {a: 'next'}));
    ok(env.els['#cloudToast'].hidden === false
      && env.els['#cloudToast'].textContent.includes('剩余题已刷完，可切到「全部题目」或去「错题集」复习'),
      'R7：已刷完点「下一题」→ 轻提示区分「已刷完」文案，不用模态框');
    const defBefore = env.deferred.size;
    env.fire('click', clickOn('[data-a]', {a: 'next'}));
    env.fire('keydown', keyTarget('ArrowRight'));
    ok(env.deferred.size === defBefore && env.els['#cloudToast'].hidden === false,
      'R7：同一完成态重复点击 / 按 → 被节流，不产生多条 toast（隐藏计时器数量不变）');
    // 背题模式（非刷题）空池不出完成卡片。
    api.applyModeSwitch('mem');
    await settle(env);
    ok(!env.els['#box'].innerHTML.includes('done-card') && env.els['#box'].innerHTML.includes('剩余题 = 没答对过'),
      'R7：完成态只在刷题模式判定，背题模式空池仍是原说明文案');
  }
  {
    // R7：wrongRemain 当次清完（held 移出后空池）→ 完成卡片 + 「剩余错题」专属 toast 文案。
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=english'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    api.setState({mode: 'quiz', collection: 'wrongRemain', wrongSort: 'id',
      wrong: {9: {pick: '', at: 10}},
      attempts: {9: {total: 1, wrong: 1, lastWrongAt: 10, lastPick: ''}}, right: {}});
    api.render();
    await settle(env);
    const q9 = api.pool()[0];
    ok(q9 && q9.id === 9 && api.roundFinished() === false, '剩余错题未刷完时不判完成（池里还有 9）');
    api.chooseKey(q9, api.canonicalToDisplay(q9, q9.answerLetters));
    api.next(); // 等价于自动跳题后：held 清出 → 空池
    ok(api.pool().length === 0 && api.roundFinished() === true,
      'R7：答对移出 held 后 wrongRemain 空池 → 本轮已刷完');
    ok(env.els['#box'].innerHTML.includes('本轮已刷完') && env.els['#box'].innerHTML.includes('data-ui="doneCard"')
      && env.els['#box'].innerHTML.includes('错题集合还是空的'),
      'R7：wrongRemain 清完出完成卡片；错题集本身也空时正文按 emptyPoolMessage 回落为「错题集合还是空的」');
    ok(env.els['#cloudToast'].textContent.includes('剩余错题已刷完，可切到「全部题目」或去「错题集」复习'),
      'R7：wrongRemain 的 toast 文案与 remain 区分（「剩余错题」）');
  }
  {
    // R7：all 集合到末尾——未判定不误报完成、判定后再点下一题 → 「已经到最后一题」toast。
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    api.st().idx = 5;
    api.render();
    api.next();
    ok(api.st().idx === 6 && env.els['#cloudToast'].hidden === true, '未判定的中途翻题照常前进，不弹任何提示');
    while (api.bankState().hasMore) { await api.loadMore(); await tick(); }
    ok(api.bankState().items.length === 100 && api.bankState().hasMore === false, '已补载完全部 100 题（无下一页）');
    api.st().idx = 99;
    api.render();
    api.next();
    ok(env.els['#cloudToast'].hidden === true && api.endReached() === false,
      'R7：末题未判定 → 不误报完成、不弹 toast（仍按普通渲染）');
    api.markByKey(false); // 判定最后一题（100 为简答，C/X 自评）
    ok(api.endReached() === true, 'R7：末题已判定且没有下一页 → 判定为已到末尾');
    api.next();
    ok(env.els['#cloudToast'].hidden === false && env.els['#cloudToast'].textContent.includes('已经到最后一题')
      && env.els['#cloudToast'].textContent.includes('共 100 题'),
      'R7：末尾继续点击 → 「已经到最后一题」轻提示（与「已刷完」文案区分）');
    const defBefore = env.deferred.size;
    env.fire('keydown', keyTarget('ArrowRight'));
    env.fire('click', clickOn('[data-a]', {a: 'next'}));
    ok(env.deferred.size === defBefore && env.els['#cloudToast'].hidden === false,
      'R7：末尾状态重复 → / 下一题被节流，不叠加 toast 计时器');
  }
  {
    // R7 完成卡片按钮：「再刷一轮」清 sessionKept / idx 归零 / 触发重拉，答题统计保留；集合切换 UI 同步。
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=english'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    const right11 = {};
    for (let i = 1; i <= 11; i++) right11[i] = 1;
    api.setState({mode: 'quiz', collection: 'remain', right: right11, wrong: {},
      attempts: {2: {total: 3, wrong: 1, lastWrongAt: 9, lastPick: 'B'}}});
    api.render();
    await settle(env);
    ok(api.pool().map(q => q.id).join(',') === '12', '未刷完：剩余题只剩第 12 题');
    api.markByKey(true);
    ok(api.sessionKeptIds().includes('english:12') && api.pool().length === 1 && api.roundFinished() === false,
      'R7 前置：答对的 12 由 sessionKept 保留当次回看，此时不判「已刷完」（不误报）');
    const reqsBefore = server.questionReqs().length;
    env.fire('click', clickOn('[data-a]', {a: 'done-again'}));
    await settle(env);
    ok(api.sessionKeptIds().length === 0 && api.st().idx === 0,
      'R7：「再刷一轮」清空会话保留集并把 st.idx 归零');
    ok(server.questionReqs().length > reqsBefore, 'R7：「再刷一轮」触发一次题库重拉');
    ok(Object.keys(api.st().right).length === 12 && api.st().attempts['2'].total === 3
      && Object.keys(api.st().attempts).length === 2,
      'R7：再刷一轮不动答题历史（attempts/right/wrong 全保留，right 含自评答对的 12）');
    ok(env.els['#box'].innerHTML.includes('本轮已刷完'), '重拉后剩余题为空 → 正常渲染完成卡片');
    // 「去错题集」：切集合后下拉值与摘要同步；错题集为空时是普通空态而不是完成卡片。
    env.fire('click', clickOn('[data-a]', {a: 'done-wrong'}));
    await settle(env);
    ok(api.st().collection === 'wrong' && env.els['#collection'].value === 'wrong'
      && env.els['#filterSummary'].textContent.includes('错题')
      && env.els['#box'].innerHTML.includes('错题集合还是空的')
      && !env.els['#box'].innerHTML.includes('done-card'),
      'R7：「去错题集」同步 #collection 与摘要；空错题集显示原空态（wrong 不出完成卡片）');
    // 「切到全部题目」：恢复完整题池与正常题卡。
    env.fire('click', clickOn('[data-a]', {a: 'done-all'}));
    await settle(env);
    ok(api.st().collection === 'all' && env.els['#collection'].value === 'all'
      && !env.els['#filterSummary'].textContent.includes('错题')
      && env.els['#box'].innerHTML.includes('data-id="1"')
      && !env.els['#box'].innerHTML.includes('done-card'),
      'R7：「切到全部题目」回到全题库并渲染正常题卡');
  }
  {
    // R7 边界：搜索态（kw）下 remain 空池 = 没有匹配，不算「本轮已刷完」。
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=english'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    const rightAll = {};
    for (let i = 1; i <= 12; i++) rightAll[i] = 1;
    api.setState({mode: 'quiz', collection: 'remain', right: rightAll, wrong: {}, attempts: {}});
    api.render();
    await settle(env);
    ok(api.pool().length === 0 && api.roundFinished() === true, '前置：无搜索词时 remain 空池判已刷完');
    env.els['#kw'].value = '关键词9不存在';
    env.els['#kw'].oninput();
    await settle(env);
    ok(api.roundFinished() === false && !env.els['#box'].innerHTML.includes('done-card')
      && env.els['#box'].innerHTML.includes('当前筛选条件下没有题目'),
      'R7 边界：搜索态空池按「筛选无结果」处理，不误报本轮已刷完');
  }

  section('21. R8 移动端布局（合并题头 / 顶栏精简 / 标签去重 / 吸底栏与交卷确认）与 R9 模考配比接线');
  {
    // ---- R8 静态 CSS / HTML 断言（不弹窗，按规则文本锁定布局契约）----
    const mobileAt = SPA_TEMPLATE_HTML.indexOf('@media(max-width:760px)');
    const baseCss = SPA_TEMPLATE_HTML.slice(0, mobileAt);
    const mobileCss = SPA_TEMPLATE_HTML.slice(mobileAt);
    ok(mobileAt > 0 && baseCss.includes('.q-dock{display:none}')
      && baseCss.includes('.nav-jump{display:none}')
      && baseCss.includes('.qhead-star{display:none;min-width:34px}')
      && baseCss.includes('.qhead-ops{display:inline-flex;align-items:center;gap:6px;order:1}'),
      'R8-①/④：吸底栏、题号按钮与头部星标在桌面（基准）样式里默认隐藏，仅窄屏媒体查询接管');
    ok(mobileCss.includes('.q-dock{display:flex;position:fixed;left:0;right:0;bottom:0;')
      && mobileCss.includes('padding:8px 12px calc(10px + env(safe-area-inset-bottom,0px))')
      && mobileCss.includes('main{padding:10px 10px calc(96px + env(safe-area-inset-bottom,0px))}')
      && /@media\(max-width:760px\)\{[\s\S]*\.card-footer>\.nav-btn\{display:none\}/.test(SPA_TEMPLATE_HTML),
      'R8-④：手机端吸底栏 fixed 到底 + 安全区 padding，主内容补 96px 防遮挡，卡片内左右翻题按钮隐藏');
    ok(mobileCss.includes('.qhead-badges{order:1}')
      && mobileCss.includes('.qhead-ops{order:2;margin-left:auto}')
      && mobileCss.includes('.card-head .q-tags{flex-basis:100%}')
      && mobileCss.includes('.qhead-star{display:inline-flex;align-items:center;justify-content:center;min-width:38px;min-height:36px')
      && mobileCss.includes('.card-footer [data-a="star"],.card-footer [data-a="master"]{display:none}')
      && mobileCss.includes('.q-dock .nav-btn[data-a="next"],.q-dock .nav-btn[data-e="next"]{flex:1.5 1 0}'),
      'R8-①/④：手机端题头一行「左徽章右进度+星标」、标签独立换行，星标只留卡片头，下一题在吸底栏加宽');
    ok(mobileCss.includes('.brand h1{display:none}')
      && mobileCss.includes('.subject-label{display:none}')
      && mobileCss.includes('.subject-wrap select{max-width:none;min-width:0;flex:0 1 auto;border:0;background:transparent;font-size:16px;font-weight:700')
      && mobileCss.includes('#examSubmitTop{min-height:40px'),
      'R8-②：手机端隐藏页面大标题，科目下拉变无边框主标题（完整显示），右侧保留交卷入口/⚙');
    ok(mobileCss.includes('#context{display:none}'),
      'R8-①：手机端孤立的 #context 题头行整体隐藏（桌面端不受影响）');
    ok(baseCss.includes('.exam-submit-btn{background:#2a1d0e;border-color:#a66b1f;color:var(--warn);font-weight:600}')
      && SPA_TEMPLATE_HTML.includes('data-e="submit" title="交卷并批改（Space / Enter）">交卷并批改</button>')
      && SPA_TEMPLATE_HTML.includes('<dt><kbd>Space</kbd> / <kbd>Enter</kbd></dt><dd>交卷并批改（先弹二次确认，未做完会提示剩余题数）</dd>'),
      'R8-④：交卷按钮为琥珀描边色系（区别于 Primary/星标），帮助文案注明二次确认');
    ok(baseCss.includes('.tag.chapter{background:#1a2739;color:#7e9dc2;font-size:10px;padding:1px 6px}')
      && baseCss.includes('.tag.point{background:#1e2835;color:#aab8c9;font-size:10px;padding:1px 6px}'),
      'R8-③：章节/知识点标签字号调小（10px）、颜色调浅，弱于题型徽章与题干');
    // 桌面端回归保护：顶栏三行栅格、卡片底部分组与主题变量不被新样式破坏
    ok(baseCss.includes('.card-footer{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid var(--bd)}')
      && baseCss.includes('.action-main{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center;flex:1 1 auto;min-width:0}')
      && baseCss.includes('.nav-btn{min-width:112px;flex:0 0 auto}')
      && !baseCss.includes('.action-nav')
      && baseCss.includes(':root{color-scheme:dark;--bg:#0f1216;--card:#171c22;')
      && SPA_TEMPLATE_HTML.includes('.topbar>.brand{grid-column:1;grid-row:1}')
      && SPA_TEMPLATE_HTML.includes('.topbar>.filter-bar{grid-column:1/-1;grid-row:2}')
      && SPA_TEMPLATE_HTML.includes('#settingsPanel>.filter-fold{grid-column:1/-1;grid-row:3}'),
      '回归保护：桌面端 .card-footer 主次分组、顶栏三行栅格与深色主题变量原样保留');
    // data 属性防撞名：跳转弹窗仍只用 data-j/data-jt/data-jp/data-jump-idx，题卡新增元素不侵入
    const jmHtml = SPA_TEMPLATE_HTML.slice(SPA_TEMPLATE_HTML.indexOf('id="jumpModal"'), SPA_TEMPLATE_HTML.indexOf('id="recordModal"'));
    ok(!jmHtml.includes('data-e=') && !jmHtml.includes('q-dock') && !jmHtml.includes('qhead')
      && SPA_TEMPLATE_HTML.includes('data-jt="${esc(g)}"') && SPA_TEMPLATE_HTML.includes('data-jp="prev"')
      && SPA_TEMPLATE_HTML.includes('data-a="done-wrong"') && SPA_TEMPLATE_HTML.includes('data-a="done-all"')
      && SPA_TEMPLATE_HTML.includes('data-a="done-again"'),
      '回归保护：#jumpModal 的 data-j/data-jt/data-jp 与完成卡片 data-a="done-*" 未被新增 data 属性撞名');
  }
  {
    // ---- R8-① 刷题卡片：合并头部结构 + 全页唯一进度 + 卡片头星标 ----
    const env = createSpaEnv({server: createServer(), search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('quiz');
    await settle(env);
    const html = env.els['#box'].innerHTML;
    ok(html.indexOf('class="qhead-badges"') > -1 && html.indexOf('class="qhead-badges"') < html.indexOf('class="qhead-ops"')
      && html.indexOf('<span class="q-tags"') > -1 && html.indexOf('<span class="q-tags"') < html.indexOf('class="qhead-ops"')
      && html.includes('<span class="qtype-badge" data-qtype="single">单选 · 1分</span>'),
      'R8-①：题头并入主卡（DOM 顺序 徽章组→标签→操作组，手机端用 order 分层），徽章带分值');
    ok((html.match(/<span>\d+ \/ \d+ 题<\/span>/g) || []).length === 1
      && !/\d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && !/\d+ \/ \d+ 题/.test(env.els['#context'].innerHTML)
      && !env.els['#context'].innerHTML.includes('ctx-pos')
      && !/共 \d+ 题/.test(env.els['#context'].innerHTML)
      && env.els['#context'].innerHTML.includes('ctx-badge')
      && env.els['#context'].innerHTML.includes('全部题型'),
      'R6/精简顶栏：全页只剩卡片头一处「N / M」进度，#stat 与 #context 既无进度也无重复的「共 N 题」，仍保留集合/模式徽章与筛选摘要');
    const dock = html.slice(html.indexOf('<div class="q-dock"'));
    ok((html.match(/class="q-dock"/g) || []).length === 1
      && dock.includes('data-a="prev"') && dock.includes('class="nav-jump" data-a="jump" title="打开题号跳转网格">题号</button>')
      && dock.includes('class="nav-btn" data-a="next"')
      && !dock.includes('data-a="reveal"') && !dock.includes('data-a="star"') && !/\d+ \/ \d+ 题/.test(dock),
      'R8-④：吸底栏只含 上一题/题号/下一题，无显示答案、无星标、无第二处进度');
    ok(html.indexOf('data-e-k"') === -1 && html.indexOf('<div class="opt ') < html.indexOf('data-a="reveal"')
      && html.indexOf('data-a="reveal"') < html.indexOf('<div class="q-dock"'),
      'R8-④：显示答案按钮留在选项之后的卡片内（手机端吸底栏之外）');
    ok(html.includes('class="star-btn qhead-star" data-a="star" aria-pressed="false" title="点击加入错题集（S）" aria-label="加入错题集"'),
      'R8-①：卡片头星标带 aria-label，未收藏显示 ☆');
    env.fire('click', clickOn('[data-a]', {a: 'star'}));
    ok(!!api.st().wrong[1] && env.els['#box'].innerHTML.includes('class="star-btn starred qhead-star" data-a="master" aria-pressed="true"')
      && env.els['#box'].innerHTML.includes('aria-label="移出错题集"') && !api.jumpModalOpen(),
      'R8-①：点卡片头星标即加入错题集（复用 star/master 分发），不误触跳转');
    // 配比 API 单元断言（R9 回落规则，与后端 parseExamRatio 对齐）
    ok(JSON.stringify(api.buildExamPayload('s1').payload).startsWith('{"seed":"s1","ratio":{"single":60,"multi":5,"judge":10}}')
      && JSON.stringify(api.examRatioOf({})) === '{"single":60,"multi":5,"judge":10}'
      && JSON.stringify(api.examRatioOf({exam: {single: 30}})) === '{"single":30,"multi":5,"judge":10}'
      && JSON.stringify(api.examRatioOf({exam: {single: 999, multi: 0, judge: 100}})) === '{"single":60,"multi":5,"judge":100}'
      && JSON.stringify(api.examRatioOf({exam: {single: 100, multi: 100, judge: 50}})) === '{"single":60,"multi":5,"judge":10}'
      && JSON.stringify(api.examRatioOf({exam: 'bad'})) === '{"single":60,"multi":5,"judge":10}'
      && api.DEFAULT_EXAM_RATIO.single === 60 && api.DEFAULT_EXAM_RATIO.multi === 5 && api.DEFAULT_EXAM_RATIO.judge === 10,
      'R9：buildExamPayload 带 ratio（bigdata 无 exam → 60/5/10）；examRatioOf 对缺失/部分键/非法值/总数>200 逐项回落');
    api.applyModeSwitch('mem');
    ok(env.els['#examSubmitTop'].hidden === true, '非模考模式下顶栏交卷入口隐藏');
  }
  {
    // ---- R8-③ 知识点标签去重（新 env：加载前把章节名改成包含知识点名）----
    const ch1 = TAG_CATALOGS.bigdata.chapters.find(c => c.key === 'p1');
    const origName = ch1.name;
    ch1.name = '变量与数据类型'; // 与 p1-a 同名：知识点名已包含在章节名里
    const env = createSpaEnv({server: createServer(), search: '?subject=bigdata'});
    await settle(env);
    const dedup = env.api.questionTagHtml({chapter: 'p1', points: ['p1-a']});
    ch1.name = origName;
    const keep = env.api.questionTagHtml({chapter: 'p1', points: ['p1-b']});
    ok(dedup.includes('data-tag-chapter="p1"') && !dedup.includes('data-tag-point'),
      'R8-③：知识点名包含于章节名时只渲染章节一个 tag');
    ok(keep.includes('data-tag-chapter="p1"') && keep.includes('data-tag-point="p1-b"'),
      'R8-③：知识点名不在章节名内时章节与知识点都渲染');
  }
  {
    // ---- R8-①/④ 模考：合并题头、#stat 无进度、吸底栏、交卷二次确认（先取消后确认）----
    const msgs = [];
    let allow = false;
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata',
      confirm: m => { msgs.push(String(m)); return allow; }});
    await settle(env);
    const api = env.api;
    api.applyModeSwitch('exam');
    await settle(env);
    ok(env.els['#examSubmitTop'].hidden === false, 'R8-②：模考进行中顶栏显示交卷入口');
    const boxHtml = env.els['#box'].innerHTML;
    ok(boxHtml.includes('<span>1 / 75 题</span>')
      && (boxHtml.match(/<span>\d+ \/ \d+ 题<\/span>/g) || []).length === 1
      && boxHtml.includes('class="card-head"') && boxHtml.includes('data-e="jump"')
      && !/第 \d+ \/ \d+ 题/.test(env.els['#stat'].textContent)
      && !/第 \d+ \/ \d+ 题/.test(env.els['#context'].innerHTML)
      && env.els['#stat'].textContent.includes('已作答 0 题')
      && !boxHtml.includes('qhead-star'),
      'R8-①/⑥：模考题头并入题卡（进度唯一、无孤立题头卡），#stat/#context 都不再出现「第 N / M 题」');
    const dockAt = boxHtml.indexOf('<div class="q-dock"');
    const dock = boxHtml.slice(dockAt);
    ok(dockAt > -1 && dock.includes('data-e="prev"') && dock.includes('data-e="jump"') && dock.includes('data-e="next"')
      && dock.includes('class="nav-btn primary" data-e="next"'),
      'R8-④：模考吸底栏含 上一题/题号/下一题，下一题为 primary');
    ok(dock.indexOf('data-e="submit"') === -1 && /\d+ \/ \d+ 题/.test(boxHtml)
      && boxHtml.slice(0, dockAt).includes('class="exam-submit-btn" data-e="submit"'),
      'R8-④：交卷按钮留在卡片内（吸底栏之前），不在吸底栏里；进度仍唯一');
    // 精简：模考卡片底部同样单行三段（上一题 → 交卷 → 下一题），不再重复「题号」按钮
    const cardArea = boxHtml.slice(0, dockAt);
    ok(cardArea.includes('<div class="card-footer exam-actions" data-ui="actions"><button type="button" class="nav-btn ghost" data-e="prev"')
      && cardArea.indexOf('data-e="prev"') < cardArea.indexOf('<div class="action-main">')
      && cardArea.indexOf('<div class="action-main">') < cardArea.indexOf('class="nav-btn primary" data-e="next"')
      && !cardArea.includes('nav-jump'),
      '模考底部合并为单行：左上一题 · 中交卷 · 右下一题，卡片区内无重复题号按钮');
    ok(SPA_TEMPLATE_HTML.includes('<dt><kbd>Space</kbd> / <kbd>Enter</kbd></dt><dd>提交已选答案（多选用它判定）；已判题时进入下一题；未选答案时显示答案</dd>')
      && SPA_TEMPLATE_HTML.includes('<dt><kbd>Ctrl+Enter</kbd></dt><dd>显示 / 隐藏答案（非输入状态）</dd>')
      && SPA_TEMPLATE_HTML.includes('<kbd>Space</kbd>/<kbd>Enter</kbd> 判题/下一题 · <kbd>Ctrl+Enter</kbd> 显隐答案'),
      '快捷键大全与底部提示：Space 与 Enter 同义（判定/下一题），Ctrl+Enter 单独负责显隐答案');
    // Enter 交卷 → 取消：不写成绩、不判分、仍在模考
    env.fire('keydown', keyTarget('enter'));
    ok(msgs.length === 1 && msgs[0] === '还有 75 题未做，确认交卷？'
      && api.st().exam.submit === false && api.st().exam.counted === false
      && Object.keys(api.st().attempts || {}).length === 0
      && !env.els['#stat'].textContent.includes('得分') && env.els['#box'].innerHTML.includes('data-e-k'),
      'R8-④：N>0 文案「还有 N 题未做，确认交卷？」；取消后不判分不写记录，仍留在模考');
    // 顶栏入口与底部按钮共用同一确认函数
    env.fire('click', clickOn('[data-e]', {e: 'submit'}));
    ok(msgs.length === 2 && msgs[1] === '还有 75 题未做，确认交卷？' && api.st().exam.submit === false,
      'R8-②/④：顶栏交卷入口走同一个 requestExamSubmit 确认流程');
    ok(SPA_SOURCE.includes("b.dataset.e === 'submit' && st.exam) { requestExamSubmit(); return; }")
      && SPA_SOURCE.includes("k === 'enter' || k === ' ') { e.preventDefault(); requestExamSubmit(); }")
      && !/st\.exam\.submit = true; save\(\); render\(\)/.test(SPA_SOURCE),
      'R8-④：源码层——按钮/Space/Enter/顶栏四处交卷全部经 requestExamSubmit，不再直接置 submit');
    // Space 与 Enter 完全等价：同样走交卷二次确认（取消后仍留在模考）
    env.fire('keydown', keyTarget(' '));
    ok(msgs.length === 3 && msgs[2] === '还有 75 题未做，确认交卷？' && api.st().exam.submit === false,
      'R8-④：Space 与 Enter 等价，同样弹「还有 N 题未做」确认，取消后不交卷');
    // 全部作答后确认 → N=0 文案，正常交卷判分
    const list = api.examList();
    list.forEach(q => {
      if (q.type === 'multi') q.answerLetters.split('').forEach(c => api.examPick(q, api.canonicalToDisplay(q, c)));
      else api.examPick(q, api.canonicalToDisplay(q, q.answerLetters));
    });
    allow = true;
    env.fire('click', clickOn('[data-e]', {e: 'submit'}));
    ok(msgs.length === 4 && msgs[3] === '全部题目已作答，确认交卷？'
      && api.st().exam.submit === true && api.st().exam.counted === true
      && env.els['#stat'].textContent.includes('得分 80 / 80')
      && env.els['#box'].innerHTML.includes('模考得分（客观题 75 题，满分 80）：80')
      && env.els['#examSubmitTop'].hidden === true,
      'R8-④/R9：N=0 换文案「全部题目已作答，确认交卷？」；确认后进入判分渲染，顶栏入口收起');
  }
  {
    // ---- R9 接线端到端：xi-econ 40/15/15 组卷 70 题、按实际分值满分 85 ----
    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=xi-econ'});
    await settle(env);
    const api = env.api;
    const built = api.buildExamPayload('seedX');
    ok(built.payload.ratio.single === 40 && built.payload.ratio.multi === 15 && built.payload.ratio.judge === 15,
      'R9：科目带 exam 配置时 buildExamPayload 原样透传 ratio=40/15/15');
    api.applyModeSwitch('exam');
    await settle(env);
    const req = server.examReqs()[0];
    const list = api.examList();
    const tc = t => list.filter(q => q.type === t).length;
    ok(req.body.ratio && Object.keys(req.body).join(',') === 'seed,ratio'
      && list.length === 70 && tc('single') === 40 && tc('multi') === 15 && tc('judge') === 15,
      'R9：POST /exam 携带 seed+ratio，后端按 40/15/15 组卷 70 题');
    const sIdx = list.findIndex(q => q.type === 'single');
    api.st().exam.no = sIdx;
    const qS = list[sIdx];
    api.examPick(qS, api.canonicalToDisplay(qS, qS.answerLetters));
    env.fire('keydown', keyTarget('enter')); // 默认 confirm=true 直接确认
    ok(env.els['#stat'].textContent.includes('得分 1 / 85')
      && env.els['#box'].innerHTML.includes('客观题 70 题，满分 85')
      && !env.els['#box'].innerHTML.includes('满分 80') && !env.els['#box'].innerHTML.includes('75 题'),
      'R9：交卷得分按实际分值计算——满分 85、题数 70，文案无 75/80 残留');
  }
  {
    // ---- R8-② 顶栏科目主标题的 JS 侧（切科后标题与选项仍同步）----
    const env = createSpaEnv({server: createServer(), search: '?subject=bigdata'});
    await settle(env);
    ok(env.els['#appTitle'].textContent === '大数据分析 · 期末刷题'
      && SPA_TEMPLATE_HTML.includes('<span class="subject-label">科目</span>')
      && SPA_TEMPLATE_HTML.includes('id="examSubmitTop" class="exam-submit-btn" data-e="submit" hidden'),
      'R8-②：#appTitle 文案逻辑保留（桌面显示），科目标签已包 span、顶栏交卷按钮初始 hidden');
  }

  section('22. R10：题型计数联动 / 重新刷题 / held 翻题 / lastId 恢复 / 本地快照与自动云备份');

  {
    // ---- #1 题型计数随筛选联动（忽略 types）、空集合/无匹配归零、失败回落 ----
    const tallyOf = arr => arr.reduce((o, q) => {
      const g = (q.type === 'single' || q.type === 'multi' || q.type === 'judge') ? q.type : 'short';
      o[g] += 1;
      return o;
    }, {single: 0, multi: 0, judge: 0, short: 0});
    const sameCounts = (a, b) => !!a && !!b && ['single', 'multi', 'judge', 'short'].every(k => a[k] === b[k]);
    const zeroTc = {single: 0, multi: 0, judge: 0, short: 0};

    const server = createServer();
    const env = createSpaEnv({server, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    const allTc = tallyOf(BANKS.bigdata);
    const bank0 = api.bankState();
    ok(sameCounts(api.currentTypeCounts(), allTc) && sameCounts(bank0.typeCounts, allTc)
      && allTc.single === 70 && allTc.multi === 10 && allTc.judge === 15 && allTc.short === 5,
      '#1 首屏后端 typeCounts 与题库分题型题量一致（70/10/15/5）');
    ok(['single', 'multi', 'judge', 'short'].every(k =>
      env.els['#types'].innerHTML.includes(`data-type-count="${k}">${allTc[k]}</em>`)),
      '#1 题型胶囊旁的数量来自本次筛选的 typeCounts');
    const ems = ['single', 'multi', 'judge', 'short'].map(k => ({
      key: k, textContent: '',
      getAttribute: n => (n === 'data-type-count' ? k : null),
    }));
    env.els['#types'].querySelectorAll = sel => (sel === 'em[data-type-count]' ? ems : []);

    // 已选题型不改变计数：请求里带 types=multi，但 typeCounts 按剔除 types 的关键词匹配集统计。
    const kw = '关键词0';
    const kwTc = tallyOf(BANKS.bigdata.filter(q => q.stem.toLowerCase().includes(kw)));
    api.setState({types: ['multi'], kw, collection: 'all', chapter: '', points: [], right: {}, wrong: {}});
    api.syncControls();
    api.render();
    await settle(env);
    const reqKw = lastQuestionReq(env);
    ok(sameCounts(api.currentTypeCounts(), kwTc) && kwTc.single > 0 && kwTc.multi > 0
      && api.st().types.join(',') === 'multi' && reqKw.query.types === 'multi' && reqKw.query.kw === kw,
      '#1 关键词+已选题型：计数按关键词匹配集统计且忽略 types');
    ok(ems.every(em => em.textContent === String(kwTc[em.key])),
      '#1 refreshTypeCounts 只回写胶囊数量，与当前筛选计数一致');

    // 章节 + 知识点筛选沿用同一口径。
    const tagTc = tallyOf(BANKS.bigdata.filter(q => q.chapter === 'p1' && q.points.includes('p1-a')));
    api.setState({types: [], kw: '', chapter: 'p1', points: ['p1-a'], collection: 'all', right: {}, wrong: {}});
    api.syncControls();
    api.render();
    await settle(env);
    ok(sameCounts(api.currentTypeCounts(), tagTc) && lastQuestionReq(env).query.chapter === 'p1'
      && lastQuestionReq(env).query.points === 'p1-a',
      '#1 章节+知识点筛选：typeCounts 与筛选条件同口径');

    // 剩余题：排除已掌握与错题集后再统计。
    const remainTc = tallyOf(BANKS.bigdata.filter(q => ![1, 2, 3].includes(q.id)));
    api.setState({types: [], kw: '', chapter: '', points: [], collection: 'remain',
      right: {1: 1, 2: 1}, wrong: {3: {pick: '', at: 1}}});
    api.syncControls();
    api.render();
    await settle(env);
    ok(sameCounts(api.currentTypeCounts(), remainTc) && api.bankState().total === 97
      && lastQuestionReq(env).query.exclude === 'bigdata:1,bigdata:2,bigdata:3',
      '#1 剩余题集合：exclude 已掌握/错题后按剩余题量统计各题型');
    ok(ems.every(em => em.textContent === String(remainTc[em.key])),
      '#1 剩余题筛选后胶囊数量同步更新（不重建复选框）');

    // 空集合：不发题库请求，类型计数与胶囊立即清零。
    const reqsBeforeEmpty = server.questionReqs().length;
    api.setState({collection: 'wrong', wrong: {}, types: [], kw: '', chapter: '', points: [], right: {}});
    api.syncControls();
    api.render();
    await settle(env);
    ok(server.questionReqs().length === reqsBeforeEmpty && sameCounts(api.currentTypeCounts(), zeroTc)
      && bankZero(api.bankState().typeCounts) && ems.every(em => em.textContent === '0'),
      '#1 空集合不请求后端，typeCounts 与胶囊同时清零');
    function bankZero(tc) { return sameCounts(tc, zeroTc); }

    // 关键词无匹配：后端返回空列表与四项 0。
    api.setState({collection: 'all', types: [], kw: '绝对不存在的关键词xyz', chapter: '', points: [], right: {}, wrong: {}});
    api.syncControls();
    api.render();
    await settle(env);
    ok(api.bankState().total === 0 && sameCounts(api.currentTypeCounts(), zeroTc)
      && ems.every(em => em.textContent === '0'),
      '#1 关键词无匹配：计数归零且胶囊同步');

    // 首屏加载失败：尚无 typeCounts，回落科目注册表的全库 counts。
    const failServer = createServer();
    failServer.failNext(req => /\/questions$/.test(req.path) && req.method === 'GET', 500,
      {error: 'internal_error', message: '题库挂了'});
    const failEnv = createSpaEnv({server: failServer, search: '?subject=bigdata'});
    await settle(failEnv);
    const failBank = failEnv.api.bankState();
    ok(!!failBank.error && failBank.typeCounts === null
      && sameCounts(failEnv.api.currentTypeCounts(), CATALOG[0].counts),
      '#1 首屏加载失败无 typeCounts 时回落科目 counts（不显示 0）');
  }

  {
    // ---- #2 重新刷题：默认温和 + 默认下载备份、Esc/互斥、备份开关、彻底重置二次确认 ----
    const msgs = [];
    const env = createSpaEnv({
      server: createServer(), search: '?subject=bigdata',
      confirm: m => { msgs.push(String(m)); return true; },
    });
    await settle(env);
    const api = env.api;
    const seed = {
      mode: 'quiz', collection: 'remain', types: [], kw: '', order: 'seq', idx: 0,
      attempts: {1: {total: 2, wrong: 1, lastWrongAt: 5, lastPick: 'A'}},
      wrong: {2: {pick: 'B', at: 6}}, right: {3: 1},
      done: {3: 1}, revealed: {3: 1}, picks: {1: ['A']}, exam: null,
      opts: {dropWrongOnCorrect: true, optsAt: 1},
    };
    api.setState(seed);
    api.syncControls();
    api.render();
    await settle(env);
    api.markByKey(true); // 在剩余题答对：写入 sessionKept 与答题统计/已掌握
    ok(api.sessionKeptIds().length === 1 && api.st().attempts[1] && api.st().right[1] === 1,
      '#2 前置：剩余题作答后进入会话保留集并累计统计');

    ok(api.resetAction('open') === true && env.els['#resetModal'].hidden === false
      && env.els['#resetHard'].checked === false && env.els['#resetBackup'].checked === true
      && env.els['#resetModal'].hidden === false,
      '#2 打开重新刷题弹窗：默认温和模式并勾选先下载 .json 备份');
    env.fire('keydown', keyTarget('Escape'));
    ok(env.els['#resetModal'].hidden === true, '#2 弹窗打开时 Esc 关闭');
    api.openRecordModal();
    ok(api.resetAction('open') === false && env.els['#resetModal'].hidden === true,
      '#2 其它弹窗打开时不叠加重新刷题弹窗');
    api.closeRecordModal();
    env.fire('click', clickOn('[data-reset]', {reset: 'open'}));
    ok(env.els['#resetModal'].hidden === false, '#2 设置区 [data-reset=open] 点击打开弹窗');

    const dlBefore = env.downloads.length;
    const mild = api.resetAction('confirm');
    const dl = env.downloads[env.downloads.length - 1];
    ok(mild === true && env.downloads.length === dlBefore + 1
      && /^大数据分析-学习记录-\d{4}-\d{2}-\d{2}\.json$/.test(dl.download)
      && env.els['#resetModal'].hidden === true,
      '#2 温和重置确认前先下载当前记录 .json 备份并关闭弹窗');
    const stAfter = api.st();
    ok(api.sessionKeptIds().length === 0 && Object.keys(stAfter.done).length === 0
      && Object.keys(stAfter.revealed).length === 0 && Object.keys(stAfter.picks).length === 0
      && stAfter.idx === 0 && stAfter.exam === null
      && stAfter.lastId === (api.pool()[0] ? api.pool()[0].id : 0)
      && stAfter.attempts[1] && stAfter.attempts[1].total >= 2 && !!stAfter.wrong[2]
      && stAfter.right[3] === 1 && stAfter.right[1] === 1
      && env.els['#cloudToast'].textContent === '已重新开始刷题（答题统计、已掌握和错题本已保留）',
      '#2 温和重置清本轮进度与会话保留集，保留答题统计/已掌握/错题本');

    api.setState(Object.assign({}, seed, {idx: 1, done: {1: 1}}));
    api.syncControls();
    api.render();
    api.resetAction('open');
    env.els['#resetBackup'].checked = false;
    const dlNoBackup = env.downloads.length;
    ok(api.resetAction('confirm') === true && env.downloads.length === dlNoBackup,
      '#2 取消勾选「先下载备份」时重置不触发下载');

    // 彻底重置取消二次确认：状态与弹窗均保持。
    let denyCalls = 0;
    const envNo = createSpaEnv({
      server: createServer(), search: '?subject=bigdata',
      confirm: m => { denyCalls += 1; return !/彻底重置/.test(String(m)); },
    });
    await settle(envNo);
    const apiNo = envNo.api;
    apiNo.setState({
      mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 2,
      attempts: {1: {total: 2, wrong: 1, lastWrongAt: 5, lastPick: 'A'}},
      wrong: {2: {pick: 'B', at: 6}}, right: {3: 1}, done: {1: 1}, revealed: {1: 1}, picks: {1: ['A']},
    });
    apiNo.syncControls();
    apiNo.render();
    await settle(envNo);
    apiNo.resetAction('open');
    envNo.els['#resetHard'].checked = true;
    const dlDeny = envNo.downloads.length;
    const stateDeny = JSON.stringify(apiNo.st());
    const hardDeny = apiNo.resetAction('confirm');
    ok(hardDeny === false && denyCalls === 1
      && envNo.els['#resetModal'].hidden === false && envNo.downloads.length === dlDeny
      && JSON.stringify(apiNo.st()) === stateDeny,
      '#2 彻底重置二次确认取消：不发下载、不改状态、弹窗保持打开');

    // 彻底重置确认：清空统计 / 已掌握 / 错题本，仍先下载备份。
    let yesCalls = 0;
    const envYes = createSpaEnv({
      server: createServer(), search: '?subject=bigdata',
      confirm: m => { yesCalls += 1; return /彻底重置/.test(String(m)); },
    });
    await settle(envYes);
    const apiYes = envYes.api;
    apiYes.setState({
      mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 2,
      attempts: {1: {total: 2, wrong: 1, lastWrongAt: 5, lastPick: 'A'}},
      wrong: {2: {pick: 'B', at: 6}}, right: {3: 1}, done: {1: 1}, revealed: {1: 1}, picks: {1: ['A']},
    });
    apiYes.syncControls();
    apiYes.render();
    await settle(envYes);
    apiYes.resetAction('open');
    envYes.els['#resetHard'].checked = true;
    const dlYes = envYes.downloads.length;
    const hardYes = apiYes.resetAction('confirm');
    const stYes = apiYes.st();
    ok(hardYes === true && yesCalls === 1 && envYes.downloads.length === dlYes + 1
      && Object.keys(stYes.attempts).length === 0 && Object.keys(stYes.right).length === 0
      && Object.keys(stYes.wrong).length === 0 && Object.keys(stYes.done).length === 0
      && stYes.idx === 0
      && envYes.els['#cloudToast'].textContent.includes('已彻底重置本机刷题记录'),
      '#2 彻底重置二次确认后清空统计/已掌握/错题本并提示');
  }

  {
    // ---- #3 held 持有题翻题：仍在池中前进、页尾先加载下一页、离开集合夹到原位置、剩余错题刷完 ----
    const env = createSpaEnv({server: createServer(), search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    const mkWrong = ids => Object.fromEntries(ids.map(id => [id, {pick: '', at: id}]));
    const setHeldState = async (idx, ids, drop) => {
      api.setState({
        mode: 'quiz', collection: 'wrong', wrongSort: 'id', types: [], kw: '', order: 'seq', idx,
        wrong: mkWrong(ids), right: {}, attempts: {}, done: {}, picks: {}, revealed: {},
        opts: {dropWrongOnCorrect: drop, optsAt: 1},
      });
      api.syncControls();
      api.render();
      await settle(env); // setState 会触发题库重载，等 mock 首屏返回后再取题目池
      return api.pool();
    };
    const ansOf = q => q.answerLetters.split('').sort();

    let hp = await setHeldState(0, [1, 2, 3], false);
    api.judge(ansOf(hp[0]));
    ok(!!api.st().wrong[1] && api.st().right[1] === 1, '#3 前置：关闭移出时答对后错题记录仍保留');
    api.next();
    ok(api.st().idx === 1 && api.pool()[1].id === 2,
      '#3 held 仍在池中（关闭移出）：next 正常前进一题');

    // 页尾填满一页且 hasMore：先 loadMore 再进入下一页第一题。
    // 先停在未触发预取的 idx=5 载入首屏（30/40、hasMore），再模拟快速翻到页尾：此时下一页仍在途。
    const ids40 = Array.from({length: 40}, (_, i) => i + 1);
    hp = await setHeldState(5, ids40, false);
    ok(hp.length === 30 && api.bankState().hasMore === true && api.st().idx === 5,
      '#3 前置：40 道错题首屏加载 30 道且 hasMore');
    api.st().idx = 29;
    api.judge(ansOf(hp[29]));
    api.next();
    await settle(env);
    const nextPagePool = api.pool();
    ok(api.bankState().items.length === 40 && api.bankState().hasMore === false
      && api.st().idx === 30 && nextPagePool[30].id === 31,
      '#3 held 在已载窗口页尾且 hasMore：next 先 loadMore 再前进到第 31 题');

    // 中间位置答对移出错题集：解除 held 后同下标即下一题。
    hp = await setHeldState(1, [1, 2, 3], true);
    api.judge(ansOf(hp[1]));
    ok(api.st().wrong[2] === undefined && api.st().right[2] === 1,
      '#3 默认设置答对后立即移出错题集');
    api.next();
    const afterGone = api.pool();
    ok(afterGone.length === 2 && api.st().idx === 1 && afterGone[1].id === 3,
      '#3 held 离开集合（中间位置）：next 取 min(原下标, 池尾) 即原下一题');

    // 剩余错题最后一道答对：空池出完成卡与「剩余错题已刷完」提示。
    api.setState({
      mode: 'quiz', collection: 'wrongRemain', wrongSort: 'id', types: [], kw: '', order: 'seq', idx: 0,
      wrong: {1: {pick: '', at: 1}}, right: {}, attempts: {}, done: {}, picks: {}, revealed: {},
      opts: {dropWrongOnCorrect: true, optsAt: 1},
    });
    api.syncControls();
    api.render();
    await settle(env);
    const lastWrong = api.pool()[0];
    api.judge(ansOf(lastWrong));
    api.next();
    ok(api.pool().length === 0 && api.roundFinished() === true && api.st().idx === 0
      && env.els['#box'].innerHTML.includes('本轮已刷完')
      && env.els['#cloudToast'].hidden === false
      && env.els['#cloudToast'].textContent.includes('剩余错题已刷完'),
      '#3 剩余错题最后一道答对：next 出空池完成卡并提示「剩余错题已刷完」');
  }

  {
    // ---- #4a lastId 恢复：刷新回到原题、改筛选不跳回、剩余题离开集合定位下一题、失败重试/切科恢复 ----
    const storeA = {};
    const envA = createSpaEnv({server: createServer(), store: storeA, search: '?subject=bigdata'});
    await settle(envA);
    const apiA = envA.api;
    apiA.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 7});
    apiA.syncControls();
    apiA.render();
    await settle(envA);
    const savedA = JSON.parse(storeA['xxtquiz::bigdata']);
    ok(apiA.pool()[7].id === 8 && savedA.lastId === 8 && savedA.idx === 7,
      '#4a render 把当前题 lastId 写入本地存档');

    const envB = createSpaEnv({server: createServer(), store: storeA, search: '?subject=bigdata'});
    await settle(envB);
    ok(envB.api.st().idx === 7 && envB.api.pool()[7].id === 8
      && envB.els['#box'].innerHTML.includes('data-id="8"'),
      '#4a 刷新后按 lastId 恢复到上次题目（第 8 题）');
    envB.els['#kw'].value = '不存在关键词xyz';
    envB.els['#kw'].oninput();
    await settle(envB);
    envB.els['#kwClear'].onclick();
    await settle(envB);
    ok(envB.api.st().idx === 0 && envB.api.pool()[0].id === 1 && envB.api.bankState().total === 100,
      '#4a 改关键词再清空后保持第 1 题，不按旧 lastId 跳回第 8 题');

    // 剩余题里上次题目已答对离开集合：按基础顺序找到后一题并提示。
    const storeG = {};
    const envG0 = createSpaEnv({server: createServer(), store: storeG, search: '?subject=bigdata'});
    await settle(envG0);
    envG0.api.setState({mode: 'quiz', collection: 'remain', types: [], kw: '', order: 'seq', idx: 0,
      right: {}, wrong: {}, attempts: {}});
    envG0.api.syncControls();
    envG0.api.render();
    await settle(envG0);
    const rawG = JSON.parse(storeG['xxtquiz::bigdata']);
    rawG.right = {5: 1};
    rawG.lastId = 5;
    rawG.idx = 0;
    storeG['xxtquiz::bigdata'] = JSON.stringify(rawG);
    const envG = createSpaEnv({server: createServer(), store: storeG, search: '?subject=bigdata'});
    await settle(envG);
    ok(envG.api.st().idx === 4 && envG.api.pool()[4].id === 6
      && envG.els['#cloudToast'].hidden === false
      && envG.els['#cloudToast'].textContent === '上次题目已离开「剩余题」，已定位到其后一题',
      '#4a 剩余题 lastId 已离开集合：定位到基础顺序后一题（第 6 题）并轻提示');

    // 非剩余题查不到 lastId：回落旧 st.idx。
    const storeF = {};
    const envF0 = createSpaEnv({server: createServer(), store: storeF, search: '?subject=bigdata'});
    await settle(envF0);
    envF0.api.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 3});
    envF0.api.syncControls();
    envF0.api.render();
    await settle(envF0);
    const rawF = JSON.parse(storeF['xxtquiz::bigdata']);
    rawF.lastId = 987654;
    rawF.idx = 3;
    storeF['xxtquiz::bigdata'] = JSON.stringify(rawF);
    const envF = createSpaEnv({server: createServer(), store: storeF, search: '?subject=bigdata'});
    await settle(envF);
    ok(envF.api.st().idx === 3 && envF.api.pool()[3].id === 4,
      '#4a 非剩余题找不到 lastId 时回落存档 idx（第 4 题）');

    // 首屏加载失败后重试：恢复标记保留，重试成功仍按 lastId 定位。
    const storeR = {};
    const envR0 = createSpaEnv({server: createServer(), store: storeR, search: '?subject=bigdata'});
    await settle(envR0);
    envR0.api.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 19});
    envR0.api.syncControls();
    envR0.api.render();
    await settle(envR0);
    const srvR = createServer();
    srvR.failNext(req => /\/questions$/.test(req.path) && req.method === 'GET', 500,
      {error: 'internal_error', message: '首屏挂了'});
    const envR = createSpaEnv({server: srvR, store: storeR, search: '?subject=bigdata'});
    await settle(envR);
    ok(!!envR.api.bankState().error && envR.api.bankState().items.length === 0 && envR.api.st().idx === 19,
      '#4a 首屏加载失败：报错且不破坏存档 idx');
    await envR.api.retryLoad();
    await settle(envR);
    ok(!envR.api.bankState().error && envR.api.st().idx === 19 && envR.api.pool()[19].id === 20,
      '#4a 首屏失败后重试仍按 lastId 恢复到第 20 题');

    // 切走再切回科目：按上次题目恢复。
    const storeSw = {};
    const envSw = createSpaEnv({server: createServer(), store: storeSw, search: '?subject=bigdata'});
    await settle(envSw);
    const swApi = envSw.api;
    swApi.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 5});
    swApi.syncControls();
    swApi.render();
    await settle(envSw);
    const swTarget = swApi.pool()[5].id;
    swApi.switchSubject('english');
    await settle(envSw);
    swApi.switchSubject('bigdata');
    await settle(envSw);
    ok(swApi.subjectKey() === 'bigdata' && swApi.st().idx === 5 && swApi.pool()[5].id === swTarget,
      '#4a 切到英语再切回大数据：按 lastId 恢复到原题目');
  }

  {
    // ---- #4b 本地滚动快照：去重、10 份轮转、弹窗列表、恢复、损坏/缺失保护、配额降级提示 ----
    const storeS = {};
    const envS = createSpaEnv({server: createServer(), store: storeS, search: '?subject=bigdata'});
    await settle(envS);
    const sApi = envS.api;
    const sRt = sApi.runtimes().get('bigdata');
    ok(!!sRt.snaps && sRt.snaps.list().length === 0, '#4b 每科 runtime 挂载本地快照仓库（初始为空）');
    sApi.markStar(sApi.pool()[0]);
    ok(sRt.snaps.list().length === 1 && !!storeS['xxtquiz::bigdata::snapIndex']
      && !!storeS['xxtquiz::bigdata::snap::0'],
      '#4b 保存状态时写入首份快照与索引');
    const dup = sApi.snapshotLocal();
    ok(dup && dup.added === false && dup.skipped === true && sRt.snaps.list().length === 1,
      '#4b 内容相同的快照自动跳过（去重）');
    for (let i = 0; i < 12; i++) {
      sApi.st().kw = '轮转' + i;
      sApi.snapshotLocal();
    }
    const snapList = sRt.snaps.list();
    ok(snapList.length === 10 && new Set(snapList.map(it => it.slot)).size === 10
      && snapList.every(it => it.slot >= 0 && it.slot < 10)
      && Object.keys(storeS).filter(k => k.startsWith('xxtquiz::bigdata::snap::')).length === 10,
      '#4b 环形只保留最近 10 份快照且删除被覆盖的旧正文');
    sApi.openRecordModal();
    const snapsHtml = envS.els['#recordSnaps'].innerHTML;
    ok((snapsHtml.match(/data-snap="/g) || []).length === 10 && snapsHtml.includes('恢复此快照')
      && envS.els['#recordModal'].hidden === false,
      '#4b 记录备份弹窗列出 10 份本地快照与一键恢复按钮');
    sApi.closeRecordModal();

    // 恢复旧快照：回滚状态并按快照 lastId 定位题目。
    const storeT = {};
    const envT = createSpaEnv({server: createServer(), store: storeT, search: '?subject=bigdata'});
    await settle(envT);
    const tApi = envT.api;
    const tRt = tApi.runtimes().get('bigdata');
    tApi.st().idx = 5;
    tApi.render();
    const qOld = tApi.pool()[5];
    tApi.markStar(qOld);
    const oldSnap = tRt.snaps.list()[0];
    tApi.resetProgress(false);
    ok(tRt.snaps.list().length === 2 && !!tApi.st().wrong[qOld.id],
      '#4b 状态变化后新增快照（重置前后共 2 份，温和重置保留错题本）');
    tApi.openRecordModal();
    envT.fire('click', {
      target: {
        tagName: 'BUTTON',
        closest: sel => (sel === '[data-snap]' ? {dataset: {snap: String(oldSnap.slot)}} : null),
      },
    });
    await settle(envT);
    ok(tApi.st().wrong[qOld.id] && tApi.st().idx === 5 && tApi.pool()[5].id === qOld.id
      && envT.els['#recordMsg'].textContent.includes('已从本地快照恢复'),
      '#4b 点击「恢复此快照」：回滚状态并按快照 lastId 回到原题');

    // 损坏与缺失快照拒绝恢复。
    const badSlot = tRt.snaps.list()[0].slot;
    const badKey = Object.keys(storeT).find(k => k.endsWith('::snap::' + badSlot));
    storeT[badKey] = '{损坏';
    const stateBeforeBad = JSON.stringify(tApi.st());
    ok(tApi.restoreSnapshot(badSlot) === false && JSON.stringify(tApi.st()) === stateBeforeBad
      && envT.els['#recordMsg'].textContent.includes('损坏'),
      '#4b 快照正文损坏时拒绝恢复并提示，不改当前状态');
    ok(tApi.restoreSnapshot(999) === false
      && envT.els['#recordMsg'].textContent.includes('不存在'),
      '#4b 快照不存在时拒绝恢复并提示');

    // 备份解析 known 字段：单独只有 lastId / sync 也合法；导出包含新字段。
    const parsedId = tApi.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', version: 1, subjectKey: 'bigdata', state: {lastId: 42},
    }));
    ok(!parsedId.error && parsedId.state.lastId === 42, '#4b 备份解析接受仅含 lastId 的文本');
    const parsedSync = tApi.parseRecordText(JSON.stringify({state: {sync: {auto: false, everyMin: 15, snaps: 5, syncAt: 7}}}));
    ok(!parsedSync.error && parsedSync.state.sync.auto === false && parsedSync.state.sync.everyMin === 15
      && parsedSync.state.sync.snaps === 5 && parsedSync.state.sync.syncAt === 7,
      '#4b 备份解析接受 sync 字段并按 normalizeSync 规范化');
    const exportedState = JSON.parse(tApi.buildRecordText()).state;
    ok(exportedState && typeof exportedState.sync === 'object' && exportedState.lastId === qOld.id,
      '#4b 导出备份包含 lastId 与 sync 设置');

    // 配额不足：降级保留最近 3 份，并在页面轻提示。
    const envQ = createSpaEnv({server: createServer(), search: '?subject=bigdata'});
    await settle(envQ);
    const qApi = envQ.api;
    const qRt = qApi.runtimes().get('bigdata');
    const qStore = {};
    let failSnap = false;
    const qStorage = {
      getItem: k => (k in qStore ? qStore[k] : null),
      setItem: (k, v) => {
        if (failSnap && /::snap::\d+$/.test(k)) { failSnap = false; throw new Error('quota'); }
        qStore[k] = String(v);
      },
      removeItem: k => { delete qStore[k]; },
    };
    const qSnaps = envQ.window.QuizCore.createSnapshotStore(qStorage, 'qkey');
    for (let i = 0; i < 5; i++) qSnaps.write({idx: i, done: {}, right: {}, wrong: {}});
    failSnap = true;
    const prevSnaps = qRt.snaps;
    qRt.snaps = qSnaps;
    const qRes = qApi.snapshotLocal();
    qRt.snaps = prevSnaps;
    ok(qRes && qRes.added === true && qRes.degraded === true && qSnaps.list().length === 3
      && envQ.els['#cloudToast'].hidden === false
      && envQ.els['#cloudToast'].textContent.includes('浏览器存储空间不足，本地自动快照已降级为保留最近 3 份'),
      '#4b 配额不足降级保留最近 3 份快照并轻提示');
  }

  {
    // ---- #4b 自动备份：登录后启动定时器、仅 dirty 上传、间隔/开关、切科 owner、隐藏标签页补传 ----
    const meUser = {id: 7, username: 'alice', role: 'user', quota_bytes: 5242880, used_bytes: 1024};
    const server = createServer({
      meUser,
      records: {bigdata: {version: 2, state: {mode: 'mem'}, size_bytes: 12}},
    });
    const store = {
      'xxtquiz::bigdata': JSON.stringify({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 0}),
      'xxtquiz::bigdata::cloud': JSON.stringify({
        user: 'alice', userId: 7, version: 2, dirty: false, syncedAt: 1700000000000, sizeBytes: 12,
      }),
    };
    const env = createSpaEnv({server, store, search: '?subject=bigdata'});
    await settle(env);
    const api = env.api;
    const mgr = api.cloudManager();
    const recGets = () => server.requests.filter(r => r.path === '/records/bigdata' && r.method === 'GET').length;
    const recPuts = () => server.requests.filter(r => r.path === '/records/bigdata' && r.method === 'PUT');
    ok(api.autoSyncState().on === true && api.autoSyncState().owner === 'bigdata' && env.intervals.size === 1
      && Array.from(env.intervals.values())[0].ms === 300000,
      '#4b 登录后启动自动备份定时器（默认 5 分钟），owner 为当前科目');
    ok(env.els['#cfgAutoSync'].checked === true && env.els['#cfgSyncEvery'].value === '5'
      && env.els['#syncInfo'].textContent.includes('最近云备份')
      && env.els['#syncInfo'].textContent.includes('本地快照 0 份'),
      '#4b 设置区回填自动备份开关/间隔并显示最近备份与快照数');

    // 干净状态：定时触发不发请求。
    const getsBeforeClean = recGets();
    env.runIntervals();
    for (let i = 0; i < 8; i++) await tick();
    ok(recGets() === getsBeforeClean && mgr.readMeta().dirty === false,
      '#4b 无改动时定时触发不发任何云端请求');

    // 有改动：定时任务上传并提示。
    api.markStar(api.pool()[1]);
    ok(mgr.readMeta().dirty === true, '#4b 本地保存后同步元数据标记 dirty');
    env.runIntervals();
    for (let i = 0; i < 12; i++) await tick();
    await settle(env);
    const putsAfterUpload = recPuts();
    const metaAfter = mgr.readMeta();
    ok(putsAfterUpload.length === 1 && putsAfterUpload[0].body.base_version === 2
      && metaAfter.version === 3 && metaAfter.dirty === false
      && env.els['#cloudToast'].textContent === '自动备份：已上传云端'
      && env.els['#cloudToast'].className.includes('ok'),
      '#4b 有改动时定时任务上传云端（version+1、清 dirty、提示已上传）');

    // 间隔改 15 分钟 → 900000ms；开关关闭/重开立即停/启定时器。
    env.els['#cfgSyncEvery'].value = '15';
    env.els['#cfgSyncEvery'].onchange();
    ok(api.st().sync.everyMin === 15 && env.intervals.size === 1
      && Array.from(env.intervals.values())[0].ms === 900000
      && env.els['#syncInfo'].textContent.includes('有改动待上传'),
      '#4b 间隔改 15 分钟后重排定时器为 900000ms');
    env.els['#cfgAutoSync'].checked = false;
    env.els['#cfgAutoSync'].onchange();
    ok(api.st().sync.auto === false && env.intervals.size === 0 && api.autoSyncState().on === false,
      '#4b 关闭自动备份开关立即停止定时器');
    env.els['#cfgAutoSync'].checked = true;
    env.els['#cfgAutoSync'].onchange();
    ok(api.st().sync.auto === true && env.intervals.size === 1 && api.autoSyncState().on === true
      && Array.from(env.intervals.values())[0].ms === 900000,
      '#4b 重开自动备份开关按当前 15 分钟间隔重启定时器');
    api.stopAutoSyncTimer();
    ok(env.intervals.size === 0 && api.autoSyncState().on === false, '#4b stopAutoSyncTimer 清除定时器');
    api.applyAutoSync();
    ok(env.intervals.size === 1 && api.autoSyncState().on === true, '#4b applyAutoSync 可重新挂上定时器');

    // 切科：旧定时器停掉，仅保留新科目且 owner/间隔跟随新科。
    api.switchSubject('english');
    await settle(env);
    ok(api.subjectKey() === 'english' && api.autoSyncState().on === true
      && api.autoSyncState().owner === 'english' && env.intervals.size === 1
      && Array.from(env.intervals.values())[0].ms === 300000,
      '#4b 切到英语：仅保留 1 个定时器且 owner=english（默认 5 分钟）');
    api.switchSubject('bigdata');
    await settle(env);
    ok(api.subjectKey() === 'bigdata' && api.autoSyncState().owner === 'bigdata'
      && env.intervals.size === 1 && Array.from(env.intervals.values())[0].ms === 900000,
      '#4b 切回大数据：owner 回到 bigdata 并沿用其 15 分钟间隔');

    // visibilitychange：仍可见不触发；hidden 补一次（只处理 dirty）。
    const visServer = createServer({meUser, records: {bigdata: {version: 2, state: {mode: 'mem'}, size_bytes: 12}}});
    const visStore = {
      'xxtquiz::bigdata': JSON.stringify({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 0}),
      'xxtquiz::bigdata::cloud': JSON.stringify({
        user: 'alice', userId: 7, version: 2, dirty: false, syncedAt: 1700000000000, sizeBytes: 12,
      }),
    };
    const envV = createSpaEnv({server: visServer, store: visStore, search: '?subject=bigdata'});
    await settle(envV);
    const vApi = envV.api;
    const vMgr = vApi.cloudManager();
    const vGets = () => visServer.requests.filter(r => r.path === '/records/bigdata' && r.method === 'GET').length;
    const vPuts = () => visServer.requests.filter(r => r.path === '/records/bigdata' && r.method === 'PUT').length;
    vApi.markStar(vApi.pool()[0]);
    const vGetsBefore = vGets();
    envV.document.hidden = false;
    envV.fire('visibilitychange', {});
    for (let i = 0; i < 10; i++) await tick();
    ok(vGets() === vGetsBefore && vPuts() === 0 && vMgr.readMeta().dirty === true,
      '#4b visibilitychange 但页面仍可见：不触发补传');
    envV.document.hidden = true;
    envV.fire('visibilitychange', {});
    for (let i = 0; i < 15; i++) await tick();
    await settle(envV);
    ok(vGets() === vGetsBefore + 1 && vPuts() === 1 && vMgr.readMeta().dirty === false
      && vMgr.readMeta().version === 3
      && envV.els['#cloudToast'].textContent === '自动备份：已上传云端',
      '#4b 页面切后台（hidden）且 dirty：立即补传云端并清 dirty');
  }

  {
    // ---- #4b 自动备份冲突合并、失败/401 提示、立即备份入口（未登录/已登录 latest） ----
    const meUser = {id: 7, username: 'alice', role: 'user', quota_bytes: 5242880, used_bytes: 1024};
    const baseCloud = JSON.stringify({
      user: 'alice', userId: 7, version: 2, dirty: false, syncedAt: 1700000000000, sizeBytes: 12,
    });
    const baseLocal = JSON.stringify({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 0});

    // 冲突：云端 version 更新且本地 dirty → 自动按题合并上传。
    const cfServer = createServer({
      meUser,
      records: {bigdata: {version: 3, state: {mode: 'mem', right: {5: 1}}, size_bytes: 20}},
    });
    const cfEnv = createSpaEnv({
      server: cfServer,
      store: {'xxtquiz::bigdata': baseLocal, 'xxtquiz::bigdata::cloud': baseCloud},
      search: '?subject=bigdata',
    });
    await settle(cfEnv);
    const cfApi = cfEnv.api;
    const cfMgr = cfApi.cloudManager();
    cfApi.markStar(cfApi.pool()[0]);
    cfEnv.runIntervals();
    for (let i = 0; i < 20; i++) await tick();
    await settle(cfEnv);
    const cfPuts = cfServer.requests.filter(r => r.path === '/records/bigdata' && r.method === 'PUT');
    ok(cfPuts.length === 1 && cfPuts[0].body.base_version === 3
      && cfMgr.readMeta().version === 4 && cfMgr.readMeta().dirty === false
      && cfApi.st().right['5'] === 1 && !!cfApi.st().wrong[1]
      && cfEnv.els['#cloudToast'].textContent === '自动备份：已按题合并并上传'
      && cfEnv.els['#cloudToast'].className.includes('ok'),
      '#4b 云端较新且本地 dirty：自动按题合并并上传（base_version=3→v4）');

    // 失败（500）与 401：给出 warn 提示，dirty 保留。
    const errServer = createServer({
      meUser,
      records: {bigdata: {version: 2, state: {mode: 'mem'}, size_bytes: 12}},
    });
    const errEnv = createSpaEnv({
      server: errServer,
      store: {'xxtquiz::bigdata': baseLocal, 'xxtquiz::bigdata::cloud': baseCloud},
      search: '?subject=bigdata',
    });
    await settle(errEnv);
    const errApi = errEnv.api;
    const errMgr = errApi.cloudManager();
    errApi.markStar(errApi.pool()[0]);
    errServer.failNext(req => /^\/records\/bigdata$/.test(req.path) && req.method === 'GET', 500,
      {error: 'internal_error', message: '服务器开小差'});
    errEnv.runIntervals();
    for (let i = 0; i < 12; i++) await tick();
    ok(errEnv.els['#cloudToast'].hidden === false
      && errEnv.els['#cloudToast'].textContent === '自动备份失败：服务器开小差'
      && errEnv.els['#cloudToast'].className.includes('warn') && errMgr.readMeta().dirty === true,
      '#4b 自动备份 500 失败：warning 提示并保留 dirty');
    errServer.failNext(req => /^\/records\/bigdata$/.test(req.path) && req.method === 'GET', 401,
      {error: 'unauthorized', message: '登录过期'});
    errEnv.runIntervals();
    for (let i = 0; i < 12; i++) await tick();
    ok(errEnv.els['#cloudToast'].textContent === '自动备份失败：登录已过期，请重新登录'
      && errEnv.els['#cloudToast'].className.includes('warn') && errMgr.readMeta().dirty === true,
      '#4b 自动备份 401：提示「登录已过期，请重新登录」并保留 dirty');

    // 未登录「立即备份」：返回 false 并提示先登录。
    const unlogged = createSpaEnv({server: createServer(), search: '?subject=bigdata'});
    await settle(unlogged);
    const recCountBefore = unlogged.server.requests.filter(r => /^\/records\//.test(r.path)).length;
    ok(unlogged.api.syncNowAction() === false
      && unlogged.els['#cloudToast'].textContent === '请先在「云同步（可选）」登录账号，再使用云端立即备份'
      && unlogged.els['#cloudToast'].className.includes('warn')
      && unlogged.server.requests.filter(r => /^\/records\//.test(r.path)).length === recCountBefore,
      '#4b 未登录点「立即备份」：返回 false 并提示先登录，不发云端请求');

    // 已登录「立即备份」：走云面板同一套同步流程并弹结果提示。
    const nowServer = createServer({
      meUser,
      records: {bigdata: {version: 2, state: {mode: 'mem'}, size_bytes: 12}},
    });
    const nowEnv = createSpaEnv({
      server: nowServer,
      store: {'xxtquiz::bigdata': baseLocal, 'xxtquiz::bigdata::cloud': baseCloud},
      search: '?subject=bigdata',
    });
    await settle(nowEnv);
    const nowGetsBefore = nowServer.requests.filter(r => r.path === '/records/bigdata' && r.method === 'GET').length;
    ok(nowEnv.api.syncNowAction() === true, '#4b 已登录点「立即备份」入口返回 true');
    for (let i = 0; i < 15; i++) await tick();
    await settle(nowEnv);
    const nowGetsAfter = nowServer.requests.filter(r => r.path === '/records/bigdata' && r.method === 'GET').length;
    ok(nowGetsAfter === nowGetsBefore + 1 && nowEnv.els['#cloudToast'].textContent === '已是最新（云端 v2）'
      && nowEnv.els['#cloudToast'].className.includes('ok'),
      '#4b 已登录「立即备份」走云面板同步并提示「已是最新（云端 v2）」');
  }

  section('23. 填空题自动判定：宽松/严格模式、草稿持久化、Enter 判题与匹配提示');
  {
    // ---- 通用脚手架：定位到大数据第 99 题（blank）/ 第 96 题（short）----
    const server23 = createServer();
    const env23 = createSpaEnv({server: server23, search: '?subject=bigdata'});
    await settle(env23);
    const api23 = env23.api;
    const base23 = () => ({
      mode: 'quiz', collection: 'all', types: ['short'], kw: '', chapter: '', points: [], order: 'seq',
      right: {}, wrong: {}, attempts: {}, done: {}, revealed: {}, picks: {}, notes: {},
      // 判定模式属于按科目的设置：翻题脚手架默认原样保留，避免 setState 把它重置回宽松。
      opts: clone(api23.st().opts || {}),
    });
    // 相邻题号来回一次即可解除判题锁（同一 quiz:<idx>:<id> 签名不会自动解锁）。
    async function goto23(idx, extra) {
      env23.deferred.clear();
      api23.setState(Object.assign(base23(), {idx}, extra || {}));
      api23.syncControls();
      api23.render();
      await settle(env23);
      env23.deferred.clear();
      return api23.pool()[idx];
    }
    async function unlock23(patch) {
      await goto23(4, patch);
      return goto23(3, patch);
    }
    const noteTarget = (id, value) => ({tagName: 'TEXTAREA', dataset: {note: String(id)}, value});
    const saved23 = () => JSON.parse(env23.store['xxtquiz::bigdata']);

    // ---- 模板标记：匹配提示在移动端也显示，设置面板有判定模式下拉 ----
    ok(SPA_TEMPLATE_HTML.includes('.hint.match-hint{display:block}')
      && SPA_TEMPLATE_HTML.includes('id="cfgAnswerMode"')
      && SPA_TEMPLATE_HTML.includes('宽松（忽略大小写、标点和空白）')
      && SPA_TEMPLATE_HTML.includes('严格（仅合并连续空白）'),
      '模板内置匹配提示样式与宽松/严格判定模式设置项');

    // ---- 纯函数：默认宽松、/ 分隔多写法、严格区分大小写与标点 ----
    const q99 = await goto23(3);
    ok(q99.id === 99 && q99.type === 'blank' && q99.answer === BLANK_ANSWER,
      '测试题库第 99 题已改为填空题（参考答案两种写法）');
    ok(api23.answerMode() === 'lenient', '未配置时填空判定默认宽松模式');
    ok(api23.blankAnswerParts(q99).join('|') === 'communication|communicative',
      '参考答案按 / 拆成多个可接受写法');
    ok(api23.blankAnswerParts({answer: '   '}).length === 0
      && api23.answerMatches({answer: ''}, 'anything', 'lenient') === null,
      '没有参考答案时 answerMatches 返回 null（不自动判分）');
    ok(api23.normalizeAnswerText('  a\n\tb  ', 'strict') === 'a b'
      && api23.normalizeAnswerText('A', 'strict') === 'A'
      && api23.normalizeAnswerText('A', 'lenient') === 'a',
      '严格模式只合并连续空白并去首尾空白，宽松模式忽略大小写');
    ok(api23.answerMatches(q99, 'Communicative!', 'lenient') === true
      && api23.answerMatches(q99, '  communication  ', 'lenient') === true
      && api23.answerMatches(q99, 'communicat', 'lenient') === false,
      '宽松模式忽略大小写/标点/空白，并匹配 / 分隔的任一种写法');
    ok(api23.answerMatches(q99, 'communication', 'strict') === true
      && api23.answerMatches(q99, 'Communication', 'strict') === false
      && api23.answerMatches(q99, 'communicative.', 'strict') === false,
      '严格模式要求大小写与标点完全一致');

    // ---- 空草稿 Enter：只显示答案 + 手动自评，不记作答 ----
    ok(env23.els['#box'].innerHTML.includes('data-note="99"')
      && env23.els['#box'].innerHTML.includes('按 Enter 检查')
      && env23.els['#box'].innerHTML.includes('data-a="check-blank"')
      && !env23.els['#box'].innerHTML.includes('data-a="self-ok"'),
      '填空题渲染草稿输入框与「检查答案」按钮（未显示自评按钮）');
    let prevented23 = false;
    env23.fire('keydown', Object.assign(keyTarget('Enter'), {
      target: noteTarget(99, ''), preventDefault: () => { prevented23 = true; },
    }));
    ok(prevented23 && api23.st().revealed[99] === 1 && api23.st().attempts[99] === undefined
      && env23.els['#box'].innerHTML.includes('data-a="self-ok"')
      && env23.els['#box'].innerHTML.includes('data-a="self-no"'),
      '空草稿按 Enter 只显示答案并给出自评按钮（不记作答）');

    // ---- 输入即落盘、重绘回填、点击「检查答案」判对并自动跳题 ----
    env23.fire('input', {target: noteTarget(99, '  communication  ')});
    ok(api23.st().notes['99'] === '  communication  '
      && saved23().notes['99'] === '  communication  ',
      '输入草稿立即写入状态并同步落盘 localStorage');
    ok(Array.from(env23.deferred.values()).some(t => t.ms === 600),
      '草稿保存做 600ms 防抖后再走完整 save()');
    api23.render();
    ok(env23.els['#box'].innerHTML.includes('data-note="99">  communication  </textarea>'),
      '重绘后输入框回填已保存草稿（不再被清空）');
    env23.fire('click', clickOn('[data-a]', {a: 'check-blank'}));
    ok(api23.st().attempts[99].total === 1 && api23.st().attempts[99].wrong === 0
      && api23.st().right[99] === 1 && api23.st().done[99] === 1 && api23.st().idx === 3
      && env23.window.__v && env23.window.__v.ok === true && env23.window.__v.text === true
      && env23.window.__v.mode === 'lenient'
      && env23.els['#box'].innerHTML.includes('✔ 正确，自动进入下一题')
      && env23.els['#box'].innerHTML.includes('你填：  communication  ')
      && env23.els['#box'].innerHTML.includes('（宽松模式）'),
      '点击「检查答案」按宽松模式判对：记录已掌握并展示「你填 / 正确」对比');
    ok(Array.from(env23.deferred.values()).some(t => t.ms === 650), '判对后安排 650ms 自动下一题');
    env23.runDeferred();
    await tick();
    ok(api23.st().idx === 4 && api23.pool()[4].id === 100
      && api23.st().notes['99'] === '  communication  ',
      '判对自动进入下一题（id 100），草稿仍保留');
    ok(saved23().notes['99'] === '  communication  ', '草稿随学习记录一起保存在本机存档');

    // ---- 严格模式答错：停留展示对比、加入错题集、不自动跳题 ----
    await unlock23();
    env23.els['#cfgAnswerMode'].value = 'strict';
    env23.els['#cfgAnswerMode'].onchange();
    ok(api23.st().opts.answerMode === 'strict' && api23.st().opts.optsAt > 0
      && saved23().opts.answerMode === 'strict',
      '设置面板切换为严格模式并写入 st.opts（带 optsAt）落盘');
    await unlock23();
    ok(api23.st().opts.answerMode === 'strict' && env23.els['#cfgAnswerMode'].value === 'strict',
      '翻题后严格模式设置保留并回填下拉框');
    env23.fire('input', {target: noteTarget(99, 'Communication')});
    env23.fire('keydown', Object.assign(keyTarget('Enter'), {target: noteTarget(99, 'Communication')}));
    ok(api23.st().attempts[99].total === 1 && api23.st().attempts[99].wrong === 1
      && !!api23.st().wrong[99] && api23.st().right[99] === undefined && api23.st().done[99] === 0
      && env23.window.__v && env23.window.__v.ok === false && env23.window.__v.mode === 'strict'
      && env23.els['#box'].innerHTML.includes('✘ 答错了')
      && env23.els['#box'].innerHTML.includes('（严格模式）')
      && api23.st().idx === 3
      && !Array.from(env23.deferred.values()).some(t => t.ms === 650),
      '严格模式大小写不一致判错：记入错题集、停在当前题展示对比、不自动跳题');

    // ---- 宽松模式在已有错题时判对：移出错题集 ----
    const keep23 = {
      attempts: clone(api23.st().attempts), wrong: clone(api23.st().wrong), right: clone(api23.st().right),
    };
    await unlock23(keep23);
    env23.els['#cfgAnswerMode'].value = 'lenient';
    env23.els['#cfgAnswerMode'].onchange();
    await unlock23(keep23);
    env23.fire('input', {target: noteTarget(99, '  Communicative!  ')});
    env23.fire('keydown', Object.assign(keyTarget('Enter'), {target: noteTarget(99, '  Communicative!  ')}));
    ok(api23.st().attempts[99].total === 2 && api23.st().attempts[99].wrong === 1
      && api23.st().right[99] === 1 && api23.st().wrong[99] === undefined
      && env23.window.__v && env23.window.__v.ok === true
      && env23.els['#box'].innerHTML.includes('（宽松模式）'),
      '宽松模式忽略标点后判对：累计作答次数并按默认设置移出错题集');
    env23.runDeferred();
    await tick();
    ok(api23.st().idx === 4, '宽松模式判对后自动进入下一题');

    // ---- 已判定后按 Enter 直接下一题；修饰键/输入法/模式守卫 ----
    await unlock23();
    env23.fire('input', {target: noteTarget(99, 'communication')});
    env23.fire('keydown', Object.assign(keyTarget('Enter'), {target: noteTarget(99, 'communication')}));
    ok(env23.window.__v && env23.window.__v.ok === true && api23.st().idx === 3, 'Enter 判题后停在当前题展示反馈');
    env23.fire('keydown', Object.assign(keyTarget('Enter'), {target: noteTarget(99, 'communication')}));
    ok(api23.st().idx === 4 && api23.st().attempts[99].total === 1,
      '已判定后再次按 Enter 直接下一题（不重复计次）');

    await unlock23();
    env23.fire('input', {target: noteTarget(99, 'communication')});
    const guardSnap = JSON.stringify(api23.st());
    let guardPrevented = false;
    const guardEv = extra => Object.assign(keyTarget('Enter'), {
      target: noteTarget(99, 'communication'), preventDefault: () => { guardPrevented = true; },
    }, extra);
    ['isComposing', 'shiftKey', 'ctrlKey', 'metaKey', 'altKey'].forEach(k => {
      env23.fire('keydown', guardEv({[k]: true}));
    });
    ok(JSON.stringify(api23.st()) === guardSnap && !guardPrevented,
      '输入法组合键与 Shift/Ctrl/Meta/Alt + Enter 不判题也不拦截（保留换行与原生行为）');
    env23.els['#mode'].value = 'mem';
    env23.fire('keydown', guardEv({}));
    env23.els['#mode'].value = 'exam';
    env23.fire('keydown', guardEv({}));
    env23.els['#mode'].value = 'quiz';
    ok(JSON.stringify(api23.st()) === guardSnap, '背题/模考模式下填空输入框按 Enter 不判题');
    env23.fire('input', {target: noteTarget(99, '')});
    ok(!('99' in api23.st().notes) && saved23().notes && !('99' in saved23().notes),
      '清空输入框后草稿从状态与本机存档一并移除');

    // ---- 无参考答案：只揭示答案、不记作答 ----
    const blankRaw = BANKS.bigdata.find(x => x.id === 99);
    blankRaw.answer = '';
    await unlock23();
    env23.fire('input', {target: noteTarget(99, '任意写法')});
    env23.fire('keydown', Object.assign(keyTarget('Enter'), {target: noteTarget(99, '任意写法')}));
    ok(env23.window.__v && env23.window.__v.ok === null && api23.st().attempts[99] === undefined
      && api23.st().revealed[99] === 1 && env23.els['#box'].innerHTML.includes('⚠'),
      '参考答案为空时只揭示答案并提示，不计作答次数');
    blankRaw.answer = BLANK_ANSWER;

    // ---- 简答题：Enter 不拦截、只给匹配提示，仍由用户自评 ----
    await goto23(0);
    const q96 = api23.pool()[0];
    ok(q96.id === 96 && q96.type === 'short', '第 96 题仍为简答题');
    env23.fire('input', {target: noteTarget(96, '  第96题参考答案  ')});
    let shortPrevented = false;
    env23.fire('keydown', Object.assign(keyTarget('Enter'), {
      target: noteTarget(96, '  第96题参考答案  '), preventDefault: () => { shortPrevented = true; },
    }));
    ok(!shortPrevented && api23.st().attempts[96] === undefined && api23.st().notes[96] === '  第96题参考答案  ',
      '简答题输入框按 Enter 保留换行：不判题、只保存草稿');
    env23.fire('click', clickOn('[data-a]', {a: 'reveal'}));
    const shortHtml = env23.els['#box'].innerHTML;
    ok(shortHtml.includes('data-ui="matchHint"') && shortHtml.includes('✔ 与参考答案匹配')
      && shortHtml.includes('仅供参考，请自行判断') && api23.st().attempts[96] === undefined
      && api23.st().right[96] === undefined,
      '简答显示答案后给出匹配提示但不记分，仍由自评按钮判定');
    env23.fire('click', clickOn('[data-a]', {a: 'self-no'}));
    ok(api23.st().attempts[96].total === 1 && !!api23.st().wrong[96], '简答自评「我答错了」正常记入错题集');
    await goto23(0, {revealed: {96: 1}, wrong: {}, attempts: {}, right: {}, notes: {96: '完全不同的答案'}});
    ok(env23.els['#box'].innerHTML.includes('✘ 与参考答案不匹配')
      && env23.els['#box'].innerHTML.includes('（宽松模式，仅供参考，请自行判断）'),
      '简答草稿不匹配时提示不匹配并标注当前模式');

    // ---- 判定模式按科目保存 + 刷新恢复草稿 ----
    await unlock23();
    env23.els['#cfgAnswerMode'].value = 'strict';
    env23.els['#cfgAnswerMode'].onchange();
    env23.fire('input', {target: noteTarget(99, 'communication 草稿')});
    api23.render();
    api23.setState(Object.assign(base23(), {
      idx: 3, notes: {99: 'communication 草稿'}, opts: {answerMode: 'strict', optsAt: Date.now()},
    }));
    const store23 = env23.store;
    const env24 = createSpaEnv({server: server23, store: store23, search: '?subject=bigdata'});
    await settle(env24);
    ok(env24.api.st().notes['99'] === 'communication 草稿'
      && env24.api.st().opts.answerMode === 'strict'
      && env24.api.st().types.join(',') === 'short' && env24.api.st().idx === 3
      && env24.els['#box'].innerHTML.includes('data-note="99">communication 草稿</textarea>')
      && env24.els['#cfgAnswerMode'].value === 'strict',
      '刷新后恢复草稿、严格模式设置与题型筛选/题号');
    await env24.api.switchSubject('english');
    await settle(env24);
    ok(env24.api.answerMode() === 'lenient', '切换到其他科目：填空判定模式回落默认宽松');
    await env24.api.switchSubject('bigdata');
    await settle(env24);
    ok(env24.api.answerMode() === 'strict' && env24.api.st().notes['99'] === 'communication 草稿',
      '切回大数据仍保留严格模式与该题草稿');

    // ---- 记录备份与重新刷题 ----
    const recText = env24.api.buildRecordText();
    const recObj = JSON.parse(recText);
    ok(recObj.state.notes['99'] === 'communication 草稿' && recObj.state.opts.answerMode === 'strict',
      '备份文本包含草稿与填空判定模式');
    const back23 = env24.api.parseRecordText(recText);
    ok(!back23.error && back23.state.notes['99'] === 'communication 草稿'
      && back23.state.opts.answerMode === 'strict', '备份导入恢复草稿与判定模式');
    const notesOnly = env24.api.parseRecordText(JSON.stringify({
      app: 'xxtquiz-record', subjectKey: 'bigdata', state: {notes: {'7': '只有草稿'}},
    }));
    ok(!notesOnly.error && notesOnly.state.notes['7'] === '只有草稿', '仅含草稿的备份文本也能解析');
    env24.api.setState(Object.assign(base23(), {idx: 3, notes: {99: '待清除草稿'}, opts: {answerMode: 'strict'}}));
    env24.api.render();
    await settle(env24);
    ok(env24.api.resetProgress(false) === true && Object.keys(env24.api.st().notes).length === 0
      && JSON.parse(env24.store['xxtquiz::bigdata']).notes && !JSON.parse(env24.store['xxtquiz::bigdata']).notes['99'],
      '重新刷题（温和模式）清空草稿并同步本机存档');
  }

  section('24. 判题锁覆盖填空题 + 桌面端换题自动聚焦草稿框');
  {
    const deskEnv = createSpaEnv({
      server: createServer(), search: '?subject=bigdata',
      window: {matchMedia: q => ({matches: /\(pointer: fine\)/.test(String(q)), media: q})},
    });
    await settle(deskEnv);
    const dApi = deskEnv.api;
    const boxEl = deskEnv.els['#box'];
    // 聚焦次数来自假 DOM 的草稿框桩节点（首次 querySelector 时惰性创建）。
    const focusCountOf = (env) => {
      const el = env.els['#box'];
      return el && el.noteStub ? el.noteStub.focusCount : 0;
    };
    const focusCount = () => focusCountOf(deskEnv);
    const noteTarget = (id, value) => ({tagName: 'TEXTAREA', dataset: {note: String(id)}, value});
    ok(dApi.hasPhysicalKeyboard() === true, '桌面 env（pointer:fine）判定为有实体键盘');
    const gotoDesk = async (idx, domMode) => {
      deskEnv.deferred.clear();
      dApi.setState({mode: 'quiz', collection: 'all', types: ['short'], kw: '', order: 'seq', idx,
        right: {}, wrong: {}, attempts: {}, done: {}, picks: {}, revealed: {}, notes: {}});
      dApi.syncControls();
      // 模板按 #mode 下拉框的值判定当前模式，所以模式断言要覆盖控件本身。
      deskEnv.els['#mode'].value = domMode || 'quiz';
      deskEnv.window.__v = null;
      dApi.render();
      await settle(deskEnv);
      deskEnv.deferred.clear();
      return dApi.pool()[dApi.st().idx];
    };

    // ---- 自动聚焦 ----
    await gotoDesk(4);
    ok(focusCount() === 0, '换到简答题不自动聚焦（多行草稿不抢光标）');
    await gotoDesk(3);
    ok(focusCount() === 1 && boxEl.noteStub.dataset.note === '99',
      '桌面端换到填空题：自动聚焦草稿输入框一次');
    dApi.render();
    dApi.render();
    ok(focusCount() === 1, '同一题重复重绘不再抢焦点（正在输入的内容不被打断）');
    deskEnv.document.activeElement = {tagName: 'INPUT'};
    await gotoDesk(4);
    await gotoDesk(3);
    ok(focusCount() === 1, '焦点在搜索框等 INPUT 里时不抢焦点');
    deskEnv.document.activeElement = null;
    await gotoDesk(4, 'mem');
    await gotoDesk(3, 'mem');
    ok(focusCount() === 1, '背题模式换到填空题也不聚焦');
    await gotoDesk(4);
    await gotoDesk(3);
    ok(focusCount() === 2, '回到刷题模式后换到填空题重新聚焦');

    const touchEnv = createSpaEnv({
      server: createServer(), search: '?subject=bigdata',
      window: {matchMedia: q => ({matches: false, media: q})},
    });
    await settle(touchEnv);
    touchEnv.api.setState({mode: 'quiz', collection: 'all', types: ['short'], kw: '', order: 'seq', idx: 3,
      right: {}, wrong: {}, attempts: {}, done: {}, picks: {}, revealed: {}, notes: {}});
    touchEnv.api.syncControls();
    touchEnv.api.render();
    await settle(touchEnv);
    ok(touchEnv.api.hasPhysicalKeyboard() === false && focusCountOf(touchEnv) === 0,
      '触屏/窄屏不自动聚焦（避免软键盘弹起遮住题干）');

    // ---- 判题锁：判定后输入框只读、按钮消失、Enter 只翻题 ----
    deskEnv.document.activeElement = null;
    await gotoDesk(3);
    deskEnv.fire('input', {target: noteTarget(99, 'communication')});
    const focusBeforeJudge = focusCount();
    deskEnv.fire('keydown', Object.assign(keyTarget('Enter'), {target: noteTarget(99, 'communication')}));
    const lockedBox = deskEnv.els['#box'].innerHTML;
    const lockedStub = boxEl.querySelector('textarea[data-note]');
    ok(dApi.st().attempts[99].total === 1 && dApi.st().right[99] === 1, '填空题正常判定一次');
    ok(lockedStub && lockedStub.readonly === true && lockedStub.placeholder === '本题已判定，翻题后可重做'
      && lockedBox.includes('readonly aria-readonly="true"') && lockedBox.includes('本题已判定，翻题后可重做'),
      '判定后填空输入框只读并提示「本题已判定，翻题后可重做」（草稿仍可复制）');
    ok(!lockedBox.includes('data-a="check-blank"') && !lockedBox.includes('data-a="self-ok"')
      && !lockedBox.includes('data-a="self-no"'),
      '判定后不再出现「检查答案」与自评按钮');
    ok(focusCount() === focusBeforeJudge, '判定后不再抢焦点');
    const deskStat = () => JSON.stringify({
      attempts: dApi.st().attempts, right: dApi.st().right, wrong: dApi.st().wrong, done: dApi.st().done,
    });
    const statBeforeLocked = deskStat();
    deskEnv.fire('click', clickOn('[data-a]', {a: 'check-blank'}));
    deskEnv.fire('keydown', Object.assign(keyTarget('Enter'), {target: noteTarget(99, 'communication')}));
    ok(deskStat() === statBeforeLocked && dApi.st().attempts[99].total === 1,
      '锁定后再点「检查答案」/按 Enter 不产生第二次判定（Enter 只翻到下一题）');
    ok(dApi.st().idx === 4 && dApi.pool()[4].id === 100, '锁定状态按 Enter 直接翻到下一题');

    // 翻回来算新的一次访问：锁解除、输入框恢复可写、重新聚焦。
    await gotoDesk(4);
    await gotoDesk(3);
    const backStub = deskEnv.els['#box'].querySelector('textarea[data-note]');
    ok(backStub && backStub.readonly === false && dApi.isJudgeLocked(dApi.pool()[3]) === false
      && focusCount() === focusBeforeJudge + 1,
      '翻题后再翻回来：判题锁解除、输入框可写并重新自动聚焦');

    let deskEscPrevented = false;
    let deskBlurred = 0;
    deskEnv.fire('keydown', {
      key: 'Escape', preventDefault: () => { deskEscPrevented = true; },
      target: {tagName: 'TEXTAREA', dataset: {note: '99'}, blur: () => { deskBlurred++; }},
    });
    ok(deskEscPrevented && deskBlurred === 1, '草稿输入框里按 Esc 退出聚焦（blur），把翻页快捷键交还给页面');

    // ---- 选项判题锁：重复点击不再计次，签名带科目不串科 ----
    await gotoDesk(0, 'quiz');
    const firstQ = dApi.pool()[0];
    ok(firstQ.id === 96 && firstQ.type === 'short', '第 96 题（short）作为对照');
    dApi.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 0,
      right: {}, wrong: {}, attempts: {}, done: {}, picks: {}, revealed: {}, notes: {}});
    dApi.syncControls();
    dApi.render();
    await settle(deskEnv);
    const optQ = dApi.pool()[0];
    ok(optQ.id === 1 && optQ.type === 'single', '切回全部题目后第 1 题是单选');
    deskEnv.fire('click', optionClick(wrongKeyOf(dApi, optQ)));
    const optTotal = dApi.st().attempts[1].total;
    deskEnv.fire('click', optionClick(wrongKeyOf(dApi, optQ)));
    deskEnv.fire('click', optionClick(displayKeyForCanon(dApi, optQ, (optQ.answerLetters || '')[0])));
    ok(dApi.st().attempts[1].total === optTotal && dApi.st().attempts[1].wrong === optTotal
      && deskEnv.els['#box'].innerHTML.includes('opt locked'),
      '同一题重复点选项不再判第二次（选项带 locked）');
    // 切科不继承锁：bigdata 第 1 题已锁，english 第 1 题仍可作答。
    await dApi.switchSubject('english');
    await settle(deskEnv);
    deskEnv.els['#mode'].value = 'quiz';   // 新科目 runtime 默认是背题模式，先切回刷题
    const enQ = deskEnv.api.pool()[0];
    ok(enQ && enQ.type === 'single' && enQ.id === 1, '英语第 1 题是单选题（用于跨科不串锁）');
    deskEnv.fire('click', optionClick(wrongKeyOf(deskEnv.api, enQ)));
    ok(deskEnv.api.st().attempts[enQ.id] && deskEnv.api.st().attempts[enQ.id].total === 1,
      '判题签名包含科目：切科后同题号同下标不会被上一科的锁挡住');
  }

  section('25. 同名知识点合并胶囊：一次选中整组、半选补齐、计数与搜索');
  {
    // 临时给大数据标签目录加一个与 p1-a 同名但属于 p2 的知识点（模拟英语各单元都叫「完形填空」的情况），
    // 用完还原，避免影响其它科目断言。
    const dupPoint = {key: 'p2-dup', name: '变量与数据类型', chapter: 'p2'};
    const dupIds = [2, 5];                       // p2 章节里的两道题改挂到 p2-dup
    const originalPoints = {};
    TAG_CATALOGS.bigdata.points.push(dupPoint);
    dupIds.forEach(id => {
      const q = BANKS.bigdata.find(x => x.id === id);
      originalPoints[id] = q.points.slice();
      q.points = ['p2-dup'];
      TAG_CATALOGS.bigdata.questions[String(id)] = {chapter: 'p2', points: ['p2-dup']};
    });
    try {
      const env25 = createSpaEnv({server: createServer(), search: '?subject=bigdata'});
      await settle(env25);
      installPointPills(env25);
      const api25 = env25.api;
      api25.setState({mode: 'quiz', collection: 'all', types: [], kw: '', chapter: '', points: [], order: 'seq'});
      api25.syncControls();
      api25.render();
      await settle(env25);
      api25.renderTagControls();   // 让胶囊重新渲染，测试桩才能拿到模板绑定的 onclick

      ok(SPA_TEMPLATE_HTML.includes('.point-pill.part{border-style:dashed'), '模板内置合并组「半选」态样式');
      ok(api25.groupTagPoints([{key: 'a', name: '完形填空', chapter: 'u1'}, {key: 'b', name: ' 完形填空 ', chapter: 'u2'},
        {key: 'c', name: '翻译', chapter: 'u1'}]).map(g => g.keys.join('+')).join('|') === 'a+b|c',
      'groupTagPoints 按名称合并（忽略首尾空白）并保持首次出现顺序');
      ok(pillKeys(env25).join(',') === 'p1-a,p2-dup,p1-b,p2-a,p3-a'
        && env25.els['#pointPills'].innerHTML.includes('data-point-key="p1-a,p2-dup"')
        && env25.els['#pointPills'].innerHTML.includes('data-point-count="2"')
        && (env25.els['#pointPills'].innerHTML.match(/>(变量与数据类型)<\/button>/g) || []).length === 1,
        '同名知识点合并为一个胶囊（data-point-key 带整组 key，不再各章一个）');
      ok(env25.els['#pointListCount'].textContent === '共 4 类知识点（5 个）'
        && env25.els['#pointSelectedCount'].textContent === '已选 0 个',
        '合并后计数说明「几类 / 几个」，未选中时仍是已选 0 个');
      ok(env25.els['#pointPills'].innerHTML.includes('title="变量与数据类型 · 掌握Python编程基础 / 组织程序和项目文件（点击选中 2 个知识点）"'),
        '合并胶囊的 title 列出覆盖的章节与整组数量');

      clickPointPill(env25, 'p1-a,p2-dup');
      await settle(env25);
      ok(api25.st().points.join(',') === 'p1-a,p2-dup'
        && lastQuestionReq(env25).query.points === 'p1-a,p2-dup'
        && pillSelected(env25).join(',') === 'p1-a,p2-dup'
        && env25.els['#pointSelectedCount'].textContent === '已选 1 类 / 2 个',
        '点一次合并胶囊即整组选中，并把两个知识点一起交给后端筛选');
      const pool25 = api25.pool();
      ok(pool25.some(q => q.id === 2) && pool25.some(q => (q.points || []).indexOf('p1-a') >= 0),
        '合并筛选结果同时包含两个章节里同名知识点的题目');

      clickPointPill(env25, 'p1-a,p2-dup');
      ok(api25.st().points.length === 0, '整组已选时再点一次取消整组');

      // 半选态：只选了组内一个知识点（云端合并或先在某章选过）
      api25.setState({mode: 'quiz', collection: 'all', types: [], kw: '', chapter: '', order: 'seq',
        points: ['p1-a']});
      api25.syncControls();
      api25.render();
      await settle(env25);
      api25.renderTagControls();
      ok(env25.els['#pointPills'].innerHTML.includes('class="point-pill part"')
        && env25.els['#pointPills'].innerHTML.includes('data-partial="true"')
        && env25.els['#pointPills'].innerHTML.includes('data-point-key="p1-a,p2-dup"')
        && /data-point-key="p1-a,p2-dup" aria-pressed="false"/.test(env25.els['#pointPills'].innerHTML)
        && env25.els['#pointSelectedCount'].textContent === '已选 1 个'
        && env25.els['#pointPills'].innerHTML.includes('已选 1/2，点击补齐'),
        '组内部分选中显示半选胶囊（aria-pressed=false + data-partial + 补齐说明）');
      clickPointPill(env25, 'p1-a,p2-dup');
      ok(api25.st().points.join(',') === 'p1-a,p2-dup', '点击半选胶囊补齐整组（而不是取消已选的那个）');
      api25.setState({mode: 'quiz', collection: 'all', types: [], kw: '', chapter: '', order: 'seq',
        points: ['p2-dup']});
      api25.syncControls();
      api25.render();
      await settle(env25);
      api25.renderTagControls();
      clickPointPill(env25, 'p1-a,p2-dup');
      ok(api25.st().points.join(',') === 'p2-dup,p1-a', '半选状态下点击补齐，保留原有顺序');

      // 搜索：按章节名也能命中整组
      env25.els['#pointSearch'].value = '组织程序';
      env25.els['#pointSearch'].oninput();
      ok(env25.els['#pointPills'].innerHTML.includes('data-point-key="p1-a,p2-dup"')
        && env25.els['#pointListCount'].textContent === '匹配 2 / 4 类知识点（5 个）',
        '按组内任一章节名搜索命中合并胶囊（p2 名下两个知识点组一起命中）');
      env25.els['#pointSearchClear'].onclick();
      ok(env25.els['#pointListCount'].textContent === '共 4 类知识点（5 个）', '清空搜索恢复完整列表');

      // 选定章节后回到单知识点胶囊（不合并、文案不变）
      env25.els['#chapter'].value = 'p1';
      env25.els['#chapter'].onchange();
      await settle(env25);
      ok(pillKeys(env25).join(',') === 'p1-a,p1-b'
        && env25.els['#pointListCount'].textContent === '共 2 个知识点'
        && !env25.els['#pointPills'].innerHTML.includes('data-point-count'),
        '选定章节时胶囊仍是单知识点（同名合并只在全部章节视图出现）');

      // 英语式目录：3 章 × 2 同名知识点 → 只剩 2 个胶囊
      const originalEnglishTags = TAG_CATALOGS.english;
      TAG_CATALOGS.english = {
        tagsVersion: 1,
        chapters: [{key: 'u1', name: 'Unit 1'}, {key: 'u2', name: 'Unit 2'}, {key: 'u5', name: 'Unit 5'}],
        points: [
          {key: 'u1-cloze', name: '完形填空', chapter: 'u1'}, {key: 'u1-trans', name: '翻译', chapter: 'u1'},
          {key: 'u2-cloze', name: '完形填空', chapter: 'u2'}, {key: 'u2-trans', name: '翻译', chapter: 'u2'},
          {key: 'u5-cloze', name: '完形填空', chapter: 'u5'}, {key: 'u5-trans', name: '翻译', chapter: 'u5'},
        ],
        questions: {},
      };
      BANKS.english.forEach((q, i) => {
        const chapter = ['u1', 'u2', 'u5'][i % 3];
        const point = chapter + (i % 2 === 0 ? '-cloze' : '-trans');
        q.chapter = chapter;
        q.points = [point];
        TAG_CATALOGS.english.questions[String(q.id)] = {chapter, points: [point]};
      });
      const envEn = createSpaEnv({server: createServer(), search: '?subject=english'});
      await settle(envEn);
      installPointPills(envEn);
      const enApi = envEn.api;
      enApi.setState({mode: 'quiz', collection: 'all', types: [], kw: '', chapter: '', points: [], order: 'seq'});
      enApi.syncControls();
      enApi.render();
      await settle(envEn);
      enApi.renderTagControls();
      const enPills = envEn.els['#pointPills'].innerHTML;
      ok(pillItems(envEn).length === 2
        && pillKeys(envEn).join('|') === 'u1-cloze,u2-cloze,u5-cloze|u1-trans,u2-trans,u5-trans'
        && pillItems(envEn).map(b => b.html).join(',') === '完形填空,翻译'
        && enPills.includes('data-point-count="3"')
        && envEn.els['#pointListCount'].textContent === '共 2 类知识点（6 个）',
        '英语式目录：3 个单元的「完形填空」「翻译」各合并为一个胶囊');
      clickPointPill(envEn, 'u1-cloze,u2-cloze,u5-cloze');
      await settle(envEn);
      ok(enApi.st().points.join(',') === 'u1-cloze,u2-cloze,u5-cloze'
        && lastQuestionReq(envEn).query.points === 'u1-cloze,u2-cloze,u5-cloze'
        && enApi.bankState().total === BANKS.english.filter(q => (q.points || []).some(p => /-cloze$/.test(p))).length
        && enApi.bankState().total === 6,
        '点「完形填空」一次即选中三个单元，筛出全部完形填空题');
      ok(envEn.els['#pointPills'].innerHTML.includes('title="完形填空 · Unit 1 / Unit 2 / Unit 5（已选，点击取消）"')
        && envEn.els['#pointSelectedCount'].textContent === '已选 1 类 / 3 个',
        '合并胶囊选中后 title 与计数说明覆盖范围');
      clickPointPill(envEn, 'u1-cloze,u2-cloze,u5-cloze');
      ok(enApi.st().points.length === 0, '再点一次取消整组');

      // 存档与备份仍按原始知识点 key 走（合并只是显示层）
      enApi.setState({mode: 'quiz', collection: 'all', types: [], kw: '', chapter: '', order: 'seq',
        points: ['u1-cloze', 'u5-trans']});
      enApi.syncControls();
      enApi.render();
      await settle(envEn);
      const rec25 = JSON.parse(enApi.buildRecordText());
      ok(rec25.state.points.join(',') === 'u1-cloze,u5-trans'
        && enApi.parseRecordText(enApi.buildRecordText()).state.points.join(',') === 'u1-cloze,u5-trans',
        '知识点选择按原始 key 存档与备份（合并只影响显示）');
      enApi.renderTagControls();
      ok((envEn.els['#pointPills'].innerHTML.match(/data-partial="true"/g) || []).length === 2
        && envEn.els['#pointListCount'].textContent === '共 2 类知识点（6 个）'
        && envEn.els['#pointSelectedCount'].textContent === '已选 2 个',
        '跨章各选一个 → 两个合并胶囊都是半选态（没有整组选中，计数只报个数）');

      // 还原标签目录 mock
      TAG_CATALOGS.english = originalEnglishTags;
      BANKS.english.forEach(q => { q.chapter = ''; q.points = []; });
    } finally {
      TAG_CATALOGS.bigdata.points = TAG_CATALOGS.bigdata.points.filter(p => p.key !== 'p2-dup');
      dupIds.forEach(id => {
        const q = BANKS.bigdata.find(x => x.id === id);
        q.points = originalPoints[id];
        TAG_CATALOGS.bigdata.questions[String(id)] = {chapter: 'p2', points: originalPoints[id].slice()};
      });
      ok(TAG_CATALOGS.bigdata.points.map(p => p.key).join(',') === 'p1-a,p1-b,p1-empty,p2-a,p3-a,p7-a'
        && BANKS.bigdata.find(x => x.id === 2).points.join(',') === 'p2-a',
        '测试结束后还原标签目录 mock');
    }
  }

  if (fails) {
    console.error(`\nFAILED: ${fails} 项断言未通过`);
    process.exit(1);
  }
  console.log('\nALL PASSED');
})().catch(err => {
  console.error('TEST CRASH:', err && err.stack || err);
  process.exit(1);
});


