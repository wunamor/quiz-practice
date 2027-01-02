// MySQL 数据访问层：只做 SQL 读写与行映射，不包含业务校验。
// 所有查询均为参数化查询；写操作由 Service 放进 withTransaction 里串行执行。
import { createHash } from 'node:crypto';

function num(value) {
  return Number(value) || 0;
}

// 把数据库 subjects 行转换为 Service 使用的字段；tags_json 解析失败时退化为 null。
function mapSubject(row) {
  if (!row) return null;
  let tags = null;
  try { tags = row.tags_json ? JSON.parse(row.tags_json) : null; } catch (e) { tags = null; }
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) tags = null;
  return {
    subject_key: row.subject_key,
    name: row.name,
    dir_name: row.dir_name,
    sort_order: num(row.sort_order),
    status: row.status,
    question_count: num(row.question_count),
    single_count: num(row.single_count),
    multi_count: num(row.multi_count),
    judge_count: num(row.judge_count),
    short_count: num(row.short_count),
    hot_count: num(row.hot_count),
    version: num(row.version),
    tags,
    updated_at_ms: num(row.updated_at_ms),
  };
}

// 把数据库 questions 行转换为 Service 使用的字段（JSON 字段解析失败时退化为空数组）。
function mapQuestion(row) {
  if (!row) return null;
  let options = [];
  let sources = [];
  let points = [];
  try { options = JSON.parse(row.options_json) || []; } catch (e) { options = []; }
  try { sources = JSON.parse(row.sources_json) || []; } catch (e) { sources = []; }
  try { points = row.points_json ? JSON.parse(row.points_json) || [] : []; } catch (e) { points = []; }
  if (!Array.isArray(points)) points = [];
  return {
    subject_key: row.subject_key,
    question_id: num(row.question_id),
    uid: row.uid,
    seq: num(row.seq),
    type: row.type,
    type_group: row.type_group,
    stem: row.stem,
    options,
    answer_letters: row.answer_letters || '',
    answer: row.answer || '',
    answer_source: row.answer_source || '',
    hot_count: num(row.hot_count),
    sources,
    explain_text: row.explain_text || '',
    explain_source: row.explain_source || '',
    content_hash: row.content_hash || '',
    chapter: row.chapter_key || '',
    points,
    status: row.status,
    updated_at_ms: num(row.updated_at_ms),
  };
}

// LIKE 关键词转义：把 % _ \ 当成普通字符，配合 MySQL 默认反斜杠转义使用。
function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, c => '\\' + c);
}

// 把题号索引查询行映射为 Service 需要的最小字段集（points_json 解析失败退化为空数组）。
// 参数：row 只含 question_id/type_group/chapter_key/points_json/hot_count 的行；返回：索引行对象；无副作用。
function mapQuestionIndexRow(row) {
  let points = [];
  try { points = row.points_json ? JSON.parse(row.points_json) || [] : []; } catch (e) { points = []; }
  if (!Array.isArray(points)) points = [];
  return {
    question_id: num(row.question_id),
    type_group: row.type_group,
    chapter: row.chapter_key || '',
    points,
    hot_count: num(row.hot_count),
  };
}

// 拼接题目筛选 WHERE 子句：ids 空数组由调用方短路，这里只处理非空列表。
function buildQuestionFilter(subjectKey, opts) {
  const where = ["subject_key = ?", "status = 'active'"];
  const params = [subjectKey];
  if (Array.isArray(opts.types) && opts.types.length) {
    where.push('type_group IN (' + opts.types.map(() => '?').join(',') + ')');
    params.push(...opts.types);
  }
  if (opts.kw) {
    const tokens = String(opts.kw).trim().split(/[\s\u3000]+/).filter(Boolean);
    tokens.forEach(tok => {
      where.push('stem LIKE ?');
      params.push(`%${escapeLike(tok)}%`);
    });
  }
  if (Array.isArray(opts.ids)) {
    where.push('question_id IN (' + opts.ids.map(() => '?').join(',') + ')');
    params.push(...opts.ids);
  }
  if (Array.isArray(opts.excludeIds) && opts.excludeIds.length) {
    where.push('question_id NOT IN (' + opts.excludeIds.map(() => '?').join(',') + ')');
    params.push(...opts.excludeIds);
  }
  if (opts.hotOnly) where.push('hot_count > 1');
  if (opts.chapter) {
    where.push('chapter_key = ?');
    params.push(opts.chapter);
  }
  if (Array.isArray(opts.points) && opts.points.length) {
    where.push('(' + opts.points.map(() => 'JSON_CONTAINS(points_json, ?)').join(' OR ') + ')');
    for (const point of opts.points) params.push(JSON.stringify(point));
  }
  if (opts.tagScope) {
    const scope = opts.tagScope;
    where.push('chapter_key IN (' + scope.chapters.map(() => '?').join(',') + ')');
    params.push(...scope.chapters);
    where.push("points_json IS NOT NULL AND JSON_TYPE(points_json) = 'ARRAY' AND JSON_LENGTH(points_json) > 0");
    if (scope.points.length) {
      where.push('JSON_CONTAINS(?, points_json) = 1');
      params.push(JSON.stringify(scope.points));
    } else {
      where.push('1 = 0');
    }
  }
  return {where, params};
}

