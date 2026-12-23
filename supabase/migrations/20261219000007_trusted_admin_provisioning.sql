create or replace function public.provision_admin_account(target_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required';
  end if;

  if not exists (
    select 1
    from auth.users u
    join public.profiles p on p.id = u.id
    where u.id = target_user_id
      and p.status = 'active'
  ) then
    raise exception 'target account not found or inactive';
  end if;

  insert into private.user_roles (user_id, role, created_at, created_by)
  values (target_user_id, 'admin', timezone('utc', now()), null)
  on conflict (user_id) do update
  set role = excluded.role,
      created_by = excluded.created_by;

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    null,
    'ADMIN_PROVISIONED',
    'account',
    target_user_id,
    jsonb_build_object('method', 'trusted_service_provision')
  );

  return jsonb_build_object('user_id', target_user_id, 'role', 'admin');
end;
$$;

revoke all on function public.provision_admin_account(uuid) from public, anon, authenticated;
grant execute on function public.provision_admin_account(uuid) to service_role;
