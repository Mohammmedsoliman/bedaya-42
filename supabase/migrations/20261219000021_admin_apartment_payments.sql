create table private.apartment_fee_payments (
  id uuid primary key default gen_random_uuid(),
  apartment_id uuid not null references public.apartments(id) on delete cascade,
  billing_month date not null
    constraint apartment_fee_payments_month_start
      check (billing_month = date_trunc('month', billing_month::timestamp)::date),
  amount numeric(10, 2) not null default 350.00
    constraint apartment_fee_payments_nonnegative_amount check (amount >= 0),
  is_paid boolean not null default false,
  paid_at timestamptz,
  paid_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  constraint apartment_fee_payments_paid_timestamp
    check (is_paid = (paid_at is not null)),
  constraint apartment_fee_payments_unique_month unique (apartment_id, billing_month)
);

alter table private.apartment_fee_payments enable row level security;
revoke all on table private.apartment_fee_payments from public, anon, authenticated, service_role;

create or replace function public.admin_get_apartment_payment_overview(
  target_billing_month date
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  apartment_rows jsonb;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if target_billing_month is null
     or target_billing_month <> date_trunc('month', target_billing_month::timestamp)::date then
    raise exception 'billing month must be the first day of a month' using errcode = '22023';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', apartment.id,
        'unit', apartment.unit_number,
        'owner', coalesce(primary_account.full_name, 'لا يوجد حساب نشط'),
        'usersCount', coalesce(active_members.member_count, 0),
        'phone', coalesce(primary_account.phone_number, ''),
        'accessEnabled', apartment.status = 'active',
        'feePaid', coalesce(payment.is_paid, false),
        'amount', coalesce(payment.amount, 350.00)
      )
      order by apartment.unit_number
    ),
    '[]'::jsonb
  )
    into apartment_rows
  from public.apartments apartment
  left join lateral (
    select profile.full_name, profile.phone_number
    from public.apartment_members membership
    join public.profiles profile on profile.id = membership.user_id
    where membership.apartment_id = apartment.id
      and membership.status = 'active'
      and profile.status = 'active'
    order by membership.is_primary desc, membership.joined_at asc nulls last
    limit 1
  ) primary_account on true
  left join lateral (
    select count(*)::integer as member_count
    from public.apartment_members membership
    join public.profiles profile on profile.id = membership.user_id
    where membership.apartment_id = apartment.id
      and membership.status = 'active'
      and profile.status = 'active'
  ) active_members on true
  left join private.apartment_fee_payments payment
    on payment.apartment_id = apartment.id
    and payment.billing_month = target_billing_month;

  return jsonb_build_object(
    'billing_month', target_billing_month,
    'monthly_fee', 350.00,
    'units', apartment_rows
  );
end;
$$;

create or replace function public.admin_set_apartment_payment(
  target_apartment_id uuid,
  target_billing_month date,
  target_is_paid boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  apartment_unit_number text;
  saved_payment private.apartment_fee_payments%rowtype;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if target_apartment_id is null
     or target_billing_month is null
     or target_billing_month <> date_trunc('month', target_billing_month::timestamp)::date
     or target_is_paid is null then
    raise exception 'invalid apartment payment details' using errcode = '22023';
  end if;

  select apartment.unit_number
    into apartment_unit_number
  from public.apartments apartment
  where apartment.id = target_apartment_id;

  if apartment_unit_number is null then
    raise exception 'apartment not found' using errcode = 'P0002';
  end if;

  insert into private.apartment_fee_payments (
    apartment_id,
    billing_month,
    is_paid,
    paid_at,
    paid_by,
    updated_at,
    updated_by
  ) values (
    target_apartment_id,
    target_billing_month,
    target_is_paid,
    case when target_is_paid then now() else null end,
    case when target_is_paid then auth.uid() else null end,
    now(),
    auth.uid()
  )
  on conflict (apartment_id, billing_month) do update
  set is_paid = excluded.is_paid,
      paid_at = excluded.paid_at,
      paid_by = excluded.paid_by,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  returning * into saved_payment;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    auth.uid(),
    case when saved_payment.is_paid
      then 'APARTMENT_PAYMENT_MARKED_PAID'
      else 'APARTMENT_PAYMENT_MARKED_DUE'
    end,
    'apartment_payment',
    saved_payment.id,
    jsonb_build_object(
      'apartment_id', target_apartment_id,
      'unit_number', apartment_unit_number,
      'billing_month', target_billing_month,
      'amount', saved_payment.amount,
      'is_paid', saved_payment.is_paid
    )
  );

  return jsonb_build_object(
    'apartment_id', saved_payment.apartment_id,
    'billing_month', saved_payment.billing_month,
    'amount', saved_payment.amount,
    'is_paid', saved_payment.is_paid,
    'paid_at', saved_payment.paid_at
  );
end;
$$;

revoke all on function public.admin_get_apartment_payment_overview(date)
  from public, anon;
revoke all on function public.admin_set_apartment_payment(uuid, date, boolean)
  from public, anon;
grant execute on function public.admin_get_apartment_payment_overview(date)
  to authenticated;
grant execute on function public.admin_set_apartment_payment(uuid, date, boolean)
  to authenticated;
