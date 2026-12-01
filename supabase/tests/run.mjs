// Applies supabase/migrations/*.sql and seed.sql to an embedded Postgres (PGlite)
// on top of a small Supabase stand-in, then checks the ported desktop rules
// (server.rs tests), row level security and column grants.
//   cd supabase/tests && npm install && npm test

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const OWNER = "0dadc0de-0000-4000-8000-000000000001";
const HEAD = "0dadc0de-0000-4000-8000-000000000002";
const BURSAR = "0dadc0de-0000-4000-8000-000000000003";
const OTHER_OWNER = "0dadc0de-0000-4000-8000-0000000000f1";

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${e.message}`);
  }
}
function eq(actual, expected, msg = "") {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg} expected ${b}, got ${a}`);
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function rejects(promise, pattern, msg) {
  try {
    await promise;
  } catch (e) {
    if (pattern && !pattern.test(e.message)) throw new Error(`${msg}: wrong error "${e.message}"`);
    return;
  }
  throw new Error(`${msg}: expected an error`);
}

// Same algorithm as crypto.rs hash_pin: HMAC(salt, pin), then 4000 x HMAC(salt, h).
function hashPin(pin, saltHex) {
  const salt = Buffer.from(saltHex, "hex");
  let h = createHmac("sha256", salt).update(pin, "utf8").digest();
  for (let i = 0; i < 4000; i++) h = createHmac("sha256", salt).update(h).digest();
  return h.toString("hex");
}

const db = new PGlite({ extensions: { pgcrypto } });

async function asUser(uid, fn, role = "authenticated") {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];

// local Lagos wall time (UTC+1) -> ISO UTC
const at = (day, h, m) => new Date(Date.UTC(2026, 2, day, h - 1, m)).toISOString();

async function ingest(deviceId, staffId, ev, iso, flags = [], uuid = randomUUID()) {
  const payload = {
    client_uuid: uuid, school_id: 1, staff_id: staffId, device_uuid: "dev-1", event_type: ev,
    device_wall_time: iso, gnss_time: iso, elapsed_realtime_ms: 5000, boot_count: 1,
    lat: 7.3775, lng: 3.947, accuracy_m: 6, is_mock_location: false,
    selfie_sha256: "ab".repeat(32), qr_payload_id: 1, created_offline_at: iso, hmac: "h-" + uuid,
  };
  const r = await one(
    `select public.ingest_record($1, $2::jsonb, $3::timestamptz, 'GNSS', 3.0, $4::jsonb, 10000) as r`,
    [deviceId, JSON.stringify(payload), iso, JSON.stringify(flags)],
  );
  return { uuid, ...r.r };
}
const rec = (uuid) =>
  one(
    `select r.*, coalesce((select array_agg(code::text order by f.id) from attendance_flags f where f.record_id = r.id), '{}') as flags
     from attendance_records r where client_uuid = $1`,
    [uuid],
  );

console.log("Applying stub, migrations and seed...");
await db.exec(readFileSync(join(here, "supabase_stub.sql"), "utf8"));
const migrations = readdirSync(join(root, "migrations")).filter((f) => f.endsWith(".sql")).sort();
for (const f of migrations) {
  try {
    await db.exec(readFileSync(join(root, "migrations", f), "utf8"));
    console.log(`  applied ${f}`);
  } catch (e) {
    console.error(`  migration ${f} failed: ${e.message}`);
    process.exit(1);
  }
}
await db.exec(readFileSync(join(root, "seed.sql"), "utf8"));
await db.exec(readFileSync(join(root, "seed.sql"), "utf8")); // re-running must be harmless
console.log("  applied seed.sql (twice)\n");

// A phone owned by staff 2 (Musa) and a second school with its own owner.
await db.exec(`
  insert into devices (id, school_id, device_uuid, label, owner_staff_id, token_hash)
    overriding system value values (1, 1, 'dev-1', 'Mr. Musa''s phone', 2, 'tokenhash1');
  insert into schools (id, name, geofence_lat, geofence_lng) overriding system value values (2, 'Other School', 6.5, 3.3);
  insert into staff (school_id, staff_code, full_name, pin_hash, pin_salt) values (2, 'X-001', 'Other Person', 'x', 'y');
  insert into auth.users (id, email) values ('${OTHER_OWNER}', 'o@other.test');
  insert into admins (school_id, user_id, name, email, role) values (2, '${OTHER_OWNER}', 'Other Owner', 'o@other.test', 'OWNER');
`);

