create table private.apartment_billing_settings (
  billing_month date primary key
    constraint apartment_billing_settings_month_start
      check (billing_month = date_trunc('month', billing_month::timestamp)::date),
  maintenance_amount numeric(10, 2) not null
    constraint apartment_billing_settings_amount_nonnegative
      check (maintenance_amount >= 0 and maintenance_amount <= 99999999.99),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table private.apartment_billing_settings enable row level security;
revoke all on table private.apartment_billing_settings
  from public, anon, authenticated, service_role;

create or replace function private.apartment_maintenance_amount(target_month date)
returns numeric(10, 2)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select setting.maintenance_amount
      from private.apartment_billing_settings setting
      where setting.billing_month <= target_month
      order by setting.billing_month desc
      limit 1
    ),
    350.00
  )::numeric(10, 2);
$$;

revoke all on function private.apartment_maintenance_amount(date)
  from public, anon, authenticated;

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
  maintenance_amount numeric(10, 2);
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if target_billing_month is null
     or target_billing_month <> date_trunc('month', target_billing_month::timestamp)::date then
    raise exception 'billing month must be the first day of a month' using errcode = '22023';
  end if;

  maintenance_amount := private.apartment_maintenance_amount(target_billing_month);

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
        'amount', coalesce(payment.amount, maintenance_amount),
        'additionalFees', additional_fees.items,
        'totalAmount', coalesce(payment.amount, maintenance_amount) + additional_fees.total_amount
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
    'monthly_fee', maintenance_amount,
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
  maintenance_amount numeric(10, 2);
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

  maintenance_amount := private.apartment_maintenance_amount(target_billing_month);

  select coalesce(sum(fee.amount), 0)::numeric(12, 2)
    into additional_total
  from private.apartment_additional_fees fee
  where fee.apartment_id = target_apartment_id
    and fee.billing_month = target_billing_month;

  insert into private.apartment_fee_payments (
    apartment_id,
    billing_month,
    amount,
    is_paid,
    paid_at,
    paid_by,
    updated_at,
    updated_by
  ) values (
    target_apartment_id,
    target_billing_month,
    maintenance_amount,
    target_is_paid,
    case when target_is_paid then now() else null end,
    case when target_is_paid then auth.uid() else null end,
    now(),
    auth.uid()
  )
  on conflict (apartment_id, billing_month) do update
  set amount = excluded.amount,
      is_paid = excluded.is_paid,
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

