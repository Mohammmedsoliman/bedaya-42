create table private.apartment_additional_fees (
  id uuid primary key default gen_random_uuid(),
  apartment_id uuid not null references public.apartments(id) on delete cascade,
  billing_month date not null
    constraint apartment_additional_fees_month_start
      check (billing_month = date_trunc('month', billing_month::timestamp)::date),
  label text not null
    constraint apartment_additional_fees_label_valid check (
      btrim(label) <> '' and char_length(btrim(label)) <= 60
    ),
  amount numeric(10, 2) not null
    constraint apartment_additional_fees_positive_amount
      check (amount > 0 and amount <= 99999999.99),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table private.apartment_additional_fees enable row level security;
revoke all on table private.apartment_additional_fees
  from public, anon, authenticated, service_role;

create index apartment_additional_fees_month_idx
  on private.apartment_additional_fees (apartment_id, billing_month);

create unique index apartment_additional_fees_unique_label
  on private.apartment_additional_fees (apartment_id, billing_month, lower(btrim(label)));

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
        'amount', coalesce(payment.amount, 350.00),
        'additionalFees', additional_fees.items,
        'totalAmount', coalesce(payment.amount, 350.00) + additional_fees.total_amount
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
    and payment.billing_month = target_billing_month
  left join lateral (
    select
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', fee.id,
            'label', fee.label,
            'amount', fee.amount
          )
          order by lower(fee.label), fee.id
        ),
        '[]'::jsonb
      ) as items,
      coalesce(sum(fee.amount), 0)::numeric(12, 2) as total_amount
    from private.apartment_additional_fees fee
    where fee.apartment_id = apartment.id
      and fee.billing_month = target_billing_month
  ) additional_fees on true;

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
  additional_total numeric(12, 2);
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
  where apartment.id = target_apartment_id
  for update;

  if apartment_unit_number is null then
    raise exception 'apartment not found' using errcode = 'P0002';
  end if;

  select coalesce(sum(fee.amount), 0)::numeric(12, 2)
    into additional_total
  from private.apartment_additional_fees fee
  where fee.apartment_id = target_apartment_id
    and fee.billing_month = target_billing_month;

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
      'total_amount', saved_payment.amount + additional_total,
      'is_paid', saved_payment.is_paid
    )
  );

  return jsonb_build_object(
    'apartment_id', saved_payment.apartment_id,
    'billing_month', saved_payment.billing_month,
    'amount', saved_payment.amount,
    'total_amount', saved_payment.amount + additional_total,
    'is_paid', saved_payment.is_paid,
    'paid_at', saved_payment.paid_at
  );
end;
$$;

create or replace function public.admin_upsert_apartment_additional_fee(
  target_apartment_id uuid,
  target_billing_month date,
  target_fee_id uuid,
  target_label text,
  target_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  apartment_unit_number text;
  saved_fee private.apartment_additional_fees%rowtype;
  payment_rows_reset integer;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if target_apartment_id is null
     or target_billing_month is null
     or target_billing_month <> date_trunc('month', target_billing_month::timestamp)::date
     or target_billing_month <> date_trunc(
       'month',
       timezone('Africa/Cairo', now())
     )::date
     or target_label is null
     or btrim(target_label) = ''
     or char_length(btrim(target_label)) > 60
     or target_amount is null
     or target_amount <= 0
     or target_amount > 99999999.99 then
    raise exception 'invalid additional apartment fee details' using errcode = '22023';
  end if;

  select apartment.unit_number
    into apartment_unit_number
  from public.apartments apartment
  where apartment.id = target_apartment_id
  for update;

  if apartment_unit_number is null then
    raise exception 'apartment not found' using errcode = 'P0002';
  end if;

  if target_fee_id is null then
    if (
      select count(*)
      from private.apartment_additional_fees fee
      where fee.apartment_id = target_apartment_id
        and fee.billing_month = target_billing_month
    ) >= 20 then
      raise exception 'maximum number of additional fees reached' using errcode = '22023';
    end if;

    insert into private.apartment_additional_fees (
      apartment_id,
      billing_month,
      label,
      amount,
      created_by,
      updated_by
    ) values (
      target_apartment_id,
      target_billing_month,
      btrim(target_label),
      target_amount,
      auth.uid(),
      auth.uid()
    )
    returning * into saved_fee;
  else
    update private.apartment_additional_fees
    set label = btrim(target_label),
        amount = target_amount,
        updated_at = now(),
        updated_by = auth.uid()
    where id = target_fee_id
      and apartment_id = target_apartment_id
      and billing_month = target_billing_month
    returning * into saved_fee;

    if saved_fee.id is null then
      raise exception 'additional apartment fee not found' using errcode = 'P0002';
    end if;
  end if;

  update private.apartment_fee_payments
  set is_paid = false,
      paid_at = null,
      paid_by = null,
      updated_at = now(),
      updated_by = auth.uid()
  where apartment_id = target_apartment_id
    and billing_month = target_billing_month
    and is_paid;
  get diagnostics payment_rows_reset = row_count;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    auth.uid(),
    'APARTMENT_ADDITIONAL_FEE_UPSERTED',
    'apartment_additional_fee',
    saved_fee.id,
    jsonb_build_object(
      'apartment_id', target_apartment_id,
      'unit_number', apartment_unit_number,
      'billing_month', target_billing_month,
      'label', saved_fee.label,
      'amount', saved_fee.amount,
      'payment_reset', payment_rows_reset > 0
    )
  );

  return jsonb_build_object(
    'fee_id', saved_fee.id,
    'apartment_id', saved_fee.apartment_id,
    'billing_month', saved_fee.billing_month,
    'label', saved_fee.label,
    'amount', saved_fee.amount,
    'is_paid', false
  );