console.log("Seed");
await test("10 staff, 3 admins, 12 holidays, update policy, phone PIN", async () => {
  eq((await one(`select count(*)::int n from staff where school_id = 1`)).n, 10);
  eq((await one(`select count(*)::int n from admins where school_id = 1 and must_change_password`)).n, 3);
  eq((await one(`select count(*)::int n from holidays where school_id = 1`)).n, 12);
  eq((await one(`select count(*)::int n from update_policies where school_id = 1`)).n, 1);
  const s = await one(`select device_admin_pin_hash h, device_admin_pin_salt s from schools where id = 1`);
  eq(s.h, hashPin("2468", s.s), "phone settings PIN");
});
await test("staff PINs 1001..1010 hash exactly like crypto.rs, each with its own salt", async () => {
  const rows = await q(`select id, staff_code, pin_hash, pin_salt from staff where school_id = 1 order by id`);
  rows.forEach((r, i) => {
    eq(r.staff_code, `OD-${String(i + 1).padStart(3, "0")}`);
    eq(r.pin_hash, hashPin(String(1001 + i), r.pin_salt), r.staff_code);
  });
  eq(new Set(rows.map((r) => r.pin_salt)).size, 10, "distinct salts");
});
await test("seeded logins exist in auth with bcrypt passwords", async () => {
  const r = await one(
    `select count(*)::int n from auth.users where email = 'owner@oakdale.test'
       and encrypted_password = extensions.crypt('owner123', encrypted_password)`,
  );
  eq(r.n, 1);
});

console.log("\nDay rules (server.rs recompute_day)");
await test("earliest IN counts, later IN is a DUPLICATE; clean records auto-approve", async () => {
  const a = await ingest(1, 2, "IN", at(6, 7, 50));
  const b = await ingest(1, 2, "IN", at(6, 7, 40));
  const ra = await rec(a.uuid);
  const rb = await rec(b.uuid);
  eq([ra.counts, ra.flags, ra.review_status], [false, ["DUPLICATE"], "PENDING"]);
  eq([rb.counts, rb.flags, rb.review_status, rb.reviewed_by], [true, [], "APPROVED", "auto"]);
});
await test("latest OUT counts", async () => {
  const a = await ingest(1, 2, "OUT", at(6, 14, 40));
  const b = await ingest(1, 2, "OUT", at(6, 15, 10));
  eq((await rec(a.uuid)).flags, ["DUPLICATE"]);
  eq((await rec(b.uuid)).counts, true);
});
await test("lateness: grace 10 min, minutes counted from 07:45", async () => {
  const cases = [
    [3, 7, 44, false, 0],
    [4, 7, 55, false, 0],
    [5, 7, 56, true, 11],
    [9, 8, 5, true, 20],
  ];
  for (const [day, h, m, late, mins] of cases) {
    const r = await rec((await ingest(1, 3, "IN", at(day, h, m))).uuid);
    eq([r.is_late, r.late_minutes], [late, mins], `${h}:${m}`);
  }
});
await test("flags from the phone are stored and send the record to review", async () => {
  const r = await ingest(1, 4, "IN", at(10, 7, 30), [{ code: "BORROWED_DEVICE", detail: "x" }]);
  eq(r.flags, ["BORROWED_DEVICE"]);
  eq((await rec(r.uuid)).review_status, "PENDING");
});
await test("weekend and holiday get NON_WORKING_DAY", async () => {
  eq((await ingest(1, 5, "IN", at(7, 9, 0))).flags, ["NON_WORKING_DAY"], "Saturday 7 March");
  await db.exec(`insert into holidays (school_id, date, label) values (1, '2026-03-11', 'Test holiday')`);
  eq((await ingest(1, 5, "IN", at(11, 7, 30))).flags, ["NON_WORKING_DAY"], "holiday");
});
await test("same client_uuid is stored once (idempotent)", async () => {
  const uuid = randomUUID();
  eq((await ingest(1, 6, "IN", at(12, 7, 30), [], uuid)).status, "inserted");
  eq((await ingest(1, 6, "IN", at(12, 7, 30), [], uuid)).status, "exists");
  eq((await one(`select count(*)::int n from attendance_records where client_uuid = $1`, [uuid])).n, 1);
});
await test("unknown staff for the school is refused", async () => {
  await rejects(ingest(1, 11, "IN", at(12, 7, 30)), /foreign key/, "staff of school 2 on school 1 phone");
});

