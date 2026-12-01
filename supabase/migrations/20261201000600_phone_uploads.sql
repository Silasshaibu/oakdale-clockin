-- All entry points are called only by the web API with its server credential.
create function public.enrol_phone(p_admin uuid, p_code text, p_uuid text, p_model text,
  p_version_name text, p_version integer, p_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  school bigint;
  phone public.devices;
  config jsonb;
begin
  if p_admin is not null and p_code is null then
    select school_id into school from public.admins where user_id = p_admin and active
      and not must_change_password and role in ('OWNER','HEAD_TEACHER') for share;
  elsif p_code is not null and p_admin is null then
    select school_id into school from public.enrol_codes where code = p_code
      and used_at is null and expires_at > clock_timestamp() for update;
  end if;
  if school is null then return '{"error":"unauthorized"}'; end if;

  insert into public.devices as d (school_id, device_uuid, label, android_model, app_version,
    app_version_code, token_hash, last_seen_at)
    values (school,p_uuid,'Phone (' || p_model || ')',p_model,p_version_name,p_version,p_hash,now())
    on conflict (school_id,device_uuid) do update set token_hash = excluded.token_hash,
      android_model = excluded.android_model, app_version = excluded.app_version,
      app_version_code = excluded.app_version_code, last_seen_at = now(),
      hmac_key_version = d.hmac_key_version + 1
    where d.approved and d.status = 'ACTIVE' and d.suspended_at is null and d.revoked_at is null
    returning * into phone;
  if not found then return '{"error":"unauthorized"}'; end if;
  update public.enrol_codes set used_at = now(), used_by_device = phone.id where code = p_code;
  select jsonb_build_object('school_id',s.id,'name',s.name,'tz_offset_minutes',s.tz_offset_minutes,
    'geofence_lat',s.geofence_lat,'geofence_lng',s.geofence_lng,'geofence_radius_m',s.geofence_radius_m,
    'resumption_time',s.resumption_time,'grace_minutes',s.grace_minutes,'closing_time',s.closing_time,
    'device_admin_pin_hash',s.device_admin_pin_hash,'device_admin_pin_salt',s.device_admin_pin_salt,
    'clock_out_required',s.clock_out_required,'working_days',s.working_days,'max_sync_delay_hours',s.max_sync_delay_hours)
    into config from public.schools s where s.id=school;
  return jsonb_build_object('school_id',school,'device_id',phone.id,'label',phone.label,
    'key_version',phone.hmac_key_version,'config',config,'server_time',now());
end $$;

create function private.active_upload_phone(p_hash text) returns public.devices
language sql volatile set search_path = '' as $$
  select d.* from public.devices d where d.token_hash=p_hash and d.approved and d.status='ACTIVE'
    and d.suspended_at is null and d.revoked_at is null for update
$$;

create function public.upload_context(p_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.devices := private.active_upload_phone(p_hash);
begin
  if d.id is null then return '{"error":"unauthorized"}'; end if;
  if not public.device_rate_hit(d.id,60,60) then return '{"error":"rate_limited"}'; end if;
  return (select jsonb_build_object('school_id',d.school_id,'device_uuid',d.device_uuid,
    'key_version',d.hmac_key_version,'owner',d.owner_staff_id,'lat',s.geofence_lat,
    'lng',s.geofence_lng,'radius',s.geofence_radius_m,'delay',s.max_sync_delay_hours)
    from public.schools s where s.id=d.school_id);
end $$;

create function public.save_phone_batch(p_hash text,p_version integer,p_pending integer,p_items jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.devices := private.active_upload_phone(p_hash);
  item jsonb;
  payload jsonb;
  existing public.attendance_records;
  results jsonb := '[]';
  reason text;
begin
  if d.id is null then return '{"error":"unauthorized"}'; end if;
  if jsonb_array_length(p_items)>50 then return '{"error":"invalid_batch"}'; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    payload := item->'payload';
    reason := null;
    if (payload->>'school_id')::bigint <> d.school_id or payload->>'device_uuid' <> d.device_uuid then
      reason := 'record belongs to another phone or school';
    elsif not exists(select 1 from public.staff where school_id=d.school_id and id=(payload->>'staff_id')::bigint) then
      reason := 'unknown staff member';
    else
      perform public.ingest_record(d.id,payload,(item->>'trusted')::timestamptz,
        (item->>'source')::public.time_source,(item->>'distance')::double precision,item->'flags',p_version);
      select * into strict existing from public.attendance_records where client_uuid=(payload->>'client_uuid')::uuid;
      if existing.device_id <> d.id or existing.hmac <> payload->>'hmac' then
        reason := 'client_uuid already used by a different record';
      end if;
    end if;
    results := results || jsonb_build_array(jsonb_build_object('uuid',payload->>'client_uuid',
      'reason',reason,'needs_photo',reason is null and existing.selfie_path is null,
      'flags',case when reason is null then coalesce((select jsonb_agg(code order by id) from
        public.attendance_flags where record_id=existing.id),'[]'::jsonb) end));
  end loop;
  update public.devices set last_seen_at=now(), pending_count=coalesce(p_pending,pending_count),
    app_version_code=p_version where id=d.id;
  return jsonb_build_object('results',results,'server_time',now());
end $$;

-- Prepare and finish derive the same private object path. A retry writes the same verified bytes.
create function public.phone_selfie(p_hash text,p_uuid uuid,p_digest text,p_finish boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.devices := private.active_upload_phone(p_hash);
  rec public.attendance_records;
  object_path text;
begin
  if d.id is null then return '{"error":"unauthorized"}'; end if;
  if not p_finish and not public.device_rate_hit(d.id,60,60) then return '{"error":"rate_limited"}'; end if;
  select * into rec from public.attendance_records where client_uuid=p_uuid and device_id=d.id for update;
  if not found then return '{"error":"record_not_found"}'; end if;
  if rec.selfie_sha256 <> p_digest then return '{"error":"SHA256_MISMATCH"}'; end if;
  object_path := d.school_id || '/' || to_char(rec.local_date,'YYYY-MM') || '/' || p_uuid || '.jpg';
  if p_finish and rec.selfie_path is null then
    update public.attendance_records set selfie_path=object_path,selfie_uploaded_at=now() where id=rec.id;
  end if;
  return jsonb_build_object('path',object_path,'uploaded',rec.selfie_path is not null or p_finish);
end $$;

revoke all on function private.active_upload_phone(text) from public,anon,authenticated;
revoke all on function public.enrol_phone(uuid,text,text,text,text,integer,text),
  public.upload_context(text),public.save_phone_batch(text,integer,integer,jsonb),
  public.phone_selfie(text,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.enrol_phone(uuid,text,text,text,text,integer,text),
  public.upload_context(text),public.save_phone_batch(text,integer,integer,jsonb),
  public.phone_selfie(text,uuid,text,boolean) to service_role;
