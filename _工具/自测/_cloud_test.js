// 前端存储模块自测：不启动浏览器，用 vm 沙箱加载 _工具\前端\*.js，验证：
// 状态规范化、按题合并、UTF-8 大小、本地适配器、云端适配器错误处理、混合同步状态机。
// 用法：node _cloud_test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FE = path.resolve(__dirname, '..', '前端');
const MODULES = ['bank.js', 'storage-core.js', 'storage-local.js', 'storage-cloud.js', 'storage-hybrid.js', 'cloud-ui.js'];
const SAMPLE_BANK = [
  {id: 1, type: 'single', stem: '示例题', options: [{key: 'A', text: '甲'}, {key: 'B', text: '乙'}], answerLetters: 'A', count: 2},
  {id: 2, type: 'judge', stem: '判断题', options: [], answerLetters: 'A', count: 1},
];
const clone = v => JSON.parse(JSON.stringify(v));
let fails = 0;
// 用 ASCII 输出，避免 Windows 隐藏进程重定向时的编码问题。
const ok = (cond, msg) => { console.log((cond ? '  OK ' : '  FAIL ') + msg); if (!cond) fails++; };
const section = title => console.log('\n== ' + title + ' ==');

// 在独立上下文中加载所有前端模块，window 指向沙箱自身，模拟浏览器的全局对象。
function loadModules() {
  const cookieJar = {value: ''};
  const sandbox = {console, setTimeout, clearTimeout};
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const name of MODULES) {
    let code = fs.readFileSync(path.join(FE, name), 'utf8');
    if (name === 'bank.js') code = code.replace('@@DATA@@', JSON.stringify(SAMPLE_BANK));
    vm.runInContext(code, sandbox, {filename: name});
  }
  sandbox.__cookieJar = cookieJar;
  return sandbox;
}

// 简易内存 localStorage，支持读写与损坏数据注入。
function createStorage(initial) {
  const map = Object.assign({}, initial || {});
  return {
    getItem: k => (k in map ? map[k] : null),
    setItem: (k, v) => { map[k] = String(v); },
    removeItem: k => { delete map[k]; },
    keys: () => Object.keys(map),
    dump: () => Object.assign({}, map),
  };
}

// 构造带状态和调用记录的假云端适配器：getRecord 返回 cloudRecord，putRecord 可注入 409。
function createFakeAdapter(opts) {
  opts = opts || {};
  const calls = [];
  const adapter = {
    calls,
    cloudRecord: opts.cloudRecord || null,
    putError: opts.putError || null,
    async getRecord(subject) {
      calls.push({method: 'getRecord', subject});
      return {record: adapter.cloudRecord ? clone(adapter.cloudRecord) : null};
    },
    async putRecord(subject, payload) {
      calls.push({method: 'putRecord', subject, payload: clone(payload)});
      if (adapter.putError) throw adapter.putError;
      const nextVersion = (adapter.cloudRecord ? adapter.cloudRecord.version : 0) + 1;
      if (adapter.cloudRecord && payload.base_version !== adapter.cloudRecord.version) {
        const err = new Error('conflict');
        err.status = 409;
        err.code = 'conflict';
        err.record = clone(adapter.cloudRecord);
        throw err;
      }
      const record = {version: nextVersion, state: clone(payload.state), size_bytes: 0};
      adapter.cloudRecord = record;
      return {record: clone(record)};
    },
  };
  return adapter;
}

// 构造同步管理器测试上下文：可预置本地状态、元数据、云端记录与 applyState 观察器。
function createSyncEnv(opts) {
  opts = opts || {};
  const storage = createStorage(opts.meta ? {[opts.metaKey || 'test::cloud']: JSON.stringify(opts.meta)} : {});
  const adapter = opts.adapter || createFakeAdapter({cloudRecord: opts.cloudRecord || null, putError: opts.putError || null});
  let state = opts.state || {mode: 'quiz', idx: 0, attempts: {}, wrong: {}, right: {}, done: {}, revealed: {}};
  const applied = [];
  let nowMs = 1000;
  const manager = env.QuizHybrid.createSyncManager({
    adapter, subject: opts.subject || '大数据 分析', localKey: 'test', storage,
    getState: () => state,
    applyState: s => { applied.push(clone(s)); state = clone(s); },
    now: () => nowMs++,
  });
  return {manager, adapter, storage, applied, getState: () => state, setState: s => { state = s; }};
}

const env = loadModules();
const Core = env.QuizCore;

