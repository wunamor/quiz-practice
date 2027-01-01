// 业务层：账号、邀请码、会话、配额与学习记录同步的全部校验规则。
// 只依赖注入的 repository / config / now，方便用内存仓库做接口自测。
import { AppError, badRequest, conflict, forbidden, notFound, quotaExceeded, unauthorized } from './errors.js';
import {
  createSessionToken, generateInviteCode, hashInviteCode, hashPassword, hashToken,
  normalizeInviteCode, safeEqualText, verifyPassword,
} from './auth.js';

// 单条学习记录上限：MEDIUMTEXT 最大 16MB，留 1 字节余量。
export const MAX_STATE_BYTES = 16 * 1024 * 1024 - 1;
// 零知识加密密文库体积上限：32KB（仅存放用户各平台 API Key 加密信封）。
export const MAX_VAULT_BYTES = 32 * 1024;
const VAULT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_QUOTA_BYTES = 100 * 1024 * 1024 * 1024;
const USERNAME_RE = /^[a-z0-9_]{3,32}$/;
const DAY_MS = 86400000;
const SUBJECT_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TYPE_GROUPS = ['single', 'multi', 'judge', 'short'];
const CHAPTER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const POINT_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_FILTER_POINTS = 64;
const DEFAULT_PAGE_LIMIT = 30;
export const MAX_PAGE_LIMIT = 200;
const MAX_FILTER_IDS = 1000;
// 模考组卷默认题量配比（未传 ratio 时的旧行为，向后兼容旧前端）与总题数上限。
const DEFAULT_EXAM_RATIO = {single: 60, multi: 5, judge: 10};
const MAX_EXAM_TOTAL = 200;
const EXAM_RATIO_KEYS = ['single', 'multi', 'judge'];
// 题号索引端点专用上限：payload 只有索引字段，可以一次给更多（默认 1000 全量）。
const DEFAULT_INDEX_LIMIT = 1000;
const MAX_INDEX_LIMIT = 1000;

// 读取环境变量配置，非法或缺失时使用默认值。
export function loadConfig(env = process.env) {
  const positive = (key, fallback) => {
    const n = Number(env[key]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const sessionTtlDays = positive('SESSION_TTL_DAYS', 30);
  return {
    defaultQuotaBytes: Math.round(positive('DEFAULT_QUOTA_BYTES', 5 * 1024 * 1024)),
    sessionTtlMs: Math.round(sessionTtlDays * DAY_MS),
    lockMs: Math.round(positive('LOGIN_LOCK_MINUTES', 10) * 60000),
    maxFailedLogins: 5,
    setupToken: String(env.SETUP_TOKEN || ''),
    allowedOrigins: String(env.ALLOWED_ORIGINS || '').split(',')
      .map(s => s.trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean),
    cookieInsecure: env.COOKIE_INSECURE === '1' || String(env.COOKIE_INSECURE || '').toLowerCase() === 'true',
    trustProxy: env.TRUST_PROXY === '1' || String(env.TRUST_PROXY || '').toLowerCase() === 'true',
    maxBodyBytes: Math.round(positive('MAX_BODY_BYTES', MAX_STATE_BYTES + 4096)),
  };
}

// 用户名统一转小写并限制为 3–32 位字母数字下划线。
function normalizeUsername(value) {
  const name = String(value == null ? '' : value).trim().toLowerCase();
  if (!USERNAME_RE.test(name)) throw badRequest('用户名需为 3–32 位字母、数字或下划线', 'invalid_username');
  return name;
}

// 密码长度 8–72 位；只接收字符串，避免数字/对象绕过。
function validatePassword(value) {
  const pwd = typeof value === 'string' ? value : '';
  if (pwd.length < 8 || pwd.length > 72) throw badRequest('密码长度需为 8–72 位', 'invalid_password');
  return pwd;
}

// 配额字节数：正整数，最大 100GB。
function normalizeQuota(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > MAX_QUOTA_BYTES) {
    throw badRequest('容量需为大于 0 的整数（字节）', 'invalid_quota');
  }
  return n;
}

// 科目键：1–100 个字符，不允许控制字符；保留中文原文用于展示与匹配。
function validateSubject(subject) {
  const s = typeof subject === 'string' ? subject : '';
  if (!s || s.length > 100 || /[\u0000-\u001f\u007f]/.test(s)) {
    throw badRequest('科目名称不合法', 'invalid_subject');
  }
  return s;
}

// 序列化学习记录并校验大小上限；state 必须是普通对象。
function serializeState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw badRequest('state 需为 JSON 对象', 'invalid_state');
  }
  let json;
  try { json = JSON.stringify(state); } catch (e) { throw badRequest('state 无法序列化', 'invalid_state'); }
  if (!json) throw badRequest('state 需为 JSON 对象', 'invalid_state');
  const size = Buffer.byteLength(json, 'utf8');
  if (size > MAX_STATE_BYTES) {
    throw new AppError(413, 'payload_too_large', '单条学习记录过大');
  }
  return {json, size};
}

// 对外返回的记录结构：不暴露 user_id / subject_key 等内部列。
function publicRecord(row) {
  if (!row) return null;
  let state = null;
  try { state = JSON.parse(row.state_json); } catch (e) { state = null; }
  return {
    version: row.version,
    state,
    size_bytes: row.size_bytes,
    updated_at_ms: row.updated_at_ms,
  };
}

// ---- 统一题库：科目注册表与题目分页查询 ----

// 科目 key：小写字母/数字/连字符，稳定 ASCII，避免中文路径与 URL 转义。
function normalizeSubjectKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!SUBJECT_KEY_RE.test(key)) throw badRequest('科目 key 不合法', 'invalid_subject_key');
  return key;
}

