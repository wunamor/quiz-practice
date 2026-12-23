#!/usr/bin/env node
// 本地预发布预览服务：用本地 questions.json 启动现有云端后端（内存仓库），并托管最新本地构建的 /quiz/ SPA。
// 不连接 MySQL、不修改线上；页面和接口均来自当前工作区，用于发布前本地验收。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../云端存储/lib/app.js';
import { createService, loadConfig } from '../云端存储/lib/service.js';
import { importBanks } from '../云端存储/scripts/import_questions.mjs';
import { createMemoryRepository } from '../云端存储/自测/memory-repository.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COURSE_ROOT = path.resolve(HERE, '..');
const QUESTIONS_ROOT = path.join(COURSE_ROOT, '题目');
const REGISTRY_PATH = path.join(QUESTIONS_ROOT, '_科目索引.json');
// Vue 构建产物目录（_部署\quiz）：index.html + assets/* + config.js 都由 build_quiz.py --static 生成。
const QUIZ_DIR = path.join(COURSE_ROOT, '_部署', 'quiz');
const DEFAULT_PORT = 8765;

// 解析命令行参数：--port 指定起始端口（0 为随机端口），--open 启动后打开默认浏览器。
function parseArgs(argv) {
  const opts = {port: DEFAULT_PORT, open: false};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--open') {
      opts.open = true;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const raw = arg === '--port' ? argv[++i] : arg.slice('--port='.length);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error('--port 需为 0–65535 的整数');
      opts.port = n;
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法：node local_preview_server.mjs [--port 8765] [--open]');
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

// 启动本地后端：从本地题库导入内存仓库，不读取 .env、不连接 MySQL。
async function createLocalBackend() {
  const repository = createMemoryRepository();
  const imported = await importBanks({
    repository,
    registryPath: REGISTRY_PATH,
    questionsRoot: QUESTIONS_ROOT,
    log: () => {},
  });
  const config = loadConfig({COOKIE_INSECURE: '1', ALLOWED_ORIGINS: ''});
  const service = createService({repository, config});
  const app = createApp({service, config});
  return {app, imported};
}

// 处理一个 HTTP 请求：首页跳 /quiz/，静态页改写 API 基址，/api/cloud 走本地后端。
function createRequestHandler(app) {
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
    if (pathname === '/api/cloud/health' && req.method === 'GET') {
      // 本地预览关闭云同步/登录入口，避免把内存仓库误当线上账号系统。
      sendJson(res, 200, {ok: false, local: true});
      return;
    }
    if (pathname === '/api/cloud' || pathname.startsWith('/api/cloud/')) {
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

// 入口：装载本地数据与页面、启动服务、打印地址并按需打开浏览器。
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const {app, imported} = await createLocalBackend();
  const htmlCheck = loadLocalSpaHtml();
  if (!htmlCheck) throw new Error('本地预览页为空');
  const server = http.createServer(createRequestHandler(app));
  const port = await listenWithFallback(server, opts.port);
  const url = `http://127.0.0.1:${port}/quiz/`;
  const total = imported && imported.totals
    ? `导入本地题库完成（新增 ${imported.totals.inserted} / 更新 ${imported.totals.updated}）`
    : '已装载本地题库';
  console.log(total);
  console.log('期末刷题本地预览已启动：' + url);
  console.log('当前显示的是本工作区未发布版本（本地题库 + 本地页面）；关闭本窗口或按 Ctrl+C 停止。');
  if (opts.open) openBrowser(url);

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('本地预览启动失败：' + (err && err.message ? err.message : err));
  process.exitCode = 1;
});
