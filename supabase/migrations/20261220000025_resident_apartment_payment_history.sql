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

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'billing_month', payment_month.billing_month,
        'amount', payment_month.amount,
        'is_paid', payment_month.is_paid,
        'paid_at', payment_month.paid_at
      )
      order by payment_month.billing_month desc
    ),
    '[]'::jsonb
  )
    into payment_history
  from (
    select current_billing_month as billing_month,
           current_amount as amount,
           current_is_paid as is_paid,
           current_paid_at as paid_at
    union all
    select previous_payment.billing_month,
           previous_payment.amount,
           previous_payment.is_paid,
           previous_payment.paid_at
    from (
      select payment.billing_month,
             payment.amount,
             payment.is_paid,
             payment.paid_at
      from private.apartment_fee_payments payment
      where payment.apartment_id = resident_apartment_id
        and payment.billing_month < current_billing_month
      order by payment.billing_month desc
      limit 11
    ) previous_payment
  ) payment_month;

  return jsonb_build_object(
    'unit_number', resident_unit_number,
    'billing_month', current_billing_month,
    'monthly_fee', current_amount,
    'is_paid', current_is_paid,
    'paid_at', current_paid_at,
    'history', payment_history
  );
end;
$$;

revoke all on function public.resident_get_apartment_payment_history()
  from public, anon;
grant execute on function public.resident_get_apartment_payment_history()
  to authenticated;
