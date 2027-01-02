// 本地预发布预览回归测试：通过「启动刷题.cmd --port 0」启动真实本地服务（隐藏窗口），
// 校验新版 SPA、本地题库全量解析、typeCounts、题号索引、考纲标签、模考与隐藏云入口；不连 MySQL/线上。
// 用法：node _local_preview_test.js
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TOOL_DIR = path.resolve(__dirname, '..');
const COURSE_ROOT = path.resolve(TOOL_DIR, '..');
const SPA_FILE = path.join(COURSE_ROOT, '_部署', 'quiz', 'index.html');
const ROOT_INDEX = path.join(COURSE_ROOT, '_部署', 'index.html');
const DATA_DIR = path.join(COURSE_ROOT, '题目', '习近平经济思想概论', '数据');
const QUESTIONS = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'questions.json'), 'utf8')).questions;
const TAG_FILE = JSON.parse(fs.readFileSync(path.join(DATA_DIR, '_考纲标签.json'), 'utf8'));
// 形势与政策：274 题均已补充 AI整理解析，读取本地题库做接入与解析一致性断言。
const XINGSHI_DATA_DIR = path.join(COURSE_ROOT, '题目', '形势与政策', '数据');
const XINGSHI_QUESTIONS = JSON.parse(fs.readFileSync(path.join(XINGSHI_DATA_DIR, 'questions.json'), 'utf8')).questions;
const XINGSHI_TAG_FILE = JSON.parse(fs.readFileSync(path.join(XINGSHI_DATA_DIR, '_考纲标签.json'), 'utf8'));

let checks = 0;
let fails = 0;
// 统一断言入口：累加断言总数并打印 ASCII 结果，便于隐藏进程下读取日志。
function ok(cond, msg) {
  checks++;
  console.log((cond ? '  OK ' : '  FAIL ') + msg);
  if (!cond) fails++;
}
const section = title => console.log('\n== ' + title + ' ==');

// 等待启动脚本输出实际本地地址；超时抛出已收集的输出，便于定位启动失败。
function waitForUrl(child, getOut) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const m = /http:\/\/127\.0\.0\.1:(\d+)\/quiz\//.exec(getOut());
      if (m) {
        clearInterval(timer);
        resolve(m[0]);
      } else if (Date.now() - started > 20000) {
        clearInterval(timer);
        reject(new Error('preview URL not printed in time; output=' + getOut()));
      }
    }, 150);
  });
}

// 发请求并按内容类型解析 JSON 或文本；默认手工处理重定向以核对跳转地址。
async function httpReq(base, pathname, options) {
  const opts = Object.assign({redirect: 'manual'}, options || {});
  const resp = await fetch(base + pathname, opts);
  const text = await resp.text();
  let data = text;
  try { data = JSON.parse(text); } catch (e) {}
  return {status: resp.status, headers: resp.headers, data};
}

