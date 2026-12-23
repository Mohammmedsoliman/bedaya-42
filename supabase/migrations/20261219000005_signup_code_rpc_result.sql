drop function public.internal_set_signup_access_code(text);

create function public.internal_set_signup_access_code(input_code text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.set_signup_access_code(input_code);
  return true;
end;
$$;

revoke all on function public.internal_set_signup_access_code(text) from public, anon, authenticated;
grant execute on function public.internal_set_signup_access_code(text) to service_role;

notify pgrst, 'reload schema';