// 对外返回的科目结构（含题型统计），不含内部排序/目录细节以外的字段。
function publicSubject(subject) {
  return {
    key: subject.subject_key,
    name: subject.name,
    dir: subject.dir_name,
    order: subject.sort_order,
    status: subject.status,
    questionCount: subject.question_count,
    counts: {
      single: subject.single_count,
      multi: subject.multi_count,
      judge: subject.judge_count,
      short: subject.short_count,
    },
    hotCount: subject.hot_count,
    version: subject.version,
    tagsVersion: subject.tags && Number.isFinite(Number(subject.tags.version)) ? Number(subject.tags.version) : 0,
    updatedAtMs: subject.updated_at_ms,
  };
}

// 对外返回的题目结构：与前端 QuizBank 题目字段保持一致，运行时不暴露原始 HTML。
function publicQuestion(q) {
  return {
    uid: q.uid,
    id: q.question_id,
    type: q.type,
    stem: q.stem,
    options: q.options || [],
    answerLetters: q.answer_letters || '',
    answer: q.answer || '',
    answerSource: q.answer_source || '',
    count: q.hot_count,
    sources: q.sources || [],
    explain: q.explain_text || '',
    explainSource: q.explain_source || '',
    chapter: q.chapter || '',
    points: Array.isArray(q.points) ? q.points : [],
  };
}

// 题号索引条目：只暴露题号网格需要的索引字段（id/type/chapter/points/count），
// 刻意不含题干/选项/答案/解析——这是索引端点 payload 小的意义所在。
// 参数：q 仓库返回的索引行（question_id/type_group/chapter/points/hot_count）；返回：对外条目对象；无副作用。
function publicQuestionIndexItem(q) {
  return {
    id: q.question_id,
    type: q.type_group,
    chapter: q.chapter || '',
    points: Array.isArray(q.points) ? q.points : [],
    count: q.hot_count,
  };
}

// 解析分页参数：非负整数，缺省用 fallback。
function parseNonNegativeInt(value, fallback, code) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw badRequest('分页参数需为非负整数', code);
  return n;
}

// 每页题量：1–200，默认 30；前端 30/50 分页与模考按 UID 拉题都在范围内。
function parsePageLimit(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_PAGE_LIMIT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE_LIMIT) {
    throw badRequest(`limit 需为 1–${MAX_PAGE_LIMIT} 的整数`, 'invalid_limit');
  }
  return n;
}

// 题号索引端点的每页条数：1–1000，默认 1000（不动 parsePageLimit 的 1–200 口径）。
// 参数：query.limit 原始值；返回：整数；非法值抛 400 invalid_limit；无副作用。
function parseIndexLimit(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_INDEX_LIMIT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_INDEX_LIMIT) {
    throw badRequest(`limit 需为 1–${MAX_INDEX_LIMIT} 的整数`, 'invalid_limit');
  }
  return n;
}

