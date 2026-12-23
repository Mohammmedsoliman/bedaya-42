-- One login identity per apartment: the apartment number is the username.
-- The public never reads the configured shared signup code.

create unique index apartment_members_one_active_user_per_apartment
  on public.apartment_members (apartment_id)
  where status = 'active';

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  full_name text;
  avatar_url text;
begin
  full_name := coalesce(
    nullif(btrim(new.raw_user_meta_data->>'full_name'), ''),
    nullif(btrim(new.raw_user_meta_data->>'name'), ''),
    'Resident'
  );

  avatar_url := nullif(btrim(new.raw_user_meta_data->>'avatar_url'), '');
  if avatar_url is not null and avatar_url !~* '^https://'
  then
    avatar_url := null;
  end if;

  insert into public.profiles (
    id,
    full_name,
    avatar_url,
    phone_number,
    status
  ) values (
    new.id,
    full_name,
    avatar_url,
    nullif(btrim(new.raw_user_meta_data->>'phone_number'), ''),
    'active'
  )
  on conflict (id) do nothing;

  insert into private.user_roles (user_id, role, created_at, created_by)
  values (new.id, 'user', timezone('utc', now()), null)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

create table private.signup_code_settings (
  singleton boolean primary key default true check (singleton),
  code_hash text not null,
  enabled boolean not null default true,
  updated_at timestamptz not null default timezone('utc', now())
);

create table private.signup_code_attempt_limits (
  source_hash bytea primary key,
  window_started_at timestamptz not null default timezone('utc', now()),
  failed_attempts integer not null default 0,
  locked_until timestamptz
);

alter table private.signup_code_settings enable row level security;
alter table private.signup_code_attempt_limits enable row level security;
revoke all on table private.signup_code_settings from public, anon, authenticated;
revoke all on table private.signup_code_attempt_limits from public, anon, authenticated;
grant select, insert, update, delete on table private.signup_code_settings to service_role;
grant select, insert, update, delete on table private.signup_code_attempt_limits to service_role;

