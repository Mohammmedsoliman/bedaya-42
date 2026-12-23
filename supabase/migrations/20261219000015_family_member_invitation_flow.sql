-- Enable apartment owners to invite additional members without exposing
-- invitation tokens or allowing clients to write membership records directly.

alter table public.apartment_members
  add column login_name text,
  add column member_type text not null default 'owner'
    constraint apartment_members_member_type_check
      check (member_type in ('owner', 'tenant')),
  add column is_primary boolean not null default false;

update public.apartment_members m
set login_name = lower(regexp_replace(btrim(p.full_name), '[[:space:]]+', ' ', 'g')),
    is_primary = m.status = 'active',
    member_type = case when m.status = 'active' then 'owner' else 'tenant' end
from public.profiles p
where p.id = m.user_id;

update public.apartment_members
set login_name = 'account-' || user_id::text
where login_name is null;

alter table public.apartment_members
  alter column login_name set not null,
  add constraint apartment_members_login_name_normalized
    check (login_name = lower(regexp_replace(btrim(login_name), '[[:space:]]+', ' ', 'g')));

drop index if exists public.apartment_members_one_active_user_per_apartment;

create unique index apartment_members_one_active_primary_per_apartment
  on public.apartment_members (apartment_id)
  where status = 'active' and is_primary;

create unique index apartment_members_active_login_name_per_apartment
  on public.apartment_members (apartment_id, login_name)
  where status = 'active';

alter table public.family_invitations
  alter column invited_email drop not null,
  add column invitee_name text,
  add column member_type text not null default 'tenant'
    constraint family_invitations_member_type_check
      check (member_type in ('owner', 'tenant')),
  add column accepted_by uuid references auth.users(id),
  add column token_ciphertext bytea
    constraint family_invitations_token_ciphertext_length
      check (token_ciphertext is null or octet_length(token_ciphertext) = 71);

update public.family_invitations
set invitee_name = coalesce(nullif(split_part(invited_email, '@', 1), ''), 'دعوة سابقة')
where invitee_name is null;

alter table public.family_invitations
  alter column invitee_name set not null;

create index family_invitations_owner_history_idx
  on public.family_invitations (apartment_id, invited_by, created_at desc);

create or replace function public.get_my_family_overview()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_apartment_id uuid;
  primary_account boolean;
  family_overview jsonb;
begin
  select membership.apartment_id, membership.is_primary
    into target_apartment_id, primary_account
  from public.apartment_members membership
  join public.apartments apartment on apartment.id = membership.apartment_id
  join public.profiles profile on profile.id = membership.user_id
  where membership.user_id = auth.uid()
    and membership.status = 'active'
    and apartment.status = 'active'
    and profile.status = 'active'
  limit 1;

  if not found then
    return null;
  end if;

  if primary_account then
    update public.family_invitations invitation
    set token_ciphertext = null
    where invitation.apartment_id = target_apartment_id
      and invitation.invited_by = auth.uid()
      and invitation.expires_at <= clock_timestamp()
      and invitation.token_ciphertext is not null;
  end if;

  select jsonb_build_object(
    'apartment_id', apartment.id,
    'unit_number', apartment.unit_number,
    'is_primary', membership.is_primary,
    'members', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'name', profile.full_name,
          'login_name', member.login_name,
          'member_type', member.member_type,
          'is_primary', member.is_primary,
          'joined_at', member.joined_at
        )
        order by member.is_primary desc, member.joined_at asc nulls last
      )
      from public.apartment_members member
      join public.profiles profile on profile.id = member.user_id
      where member.apartment_id = apartment.id
        and member.status = 'active'
        and profile.status = 'active'
    ), '[]'::jsonb),
    'invitations', case when membership.is_primary then coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', invitation.id,
          'invitee_name', invitation.invitee_name,
          'member_type', invitation.member_type,
          'created_at', invitation.created_at,
          'expires_at', invitation.expires_at,
          'accepted_at', invitation.accepted_at,
          'revoked_at', invitation.revoked_at,
          'token_ciphertext', case
            when invitation.accepted_at is null
              and invitation.revoked_at is null
              and invitation.expires_at > clock_timestamp()
              then invitation.token_ciphertext
            else null
          end
        )
        order by invitation.created_at desc
      )
      from public.family_invitations invitation
      where invitation.apartment_id = apartment.id
        and invitation.invited_by = auth.uid()
    ), '[]'::jsonb) else '[]'::jsonb end
  )
    into family_overview
  from public.apartment_members membership
  join public.apartments apartment on apartment.id = membership.apartment_id
  join public.profiles profile on profile.id = membership.user_id
  where membership.user_id = auth.uid()
    and membership.apartment_id = target_apartment_id
    and membership.status = 'active'
    and apartment.status = 'active'
    and profile.status = 'active';

  return family_overview;
