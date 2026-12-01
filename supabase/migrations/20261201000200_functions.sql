-- Oakdale Staff Clock-In v2: database logic ported from the desktop server.rs / crypto.rs.
-- Day recompute, review and ingest live here (not in the API) so that two phones
-- syncing the same person's day at once cannot interleave: each runs in one
-- transaction under an advisory lock.

-- ------------------------------------------------------------------ who is asking (dashboard users)

create or replace function private.admin_school_id() returns bigint
language sql stable security definer set search_path = '' as $$
  select a.school_id from public.admins a where a.user_id = (select auth.uid()) and a.active limit 1
$$;

create or replace function private.admin_role() returns public.admin_role
language sql stable security definer set search_path = '' as $$
  select a.role from public.admins a where a.user_id = (select auth.uid()) and a.active limit 1
$$;

-- OWNER and HEAD_TEACHER can change things; BURSAR only reads.
create or replace function private.admin_can_edit() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.admin_role()) in ('OWNER', 'HEAD_TEACHER'), false)
$$;

create or replace function private.admin_is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.admin_role()) = 'OWNER', false)
$$;

create or replace function private.admin_name() returns text
language sql stable security definer set search_path = '' as $$
  select a.name from public.admins a where a.user_id = (select auth.uid()) limit 1
$$;

create or replace function private.require_editor(p_school bigint) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.admin_can_edit() or private.admin_school_id() is distinct from p_school then
    raise exception 'Not allowed: this account can only view reports' using errcode = '42501';
  end if;
end $$;

-- ------------------------------------------------------------------ PINs (crypto.rs)

create or replace function private.pin_format_ok(p_pin text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_pin ~ '^[0-9]{4,6}$', false)
$$;

-- Iterated HMAC-SHA256 keyed by the salt: h = HMAC(salt, pin); 4000 x h = HMAC(salt, h).
-- Must match the phone (Kotlin) and the API (TypeScript) exactly.
create or replace function private.hash_pin(p_pin text, p_salt_hex text) returns text
language plpgsql immutable strict set search_path = '' as $$
declare
  v_salt bytea := decode(p_salt_hex, 'hex');
  v_h bytea;
begin
  v_h := extensions.hmac(convert_to(p_pin, 'UTF8'), v_salt, 'sha256');
  for i in 1..4000 loop
    v_h := extensions.hmac(v_h, v_salt, 'sha256');
  end loop;
  return encode(v_h, 'hex');
end $$;

create or replace function private.new_salt() returns text
language sql volatile set search_path = '' as $$
  select encode(extensions.gen_random_bytes(16), 'hex')
$$;

create or replace function private.random_pin(p_len integer) returns text
language sql volatile set search_path = '' as $$
  select string_agg(chr(48 + get_byte(b, i) % 10), '' order by i)
  from (select extensions.gen_random_bytes(8) as b) r, generate_series(0, p_len - 1) as i
$$;

-- ------------------------------------------------------------------ time and calendar (rules.rs)

-- Wall-clock time in the school's fixed-offset timezone.
create or replace function private.local_ts(p_t timestamptz, p_offset_minutes integer) returns timestamp
language sql immutable set search_path = '' as $$
  select (p_t at time zone 'UTC') + make_interval(mins => p_offset_minutes)
$$;

-- 0 = Monday ... 6 = Sunday, and not a school holiday.
create or replace function private.is_working_day(p_school bigint, p_date date) returns boolean
language sql stable set search_path = '' as $$
  select (extract(isodow from p_date)::int - 1)::smallint = any (s.working_days)
     and not exists (select 1 from public.holidays h where h.school_id = p_school and h.date = p_date)
  from public.schools s where s.id = p_school
$$;

-- ------------------------------------------------------------------ day recompute (server.rs recompute_day)

