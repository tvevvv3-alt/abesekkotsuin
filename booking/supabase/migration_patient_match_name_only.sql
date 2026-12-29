-- 名寄せを「氏名のみ」に変更（電話は任意）。同姓同名がいない運用前提。
--  find_or_create_patient：氏名(スペース差は無視)が一致する既存患者を再利用、
--   無ければ新規登録（患者番号は最大番号+1・衝突時リトライ）。
--  book_appointment・問診/申込API はこの関数で患者を解決する。
--  Supabase の SQL Editor で1回実行（再実行しても安全）。
create or replace function public.find_or_create_patient(
  p_name       text,
  p_name_kana  text default null,
  p_birth_date date default null,
  p_phone      text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid;
  v_num text;
  v_key text := regexp_replace(coalesce(p_name, ''), '[[:space:]　]', '', 'g');
begin
  if length(v_key) > 0 then
    select id into v_id from patients
     where regexp_replace(coalesce(name, ''), '[[:space:]　]', '', 'g') = v_key
     order by created_at limit 1;
  end if;

  if v_id is not null then
    update patients set
      name_kana  = coalesce(nullif(trim(p_name_kana), ''), name_kana),
      birth_date = coalesce(p_birth_date, birth_date),
      phone      = coalesce(nullif(trim(p_phone), ''), phone)
    where id = v_id;
    return v_id;
  end if;

  loop
    select 'B' || lpad((coalesce(max((regexp_replace(patient_number, '[^0-9]', '', 'g'))::int), 0) + 1)::text, 5, '0')
      into v_num from patients where patient_number ~ '^B[0-9]+$';
    begin
      insert into patients (patient_number, name, name_kana, birth_date, phone)
      values (v_num, p_name, p_name_kana, p_birth_date, p_phone)
      returning id into v_id;
      return v_id;
    exception when unique_violation then
      -- 番号衝突なら取り直し
    end;
  end loop;
end; $$;
grant execute on function public.find_or_create_patient(text, text, date, text) to anon, authenticated;

create or replace function public.book_appointment(
  p_service_id uuid, p_staff_id uuid, p_date date, p_start_min int, p_name text,
  p_name_kana text default null, p_birth_date date default null, p_phone text default null,
  p_note text default null, p_source text default 'patient', p_idempotency_key uuid default null,
  p_after_hours boolean default false, p_parent_tsuden boolean default false
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_check jsonb; v_patient uuid; v_appt uuid; v_existing uuid; v_end int; v_cursor int;
  v_svc_name text; v_admin boolean := (p_source = 'admin');
  step record; v_eq_hc uuid; v_hc_used int; v_hc_cap int;
begin
  if p_idempotency_key is not null then
    select id into v_existing from appointments where idempotency_key = p_idempotency_key limit 1;
    if v_existing is not null then
      return jsonb_build_object('ok', true, 'appointment_id', v_existing, 'duplicate', true);
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_date::text, 0));

  v_check := check_booking_availability(
    p_service_id, p_staff_id, p_date, p_start_min, null, v_admin, v_admin or p_after_hours
  );
  if not (v_check->>'ok')::boolean then
    return jsonb_build_object('ok', false, 'reason', coalesce(v_check->>'reason', '予約不可'));
  end if;
  v_end := (v_check->>'end_min')::int;

  if p_parent_tsuden then
    select id into v_eq_hc from equipment where name = '全身通電' limit 1;
    if v_eq_hc is not null then
      select coalesce(sum(a.headcount), 0) into v_hc_used
      from appointment_steps a
      join appointments ap on ap.id = a.appointment_id and ap.status = 'booked'
      where a.equipment_id = v_eq_hc and a.date = p_date
        and a.start_min < p_start_min + 20 and a.end_min > p_start_min;
      select capacity into v_hc_cap from equipment where id = v_eq_hc;
      if v_hc_used + 1 > coalesce(v_hc_cap, 1) then
        return jsonb_build_object('ok', false, 'reason', 'denden_full');
      end if;
    end if;
  end if;

  -- 名寄せ＋登録（氏名のみ・電話は任意）
  v_patient := public.find_or_create_patient(p_name, p_name_kana, p_birth_date, p_phone);

  select name into v_svc_name from services where id = p_service_id;

  begin
    insert into appointments
      (patient_id, service_id, staff_id, date, start_min, end_min, status, source, note,
       patient_name, service_name, idempotency_key)
    values
      (v_patient, p_service_id, p_staff_id, p_date, p_start_min, v_end, 'booked', p_source, p_note,
       p_name, v_svc_name, p_idempotency_key)
    returning id into v_appt;
  exception when unique_violation then
    if p_idempotency_key is not null then
      select id into v_existing from appointments where idempotency_key = p_idempotency_key limit 1;
      if v_existing is not null then
        return jsonb_build_object('ok', true, 'appointment_id', v_existing, 'duplicate', true);
      end if;
    end if;
    return jsonb_build_object('ok', false, 'reason', 'slot_taken');
  end;

  v_cursor := p_start_min;
  for step in select * from service_steps where service_id = p_service_id order by step_order loop
    insert into appointment_steps
      (appointment_id, step_order, name, date, start_min, end_min,
       uses_staff, staff_id, equipment_id, service_id, headcount)
    values
      (v_appt, step.step_order, step.name, p_date, v_cursor, v_cursor + step.duration_min,
       step.uses_staff, case when step.uses_staff then p_staff_id else null end,
       step.equipment_id, p_service_id, step.headcount);
    v_cursor := v_cursor + step.duration_min;
  end loop;

  if p_parent_tsuden and v_eq_hc is not null then
    insert into appointment_steps
      (appointment_id, step_order, name, date, start_min, end_min,
       uses_staff, staff_id, equipment_id, service_id, headcount)
    values
      (v_appt, 99, '全身通電(保護者)', p_date, p_start_min, p_start_min + 20,
       false, null, v_eq_hc, p_service_id, 1);
  end if;

  return jsonb_build_object('ok', true, 'appointment_id', v_appt, 'patient_id', v_patient);
end; $$;
grant execute on function public.book_appointment(uuid, uuid, date, int, text, text, date, text, text, text, uuid, boolean, boolean) to anon, authenticated;

notify pgrst, 'reload schema';
