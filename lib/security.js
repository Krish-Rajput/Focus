const crypto = require('crypto');
const { isProd } = require('./db');

// ---------- Passwords (scrypt, built into Node — no native deps) ----------
const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 64 };
const MAXMEM = 96 * 1024 * 1024;

function scryptAsync(password, salt, N, r, p, keylen) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, { N, r, p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, saltB64, keyB64] = String(stored || '').split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(keyB64, 'base64');
    const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64'), +N, +r, +p, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (e) { return false; }
}

let dummyHash = null;
// Burn the same CPU time when the account does not exist, so response time doesn't reveal which emails are registered.
async function fakeVerify(password) {
  if (!dummyHash) dummyHash = await hashPassword('dummy-password-for-timing');
  await verifyPassword(password, dummyHash);
  return false;
}

// ---------- Sessions (signed, HttpOnly cookie) ----------
const COOKIE = 'flocus_session';
const SESSION_DAYS = 30;

let devSecret = null;
function sessionSecret() {
  const s = process.env.SESSION_SECRET;
  if (s && s.length >= 32) return s;
  if (isProd()) {
    const err = new Error('SESSION_SECRET is missing or shorter than 32 characters.');
    err.code = 'NOT_CONFIGURED';
    throw err;
  }
  if (!devSecret) {
    devSecret = crypto.randomBytes(32).toString('hex');
    console.warn('[flocus] SESSION_SECRET not set — using a random one for this process (development only; sessions reset on restart).');
  }
  return devSecret;
}

const b64u = buf => Buffer.from(buf).toString('base64url');

function signSession(payload) {
  const body = b64u(JSON.stringify(payload));
  const sig = b64u(crypto.createHmac('sha256', sessionSecret()).update(body).digest());
  return body + '.' + sig;
}

function verifySession(token) {
  if (!token || typeof token !== 'string' || token.length > 1024) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', sessionSecret()).update(body).digest();
  let given;
  try { given = Buffer.from(sig, 'base64url'); } catch (e) { return null; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.uid || !payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch (e) { return null; }
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function isSecureRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || !!(req.socket && req.socket.encrypted);
}

function setSessionCookie(req, res, user) {
  const token = signSession({ uid: String(user._id), tv: user.tokenVersion || 0, exp: Date.now() + SESSION_DAYS * 864e5 });
  const attrs = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 86400}`];
  if (isSecureRequest(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req, res) {
  const attrs = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isSecureRequest(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

async function getSessionUser(req, db) {
  const payload = verifySession(parseCookies(req)[COOKIE]);
  if (!payload) return null;
  const user = await db.collection('users').findOne({ _id: payload.uid });
  if (!user || user.disabled) return null;
  if ((user.tokenVersion || 0) !== (payload.tv || 0)) return null; // password changed / reset → old sessions die
  return user;
}

// ---------- Request hygiene ----------
function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || (req.socket && req.socket.remoteAddress) || 'unknown';
}

// CSRF defence in depth (cookies are already SameSite=Lax): state-changing requests must be JSON and same-origin.
function csrfOk(req) {
  const m = req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return true;
  const origin = req.headers.origin;
  if (origin) {
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    try { if (new URL(origin).host !== host) return false; } catch (e) { return false; }
  }
  if (m === 'DELETE') return true;
  return String(req.headers['content-type'] || '').toLowerCase().includes('application/json');
}

// Fixed-window limiter stored in the database, so it works across serverless instances.
async function hit(db, key, max, windowMs) {
  const col = db.collection('rate_limits');
  const now = new Date();
  let doc = await col.findOneAndUpdate({ _id: key, expiresAt: { $gt: now } }, { $inc: { count: 1 } }, { returnDocument: 'after' });
  if (!doc) {
    doc = { _id: key, count: 1, expiresAt: new Date(now.getTime() + windowMs) };
    await col.replaceOne({ _id: key }, doc, { upsert: true });
  }
  return doc.count <= max;
}
async function clearHits(db, key) { await db.collection('rate_limits').deleteOne({ _id: key }); }

// ---------- Input cleaning ----------
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
function cleanEmail(v) {
  const e = String(v || '').trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : '';
}
function cleanName(v, fallback) {
  const n = String(v || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return n || fallback || '';
}
function passwordProblem(pw) {
  if (typeof pw !== 'string') return 'Password is required';
  if (pw.length < 8) return 'Password must be at least 8 characters';
  if (pw.length > 128) return 'Password must be at most 128 characters';
  return '';
}

function adminEmails() {
  return String(process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

module.exports = {
  hashPassword, verifyPassword, fakeVerify,
  setSessionCookie, clearSessionCookie, getSessionUser, signSession, verifySession,
  clientIp, csrfOk, hit, clearHits,
  cleanEmail, cleanName, passwordProblem, adminEmails
};
