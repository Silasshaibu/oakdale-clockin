// Port of the desktop rules.rs and the RecordPayload HMAC (model.rs): trusted time,
// location and integrity flags. Pure functions, no storage. Times are epoch milliseconds.
// DUPLICATE, NON_WORKING_DAY and lateness are decided in the database (recompute_day).

import { hmacSha256, sameBytes, unhex } from "./crypto";

export const CLOCK_TAMPER_LIMIT_S = 5 * 60;

export type EventType = "IN" | "OUT";
export type TimeSource = "ANCHOR" | "GNSS" | "DEVICE";

export interface RecordPayload {
  client_uuid: string;
  school_id: number;
  staff_id: number;
  device_uuid: string;
  event_type: EventType;
  device_wall_time: number;
  gnss_time: number | null;
  elapsed_realtime_ms: number;
  boot_count: number;
  sync_anchor_server_time: number | null;
  sync_anchor_elapsed_ms: number | null;
  sync_anchor_boot_count: number | null;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  is_mock_location: boolean;
  selfie_sha256: string;
  qr_payload_id: number;
  created_offline_at: number;
  hmac: string;
}

export interface Flag {
  code: string;
  detail: string;
}

export const FLAG_MEANINGS: Record<string, string> = {
  OUTSIDE_GEOFENCE: "Phone was outside the school's circle",
  NO_GPS_FIX: "No location within 20 seconds",
  MOCK_LOCATION: "A fake-location app was used",
  TIME_UNVERIFIED: "Only the phone's own clock was available",
  CLOCK_TAMPER: "Phone clock was more than 5 minutes off",
  BORROWED_DEVICE: "Made on someone else's phone",
  LATE_SYNC: "Uploaded long after it was made",
  DUPLICATE: "Extra scan the same day",
  NON_WORKING_DAY: "Weekend or holiday",
};

// ---------------------------------------------------------------- record HMAC

const opt = (v: string | number | null | undefined) => (v === null || v === undefined ? "-" : String(v));

/** The exact bytes covered by the record HMAC (selfie hash included). Same order as model.rs. */
export function canonical(p: RecordPayload): string {
  return [
    p.client_uuid,
    String(p.school_id),
    String(p.staff_id),
    p.device_uuid,
    p.event_type,
    String(p.device_wall_time),
    opt(p.gnss_time),
    String(p.elapsed_realtime_ms),
    String(p.boot_count),
    opt(p.sync_anchor_server_time),
    opt(p.sync_anchor_elapsed_ms),
    opt(p.sync_anchor_boot_count),
    opt(p.lat === null ? null : p.lat.toFixed(6)),
    opt(p.lng === null ? null : p.lng.toFixed(6)),
    opt(p.accuracy_m === null ? null : p.accuracy_m.toFixed(1)),
    String(p.is_mock_location),
    p.selfie_sha256,
    String(p.qr_payload_id),
    String(p.created_offline_at),
  ].join("|");
}

export function recordHmac(p: RecordPayload, secretHex: string): string {
  return hmacSha256(unhex(secretHex) ?? Buffer.alloc(0), canonical(p)).toString("hex");
}

export const hmacOk = (p: RecordPayload, secretHex: string) => sameBytes(recordHmac(p, secretHex), p.hmac);

// ---------------------------------------------------------------- time

/**
 * Server-side trusted time, in order of preference:
 * 1. same boot as the last sync anchor: anchor server time + elapsed since then
 * 2. satellite (GNSS) time from the location fix
 * 3. the phone's own clock (unverified)
 */
export function trustedTime(p: RecordPayload): { time: number; source: TimeSource } {
  const { sync_anchor_server_time: at, sync_anchor_elapsed_ms: el, sync_anchor_boot_count: boot } = p;
  if (at !== null && el !== null && boot !== null && boot === p.boot_count && p.elapsed_realtime_ms >= el) {
    return { time: at + (p.elapsed_realtime_ms - el), source: "ANCHOR" };
  }
  if (p.gnss_time !== null) return { time: p.gnss_time, source: "GNSS" };
  return { time: p.device_wall_time, source: "DEVICE" };
}

export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dp = rad(lat2 - lat1);
  const dl = rad(lng2 - lng1);
  const a = Math.sin(dp / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

/** `is_late = time > resumption + grace`; `late_minutes` counts from resumption. Minutes of the day. */
export function lateness(localMinutes: number, resumptionMinutes: number, graceMinutes: number): { late: boolean; minutes: number } {
  const late = localMinutes > resumptionMinutes + graceMinutes;
  return { late, minutes: late ? Math.trunc(localMinutes - resumptionMinutes) : 0 };
}

export interface FlagInput {
  p: RecordPayload;
  trusted: number;
  source: TimeSource;
  gateLat: number;
  gateLng: number;
  radiusM: number;
  deviceOwner: number | null;
  uploadedAt: number;
  maxSyncDelayHours: number;
}

/** Every integrity flag except DUPLICATE and NON_WORKING_DAY. Flags never block saving. */
export function computeFlags(i: FlagInput): { flags: Flag[]; distance: number | null } {
  const flags: Flag[] = [];
  const p = i.p;
  let distance: number | null = null;
  if (p.lat !== null && p.lng !== null) {
    const d = haversineM(p.lat, p.lng, i.gateLat, i.gateLng);
    distance = d;
    if (d > i.radiusM) {
      flags.push({ code: "OUTSIDE_GEOFENCE", detail: `${d.toFixed(0)} m from the gate (limit ${i.radiusM.toFixed(0)} m)` });
    }
  } else {
    flags.push({ code: "NO_GPS_FIX", detail: "No location fix within 20 seconds" });
  }
  if (p.is_mock_location) flags.push({ code: "MOCK_LOCATION", detail: "Android reported a mock (fake) location" });
  if (i.source === "DEVICE") {
    flags.push({ code: "TIME_UNVERIFIED", detail: "No sync anchor for this boot and no satellite time" });
  } else {
    const diff = Math.trunc((p.device_wall_time - i.trusted) / 1000);
    if (Math.abs(diff) > CLOCK_TAMPER_LIMIT_S) {
      const mins = Math.trunc(diff / 60);
      flags.push({ code: "CLOCK_TAMPER", detail: `Phone clock ${Math.abs(mins)} min ${diff > 0 ? "ahead" : "behind"}` });
    }
  }
  if (i.deviceOwner !== null && i.deviceOwner !== p.staff_id) {
    flags.push({ code: "BORROWED_DEVICE", detail: "Recorded on a phone that belongs to someone else" });
  }
  const delayH = Math.trunc((i.uploadedAt - p.created_offline_at) / 60_000) / 60;
  if (delayH > i.maxSyncDelayHours) {
    flags.push({ code: "LATE_SYNC", detail: `Uploaded ${delayH.toFixed(0)} h after it was made (limit ${i.maxSyncDelayHours} h)` });
  }
  return { flags, distance };
}
