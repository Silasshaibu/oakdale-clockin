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

## Status

Built in phases; see `supabase/README.md` for the database.
