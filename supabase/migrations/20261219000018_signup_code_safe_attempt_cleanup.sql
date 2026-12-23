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

  -- The predicate keeps this cleanup compatible with PostgREST's safe-delete guard.
  delete from private.signup_code_attempt_limits
  where source_hash is not null;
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

  delete from private.signup_code_attempt_limits
  where source_hash is not null;
end;
$$;
