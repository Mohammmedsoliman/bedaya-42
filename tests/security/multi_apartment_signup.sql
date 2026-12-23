begin;

create extension if not exists pgtap;

select plan(5);

select is(
  has_function_privilege(
    'service_role',
    'public.internal_complete_multi_unit_signup(uuid[],text[],text,text)',
    'execute'
  ),
  true,
  'trusted signup service can complete multi-apartment registration'
);

select is(
  has_function_privilege(
    'anon',
    'public.internal_complete_multi_unit_signup(uuid[],text[],text,text)',
    'execute'
  ),
  false,
  'anonymous callers cannot complete multi-apartment registration'
);

select is(
  has_function_privilege(
    'authenticated',
    'public.internal_complete_multi_unit_signup(uuid[],text[],text,text)',
    'execute'
  ),
  false,
  'authenticated callers cannot complete multi-apartment registration'
);

select is(
  has_function_privilege(
    'authenticated',
    'private.complete_multi_unit_signup(uuid[],text[],text,text)',
    'execute'
  ),
  false,
  'authenticated callers cannot execute the protected signup function'
);

select is(
  (
    select procedure.prosecdef
    from pg_proc procedure
    where procedure.oid =
      'private.complete_multi_unit_signup(uuid[],text[],text,text)'::regprocedure
  ),
  true,
  'the protected signup function uses definer privileges'
);

select * from finish();

rollback;