// 校验首页跳转、Vue 构建产物托管、config.js 同源改写与静态资源；云入口由 health 关闭。
async function checkPage(base) {
  section('page');
  let r = await httpReq(base, '/?subject=xi-econ');
  ok(r.status === 302 && r.headers.get('location') === '/quiz/?subject=xi-econ', 'root keeps query and redirects to /quiz/');
  r = await httpReq(base, '/quiz?subject=xi-econ');
  ok(r.status === 302 && r.headers.get('location') === '/quiz/?subject=xi-econ', '/quiz adds trailing slash and keeps query');

  // 本地预览服务对 / 走 302，不执行根静态页，因此对生成的根跳转页做静态断言。
  const rootHtml = fs.readFileSync(ROOT_INDEX, 'utf8');
  ok(rootHtml.includes('location.search || location.hash')
    && rootHtml.includes('location.replace("/quiz/" + location.search + location.hash)'),
    'root redirect page keeps explicit query/hash forwarding to /quiz/');
  ok(rootHtml.includes('xxtquiz::last-subject') && rootHtml.includes('/quiz/?subject=')
    && rootHtml.includes('encodeURIComponent') && rootHtml.includes('location.replace("/quiz/")')
    && rootHtml.includes('http-equiv="refresh"'),
    'root redirect page falls back to last subject or /quiz/ with meta refresh fallback');

  const rawSpa = fs.readFileSync(SPA_FILE, 'utf8');
  r = await httpReq(base, '/quiz/?subject=xi-econ');
  const html = String(r.data || '');
  ok(r.status === 200 && r.headers.get('x-quiz-mode') === 'local-preview', '/quiz/ served by local preview');
  ok(html === rawSpa, '/quiz/ equals local _部署\\quiz\\index.html byte for byte');
  const jsAsset = /\/quiz\/assets\/index-[\w-]+\.js/.exec(html);
  const cssAsset = /\/quiz\/assets\/index-[\w-]+\.css/.exec(html);
  ok(!!jsAsset && !!cssAsset && html.includes('./config.js'),
    '/quiz/ is the Vue build entry (hashed assets + runtime config.js)');
  ok(!html.includes('@@SUBJECTS_JSON@@') && !html.includes('var QUIZ_BANK'),
    '/quiz/ is not the legacy single-subject page');

  r = await httpReq(base, '/quiz/config.js');
  const cfg = String(r.data || '');
  ok(r.status === 200 && /javascript/.test(r.headers.get('content-type') || ''), 'config.js served as javascript');
  ok(cfg.includes('window.__QUIZ_CONFIG__') && /"apiBase":\s*"\/api\/cloud"/.test(cfg),
    'config.js apiBase rewritten to same-origin /api/cloud for local preview');
  ok(!/"subjects"\s*:/.test(cfg) && /"uiConfig"\s*:/.test(cfg),
    'config.js omits static subjects list (loaded dynamically from /api/cloud/subjects)');

  r = await httpReq(base, jsAsset[0]);
  ok(r.status === 200 && /javascript/.test(r.headers.get('content-type') || '') && String(r.data).length > 20000,
    'bundled index.js asset served with js mime');
  r = await httpReq(base, cssAsset[0]);
  const css = String(r.data || '');
  ok(r.status === 200 && /text\/css/.test(r.headers.get('content-type') || '')
    && css.includes('.q-dock') && css.includes('[hidden]'),
    'bundled css asset carries the legacy dark theme (q-dock, [hidden])');

  r = await httpReq(base, '/quiz/%2e%2e%2f%2e%2e%2fpackage.json');
  ok(r.status === 404, 'encoded path traversal out of _部署\\quiz is refused');
  r = await httpReq(base, '/quiz/nope.js');
  ok(r.status === 404, 'missing asset returns 404');
}

// 校验健康检查、本地测试云账号登录与科目列表。
async function checkCatalog(base) {
  section('catalog');
  let r = await httpReq(base, '/api/cloud/health');
  ok(r.status === 200 && r.data && r.data.ok === true && r.data.service === 'quiz-cloud',
    'health returns {ok:true, service:"quiz-cloud"} so local cloud sync can be tested');
  const loginRes = await httpReq(base, '/api/cloud/login', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({username: 'test', password: 'test1234'}),
  });
  ok(loginRes.status === 200 && loginRes.data && loginRes.data.user && loginRes.data.user.username === 'test',
    'local memory test account (test/test1234) can log in');
  r = await httpReq(base, '/api/cloud/subjects');
  const subjects = (r.data && r.data.subjects) || [];
  const xi = subjects.find(s => s.key === 'xi-econ');
  const big = subjects.find(s => s.key === 'bigdata');
  ok(r.status === 200 && !!xi && xi.questionCount === 674
    && xi.counts.single === 320 && xi.counts.multi === 150 && xi.counts.judge === 150 && xi.counts.short === 54,
    'subjects include xi-econ with 674 questions (320/150/150/54)');
  ok(!!big && big.questionCount === 337 && xi && xi.version === 1,
    'subjects include bigdata and version metadata');
}

