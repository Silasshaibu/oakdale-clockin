import type { SupabaseClient } from "@supabase/supabase-js";

export const sections = {
  today: "Today",
  review: "Review queue",
  staff: "Staff",
  phones: "Phones",
  reports: "Reports",
  settings: "Settings",
  gate: "Gate QR poster",
  enrolment: "Phone enrolment",
  releases: "Releases",
  audit: "Audit log",
} as const;
export type Section = keyof typeof sections;
export type Admin = {
  name: string;
  role: string;
  school_id: number;
  must_change_password: boolean;
};
export type School = {
  id: number;
  name: string;
  timezone: string;
  tz_offset_minutes: number;
  geofence_lat: number;
  geofence_lng: number;
  geofence_radius_m: number;
  resumption_time: string;
  grace_minutes: number;
  closing_time: string;
  clock_out_required: boolean;
  working_days: number[];
  max_sync_delay_hours: number;
};
export type Staff = {
  id: number;
  full_name: string;
  staff_code: string;
  role: string;
  phone: string;
  active: boolean;
  reference_photo_path: string | null;
};
export type Phone = {
  id: number;
  label: string;
  owner_staff_id: number | null;
  android_model: string;
  status: string;
  app_version: string;
  app_version_code: number;
  battery: number;
  pending_count: number;
  last_seen_at: string | null;
};
export type Scan = {
  id: number;
  staff_id: number;
  event_type: string;
  local_date: string;
  trusted_time: string;
  device_wall_time: string;
  time_source: string;
  counts: boolean;
  is_late: boolean;
  late_minutes: number;
  review_status: string;
  selfie_path: string | null;
  lat: number | null;
  lng: number | null;
  distance_from_gate_m: number | null;
  attendance_flags: { code: string; detail: string }[];
};
export type Holiday = { id: number; date: string; label: string };
export type Policy = {
  latest_version_code: number;
  min_version_code: number;
  block_after: string | null;
  grace_days: number;
  signing_cert_sha256: string | null;
  apk_repo_url: string | null;
};
export type Release = {
  id: number;
  version_code: number;
  version_name: string;
  apk_url: string;
  sha256: string;
  size_bytes: number;
  release_notes: string;
  published_at: string | null;
  is_active: boolean;
};
export type Gate = {
  id: number;
  gate_label: string;
  payload: string;
  issued_at: string;
  revoked_at: string | null;
};
export type Audit = {
  id: number;
  at: string;
  actor_label: string | null;
  actor_id: string | null;
  actor_type: string;
  action: string;
  target_id: string | null;
  details: unknown;
};
export const localDate = (offset: number, now = Date.now()) =>
  new Date(now + offset * 60000).toISOString().slice(0, 10);
