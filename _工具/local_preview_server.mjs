#!/usr/bin/env node
// 本地预发布预览服务：用本地 questions.json 启动现有云端后端（内存仓库），并托管最新本地构建的 /quiz/ SPA。
// 不连接 MySQL、不修改线上；页面和接口均来自当前工作区，用于发布前本地验收。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../云端存储/lib/app.js';
import { hashPassword } from '../云端存储/lib/auth.js';
import { createService, loadConfig } from '../云端存储/lib/service.js';
import { importBanks } from '../云端存储/scripts/import_questions.mjs';
import { createMemoryRepository } from '../云端存储/自测/memory-repository.js';

const LOCAL_TEST_USER = String(process.env.LOCAL_TEST_USER || 'test').trim().toLowerCase() || 'test';
const LOCAL_TEST_PASS = String(process.env.LOCAL_TEST_PASS || 'test1234');
const DEFAULT_REMOTE_API = String(process.env.LOCAL_CLOUD_API || 'https://api.774822.xyz/api/cloud').replace(/\/+$/, '');
const REMOTE_ORIGIN = String(process.env.LOCAL_CLOUD_ORIGIN || 'https://quiz.774822.xyz');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COURSE_ROOT = path.resolve(HERE, '..');
const QUESTIONS_ROOT = path.join(COURSE_ROOT, '题目');
const REGISTRY_PATH = path.join(QUESTIONS_ROOT, '_科目索引.json');
// Vue 构建产物目录（_部署\quiz）：index.html + assets/* + config.js 都由 build_quiz.py --static 生成。
const QUIZ_DIR = path.join(COURSE_ROOT, '_部署', 'quiz');
const DEFAULT_PORT = 8765;

// 解析命令行参数：--port 指定起始端口（0 为随机端口），--open 启动后打开默认浏览器，--local-cloud 切换为纯内存云账号。
function parseArgs(argv) {
  const opts = {port: DEFAULT_PORT, open: false, localCloud: false};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--open') {
      opts.open = true;
    } else if (arg === '--local-cloud') {
      opts.localCloud = true;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const raw = arg === '--port' ? argv[++i] : arg.slice('--port='.length);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error('--port 需为 0–65535 的整数');
      opts.port = n;
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法：node local_preview_server.mjs [--port 8765] [--open] [--local-cloud]');
      process.exit(0);
    } else {
      throw new Error('未知参数：' + arg);
    }
  }
  return opts;
}

