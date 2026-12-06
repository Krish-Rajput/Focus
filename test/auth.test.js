// Run with: npm test   (uses the in-memory dev database, no MongoDB needed)
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'x'.repeat(40);
process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
process.env.ADMIN_EMAILS = 'boss@example.com';
delete process.env.MONGODB_URI;

const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/index');
const google = require('../lib/google');

// --- minimal fake req/res ---
async function call(method, path, { body, cookie, headers = {} } = {}) {
  const req = {
    method, url: path, body,
    headers: { host: 'app.test', 'content-type': 'application/json', 'x-forwarded-proto': 'https', ...(cookie ? { cookie } : {}), ...headers },
    socket: { remoteAddress: '1.2.3.4' }
  };
  const res = {
    code: 200, headers: {}, payload: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.payload = b; return this; }
  };
  await handler(req, res);
  const sc = res.headers['set-cookie'];
  const session = sc && sc.startsWith('flocus_session=') && !sc.includes('Max-Age=0') ? sc.split(';')[0] : null;
  return { status: res.code, data: res.payload, session, setCookie: sc };
}

let ipN = 10;
const fresh = () => ({ 'x-forwarded-for': `9.9.9.${ipN++}` }); // avoid tripping per-IP limiters across tests

test('health is public', async () => {
  const r = await call('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
});

test('unknown routes 404, old open endpoints are gone', async () => {
  assert.equal((await call('GET', '/api/state')).status, 404);
  assert.equal((await call('POST', '/api/admin/entitlements-open', { body: {} })).status, 404);
});

test('signup validates input and sets an HttpOnly Secure cookie', async () => {
  let r = await call('POST', '/api/auth/signup', { body: { name: 'A', email: 'bad', password: 'longenough1' }, headers: fresh() });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/auth/signup', { body: { name: 'A', email: 'a@example.com', password: 'short' }, headers: fresh() });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/auth/signup', { body: { name: '<b>Alice</b>', email: 'Alice@Example.com', password: 'correct horse' }, headers: fresh() });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.email, 'alice@example.com');
  assert.equal(r.data.user.name, 'bAlice/b'); // angle brackets stripped
  assert.equal(r.data.user.role, 'user');
  assert.deepEqual(r.data.user.plusFeatures, {});
  assert.match(r.setCookie, /HttpOnly/);
  assert.match(r.setCookie, /Secure/);
  assert.match(r.setCookie, /SameSite=Lax/);
  assert.ok(!JSON.stringify(r.data).includes('passwordHash'));
});

test('duplicate email is rejected; admin emails cannot be claimed with a password', async () => {
  let r = await call('POST', '/api/auth/signup', { body: { name: 'Alice 2', email: 'alice@example.com', password: 'another pass1' }, headers: fresh() });
  assert.equal(r.status, 409);
  r = await call('POST', '/api/auth/signup', { body: { name: 'Fake Boss', email: 'boss@example.com', password: 'another pass1' }, headers: fresh() });
  assert.equal(r.status, 403);
});

test('login: wrong password, right password, me, logout', async () => {
  let r = await call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'wrong password' }, headers: fresh() });
  assert.equal(r.status, 401);
  r = await call('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'whatever123' }, headers: fresh() });
  assert.equal(r.status, 401);
  assert.equal(r.data.error, 'Invalid email or password');
  r = await call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'correct horse' }, headers: fresh() });
  assert.equal(r.status, 200);
  assert.ok(r.session);
  const me = await call('GET', '/api/auth/me', { cookie: r.session });
  assert.equal(me.data.user.email, 'alice@example.com');
  const anon = await call('GET', '/api/auth/me');
  assert.equal(anon.data.user, null);
  const out = await call('POST', '/api/auth/logout', { cookie: r.session });
  assert.match(out.setCookie, /Max-Age=0/);
});

test('tampered or forged session cookies are rejected', async () => {
  const login = await call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'correct horse' }, headers: fresh() });
  const [body, sig] = login.session.split('=')[1].split('.');
  const forgedBody = Buffer.from(JSON.stringify({ uid: 'admin', tv: 0, exp: Date.now() + 1e9 })).toString('base64url');
  for (const bad of [`flocus_session=${forgedBody}.${sig}`, `flocus_session=${body}.AAAA`, 'flocus_session=garbage']) {
    const me = await call('GET', '/api/auth/me', { cookie: bad });
    assert.equal(me.data.user, null);
  }
});

