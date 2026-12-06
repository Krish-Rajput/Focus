#!/usr/bin/env node
// Promote an existing account to admin (or demote with --remove).
//   node --env-file=.env scripts/make-admin.js you@example.com
// The person must have created an account first (sign up, or sign in with Google once).
const { getDb } = require('../lib/db');

(async () => {
  const args = process.argv.slice(2);
  const remove = args.includes('--remove');
  const email = (args.find(a => !a.startsWith('--')) || '').trim().toLowerCase();
  if (!email) { console.error('Usage: node --env-file=.env scripts/make-admin.js <email> [--remove]'); process.exit(1); }
  if (!process.env.MONGODB_URI) { console.error('MONGODB_URI is not set (put it in .env and run with --env-file=.env).'); process.exit(1); }

  const db = await getDb();
  const user = await db.collection('users').findOne({ email });
  if (!user) { console.error(`No account found for ${email}. Sign up (or sign in with Google) once first, then run this again.`); process.exit(1); }
  await db.collection('users').updateOne({ _id: user._id }, { $set: { role: remove ? 'user' : 'admin' } });
  console.log(`${email} is now ${remove ? 'a regular user' : 'an admin'}.`);
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