console.log("\nReview (dashboard)");
await test("rejecting the counted IN promotes the next one and clears its DUPLICATE", async () => {
  const early = await ingest(1, 7, "IN", at(13, 7, 30));
  const later = await ingest(1, 7, "IN", at(13, 8, 0));
  const id = (await rec(early.uuid)).id;
  await asUser(HEAD, () => q(`select review_record($1, false, '  wrong person  ')`, [id]));
  const e = await rec(early.uuid);
  const l = await rec(later.uuid);
  eq([e.review_status, e.counts, e.notes, e.reviewed_by], ["REJECTED", false, "wrong person", "Adaeze Okafor"]);
  eq([l.counts, l.flags, l.review_status, l.is_late, l.late_minutes], [true, [], "APPROVED", true, 15]);
  const log = await one(`select actor_type, actor_label from audit_log where action = 'record.reject' and target_id = $1`, [String(id)]);
  eq([log.actor_type, log.actor_label], ["ADMIN", "Adaeze Okafor"]);
});
await test("bursar cannot review", async () => {
  const r = await ingest(1, 8, "IN", at(13, 7, 30), [{ code: "NO_GPS_FIX", detail: "" }]);
  const id = (await rec(r.uuid)).id;
  await rejects(asUser(BURSAR, () => q(`select review_record($1, true, '')`, [id])), /only view reports/, "bursar review");
});
await test("changing resumption time recomputes lateness", async () => {
  const r = await ingest(1, 9, "IN", at(16, 7, 58));
  eq((await rec(r.uuid)).is_late, true);
  await asUser(HEAD, () => q(`update schools set resumption_time = '08:00' where id = 1`));
  eq((await rec(r.uuid)).is_late, false);
  await asUser(HEAD, () => q(`update schools set resumption_time = '07:45' where id = 1`));
  eq((await rec(r.uuid)).late_minutes, 13);
});

