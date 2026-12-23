create or replace function public.get_my_resident_dashboard()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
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
  limit 1;
$$;

revoke all on function public.get_my_resident_dashboard() from public, anon, service_role;
grant execute on function public.get_my_resident_dashboard() to authenticated;
