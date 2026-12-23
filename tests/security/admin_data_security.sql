begin;

create extension if not exists pgtap;

select plan(35);

select is(
  has_function_privilege('anon', 'public.provision_admin_account(uuid)', 'execute'),
  false,
  'anonymous users cannot provision administrators'
);

select is(
  has_function_privilege('service_role', 'public.provision_admin_account(uuid)', 'execute'),
  true,
  'trusted service role can provision administrators'
);

select is(
  has_function_privilege('authenticated', 'public.admin_create_apartment(text,text)', 'execute'),
  true,
  'authenticated callers reach apartment RPC authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_set_apartment_status(uuid,text)', 'execute'),
  true,
  'authenticated callers reach apartment status RPC authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_broadcast_notification(text,text,text,text)', 'execute'),
  true,
  'authenticated callers reach notification RPC authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_get_apartment_payment_overview(date)', 'execute'),
  true,
  'authenticated callers reach payment overview RPC authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_set_apartment_payment(uuid,date,boolean)', 'execute'),
  true,
  'authenticated callers reach payment update RPC authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_upsert_apartment_additional_fee(uuid,date,uuid,text,numeric)', 'execute'),
  true,
  'authenticated callers reach additional fee RPC authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_delete_apartment_additional_fee(uuid)', 'execute'),
  true,
  'authenticated callers reach additional fee deletion authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_set_building_maintenance_fee(date,numeric)', 'execute'),
  true,
  'authenticated callers reach building maintenance fee authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_apply_apartment_additional_fee(date,text,numeric,uuid[])', 'execute'),
  true,
  'authenticated callers reach shared additional fee authorization'
);

select is(
  has_function_privilege('authenticated', 'public.admin_delete_apartment_additional_fee_group(date,text,uuid[])', 'execute'),
  true,
  'authenticated callers reach additional fee group deletion authorization'
);

select is(
  has_function_privilege('anon', 'public.admin_set_apartment_payment(uuid,date,boolean)', 'execute'),
  false,
  'anonymous callers cannot update apartment payment records'
);

select is(
  has_function_privilege('anon', 'public.admin_upsert_apartment_additional_fee(uuid,date,uuid,text,numeric)', 'execute'),
  false,
  'anonymous callers cannot create or edit additional fees'
);

select is(
  has_function_privilege('anon', 'public.admin_set_building_maintenance_fee(date,numeric)', 'execute'),
  false,
  'anonymous callers cannot change the building maintenance fee'
);

select is(
  has_function_privilege('anon', 'public.admin_apply_apartment_additional_fee(date,text,numeric,uuid[])', 'execute'),
  false,
  'anonymous callers cannot apply shared additional fees'
);

select is(
  has_function_privilege('anon', 'public.admin_delete_apartment_additional_fee_group(date,text,uuid[])', 'execute'),
  false,
  'anonymous callers cannot delete additional fee groups'
);

select is(
  has_table_privilege('authenticated', 'private.apartment_additional_fees', 'select'),
  false,
  'authenticated users cannot read protected additional fees directly'
);

select is(
  has_table_privilege('authenticated', 'private.apartment_additional_fees', 'insert'),
  false,
  'authenticated users cannot write protected additional fees directly'
);

select is(
  has_table_privilege('authenticated', 'private.apartment_billing_settings', 'select'),
  false,
  'authenticated users cannot read protected billing settings directly'
);

select is(
  has_table_privilege('authenticated', 'private.apartment_fee_payments', 'select'),
  false,
  'authenticated users cannot read protected apartment payment records directly'
);

select is(
  has_table_privilege('authenticated', 'public.apartments', 'insert'),
  false,
  'authenticated users cannot insert apartments directly'
);

select is(
  has_table_privilege('authenticated', 'public.apartments', 'update'),
  false,
  'authenticated users cannot update apartments directly'
);

select is(
  has_table_privilege('authenticated', 'public.notifications', 'insert'),
  false,
  'authenticated users cannot insert notifications directly'
);

select is(
  has_table_privilege('authenticated', 'public.audit_logs', 'insert'),
  false,
  'authenticated users cannot insert audit records directly'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select throws_ok(
  $$ select public.admin_create_apartment('101', null) $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot create apartments'
);

select throws_ok(
  $$ select public.admin_set_apartment_status('00000000-0000-0000-0000-000000000001', 'active') $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot change apartment status'
);

select throws_ok(
  $$ select public.admin_broadcast_notification('admin', 'all', 'Title', 'Body') $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot broadcast notifications'
);

select throws_ok(
  $$ select public.admin_get_apartment_payment_overview('2026-12-01') $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot read apartment payment details'
);

select throws_ok(
  $$ select public.admin_set_apartment_payment('00000000-0000-0000-0000-000000000001', '2026-12-01', true) $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot change apartment payment records'
);

select throws_ok(
  $$ select public.admin_upsert_apartment_additional_fee(
    '00000000-0000-0000-0000-000000000001',
    '2026-12-01',
    null,
    'Internet',
    150
  ) $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot create or change additional fees'
);

select throws_ok(
  $$ select public.admin_delete_apartment_additional_fee(
    '00000000-0000-0000-0000-000000000001'
  ) $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot delete additional fees'
);

select throws_ok(
  $$ select public.admin_set_building_maintenance_fee('2026-12-01', 400) $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot change building maintenance fees'
);

select throws_ok(
  $$ select public.admin_apply_apartment_additional_fee(
    '2026-12-01',
    'Internet',
    150,
    null
  ) $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot apply shared apartment fees'
);

select throws_ok(
  $$ select public.admin_delete_apartment_additional_fee_group(
    '2026-12-01',
    'Internet',
    array['00000000-0000-0000-0000-000000000001'::uuid]
  ) $$,
  '42501',
  'administrator permission required',
  'non-admin users cannot delete shared apartment fees'
);

reset role;
select * from finish();

rollback;
