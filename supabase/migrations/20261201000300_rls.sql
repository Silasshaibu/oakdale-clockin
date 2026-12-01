-- Oakdale Staff Clock-In v2: row level security.
-- Dashboard users (Supabase Auth, role "authenticated") read and write only their
-- own school; BURSAR is read-only. Phones never use these grants: the API runs
-- with the service role on the server, which bypasses RLS.
-- Secret columns (PIN hashes, device token hashes) are not even readable.

alter table public.schools            enable row level security;
alter table public.staff              enable row level security;
alter table public.devices            enable row level security;
alter table public.qr_keys            enable row level security;
alter table public.qr_codes           enable row level security;
alter table public.enrol_codes        enable row level security;
alter table public.holidays           enable row level security;
alter table public.attendance_records enable row level security;
alter table public.attendance_flags   enable row level security;
alter table public.admins             enable row level security;
alter table public.app_releases       enable row level security;
alter table public.update_policies    enable row level security;
alter table public.audit_log          enable row level security;
alter table public.device_rate_limits enable row level security;

-- ------------------------------------------------------------------ table privileges

-- Nothing for anonymous visitors.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

-- Start from nothing for dashboard users, then grant column by column.
revoke all on all tables in schema public from authenticated;

grant select (id, name, address, timezone, tz_offset_minutes, geofence_lat, geofence_lng, geofence_radius_m,
              resumption_time, grace_minutes, closing_time, clock_out_required, max_sync_delay_hours,
              working_days, qr_signing_key_id, created_at, updated_at)
  on public.schools to authenticated;
grant update (name, address, geofence_lat, geofence_lng, geofence_radius_m, resumption_time, grace_minutes,
              closing_time, clock_out_required, max_sync_delay_hours, working_days)
  on public.schools to authenticated;

-- Staff are created through create_staff() (it hashes the PIN); never deleted, only deactivated.
grant select (id, school_id, staff_code, full_name, role, phone, photo_seed, reference_photo_path,
              thumb_jpeg_b64, active, created_at, updated_at)
  on public.staff to authenticated;
grant update (staff_code, full_name, role, phone, reference_photo_path, thumb_jpeg_b64, active)
  on public.staff to authenticated;

-- Phones enrol through the API; the dashboard can relabel, assign, suspend and remove.
grant select (id, school_id, device_uuid, label, owner_staff_id, android_model, app_version, app_version_code,
              approved, status, suspended_at, revoked_at, pending_count, battery, last_seen_at, enrolled_at, created_at)
  on public.devices to authenticated;
grant update (label, owner_staff_id, approved, status, suspended_at, revoked_at)
  on public.devices to authenticated;

grant select on public.qr_keys to authenticated;
-- New QR codes are signed by the API (private key is in Vercel); the dashboard can revoke.
grant select on public.qr_codes to authenticated;
grant update (revoked_at) on public.qr_codes to authenticated;

grant select on public.enrol_codes to authenticated;

grant select, insert, update, delete on public.holidays to authenticated;

grant select on public.attendance_records to authenticated;   -- reviews go through review_record()
grant select on public.attendance_flags to authenticated;

grant select on public.admins to authenticated;
grant update (name, role, active, must_change_password) on public.admins to authenticated;

grant select on public.app_releases to authenticated;           -- publishing goes through the API (APK check)
grant update (is_active, release_notes) on public.app_releases to authenticated;

grant select on public.update_policies to authenticated;
grant update (latest_version_code, min_version_code, grace_days, signing_cert_sha256, apk_source, apk_repo_url)
  on public.update_policies to authenticated;

grant select on public.audit_log to authenticated;

grant usage, select on all sequences in schema public to authenticated;

-- The API's service role keeps full access (it bypasses RLS).
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ------------------------------------------------------------------ policies

-- schools: own school only
create policy schools_read on public.schools for select to authenticated
  using (id = (select private.admin_school_id()));
create policy schools_edit on public.schools for update to authenticated
  using (id = (select private.admin_school_id()) and (select private.admin_can_edit()))
  with check (id = (select private.admin_school_id()));

-- Tables where everyone at the school reads and OWNER/HEAD_TEACHER change rows.
do $$
declare
  t text;
begin
  foreach t in array array['staff', 'devices', 'qr_codes', 'holidays', 'app_releases', 'update_policies'] loop
    execute format(
      'create policy %1$s_read on public.%1$I for select to authenticated
         using (school_id = (select private.admin_school_id()))', t);
    execute format(
      'create policy %1$s_update on public.%1$I for update to authenticated
         using (school_id = (select private.admin_school_id()) and (select private.admin_can_edit()))
         with check (school_id = (select private.admin_school_id()))', t);
  end loop;
end $$;

create policy holidays_insert on public.holidays for insert to authenticated
  with check (school_id = (select private.admin_school_id()) and (select private.admin_can_edit()));
create policy holidays_delete on public.holidays for delete to authenticated
  using (school_id = (select private.admin_school_id()) and (select private.admin_can_edit()));

-- Read-only for every dashboard role.
do $$
declare
  t text;
begin
  foreach t in array array['qr_keys', 'enrol_codes', 'attendance_records', 'attendance_flags', 'audit_log'] loop
    execute format(
      'create policy %1$s_read on public.%1$I for select to authenticated
         using (school_id = (select private.admin_school_id()))', t);
  end loop;
end $$;

-- Admin accounts: everyone sees the school's admins; only the OWNER changes them.
create policy admins_read on public.admins for select to authenticated
  using (school_id = (select private.admin_school_id()) or user_id = (select auth.uid()));
create policy admins_owner_update on public.admins for update to authenticated
  using (school_id = (select private.admin_school_id()) and (select private.admin_is_owner()))
  with check (school_id = (select private.admin_school_id()));
-- Anyone may clear their own "must change password" flag after changing it.
create policy admins_self_update on public.admins for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Signed-in admins may only flip must_change_password on themselves, not their role.
create or replace function private.admins_self_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not private.admin_is_owner()
     and (new.role is distinct from old.role or new.active is distinct from old.active
          or new.name is distinct from old.name or new.school_id is distinct from old.school_id) then
    raise exception 'Only the owner can change admin accounts' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger admins_self_guard before update on public.admins
for each row execute function private.admins_self_guard();

-- device_rate_limits: RLS on, no policies -> API (service role) only.