create or replace function public.admin_set_building_maintenance_fee(
  target_billing_month date,
  target_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  effective_billing_month date :=
    date_trunc('month', timezone('Africa/Cairo', now()))::date;
  previous_amount numeric(10, 2);
  rate_changed boolean;
  reset_payment_count integer := 0;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if target_billing_month is null
     or target_billing_month <> effective_billing_month
     or target_amount is null
     or target_amount < 0
     or target_amount > 99999999.99 then
    raise exception 'invalid building maintenance fee details' using errcode = '22023';
  end if;

  perform apartment.id
  from public.apartments apartment
  order by apartment.id
  for update;

  previous_amount := private.apartment_maintenance_amount(target_billing_month);
  rate_changed := previous_amount is distinct from target_amount::numeric(10, 2);

  insert into private.apartment_billing_settings (
    billing_month,
    maintenance_amount,
    updated_by
  ) values (
    target_billing_month,
    target_amount,
    auth.uid()
  )
  on conflict (billing_month) do update
  set maintenance_amount = excluded.maintenance_amount,
      updated_at = now(),
      updated_by = auth.uid();

  if rate_changed then
    update private.apartment_fee_payments
    set amount = target_amount,
        is_paid = false,
        paid_at = null,
        paid_by = null,
        updated_at = now(),
        updated_by = auth.uid()
    where billing_month = target_billing_month;
    get diagnostics reset_payment_count = row_count;
  else
    update private.apartment_fee_payments
    set amount = target_amount,
        updated_at = now(),
        updated_by = auth.uid()
    where billing_month = target_billing_month
      and amount is distinct from target_amount::numeric(10, 2);
  end if;

  insert into public.audit_logs (actor_id, action, target_type, metadata)
  values (
    auth.uid(),
    'BUILDING_MAINTENANCE_FEE_UPDATED',
    'building_billing_settings',
    jsonb_build_object(
      'billing_month', target_billing_month,
      'previous_amount', previous_amount,
      'maintenance_amount', target_amount,
      'rate_changed', rate_changed,
      'reset_payment_count', reset_payment_count
    )
  );

  return jsonb_build_object(
    'billing_month', target_billing_month,
    'maintenance_amount', target_amount,
    'rate_changed', rate_changed,
    'reset_payment_count', reset_payment_count
  );
end;
$$;

create or replace function public.admin_apply_apartment_additional_fee(
  target_billing_month date,
  target_label text,
  target_amount numeric,
  target_apartment_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  effective_billing_month date :=
    date_trunc('month', timezone('Africa/Cairo', now()))::date;
  apartment_row record;
  existing_fee_id uuid;
  existing_amount numeric(10, 2);
  applied_count integer := 0;
  changed_count integer := 0;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if target_billing_month is null
     or target_billing_month <> effective_billing_month
     or target_label is null
     or btrim(target_label) = ''
     or char_length(btrim(target_label)) > 60
     or target_amount is null
     or target_amount <= 0
     or target_amount > 99999999.99
     or (
       target_apartment_ids is not null and
       (cardinality(target_apartment_ids) = 0 or cardinality(target_apartment_ids) > 1000)
     ) then
    raise exception 'invalid additional apartment fee details' using errcode = '22023';
  end if;

  if target_apartment_ids is not null and exists (
    select 1
    from unnest(target_apartment_ids) requested(apartment_id)
    left join public.apartments apartment on apartment.id = requested.apartment_id
    where requested.apartment_id is null or apartment.id is null
  ) then
    raise exception 'one or more selected apartments do not exist' using errcode = '22023';
  end if;

  for apartment_row in
    select apartment.id, apartment.unit_number
    from public.apartments apartment
    where target_apartment_ids is null
       or apartment.id = any(target_apartment_ids)
    order by apartment.id
    for update
  loop
    select fee.id, fee.amount
      into existing_fee_id, existing_amount
    from private.apartment_additional_fees fee
    where fee.apartment_id = apartment_row.id
      and fee.billing_month = target_billing_month
      and lower(btrim(fee.label)) = lower(btrim(target_label))
    for update;

    if existing_fee_id is null then
      insert into private.apartment_additional_fees (
        apartment_id,
        billing_month,
        label,
        amount,
        created_by,
        updated_by
      ) values (
        apartment_row.id,
        target_billing_month,
        btrim(target_label),
        target_amount,
        auth.uid(),
        auth.uid()
      );
      changed_count := changed_count + 1;
    elsif existing_amount is distinct from target_amount::numeric(10, 2) then
      update private.apartment_additional_fees
      set amount = target_amount,
          updated_at = now(),
          updated_by = auth.uid()
      where id = existing_fee_id;
      changed_count := changed_count + 1;
    end if;

    if existing_fee_id is null or existing_amount is distinct from target_amount::numeric(10, 2) then
      update private.apartment_fee_payments
      set is_paid = false,
          paid_at = null,
          paid_by = null,
          updated_at = now(),
          updated_by = auth.uid()
      where apartment_id = apartment_row.id
        and billing_month = target_billing_month
        and is_paid;
    end if;

    applied_count := applied_count + 1;
  end loop;

  if applied_count = 0 then
    raise exception 'no apartments found for this additional fee' using errcode = 'P0002';
  end if;

  insert into public.audit_logs (actor_id, action, target_type, metadata)
  values (
    auth.uid(),
    'APARTMENT_ADDITIONAL_FEE_GROUP_APPLIED',
    'apartment_additional_fee_group',
    jsonb_build_object(
      'billing_month', target_billing_month,
      'label', btrim(target_label),
      'amount', target_amount,
      'applied_count', applied_count,
      'changed_count', changed_count,
      'apartment_ids', case
        when target_apartment_ids is null then null
        else to_jsonb(array(
          select apartment.id
          from public.apartments apartment
          where apartment.id = any(target_apartment_ids)
          order by apartment.id
        ))
      end
    )
  );

  return jsonb_build_object(
    'billing_month', target_billing_month,
    'label', btrim(target_label),
    'amount', target_amount,
    'applied_count', applied_count,
    'changed_count', changed_count
  );
end;
$$;

create or replace function public.admin_delete_apartment_additional_fee_group(
  target_billing_month date,
  target_label text,
  target_apartment_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  effective_billing_month date :=
    date_trunc('month', timezone('Africa/Cairo', now()))::date;
  apartment_row record;
  deleted_fee private.apartment_additional_fees%rowtype;
  deleted_count integer := 0;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if target_billing_month is null
     or target_billing_month <> effective_billing_month
     or target_label is null
     or btrim(target_label) = ''
     or char_length(btrim(target_label)) > 60
     or target_apartment_ids is null
     or cardinality(target_apartment_ids) = 0
     or cardinality(target_apartment_ids) > 1000 then
    raise exception 'invalid additional apartment fee group' using errcode = '22023';
  end if;

  if exists (
    select 1
    from unnest(target_apartment_ids) requested(apartment_id)
    left join public.apartments apartment on apartment.id = requested.apartment_id
    where requested.apartment_id is null or apartment.id is null
  ) then
    raise exception 'one or more selected apartments do not exist' using errcode = '22023';
  end if;

  for apartment_row in
    select apartment.id
    from public.apartments apartment
    where apartment.id = any(target_apartment_ids)
    order by apartment.id
    for update
  loop
    delete from private.apartment_additional_fees fee
    where fee.apartment_id = apartment_row.id
      and fee.billing_month = target_billing_month
      and lower(btrim(fee.label)) = lower(btrim(target_label))
    returning fee.* into deleted_fee;

    if deleted_fee.id is not null then
      deleted_count := deleted_count + 1;
      update private.apartment_fee_payments
      set is_paid = false,
          paid_at = null,
          paid_by = null,
          updated_at = now(),
          updated_by = auth.uid()
      where apartment_id = apartment_row.id
        and billing_month = target_billing_month
        and is_paid;
    end if;
  end loop;

  if deleted_count = 0 then
    raise exception 'additional apartment fee group not found' using errcode = 'P0002';
  end if;

  insert into public.audit_logs (actor_id, action, target_type, metadata)
  values (
    auth.uid(),
    'APARTMENT_ADDITIONAL_FEE_GROUP_DELETED',
    'apartment_additional_fee_group',
    jsonb_build_object(
      'billing_month', target_billing_month,
      'label', btrim(target_label),
      'deleted_count', deleted_count,
      'apartment_ids', to_jsonb(target_apartment_ids)
    )
  );

  return jsonb_build_object(
    'billing_month', target_billing_month,
    'label', btrim(target_label),
    'deleted_count', deleted_count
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

  select coalesce(
           payment.amount,
           private.apartment_maintenance_amount(current_billing_month)
         ),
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
        coalesce(
          payment.amount,
          private.apartment_maintenance_amount(payment_period.billing_month)
        ) as base_amount,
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
revoke all on function public.admin_set_building_maintenance_fee(date, numeric)
  from public, anon;
revoke all on function public.admin_apply_apartment_additional_fee(date, text, numeric, uuid[])
  from public, anon;
revoke all on function public.admin_delete_apartment_additional_fee_group(date, text, uuid[])
  from public, anon;
revoke all on function public.resident_get_apartment_payment_history()
  from public, anon;

grant execute on function public.admin_get_apartment_payment_overview(date)
  to authenticated;
grant execute on function public.admin_set_apartment_payment(uuid, date, boolean)
  to authenticated;
grant execute on function public.admin_set_building_maintenance_fee(date, numeric)
  to authenticated;
grant execute on function public.admin_apply_apartment_additional_fee(date, text, numeric, uuid[])
  to authenticated;
grant execute on function public.admin_delete_apartment_additional_fee_group(date, text, uuid[])
  to authenticated;
grant execute on function public.resident_get_apartment_payment_history()
  to authenticated;