// 端口监听（Promise 化）：便于遇到端口占用时顺序重试。
function listenOnce(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

// 从起始端口开始最多尝试 20 个端口；全部占用时抛出明确错误。
async function listenWithFallback(server, startPort) {
  if (startPort === 0) {
    await listenOnce(server, 0);
    return server.address().port;
  }
  let lastErr = null;
  for (let offset = 0; offset < 20; offset++) {
    try {
      await listenOnce(server, startPort + offset);
      return server.address().port;
    } catch (err) {
      lastErr = err;
      if (!err || err.code !== 'EADDRINUSE') throw err;
    }
  }
  throw new Error(`端口 ${startPort} 附近都被占用：${lastErr ? lastErr.message : '无可用端口'}`);
}

// 发送 JSON 响应并禁止缓存，保证每次刷新都读本地最新结果。
function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

// 页面本体来自 _部署\quiz\index.html；运行时配置改写成同源 /api/cloud，
// 这样本地预览既用当前工作区构建的前端，也不会打到线上账号系统。
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function localApiConfig(raw) {
  // 只改 apiBase，其余科目清单 / 界面配置保持构建产物原样；格式由 build_quiz.py 生成，改不动就报错。
  if (/"apiBase"\s*:\s*"[^"]*"/.test(raw)) return raw.replace(/"apiBase"\s*:\s*"[^"]*"/, '"apiBase": "/api/cloud"');
  throw new Error('_部署\\quiz\\config.js 里找不到 apiBase，请重新运行 build_quiz.py --static');
}

function readQuizFile(rel) {
  const target = path.resolve(QUIZ_DIR, rel);
  // 防路径穿越：只允许读 _部署\quiz 目录内的文件。
  if (target !== QUIZ_DIR && !target.startsWith(QUIZ_DIR + path.sep)) return null;
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
  return {target, ext: path.extname(target).toLowerCase()};
}

function loadLocalSpaHtml() {
  const found = readQuizFile('index.html');
  if (!found) throw new Error('缺少新版页面：_部署\\quiz\\index.html，请先运行 build_quiz.py --static');
  return fs.readFileSync(found.target, 'utf8');
}

// 发送一个 /quiz/ 下的静态资源（index.html / config.js 之外都是原样输出）。
function sendQuizAsset(res, rel) {
  const found = readQuizFile(rel);
  if (!found) {
    res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end('未找到：/quiz/' + rel);
    return true;
  }
  let body = fs.readFileSync(found.target);
  try {
    // 只有运行时配置文件需要改写接口地址；打包产物按原样吐出。
    if (rel === 'config.js') body = Buffer.from(localApiConfig(body.toString('utf8')), 'utf8');
  } catch (err) {
    res.writeHead(500, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end('本地预览配置改写失败：' + (err && err.message ? err.message : err));
    return true;
  }
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[found.ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Quiz-Mode': 'local-preview',
  });
  res.end(body);
  return true;
}

// 打开系统默认浏览器（Windows 用 start，macOS 用 open，其它用 xdg-open）。
function openBrowser(url) {
  let cmd = 'xdg-open';
  let args = [url];
  const opts = {stdio: 'ignore', detached: true};
  if (process.platform === 'win32') {
    cmd = 'cmd';
    args = ['/c', 'start', '', url];
    opts.windowsHide = true;
  } else if (process.platform === 'darwin') {
    cmd = 'open';
  }
  try {
    spawn(cmd, args, opts).unref();
  } catch (err) {
    console.error('无法自动打开浏览器，请手动访问：' + url);
  }
}

// 启动本地后端：复用传入的内存仓库导入本地题库，不读取 .env、不连接 MySQL。
// 首次创建仓库时预置本地测试账号（仅内存，重启清空，避免污染线上账号）。
async function createLocalBackend(existingRepo) {
  const repository = existingRepo || createMemoryRepository();
  const config = loadConfig({COOKIE_INSECURE: '1', ALLOWED_ORIGINS: ''});
  if (!existingRepo && await repository.countUsers() === 0) {
    const passwordHash = await hashPassword(LOCAL_TEST_PASS);
    await repository.createUser({
      username: LOCAL_TEST_USER,
      passwordHash,
      role: 'admin',
      quotaBytes: config.defaultQuotaBytes,
      status: 'active',
      nowMs: Date.now(),
    });
  }
  const imported = await importBanks({
    repository,
    registryPath: REGISTRY_PATH,
    questionsRoot: QUESTIONS_ROOT,
    log: () => {},
  });
  const service = createService({repository, config});
  const app = createApp({service, config});
  return {app, imported, repository};
}

// 读取 HTTP 请求体（用于反向代理转发到线上云同步服务）。
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// 改写线上 Set-Cookie，使其能在 http://127.0.0.1 本地预览源下正常保存与回传。
function rewriteLocalCookie(cookie) {
  return String(cookie || '')
    .replace(/;\s*Domain=[^;]*/gi, '')
    .replace(/;\s*Secure/gi, '')
    .replace(/;\s*SameSite=None/gi, '; SameSite=Lax');
}

// 将非题库类 /api/cloud/* 或 /api/ai-secrets-vault 请求透明代理到线上云同步 API，实现「本地题库 + 线上账号同步互通」。
async function proxyToRemoteCloud(req, res, subPath, search, baseUrlOverride) {
  const targetUrl = (baseUrlOverride || DEFAULT_REMOTE_API) + subPath + (search || '');
  const method = String(req.method || 'GET').toUpperCase();
  const headers = {};
  if (req.headers['cookie']) headers['Cookie'] = req.headers['cookie'];
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  if (req.headers['accept']) headers['Accept'] = req.headers['accept'];
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) headers['Origin'] = REMOTE_ORIGIN;
  const init = {method, headers};
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const raw = await readRawBody(req);
    if (raw.length) init.body = raw;
  }
  const upstream = await fetch(targetUrl, init);
  const respHeaders = {'Cache-Control': 'no-store'};
  const ct = upstream.headers.get('content-type');
  if (ct) respHeaders['Content-Type'] = ct;
  const setCookies = typeof upstream.headers.getSetCookie === 'function'
    ? upstream.headers.getSetCookie()
    : (upstream.headers.get('set-cookie') ? [upstream.headers.get('set-cookie')] : []);
  if (setCookies.length) respHeaders['Set-Cookie'] = setCookies.map(rewriteLocalCookie);
  const buf = Buffer.from(await upstream.arrayBuffer());
  respHeaders['Content-Length'] = buf.length;
  res.writeHead(upstream.status, respHeaders);
  res.end(buf);
}

