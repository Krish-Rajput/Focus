# Flocus — Complete Setup Guide (step by step)

This guide takes you from "new code on my laptop" to "live site where people sign in and only I decide their features".
Allow about 30–45 minutes. Do the parts in order. Tick each box as you go.

**You will use 4 free services:** GitHub (you already have it), Vercel (you already have it), MongoDB Atlas (database), Google Cloud (Google sign-in).

---

## PART 0 — What changed (30-second version)

- The old app had fake demo accounts and the "admin password" was written in the page itself. Anyone could make themselves admin. That is **gone**.
- Now: real accounts stored in MongoDB, passwords hashed, Google sign-in verified by the server, and **only an admin** can change anyone's features.
- The old demo users (Alex, Maya, `admin@flocus.app` …) **no longer exist**. You will create your own admin in Part 6.

---

## PART 1 — Put the new code in your GitHub repo

You need **Git** and **Node.js 20 or newer** installed (check with `node -v` and `git --version`).

1. Unzip `flocus-clone-v2.zip`. You get a folder called `flocus-clone`.
2. Open a terminal and go to your existing repo folder (the one connected to Vercel), for example:
   ```bash
   cd path/to/focus
   ```
3. Delete the old files in that folder **except** the hidden `.git` folder, then copy everything from the unzipped `flocus-clone` folder into it.
   (Simplest on Windows: open the repo folder, select everything except `.git`, delete; then paste the new files in.)
4. Make sure a file named `.env` is **never** committed (the included `.gitignore` already blocks it).
5. Install and run the tests once to make sure all is well:
   ```bash
   npm install
   npm test
   ```
   You should see `# pass 18` and `# fail 0`.