(async () => {
  section('1. normalizeState / mergeStates / stateSizeBytes');
  const old = Core.normalizeState({wrong: {1: {n: 2, pick: 'B', at: 123}}});
  ok(old.attempts['1'].total === 2 && old.attempts['1'].wrong === 2 && old.wrong['1'].pick === 'B',
    'legacy wrong {n,pick,at} migrates to attempts + wrong');
  const fresh = Core.normalizeState({});
  ok(fresh.version === 2 && fresh.mode === 'mem' && fresh.kw === '' && fresh.collection === 'all'
    && Array.isArray(fresh.types) && fresh.types.length === 0, 'empty state gets defaults');
  ok(fresh.chapter === '' && Array.isArray(fresh.points) && fresh.points.length === 0,
    'tag filters default to empty chapter and empty points');
  const tagNorm = Core.normalizeState({chapter: 'p1', points: ['p1-a', 'bad key', 'p1-b', 'p1-a', 7, 'p2-a']});
  ok(tagNorm.chapter === 'p1' && tagNorm.points.join(',') === 'p1-a,p1-b,p2-a',
    'normalizeState keeps valid chapter, filters/dedups points and preserves order');
  const badTag = Core.normalizeState({chapter: 'Bad Key!', points: 'p1-a'});
  ok(badTag.chapter === '' && badTag.points.length === 0,
    'normalizeState drops invalid chapter and non-array points');
  ok(Core.normalizeState({collection: 'wrongRemain', idx: -5}).collection === 'wrongRemain'
    && Core.normalizeState({idx: -5}).idx === 0, 'known collection kept, negative idx clamped');
  ok(Core.utf8ByteLength('abc') === 3 && Core.utf8ByteLength('中文') === 6
    && Core.utf8ByteLength('😀') === 4, 'utf8ByteLength counts ASCII/CJK/emoji correctly');
  ok(Core.stateSizeBytes({a: '中'}) === Buffer.byteLength(JSON.stringify({a: '中'}), 'utf8'),
    'stateSizeBytes matches Buffer.byteLength');
  ok(Core.hasData({attempts: {}, wrong: {}}) === false && Core.hasData({attempts: {1: {total: 1}}}) === true,
    'hasData detects attempts/wrong');
  ok(Core.hasData({attempts: {}, wrong: {}, ui: {compact: true, modules: {}, updatedAt: 5}}) === true,
    'hasData counts config-only changes with updatedAt');
  const uiState = Core.normalizeState({ui: {compact: true, modules: {stat: false, search: true, evil: false}, updatedAt: 123}});
  ok(uiState.ui && uiState.ui.compact === true && uiState.ui.modules.stat === false
    && uiState.ui.modules.search === true && !('evil' in uiState.ui.modules) && uiState.ui.updatedAt === 123,
    'normalizeUi keeps known boolean modules and drops unknown keys');
  ok(Core.normalizeState({ui: {modules: {stat: 'no'}}}).ui === null, 'normalizeUi returns null for invalid ui payload');
  ok(Core.normalizeState({ui: null}).ui === null, 'legacy state without ui stays compatible');

  // R2 行为配置：normalizeOpts 默认值 / 脏数据回落
  const optsDefault = Core.normalizeState({}).opts;
  ok(optsDefault && optsDefault.dropWrongOnCorrect === true && optsDefault.optsAt === 0,
    'normalizeState fills default opts {dropWrongOnCorrect:true, optsAt:0}');
  ok(Core.normalizeOpts({dropWrongOnCorrect: false, optsAt: 42}).dropWrongOnCorrect === false
    && Core.normalizeOpts({dropWrongOnCorrect: false, optsAt: 42}).optsAt === 42,
    'normalizeOpts keeps valid boolean switch and numeric optsAt');
  const optsDirty = Core.normalizeOpts({dropWrongOnCorrect: 'yes', optsAt: 'abc'});
  const optsDirty2 = Core.normalizeOpts(null);
  const optsDirty3 = Core.normalizeOpts({dropWrongOnCorrect: [1], optsAt: -7});
  ok(optsDirty.dropWrongOnCorrect === true && optsDirty.optsAt === 0
    && optsDirty2.dropWrongOnCorrect === true && optsDirty2.optsAt === 0
    && optsDirty3.dropWrongOnCorrect === true && optsDirty3.optsAt === 0,
    'normalizeOpts falls back to defaults for dirty/missing payloads');
  // R2 合并：wrong 条目保留策略跟随合并后的开关；optsAt 新者胜
  const keepLocal = {wrong: {6: {pick: 'A', at: 10}}, right: {}, opts: {dropWrongOnCorrect: false, optsAt: 50}};
  const keepCloud = {wrong: {}, right: {6: 1}, opts: {dropWrongOnCorrect: false, optsAt: 30}};
  const mergedKeep = Core.mergeStates(keepLocal, keepCloud);
  ok(mergedKeep.opts.dropWrongOnCorrect === false && mergedKeep.opts.optsAt === 50
    && mergedKeep.right['6'] === 1 && mergedKeep.wrong['6'] && mergedKeep.wrong['6'].at === 10,
    'mergeStates keeps wrong entry when merged dropWrongOnCorrect=false (right still marks mastered)');
  const mergedDrop = Core.mergeStates(
    Object.assign({}, keepLocal, {opts: {dropWrongOnCorrect: true, optsAt: 60}}), keepCloud);
  ok(mergedDrop.opts.dropWrongOnCorrect === true && mergedDrop.opts.optsAt === 60
    && mergedDrop.right['6'] === 1 && !mergedDrop.wrong['6'],
    'mergeStates newer local optsAt wins and drops wrong when switch is on');
  const mergedTie = Core.mergeStates(
    {opts: {dropWrongOnCorrect: false, optsAt: 10}}, {opts: {dropWrongOnCorrect: true, optsAt: 10}});
  ok(mergedTie.opts.dropWrongOnCorrect === false,
    'equal optsAt keeps local switch (same policy as pickNewerUi)');
  const legacyWrongMerge = Core.mergeStates(
    {right: {3: 1}, wrong: {3: {pick: 'A', at: 5}}},
    {wrong: {3: {pick: 'B', at: 9}}});
  ok(legacyWrongMerge.right['3'] === 1 && !legacyWrongMerge.wrong['3'],
    'legacy states without opts keep old behavior (right removes wrong)');

  const localState = {
    mode: 'quiz', collection: 'wrong', idx: 5, kw: 'kw', picks: {1: ['A']}, types: ['single'],
    attempts: {
      1: {total: 3, wrong: 1, lastWrongAt: 100, lastPick: 'A'},
      2: {total: 1, wrong: 1, lastWrongAt: 200, lastPick: 'C'},
    },
    wrong: {1: {pick: 'A', at: 100}, 2: {pick: 'C', at: 200}, 6: {pick: 'D', at: 10}},
    right: {3: 1},
    done: {1: 1, 2: 'reveal', 3: 0, 4: 0, 7: 1},
    revealed: {1: 1},
  };
  const cloudState = {
    mode: 'mem', collection: 'all', idx: 0,
    attempts: {
      1: {total: 2, wrong: 2, lastWrongAt: 300, lastPick: 'B'},
      4: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'A'},
    },
    wrong: {1: {pick: 'B', at: 300}, 2: {pick: 'D', at: 50}, 3: {pick: 'A', at: 999}, 4: {pick: 'A', at: 10}},
    right: {5: 1},
    done: {1: 0, 2: 0, 3: 'reveal', 4: 1, 7: 0},
    revealed: {2: 1},
  };
  const merged = Core.mergeStates(localState, cloudState);
  ok(merged.attempts['1'].total === 3 && merged.attempts['1'].wrong === 2
    && merged.attempts['1'].lastWrongAt === 300 && merged.attempts['1'].lastPick === 'B',
    'attempts take max totals/wrong/time and newest lastPick');
  ok(merged.attempts['4'].total === 1 && merged.attempts['4'].lastPick === 'A', 'attempts union keeps cloud-only entry');
  ok(merged.wrong['1'].pick === 'B' && merged.wrong['1'].at === 300, 'wrong keeps newer cloud record for same question');
  ok(merged.wrong['2'].pick === 'C' && merged.wrong['2'].at === 200, 'wrong keeps newer local record when local is newer');
  ok(merged.right['3'] === 1 && !merged.wrong['3'], 'right wins over wrong and removes from wrong set');
  ok(merged.right['5'] === 1 && merged.wrong['2'] && merged.wrong['4'], 'right/wrong union across both sides');
  ok(merged.done['1'] === 1 && merged.done['2'] === 'reveal' && merged.done['3'] === 'reveal'
    && merged.done['4'] === 1 && merged.done['7'] === 1, 'done priority 1 > reveal > 0');
  ok(merged.revealed['1'] === 1 && merged.revealed['2'] === 1, 'revealed is union');
  ok(merged.mode === 'quiz' && merged.collection === 'wrong' && merged.idx === 5 && merged.kw === 'kw'
    && merged.picks['1'][0] === 'A' && merged.types[0] === 'single', 'UI fields (mode/collection/idx/kw/picks/types) stay local');
  const mergedUiCloud = Core.mergeStates(
    {ui: {compact: false, modules: {stat: true}, updatedAt: 100}},
    {ui: {compact: true, modules: {stat: false}, updatedAt: 200}},
  );
  ok(mergedUiCloud.ui.compact === true && mergedUiCloud.ui.modules.stat === false && mergedUiCloud.ui.updatedAt === 200,
    'mergeStates takes newer cloud ui config by updatedAt');
  const mergedUiLocal = Core.mergeStates(
    {ui: {compact: false, modules: {stat: true}, updatedAt: 300}},
    {ui: {compact: true, modules: {stat: false}, updatedAt: 200}},
  );
  ok(mergedUiLocal.ui.compact === false && mergedUiLocal.ui.modules.stat === true && mergedUiLocal.ui.updatedAt === 300,
    'mergeStates keeps local ui config when local updatedAt is newer');
  const mergedTags = Core.mergeStates(
    {chapter: 'p2', points: ['p2-a', 'p2-b']},
    {chapter: 'p9', points: ['p9-a']},
  );
  ok(mergedTags.chapter === 'p2' && mergedTags.points.join(',') === 'p2-a,p2-b',
    'mergeStates keeps local chapter/points filters');

  section('2. Local adapter');
  const store = createStorage();
  const localAdapter = env.QuizLocal.createLocalAdapter('ls-key', store);
  ok(localAdapter.load() === null, 'empty storage returns null');
  ok(localAdapter.save({a: 1}) === true && localAdapter.load().a === 1, 'save/load roundtrip');
  store.setItem('ls-key', '{broken json');
  ok(localAdapter.load() === null, 'corrupt JSON returns null instead of throwing');
  const throwingStore = {getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); }};
  const poorAdapter = env.QuizLocal.createLocalAdapter('k', throwingStore);
  ok(poorAdapter.load() === null && poorAdapter.save({}) === false, 'storage exceptions are swallowed');

  const fileCalls = [];
  const fakeFetch = (url, init) => {
    fileCalls.push({url, init});
    return Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(url.includes('/api/state') && (!init.method || init.method === 'GET') ? {state: {idx: 2}} : {ok: true}),
    });
  };
  const fileAdapter = env.QuizLocal.createFileAdapter('大数据 分析', fakeFetch);
  const loadedFile = await fileAdapter.load();
  ok(fileCalls[0].url === '/api/state?subject=' + encodeURIComponent('大数据 分析') && loadedFile.idx === 2,
    'file adapter encodes subject in query and unwraps state');
  ok(await fileAdapter.save({idx: 3}) === true && fileCalls[1].init.method === 'POST'
    && JSON.parse(fileCalls[1].init.body).idx === 3, 'file adapter POSTs JSON state');

  section('3. Cloud adapter');
  const requests = [];
  const cloudFetch = (url, init) => {
    requests.push({url, init});
    if (url.endsWith('/records/conflict')) {
      return Promise.resolve({ok: false, status: 409, json: () => Promise.resolve({error: 'conflict', message: '云端更新', record: {version: 7, size_bytes: 123, state: {idx: 1}}})});
    }
    if (url.endsWith('/records/quota')) {
      return Promise.resolve({ok: false, status: 413, json: () => Promise.resolve({error: 'quota_exceeded', message: '超配额', used: 10, quota: 5})});
    }
    return Promise.resolve({ok: true, status: 200, json: () => Promise.resolve({ok: true, record: {version: 1, size_bytes: 10}}) });
  };
  const cloud = env.QuizCloud.createCloudAdapter({baseUrl: '/api/cloud/', fetchImpl: cloudFetch});
  await cloud.getRecord('大数据 分析');
  const getReq = requests[requests.length - 1];
  ok(getReq.url === '/api/cloud/records/' + encodeURIComponent('大数据 分析') && getReq.init.method === 'GET'
    && getReq.init.credentials === 'same-origin' && getReq.init.cache === 'no-store',
    'getRecord encodes subject and uses same-origin no-store');
  await cloud.putRecord('数学', {state: {a: 1}, base_version: 2});
  const putReq = requests[requests.length - 1];
  ok(putReq.url === '/api/cloud/records/' + encodeURIComponent('数学') && putReq.init.method === 'PUT'
    && JSON.parse(putReq.init.body).base_version === 2, 'putRecord PUTs JSON body');
  const crossCloud = env.QuizCloud.createCloudAdapter({
    baseUrl: 'https://api.774822.xyz/api/cloud/', credentials: 'include', fetchImpl: cloudFetch,
  });
  await crossCloud.getRecord('数学');
  const crossReq = requests[requests.length - 1];
  ok(crossReq.url === 'https://api.774822.xyz/api/cloud/records/' + encodeURIComponent('数学')
    && crossReq.init.credentials === 'include', 'cross-origin adapter keeps baseUrl and sends include credentials');
  await cloud.login({username: 'alice', password: 'secret'}); // 密码只进请求体，不进 URL
  const loginReq = requests[requests.length - 1];
  ok(loginReq.url === '/api/cloud/login' && !loginReq.url.includes('secret') && loginReq.init.method === 'POST',
    'login keeps credentials out of URL');
  await cloud.updateUser('a b', {status: 'disabled'});
  ok(requests[requests.length - 1].url === '/api/cloud/admin/users/a%20b'
    && requests[requests.length - 1].init.method === 'PATCH', 'updateUser encodes id and uses PATCH');
  await cloud.updateUsername('New_Name');
  const renameReq = requests[requests.length - 1];
  ok(renameReq.url === '/api/cloud/me/username' && renameReq.init.method === 'PATCH'
    && JSON.parse(renameReq.init.body).username === 'New_Name', 'updateUsername PATCHes /me/username');
  await cloud.changePassword({current_password: 'old-pass-1', new_password: 'new-pass-1'});
  const pwdReq = requests[requests.length - 1];
  ok(pwdReq.url === '/api/cloud/me/password' && pwdReq.init.method === 'PATCH'
    && JSON.parse(pwdReq.init.body).current_password === 'old-pass-1'
    && JSON.parse(pwdReq.init.body).new_password === 'new-pass-1'
    && !pwdReq.url.includes('new-pass-1'), 'changePassword PATCHes /me/password with passwords only in body');
  await cloud.revokeInvite(9);
  ok(requests[requests.length - 1].url === '/api/cloud/admin/invites/9'
    && requests[requests.length - 1].init.method === 'DELETE', 'revokeInvite uses DELETE');
  let conflictErr = null;
  try { await cloud.getRecord('conflict'); } catch (e) { conflictErr = e; }
  ok(conflictErr && conflictErr.status === 409 && conflictErr.code === 'conflict'
    && conflictErr.record && conflictErr.record.version === 7, '409 exposes status/code/record');
  let quotaErr = null;
  try { await cloud.getRecord('quota'); } catch (e) { quotaErr = e; }
  ok(quotaErr && quotaErr.status === 413 && quotaErr.code === 'quota_exceeded'
    && quotaErr.payload.used === 10 && quotaErr.payload.quota === 5, '413 exposes payload used/quota');
  const netAdapter = env.QuizCloud.createCloudAdapter({baseUrl: '/api/cloud', fetchImpl: () => Promise.reject(new Error('offline'))});
  let netErr = null;
  try { await netAdapter.getRecord('x'); } catch (e) { netErr = e; }
  ok(netErr && netErr.code === 'network' && netErr.status === 0, 'network failure maps to code=network');
  let health = false;
  try { health = await netAdapter.health(); } catch (e) { health = false; }
  ok(health === false, 'health returns false when offline');

  // 统一题库接口：科目清单、分页题目（含筛选参数与 AbortSignal）、后端组卷。
  const bankAdapter = env.QuizCloud.createCloudAdapter({baseUrl: 'https://api.774822.xyz/api/cloud', fetchImpl: cloudFetch});
  const signal = {aborted: false};
  await bankAdapter.getQuestions('bigdata', {
    offset: 0, limit: 30, types: 'single,multi', kw: '数据 分析', order: 'rand', seed: 'bigdata:1',
    exclude: 'bigdata:2', ids: '', hot: 1,
  }, {signal});
  const qReq = requests[requests.length - 1];
  ok(qReq.url.startsWith('https://api.774822.xyz/api/cloud/subjects/bigdata/questions?')
    && qReq.url.includes('offset=0') && qReq.url.includes('limit=30')
    && qReq.url.includes('types=single%2Cmulti') && qReq.url.includes('order=rand')
    && qReq.url.includes('seed=bigdata%3A1') && qReq.url.includes('exclude=bigdata%3A2')
    && qReq.url.includes('kw=' + encodeURIComponent('数据 分析')) && qReq.url.includes('hot=1')
    && !qReq.url.includes('ids=') && qReq.init.method === 'GET' && qReq.init.signal === signal,
    'getQuestions builds encoded query, skips empty params and forwards AbortSignal');
  await bankAdapter.getQuestions('bigdata', {limit: 30, chapter: 'p1', points: 'p1-a,p1-b'});
  const tagQReq = requests[requests.length - 1];
  ok(tagQReq.url.includes('chapter=p1') && tagQReq.url.includes('points=p1-a%2Cp1-b'),
    'getQuestions forwards chapter and points filter params');
  const tagSignal = {aborted: false};
  await bankAdapter.getTags('big data', {signal: tagSignal});
  const tagReq = requests[requests.length - 1];
  ok(tagReq.url === 'https://api.774822.xyz/api/cloud/subjects/big%20data/tags'
    && tagReq.init.method === 'GET' && tagReq.init.signal === tagSignal,
    'getTags GETs encoded /subjects/:key/tags and forwards AbortSignal');
  await bankAdapter.createExam('bigdata', {seed: 'bigdata:exam:1', types: ['single', 'judge']}, {signal});
  const examReq = requests[requests.length - 1];
  ok(examReq.url === 'https://api.774822.xyz/api/cloud/subjects/bigdata/exam' && examReq.init.method === 'POST'
    && examReq.init.headers['Content-Type'] === 'application/json' && examReq.init.signal === signal
    && JSON.parse(examReq.init.body).seed === 'bigdata:exam:1'
    && JSON.parse(examReq.init.body).types.join(',') === 'single,judge', 'createExam POSTs JSON body with signal');
  await bankAdapter.getSubjects();
  const subjectsReq = requests[requests.length - 1];
  ok(subjectsReq.url === 'https://api.774822.xyz/api/cloud/subjects' && subjectsReq.init.method === 'GET',
    'getSubjects GETs /subjects');
  const abortErr = Object.assign(new Error('aborted'), {name: 'AbortError'});
  const abortAdapter = env.QuizCloud.createCloudAdapter({baseUrl: '/api/cloud', fetchImpl: () => Promise.reject(abortErr)});
  let passedAbort = null;
  try { await abortAdapter.getQuestions('bigdata', {limit: 30}, {signal}); } catch (e) { passedAbort = e; }
  ok(passedAbort === abortErr && passedAbort.name === 'AbortError',
    'AbortError is rethrown untouched instead of mapped to network error');

  section('4. Sync manager: sync states');
  // 4.1 empty：云端无记录且本机无数据和脏标记
  {
    const e = createSyncEnv({meta: {user: 'u', version: 0, dirty: false, syncedAt: 0, sizeBytes: 0}});
    const res = await e.manager.sync();
    ok(res.status === 'empty' && e.adapter.calls.length === 1, 'empty: no cloud record + no local data => empty, no put');
  }
  // 4.2 首次上传：云端无记录，本机有数据
  {
    const e = createSyncEnv({
      meta: {user: 'u', version: 0, dirty: false, syncedAt: 0, sizeBytes: 0},
      state: {mode: 'quiz', attempts: {1: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'A'}}},
    });
    const res = await e.manager.sync();
    const put = e.adapter.calls.find(c => c.method === 'putRecord');
    ok(res.status === 'uploaded' && res.version === 1 && put.payload.base_version === 0
      && put.subject === '大数据 分析' && e.manager.readMeta().version === 1
      && e.manager.readMeta().dirty === false, 'uploaded: first sync pushes base_version=0 and clears dirty');
  }
  // 4.2b 仅修改配置：云端无记录时也要上传，避免 config-only 状态被当成空记录
  {
    const e = createSyncEnv({
      meta: {user: 'u', version: 0, dirty: false, syncedAt: 0, sizeBytes: 0},
      state: {ui: {compact: true, modules: {stat: false}, updatedAt: 99}},
    });
    const res = await e.manager.sync();
    const put = e.adapter.calls.find(c => c.method === 'putRecord');
    ok(res.status === 'uploaded' && put && put.payload.state.ui.compact === true
      && put.payload.state.ui.modules.stat === false, 'ui-only state uploads on first sync');
  }
  // 4.2c 元数据带 userId：同步成功后仍保留，改名后可继续识别同一账号
  {
    const e = createSyncEnv({
      meta: {user: 'u', userId: 42, version: 0, dirty: false, syncedAt: 0, sizeBytes: 0},
      state: {attempts: {1: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'A'}}},
    });
    const res = await e.manager.sync();
    ok(res.status === 'uploaded' && e.manager.readMeta().userId === 42
      && e.manager.readMeta().version === 1, 'upload keeps userId in sync metadata');
  }
  // 4.3 latest：版本一致且无本地改动
  {
    const cloudRec = {version: 2, state: {idx: 1}, size_bytes: 12};
    const e = createSyncEnv({meta: {user: 'u', version: 2, dirty: false, syncedAt: 0, sizeBytes: 12}, cloudRecord: cloudRec});
    const res = await e.manager.sync();
    ok(res.status === 'latest' && res.version === 2 && e.applied.length === 0
      && !e.adapter.calls.some(c => c.method === 'putRecord'), 'latest: same version + clean => no transfer');
  }
  // 4.4 版本一致但有本地改动 => 上传
  {
    const cloudRec = {version: 2, state: {idx: 1}, size_bytes: 12};
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 12}, cloudRecord: cloudRec,
      state: {idx: 9, attempts: {1: {total: 1}}},
    });
    const res = await e.manager.sync();
    const put = e.adapter.calls.find(c => c.method === 'putRecord');
    ok(res.status === 'uploaded' && res.version === 3 && put.payload.base_version === 2
      && e.manager.readMeta().dirty === false, 'uploaded: dirty + same version pushes on top of cloud version');
  }
  // 4.5 云端更新且本地无改动 => 下载
  {
    const cloudRec = {version: 3, state: {mode: 'quiz', idx: 4, attempts: {2: {total: 2, wrong: 1, lastWrongAt: 5, lastPick: 'B'}}}, size_bytes: 50};
    const e = createSyncEnv({
      meta: {user: 'u', version: 1, dirty: false, syncedAt: 0, sizeBytes: 10}, cloudRecord: cloudRec,
      state: {mode: 'mem', idx: 0},
    });
    const res = await e.manager.sync();
    ok(res.status === 'downloaded' && res.version === 3 && e.applied.length === 1
      && e.applied[0].idx === 4 && e.applied[0].attempts['2'].total === 2
      && e.manager.readMeta().version === 3 && e.manager.readMeta().dirty === false,
      'downloaded: newer cloud + clean local applies cloud state and updates meta');
  }
  // 4.6 两边都有改动 => conflict
  {
    const cloudRec = {version: 3, state: {idx: 4}, size_bytes: 50};
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 10}, cloudRecord: cloudRec,
      state: {idx: 1},
    });
    const res = await e.manager.sync();
    ok(res.status === 'conflict' && res.cloudRecord.version === 3 && e.applied.length === 0
      && !e.adapter.calls.some(c => c.method === 'putRecord') && e.manager.readMeta().dirty === true,
      'conflict: dirty local + newer cloud returns conflict without overwriting');
  }
  // 4.7 未登录（无元数据）拒绝同步
  {
    const e = createSyncEnv({});
    let err = null;
    try { await e.manager.sync(); } catch (ex) { err = ex; }
    ok(err && err.message.includes('登录') && e.adapter.calls.length === 0, 'sync without meta rejects before network');
  }

  section('5. Sync manager: upload / download / resolveConflict');
  // 5.1 强制上传：以云端当前版本为 base 覆盖
  {
    const cloudRec = {version: 5, state: {idx: 1}, size_bytes: 10};
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 10}, cloudRecord: cloudRec,
      state: {mode: 'quiz', idx: 8},
    });
    const res = await e.manager.upload();
    const put = e.adapter.calls.find(c => c.method === 'putRecord');
    ok(res.status === 'uploaded' && res.version === 6 && put.payload.base_version === 5
      && put.payload.state.idx === 8 && e.manager.readMeta().version === 6
      && e.manager.readMeta().dirty === false, 'upload: overwrites cloud using current cloud version as base');
  }
  // 5.2 强制下载：云端无记录时报错
  {
    const e = createSyncEnv({meta: {user: 'u', version: 1, dirty: false, syncedAt: 0, sizeBytes: 0}});
    let err = null;
    try { await e.manager.download(); } catch (ex) { err = ex; }
    ok(err && err.code === 'empty_cloud' && e.applied.length === 0, 'download: missing cloud record throws empty_cloud');
  }
  // 5.3 强制下载：覆盖本机
  {
    const cloudRec = {version: 4, state: {mode: 'quiz', idx: 7}, size_bytes: 40};
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 10}, cloudRecord: cloudRec,
      state: {mode: 'mem', idx: 1},
    });
    const res = await e.manager.download();
    ok(res.status === 'downloaded' && res.version === 4 && e.applied.length === 1
      && e.applied[0].idx === 7 && e.manager.readMeta().version === 4 && e.manager.readMeta().dirty === false,
      'download: replaces local with cloud state regardless of dirty flag');
  }
  // 5.4 冲突三选一：cloud
  {
    const cloudRec = {version: 3, state: {mode: 'quiz', idx: 4}, size_bytes: 50};
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 10}, cloudRecord: cloudRec,
      state: {mode: 'quiz', idx: 1},
    });
    const res = await e.manager.resolveConflict('cloud', {cloudRecord: cloudRec});
    ok(res.status === 'downloaded' && e.applied[0].idx === 4 && e.adapter.calls.length === 0
      && e.manager.readMeta().version === 3 && e.manager.readMeta().dirty === false,
      'resolve cloud: overwrite local with cloud, no put');
  }
  // 5.5 冲突三选一：local
  {
    const cloudRec = {version: 3, state: {mode: 'quiz', idx: 4}, size_bytes: 50};
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 10}, cloudRecord: cloudRec,
      state: {mode: 'quiz', idx: 9, attempts: {1: {total: 2}}},
    });
    const res = await e.manager.resolveConflict('local', {cloudRecord: cloudRec});
    const put = e.adapter.calls.find(c => c.method === 'putRecord');
    ok(res.status === 'uploaded' && put.payload.base_version === 3 && put.payload.state.idx === 9
      && e.applied.length === 0 && e.manager.readMeta().version === 4, 'resolve local: push local state over cloud version');
  }
  // 5.6 冲突三选一：merge
  {
    const cloudRec = {
      version: 3, size_bytes: 50,
      state: {
        mode: 'mem', idx: 0,
        attempts: {1: {total: 2, wrong: 2, lastWrongAt: 300, lastPick: 'B'}},
        wrong: {1: {pick: 'B', at: 300}, 2: {pick: 'D', at: 10}},
        right: {}, done: {1: 0, 2: 0}, revealed: {2: 1},
      },
    };
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 10}, cloudRecord: cloudRec,
      state: {
        mode: 'quiz', idx: 6, collection: 'wrong',
        attempts: {1: {total: 3, wrong: 1, lastWrongAt: 100, lastPick: 'A'}, 3: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: ''}},
        wrong: {1: {pick: 'A', at: 100}, 2: {pick: 'C', at: 200}},
        right: {}, done: {1: 1, 2: 'reveal', 3: 1}, revealed: {1: 1},
      },
    });
    const res = await e.manager.resolveConflict('merge', {cloudRecord: cloudRec});
    const put = e.adapter.calls.find(c => c.method === 'putRecord');
    const pushed = put.payload.state;
    ok(res.status === 'merged' && put.payload.base_version === 3 && e.applied.length === 1,
      'resolve merge: applies merged state and pushes with cloud base version');
    ok(pushed.attempts['1'].total === 3 && pushed.attempts['1'].wrong === 2 && pushed.attempts['1'].lastPick === 'B'
      && pushed.attempts['3'].total === 1, 'merge state merges attempts from both sides');
    ok(pushed.wrong['1'].pick === 'B' && pushed.wrong['2'].at === 200 && pushed.done['1'] === 1
      && pushed.done['2'] === 'reveal' && pushed.revealed['1'] === 1 && pushed.revealed['2'] === 1,
      'merge state follows wrong/done/revealed rules');
    ok(pushed.mode === 'quiz' && pushed.idx === 6 && pushed.collection === 'wrong',
      'merge state keeps local UI fields');
    ok(e.manager.readMeta().version === 4 && e.manager.readMeta().dirty === false,
      'resolve merge clears dirty and records new version');
  }
  // 5.6b 冲突合并：界面配置取 updatedAt 较新的一边
  {
    const cloudRec = {
      version: 3, size_bytes: 50,
      state: {
        attempts: {1: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: ''}},
        ui: {compact: true, modules: {stat: false}, updatedAt: 200},
      },
    };
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 10}, cloudRecord: cloudRec,
      state: {ui: {compact: false, modules: {stat: true}, updatedAt: 100}},
    });
    const res = await e.manager.resolveConflict('merge', {cloudRecord: cloudRec});
    const put = e.adapter.calls.find(c => c.method === 'putRecord');
    ok(res.status === 'merged' && put.payload.state.ui.compact === true
      && put.payload.state.ui.modules.stat === false && e.applied[0].ui.updatedAt === 200,
      'merge conflict keeps newer cloud ui config');
  }
  // 5.7 冲突处理过程中云端再次更新：把 409 透传给界面重新选择
  {
    const cloudRec = {version: 3, state: {mode: 'quiz', idx: 4}, size_bytes: 50};
    const newer = {version: 4, state: {mode: 'quiz', idx: 5}, size_bytes: 55};
    const putError = Object.assign(new Error('conflict'), {status: 409, code: 'conflict', record: newer});
    const e = createSyncEnv({
      meta: {user: 'u', version: 2, dirty: true, syncedAt: 0, sizeBytes: 10},
      cloudRecord: cloudRec, putError,
    });
    let err = null;
    try { await e.manager.resolveConflict('local', {cloudRecord: cloudRec}); } catch (ex) { err = ex; }
    ok(err && err.code === 'conflict' && err.record && err.record.version === 4,
      '409 during resolve propagates with latest record for UI retry');
    ok(e.applied.length === 0 && e.manager.readMeta().dirty === true,
      'failed resolve leaves local state and dirty flag untouched');
  }

  section('6. Sync meta bookkeeping & bank module');
  {
    const storage = createStorage();
    const adapter = createFakeAdapter();
    let state = {mode: 'quiz', idx: 6, attempts: {1: {total: 1}}};
    const manager = env.QuizHybrid.createSyncManager({
      adapter, subject: 's', localKey: 'test', storage,
      getState: () => state, applyState: s => { state = s; }, now: () => 777,
    });
    manager.markDirty();
    ok(manager.readMeta() === null, 'markDirty without meta is a no-op');
    const meta1 = manager.ensureMeta('alice', true);
    ok(meta1.user === 'alice' && meta1.version === 0 && meta1.dirty === true, 'ensureMeta new user marks dirty when local has data');
    manager.markDirty();
    ok(JSON.parse(storage.getItem('test::cloud')).dirty === true, 'markDirty sets dirty on existing meta');
    storage.setItem('test::cloud', JSON.stringify({user: 'alice', version: 4, dirty: false, syncedAt: 100, sizeBytes: 20}));
    const meta2 = manager.ensureMeta('alice', true);
    ok(meta2.version === 4 && meta2.dirty === false, 'ensureMeta same user keeps version/dirty');
    const meta3 = manager.ensureMeta('bob', false);
    ok(meta3.user === 'bob' && meta3.version === 0 && meta3.dirty === false, 'ensureMeta new user resets meta');
    storage.setItem('test::cloud', JSON.stringify({user: 'alice', userId: 7, version: 4, dirty: false, syncedAt: 100, sizeBytes: 20}));
    const renamedMeta = manager.ensureMeta('alice_new', false, 7);
    ok(renamedMeta.user === 'alice_new' && renamedMeta.userId === 7 && renamedMeta.version === 4
      && renamedMeta.dirty === false, 'ensureMeta matches renamed username by userId and keeps sync version');
    storage.setItem('test::cloud', JSON.stringify({user: 'legacy', version: 3, dirty: true, syncedAt: 50, sizeBytes: 8}));
    const backfilled = manager.ensureMeta('legacy', false, 8);
    ok(backfilled.user === 'legacy' && backfilled.userId === 8 && backfilled.version === 3
      && backfilled.dirty === true, 'ensureMeta backfills userId for legacy metadata with same username');
    storage.setItem('test::cloud', JSON.stringify({user: 'same', userId: 1, version: 5, dirty: false, syncedAt: 1, sizeBytes: 1}));
    const otherId = manager.ensureMeta('same', false, 2);
    ok(otherId.userId === 2 && otherId.version === 0, 'ensureMeta resets when userId differs even if username matches');
    manager.clearMeta();
    ok(manager.readMeta() === null, 'clearMeta removes sync metadata');
  }
  ok(env.QuizBank.list.length === 2 && env.QuizBank.counts().single === 1 && env.QuizBank.counts().judge === 1
    && env.QuizBank.hotCount() === 1 && env.QuizBank.find(1).stem === '示例题' && env.QuizBank.find(99) === null,
    'QuizBank exposes list/find/counts/hotCount');
  ok(env.QuizCloudUI && typeof env.QuizCloudUI.init === 'function' && typeof env.QuizCloudUI.conflictAction === 'function'
    && typeof env.QuizCloudUI.handleRecordAction === 'function' && typeof env.QuizCloudUI.accountInfo === 'function',
    'QuizCloudUI exposes init/conflictAction/handleRecordAction/accountInfo');

  section('7. Cloud UI self-service username/password');
  {
    const mkEl = o => {
      const classes = new Set();
      const el = Object.assign({hidden: false, value: '', textContent: '', className: '', open: false}, o || {});
      el.classList = {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c),
        toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : !!force; if (on) classes.add(c); else classes.delete(c); return on; },
      };
      return el;
    };
    const ids = ['cloudFold', 'cloudAuthBox', 'cloudUserBox', 'cloudAdminFold', 'cloudWho', 'cloudQuota',
      'cloudStatus', 'cloudMsg', 'cloudAuthMsg', 'cloudTabLogin', 'cloudTabRegister', 'cloudInviteWrap',
      'cloudAuthBtn', 'cloudNewUser', 'cloudCurPass', 'cloudNewPass', 'cloudConflictModal'];
    const els = {};
    ids.forEach(id => { els[id] = mkEl({hidden: id === 'cloudAdminFold' || id === 'cloudConflictModal'}); });
    const docHandlers = {};
    env.document = {
      querySelector: sel => (sel.startsWith('#') && sel.slice(1) in els) ? els[sel.slice(1)] : null,
      addEventListener: (type, fn) => { (docHandlers[type] = docHandlers[type] || []).push(fn); },
    };
    const storage = createStorage({
      'ui-test::cloud': JSON.stringify({user: 'alice', userId: 9, version: 4, dirty: false, syncedAt: 10, sizeBytes: 5}),
    });
    const adapterCalls = [];
    let currentUser = {id: 9, username: 'alice', role: 'user', quota_bytes: 5242880, used_bytes: 100};
    const adapter = {
      me: async () => ({user: clone(currentUser)}),
      updateUsername: async (username) => {
        adapterCalls.push({method: 'updateUsername', username});
        currentUser = Object.assign({}, currentUser, {username: username.trim().toLowerCase()});
        return {user: clone(currentUser)};
      },
      changePassword: async (payload) => {
        adapterCalls.push({method: 'changePassword', payload: clone(payload)});
        if (payload.current_password !== 'cur-pass-1') {
          const err = new Error('当前密码不正确');
          err.status = 400; err.code = 'invalid_current_password';
          throw err;
        }
        return {user: clone(currentUser)};
      },
    };
    const manager = env.QuizHybrid.createSyncManager({
      adapter, subject: 's', localKey: 'ui-test', storage,
      getState: () => ({attempts: {1: {total: 1}}}), applyState: () => {}, now: () => 999,
    });
    const confirms = [];
    env.QuizCloudUI.init({
      adapter, manager, getState: () => ({attempts: {1: {total: 1}}}),
      confirmImpl: msg => { confirms.push(msg); return true; },
    });
    await new Promise(r => setTimeout(r, 0));
    ok(els.cloudUserBox.hidden === false && els.cloudWho.textContent === 'alice'
      && manager.readMeta().version === 4 && manager.readMeta().userId === 9,
      'cloud UI restores session and keeps userId/version metadata');
    const acc0 = env.QuizCloudUI.accountInfo();
    ok(acc0 && acc0.username === 'alice' && acc0.role === 'user'
      && Object.keys(acc0).sort().join(',') === 'role,username'
      && !('password' in acc0) && !('password_hash' in acc0),
      'accountInfo returns only username/role for the logged-in account (no password or hash)');
    const clickAction = async action => {
      const btn = {dataset: {c: action}};
      const ev = {target: {closest: sel => sel === '[data-c]' ? btn : null}, preventDefault() {}};
      (docHandlers.click || []).forEach(fn => fn(ev));
      await new Promise(r => setTimeout(r, 0));
    };

    els.cloudNewUser.value = 'Alice_New';
    await clickAction('self-rename');
    ok(adapterCalls.some(c => c.method === 'updateUsername' && c.username === 'Alice_New')
      && els.cloudWho.textContent === 'alice_new' && els.cloudNewUser.value === ''
      && els.cloudMsg.textContent.includes('用户名已修改')
      && manager.readMeta().user === 'alice_new' && manager.readMeta().userId === 9
      && manager.readMeta().version === 4 && confirms[0].includes('下次登录需要使用新用户名')
      && env.QuizCloudUI.accountInfo().username === 'alice_new',
      'self-service rename updates who/meta/accountInfo and shows confirmation reminder');

    els.cloudCurPass.value = 'wrong-pass-1';
    els.cloudNewPass.value = 'new-pass-1';
    await clickAction('self-password');
    ok(els.cloudMsg.textContent.includes('当前密码不正确') && els.cloudUserBox.hidden === false
      && els.cloudCurPass.value === 'wrong-pass-1', 'wrong current password shows error without logging out');

    els.cloudCurPass.value = 'cur-pass-1';
    els.cloudNewPass.value = 'new-pass-1';
    await clickAction('self-password');
    ok(adapterCalls.some(c => c.method === 'changePassword'
      && c.payload.current_password === 'cur-pass-1' && c.payload.new_password === 'new-pass-1')
      && els.cloudCurPass.value === '' && els.cloudNewPass.value === ''
      && els.cloudMsg.textContent.includes('密码已修改')
      && els.cloudMsg.textContent.includes('其他设备已被退出')
      && confirms[1].includes('其他设备会被强制退出'),
      'self-service password change clears inputs and shows other-device reminder');
    ok(env.QuizCloudUI && env.QuizCloudUI.conflictAction, 'cloud UI keeps conflict action after account settings');
  }

  section('8. Cloud UI record button: direct sync/login fallback/toast/conflict');
  {
    // 独立沙箱，避免复用第 7 节已登录状态与事件监听。
    const e2 = loadModules();
    const mkEl = o => {
      const classes = new Set();
      const el = Object.assign({hidden: false, value: '', textContent: '', className: '', open: false}, o || {});
      el.classList = {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c),
        toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : !!force; if (on) classes.add(c); else classes.delete(c); return on; },
      };
      return el;
    };
    const ids = ['cloudFold', 'cloudAuthBox', 'cloudUserBox', 'cloudAdminFold', 'cloudWho', 'cloudQuota',
      'cloudStatus', 'cloudMsg', 'cloudAuthMsg', 'cloudTabLogin', 'cloudTabRegister', 'cloudInviteWrap',
      'cloudAuthBtn', 'cloudNewUser', 'cloudCurPass', 'cloudNewPass', 'cloudConflictModal', 'cloudConflictText'];
    const els = {};
    ids.forEach(id => { els[id] = mkEl({hidden: id === 'cloudAdminFold' || id === 'cloudConflictModal'}); });
    const docHandlers = {};
    e2.document = {
      querySelector: sel => (sel.startsWith('#') && sel.slice(1) in els) ? els[sel.slice(1)] : null,
      addEventListener: (type, fn) => { (docHandlers[type] = docHandlers[type] || []).push(fn); },
    };
    const storage = createStorage({});
    const state = {mode: 'quiz', attempts: {1: {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'A'}}};
    const currentUser = {id: 21, username: 'record_user', role: 'user', quota_bytes: 5242880, used_bytes: 0};
    let cloudRecord = null;
    const adapter = {
      async me() { return {user: clone(currentUser)}; },
      async getRecord() { return {record: cloudRecord ? clone(cloudRecord) : null}; },
      async putRecord(subject, payload) {
        cloudRecord = {version: (cloudRecord ? cloudRecord.version : 0) + 1, state: clone(payload.state), size_bytes: 0};
        return {record: clone(cloudRecord)};
      },
    };
    const manager = e2.QuizHybrid.createSyncManager({
      adapter, subject: 's', localKey: 'record-test', storage,
      getState: () => state, applyState: s => { Object.assign(state, clone(s)); }, now: () => 1234,
    });
    const notifications = [];
    e2.QuizCloudUI.init({
      adapter, manager, getState: () => state,
      confirmImpl: () => true,
      notify: (text, cls) => notifications.push({text, cls}),
    });
    ok(e2.QuizCloudUI.handleRecordAction() === false && notifications.length === 0,
      'record action returns false before login and shows no toast');
    await new Promise(r => setTimeout(r, 0));
    ok(els.cloudUserBox.hidden === false && els.cloudWho.textContent === 'record_user',
      'record test environment restores logged-in session');
    ok(e2.QuizCloudUI.handleRecordAction() === true,
      'logged-in record action returns true synchronously');
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    ok(cloudRecord && cloudRecord.version === 1 && notifications.some(n => n.text.includes('正在同步'))
      && notifications.some(n => n.text.includes('已上传到云端') && n.cls === 'ok')
      && els.cloudMsg.textContent.includes('已上传到云端'),
      'record action syncs and shows progress + success toast');
    cloudRecord = {version: 2, state: {mode: 'quiz', attempts: {1: {total: 9, wrong: 0}}}, size_bytes: 10};
    manager.markDirty();
    const beforeConflictNotices = notifications.length;
    ok(e2.QuizCloudUI.handleRecordAction() === true, 'logged-in record action handles another sync');
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    ok(els.cloudConflictModal.hidden === false
      && notifications.slice(beforeConflictNotices).some(n => n.text.includes('冲突') || n.text.includes('更新'))
      && els.cloudConflictText.textContent.includes('v2'),
      'record action opens existing conflict modal and notifies user');
    e2.QuizCloudUI.conflictAction('cancel');
    ok(els.cloudConflictModal.hidden === true, 'conflict can still be cancelled after record action');
  }

  section('9. Cloud UI refresh per subject + conflict bound to original manager');
  {
    // 独立沙箱：模拟单页应用按科目切换同步管理器，冲突弹窗保持打开后再切科。
    const e3 = loadModules();
    const mkEl = o => {
      const classes = new Set();
      const el = Object.assign({hidden: false, value: '', textContent: '', className: '', open: false}, o || {});
      el.classList = {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c),
        toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : !!force; if (on) classes.add(c); else classes.delete(c); return on; },
      };
      return el;
    };
    const ids = ['cloudFold', 'cloudAuthBox', 'cloudUserBox', 'cloudAdminFold', 'cloudWho', 'cloudQuota',
      'cloudStatus', 'cloudMsg', 'cloudAuthMsg', 'cloudTabLogin', 'cloudTabRegister', 'cloudInviteWrap',
      'cloudAuthBtn', 'cloudConflictModal', 'cloudConflictText'];
    const els = {};
    ids.forEach(id => { els[id] = mkEl({hidden: id === 'cloudAdminFold' || id === 'cloudConflictModal'}); });
    const docHandlers = {};
    e3.document = {
      querySelector: sel => (sel.startsWith('#') && sel.slice(1) in els) ? els[sel.slice(1)] : null,
      addEventListener: (type, fn) => { (docHandlers[type] = docHandlers[type] || []).push(fn); },
    };
    const storage = createStorage({
      'xxtquiz::bigdata::cloud': JSON.stringify({user: 'alice', userId: 7, version: 2, dirty: true, syncedAt: 0, sizeBytes: 0}),
    });
    const user = {id: 7, username: 'alice', role: 'user', quota_bytes: 5242880, used_bytes: 1024};
    const makeAdapter = name => {
      const calls = [];
      const ad = {
        name, calls, cloudRecord: null,
        async me() { calls.push({method: 'me'}); return {user: clone(user)}; },
        async getRecord(subject) {
          calls.push({method: 'getRecord', subject});
          return {record: ad.cloudRecord ? clone(ad.cloudRecord) : null};
        },
        async putRecord(subject, payload) {
          calls.push({method: 'putRecord', subject, payload: clone(payload)});
          const version = (ad.cloudRecord ? ad.cloudRecord.version : 0) + 1;
          ad.cloudRecord = {version, state: clone(payload.state), size_bytes: 10};
          return {record: clone(ad.cloudRecord)};
        },
      };
      return ad;
    };
    const adapterA = makeAdapter('A');
    const adapterB = makeAdapter('B');
    adapterA.cloudRecord = {
      version: 3, size_bytes: 10,
      state: {mode: 'quiz', attempts: {1: {total: 2, wrong: 1, lastWrongAt: 5, lastPick: 'B'}}},
    };
    const stateA = {mode: 'quiz', attempts: {1: {total: 1, wrong: 1, lastWrongAt: 9, lastPick: 'A'}}};
    const stateB = {mode: 'quiz', attempts: {2: {total: 3, wrong: 0, lastWrongAt: 0, lastPick: 'C'}},
      right: {2: 1}};
    const appliedA = [];
    const appliedB = [];
    const mgrA = e3.QuizHybrid.createSyncManager({
      adapter: adapterA, subject: 'bigdata', localKey: 'xxtquiz::bigdata', storage,
      getState: () => stateA, applyState: s => { appliedA.push(clone(s)); Object.assign(stateA, clone(s)); }, now: () => 1000,
    });
    const mgrB = e3.QuizHybrid.createSyncManager({
      adapter: adapterB, subject: 'english', localKey: 'xxtquiz::english', storage,
      getState: () => stateB, applyState: s => { appliedB.push(clone(s)); Object.assign(stateB, clone(s)); }, now: () => 2000,
    });
    let current = {mgr: mgrA, state: stateA, adapter: adapterA};
    e3.QuizCloudUI.init({
      adapter: adapterA,
      getManager: () => current.mgr,
      getState: () => current.state,
      explain: undefined,
      confirmImpl: () => true,
    });
    await new Promise(r => setTimeout(r, 0));
    ok(els.cloudUserBox.hidden === false && els.cloudWho.textContent === 'alice'
      && mgrA.readMeta().dirty === true && mgrA.readMeta().version === 2,
      'init restores session and binds current subject manager');

    // 切到另一科：refresh 保留登录态，只切换 manager/getState/adapter 并初始化新科目元数据。
    current = {mgr: mgrB, state: stateB, adapter: adapterB};
    e3.QuizCloudUI.refresh({
      adapter: adapterB,
      getManager: () => current.mgr,
      getState: () => current.state,
    });
    const metaB = JSON.parse(storage.getItem('xxtquiz::english::cloud') || 'null');
    ok(els.cloudWho.textContent === 'alice' && els.cloudUserBox.hidden === false
      && metaB && metaB.user === 'alice' && metaB.userId === 7 && metaB.version === 0 && metaB.dirty === true
      && els.cloudStatus.textContent.includes('未上传')
      && JSON.parse(storage.getItem('xxtquiz::bigdata::cloud')).version === 2,
      'refresh keeps login, initializes new subject meta and shows its sync status without touching old subject');

    // 在原科目 A 触发冲突，随后立刻切到科目 B 的界面上下文，冲突处理仍应调用 A 的 manager。
    current = {mgr: mgrA, state: stateA, adapter: adapterA};
    e3.QuizCloudUI.refresh({adapter: adapterA, getManager: () => current.mgr, getState: () => current.state});
    mgrA.markDirty();
    ok(e3.QuizCloudUI.handleRecordAction() === true, 'record action starts sync on subject A');
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    ok(els.cloudConflictModal.hidden === false && els.cloudConflictText.textContent.includes('v3'),
      'conflict from subject A opens modal with cloud record v3');
    current = {mgr: mgrB, state: stateB, adapter: adapterB};
    e3.QuizCloudUI.refresh({adapter: adapterB, getManager: () => current.mgr, getState: () => current.state});
    const meCallsA = adapterA.calls.filter(c => c.method === 'me').length;
    e3.QuizCloudUI.conflictAction('merge');
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    const putA = adapterA.calls.filter(c => c.method === 'putRecord');
    const putB = adapterB.calls.filter(c => c.method === 'putRecord');
    ok(putA.length === 1 && putA[0].subject === 'bigdata' && putA[0].payload.base_version === 3
      && putA[0].payload.state.attempts['1'].total === 2 && putA[0].payload.state.attempts['1'].lastPick === 'A'
      && putA[0].payload.state.attempts['1'].lastWrongAt === 9
      && putB.length === 0 && appliedA.length === 1 && appliedB.length === 0
      && adapterB.calls.filter(c => c.method === 'me').length === 1
      && adapterA.calls.filter(c => c.method === 'me').length === meCallsA,
      'conflict merge after subject switch resolves with original subject manager and uploads A only');
    ok(els.cloudConflictModal.hidden === true
      && JSON.parse(storage.getItem('xxtquiz::bigdata::cloud')).version === 4
      && JSON.parse(storage.getItem('xxtquiz::bigdata::cloud')).dirty === false
      && JSON.parse(storage.getItem('xxtquiz::english::cloud')).version === 0
      && els.cloudMsg.textContent.includes('合并'),
      'merge updates A meta only and keeps modal closed');
  }

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(err => {
  console.error('TEST CRASH:', err && err.stack || err);
  process.exit(1);
});
