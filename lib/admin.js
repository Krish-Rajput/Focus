const crypto = require('crypto');
const sec = require('./security');
const { send, newId } = require('./http');
const { PLUS_FEATURE_KEYS } = require('./features');
const { adminUser, audit } = require('./users');

const tempPassword = () => crypto.randomBytes(9).toString('base64url'); // 12 chars

async function listUsers(ctx) {
  const list = await ctx.db.collection('users').find({}).sort({ createdAt: 1 }).limit(2000).toArray();
  return send(ctx.res, 200, { users: list.map(adminUser) });
}

// Admin pre-creates an account; the person signs in with the temporary password (or with Google using the same email).
async function createUser(ctx) {
  const { db, res, body, actor } = ctx;
  const email = sec.cleanEmail(body.email);
  const name = sec.cleanName(body.name, '');
  if (!email || !name) return send(res, 400, { error: 'Enter a name and a valid email' });
  const pw = tempPassword();
  const now = new Date();
  const user = {
    _id: newId(), email, name, role: 'user', plusFeatures: {},
    passwordHash: await sec.hashPassword(pw), mustChangePassword: true,
    emailVerified: false, tokenVersion: 0, createdAt: now, createdBy: String(actor._id)
  };
  try { await db.collection('users').insertOne(user); }
  catch (e) {
    if (e && e.code === 11000) return send(res, 409, { error: 'A user with this email already exists' });
    throw e;
  }
  await audit(db, actor, `Created account for ${email}`);
  return send(res, 201, { user: adminUser(user), tempPassword: pw });
}

async function userAction(ctx) {
  const { db, res, body, actor } = ctx;
  const users = db.collection('users');
  const target = await users.findOne({ _id: String(body.userId || '') });
  if (!target) return send(res, 404, { error: 'User not found' });
  const action = String(body.action || '');
  const isSelf = String(target._id) === String(actor._id);
  if (isSelf && ['set-role', 'disable', 'delete'].includes(action)) {
    return send(res, 400, { error: "You can't do that to your own account" });
  }

  switch (action) {
    case 'set-role': {
      if (!['admin', 'user'].includes(body.role)) return send(res, 400, { error: 'Invalid role' });
      await users.updateOne({ _id: target._id }, { $set: { role: body.role } });
      await audit(db, actor, `${body.role === 'admin' ? 'Made' : 'Removed'} ${target.email} ${body.role === 'admin' ? 'an admin' : 'as admin'}`);
      break;
    }
    case 'disable': {
      await users.updateOne({ _id: target._id }, { $set: { disabled: true }, $inc: { tokenVersion: 1 } });
      await audit(db, actor, `Disabled ${target.email}`);
      break;
    }
    case 'enable': {
      await users.updateOne({ _id: target._id }, { $unset: { disabled: '' } });
      await audit(db, actor, `Re-enabled ${target.email}`);
      break;
    }
    case 'reset-password': {
      if (!target.passwordHash) return send(res, 400, { error: 'This user signs in with Google and has no password' });
      const pw = tempPassword();
      await users.updateOne({ _id: target._id }, {
        $set: { passwordHash: await sec.hashPassword(pw), mustChangePassword: true },
        $inc: { tokenVersion: 1 }
      });
      await audit(db, actor, `Reset password for ${target.email}`);
      const fresh = await users.findOne({ _id: target._id });
      return send(res, 200, { user: adminUser(fresh), tempPassword: pw });
    }
    case 'delete': {
      await users.deleteOne({ _id: target._id });
      await db.collection('user_data').deleteOne({ _id: target._id });
      await audit(db, actor, `Deleted account ${target.email}`);
      return send(res, 200, { ok: true, deleted: String(target._id) });
    }
    default:
      return send(res, 400, { error: 'Unknown action' });
  }
  const fresh = await users.findOne({ _id: target._id });
  return send(res, 200, { user: adminUser(fresh) });
}

// The core of "only the admin decides who gets which features".
async function entitlements(ctx) {
  const { db, res, body, actor } = ctx;
  const ids = Array.isArray(body.userIds) ? [...new Set(body.userIds.map(String))].slice(0, 200) : [];
  const pick = v => (Array.isArray(v) ? v : []).filter(k => PLUS_FEATURE_KEYS.includes(k));
  const grant = pick(body.grant), revoke = pick(body.revoke);
  if (!ids.length || (!grant.length && !revoke.length)) return send(res, 400, { error: 'Choose at least one user and one feature' });

  const users = db.collection('users');
  const targets = await users.find({ _id: { $in: ids } }).toArray();
  const changed = [];
  for (const u of targets) {
    if (u.role === 'admin') continue; // admins always have everything
    const pf = { ...(u.plusFeatures || {}) };
    grant.forEach(k => { pf[k] = true; });
    revoke.forEach(k => { delete pf[k]; });
    await users.updateOne({ _id: u._id }, { $set: { plusFeatures: pf } });
    changed.push(u);
  }
  if (changed.length) {
    const who = changed.map(u => u.name).join(', ');
    const parts = [];
    if (grant.length) parts.push(grant.length === PLUS_FEATURE_KEYS.length ? `granted FULL PLUS to ${who}` : `granted ${grant.join(', ')} to ${who}`);
    if (revoke.length) parts.push(revoke.length === PLUS_FEATURE_KEYS.length ? `revoked ALL Plus from ${who}` : `revoked ${revoke.join(', ')} from ${who}`);
    await audit(db, actor, parts.join('; '));
  }
  const fresh = await users.find({ _id: { $in: ids } }).toArray();
  return send(res, 200, { users: fresh.map(adminUser), skippedAdmins: targets.length - changed.length });
}

async function auditList(ctx) {
  const rows = await ctx.db.collection('audit').find({}).sort({ ts: -1 }).limit(30).toArray();
  return send(ctx.res, 200, { audit: rows.map(r => ({ ts: r.ts, actor: r.actorName, msg: r.msg })) });
}

module.exports = { listUsers, createUser, userAction, entitlements, auditList };
