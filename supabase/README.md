# Supabase

| File | What it does |
| --- | --- |
| `migrations/20261201000100_core_schema.sql` | Tables ported from the desktop `model.rs` / `server.rs`, plus `app_releases`, `update_policies`, `audit_log`, `device_rate_limits`. Every row has `school_id`. |
| `migrations/20261201000200_functions.sql` | PIN hashing (same as `crypto.rs`), day recompute (duplicates, lateness, auto-review), `ingest_record`, `review_record`, staff PIN create/reset, enrolment codes, `force_update`, rate limit. |
| `migrations/20261201000300_rls.sql` | RLS on every table, column-level grants (PIN hashes and device tokens are unreadable from the dashboard), BURSAR read-only. |
| `migrations/20261201000400_storage_audit.sql` | Private buckets `selfies`, `reference-photos`, `apks`, their policies, and audit triggers. |
| `seed.sql` | Oakdale school, staff OD-001..OD-010 (PINs 1001..1010), phone settings PIN 2468, holidays, three dashboard logins. |

## Applying

1. Apply the migrations in filename order.
2. Run `seed.sql` **once** afterwards (re-running is harmless, it skips existing rows).

The seeded dashboard logins (`owner@oakdale.test` / `owner123`, `head@oakdale.test` / `head123`,
`bursar@oakdale.test` / `bursar123`) are public knowledge because this repo is public. They are
flagged `must_change_password`; change them, and switch to real email addresses, before real use.

No gate QR code is seeded: the QR private key lives only in Vercel, so the first poster is
issued from the dashboard (Gate QR poster -> Regenerate) once the API is deployed.

## Who can do what

| | OWNER | HEAD_TEACHER | BURSAR | Phone (via API) |
| --- | --- | --- | --- | --- |
| Read own school | yes | yes | yes | only through `/api/v1` |
| Staff, phones, settings, holidays, review | yes | yes | no | - |
| Admin accounts, release signing certificate | yes | no | no | - |
| Other schools | no | no | no | no |

Phones never connect to Supabase. The Vercel API uses the secret key on the server only.

## Tests

```
cd supabase/tests
npm install
npm test
```

Runs the migrations and seed in an embedded Postgres (PGlite) on top of a small stand-in for
Supabase's `auth` and `storage` schemas (`supabase_stub.sql`, test-only), then checks the
ported desktop rules, RLS, column grants, storage policies and the update policy.
