create or replace function public.get_my_context()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', auth.uid(),
    'role', r.role,
    'profile_status', p.status,
    'email_verified', u.email_confirmed_at is not null,
    'apartment_id', (
      select membership.apartment_id
      from public.apartment_members membership
      where membership.user_id = p.id
        and membership.status = 'active'
      limit 1
    )
  )
  from public.profiles p
  join private.user_roles r on r.user_id = p.id
  join auth.users u on u.id = p.id
  where p.id = auth.uid();
$$;
