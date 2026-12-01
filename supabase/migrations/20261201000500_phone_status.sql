-- Both operations authenticate and update the same locked phone within one transaction.
create function public.phone_status(p_token_hash text, p_version integer, p_operation text,
  p_since timestamptz default null, p_pending integer default null,
  p_battery integer default null, p_version_name text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  phone public.devices;
  result jsonb;
  school_config jsonb;
  signing_key text;
begin
  select * into phone from public.devices where token_hash = p_token_hash for update;
  if not found or not phone.approved or phone.status <> 'ACTIVE'
      or phone.revoked_at is not null or phone.suspended_at is not null then
    return jsonb_build_object('error', 'unauthorized');
  end if;
  if p_version is null or p_version < 1 or p_operation is null or
     p_operation not in ('heartbeat', 'bootstrap') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if p_operation = 'heartbeat' and (p_pending is null or p_pending < 0 or
      p_battery is null or p_battery not between 0 and 100 or length(p_version_name) > 100) then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not public.device_rate_hit(phone.id, 60, 60) then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  update public.devices set last_seen_at = now(), app_version_code = p_version,
    pending_count = case when p_operation = 'heartbeat' then p_pending else pending_count end,
    battery = case when p_operation = 'heartbeat' then p_battery else battery end,
    app_version = case when p_operation = 'heartbeat' then coalesce(p_version_name,app_version) else app_version end
  where id = phone.id;

  select jsonb_build_object('server_time', now(), 'update_policy', jsonb_build_object(
    'latest', coalesce(r.version_code,0), 'min', least(coalesce(p.min_version_code,0),coalesce(r.version_code,0)),
    'grace_until', p.block_after, 'apk_url', r.apk_url, 'sha256', r.sha256,
    'size', r.size_bytes, 'notes', r.release_notes, 'signing_cert_sha256', r.signing_cert_sha256))
    into result from public.schools s
    left join public.update_policies p on p.school_id = s.id
    left join public.app_releases r on r.school_id = s.id and r.version_code = p.latest_version_code
      and r.is_active and r.published_at <= now() and r.signing_cert_sha256 = p.signing_cert_sha256
    where s.id = phone.school_id;
  if p_operation = 'heartbeat' then return result; end if;

  select to_jsonb(c), s.qr_signing_key_id into school_config, signing_key from public.schools s
    cross join lateral (select s.id as school_id, s.name, s.tz_offset_minutes, s.geofence_lat,
      s.geofence_lng, s.geofence_radius_m, s.resumption_time, s.grace_minutes, s.closing_time,
      s.device_admin_pin_hash, s.device_admin_pin_salt, s.clock_out_required, s.working_days,
      s.max_sync_delay_hours) c where s.id = phone.school_id;

  return result || jsonb_build_object('config',school_config,'qr_key_id',signing_key,
    'qr_public_key',(select public_key_hex from public.qr_keys where id = signing_key
      and school_id = phone.school_id and retired_at is null),
    'revoked_qr_ids',coalesce((select jsonb_agg(id order by id) from public.qr_codes
      where school_id = phone.school_id and revoked_at is not null),'[]'::jsonb),
    'staff',coalesce((select jsonb_agg(to_jsonb(c) order by c.id) from (
      select id, full_name as name, staff_code, role, photo_seed, thumb_jpeg_b64, pin_hash,
        pin_salt, active, updated_at from public.staff where school_id = phone.school_id
        and (p_since is null or updated_at >= p_since)) c),'[]'::jsonb));
end $$;

revoke all on function public.phone_status(text,integer,text,timestamptz,integer,integer,text)
  from public, anon, authenticated;
grant execute on function public.phone_status(text,integer,text,timestamptz,integer,integer,text)
  to service_role;
