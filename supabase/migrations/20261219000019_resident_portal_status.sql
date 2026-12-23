create or replace function public.get_portal_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'maintenance_mode',
    coalesce((
      select settings.maintenance_mode
      from private.portal_settings settings
      where settings.singleton = true
    ), false)
  );
$$;

revoke all on function public.get_portal_status() from public, anon, service_role;
grant execute on function public.get_portal_status() to authenticated;