// 题型固定分组顺序：单选 -> 多选 -> 判断 -> 简答/其他。
const TYPE_ORDER_SQL = "FIELD(type_group, 'single', 'multi', 'judge', 'short') ASC";
// 随机顺序排序表达式：按题型分块，各题型内部按 seed 稳定随机；seed 不同顺序不同。
const RAND_ORDER_SQL = `ORDER BY ${TYPE_ORDER_SQL}, MD5(CONCAT(?, ':', uid)) ASC, question_id ASC`;

// 生成题目查询的 ORDER BY 子句（列表与题号索引共用，保证两边顺序口径一致）：
// rand 先按题型分块再在块内按 seed 稳定随机、ids 按传入题号顺序、hot 按出现次数降序、默认按题型分块再按 seq。
// 参数：opts 查询选项；params 占位参数数组（本函数会向其中追加排序参数，追加顺序须在 where 参数之后、limit/offset 之前）。
// 返回：ORDER BY SQL 片段；无其他副作用。
function buildQuestionOrderSql(opts, params) {
  if (opts.order === 'rand') {
    params.push(String(opts.seed || '0'));
    return RAND_ORDER_SQL;
  }
  if (opts.order === 'ids' && Array.isArray(opts.ids) && opts.ids.length) {
    params.push(...opts.ids);
    return 'ORDER BY FIELD(question_id, ' + opts.ids.map(() => '?').join(',') + ') ASC';
  }
  if (opts.hotOnly) return `ORDER BY hot_count DESC, ${TYPE_ORDER_SQL}, seq ASC, question_id ASC`;
  return `ORDER BY ${TYPE_ORDER_SQL}, seq ASC, question_id ASC`;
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

// 允许 updateUser 修改的列白名单，防止调用方拼接或传入任意列名。
export const ALLOWED_USER_FIELDS = Object.freeze([
  'username', 'password_hash', 'quota_bytes', 'status', 'role',
  'failed_login_count', 'locked_until_ms', 'updated_at_ms',
]);
const USER_COLUMNS = new Set(ALLOWED_USER_FIELDS);

// 创建 MySQL 仓库；db 可以是连接池，也可以是事务连接（withTransaction 内部使用）。
export function createMySqlRepository(db) {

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

    // 按白名单字段更新用户并返回更新后的行；发现非法字段直接抛错而不是静默丢弃。
    async updateUser(id, fields) {
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
        throw new Error('updateUser fields 需为普通对象');
      }
      const keys = Object.keys(fields);
      const invalid = keys.filter(key => !USER_COLUMNS.has(key));
      if (invalid.length) {
        throw new Error(`不允许更新的用户字段：${invalid.join(', ')}`);
      }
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

    // 管理员按用户名搜索用户：支持 limit=0 仅统计总数（不联表聚合），limit>0 先分页再聚合已用容量。
    async searchUsers({ kw = '', limit = 20 } = {}) {
      const where = [];
      const params = [];
      if (kw) {
        where.push('username LIKE ?');
        params.push(`%${escapeLike(kw)}%`);
      }
      const whereSql = where.length ? ('WHERE ' + where.join(' AND ')) : '';
      const [countRows] = await db.execute(`SELECT COUNT(*) AS n FROM users ${whereSql}`, params);
      const total = num(countRows[0] && countRows[0].n);
      if (limit === 0 || total === 0) return { rows: [], total };
      const [rows] = await db.execute(
        'SELECT u.id, u.username, u.role, u.quota_bytes, u.status, u.created_at_ms, '
        + 'COALESCE(SUM(r.size_bytes), 0) AS used_bytes '
        + `FROM (SELECT id, username, role, quota_bytes, status, created_at_ms FROM users ${whereSql} ORDER BY id LIMIT ?) u `
        + 'LEFT JOIN quiz_records r ON r.user_id = u.id '
        + 'GROUP BY u.id, u.username, u.role, u.quota_bytes, u.status, u.created_at_ms '
        + 'ORDER BY u.id',
        params.concat([limit])
      );
      return {
        rows: rows.map(row => ({
          id: num(row.id), username: row.username, role: row.role,
          quota_bytes: num(row.quota_bytes), status: row.status,
          created_at_ms: num(row.created_at_ms), used_bytes: num(row.used_bytes),
        })),
        total,
      };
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

    // 读取用户零知识加密密文库（独立于 quiz_records，不占学习记录配额）。
    async getSecretVault(userId) {
      const [rows] = await db.execute(
        'SELECT user_id, vault_json, size_bytes, updated_at_ms FROM user_secret_vaults WHERE user_id = ? LIMIT 1',
        [userId]
      );
      const row = rows[0];
      if (!row) return null;
      return {
        user_id: num(row.user_id),
        vault_json: row.vault_json,
        size_bytes: num(row.size_bytes),
        updated_at_ms: num(row.updated_at_ms),
      };
    },

    // 写入或覆盖用户零知识加密密文库（主键 user_id）。
    async putSecretVault(entry) {
      await db.execute(
        'INSERT INTO user_secret_vaults (user_id, vault_json, size_bytes, updated_at_ms) '
        + 'VALUES (?, ?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE vault_json = VALUES(vault_json), size_bytes = VALUES(size_bytes), '
        + 'updated_at_ms = VALUES(updated_at_ms)',
        [entry.userId, entry.vaultJson, entry.sizeBytes, entry.updatedAtMs]
      );
    },

    // 删除用户零知识加密密文库（返回是否实际删除了行）。
    async deleteSecretVault(userId) {
      const [result] = await db.execute(
        'DELETE FROM user_secret_vaults WHERE user_id = ?',
        [userId]
      );
      return num(result && result.affectedRows) > 0;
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

    // 删除学习记录（旧中文科目键迁移到稳定 key 后清理旧行）。
    async deleteRecord(userId, subjectKey) {
      await db.execute('DELETE FROM quiz_records WHERE user_id = ? AND subject_key = ?', [userId, subjectKey]);
    },

    // 把旧中文科目键（如 大数据分析）迁移为稳定 key（bigdata）：同用户新旧并存时保留新键。
    async migrateRecordKeys(fromKey, toKey) {
      const [del] = await db.execute(
        'DELETE legacy FROM quiz_records legacy '
        + 'INNER JOIN quiz_records current ON current.user_id = legacy.user_id AND current.subject_key = ? '
        + 'WHERE legacy.subject_key = ?',
        [toKey, fromKey]
      );
      const [upd] = await db.execute(
        'UPDATE quiz_records SET subject_key = ? WHERE subject_key = ?',
        [toKey, fromKey]
      );
      return {deleted: num(del && del.affectedRows), moved: num(upd && upd.affectedRows)};
    },

    // 全部科目（含 planned/archived），供导入脚本和注册表同步使用。
    async listSubjects() {
      const [rows] = await db.execute(
        'SELECT subject_key, name, dir_name, sort_order, status, question_count, single_count, '
        + 'multi_count, judge_count, short_count, hot_count, version, tags_json, updated_at_ms '
        + 'FROM subjects ORDER BY sort_order ASC, subject_key ASC'
      );
      return rows.map(mapSubject);
    },

    // 按稳定 key 查科目。
    async getSubject(subjectKey) {
      const [rows] = await db.execute(
        'SELECT subject_key, name, dir_name, sort_order, status, question_count, single_count, '
        + 'multi_count, judge_count, short_count, hot_count, version, tags_json, updated_at_ms '
        + 'FROM subjects WHERE subject_key = ? LIMIT 1',
        [subjectKey]
      );
      return mapSubject(rows[0]);
    },

    // 导入脚本写入/更新科目汇总；tags 传对象或 null，入库前序列化为 JSON。
    async upsertSubject(subject) {
      const tagsJson = subject.tags == null ? null : JSON.stringify(subject.tags);
      await db.execute(
        'INSERT INTO subjects (subject_key, name, dir_name, sort_order, status, question_count, single_count, '
        + 'multi_count, judge_count, short_count, hot_count, version, tags_json, updated_at_ms) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE name = VALUES(name), dir_name = VALUES(dir_name), sort_order = VALUES(sort_order), '
        + 'status = VALUES(status), question_count = VALUES(question_count), single_count = VALUES(single_count), '
        + 'multi_count = VALUES(multi_count), judge_count = VALUES(judge_count), short_count = VALUES(short_count), '
        + 'hot_count = VALUES(hot_count), version = VALUES(version), tags_json = VALUES(tags_json), '
        + 'updated_at_ms = VALUES(updated_at_ms)',
        [subject.subjectKey, subject.name, subject.dirName, subject.sortOrder, subject.status,
         subject.questionCount, subject.singleCount, subject.multiCount, subject.judgeCount,
         subject.shortCount, subject.hotCount, subject.version, tagsJson, subject.updatedAtMs]
      );
    },

    // 分页查询某科目题目：支持题型、关键词、hot、ids/exclude 与 seq/rand 排序。
    async listQuestions(subjectKey, opts) {
      if (Array.isArray(opts.ids) && opts.ids.length === 0) return {rows: [], total: 0};
      const filter = buildQuestionFilter(subjectKey, opts);
      const whereSql = 'WHERE ' + filter.where.join(' AND ');
      const [countRows] = await db.execute(
        `SELECT COUNT(*) AS n FROM questions ${whereSql}`,
        filter.params
      );
      const total = num(countRows[0] && countRows[0].n);
      const params = filter.params.slice();
      const orderSql = buildQuestionOrderSql(opts, params);
      params.push(opts.limit, opts.offset);
      const [rows] = await db.execute(
        'SELECT subject_key, question_id, uid, seq, type, type_group, stem, options_json, answer_letters, '
        + 'answer, answer_source, hot_count, sources_json, explain_text, explain_source, content_hash, '
        + `chapter_key, points_json, status, updated_at_ms FROM questions ${whereSql} ${orderSql} LIMIT ? OFFSET ?`,
        params
      );
      return {rows: rows.map(mapQuestion), total};
    },

    // 按题型汇总当前筛选条件下的题量（忽略 types）：供前端题型胶囊计数随关键词/集合/标签筛选变化。
    // 参数：subjectKey 科目 key；opts 与 listQuestions 相同的筛选选项（其中 types 会被忽略）。
    // 返回：{single, multi, judge, short} 各题型题量；无副作用。
    async countQuestionsByType(subjectKey, opts) {
      const out = {single: 0, multi: 0, judge: 0, short: 0};
      if (Array.isArray(opts.ids) && opts.ids.length === 0) return out;
      const scopeOpts = Object.assign({}, opts);
      delete scopeOpts.types; // 题型计数不受已选题型影响，其余筛选口径与列表查询一致
      const filter = buildQuestionFilter(subjectKey, scopeOpts);
      const whereSql = 'WHERE ' + filter.where.join(' AND ');
      const [rows] = await db.execute(
        `SELECT type_group, COUNT(*) AS n FROM questions ${whereSql} GROUP BY type_group`,
        filter.params
      );
      rows.forEach(row => {
        if (Object.prototype.hasOwnProperty.call(out, row.type_group)) out[row.type_group] = num(row.n);
      });
      return out;
    },

    // 分页查询某科目题号索引：WHERE 与 ORDER 逻辑与 listQuestions 完全共用（buildQuestionFilter /
    // buildQuestionOrderSql），只 SELECT 索引列（question_id/type_group/chapter_key/points_json/hot_count），
    // 不取题干/选项/答案/解析，保证 payload 小；供 GET /subjects/:key/question-index 使用。
    // 参数：subjectKey 科目 key；opts 含 offset/limit 与全部筛选口径；返回：{rows, total}；无副作用。
    async listQuestionIndex(subjectKey, opts) {
      if (Array.isArray(opts.ids) && opts.ids.length === 0) return {rows: [], total: 0};
      const filter = buildQuestionFilter(subjectKey, opts);
      const whereSql = 'WHERE ' + filter.where.join(' AND ');
      const [countRows] = await db.execute(
        `SELECT COUNT(*) AS n FROM questions ${whereSql}`,
        filter.params
      );
      const total = num(countRows[0] && countRows[0].n);
      const params = filter.params.slice();
      const orderSql = buildQuestionOrderSql(opts, params);
      params.push(opts.limit, opts.offset);
      const [rows] = await db.execute(
        'SELECT question_id, type_group, chapter_key, points_json, hot_count '
        + `FROM questions ${whereSql} ${orderSql} LIMIT ? OFFSET ?`,
        params
      );
      return {rows: rows.map(mapQuestionIndexRow), total};
    },

    // 模考组卷候选池：只取客观题（单选/多选/判断），按 seed 随机排序后由 Service 分组截取。
    async listExamPool(subjectKey, opts) {
      if (Array.isArray(opts.ids) && opts.ids.length === 0) return [];
      const filter = buildQuestionFilter(subjectKey, opts);
      filter.where.push("type_group IN ('single', 'multi', 'judge')");
      const [rows] = await db.execute(
        'SELECT subject_key, question_id, uid, seq, type, type_group, stem, options_json, answer_letters, '
        + 'answer, answer_source, hot_count, sources_json, explain_text, explain_source, content_hash, '
        + `chapter_key, points_json, status, updated_at_ms FROM questions WHERE ${filter.where.join(' AND ')} `
        + RAND_ORDER_SQL,
        filter.params.concat([String(opts.seed || '0')])
      );
      return rows.map(mapQuestion);
    },

    // 某科目全部在用题目的章节/知识点标签映射（题号字符串 -> {chapter, points}）。
    async listQuestionTagMap(subjectKey) {
      const [rows] = await db.execute(
        "SELECT question_id, chapter_key, points_json FROM questions WHERE subject_key = ? AND status = 'active' "
        + 'ORDER BY seq ASC, question_id ASC',
        [subjectKey]
      );
      const out = {};
      for (const row of rows) {
        let points = [];
        try { points = row.points_json ? JSON.parse(row.points_json) || [] : []; } catch (e) { points = []; }
        if (!Array.isArray(points)) points = [];
        out[String(num(row.question_id))] = {chapter: row.chapter_key || '', points};
      }
      return out;
    },

    // 导入脚本读取某科目已有题目索引（含 archived，用于 hash 比较与归档判断）。
    async listQuestionsForImport(subjectKey) {
      const [rows] = await db.execute(
        'SELECT question_id, uid, seq, status, content_hash, updated_at_ms FROM questions WHERE subject_key = ?',
        [subjectKey]
      );
      return rows.map(row => ({
        question_id: num(row.question_id), uid: row.uid, seq: num(row.seq),
        status: row.status, content_hash: row.content_hash || '', updated_at_ms: num(row.updated_at_ms),
      }));
    },

    // 导入脚本写入/更新一道题（主键 subject_key + question_id）。
    async upsertQuestion(q) {
      await db.execute(
        'INSERT INTO questions (subject_key, question_id, uid, seq, type, type_group, stem, options_json, '
        + 'answer_letters, answer, answer_source, hot_count, sources_json, explain_text, explain_source, '
        + 'content_hash, chapter_key, points_json, status, updated_at_ms) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE uid = VALUES(uid), seq = VALUES(seq), type = VALUES(type), '
        + 'type_group = VALUES(type_group), stem = VALUES(stem), options_json = VALUES(options_json), '
        + 'answer_letters = VALUES(answer_letters), answer = VALUES(answer), answer_source = VALUES(answer_source), '
        + 'hot_count = VALUES(hot_count), sources_json = VALUES(sources_json), explain_text = VALUES(explain_text), '
        + 'explain_source = VALUES(explain_source), content_hash = VALUES(content_hash), '
        + 'chapter_key = VALUES(chapter_key), points_json = VALUES(points_json), status = VALUES(status), '
        + 'updated_at_ms = VALUES(updated_at_ms)',
        [q.subjectKey, q.questionId, q.uid, q.seq, q.type, q.typeGroup, q.stem, q.optionsJson,
         q.answerLetters, q.answer, q.answerSource, q.hotCount, q.sourcesJson, q.explainText,
         q.explainSource, q.contentHash, q.chapter || '', q.pointsJson == null ? null : q.pointsJson,
         q.status, q.updatedAtMs]
      );
    },

    // 把某科目本次未出现的旧题标记 archived（软删除，保留 UID 不复用）。
    async archiveQuestions(subjectKey, keepIds, nowMs) {
      if (!Array.isArray(keepIds) || keepIds.length === 0) {
        const [result] = await db.execute(
          "UPDATE questions SET status = 'archived', updated_at_ms = ? WHERE subject_key = ? AND status = 'active'",
          [nowMs, subjectKey]
        );
        return num(result && result.affectedRows);
      }
      const [result] = await db.execute(
        "UPDATE questions SET status = 'archived', updated_at_ms = ? WHERE subject_key = ? AND status = 'active' "
        + 'AND question_id NOT IN (' + keepIds.map(() => '?').join(',') + ')',
        [nowMs, subjectKey].concat(keepIds)
      );
      return num(result && result.affectedRows);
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
