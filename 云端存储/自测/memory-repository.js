// 内存版仓库：只用于本地接口自测，方法名与返回值与 lib/repository.js 保持一致。
// withTransaction 通过快照实现回滚；用户名重复时模拟 mysql2 抛出 code='ER_DUP_ENTRY'。
import { createHash } from 'node:crypto';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cloneMap(map) {
  return new Map(Array.from(map.entries()).map(([key, value]) => [key, clone(value)]));
}

function md5Hex(text) {
  return createHash('md5').update(String(text), 'utf8').digest('hex');
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, c => '\\' + c);
}

function tokenizeKw(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (!raw) return [];
  return raw.split(/[\s\u3000]+/).filter(Boolean);
}

// 与 MySQL 仓库 buildQuestionFilter 保持同样的筛选语义（支持半角/全角空格多词 AND）。
function matchesQuestion(row, subjectKey, opts) {
  if (row.subject_key !== subjectKey || row.status !== 'active') return false;
  if (Array.isArray(opts.types) && opts.types.length && !opts.types.includes(row.type_group)) return false;
  if (opts.kw) {
    const tokens = tokenizeKw(opts.kw);
    if (tokens.length) {
      const stem = String(row.stem || '').toLowerCase();
      if (!tokens.every(tok => stem.includes(tok))) return false;
    }
  }
  if (Array.isArray(opts.ids) && !opts.ids.includes(row.question_id)) return false;
  if (Array.isArray(opts.excludeIds) && opts.excludeIds.includes(row.question_id)) return false;
  if (opts.hotOnly && !(row.hot_count > 1)) return false;
  if (opts.chapter && row.chapter !== opts.chapter) return false;
  if (Array.isArray(opts.points) && opts.points.length) {
    const pts = Array.isArray(row.points) ? row.points : [];
    if (!opts.points.some(p => pts.includes(p))) return false;
  }
  if (opts.tagScope) {
    const scope = opts.tagScope;
    if (!scope.chapters.includes(row.chapter || '')) return false;
    const pts = Array.isArray(row.points) ? row.points : [];
    if (!pts.length) return false;
    if (!pts.every(p => scope.points.includes(p))) return false;
  }
  return true;
}

const TYPE_ORDER = { single: 0, multi: 1, judge: 2, short: 3 };
function typeRank(row) {
  const r = TYPE_ORDER[row && row.type_group];
  return r === undefined ? 99 : r;
}

function sortQuestions(rows, opts) {
  if (opts.order === 'rand') {
    const seed = String(opts.seed || '0');
    return rows.slice().sort((a, b) => {
      const td = typeRank(a) - typeRank(b);
      if (td !== 0) return td;
      const ha = md5Hex(seed + ':' + a.uid);
      const hb = md5Hex(seed + ':' + b.uid);
      if (ha < hb) return -1;
      if (ha > hb) return 1;
      return a.question_id - b.question_id;
    });
  }
  if (opts.order === 'ids' && Array.isArray(opts.ids) && opts.ids.length) {
    const rank = new Map(opts.ids.map((id, i) => [id, i]));
    return rows.slice().sort((a, b) => {
      const ra = rank.has(a.question_id) ? rank.get(a.question_id) : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.question_id) ? rank.get(b.question_id) : Number.MAX_SAFE_INTEGER;
      return (ra - rb) || (a.question_id - b.question_id);
    });
  }
  if (opts.hotOnly) {
    return rows.slice().sort((a, b) => (b.hot_count - a.hot_count) || (typeRank(a) - typeRank(b)) || (a.seq - b.seq) || (a.question_id - b.question_id));
  }
  return rows.slice().sort((a, b) => (typeRank(a) - typeRank(b)) || (a.seq - b.seq) || (a.question_id - b.question_id));
}

