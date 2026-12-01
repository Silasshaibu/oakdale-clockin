// Run after npm run build. Uses a local Supabase HTTP fixture and an isolated browser profile.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const owner = "11111111-1111-4111-8111-111111111111";
const school = {
  id: 1,
  name: "Oakdale Nursery & Primary School",
  timezone: "Africa/Lagos",
  tz_offset_minutes: 60,
  working_days: [0, 1, 2, 3, 4],
  closing_time: "14:30:00",
  resumption_time: "07:45:00",
  clock_out_required: true,
  geofence_lat: 7.38,
  geofence_lng: 3.95,
  geofence_radius_m: 100,
  grace_minutes: 10,
  max_sync_delay_hours: 72,
};
let role = "OWNER",
  forced = false,
  reviewed = false;
const user = {
  id: owner,
  aud: "authenticated",
  role: "authenticated",
  email: "owner@example.test",
  app_metadata: {},
  user_metadata: {},
  created_at: new Date().toISOString(),
};
const part = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
const token =
  part({ alg: "HS256", typ: "JWT" }) +
  "." +
  part({
    sub: owner,
    role: "authenticated",
    exp: Math.floor(Date.now() / 1000) + 3600,
  }) +
  ".fixture";
const staff = {
  id: 1,
  staff_code: "OD-001",
  full_name: "Ada Test",
  role: "Teacher",
  active: true,
  phone: "",
  reference_photo_path: null,
};
const record = {
  id: 1,
  staff_id: 1,
  event_type: "IN",
  local_date: new Date(Date.now() + 3600000).toISOString().slice(0, 10),
  trusted_time: new Date().toISOString(),
  device_wall_time: new Date().toISOString(),
  time_source: "GNSS",
  counts: true,
  is_late: false,
  review_status: "PENDING",
  attendance_flags: [],
  selfie_path: null,
};
const policy = () => ({
  latest_version_code: 10001,
  min_version_code: forced ? 10001 : 0,
  grace_days: 7,
  signing_cert_sha256: "c".repeat(64),
  apk_repo_url: "https://github.com/oakdale/example",
  block_after: forced ? new Date(Date.now() + 604800000).toISOString() : null,
});
const calls = [];
const fixture = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET,POST,PATCH,DELETE,OPTIONS",
  );
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url, "http://localhost");
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length
    ? JSON.parse(Buffer.concat(chunks).toString())
    : {};
  const path = url.pathname;
  calls.push([req.method, path]);
  let out;
  if (path === "/auth/v1/token")
    out = {
      access_token: token,
      token_type: "bearer",
      expires_in: 3600,
      refresh_token: "test",
      user,
    };
  else if (path === "/auth/v1/user") out = user;
  else if (path.endsWith("/rpc/office_force_version")) {
    assert.equal(body.p_version, 10001);
    forced = true;
    out = {};
  } else if (path.endsWith("/rpc/review_record")) {
    assert.equal(body.p_note, "Matches register");
    reviewed = true;
    out = null;
  } else if (path.endsWith("/rpc/issue_enrol_code"))
    out = {
      code: "ENR-ABCD-EFGH",
      expires_at: new Date(Date.now() + 600000).toISOString(),
    };
  else if (path.endsWith("/rpc/create_staff"))
    out = [{ staff_id: 2, pin: "7816" }];
  else {
    const table = path.split("/").pop();
    const data = {
      admins: [
        {
          ...user,
          name: "Ada Admin",
          school_id: 1,
          active: true,
          must_change_password: false,
          role,
        },
      ],
      schools: [school],
      staff: [staff],
      devices: [
        {
          id: 1,
          label: "Gate handset",
          status: "ACTIVE",
          battery: 80,
          pending_count: 2,
          app_version_code: 10000,
          app_version: "1.0.0",
        },
      ],
      attendance_records:
        reviewed && url.searchParams.has("review_status") ? [] : [record],
      holidays: [],
      app_releases: [
        {
          id: 1,
          version_code: 10001,
          version_name: "1.0.1",
          published_at: record.trusted_time,
          is_active: true,
          sha256: "a".repeat(64),
          size_bytes: 2048,
          release_notes: "Fixture release",
        },
      ],
      update_policies: [policy()],
      qr_codes: [],
      audit_log: [],
    }[table];
    if (!data) {
      res.writeHead(404);
      res.end();
      return;
    }
    out = req.headers.accept?.includes("vnd.pgrst.object") ? data[0] : data;
  }
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(out));
});
async function port(s) {
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return s.address().port;
}
const fp = await port(fixture),
  probe = createServer(),
  wp = await port(probe);
