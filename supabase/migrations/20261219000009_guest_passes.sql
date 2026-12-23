create table public.guest_passes (
  id uuid primary key default gen_random_uuid(),
  apartment_id uuid not null references public.apartments(id) on delete cascade,
  issued_by uuid not null references auth.users(id),
  guest_name text,
  token_hash bytea not null
    constraint guest_passes_token_hash_length check (octet_length(token_hash) = 32),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_gate_command_at timestamptz,
  created_at timestamptz not null default now(),
  constraint guest_passes_guest_name_length check (
    guest_name is null or (btrim(guest_name) <> '' and length(guest_name) <= 80)
  ),
  constraint guest_passes_expiration_after_creation check (expires_at > created_at),
  constraint guest_passes_revocation_after_creation check (
    revoked_at is null or revoked_at >= created_at
  )
);

create unique index guest_passes_token_hash_unique
  on public.guest_passes (token_hash);

create index guest_passes_apartment_created_idx
  on public.guest_passes (apartment_id, created_at desc);

create index guest_passes_active_expiry_idx
  on public.guest_passes (expires_at)
  where revoked_at is null;

alter table public.guest_passes enable row level security;
revoke all on public.guest_passes from public, anon, authenticated;
grant all on public.guest_passes to service_role;

create or replace function public.create_guest_pass(
  target_actor_id uuid,
  target_apartment_id uuid,
  target_guest_name text,
  target_token_hash bytea,
  target_expires_at timestamptz
)
returns table (pass_id uuid, guest_name text, expires_at timestamptz, created_at timestamptz)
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
  if normalized_guest_name is not null and length(normalized_guest_name) > 80 then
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
      and gp.expires_at > now()
  ) >= 25 then
    raise exception 'active guest pass limit reached' using errcode = '54000';
  end if;

  insert into public.guest_passes (
    apartment_id, issued_by, guest_name, token_hash, expires_at
  )
  values (
    target_apartment_id,
    target_actor_id,
    normalized_guest_name,
    target_token_hash,
    target_expires_at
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
      'expires_at', created_pass.expires_at
    )
  );

  return query
  select created_pass.id, created_pass.guest_name, created_pass.expires_at, created_pass.created_at;
end;
$$;

create or replace function public.revoke_guest_pass(
  target_pass_id uuid,
  target_actor_id uuid,
  target_apartment_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  revoked_pass_id uuid;
begin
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

  update public.guest_passes gp
  set revoked_at = clock_timestamp()
  where gp.id = target_pass_id
    and gp.apartment_id = target_apartment_id
    and gp.revoked_at is null
  returning gp.id into revoked_pass_id;

  if revoked_pass_id is null then
    return false;
  end if;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    target_actor_id,
    'GUEST_PASS_REVOKED',
    'guest_pass',
    revoked_pass_id,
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
    and gp.expires_at > now()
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

create or replace function public.claim_guest_gate_command(input_token_hash bytea)
returns table (pass_id uuid, apartment_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if input_token_hash is null or octet_length(input_token_hash) <> 32 then
    raise exception 'invalid guest pass token' using errcode = '22023';
  end if;

  return query
  update public.guest_passes gp
  set last_gate_command_at = clock_timestamp()
  where gp.token_hash = input_token_hash
    and gp.revoked_at is null
    and gp.expires_at > clock_timestamp()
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

revoke all on function public.inspect_guest_pass(bytea) from public, anon, authenticated;
grant execute on function public.inspect_guest_pass(bytea) to service_role;
revoke all on function public.create_guest_pass(uuid, uuid, text, bytea, timestamptz) from public, anon, authenticated;
grant execute on function public.create_guest_pass(uuid, uuid, text, bytea, timestamptz) to service_role;
revoke all on function public.revoke_guest_pass(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.revoke_guest_pass(uuid, uuid, uuid) to service_role;
revoke all on function public.claim_guest_gate_command(bytea) from public, anon, authenticated;
grant execute on function public.claim_guest_gate_command(bytea) to service_role;