// 处理一个 HTTP 请求：首页跳 /quiz/，静态页改写 API 基址；题库走本地内存仓库，云账号默认直连线上（可 --local-cloud 切回内存）。
function createRequestHandler(getApp, controls, opts) {
  const useRemoteCloud = !(opts && opts.localCloud);
  return (req, res) => {
    const rawUrl = req.url || '/';
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = parsed.pathname;

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(302, {Location: '/quiz/' + parsed.search, 'Cache-Control': 'no-store'});
      res.end();
      return;
    }
    if (req.method === 'GET' && pathname === '/quiz') {
      res.writeHead(302, {Location: '/quiz/' + parsed.search, 'Cache-Control': 'no-store'});
      res.end();
      return;
    }
    if (req.method === 'GET' && pathname === '/__local') {
      const panel = renderLocalPanelHtml(useRemoteCloud);
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end(panel);
      return;
    }
    if (req.method === 'POST' && pathname === '/__local/reload') {
      Promise.resolve(controls.reload())
        .then(info => sendJson(res, 200, Object.assign({ok: true}, info)))
        .catch(err => sendJson(res, err && err.code === 'BUSY' ? 409 : 500, {ok: false, error: err && err.message ? err.message : String(err)}));
      return;
    }
    if (req.method === 'POST' && pathname === '/__local/rebuild') {
      Promise.resolve(controls.rebuildAndReload())
        .then(info => sendJson(res, 200, Object.assign({ok: true}, info)))
        .catch(err => sendJson(res, err && err.code === 'BUSY' ? 409 : 500, {ok: false, error: err && err.message ? err.message : String(err)}));
      return;
    }
    if (req.method === 'POST' && pathname === '/__local/restart') {
      sendJson(res, 200, {ok: true, message: '正在重启服务进程…'});
      setTimeout(() => controls.restartProcess(), 120);
      return;
    }
    if (req.method === 'GET' && (pathname === '/quiz/' || pathname === '/quiz/index.html')) {
      try {
        const html = loadLocalSpaHtml();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Quiz-Mode': 'local-preview',
        });
        res.end(html);
      } catch (err) {
        res.writeHead(500, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
        res.end('本地预览页加载失败：' + (err && err.message ? err.message : err));
      }
      return;
    }
    // Vue 构建产物是多文件（assets/*、config.js），逐个按静态资源吐出。
    if (req.method === 'GET' && pathname.startsWith('/quiz/')) {
      sendQuizAsset(res, pathname.slice('/quiz/'.length));
      return;
    }
    if (req.method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === '/api/ai-proxy' || pathname.startsWith('/api/ai-proxy/')) {
      // 零日志轻量 AI 跨域反代始终由本地后端处理器承载（不经过远程云同步代理）。
      const app = getApp();
      Promise.resolve(app(req, res)).catch(() => {
        if (!res.headersSent) {
          sendJson(res, 502, {error: 'upstream_error', message: 'AI 反代请求失败'});
        } else {
          res.end();
        }
      });
      return;
    }
    if (pathname === '/api/ai-secrets-vault' || pathname === '/api/ai-secrets-vault/') {
      if (useRemoteCloud) {
        let remoteOrigin = '';
        try { remoteOrigin = new URL(DEFAULT_REMOTE_API).origin; } catch (e) { remoteOrigin = ''; }
        if (remoteOrigin) {
          proxyToRemoteCloud(req, res, '/api/ai-secrets-vault', parsed.search, remoteOrigin).catch((err) => {
            if (!res.headersSent) {
              sendJson(res, 502, {ok: false, error: 'proxy_error', message: '连接线上云同步失败：' + (err && err.message ? err.message : err)});
            } else {
              res.end();
            }
          });
          return;
        }
      }
      const app = getApp();
      Promise.resolve(app(req, res)).catch((err) => {
        if (!res.headersSent) {
          sendJson(res, 500, {error: '本地预览接口异常：' + (err && err.message ? err.message : err)});
        } else {
          res.end();
        }
      });
      return;
    }
    if (pathname === '/api/cloud' || pathname.startsWith('/api/cloud/')) {
      const subPath = pathname.slice('/api/cloud'.length) || '/';
      // 题库/标签/索引/模考始终读取本地最新磁盘数据；账号与学习记录默认透明代理到线上云同步服务。
      const isLocalBankRoute = subPath === '/subjects' || subPath.startsWith('/subjects/');
      if (useRemoteCloud && !isLocalBankRoute) {
        proxyToRemoteCloud(req, res, subPath, parsed.search).catch((err) => {
          if (!res.headersSent) {
            sendJson(res, 502, {ok: false, error: 'proxy_error', message: '连接线上云同步失败：' + (err && err.message ? err.message : err)});
          } else {
            res.end();
          }
        });
        return;
      }
      const app = getApp();
      Promise.resolve(app(req, res)).catch((err) => {
        if (!res.headersSent) {
          sendJson(res, 500, {error: '本地预览接口异常：' + (err && err.message ? err.message : err)});
        } else {
          res.end();
        }
      });
      return;
    }
    res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'});
    res.end('未找到：' + pathname);
  };
}