end;
$$;

create or replace function public.create_family_invitation(
  target_user_id uuid,
  target_invitee_name text,
  target_member_type text,
  target_token_hash bytea,
  target_token_ciphertext bytea
)
returns table(invitation_id uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_apartment_id uuid;
  actor_unit_number text;
  normalized_invitee_name text;
  created_invitation_id uuid;
  invitation_expiration timestamptz;
begin
  if target_user_id is null
     or target_invitee_name is null
     or char_length(btrim(target_invitee_name)) < 2
     or char_length(btrim(target_invitee_name)) > 80
     or target_member_type is null
     or target_member_type not in ('owner', 'tenant')
     or target_token_hash is null
     or octet_length(target_token_hash) <> 32
     or target_token_ciphertext is null
     or octet_length(target_token_ciphertext) <> 71 then
    raise exception 'invalid invitation details' using errcode = '22023';
  end if;

  normalized_invitee_name :=
    lower(regexp_replace(btrim(target_invitee_name), '[[:space:]]+', ' ', 'g'));

  select apartment.id, apartment.unit_number
    into actor_apartment_id, actor_unit_number
  from public.apartment_members membership
  join public.apartments apartment on apartment.id = membership.apartment_id
  join public.profiles profile on profile.id = membership.user_id
  where membership.user_id = target_user_id
    and membership.status = 'active'
    and membership.is_primary
    and apartment.status = 'active'
    and profile.status = 'active'
  for update of membership, apartment;

  if actor_apartment_id is null then
    raise exception 'only the primary apartment account can invite members'
      using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.apartment_members membership
    where membership.apartment_id = actor_apartment_id
      and membership.status = 'active'
      and membership.login_name = normalized_invitee_name
  ) or exists (
    select 1
    from public.family_invitations invitation
    where invitation.apartment_id = actor_apartment_id
      and invitation.accepted_at is null
      and invitation.revoked_at is null
      and invitation.expires_at > clock_timestamp()
      and lower(regexp_replace(btrim(invitation.invitee_name), '[[:space:]]+', ' ', 'g'))
        = normalized_invitee_name
  ) then
    raise exception 'an active account or invitation already uses this name'
      using errcode = '23505';
  end if;

  invitation_expiration := clock_timestamp() + interval '24 hours';

  insert into public.family_invitations (
    apartment_id,
    invited_email,
    invitee_name,
    member_type,
    token_hash,
    token_ciphertext,
    invited_by,
    expires_at
  ) values (
    actor_apartment_id,
    null,
    btrim(target_invitee_name),
    target_member_type,
    target_token_hash,
    target_token_ciphertext,
    target_user_id,
    invitation_expiration
  )
  returning id into created_invitation_id;

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    target_user_id,
    'FAMILY_INVITATION_CREATED',
    'family_invitation',
    created_invitation_id,
    jsonb_build_object(
      'apartment_id', actor_apartment_id,
      'unit_number', actor_unit_number,
      'invitee_name', btrim(target_invitee_name),
      'member_type', target_member_type,
      'expires_at', invitation_expiration
    )
  );

  return query select created_invitation_id, invitation_expiration;
end;
$$;

create or replace function public.inspect_family_invitation(target_token_hash bytea)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation public.family_invitations%rowtype;
  unit_number text;
begin
  if target_token_hash is null or octet_length(target_token_hash) <> 32 then
    return null;
  end if;

  select family_invitation.*
    into invitation
  from public.family_invitations family_invitation
  join public.apartments apartment on apartment.id = family_invitation.apartment_id
  where family_invitation.token_hash = target_token_hash
    and family_invitation.accepted_at is null
    and family_invitation.revoked_at is null
    and family_invitation.expires_at > clock_timestamp()
    and apartment.status = 'active';

  if invitation.id is null then
    return null;
  end if;

  select apartment.unit_number
    into unit_number
  from public.apartments apartment
  where apartment.id = invitation.apartment_id;

  return jsonb_build_object(
    'invitation_id', invitation.id,
    'unit_number', unit_number,
    'invitee_name', invitation.invitee_name,
    'member_type', invitation.member_type,
    'expires_at', invitation.expires_at
  );
end;
$$;