console.log("\nRow level security and grants");
await test("anonymous visitors see nothing", async () => {
  await rejects(asUser(null, () => q(`select * from staff`), "anon"), /permission denied/, "anon select");
});
await test("every role reads its own school only", async () => {
  for (const uid of [OWNER, HEAD, BURSAR]) {
    eq((await asUser(uid, () => one(`select count(*)::int n, min(school_id)::int s from staff`))), { n: 10, s: 1 });
  }
  eq(await asUser(OTHER_OWNER, () => one(`select count(*)::int n from staff`)), { n: 1 });
  eq(await asUser(OTHER_OWNER, () => one(`select count(*)::int n from attendance_records`)), { n: 0 });
  eq(await asUser(OTHER_OWNER, () => one(`select count(*)::int n from schools`)), { n: 1 });
});
await test("PIN hashes and device tokens are not readable", async () => {
  await rejects(asUser(HEAD, () => q(`select pin_hash from staff`)), /permission denied/, "pin_hash");
  await rejects(asUser(OWNER, () => q(`select token_hash from devices`)), /permission denied/, "token_hash");
  await rejects(asUser(OWNER, () => q(`select device_admin_pin_hash from schools`)), /permission denied/, "admin pin");
});
await test("bursar is read-only; head teacher can edit", async () => {
  const b = await asUser(BURSAR, () => db.query(`update staff set role = 'x' where id = 3`));
  eq(b.affectedRows, 0, "bursar update");
  await rejects(asUser(BURSAR, () => q(`insert into holidays (school_id, date) values (1, '2026-04-01')`)), /row-level security/, "bursar insert");
  const h = await asUser(HEAD, () => db.query(`update staff set role = 'Primary 6 Teacher' where id = 3`));
  eq(h.affectedRows, 1, "head update");
  const o = await asUser(OTHER_OWNER, () => db.query(`update staff set role = 'x' where id = 3`));
  eq(o.affectedRows, 0, "other school update");
});
await test("API-only functions are closed to dashboard sessions", async () => {
  await rejects(asUser(OWNER, () => q(`select consume_enrol_code('ENR-AAAA-AAAA')`)), /permission denied/, "consume");
  await rejects(asUser(OWNER, () => q(`select device_rate_hit(1, 10, 60)`)), /permission denied/, "rate");
});
await test("staff PIN create / reset return a PIN once and store only its hash", async () => {
  const c = await asUser(HEAD, () => one(`select * from create_staff('od-011', 'New Teacher', 'Primary 6 Teacher', '')`));
  ok(/^\d{4}$/.test(c.pin), "4-digit PIN");
  let s = await one(`select staff_code, pin_hash, pin_salt from staff where id = $1`, [c.staff_id]);
  eq(s.staff_code, "OD-011");
  eq(s.pin_hash, hashPin(c.pin, s.pin_salt));
  const pin = (await asUser(OWNER, () => one(`select reset_staff_pin($1) p`, [c.staff_id]))).p;
  s = await one(`select pin_hash, pin_salt from staff where id = $1`, [c.staff_id]);
  eq(s.pin_hash, hashPin(pin, s.pin_salt));
  await rejects(asUser(BURSAR, () => q(`select reset_staff_pin(1)`)), /only view reports/, "bursar reset");
  await rejects(asUser(OTHER_OWNER, () => q(`select reset_staff_pin(1)`)), /only view reports/, "other school reset");
  const log = await one(`select details from audit_log where action = 'staff.update' and target_id = $1 order by id desc limit 1`, [String(c.staff_id)]);
  eq(log.details, { pin_hash: "changed" }, "audit hides the hash");
});
await test("phone settings PIN must be 4-6 digits", async () => {
  await rejects(asUser(HEAD, () => q(`select set_phone_settings_pin('12')`)), /4 to 6 digits/, "short PIN");
  await asUser(HEAD, () => q(`select set_phone_settings_pin('97531')`));
  const s = await one(`select device_admin_pin_hash h, device_admin_pin_salt s from schools where id = 1`);
  eq(s.h, hashPin("97531", s.s));
});
await test("enrolment code: one-time, 10 minutes", async () => {
  const c = await asUser(HEAD, () => one(`select (issue_enrol_code()).*`));
  ok(/^ENR-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(c.code), c.code);
  const mins = (new Date(c.expires_at) - new Date(c.created_at)) / 60000;
  eq(Math.round(mins), 10);
  eq((await one(`select consume_enrol_code($1) r`, [c.code.toLowerCase()])).r.ok, true);
  eq((await one(`select consume_enrol_code($1) r`, [c.code])).r.error, "That enrolment code was already used.");
  await db.exec(`insert into enrol_codes (code, school_id, expires_at) values ('ENR-OLDX-CODE', 1, now() - interval '1 minute')`);
  eq((await one(`select consume_enrol_code('ENR-OLDX-CODE') r`)).r.error, "That enrolment code has expired. Make a new one.");
  await rejects(asUser(BURSAR, () => q(`select issue_enrol_code()`)), /only view reports/, "bursar code");
});
await test("update policy: force update sets the grace deadline; only the owner changes the certificate", async () => {
  const cert = "c".repeat(64);
  const repo = "https://github.com/oakdale/example";
  await asUser(OWNER, () => q("select office_release_settings($1,$2)",[cert,repo]));
  await rejects(asUser(HEAD, () => q("select office_release_settings($1,$2)",[cert,repo])), /Only the owner/, "certificate settings");
  await rejects(asUser(OWNER, () => q("select office_force_version(10001,5)")), /verified published/, "no release");
  await q("update admins set must_change_password=false where user_id=$1",[OWNER]);
  const publish=(certArg,actor=OWNER)=>q("select office_publish($1,1,10001,'1.0.1',$2,$3,1024,$4,'Notes',$5)",[actor,repo+"/releases/download/v1/a.apk","a".repeat(64),certArg,repo]);
  await rejects(publish("b".repeat(64)),/policy changed/,"certificate mismatch");
  await rejects(publish(cert,BURSAR),/Editor access/,"read-only publisher");
  await publish(cert);
  await rejects(publish(cert),/not newer/,"replayed publication");
  await rejects(
    asUser(HEAD, () => q(`update update_policies set min_version_code = 10002 where school_id = 1`)),
    /permission denied/,
    "min above latest",
  );
  const r = await asUser(HEAD, () => one(`select office_force_version(10001,5) r`));
  eq([r.r.min_version_code, r.r.phones_below], [10001, 1]);
  const p = await one(`select min_version_set_at, block_after, grace_days from update_policies where school_id = 1`);
  eq(Math.round((new Date(p.block_after) - new Date(p.min_version_set_at)) / 86400000), 5);
  await rejects(
    asUser(HEAD, () => q(`update update_policies set signing_cert_sha256 = $1 where school_id = 1`, ["d".repeat(64)])),
    /permission denied/,
    "head changes cert",
  );
  const log = await one(`select count(*)::int n from audit_log where target_type = 'update_policies' and actor_type = 'ADMIN'`);
  ok(log.n >= 2, "policy changes are audited");
});
await test("a school always keeps an active owner", async () => {
  await rejects(asUser(OWNER, () => q(`update admins set active = false where user_id = $1`, [OWNER])), /at least one active owner/, "last owner");
  await rejects(asUser(HEAD, () => q(`update admins set role = 'OWNER' where user_id = $1`, [HEAD])), /Only the owner/, "self-promotion");
  const r = await asUser(BURSAR, () => db.query(`update admins set must_change_password = false where user_id = $1`, [BURSAR]));
  eq(r.affectedRows, 1, "anyone may clear their own password flag");
});
await test("storage: reference photos only inside the school's own folder", async () => {
  await asUser(HEAD, () => q(`insert into storage.objects (bucket_id, name) values ('reference-photos', '1/3.jpg')`));
  await rejects(
    asUser(HEAD, () => q(`insert into storage.objects (bucket_id, name) values ('reference-photos', '2/3.jpg')`)),
    /row-level security/,
    "other school folder",
  );
  await rejects(
    asUser(BURSAR, () => q(`insert into storage.objects (bucket_id, name) values ('reference-photos', '1/4.jpg')`)),
    /row-level security/,
    "bursar upload",
  );
  await db.exec(`insert into storage.objects (bucket_id, name) values ('selfies', '1/2026-03/a.jpg'), ('selfies', '2/2026-03/b.jpg'), ('apks', '1/10001/x.apk')`);
  eq(await asUser(BURSAR, () => one(`select count(*)::int n from storage.objects where bucket_id = 'selfies'`)), { n: 1 });
  eq(await asUser(OWNER, () => one(`select count(*)::int n from storage.objects where bucket_id = 'apks'`)), { n: 0 });
});
await test("per-device rate limit", async () => {
  const hits = [];
  for (let i = 0; i < 4; i++) hits.push((await one(`select device_rate_hit(1, 3, 60) ok`)).ok);
  eq(hits, [true, true, true, false]);
});

