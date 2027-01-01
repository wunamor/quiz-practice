// 云端存储后端接口自测：内存仓库 + 真实 HTTP 端口，不连接 MySQL。
// 用法：node 自测/api_test.js
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../lib/app.js';
import { loadConfig, createService, MAX_STATE_BYTES } from '../lib/service.js';
import { createMemoryRepository } from './memory-repository.js';
import { importBanks } from '../scripts/import_questions.mjs';

let clock = 1700000000000;
const env = {
  SETUP_TOKEN: 'setup-secret-token',
  COOKIE_INSECURE: '1',
  DEFAULT_QUOTA_BYTES: '1000',
  SESSION_TTL_DAYS: '30',
  LOGIN_LOCK_MINUTES: '10',
  ALLOWED_ORIGINS: 'https://allowed.example',
};
const config = loadConfig(env);
const repository = createMemoryRepository();
const service = createService({repository, config, now: () => clock});
const app = createApp({service, config});
const server = http.createServer((req, res) => { app(req, res).catch(() => {}); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}/api/cloud`;

let passed = 0;
let failed = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  OK   ' + msg); } else { failed++; console.log('  FAIL ' + msg); }
}
function section(title) { console.log('\n== ' + title + ' =='); }
const clone = v => JSON.parse(JSON.stringify(v));

// 带 Cookie 罐的 HTTP 客户端：每次响应自动更新/清除 qsession。
function createClient() {
  const cookies = new Map();
  function cookieHeader() {
    return Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }
  function applySetCookies(resp) {
    const list = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
    for (const sc of list) {
      const first = sc.split(';')[0];
      const idx = first.indexOf('=');
      if (idx < 0) continue;
      const key = first.slice(0, idx).trim();
      const value = first.slice(idx + 1);
      if (/max-age=0/i.test(sc)) cookies.delete(key); else cookies.set(key, value);
    }
    return list;
  }
  async function req(method, path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    let cookie = '';
    if (opts.cookie !== undefined) cookie = opts.cookie;
    else if (opts.useCookie !== false) cookie = cookieHeader();
    if (cookie) headers.Cookie = cookie;
    if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
    if (opts.origin) headers.Origin = opts.origin;
    let body;
    if (opts.rawBody !== undefined) {
      body = opts.rawBody;
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(base + path, {method, headers, body, redirect: 'manual'});
    const setCookies = applySetCookies(resp);
    let json = null;
    try { json = await resp.json(); } catch (e) {}
    return {status: resp.status, json, headers: resp.headers, setCookies};
  }
  return {req, cookies, cookieHeader};
}

// 原始 http 请求：用于需要精确控制 Origin / 请求体字节的场景。
function rawHttp(method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/cloud' + path, method,
      headers: headers || {},
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) {}
        resolve({status: res.statusCode, headers: res.headers, setCookies: res.headers['set-cookie'] || [], json});
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const admin = createClient();
const alice = createClient();
const bob = createClient();
let adminId = 0;
let aliceId = 0;
let bobId = 0;

try {
  section('1. health & common headers');
  {
    const r = await rawHttp('GET', '/health', {});
    ok(r.status === 200 && r.json && r.json.ok === true, 'health works without auth');
    ok(r.headers['cache-control'] === 'no-store' && r.headers['x-content-type-options'] === 'nosniff'
      && String(r.headers['content-type']).includes('application/json'), 'JSON headers set: no-store / nosniff');
    const nf = await rawHttp('GET', '/nope', {});
    ok(nf.status === 404 && nf.json && nf.json.error === 'not_found', 'unknown route returns 404 not_found');
    const nfHealth = await rawHttp('GET', '/', {});
    ok(nfHealth.status === 404, 'root path is not health');
  }

  section('2. setup admin');
  {
    const wrong = await admin.req('POST', '/setup', {body: {username: 'admin', password: 'admin-pass-1'}});
    ok(wrong.status === 403 && wrong.json.error === 'bad_setup_token', 'setup rejects missing token');
    const wrong2 = await admin.req('POST', '/setup', {headers: {'X-Setup-Token': 'nope'}, body: {username: 'admin', password: 'admin-pass-1'}});
    ok(wrong2.status === 403 && wrong2.json.error === 'bad_setup_token', 'setup rejects wrong token');
    const r = await admin.req('POST', '/setup', {
      headers: {'X-Setup-Token': 'setup-secret-token'},
      body: {username: 'Admin', password: 'admin-pass-1'},
    });
    ok(r.status === 200 && r.json.user && r.json.user.username === 'admin' && r.json.user.role === 'admin'
      && r.json.user.used_bytes === 0 && !('password_hash' in r.json.user), 'setup creates first admin');
    adminId = r.json.user.id;
    const again = await admin.req('POST', '/setup', {
      headers: {'X-Setup-Token': 'setup-secret-token'},
      body: {username: 'admin2', password: 'admin-pass-2'},
    });
    ok(again.status === 409 && again.json.error === 'already_initialized', 'second setup rejected');
    const weak = await admin.req('POST', '/setup', {
      headers: {'X-Setup-Token': 'setup-secret-token'}, body: {username: 'admin3', password: 'admin-pass-3'},
    });
    ok(weak.status === 409 && weak.json.error === 'already_initialized', 'second setup rejected even with valid input');
  }

  section('3. login / cookie / me');
  {
    const bad = await admin.req('POST', '/login', {body: {username: 'admin', password: 'wrong-pass'}});
    ok(bad.status === 401 && bad.json.error === 'invalid_credentials' && !admin.cookies.has('qsession'), 'wrong password 401 without cookie');
    ok(String(bad.headers.get('cache-control')) === 'no-store', 'error response also no-store');
    const r = await admin.req('POST', '/login', {body: {username: 'ADMIN', password: 'admin-pass-1'}});
    const sc = r.setCookies[0] || '';
    ok(r.status === 200 && r.json.user.username === 'admin' && admin.cookies.has('qsession'), 'login sets qsession cookie');
    ok(/HttpOnly/.test(sc) && /SameSite=Lax/.test(sc) && /Path=\//.test(sc) && /Max-Age=2592000/.test(sc)
      && !/Secure/.test(sc), 'cookie has HttpOnly/SameSite/Path/Max-Age and Secure disabled by COOKIE_INSECURE');
    const me = await admin.req('GET', '/me');
    ok(me.status === 200 && me.json.user.username === 'admin' && me.json.user.quota_bytes === 1000 && me.json.user.used_bytes === 0,
      'me returns admin info with quota/used');
    const bogus = await admin.req('GET', '/me', {cookie: 'qsession=bogus-token'});
    ok(bogus.status === 401, 'bogus session token 401');
    const token = decodeURIComponent(admin.cookies.get('qsession'));
    const bearer = await admin.req('GET', '/me', {useCookie: false, token});
    ok(bearer.status === 200 && bearer.json.user.username === 'admin', 'Authorization Bearer token accepted');
  }

  section('4. admin user management & permissions');
  {
    const r = await admin.req('POST', '/admin/users', {body: {username: 'Alice_1', password: 'alice-pass-1'}});
    ok(r.status === 201 && r.json.user.username === 'alice_1' && r.json.user.role === 'user'
      && r.json.user.quota_bytes === 1000 && r.json.user.used_bytes === 0, 'admin creates user with default quota');
    aliceId = r.json.user.id;
    const bobR = await admin.req('POST', '/admin/users', {body: {username: 'bob', password: 'bob-pass-1', quota_bytes: 1000}});
    ok(bobR.status === 201 && bobR.json.user.username === 'bob', 'admin creates user with explicit quota');
    bobId = bobR.json.user.id;
    const dup = await admin.req('POST', '/admin/users', {body: {username: 'alice_1', password: 'alice-pass-1'}});
    ok(dup.status === 409 && dup.json.error === 'username_taken', 'duplicate username 409');
    const badName = await admin.req('POST', '/admin/users', {body: {username: 'a', password: 'alice-pass-1'}});
    ok(badName.status === 400 && badName.json.error === 'invalid_username', 'short username 400');
    const badPass = await admin.req('POST', '/admin/users', {body: {username: 'shortpw', password: '1234567'}});
    ok(badPass.status === 400 && badPass.json.error === 'invalid_password', 'short password 400');
    const badQuota = await admin.req('POST', '/admin/users', {body: {username: 'badquota', password: 'valid-pass-1', quota_bytes: 0}});
    ok(badQuota.status === 400 && badQuota.json.error === 'invalid_quota', 'zero quota 400');
    const list = await admin.req('GET', '/admin/users');
    const adminRow = list.json.users.find(u => u.id === adminId);
    const aliceRow = list.json.users.find(u => u.id === aliceId);
    ok(list.status === 200 && list.json.users.length === 3 && list.json.total === 3 && list.json.hasMore === false
      && adminRow && aliceRow
      && adminRow.used_bytes === 0 && !('password_hash' in aliceRow) && !('failed_login_count' in aliceRow),
      'admin user list hides secrets and includes used_bytes');

    const countOnly = await admin.req('GET', '/admin/users?limit=0');
    ok(countOnly.status === 200 && countOnly.json.users.length === 0
      && countOnly.json.total === 3 && countOnly.json.hasMore === true,
      'admin user list limit=0 returns count only without rows');

    const searchAlice = await admin.req('GET', '/admin/users?kw=ALICE&limit=10');
    ok(searchAlice.status === 200 && searchAlice.json.users.length === 1
      && searchAlice.json.users[0].username === 'alice_1' && searchAlice.json.total === 1
      && searchAlice.json.hasMore === false,
      'admin user search matches case-insensitively');

    const limited = await admin.req('GET', '/admin/users?limit=1');
    ok(limited.status === 200 && limited.json.users.length === 1
      && limited.json.total === 3 && limited.json.hasMore === true,
      'admin user list respects limit and reports hasMore');

    const badLimit = await admin.req('GET', '/admin/users?limit=-1');
    ok(badLimit.status === 400 && badLimit.json.error === 'invalid_limit', 'negative admin user limit returns 400');

    const tooLargeLimit = await admin.req('GET', '/admin/users?limit=201');
    ok(tooLargeLimit.status === 400 && tooLargeLimit.json.error === 'invalid_limit', 'oversized admin user limit returns 400');

    const al = await alice.req('POST', '/login', {body: {username: 'alice_1', password: 'alice-pass-1'}});
    ok(al.status === 200 && al.json.user.role === 'user', 'alice login');
    const deny1 = await alice.req('GET', '/admin/users');
    ok(deny1.status === 403 && deny1.json.error === 'forbidden', 'non-admin cannot list users');
    const deny2 = await alice.req('POST', '/admin/invites', {body: {max_uses: 1}});
    ok(deny2.status === 403 && deny2.json.error === 'forbidden', 'non-admin cannot create invites');
    const deny3 = await createClient().req('GET', '/admin/users');
    ok(deny3.status === 401 && deny3.json.error === 'unauthorized', 'anonymous admin access 401');
  }

  section('5. invites & register');
  let invite1 = null;
  {
    const r = await admin.req('POST', '/admin/invites', {body: {max_uses: 2, expires_days: 7}});
    invite1 = r.json && r.json.invite;
    ok(r.status === 201 && /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(invite1.code)
      && invite1.used_count === 0 && invite1.max_uses === 2 && invite1.expires_at_ms === clock + 7 * 86400000,
      'admin creates invite with code / max_uses / expiry');
    const list = await admin.req('GET', '/admin/invites');
    const row = list.json.invites.find(i => i.id === invite1.id);
    const flat = invite1.code.replace(/-/g, '');
    ok(list.status === 200 && row && row.code_hint === flat.slice(-4) && !('code' in row) && !('code_hash' in row),
      'invite list exposes only code_hint, never plaintext/hash');

    const reg1 = createClient();
    const badInvite = await reg1.req('POST', '/register', {body: {username: 'carol', password: 'carol-pass-1', invite_code: 'AAAA-BBBB-CCCC'}});
    ok(badInvite.status === 400 && badInvite.json.error === 'invalid_invite', 'unknown invite rejected');
    const emptyInvite = await reg1.req('POST', '/register', {body: {username: 'carol', password: 'carol-pass-1'}});
    ok(emptyInvite.status === 400 && emptyInvite.json.error === 'invalid_invite', 'missing invite rejected');
    const carol = await reg1.req('POST', '/register', {
      body: {username: 'Carol', password: 'carol-pass-1', invite_code: flat.toLowerCase()},
    });
    const sc = carol.setCookies[0] || '';
    ok(carol.status === 201 && carol.json.user.username === 'carol' && carol.json.user.role === 'user'
      && /qsession=/.test(sc), 'register with invite succeeds and sets session cookie');
    const carolMe = await reg1.req('GET', '/me');
    ok(carolMe.status === 200 && carolMe.json.user.username === 'carol' && carolMe.json.user.used_bytes === 0,
      'registered user session works');
    const afterOne = await admin.req('GET', '/admin/invites');
    ok(afterOne.json.invites.find(i => i.id === invite1.id).used_count === 1, 'invite used_count increments');

    const dupClient = createClient();
    const dup = await dupClient.req('POST', '/register', {
      body: {username: 'carol', password: 'other-pass-1', invite_code: invite1.code},
    });
    ok(dup.status === 409 && dup.json.error === 'username_taken', 'duplicate username register 409');
    const afterDup = await admin.req('GET', '/admin/invites');
    ok(afterDup.json.invites.find(i => i.id === invite1.id).used_count === 1, 'failed register rolls back invite usage');

    const dave = await createClient().req('POST', '/register', {
      body: {username: 'dave', password: 'dave-pass-1', invite_code: invite1.code.toUpperCase()},
    });
    ok(dave.status === 201 && dave.json.user.username === 'dave', 'second use of same invite succeeds');
    const third = await createClient().req('POST', '/register', {
      body: {username: 'eve', password: 'eve-pass-1', invite_code: invite1.code},
    });
    ok(third.status === 400 && third.json.error === 'invalid_invite', 'invite stops after max_uses');

    const rev = await admin.req('POST', '/admin/invites', {body: {max_uses: 1, expires_days: 1}});
    const revId = rev.json.invite.id;
    const revoked = await admin.req('DELETE', `/admin/invites/${revId}`);
    ok(revoked.status === 200 && revoked.json.ok === true && revoked.json.invite.revoked_at_ms === clock,
      'revoke invite sets revoked_at_ms');
    const afterRevoke = await createClient().req('POST', '/register', {
      body: {username: 'frank', password: 'frank-pass-1', invite_code: rev.json.invite.code},
    });
    ok(afterRevoke.status === 400 && afterRevoke.json.error === 'invalid_invite', 'revoked invite rejected');
    const revMissing = await admin.req('DELETE', '/admin/invites/99999');
    ok(revMissing.status === 404 && revMissing.json.error === 'invite_not_found', 'revoke missing invite 404');
    const revBad = await admin.req('DELETE', '/admin/invites/abc');
    ok(revBad.status === 400 && revBad.json.error === 'invalid_invite_id', 'revoke invalid id 400');

    const exp = await admin.req('POST', '/admin/invites', {body: {max_uses: 1, expires_days: 1}});
    clock += 2 * 86400000;
    const afterExpire = await createClient().req('POST', '/register', {
      body: {username: 'grace', password: 'grace-pass-1', invite_code: exp.json.invite.code},
    });
    ok(afterExpire.status === 400 && afterExpire.json.error === 'invalid_invite', 'expired invite rejected');
    const badDays = await admin.req('POST', '/admin/invites', {body: {max_uses: 1, expires_days: -1}});
    ok(badDays.status === 400 && badDays.json.error === 'invalid_expires_days', 'invalid expires_days 400');
    const badUses = await admin.req('POST', '/admin/invites', {body: {max_uses: 101}});
    ok(badUses.status === 400 && badUses.json.error === 'invalid_max_uses', 'invalid max_uses 400');
  }

  section('6. login lockout');
  {
    const mk = await admin.req('POST', '/admin/users', {body: {username: 'locky', password: 'locky-pass-1'}});
    ok(mk.status === 201, 'create lockout test user');
    const lk = createClient();
    for (let i = 1; i <= 4; i++) {
      const r = await lk.req('POST', '/login', {body: {username: 'locky', password: 'wrong-pass-' + i}});
      if (r.status !== 401) ok(false, 'attempt ' + i + ' should be 401');
    }
    ok(true, 'four wrong passwords return 401');
    const fifth = await lk.req('POST', '/login', {body: {username: 'locky', password: 'wrong-pass-5'}});
    ok(fifth.status === 423 && fifth.json.error === 'login_locked', 'fifth wrong password returns 423 login_locked');
    const during = await lk.req('POST', '/login', {body: {username: 'locky', password: 'locky-pass-1'}});
    ok(during.status === 423 && during.json.error === 'login_locked', 'correct password also locked during lock window');
    const other = await lk.req('POST', '/login', {body: {username: 'nobody_here', password: 'locky-pass-1'}});
    ok(other.status === 401, 'unknown username 401');
    clock += 10 * 60000 + 1;
    const after = await lk.req('POST', '/login', {body: {username: 'locky', password: 'locky-pass-1'}});
    ok(after.status === 200 && after.json.user.username === 'locky', 'login works after lock expires');
    const lk2 = createClient();
    const oneWrong = await lk2.req('POST', '/login', {body: {username: 'locky', password: 'wrong-pass-x'}});
    ok(oneWrong.status === 401, 'counter reset: single wrong password is 401 again');
  }

  section('7. admin update user, sessions & admin protections');
  {
    const bl = await bob.req('POST', '/login', {body: {username: 'bob', password: 'bob-pass-1'}});
    ok(bl.status === 200 && bl.json.user.role === 'user', 'bob login');
    const q = await admin.req('PATCH', `/admin/users/${bobId}`, {body: {quota_bytes: 2048}});
    ok(q.status === 200 && q.json.user.quota_bytes === 2048, 'admin updates quota');
    const dis = await admin.req('PATCH', `/admin/users/${bobId}`, {body: {status: 'disabled'}});
    ok(dis.status === 200 && dis.json.user.status === 'disabled' && dis.json.user.used_bytes === 0, 'admin disables user');
    const bobMe = await bob.req('GET', '/me');
    ok(bobMe.status === 401, 'disabled user old session invalidated');
    const bobLogin = await bob.req('POST', '/login', {body: {username: 'bob', password: 'bob-pass-1'}});
    ok(bobLogin.status === 403 && bobLogin.json.error === 'account_disabled', 'disabled user login 403 account_disabled');
    const en = await admin.req('PATCH', `/admin/users/${bobId}`, {body: {status: 'active'}});
    ok(en.status === 200 && en.json.user.status === 'active', 'admin re-enables user');
    const bl2 = await bob.req('POST', '/login', {body: {username: 'bob', password: 'bob-pass-1'}});
    ok(bl2.status === 200, 're-enabled user can login');

    const pwd = await admin.req('PATCH', `/admin/users/${bobId}`, {body: {password: 'bob-pass-2'}});
    ok(pwd.status === 200, 'admin resets bob password');
    const bobOldSession = await bob.req('GET', '/me');
    ok(bobOldSession.status === 401, 'password reset invalidates old sessions');
    const bobOldPw = await bob.req('POST', '/login', {body: {username: 'bob', password: 'bob-pass-1'}});
    ok(bobOldPw.status === 401, 'old password rejected after reset');
    const bobNewPw = await bob.req('POST', '/login', {body: {username: 'bob', password: 'bob-pass-2'}});
    ok(bobNewPw.status === 200, 'new password works');

    const selfPw = await admin.req('PATCH', `/admin/users/${adminId}`, {body: {password: 'admin-pass-2'}});
    ok(selfPw.status === 200, 'admin changes own password');
    const adminMe = await admin.req('GET', '/me');
    ok(adminMe.status === 200, 'admin current session kept after own password change');
    await admin.req('PATCH', `/admin/users/${adminId}`, {body: {password: 'admin-pass-1'}});
    ok((await admin.req('GET', '/me')).status === 200, 'admin restores own password, session still kept');

    const selfDisable = await admin.req('PATCH', `/admin/users/${adminId}`, {body: {status: 'disabled'}});
    ok(selfDisable.status === 400 && selfDisable.json.error === 'cannot_disable_self', 'cannot disable self');
    const selfDemote = await admin.req('PATCH', `/admin/users/${adminId}`, {body: {role: 'user'}});
    ok(selfDemote.status === 400 && selfDemote.json.error === 'last_admin', 'cannot demote last active admin');

    const missing = await admin.req('PATCH', '/admin/users/99999', {body: {quota_bytes: 100}});
    ok(missing.status === 404 && missing.json.error === 'user_not_found', 'update missing user 404');

    const promote = await admin.req('PATCH', `/admin/users/${bobId}`, {body: {role: 'admin'}});
    ok(promote.status === 200 && promote.json.user.role === 'admin', 'promote bob to admin');
    const bobAdmin = createClient();
    const bl3 = await bobAdmin.req('POST', '/login', {body: {username: 'bob', password: 'bob-pass-2'}});
    ok(bl3.status === 200 && bl3.json.user.role === 'admin', 'promoted bob logs in as admin');
    const bobList = await bobAdmin.req('GET', '/admin/users');
    ok(bobList.status === 200, 'second admin can list users');
    const disAdmin1 = await bobAdmin.req('PATCH', `/admin/users/${adminId}`, {body: {status: 'disabled'}});
    ok(disAdmin1.status === 200 && disAdmin1.json.user.status === 'disabled', 'second admin can disable first admin');
    ok((await admin.req('GET', '/me')).status === 401, 'disabled admin session invalid');
    const adminLoginDisabled = await admin.req('POST', '/login', {body: {username: 'admin', password: 'admin-pass-1'}});
    ok(adminLoginDisabled.status === 403 && adminLoginDisabled.json.error === 'account_disabled', 'disabled admin login blocked');
    const lastAdminDemote = await bobAdmin.req('PATCH', `/admin/users/${bobId}`, {body: {role: 'user'}});
    ok(lastAdminDemote.status === 400 && lastAdminDemote.json.error === 'last_admin', 'cannot demote last remaining admin');
    const reEnableAdmin = await bobAdmin.req('PATCH', `/admin/users/${adminId}`, {body: {status: 'active'}});
    ok(reEnableAdmin.status === 200, 'bob re-enables admin');
    const relogin = await admin.req('POST', '/login', {body: {username: 'admin', password: 'admin-pass-1'}});
    ok(relogin.status === 200, 'admin logs in again');
    const bobSelfDemote = await bobAdmin.req('PATCH', `/admin/users/${bobId}`, {body: {role: 'user'}});
    ok(bobSelfDemote.status === 200 && bobSelfDemote.json.user.role === 'user', 'second admin can step down when another active admin exists');
    const bobNoAdmin = await bobAdmin.req('GET', '/admin/users');
    ok(bobNoAdmin.status === 403, 'demoted admin loses admin API access immediately');
  }

  section('7b. self-service username & password');
  {
    const created = await admin.req('POST', '/admin/users', {body: {username: 'selfuser', password: 'self-pass-1'}});
    ok(created.status === 201, 'admin creates self-service test user');
    const ua = createClient(), ub = createClient();
    const la = await ua.req('POST', '/login', {body: {username: 'selfuser', password: 'self-pass-1'}});
    const lb = await ub.req('POST', '/login', {body: {username: 'selfuser', password: 'self-pass-1'}});
    ok(la.status === 200 && lb.status === 200, 'self-service user logs in on two devices');
    const anonName = await createClient().req('PATCH', '/me/username', {body: {username: 'other'}});
    const anonPwd = await createClient().req('PATCH', '/me/password', {body: {current_password: 'self-pass-1', new_password: 'self-pass-2'}});
    ok(anonName.status === 401 && anonPwd.status === 401, 'anonymous self-service changes require login');

    const putRec = await ua.req('PUT', '/records/sub-self', {body: {state: {idx: 3, ui: {compact: true}}, base_version: 0}});
    ok(putRec.status === 200, 'self-service user saves a record before renaming');
    const badName = await ua.req('PATCH', '/me/username', {body: {username: 'a'}});
    ok(badName.status === 400 && badName.json.error === 'invalid_username', 'short new username 400');
    const dupName = await ua.req('PATCH', '/me/username', {body: {username: 'alice_1'}});
    ok(dupName.status === 409 && dupName.json.error === 'username_taken', 'taken username 409');
    const renamed = await ua.req('PATCH', '/me/username', {body: {username: 'Self_Renamed'}});
    ok(renamed.status === 200 && renamed.json.user.username === 'self_renamed'
      && !('password_hash' in renamed.json.user), 'rename updates username and hides password hash');
    const meAfterName = await ua.req('GET', '/me');
    ok(meAfterName.status === 200 && meAfterName.json.user.username === 'self_renamed', 'session survives rename');
    const oldNameLogin = await createClient().req('POST', '/login', {body: {username: 'selfuser', password: 'self-pass-1'}});
    ok(oldNameLogin.status === 401, 'old username cannot login');
    const newNameLogin = await createClient().req('POST', '/login', {body: {username: 'self_renamed', password: 'self-pass-1'}});
    ok(newNameLogin.status === 200 && newNameLogin.json.user.username === 'self_renamed', 'new username logs in');
    const recAfterName = await ua.req('GET', '/records/sub-self');
    ok(recAfterName.status === 200 && recAfterName.json.record.version === 1
      && recAfterName.json.record.state.ui.compact === true, 'record stays attached after rename');

    const wrongCur = await ua.req('PATCH', '/me/password', {body: {current_password: 'wrong-pass', new_password: 'self-pass-2'}});
    ok(wrongCur.status === 400 && wrongCur.json.error === 'invalid_current_password',
      'wrong current password 400 without logging out');
    const badPwd = await ua.req('PATCH', '/me/password', {body: {current_password: 'self-pass-1', new_password: 'short'}});
    ok(badPwd.status === 400 && badPwd.json.error === 'invalid_password', 'short new password 400');
    ok((await ua.req('GET', '/me')).status === 200, 'failed password changes keep current session alive');
    const pwd = await ua.req('PATCH', '/me/password', {body: {current_password: 'self-pass-1', new_password: 'self-pass-2'}});
    ok(pwd.status === 200 && pwd.json.user.username === 'self_renamed'
      && !('password_hash' in pwd.json.user), 'password changed after verifying current password');
    ok((await ua.req('GET', '/me')).status === 200, 'current device stays logged in after password change');
    ok((await ub.req('GET', '/me')).status === 401, 'other device gets logged out after password change');
    const oldPwdLogin = await createClient().req('POST', '/login', {body: {username: 'self_renamed', password: 'self-pass-1'}});
    ok(oldPwdLogin.status === 401, 'old password rejected after change');
    const newPwdLogin = await createClient().req('POST', '/login', {body: {username: 'self_renamed', password: 'self-pass-2'}});
    ok(newPwdLogin.status === 200, 'new password logs in');
  }

  section('8. records & quota');
  let aliceToken = '';
  {
    const fresh = await alice.req('POST', '/login', {body: {username: 'alice_1', password: 'alice-pass-1'}});
    ok(fresh.status === 200, 'alice re-login for record tests');
    const subject = '大数据分析';
    const path = '/records/' + encodeURIComponent(subject);
    const stateA = {mode: 'quiz', idx: 1, note: 'a'.repeat(20)};
    const sizeA = Buffer.byteLength(JSON.stringify(stateA), 'utf8');
    const put1 = await alice.req('PUT', path, {body: {state: stateA, base_version: 0}});
    ok(put1.status === 200 && put1.json.record.version === 1 && put1.json.record.size_bytes === sizeA
      && put1.json.record.updated_at_ms === clock && put1.json.record.state.mode === 'quiz',
      'PUT record v1 with encoded Chinese subject');
    const get1 = await alice.req('GET', path);
    ok(get1.status === 200 && get1.json.record.version === 1 && JSON.stringify(get1.json.record.state) === JSON.stringify(stateA),
      'GET record roundtrip');
    const stale = await alice.req('PUT', path, {body: {state: {x: 1}, base_version: 0}});
    ok(stale.status === 409 && stale.json.error === 'conflict' && stale.json.record
      && stale.json.record.version === 1 && stale.json.record.state.mode === 'quiz', 'stale base_version 409 with current record');
    const hugeState = {x: 'b'.repeat(2000)};
    const tooBig = await alice.req('PUT', path, {body: {state: hugeState, base_version: 1}});
    ok(tooBig.status === 413 && tooBig.json.error === 'quota_exceeded'
      && tooBig.json.used === Buffer.byteLength(JSON.stringify(hugeState), 'utf8') && tooBig.json.quota === 1000,
      'quota exceeded 413 carries projected used/quota');
    const stillOne = await alice.req('GET', path);
    ok(stillOne.json.record.version === 1, 'rejected write leaves record unchanged');
    const arrState = await alice.req('PUT', path, {body: {state: [1, 2], base_version: 1}});
    ok(arrState.status === 400 && arrState.json.error === 'invalid_state', 'array state rejected');
    const noBase = await alice.req('PUT', path, {body: {state: {x: 1}}});
    ok(noBase.status === 400 && noBase.json.error === 'invalid_base_version', 'missing base_version rejected');
    const badSubject = await alice.req('PUT', '/records/%01', {body: {state: {x: 1}, base_version: 0}});
    ok(badSubject.status === 400 && badSubject.json.error === 'invalid_subject', 'control-char subject rejected');

    const putA = await alice.req('PUT', '/records/sub-a', {body: {state: {x: 'a'.repeat(600)}, base_version: 0}});
    ok(putA.status === 200 && putA.json.record.version === 1 && putA.json.record.size_bytes === 608, 'subject sub-a 608 bytes stored');
    const putB = await alice.req('PUT', '/records/sub-b', {body: {state: {y: 'b'.repeat(400)}, base_version: 0}});
    // 当前总计：大数据分析 38? + sub-a 608 + sub-b 408 > 1000
    ok(putB.status === 413 && putB.json.error === 'quota_exceeded' && putB.json.used === 608 + 408 + sizeA && putB.json.quota === 1000,
      'second subject rejected when total exceeds quota');
    const shrink = await alice.req('PUT', '/records/sub-a', {body: {state: {x: 'c'}, base_version: 1}});
    ok(shrink.status === 200 && shrink.json.record.version === 2 && shrink.json.record.size_bytes === 9,
      'overwriting existing subject subtracts old size (quota reused)');
    const putB2 = await alice.req('PUT', '/records/sub-b', {body: {state: {y: 'd'}, base_version: 0}});
    ok(putB2.status === 200 && putB2.json.record.version === 1, 'second subject fits after shrink');
    const aliceMe = await alice.req('GET', '/me');
    ok(aliceMe.json.user.used_bytes === sizeA + 9 + 9, 'me.used_bytes equals sum of record sizes');
    aliceToken = decodeURIComponent(alice.cookies.get('qsession'));

    const bob2 = createClient();
    await bob2.req('POST', '/login', {body: {username: 'bob', password: 'bob-pass-2'}});
    const none = await bob2.req('GET', '/records/no-such-subject');
    ok(none.status === 200 && none.json.record === null, 'missing record returns record=null');
    const bobUsed = await bob2.req('GET', '/me');
    ok(bobUsed.json.user.quota_bytes === 2048 && bobUsed.json.user.used_bytes === 0, 'quota update persisted in me');

    const rawBad = await alice.req('POST', '/login', {body: undefined, rawBody: '{bad-json'});
    ok(rawBad.status === 400 && rawBad.json.error === 'invalid_json', 'malformed JSON body 400');
    const rawArr = await alice.req('POST', '/login', {body: undefined, rawBody: '[1,2]'});
    ok(rawArr.status === 400 && rawArr.json.error === 'invalid_json', 'non-object JSON body 400');

    const adminUser = await service.authenticate(decodeURIComponent(admin.cookies.get('qsession')));
    let bigErr = null;
    try {
      await service.putRecord(adminUser, 'big-subject', {state: {x: 'a'.repeat(MAX_STATE_BYTES)}, base_version: 0});
    } catch (e) { bigErr = e; }
    ok(bigErr && bigErr.status === 413 && bigErr.code === 'payload_too_large', 'state above MAX_STATE_BYTES rejected by service');
  }

  section('9. origin checks');
  {
    const evil = await rawHttp('POST', '/login', {'Content-Type': 'application/json', Origin: 'https://evil.example'},
      JSON.stringify({username: 'admin', password: 'admin-pass-1'}));
    ok(evil.status === 403 && evil.json.error === 'bad_origin', 'write with foreign Origin 403 bad_origin');
    const allowed = await rawHttp('POST', '/login', {
      'Content-Type': 'application/json', Origin: 'https://allowed.example',
    }, JSON.stringify({username: 'admin', password: 'admin-pass-1'}));
    ok(allowed.status === 200, 'write with whitelisted ALLOWED_ORIGINS passes');
    ok(allowed.headers['access-control-allow-origin'] === 'https://allowed.example'
      && allowed.headers['access-control-allow-credentials'] === 'true'
      && allowed.headers.vary === 'Origin', 'whitelisted response carries exact CORS headers with credentials');
    const pre = await rawHttp('OPTIONS', '/login', {
      Origin: 'https://allowed.example',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,x-setup-token',
    });
    ok(pre.status === 204 && pre.headers['access-control-allow-origin'] === 'https://allowed.example'
      && pre.headers['access-control-allow-credentials'] === 'true'
      && /POST/.test(pre.headers['access-control-allow-methods'] || '')
      && /Content-Type/i.test(pre.headers['access-control-allow-headers'] || '')
      && /X-Setup-Token/i.test(pre.headers['access-control-allow-headers'] || ''),
      'preflight from whitelisted origin returns CORS method/header allowlist');
    const preEvil = await rawHttp('OPTIONS', '/login', {
      Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST',
    });
    ok(preEvil.status === 403 && !preEvil.headers['access-control-allow-origin'],
      'preflight from foreign origin rejected without CORS headers');
    const getAllowed = await rawHttp('GET', '/health', {Origin: 'https://allowed.example'});
    ok(getAllowed.status === 200 && getAllowed.headers['access-control-allow-origin'] === 'https://allowed.example'
      && getAllowed.headers['access-control-allow-credentials'] === 'true',
      'allowed cross-origin GET also receives CORS headers');
    const same = await rawHttp('POST', '/login', {
      'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`,
    }, JSON.stringify({username: 'admin', password: 'admin-pass-1'}));
    ok(same.status === 200, 'write with same Origin passes');
    const getEvil = await rawHttp('GET', '/health', {Origin: 'https://evil.example'});
    ok(getEvil.status === 200 && !getEvil.headers['access-control-allow-origin'],
      'GET with foreign Origin is not blocked and gets no CORS headers');
    const fwd = await rawHttp('POST', '/login', {
      'Content-Type': 'application/json', Origin: 'https://front.example',
      Host: 'internal.example', 'X-Forwarded-Host': 'front.example',
    }, JSON.stringify({username: 'admin', password: 'admin-pass-1'}));
    ok(fwd.status === 403 && fwd.json.error === 'bad_origin',
      'X-Forwarded-Host ignored when TRUST_PROXY is disabled');

    // 显式开启 TRUST_PROXY=1 时，才允许首跳 X-Forwarded-Host 匹配 Origin。
    const proxyConfig = loadConfig(Object.assign({}, env, {TRUST_PROXY: '1'}));
    const proxyApp = createApp({service, config: proxyConfig});
    const proxyServer = http.createServer((req, res) => { proxyApp(req, res).catch(() => {}); });
    await new Promise(resolve => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyPort = proxyServer.address().port;
    try {
      const proxyRes = await new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1', port: proxyPort, path: '/api/cloud/login', method: 'POST',
          headers: {
            'Content-Type': 'application/json', Origin: 'https://front.example',
            Host: 'internal.example', 'X-Forwarded-Host': 'front.example, edge.example',
          },
        }, res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => resolve({status: res.statusCode, text: Buffer.concat(chunks).toString('utf8')}));
        });
        req.on('error', reject);
        req.write(JSON.stringify({username: 'admin', password: 'admin-pass-1'}));
        req.end();
      });
      ok(proxyRes.status === 200, 'X-Forwarded-Host first hop matches Origin when TRUST_PROXY=1');
    } finally {
      await new Promise(resolve => proxyServer.close(resolve));
    }

    // repository updateUser 严格白名单校验：拒绝未知字段。
    const { ALLOWED_USER_FIELDS, createMySqlRepository } = await import('../lib/repository.js');
    ok(Array.isArray(ALLOWED_USER_FIELDS) && ALLOWED_USER_FIELDS.includes('quota_bytes'),
      'repository exports ALLOWED_USER_FIELDS whitelist');
    let mysqlErr = null;
    try {
      await createMySqlRepository({execute: async () => [[]]}).updateUser(1, {bad_col: 'x'});
    } catch (e) { mysqlErr = e; }
    ok(mysqlErr && /不允许更新的用户字段/.test(mysqlErr.message),
      'MySQL repository updateUser rejects disallowed column names');
    let memErr = null;
    try { await repository.updateUser(1, {bad_col: 'x'}); } catch (e) { memErr = e; }
    ok(memErr && /不允许更新的用户字段/.test(memErr.message),
      'memory repository updateUser rejects disallowed column names');
  }

  section('10. logout & session expiry');
  {
    const c = createClient();
    await c.req('POST', '/login', {body: {username: 'dave', password: 'dave-pass-1'}});
    const oldCookie = c.cookieHeader();
    ok(oldCookie.includes('qsession='), 'dave logged in');
    const out = await c.req('POST', '/logout', {body: {}});
    const sc = out.setCookies[0] || '';
    ok(out.status === 200 && out.json.ok === true && /Max-Age=0/.test(sc) && !c.cookies.has('qsession'),
      'logout clears cookie');
    const old = await c.req('GET', '/me', {cookie: oldCookie});
    ok(old.status === 401, 'old cookie invalid after logout');
    const bearerMe = await createClient().req('GET', '/me', {useCookie: false, token: aliceToken});
    ok(bearerMe.status === 200 && bearerMe.json.user.username === 'alice_1', 'Bearer token still valid for alice');

    const ex = createClient();
    const exLogin = await ex.req('POST', '/login', {body: {username: 'dave', password: 'dave-pass-1'}});
    ok(exLogin.status === 200, 'session expiry test login');
    clock += 31 * 86400000;
    const expired = await ex.req('GET', '/me');
    ok(expired.status === 401, 'session expires after SESSION_TTL_DAYS');
    const again = await ex.req('POST', '/login', {body: {username: 'dave', password: 'dave-pass-1'}});
    ok(again.status === 200 && (await ex.req('GET', '/me')).status === 200, 'fresh login works after expiry');
  }

  section('11. body size limit');
  {
    const smallConfig = loadConfig(Object.assign({}, env, {MAX_BODY_BYTES: '300'}));
    const smallService = createService({repository: createMemoryRepository(), config: smallConfig, now: () => clock});
    const smallApp = createApp({service: smallService, config: smallConfig});
    const smallServer = http.createServer((req, res) => { smallApp(req, res).catch(() => {}); });
    await new Promise(resolve => smallServer.listen(0, '127.0.0.1', resolve));
    const smallPort = smallServer.address().port;
    try {
      const body = JSON.stringify({username: 'admin', password: 'x'.repeat(400)});
      const r = await new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1', port: smallPort, path: '/api/cloud/login', method: 'POST',
          headers: {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)},
        }, res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
            resolve({status: res.statusCode, json});
          });
        });
        req.on('error', reject);
        req.end(body);
      });
      ok(r.status === 413 && r.json && r.json.error === 'payload_too_large', 'oversized body returns 413 payload_too_large');
    } finally {
      await new Promise(resolve => smallServer.close(resolve));
    }
  }

  section('12. unified question bank (import + subjects + paginated questions + exam)');
  {
    const firstImport = await importBanks({repository, now: () => clock});
    const big = firstImport.summary.find(s => s.key === 'bigdata');
    ok(big && big.total === 337 && big.inserted === 337 && big.version === 1,
      'import loads 337 bigdata questions into memory repository');
    const xi = firstImport.summary.find(s => s.key === 'xi-econ');
    ok(xi && xi.status === 'active' && xi.total === 674 && xi.inserted === 674 && xi.version === 1
      && xi.tagChapters === 15 && xi.tagPoints === 15,
      'import loads 674 xi-econ questions with 15 chapters / 15 points');
    ok(firstImport.summary.filter(s => s.status === 'planned').every(s => s.total === 0 && !s.bankFound),
      'planned subjects imported with zero questions');
    const again = await importBanks({repository, now: () => clock});
    const bigAgain = again.summary.find(s => s.key === 'bigdata');
    ok(bigAgain.inserted === 0 && bigAgain.updated === 0 && bigAgain.archived === 0
      && bigAgain.skipped === 337 && bigAgain.version === 1, 're-import skips unchanged questions and keeps version');

    const subs = await rawHttp('GET', '/subjects', {});
    const subList = (subs.json && subs.json.subjects) || [];
    const sub = subList.find(s => s.key === 'bigdata');
    const xiSub = subList.find(s => s.key === 'xi-econ');
    // 活跃科目数量按导入结果核对（英语上线后这里会随注册表变化，不再写死数量）。
    const activeCount = firstImport.summary.filter(s => s.status === 'active').length;
    ok(subs.status === 200 && subList.length === activeCount && sub && sub.name === '大数据分析'
      && sub.questionCount === 337 && sub.version === 1,
      'GET /subjects returns active subjects with question count');
    ok(xiSub && xiSub.name === '习近平经济思想概论' && xiSub.questionCount === 674
      && xiSub.counts.single === 320 && xiSub.counts.multi === 150 && xiSub.counts.judge === 150
      && xiSub.counts.short === 54 && xiSub.tagsVersion === 1,
      'GET /subjects includes xi-econ with 674 questions and tag version');
    ok(sub && sub.counts.single === 190 && sub.counts.multi === 25 && sub.counts.judge === 65
      && sub.counts.short === 57 && sub.hotCount === sub.hotCount && sub.counts.single + sub.counts.multi
      + sub.counts.judge + sub.counts.short === 337, 'subject stats break down by type group');

    const p1 = await rawHttp('GET', '/subjects/bigdata/questions?limit=30', {});
    ok(p1.status === 200 && p1.json.items.length === 30 && p1.json.total === 337
      && p1.json.offset === 0 && p1.json.nextOffset === 30 && p1.json.hasMore === true,
      'first page returns 30 items with pagination metadata');
    ok(p1.json.items[0].uid === 'bigdata:' + p1.json.items[0].id
      && Array.isArray(p1.json.items[0].options) && Array.isArray(p1.json.items[0].sources)
      && 'answerLetters' in p1.json.items[0] && 'explain' in p1.json.items[0],
      'question items expose stable uid and bank fields');
    const p2 = await rawHttp('GET', '/subjects/bigdata/questions?offset=30&limit=30', {});
    const ids1 = p1.json.items.map(q => q.id);
    const ids2 = p2.json.items.map(q => q.id);
    ok(p2.status === 200 && p2.json.items.length === 30 && p2.json.offset === 30
      && !ids2.some(id => ids1.includes(id)), 'second page continues without overlap');
    const defLimit = await rawHttp('GET', '/subjects/bigdata/questions', {});
    ok(defLimit.json.limit === 30 && defLimit.json.items.length === 30, 'default page limit is 30');
    const pSeq = await rawHttp('GET', '/subjects/bigdata/questions?order=seq&limit=30', {});
    ok(pSeq.status === 200 && pSeq.json.items.map(q => q.id).join(',') === ids1.join(','),
      'explicit order=seq matches default bank order');
    const maxPage = await rawHttp('GET', '/subjects/bigdata/questions?limit=200', {});
    ok(maxPage.status === 200 && maxPage.json.limit === 200 && maxPage.json.items.length === 200
      && maxPage.json.total === 337 && maxPage.json.nextOffset === 200 && maxPage.json.hasMore === true,
      'limit=200 returns the maximum page size');
    const tailPage = await rawHttp('GET', '/subjects/bigdata/questions?offset=200&limit=200', {});
    ok(tailPage.status === 200 && tailPage.json.items.length === 137 && tailPage.json.nextOffset === 337
      && tailPage.json.hasMore === false
      && !tailPage.json.items.some(q => maxPage.json.items.some(p => p.id === q.id)),
      'tail page returns remaining 137 items without overlap and hasMore=false');
    const overPage = await rawHttp('GET', '/subjects/bigdata/questions?offset=400&limit=30', {});
    ok(overPage.status === 200 && overPage.json.items.length === 0 && overPage.json.total === 337
      && overPage.json.hasMore === false, 'offset beyond total returns an empty page');
    const badLimitFloat = await rawHttp('GET', '/subjects/bigdata/questions?limit=1.5', {});
    const badLimitNaN = await rawHttp('GET', '/subjects/bigdata/questions?limit=abc', {});
    ok(badLimitFloat.status === 400 && badLimitFloat.json.error === 'invalid_limit'
      && badLimitNaN.status === 400 && badLimitNaN.json.error === 'invalid_limit',
      'non-integer limit returns 400 invalid_limit');

    const onlySingle = await rawHttp('GET', '/subjects/bigdata/questions?types=single&limit=200', {});
    ok(onlySingle.status === 200 && onlySingle.json.total === 190 && onlySingle.json.items.length === 190
      && onlySingle.json.items.every(q => q.type === 'single'), 'types filter applies to the whole bank');
    const shortType = await rawHttp('GET', '/subjects/bigdata/questions?types=short&limit=200', {});
    ok(shortType.json.total === 57 && shortType.json.items.every(q => !['single', 'multi', 'judge'].includes(q.type)),
      'short type group includes blank and subjective questions');
    const multiTypes = await rawHttp('GET', '/subjects/bigdata/questions?types=judge,multi&limit=200', {});
    ok(multiTypes.json.total === 90 && multiTypes.json.items.every(q => ['judge', 'multi'].includes(q.type)),
      'comma separated types union works');

    const hot = await rawHttp('GET', '/subjects/bigdata/questions?hot=1&limit=200', {});
    ok(hot.status === 200 && hot.json.total === sub.hotCount && hot.json.items.every(q => q.count > 1),
      'hot filter returns all repeated questions');
    ok(hot.json.items.every((q, i, arr) => i === 0 || arr[i - 1].count >= q.count),
      'hot filter orders repeated questions by count descending');
    const hotJudge = await rawHttp('GET', '/subjects/bigdata/questions?hot=1&types=judge&limit=200', {});
    ok(hotJudge.status === 200 && hotJudge.json.total <= sub.hotCount
      && hotJudge.json.items.every(q => q.type === 'judge' && q.count > 1)
      && hotJudge.json.total === hotJudge.json.items.length,
      'hot filter can be combined with types');

    const needle = p1.json.items[0].stem.slice(0, Math.min(6, p1.json.items[0].stem.length));
    const search = await rawHttp('GET', '/subjects/bigdata/questions?limit=200&kw=' + encodeURIComponent(needle), {});
    ok(search.status === 200 && search.json.total >= 1 && search.json.items.every(q =>
      q.stem.toLowerCase().includes(needle.toLowerCase())), 'keyword search filters the whole bank');
    ok(search.json.total <= 337, 'search total is within question count');

    const pickIds = p1.json.items.slice(0, 3).map(q => q.uid);
    const byIds = await rawHttp('GET', '/subjects/bigdata/questions?ids=' + encodeURIComponent(pickIds.join(',')), {});
    ok(byIds.status === 200 && byIds.json.total === 3 && byIds.json.items.length === 3
      && byIds.json.items.every(q => pickIds.includes(q.uid)), 'ids filter accepts subjectKey:id (UID) list');
    const emptyIds = await rawHttp('GET', '/subjects/bigdata/questions?ids=&limit=10', {});
    ok(emptyIds.status === 200 && emptyIds.json.total === 0 && emptyIds.json.items.length === 0 && emptyIds.json.hasMore === false,
      'explicit empty ids returns empty page');
    const excludeList = ids1.slice(0, 10);
    const excluded = await rawHttp('GET', '/subjects/bigdata/questions?limit=10&exclude=' + excludeList.join(','), {});
    ok(excluded.status === 200 && excluded.json.total === 327
      && excluded.json.items.every(q => !excludeList.includes(q.id)), 'exclude removes mastered ids from whole bank');
    const idsMinusExclude = await rawHttp('GET', '/subjects/bigdata/questions?limit=10&ids='
      + ids1.slice(0, 5).join(',') + '&exclude=' + [ids1[1], ids1[3]].join(','), {});
    ok(idsMinusExclude.status === 200 && idsMinusExclude.json.total === 3
      && idsMinusExclude.json.items.map(q => q.id).join(',') === [ids1[0], ids1[2], ids1[4]].join(','),
      'ids and exclude combine to subtract mastered ids while keeping bank order');

    const ordIds = [ids1[4], ids1[1], ids1[0], ids1[3], ids1[2]];
    const ordTokens = ordIds.map(id => 'bigdata:' + id);
    const byIdsOrder = await rawHttp('GET', '/subjects/bigdata/questions?order=ids&limit=10&ids='
      + encodeURIComponent(ordTokens.join(',')), {});
    ok(byIdsOrder.status === 200 && byIdsOrder.json.total === 5
      && byIdsOrder.json.items.map(q => q.id).join(',') === ordIds.join(',')
      && byIdsOrder.json.items.every(q => q.uid === 'bigdata:' + q.id)
      && byIdsOrder.json.hasMore === false && byIdsOrder.json.nextOffset === 5,
      'order=ids returns questions in the exact requested UID order');
    const byIdsPage = await rawHttp('GET', '/subjects/bigdata/questions?order=ids&limit=2&offset=2&ids='
      + encodeURIComponent(ordIds.join(',')), {});
    ok(byIdsPage.status === 200 && byIdsPage.json.total === 5
      && byIdsPage.json.items.map(q => q.id).join(',') === ordIds.slice(2, 4).join(',')
      && byIdsPage.json.offset === 2 && byIdsPage.json.nextOffset === 4 && byIdsPage.json.hasMore === true,
      'order=ids paginates in requested order with limit/offset');
    const byIdsDedup = await rawHttp('GET', '/subjects/bigdata/questions?order=ids&limit=10&ids='
      + encodeURIComponent([ids1[2], ids1[0], ids1[2]].join(',')), {});
    ok(byIdsDedup.status === 200 && byIdsDedup.json.total === 2
      && byIdsDedup.json.items.map(q => q.id).join(',') === [ids1[2], ids1[0]].join(','),
      'order=ids accepts plain id tokens and deduplicates repeated ids');
    const byIdsUnknown = await rawHttp('GET', '/subjects/bigdata/questions?order=ids&limit=10&ids='
      + encodeURIComponent('bigdata:' + ids1[0] + ',999999,bigdata:' + ids1[1]), {});
    ok(byIdsUnknown.status === 200 && byIdsUnknown.json.total === 2
      && byIdsUnknown.json.items.map(q => q.id).join(',') === [ids1[0], ids1[1]].join(','),
      'order=ids silently skips ids not present in the bank');
    const idsOrderEmpty = await rawHttp('GET', '/subjects/bigdata/questions?order=ids&ids=', {});
    ok(idsOrderEmpty.status === 200 && idsOrderEmpty.json.total === 0 && idsOrderEmpty.json.items.length === 0
      && idsOrderEmpty.json.hasMore === false, 'order=ids with explicit empty ids returns an empty page');
    const idsOrderNoIds = await rawHttp('GET', '/subjects/bigdata/questions?order=ids', {});
    ok(idsOrderNoIds.status === 400 && idsOrderNoIds.json.error === 'invalid_order',
      'order=ids without ids returns 400 invalid_order');
    const idsOrderExclude = await rawHttp('GET', '/subjects/bigdata/questions?order=ids&limit=10&ids='
      + encodeURIComponent(ordIds.join(',')) + '&exclude='
      + encodeURIComponent('bigdata:' + ordIds[1] + ',bigdata:' + ordIds[3]), {});
    ok(idsOrderExclude.status === 200 && idsOrderExclude.json.total === 3
      && idsOrderExclude.json.items.map(q => q.id).join(',') === [ordIds[0], ordIds[2], ordIds[4]].join(','),
      'order=ids honours exclude while keeping requested order');

    const r1 = await rawHttp('GET', '/subjects/bigdata/questions?order=rand&seed=seed-a&limit=50', {});
    const r1b = await rawHttp('GET', '/subjects/bigdata/questions?order=rand&seed=seed-a&limit=50', {});
    const r1next = await rawHttp('GET', '/subjects/bigdata/questions?order=rand&seed=seed-a&offset=50&limit=50', {});
    const r2 = await rawHttp('GET', '/subjects/bigdata/questions?order=rand&seed=seed-b&limit=50', {});
    const rIds1 = r1.json.items.map(q => q.id);
    const rIdsNext = r1next.json.items.map(q => q.id);
    ok(r1.status === 200 && JSON.stringify(rIds1) === JSON.stringify(r1b.json.items.map(q => q.id)),
      'random order is stable for the same seed');
    ok(rIdsNext.length === 50 && !rIdsNext.some(id => rIds1.includes(id)),
      'random order paginates without overlap');
    ok(JSON.stringify(rIds1) !== JSON.stringify(r2.json.items.map(q => q.id)),
      'different seed changes random order');
    const typeRankOf = q => {
      const g = ['single', 'multi', 'judge'].includes(q.type) ? q.type : 'short';
      return ['single', 'multi', 'judge', 'short'].indexOf(g);
    };
    const isTypeGrouped = items => items.every((q, i, arr) => i === 0 || typeRankOf(arr[i - 1]) <= typeRankOf(q));
    const xiSeqIdx = await rawHttp('GET', '/subjects/xi-econ/question-index?order=seq&limit=1000', {});
    const xiRandA = await rawHttp('GET', '/subjects/xi-econ/question-index?order=rand&seed=grp-a&limit=1000', {});
    const xiRandB = await rawHttp('GET', '/subjects/xi-econ/question-index?order=rand&seed=grp-b&limit=1000', {});
    const xiRandMultiA = xiRandA.json.items.filter(q => q.type === 'multi').map(q => q.id).join(',');
    const xiRandMultiB = xiRandB.json.items.filter(q => q.type === 'multi').map(q => q.id).join(',');
    const xiMultiTypes = await rawHttp('GET', '/subjects/xi-econ/questions?types=judge,short,multi,single&limit=200', {});
    const multiJudge = await rawHttp('GET', '/subjects/xi-econ/questions?types=judge,multi&limit=200', {});
    ok(xiSeqIdx.status === 200 && isTypeGrouped(xiSeqIdx.json.items) && xiSeqIdx.json.items[0].type === 'single',
      'order=seq groups questions as single -> multi -> judge -> short even when seq starts with judge');
    ok(xiRandA.status === 200 && isTypeGrouped(xiRandA.json.items)
      && xiRandMultiA !== xiRandMultiB,
      'order=rand keeps type blocks in order while shuffling within each block');
    ok(xiMultiTypes.status === 200 && isTypeGrouped(xiMultiTypes.json.items)
      && multiJudge.status === 200 && isTypeGrouped(multiJudge.json.items)
      && multiJudge.json.items[0].type === 'multi' && multiJudge.json.items[multiJudge.json.items.length - 1].type === 'judge',
      'multiple selected types always return in single -> multi -> judge -> short order');

    const curated = await rawHttp('GET', '/subjects/bigdata/questions?ids=bigdata:182,1,2&limit=10', {});
    ok(curated.status === 200 && curated.json.total === 3 && curated.json.items.every(q => q.uid === 'bigdata:' + q.id),
      'history question uid bigdata:182 remains addressable');

    const examClient = createClient();
    const exam1 = await examClient.req('POST', '/subjects/bigdata/exam', {body: {seed: 'exam-a'}});
    ok(exam1.status === 200 && exam1.json.items.length === 75 && exam1.json.counts.single === 60
      && exam1.json.counts.multi === 5 && exam1.json.counts.judge === 10,
      'POST exam composes 60 single + 5 multi + 10 judge');
    ok(exam1.json.items.filter(q => q.type === 'single').length === 60
      && exam1.json.items.filter(q => q.type === 'multi').length === 5
      && exam1.json.items.filter(q => q.type === 'judge').length === 10,
      'exam items contain only objective questions in order');
    const exam1b = await examClient.req('POST', '/subjects/bigdata/exam', {body: {seed: 'exam-a'}});
    const exam2 = await examClient.req('POST', '/subjects/bigdata/exam', {body: {seed: 'exam-b'}});
    ok(JSON.stringify(exam1.json.items.map(q => q.id)) === JSON.stringify(exam1b.json.items.map(q => q.id)),
      'exam paper is deterministic for the same seed');
    ok(JSON.stringify(exam1.json.items.map(q => q.id)) !== JSON.stringify(exam2.json.items.map(q => q.id)),
      'different exam seed draws another paper');
    const examSingle = await examClient.req('POST', '/subjects/bigdata/exam', {body: {types: ['single'], seed: 'x'}});
    ok(examSingle.status === 200 && examSingle.json.counts.single === 60 && examSingle.json.counts.multi === 0
      && examSingle.json.counts.judge === 0 && examSingle.json.items.length === 60,
      'exam respects type filter');
    const examSome = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {ids: ['bigdata:1', 'bigdata:2', 'bigdata:3'], seed: 'x'},
    });
    ok(examSome.status === 200 && examSome.json.items.length <= 3
      && examSome.json.items.every(q => ['bigdata:1', 'bigdata:2', 'bigdata:3'].includes(q.uid)),
      'exam respects ids pool');
    const examExclude = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {exclude: ['bigdata:' + ids1[0], 'bigdata:' + ids1[1]], seed: 'exam-ex'},
    });
    ok(examExclude.status === 200 && examExclude.json.items.length === 75
      && examExclude.json.counts.single === 60 && examExclude.json.counts.multi === 5
      && examExclude.json.counts.judge === 10
      && !examExclude.json.items.some(q => q.uid === 'bigdata:' + ids1[0] || q.uid === 'bigdata:' + ids1[1]),
      'exam respects exclude list and still composes 60/5/10');
    const examJudge = await examClient.req('POST', '/subjects/bigdata/exam', {body: {types: ['judge'], seed: 'exam-j'}});
    ok(examJudge.status === 200 && examJudge.json.items.length === 10
      && examJudge.json.counts.single === 0 && examJudge.json.counts.multi === 0
      && examJudge.json.counts.judge === 10 && examJudge.json.items.every(q => q.type === 'judge'),
      'exam with types=judge returns 10 judge questions only');
    const examHot = await examClient.req('POST', '/subjects/bigdata/exam', {body: {hot: true, seed: 'exam-h'}});
    ok(examHot.status === 200 && examHot.json.items.every(q => q.count > 1)
      && examHot.json.items.length <= sub.hotCount
      && examHot.json.items.length === examHot.json.counts.single + examHot.json.counts.multi + examHot.json.counts.judge
      && (sub.hotCount > 0 || examHot.json.items.length === 0),
      'exam with hot=true only draws repeated questions');
    const examAgain = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {exclude: ['bigdata:' + ids1[0], 'bigdata:' + ids1[1]], seed: 'exam-ex'},
    });
    ok(examAgain.status === 200
      && examAgain.json.items.map(q => q.uid).join(',') === examExclude.json.items.map(q => q.uid).join(','),
      'filtered exam stays deterministic for the same seed');

    // R9：body.ratio 自定义题量配比（科目配比由注册表注入前端、前端随请求携带；未传保持旧默认）。
    const xiRatio = await examClient.req('POST', '/subjects/xi-econ/exam', {
      body: {seed: 'xi-40-15-15', ratio: {single: 40, multi: 15, judge: 15}},
    });
    ok(xiRatio.status === 200 && xiRatio.json.items.length === 70
      && xiRatio.json.counts.single === 40 && xiRatio.json.counts.multi === 15 && xiRatio.json.counts.judge === 15,
      'ratio 40/15/15 composes a 70-question paper');
    ok(xiRatio.json.items.filter(q => q.type === 'single').length === 40
      && xiRatio.json.items.filter(q => q.type === 'multi').length === 15
      && xiRatio.json.items.filter(q => q.type === 'judge').length === 15,
      'ratio counts match per-type grouped item numbers');
    const xiDefault = await examClient.req('POST', '/subjects/xi-econ/exam', {body: {seed: 'xi-default'}});
    ok(xiDefault.status === 200 && xiDefault.json.items.length === 75 && xiDefault.json.counts.single === 60
      && xiDefault.json.counts.multi === 5 && xiDefault.json.counts.judge === 10,
      'exam without ratio keeps the legacy 60/5/10 default');
    const ratioEmpty = await examClient.req('POST', '/subjects/bigdata/exam', {body: {seed: 'empty-r', ratio: {}}});
    ok(ratioEmpty.status === 200 && ratioEmpty.json.counts.single === 60 && ratioEmpty.json.counts.multi === 5
      && ratioEmpty.json.counts.judge === 10, 'empty ratio object falls back to the default 60/5/10');
    const ratioDetA = await examClient.req('POST', '/subjects/xi-econ/exam', {
      body: {seed: 'xi-det', ratio: {single: 10, multi: 2, judge: 3}},
    });
    const ratioDetB = await examClient.req('POST', '/subjects/xi-econ/exam', {
      body: {seed: 'xi-det', ratio: {single: 10, multi: 2, judge: 3}},
    });
    ok(ratioDetA.status === 200 && ratioDetA.json.items.length === 15
      && ratioDetA.json.items.map(q => q.uid).join(',') === ratioDetB.json.items.map(q => q.uid).join(','),
      'custom ratio stays deterministic for the same seed');
    const ratioPartial = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {seed: 'partial', ratio: {multi: 15}},
    });
    ok(ratioPartial.status === 200 && ratioPartial.json.counts.single === 60
      && ratioPartial.json.counts.multi === 15 && ratioPartial.json.counts.judge === 10
      && ratioPartial.json.items.length === 85, 'partial ratio keys keep other types at default counts');
    // 池内题量不足时按实际返回（ids 构造小池：3 道多选 + 2 道单选）。
    const fewMulti = await rawHttp('GET', '/subjects/bigdata/questions?types=multi&limit=3', {});
    const fewSingle = await rawHttp('GET', '/subjects/bigdata/questions?types=single&limit=2', {});
    const smallPool = fewMulti.json.items.concat(fewSingle.json.items).map(q => q.uid);
    const ratioSmallPool = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {seed: 'small-pool', ids: smallPool, ratio: {single: 40, multi: 15, judge: 15}},
    });
    ok(ratioSmallPool.status === 200 && ratioSmallPool.json.counts.single === 2
      && ratioSmallPool.json.counts.multi === 3 && ratioSmallPool.json.counts.judge === 0
      && ratioSmallPool.json.items.length === 5, 'ratio clamps to the questions available in a small pool');
    const ratioTypes = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {seed: 'rt', types: ['single'], ratio: {single: 40, multi: 15, judge: 15}},
    });
    ok(ratioTypes.status === 200 && ratioTypes.json.counts.single === 40 && ratioTypes.json.counts.multi === 0
      && ratioTypes.json.counts.judge === 0 && ratioTypes.json.items.length === 40
      && ratioTypes.json.items.every(q => q.type === 'single'), 'ratio combined with types draws only filtered types');
    const ratioKw = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {seed: 'rk', kw: needle, ratio: {single: 10, multi: 10, judge: 10}},
    });
    ok(ratioKw.status === 200 && ratioKw.json.items.every(q =>
      q.stem.toLowerCase().includes(needle.toLowerCase()))
      && ratioKw.json.items.length === ratioKw.json.counts.single + ratioKw.json.counts.multi + ratioKw.json.counts.judge
      && ratioKw.json.items.length <= 30, 'ratio combined with kw stays inside the keyword pool');
    const excludeSingles = await rawHttp('GET', '/subjects/bigdata/questions?types=single&limit=4', {});
    const ratioExclude = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {seed: 're', exclude: excludeSingles.json.items.map(q => q.uid), ratio: {single: 190, multi: 1, judge: 1}},
    });
    ok(ratioExclude.status === 200 && ratioExclude.json.counts.single === 186
      && !ratioExclude.json.items.some(q => excludeSingles.json.items.some(e => e.uid === q.uid)),
      'ratio combined with exclude clamps to the remaining pool');
    const badRatioString = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: '60,5,10'}});
    const badRatioArray = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: [60, 5, 10]}});
    const badRatioNumber = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: 75}});
    ok(badRatioString.status === 400 && badRatioString.json.error === 'invalid_ratio'
      && badRatioArray.status === 400 && badRatioArray.json.error === 'invalid_ratio'
      && badRatioNumber.status === 400 && badRatioNumber.json.error === 'invalid_ratio',
      'non-object ratio returns 400 invalid_ratio');
    const badRatioNegative = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: {single: -1}}});
    const badRatioZero = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: {judge: 0}}});
    const badRatioStrVal = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: {single: '40'}}});
    const badRatioFloat = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: {multi: 2.5}}});
    ok(badRatioNegative.status === 400 && badRatioNegative.json.error === 'invalid_ratio'
      && badRatioZero.status === 400 && badRatioZero.json.error === 'invalid_ratio'
      && badRatioStrVal.status === 400 && badRatioStrVal.json.error === 'invalid_ratio'
      && badRatioFloat.status === 400 && badRatioFloat.json.error === 'invalid_ratio',
      'negative/zero/string/float ratio values return 400 invalid_ratio');
    const badRatioKey = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: {single: 40, short: 5}}});
    ok(badRatioKey.status === 400 && badRatioKey.json.error === 'invalid_ratio', 'unknown ratio key returns 400');
    const badRatioItem = await examClient.req('POST', '/subjects/bigdata/exam', {body: {ratio: {single: 201}}});
    const badRatioTotal = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {ratio: {single: 100, multi: 100, judge: 1}},
    });
    ok(badRatioItem.status === 400 && badRatioItem.json.error === 'invalid_ratio'
      && badRatioTotal.status === 400 && badRatioTotal.json.error === 'invalid_ratio',
      'ratio item >200 or total >200 returns 400 invalid_ratio');

    const badType = await rawHttp('GET', '/subjects/bigdata/questions?types=bad', {});
    ok(badType.status === 400 && badType.json.error === 'invalid_types', 'invalid types returns 400');
    const badLimit0 = await rawHttp('GET', '/subjects/bigdata/questions?limit=0', {});
    const badLimitBig = await rawHttp('GET', '/subjects/bigdata/questions?limit=201', {});
    ok(badLimit0.status === 400 && badLimit0.json.error === 'invalid_limit'
      && badLimitBig.status === 400 && badLimitBig.json.error === 'invalid_limit', 'limit range 1-200 enforced');
    const badOrder = await rawHttp('GET', '/subjects/bigdata/questions?order=weird', {});
    ok(badOrder.status === 400 && badOrder.json.error === 'invalid_order', 'invalid order returns 400');
    const badOffset = await rawHttp('GET', '/subjects/bigdata/questions?offset=-1', {});
    ok(badOffset.status === 400 && badOffset.json.error === 'invalid_offset', 'negative offset returns 400');
    const badId = await rawHttp('GET', '/subjects/bigdata/questions?ids=other:1', {});
    ok(badId.status === 400 && badId.json.error === 'invalid_ids', 'foreign subject uid rejected');
    const badKey = await rawHttp('GET', '/subjects/BIGDATA/questions', {});
    ok(badKey.status === 400 && badKey.json.error === 'invalid_subject_key', 'subject key must be lowercase ascii');
    const missing = await rawHttp('GET', '/subjects/nope/questions', {});
    ok(missing.status === 404 && missing.json.error === 'subject_not_found', 'unknown subject returns 404');
    const examMissing = await examClient.req('POST', '/subjects/nope/exam', {body: {}});
    ok(examMissing.status === 404 && examMissing.json.error === 'subject_not_found', 'unknown subject exam returns 404');

    // 旧中文科目键云记录兼容：新键可读，写入时接管版本并清理旧键；导入脚本迁移剩余旧记录。
    await repository.putRecord({
      userId: adminId, subjectKey: '大数据分析',
      stateJson: JSON.stringify({attempts: {'1': {total: 1, wrong: 1, lastWrongAt: 1, lastPick: 'A'}}}),
      sizeBytes: 120, version: 1, updatedAtMs: clock,
    });
    const adminUser = await repository.findUserById(adminId);
    const legacyRead = await service.getRecord(adminUser, 'bigdata');
    ok(legacyRead.record && legacyRead.record.version === 1 && legacyRead.record.state.attempts['1'].wrong === 1,
      'legacy Chinese record is readable through stable subject key');
    const migratedPut = await service.putRecord(adminUser, 'bigdata', {
      state: {attempts: {'1': {total: 2, wrong: 1, lastWrongAt: 2, lastPick: 'A'}}}, base_version: 1,
    });
    ok(migratedPut.record.version === 2 && await repository.getRecord(adminId, '大数据分析') === null
      && (await repository.getRecord(adminId, 'bigdata')).version === 2,
      'put under stable key takes over legacy record and removes old key');

    await repository.putRecord({
      userId: bobId, subjectKey: '大数据分析',
      stateJson: JSON.stringify({attempts: {'2': {total: 1, wrong: 0, lastWrongAt: 0, lastPick: 'B'}}}),
      sizeBytes: 80, version: 3, updatedAtMs: clock,
    });
    const migrateImport = await importBanks({repository, now: () => clock});
    ok(migrateImport.summary.find(s => s.key === 'bigdata').recordMoved === 1
      && await repository.getRecord(bobId, '大数据分析') === null
      && (await repository.getRecord(bobId, 'bigdata')).version === 3,
      'import script migrates remaining legacy cloud records');
  }

  section('12b. question typeCounts (types ignored + keyword/chapter/points/ids/exclude/hot/empty)');
  {
    const baseTc = {single: 190, multi: 25, judge: 65, short: 57};
    const sameTc = (a, b) => !!a && !!b && ['single', 'multi', 'judge', 'short'].every(k => a[k] === b[k]);
    // 按给定筛选（不含题型）翻完所有分页，汇总各题型组的期望题量；请求失败返回 null。
    const tallyAll = async qs => {
      const tc = {single: 0, multi: 0, judge: 0, short: 0};
      let offset = 0;
      for (;;) {
        const r = await rawHttp('GET', `/subjects/bigdata/questions?limit=200&offset=${offset}${qs ? '&' + qs : ''}`, {});
        if (r.status !== 200) return null;
        r.json.items.forEach(q => {
          const g = ['single', 'multi', 'judge'].includes(q.type) ? q.type : 'short';
          tc[g] += 1;
        });
        offset += r.json.items.length;
        if (!r.json.hasMore || !r.json.items.length) return {tc, total: r.json.total};
      }
    };

    const qbase = await rawHttp('GET', '/subjects/bigdata/questions?limit=30', {});
    ok(qbase.status === 200 && sameTc(qbase.json.typeCounts, baseTc)
      && qbase.json.typeCounts.single === 190 && qbase.json.typeCounts.multi === 25
      && qbase.json.typeCounts.judge === 65 && qbase.json.typeCounts.short === 57,
      'list questions returns typeCounts for all four groups');
    const onlySingle = await rawHttp('GET', '/subjects/bigdata/questions?types=single&limit=30', {});
    ok(onlySingle.status === 200 && onlySingle.json.total === 190
      && onlySingle.json.items.every(q => q.type === 'single')
      && sameTc(onlySingle.json.typeCounts, baseTc),
      'typeCounts ignores types filter and still counts every group');

    const needle = qbase.json.items[0].stem.slice(0, 6);
    const kwQs = 'kw=' + encodeURIComponent(needle);
    const kwExp = await tallyAll(kwQs);
    const kwJudge = await rawHttp('GET', '/subjects/bigdata/questions?types=judge&limit=5&' + kwQs, {});
    ok(kwExp && kwJudge.status === 200 && sameTc(kwJudge.json.typeCounts, kwExp.tc)
      && kwExp.tc.single + kwExp.tc.multi + kwExp.tc.judge + kwExp.tc.short === kwExp.total
      && kwJudge.json.items.every(q => q.type === 'judge' && q.stem.toLowerCase().includes(needle.toLowerCase())),
      'typeCounts follows keyword filter while ignoring types');
    const tagQs = 'chapter=p1&points=p1-op';
    const tagExp = await tallyAll(tagQs);
    const tagSingle = await rawHttp('GET', '/subjects/bigdata/questions?types=single&limit=5&' + tagQs, {});
    ok(tagExp && tagExp.total > 0 && tagSingle.status === 200
      && sameTc(tagSingle.json.typeCounts, tagExp.tc)
      && tagSingle.json.total === tagExp.tc.single
      && tagSingle.json.items.every(q => q.type === 'single'),
      'typeCounts follows chapter + points filters while ignoring types');
    const hotExp = await tallyAll('hot=1');
    const hotJudge = await rawHttp('GET', '/subjects/bigdata/questions?types=judge&hot=1&limit=5', {});
    ok(hotExp && hotJudge.status === 200 && sameTc(hotJudge.json.typeCounts, hotExp.tc)
      && hotJudge.json.items.every(q => q.type === 'judge' && q.count > 1),
      'typeCounts follows hot filter while ignoring types');

    const exQs = 'exclude=' + encodeURIComponent(qbase.json.items.slice(0, 4).map(q => q.uid).join(','));
    const exExp = await tallyAll(exQs);
    const exResp = await rawHttp('GET', '/subjects/bigdata/questions?types=multi&limit=5&' + exQs, {});
    ok(exExp && exExp.total === 333 && exResp.status === 200 && sameTc(exResp.json.typeCounts, exExp.tc)
      && exResp.json.items.every(q => q.type === 'multi'),
      'typeCounts excludes listed ids while ignoring types');
    const idsQs = 'ids=' + encodeURIComponent('bigdata:1,bigdata:2,bigdata:3');
    const idExp = await tallyAll(idsQs);
    const idResp = await rawHttp('GET', '/subjects/bigdata/questions?types=judge&' + idsQs, {});
    ok(idExp && idResp.status === 200 && sameTc(idResp.json.typeCounts, idExp.tc)
      && idExp.total === 3 && idResp.json.total === idExp.tc.judge
      && idResp.json.items.every(q => q.type === 'judge'),
      'typeCounts follows ids filter while ignoring types');
    const zeroTc = {single: 0, multi: 0, judge: 0, short: 0};
    const noKw = await rawHttp('GET', '/subjects/bigdata/questions?kw='
      + encodeURIComponent('绝对不存在的关键词zzz'), {});
    const emptyIds = await rawHttp('GET', '/subjects/bigdata/questions?ids=&limit=10', {});
    ok(noKw.status === 200 && noKw.json.total === 0 && sameTc(noKw.json.typeCounts, zeroTc)
      && emptyIds.status === 200 && emptyIds.json.total === 0 && sameTc(emptyIds.json.typeCounts, zeroTc),
      'empty keyword / empty ids return zeroed typeCounts');
  }

  section('13. exam tags (catalog + chapter/points filters + exam + import validation)');
  {
    const examClient = createClient();
    const tagsRes = await rawHttp('GET', '/subjects/bigdata/tags', {});
    const tags = tagsRes.json || {};
    const qmap = tags.questions || {};
    const entries = Object.entries(qmap);
    ok(tagsRes.status === 200 && tags.subjectKey === 'bigdata' && tags.subjectName === '大数据分析'
      && tags.tagsVersion === 1 && Array.isArray(tags.chapters) && tags.chapters.length === 12
      && Array.isArray(tags.points) && tags.points.length === 62 && entries.length === 337,
      'GET tags returns 12 chapters / 62 points / 337 question mappings');
    ok(tags.chapters[0] && tags.chapters[0].key === 'p1' && tags.chapters[0].name === '掌握Python编程基础'
      && tags.points[0] && tags.points[0].key === 'p1-env' && tags.points[0].chapter === 'p1',
      'tags catalog exposes ordered chapter and point metadata');
    ok(qmap['1'] && qmap['1'].chapter === 'p9' && Array.isArray(qmap['1'].points)
      && qmap['1'].points.includes('p9-modify'), 'tags questions map exposes per-question chapter and points');
    const subjectsWithTags = await rawHttp('GET', '/subjects', {});
    const bigSub = subjectsWithTags.json && subjectsWithTags.json.subjects && subjectsWithTags.json.subjects[0];
    ok(bigSub && bigSub.tagsVersion === 1 && (await repository.getSubject('bigdata')).tags.version === 1,
      'subjects expose tagsVersion and store tags catalog');

    const countByChapter = key => entries.filter(([, t]) => t.chapter === key).length;
    const countByPoint = key => entries.filter(([, t]) => t.points.includes(key)).length;

    const ch9 = await rawHttp('GET', '/subjects/bigdata/questions?chapter=p9&limit=200', {});
    ok(ch9.status === 200 && ch9.json.total === countByChapter('p9') && ch9.json.total === 43
      && ch9.json.items.length === 43 && ch9.json.items.every(q => q.chapter === 'p9'
        && Array.isArray(q.points) && q.points.every(p => qmap[String(q.id)].points.includes(p))),
      'chapter filter returns whole chapter and public questions carry tags');
    const ch7 = await rawHttp('GET', '/subjects/bigdata/questions?chapter=p7&limit=200', {});
    ok(ch7.status === 200 && ch7.json.total === 0 && ch7.json.items.length === 0,
      'empty chapter filter returns zero without error');

    const pOp = await rawHttp('GET', '/subjects/bigdata/questions?points=p1-op&limit=200', {});
    ok(pOp.status === 200 && pOp.json.total === countByPoint('p1-op') && pOp.json.total > 0
      && pOp.json.items.every(q => q.points.includes('p1-op')),
      'points filter matches questions containing the knowledge point');
    const pDedup = await rawHttp('GET', '/subjects/bigdata/questions?points=p1-op,p1-op&limit=200', {});
    ok(pDedup.status === 200 && pDedup.json.total === pOp.json.total,
      'points filter deduplicates repeated keys');
    const pOr = await rawHttp('GET', '/subjects/bigdata/questions?points=p1-op,p1-flow&limit=200', {});
    const expectedOr = entries.filter(([, t]) => t.points.includes('p1-op') || t.points.includes('p1-flow')).length;
    ok(pOr.status === 200 && pOr.json.total === expectedOr && pOr.json.total > pOp.json.total
      && pOr.json.items.every(q => q.points.includes('p1-op') || q.points.includes('p1-flow')),
      'multiple points use OR semantics');

    const chPoint = await rawHttp('GET', '/subjects/bigdata/questions?chapter=p1&points=p1-op&types=single&limit=200', {});
    const expectedCombo = entries.filter(([, t]) => t.chapter === 'p1'
      && t.points.includes('p1-op')).length;
    ok(chPoint.status === 200 && chPoint.json.items.length > 0
      && chPoint.json.items.every(q => q.chapter === 'p1' && q.points.includes('p1-op') && q.type === 'single')
      && chPoint.json.total === chPoint.json.items.length && chPoint.json.total <= expectedCombo,
      'chapter + points + types combine with AND semantics');
    const chOtherPoint = await rawHttp('GET', '/subjects/bigdata/questions?chapter=p4&points=p1-op', {});
    ok(chOtherPoint.status === 200 && chOtherPoint.json.total === 0,
      'chapter and point from different chapters yields empty intersection');
    const chKw = await rawHttp('GET', '/subjects/bigdata/questions?chapter=p9&kw=' + encodeURIComponent(ch9.json.items[0].stem.slice(0, 4)), {});
    ok(chKw.status === 200 && chKw.json.items.every(q => q.chapter === 'p9' && q.stem.toLowerCase()
      .includes(ch9.json.items[0].stem.slice(0, 4).toLowerCase())),
      'chapter filter combines with keyword search');
    const chExcl = await rawHttp('GET', '/subjects/bigdata/questions?chapter=p9&limit=200&exclude='
      + ch9.json.items.slice(0, 2).map(q => q.uid).join(','), {});
    ok(chExcl.status === 200 && chExcl.json.total === 41
      && !chExcl.json.items.some(q => q.id === ch9.json.items[0].id || q.id === ch9.json.items[1].id),
      'chapter filter combines with exclude');

    const badChapterFmt = await rawHttp('GET', '/subjects/bigdata/questions?chapter=P9', {});
    const badChapterMulti = await rawHttp('GET', '/subjects/bigdata/questions?chapter=p1,p2', {});
    const badChapterUnknown = await rawHttp('GET', '/subjects/bigdata/questions?chapter=p99', {});
    ok(badChapterFmt.status === 400 && badChapterFmt.json.error === 'invalid_chapter'
      && badChapterMulti.status === 400 && badChapterMulti.json.error === 'invalid_chapter'
      && badChapterUnknown.status === 400 && badChapterUnknown.json.error === 'invalid_chapter',
      'invalid, multi-value or unknown chapter returns 400 invalid_chapter');
    const badPointFmt = await rawHttp('GET', '/subjects/bigdata/questions?points=BadPoint', {});
    const badPointUnknown = await rawHttp('GET', '/subjects/bigdata/questions?points=p99-x', {});
    const tooManyPoints = Array.from({length: 65}, (_, i) => 'p1-x' + i).join(',');
    const badPointCount = await rawHttp('GET', '/subjects/bigdata/questions?points=' + tooManyPoints, {});
    ok(badPointFmt.status === 400 && badPointFmt.json.error === 'invalid_points'
      && badPointUnknown.status === 400 && badPointUnknown.json.error === 'invalid_points'
      && badPointCount.status === 400 && badPointCount.json.error === 'invalid_points',
      'invalid, unknown or >64 points returns 400 invalid_points');

    const examChapter = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {chapter: 'p9', types: ['judge'], seed: 'exam-tag-ch'},
    });
    ok(examChapter.status === 200 && examChapter.json.items.length > 0
      && examChapter.json.items.every(q => q.chapter === 'p9' && q.type === 'judge')
      && examChapter.json.counts.single === 0 && examChapter.json.counts.multi === 0,
      'exam respects chapter filter');
    const examPoints = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {points: ['p1-op', 'p4-list'], seed: 'exam-tag-pt'},
    });
    ok(examPoints.status === 200 && examPoints.json.items.length > 0
      && examPoints.json.items.every(q => q.points.includes('p1-op') || q.points.includes('p4-list'))
      && examPoints.json.items.length === examPoints.json.counts.single + examPoints.json.counts.multi
        + examPoints.json.counts.judge,
      'exam respects points OR filter');
    const examBadChapter = await examClient.req('POST', '/subjects/bigdata/exam', {body: {chapter: 'p99', seed: 'x'}});
    const examBadPoint = await examClient.req('POST', '/subjects/bigdata/exam', {body: {points: ['p99-x'], seed: 'x'}});
    ok(examBadChapter.status === 400 && examBadChapter.json.error === 'invalid_chapter'
      && examBadPoint.status === 400 && examBadPoint.json.error === 'invalid_points',
      'exam rejects unknown chapter/points');
    // ratio 与 chapter 组合：配比超过章节池内数量时按实际取（p9 共 43 题，远小于 200 配额）。
    const examChapterRatio = await examClient.req('POST', '/subjects/bigdata/exam', {
      body: {chapter: 'p9', seed: 'exam-ch-ratio', ratio: {single: 90, multi: 60, judge: 50}},
    });
    ok(examChapterRatio.status === 200 && examChapterRatio.json.items.length < 200
      && examChapterRatio.json.items.length === examChapterRatio.json.counts.single
        + examChapterRatio.json.counts.multi + examChapterRatio.json.counts.judge
      && examChapterRatio.json.items.every(q => q.chapter === 'p9')
      && examChapterRatio.json.counts.single > 0 && examChapterRatio.json.counts.judge > 0,
      'ratio combined with chapter clamps to the chapter pool');

    // 临时目录导入：验证标签校验、无标签兼容、标签变化触发更新与版本递增。
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-tags-'));
    try {
      const realBank = JSON.parse(fs.readFileSync(
        fileURLToPath(new URL('../../题目/大数据分析/数据/questions.json', import.meta.url)), 'utf8'
      ).replace(/^\uFEFF/, ''));
      const sample = realBank.questions.slice(0, 2).map(q => Object.assign({}, q, {uid: 'lab:' + q.id}));
      const sampleIds = sample.map(q => String(q.id));
      const writeJson = (rel, obj) => {
        const file = path.join(tmpRoot, rel);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, JSON.stringify(obj));
      };
      writeJson('lab/数据/questions.json', {questions: sample});
      const plainSample = realBank.questions.slice(2, 3).map(q => Object.assign({}, q, {uid: 'plain:' + q.id}));
      writeJson('plain/数据/questions.json', {questions: plainSample});
      writeJson('registry.json', {
        subjects: [
          {key: 'lab', name: '标签测试', dir: 'lab', order: 10, status: 'active'},
          {key: 'plain', name: '无标签科目', dir: 'plain', order: 20, status: 'active'},
        ],
      });
      const labelV1 = {
        version: 1, subjectKey: 'lab',
        chapters: [{key: 'c1', name: '第一章', order: 1}, {key: 'c2', name: '第二章', order: 2}],
        points: [
          {key: 'c1-a', name: '点A', chapter: 'c1'},
          {key: 'c2-a', name: '点B', chapter: 'c2'},
        ],
        questions: {
          [sampleIds[0]]: {chapter: 'c1', points: ['c1-a']},
          [sampleIds[1]]: {chapter: 'c1', points: ['c1-a']},
        },
      };
      writeJson('lab/数据/_考纲标签.json', labelV1);

      const tempRepo = createMemoryRepository();
      const tempOpts = {repository: tempRepo, registryPath: path.join(tmpRoot, 'registry.json'),
        questionsRoot: tmpRoot, now: () => clock};
      const first = await importBanks(tempOpts);
      const lab1 = first.summary.find(s => s.key === 'lab');
      const labSub1 = await tempRepo.getSubject('lab');
      ok(lab1 && lab1.inserted === 2 && lab1.version === 1 && lab1.tagChapters === 2 && lab1.tagPoints === 2
        && labSub1 && labSub1.tags && labSub1.tags.version === 1 && labSub1.tags.chapters.length === 2,
        'import reads label catalog and stores it on subject');
      const labMap = await tempRepo.listQuestionTagMap('lab');
      ok(labMap[sampleIds[0]].chapter === 'c1' && labMap[sampleIds[1]].points[0] === 'c1-a',
        'import applies per-question chapter and points labels');
      const tempService = createService({repository: tempRepo, config, now: () => clock});
      const labQuestions = await tempService.listQuestions('lab', {chapter: 'c1'});
      ok(labQuestions.items.length === 2 && labQuestions.items.every(q => q.chapter === 'c1'
        && q.points.includes('c1-a')), 'temp service filters imported questions by chapter/points');
      const plainTags = await tempService.getSubjectTags('plain');
      const plainQuestions = await tempService.listQuestions('plain', {});
      ok(plainTags.chapters.length === 0 && plainTags.points.length === 0
        && Object.keys(plainTags.questions).length === 0 && plainTags.tagsVersion === 0
        && plainQuestions.items.length === 1 && plainQuestions.items[0].chapter === ''
        && Array.isArray(plainQuestions.items[0].points) && plainQuestions.items[0].points.length === 0,
        'subject without label file stays compatible with empty tags');

      const againTmp = await importBanks(tempOpts);
      const labAgain = againTmp.summary.find(s => s.key === 'lab');
      ok(labAgain.skipped === 2 && labAgain.updated === 0 && labAgain.version === 1,
        're-import with unchanged labels skips and keeps version');

      const labelV2 = clone(labelV1);
      labelV2.version = 2;
      labelV2.questions[sampleIds[1]] = {chapter: 'c2', points: ['c2-a']};
      writeJson('lab/数据/_考纲标签.json', labelV2);
      const changed = await importBanks(tempOpts);
      const labChanged = changed.summary.find(s => s.key === 'lab');
      const labSub2 = await tempRepo.getSubject('lab');
      const labMap2 = await tempRepo.listQuestionTagMap('lab');
      ok(labChanged.updated === 1 && labChanged.skipped === 1 && labChanged.version === 2
        && labSub2.version === 2 && labSub2.tags.version === 2
        && labMap2[sampleIds[1]].chapter === 'c2' && labMap2[sampleIds[1]].points[0] === 'c2-a',
        'label change updates question hash/tags and increments subject version');

      // 考纲内标签保护：直接插入未打标/目录外/空知识点/目录外知识点题目，列表/模考/tags 映射都不应返回。
      const badBase = {
        subjectKey: 'lab', type: 'single', typeGroup: 'single', optionsJson: '[]',
        answerLetters: 'A', answer: 'A', answerSource: '正确答案', hotCount: 1, sourcesJson: '[]',
        explainText: '', explainSource: '', status: 'active', updatedAtMs: clock,
      };
      const addBadQuestion = (id, chapter, points) => tempRepo.upsertQuestion(Object.assign({}, badBase, {
        questionId: id, uid: 'lab:' + id, seq: 100 + id, stem: '无效标签题' + id,
        contentHash: 'bad-' + id, chapter, pointsJson: points === null ? null : JSON.stringify(points),
      }));
      await addBadQuestion(9001, '', null);
      await addBadQuestion(9002, 'c9', ['c9-a']);
      await addBadQuestion(9003, 'c1', []);
      await addBadQuestion(9004, 'c1', ['c9-a']);
      const validIds = sampleIds.slice().sort();
      const scopedList = await tempService.listQuestions('lab', {limit: 200});
      ok(scopedList.total === 2 && scopedList.items.map(q => String(q.id)).sort().join(',') === validIds.join(',')
        && scopedList.items.every(q => q.chapter && Array.isArray(q.points) && q.points.length > 0),
        'listQuestions hides untagged, out-of-catalog, empty-point and unknown-point questions');
      const scopedChapter = await tempService.listQuestions('lab', {chapter: 'c1', limit: 200});
      ok(scopedChapter.total === 1 && String(scopedChapter.items[0].id) === sampleIds[0],
        'chapter filter still excludes invalid-tag questions inside catalog chapter');
      const scopedTags = await tempService.getSubjectTags('lab');
      ok(Object.keys(scopedTags.questions).sort().join(',') === validIds.join(','),
        'getSubjectTags questions map only exposes valid in-catalog questions');
      // 模考池只抽 single/multi/judge：临时 lab 样本前两题是填空题，额外插入两道合法客观题再验证组卷范围。
      await tempRepo.upsertQuestion(Object.assign({}, badBase, {
        questionId: 9101, uid: 'lab:9101', seq: 201, stem: '合法客观题9101',
        contentHash: 'good-9101', chapter: 'c1', pointsJson: JSON.stringify(['c1-a']),
      }));
      await tempRepo.upsertQuestion(Object.assign({}, badBase, {
        questionId: 9102, uid: 'lab:9102', seq: 202, stem: '合法客观题9102',
        contentHash: 'good-9102', chapter: 'c2', pointsJson: JSON.stringify(['c2-a']),
      }));
      const examValidIds = ['9101', '9102'];
      const scopedExam = await tempService.createExam('lab', {seed: 'scope-check'});
      const scopedExamIds = scopedExam.items.map(q => String(q.id));
      ok(scopedExamIds.length === 2 && scopedExamIds.slice().sort().join(',') === examValidIds.join(',')
        && scopedExam.items.every(q => q.chapter && Array.isArray(q.points) && q.points.length > 0),
        'createExam pool excludes invalid-tag questions');

      const badCross = clone(labelV2);
      badCross.questions[sampleIds[1]] = {chapter: 'c1', points: ['c2-a']};
      writeJson('lab/数据/_考纲标签.json', badCross);
      let crossErr = null;
      try { await importBanks(tempOpts); } catch (e) { crossErr = e; }
      ok(crossErr && /不属于章节/.test(crossErr.message)
        && (await tempRepo.getSubject('lab')).version === 2,
        'import rejects point not belonging to declared chapter and rolls back');

      const badMissing = clone(labelV2);
      delete badMissing.questions[sampleIds[0]];
      writeJson('lab/数据/_考纲标签.json', badMissing);
      let missingErr = null;
      try { await importBanks(tempOpts); } catch (e) { missingErr = e; }
      ok(missingErr && /缺少题目映射/.test(missingErr.message), 'import rejects label missing question mapping');

      const badSubject = clone(labelV2);
      badSubject.subjectKey = 'other';
      writeJson('lab/数据/_考纲标签.json', badSubject);
      let subjectErr = null;
      try { await importBanks(tempOpts); } catch (e) { subjectErr = e; }
      ok(subjectErr && /subjectKey 不一致/.test(subjectErr.message), 'import rejects mismatched label subjectKey');

      const badPoints = clone(labelV2);
      badPoints.questions[sampleIds[0]] = {chapter: 'c1', points: []};
      writeJson('lab/数据/_考纲标签.json', badPoints);
      let emptyPointsErr = null;
      try { await importBanks(tempOpts); } catch (e) { emptyPointsErr = e; }
      ok(emptyPointsErr && /缺少知识点/.test(emptyPointsErr.message), 'import rejects empty question points');
    } finally {
      fs.rmSync(tmpRoot, {recursive: true, force: true});
    }
  }

  section('14. question index endpoint (GET /subjects/:key/question-index)');
  {
    const idxAll = await rawHttp('GET', '/subjects/bigdata/question-index', {});
    const topKeys = Object.keys(idxAll.json || {}).sort().join(',');
    const itemKeys = idxAll.json && idxAll.json.items.length
      ? Object.keys(idxAll.json.items[0]).sort().join(',') : '';
    ok(idxAll.status === 200 && idxAll.json.subjectKey === 'bigdata' && idxAll.json.subjectName === '大数据分析'
      && idxAll.json.version === 1 && idxAll.json.total === 337 && idxAll.json.offset === 0
      && idxAll.json.limit === 1000 && idxAll.json.hasMore === false && idxAll.json.items.length === 337,
      'index endpoint returns all 337 questions with default limit 1000');
    ok(topKeys === 'hasMore,items,limit,offset,subjectKey,subjectName,total,version',
      'index response top-level fields are exactly {subjectKey,subjectName,version,total,offset,limit,hasMore,items}');
    ok(itemKeys === 'chapter,count,id,points,type', 'index items carry exactly {id,type,chapter,points,count}');
    ok(!idxAll.json.items.some(q => 'stem' in q || 'options' in q || 'answer' in q
      || 'answerLetters' in q || 'explain' in q || 'uid' in q || 'sources' in q),
      'index items never expose stem/options/answer/explain/uid/sources');
    ok(idxAll.json.items.every(q => ['single', 'multi', 'judge', 'short'].includes(q.type)
      && Number.isInteger(q.id) && typeof q.chapter === 'string'
      && Array.isArray(q.points) && Number.isInteger(q.count)),
      'index item fields use grouped type plus id/chapter/points/count types');

    const walkA = await rawHttp('GET', '/subjects/bigdata/questions?limit=200', {});
    const walkB = await rawHttp('GET', '/subjects/bigdata/questions?limit=200&offset=200', {});
    const walkIds = walkA.json.items.map(q => q.id).concat(walkB.json.items.map(q => q.id));
    ok(walkA.status === 200 && walkB.status === 200
      && walkIds.join(',') === idxAll.json.items.map(q => q.id).join(','),
      'index id sequence equals the full /questions seq walk (index maps to page offsets)');

    const b1 = await rawHttp('GET', '/subjects/bigdata/question-index?limit=100', {});
    const b2 = await rawHttp('GET', '/subjects/bigdata/question-index?limit=100&offset=100', {});
    const b3 = await rawHttp('GET', '/subjects/bigdata/question-index?limit=100&offset=200', {});
    const b4 = await rawHttp('GET', '/subjects/bigdata/question-index?limit=100&offset=300', {});
    const stitched = []
      .concat(b1.json.items.map(q => q.id), b2.json.items.map(q => q.id),
        b3.json.items.map(q => q.id), b4.json.items.map(q => q.id));
    ok(b1.json.offset === 0 && b1.json.items.length === 100 && b1.json.hasMore === true
      && b4.json.offset === 300 && b4.json.items.length === 37 && b4.json.hasMore === false
      && stitched.join(',') === idxAll.json.items.map(q => q.id).join(','),
      'offset+limit batches stitch back into the single-fetch id sequence with correct hasMore');
    const overLimit = await rawHttp('GET', '/subjects/bigdata/question-index?limit=1001', {});
    const zeroLimit = await rawHttp('GET', '/subjects/bigdata/question-index?limit=0', {});
    ok(overLimit.status === 400 && overLimit.json.error === 'invalid_limit'
      && /1–1000/.test(overLimit.json.message || '')
      && zeroLimit.status === 400 && zeroLimit.json.error === 'invalid_limit',
      'index limit range 1-1000 enforced with invalid_limit');

    const baseIds = walkA.json.items.slice(0, 10).map(q => q.id);
    const filterCases = [
      'types=single', 'types=judge,multi', 'hot=1',
      'kw=' + encodeURIComponent('Python'), 'chapter=p9&types=single', 'points=p1-op',
      'exclude=' + baseIds.join(','),
      'ids=' + encodeURIComponent(baseIds.slice(0, 5).map(id => 'bigdata:' + id).join(',')),
    ];
    for (const f of filterCases) {
      const q = await rawHttp('GET', '/subjects/bigdata/questions?' + f + '&limit=200', {});
      const x = await rawHttp('GET', '/subjects/bigdata/question-index?' + f, {});
      const qIds = q.json.items.map(i => i.id);
      // hot=1 在当前题库命中 0 题，只校验两端口 total 一致；其余用例要求非空避免空对空假通过。
      const nonEmptyOk = f.startsWith('hot=') || q.json.total > 0;
      ok(q.status === 200 && x.status === 200 && q.json.total === x.json.total && nonEmptyOk
        && qIds.join(',') === x.json.items.map(i => i.id).slice(0, qIds.length).join(','),
        'index matches /questions total and order for filter ' + f);
    }

    const ri1 = await rawHttp('GET', '/subjects/bigdata/question-index?order=rand&seed=idx-a', {});
    const ri1b = await rawHttp('GET', '/subjects/bigdata/question-index?order=rand&seed=idx-a', {});
    const ri2 = await rawHttp('GET', '/subjects/bigdata/question-index?order=rand&seed=idx-b', {});
    const rq1 = await rawHttp('GET', '/subjects/bigdata/questions?order=rand&seed=idx-a&limit=200', {});
    ok(ri1.status === 200 && ri1.json.items.length === 337 && ri1.json.total === 337,
      'rand index returns the whole filtered pool in one batch');
    ok(JSON.stringify(ri1.json.items.map(q => q.id)) === JSON.stringify(ri1b.json.items.map(q => q.id)),
      'rand index is stable for the same seed');
    ok(JSON.stringify(ri1.json.items.map(q => q.id)) !== JSON.stringify(ri2.json.items.map(q => q.id)),
      'rand index changes with another seed');
    ok(rq1.json.items.map(q => q.id).join(',') === ri1.json.items.map(q => q.id).slice(0, 200).join(','),
      'rand index order matches /questions rand order for the same seed');
    const idxIdsOrder = await rawHttp('GET', '/subjects/bigdata/question-index?order=ids&ids='
      + encodeURIComponent([baseIds[3], baseIds[0], baseIds[2]].map(id => 'bigdata:' + id).join(',')), {});
    ok(idxIdsOrder.status === 200 && idxIdsOrder.json.total === 3
      && idxIdsOrder.json.items.map(q => q.id).join(',') === [baseIds[3], baseIds[0], baseIds[2]].join(','),
      'index honours order=ids in the requested sequence');

    const badOrder = await rawHttp('GET', '/subjects/bigdata/question-index?order=ids', {});
    const badChapter = await rawHttp('GET', '/subjects/bigdata/question-index?chapter=p99', {});
    const badTypes = await rawHttp('GET', '/subjects/bigdata/question-index?types=bad', {});
    const badOffset = await rawHttp('GET', '/subjects/bigdata/question-index?offset=-1', {});
    ok(badOrder.status === 400 && badOrder.json.error === 'invalid_order'
      && badChapter.status === 400 && badChapter.json.error === 'invalid_chapter'
      && badTypes.status === 400 && badTypes.json.error === 'invalid_types'
      && badOffset.status === 400 && badOffset.json.error === 'invalid_offset',
      'index rejects the same invalid params as /questions');

    // tagScope 保护口径：手工建带标签科目并插入未打标/目录外知识点的脏题，索引与列表都应隐藏。
    const idxBase = {type: 'single', typeGroup: 'single', optionsJson: '[]', answerLetters: 'A',
      answer: 'A', answerSource: '正确答案', hotCount: 1, sourcesJson: '[]',
      explainText: '解析', explainSource: '原页解析', status: 'active', updatedAtMs: clock};
    await repository.upsertSubject({
      subjectKey: 'idx-tag', name: '索引标签科目', dirName: '索引标签', sortOrder: 90, status: 'active',
      questionCount: 4, singleCount: 4, multiCount: 0, judgeCount: 0, shortCount: 0, hotCount: 0,
      version: 1, updatedAtMs: clock,
      tags: {version: 1, chapters: [{key: 'c1', name: '章一'}, {key: 'c2', name: '章二'}],
        points: [{key: 'c1-a', name: '点A', chapter: 'c1'}, {key: 'c2-a', name: '点B', chapter: 'c2'}]},
    });
    await repository.upsertQuestion(Object.assign({}, idxBase, {subjectKey: 'idx-tag', questionId: 1,
      uid: 'idx-tag:1', seq: 1, stem: '有效一', contentHash: 'idx-h1', chapter: 'c1', pointsJson: JSON.stringify(['c1-a'])}));
    await repository.upsertQuestion(Object.assign({}, idxBase, {subjectKey: 'idx-tag', questionId: 2,
      uid: 'idx-tag:2', seq: 2, stem: '有效二', contentHash: 'idx-h2', chapter: 'c2', pointsJson: JSON.stringify(['c2-a'])}));
    await repository.upsertQuestion(Object.assign({}, idxBase, {subjectKey: 'idx-tag', questionId: 3,
      uid: 'idx-tag:3', seq: 3, stem: '未打标', contentHash: 'idx-h3', chapter: '', pointsJson: null}));
    await repository.upsertQuestion(Object.assign({}, idxBase, {subjectKey: 'idx-tag', questionId: 4,
      uid: 'idx-tag:4', seq: 4, stem: '目录外知识点', contentHash: 'idx-h4', chapter: 'c1', pointsJson: JSON.stringify(['c9-x'])}));
    const tagIdx = await rawHttp('GET', '/subjects/idx-tag/question-index', {});
    const tagQs = await rawHttp('GET', '/subjects/idx-tag/questions', {});
    ok(tagIdx.status === 200 && tagIdx.json.total === 2 && tagQs.json.total === 2
      && tagIdx.json.items.map(q => q.id).join(',') === '1,2'
      && tagIdx.json.items.every(q => q.chapter && q.points.length > 0),
      'tagged subject index applies the same tagScope protection as /questions');

    // 无标签科目：不设 tagScope，全部 active 题可见，缺省 chapter=""、points=[]，且隐藏 archived。
    await repository.upsertSubject({
      subjectKey: 'idx-plain', name: '索引无标签科目', dirName: '索引无标签', sortOrder: 91, status: 'active',
      questionCount: 2, singleCount: 2, multiCount: 0, judgeCount: 0, shortCount: 0, hotCount: 3,
      version: 1, tags: null, updatedAtMs: clock,
    });
    await repository.upsertQuestion(Object.assign({}, idxBase, {subjectKey: 'idx-plain', questionId: 1,
      uid: 'idx-plain:1', seq: 1, stem: '无标签题', contentHash: 'pl-h1', chapter: '', pointsJson: null, hotCount: 3}));
    await repository.upsertQuestion(Object.assign({}, idxBase, {subjectKey: 'idx-plain', questionId: 2,
      uid: 'idx-plain:2', seq: 2, stem: '自定义章节题', contentHash: 'pl-h2', chapter: 'zz', pointsJson: JSON.stringify(['anything'])}));
    await repository.upsertQuestion(Object.assign({}, idxBase, {subjectKey: 'idx-plain', questionId: 3,
      uid: 'idx-plain:3', seq: 3, stem: '归档题', contentHash: 'pl-h3', chapter: '', pointsJson: null, status: 'archived'}));
    const plainIdx = await rawHttp('GET', '/subjects/idx-plain/question-index', {});
    const plainQs = await rawHttp('GET', '/subjects/idx-plain/questions', {});
    ok(plainIdx.status === 200 && plainIdx.json.total === 2 && plainQs.json.total === 2
      && plainIdx.json.items.map(q => q.id).join(',') === '1,2'
      && !plainIdx.json.items.some(q => q.id === 3),
      'untagged subject index shows every active question and hides archived ones');
    ok(plainIdx.json.items[0].chapter === '' && plainIdx.json.items[0].points.length === 0
      && plainIdx.json.items[0].count === 3 && plainIdx.json.items[0].type === 'single',
      'index defaults chapter to empty string, points to [] and count from hot_count');

    const missingIdx = await rawHttp('GET', '/subjects/nope/question-index', {});
    // mysql 已转为 active，改用仍在 planned 的科目（ai）验证「planned 不对外开放」这条口径。
    const plannedIdx = await rawHttp('GET', '/subjects/ai/question-index', {});
    const englishIdx = await rawHttp('GET', '/subjects/english/question-index', {});
    const badKeyIdx = await rawHttp('GET', '/subjects/BIGDATA/question-index', {});
    ok(missingIdx.status === 404 && missingIdx.json.error === 'subject_not_found'
      && plannedIdx.status === 404 && plannedIdx.json.error === 'subject_not_found'
      && englishIdx.status === 200 && englishIdx.json.total > 0
      && badKeyIdx.status === 400 && badKeyIdx.json.error === 'invalid_subject_key',
      'index returns the same subject errors as existing endpoints and serves active english');
  }

  section('AI CORS proxy (zero-log allowlist)');
  {
    const SECRET_KEY = 'sk-AI-PROXY-SUPER-SECRET-999999';
    const SECRET_PROMPT = '绝密提问内容_DO_NOT_LOG';
    const seenUpstream = [];
    const logged = [];
    const origLog = console.log;
    const origErr = console.error;
    const origWarn = console.warn;
    let proxyMode = 'sse';

    const mockFetch = async (url, init = {}) => {
      seenUpstream.push({
        url,
        method: init.method,
        headers: init.headers,
        redirect: init.redirect,
        body: init.body ? init.body.toString('utf8') : '',
      });
      if (proxyMode === 'redirect') {
        return new Response('', {
          status: 302,
          headers: {location: 'https://internal.example/secret-target', 'set-cookie': 'leak=1'},
        });
      }
      if (proxyMode === 'throw') throw new Error('boom with ' + SECRET_KEY + ' and ' + SECRET_PROMPT);
      if (proxyMode === 'hang') {
        return new Promise((resolve, reject) => {
          if (init.signal) init.signal.addEventListener('abort', () => {
            const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
          });
        });
      }
      if (proxyMode === 'models') {
        return new Response(JSON.stringify({data: [{id: 'glm-4.7-flash'}]}), {
          status: 200,
          headers: {'content-type': 'application/json'},
        });
      }
      const enc = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n'));
          setTimeout(() => {
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          }, 10);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {'content-type': 'text/event-stream; charset=utf-8'},
      });
    };

    const proxyApp = createApp({
      service,
      config,
      aiProxy: {fetchImpl: mockFetch, maxBodyBytes: 256, timeoutMs: 120},
    });
    const proxyServer = http.createServer((req, res) => { proxyApp(req, res).catch(() => {}); });
    await new Promise(resolve => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyPort = proxyServer.address().port;
    const proxyBase = `http://127.0.0.1:${proxyPort}`;

    const capture = (...args) => { logged.push(args.map(String).join(' ')); };
    const quiet = async (fn) => {
      console.log = capture;
      console.error = capture;
      console.warn = capture;
      try { return await fn(); } finally {
        console.log = origLog;
        console.error = origErr;
        console.warn = origWarn;
      }
    };
    try {
      // OPTIONS 预检放行与 Origin 拒绝
      const optOk = await quiet(() => fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://allowed.example',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'authorization,content-type',
        },
      }));
      ok(optOk.status === 204
        && optOk.headers.get('access-control-allow-origin') === 'https://allowed.example'
        && /authorization/i.test(optOk.headers.get('access-control-allow-headers') || '')
        && /content-type/i.test(optOk.headers.get('access-control-allow-headers') || ''),
        'ai-proxy OPTIONS preflight allows whitelisted Origin and auth/content-type headers');

      const optBadOrigin = await quiet(() => fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
        method: 'OPTIONS',
        headers: {Origin: 'https://evil.example'},
      }));
      ok(optBadOrigin.status === 403, 'ai-proxy OPTIONS rejects unlisted Origin with 403');

      // 白名单拦截：未纳入反代的平台返回 403
      const blockedProvider = await quiet(() => fetch(proxyBase + '/api/ai-proxy/deepseek/chat/completions', {
        method: 'POST',
        headers: {Origin: 'https://allowed.example', Authorization: 'Bearer ' + SECRET_KEY, 'Content-Type': 'application/json'},
        body: '{}',
      }));
      ok(blockedProvider.status === 403, 'ai-proxy blocks non-allowlisted provider (deepseek) with 403');

      // 非法子路径 / 目录穿越 / 编码绕过
      const badSub = await quiet(() => fetch(proxyBase + '/api/ai-proxy/zhipu/embeddings', {
        method: 'POST', headers: {Origin: 'https://allowed.example'}, body: '{}',
      }));
      const traversal = await quiet(() => new Promise((resolve, reject) => {
        const rq = http.request({
          host: '127.0.0.1', port: proxyPort, path: '/api/ai-proxy/zhipu/%2e%2e/secret', method: 'GET',
          headers: {Origin: 'https://allowed.example'},
        }, rs => { rs.resume(); rs.on('end', () => resolve({status: rs.statusCode})); });
        rq.on('error', reject); rq.end();
      }));
      ok(badSub.status === 404 && traversal.status === 403,
        'ai-proxy rejects disallowed subpath (404) and encoded traversal (403)');

      // 非法方法
      const badMethod = await quiet(() => fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
        method: 'DELETE', headers: {Origin: 'https://allowed.example'},
      }));
      const wrongMethod = await quiet(() => fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
        method: 'GET', headers: {Origin: 'https://allowed.example'},
      }));
      ok(badMethod.status === 405 && wrongMethod.status === 405,
        'ai-proxy rejects disallowed methods with 405');

      // SSE 流式透传与严格请求头白名单（绝不透传 Cookie / qsession / Origin / Referer），且禁用重定向跟随
      proxyMode = 'sse';
      const {sseRes, sseText} = await quiet(async () => {
        const r = await fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
          method: 'POST',
          headers: {
            Origin: 'https://allowed.example',
            Authorization: 'Bearer ' + SECRET_KEY,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            Cookie: 'qsession=super-secret-session-cookie',
            Referer: 'https://allowed.example/quiz/',
          },
          body: JSON.stringify({model: 'glm-4.7-flash', stream: true, messages: [{role: 'user', content: SECRET_PROMPT}]}),
        });
        return {sseRes: r, sseText: await r.text()};
      });
      const lastUp = seenUpstream[seenUpstream.length - 1];
      const upHeaderKeys = Object.keys((lastUp && lastUp.headers) || {}).map(k => k.toLowerCase());
      ok(sseRes.status === 200
        && sseRes.headers.get('x-accel-buffering') === 'no'
        && sseRes.headers.get('cache-control') === 'no-store'
        && sseRes.headers.get('access-control-allow-origin') === 'https://allowed.example'
        && sseText.includes('你好') && sseText.includes('[DONE]')
        && lastUp && lastUp.url === 'https://open.bigmodel.cn/api/paas/v4/chat/completions'
        && lastUp.redirect === 'manual'
        && lastUp.headers.Authorization === 'Bearer ' + SECRET_KEY
        && lastUp.headers.Accept === 'text/event-stream'
        && !upHeaderKeys.includes('cookie')
        && !upHeaderKeys.includes('origin')
        && !upHeaderKeys.includes('referer'),
        'ai-proxy streams SSE, enforces redirect:manual, and forwards only whitelisted headers (no Cookie/Origin/Referer)');

      // 上游 3xx 重定向：拒绝自动跟随并返回脱敏 502（不泄露 Location / Set-Cookie）
      proxyMode = 'redirect';
      const {redirRes, redirText} = await quiet(async () => {
        const r = await fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
          method: 'POST',
          headers: {Origin: 'https://allowed.example', Authorization: 'Bearer ' + SECRET_KEY, 'Content-Type': 'application/json'},
          body: '{}',
        });
        return {redirRes: r, redirText: await r.text()};
      });
      ok(redirRes.status === 502
        && !redirRes.headers.get('location')
        && !redirRes.headers.get('set-cookie')
        && !redirText.includes('internal.example'),
        'ai-proxy rejects upstream 3xx redirect with sanitized 502 without leaking Location');

      // 路径绕过补充：双斜杠与二次编码
      const dblSlash = await quiet(() => new Promise((resolve, reject) => {
        const rq = http.request({
          host: '127.0.0.1', port: proxyPort, path: '/api/ai-proxy/zhipu//chat/completions', method: 'POST',
          headers: {Origin: 'https://allowed.example'},
        }, rs => { rs.resume(); rs.on('end', () => resolve({status: rs.statusCode})); });
        rq.on('error', reject); rq.end('{}');
      }));
      const dblEnc = await quiet(() => new Promise((resolve, reject) => {
        const rq = http.request({
          host: '127.0.0.1', port: proxyPort, path: '/api/ai-proxy/zhipu/%252e%252e/secret', method: 'GET',
          headers: {Origin: 'https://allowed.example'},
        }, rs => { rs.resume(); rs.on('end', () => resolve({status: rs.statusCode})); });
        rq.on('error', reject); rq.end();
      }));
      ok(dblSlash.status === 403 && dblEnc.status === 403,
        'ai-proxy blocks double-slash and double-encoded paths with 403');

      // 单 IP 限流防滥用（超限返回 429 与 Retry-After）
      const rlApp = createApp({
        service,
        config,
        aiProxy: {
          rateLimitMax: 2,
          rateLimitWindowMs: 60000,
          fetchImpl: async () => new Response(JSON.stringify({data: []}), {
            status: 200,
            headers: {'content-type': 'application/json'},
          }),
        },
      });
      const rlServer = http.createServer((req, res) => { rlApp(req, res).catch(() => {}); });
      await new Promise(resolve => rlServer.listen(0, '127.0.0.1', resolve));
      const rlPort = rlServer.address().port;
      try {
        const r1 = await quiet(() => fetch(`http://127.0.0.1:${rlPort}/api/ai-proxy/zhipu/models`, {headers: {Origin: 'https://allowed.example'}}));
        const r2 = await quiet(() => fetch(`http://127.0.0.1:${rlPort}/api/ai-proxy/zhipu/models`, {headers: {Origin: 'https://allowed.example'}}));
        const r3 = await quiet(() => fetch(`http://127.0.0.1:${rlPort}/api/ai-proxy/zhipu/models`, {headers: {Origin: 'https://allowed.example'}}));
        ok(r1.status === 200 && r2.status === 200 && r3.status === 429 && Number(r3.headers.get('retry-after')) >= 1,
          'ai-proxy enforces per-IP rate limiting with 429 and Retry-After');
      } finally {
        await new Promise(resolve => rlServer.close(resolve));
      }

      // GET /models 透传
      proxyMode = 'models';
      const {modelsRes, modelsJson} = await quiet(async () => {
        const r = await fetch(proxyBase + '/api/ai-proxy/zhipu/models', {
          method: 'GET',
          headers: {Origin: 'https://allowed.example', Authorization: 'Bearer ' + SECRET_KEY},
        });
        return {modelsRes: r, modelsJson: await r.json()};
      });
      ok(modelsRes.status === 200 && modelsJson.data && modelsJson.data[0].id === 'glm-4.7-flash'
        && seenUpstream[seenUpstream.length - 1].url === 'https://open.bigmodel.cn/api/paas/v4/models',
        'ai-proxy forwards GET /models to allowlisted upstream');

      // 超大请求体返回 413
      const bigRes = await quiet(() => fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
        method: 'POST',
        headers: {Origin: 'https://allowed.example', 'Content-Type': 'application/json'},
        body: JSON.stringify({pad: 'x'.repeat(400)}),
      }));
      ok(bigRes.status === 413, 'ai-proxy rejects oversized body with 413');

      // 上游异常分支：返回脱敏 502 且绝不打印/回传 Authorization 或提问内容
      proxyMode = 'throw';
      const {errRes, errText} = await quiet(async () => {
        const r = await fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
          method: 'POST',
          headers: {Origin: 'https://allowed.example', Authorization: 'Bearer ' + SECRET_KEY, 'Content-Type': 'application/json'},
          body: JSON.stringify({prompt: SECRET_PROMPT}),
        });
        return {errRes: r, errText: await r.text()};
      });
      ok(errRes.status === 502 && !errText.includes(SECRET_KEY) && !errText.includes(SECRET_PROMPT),
        'ai-proxy returns sanitized 502 without leaking Authorization or prompt');

      // 客户端中途断开（模拟前端「测试连接」收到首包立即 abort）：不得触发 unhandledRejection 或拖垮进程
      proxyMode = 'slow-sse';
      let unhandledCount = 0;
      const onUnhandled = () => { unhandledCount++; };
      process.on('unhandledRejection', onUnhandled);
      let abortedAfterFirstChunk = false;
      try {
        const abortProxyApp = createApp({
          service,
          config,
          aiProxy: {
            maxBodyBytes: 256,
            timeoutMs: 5000,
            fetchImpl: async (url, init = {}) => {
              const enc = new TextEncoder();
              const stream = new ReadableStream({
                start(controller) {
                  controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"首包"}}]}\n\n'));
                  const t = setInterval(() => {
                    try { controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"续包"}}]}\n\n')); } catch (e) { clearInterval(t); }
                  }, 30);
                  if (init.signal) {
                    init.signal.addEventListener('abort', () => {
                      clearInterval(t);
                      try { controller.error(init.signal.reason || new Error('aborted')); } catch (e) {}
                    }, {once: true});
                  }
                },
              });
              return new Response(stream, {status: 200, headers: {'content-type': 'text/event-stream'}});
            },
          },
        });
        const abortServer = http.createServer((req, res) => { abortProxyApp(req, res).catch(() => {}); });
        await new Promise(resolve => abortServer.listen(0, '127.0.0.1', resolve));
        const abortPort = abortServer.address().port;
        try {
          await quiet(() => new Promise((resolve) => {
            const rq = http.request({
              host: '127.0.0.1', port: abortPort, path: '/api/ai-proxy/zhipu/chat/completions', method: 'POST',
              headers: {Origin: 'https://allowed.example', Authorization: 'Bearer ' + SECRET_KEY, 'Content-Type': 'application/json'},
            }, rs => {
              rs.once('data', () => {
                abortedAfterFirstChunk = true;
                rq.destroy();
                setTimeout(resolve, 120);
              });
            });
            rq.on('error', () => {});
            rq.end('{}');
          }));
          const afterCheck = await quiet(() => fetch(`http://127.0.0.1:${abortPort}/api/cloud/health`));
          ok(abortedAfterFirstChunk && unhandledCount === 0 && afterCheck.status === 200,
            'ai-proxy handles mid-stream client disconnect cleanly without unhandledRejection');
        } finally {
          await new Promise(resolve => abortServer.close(resolve));
        }
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      // 上游超时分支：返回 504 且不泄露密钥
      proxyMode = 'hang';
      const {timeoutRes, timeoutText} = await quiet(async () => {
        const r = await fetch(proxyBase + '/api/ai-proxy/zhipu/chat/completions', {
          method: 'POST',
          headers: {Origin: 'https://allowed.example', Authorization: 'Bearer ' + SECRET_KEY, 'Content-Type': 'application/json'},
          body: '{}',
        });
        return {timeoutRes: r, timeoutText: await r.text()};
      });
      ok(timeoutRes.status === 504 && !timeoutText.includes(SECRET_KEY),
        'ai-proxy aborts timed-out upstream and returns 504');
    } finally {
      console.log = origLog;
      console.error = origErr;
      console.warn = origWarn;
      await new Promise(resolve => proxyServer.close(resolve));
    }

    const combinedLogs = logged.join('\n');
    ok(logged.length === 0 && !combinedLogs.includes(SECRET_KEY) && !combinedLogs.includes(SECRET_PROMPT),
      'ai-proxy produces zero console logs and never leaks secrets or prompts');
  }

  section('15. secret vault (zero-knowledge encrypted API key backup)');
  {
    const vaultOrigin = 'https://allowed.example';
    const vaultApp = createApp({service, config: Object.assign({}, config, {allowedOrigins: [vaultOrigin]})});
    const vaultServer = http.createServer((req, res) => { vaultApp(req, res).catch(() => {}); });
    await new Promise(resolve => vaultServer.listen(0, '127.0.0.1', resolve));
    const vaultPort = vaultServer.address().port;
    const vaultUrl = `http://127.0.0.1:${vaultPort}/api/ai-secrets-vault`;
    const sampleSalt = Buffer.from('0123456789abcdef').toString('base64');
    const sampleIv = Buffer.from('0123456789ab').toString('base64');
    const sampleCipher = Buffer.from('opaque-ciphertext-secret-marker-xyz').toString('base64');
    const validVault = {
      v: 1,
      alg: 'AES-256-GCM',
      kdf: 'PBKDF2-SHA256',
      iterations: 300000,
      salt: sampleSalt,
      iv: sampleIv,
      ciphertext: sampleCipher,
    };

    const logged = [];
    const origLog = console.log;
    const origErr = console.error;
    const origWarn = console.warn;
    console.log = (...args) => logged.push(args.join(' '));
    console.error = (...args) => logged.push(args.join(' '));
    console.warn = (...args) => logged.push(args.join(' '));

    async function vaultReq(method, {cookie = '', body = undefined, origin = vaultOrigin} = {}) {
      const headers = {Accept: 'application/json'};
      if (origin) headers.Origin = origin;
      if (cookie) headers.Cookie = cookie;
      const init = {method, headers};
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
      }
      const r = await fetch(vaultUrl, init);
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) {}
      return {status: r.status, headers: r.headers, text, json};
    }

    async function loginCookie(username, password) {
      const r = await fetch(`http://127.0.0.1:${vaultPort}/api/cloud/login`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Origin: vaultOrigin},
        body: JSON.stringify({username, password}),
      });
      const sc = r.headers.get('set-cookie') || '';
      return sc.split(';')[0];
    }

    try {
      // OPTIONS 预检
      const optOk = await vaultReq('OPTIONS');
      ok(optOk.status === 204
        && optOk.headers.get('access-control-allow-origin') === vaultOrigin
        && optOk.headers.get('access-control-allow-credentials') === 'true'
        && (optOk.headers.get('access-control-allow-methods') || '').includes('PUT')
        && (optOk.headers.get('access-control-allow-methods') || '').includes('DELETE'),
      'secret vault OPTIONS preflight allows whitelisted origin with credentials and GET/PUT/DELETE');

      const optBad = await vaultReq('OPTIONS', {origin: 'https://evil.example'});
      ok(optBad.status === 403, 'secret vault OPTIONS rejects unlisted origin with 403');

      // 未登录访问全部返回 401
      const unauthGet = await vaultReq('GET');
      const unauthPut = await vaultReq('PUT', {body: {vault: validVault}});
      const unauthDel = await vaultReq('DELETE');
      ok(unauthGet.status === 401 && unauthPut.status === 401 && unauthDel.status === 401,
        'secret vault GET/PUT/DELETE require login (401)');

      const adminActor = await repository.findUserById(adminId);
      const vaultAlice = (await service.adminCreateUser(adminActor, {username: 'vault_alice', password: 'vault-alice-pass'})).user;
      await service.adminCreateUser(adminActor, {username: 'vault_bob', password: 'vault-bob-pass'});
      const aliceCookie = await loginCookie('vault_alice', 'vault-alice-pass');
      const bobCookie = await loginCookie('vault_bob', 'vault-bob-pass');
      const usedBefore = await repository.getUsedBytes(vaultAlice.id);

      // Cookie 鉴权写请求（PUT/DELETE）缺失 Origin 时强制拒绝防 CSRF
      const noOriginPut = await vaultReq('PUT', {cookie: aliceCookie, origin: '', body: {vault: validVault}});
      const noOriginDel = await vaultReq('DELETE', {cookie: aliceCookie, origin: ''});
      ok(noOriginPut.status === 403 && noOriginPut.json && noOriginPut.json.error === 'bad_origin'
        && noOriginDel.status === 403 && noOriginDel.json && noOriginDel.json.error === 'bad_origin',
      'secret vault PUT/DELETE with cookie require Origin header (403 bad_origin)');

      // 不允许的方法返回 405
      const badMethod = await vaultReq('POST', {cookie: aliceCookie, body: {}});
      ok(badMethod.status === 405, 'secret vault rejects POST with 405');

      // 初始状态不存在
      const initGet = await vaultReq('GET', {cookie: aliceCookie});
      ok(initGet.status === 200 && initGet.json.exists === false && initGet.json.vault === null && initGet.json.updatedAt === null,
        'secret vault initially reports exists=false');

      // 非法信封格式拦截（400）
      const badMissing = await vaultReq('PUT', {cookie: aliceCookie, body: {vault: {v: 1, salt: sampleSalt}}});
      const badVersion = await vaultReq('PUT', {cookie: aliceCookie, body: {vault: Object.assign({}, validVault, {v: 2})}});
      const badB64 = await vaultReq('PUT', {cookie: aliceCookie, body: {vault: Object.assign({}, validVault, {ciphertext: 'not-base64!!!'})}});
      const badAlg = await vaultReq('PUT', {cookie: aliceCookie, body: {vault: Object.assign({}, validVault, {alg: 'NONE'})}});
      const badIter = await vaultReq('PUT', {cookie: aliceCookie, body: {vault: Object.assign({}, validVault, {iterations: 1000})}});
      const badArr = await vaultReq('PUT', {cookie: aliceCookie, body: {vault: []}});
      ok([badMissing, badVersion, badB64, badAlg, badIter, badArr].every(r => r.status === 400 && r.json && r.json.error === 'invalid_vault'),
        'secret vault rejects invalid envelopes with 400 invalid_vault');

      // 超体积拦截（>32KB 返回 413）
      const hugeCipher = Buffer.alloc(34 * 1024, 65).toString('base64');
      const tooBig = await vaultReq('PUT', {cookie: aliceCookie, body: {vault: Object.assign({}, validVault, {ciphertext: hugeCipher})}});
      ok(tooBig.status === 413 && tooBig.json && tooBig.json.error === 'payload_too_large',
        'secret vault rejects envelopes larger than 32KB with 413');

      // 正常 PUT / GET 往返
      const putRes = await vaultReq('PUT', {cookie: aliceCookie, body: {vault: validVault}});
      const getRes = await vaultReq('GET', {cookie: aliceCookie});
      ok(putRes.status === 200 && putRes.json.exists === true && putRes.json.updatedAt > 0
        && getRes.status === 200 && getRes.json.exists === true
        && getRes.json.vault.ciphertext === sampleCipher
        && getRes.json.vault.salt === sampleSalt
        && getRes.json.vault.iv === sampleIv
        && getRes.json.updatedAt === putRes.json.updatedAt,
      'secret vault PUT/GET round-trips valid envelope and updatedAt');

      // 不计入 quiz_records 配额
      const usedAfter = await repository.getUsedBytes(vaultAlice.id);
      ok(usedAfter === usedBefore, 'secret vault does not pollute quiz_records quota usage');

      // 多用户严格隔离：bob 看不到 alice 的密文
      const bobInit = await vaultReq('GET', {cookie: bobCookie});
      ok(bobInit.status === 200 && bobInit.json.exists === false && bobInit.json.vault === null,
        'secret vault isolates envelopes across users');

      const bobCipher = Buffer.from('bob-private-ciphertext-marker').toString('base64');
      const bobVault = Object.assign({}, validVault, {ciphertext: bobCipher});
      await vaultReq('PUT', {cookie: bobCookie, body: {vault: bobVault}});
      await vaultReq('DELETE', {cookie: bobCookie});
      const aliceStill = await vaultReq('GET', {cookie: aliceCookie});
      ok(aliceStill.status === 200 && aliceStill.json.exists === true && aliceStill.json.vault.ciphertext === sampleCipher,
        'deleting bob vault does not affect alice vault');

      // DELETE 幂等删除
      const del1 = await vaultReq('DELETE', {cookie: aliceCookie});
      const del2 = await vaultReq('DELETE', {cookie: aliceCookie});
      const afterDel = await vaultReq('GET', {cookie: aliceCookie});
      ok(del1.status === 200 && del1.json.ok === true && del1.json.deleted === true
        && del2.status === 200 && del2.json.ok === true && del2.json.deleted === false
        && afterDel.status === 200 && afterDel.json.exists === false && afterDel.json.vault === null,
      'secret vault DELETE removes envelope idempotently');
    } finally {
      console.log = origLog;
      console.error = origErr;
      console.warn = origWarn;
      await new Promise(resolve => vaultServer.close(resolve));
    }

    const vaultLogs = logged.join('\n');
    ok(!vaultLogs.includes(sampleCipher) && !vaultLogs.includes(sampleSalt) && !vaultLogs.includes(sampleIv),
      'secret vault never logs ciphertext, salt, or iv');
  }
} catch (err) {
  failed++;
  console.error('TEST CRASH:', err && err.stack ? err.stack : err);
} finally {
  await new Promise(resolve => server.close(resolve));
}

console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASSED (${passed} checks)`);
process.exit(failed ? 1 : 0);
