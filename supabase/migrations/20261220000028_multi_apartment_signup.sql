create or replace function private.complete_multi_unit_signup(
  target_user_ids uuid[],
  input_unit_numbers text[],
  input_code text,
  source_key text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_count integer := cardinality(target_user_ids);
  distinct_unit_count integer;
  distinct_user_count integer;
  target_user_id uuid;
  target_unit_number text;
  target_apartment_id uuid;
  owner_login_name text;
  unit_index integer;
begin
  if requested_count is null
     or requested_count < 1
     or requested_count > 2
     or array_ndims(target_user_ids) <> 1
     or input_unit_numbers is null
     or array_ndims(input_unit_numbers) <> 1
     or cardinality(input_unit_numbers) <> requested_count
     or input_code is null
     or source_key is null
     or exists (
       select 1
       from unnest(target_user_ids) requested(user_id)
       where requested.user_id is null
     )
     or exists (
       select 1
       from unnest(input_unit_numbers) requested(unit_number)
       where requested.unit_number is null
          or btrim(requested.unit_number) = ''
          or char_length(btrim(requested.unit_number)) > 32
     ) then
    raise exception 'invalid multi-apartment signup details' using errcode = '22023';
  end if;

  select count(distinct lower(btrim(requested.unit_number)))::integer
    into distinct_unit_count
  from unnest(input_unit_numbers) requested(unit_number);
  select count(distinct requested.user_id)::integer
    into distinct_user_count
  from unnest(target_user_ids) requested(user_id);

  if distinct_unit_count <> requested_count
     or distinct_user_count <> requested_count then
    raise exception 'duplicate apartments or accounts in signup' using errcode = '22023';
  end if;

  if not private.is_signup_access_code_valid(input_code, source_key) then
    raise exception 'signup not allowed' using errcode = '42501';
  end if;

  perform apartment.id
  from public.apartments apartment
  where lower(btrim(apartment.unit_number)) in (
    select lower(btrim(requested.unit_number))
    from unnest(input_unit_numbers) requested(unit_number)
  )
  order by apartment.id
  for update;

  if exists (
    select 1
    from unnest(input_unit_numbers) requested(unit_number)
    left join public.apartments apartment
      on lower(btrim(apartment.unit_number)) = lower(btrim(requested.unit_number))
    where apartment.id is null
       or apartment.status <> 'active'
       or exists (
         select 1
         from public.apartment_members membership
         where membership.apartment_id = apartment.id
           and membership.status = 'active'
       )
  ) then
    raise exception 'apartment unavailable' using errcode = 'P0002';
  end if;

  if exists (
    select 1
    from unnest(target_user_ids) requested(user_id)
    left join public.profiles profile
      on profile.id = requested.user_id
     and profile.status = 'active'
    left join private.user_roles user_role
      on user_role.user_id = requested.user_id
     and user_role.role = 'user'
    where profile.id is null
       or user_role.user_id is null
       or exists (
         select 1
         from public.apartment_members membership
         where membership.user_id = requested.user_id
           and membership.status = 'active'
       )
  ) then
    raise exception 'signup account unavailable' using errcode = '22023';
  end if;

  for unit_index in 1..requested_count loop
    target_user_id := target_user_ids[unit_index];
    target_unit_number := input_unit_numbers[unit_index];

    select apartment.id
      into target_apartment_id
    from public.apartments apartment
    where lower(btrim(apartment.unit_number)) = lower(btrim(target_unit_number))
      and apartment.status = 'active';

    select lower(regexp_replace(btrim(profile.full_name), '[[:space:]]+', ' ', 'g'))
      into owner_login_name
    from public.profiles profile
    where profile.id = target_user_id
      and profile.status = 'active';

    if target_apartment_id is null or owner_login_name is null then
      raise exception 'signup not allowed' using errcode = 'P0002';
    end if;

    insert into public.apartment_members (
      apartment_id,
      user_id,
      status,
      joined_at,
      login_name,
      member_type,
      is_primary
    ) values (
      target_apartment_id,
      target_user_id,
      'active',
      timezone('utc', now()),
      owner_login_name,
      'owner',
      true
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
      jsonb_build_object('source', 'signup_code', 'unit_number', target_unit_number)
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
      jsonb_build_object('source', 'signup_code', 'unit_number', target_unit_number)
    );
  end loop;
end;
$$;

create or replace function public.internal_complete_multi_unit_signup(
  target_user_ids uuid[],
  input_unit_numbers text[],
  input_code text,
  source_key text
)
returns void
language sql
security definer
set search_path = ''
as $$
  select private.complete_multi_unit_signup(
    target_user_ids,
    input_unit_numbers,
    input_code,
    source_key
  );
$$;

revoke all on function private.complete_multi_unit_signup(uuid[], text[], text, text)
  from public, anon, authenticated;
grant execute on function private.complete_multi_unit_signup(uuid[], text[], text, text)
  to service_role;

revoke all on function public.internal_complete_multi_unit_signup(uuid[], text[], text, text)
  from public, anon, authenticated;
grant execute on function public.internal_complete_multi_unit_signup(uuid[], text[], text, text)
  to service_role;
