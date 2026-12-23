begin;

create extension if not exists pgtap;

select plan(28);

select is(
  has_table_privilege('anon', 'private.portal_settings', 'select'),
  false,
  'anonymous clients cannot read portal settings'
);

select is(
  has_table_privilege('authenticated', 'private.portal_settings', 'select'),
  false,
  'authenticated clients cannot read portal settings directly'
);

select is(
  has_table_privilege('service_role', 'private.portal_settings', 'select'),
  false,
  'service clients cannot read portal settings directly'
);

select is(
  has_function_privilege('anon', 'public.get_portal_status()', 'execute'),
  false,
  'anonymous clients cannot read portal maintenance status'
);

select is(
  has_function_privilege('authenticated', 'public.get_portal_status()', 'execute'),
  true,
  'authenticated residents can read portal maintenance status'
);

select is(
  has_function_privilege('service_role', 'public.get_portal_status()', 'execute'),
  false,
  'service clients cannot call the resident portal status RPC'
);

select is(
  has_function_privilege('anon', 'public.admin_get_settings()', 'execute'),
  false,
  'anonymous clients cannot read admin settings'
);

select is(
  has_function_privilege('authenticated', 'public.admin_get_settings()', 'execute'),
  true,
  'authenticated callers reach admin settings authorization'
);

select is(
  has_function_privilege('service_role', 'public.admin_get_settings()', 'execute'),
  false,
  'service clients cannot call admin settings RPCs'
);

select is(
  has_function_privilege('authenticated', 'public.admin_set_signup_access_code(text)', 'execute'),
  true,
  'authenticated callers reach signup code authorization'
);

select is(
  has_function_privilege('service_role', 'public.admin_set_signup_access_code(text)', 'execute'),
  false,
  'service clients cannot change the signup code'
);

select is(
  has_function_privilege('authenticated', 'public.admin_set_maintenance_mode(boolean)', 'execute'),
  true,
  'authenticated callers reach maintenance mode authorization'
);

select is(
  has_function_privilege('service_role', 'public.admin_set_maintenance_mode(boolean)', 'execute'),
  false,
  'service clients cannot change maintenance mode'
);

select is(
  has_function_privilege('anon', 'public.internal_get_signup_access_code()', 'execute'),
  false,
  'anonymous clients cannot retrieve encrypted signup codes'
);

select is(
  has_function_privilege('authenticated', 'public.internal_get_signup_access_code()', 'execute'),
  false,
  'authenticated clients cannot retrieve encrypted signup codes'
);

select is(
  has_function_privilege('service_role', 'public.internal_get_signup_access_code()', 'execute'),
  true,
  'only the trusted Edge Function can retrieve encrypted signup codes'
);

select is(
  has_function_privilege('anon', 'public.internal_set_signup_access_code_secure(uuid,text,bytea)', 'execute'),
  false,
  'anonymous clients cannot set signup codes through the internal RPC'
);

select is(
  has_function_privilege('authenticated', 'public.internal_set_signup_access_code_secure(uuid,text,bytea)', 'execute'),
  false,
  'authenticated clients cannot bypass the encrypted signup code endpoint'
);

select is(
  has_function_privilege('service_role', 'public.internal_set_signup_access_code_secure(uuid,text,bytea)', 'execute'),
  true,
  'only the trusted Edge Function can store encrypted signup codes'
);

select is(
  has_function_privilege('anon', 'public.inspect_guest_pass(bytea)', 'execute'),
  false,
  'anonymous clients cannot inspect guest passes directly'
);

select is(
  has_function_privilege('service_role', 'public.inspect_guest_pass(bytea)', 'execute'),
  true,
  'the trusted guest pass service can inspect passes'
);

select is(
  has_function_privilege('authenticated', 'public.claim_guest_gate_command(bytea,boolean)', 'execute'),
  false,
  'authenticated clients cannot claim gate commands'
);

select is(
  has_function_privilege('service_role', 'public.claim_guest_gate_command(bytea,boolean)', 'execute'),
  true,
  'the trusted guest pass service can claim gate commands'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select throws_ok(
  $$ select public.admin_get_settings() $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot read admin settings'
);

select throws_ok(
  $$ select public.admin_set_signup_access_code('safe-test-code') $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot change the signup code'
);

select throws_ok(
  $$ select public.admin_set_maintenance_mode(true) $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot change maintenance mode'
);

reset role;

update private.portal_settings
set maintenance_mode = true
where singleton = true;

set local role service_role;

select throws_ok(
  $$ select * from public.claim_guest_gate_command(decode(repeat('00', 32), 'hex'), true) $$,
  '55000',
  'Gate opening is disabled during maintenance',
  'maintenance mode blocks guest gate opening at the database boundary'
);

select is(
  (
    select count(*)::integer
    from public.claim_guest_gate_command(decode(repeat('00', 32), 'hex'), false)
  ),
  0,
  'maintenance mode still allows a safe close request'
);

reset role;
update private.portal_settings
set maintenance_mode = false
where singleton = true;

select * from finish();

rollback;
