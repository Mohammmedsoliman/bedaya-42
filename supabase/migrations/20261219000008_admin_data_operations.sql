create or replace function public.admin_create_apartment(
  input_unit_number text,
  input_description text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_apartment public.apartments%rowtype;
  normalized_unit text := btrim(input_unit_number);
  normalized_description text := nullif(btrim(input_description), '');
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;

  if normalized_unit is null
    or normalized_unit !~ '^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,30}[A-Za-z0-9])?$'
  then
    raise exception 'invalid apartment number' using errcode = '22023';
  end if;
  if normalized_description is not null and length(normalized_description) > 160 then
    raise exception 'apartment description is too long' using errcode = '22023';
  end if;

  insert into public.apartments (unit_number, description)
  values (normalized_unit, normalized_description)
  returning * into created_apartment;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    auth.uid(),
    'APARTMENT_CREATED',
    'apartment',
    created_apartment.id,
    jsonb_build_object('unit_number', created_apartment.unit_number)
  );

  return jsonb_build_object(
    'id', created_apartment.id,
    'unit_number', created_apartment.unit_number,
    'description', created_apartment.description,
    'status', created_apartment.status
  );
end;
$$;

create or replace function public.admin_set_apartment_status(
  target_apartment_id uuid,
  target_status text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  updated_apartment public.apartments%rowtype;
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;
  if target_status is null or target_status not in ('active', 'deactivated') then
    raise exception 'invalid apartment status' using errcode = '22023';
  end if;

  update public.apartments
  set status = target_status
  where id = target_apartment_id
  returning * into updated_apartment;

  if not found then
    raise exception 'apartment not found' using errcode = 'P0002';
  end if;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (
    auth.uid(),
    case when target_status = 'deactivated'
      then 'APARTMENT_DEACTIVATED'
      else 'APARTMENT_UPDATED'
    end,
    'apartment',
    updated_apartment.id,
    jsonb_build_object(
      'unit_number', updated_apartment.unit_number,
      'status', updated_apartment.status
    )
  );

  return jsonb_build_object(
    'id', updated_apartment.id,
    'unit_number', updated_apartment.unit_number,
    'status', updated_apartment.status
  );
end;
$$;

create or replace function public.admin_broadcast_notification(
  input_category text,
  input_target text,
  input_title text,
  input_body text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  notification_type text;
  recipient_count integer;
  normalized_title text := btrim(input_title);
  normalized_body text := btrim(input_body);
begin
  if not private.is_admin() then
    raise exception 'administrator permission required' using errcode = '42501';
  end if;
  if input_category is null or input_category not in ('maintenance', 'security', 'admin') then
    raise exception 'invalid notification category' using errcode = '22023';
  end if;
  if input_target is null or input_target not in ('all', 'active', 'blocked') then
    raise exception 'invalid notification target' using errcode = '22023';
  end if;
  if normalized_title is null or normalized_title = '' or length(normalized_title) > 120 then
    raise exception 'invalid notification title' using errcode = '22023';
  end if;
  if normalized_body is null or normalized_body = '' or length(normalized_body) > 2000 then
    raise exception 'invalid notification body' using errcode = '22023';
  end if;

  notification_type := case
    when input_category = 'security' then 'SECURITY_ALERT'
    else 'SYSTEM_ANNOUNCEMENT'
  end;

  insert into public.notifications (recipient_id, type, title, body, metadata)
  select
    m.user_id,
    notification_type,
    normalized_title,
    normalized_body,
    jsonb_build_object(
      'source', 'admin_broadcast',
      'category', input_category,
      'target', input_target
    )
  from public.apartment_members m
  join public.apartments a on a.id = m.apartment_id
  join public.profiles p on p.id = m.user_id
  where m.status = 'active'
    and p.status = 'active'
    and (
      input_target = 'all'
      or (input_target = 'active' and a.status = 'active')
      or (input_target = 'blocked' and a.status = 'deactivated')
    );

  get diagnostics recipient_count = row_count;

  if recipient_count > 0 then
    insert into public.audit_logs (actor_id, action, target_type, metadata)
    values (
      auth.uid(),
      'ADMIN_NOTIFICATION_BROADCAST',
      'notification_broadcast',
      jsonb_build_object(
        'category', input_category,
        'target', input_target,
        'title', normalized_title,
        'body', normalized_body,
        'recipient_count', recipient_count
      )
    );
  end if;

  return jsonb_build_object('recipient_count', recipient_count);
end;
$$;

revoke all on function public.admin_create_apartment(text, text) from public, anon;
revoke all on function public.admin_set_apartment_status(uuid, text) from public, anon;
revoke all on function public.admin_broadcast_notification(text, text, text, text) from public, anon;
grant execute on function public.admin_create_apartment(text, text) to authenticated;
grant execute on function public.admin_set_apartment_status(uuid, text) to authenticated;
grant execute on function public.admin_broadcast_notification(text, text, text, text) to authenticated;
