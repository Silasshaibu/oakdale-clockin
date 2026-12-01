-- Only the verification service may promote a release or issue a signed gate poster.
revoke update (latest_version_code,min_version_code) on public.update_policies from authenticated;

revoke update (is_active) on public.app_releases from authenticated;
revoke update (signing_cert_sha256,apk_repo_url) on public.update_policies from authenticated;
create function public.office_release_settings(p_cert text,p_repo text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not private.admin_is_owner() then raise exception 'Only the owner can configure releases'; end if;
  if p_cert !~ '^[0-9a-f]{64}$' or p_repo !~ '^https://github[.]com/[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$' then
    raise exception 'Invalid certificate or repository'; end if;
  update public.update_policies set signing_cert_sha256=p_cert,apk_repo_url=p_repo where school_id=private.admin_school_id()
    and (signing_cert_sha256 is null or signing_cert_sha256=p_cert);
  if not found then raise exception 'The signing certificate is already pinned'; end if;
end $$;

create function private.office_editor(p_actor uuid,p_school bigint) returns void
language plpgsql set search_path='' as $$
begin
  perform 1 from public.admins where user_id=p_actor and school_id=p_school and active
    and not must_change_password and role in ('OWNER','HEAD_TEACHER') for share;
  if not found then raise exception 'Editor access required'; end if;
end $$;
create function public.office_publish(p_actor uuid,p_school bigint,p_version integer,p_name text,p_url text,
  p_sha text,p_size bigint,p_cert text,p_notes text,p_repo text) returns void
language plpgsql security definer set search_path='' as $$
declare policy public.update_policies;
begin
  perform private.office_editor(p_actor,p_school);
  select * into strict policy from public.update_policies where school_id=p_school for update;
  if policy.signing_cert_sha256 is distinct from p_cert or policy.apk_repo_url is distinct from p_repo
     or p_version<=policy.latest_version_code then raise exception 'Release policy changed or version is not newer'; end if;
  update public.app_releases set is_active=false where school_id=p_school and is_active;
  insert into public.app_releases(school_id,version_code,version_name,apk_url,sha256,size_bytes,signing_cert_sha256,release_notes,published_at,is_active)
    values(p_school,p_version,p_name,p_url,p_sha,p_size,p_cert,p_notes,now(),true)
    on conflict(school_id,version_code) do update set version_name=excluded.version_name,apk_url=excluded.apk_url,
    sha256=excluded.sha256,size_bytes=excluded.size_bytes,signing_cert_sha256=excluded.signing_cert_sha256,
    release_notes=excluded.release_notes,published_at=now(),is_active=true where app_releases.published_at is null;
  if not found then raise exception 'Version already published'; end if;
  update public.update_policies set latest_version_code=p_version where school_id=p_school;
  insert into public.audit_log(school_id,actor_type,actor_id,action,details) values
    (p_school,'ADMIN',p_actor::text,'release.publish',jsonb_build_object('version_code',p_version));
end $$;
create function public.office_gate(p_actor uuid,p_school bigint,p_id bigint,p_key text,p_payload text,p_label text) returns void
language plpgsql security definer set search_path='' as $$
declare kid text := 'school-' || p_school;
begin
  perform private.office_editor(p_actor,p_school);
  perform 1 from public.schools where id=p_school for update;
  insert into public.qr_keys(id,school_id,public_key_hex) values(kid,p_school,p_key) on conflict(id) do nothing;
  if not exists(select 1 from public.qr_keys where id=kid and public_key_hex=p_key and school_id=p_school and retired_at is null)
    then raise exception 'Configured QR key differs'; end if;
  update public.schools set qr_signing_key_id=kid where id=p_school;
  update public.qr_codes set revoked_at=now() where school_id=p_school and revoked_at is null;
  insert into public.qr_codes(id,school_id,key_id,gate_label,payload,signature)
    values(p_id,p_school,kid,p_label,p_payload,split_part(p_payload,'.',3));
  insert into public.audit_log(school_id,actor_type,actor_id,action,target_id)
    values(p_school,'ADMIN',p_actor::text,'gate.issue',p_id::text);
end $$;
revoke all on function public.office_publish(uuid,bigint,integer,text,text,text,bigint,text,text,text),
  public.office_gate(uuid,bigint,bigint,text,text,text),private.office_editor(uuid,bigint) from public,anon,authenticated;
grant execute on function public.office_publish(uuid,bigint,integer,text,text,text,bigint,text,text,text),
  public.office_gate(uuid,bigint,bigint,text,text,text) to service_role;
revoke all on function public.office_release_settings(text,text) from public,anon;
grant execute on function public.office_release_settings(text,text) to authenticated;
drop policy enrol_codes_read on public.enrol_codes;
create policy enrol_codes_read on public.enrol_codes for select to authenticated using
  (school_id=private.admin_school_id() and private.admin_can_edit());

create function public.office_force_version(p_version integer,p_grace integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare p public.update_policies;
begin
  select * into strict p from public.update_policies where school_id=private.admin_school_id() for update;
  perform private.require_editor(p.school_id);
  if p_grace is null or p_grace not between 0 and 90 or p.latest_version_code is distinct from p_version
    or not exists(select 1 from public.app_releases where school_id=p.school_id and version_code=p_version
      and signing_cert_sha256=p.signing_cert_sha256 and is_active and published_at<=now())
    then raise exception 'Refresh and choose a verified published version'; end if;
  return public.force_update(p_grace);
end $$;
revoke all on function public.force_update(integer) from public,anon,authenticated;
revoke all on function public.office_force_version(integer,integer) from public,anon;
grant execute on function public.office_force_version(integer,integer) to authenticated;