// 翻页拉取 xi-econ 全量题目，与本地 questions.json 的题干/答案/解析逐题核对。
async function checkQuestions(base) {
  section('questions');
  const localById = new Map(QUESTIONS.map(q => [q.id, q]));
  const seen = new Map();
  let first = null;
  let itemsAllHaveFields = true;
  for (let offset = 0; offset < 674; offset += 200) {
    const r = await httpReq(base, `/api/cloud/subjects/xi-econ/questions?offset=${offset}&limit=200`);
    if (!first) first = r;
    ok(r.status === 200 && Array.isArray(r.data.items) && r.data.items.length === Math.min(200, 674 - offset)
      && r.data.total === 674 && r.data.typeCounts
      && r.data.typeCounts.single === 320 && r.data.typeCounts.multi === 150
      && r.data.typeCounts.judge === 150 && r.data.typeCounts.short === 54,
      `page offset=${offset} has 674 total and typeCounts 320/150/150/54`);
    for (const item of r.data.items || []) {
      seen.set(item.id, item);
      const q = localById.get(item.id);
      if (!q || q.stem !== item.stem || q.answer !== item.answer || q.explain !== item.explain
        || q.explainSource !== item.explainSource || q.type !== item.type
        || q.chapter !== item.chapter || JSON.stringify(q.points) !== JSON.stringify(item.points)) {
        itemsAllHaveFields = false;
      }
    }
  }
  ok(seen.size === 674 && itemsAllHaveFields,
    'all 674 served questions match local questions.json including rewritten explains');
  const item1 = seen.get(1);
  const local1 = localById.get(1);
  ok(!!item1 && !!local1 && item1.explain === local1.explain && item1.explainSource === 'AI整理',
    'question #1 carries local AI整理 explain');
  const firstPage = first && first.data ? first.data : {};
  ok(Array.isArray(firstPage.items) && firstPage.items[0].type === 'single' && firstPage.hasMore === true,
    'default first page starts with single group and reports hasMore');

  const rankOf = t => ['single', 'multi', 'judge', 'short'].indexOf(['single', 'multi', 'judge'].includes(t) ? t : 'short');
  const isGrouped = arr => Array.isArray(arr) && arr.every((q, i) => i === 0 || rankOf(arr[i - 1].type) <= rankOf(q.type));
  const seqIdx = await httpReq(base, '/api/cloud/subjects/xi-econ/question-index?order=seq&limit=1000');
  const randIdx = await httpReq(base, '/api/cloud/subjects/xi-econ/question-index?order=rand&seed=preview-1&limit=1000');
  ok(seqIdx.status === 200 && isGrouped(seqIdx.data.items),
    'seq order groups xi-econ questions as single -> multi -> judge -> short');
  ok(randIdx.status === 200 && isGrouped(randIdx.data.items),
    'rand order keeps type blocks in single -> multi -> judge -> short order');

  let r = await httpReq(base, '/api/cloud/subjects/xi-econ/questions?types=multi&limit=5');
  const multi = r.data || {};
  ok(r.status === 200 && multi.total === 150 && multi.items.length === 5
    && multi.items.every(q => q.type === 'multi') && multi.typeCounts && multi.typeCounts.single === 320,
    'types=multi filters pool to 150 while typeCounts still reports full single/multi/judge');
}

// 校验新科目「形势与政策」：274 题、全部含 AI整理 解析、6 章 / 18 知识点标签与 274 条题号索引。
async function checkXingshiPolicy(base) {
  section('xingshi-policy');
  const subjectsRes = await httpReq(base, '/api/cloud/subjects');
  const xingshi = ((subjectsRes.data && subjectsRes.data.subjects) || []).find(s => s.key === 'xingshi-policy');
  ok(subjectsRes.status === 200 && !!xingshi && xingshi.questionCount === 274
    && xingshi.counts.single === 96 && xingshi.counts.multi === 79 && xingshi.counts.judge === 99,
    'subjects include xingshi-policy with 274 questions (96/79/99)');

  const localById = new Map(XINGSHI_QUESTIONS.map(q => [q.id, q]));
  const seen = new Map();
  let allMatchAndExplained = true;
  for (let offset = 0; offset < 274; offset += 200) {
    const r = await httpReq(base, `/api/cloud/subjects/xingshi-policy/questions?offset=${offset}&limit=200`);
    ok(r.status === 200 && Array.isArray(r.data.items) && r.data.items.length === Math.min(200, 274 - offset)
      && r.data.total === 274 && r.data.typeCounts
      && r.data.typeCounts.single === 96 && r.data.typeCounts.multi === 79
      && r.data.typeCounts.judge === 99,
      `xingshi-policy page offset=${offset} has 274 total and typeCounts 96/79/99`);
    for (const item of r.data.items || []) {
      seen.set(item.id, item);
      const q = localById.get(item.id);
      if (!q || q.stem !== item.stem || q.answer !== item.answer || q.explain !== item.explain
        || q.explainSource !== item.explainSource || q.type !== item.type
        || q.chapter !== item.chapter || JSON.stringify(q.points) !== JSON.stringify(item.points)
        || !item.explain || item.explainSource !== 'AI整理') {
        allMatchAndExplained = false;
      }
    }
  }
  ok(seen.size === 274 && allMatchAndExplained,
    'all 274 xingshi-policy questions match local questions.json and carry AI整理 explains');

  const tagsRes = await httpReq(base, '/api/cloud/subjects/xingshi-policy/tags');
  const tags = tagsRes.data || {};
  ok(tagsRes.status === 200 && Array.isArray(tags.chapters) && tags.chapters.length === 6
    && Array.isArray(tags.points) && tags.points.length === 18,
    'xingshi-policy tags returns 6 chapters and 18 points');
  ok(tags.chapters && tags.questions
    && JSON.stringify(tags.chapters.map(c => c.key)) === JSON.stringify(XINGSHI_TAG_FILE.chapters.map(c => c.key))
    && Object.keys(tags.questions).length === 274
    && Object.keys(tags.questions).length === Object.keys(XINGSHI_TAG_FILE.questions).length,
    'xingshi-policy tags catalog and 274 mappings mirror _考纲标签.json');

  const idxRes = await httpReq(base, '/api/cloud/subjects/xingshi-policy/question-index?offset=0&limit=1000');
  const idx = idxRes.data || {};
  ok(idxRes.status === 200 && idx.total === 274 && Array.isArray(idx.items) && idx.items.length === 274
    && idx.hasMore === false,
    'xingshi-policy question-index returns all 274 lightweight entries');
}

