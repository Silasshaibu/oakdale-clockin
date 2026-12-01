// Ported from the desktop rules.rs tests.
import { describe, expect, it } from "vitest";
import { canonical, computeFlags, haversineM, hmacOk, lateness, recordHmac, trustedTime, type FlagInput, type RecordPayload } from "./rules";

const MIN = 60_000;
const wall = Date.UTC(2026, 2, 2, 6, 50, 0);

function base(): RecordPayload {
  return {
    client_uuid: "u1", school_id: 1, staff_id: 7, device_uuid: "d", event_type: "IN",
    device_wall_time: wall, gnss_time: null, elapsed_realtime_ms: 10_000_000, boot_count: 4,
    sync_anchor_server_time: null, sync_anchor_elapsed_ms: null, sync_anchor_boot_count: null,
    lat: 7.3775, lng: 3.947, accuracy_m: 8, is_mock_location: false, selfie_sha256: "x",
    qr_payload_id: 1, created_offline_at: wall, hmac: "",
  };
}

function input(p: RecordPayload): FlagInput {
  const { time, source } = trustedTime(p);
  return {
    p, trusted: time, source, gateLat: 7.3775, gateLng: 3.947, radiusM: 100,
    deviceOwner: 7, uploadedAt: p.created_offline_at + 60 * MIN, maxSyncDelayHours: 72,
  };
}
const codes = (p: RecordPayload) => computeFlags(input(p)).flags.map((f) => f.code);
const hm = (h: number, m: number) => h * 60 + m;

describe("trusted time", () => {
  it("prefers the anchor on the same boot", () => {
    const p = base();
    const anchor = Date.UTC(2026, 2, 1, 15, 0, 0);
    Object.assign(p, { sync_anchor_server_time: anchor, sync_anchor_elapsed_ms: 1_000_000, sync_anchor_boot_count: 4, gnss_time: anchor });
    expect(trustedTime(p)).toEqual({ time: anchor + 9_000_000, source: "ANCHOR" });
  });
  it("falls back to GNSS, then the device clock, after a reboot", () => {
    const p = base();
    Object.assign(p, { sync_anchor_server_time: wall, sync_anchor_elapsed_ms: 1000, sync_anchor_boot_count: 3 });
    p.gnss_time = wall - 2 * MIN;
    expect(trustedTime(p)).toEqual({ time: wall - 2 * MIN, source: "GNSS" });
    p.gnss_time = null;
    expect(trustedTime(p)).toEqual({ time: wall, source: "DEVICE" });
  });
});

describe("flags", () => {
  it("lateness rule", () => {
    const res = hm(7, 45);
    expect(lateness(hm(7, 40), res, 10)).toEqual({ late: false, minutes: 0 });
    expect(lateness(hm(7, 55), res, 10)).toEqual({ late: false, minutes: 0 });
    expect(lateness(hm(7, 56), res, 10)).toEqual({ late: true, minutes: 11 });
    expect(lateness(hm(9, 0), res, 0)).toEqual({ late: true, minutes: 75 });
  });
  it("clean record has no flags", () => {
    const p = base();
    p.gnss_time = p.device_wall_time;
    expect(codes(p)).toEqual([]);
  });
  it("location flags", () => {
    const p = base();
    p.gnss_time = p.device_wall_time;
    p.lat = 7.3775 + 0.01;
    expect(codes(p)).toEqual(["OUTSIDE_GEOFENCE"]);
    p.lat = null;
    p.lng = null;
    expect(codes(p)).toEqual(["NO_GPS_FIX"]);
    const m = base();
    m.gnss_time = m.device_wall_time;
    m.is_mock_location = true;
    expect(codes(m)).toEqual(["MOCK_LOCATION"]);
  });
  it("time flags", () => {
    const p = base();
    expect(codes(p)).toEqual(["TIME_UNVERIFIED"]);
    p.gnss_time = p.device_wall_time - 40 * MIN;
    expect(codes(p)).toEqual(["CLOCK_TAMPER"]);
    p.gnss_time = p.device_wall_time - 4 * MIN;
    expect(codes(p)).toEqual([]);
  });
  it("borrowed device and late sync", () => {
    const p = base();
    p.gnss_time = p.device_wall_time;
    const i = input(p);
    i.deviceOwner = 99;
    i.uploadedAt = p.created_offline_at + 80 * 60 * MIN;
    expect(computeFlags(i).flags.map((f) => f.code)).toEqual(["BORROWED_DEVICE", "LATE_SYNC"]);
    i.deviceOwner = null;
    i.uploadedAt = p.created_offline_at + 70 * 60 * MIN;
    expect(computeFlags(i).flags).toEqual([]);
  });
  it("distance is sane", () => {
    expect(Math.abs(haversineM(7.3775, 3.947, 7.3785, 3.947) - 111.2)).toBeLessThan(1);
  });
});

describe("record HMAC", () => {
  it("canonical form matches model.rs field order and formatting", () => {
    const p = base();
    expect(canonical(p)).toBe(`u1|1|7|d|IN|${wall}|-|10000000|4|-|-|-|7.377500|3.947000|8.0|false|x|1|${wall}`);
  });
  it("an edited record no longer verifies", () => {
    const secret = "ab".repeat(32);
    const p = base();
    p.hmac = recordHmac(p, secret);
    expect(hmacOk(p, secret)).toBe(true);
    p.device_wall_time -= 60 * MIN;
    expect(hmacOk(p, secret)).toBe(false);
  });
});
