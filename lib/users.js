const { PLUS_FEATURE_KEYS } = require('./features');
const { newId } = require('./http');

// Admins always get every feature; everyone else gets exactly what an admin granted.
function effectiveFeatures(u) {
  const out = {};
  PLUS_FEATURE_KEYS.forEach(k => { if (u.role === 'admin' || (u.plusFeatures && u.plusFeatures[k] === true)) out[k] = true; });
  return out;
}

// What a user may know about themselves.
function publicUser(u) {
  return {
    id: String(u._id),
    name: u.name,
    email: u.email,
    role: u.role === 'admin' ? 'admin' : 'user',
    provider: u.googleId ? (u.passwordHash ? 'google+email' : 'google') : 'email',
    hasPassword: !!u.passwordHash,
    mustChangePassword: !!u.mustChangePassword,
    plusFeatures: effectiveFeatures(u)
  };
}

// What an admin sees in the user table (never includes password hashes).
function adminUser(u) {
  return {
    id: String(u._id),
    name: u.name,
    email: u.email,
    role: u.role === 'admin' ? 'admin' : 'user',
    provider: u.googleId ? (u.passwordHash ? 'google+email' : 'google') : 'email',
    hasPassword: !!u.passwordHash,
    disabled: !!u.disabled,
    plusFeatures: effectiveFeatures(u),
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt || null
  };
}

async function audit(db, actor, msg) {
  await db.collection('audit').insertOne({ _id: newId(), ts: new Date(), actorId: String(actor._id), actorName: actor.name, msg: String(msg).slice(0, 400) });
}

module.exports = { effectiveFeatures, publicUser, adminUser, audit };
