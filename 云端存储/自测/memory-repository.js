// 内存版仓库：只用于本地接口自测，方法名与返回值与 lib/repository.js 保持一致。
// withTransaction 通过快照实现回滚；用户名重复时模拟 mysql2 抛出 code='ER_DUP_ENTRY'。
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cloneMap(map) {
  return new Map(Array.from(map.entries()).map(([key, value]) => [key, clone(value)]));
}

export function createMemoryRepository() {
  const state = {
    nextUserId: 1,
    nextInviteId: 1,
    users: [],
    sessions: new Map(),
    invites: [],
    records: new Map(),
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
        const user = state.users.find(u => u.id === Number(id));
        if (!user) return null;
        // 与 MySQL 唯一索引保持一致：改名撞到其他用户时抛 ER_DUP_ENTRY。
        if ('username' in fields && state.users.some(u => u.id !== Number(id) && u.username === fields.username)) {
          const err = new Error('Duplicate entry');
          err.code = 'ER_DUP_ENTRY';
          throw err;
        }
        for (const key of Object.keys(fields)) {
          if (USER_COLUMNS.has(key)) user[key] = fields[key];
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

      async withTransaction(fn) {
        const snapshot = {
          nextUserId: state.nextUserId,
          nextInviteId: state.nextInviteId,
          users: clone(state.users),
          sessions: cloneMap(state.sessions),
          invites: clone(state.invites),
          records: cloneMap(state.records),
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
          throw err;
        }
      },
    };
    return repo;
  }

  return build();
}
