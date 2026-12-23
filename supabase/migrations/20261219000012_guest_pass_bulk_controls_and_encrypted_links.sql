alter table public.guest_passes
  add column if not exists token_ciphertext bytea,
  add constraint guest_passes_token_ciphertext_length
    check (token_ciphertext is null or octet_length(token_ciphertext) = 71);

drop function if exists public.create_guest_pass(
  uuid, uuid, text, bytea, timestamptz, integer
);

create function public.create_guest_pass(
  target_actor_id uuid,
  target_apartment_id uuid,
  target_guest_name text,
  target_token_hash bytea,
  target_token_ciphertext bytea,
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
  if target_token_ciphertext is null or octet_length(target_token_ciphertext) <> 71 then
    raise exception 'invalid encrypted guest pass token' using errcode = '22023';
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
    apartment_id, issued_by, guest_name, token_hash, token_ciphertext,
    expires_at, max_uses
  )
  values (
    target_apartment_id,
    target_actor_id,
    normalized_guest_name,
    target_token_hash,
    target_token_ciphertext,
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
      'guest_name', created_pass.guest_name,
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

revoke all on function public.create_guest_pass(
  uuid, uuid, text, bytea, bytea, timestamptz, integer
) from public, anon, authenticated;
grant execute on function public.create_guest_pass(
  uuid, uuid, text, bytea, bytea, timestamptz, integer
) to service_role;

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
  revoked_pass public.guest_passes%rowtype;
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
  returning gp.* into revoked_pass;

  if revoked_pass.id is null then
    return false;
  end if;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    target_actor_id,
    'GUEST_PASS_REVOKED',
    'guest_pass',
    revoked_pass.id,
    jsonb_build_object(
      'apartment_id', target_apartment_id,
      'guest_name', revoked_pass.guest_name,
      'expires_at', revoked_pass.expires_at
    )
  );

  return true;
end;
$$;

create or replace function public.set_apartment_guest_passes_active(
  target_actor_id uuid,
  target_apartment_id uuid,
  target_active boolean
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed_count integer;
  current_active_count integer;
  eligible_paused_count integer;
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

  perform pg_advisory_xact_lock(hashtextextended(target_apartment_id::text, 0));

  if target_active then
    select count(*) into current_active_count
    from public.guest_passes gp
    where gp.apartment_id = target_apartment_id
      and gp.revoked_at is null
      and gp.disabled_at is null
      and gp.expires_at > now()
      and (gp.max_uses is null or gp.uses_count < gp.max_uses);

    select count(*) into eligible_paused_count
    from public.guest_passes gp
    where gp.apartment_id = target_apartment_id
      and gp.revoked_at is null
      and gp.disabled_at is not null
      and gp.expires_at > now()
      and (gp.max_uses is null or gp.uses_count < gp.max_uses);

    if current_active_count + eligible_paused_count > 25 then
      raise exception 'active guest pass limit reached' using errcode = '54000';
    end if;
  end if;

  update public.guest_passes gp
  set disabled_at = case when target_active then null else clock_timestamp() end
  where gp.apartment_id = target_apartment_id
    and gp.revoked_at is null
    and gp.expires_at > clock_timestamp()
    and (gp.max_uses is null or gp.uses_count < gp.max_uses)
    and (
      (target_active and gp.disabled_at is not null)
      or (not target_active and gp.disabled_at is null)
    );

  get diagnostics changed_count = row_count;

  if changed_count > 0 then
    insert into public.audit_logs (actor_id, action, target_type, metadata)
    values (
      target_actor_id,
      case when target_active then 'GUEST_PASSES_ENABLED' else 'GUEST_PASSES_DISABLED' end,
      'guest_passes',
      jsonb_build_object(
        'apartment_id', target_apartment_id,
        'changed_count', changed_count
      )
    );
  end if;

  return changed_count;
end;
$$;

revoke all on function public.set_apartment_guest_passes_active(uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.set_apartment_guest_passes_active(uuid, uuid, boolean)
  to service_role;
