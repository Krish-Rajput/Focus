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


// ==================== YOUTUBE PLAYLIST RESOLVER ====================
// The front-end calls /api/yt-playlist?list=<id> to turn a playlist into plain video IDs,
// which it then plays one by one with the IFrame API (far more reliable than listType=playlist).
const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY || '';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function resolveViaDataApi(listId) {
  const ids = [];
  let pageToken = '';
  for (let page = 0; page < 6; page++) { // up to 300 tracks
    const u = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
    u.searchParams.set('part', 'contentDetails,status');
    u.searchParams.set('playlistId', listId);
    u.searchParams.set('maxResults', '50');
    u.searchParams.set('key', YOUTUBE_API_KEY);
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const r = await fetch(u);
    const j = await r.json();
    if (!r.ok) {
      const reason = (j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || '';
      const err = new Error((j.error && j.error.message) || 'YouTube API error');
      err.code = reason === 'playlistNotFound' ? 'not_found' : 'api_error';
      throw err;
    }
    (j.items || []).forEach(it => {
      const id = it.contentDetails && it.contentDetails.videoId;
      const priv = it.status && it.status.privacyStatus === 'private';
      if (id && !priv) ids.push(id);
    });
    pageToken = j.nextPageToken;
    if (!pageToken) break;
  }
  // Keep only tracks that are allowed to be embedded (many YT Music tracks are not)
  const playable = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const u = new URL('https://www.googleapis.com/youtube/v3/videos');
    u.searchParams.set('part', 'status');
    u.searchParams.set('id', chunk.join(','));
    u.searchParams.set('key', YOUTUBE_API_KEY);
    const r = await fetch(u);
    const j = await r.json();
    if (!r.ok) { playable.push(...chunk); continue; } // if the filter fails, don't lose the tracks
    (j.items || []).forEach(v => { if (v.status && v.status.embeddable) playable.push(v.id); });
  }
  return { videoIds: playable, total: ids.length, source: 'youtube-data-api' };
}

async function resolveViaScrape(listId) {
  const r = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}&hl=en`, {
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'en-US,en;q=0.9',
      'Cookie': 'CONSENT=YES+1; SOCS=CAI'
    }
  });
  const html = await r.text();
  let ids = [...html.matchAll(/"playlistVideoRenderer":\{"videoId":"([\w-]{11})"/g)].map(m => m[1]);
  if (!ids.length) ids = [...html.matchAll(/"videoId":"([\w-]{11})"/g)].map(m => m[1]);
  ids = [...new Set(ids)];
  return { videoIds: ids, total: ids.length, source: 'scrape' };
}

async function handleYtPlaylist(req, res) {
  const listId = new URL(req.url || '', 'http://localhost').searchParams.get('list') || '';
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(listId)) {
    return res.status(400).json({ error: 'Invalid playlist id', videoIds: [] });
  }
  // Auto-generated mixes/radios (RD...) and "Liked Music" (LM) cannot be listed by YouTube
  if (/^(RD|LM)/.test(listId) && !/^RDCLAK/.test(listId)) {
    return res.status(200).json({
      videoIds: [], total: 0, source: 'none', error: 'mix_not_supported',
      message: 'Auto-generated mixes and Liked Music cannot be loaded. Save it as a normal public/unlisted playlist.'
    });
  }
  try {
    let out = null;
    if (YOUTUBE_API_KEY) {
      try { out = await resolveViaDataApi(listId); }
      catch (e) { if (e.code === 'not_found') {
        return res.status(200).json({ videoIds: [], total: 0, source: 'youtube-data-api', error: 'private_or_missing',
          message: 'Playlist not found. Make sure it is set to Public or Unlisted.' });
      } /* otherwise fall through to scrape */ }
    }
    if (!out || !out.videoIds.length) {
      const scraped = await resolveViaScrape(listId);
      if (scraped.videoIds.length || !out) out = scraped;
    }
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=3600');
    if (!out.videoIds.length) {
      return res.status(200).json({ ...out, error: 'empty',
        message: 'No playable tracks found. The playlist may be private, or its tracks may not allow embedding.' });
    }
    return res.status(200).json(out);
  } catch (err) {
    console.error('yt-playlist error:', err);
    return res.status(502).json({ videoIds: [], error: 'lookup_failed', message: err.message });
  }
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const url = req.url || '';

  // Music lookup must not depend on the database being reachable
  if (url.includes('/api/yt-playlist')) return handleYtPlaylist(req, res);

  try {
    const db = await getDb();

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
