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

  delete from private.signup_code_attempt_limits
  where source_hash is not null;
end;
$$;
