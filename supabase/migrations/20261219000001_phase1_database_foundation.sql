-- Phase 1: account-management database foundation.
-- This migration deliberately does not implement authentication workflows or frontend integration.

create extension if not exists pgcrypto;

create schema if not exists private;
revoke all on schema private from public;
revoke all on schema private from anon;
revoke all on schema private from authenticated;

-- ---------------------------------------------------------------------------
-- Protected roles
-- ---------------------------------------------------------------------------

create table if not exists private.user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'user')),
  created_at timestamptz not null default timezone('utc', now()),
  created_by uuid references auth.users(id)
);

alter table private.user_roles enable row level security;
revoke all on table private.user_roles from public, anon, authenticated;
grant usage on schema private to authenticated, service_role;
grant select, insert, update, delete on table private.user_roles to service_role;

-- ---------------------------------------------------------------------------
-- Public account and building tables
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null
    constraint profiles_full_name_not_blank check (btrim(full_name) <> ''),
  avatar_url text
    constraint profiles_avatar_url_http_only check (
      avatar_url is null or avatar_url ~* '^https?://'
    ),
  phone_number text,
  status text not null default 'active'
    constraint profiles_status_check check (status in ('active', 'suspended')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table public.apartments (
  id uuid primary key default gen_random_uuid(),
  unit_number text not null
    constraint apartments_unit_number_not_blank check (btrim(unit_number) <> ''),
  description text,
  status text not null default 'active'
    constraint apartments_status_check check (status in ('active', 'deactivated')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create unique index apartments_unique_unit_number
  on public.apartments (lower(btrim(unit_number)));

create table public.apartment_members (
  id uuid primary key default gen_random_uuid(),
  apartment_id uuid not null references public.apartments(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active'
    constraint apartment_members_status_check check (status in ('active', 'removed')),
  joined_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create unique index apartment_members_one_active_membership_per_user
  on public.apartment_members (user_id)
  where status = 'active';

create index apartment_members_apartment_id_idx
  on public.apartment_members (apartment_id);

create index apartment_members_user_status_idx
  on public.apartment_members (user_id, status);

-- ---------------------------------------------------------------------------
-- Invitations
-- ---------------------------------------------------------------------------

create table public.family_invitations (
  id uuid primary key default gen_random_uuid(),
  apartment_id uuid not null references public.apartments(id),
  invited_email text not null
    constraint family_invitations_email_normalized
      check (invited_email = lower(btrim(invited_email))),
  token_hash bytea not null,
  invited_by uuid not null references auth.users(id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  constraint family_invitations_token_hash_length check (octet_length(token_hash) = 32),
  constraint family_invitations_expiration_future_or_recorded
    check (accepted_at is null or accepted_at <= expires_at)
);

create unique index family_invitations_unique_token_hash
  on public.family_invitations (token_hash);

create index family_invitations_apartment_idx
  on public.family_invitations (apartment_id);

create index family_invitations_email_idx
  on public.family_invitations (invited_email);

create table public.admin_invitations (
  id uuid primary key default gen_random_uuid(),
  invited_email text not null
    constraint admin_invitations_email_normalized
      check (invited_email = lower(btrim(invited_email))),
  token_hash bytea not null,
  invited_by uuid not null references auth.users(id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  constraint admin_invitations_token_hash_length check (octet_length(token_hash) = 32),
  constraint admin_invitations_expiration_future_or_recorded
    check (accepted_at is null or accepted_at <= expires_at)
);

create unique index admin_invitations_unique_token_hash
  on public.admin_invitations (token_hash);

create index admin_invitations_email_idx
  on public.admin_invitations (invited_email);

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users(id) on delete cascade,
  type text not null
    constraint notifications_type_check check (type in (
      'USER_INVITED', 'USER_JOINED', 'USER_REMOVED',
      'USER_SUSPENDED', 'USER_REACTIVATED',
      'ADMIN_INVITED', 'ADMIN_ADDED', 'ADMIN_REMOVED',
      'APARTMENT_CREATED', 'APARTMENT_UPDATED', 'APARTMENT_DEACTIVATED',
      'SYSTEM_ANNOUNCEMENT', 'SECURITY_ALERT'
    )),
  title text not null,
  body text not null,
  metadata jsonb not null default '{}'::jsonb
    constraint notifications_metadata_object check (jsonb_typeof(metadata) = 'object'),
  read_at timestamptz,
  created_at timestamptz not null default timezone('utc', now())
);

create index notifications_recipient_created_idx
  on public.notifications (recipient_id, created_at desc);

create table public.notification_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null,
  enabled boolean not null default true,
  updated_at timestamptz not null default timezone('utc', now()),
  constraint notification_preferences_unique_event unique (user_id, event_type)
);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null,
  public_key text not null,
  auth_secret text not null,
  created_at timestamptz not null default timezone('utc', now()),
  revoked_at timestamptz,
  constraint push_subscriptions_unique_endpoint unique (endpoint)
);

create table public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid not null references public.notifications(id) on delete cascade,
  channel text not null check (channel in ('in_app', 'web_push')),
  delivery_status text not null default 'pending'
    check (delivery_status in ('pending', 'processing', 'delivered', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  last_error text,
  created_at timestamptz not null default timezone('utc', now())
);

create index notification_outbox_delivery_idx
  on public.notification_outbox (delivery_status, next_attempt_at);

-- ---------------------------------------------------------------------------
-- Append-only audit log
-- ---------------------------------------------------------------------------

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id),
  action text not null,
  target_type text not null,
  target_id uuid,
  metadata jsonb not null default '{}'::jsonb
    constraint audit_logs_metadata_object check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default timezone('utc', now())
);

create index audit_logs_created_idx
  on public.audit_logs (created_at desc);

create index audit_logs_actor_idx
  on public.audit_logs (actor_id, created_at desc);

create index audit_logs_action_idx
  on public.audit_logs (action);

-- ---------------------------------------------------------------------------
-- Safe authorization helpers
-- ---------------------------------------------------------------------------

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.user_roles r
    join public.profiles p on p.id = r.user_id
    where r.user_id = auth.uid()
      and r.role = 'admin'
      and p.status = 'active'
  );
$$;

create or replace function private.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.status = 'active'
  );
$$;

create or replace function private.can_access_apartment(target_apartment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_admin()
    or exists (
      select 1
      from public.apartment_members m
      join public.apartments a on a.id = m.apartment_id
      where m.user_id = auth.uid()
        and m.apartment_id = target_apartment_id
        and m.status = 'active'
        and a.status = 'active'
    );
$$;

revoke all on function private.is_admin() from public, anon, authenticated;
revoke all on function private.is_active_user() from public, anon, authenticated;
revoke all on function private.can_access_apartment(uuid) from public, anon, authenticated;
grant execute on function private.is_admin() to authenticated, service_role;
grant execute on function private.is_active_user() to authenticated, service_role;
grant execute on function private.can_access_apartment(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Integrity triggers
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create trigger apartments_set_updated_at
before update on public.apartments
for each row execute function public.set_updated_at();

create trigger apartment_members_set_updated_at
before update on public.apartment_members
for each row execute function public.set_updated_at();

create trigger notification_preferences_set_updated_at
before update on public.notification_preferences
for each row execute function public.set_updated_at();

create or replace function public.prevent_profile_status_client_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status is distinct from new.status
     and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and not (
       private.is_admin()
       and new.id <> auth.uid()
     )
  then
    raise exception 'profile status can only be changed by a trusted server operation';
  end if;

  if old.status = 'active'
     and new.status = 'suspended'
     and exists (
       select 1
       from private.user_roles r
       where r.user_id = old.id
         and r.role = 'admin'
     )
  then
    if (
      select count(*)
      from private.user_roles r
      join public.profiles p on p.id = r.user_id
      where r.role = 'admin'
        and p.status = 'active'
        and r.user_id <> old.id
    ) = 0 then
      raise exception 'cannot remove or suspend the last active administrator';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_profile_status_client_update() from public, anon, authenticated;

create trigger profiles_protect_status
before update on public.profiles
for each row execute function public.prevent_profile_status_client_update();

create or replace function public.prevent_membership_to_deactivated_apartment()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'active' and not exists (
    select 1
    from public.apartments a
    where a.id = new.apartment_id
      and a.status = 'active'
  ) then
    raise exception 'cannot create or reactivate membership for a deactivated apartment';
  end if;
  return new;
end;
$$;

create trigger memberships_require_active_apartment
before insert or update of apartment_id, status on public.apartment_members
for each row execute function public.prevent_membership_to_deactivated_apartment();

create or replace function private.prevent_last_active_admin_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_is_admin boolean := false;
  remaining_admins integer;
begin
  if tg_op = 'DELETE' then
    old_is_admin := old.role = 'admin';
  elsif tg_op = 'UPDATE' then
    old_is_admin := old.role = 'admin' and new.role <> 'admin';
  end if;

  if old_is_admin then
    select count(*)
      into remaining_admins
    from private.user_roles r
    join public.profiles p on p.id = r.user_id
    where r.role = 'admin'
      and p.status = 'active'
      and r.user_id <> old.user_id;

    if remaining_admins = 0 then
      raise exception 'cannot remove or suspend the last active administrator';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.prevent_last_active_admin_change() from public, anon, authenticated;

create trigger protect_last_active_admin_delete
before delete on private.user_roles
for each row execute function private.prevent_last_active_admin_change();

create trigger protect_last_active_admin_update
before update of role on private.user_roles
for each row execute function private.prevent_last_active_admin_change();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.apartments enable row level security;
alter table public.apartment_members enable row level security;
alter table public.family_invitations enable row level security;
alter table public.admin_invitations enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_outbox enable row level security;
alter table public.audit_logs enable row level security;

-- Profiles: own read/update only; direct status change is blocked by trigger.
create policy profiles_select_own_or_admin
  on public.profiles for select
  to authenticated
  using (id = auth.uid() or private.is_admin());

create policy profiles_update_own
  on public.profiles for update
  to authenticated
  using (id = auth.uid() and private.is_active_user())
  with check (id = auth.uid() and private.is_active_user());

-- Apartments: users may read only apartments with an active membership.
create policy apartments_select_authorized
  on public.apartments for select
  to authenticated
  using (
    private.is_admin()
    or exists (
      select 1
      from public.apartment_members m
      where m.apartment_id = apartments.id
        and m.user_id = auth.uid()
        and m.status = 'active'
    )
  );

-- Memberships: users may read their own apartment memberships; admins may read all.
create policy apartment_members_select_authorized
  on public.apartment_members for select
  to authenticated
  using (
    private.is_admin()
    or private.can_access_apartment(apartment_members.apartment_id)
  );

-- Invitations: administrator-only; no direct public create/update policy.
create policy family_invitations_admin_select
  on public.family_invitations for select
  to authenticated
  using (private.is_admin());

create policy admin_invitations_admin_select
  on public.admin_invitations for select
  to authenticated
  using (private.is_admin());

-- Notifications and preferences belong only to the recipient.
create policy notifications_select_own
  on public.notifications for select
  to authenticated
  using (recipient_id = auth.uid());

create policy notifications_update_own
  on public.notifications for update
  to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());

create policy notification_preferences_select_own
  on public.notification_preferences for select
  to authenticated
  using (user_id = auth.uid());

create policy notification_preferences_insert_own
  on public.notification_preferences for insert
  to authenticated
  with check (user_id = auth.uid());

create policy notification_preferences_update_own
  on public.notification_preferences for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Push subscriptions are strictly recipient-owned.
create policy push_subscriptions_select_own
  on public.push_subscriptions for select
  to authenticated
  using (user_id = auth.uid());

create policy push_subscriptions_insert_own
  on public.push_subscriptions for insert
  to authenticated
  with check (user_id = auth.uid());

create policy push_subscriptions_update_own
  on public.push_subscriptions for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy push_subscriptions_delete_own
  on public.push_subscriptions for delete
  to authenticated
  using (user_id = auth.uid());

-- The outbox has no client policy. Audit records are read-only for admins.
create policy audit_logs_admin_select
  on public.audit_logs for select
  to authenticated
  using (private.is_admin());

-- ---------------------------------------------------------------------------
-- SQL grants: RLS is not a substitute for least-privilege SQL privileges.
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;

grant select, update on public.profiles to authenticated;
grant select on public.apartments to authenticated;
grant select on public.apartment_members to authenticated;
grant select on public.family_invitations to authenticated;
grant select on public.admin_invitations to authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant select, insert, update on public.notification_preferences to authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant select on public.audit_logs to authenticated;

revoke insert, delete on public.notifications from authenticated;
revoke insert, delete on public.profiles from authenticated;
revoke insert, update, delete on public.apartments from authenticated;
revoke insert, update, delete on public.apartment_members from authenticated;
revoke insert, update, delete on public.family_invitations from authenticated;
revoke insert, update, delete on public.admin_invitations from authenticated;
revoke insert, update, delete on public.audit_logs from authenticated;
revoke all on public.notification_outbox from authenticated, anon;

-- Realtime is authorized only for recipient-owned notification rows.
do $$
begin
  if exists (
    select 1 from pg_publication where pubname = 'supabase_realtime'
  ) then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'notifications'
    ) then
      alter publication supabase_realtime add table public.notifications;
    end if;
  end if;
end;
$$;