-- Duplicates (earliest IN / latest OUT count), lateness and automatic review status.
create or replace function private.recompute_day(p_school bigint, p_staff bigint, p_date date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_s public.schools;
  v_rec record;
  v_n integer;
  v_local time;
  v_late boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(format('day:%s:%s:%s', p_school, p_staff, p_date), 0));
  select * into v_s from public.schools where id = p_school;

  delete from public.attendance_flags f
  using public.attendance_records r
  where f.record_id = r.id and f.code = 'DUPLICATE'
    and r.school_id = p_school and r.staff_id = p_staff and r.local_date = p_date;

  update public.attendance_records
  set counts = (review_status <> 'REJECTED'), is_late = false, late_minutes = 0
  where school_id = p_school and staff_id = p_staff and local_date = p_date;

  -- IN: the earliest live scan counts and decides lateness.
  v_n := 0;
  for v_rec in
    select id, trusted_time from public.attendance_records
    where school_id = p_school and staff_id = p_staff and local_date = p_date
      and event_type = 'IN' and review_status <> 'REJECTED'
    order by trusted_time, id
  loop
    v_n := v_n + 1;
    if v_n = 1 then
      v_local := private.local_ts(v_rec.trusted_time, v_s.tz_offset_minutes)::time;
      -- is_late = time > resumption + grace; late_minutes counts from resumption.
      v_late := v_local > v_s.resumption_time + make_interval(mins => v_s.grace_minutes);
      update public.attendance_records
      set is_late = v_late,
          late_minutes = case when v_late then trunc(extract(epoch from (v_local - v_s.resumption_time)) / 60)::int else 0 end
      where id = v_rec.id;
    else
      update public.attendance_records set counts = false where id = v_rec.id;
      insert into public.attendance_flags (school_id, record_id, code, detail)
      values (p_school, v_rec.id, 'DUPLICATE', 'Extra IN scan; the earliest one counts');
    end if;
  end loop;

  -- OUT: the latest live scan counts.
  v_n := 0;
  for v_rec in
    select id from public.attendance_records
    where school_id = p_school and staff_id = p_staff and local_date = p_date
      and event_type = 'OUT' and review_status <> 'REJECTED'
    order by trusted_time desc, id desc
  loop
    v_n := v_n + 1;
    if v_n > 1 then
      update public.attendance_records set counts = false where id = v_rec.id;
      insert into public.attendance_flags (school_id, record_id, code, detail)
      values (p_school, v_rec.id, 'DUPLICATE', 'Extra OUT scan; the latest one counts');
    end if;
  end loop;

  -- Records nobody has reviewed by hand: clean ones are approved automatically,
  -- flagged ones wait in the review queue. Flags never block saving.
  update public.attendance_records r
  set review_status = case when exists (select 1 from public.attendance_flags f where f.record_id = r.id)
                           then 'PENDING'::public.review_status else 'APPROVED'::public.review_status end,
      reviewed_by   = case when exists (select 1 from public.attendance_flags f where f.record_id = r.id)
                           then null else 'auto' end
  where r.school_id = p_school and r.staff_id = p_staff and r.local_date = p_date
    and (r.reviewed_by is null or r.reviewed_by = 'auto');
end $$;

