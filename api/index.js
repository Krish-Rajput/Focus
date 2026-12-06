const { MongoClient } = require('mongodb');

const MONGODB_URI = process.env.MONGODB_URI || '';
const MONGODB_DB = process.env.MONGODB_DB || 'flocus';

let cachedClient = null;
let cachedDb = null;
let memoryState = null;
const memoryMedia = {};

async function getDb() {
  if (!MONGODB_URI) return null;
  if (cachedDb) return cachedDb;
  const client = new MongoClient(MONGODB_URI, {
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 5000
  });
  await client.connect();
  cachedClient = client;
  cachedDb = client.db(MONGODB_DB);
  return cachedDb;
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const url = req.url || '';

  try {
    const db = await getDb();

    if (url.includes('/api/yt-playlist')) {
      const u = new URL(req.url, 'http://localhost');
      const listId = u.searchParams.get('list') || '';
      if (!listId) return res.status(400).json({ error: 'Missing list parameter' });
      const ids = new Set();
      try {
        const resp = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9' }
        });
        const html = await resp.text();
        const matches = html.matchAll(/"videoId":"([A-Za-z0-9_-]{11})"/g);
        for (const m of matches) ids.add(m[1]);
      } catch (e) {}
      if (ids.size === 0) {
        try {
          const feedResp = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(listId)}`);
          const xml = await feedResp.text();
          const matches = xml.matchAll(/<yt:videoId>([A-Za-z0-9_-]{11})<\/yt:videoId>/g);
          for (const m of matches) ids.add(m[1]);
        } catch (e) {}
      }
      return res.status(200).json({ ok: true, listId, videoIds: Array.from(ids) });
    }

    if (url.includes('/api/auth/config')) {
      return res.status(200).json({ googleClientId: process.env.GOOGLE_CLIENT_ID || '' });
    }

    if (url.includes('/api/health')) {
      return res.status(200).json({
        ok: true,
        service: 'flocus-clone',
        storage: db ? 'mongodb' : 'memory-fallback'
      });
    }

    if (url.includes('/api/state')) {
      if (req.method === 'GET') {
        if (db) {
          const doc = await db.collection('app_state').findOne({ _id: 'global' });
          if (!doc || !doc.state) return res.status(200).json({ initialized: false });
          return res.status(200).json({ initialized: true, state: doc.state });
        }
        return res.status(200).json(memoryState ? { initialized: true, state: memoryState } : { initialized: false });
      }

      if (req.method === 'POST') {
        const body = req.body;
        if (!body || !body.users) return res.status(400).json({ error: 'Invalid state payload' });
        if (db) {
          await db.collection('app_state').updateOne(
            { _id: 'global' },
            { $set: { state: body, updatedAt: new Date() } },
            { upsert: true }
          );
        } else {
          memoryState = body;
        }
        return res.status(200).json({ ok: true });
      }
    }

    if (url.includes('/api/media')) {
      if (req.method === 'GET') {
        if (db) {
          const docs = await db.collection('media').find({}).toArray();
          const map = {};
          docs.forEach(d => { map[d._id] = d.data; });
          return res.status(200).json({ media: map });
        }
        return res.status(200).json({ media: memoryMedia });
      }

      if (req.method === 'POST') {
        const { key, data } = req.body || {};
        if (!key || !data) return res.status(400).json({ error: 'Missing key or data' });
        if (db) {
          await db.collection('media').updateOne(
            { _id: key },
            { $set: { data, updatedAt: new Date() } },
            { upsert: true }
          );
        } else {
          memoryMedia[key] = data;
        }
        return res.status(200).json({ ok: true });
      }

      if (req.method === 'DELETE') {
        const key = req.query && req.query.key;
        if (!key) return res.status(400).json({ error: 'Missing key' });
        if (db) await db.collection('media').deleteOne({ _id: key });
        else delete memoryMedia[key];
        return res.status(200).json({ ok: true });
      }
    }

    if (url.includes('/api/admin/entitlements') && req.method === 'POST') {
      const { userIds, plusFeatures, adminNote } = req.body || {};
      if (!Array.isArray(userIds)) return res.status(400).json({ error: 'Invalid request' });

      let current = memoryState;
      if (db) {
        const doc = await db.collection('app_state').findOne({ _id: 'global' });
        current = doc && doc.state;
      }
      if (!current) return res.status(404).json({ error: 'State not initialized' });

      current.users = current.users.map(u => (userIds.includes(u.id) ? { ...u, plusFeatures: plusFeatures || {} } : u));
      if (adminNote) {
        current.auditLog = current.auditLog || [];
        current.auditLog.unshift({ ts: new Date().toISOString(), msg: adminNote });
      }

      if (db) {
        await db.collection('app_state').updateOne(
          { _id: 'global' },
          { $set: { state: current, updatedAt: new Date() } },
          { upsert: true }
        );
      } else {
        memoryState = current;
      }
      return res.status(200).json({ ok: true, users: current.users });
    }

    return res.status(404).json({ error: 'Not found' });
  } catch (err) {
    console.error('API Error:', err);
    return res.status(500).json({ error: 'Database error', detail: err.message });
  }
};
