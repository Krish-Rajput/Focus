# Flocus — accounts, admin-controlled features, Vercel-ready

Sign in with **email + password** or **Google**. Only an **admin** decides which Plus features each person gets.
Everything that matters (accounts, passwords, feature grants) lives on the server in MongoDB — nothing trusts the browser.

## How it works
- Passwords are hashed with scrypt; login cookies are signed, `HttpOnly`, `Secure`, `SameSite=Lax`.
- Google ID tokens are verified on the server (signature, audience, verified email).
- Every `/api/admin/*` call re-checks the admin role in the database. Users cannot grant themselves anything.
- Each user's tasks/settings/notes sync to their account (works across devices). Visitors who aren't signed in get the free tier, stored only on their device.
- Login attempts are rate-limited; disabling a user or changing a password signs them out everywhere.

> **Full step-by-step instructions: see `SETUP-GUIDE.md`.**

## Setup (production)
1. **MongoDB Atlas**: create a free cluster, a database user, allow network access `0.0.0.0/0` (Vercel has no fixed IPs), copy the connection string → `MONGODB_URI`.
2. **SESSION_SECRET**: run `openssl rand -hex 32` and paste the result.
3. **Google sign-in** (optional but recommended for the admin): Google Cloud Console → APIs & Services → Credentials → *Create OAuth client ID* → *Web application*. Under **Authorized JavaScript origins** add your site (e.g. `https://focus-ten-henna.vercel.app` and your custom domain; `http://localhost:3000` for local testing). Copy the Client ID → `GOOGLE_CLIENT_ID`. Also fill in the OAuth consent screen and publish it (otherwise only test users can sign in).
4. **ADMIN_EMAILS**: your Google email. The first time you sign in with Google you become admin.
   No Google? Sign up normally, then run `npm run make-admin -- you@example.com` (with `.env` filled in).
5. **YOUTUBE_API_KEY** (optional): enable *YouTube Data API v3* in Google Cloud and create an API key.
6. In **Vercel → Settings → Environment Variables** add all of the above, then **redeploy**.

## Using it
- Admin: click **Admin Panel** → pick users → toggle features (changes apply to them within a minute, no re-login).
  You can also create accounts (a one-time temporary password is shown), reset passwords, disable, promote/demote and delete users. Every change is in the audit log.
- Users: sign up / sign in from the header; change their password in Settings → Account.

## Local development
```bash
npm install
npm start      # http://localhost:3000  (without MONGODB_URI it uses a temporary in-memory database)
npm test       # 18 backend security tests
```