-- Recompute every record (after resumption time, grace or timezone change).
create or replace function private.recompute_all(p_school bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_off integer;
  v_day record;
begin
  select tz_offset_minutes into v_off from public.schools where id = p_school;
  update public.attendance_records
  set local_date = private.local_ts(trusted_time, v_off)::date
  where school_id = p_school and local_date is distinct from private.local_ts(trusted_time, v_off)::date;
  for v_day in
    select distinct staff_id, local_date from public.attendance_records where school_id = p_school
  loop
    perform private.recompute_day(p_school, v_day.staff_id, v_day.local_date);
  end loop;
end $$;

create or replace function private.schools_recompute_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.recompute_all(new.id);
  return null;
end $$;

create trigger schools_rules_changed
after update of resumption_time, grace_minutes, tz_offset_minutes on public.schools
for each row
when (old.resumption_time is distinct from new.resumption_time
   or old.grace_minutes is distinct from new.grace_minutes
   or old.tz_offset_minutes is distinct from new.tz_offset_minutes)
execute function private.schools_recompute_trigger();

-- ------------------------------------------------------------------ ingest (API only)

-- Store one verified record (HMAC already checked by the API, flags already computed
-- by the ported rules) and recompute its day. Idempotent by client_uuid.
-- Returns {"status": "inserted"|"exists", "id", "flags": [...], "has_selfie"}.
create or replace function public.ingest_record(
  p_device_id        bigint,
  p_payload          jsonb,
  p_trusted_time     timestamptz,
  p_time_source      public.time_source,
  p_distance_m       double precision,
  p_flags            jsonb,
  p_app_version_code integer
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_dev public.devices;
  v_school public.schools;
  v_id bigint;
  v_date date;
  v_staff bigint := (p_payload ->> 'staff_id')::bigint;
begin
  select * into v_dev from public.devices where id = p_device_id;
  if not found then
    raise exception 'unknown device %', p_device_id;
  end if;
  select * into v_school from public.schools where id = v_dev.school_id;
  v_date := private.local_ts(p_trusted_time, v_school.tz_offset_minutes)::date;

  insert into public.attendance_records (
    school_id, device_id, staff_id, client_uuid, device_uuid, event_type,
    device_wall_time, gnss_time, elapsed_realtime_ms, boot_count,
    sync_anchor_server_time, sync_anchor_elapsed_ms, sync_anchor_boot_count,
    lat, lng, accuracy_m, is_mock_location, selfie_sha256, qr_payload_id,
    created_offline_at, hmac, raw_payload,
    trusted_time, time_source, local_date, distance_from_gate_m, app_version_code
  ) values (
    v_dev.school_id, v_dev.id, v_staff, (p_payload ->> 'client_uuid')::uuid, p_payload ->> 'device_uuid',
    (p_payload ->> 'event_type')::public.event_type,
    (p_payload ->> 'device_wall_time')::timestamptz, (p_payload ->> 'gnss_time')::timestamptz,
    (p_payload ->> 'elapsed_realtime_ms')::bigint, (p_payload ->> 'boot_count')::integer,
    (p_payload ->> 'sync_anchor_server_time')::timestamptz, (p_payload ->> 'sync_anchor_elapsed_ms')::bigint,
    (p_payload ->> 'sync_anchor_boot_count')::integer,
    (p_payload ->> 'lat')::double precision, (p_payload ->> 'lng')::double precision,
    (p_payload ->> 'accuracy_m')::double precision, coalesce((p_payload ->> 'is_mock_location')::boolean, false),
    p_payload ->> 'selfie_sha256', (p_payload ->> 'qr_payload_id')::bigint,
    (p_payload ->> 'created_offline_at')::timestamptz, p_payload ->> 'hmac', p_payload,
    p_trusted_time, p_time_source, v_date, p_distance_m, p_app_version_code
  )
  on conflict (client_uuid) do nothing
  returning id into v_id;

  if v_id is null then
    return jsonb_build_object('status', 'exists');
  end if;

  insert into public.attendance_flags (school_id, record_id, code, detail)
  select v_dev.school_id, v_id, (f ->> 'code')::public.flag_code, coalesce(f ->> 'detail', '')
  from jsonb_array_elements(coalesce(p_flags, '[]'::jsonb)) f;

  if not private.is_working_day(v_dev.school_id, v_date) then
    insert into public.attendance_flags (school_id, record_id, code, detail)
    values (v_dev.school_id, v_id, 'NON_WORKING_DAY', 'Weekend or school holiday')
    on conflict do nothing;
  end if;

  perform private.recompute_day(v_dev.school_id, v_staff, v_date);

  return jsonb_build_object(
    'status', 'inserted',
    'id', v_id,
    'flags', coalesce((select jsonb_agg(f.code order by f.id) from public.attendance_flags f where f.record_id = v_id), '[]'::jsonb),
    'has_selfie', false
  );
end $$;

-- ------------------------------------------------------------------ review (dashboard)

create or replace function public.review_record(p_record_id bigint, p_approve boolean, p_note text default '')
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_r public.attendance_records;
begin
  select * into v_r from public.attendance_records where id = p_record_id;
  if not found then
    raise exception 'No such record';
  end if;
  perform private.require_editor(v_r.school_id);
  update public.attendance_records
  set review_status = case when p_approve then 'APPROVED'::public.review_status else 'REJECTED'::public.review_status end,
      reviewed_by = coalesce(private.admin_name(), 'admin'),
      reviewed_by_user = auth.uid(),
      reviewed_at = now(),
      notes = trim(coalesce(p_note, ''))
  where id = p_record_id;
  perform private.recompute_day(v_r.school_id, v_r.staff_id, v_r.local_date);
  insert into public.audit_log (school_id, actor_type, actor_id, actor_label, action, target_type, target_id, details)
  values (v_r.school_id, 'ADMIN', auth.uid()::text, private.admin_name(),
          case when p_approve then 'record.approve' else 'record.reject' end,
          'attendance_records', p_record_id::text, jsonb_build_object('note', trim(coalesce(p_note, ''))));
end $$;

-- ------------------------------------------------------------------ staff PINs (dashboard)

-- New staff member with a random 4-digit PIN. The PIN is returned once and never stored.
create or replace function public.create_staff(
  p_staff_code text, p_full_name text, p_role text default '', p_phone text default ''
) returns table (staff_id bigint, pin text)
language plpgsql security definer set search_path = '' as $$
declare
  v_school bigint := private.admin_school_id();
  v_pin text := private.random_pin(4);
  v_salt text := private.new_salt();
  v_id bigint;
begin
  perform private.require_editor(v_school);
  insert into public.staff (school_id, staff_code, full_name, role, phone, photo_seed, pin_hash, pin_salt)
  values (v_school, upper(trim(p_staff_code)), trim(p_full_name), trim(coalesce(p_role, '')), trim(coalesce(p_phone, '')),
          (get_byte(extensions.gen_random_bytes(1), 0)), private.hash_pin(v_pin, v_salt), v_salt)
  returning id into v_id;
  return query select v_id, v_pin;
end $$;

create or replace function public.reset_staff_pin(p_staff_id bigint) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_school bigint;
  v_pin text := private.random_pin(4);
  v_salt text := private.new_salt();
begin
  select school_id into v_school from public.staff where id = p_staff_id;
  perform private.require_editor(v_school);
  update public.staff set pin_salt = v_salt, pin_hash = private.hash_pin(v_pin, v_salt), updated_at = now()
  where id = p_staff_id;
  return v_pin;
end $$;

-- Phone settings PIN (4 to 6 digits), checked offline by every phone.
create or replace function public.set_phone_settings_pin(p_pin text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_school bigint := private.admin_school_id();
  v_salt text := private.new_salt();
begin
  perform private.require_editor(v_school);
  if not private.pin_format_ok(p_pin) then
    raise exception 'The phone settings PIN must be 4 to 6 digits' using errcode = '22023';
  end if;
  update public.schools set device_admin_pin_salt = v_salt, device_admin_pin_hash = private.hash_pin(p_pin, v_salt), updated_at = now()
  where id = v_school;
end $$;

-- ------------------------------------------------------------------ enrolment codes

-- One-time code, valid 10 minutes: ENR-XXXX-XXXX (no I, O, 0, 1).
create or replace function public.issue_enrol_code() returns public.enrol_codes
language plpgsql security definer set search_path = '' as $$
declare
  v_school bigint := private.admin_school_id();
  v_alpha constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea := extensions.gen_random_bytes(8);
  v_s text := '';
  v_row public.enrol_codes;
begin
  perform private.require_editor(v_school);
  for i in 0..7 loop
    v_s := v_s || substr(v_alpha, get_byte(v_bytes, i) % 32 + 1, 1);
  end loop;
  insert into public.enrol_codes (code, school_id, created_by, expires_at)
  values ('ENR-' || substr(v_s, 1, 4) || '-' || substr(v_s, 5, 4), v_school, auth.uid(), now() + interval '10 minutes')
  returning * into v_row;
  return v_row;
end $$;

-- API only: atomically use a code. Returns {"ok": true, "school_id"} or {"ok": false, "error"}.
create or replace function public.consume_enrol_code(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.enrol_codes;
begin
  select * into v_row from public.enrol_codes where code = upper(trim(p_code)) for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'That enrolment code is not known.');
  elsif v_row.used_at is not null then
    return jsonb_build_object('ok', false, 'error', 'That enrolment code was already used.');
  elsif v_row.expires_at < now() then
    return jsonb_build_object('ok', false, 'error', 'That enrolment code has expired. Make a new one.');
  end if;
  update public.enrol_codes set used_at = now() where code = v_row.code;
  return jsonb_build_object('ok', true, 'school_id', v_row.school_id, 'code', v_row.code);
end $$;

-- ------------------------------------------------------------------ update policy

create or replace function private.update_policy_before() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE'
     and new.signing_cert_sha256 is distinct from old.signing_cert_sha256
     and old.signing_cert_sha256 is not null
     and auth.uid() is not null
     and not private.admin_is_owner() then
    raise exception 'Only the owner can change the release signing certificate' using errcode = '42501';
  end if;
  if new.min_version_code > 0
     and (tg_op = 'INSERT' or new.min_version_code > old.min_version_code or new.min_version_set_at is null) then
    new.min_version_set_at := now();
  end if;
  new.block_after := case
    when new.min_version_code > 0 and new.min_version_set_at is not null
      then new.min_version_set_at + make_interval(days => new.grace_days)
  end;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

create trigger update_policies_before
before insert or update on public.update_policies
for each row execute function private.update_policy_before();

-- "Force update": raise the minimum to the latest published version.
-- Returns the deadline and how many phones are still below it.
create or replace function public.force_update(p_grace_days integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_school bigint := private.admin_school_id();
  v_p public.update_policies;
begin
  perform private.require_editor(v_school);
  update public.update_policies
  set min_version_code = latest_version_code,
      grace_days = coalesce(p_grace_days, grace_days),
      min_version_set_at = case when min_version_code < latest_version_code then now() else min_version_set_at end
  where school_id = v_school
  returning * into v_p;
  if v_p.latest_version_code = 0 then
    raise exception 'Publish a release first';
  end if;
  return jsonb_build_object(
    'min_version_code', v_p.min_version_code,
    'block_after', v_p.block_after,
    'phones_below', (select count(*) from public.devices d
                     where d.school_id = v_school and d.status <> 'REMOVED' and d.app_version_code < v_p.min_version_code)
  );
end $$;

-- ------------------------------------------------------------------ per-device rate limit (API only)

-- Counts one request; true while the device is within p_limit requests per window.
create or replace function public.device_rate_hit(p_device_id bigint, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_window timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_hits integer;
begin
  insert into public.device_rate_limits (device_id, window_start, hits)
  values (p_device_id, v_window, 1)
  on conflict (device_id, window_start) do update set hits = public.device_rate_limits.hits + 1
  returning hits into v_hits;
  delete from public.device_rate_limits where device_id = p_device_id and window_start < v_window - interval '1 hour';
  return v_hits <= p_limit;
end $$;

-- ------------------------------------------------------------------ housekeeping triggers

create or replace function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger staff_touch before update on public.staff
for each row execute function private.touch_updated_at();
create trigger schools_touch before update on public.schools
for each row execute function private.touch_updated_at();

-- There must always be at least one active OWNER.
create or replace function private.keep_an_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.admins where school_id = old.school_id and role = 'OWNER' and active) then
    raise exception 'A school must keep at least one active owner';
  end if;
  return null;
end $$;

create trigger admins_keep_owner
after update or delete on public.admins
for each row execute function private.keep_an_owner();

-- ------------------------------------------------------------------ privileges on functions

revoke execute on all functions in schema private from public;
grant usage on schema private to authenticated;
grant execute on function
  private.admin_school_id(), private.admin_role(), private.admin_can_edit(), private.admin_is_owner()
  to authenticated;

-- API-only (service role): never callable from a browser session.
revoke execute on function
  public.ingest_record(bigint, jsonb, timestamptz, public.time_source, double precision, jsonb, integer),
  public.consume_enrol_code(text),
  public.device_rate_hit(bigint, integer, integer)
  from public, anon, authenticated;
grant execute on function
  public.ingest_record(bigint, jsonb, timestamptz, public.time_source, double precision, jsonb, integer),
  public.consume_enrol_code(text),
  public.device_rate_hit(bigint, integer, integer)
  to service_role;

-- Dashboard actions: signed-in admins only (each checks role and school itself).
revoke execute on function
  public.review_record(bigint, boolean, text),
  public.create_staff(text, text, text, text),
  public.reset_staff_pin(bigint),
  public.set_phone_settings_pin(text),
  public.issue_enrol_code(),
  public.force_update(integer)
  from public, anon;
grant execute on function
  public.review_record(bigint, boolean, text),
  public.create_staff(text, text, text, text),
  public.reset_staff_pin(bigint),
  public.set_phone_settings_pin(text),
  public.issue_enrol_code(),
  public.force_update(integer)
  to authenticated, service_role;
