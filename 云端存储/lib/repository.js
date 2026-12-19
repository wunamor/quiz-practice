// MySQL 数据访问层：只做 SQL 读写与行映射，不包含业务校验。
// 所有查询均为参数化查询；写操作由 Service 放进 withTransaction 里串行执行。
function num(value) {
  return Number(value) || 0;
}

// 把数据库 users 行转换为 Service 使用的字段（数字字段统一转 Number）。
function mapUser(row) {
  if (!row) return null;
  return {
    id: num(row.id),
    username: row.username,
    password_hash: row.password_hash,
    role: row.role,
    quota_bytes: num(row.quota_bytes),
    status: row.status,
    failed_login_count: num(row.failed_login_count),
    locked_until_ms: num(row.locked_until_ms),
    created_at_ms: num(row.created_at_ms),
    updated_at_ms: num(row.updated_at_ms),
  };
}

// 把数据库 quiz_records 行转换为 Service 使用的字段。
function mapRecord(row) {
  if (!row) return null;
  return {
    user_id: num(row.user_id),
    subject_key: row.subject_key,
    state_json: row.state_json,
    size_bytes: num(row.size_bytes),
    version: num(row.version),
    updated_at_ms: num(row.updated_at_ms),
  };
}

// 把数据库 invite_codes 行转换为 Service 使用的字段。
function mapInvite(row) {
  if (!row) return null;
  return {
    id: num(row.id),
    code_hash: row.code_hash,
    code_hint: row.code_hint,
    max_uses: num(row.max_uses),
    used_count: num(row.used_count),
    expires_at_ms: num(row.expires_at_ms),
    revoked_at_ms: num(row.revoked_at_ms),
    created_by: row.created_by == null ? null : num(row.created_by),
    created_at_ms: num(row.created_at_ms),
  };
}

