-- Oakdale Staff Clock-In v2: starting data (run ONCE, after the migrations).
-- Same school, staff and admin logins as the desktop demo (seed.rs). Safe to re-run:
-- every insert skips rows that already exist.
--
-- DEMO CREDENTIALS - this repo is public, so these are known to anyone:
--   staff PINs        OD-001..OD-010  ->  1001..1010
--   phone settings PIN                 ->  2468
--   owner@oakdale.test / owner123, head@oakdale.test / head123, bursar@oakdale.test / bursar123
-- The three admin logins are flagged must_change_password: the dashboard makes each
-- person choose a new password at first sign-in. Reset staff PINs before real use.

-- ------------------------------------------------------------------ school

insert into public.schools (
  id, name, address, timezone, tz_offset_minutes, geofence_lat, geofence_lng, geofence_radius_m,
  resumption_time, grace_minutes, closing_time, clock_out_required, max_sync_delay_hours, working_days,
  qr_signing_key_id
) overriding system value values (
  1, 'Oakdale Nursery & Primary School', '12 Example Close, Ibadan', 'Africa/Lagos', 60,
  7.37750, 3.94700, 100, '07:45', 10, '14:30', true, 72, '{0,1,2,3,4}', null
) on conflict (id) do nothing;

-- Phone settings PIN 2468 (only if not set yet)
update public.schools
set device_admin_pin_salt = s.salt, device_admin_pin_hash = private.hash_pin('2468', s.salt)
from (select private.new_salt() as salt) s
where id = 1 and device_admin_pin_hash = '';

insert into public.update_policies (school_id, latest_version_code, min_version_code, grace_days, apk_source)
values (1, 0, 0, 7, 'github')
on conflict (school_id) do nothing;

-- ------------------------------------------------------------------ staff (PIN = 1000 + n)

with v as (
  -- one fresh salt per person (volatile call in the select list runs per row)
  select n, name, role, private.new_salt() as salt
  from (values
  (1,  'Adaeze Okafor', 'Head Teacher'),
  (2,  'Musa Ibrahim',  'Primary 3 Teacher'),
  (3,  'Funke Adeyemi', 'Nursery 1 Teacher'),
  (4,  'Chinedu Eze',   'Primary 5 Teacher'),
  (5,  'Aisha Bello',   'Primary 1 Teacher'),
  (6,  'Tunde Bakare',  'Primary 2 Teacher'),
  (7,  'Ngozi Nwosu',   'Nursery 2 Teacher'),
  (8,  'Emeka Obi',     'Primary 4 Teacher'),
  (9,  'Halima Yusuf',  'Accounts Officer'),
  (10, 'Samuel Okon',   'Security / Gateman')
  ) as t(n, name, role)
)
insert into public.staff (id, school_id, staff_code, full_name, role, phone, photo_seed, pin_salt, pin_hash, created_at, updated_at)
overriding system value
select n, 1, format('OD-%s', lpad(n::text, 3, '0')), name, role,
       format('0803 000 %s', lpad((1000 + (n - 1) * 37)::text, 4, '0')),
       17 + (n - 1) * 7,
       salt, private.hash_pin((1000 + n)::text, salt),
       now() - interval '60 days', now() - interval '60 days'
from v
on conflict (id) do nothing;

-- ------------------------------------------------------------------ public holidays (fixed dates)

insert into public.holidays (school_id, date, label)
select 1, make_date(y, m, d), label
from (values (1, 1, 'New Year''s Day'), (5, 1, 'Workers'' Day'), (6, 12, 'Democracy Day'),
             (10, 1, 'Independence Day'), (12, 25, 'Christmas Day'), (12, 26, 'Boxing Day')) as h(m, d, label)
cross join (select extract(year from now() at time zone 'Africa/Lagos')::int as y
            union select extract(year from now() at time zone 'Africa/Lagos')::int + 1) years
on conflict (school_id, date) do nothing;

-- ------------------------------------------------------------------ dashboard logins (Supabase Auth)

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  email_change_token_current, phone_change, phone_change_token, reauthentication_token
)
select '00000000-0000-0000-0000-000000000000', id::uuid, 'authenticated', 'authenticated', email,
       extensions.crypt(pw, extensions.gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('name', name), now(), now(),
       '', '', '', '', '', '', '', ''
from (values
  ('0dadc0de-0000-4000-8000-000000000001', 'owner@oakdale.test',  'owner123',  'Mrs. Folake Adewale'),
  ('0dadc0de-0000-4000-8000-000000000002', 'head@oakdale.test',   'head123',   'Adaeze Okafor'),
  ('0dadc0de-0000-4000-8000-000000000003', 'bursar@oakdale.test', 'bursar123', 'Halima Yusuf')
) as v(id, email, pw, name)
on conflict (id) do nothing;

insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select gen_random_uuid(), u.id, u.id::text,
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
       'email', now(), now(), now()
from auth.users u
where u.id in ('0dadc0de-0000-4000-8000-000000000001', '0dadc0de-0000-4000-8000-000000000002',
               '0dadc0de-0000-4000-8000-000000000003')
on conflict do nothing;

insert into public.admins (school_id, user_id, name, email, role, must_change_password)
values
  (1, '0dadc0de-0000-4000-8000-000000000001', 'Mrs. Folake Adewale', 'owner@oakdale.test',  'OWNER',        true),
  (1, '0dadc0de-0000-4000-8000-000000000002', 'Adaeze Okafor',       'head@oakdale.test',   'HEAD_TEACHER', true),
  (1, '0dadc0de-0000-4000-8000-000000000003', 'Halima Yusuf',        'bursar@oakdale.test', 'BURSAR',       true)
on conflict (user_id) do nothing;

-- ------------------------------------------------------------------ keep identity counters ahead of seeded ids

select setval(pg_get_serial_sequence('public.schools', 'id'), greatest((select max(id) from public.schools), 1));
select setval(pg_get_serial_sequence('public.staff', 'id'), greatest((select max(id) from public.staff), 1));
