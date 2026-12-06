const { MongoClient } = require('mongodb');
const { MemDb } = require('./memdb');

const isProd = () => process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';

let dbPromise = null;
let mode = null;

async function ensureIndexes(db) {
  await db.collection('users').createIndex({ email: 1 }, { unique: true });
  await db.collection('users').createIndex({ googleId: 1 }, { unique: true, sparse: true });
  await db.collection('rate_limits').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection('audit').createIndex({ ts: -1 });
}

async function connect() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    if (isProd()) {
      const err = new Error('MONGODB_URI is not set. Add it in your hosting environment variables.');
      err.code = 'NOT_CONFIGURED';
      throw err;
    }
    console.warn('[flocus] MONGODB_URI not set — using a temporary in-memory database (development only, data is lost on restart).');
    mode = 'memory-dev';
    const db = new MemDb();
    await ensureIndexes(db);
    return db;
  }
  const client = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 5000 });
  await client.connect();
  mode = 'mongodb';
  const db = client.db(process.env.MONGODB_DB || 'flocus');
  await ensureIndexes(db);
  return db;
}

function getDb() {
  if (!dbPromise) dbPromise = connect().catch(e => { dbPromise = null; throw e; });
  return dbPromise;
}

// test helper
function _resetForTests() { dbPromise = null; mode = null; }

module.exports = { getDb, isProd, storageMode: () => mode, _resetForTests };