test('login is rate limited per email', async () => {
  let last;
  for (let i = 0; i < 10; i++) last = await call('POST', '/api/auth/login', { body: { email: 'victim@example.com', password: 'guess number ' + i }, headers: fresh() });
  assert.equal(last.status, 429);
});

test('cross-site and non-JSON writes are blocked', async () => {
  let r = await call('POST', '/api/auth/login', { body: { email: 'a@b.co', password: 'x' }, headers: { origin: 'https://evil.example', ...fresh() } });
  assert.equal(r.status, 403);
  r = await call('POST', '/api/auth/login', { body: 'email=a', headers: { 'content-type': 'text/plain', ...fresh() } });
  assert.equal(r.status, 403);
});

// ---------- Google ----------
function stubGoogle(payload) {
  google.verify = async (token, aud) => {
    assert.equal(aud, process.env.GOOGLE_CLIENT_ID);
    if (token !== 'good-token') throw new Error('bad token');
    return payload;
  };
}

test('google: rejects bad tokens and unverified emails', async () => {
  stubGoogle({ sub: 'g1', email: 'new@example.com', email_verified: true, name: 'New' });
  let r = await call('POST', '/api/auth/google', { body: { credential: 'forged' }, headers: fresh() });
  assert.equal(r.status, 401);
  stubGoogle({ sub: 'g1', email: 'new@example.com', email_verified: false, name: 'New' });
  r = await call('POST', '/api/auth/google', { body: { credential: 'good-token' }, headers: fresh() });
  assert.equal(r.status, 401);
});

test('google: creates a normal user, and makes ADMIN_EMAILS an admin', async () => {
  stubGoogle({ sub: 'g2', email: 'gal@example.com', email_verified: true, name: 'Gal' });
  let r = await call('POST', '/api/auth/google', { body: { credential: 'good-token' }, headers: fresh() });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role, 'user');
  stubGoogle({ sub: 'g3', email: 'boss@example.com', email_verified: true, name: 'The Boss' });
  r = await call('POST', '/api/auth/google', { body: { credential: 'good-token' }, headers: fresh() });
  assert.equal(r.data.user.role, 'admin');
  assert.equal(Object.keys(r.data.user.plusFeatures).length, 9);
});

test('google: linking to an unverified password account retires the old password (anti pre-registration takeover)', async () => {
  await call('POST', '/api/auth/signup', { body: { name: 'Victim', email: 'victim2@example.com', password: 'attacker knows this' }, headers: fresh() });
  const attackerSession = (await call('POST', '/api/auth/login', { body: { email: 'victim2@example.com', password: 'attacker knows this' }, headers: fresh() })).session;
  stubGoogle({ sub: 'g4', email: 'victim2@example.com', email_verified: true, name: 'Victim' });
  const g = await call('POST', '/api/auth/google', { body: { credential: 'good-token' }, headers: fresh() });
  assert.equal(g.status, 200);
  assert.equal(g.data.notice, 'password_removed');
  const login = await call('POST', '/api/auth/login', { body: { email: 'victim2@example.com', password: 'attacker knows this' }, headers: fresh() });
  assert.equal(login.status, 401);
  const me = await call('GET', '/api/auth/me', { cookie: attackerSession });
  assert.equal(me.data.user, null); // the attacker's existing session is dead too
});

// ---------- Admin-only control ----------
async function asAdmin() {
  stubGoogle({ sub: 'g3', email: 'boss@example.com', email_verified: true, name: 'The Boss' });
  return (await call('POST', '/api/auth/google', { body: { credential: 'good-token' }, headers: fresh() })).session;
}
async function asAlice() {
  return (await call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'correct horse' }, headers: fresh() })).session;
}

test('admin endpoints reject anonymous users and normal users', async () => {
  const alice = await asAlice();
  for (const [m, p, b] of [
    ['GET', '/api/admin/users'], ['GET', '/api/admin/audit'],
    ['POST', '/api/admin/entitlements', { userIds: ['x'], grant: ['plus_music'] }],
    ['POST', '/api/admin/users', { name: 'x', email: 'x@y.co' }],
    ['POST', '/api/admin/users/action', { userId: 'x', action: 'delete' }],
    ['PUT', '/api/admin/config', { soundOverrides: {}, themeOverrides: {}, customTrayThemes: [] }],
    ['POST', '/api/media', { key: 'snd_x', data: 'data:audio/mp3;base64,AAA' }]
  ]) {
    assert.equal((await call(m, p, { body: b })).status, 401, `${m} ${p} anonymous`);
    assert.equal((await call(m, p, { body: b, cookie: alice })).status, 403, `${m} ${p} as user`);
  }
});

