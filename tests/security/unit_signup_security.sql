begin;

create extension if not exists pgtap;

select plan(5);

select is(
  has_table_privilege('anon', 'private.signup_code_settings', 'select'),
  false,
  'anonymous clients cannot read signup code hashes'
);

select is(
  has_table_privilege('authenticated', 'private.signup_code_settings', 'select'),
  false,
  'authenticated clients cannot read signup code hashes'
);

select is(
  has_function_privilege('anon', 'public.internal_signup_code_is_valid(text,text)', 'execute'),
  false,
  'anonymous clients cannot directly verify codes'
);

select is(
  has_function_privilege('service_role', 'public.internal_set_signup_access_code(text)', 'execute'),
  true,
  'only trusted server can configure the signup code'
);

select is(
  exists (
    select 1
    from pg_indexes
    where schemaname = 'public'
      and indexname = 'apartment_members_one_active_user_per_apartment'
  ),
  true,
  'apartment number login has a unique active apartment account'
);

select * from finish();
rollback;
