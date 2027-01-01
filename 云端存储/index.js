// 云同步后端入口（Node.js 单进程 HTTP 服务）：由 systemd 托管，OpenResty 只把 /api/cloud/ 反代到此进程。
// 直接 `node index.js` 监听 HOST:PORT（默认 127.0.0.1:8787）便于本地联调；同时保留默认导出 (req, res) 供测试复用。
// 数据库连接与 mysql2 只在首次真正访问业务接口时惰性加载，/api/cloud/health 不依赖数据库。
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './lib/app.js';
import { createService, loadConfig } from './lib/service.js';
import { getPool } from './lib/db.js';
import { createMySqlRepository } from './lib/repository.js';

const config = loadConfig(process.env);
let servicePromise = null;

// 缓存服务实例；连接或初始化失败时清空缓存，下一次请求可重新尝试。
function getService() {
  if (!servicePromise) {
    servicePromise = (async () => {
      const pool = await getPool(process.env);
      const repository = createMySqlRepository(pool);
      return createService({repository, config});
    })().catch(err => {
      servicePromise = null;
      throw err;
    });
  }
  return servicePromise;
}

const app = createApp({service: getService, config});

// 保留默认导出，方便测试或其它 Node HTTP 运行时复用同一应用。
export default async function handler(req, res) {
  await app(req, res);
}

// 直接运行本文件时启动 HTTP 服务（线上 systemd 与本地联调都走此入口）。
const entryPath = process.argv[1] ? path.resolve(process.argv[1]).toLowerCase() : '';
const selfPath = fileURLToPath(import.meta.url).toLowerCase();
if (entryPath && entryPath === selfPath) {
  const port = Number(process.env.PORT) || 8787;
  const host = process.env.HOST || '127.0.0.1';
  const server = http.createServer((req, res) => {
    app(req, res).catch(err => {
      try {
        const reqPath = req && String(req.url || '').split('?')[0];
        const sensitive = reqPath === '/api/ai-secrets-vault'
          || reqPath === '/api/ai-proxy'
          || reqPath.startsWith('/api/ai-proxy/');
        const entry = {
          level: 'error',
          service: 'quiz-cloud',
          time: new Date().toISOString(),
          method: req && req.method,
          path: reqPath,
          error: err && err.name,
        };
        if (!sensitive) {
          entry.message = err && err.message;
          entry.stack = err && err.stack;
        }
        console.error(JSON.stringify(entry));
      } catch (logErr) {}
      try {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({error: 'internal_error', message: '服务器内部错误'}));
      } catch (sendErr) {
        try {
          console.error('[quiz-cloud] failed to write 500 response:', sendErr && sendErr.message ? sendErr.message : sendErr);
        } catch (nestedErr) {}
      }
    });
  });
  server.listen(port, host, () => {
    console.log(`quiz-cloud listening on http://${host}:${port}/api/cloud/health`);
  });
}
