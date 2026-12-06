// Turns a YouTube / YouTube Music playlist id into a list of playable video ids.
const { send } = require('./http');

const KEY = () => process.env.YOUTUBE_API_KEY || '';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function viaDataApi(listId) {
  const ids = [];
  let pageToken = '';
  for (let page = 0; page < 6; page++) { // up to 300 tracks
    const u = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
    u.searchParams.set('part', 'contentDetails,status');
    u.searchParams.set('playlistId', listId);
    u.searchParams.set('maxResults', '50');
    u.searchParams.set('key', KEY());
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const r = await fetch(u);
    const j = await r.json();
    if (!r.ok) {
      const reason = j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason;
      const err = new Error((j.error && j.error.message) || 'YouTube API error');
      err.code = reason === 'playlistNotFound' ? 'not_found' : 'api_error';
      throw err;
    }
    (j.items || []).forEach(it => {
      const id = it.contentDetails && it.contentDetails.videoId;
      if (id && !(it.status && it.status.privacyStatus === 'private')) ids.push(id);
    });
    pageToken = j.nextPageToken;
    if (!pageToken) break;
  }
  // Keep only tracks the owner allows to be embedded (many YouTube Music tracks are not).
  const playable = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const u = new URL('https://www.googleapis.com/youtube/v3/videos');
    u.searchParams.set('part', 'status');
    u.searchParams.set('id', chunk.join(','));
    u.searchParams.set('key', KEY());
    const r = await fetch(u);
    const j = await r.json();
    if (!r.ok) { playable.push(...chunk); continue; }
    (j.items || []).forEach(v => { if (v.status && v.status.embeddable) playable.push(v.id); });
  }
  return { videoIds: playable, total: ids.length, source: 'youtube-data-api' };
}

async function viaScrape(listId) {
  const r = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}&hl=en`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1; SOCS=CAI' }
  });
  const html = await r.text();
  let ids = [...html.matchAll(/"playlistVideoRenderer":\{"videoId":"([\w-]{11})"/g)].map(m => m[1]);
  if (!ids.length) ids = [...html.matchAll(/"videoId":"([\w-]{11})"/g)].map(m => m[1]);
  ids = [...new Set(ids)];
  return { videoIds: ids, total: ids.length, source: 'scrape' };
}

async function ytPlaylist(ctx) {
  const { req, res } = ctx;
  const listId = new URL(req.url, 'http://x').searchParams.get('list') || '';
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(listId)) return send(res, 400, { error: 'Invalid playlist id', videoIds: [] });
  // Auto-generated mixes/radios (RD…) and "Liked Music" (LM) cannot be listed by YouTube.
  if (/^(RD|LM)/.test(listId) && !/^RDCLAK/.test(listId)) {
    return send(res, 200, { videoIds: [], total: 0, source: 'none', error: 'mix_not_supported',
      message: 'Auto-generated mixes and Liked Music cannot be loaded. Save it as a normal public/unlisted playlist.' });
  }
  try {
    let out = null;
    if (KEY()) {
      try { out = await viaDataApi(listId); }
      catch (e) {
        if (e.code === 'not_found') return send(res, 200, { videoIds: [], total: 0, source: 'youtube-data-api', error: 'private_or_missing',
          message: 'Playlist not found. Make sure it is set to Public or Unlisted.' });
      }
    }
    if (!out || !out.videoIds.length) {
      const scraped = await viaScrape(listId);
      if (scraped.videoIds.length || !out) out = scraped;
    }
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (!out.videoIds.length) return send(res, 200, { ...out, error: 'empty',
      message: 'No playable tracks found. The playlist may be private, or its tracks may not allow embedding.' });
    return send(res, 200, out);
  } catch (err) {
    console.error('yt-playlist error:', err);
    return send(res, 502, { videoIds: [], error: 'lookup_failed', message: 'Could not reach YouTube. Try again.' });
  }
}

module.exports = { ytPlaylist };
