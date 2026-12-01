# Oakdale Staff Clock-In v2

Offline-first staff attendance for Oakdale Nursery & Primary School: an Android app at the
gate, a web dashboard for the office, and update control so every phone can be moved to a
new version without losing records that haven't synced yet.

```
android/     Kotlin app (Jetpack Compose, Room + SQLCipher, WorkManager, CameraX)
web/         Next.js dashboard + /api/v1 phone API (Vercel, root directory web/)
supabase/    migrations, seed, RLS, storage buckets, database tests
.github/     CI: web-ci.yml, android-release.yml
docs/        setup, signing key, release process, guides
scripts/     check-secrets.mjs (pre-commit + CI secret guard)
```

## Secrets never go in this repo

The keystore, its passwords, the Supabase secret key, the QR signing private key and the
HMAC master secret live outside the repo (local files and Vercel / GitHub Actions secrets).
After cloning, turn on the pre-commit guard once:

```
git config core.hooksPath .githooks
```

CI runs the same check on every push (`node scripts/check-secrets.mjs --all`).

## Run the office dashboard

Use Node 24. From `web/`, run `npm ci`, copy `.env.example` to `.env.local` and set the
Supabase credentials and QR signing key for your deployment. Run `npm run dev` and
open the local URL. The database requires the migrations in `supabase/migrations/` in
filename order. Sign in with a school admin account. Seeded admins must choose a new password.

On Releases, the owner pins the release signing certificate SHA-256 and public GitHub
repository. Editors can select a GitHub release APK or paste its asset URL. The server
checks the package, version, signature, contents and certificate before publishing.
The verifier supports Oakdale’s single RSA signer with Android v2 and optional v3 signatures.
Requiring an update is a separate action with a grace deadline.

## Local verification

In `supabase/tests/`, run `npm ci` and `npm test` for the database tests. In `web/`,
run `npm test` and `npm run build`, then `node tests/office-browser.mjs` for the office
browser workflows. The browser suite uses an isolated Chrome profile and loopback fixture
services. For Playwright-managed Chromium, install it with `npx playwright install chromium`
and set `OAKDALE_BROWSER_CHANNEL=chromium`. After the web build, run
`node phone-api.mjs` from `supabase/tests/` for the phone HTTP regression suite.
