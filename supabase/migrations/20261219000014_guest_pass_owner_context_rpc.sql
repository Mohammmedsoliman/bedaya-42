create or replace function public.get_my_guest_pass_context()
returns table (apartment_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id
  from public.apartment_members m
  join public.apartments a on a.id = m.apartment_id
  join public.profiles p on p.id = m.user_id
  join private.user_roles r on r.user_id = m.user_id
  where m.user_id = auth.uid()
    and m.status = 'active'
    and a.status = 'active'
    and p.status = 'active'
    and r.role = 'user'
  limit 1;
$$;

revoke all on function public.get_my_guest_pass_context() from public, anon;
grant execute on function public.get_my_guest_pass_context() to authenticated;

revoke select on table public.apartment_members, public.apartments from service_role;
