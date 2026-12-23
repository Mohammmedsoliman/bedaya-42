begin;

create extension if not exists pgtap;

select plan(8);

select is(
  exists (
    select 1
    from pg_trigger
    where tgname = 'on_auth_user_created'
  ),
  true,
  'new auth users trigger exists'
);

select is(
  exists (
    select 1
    from pg_proc
    where proname = 'bootstrap_first_admin'
      and pronamespace = 'public'::regnamespace
  ),
  true,
  'first-admin bootstrap function exists'
);

select is(
  exists (
    select 1
    from pg_proc
    where proname = 'admin_set_account_status'
      and pronamespace = 'public'::regnamespace
  ),
  true,
  'account status function exists'
);

select is(
  has_table_privilege('authenticated', 'public.profiles', 'insert'),
  false,
  'authenticated users cannot insert profiles directly'
);

select is(
  has_table_privilege('authenticated', 'private.user_roles', 'insert'),
  false,
  'authenticated users cannot assign roles directly'
);

select is(
  has_table_privilege('anon', 'public.profiles', 'select'),
  false,
  'anonymous users cannot read profiles'
);

select is(
  has_function_privilege('authenticated', 'public.bootstrap_first_admin(uuid)', 'execute'),
  false,
  'authenticated users cannot execute first-admin bootstrap'
);

select is(
  has_function_privilege('authenticated', 'public.admin_set_account_status(uuid,text)', 'execute'),
  true,
  'authenticated admins can execute account status RPC'
);

select * from finish();
rollback;
