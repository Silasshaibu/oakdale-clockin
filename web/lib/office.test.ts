import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import ApkReader from "@devicefarmer/adbkit-apkreader";
import { verifyApk, repoName, downloadApk } from "./verified-apk";
import { csv, daily, monthly, type Office } from "./office-data";

// Manifest-only APK generated with Android build-tools 36 and a disposable RSA-4096 key.
const apk = Buffer.from(
  readFileSync(
    new URL("./fixtures/office-test-apk.base64", import.meta.url),
    "utf8",
  ),
  "base64",
);
const pin = "3cf392784c206f3e23569f47b76435588b3253ed2aea67d5215b3046177983ac";
describe("APK release verification", () => {
  it("accepts the Android SDK signature and reads the signed manifest", async () => {
    expect(verifyApk(apk, pin)).toBe(
      createHash("sha256").update(apk).digest("hex"),
    );
    const m = await (await ApkReader.open(apk)).readManifest();
    expect([m.package, m.versionCode, m.versionName]).toEqual([
      "com.oakdale.clockin",
      10001,
      "1.0.1",
    ]);
  });
  it("rejects a different certificate, changed APK contents and unsigned input", () => {
    expect(() => verifyApk(apk, "b".repeat(64))).toThrow();
    const edited = Buffer.from(apk);
    edited[60] ^= 1;
    expect(() => verifyApk(edited, pin)).toThrow();
    expect(() => verifyApk(Buffer.from("invalid"), pin)).toThrow();
  });
  it("refuses APKs outside the pinned release repository", async () => {
    expect(repoName("https://github.com/oakdale/clockin")).toBe(
      "oakdale/clockin",
    );
    await expect(
      downloadApk(
        "https://github.com/oakdale/clockin",
        "https://github.com/other/app/releases/download/v1/a.apk",
      ),
    ).rejects.toThrow();
  });
});
describe("office registers", () => {
  const office = {
    school: {
      tz_offset_minutes: 60,
      working_days: [0, 1, 2, 3, 4],
      closing_time: "14:30",
      clock_out_required: true,
    },
    staff: [
      { id: 1, active: true },
      { id: 2, active: true },
    ],
    holidays: [{ date: "2026-03-02" }],
    records: [
      {
        staff_id: 1,
        event_type: "IN",
        local_date: "2026-03-03",
        is_late: true,
        late_minutes: 20,
        counts: true,
        review_status: "APPROVED",
        attendance_flags: [],
      },
    ],
  } as unknown as Office;
  const now = Date.parse("2026-03-04T08:00:00Z");
  it("distinguishes holidays, lateness, past absences and an open register", () => {
    expect(daily(office, "2026-03-02", now)[0].status).toBe("Day off");
    expect(daily(office, "2026-03-03", now).map((r) => r.status)).toEqual([
      "Late",
      "Absent",
    ]);
    expect(daily(office, "2026-03-04", now)[1].status).toBe("Not in yet");
  });
  it("excludes an unfinished day and counts past missing clock-outs", () => {
    expect(monthly(office, "2026-03", now)[0]).toMatchObject({
      days: 1,
      present: 1,
      late: 1,
      minutes: 20,
      missingOut: 1,
    });
    expect(monthly(office, "2026-03", now)[1].absent).toBe(1);
  });
  it("quotes CSV cells and neutralizes spreadsheet formulas", () => {
    expect(csv([["A,B", "=1+1"]])).toContain('"A,B","\'=1+1"');
  });
});