export function createMemoryRepository() {
  const state = {
    nextUserId: 1,
    nextInviteId: 1,
    users: [],
    sessions: new Map(),
    invites: [],
    records: new Map(),
    secretVaults: new Map(),
    subjects: new Map(),
    questions: new Map(),
  };
  const USER_COLUMNS = new Set(['username', 'password_hash', 'quota_bytes', 'status', 'role', 'failed_login_count', 'locked_until_ms', 'updated_at_ms']);

  function build() {
    const repo = {
      async countUsers() {
        return state.users.length;
      },

      async countActiveAdmins() {
        return state.users.filter(u => u.role === 'admin' && u.status === 'active').length;
      },

      async findUserByUsername(username) {
        const user = state.users.find(u => u.username === username);
        return user ? clone(user) : null;
      },

      async findUserById(id) {
        const user = state.users.find(u => u.id === Number(id));
        return user ? clone(user) : null;
      },

      async lockUser(id) {
        // 内存单进程无需行锁。
      },

      async createUser(user) {
        if (state.users.some(u => u.username === user.username)) {
          const err = new Error('Duplicate entry');
          err.code = 'ER_DUP_ENTRY';
          throw err;
        }
        const row = {
          id: state.nextUserId++,
          username: user.username,
          password_hash: user.passwordHash,
          role: user.role,
          quota_bytes: user.quotaBytes,
          status: user.status,
          failed_login_count: 0,
          locked_until_ms: 0,
          created_at_ms: user.nowMs,
          updated_at_ms: user.nowMs,
        };
        state.users.push(row);
        return clone(row);
      },

      async updateUser(id, fields) {
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
          throw new Error('updateUser fields 需为普通对象');
        }
        const keys = Object.keys(fields);
        const invalid = keys.filter(key => !USER_COLUMNS.has(key));
        if (invalid.length) {
          throw new Error(`不允许更新的用户字段：${invalid.join(', ')}`);
        }
        const user = state.users.find(u => u.id === Number(id));
        if (!user) return null;
        // 与 MySQL 唯一索引保持一致：改名撞到其他用户时抛 ER_DUP_ENTRY。
        if ('username' in fields && state.users.some(u => u.id !== Number(id) && u.username === fields.username)) {
          const err = new Error('Duplicate entry');
          err.code = 'ER_DUP_ENTRY';
          throw err;
        }
        for (const key of keys) {
          user[key] = fields[key];
        }
        return clone(user);
      },

      async listUsers() {
        return state.users.slice().sort((a, b) => a.id - b.id).map(u => {
          let used = 0;
          for (const record of state.records.values()) {
            if (record.user_id === u.id) used += record.size_bytes;
          }
          return {
            id: u.id, username: u.username, role: u.role, quota_bytes: u.quota_bytes,
            status: u.status, created_at_ms: u.created_at_ms, used_bytes: used,
          };
        });
      },

      async searchUsers({ kw = '', limit = 20 } = {}) {
        const needle = String(kw || '').toLowerCase();
        const filtered = state.users
          .filter(u => !needle || String(u.username || '').toLowerCase().includes(needle))
          .sort((a, b) => a.id - b.id);
        const total = filtered.length;
        if (limit === 0 || total === 0) return { rows: [], total };
        const rows = filtered.slice(0, limit).map(u => {
          let used = 0;
          for (const record of state.records.values()) {
            if (record.user_id === u.id) used += record.size_bytes;
          }
          return {
            id: u.id, username: u.username, role: u.role, quota_bytes: u.quota_bytes,
            status: u.status, created_at_ms: u.created_at_ms, used_bytes: used,
          };
        });
        return { rows, total };
      },

      async updateLoginState(id, failedCount, lockedUntilMs, nowMs) {
        const user = state.users.find(u => u.id === Number(id));
        if (!user) return;
        user.failed_login_count = failedCount;
        user.locked_until_ms = lockedUntilMs;
        user.updated_at_ms = nowMs;
      },

      async createSession(session) {
        state.sessions.set(session.tokenHash, {
          token_hash: session.tokenHash, user_id: session.userId,
          created_at_ms: session.createdAtMs, expires_at_ms: session.expiresAtMs,
        });
      },

      async findSession(tokenHash) {
        const session = state.sessions.get(tokenHash);
        return session ? clone(session) : null;
      },

      async deleteSession(tokenHash) {
        state.sessions.delete(tokenHash);
      },

      async deleteSessionsByUser(userId, keepTokenHash) {
        for (const [key, session] of Array.from(state.sessions.entries())) {
          if (session.user_id === Number(userId) && (!keepTokenHash || key !== keepTokenHash)) {
            state.sessions.delete(key);
          }
        }
      },

      async getRecord(userId, subjectKey) {
        const record = state.records.get(`${Number(userId)}::${subjectKey}`);
        return record ? clone(record) : null;
      },

      async putRecord(record) {
        state.records.set(`${Number(record.userId)}::${record.subjectKey}`, {
          user_id: Number(record.userId),
          subject_key: record.subjectKey,
          state_json: record.stateJson,
          size_bytes: record.sizeBytes,
          version: record.version,
          updated_at_ms: record.updatedAtMs,
        });
      },

      async getUsedBytes(userId) {
        let used = 0;
        for (const record of state.records.values()) {
          if (record.user_id === Number(userId)) used += record.size_bytes;
        }
        return used;
      },

      async getSecretVault(userId) {
        const row = state.secretVaults.get(Number(userId));
        return row ? clone(row) : null;
      },

      async putSecretVault(entry) {
        state.secretVaults.set(Number(entry.userId), {
          user_id: Number(entry.userId),
          vault_json: entry.vaultJson,
          size_bytes: entry.sizeBytes,
          updated_at_ms: entry.updatedAtMs,
        });
      },

      async deleteSecretVault(userId) {
        return state.secretVaults.delete(Number(userId));
      },

      async findInviteByHash(codeHash, forUpdate) {
        const invite = state.invites.find(row => row.code_hash === codeHash);
        return invite ? clone(invite) : null;
      },

      async findInviteById(id) {
        const invite = state.invites.find(row => row.id === Number(id));
        return invite ? clone(invite) : null;
      },

      async incrementInviteUse(id) {
        const invite = state.invites.find(inv => inv.id === Number(id));
        if (invite) invite.used_count += 1;
      },

      async createInvite(invite) {
        const row = {
          id: state.nextInviteId++,
          code_hash: invite.codeHash,
          code_hint: invite.codeHint,
          max_uses: invite.maxUses,
          used_count: 0,
          expires_at_ms: invite.expiresAtMs,
          revoked_at_ms: 0,
          created_by: invite.createdBy == null ? null : invite.createdBy,
          created_at_ms: invite.nowMs,
        };
        state.invites.push(row);
        return clone(row);
      },

      async listInvites() {
        return state.invites.slice().sort((a, b) => b.id - a.id).map(clone);
      },

      async revokeInvite(id, nowMs) {
        const invite = state.invites.find(inv => inv.id === Number(id));
        if (invite && !invite.revoked_at_ms) invite.revoked_at_ms = nowMs;
      },

      async deleteRecord(userId, subjectKey) {
        state.records.delete(`${Number(userId)}::${subjectKey}`);
      },

      async migrateRecordKeys(fromKey, toKey) {
        let deleted = 0;
        for (const [key, record] of Array.from(state.records.entries())) {
          if (record.subject_key === fromKey && state.records.has(`${record.user_id}::${toKey}`)) {
            state.records.delete(key);
            deleted += 1;
          }
        }
        let moved = 0;
        for (const [key, record] of Array.from(state.records.entries())) {
          if (record.subject_key === fromKey) {
            state.records.delete(key);
            record.subject_key = toKey;
            state.records.set(`${record.user_id}::${toKey}`, record);
            moved += 1;
          }
        }
        return {deleted, moved};
      },

      async listSubjects() {
        return Array.from(state.subjects.values())
          .sort((a, b) => (a.sort_order - b.sort_order) || a.subject_key.localeCompare(b.subject_key))
          .map(clone);
      },

      async getSubject(subjectKey) {
        const row = state.subjects.get(subjectKey);
        return row ? clone(row) : null;
      },

      async upsertSubject(subject) {
        state.subjects.set(subject.subjectKey, {
          subject_key: subject.subjectKey,
          name: subject.name,
          dir_name: subject.dirName,
          sort_order: subject.sortOrder,
          status: subject.status,
          question_count: subject.questionCount,
          single_count: subject.singleCount,
          multi_count: subject.multiCount,
          judge_count: subject.judgeCount,
          short_count: subject.shortCount,
          hot_count: subject.hotCount,
          version: subject.version,
          tags: subject.tags == null ? null : clone(subject.tags),
          updated_at_ms: subject.updatedAtMs,
        });
      },

      async listQuestions(subjectKey, opts) {
        if (Array.isArray(opts.ids) && opts.ids.length === 0) return {rows: [], total: 0};
        const filtered = Array.from(state.questions.values())
          .filter(row => matchesQuestion(row, subjectKey, opts));
        const sorted = sortQuestions(filtered, opts);
        const rows = sorted.slice(opts.offset, opts.offset + opts.limit).map(clone);
        return {rows, total: sorted.length};
      },

      // 按题型汇总当前筛选条件下的题量（忽略 types，其余口径同 listQuestions），供前端题型胶囊动态计数。
      // 参数：subjectKey 科目 key；opts 筛选选项；返回：{single, multi, judge, short}；无副作用。
      async countQuestionsByType(subjectKey, opts) {
        const out = {single: 0, multi: 0, judge: 0, short: 0};
        if (Array.isArray(opts.ids) && opts.ids.length === 0) return out;
        const scopeOpts = Object.assign({}, opts);
        delete scopeOpts.types; // 忽略已选题型，只统计其它筛选条件下各题型各有多少题
        for (const row of state.questions.values()) {
          if (!matchesQuestion(row, subjectKey, scopeOpts)) continue;
          if (Object.prototype.hasOwnProperty.call(out, row.type_group)) out[row.type_group] += 1;
        }
        return out;
      },

      // 题号索引：筛选/排序/total 与 listQuestions 完全同口径（matchesQuestion / sortQuestions），
      // 只返回索引字段行，模拟 MySQL 版 listQuestionIndex 的最小 SELECT 结果。
      async listQuestionIndex(subjectKey, opts) {
        if (Array.isArray(opts.ids) && opts.ids.length === 0) return {rows: [], total: 0};
        const filtered = Array.from(state.questions.values())
          .filter(row => matchesQuestion(row, subjectKey, opts));
        const sorted = sortQuestions(filtered, opts);
        const rows = sorted.slice(opts.offset, opts.offset + opts.limit).map(row => ({
          question_id: row.question_id,
          type_group: row.type_group,
          chapter: row.chapter || '',
          points: Array.isArray(row.points) ? row.points.slice() : [],
          hot_count: Number(row.hot_count) || 0,
        }));
        return {rows, total: sorted.length};
      },

      async listExamPool(subjectKey, opts) {
        if (Array.isArray(opts.ids) && opts.ids.length === 0) return [];
        const filtered = Array.from(state.questions.values()).filter(row =>
          matchesQuestion(row, subjectKey, opts) && ['single', 'multi', 'judge'].includes(row.type_group));
        return sortQuestions(filtered, Object.assign({}, opts, {order: 'rand'})).map(clone);
      },

      async listQuestionTagMap(subjectKey) {
        const out = {};
        const rows = Array.from(state.questions.values())
          .filter(row => row.subject_key === subjectKey && row.status === 'active')
          .sort((a, b) => (a.seq - b.seq) || (a.question_id - b.question_id));
        for (const row of rows) {
          out[String(row.question_id)] = {
            chapter: row.chapter || '',
            points: Array.isArray(row.points) ? row.points.slice() : [],
          };
        }
        return out;
      },

      async listQuestionsForImport(subjectKey) {
        return Array.from(state.questions.values())
          .filter(row => row.subject_key === subjectKey)
          .sort((a, b) => a.question_id - b.question_id)
          .map(row => ({
            question_id: row.question_id, uid: row.uid, seq: row.seq,
            status: row.status, content_hash: row.content_hash, updated_at_ms: row.updated_at_ms,
          }));
      },

      async upsertQuestion(q) {
        if (!state.subjects.has(q.subjectKey)) {
          const err = new Error('Foreign key constraint fails: questions.subject_key -> subjects.subject_key');
          err.code = 'ER_NO_REFERENCED_ROW_2';
          throw err;
        }
        state.questions.set(`${q.subjectKey}::${q.questionId}`, {
          subject_key: q.subjectKey,
          question_id: q.questionId,
          uid: q.uid,
          seq: q.seq,
          type: q.type,
          type_group: q.typeGroup,
          stem: q.stem,
          options: JSON.parse(q.optionsJson),
          answer_letters: q.answerLetters,
          answer: q.answer,
          answer_source: q.answerSource,
          hot_count: q.hotCount,
          sources: JSON.parse(q.sourcesJson),
          explain_text: q.explainText,
          explain_source: q.explainSource,
          content_hash: q.contentHash,
          chapter: q.chapter || '',
          points: q.pointsJson ? JSON.parse(q.pointsJson) : [],
          status: q.status,
          updated_at_ms: q.updatedAtMs,
        });
      },

      async archiveQuestions(subjectKey, keepIds, nowMs) {
        const keep = new Set(Array.isArray(keepIds) ? keepIds.map(Number) : []);
        let changed = 0;
        for (const row of state.questions.values()) {
          if (row.subject_key === subjectKey && row.status === 'active' && !keep.has(row.question_id)) {
            row.status = 'archived';
            row.updated_at_ms = nowMs;
            changed += 1;
          }
        }
        return changed;
      },

      async withTransaction(fn) {
        const snapshot = {
          nextUserId: state.nextUserId,
          nextInviteId: state.nextInviteId,
          users: clone(state.users),
          sessions: cloneMap(state.sessions),
          invites: clone(state.invites),
          records: cloneMap(state.records),
          secretVaults: cloneMap(state.secretVaults),
          subjects: cloneMap(state.subjects),
          questions: cloneMap(state.questions),
        };
        try {
          return await fn(build());
        } catch (err) {
          state.nextUserId = snapshot.nextUserId;
          state.nextInviteId = snapshot.nextInviteId;
          state.users = snapshot.users;
          state.sessions = snapshot.sessions;
          state.invites = snapshot.invites;
          state.records = snapshot.records;
          state.secretVaults = snapshot.secretVaults;
          state.subjects = snapshot.subjects;
          state.questions = snapshot.questions;
          throw err;
        }
      },
    };
    return repo;
  }

  return build();
}
