alter table public.guest_passes
  add column if not exists disabled_at timestamptz,
  add column if not exists max_uses integer,
  add column if not exists uses_count integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'guest_passes_max_uses_check'
      and conrelid = 'public.guest_passes'::regclass
  ) then
    alter table public.guest_passes
      add constraint guest_passes_max_uses_check
      check (max_uses is null or max_uses = 1);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'guest_passes_uses_count_check'
      and conrelid = 'public.guest_passes'::regclass
  ) then
    alter table public.guest_passes
      add constraint guest_passes_uses_count_check
      check (uses_count >= 0 and (max_uses is null or uses_count <= max_uses));
  end if;
end;
$$;

drop function if exists public.create_guest_pass(uuid, uuid, text, bytea, timestamptz);

create or replace function public.create_guest_pass(
  target_actor_id uuid,
  target_apartment_id uuid,
  target_guest_name text,
  target_token_hash bytea,
  target_expires_at timestamptz,
  target_max_uses integer
)
returns table (
  pass_id uuid,
  guest_name text,
  expires_at timestamptz,
  created_at timestamptz,
  max_uses integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_pass public.guest_passes%rowtype;
  normalized_guest_name text := nullif(btrim(target_guest_name), '');
begin
  if target_token_hash is null or octet_length(target_token_hash) <> 32 then
    raise exception 'invalid guest pass token' using errcode = '22023';
  end if;
  if target_expires_at is null
    or target_expires_at <= now()
    or target_expires_at > now() + interval '168 hours'
  then
    raise exception 'invalid guest pass expiration' using errcode = '22023';
  end if;
  if target_max_uses is not null and target_max_uses <> 1 then
    raise exception 'invalid guest pass use limit' using errcode = '22023';
  end if;
  if normalized_guest_name is null or length(normalized_guest_name) > 80 then
    raise exception 'invalid guest name' using errcode = '22023';
  end if;
  if not exists (
    select 1
    from public.apartments a
    join public.apartment_members m on m.apartment_id = a.id
    join public.profiles p on p.id = m.user_id
    join private.user_roles r on r.user_id = m.user_id
    where a.id = target_apartment_id
      and a.status = 'active'
      and m.user_id = target_actor_id
      and m.status = 'active'
      and p.status = 'active'
      and r.role = 'user'
  ) then
    raise exception 'active resident authorization required' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(target_apartment_id::text, 0));
  if (
    select count(*)
    from public.guest_passes gp
    where gp.apartment_id = target_apartment_id
      and gp.revoked_at is null
      and gp.disabled_at is null
      and gp.expires_at > now()
      and (gp.max_uses is null or gp.uses_count < gp.max_uses)
  ) >= 25 then
    raise exception 'active guest pass limit reached' using errcode = '54000';
  end if;

  insert into public.guest_passes (
    apartment_id, issued_by, guest_name, token_hash, expires_at, max_uses
  )
  values (
    target_apartment_id,
    target_actor_id,
    normalized_guest_name,
    target_token_hash,
    target_expires_at,
    target_max_uses
  )
  returning * into created_pass;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    target_actor_id,
    'GUEST_PASS_CREATED',
    'guest_pass',
    created_pass.id,
    jsonb_build_object(
      'apartment_id', target_apartment_id,
      'expires_at', created_pass.expires_at,
      'max_uses', created_pass.max_uses
    )
  );

  return query
  select
    created_pass.id,
    created_pass.guest_name,
    created_pass.expires_at,
    created_pass.created_at,
    created_pass.max_uses;
end;
$$;

create or replace function public.set_guest_pass_active(
  target_pass_id uuid,
  target_actor_id uuid,
  target_apartment_id uuid,
  target_active boolean
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  updated_pass_id uuid;
begin
  if target_active is null then
    raise exception 'invalid guest pass status' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.apartments a
    join public.apartment_members m on m.apartment_id = a.id
    join public.profiles p on p.id = m.user_id
    join private.user_roles r on r.user_id = m.user_id
    where a.id = target_apartment_id
      and a.status = 'active'
      and m.user_id = target_actor_id
      and m.status = 'active'
      and p.status = 'active'
      and r.role = 'user'
  ) then
    raise exception 'active resident authorization required' using errcode = '42501';
  end if;

  if target_active then
    perform pg_advisory_xact_lock(hashtextextended(target_apartment_id::text, 0));
    if (
      select count(*)
      from public.guest_passes gp
      where gp.apartment_id = target_apartment_id
        and gp.id <> target_pass_id
        and gp.revoked_at is null
        and gp.disabled_at is null
        and gp.expires_at > now()
        and (gp.max_uses is null or gp.uses_count < gp.max_uses)
    ) >= 25 then
      return false;
    end if;
  end if;

  update public.guest_passes gp
  set disabled_at = case when target_active then null else clock_timestamp() end
  where gp.id = target_pass_id
    and gp.apartment_id = target_apartment_id
    and gp.revoked_at is null
    and gp.expires_at > clock_timestamp()
    and (not target_active or gp.max_uses is null or gp.uses_count < gp.max_uses)
    and (
      (target_active and gp.disabled_at is not null)
      or (not target_active and gp.disabled_at is null)
    )
  returning gp.id into updated_pass_id;

  if updated_pass_id is null then
    return false;
  end if;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    target_actor_id,
    case when target_active then 'GUEST_PASS_ENABLED' else 'GUEST_PASS_DISABLED' end,
    'guest_pass',
    updated_pass_id,
    jsonb_build_object('apartment_id', target_apartment_id)
  );

  return true;
end;
$$;

create or replace function public.inspect_guest_pass(input_token_hash bytea)
returns table (pass_id uuid, apartment_id uuid, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select gp.id, gp.apartment_id, gp.expires_at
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

drop function if exists public.claim_guest_gate_command(bytea);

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
  if input_token_hash is null or octet_length(input_token_hash) <> 32
    or input_consume_use is null
  then
    raise exception 'invalid guest pass command' using errcode = '22023';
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

revoke all on function public.create_guest_pass(uuid, uuid, text, bytea, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.create_guest_pass(uuid, uuid, text, bytea, timestamptz, integer) to service_role;
revoke all on function public.set_guest_pass_active(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_guest_pass_active(uuid, uuid, uuid, boolean) to service_role;
revoke all on function public.inspect_guest_pass(bytea) from public, anon, authenticated;
grant execute on function public.inspect_guest_pass(bytea) to service_role;
revoke all on function public.claim_guest_gate_command(bytea, boolean) from public, anon, authenticated;
grant execute on function public.claim_guest_gate_command(bytea, boolean) to service_role;
