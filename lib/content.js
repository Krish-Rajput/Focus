const { send } = require('./http');
const { audit } = require('./users');

const MEDIA_KEY_RE = /^(snd|thm)_[A-Za-z0-9_-]{1,100}$/;
const MAX_MEDIA_CHARS = 6 * 1024 * 1024;
const MAX_PREFS_CHARS = 600 * 1024;
const MAX_CONFIG_CHARS = 1024 * 1024;

const isPlainObject = v => v && typeof v === 'object' && !Array.isArray(v);

// ---- Admin-curated content shown to everyone (sound sources, theme tray) ----
async function getConfig(ctx) {
  const doc = await ctx.db.collection('app_config').findOne({ _id: 'global' });
  return send(ctx.res, 200, {
    initialized: !!doc,
    soundOverrides: (doc && doc.soundOverrides) || {},
    themeOverrides: (doc && doc.themeOverrides) || {},
    customTrayThemes: (doc && doc.customTrayThemes) || []
  });
}

async function putConfig(ctx) {
  const { db, res, body, actor } = ctx;
  const { soundOverrides, themeOverrides, customTrayThemes } = body;
  if (!isPlainObject(soundOverrides) || !isPlainObject(themeOverrides) || !Array.isArray(customTrayThemes)) {
    return send(res, 400, { error: 'Invalid config' });
  }
  if (JSON.stringify(body).length > MAX_CONFIG_CHARS) return send(res, 413, { error: 'Config too large' });
  await db.collection('app_config').replaceOne({ _id: 'global' }, {
    _id: 'global', soundOverrides, themeOverrides, customTrayThemes, updatedAt: new Date(), updatedBy: String(actor._id)
  }, { upsert: true });
  return send(res, 200, { ok: true });
}

// ---- Media uploaded by the admin (sound files, theme images). Read: everyone. Write: admin only. ----
async function getMedia(ctx) {
  const docs = await ctx.db.collection('media').find({}).toArray();
  const media = {};
  docs.forEach(d => { media[d._id] = d.data; });
  return send(ctx.res, 200, { media });
}

async function putMedia(ctx) {
  const { db, res, body } = ctx;
  const { key, data } = body;
  if (typeof key !== 'string' || !MEDIA_KEY_RE.test(key)) return send(res, 400, { error: 'Invalid media key' });
  if (typeof data !== 'string' || !/^data:(image|audio|video)\//.test(data)) return send(res, 400, { error: 'Invalid media data' });
  if (data.length > MAX_MEDIA_CHARS) return send(res, 413, { error: 'File too large' });
  await db.collection('media').replaceOne({ _id: key }, { _id: key, data, updatedAt: new Date() }, { upsert: true });
  return send(res, 200, { ok: true });
}

async function deleteMedia(ctx) {
  const key = new URL(ctx.req.url, 'http://x').searchParams.get('key') || '';
  if (!MEDIA_KEY_RE.test(key)) return send(ctx.res, 400, { error: 'Invalid media key' });
  await ctx.db.collection('media').deleteOne({ _id: key });
  return send(ctx.res, 200, { ok: true });
}

// ---- Each signed-in user's own settings, tasks, notes ----
async function getMyData(ctx) {
  const doc = await ctx.db.collection('user_data').findOne({ _id: String(ctx.user._id) });
  return send(ctx.res, 200, { data: doc ? doc.data : null });
}

async function putMyData(ctx) {
  const { db, res, body, user } = ctx;
  if (!isPlainObject(body.data)) return send(res, 400, { error: 'Invalid data' });
  if (JSON.stringify(body.data).length > MAX_PREFS_CHARS) return send(res, 413, { error: 'Your saved data is too large' });
  await db.collection('user_data').replaceOne({ _id: String(user._id) }, { _id: String(user._id), data: body.data, updatedAt: new Date() }, { upsert: true });
  return send(res, 200, { ok: true });
}

module.exports = { getConfig, putConfig, getMedia, putMedia, deleteMedia, getMyData, putMyData };
