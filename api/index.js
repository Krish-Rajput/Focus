// Single serverless entry point (Vercel) / Express handler. Every request passes through here.
const { getDb, storageMode } = require('../lib/db');
const sec = require('../lib/security');
const { send, parseBody } = require('../lib/http');
const auth = require('../lib/auth');
const admin = require('../lib/admin');
const content = require('../lib/content');
const { ytPlaylist } = require('../lib/yt');

// method + path -> { handler, access }  access: 'public' | 'user' | 'admin' | 'plus_music'
const ROUTES = {
  'GET /api/health':                 { fn: health, access: 'public' },
  'GET /api/auth/config':            { fn: authConfig, access: 'public' },
  'GET /api/auth/me':                { fn: auth.me, access: 'public' },
  'POST /api/auth/signup':           { fn: auth.signup, access: 'public' },
  'POST /api/auth/login':            { fn: auth.login, access: 'public' },
  'POST /api/auth/google':           { fn: auth.googleLogin, access: 'public' },
  'POST /api/auth/logout':           { fn: auth.logout, access: 'public' },
  'POST /api/auth/change-password':  { fn: auth.changePassword, access: 'user' },

  'GET /api/config':                 { fn: content.getConfig, access: 'public' },
  'GET /api/media':                  { fn: content.getMedia, access: 'public' },
  'POST /api/media':                 { fn: content.putMedia, access: 'admin' },
  'DELETE /api/media':               { fn: content.deleteMedia, access: 'admin' },
  'GET /api/me/data':                { fn: content.getMyData, access: 'user' },
  'PUT /api/me/data':                { fn: content.putMyData, access: 'user' },

  'GET /api/admin/users':            { fn: admin.listUsers, access: 'admin' },
  'POST /api/admin/users':           { fn: admin.createUser, access: 'admin' },
  'POST /api/admin/users/action':    { fn: admin.userAction, access: 'admin' },
  'POST /api/admin/entitlements':    { fn: admin.entitlements, access: 'admin' },
  'GET /api/admin/audit':            { fn: admin.auditList, access: 'admin' },
  'PUT /api/admin/config':           { fn: content.putConfig, access: 'admin' },

  'GET /api/yt-playlist':            { fn: ytPlaylist, access: 'plus_music' }
};

async function health(ctx) {
  return send(ctx.res, 200, { ok: true, storage: storageMode() });
}
async function authConfig(ctx) {
  return send(ctx.res, 200, { googleClientId: process.env.GOOGLE_CLIENT_ID || '' });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const pathname = new URL(req.url || '/', 'http://x').pathname.replace(/\/+$/, '') || '/';
  const route = ROUTES[`${req.method} ${pathname}`];
  if (!route) return send(res, 404, { error: 'Not found' });

  if (!sec.csrfOk(req)) return send(res, 403, { error: 'Cross-site request blocked' });

  try {
    const db = await getDb();
    const user = await sec.getSessionUser(req, db);
    const ctx = { req, res, db, user, actor: user, body: parseBody(req), ip: sec.clientIp(req) };

    if (route.access === 'user' && !user) return send(res, 401, { error: 'Please sign in' });
    if (route.access === 'admin') {
      if (!user) return send(res, 401, { error: 'Please sign in' });
      if (user.role !== 'admin') return send(res, 403, { error: 'Admins only' });
    }
    if (route.access === 'plus_music') {
      if (!user) return send(res, 401, { error: 'Please sign in to use custom playlists' });
      const { effectiveFeatures } = require('../lib/users');
      if (!effectiveFeatures(user).plus_music) return send(res, 403, { error: 'Custom music playlists have not been enabled for your account. Ask the admin.' });
    }
    return await route.fn(ctx);
  } catch (err) {
    if (err && err.code === 'NOT_CONFIGURED') {
      console.error('[flocus] configuration error:', err.message);
      return send(res, 503, { error: 'Server is not configured yet', detail: err.message });
    }
    console.error('API error:', err);
    return send(res, 500, { error: 'Something went wrong. Please try again.' });
  }
};
