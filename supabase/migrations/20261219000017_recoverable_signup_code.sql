alter table private.signup_code_settings
  add column code_ciphertext bytea;

create or replace function private.set_signup_access_code(
  input_code text,
  input_code_ciphertext bytea
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if input_code is null or length(input_code) < 4 or length(input_code) > 128 then
    raise exception 'signup code must be between 4 and 128 characters';
  end if;
  if input_code_ciphertext is null
     or octet_length(input_code_ciphertext) < 28
     or octet_length(input_code_ciphertext) > 540 then
    raise exception 'invalid encrypted signup code';
  end if;

  insert into private.signup_code_settings (
    singleton,
    code_hash,
    code_ciphertext,
    enabled,
    updated_at
  ) values (
    true,
    extensions.crypt(input_code, extensions.gen_salt('bf', 12)),
    input_code_ciphertext,
    true,
    timezone('utc', now())
  )
  on conflict (singleton) do update
  set code_hash = excluded.code_hash,
      code_ciphertext = excluded.code_ciphertext,
      enabled = true,
      updated_at = timezone('utc', now());

  delete from private.signup_code_attempt_limits;
end;
$$;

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
    code_ciphertext,
    enabled,
    updated_at
  ) values (
    true,
    extensions.crypt(input_code, extensions.gen_salt('bf', 12)),
    null,
    true,
    timezone('utc', now())
  )
  on conflict (singleton) do update
  set code_hash = excluded.code_hash,
      code_ciphertext = null,
      enabled = true,
      updated_at = timezone('utc', now());

  delete from private.signup_code_attempt_limits;
end;
$$;

create or replace function public.internal_get_signup_access_code()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'configured', coalesce(settings.enabled, false),
    'ciphertext_hex',
    case
      when settings.enabled and settings.code_ciphertext is not null
        then encode(settings.code_ciphertext, 'hex')
      else null
    end
  )
  from (select true as singleton) requested
  left join private.signup_code_settings settings
    on settings.singleton = requested.singleton;
$$;

create or replace function public.internal_set_signup_access_code_secure(
  target_actor_id uuid,
  input_code text,
  input_code_ciphertext bytea
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if target_actor_id is not null and not exists (
    select 1
    from private.user_roles roles
    join public.profiles profiles on profiles.id = roles.user_id
    where roles.user_id = target_actor_id
      and roles.role = 'admin'
      and profiles.status = 'active'
  ) then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  perform private.set_signup_access_code(input_code, input_code_ciphertext);

  insert into public.audit_logs (actor_id, action, target_type, metadata)
  values (
    target_actor_id,
    'SIGNUP_ACCESS_CODE_UPDATED',
    'signup_code_settings',
    jsonb_build_object('configured', true)
  );

  return jsonb_build_object('configured', true);
end;
$$;

revoke all on function private.set_signup_access_code(text, bytea) from public, anon, authenticated;
grant execute on function private.set_signup_access_code(text, bytea) to service_role;

revoke all on function public.internal_get_signup_access_code() from public, anon, authenticated;
grant execute on function public.internal_get_signup_access_code() to service_role;
revoke all on function public.internal_set_signup_access_code_secure(uuid, text, bytea) from public, anon, authenticated;
grant execute on function public.internal_set_signup_access_code_secure(uuid, text, bytea) to service_role;