end;
$$;

create or replace function public.admin_delete_apartment_additional_fee(
  target_fee_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  fee_apartment_id uuid;
  apartment_unit_number text;
  deleted_fee private.apartment_additional_fees%rowtype;
  payment_rows_reset integer;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if target_fee_id is null then
    raise exception 'additional apartment fee id is required' using errcode = '22023';
  end if;

  select fee.apartment_id
    into fee_apartment_id
  from private.apartment_additional_fees fee
  where fee.id = target_fee_id;

  if fee_apartment_id is null then
    raise exception 'additional apartment fee not found' using errcode = 'P0002';
  end if;

  select apartment.unit_number
    into apartment_unit_number
  from public.apartments apartment
  where apartment.id = fee_apartment_id
  for update;

  select fee.*
    into deleted_fee
  from private.apartment_additional_fees fee
  where fee.id = target_fee_id
    and fee.apartment_id = fee_apartment_id
  for update;

  if deleted_fee.id is null then
    raise exception 'additional apartment fee not found' using errcode = 'P0002';
  end if;

  if deleted_fee.billing_month <> date_trunc(
    'month',
    timezone('Africa/Cairo', now())
  )::date then
    raise exception 'only current month fees can be changed' using errcode = '22023';
  end if;

  delete from private.apartment_additional_fees
  where id = deleted_fee.id;

  update private.apartment_fee_payments
  set is_paid = false,
      paid_at = null,
      paid_by = null,
      updated_at = now(),
      updated_by = auth.uid()
  where apartment_id = fee_apartment_id
    and billing_month = deleted_fee.billing_month
    and is_paid;
  get diagnostics payment_rows_reset = row_count;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    auth.uid(),
    'APARTMENT_ADDITIONAL_FEE_DELETED',
    'apartment_additional_fee',
    deleted_fee.id,
    jsonb_build_object(
      'apartment_id', fee_apartment_id,
      'unit_number', apartment_unit_number,
      'billing_month', deleted_fee.billing_month,
      'label', deleted_fee.label,
      'amount', deleted_fee.amount,
      'payment_reset', payment_rows_reset > 0
    )
  );

  return jsonb_build_object(
    'fee_id', deleted_fee.id,
    'apartment_id', fee_apartment_id,
    'billing_month', deleted_fee.billing_month,
    'label', deleted_fee.label,
    'amount', deleted_fee.amount,
    'is_paid', false
  );
end;
$$;