// 本地控制页（/__local）：提供网页按钮触发题库重载/前端重建，不改动 _部署\quiz\index.html。
function renderLocalPanelHtml(useRemoteCloud) {
  const cloudNote = useRemoteCloud
    ? `<p>云同步模式：已直连线上（<b>${DEFAULT_REMOTE_API}</b>），可直接使用线上账号登录；本地题库仍读磁盘。</p>`
    : `<p>本地云同步测试账号：<b>${LOCAL_TEST_USER}</b> / <b>${LOCAL_TEST_PASS}</b>（仅内存，重启即清空）</p>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>本地预览控制面板</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#e2e8f0;font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
  .card{width:min(440px,90vw);background:#1e293b;border:1px solid #334155;border-radius:14px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.35)}
  h1{margin:0 0 8px;font-size:18px}
  p{margin:0 0 18px;color:#94a3b8;font-size:13px}
  .btns{display:flex;flex-wrap:wrap;gap:10px}
  button,a.btn{cursor:pointer;border:1px solid #475569;border-radius:8px;padding:10px 14px;background:#0f172a;color:#f8fafc;font-size:14px;text-decoration:none}
  button.primary{background:#2563eb;border-color:#2563eb}
  button:disabled{opacity:.55;cursor:wait}
  pre{margin:16px 0 0;padding:12px;background:#020617;border:1px solid #334155;border-radius:8px;white-space:pre-wrap;font-size:12px;color:#cbd5e1;min-height:44px}
</style>
</head>
<body>
  <div class="card">
    <h1>期末刷题本地预览 · 快速重启</h1>
    <p>仅作用于当前本地预览内存服务，不影响线上正式题库文件。</p>
    ${cloudNote}
    <div class="btns">
      <button id="reload" class="primary">↻ 重载本地题库</button>
      <button id="rebuild">🛠 重建前端并重载</button>
      <button id="restart">⟳ 重启整个服务</button>
      <a class="btn" href="/quiz/" target="_blank" rel="noopener">打开刷题页</a>
    </div>
    <pre id="log">就绪。</pre>
  </div>
<script>
const log = document.getElementById('log');
const btnReload = document.getElementById('reload');
const btnRebuild = document.getElementById('rebuild');
const btnRestart = document.getElementById('restart');
async function call(path, label) {
  btnReload.disabled = btnRebuild.disabled = btnRestart.disabled = true;
  log.textContent = label + '…';
  try {
    const r = await fetch(path, {method: 'POST'});
    const d = await r.json();
    if (!r.ok || !d.ok) throw new Error(d.error || ('HTTP ' + r.status));
    log.textContent = label + '完成\\n' + (d.message || '') + '\\n时间：' + new Date().toLocaleTimeString();
  } catch (e) {
    log.textContent = label + '失败：' + e.message;
  } finally {
    btnReload.disabled = btnRebuild.disabled = btnRestart.disabled = false;
  }
}
btnReload.onclick = () => call('/__local/reload', '重载本地题库');
btnRebuild.onclick = () => call('/__local/rebuild', '重建前端并重载');
btnRestart.onclick = () => call('/__local/restart', '重启整个服务（需经 启动刷题.cmd 启动）');
</script>
</body>
</html>`;
}