test('admin can grant/revoke features; users see only what was granted', async () => {
  const admin = await asAdmin();
  const alice = await asAlice();
  const aliceId = (await call('GET', '/api/auth/me', { cookie: alice })).data.user.id;

  let r = await call('POST', '/api/admin/entitlements', { cookie: admin, body: { userIds: [aliceId], grant: ['plus_music', 'plus_tasks', 'not_a_feature'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data.users[0].plusFeatures).sort(), ['plus_music', 'plus_tasks']);

  let me = await call('GET', '/api/auth/me', { cookie: alice });
  assert.deepEqual(Object.keys(me.data.user.plusFeatures).sort(), ['plus_music', 'plus_tasks']);

  r = await call('POST', '/api/admin/entitlements', { cookie: admin, body: { userIds: [aliceId], revoke: ['plus_tasks'] } });
  me = await call('GET', '/api/auth/me', { cookie: alice });
  assert.deepEqual(Object.keys(me.data.user.plusFeatures), ['plus_music']);

  const log = await call('GET', '/api/admin/audit', { cookie: admin });
  assert.ok(log.data.audit.some(a => /granted plus_music, plus_tasks to /.test(a.msg)));
});

test('a user cannot change their own entitlements or role through any endpoint', async () => {
  const alice = await asAlice();
  const aliceId = (await call('GET', '/api/auth/me', { cookie: alice })).data.user.id;
  // data sync must not be able to carry entitlements
  await call('PUT', '/api/me/data', { cookie: alice, body: { data: { plusFeatures: { plus_stats: true }, role: 'admin' }, plusFeatures: { plus_stats: true }, role: 'admin' } });
  const me = await call('GET', '/api/auth/me', { cookie: alice });
  assert.equal(me.data.user.role, 'user');
  assert.equal(me.data.user.plusFeatures.plus_stats, undefined);
  assert.equal((await call('POST', '/api/admin/entitlements', { cookie: alice, body: { userIds: [aliceId], grant: ['plus_stats'] } })).status, 403);
});

test('yt-playlist requires the plus_music feature', async () => {
  const admin = await asAdmin();
  const alice = await asAlice(); // has plus_music from the earlier test
  assert.equal((await call('GET', '/api/yt-playlist?list=PLabcdefghijk123')).status, 401);
  // revoke, expect 403
  const aliceId = (await call('GET', '/api/auth/me', { cookie: alice })).data.user.id;
  await call('POST', '/api/admin/entitlements', { cookie: admin, body: { userIds: [aliceId], revoke: ['plus_music'] } });
  assert.equal((await call('GET', '/api/yt-playlist?list=PLabcdefghijk123', { cookie: alice })).status, 403);
  await call('POST', '/api/admin/entitlements', { cookie: admin, body: { userIds: [aliceId], grant: ['plus_music'] } });
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: true, text: async () => '"playlistVideoRenderer":{"videoId":"aaaaaaaaaaa"},"playlistVideoRenderer":{"videoId":"bbbbbbbbbbb"}' });
  const r = await call('GET', '/api/yt-playlist?list=PLabcdefghijk123', { cookie: alice });
  global.fetch = realFetch;
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.videoIds, ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
});