create or replace function public.resident_get_apartment_payment_history()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  resident_apartment_id uuid;
  resident_unit_number text;
  current_billing_month date :=
    date_trunc('month', timezone('Africa/Cairo', now()))::date;
  current_amount numeric(10, 2);
  current_is_paid boolean;
  current_paid_at timestamptz;
  current_additional_total numeric(12, 2);
  current_additional_fees jsonb;
  current_fee_items jsonb;
  current_total_amount numeric(12, 2);
  payment_history jsonb;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;

  select apartment.id, apartment.unit_number
    into resident_apartment_id, resident_unit_number
  from public.apartment_members membership
  join public.apartments apartment on apartment.id = membership.apartment_id
  join public.profiles profile on profile.id = membership.user_id
  join private.user_roles user_role on user_role.user_id = membership.user_id
  where membership.user_id = current_user_id
    and membership.status = 'active'
    and apartment.status = 'active'
    and profile.status = 'active'
    and user_role.role = 'user'
  limit 1;

  if resident_apartment_id is null then
    raise exception 'active resident apartment membership required'
      using errcode = '42501';
  end if;

  select coalesce(payment.amount, 350.00),
         coalesce(payment.is_paid, false),
         payment.paid_at
    into current_amount, current_is_paid, current_paid_at
  from (select current_billing_month as billing_month) current_month
  left join private.apartment_fee_payments payment
    on payment.apartment_id = resident_apartment_id
   and payment.billing_month = current_month.billing_month;

  select
    coalesce(sum(fee.amount), 0)::numeric(12, 2),
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', fee.id,
          'label', fee.label,
          'amount', fee.amount
        )
        order by lower(fee.label), fee.id
      ),
      '[]'::jsonb
    )
    into current_additional_total, current_additional_fees
  from private.apartment_additional_fees fee
  where fee.apartment_id = resident_apartment_id
    and fee.billing_month = current_billing_month;

  current_fee_items :=
    jsonb_build_array(jsonb_build_object(
      'id', 'building-maintenance',
      'label', 'وديعة صيانة العمارة',
      'amount', current_amount
    )) || current_additional_fees;
  current_total_amount := current_amount + current_additional_total;

  select coalesce(
    jsonb_agg(history_entry order by billing_month desc),
    '[]'::jsonb
  )
    into payment_history
  from (
    select
      current_billing_month as billing_month,
      jsonb_build_object(
        'billing_month', current_billing_month,
        'amount', current_total_amount,
        'is_paid', current_is_paid,
        'paid_at', current_paid_at,
        'fees', current_fee_items
      ) as history_entry
    union all
    select
      previous_month.billing_month,
      jsonb_build_object(
        'billing_month', previous_month.billing_month,
        'amount', previous_month.base_amount + previous_month.additional_total,
        'is_paid', previous_month.is_paid,
        'paid_at', previous_month.paid_at,
        'fees',
          jsonb_build_array(jsonb_build_object(
            'id', 'building-maintenance',
            'label', 'وديعة صيانة العمارة',
            'amount', previous_month.base_amount
          )) || previous_month.additional_fees
      )
    from (
      select
        payment_period.billing_month,
        coalesce(payment.amount, 350.00) as base_amount,
        coalesce(payment.is_paid, false) as is_paid,
        payment.paid_at,
        additional.total_amount as additional_total,
        additional.items as additional_fees
      from (
        select previous_period.billing_month
        from (
          select payment.billing_month
          from private.apartment_fee_payments payment
          where payment.apartment_id = resident_apartment_id
            and payment.billing_month < current_billing_month
          union
          select fee.billing_month
          from private.apartment_additional_fees fee
          where fee.apartment_id = resident_apartment_id
            and fee.billing_month < current_billing_month
        ) previous_period
        order by previous_period.billing_month desc
        limit 11
      ) payment_period
      left join private.apartment_fee_payments payment
        on payment.apartment_id = resident_apartment_id
       and payment.billing_month = payment_period.billing_month
      left join lateral (
        select
          coalesce(sum(fee.amount), 0)::numeric(12, 2) as total_amount,
          coalesce(
            jsonb_agg(
              jsonb_build_object(
                'id', fee.id,
                'label', fee.label,
                'amount', fee.amount
              )
              order by lower(fee.label), fee.id
            ),
            '[]'::jsonb
          ) as items
        from private.apartment_additional_fees fee
        where fee.apartment_id = resident_apartment_id
          and fee.billing_month = payment_period.billing_month
      ) additional on true
    ) previous_month
  ) history;

  return jsonb_build_object(
    'unit_number', resident_unit_number,
    'billing_month', current_billing_month,
    'monthly_fee', current_amount,
    'total_amount', current_total_amount,
    'fees', current_fee_items,
    'is_paid', current_is_paid,
    'paid_at', current_paid_at,
    'history', payment_history
  );
end;
$$;

revoke all on function public.admin_get_apartment_payment_overview(date)
  from public, anon;
revoke all on function public.admin_set_apartment_payment(uuid, date, boolean)
  from public, anon;
revoke all on function public.admin_upsert_apartment_additional_fee(uuid, date, uuid, text, numeric)
  from public, anon;
revoke all on function public.admin_delete_apartment_additional_fee(uuid)
  from public, anon;
revoke all on function public.resident_get_apartment_payment_history()
  from public, anon;

grant execute on function public.admin_get_apartment_payment_overview(date)
  to authenticated;
grant execute on function public.admin_set_apartment_payment(uuid, date, boolean)
  to authenticated;
grant execute on function public.admin_upsert_apartment_additional_fee(uuid, date, uuid, text, numeric)
  to authenticated;
grant execute on function public.admin_delete_apartment_additional_fee(uuid)
  to authenticated;
grant execute on function public.resident_get_apartment_payment_history()
  to authenticated;