6. Commit and push (Vercel will start a build — it will not fully work until Part 5, that's expected):
   ```bash
   git add .
   git commit -m "Add real accounts, Google sign-in and admin-controlled features"
   git push
   ```

---

## PART 2 — Database: MongoDB Atlas (free)

1. Go to https://www.mongodb.com/cloud/atlas/register and create an account.
2. Click **Create** → choose the free **M0** cluster → pick any provider/region close to your users (for India, **Mumbai** if offered) → **Create Deployment**.
3. When asked to create a database user:
   - Username: `flocus`
   - Password: click **Autogenerate Secure Password** and **copy it somewhere safe**.
     (Letters and numbers only is easiest. If it contains symbols like `@ : / ?`, you must URL-encode them in the connection string.)
   - Click **Create Database User**.
4. Left menu → **Network Access** → **Add IP Address** → **Allow Access From Anywhere** (`0.0.0.0/0`) → **Confirm**.
   (Vercel does not have a fixed IP address, so this is required. Your database is still protected by the username and password.)
5. Left menu → **Database** → your cluster → **Connect** → **Drivers** → copy the connection string. It looks like:
   ```
   mongodb+srv://flocus:<password>@cluster0.abcde.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0
   ```
6. Replace `<password>` (including the `<` `>`) with the password you saved. **This whole string is your `MONGODB_URI`.** Keep it secret.

The app creates its own collections and indexes automatically. You do not need to create anything else.

---

## PART 3 — Session secret (a random password for login cookies)

Run this in a terminal and copy the long result:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
This is your `SESSION_SECRET`. Keep it secret. If you ever change it, everyone is signed out once (that is fine).

---

## PART 4 — Google sign-in (Google Cloud)

1. Go to https://console.cloud.google.com/ and sign in.
2. Top bar → project picker → **New Project** → name it `Flocus` → **Create**. Make sure it is selected.
3. Menu → **APIs & Services** → **OAuth consent screen** (may be called **Google Auth Platform**):
   - User type: **External** → Create/Get started.
   - App name: `Flocus`. User support email: your email. Developer contact email: your email.
   - Save through the steps (default scopes `email`, `profile`, `openid` are fine — no extra review needed).
   - **Publish the app** (button "Publish app" / set status to **In production**).
     ⚠ If you skip this, only people you add as "test users" can sign in with Google.
4. Menu → **APIs & Services** → **Credentials** → **Create credentials** → **OAuth client ID**.
   - Application type: **Web application**. Name: `Flocus web`.
   - **Authorized JavaScript origins** → **Add URI**, add each address people will use, exactly (no trailing slash, no path):
     - `https://focus-ten-henna.vercel.app`
     - your custom domain if you have one, e.g. `https://yourname.com`
     - `http://localhost:3000` (only if you will test on your computer)
   - **Authorized redirect URIs**: leave empty (not needed).
   - **Create**.
5. Copy the **Client ID** (ends in `.apps.googleusercontent.com`). This is your `GOOGLE_CLIENT_ID`.
   You do **not** need the Client Secret.

> Vercel "preview" deployments have different URLs. Google sign-in only works on addresses you added in step 4.

---

## PART 5 — Optional: YouTube API key (more reliable music playlists)

1. Same Google Cloud project → **APIs & Services** → **Library** → search **YouTube Data API v3** → **Enable**.
2. **Credentials** → **Create credentials** → **API key** → copy it.
3. Click the key → **API restrictions** → **Restrict key** → tick only **YouTube Data API v3** → Save.
   This is your `YOUTUBE_API_KEY`. (Skipping it still works but YouTube may block the fallback lookup.)

---

## PART 6 — Give Vercel the settings and redeploy

1. Open https://vercel.com → your project → **Settings** → **Environment Variables**.
2. Add these one by one (**Key**, **Value**), leaving all environments ticked (Production, Preview, Development):

   | Key | Value |
   |---|---|
   | `MONGODB_URI` | the connection string from Part 2 |
   | `MONGODB_DB` | `flocus` |
   | `SESSION_SECRET` | the random string from Part 3 |
   | `GOOGLE_CLIENT_ID` | the Client ID from Part 4 |
   | `ADMIN_EMAILS` | **your own Google email**, e.g. `krish@gmail.com` (several allowed, comma separated) |
   | `YOUTUBE_API_KEY` | from Part 5 (optional) |

3. Go to **Deployments** → open the latest one → **⋯** → **Redeploy** (environment variables only apply to new deployments).
4. Wait for the green "Ready". Visit `https://focus-ten-henna.vercel.app/api/health` — you should see:
   ```json
   {"ok":true,"storage":"mongodb"}
   ```
   If you see an error instead, jump to **Troubleshooting** at the bottom.

---

## PART 7 — Create your admin account

**Option A (recommended): Google.**
1. Open your site → click **Sign In** → **Continue with Google** → use the Google account whose email you put in `ADMIN_EMAILS`.
2. You should see an orange **Admin Panel** button at the top-left. 🎉

**Option B: email + password** (if you don't want Google for the admin)
1. On your site, create a normal account (**Sign In → Create Account**) with your email. (Do **not** put this email in `ADMIN_EMAILS`.)
2. On your computer, in the project folder, create a file named `.env` containing your `MONGODB_URI=...` line, then run:
   ```bash
   npm run make-admin -- you@example.com
   ```
3. Refresh the site — the **Admin Panel** button appears.

> Why can't an admin email just sign up with a password? Because nobody has proven they own that email address yet, so a stranger could register it first. Google proves ownership; the command above needs your database password, which only you have.

---

## PART 8 — Running your site as admin

Click **Admin Panel**:

- **Give features to people:** tick one or more users on the left → click a feature on the right to switch it ON/OFF, or use **Grant Full Plus** / **Revoke All**. The person sees the change within about a minute (or at their next page load) — no need to sign in again. Admins always have every feature.
- **Add someone yourself:** type name + email → **+**. A **temporary password** is shown **once** — send it to them privately. They are asked to choose their own password when they sign in. (They can also just use Google with the same email.)
- **Forgot password:** find the user → **Reset password** → send the new temporary password. This also signs them out everywhere.
- **Disable** blocks sign-in immediately and signs the person out. **Delete** removes the account and its saved data permanently.
- **Make admin / Remove admin:** gives or takes away admin rights (you cannot change your own, so you can't lock yourself out).
- **Audit log** (bottom right) records every admin action.
- **Sound Sources** and **Theme Tray** tabs: what you set here is shown to **all** users.

### What your users do
- Sign up with email + password, or **Continue with Google**.
- Their tasks, notes, timer and theme settings are saved to their account and follow them to other devices.
- Without signing in, people can still use the free version on their own device.
- Password: **Settings → Account → Change password**.

---

## PART 9 — Test it like a real user (10 minutes)

1. Open your site in a **private/incognito window**. Click **Sign In → Create Account** and register a test user.
2. Confirm the test user has the **Free** badge and the Notepad is locked 🔒.
3. In your normal window (admin), open **Admin Panel**, tick the test user, switch **Notepad** ON.
4. In the incognito window wait up to a minute (or refresh): Notepad is now unlocked and the badge says **Custom**.
5. In the admin panel click **Disable** on the test user → in incognito they are signed out and cannot sign back in. Then **Delete** the test user.
6. Try **Continue with Google** with a second Google account to confirm Google works for normal users.

---

## PART 10 — Run it on your own computer (optional)

```bash
npm install
cp .env.example .env     # then open .env and fill in values
npm start                # http://localhost:3000
```
- Without `MONGODB_URI`, a temporary in-memory database is used (all data disappears when you stop the server). Good for trying things out.
- For Google sign-in locally, `http://localhost:3000` must be listed in Part 4 step 4.
- Run the tests any time with `npm test`.

---

## TROUBLESHOOTING

| What you see | Why / fix |
|---|---|
| `/api/health` shows `"error":"Server is not configured yet"` | `MONGODB_URI` or `SESSION_SECRET` is missing/too short (needs 32+ characters) in Vercel, or you didn't **Redeploy** after adding them. |
| `/api/health` is slow then fails / site says "Something went wrong" | Atlas can't be reached. Part 2 step 4 (Network Access `0.0.0.0/0`), or the password in `MONGODB_URI` is wrong / contains unencoded symbols. |
| No Google button in the sign-in box | `GOOGLE_CLIENT_ID` missing in Vercel (or not redeployed). |
| Google popup says **"origin_mismatch"** / "invalid origin" | The exact site address isn't in **Authorized JavaScript origins** (Part 4 step 4). Remember `https://` and no trailing slash; preview URLs differ from your main URL. |
| Google says "Access blocked / app not verified" for some people | Consent screen still in **Testing**. Publish it (Part 4 step 3). |
| "Your Google account email is not verified" | Use a normal Google account; Workspace accounts without a verified email are rejected. |
| I signed in with Google but I'm not admin | Your Google email isn't in `ADMIN_EMAILS` (check spelling, comma separated, no spaces issues), or you signed in **before** adding it — add it, redeploy, then sign out/in. Or use the `make-admin` command. |
| Old demo logins (`admin@flocus.app`, Alex…) don't work | They were removed on purpose. Create your own admin (Part 7). |
| "Too many attempts" | Rate limit: wait 15 minutes. It protects against password guessing. |
| "This account uses Google sign-in" | That person registered through Google; they should press **Continue with Google**. |
| After someone who registered with a password later uses Google | Their old password is intentionally removed (it proves they own the email and blocks anyone who pre-registered it). They use Google from then on, or set a new password in Settings → Account. |
| Custom music playlist doesn't play | The user needs **Custom Music Playlists** from the admin. The playlist must be **Public or Unlisted**; mixes and "Liked Music" can't be loaded; some tracks forbid embedding and are skipped. Adding `YOUTUBE_API_KEY` helps a lot. |
| Admin file upload fails | Vercel limits a request to ~4.5 MB. Use smaller files, or paste a link instead. |
| Sounds/themes you set up on the OLD version are gone | They were stored in the old unprotected shared state and are not trusted/imported. Re-add them once in **Admin Panel → Sound Sources / Theme Tray** (they then apply to everyone). |

---

## SECURITY CHECKLIST

- [ ] `.env` is not in GitHub (never commit secrets). If you ever pasted a secret publicly, change it (new Atlas password, new `SESSION_SECRET`, new API key).
- [ ] Only your own email(s) are in `ADMIN_EMAILS`.
- [ ] Atlas: keep the database user's password strong; in Atlas **Backup** (paid) or periodically **Export** if the data matters.
- [ ] Use your admin account only on devices you trust; sign out on shared computers (Settings → Account → Sign out).
- [ ] Be aware: feature locks inside the web page itself (e.g. themes, timer styles) are enforced by the browser code; a technically skilled person could unlock those *for themselves only* with developer tools. What each person is *allowed* is stored and decided on the server, and the music-playlist lookup is enforced on the server.

---

## Where things live (for developers)

| Path | Purpose |
|---|---|
| `api/index.js` | Single entry point; route table with access rules (`public` / `user` / `admin` / `plus_music`) |
| `lib/auth.js` | sign-up, login, Google, logout, change password |
| `lib/admin.js` | user management + feature grants + audit log |
| `lib/security.js` | password hashing, signed cookies, rate limits, CSRF checks |
| `lib/features.js` | the list of grantable feature keys (keep in sync with `PLUS_FEATURES` in `public/index.html`) |
| `lib/content.js` | admin-curated config/media and each user's synced data |
| `scripts/make-admin.js` | promote/demote an account from the command line |
| `test/auth.test.js` | 18 automated security tests (`npm test`) |