const BUILD_TIMEOUT_MS = 180000;
const RESTART_EXIT_CODE = 42;
const HOTKEY_HINT = '快捷键：[R] 快速重载题库  [B] 重建前端并重载  [S] 重启服务  [O] 打开浏览器  [Q/Ctrl+C] 停止  [Enter] 查看状态';

function nowTag() {
  return '[' + new Date().toLocaleTimeString('zh-CN', {hour12: false}) + ']';
}

function busyError() {
  const err = new Error('正在执行上一次重载/重建，请稍候');
  err.code = 'BUSY';
  return err;
}

// 终止可能挂住的构建子进程树（Windows 下用 taskkill /T /F 清理 npm/vite 孙进程）。
function killChildTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore', windowsHide: true,
      }).unref();
    } catch (e) { /* 忽略清理失败 */ }
    return;
  }
  try { child.kill('SIGTERM'); } catch (e) { /* 忽略清理失败 */ }
}

// 运行 build_quiz.py --static 重建 _部署\quiz 产物，仅在用户主动触发重建时调用。
// 带超时与进程树清理，避免构建卡住导致 busy 锁永久不释放。
function runStaticBuild() {
  const bundledPy = 'C:\\Users\\Study\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe';
  const py = fs.existsSync(bundledPy) ? bundledPy : 'python';
  const script = path.join(HERE, 'build_quiz.py');
  return new Promise((resolve, reject) => {
    const child = spawn(py, ['-X', 'utf8', script, '--dir', '..\\题目\\大数据分析', '--static'], {
      cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let out = '';
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => {
      killChildTree(child);
      finish(new Error(`build_quiz.py --static 超时（>${Math.round(BUILD_TIMEOUT_MS / 1000)}s），已终止子进程`));
    }, BUILD_TIMEOUT_MS);
    timer.unref();
    child.stdout.on('data', c => { out += c.toString('utf8'); });
    child.stderr.on('data', c => { out += c.toString('utf8'); });
    child.on('error', err => finish(err));
    child.on('close', code => {
      if (code === 0) finish(null, out.trim());
      else finish(new Error(`build_quiz.py --static 退出码 ${code}\n${out.trim().slice(-500)}`));
    });
  });
}

// 绑定交互式终端快捷键（仅 TTY）：兼容 raw 模式单键与回退行缓冲（如 r\r\n）；
// 每次重载/重建结束后重新确认 raw 模式，避免 Windows 终端在子进程结束后失灵。
function bindHotkeys(url, controls, shutdown) {
  if (!process.stdin || !process.stdin.isTTY) return () => {};
  const ensureRaw = () => {
    if (!process.stdin || !process.stdin.isTTY) return;
    try { process.stdin.setRawMode(true); } catch (e) { /* 部分宿主不支持 raw 模式，退回行输入 */ }
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
  };
  const restoreNormal = () => {
    if (!process.stdin || !process.stdin.isTTY) return;
    try { process.stdin.setRawMode(false); } catch (e) { /* 忽略 */ }
    try { process.stdin.pause(); } catch (e) { /* 忽略 */ }
  };
  ensureRaw();
  console.log(HOTKEY_HINT);
  process.stdin.on('data', (chunk) => {
    const raw = String(chunk || '');
    const norm = raw.trim().toLowerCase();
    if (raw.includes('\u0003') || norm === 'q') {
      shutdown();
      return;
    }
    if (norm === 'r') {
      if (controls.isBusy()) {
        console.log(`${nowTag()} [等待] 正在执行上一次重载/重建，请稍候…`);
        return;
      }
      console.log(`\n${nowTag()} 正在重载本地题库…`);
      controls.reload()
        .then(info => console.log(`${nowTag()} [OK] ${info.message}`))
        .catch(err => console.error(`${nowTag()} [ERR] 重载失败：${err && err.message ? err.message : err}`))
        .finally(() => {
          ensureRaw();
          console.log(HOTKEY_HINT);
        });
    } else if (norm === 'b') {
      if (controls.isBusy()) {
        console.log(`${nowTag()} [等待] 正在执行上一次重载/重建，请稍候…`);
        return;
      }
      console.log(`\n${nowTag()} 正在重建前端并重载本地题库…`);
      controls.rebuildAndReload()
        .then(info => console.log(`${nowTag()} [OK] ${info.message}`))
        .catch(err => console.error(`${nowTag()} [ERR] 重建失败：${err && err.message ? err.message : err}`))
        .finally(() => {
          ensureRaw();
          console.log(HOTKEY_HINT);
        });
    } else if (norm === 's') {
      controls.restartProcess();
    } else if (norm === 'o') {
      console.log(`${nowTag()} [OK] 正在打开浏览器：${url}`);
      openBrowser(url);
    } else if (raw === '\r' || raw === '\n' || raw === '\r\n' || norm === 'h' || norm === '?') {
      const state = controls.isBusy() ? '正在重载/重建中…' : '就绪，等待操作';
      console.log(`${nowTag()} [状态] ${state} | ${HOTKEY_HINT}`);
    }
  });
  return restoreNormal;
}

// 入口：装载本地数据与页面、启动服务、打印地址并按需打开浏览器。
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let current = await createLocalBackend();
  const htmlCheck = loadLocalSpaHtml();
  if (!htmlCheck) throw new Error('本地预览页为空');
  let busy = false;
  const summarize = (imp) => {
    const active = (imp && imp.summary || []).filter(s => s.status === 'active' && s.total > 0);
    const total = active.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
    return `已装载 ${active.length} 个 active 科目，共 ${total} 题`;
  };
  const controls = {
    isBusy() { return busy; },
    async reload() {
      if (busy) throw busyError();
      busy = true;
      try {
        // 复用同一内存仓库：重载题库时保留测试账号登录态与已同步记录。
        current = await createLocalBackend(current.repository);
        return {message: summarize(current.imported), totals: current.imported && current.imported.totals};
      } finally { busy = false; }
    },
    async rebuildAndReload() {
      if (busy) throw busyError();
      busy = true;
      try {
        await runStaticBuild();
        current = await createLocalBackend(current.repository);
        return {message: '前端已重建，' + summarize(current.imported), totals: current.imported && current.imported.totals};
      } finally { busy = false; }
    },
    restartProcess() {
      shutdown(RESTART_EXIT_CODE);
    },
  };
  const server = http.createServer(createRequestHandler(() => current.app, controls, opts));
  const port = await listenWithFallback(server, opts.port);
  const url = `http://127.0.0.1:${port}/quiz/`;
  const panelUrl = `http://127.0.0.1:${port}/__local`;
  console.log(summarize(current.imported));
  console.log('期末刷题本地预览已启动：' + url);
  if (opts.localCloud) {
    console.log(`本地云同步测试账号：${LOCAL_TEST_USER} / ${LOCAL_TEST_PASS}（纯内存模式，重启即清空）`);
  } else {
    console.log('云同步已直连线上：' + DEFAULT_REMOTE_API + '（本地题库仍读磁盘，加 --local-cloud 可切回纯内存）');
  }
  console.log('快速重启控制页（网页按钮）：' + panelUrl);
  console.log('当前显示的是本工作区未发布版本（本地题库 + 本地页面）；关闭本窗口或按 Ctrl+C 停止。');
  if (opts.open) openBrowser(url);

  let closing = false;
  let restoreStdin = () => {};
  const shutdown = (exitCode = 0) => {
    if (closing) return;
    closing = true;
    restoreStdin();
    const label = exitCode === RESTART_EXIT_CODE ? '正在重启本地预览服务…' : '正在停止本地预览服务…';
    console.log(`\n${nowTag()} ${label}`);
    server.close(() => process.exit(exitCode));
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    setTimeout(() => process.exit(exitCode), 500).unref();
  };
  restoreStdin = bindHotkeys(url, controls, shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('本地预览启动失败：' + (err && err.message ? err.message : err));
  process.exitCode = 1;
});
