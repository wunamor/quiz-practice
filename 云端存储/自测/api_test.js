// 云端存储后端接口自测：内存仓库 + 真实 HTTP 端口，不连接 MySQL。
// 用法：node 自测/api_test.js
import http from 'node:http';
import { createApp } from '../lib/app.js';
import { loadConfig, createService, MAX_STATE_BYTES } from '../lib/service.js';
import { createMemoryRepository } from './memory-repository.js';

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
    ok(list.status === 200 && list.json.users.length === 3 && adminRow && aliceRow
      && adminRow.used_bytes === 0 && !('password_hash' in aliceRow) && !('failed_login_count' in aliceRow),
      'admin user list hides secrets and includes used_bytes');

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
    ok(fwd.status === 200, 'X-Forwarded-Host matches Origin behind proxy');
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
} catch (err) {
  failed++;
  console.error('TEST CRASH:', err && err.stack ? err.stack : err);
} finally {
  await new Promise(resolve => server.close(resolve));
}

console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASSED (${passed} checks)`);
process.exit(failed ? 1 : 0);