await test("phone status only returns the authenticated school's staff and release", async () => {
  const call = async (args) => (await asUser(null, () => one(
    "select public.phone_status($1, $2, $3, $4, $5, $6, $7) as body", args), "service_role")).body;
  const bootstrap = ["tokenhash1", 10000, "bootstrap", null, null, null, null];
  eq((await call(["wrong", ...bootstrap.slice(1)])).error, "unauthorized");
  await rejects(asUser(OWNER, () => q("select public.phone_status('tokenhash1',1,'bootstrap')")), /permission denied/, "dashboard direct call");
  const initial = await call(bootstrap);
  eq(initial.config.school_id, 1);
  ok(initial.staff.length >= 10 && initial.staff.every(s => s.staff_code !== "X-001"), "staff scoping");
  eq(initial.update_policy.latest, 10001, "verified release reaches enrolled phones");
  eq((await call(["tokenhash1", 10000, "bootstrap", "2100-01-01", null, null, null])).staff, []);
  const digest = "a".repeat(64);
  const beat = ["tokenhash1", 10000, "heartbeat", null, 7, 83, "1.0.0"];
  const { update_policy: policy } = await call(beat);
  eq([policy.latest, policy.min, policy.sha256], [10001, 10001, digest]);
  eq(await one("select pending_count,battery,app_version_code from devices where id=1"),
    {pending_count:7,battery:83,app_version_code:10000});
  await q("update devices set status='SUSPENDED' where id=1");
  eq((await call(beat)).error, "unauthorized");
});

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