// 题型分组过滤：只接受 single/multi/judge/short，空串表示全部。
function parseTypes(value) {
  if (value === undefined || value === null || value === '') return [];
  const raw = Array.isArray(value) ? value.join(',') : String(value);
  const out = [];
  for (const token of raw.split(',')) {
    const t = token.trim();
    if (!t) continue;
    if (!TYPE_GROUPS.includes(t)) throw badRequest('题型筛选不合法', 'invalid_types');
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

// 题干搜索词：去掉首尾空白并限制长度，避免超长 LIKE 扫描。
function parseKeyword(value) {
  if (value === undefined || value === null) return '';
  const kw = String(value).trim();
  if (kw.length > 100) throw badRequest('搜索关键词过长', 'invalid_kw');
  return kw;
}

// 题目顺序：seq 按题库稳定顺序；rand 用 seed 产生跨页一致的随机顺序；ids 按传入 ids 的顺序分页。
function parseOrder(value) {
  if (value === undefined || value === null || value === '') return 'seq';
  if (value === 'seq' || value === 'rand' || value === 'ids') return value;
  throw badRequest('order 只能为 seq、rand 或 ids', 'invalid_order');
}

// 随机种子：仅影响 rand 排序，限制长度避免超长 SQL 表达式参数。
function parseSeed(value) {
  if (value === undefined || value === null || value === '') return '0';
  const seed = String(value);
  if (seed.length > 64 || /[\u0000-\u001f\u007f]/.test(seed)) {
    throw badRequest('seed 不合法', 'invalid_seed');
  }
  return seed;
}

// 按 ids/exclude 限定题号：支持纯数字 id 与 subjectKey:id 两种写法（兼容按 UID 批量拉题）。
// 返回 null 表示没传该参数；返回数组表示显式传入（空数组表示空集合）。
function parseIdList(value, subjectKey, code) {
  if (value === undefined) return null;
  const tokens = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  for (const raw of tokens) {
    const token = String(raw == null ? '' : raw).trim();
    if (!token) continue;
    let idPart = token;
    const sep = token.lastIndexOf(':');
    if (sep >= 0) {
      if (token.slice(0, sep) !== subjectKey) throw badRequest('题目标识不属于当前科目', code);
      idPart = token.slice(sep + 1);
    }
    if (!/^\d+$/.test(idPart)) throw badRequest('题目标识不合法', code);
    const n = Number(idPart);
    if (!Number.isSafeInteger(n) || n <= 0 || n > 4294967295) throw badRequest('题目标识不合法', code);
    if (!out.includes(n)) out.push(n);
  }
  if (out.length > MAX_FILTER_IDS) throw badRequest('一次最多筛选 1000 道题', code);
  return out;
}

// 章节筛选：只接受单值（字符串），为空表示不筛选；格式与考纲章节 key 一致。
function parseChapter(value) {
  if (value === undefined || value === null || value === '') return '';
  if (Array.isArray(value) || typeof value === 'object') {
    throw badRequest('章节筛选只支持单值', 'invalid_chapter');
  }
  const chapter = String(value).trim();
  if (!chapter) return '';
  if (!CHAPTER_KEY_RE.test(chapter)) throw badRequest('章节筛选不合法', 'invalid_chapter');
  return chapter;
}

// 知识点筛选：支持逗号串或数组，多选语义为 OR；去重且最多 64 个。
function parsePoints(value) {
  if (value === undefined || value === null || value === '') return [];
  const tokens = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  for (const raw of tokens) {
    if (raw === undefined || raw === null) continue;
    if (typeof raw === 'object') throw badRequest('知识点筛选不合法', 'invalid_points');
    const point = String(raw).trim();
    if (!point) continue;
    if (!POINT_KEY_RE.test(point)) throw badRequest('知识点筛选不合法', 'invalid_points');
    if (!out.includes(point)) out.push(point);
  }
  if (out.length > MAX_FILTER_POINTS) throw badRequest('一次最多筛选 64 个知识点', 'invalid_points');
  return out;
}

// 解析题目查询参数（列表接口与模考组卷共用）。
function parseQuestionQuery(query, subjectKey) {
  query = query || {};
  const ids = parseIdList(query.ids, subjectKey, 'invalid_ids');
  const order = parseOrder(query.order);
  if (order === 'ids' && !ids) throw badRequest('order=ids 需同时提供 ids', 'invalid_order');
  return {
    types: parseTypes(query.types),
    kw: parseKeyword(query.kw),
    order,
    seed: parseSeed(query.seed),
    ids,
    excludeIds: parseIdList(query.exclude, subjectKey, 'invalid_exclude'),
    hotOnly: query.hot === true || query.hot === '1' || query.hot === 'true',
    chapter: parseChapter(query.chapter),
    points: parsePoints(query.points),
  };
}

// 解析模考题型配比（body.ratio）：可选对象，键只允许 single/multi/judge；
// 每项须为 1–200 的整数（拒绝字符串/小数/负数/0），未传的题型回落默认配比 60/5/10，三种题型总数不得超过 200。
// 参数：input.ratio 原始值；返回：整数 {single, multi, judge}；非法结构或取值抛 400 invalid_ratio；无副作用。
// 「池内不足按实际」的钳制在 createExam 取题时完成，本函数不做题库查询。
// TODO: 管理员后台配置科目默认配比（subjects 表 exam_config 列）落地后，缺省值应改读科目配置。
function parseExamRatio(value) {
  if (value === undefined || value === null) return {...DEFAULT_EXAM_RATIO};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('ratio 需为 JSON 对象（可含 single/multi/judge）', 'invalid_ratio');
  }
  for (const key of Object.keys(value)) {
    if (!EXAM_RATIO_KEYS.includes(key)) {
      throw badRequest('ratio 只支持 single/multi/judge 题型键', 'invalid_ratio');
    }
  }
  const out = {};
  for (const key of EXAM_RATIO_KEYS) {
    const n = value[key];
    if (n === undefined || n === null) {
      out[key] = DEFAULT_EXAM_RATIO[key];
      continue;
    }
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_EXAM_TOTAL) {
      throw badRequest(`ratio.${key} 需为 1–${MAX_EXAM_TOTAL} 的整数`, 'invalid_ratio');
    }
    out[key] = n;
  }
  if (out.single + out.multi + out.judge > MAX_EXAM_TOTAL) {
    throw badRequest(`模考总题数不能超过 ${MAX_EXAM_TOTAL}`, 'invalid_ratio');
  }
  return out;
}

// 校验 chapter/points 是否在科目已导入的考纲目录中；无标签目录时不限制（兼容未导标签科目）。
function validateTagFilter(subject, opts) {
  const tags = subject && subject.tags;
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) return;
  const chapters = Array.isArray(tags.chapters) ? tags.chapters : [];
  const points = Array.isArray(tags.points) ? tags.points : [];
  const chapterKeys = new Set(chapters.map(c => c && c.key).filter(Boolean));
  const pointKeys = new Set(points.map(p => p && p.key).filter(Boolean));
  if (opts.chapter && !chapterKeys.has(opts.chapter)) {
    throw badRequest('章节不在考纲标签目录中', 'invalid_chapter');
  }
  for (const point of opts.points || []) {
    if (!pointKeys.has(point)) throw badRequest('知识点不在考纲标签目录中', 'invalid_points');
  }
}

// 从科目考纲目录生成题目可见范围；有章节列表时只允许目录内且标签完整的题。
function buildTagScope(subject) {
  const tags = subject && subject.tags;
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) return null;
  const chapters = Array.isArray(tags.chapters) ? tags.chapters : [];
  const chapterKeys = chapters.map(c => c && c.key).filter(k => typeof k === 'string' && k);
  if (!chapterKeys.length) return null;
  const points = Array.isArray(tags.points) ? tags.points : [];
  const pointKeys = points.map(p => p && p.key).filter(k => typeof k === 'string' && k);
  return {chapters: chapterKeys, points: pointKeys};
}

// 判断题目的章节/知识点是否完整且都在考纲范围内（用于 tags 映射与列表口径一致）。
function questionMatchesTagScope(q, scope) {
  if (!scope) return true;
  if (!q || typeof q.chapter !== 'string' || !scope.chapters.includes(q.chapter)) return false;
  const pts = Array.isArray(q.points) ? q.points : [];
  if (!pts.length) return false;
  return pts.every(p => scope.points.includes(p));
}

