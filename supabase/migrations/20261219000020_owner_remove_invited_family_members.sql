alter table public.guest_passes
  alter column issued_by drop not null,
  drop constraint guest_passes_issued_by_fkey,
  add constraint guest_passes_issued_by_fkey
    foreign key (issued_by) references auth.users(id) on delete set null;

create or replace function public.remove_family_member(
  target_actor_id uuid,
  target_member_login_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_apartment_id uuid;
  target_membership_id uuid;
  target_user_id uuid;
  target_member_name text;
  target_member_type text;
  invitation_id uuid;
  revoked_guest_passes integer;
begin
  if target_actor_id is null
     or target_member_login_name is null
     or char_length(btrim(target_member_login_name)) < 2
     or char_length(btrim(target_member_login_name)) > 80 then
    raise exception 'invalid family member' using errcode = '22023';
  end if;

  select membership.apartment_id
    into owner_apartment_id
  from public.apartment_members membership
  join public.apartments apartment on apartment.id = membership.apartment_id
  join public.profiles profile on profile.id = membership.user_id
  join private.user_roles roles on roles.user_id = membership.user_id
  where membership.user_id = target_actor_id
    and membership.status = 'active'
    and membership.is_primary
    and apartment.status = 'active'
    and profile.status = 'active'
    and roles.role = 'user'
  for update of membership, apartment;

  if owner_apartment_id is null then
    raise exception 'primary apartment account required' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(owner_apartment_id::text, 0));

  select membership.id, membership.user_id, profile.full_name, membership.member_type
    into target_membership_id, target_user_id, target_member_name, target_member_type
  from public.apartment_members membership
  join public.profiles profile on profile.id = membership.user_id
  join private.user_roles roles on roles.user_id = membership.user_id
  where membership.apartment_id = owner_apartment_id
    and membership.login_name =
      lower(regexp_replace(btrim(target_member_login_name), '[[:space:]]+', ' ', 'g'))
    and membership.status = 'active'
    and not membership.is_primary
    and membership.user_id <> target_actor_id
    and profile.status = 'active'
    and roles.role = 'user'
  for update of membership, roles;

  if target_user_id is null then
    raise exception 'active family member not found' using errcode = 'P0002';
  end if;

  select invitation.id
    into invitation_id
  from public.family_invitations invitation
  where invitation.apartment_id = owner_apartment_id
    and invitation.invited_by = target_actor_id
    and invitation.accepted_by = target_user_id
    and invitation.accepted_at is not null
    and invitation.revoked_at is null
  order by invitation.created_at desc
  limit 1
  for update;

  if invitation_id is null then
    raise exception 'member was not invited by this apartment account'
      using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.family_invitations invitation
    where invitation.invited_by = target_user_id
  ) or exists (
    select 1
    from public.admin_invitations invitation
    where invitation.invited_by = target_user_id
  ) then
    raise exception 'member has invitation history that must be reviewed'
      using errcode = '55000';
  end if;

  update public.guest_passes passes
  set revoked_at = clock_timestamp()
  where passes.issued_by = target_user_id
    and passes.revoked_at is null;
  get diagnostics revoked_guest_passes = row_count;

  update public.family_invitations invitations
  set accepted_by = null,
      token_ciphertext = null
  where invitations.accepted_by = target_user_id;

  update public.audit_logs logs
  set actor_id = null
  where logs.actor_id = target_user_id;

  update private.user_roles roles
  set created_by = null
  where roles.created_by = target_user_id;

  delete from auth.users users
  where users.id = target_user_id;

  if not found then
    raise exception 'family member account could not be removed';
  end if;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    target_actor_id,
    'FAMILY_MEMBER_REMOVED',
    'apartment_member',
    target_membership_id,
    jsonb_build_object(
      'apartment_id', owner_apartment_id,
      'invitee_name', target_member_name,
      'member_type', target_member_type,
      'invitation_id', invitation_id,
      'revoked_guest_passes', revoked_guest_passes
    )
  );

  return jsonb_build_object(
    'removed', true,
    'revoked_guest_passes', revoked_guest_passes
  );
end;
$$;

revoke all on function public.remove_family_member(uuid, text)
  from public, anon, authenticated;
grant execute on function public.remove_family_member(uuid, text)
  to service_role;