// 创建 MySQL 仓库；db 可以是连接池，也可以是事务连接（withTransaction 内部使用）。
export function createMySqlRepository(db) {
  // 允许 updateUser 修改的列白名单，防止调用方拼接任意列名。
  const USER_COLUMNS = new Set(['username', 'password_hash', 'quota_bytes', 'status', 'role', 'failed_login_count', 'locked_until_ms', 'updated_at_ms']);

  const repo = {
    // 当前用户总数，用于初始化管理员前判断系统是否为空。
    async countUsers() {
      const [rows] = await db.execute('SELECT COUNT(*) AS n FROM users');
      return num(rows[0] && rows[0].n);
    },

    // 启用状态的管理员数量，用于阻止禁用/降级最后一个管理员。
    async countActiveAdmins() {
      const [rows] = await db.execute("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'");
      return num(rows[0] && rows[0].n);
    },

    // 按小写用户名查用户。
    async findUserByUsername(username) {
      const [rows] = await db.execute('SELECT * FROM users WHERE username = ? LIMIT 1', [username]);
      return mapUser(rows[0]);
    },

    // 按主键查用户。
    async findUserById(id) {
      const [rows] = await db.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
      return mapUser(rows[0]);
    },

    // 事务内锁住用户行，串行化同一用户的配额校验与记录写入。
    async lockUser(id) {
      await db.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [id]);
    },

    // 新建用户；用户名重复时 mysql2 会抛出 code=ER_DUP_ENTRY，由 Service 转成业务错误。
    async createUser(user) {
      const [result] = await db.execute(
        'INSERT INTO users (username, password_hash, role, quota_bytes, status, failed_login_count, locked_until_ms, created_at_ms, updated_at_ms) '
        + 'VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)',
        [user.username, user.passwordHash, user.role, user.quotaBytes, user.status, user.nowMs, user.nowMs]
      );
      return repo.findUserById(result.insertId);
    },

    // 按白名单字段更新用户并返回更新后的行。
    async updateUser(id, fields) {
      const keys = Object.keys(fields).filter(key => USER_COLUMNS.has(key));
      if (!keys.length) return repo.findUserById(id);
      const sql = 'UPDATE users SET ' + keys.map(key => `${key} = ?`).join(', ') + ' WHERE id = ?';
      await db.execute(sql, keys.map(key => fields[key]).concat([id]));
      return repo.findUserById(id);
    },

    // 管理员用户列表：实时汇总每个用户已用容量。
    async listUsers() {
      const [rows] = await db.execute(
        "SELECT u.id, u.username, u.role, u.quota_bytes, u.status, u.created_at_ms, "
        + 'COALESCE(SUM(r.size_bytes), 0) AS used_bytes '
        + 'FROM users u LEFT JOIN quiz_records r ON r.user_id = u.id '
        + 'GROUP BY u.id, u.username, u.role, u.quota_bytes, u.status, u.created_at_ms '
        + 'ORDER BY u.id'
      );
      return rows.map(row => ({
        id: num(row.id), username: row.username, role: row.role,
        quota_bytes: num(row.quota_bytes), status: row.status,
        created_at_ms: num(row.created_at_ms), used_bytes: num(row.used_bytes),
      }));
    },

    // 更新登录失败计数与锁定截止时间。
    async updateLoginState(id, failedCount, lockedUntilMs, nowMs) {
      await db.execute(
        'UPDATE users SET failed_login_count = ?, locked_until_ms = ?, updated_at_ms = ? WHERE id = ?',
        [failedCount, lockedUntilMs, nowMs, id]
      );
    },

    // 创建会话：数据库只保存 token 的哈希。
    async createSession(session) {
      await db.execute(
        'INSERT INTO sessions (token_hash, user_id, created_at_ms, expires_at_ms) VALUES (?, ?, ?, ?)',
        [session.tokenHash, session.userId, session.createdAtMs, session.expiresAtMs]
      );
    },

    // 按 token 哈希查会话。
    async findSession(tokenHash) {
      const [rows] = await db.execute(
        'SELECT token_hash, user_id, created_at_ms, expires_at_ms FROM sessions WHERE token_hash = ? LIMIT 1',
        [tokenHash]
      );
      const row = rows[0];
      if (!row) return null;
      return {
        token_hash: row.token_hash, user_id: num(row.user_id),
        created_at_ms: num(row.created_at_ms), expires_at_ms: num(row.expires_at_ms),
      };
    },

    // 删除单个会话（退出登录或清理过期会话）。
    async deleteSession(tokenHash) {
      await db.execute('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    },

    // 删除某用户的所有会话；keepTokenHash 存在时保留当前管理员自己的会话。
    async deleteSessionsByUser(userId, keepTokenHash) {
      if (keepTokenHash) {
        await db.execute('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [userId, keepTokenHash]);
      } else {
        await db.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
      }
    },

    // 读取用户某个科目的学习记录。
    async getRecord(userId, subjectKey) {
      const [rows] = await db.execute(
        'SELECT user_id, subject_key, state_json, size_bytes, version, updated_at_ms '
        + 'FROM quiz_records WHERE user_id = ? AND subject_key = ? LIMIT 1',
        [userId, subjectKey]
      );
      return mapRecord(rows[0]);
    },

    // 写入或更新学习记录（主键 user_id + subject_key）。
    async putRecord(record) {
      await db.execute(
        'INSERT INTO quiz_records (user_id, subject_key, state_json, size_bytes, version, updated_at_ms) '
        + 'VALUES (?, ?, ?, ?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE state_json = VALUES(state_json), size_bytes = VALUES(size_bytes), '
        + 'version = VALUES(version), updated_at_ms = VALUES(updated_at_ms)',
        [record.userId, record.subjectKey, record.stateJson, record.sizeBytes, record.version, record.updatedAtMs]
      );
    },

    // 某用户全部科目记录占用的字节数总和，用于配额计算。
    async getUsedBytes(userId) {
      const [rows] = await db.execute(
        'SELECT COALESCE(SUM(size_bytes), 0) AS used FROM quiz_records WHERE user_id = ?',
        [userId]
      );
      return num(rows[0] && rows[0].used);
    },

    // 按邀请码哈希查邀请码；事务里传 forUpdate=true 会锁行，避免并发超用。
    async findInviteByHash(codeHash, forUpdate) {
      const [rows] = await db.execute(
        'SELECT * FROM invite_codes WHERE code_hash = ? LIMIT 1' + (forUpdate ? ' FOR UPDATE' : ''),
        [codeHash]
      );
      return mapInvite(rows[0]);
    },

    // 按 id 查邀请码。
    async findInviteById(id) {
      const [rows] = await db.execute('SELECT * FROM invite_codes WHERE id = ? LIMIT 1', [id]);
      return mapInvite(rows[0]);
    },

    // 邀请码使用次数 +1。
    async incrementInviteUse(id) {
      await db.execute('UPDATE invite_codes SET used_count = used_count + 1 WHERE id = ?', [id]);
    },

    // 新建邀请码；只保存哈希和末 4 位提示。
    async createInvite(invite) {
      const [result] = await db.execute(
        'INSERT INTO invite_codes (code_hash, code_hint, max_uses, used_count, expires_at_ms, revoked_at_ms, created_by, created_at_ms) '
        + 'VALUES (?, ?, ?, 0, ?, 0, ?, ?)',
        [invite.codeHash, invite.codeHint, invite.maxUses, invite.expiresAtMs, invite.createdBy, invite.nowMs]
      );
      return repo.findInviteById(result.insertId);
    },

    // 邀请码列表（按创建时间倒序）。
    async listInvites() {
      const [rows] = await db.execute(
        'SELECT id, code_hash, code_hint, max_uses, used_count, expires_at_ms, revoked_at_ms, created_by, created_at_ms '
        + 'FROM invite_codes ORDER BY id DESC'
      );
      return rows.map(mapInvite);
    },

    // 吊销邀请码（已吊销时不重复写）。
    async revokeInvite(id, nowMs) {
      await db.execute('UPDATE invite_codes SET revoked_at_ms = ? WHERE id = ? AND revoked_at_ms = 0', [nowMs, id]);
    },

    // 事务包装：传入绑定到同一连接的仓库副本，回调抛错则回滚。
    async withTransaction(fn) {
      if (typeof db.getConnection !== 'function') return fn(repo);
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        const txRepo = createMySqlRepository(conn);
        const result = await fn(txRepo);
        await conn.commit();
        return result;
      } catch (err) {
        try { await conn.rollback(); } catch (e) {}
        throw err;
      } finally {
        conn.release();
      }
    },
  };

  return repo;
}