// 对外返回的用户结构：永远不包含 password_hash / failed_login_count / locked_until_ms。
function publicUser(user, usedBytes) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    quota_bytes: user.quota_bytes,
    status: user.status,
    created_at_ms: user.created_at_ms,
    used_bytes: usedBytes || 0,
  };
}

// 对外返回的邀请码结构：不返回 code_hash，明文 code 只在创建时附加一次。
function publicInvite(invite) {
  return {
    id: invite.id,
    code_hint: invite.code_hint,
    max_uses: invite.max_uses,
    used_count: invite.used_count,
    expires_at_ms: invite.expires_at_ms,
    revoked_at_ms: invite.revoked_at_ms,
    created_by: invite.created_by,
    created_at_ms: invite.created_at_ms,
  };
}

// 管理员权限断言：未登录 401，非管理员 403。
function assertAdmin(user) {
  if (!user) throw unauthorized();
  if (user.role !== 'admin') throw forbidden('需要管理员权限');
}

// 创建业务服务实例。
export function createService(opts) {
  const repository = opts.repository;
  const config = Object.assign(loadConfig({}), opts.config || {});
  const now = opts.now || (() => Date.now());
  const nowMs = () => Math.max(0, Math.round(Number(now()) || 0));

  // 创建会话并返回明文 token（仅此一次返回给客户端写 Cookie）。
  async function issueSession(userId) {
    const token = createSessionToken();
    const t = nowMs();
    const expiresAtMs = t + config.sessionTtlMs;
    await repository.createSession({
      tokenHash: hashToken(token), userId, createdAtMs: t, expiresAtMs,
    });
    return {token, expiresAtMs, maxAgeSec: Math.max(1, Math.floor(config.sessionTtlMs / 1000))};
  }

  // 首次初始化管理员：要求 SETUP_TOKEN 正确且系统里还没有任何用户。
  async function setup(input = {}) {
    if (!config.setupToken) throw forbidden('未配置 SETUP_TOKEN，初始化接口已关闭', 'setup_disabled');
    if (!safeEqualText(String(input.setupToken || ''), config.setupToken)) {
      throw forbidden('初始化令牌不正确', 'bad_setup_token');
    }
    const username = normalizeUsername(input.username);
    const passwordHash = await hashPassword(validatePassword(input.password));
    const user = await repository.withTransaction(async tx => {
      if (await tx.countUsers() > 0) {
        throw new AppError(409, 'already_initialized', '系统已完成初始化');
      }
      try {
        return await tx.createUser({
          username, passwordHash, role: 'admin',
          quotaBytes: config.defaultQuotaBytes, status: 'active', nowMs: nowMs(),
        });
      } catch (err) {
        if (err && err.code === 'ER_DUP_ENTRY') throw new AppError(409, 'username_taken', '用户名已存在');
        throw err;
      }
    });
    return {user: publicUser(user, 0)};
  }

  // 邀请码自助注册：事务里锁邀请码行、校验并占用一次，再建用户，最后签发会话。
  async function register(input = {}) {
    const username = normalizeUsername(input.username);
    const passwordHash = await hashPassword(validatePassword(input.password));
    const rawInvite = String(input.invite_code == null ? '' : input.invite_code).trim();
    if (!rawInvite) throw badRequest('注册需要填写邀请码', 'invalid_invite');
    const codeHash = hashInviteCode(rawInvite);
    const user = await repository.withTransaction(async tx => {
      const invite = await tx.findInviteByHash(codeHash, true);
      const t = nowMs();
      const invalid = !invite || invite.revoked_at_ms > 0 || invite.used_count >= invite.max_uses
        || (invite.expires_at_ms > 0 && invite.expires_at_ms <= t);
      if (invalid) throw badRequest('邀请码无效、已过期或次数已用完', 'invalid_invite');
      let created;
      try {
        created = await tx.createUser({
          username, passwordHash, role: 'user',
          quotaBytes: config.defaultQuotaBytes, status: 'active', nowMs: t,
        });
      } catch (err) {
        if (err && err.code === 'ER_DUP_ENTRY') throw new AppError(409, 'username_taken', '用户名已存在');
        throw err;
      }
      await tx.incrementInviteUse(invite.id);
      return created;
    });
    const session = await issueSession(user.id);
    return {user: publicUser(user, 0), ...session};
  }

  // 登录：连续失败 5 次锁定 10 分钟；禁用账号返回 403 account_disabled。
  async function login(input = {}) {
    const username = String(input.username == null ? '' : input.username).trim().toLowerCase();
    const password = typeof input.password === 'string' ? input.password : '';
    if (!username || !password) throw unauthorized('用户名或密码错误', 'invalid_credentials');
    const user = await repository.findUserByUsername(username);
    if (!user) throw unauthorized('用户名或密码错误', 'invalid_credentials');
    if (user.status !== 'active') throw forbidden('账号已被禁用，请联系管理员', 'account_disabled');
    const t = nowMs();
    if (user.locked_until_ms > t) {
      throw new AppError(423, 'login_locked', '密码错误次数过多，请稍后再试');
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      const failed = user.failed_login_count + 1;
      const locked = failed >= config.maxFailedLogins;
      await repository.updateLoginState(user.id, locked ? 0 : failed, locked ? t + config.lockMs : 0, t);
      if (locked) throw new AppError(423, 'login_locked', '密码错误次数过多，请稍后再试');
      throw unauthorized('用户名或密码错误', 'invalid_credentials');
    }
    if (user.failed_login_count || user.locked_until_ms) {
      await repository.updateLoginState(user.id, 0, 0, t);
    }
    const session = await issueSession(user.id);
    const used = await repository.getUsedBytes(user.id);
    return {user: publicUser(user, used), ...session};
  }

  // 校验会话 token：过期会话顺手删除；账号被禁用时也视为未登录。
  async function authenticate(token) {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const session = await repository.findSession(tokenHash);
    if (!session) return null;
    if (session.expires_at_ms <= nowMs()) {
      try { await repository.deleteSession(tokenHash); } catch (e) {}
      return null;
    }
    const user = await repository.findUserById(session.user_id);
    if (!user || user.status !== 'active') return null;
    return user;
  }

  // 退出登录：删除服务端会话记录。
  async function logout(token) {
    if (token) await repository.deleteSession(hashToken(token));
  }

  // 当前用户信息，附带已用容量。
  async function me(user) {
    if (!user) throw unauthorized();
    const used = await repository.getUsedBytes(user.id);
    return {user: publicUser(user, used)};
  }

  // 自助修改登录用户名：保留 user_id 与学习记录；重名由唯一索引兜底转成 409。
  async function updateUsername(user, input = {}) {
    if (!user) throw unauthorized();
    const username = normalizeUsername(input.username);
    if (username === user.username) {
      return {user: publicUser(user, await repository.getUsedBytes(user.id))};
    }
    let updated;
    try {
      updated = await repository.updateUser(user.id, {username, updated_at_ms: nowMs()});
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') throw new AppError(409, 'username_taken', '用户名已存在');
      throw err;
    }
    const used = await repository.getUsedBytes(user.id);
    return {user: publicUser(updated || user, used)};
  }

  // 自助修改密码：校验当前密码，更新后保留当前会话、踢掉该账号其他设备。
  async function updatePassword(user, input = {}, currentToken = '') {
    if (!user) throw unauthorized();
    const currentPassword = typeof input.current_password === 'string' ? input.current_password : '';
    const newPassword = validatePassword(input.new_password);
    if (!currentPassword || !(await verifyPassword(currentPassword, user.password_hash))) {
      throw new AppError(400, 'invalid_current_password', '当前密码不正确');
    }
    const passwordHash = await hashPassword(newPassword);
    const updated = await repository.updateUser(user.id, {
      password_hash: passwordHash, failed_login_count: 0, locked_until_ms: 0, updated_at_ms: nowMs(),
    });
    const keepTokenHash = currentToken ? hashToken(currentToken) : null;
    await repository.deleteSessionsByUser(user.id, keepTokenHash);
    const used = await repository.getUsedBytes(user.id);
    return {user: publicUser(updated || user, used)};
  }

  // 旧记录键兼容：稳定 key（如 bigdata）与科目中文名（如 大数据分析）视为同一科目的新旧键。
  async function legacyAliasFor(repo, subjectKey) {
    if (!SUBJECT_KEY_RE.test(subjectKey)) return null;
    const subject = await repo.getSubject(subjectKey);
    if (subject && subject.name && subject.name !== subjectKey) return subject.name;
    return null;
  }

  // 读取当前用户的某个科目学习记录；没有时 record 为 null。
  // 旧版页面用中文科目名当 subject_key，新页面用稳定 key；新键没有记录时回退读取旧键。
  async function getRecord(user, subject) {
    if (!user) throw unauthorized();
    const subjectKey = validateSubject(subject);
    let row = await repository.getRecord(user.id, subjectKey);
    if (!row) {
      const alias = await legacyAliasFor(repository, subjectKey);
      if (alias) row = await repository.getRecord(user.id, alias);
    }
    return {record: publicRecord(row)};
  }

  // 写入学习记录：事务内锁用户行做乐观锁版本检查与容量校验，再写入新版本。
  // 新键第一次写入时会接管旧中文键的版本号，并删除旧键，避免同一账号重复占用配额。
  async function putRecord(user, subject, input = {}) {
    if (!user) throw unauthorized();
    const subjectKey = validateSubject(subject);
    const baseVersion = Number(input.base_version);
    if (!Number.isInteger(baseVersion) || baseVersion < 0) {
      throw badRequest('base_version 需为非负整数', 'invalid_base_version');
    }
    const {json, size} = serializeState(input.state);
    const saved = await repository.withTransaction(async tx => {
      await tx.lockUser(user.id);
      const fresh = await tx.findUserById(user.id);
      if (!fresh || fresh.status !== 'active') throw unauthorized('账号不可用');
      let existing = await tx.getRecord(user.id, subjectKey);
      let legacyKey = null;
      if (!existing) {
        const alias = await legacyAliasFor(tx, subjectKey);
        if (alias) {
          const legacy = await tx.getRecord(user.id, alias);
          if (legacy) { existing = legacy; legacyKey = alias; }
        }
      }
      const currentVersion = existing ? existing.version : 0;
      if (baseVersion !== currentVersion) {
        throw conflict('云端记录已被其他设备更新', publicRecord(existing));
      }
      const projected = (await tx.getUsedBytes(user.id)) - (existing ? existing.size_bytes : 0) + size;
      if (projected > fresh.quota_bytes) throw quotaExceeded(projected, fresh.quota_bytes);
      const updatedAtMs = nowMs();
      const row = {
        userId: fresh.id, subjectKey, stateJson: json, sizeBytes: size,
        version: currentVersion + 1, updatedAtMs,
      };
      await tx.putRecord(row);
      if (legacyKey) await tx.deleteRecord(user.id, legacyKey);
      return {
        user_id: fresh.id, subject_key: subjectKey, state_json: json, size_bytes: size,
        version: currentVersion + 1, updated_at_ms: updatedAtMs,
      };
    });
    return {record: publicRecord(saved)};
  }

  // 公开：当前开放且有题库的科目列表（按注册表顺序）。
  async function listSubjects() {
    const rows = await repository.listSubjects();
    const active = rows.filter(s => s.status === 'active' && s.question_count > 0).map(publicSubject);
    const version = active.reduce((max, s) => Math.max(max, s.version), 0);
    return {subjects: active, version};
  }

  // 校验科目存在且已开放，返回数据库科目行（含统计与 version）。
  async function requireActiveSubject(rawKey) {
    const subjectKey = normalizeSubjectKey(rawKey);
    const subject = await repository.getSubject(subjectKey);
    if (!subject || subject.status !== 'active') {
      throw notFound('科目不存在或未开放', 'subject_not_found');
    }
    return subject;
  }

  // 公开：分页获取某科目题目；搜索/题型/集合/随机顺序全部由后端过滤与排序，兼容未加载题目。
  async function listQuestions(rawKey, query = {}) {
    const subject = await requireActiveSubject(rawKey);
    const subjectKey = subject.subject_key;
    const opts = parseQuestionQuery(query, subjectKey);
    validateTagFilter(subject, opts);
    const offset = parseNonNegativeInt(query.offset, 0, 'invalid_offset');
    const limit = parsePageLimit(query.limit);
    const tagScope = buildTagScope(subject);
    const repoOpts = Object.assign({}, opts, {offset, limit});
    if (tagScope) repoOpts.tagScope = tagScope;
    // 题型计数与列表并行查询：筛选口径一致但忽略 types，供前端显示「切到某题型会有多少题」。
    const typeOpts = Object.assign({}, repoOpts);
    delete typeOpts.types;
    const [listResult, rawTypeCounts] = await Promise.all([
      repository.listQuestions(subjectKey, repoOpts),
      repository.countQuestionsByType(subjectKey, typeOpts),
    ]);
    const {rows, total} = listResult;
    const tc = rawTypeCounts || {};
    const typeCounts = {
      single: Math.max(0, Number(tc.single) || 0),
      multi: Math.max(0, Number(tc.multi) || 0),
      judge: Math.max(0, Number(tc.judge) || 0),
      short: Math.max(0, Number(tc.short) || 0),
    };
    const items = rows.map(publicQuestion);
    const nextOffset = offset + items.length;
    return {
      subjectKey,
      subjectName: subject.name,
      version: subject.version,
      items,
      offset,
      limit,
      total,
      nextOffset,
      hasMore: nextOffset < total,
      stats: publicSubject(subject),
      typeCounts,
    };
  }

  // 公开：题号索引（供前端全量题号网格 / 刷新定位）：筛选、排序、total 口径与 tagScope 保护
  // 与 listQuestions 完全一致，但 items 只含索引字段 {id,type,chapter,points,count}，limit 上限放宽到 1000。
  // 参数：rawKey 科目 key；query 查询参数（offset/limit/types/kw/chapter/points/ids/exclude/hot/order/seed）。
  // 返回：{subjectKey,subjectName,version,total,offset,limit,hasMore,items}；非法参数抛与 listQuestions 相同错误码；无副作用。
  async function getQuestionIndex(rawKey, query = {}) {
    const subject = await requireActiveSubject(rawKey);
    const subjectKey = subject.subject_key;
    const opts = parseQuestionQuery(query, subjectKey);
    validateTagFilter(subject, opts);
    const offset = parseNonNegativeInt(query.offset, 0, 'invalid_offset');
    const limit = parseIndexLimit(query.limit);
    const tagScope = buildTagScope(subject);
    const repoOpts = Object.assign({}, opts, {offset, limit});
    if (tagScope) repoOpts.tagScope = tagScope;
    const {rows, total} = await repository.listQuestionIndex(subjectKey, repoOpts);
    const items = rows.map(publicQuestionIndexItem);
    return {
      subjectKey,
      subjectName: subject.name,
      version: subject.version,
      total,
      offset,
      limit,
      hasMore: offset + items.length < total,
      items,
    };
  }

  // 公开：全真模考由后端组卷——按当前筛选池随机排序后取 single/multi/judge 各 ratio 题（不足按实际）。
  // body.ratio 可选 {single,multi,judge}，未传时保持旧默认 60/5/10；配比科目差异由注册表→前端注入 ratio 实现。
  async function createExam(rawKey, input = {}) {
    const subject = await requireActiveSubject(rawKey);
    const subjectKey = subject.subject_key;
    const opts = parseQuestionQuery(input, subjectKey);
    validateTagFilter(subject, opts);
    const ratio = parseExamRatio(input.ratio);
    const tagScope = buildTagScope(subject);
    const repoOpts = Object.assign({}, opts, {order: 'rand'});
    if (tagScope) repoOpts.tagScope = tagScope;
    const rows = await repository.listExamPool(subjectKey, repoOpts);
    const pick = (type, n) => rows.filter(r => r.type_group === type).slice(0, n);
    const singles = pick('single', ratio.single);
    const multis = pick('multi', ratio.multi);
    const judges = pick('judge', ratio.judge);
    return {
      subjectKey,
      subjectName: subject.name,
      version: subject.version,
      seed: opts.seed,
      items: singles.concat(multis, judges).map(publicQuestion),
      counts: {single: singles.length, multi: multis.length, judge: judges.length},
    };
  }

  // 公开：某科目考纲标签目录 + 全部在用题目的章节/知识点映射；无标签时返回空目录与空映射。
  async function getSubjectTags(rawKey) {
    const subject = await requireActiveSubject(rawKey);
    const subjectKey = subject.subject_key;
    const tags = subject.tags && typeof subject.tags === 'object' && !Array.isArray(subject.tags)
      ? subject.tags : null;
    const chapters = tags && Array.isArray(tags.chapters) ? tags.chapters : [];
    const points = tags && Array.isArray(tags.points) ? tags.points : [];
    const tagScope = buildTagScope(subject);
    const rawQuestions = tags ? await repository.listQuestionTagMap(subjectKey) : {};
    const questions = {};
    Object.keys(rawQuestions || {}).forEach(id => {
      const q = rawQuestions[id];
      if (questionMatchesTagScope(q, tagScope)) questions[id] = q;
    });
    return {
      subjectKey,
      subjectName: subject.name,
      version: subject.version,
      tagsVersion: tags ? (Number(tags.version) || 0) : 0,
      chapters,
      points,
      questions: questions || {},
    };
  }

  // 管理员：用户列表（含已用容量）；传 kw/limit 时按用户名筛选并限量，limit=0 仅返回总数。
  async function listUsers(admin, query = {}) {
    assertAdmin(admin);
    const hasKw = query.kw !== undefined && query.kw !== null && String(query.kw).trim() !== '';
    const hasLimit = query.limit !== undefined && query.limit !== null && String(query.limit).trim() !== '';
    if (!hasKw && !hasLimit) {
      const users = await repository.listUsers();
      return {users, total: users.length, hasMore: false};
    }
    const kw = parseKeyword(query.kw).toLowerCase();
    let limit = 20;
    if (hasLimit) {
      const n = Number(query.limit);
      if (!Number.isInteger(n) || n < 0 || n > MAX_PAGE_LIMIT) {
        throw badRequest(`limit 需为 0–${MAX_PAGE_LIMIT} 的整数`, 'invalid_limit');
      }
      limit = n;
    }
    const {rows, total} = await repository.searchUsers({kw, limit});
    return {users: rows, total, hasMore: rows.length < total};
  }

  // 管理员：创建普通用户并分配容量。
  async function adminCreateUser(admin, input = {}) {
    assertAdmin(admin);
    const username = normalizeUsername(input.username);
    const passwordHash = await hashPassword(validatePassword(input.password));
    const quotaBytes = normalizeQuota(input.quota_bytes, config.defaultQuotaBytes);
    let user;
    try {
      user = await repository.createUser({
        username, passwordHash, role: 'user', quotaBytes,
        status: 'active', nowMs: nowMs(),
      });
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') throw new AppError(409, 'username_taken', '用户名已存在');
      throw err;
    }
    return {user: publicUser(user, 0)};
  }

  // 管理员：修改用户密码 / 容量 / 状态 / 角色，并保护自己与最后一个启用管理员。
  async function adminUpdateUser(admin, id, input = {}, currentToken = '') {
    assertAdmin(admin);
    const targetId = Number(id);
    if (!Number.isInteger(targetId) || targetId <= 0) throw badRequest('用户 ID 不合法', 'invalid_user_id');
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('请求体需为 JSON 对象', 'invalid_patch');
    }
    const target = await repository.findUserById(targetId);
    if (!target) throw notFound('用户不存在', 'user_not_found');
    const t = nowMs();
    const fields = {};
    let passwordChanged = false;
    if (input.password !== undefined) {
      fields.password_hash = await hashPassword(validatePassword(input.password));
      passwordChanged = true;
    }
    if (input.quota_bytes !== undefined) fields.quota_bytes = normalizeQuota(input.quota_bytes);
    if (input.status !== undefined) {
      if (!['active', 'disabled'].includes(input.status)) {
        throw badRequest('status 只能为 active 或 disabled', 'invalid_status');
      }
      if (input.status === 'disabled' && target.id === admin.id) {
        throw badRequest('不能禁用当前登录的管理员账号', 'cannot_disable_self');
      }
      fields.status = input.status;
    }
    if (input.role !== undefined) {
      if (!['user', 'admin'].includes(input.role)) {
        throw badRequest('role 只能为 user 或 admin', 'invalid_role');
      }
      fields.role = input.role;
    }
    const nextStatus = fields.status || target.status;
    const nextRole = fields.role || target.role;
    const losesActiveAdmin = target.role === 'admin' && target.status === 'active'
      && (nextRole !== 'admin' || nextStatus !== 'active');
    if (losesActiveAdmin && (await repository.countActiveAdmins()) <= 1) {
      throw badRequest('不能禁用或降级最后一个启用的管理员', 'last_admin');
    }
    const hasChanges = Object.keys(fields).length > 0;
    if (hasChanges) fields.updated_at_ms = t;
    const updated = hasChanges ? await repository.updateUser(target.id, fields) : target;
    const disabling = fields.status === 'disabled' && target.status !== 'disabled';
    if (passwordChanged || disabling) {
      // 改密或禁用后踢掉目标用户的旧会话；管理员改自己密码时保留当前会话。
      const keep = target.id === admin.id && passwordChanged && !disabling && currentToken
        ? hashToken(currentToken) : null;
      await repository.deleteSessionsByUser(target.id, keep);
    }
    const used = await repository.getUsedBytes(target.id);
    return {user: publicUser(updated || target, used)};
  }

  // 管理员：邀请码列表（只含尾号提示）。
  async function listInvites(admin) {
    assertAdmin(admin);
    const rows = await repository.listInvites();
    return {invites: rows.map(publicInvite)};
  }

  // 管理员：生成邀请码；明文只在本响应里返回一次，数据库只存哈希。
  async function createInvite(admin, input = {}) {
    assertAdmin(admin);
    const rawMax = input.max_uses;
    const maxUses = (rawMax === undefined || rawMax === null || rawMax === '') ? 1 : Number(rawMax);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
      throw badRequest('可用次数需为 1–100 的整数', 'invalid_max_uses');
    }
    let expiresAtMs = 0;
    const rawDays = input.expires_days;
    if (rawDays !== undefined && rawDays !== null && rawDays !== '' && Number(rawDays) !== 0) {
      const days = Number(rawDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        throw badRequest('有效天数需为 1–3650 的整数', 'invalid_expires_days');
      }
      expiresAtMs = nowMs() + days * DAY_MS;
    }
    const code = generateInviteCode();
    const normalized = normalizeInviteCode(code);
    const created = await repository.createInvite({
      codeHash: hashInviteCode(normalized), codeHint: normalized.slice(-4),
      maxUses, expiresAtMs, createdBy: admin.id, nowMs: nowMs(),
    });
    return {invite: Object.assign({code}, publicInvite(created))};
  }

  // 管理员：吊销邀请码（幂等）。
  async function revokeInvite(admin, id) {
    assertAdmin(admin);
    const inviteId = Number(id);
    if (!Number.isInteger(inviteId) || inviteId <= 0) {
      throw badRequest('邀请码 ID 不合法', 'invalid_invite_id');
    }
    const invite = await repository.findInviteById(inviteId);
    if (!invite) throw notFound('邀请码不存在', 'invite_not_found');
    if (!invite.revoked_at_ms) await repository.revokeInvite(inviteId, nowMs());
    const latest = (await repository.findInviteById(inviteId)) || invite;
    return {ok: true, invite: publicInvite(latest)};
  }

  // 校验并规范化零知识加密密文信封（白名单字段，不解析或记录密文内容）。
  function validateVaultPayload(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw badRequest('密文信封格式不合法', 'invalid_vault');
    }
    if (raw.v !== 1) throw badRequest('不支持的密文信封版本', 'invalid_vault');
    if (typeof raw.salt !== 'string' || !raw.salt || !VAULT_BASE64_RE.test(raw.salt)) {
      throw badRequest('密文信封缺少合法的 salt', 'invalid_vault');
    }
    if (typeof raw.iv !== 'string' || !raw.iv || !VAULT_BASE64_RE.test(raw.iv)) {
      throw badRequest('密文信封缺少合法的 iv', 'invalid_vault');
    }
    if (typeof raw.ciphertext !== 'string' || !raw.ciphertext || !VAULT_BASE64_RE.test(raw.ciphertext)) {
      throw badRequest('密文信封缺少合法的 ciphertext', 'invalid_vault');
    }
    const alg = raw.alg === undefined ? 'AES-256-GCM' : raw.alg;
    const kdf = raw.kdf === undefined ? 'PBKDF2-SHA256' : raw.kdf;
    const iterations = raw.iterations === undefined ? 300000 : raw.iterations;
    if (alg !== 'AES-256-GCM' || kdf !== 'PBKDF2-SHA256') {
      throw badRequest('不支持的加密算法参数', 'invalid_vault');
    }
    if (typeof iterations !== 'number' || !Number.isInteger(iterations) || iterations < 100000 || iterations > 2000000) {
      throw badRequest('PBKDF2 迭代次数不在安全范围内', 'invalid_vault');
    }
    const normalized = { v: 1, alg, kdf, iterations, salt: raw.salt, iv: raw.iv, ciphertext: raw.ciphertext };
    const json = JSON.stringify(normalized);
    const size = Buffer.byteLength(json, 'utf8');
    if (size > MAX_VAULT_BYTES) {
      throw new AppError(413, 'payload_too_large', '密文体积超过 32KB 上限');
    }
    return { normalized, json, size };
  }

  // 读取当前用户的零知识加密密文库（不存在时 exists=false）。
  async function getSecretVault(user) {
    if (!user) throw unauthorized();
    const row = await repository.getSecretVault(user.id);
    if (!row) return { exists: false, vault: null, updatedAt: null };
    let vault = null;
    try { vault = JSON.parse(row.vault_json); } catch (e) { vault = null; }
    if (!vault || typeof vault !== 'object' || Array.isArray(vault)) {
      return { exists: false, vault: null, updatedAt: null };
    }
    return { exists: true, vault, updatedAt: row.updated_at_ms };
  }

  // 保存或覆盖当前用户的零知识加密密文库（绝不接触口令与明文 Key）。
  async function putSecretVault(user, input = {}) {
    if (!user) throw unauthorized();
    const rawVault = (input && Object.prototype.hasOwnProperty.call(input, 'vault')) ? input.vault : input;
    const { normalized, json, size } = validateVaultPayload(rawVault);
    const updatedAtMs = nowMs();
    await repository.putSecretVault({
      userId: user.id,
      vaultJson: json,
      sizeBytes: size,
      updatedAtMs,
    });
    return { exists: true, vault: normalized, updatedAt: updatedAtMs };
  }

  // 删除当前用户的零知识加密密文库（不影响本机 Key，幂等）。
  async function deleteSecretVault(user) {
    if (!user) throw unauthorized();
    const deleted = await repository.deleteSecretVault(user.id);
    return { ok: true, deleted: !!deleted };
  }

  return {
    setup, register, login, authenticate, logout, me, updateUsername, updatePassword,
    getRecord, putRecord,
    getSecretVault, putSecretVault, deleteSecretVault,
    listSubjects, listQuestions, getQuestionIndex, createExam, getSubjectTags,
    listUsers, adminCreateUser, adminUpdateUser,
    listInvites, createInvite, revokeInvite,
  };
}
