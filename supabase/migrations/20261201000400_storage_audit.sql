-- Oakdale Staff Clock-In v2: private storage buckets and the audit trail.

-- ------------------------------------------------------------------ storage buckets (all private)
-- Object paths start with the school id so policies can scope them:
--   selfies/<school_id>/<yyyy-mm>/<client_uuid>.jpg     (uploaded by the API)
--   reference-photos/<school_id>/<staff_id>.jpg          (uploaded from the dashboard)
--   apks/<school_id>/<version_code>/oakdale-clockin.apk  (later, when the repo goes private)

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('selfies',          'selfies',          false, 2 * 1024 * 1024,   array['image/jpeg']),
  ('reference-photos', 'reference-photos', false, 5 * 1024 * 1024,   array['image/jpeg', 'image/png', 'image/webp']),
  ('apks',             'apks',             false, 150 * 1024 * 1024, array['application/vnd.android.package-archive', 'application/octet-stream'])
on conflict (id) do nothing;

-- Selfies: dashboard users of the school can read (the dashboard hands out
-- short-lived signed URLs). Only the API writes them.
create policy "selfies read own school" on storage.objects for select to authenticated
  using (bucket_id = 'selfies'
         and (storage.foldername(name))[1] = (select private.admin_school_id())::text);

create policy "reference photos read own school" on storage.objects for select to authenticated
  using (bucket_id = 'reference-photos'
         and (storage.foldername(name))[1] = (select private.admin_school_id())::text);
create policy "reference photos insert by editors" on storage.objects for insert to authenticated
  with check (bucket_id = 'reference-photos'
              and (storage.foldername(name))[1] = (select private.admin_school_id())::text
              and (select private.admin_can_edit()));
create policy "reference photos update by editors" on storage.objects for update to authenticated
  using (bucket_id = 'reference-photos'
         and (storage.foldername(name))[1] = (select private.admin_school_id())::text
         and (select private.admin_can_edit()));
create policy "reference photos delete by editors" on storage.objects for delete to authenticated
  using (bucket_id = 'reference-photos'
         and (storage.foldername(name))[1] = (select private.admin_school_id())::text
         and (select private.admin_can_edit()));

-- apks: no policies -> service role (API) only.

-- ------------------------------------------------------------------ audit trail

-- Logs every change to admin-managed tables with who made it. Secret columns are
-- never copied into the log; a changed PIN or token shows as "changed".
create or replace function private.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_hidden constant text[] := array['pin_hash', 'pin_salt', 'token_hash', 'device_admin_pin_hash',
                                    'device_admin_pin_salt', 'thumb_jpeg_b64', 'updated_at', 'updated_by'];
  v_secret constant text[] := array['pin_hash', 'token_hash', 'device_admin_pin_hash'];
  v_details jsonb := '{}'::jsonb;
  v_row jsonb := coalesce(v_new, v_old);
  v_uid uuid := auth.uid();
  k text;
begin
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(v_new) loop
      if (v_new -> k) is distinct from (v_old -> k) then
        if k = any (v_secret) then
          v_details := v_details || jsonb_build_object(k, 'changed');
        elsif k <> all (v_hidden) then
          v_details := v_details || jsonb_build_object(k, jsonb_build_object('from', v_old -> k, 'to', v_new -> k));
        end if;
      end if;
    end loop;
    if v_details = '{}'::jsonb then
      return null;
    end if;
  else
    v_details := v_row - v_hidden;
  end if;

  insert into public.audit_log (school_id, actor_type, actor_id, actor_label, action, target_type, target_id, details)
  values (
    case when tg_table_name = 'schools' then (v_row ->> 'id')::bigint else (v_row ->> 'school_id')::bigint end,
    case when v_uid is null then 'SYSTEM' else 'ADMIN' end,
    v_uid::text,
    (select a.name from public.admins a where a.user_id = v_uid),
    tg_table_name || '.' || lower(tg_op),
    tg_table_name,
    coalesce(v_row ->> 'id', v_row ->> 'code', v_row ->> 'school_id'),
    v_details
  );
  return null;
end $$;

create trigger audit_schools after update on public.schools
  for each row execute function private.audit_row();
create trigger audit_staff after insert or update or delete on public.staff
  for each row execute function private.audit_row();
create trigger audit_holidays after insert or update or delete on public.holidays
  for each row execute function private.audit_row();
create trigger audit_qr_codes after insert or update on public.qr_codes
  for each row execute function private.audit_row();
create trigger audit_enrol_codes after insert on public.enrol_codes
  for each row execute function private.audit_row();
create trigger audit_admins after insert or update or delete on public.admins
  for each row execute function private.audit_row();
create trigger audit_app_releases after insert or update or delete on public.app_releases
  for each row execute function private.audit_row();
create trigger audit_update_policies after insert or update on public.update_policies
  for each row execute function private.audit_row();
-- Phones: only the office's decisions, not every heartbeat.
create trigger audit_devices_insert after insert on public.devices
  for each row execute function private.audit_row();
create trigger audit_devices_admin after update on public.devices
  for each row
  when (old.label is distinct from new.label
     or old.owner_staff_id is distinct from new.owner_staff_id
     or old.status is distinct from new.status
     or old.approved is distinct from new.approved
     or old.hmac_key_version is distinct from new.hmac_key_version)
  execute function private.audit_row();