await new Promise((r) => probe.close(r));
const base = "http://127.0.0.1:" + wp,
  root = fileURLToPath(new URL("../", import.meta.url));
const proc = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "start",
    "-H",
    "127.0.0.1",
    "-p",
    String(wp),
  ],
  {
    cwd: root,
    windowsHide: true,
    stdio: "inherit",
    env: {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:" + fp,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-public",
      SUPABASE_SECRET_KEY: "test-secret",
    },
  },
);
let browser;
try {
  for (let n = 0; n < 100; n++) {
    if (
      await fetch(base + "/api/v1/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await delay(100);
  }
  browser = await chromium.launch({
    channel: process.env.OAKDALE_BROWSER_CHANNEL || "chrome",
    headless: true,
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
  const button = (t) => page.getByRole("button", { name: t, exact: true });
  async function open(section) {
    await page.goto(base + (section === "today" ? "/" : "/" + section));
    await page.locator("article .card").first().waitFor();
  }
  async function login() {
    await page.goto(base);
    await page.getByLabel("Email address").fill("owner@example.test");
    await page.getByLabel("Password", { exact: true }).fill("fixture1234");
    await button("Sign in").click();
    await page.getByText("Daily register", { exact: true }).waitFor();
  }
  await login();
  for (const section of [
    "today",
    "review",
    "staff",
    "phones",
    "reports",
    "settings",
    "gate",
    "enrolment",
    "releases",
    "audit",
  ])
    await open(section);
  await open("review");
  await page.getByLabel("Review note").fill("Matches register");
  await button("Save decision").click();
  await page.getByText("Review recorded.").waitFor();
  assert.ok(reviewed);
  await open("staff");
  await page.getByText("Add a staff member", { exact: true }).click();
  await page.getByLabel("Staff code", { exact: true }).first().fill("OD-002");
  await page.getByLabel("Full name").first().fill("Test Teacher");
  await button("Add staff member").click();
  await page.getByText(/One-time PIN: 7816/).waitFor();
  await open("enrolment");
  await button("Generate enrolment code").click();
  await page.getByRole("heading", { name: "ENR-ABCD-EFGH" }).waitFor();
  await open("reports");
  for (const ext of ["CSV", "PDF"]) {
    const file = page.waitForEvent("download");
    await button("Export " + ext).click();
    assert.ok(
      (await file).suggestedFilename().endsWith("." + ext.toLowerCase()),
    );
  }
  await open("releases");
  if (process.env.OAKDALE_PREVIEW_PATH) {
    await page.screenshot({ path: process.env.OAKDALE_PREVIEW_PATH });
  }
  page.once("dialog", (d) => d.accept());
  await button("Force update").click();
  await page.getByText("Required version updated.").waitFor();
  assert.ok(forced);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Toggle navigation").click();
  await page.getByRole("link", { name: "Phones", exact: true }).click();
  await page.getByRole("heading", { name: "Enrolled phones" }).waitFor();
  role = "BURSAR";
  await open("releases");
  assert.equal(await button("Verify and publish").count(), 0);
  await open("staff");
  assert.equal(
    await page.getByText("Add a staff member", { exact: true }).count(),
    0,
  );
  assert.deepEqual(pageErrors, []);
  console.log(
    "PASS: all ten office pages, sign-in, review, staff PIN, enrolment QR, CSV/PDF, force update, mobile navigation and bursar controls",
  );
} finally {
  await browser?.close();
  proc.kill();
  fixture.closeAllConnections();
  await new Promise((r) => fixture.close(r));
}
