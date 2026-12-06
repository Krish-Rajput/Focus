const sec = require('./security');
const google = require('./google');
const { send, newId } = require('./http');
const { publicUser, audit } = require('./users');

const WINDOW = 15 * 60 * 1000;

async function me(ctx) {
  const { req, res, user } = ctx;
  if (!user && req.headers.cookie && req.headers.cookie.includes('flocus_session=')) sec.clearSessionCookie(req, res);
  return send(res, 200, { user: user ? publicUser(user) : null });
}

async function signup(ctx) {
  const { db, req, res, body, ip } = ctx;
  if (!(await sec.hit(db, 'signup:' + ip, 10, 60 * 60 * 1000))) return send(res, 429, { error: 'Too many sign-ups from this network. Please try again later.' });

  const email = sec.cleanEmail(body.email);
  const name = sec.cleanName(body.name, '');
  if (!email) return send(res, 400, { error: 'Enter a valid email address' });
  if (!name) return send(res, 400, { error: 'Enter your name' });
  const problem = sec.passwordProblem(body.password);
  if (problem) return send(res, 400, { error: problem });
  // Anyone could type an admin's address here without proving they own it, so admin addresses must use Google.
  if (sec.adminEmails().includes(email)) return send(res, 403, { error: 'This email address is reserved. Please use "Continue with Google".' });

  const now = new Date();
  const user = {
    _id: newId(), email, name, role: 'user', plusFeatures: {},
    passwordHash: await sec.hashPassword(body.password),
    emailVerified: false, tokenVersion: 0, createdAt: now, lastLoginAt: now
  };
  try { await db.collection('users').insertOne(user); }
  catch (e) {
    if (e && e.code === 11000) return send(res, 409, { error: 'An account with this email already exists. Please sign in.' });
    throw e;
  }
  sec.setSessionCookie(req, res, user);
  return send(res, 201, { user: publicUser(user) });
}

async function login(ctx) {
  const { db, req, res, body, ip } = ctx;
  const email = sec.cleanEmail(body.email);
  const password = typeof body.password === 'string' ? body.password.slice(0, 256) : '';
  if (!email || !password) return send(res, 400, { error: 'Enter your email and password' });

  const keyEmail = 'login:e:' + email, keyIp = 'login:ip:' + ip;
  const okEmail = await sec.hit(db, keyEmail, 8, WINDOW);
  const okIp = await sec.hit(db, keyIp, 40, WINDOW);
  if (!okEmail || !okIp) return send(res, 429, { error: 'Too many attempts. Please wait 15 minutes and try again.' });

  const user = await db.collection('users').findOne({ email });
  if (!user) { await sec.fakeVerify(password); return send(res, 401, { error: 'Invalid email or password' }); }
  if (!user.passwordHash) {
    await sec.fakeVerify(password);
    return send(res, 401, { error: 'This account uses Google sign-in. Please use "Continue with Google".' });
  }
  if (!(await sec.verifyPassword(password, user.passwordHash))) return send(res, 401, { error: 'Invalid email or password' });
  if (user.disabled) return send(res, 403, { error: 'This account has been disabled. Please contact the administrator.' });

  await sec.clearHits(db, keyEmail);
  await db.collection('users').updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  sec.setSessionCookie(req, res, user);
  return send(res, 200, { user: publicUser(user) });
}

async function googleLogin(ctx) {
  const { db, req, res, body, ip } = ctx;
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return send(res, 503, { error: 'Google sign-in is not configured on this server.' });
  if (!(await sec.hit(db, 'google:ip:' + ip, 40, WINDOW))) return send(res, 429, { error: 'Too many attempts. Please try again later.' });

  const credential = typeof body.credential === 'string' ? body.credential : '';
  if (!credential || credential.length > 4096) return send(res, 400, { error: 'Missing Google credential' });

  let payload;
  try { payload = await google.verify(credential, clientId); }
  catch (e) { return send(res, 401, { error: 'Google sign-in could not be verified. Please try again.' }); }

  const email = sec.cleanEmail(payload && payload.email);
  if (!payload || !payload.sub || !email || payload.email_verified !== true) {
    return send(res, 401, { error: 'Your Google account email is not verified.' });
  }
  const name = sec.cleanName(payload.name, email.split('@')[0]);
  const isAdminEmail = sec.adminEmails().includes(email);
  const users = db.collection('users');
  const now = new Date();
  let notice = '';

  let user = await users.findOne({ googleId: payload.sub });
  if (!user) user = await users.findOne({ email });

  if (user) {
    if (user.googleId && user.googleId !== payload.sub) return send(res, 409, { error: 'This email is linked to a different Google account.' });
    const set = { lastLoginAt: now, emailVerified: true };
    const update = { $set: set };
    if (!user.googleId) set.googleId = payload.sub;
    // A password account whose email was never verified could have been created by someone else.
    // Now that the real owner proved the address via Google, retire that password and end its sessions.
    if (!user.emailVerified && user.passwordHash) {
      update.$unset = { passwordHash: '', mustChangePassword: '' };
      update.$inc = { tokenVersion: 1 };
      notice = 'password_removed';
    }
    if (isAdminEmail && user.role !== 'admin') set.role = 'admin';
    if (user.disabled) return send(res, 403, { error: 'This account has been disabled. Please contact the administrator.' });
    await users.updateOne({ _id: user._id }, update);
    user = await users.findOne({ _id: user._id });
    if (set.role === 'admin') await audit(db, user, `${user.email} promoted to admin via ADMIN_EMAILS`);
  } else {
    user = {
      _id: newId(), email, name, googleId: payload.sub, role: isAdminEmail ? 'admin' : 'user', plusFeatures: {},
      emailVerified: true, tokenVersion: 0, createdAt: now, lastLoginAt: now
    };
    try { await users.insertOne(user); }
    catch (e) {
      if (e && e.code === 11000) return send(res, 409, { error: 'Could not create the account. Please try again.' });
      throw e;
    }
    if (isAdminEmail) await audit(db, user, `${user.email} created as admin via ADMIN_EMAILS`);
  }

  sec.setSessionCookie(req, res, user);
  return send(res, 200, { user: publicUser(user), notice });
}

async function logout(ctx) {
  sec.clearSessionCookie(ctx.req, ctx.res);
  return send(ctx.res, 200, { ok: true });
}

async function changePassword(ctx) {
  const { db, req, res, body, user } = ctx;
  if (!user) return send(res, 401, { error: 'Please sign in' });
  if (!(await sec.hit(db, 'chpw:' + user._id, 10, WINDOW))) return send(res, 429, { error: 'Too many attempts. Please try again later.' });
  const problem = sec.passwordProblem(body.newPassword);
  if (problem) return send(res, 400, { error: problem });
  if (user.passwordHash) {
    const ok = typeof body.currentPassword === 'string' && await sec.verifyPassword(body.currentPassword, user.passwordHash);
    if (!ok) return send(res, 403, { error: 'Current password is incorrect' });
  }
  const passwordHash = await sec.hashPassword(body.newPassword);
  await db.collection('users').updateOne({ _id: user._id }, { $set: { passwordHash }, $unset: { mustChangePassword: '' }, $inc: { tokenVersion: 1 } });
  const fresh = await db.collection('users').findOne({ _id: user._id });
  sec.setSessionCookie(req, res, fresh); // this device stays signed in; every other session is signed out
  return send(res, 200, { ok: true, user: publicUser(fresh) });
}

module.exports = { me, signup, login, googleLogin, logout, changePassword };
