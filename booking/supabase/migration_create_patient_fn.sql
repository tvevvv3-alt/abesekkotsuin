-- 患者の新規登録を安全化する共通関数。
--  患者番号(Bxxxxx)は「件数+1」だと、患者を削除して歯抜けになったとき既存番号と
--  衝突して "patients_patient_number_key" 違反になる。最大番号+1で採番し、
--  万一の同時採番の衝突時は番号を取り直して再試行する。
--  画面・APIの新規登録はこの関数を使う（book_appointment も同じ方式）。
--  Supabase の SQL Editor で1回実行（再実行しても安全）。
create or replace function public.create_patient(
  p_name       text,
  p_name_kana  text default null,
  p_birth_date date default null,
  p_phone      text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_num text;
  v_id  uuid;
begin
  loop
    select 'B' || lpad((coalesce(max((regexp_replace(patient_number, '[^0-9]', '', 'g'))::int), 0) + 1)::text, 5, '0')
      into v_num
      from patients
      where patient_number ~ '^B[0-9]+$';
    begin
      insert into patients (patient_number, name, name_kana, birth_date, phone)
      values (v_num, p_name, p_name_kana, p_birth_date, p_phone)
      returning id into v_id;
      return v_id;
    exception when unique_violation then
      -- 衝突したら最大値+1で取り直し
    end;
  end loop;
end; $$;

grant execute on function public.create_patient(text, text, date, text) to anon, authenticated;

notify pgrst, 'reload schema';