create or replace function public.accept_family_invitation(
  target_token_hash bytea,
  target_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation public.family_invitations%rowtype;
  unit_number text;
  normalized_invitee_name text;
  account_name text;
  membership_id uuid;
  accepted_time timestamptz;
begin
  if target_token_hash is null
     or octet_length(target_token_hash) <> 32
     or target_user_id is null then
    raise exception 'invalid invitation' using errcode = '22023';
  end if;

  select family_invitation.*
    into invitation
  from public.family_invitations family_invitation
  join public.apartments apartment on apartment.id = family_invitation.apartment_id
  where family_invitation.token_hash = target_token_hash
  for update of family_invitation, apartment;

  if invitation.id is not null then
    select apartment.unit_number
      into unit_number
    from public.apartments apartment
    where apartment.id = invitation.apartment_id;
  end if;

  accepted_time := clock_timestamp();

  if invitation.id is null
     or invitation.accepted_at is not null
     or invitation.revoked_at is not null
     or invitation.expires_at <= accepted_time
     or not exists (
       select 1
       from public.apartments apartment
       where apartment.id = invitation.apartment_id
         and apartment.status = 'active'
     ) then
    raise exception 'invitation is invalid or expired' using errcode = '22023';
  end if;

  normalized_invitee_name :=
    lower(regexp_replace(btrim(invitation.invitee_name), '[[:space:]]+', ' ', 'g'));

  select profile.full_name
    into account_name
  from public.profiles profile
  where profile.id = target_user_id
    and profile.status = 'active';

  if account_name is null
     or lower(regexp_replace(btrim(account_name), '[[:space:]]+', ' ', 'g'))
       <> normalized_invitee_name then
    raise exception 'account name does not match invitation' using errcode = '22023';
  end if;

  insert into public.apartment_members (
    apartment_id,
    user_id,
    status,
    joined_at,
    login_name,
    member_type,
    is_primary
  ) values (
    invitation.apartment_id,
    target_user_id,
    'active',
    accepted_time,
    normalized_invitee_name,
    invitation.member_type,
    false
  )
  returning id into membership_id;

  update public.family_invitations
  set accepted_at = accepted_time,
      accepted_by = target_user_id,
      token_ciphertext = null
  where id = invitation.id;

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    target_user_id,
    'FAMILY_MEMBER_JOINED',
    'apartment_member',
    membership_id,
    jsonb_build_object(
      'invitation_id', invitation.id,
      'apartment_id', invitation.apartment_id,
      'unit_number', unit_number,
      'invitee_name', invitation.invitee_name,
      'member_type', invitation.member_type,
      'invited_by', invitation.invited_by
    )
  );

  return jsonb_build_object(
    'unit_number', unit_number,
    'invitee_name', invitation.invitee_name,
    'member_type', invitation.member_type
  );
end;
$$;

create or replace function private.complete_unit_signup(
  target_user_id uuid,
  input_unit_number text,
  input_code text,
  source_key text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_apartment_id uuid;
  owner_login_name text;
begin
  if not private.is_signup_access_code_valid(input_code, source_key) then
    raise exception 'signup not allowed';
  end if;

  select lower(regexp_replace(btrim(profile.full_name), '[[:space:]]+', ' ', 'g'))
    into owner_login_name
  from public.profiles profile
  where profile.id = target_user_id
    and profile.status = 'active';

  if owner_login_name is null then
    raise exception 'signup not allowed';
  end if;

  select apartment.id
    into target_apartment_id
  from public.apartments apartment
  where lower(btrim(apartment.unit_number)) = lower(btrim(input_unit_number))
    and apartment.status = 'active'
  for update;

  if target_apartment_id is null or exists (
    select 1
    from public.apartment_members membership
    where membership.apartment_id = target_apartment_id
      and membership.status = 'active'
  ) then
    raise exception 'signup not allowed';
  end if;

  insert into public.apartment_members (
    apartment_id,
    user_id,
    status,
    joined_at,
    login_name,
    member_type,
    is_primary
  ) values (
    target_apartment_id,
    target_user_id,
    'active',
    now(),
    owner_login_name,
    'owner',
    true
  );

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    target_user_id,
    'ACCOUNT_REGISTERED',
    'account',
    target_user_id,
    jsonb_build_object('source', 'signup_code')
  );

  insert into public.audit_logs (
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  ) values (
    target_user_id,
    'MEMBERSHIP_CREATED',
    'apartment',
    target_apartment_id,
    jsonb_build_object('source', 'signup_code')
  );
end;
$$;

revoke all on function public.get_my_family_overview() from public, anon;
revoke all on function public.create_family_invitation(uuid, text, text, bytea, bytea) from public, anon, authenticated;
revoke all on function public.inspect_family_invitation(bytea) from public, anon, authenticated;
revoke all on function public.accept_family_invitation(bytea, uuid) from public, anon, authenticated;
revoke all on function private.complete_unit_signup(uuid, text, text, text) from public, anon, authenticated;

grant execute on function public.get_my_family_overview() to authenticated;
grant execute on function public.create_family_invitation(uuid, text, text, bytea, bytea) to service_role;
grant execute on function public.inspect_family_invitation(bytea) to service_role;
grant execute on function public.accept_family_invitation(bytea, uuid) to service_role;
grant execute on function private.complete_unit_signup(uuid, text, text, text) to service_role;
