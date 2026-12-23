-- Phase 2: Supabase Auth integration and protected role/account operations.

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
    split_part(coalesce(new.email, 'user'), '@', 1)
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

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    new.id,
    'ACCOUNT_REGISTERED',
    'account',
    new.id,
    jsonb_build_object('email_verified', new.email_confirmed_at is not null)
  );

  return new;
end;
$$;

revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

create or replace function public.get_my_context()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', auth.uid(),
    'role', r.role,
    'profile_status', p.status,
    'email_verified', u.email_confirmed_at is not null
  )
  from public.profiles p
  join private.user_roles r on r.user_id = p.id
  join auth.users u on u.id = p.id
  where p.id = auth.uid();
$$;

revoke all on function public.get_my_context() from public, anon;
grant execute on function public.get_my_context() to authenticated, service_role;

create or replace function public.admin_set_account_status(
  target_user_id uuid,
  target_status text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_profile public.profiles%rowtype;
  normalized_status text := lower(btrim(target_status));
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  if not private.is_admin() then
    raise exception 'administrator permission required';
  end if;

  if normalized_status not in ('active', 'suspended') then
    raise exception 'invalid account status';
  end if;

  select *
    into target_profile
  from public.profiles
  where id = target_user_id
  for update;

  if not found then
    raise exception 'account not found';
  end if;

  if target_profile.status = normalized_status then
    return jsonb_build_object(
      'user_id', target_user_id,
      'status', normalized_status,
      'changed', false
    );
  end if;

  update public.profiles
  set status = normalized_status
  where id = target_user_id;

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    auth.uid(),
    case
      when normalized_status = 'suspended' then 'USER_SUSPENDED'
      else 'USER_REACTIVATED'
    end,
    'account',
    target_user_id,
    jsonb_build_object(
      'previous_status', target_profile.status,
      'new_status', normalized_status
    )
  );

  return jsonb_build_object(
    'user_id', target_user_id,
    'status', normalized_status,
    'changed', true
  );
end;
$$;

revoke all on function public.admin_set_account_status(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_set_account_status(uuid, text) to authenticated;

create or replace function public.bootstrap_first_admin(target_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  active_admin_count integer;
begin
  select count(*)
    into active_admin_count
  from private.user_roles r
  join public.profiles p on p.id = r.user_id
  where r.role = 'admin'
    and p.status = 'active';

  if active_admin_count <> 0 then
    raise exception 'an active administrator already exists';
  end if;

  if not exists (
    select 1
    from auth.users u
    join public.profiles p on p.id = u.id
    where u.id = target_user_id
      and p.status = 'active'
  ) then
    raise exception 'target account not found or inactive';
  end if;

  insert into private.user_roles (
    user_id,
    role,
    created_at,
    created_by
  ) values (
    target_user_id,
    'admin',
    timezone('utc', now()),
    target_user_id
  )
  on conflict (user_id) do update
  set role = excluded.role,
      created_by = excluded.created_by;

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    null,
    'ADMIN_PROVISIONED',
    'account',
    target_user_id,
    jsonb_build_object(
      'method', 'trusted_bootstrap',
      'bootstrap_subject', target_user_id
    )
  );

  return jsonb_build_object(
    'user_id', target_user_id,
    'role', 'admin'
  );
end;
$$;

revoke all on function public.bootstrap_first_admin(uuid) from public, anon, authenticated;
grant execute on function public.bootstrap_first_admin(uuid) to service_role;