test('admin user management: create, reset, disable, role, self-protection, delete', async () => {
  const admin = await asAdmin();
  const adminId = (await call('GET', '/api/auth/me', { cookie: admin })).data.user.id;

  let r = await call('POST', '/api/admin/users', { cookie: admin, body: { name: 'Temp Tim', email: 'tim@example.com' } });
  assert.equal(r.status, 201);
  assert.ok(r.data.tempPassword.length >= 12);
  const timId = r.data.user.id;
  let login = await call('POST', '/api/auth/login', { body: { email: 'tim@example.com', password: r.data.tempPassword }, headers: fresh() });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.mustChangePassword, true);

  // change password -> flag cleared, other sessions revoked
  const oldSession = login.session;
  const ch = await call('POST', '/api/auth/change-password', { cookie: oldSession, body: { currentPassword: r.data.tempPassword, newPassword: 'my brand new pass' } });
  assert.equal(ch.status, 200);
  assert.equal(ch.data.user.mustChangePassword, false);
  assert.equal((await call('GET', '/api/auth/me', { cookie: oldSession })).data.user, null);
  assert.equal((await call('GET', '/api/auth/me', { cookie: ch.session })).data.user.email, 'tim@example.com');

  // disable kills the session and blocks login
  r = await call('POST', '/api/admin/users/action', { cookie: admin, body: { userId: timId, action: 'disable' } });
  assert.equal(r.data.user.disabled, true);
  assert.equal((await call('GET', '/api/auth/me', { cookie: ch.session })).data.user, null);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'tim@example.com', password: 'my brand new pass' }, headers: fresh() })).status, 403);
  await call('POST', '/api/admin/users/action', { cookie: admin, body: { userId: timId, action: 'enable' } });

  // promote then demote
  r = await call('POST', '/api/admin/users/action', { cookie: admin, body: { userId: timId, action: 'set-role', role: 'admin' } });
  assert.equal(r.data.user.role, 'admin');
  r = await call('POST', '/api/admin/users/action', { cookie: admin, body: { userId: timId, action: 'set-role', role: 'user' } });
  assert.equal(r.data.user.role, 'user');

  // can't lock yourself out
  for (const action of ['disable', 'delete']) {
    assert.equal((await call('POST', '/api/admin/users/action', { cookie: admin, body: { userId: adminId, action } })).status, 400);
  }
  assert.equal((await call('POST', '/api/admin/users/action', { cookie: admin, body: { userId: adminId, action: 'set-role', role: 'user' } })).status, 400);

  r = await call('POST', '/api/admin/users/action', { cookie: admin, body: { userId: timId, action: 'delete' } });
  assert.equal(r.status, 200);
  const list = await call('GET', '/api/admin/users', { cookie: admin });
  assert.ok(!list.data.users.some(u => u.id === timId));
  assert.ok(!JSON.stringify(list.data).includes('passwordHash'));
});

test('per-user data is private and synced', async () => {
  const alice = await asAlice();
  assert.equal((await call('GET', '/api/me/data')).status, 401);
  assert.equal((await call('PUT', '/api/me/data', { cookie: alice, body: { data: { mode: 'focus', notepad: 'hi' } } })).status, 200);
  const got = await call('GET', '/api/me/data', { cookie: alice });
  assert.equal(got.data.data.notepad, 'hi');
  const gal = (await call('POST', '/api/auth/google', { body: { credential: 'good-token' }, headers: fresh() })); // boss
  const other = await call('GET', '/api/me/data', { cookie: gal.session });
  assert.equal(other.data.data, null); // not alice's data
  assert.equal((await call('PUT', '/api/me/data', { cookie: alice, body: { data: 'x'.repeat(10) } })).status, 400);
});

test('admin config & media: everyone can read, only admin can write, input is validated', async () => {
  const admin = await asAdmin();
  assert.equal((await call('PUT', '/api/admin/config', { cookie: admin, body: { soundOverrides: { Rain: { type: 'yt', ytId: 'abc' } }, themeOverrides: {}, customTrayThemes: [] } })).status, 200);
  assert.equal((await call('PUT', '/api/admin/config', { cookie: admin, body: { soundOverrides: [], themeOverrides: {}, customTrayThemes: [] } })).status, 400);
  const pub = await call('GET', '/api/config');
  assert.equal(pub.data.soundOverrides.Rain.ytId, 'abc');
  assert.equal((await call('POST', '/api/media', { cookie: admin, body: { key: '../etc', data: 'data:audio/mp3;base64,AA' } })).status, 400);
  assert.equal((await call('POST', '/api/media', { cookie: admin, body: { key: 'snd_Rain', data: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await call('POST', '/api/media', { cookie: admin, body: { key: 'snd_Rain', data: 'data:audio/mp3;base64,AAAA' } })).status, 200);
  assert.equal((await call('GET', '/api/media')).data.media.snd_Rain, 'data:audio/mp3;base64,AAAA');
  assert.equal((await call('DELETE', '/api/media?key=snd_Rain', { cookie: admin })).status, 200);
});
