// 阿里云 ESA 云函数入口：export default async (req, res) => {}
// 也支持直接 `node index.js` 在本地起 HTTP 服务（默认端口 8787），方便联调。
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

// ESA 云函数默认导出。
export default async function handler(req, res) {
  await app(req, res);
}

// 直接运行本文件时启动本地 HTTP 服务（仅用于本机联调，不用于线上）。
const entryPath = process.argv[1] ? path.resolve(process.argv[1]).toLowerCase() : '';
const selfPath = fileURLToPath(import.meta.url).toLowerCase();
if (entryPath && entryPath === selfPath) {
  const port = Number(process.env.PORT) || 8787;
  const server = http.createServer((req, res) => {
    app(req, res).catch(err => {
      try {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({error: 'internal_error', message: '服务器内部错误'}));
      } catch (e) {}
    });
  });
  server.listen(port, () => {
    console.log(`quiz-cloud listening on http://127.0.0.1:${port}/api/cloud/health`);
  });
}
