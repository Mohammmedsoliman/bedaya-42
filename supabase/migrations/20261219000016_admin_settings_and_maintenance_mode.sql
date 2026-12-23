create table private.portal_settings (
  singleton boolean primary key default true check (singleton),
  maintenance_mode boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into private.portal_settings (singleton, maintenance_mode)
values (true, false)
on conflict (singleton) do nothing;

alter table private.portal_settings enable row level security;
revoke all on table private.portal_settings from public, anon, authenticated, service_role;

create or replace function public.admin_get_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'signup_code_configured',
    coalesce((
      select settings.enabled
      from private.signup_code_settings settings
      where settings.singleton = true
    ), false),
    'maintenance_mode',
    coalesce((
      select settings.maintenance_mode
      from private.portal_settings settings
      where settings.singleton = true
    ), false)
  );
end;
$$;

create or replace function public.admin_set_signup_access_code(input_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  perform private.set_signup_access_code(input_code);

  insert into public.audit_logs (actor_id, action, target_type, metadata)
  values (
    auth.uid(),
    'SIGNUP_ACCESS_CODE_UPDATED',
    'signup_code_settings',
    jsonb_build_object('configured', true)
  );

  return jsonb_build_object('configured', true);
end;
$$;

create or replace function public.admin_set_maintenance_mode(input_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  persisted_mode boolean;
  mode_changed boolean;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;
  if input_enabled is null then
    raise exception 'maintenance mode must be true or false' using errcode = '22023';
  end if;

  insert into private.portal_settings (singleton, maintenance_mode, updated_at)
  values (true, input_enabled, now())
  on conflict (singleton) do update
  set maintenance_mode = excluded.maintenance_mode,
      updated_at = excluded.updated_at
  where private.portal_settings.maintenance_mode is distinct from excluded.maintenance_mode
  returning maintenance_mode into persisted_mode;

  mode_changed := found;
  if not mode_changed then
    select settings.maintenance_mode
      into persisted_mode
    from private.portal_settings settings
    where settings.singleton = true;
  else
    insert into public.audit_logs (actor_id, action, target_type, metadata)
    values (
      auth.uid(),
      case when persisted_mode then 'MAINTENANCE_MODE_ENABLED' else 'MAINTENANCE_MODE_DISABLED' end,
      'portal_settings',
      jsonb_build_object('maintenance_mode', persisted_mode)
    );
  end if;

  return jsonb_build_object('maintenance_mode', persisted_mode);
end;
$$;

drop function if exists public.inspect_guest_pass(bytea);

create function public.inspect_guest_pass(input_token_hash bytea)
returns table (
  pass_id uuid,
  apartment_id uuid,
  expires_at timestamptz,
  maintenance_mode boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    gp.id,
    gp.apartment_id,
    gp.expires_at,
    coalesce((
      select settings.maintenance_mode
      from private.portal_settings settings
      where settings.singleton = true
    ), false)
  from public.guest_passes gp
  join public.apartments a on a.id = gp.apartment_id
  where input_token_hash is not null
    and octet_length(input_token_hash) = 32
    and gp.token_hash = input_token_hash
    and gp.revoked_at is null
    and gp.disabled_at is null
    and gp.expires_at > now()
    and (gp.max_uses is null or gp.uses_count < gp.max_uses)
    and a.status = 'active'
    and exists (
      select 1
      from public.apartment_members m
      join public.profiles p on p.id = m.user_id
      join private.user_roles r on r.user_id = m.user_id
      where m.user_id = gp.issued_by
        and m.apartment_id = gp.apartment_id
        and m.status = 'active'
        and p.status = 'active'
        and r.role = 'user'
    );
$$;

create or replace function public.claim_guest_gate_command(
  input_token_hash bytea,
  input_consume_use boolean
)
returns table (pass_id uuid, apartment_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if input_token_hash is null
     or octet_length(input_token_hash) <> 32
     or input_consume_use is null then
    raise exception 'invalid guest pass command' using errcode = '22023';
  end if;

  if input_consume_use and exists (
    select 1
    from private.portal_settings settings
    where settings.singleton = true
      and settings.maintenance_mode
  ) then
    raise exception 'Gate opening is disabled during maintenance' using errcode = '55000';
  end if;

  return query
  update public.guest_passes gp
  set last_gate_command_at = clock_timestamp(),
      uses_count = gp.uses_count + case
        when input_consume_use and gp.max_uses is not null then 1
        else 0
      end
  where gp.token_hash = input_token_hash
    and gp.revoked_at is null
    and gp.disabled_at is null
    and gp.expires_at > clock_timestamp()
    and (not input_consume_use or gp.max_uses is null or gp.uses_count < gp.max_uses)
    and exists (
      select 1
      from public.apartment_members m
      join public.profiles p on p.id = m.user_id
      join private.user_roles r on r.user_id = m.user_id
      where m.user_id = gp.issued_by
        and m.apartment_id = gp.apartment_id
        and m.status = 'active'
        and p.status = 'active'
        and r.role = 'user'
    )
    and (
      gp.last_gate_command_at is null
      or gp.last_gate_command_at <= clock_timestamp() - interval '10 seconds'
    )
    and exists (
      select 1
      from public.apartments a
      where a.id = gp.apartment_id
        and a.status = 'active'
    )
  returning gp.id, gp.apartment_id;
end;
$$;

revoke all on function public.admin_get_settings() from public, anon, service_role;
grant execute on function public.admin_get_settings() to authenticated;
revoke all on function public.admin_set_signup_access_code(text) from public, anon, service_role;
grant execute on function public.admin_set_signup_access_code(text) to authenticated;
revoke all on function public.admin_set_maintenance_mode(boolean) from public, anon, service_role;
grant execute on function public.admin_set_maintenance_mode(boolean) to authenticated;
revoke all on function public.inspect_guest_pass(bytea) from public, anon, authenticated;
grant execute on function public.inspect_guest_pass(bytea) to service_role;
revoke all on function public.claim_guest_gate_command(bytea, boolean) from public, anon, authenticated;
grant execute on function public.claim_guest_gate_command(bytea, boolean) to service_role;

