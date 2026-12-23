begin;

create extension if not exists pgtap;

select plan(33);

select is(
  has_table_privilege('anon', 'public.guest_passes', 'select'),
  false,
  'anonymous clients cannot read guest passes'
);

select is(
  has_table_privilege('anon', 'public.guest_passes', 'insert'),
  false,
  'anonymous clients cannot create guest passes'
);

select is(
  has_table_privilege('authenticated', 'public.guest_passes', 'select'),
  false,
  'authenticated clients cannot read guest pass tokens or metadata directly'
);

select is(
  has_table_privilege('authenticated', 'public.guest_passes', 'insert'),
  false,
  'authenticated clients cannot create guest passes directly'
);

select is(
  has_table_privilege('authenticated', 'public.guest_passes', 'update'),
  false,
  'authenticated clients cannot revoke or alter guest passes directly'
);

select is(
  has_function_privilege('anon', 'public.create_guest_pass(uuid,uuid,text,bytea,bytea,timestamptz,integer)', 'execute'),
  false,
  'anonymous clients cannot create guest passes through the privileged RPC'
);

select is(
  has_function_privilege('authenticated', 'public.create_guest_pass(uuid,uuid,text,bytea,bytea,timestamptz,integer)', 'execute'),
  false,
  'authenticated clients cannot bypass the guest pass Edge Function'
);

select is(
  has_function_privilege('service_role', 'public.create_guest_pass(uuid,uuid,text,bytea,bytea,timestamptz,integer)', 'execute'),
  true,
  'only trusted server operations can create guest passes'
);

select is(
  has_function_privilege('anon', 'public.set_guest_pass_active(uuid,uuid,uuid,boolean)', 'execute'),
  false,
  'anonymous clients cannot enable or disable guest passes'
);

select is(
  has_function_privilege('authenticated', 'public.set_guest_pass_active(uuid,uuid,uuid,boolean)', 'execute'),
  false,
  'authenticated clients cannot bypass the guest pass Edge Function to toggle status'
);

select is(
  has_function_privilege('service_role', 'public.set_guest_pass_active(uuid,uuid,uuid,boolean)', 'execute'),
  true,
  'only trusted server operations can enable or disable guest passes'
);

select is(
  has_function_privilege('anon', 'public.revoke_guest_pass(uuid,uuid,uuid)', 'execute'),
  false,
  'anonymous clients cannot revoke guest passes'
);

select is(
  has_function_privilege('authenticated', 'public.revoke_guest_pass(uuid,uuid,uuid)', 'execute'),
  false,
  'authenticated clients cannot bypass the guest pass Edge Function to revoke passes'
);

select is(
  has_function_privilege('service_role', 'public.revoke_guest_pass(uuid,uuid,uuid)', 'execute'),
  true,
  'only trusted server operations can revoke guest passes'
);

select is(
  has_function_privilege('anon', 'public.inspect_guest_pass(bytea)', 'execute'),
  false,
  'anonymous clients cannot inspect guest passes directly'
);

select is(
  has_function_privilege('authenticated', 'public.inspect_guest_pass(bytea)', 'execute'),
  false,
  'authenticated clients cannot inspect guest passes directly'
);

select is(
  has_function_privilege('service_role', 'public.inspect_guest_pass(bytea)', 'execute'),
  true,
  'only trusted server operations can inspect guest passes'
);

select is(
  has_function_privilege('anon', 'public.claim_guest_gate_command(bytea,boolean)', 'execute'),
  false,
  'anonymous clients cannot claim gate commands'
);

select is(
  has_function_privilege('authenticated', 'public.claim_guest_gate_command(bytea,boolean)', 'execute'),
  false,
  'authenticated clients cannot claim gate commands'
);

select is(
  has_function_privilege('service_role', 'public.claim_guest_gate_command(bytea,boolean)', 'execute'),
  true,
  'only trusted server operations can claim gate commands'
);

select is(
  has_table_privilege('service_role', 'public.guest_passes', 'ALL'),
  true,
  'the Edge Function service role can manage guest passes'
);

select is(
  has_table_privilege('service_role', 'public.apartment_members', 'select'),
  false,
  'the Edge Function service role does not need direct membership reads'
);

select is(
  has_table_privilege('service_role', 'public.apartments', 'select'),
  false,
  'the Edge Function service role does not need direct apartment reads'
);

select is(
  exists (
    select 1
    from pg_trigger
    where tgrelid = 'public.guest_passes'::regclass
      and tgname = 'guest_passes_clear_revoked_token_ciphertext'
      and not tgisinternal
  ),
  true,
  'revoking a guest pass destroys its recoverable encrypted token'
);

select is(
  has_function_privilege('anon', 'public.set_apartment_guest_passes_active(uuid,uuid,boolean)', 'execute'),
  false,
  'anonymous clients cannot bulk enable or disable guest passes'
);

select is(
  has_function_privilege('authenticated', 'public.set_apartment_guest_passes_active(uuid,uuid,boolean)', 'execute'),
  false,
  'authenticated clients cannot bypass the Edge Function for bulk status changes'
);

select is(
  has_function_privilege('service_role', 'public.set_apartment_guest_passes_active(uuid,uuid,boolean)', 'execute'),
  true,
  'only trusted server operations can bulk enable or disable guest passes'
);

select is(
  has_function_privilege('anon', 'public.get_my_guest_pass_context()', 'execute'),
  false,
  'anonymous clients cannot resolve a resident guest-pass context'
);

select is(
  has_function_privilege('authenticated', 'public.get_my_guest_pass_context()', 'execute'),
  true,
  'authenticated residents can resolve their own guest-pass context'
);

set local role service_role;

select throws_ok(
  $$ select * from public.create_guest_pass(
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000002',
    null,
    decode('00', 'hex'),
    decode(repeat('00', 71), 'hex'),
    now() + interval '1 hour',
    null
  ) $$,
  '22023',
  'invalid guest pass token',
  'guest pass creation rejects short token digests'
);

select throws_ok(
  $$ select * from public.create_guest_pass(
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000002',
    null,
    decode(repeat('00', 32), 'hex'),
    decode(repeat('00', 71), 'hex'),
    now() + interval '169 hours',
    null
  ) $$,
  '22023',
  'invalid guest pass expiration',
  'guest pass creation rejects durations longer than seven days'
);

select throws_ok(
  $$ select * from public.create_guest_pass(
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000002',
    'Guest',
    decode(repeat('00', 32), 'hex'),
    decode('00', 'hex'),
    now() + interval '1 hour',
    null
  ) $$,
  '22023',
  'invalid encrypted guest pass token',
  'guest pass creation rejects invalid encrypted tokens'
);

select throws_ok(
  $$ select * from public.claim_guest_gate_command(decode('00', 'hex'), false) $$,
  '22023',
  'invalid guest pass command',
  'gate command claim rejects short token digests'
);

reset role;

select * from finish();

rollback;