// 校验全量题号索引、考纲标签与模考组卷接口。
async function checkIndexTagsExam(base) {
  section('index / tags / exam');
  let r = await httpReq(base, '/api/cloud/subjects/xi-econ/question-index?offset=0&limit=1000');
  const idx = r.data || {};
  ok(r.status === 200 && idx.total === 674 && idx.items.length === 674
    && idx.items.every(it => Number.isInteger(it.id) && it.type && it.chapter && Array.isArray(it.points))
    && idx.hasMore === false,
    'question-index returns all 674 lightweight entries in one request');

  r = await httpReq(base, '/api/cloud/subjects/xi-econ/tags');
  const tags = r.data || {};
  ok(r.status === 200 && Array.isArray(tags.chapters) && tags.chapters.length === 15
    && Array.isArray(tags.points) && tags.points.length === 15,
    'tags returns 15 chapters and 15 points');
  ok(tags.chapters && tags.questions
    && JSON.stringify(tags.chapters.map(c => c.key)) === JSON.stringify(TAG_FILE.chapters.map(c => c.key))
    && Object.keys(tags.questions).length === Object.keys(TAG_FILE.questions).length,
    'tags catalog and question mapping mirror _考纲标签.json');

  r = await httpReq(base, '/api/cloud/subjects/xi-econ/exam', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({ratio: {single: 40, multi: 15, judge: 15}}),
  });
  const exam = r.data || {};
  ok(r.status === 200 && Array.isArray(exam.items) && exam.items.length === 70
    && exam.counts && exam.counts.single === 40 && exam.counts.multi === 15 && exam.counts.judge === 15
    && exam.items.every(q => q.uid && q.options),
    'exam POST uses requested ratio and returns 70 full questions');

  r = await httpReq(base, '/api/cloud/subjects/xi-econ/exam', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({ratio: {single: 0}}),
  });
  ok(r.status === 400 && r.data && r.data.error === 'invalid_ratio',
    'exam rejects invalid ratio with 400 invalid_ratio');
}

// 启动 cmd 入口并跑完全部检查，最后终止整个进程树并确认无残留。
async function run() {
  let out = '';
  let err = '';
  const child = spawn('cmd.exe', ['/d', '/c', '启动刷题.cmd', '--port', '0', '--local-cloud'], {
    cwd: COURSE_ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', c => { out += c.toString('utf8'); });
  child.stderr.on('data', c => { err += c.toString('utf8'); });
  try {
    const url = await waitForUrl(child, () => out);
    const base = new URL(url).origin;
    ok(/期末刷题本地预览已启动/.test(out) || /本地预览/.test(out), 'cmd prints local preview startup output');
    ok(out.includes(url), 'cmd prints actual local URL ' + url);
    await checkPage(base);
    await checkCatalog(base);
    await checkQuestions(base);
    await checkXingshiPolicy(base);
    await checkIndexTagsExam(base);
  } finally {
    if (child.pid) {
      const killRes = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'});
      if (killRes && killRes.error) {
        try { child.kill('SIGKILL'); } catch (e) {}
      } else {
        try { child.kill(); } catch (e) {}
      }
    }
    try { if (child.stdout) child.stdout.destroy(); } catch (e) {}
    try { if (child.stderr) child.stderr.destroy(); } catch (e) {}
    try { child.unref(); } catch (e) {}
    await new Promise(r => setTimeout(r, 250));
  }
  if (err.trim()) console.log('stderr: ' + err.trim().slice(0, 500));
}

(async () => {
  await run();
  if (fails) {
    console.error(`\nFAILED: ${fails} / ${checks} checks failed`);
    process.exit(1);
  }
  console.log(`\nALL PASSED (${checks} checks)`);
  process.exit(0);
})().catch(err => {
  console.error('TEST CRASH:', (err && err.stack) || err);
  process.exit(1);
});
