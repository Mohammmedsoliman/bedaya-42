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
    ),
    'resident_dashboard', case
      when r.role = 'user' and p.status = 'active' then (
        select jsonb_build_object(
          'user_id', profile.id,
          'full_name', profile.full_name,
          'phone_number', profile.phone_number,
          'apartment_id', apartment.id,
          'unit_number', apartment.unit_number,
          'maintenance_mode', coalesce((
            select settings.maintenance_mode
            from private.portal_settings settings
            where settings.singleton = true
          ), false),
          'members', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'name', member_profile.full_name,
                'member_type', member.member_type,
                'is_primary', member.is_primary
              )
              order by member.is_primary desc, member.joined_at asc nulls last
            )
            from public.apartment_members member
            join public.profiles member_profile on member_profile.id = member.user_id
            where member.apartment_id = apartment.id
              and member.status = 'active'
              and member_profile.status = 'active'
          ), '[]'::jsonb)
        )
        from public.apartment_members membership
        join public.apartments apartment on apartment.id = membership.apartment_id
        join public.profiles profile on profile.id = membership.user_id
        where membership.user_id = auth.uid()
          and membership.status = 'active'
          and apartment.status = 'active'
          and profile.status = 'active'
        limit 1
      )
      else null
    end
  )
  from public.profiles p
  join private.user_roles r on r.user_id = p.id
  join auth.users u on u.id = p.id
  where p.id = auth.uid();
$$;