export const time = (iso: string | null, zone = "Africa/Lagos") =>
  iso
    ? new Date(iso).toLocaleTimeString("en-GB", {
        timeZone: zone,
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
export const stamp = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-GB", {
        timeZone: "Africa/Lagos",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
type PageQuery = {
  range: (
    from: number,
    to: number,
  ) => PromiseLike<{
    data: unknown[] | null;
    error: { message: string } | null;
  }>;
};
async function rows<T>(on: boolean, query: () => PageQuery): Promise<T[]> {
  const all: T[] = [];
  if (!on) return all;
  for (let n = 0; ; n += 500) {
    const { data, error } = await query().range(n, n + 499);
    if (error) throw Error(error.message);
    all.push(...((data ?? []) as T[]));
    if (!data || data.length < 500) return all;
  }
}
export async function loadOffice(
  db: SupabaseClient,
  schoolId: number,
  section: Section,
  date: string,
) {
  const { data: school, error } = await db
    .from("schools")
    .select(
      "id,name,timezone,tz_offset_minutes,geofence_lat,geofence_lng,geofence_radius_m,resumption_time,grace_minutes,closing_time,clock_out_required,working_days,max_sync_delay_hours",
    )
    .eq("id", schoolId)
    .single();
  if (error || !school) throw Error(error?.message ?? "School missing");
  const query = (table: string, cols: string) =>
    db.from(table).select(cols).eq("school_id", schoolId);
  const has = (...pages: Section[]) => pages.includes(section);
  const [staff, phones, records, holidays, releases, policies, gates, audit] =
    await Promise.all([
      rows<Staff>(has("today", "reports", "staff", "review", "phones"), () =>
        query(
          "staff",
          "id,staff_code,full_name,role,phone,active,reference_photo_path",
        )
          .order("full_name")
          .order("id"),
      ),
      rows<Phone>(has("phones", "releases", "today"), () =>
        query(
          "devices",
          "id,label,owner_staff_id,android_model,status,app_version,app_version_code,battery,pending_count,last_seen_at",
        ).order("id"),
      ),
      rows<Scan>(has("today", "reports", "review"), () => {
        let q = query(
          "attendance_records",
          "id,staff_id,event_type,local_date,trusted_time,device_wall_time,time_source,counts,is_late,late_minutes,review_status,selfie_path,lat,lng,distance_from_gate_m,attendance_flags(code,detail)",
        );
        if (section === "review") q = q.eq("review_status", "PENDING");
        else if (section === "today") q = q.eq("local_date", date);
        else {
          const next = new Date(date.slice(0, 7) + "-01T00:00:00Z");
          next.setUTCMonth(next.getUTCMonth() + 1);
          q = q
            .gte("local_date", date.slice(0, 7) + "-01")
            .lt("local_date", next.toISOString().slice(0, 10));
        }
        return q.order("trusted_time", { ascending: false }).order("id");
      }),
      rows<Holiday>(has("today", "reports", "settings"), () =>
        query("holidays", "id,date,label").order("date").order("id"),
      ),
      rows<Release>(has("releases"), () =>
        query(
          "app_releases",
          "id,version_code,version_name,apk_url,sha256,size_bytes,release_notes,published_at,is_active",
        ).order("version_code", { ascending: false }),
      ),
      rows<Policy>(has("releases"), () =>
        query(
          "update_policies",
          "latest_version_code,min_version_code,block_after,grace_days,signing_cert_sha256,apk_repo_url",
        ).order("school_id"),
      ),
      rows<Gate>(has("gate"), () =>
        query("qr_codes", "id,gate_label,payload,issued_at,revoked_at")
          .is("revoked_at", null)
          .order("id"),
      ),
      rows<Audit>(has("audit"), () =>
        query(
          "audit_log",
          "id,at,actor_type,actor_label,actor_id,action,target_id,details",
        ).order("id", { ascending: false }),
      ),
    ]);
  return {
    school: school as School,
    staff,
    phones,
    records,
    holidays,
    releases,
    policy: policies[0],
    gates,
    audit,
  };
}
export type Office = Awaited<ReturnType<typeof loadOffice>>;
export function daily(data: Office, date: string, now = Date.now()) {
  const s = data.school,
    today = localDate(s.tz_offset_minutes, now),
    clock = new Date(now + s.tz_offset_minutes * 60000)
      .toISOString()
      .slice(11, 16);
  const working =
    s.working_days.includes((new Date(date + "T12:00Z").getUTCDay() + 6) % 7) &&
    !data.holidays.some((h) => h.date === date);
  return data.staff
    .filter((s) => s.active)
    .map((person) => {
      const scans = data.records.filter(
        (r) => r.staff_id === person.id && r.local_date === date,
      );
      const valid = scans.filter(
        (r) => r.counts && r.review_status !== "REJECTED",
      );
      const start = valid.find((r) => r.event_type === "IN"),
        end = valid.find((r) => r.event_type === "OUT");
      const status = start
        ? start.is_late
          ? "Late"
          : "Present"
        : !working
          ? "Day off"
          : date > today
            ? "Upcoming"
            : date === today && clock < s.closing_time.slice(0, 5)
              ? "Not in yet"
              : "Absent";
      return {
        person,
        start,
        end,
        status,
        working,
        flags: scans.flatMap((r) => r.attendance_flags),
      };
    });
}
export function monthly(data: Office, month: string, now = Date.now()) {
  const today = localDate(data.school.tz_offset_minutes, now);
  const result = data.staff
    .filter((s) => s.active)
    .map((person) => ({
      person,
      days: 0,
      present: 0,
      absent: 0,
      late: 0,
      minutes: 0,
      missingOut: 0,
      flags: 0,
    }));
  const date = new Date(month + "-01T00:00:00Z");
  while (
    date.toISOString().startsWith(month) &&
    date.toISOString().slice(0, 10) <= today
  ) {
    const day = date.toISOString().slice(0, 10);
    daily(data, day, now).forEach((r, i) => {
      const row = result[i];
      row.flags += r.flags.length;
      if (!r.working) return;
      if (day < today || r.start) row.days++;
      if (r.start) {
        row.present++;
        if (r.start.is_late) {
          row.late++;
          row.minutes += r.start.late_minutes;
        }
        if (day < today && data.school.clock_out_required && !r.end)
          row.missingOut++;
      } else if (day < today) row.absent++;
    });
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return result;
}
export function csv(lines: (string | number)[][]) {
  return (
    "\uFEFF" +
    lines
      .map((row) =>
        row
          .map((v) => {
            let s = String(v);
            if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
            return '"' + s.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n")
  );
}