create or replace function private.set_signup_access_code(input_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if input_code is null or length(input_code) < 4 or length(input_code) > 128 then
    raise exception 'signup code must be between 4 and 128 characters';
  end if;

  insert into private.signup_code_settings (
    singleton,
    code_hash,
    enabled,
    updated_at
  ) values (
    true,
    extensions.crypt(input_code, extensions.gen_salt('bf', 12)),
    true,
    timezone('utc', now())
  )
  on conflict (singleton) do update
  set code_hash = excluded.code_hash,
      enabled = true,
      updated_at = timezone('utc', now());

  delete from private.signup_code_attempt_limits;
end;
$$;

create or replace function private.is_signup_access_code_valid(
  input_code text,
  source_key text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  source_digest bytea;
  limit_row private.signup_code_attempt_limits%rowtype;
  code_matches boolean;
begin
  if input_code is null or source_key is null or length(source_key) > 256 then
    return false;
  end if;

  source_digest := extensions.digest(source_key, 'sha256');

  insert into private.signup_code_attempt_limits (
    source_hash,
    window_started_at,
    failed_attempts,
    locked_until
  ) values (
    source_digest,
    timezone('utc', now()),
    0,
    null
  )
  on conflict (source_hash) do nothing;

  select *
    into limit_row
  from private.signup_code_attempt_limits
  where source_hash = source_digest
  for update;

  if found and limit_row.locked_until > timezone('utc', now()) then
    return false;
  end if;

  select coalesce((
    select s.enabled and extensions.crypt(input_code, s.code_hash) = s.code_hash
    from private.signup_code_settings s
    where s.singleton = true
  ), false)
  into code_matches;

  if code_matches then
    delete from private.signup_code_attempt_limits
    where source_hash = source_digest;
    return true;
  end if;

  update private.signup_code_attempt_limits
  set failed_attempts = case
        when window_started_at < timezone('utc', now()) - interval '1 hour'
          then 1
        else failed_attempts + 1
      end,
      window_started_at = case
        when window_started_at < timezone('utc', now()) - interval '1 hour'
          then timezone('utc', now())
        else window_started_at
      end,
      locked_until = case
        when window_started_at < timezone('utc', now()) - interval '1 hour'
          then null
        when failed_attempts + 1 >= 5
          then timezone('utc', now()) + interval '1 hour'
        else locked_until
      end
  where source_hash = source_digest;

  return false;
end;
$$;

create or replace function private.available_apartment_for_signup(input_unit_number text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.id
  from public.apartments a
  where lower(btrim(a.unit_number)) = lower(btrim(input_unit_number))
    and a.status = 'active'
    and not exists (
      select 1
      from public.apartment_members m
      where m.apartment_id = a.id
        and m.status = 'active'
    )
  limit 1;
$$;

create or replace function private.complete_unit_signup(
  target_user_id uuid,
  input_unit_number text,
  input_code text,
  source_key text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_apartment_id uuid;
begin
  if not private.is_signup_access_code_valid(input_code, source_key) then
    raise exception 'signup not allowed';
  end if;

  select a.id
    into target_apartment_id
  from public.apartments a
  where lower(btrim(a.unit_number)) = lower(btrim(input_unit_number))
    and a.status = 'active'
  for update;

  if target_apartment_id is null or exists (
    select 1
    from public.apartment_members m
    where m.apartment_id = target_apartment_id
      and m.status = 'active'
  ) then
    raise exception 'signup not allowed';
  end if;

  insert into public.apartment_members (
    apartment_id,
    user_id,
    status,
    joined_at
  ) values (
    target_apartment_id,
    target_user_id,
    'active',
    timezone('utc', now())
  );

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    target_user_id,
    'ACCOUNT_REGISTERED',
    'account',
    target_user_id,
    jsonb_build_object('source', 'signup_code')
  );

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    target_user_id,
    'MEMBERSHIP_CREATED',
    'apartment',
    target_apartment_id,
    jsonb_build_object('source', 'signup_code')
  );
end;
$$;

revoke all on function private.set_signup_access_code(text) from public, anon, authenticated;
revoke all on function private.is_signup_access_code_valid(text, text) from public, anon, authenticated;
revoke all on function private.available_apartment_for_signup(text) from public, anon, authenticated;
revoke all on function private.complete_unit_signup(uuid, text, text, text) from public, anon, authenticated;

grant execute on function private.set_signup_access_code(text) to service_role;
grant execute on function private.is_signup_access_code_valid(text, text) to service_role;
grant execute on function private.available_apartment_for_signup(text) to service_role;
grant execute on function private.complete_unit_signup(uuid, text, text, text) to service_role;

create or replace function public.internal_signup_code_is_valid(input_code text, source_key text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select private.is_signup_access_code_valid(input_code, source_key);
$$;

create or replace function public.internal_set_signup_access_code(input_code text)
returns void
language sql
security definer
set search_path = ''
as $$
  select private.set_signup_access_code(input_code);
$$;

create or replace function public.internal_available_apartment_for_signup(input_unit_number text)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select private.available_apartment_for_signup(input_unit_number);
$$;

create or replace function public.internal_complete_unit_signup(
  target_user_id uuid,
  input_unit_number text,
  input_code text,
  source_key text
)
returns void
language sql
security definer
set search_path = ''
as $$
  select private.complete_unit_signup(target_user_id, input_unit_number, input_code, source_key);
$$;

revoke all on function public.internal_signup_code_is_valid(text, text) from public, anon, authenticated;
revoke all on function public.internal_set_signup_access_code(text) from public, anon, authenticated;
revoke all on function public.internal_available_apartment_for_signup(text) from public, anon, authenticated;
revoke all on function public.internal_complete_unit_signup(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.internal_signup_code_is_valid(text, text) to service_role;
grant execute on function public.internal_set_signup_access_code(text) to service_role;
grant execute on function public.internal_available_apartment_for_signup(text) to service_role;
grant execute on function public.internal_complete_unit_signup(uuid, text, text, text) to service_role;
