// Starts the app on an in-memory database with a seeded admin, for the browser test only.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'e'.repeat(40);
process.env.GOOGLE_CLIENT_ID = 'e2e.apps.googleusercontent.com';
delete process.env.MONGODB_URI;
const app = require('../server');
const { getDb } = require('../lib/db');
const sec = require('../lib/security');
(async () => {
  const db = await getDb();
  await db.collection('users').insertOne({
    _id: 'adminseed', email: 'admin@e2e.test', name: 'E2E Admin', role: 'admin', plusFeatures: {},
    passwordHash: await sec.hashPassword('admin-pass-123'), emailVerified: true, tokenVersion: 0, createdAt: new Date()
  });
  app.listen(3111, () => console.log('e2e server on 3111'));
})();
