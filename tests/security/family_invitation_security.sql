begin;

create extension if not exists pgtap;

select plan(24);

select has_column(
  'public',
  'apartment_members',
  'login_name',
  'family members have a stable apartment login name'
);

select has_column(
  'public',
  'apartment_members',
  'is_primary',
  'primary apartment account is explicitly identified'
);

select has_column(
  'public',
  'apartment_members',
  'member_type',
  'family membership type is stored'
);

select has_column(
  'public',
  'family_invitations',
  'invitee_name',
  'invitation records keep the invited account name'
);

select has_column(
  'public',
  'family_invitations',
  'accepted_by',
  'accepted invitation records identify the resulting account'
);

select has_column(
  'public',
  'family_invitations',
  'token_ciphertext',
  'valid invitation links are recoverable only from server-encrypted tokens'
);

select is(
  has_function_privilege('authenticated', 'public.get_my_family_overview()', 'execute'),
  true,
  'authenticated residents can load their own family overview'
);

select is(
  has_function_privilege('anon', 'public.get_my_family_overview()', 'execute'),
  false,
  'anonymous clients cannot read family account details'
);

select is(
  has_function_privilege('authenticated', 'public.create_family_invitation(uuid,text,text,bytea,bytea)', 'execute'),
  false,
  'authenticated clients cannot bypass the Edge Function to choose invitation tokens'
);

select is(
  has_function_privilege('anon', 'public.create_family_invitation(uuid,text,text,bytea,bytea)', 'execute'),
  false,
  'anonymous clients cannot create family invitations'
);

select is(
  has_function_privilege('service_role', 'public.create_family_invitation(uuid,text,text,bytea,bytea)', 'execute'),
  true,
  'only the trusted Edge Function can create family invitations'
);

select is(
  has_function_privilege('authenticated', 'public.inspect_family_invitation(bytea)', 'execute'),
  false,
  'clients cannot inspect invitation tokens directly'
);

select is(
  has_function_privilege('service_role', 'public.inspect_family_invitation(bytea)', 'execute'),
  true,
  'only the trusted Edge Function can inspect invitation tokens'
);

select is(
  has_function_privilege('authenticated', 'public.accept_family_invitation(bytea,uuid)', 'execute'),
  false,
  'clients cannot accept invitations or create memberships directly'
);

select is(
  has_function_privilege('service_role', 'public.accept_family_invitation(bytea,uuid)', 'execute'),
  true,
  'only the trusted Edge Function can accept invitations'
);

select is(
  has_function_privilege('authenticated', 'public.remove_family_member(uuid,text)', 'execute'),
  false,
  'authenticated clients cannot bypass the trusted family member removal endpoint'
);

select is(
  has_function_privilege('anon', 'public.remove_family_member(uuid,text)', 'execute'),
  false,
  'anonymous clients cannot remove family members'
);

select is(
  has_function_privilege('service_role', 'public.remove_family_member(uuid,text)', 'execute'),
  true,
  'only the trusted Edge Function can remove family members'
);

select is(
  (
    select attribute.attnotnull
    from pg_attribute attribute
    where attribute.attrelid = 'public.guest_passes'::regclass
      and attribute.attname = 'issued_by'
  ),
  false,
  'guest pass history can be retained when an issuer account is removed'
);

select is(
  (
    select constraint.confdeltype::text
    from pg_constraint constraint
    where constraint.conrelid = 'public.guest_passes'::regclass
      and constraint.conname = 'guest_passes_issued_by_fkey'
  ),
  'n',
  'deleting an issuer detaches rather than deletes guest pass history'
);

select is(
  has_table_privilege('authenticated', 'public.apartment_members', 'insert'),
  false,
  'authenticated clients cannot insert apartment memberships directly'
);

select is(
  has_table_privilege('authenticated', 'public.family_invitations', 'insert'),
  false,
  'authenticated clients cannot insert family invitations directly'
);

select is(
  exists (
    select 1
    from pg_class
    where relname = 'apartment_members_active_login_name_per_apartment'
      and relkind = 'i'
  ),
  true,
  'active family login names are unique within each apartment'
);

select is(
  exists (
    select 1
    from pg_class
    where relname = 'apartment_members_one_active_primary_per_apartment'
      and relkind = 'i'
  ),
  true,
  'each apartment can have at most one active primary account'
);

select * from finish();
rollback;
