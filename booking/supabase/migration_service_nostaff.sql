-- =====================================================================
--  担当不要メニュー（capacity=1・担当者を使わない工程のみ）対応
--
--  背景：通常メニュー(capacity=1)の予約判定は「指定担当の勤務時間内か」を
--        必ず見るため、担当なし(p_staff_id = null)では必ず弾かれていた。
--  変更：capacity=1 でも p_staff_id が null のときは「いずれかの担当が勤務
--        している時間（＝営業時間）」で判定する分岐を追加。
--        ※ 既存の予約（capacity=1 は常に担当を指定）には一切影響しない。
--        ※ 機器(全身通電など)の同時利用判定・休診・重複はこれまで通り。
--
--  check_booking_availability を現行(room_exclusion版)と同一内容で再作成し、
--  「③ 勤務時間内」ブロックにのみ担当なし分岐を足している。
-- =====================================================================
create or replace function public.check_booking_availability(
  p_service_id uuid,
  p_staff_id   uuid,
  p_date       date,
  p_start_min  int,
  p_exclude_appointment_id uuid default null,
  p_ignore_closures boolean default false,
  p_ignore_hours boolean default false
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_dow    int := extract(dow from p_date);
  v_cursor int := p_start_min;
  v_end    int;
  step     record;
  s_start  int;
  s_end    int;
  v_used   int;
  v_cap    int;
  v_ok     boolean;
  v_capacity int;
  v_after_hours boolean;
  v_personal boolean;
  v_opening_only boolean;
  v_bh     record;
begin
  if not exists (select 1 from service_steps where service_id = p_service_id) then
    return jsonb_build_object('ok', false, 'reason', 'メニューに工程がありません');
  end if;

  select p_start_min + coalesce(sum(duration_min), 0)
    into v_end
    from service_steps where service_id = p_service_id;

  select capacity, coalesce(after_hours, false), coalesce(personal, false), coalesce(opening_only, false)
    into v_capacity, v_after_hours, v_personal, v_opening_only
    from services where id = p_service_id;

  -- ===== 解放日だけ営業（川西院など）=====
  if v_opening_only then
    if not p_ignore_hours and not exists (
      select 1 from openings o
       where o.service_id = p_service_id and o.date = p_date
         and o.start_min <= p_start_min and o.end_min >= v_end
    ) then
      return jsonb_build_object('ok', false, 'reason', '休診');
    end if;
    if not p_ignore_closures and exists (
      select 1 from closures c
       where c.date = p_date and c.service_id = p_service_id
         and (c.start_min is null or (c.start_min < v_end and c.end_min > p_start_min))
    ) then
      return jsonb_build_object('ok', false, 'reason', '休診');
    end if;
    if exists (
      select 1 from appointments ap
      where ap.service_id = p_service_id and ap.status = 'booked' and ap.date = p_date
        and ap.start_min < v_end and ap.end_min > p_start_min
        and (p_exclude_appointment_id is null or ap."id" != p_exclude_appointment_id)
    ) then
      return jsonb_build_object('ok', false, 'reason', '満');
    end if;
    return jsonb_build_object('ok', true, 'end_min', v_end);
  end if;

  -- ===== 定員制クラス（体幹教室など capacity>1）=====
  if coalesce(v_capacity, 1) > 1 then
    if not p_ignore_hours and not exists (
      select 1 from staff_schedules
       where weekday = v_dow and start_min <= p_start_min and end_min >= v_end
    ) and not exists (
      select 1 from openings o
       where o.service_id = p_service_id and o.date = p_date
         and o.start_min <= p_start_min and o.end_min > p_start_min
    ) then
      return jsonb_build_object('ok', false, 'reason', '営業時間外');
    end if;
    if not p_ignore_closures and exists (
      select 1 from closures c
       where c.date = p_date
         and ((c.staff_id is null and c.service_id is null) or c.service_id = p_service_id)
         and (c.start_min is null or (c.start_min < v_end and c.end_min > p_start_min))
    ) then
      return jsonb_build_object('ok', false, 'reason', '休診');
    end if;
    if exists (
      select 1 from appointments ap
      join services sv on sv.id = ap.service_id
      where ap.status = 'booked' and ap.date = p_date
        and sv.personal = true
        and ap.start_min < v_end and ap.end_min > p_start_min
        and (p_exclude_appointment_id is null or ap."id" != p_exclude_appointment_id)
    ) then
      return jsonb_build_object('ok', false, 'reason', '部屋が使用中（パーソナル）');
    end if;
    select count(*) into v_used
      from appointments ap
     where ap.service_id = p_service_id and ap.status = 'booked'
       and ap.date = p_date
       and ap.start_min < v_end and ap.end_min > p_start_min
       and (p_exclude_appointment_id is null or ap."id" != p_exclude_appointment_id);
    if v_used >= v_capacity then
      return jsonb_build_object('ok', false, 'reason', '満', 'used', v_used, 'capacity', v_capacity);
    end if;
    return jsonb_build_object('ok', true, 'end_min', v_end, 'used', v_used, 'capacity', v_capacity);
  end if;

  -- ===== 通常メニュー（capacity=1）=====
  -- ★パーソナルは「医院の営業時間内」のみ（時間外は不可）。管理者(p_ignore_hours)は除外。
  if v_personal and not p_ignore_hours then
    select * into v_bh from business_hours where weekday = v_dow;
    if v_bh is null or not coalesce(v_bh.is_open, false) or not (
      (v_bh.seg1_start is not null and v_bh.seg1_end is not null
        and v_bh.seg1_start <= p_start_min and v_bh.seg1_end >= v_end)
      or (v_bh.seg2_start is not null and v_bh.seg2_end is not null
        and v_bh.seg2_start <= p_start_min and v_bh.seg2_end >= v_end)
    ) then
      return jsonb_build_object('ok', false, 'reason', '営業時間外');
    end if;
  end if;

  -- ★部屋排他：パーソナル予約は、同時刻に「パーソナル or 体幹教室」があれば不可（部屋1枠）
  if v_personal then
    if exists (
      select 1 from appointments ap
      join services sv on sv.id = ap.service_id
      where ap.status = 'booked' and ap.date = p_date
        and (sv.personal = true or coalesce(sv.capacity, 1) > 1)
        and ap.start_min < v_end and ap.end_min > p_start_min
        and (p_exclude_appointment_id is null or ap."id" != p_exclude_appointment_id)
    ) then
      return jsonb_build_object('ok', false, 'reason', '部屋が使用中');
    end if;
  end if;

  -- ③ 勤務時間内（p_ignore_hours=true のとき＝管理者はスキップ）
  if not p_ignore_hours then
    if v_after_hours then
      if p_staff_id is null then
        -- 担当不要の時間外：いずれかの担当がその曜日に勤務していればOK
        if not exists (select 1 from staff_schedules where weekday = v_dow) then
          return jsonb_build_object('ok', false, 'reason', '休診');
        end if;
      elsif not exists (
        select 1 from staff_schedules where staff_id = p_staff_id and weekday = v_dow
      ) then
        return jsonb_build_object('ok', false, 'reason', '休診');
      end if;
    elsif p_staff_id is null then
      -- ★担当不要メニュー：いずれかの担当が勤務している時間（＝営業時間）内ならOK
      select exists (
        select 1 from staff_schedules
         where weekday = v_dow
           and start_min <= p_start_min and end_min >= v_end
      ) into v_ok;
      if not v_ok then
        return jsonb_build_object('ok', false, 'reason', '営業時間外');
      end if;
    else
      select (exists (
        select 1 from staff_schedules
         where staff_id = p_staff_id and weekday = v_dow
           and start_min <= p_start_min and end_min >= v_end
      ) or exists (
        select 1 from openings o
         where o.staff_id = p_staff_id and o.date = p_date
           and o.start_min <= p_start_min and o.end_min >= v_end
      )) into v_ok;
      if not v_ok then
        return jsonb_build_object('ok', false, 'reason', '勤務時間外');
      end if;
    end if;
  end if;

  -- ④ 院全体休診（終日/時間帯）は予約全体をブロック
  if not p_ignore_closures and exists (
    select 1 from closures c
     where c.date = p_date
       and c.service_id is null
       and c.staff_id is null
       and (
         (c.start_min is null)
         or (c.start_min < v_end and c.end_min > p_start_min)
       )
  ) then
    return jsonb_build_object('ok', false, 'reason', '休診');
  end if;

  -- 工程ごとに担当者/機器の空きを判定
  for step in
    select * from service_steps where service_id = p_service_id order by step_order
  loop
    s_start := v_cursor;
    s_end   := v_cursor + step.duration_min;

    if step.uses_staff then
      if not p_ignore_closures and exists (
        select 1 from closures c
         where c.date = p_date
           and c.service_id is null
           and c.staff_id = p_staff_id
           and ((c.start_min is null) or (c.start_min < s_end and c.end_min > s_start))
      ) then
        return jsonb_build_object('ok', false, 'reason', '休診');
      end if;
      if exists (
        select 1 from appointment_steps a
        join appointments ap on ap."id" = a.appointment_id and ap.status = 'booked'
        where a.uses_staff
          and a.staff_id = p_staff_id
          and a.date = p_date
          and a.start_min < s_end and a.end_min > s_start
          and (p_exclude_appointment_id is null or a.appointment_id != p_exclude_appointment_id)
      ) then
        return jsonb_build_object('ok', false, 'reason', '担当者の空きなし', 'step', step.name);
      end if;
    end if;

    if step.equipment_id is not null then
      select coalesce(sum(a.headcount), 0) into v_used
      from appointment_steps a
      join appointments ap on ap."id" = a.appointment_id and ap.status = 'booked'
      where a.equipment_id = step.equipment_id
        and a.date = p_date
        and a.start_min < s_end and a.end_min > s_start
        and (p_exclude_appointment_id is null or a.appointment_id != p_exclude_appointment_id);
      select capacity into v_cap from equipment where id = step.equipment_id;
      if v_used + step.headcount > coalesce(v_cap, 1) then
        return jsonb_build_object('ok', false, 'reason', '機器の空きなし', 'step', step.name);
      end if;
    end if;

    v_cursor := s_end;
  end loop;

  return jsonb_build_object('ok', true, 'end_min', v_end);
end; $$;

grant execute on function public.check_booking_availability(uuid, uuid, date, int, uuid, boolean, boolean) to anon, authenticated;
