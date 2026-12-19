// MySQL 连接池：惰性加载 mysql2，全部凭据只从 process.env 读取，不写进代码仓库。
let cachedPool = null;

// 解析布尔型环境变量：1/true/yes 视作开启。
function parseBool(value) {
  return value === '1' || String(value || '').toLowerCase() === 'true';
}

// 获取（并在首次调用时创建）连接池；测试或本地脚本可调用 resetPool 清空缓存。
export async function getPool(env = process.env) {
  if (cachedPool) return cachedPool;
  let mysql;
  try {
    mysql = await import('mysql2/promise');
  } catch (e) {
    throw new Error('缺少 mysql2 依赖，请先在 云端存储 目录执行 npm install');
  }
  for (const key of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
    if (!env[key]) throw new Error('缺少数据库环境变量 ' + key);
  }
  const options = {
    host: env.DB_HOST,
    port: Number(env.DB_PORT) || 3306,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    waitForConnections: true,
    connectionLimit: Number(env.DB_POOL_SIZE) || 5,
    queueLimit: 0,
    charset: 'utf8mb4',
    timezone: 'Z',
  };
  // 云数据库通常要求 SSL；DB_SSL=1 开启，DB_SSL_VERIFY=1 时校验证书（默认不校验证书链，便于自签场景）。
  if (parseBool(env.DB_SSL)) {
    options.ssl = {rejectUnauthorized: parseBool(env.DB_SSL_VERIFY)};
  }
  cachedPool = mysql.createPool(options);
  return cachedPool;
}

// 关闭并清空缓存连接池（测试或脚本退出时使用）。
export async function resetPool() {
  if (cachedPool) {
    try { await cachedPool.end(); } catch (e) {}
  }
  cachedPool = null;
}
