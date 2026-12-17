// Supabase からの読み込みヘルパー（患者予約・管理画面 共通）
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  AppointmentStep,
  BookingWindow,
  BusinessHours,
  CalendarNote,
  Closure,
  Equipment,
  Opening,
  ServicePrice,
  ServiceWithSteps,
  Settings,
  Staff,
  StaffSchedule,
} from "./types";

// 営業時間の既定（月〜土 10:00-13:00 / 16:00-20:30、日曜休み）
function defaultBusinessHours(): BusinessHours[] {
  return [0, 1, 2, 3, 4, 5, 6].map((wd) =>
    wd === 0
      ? { weekday: 0, is_open: false, seg1_start: null, seg1_end: null, seg2_start: null, seg2_end: null }
      : { weekday: wd, is_open: true, seg1_start: 600, seg1_end: 780, seg2_start: 960, seg2_end: 1230 }
  );
}

// 営業時間の基本形（未設定・テーブル未作成なら既定を返す）
export async function loadBusinessHours(sb: SupabaseClient): Promise<BusinessHours[]> {
  const { data, error } = await sb.from("business_hours").select("*").order("weekday");
  // テーブル未作成（マイグレーション前）でも画面が落ちないよう既定へフォールバック
  if (error || !data || data.length === 0) return defaultBusinessHours();
  // 欠けている曜日は既定で補完
  const base = defaultBusinessHours();
  const byWd = new Map(data.map((r: BusinessHours) => [r.weekday, r]));
  return base.map((d) => (byWd.get(d.weekday) as BusinessHours) ?? d);
}

export async function loadServices(
  sb: SupabaseClient
): Promise<ServiceWithSteps[]> {
  const { data, error } = await sb
    .from("services")
    .select("*, steps:service_steps(*)")
    .eq("active", true)
    .order("sort_order");
  if (error) throw error;
  return (data ?? []).map((s: ServiceWithSteps) => ({
    ...s,
    steps: [...(s.steps ?? [])].sort((a, b) => a.step_order - b.step_order),
  }));
}

// 管理のメニュー管理用：非公開も含めた全件
export async function loadAllServices(
  sb: SupabaseClient
): Promise<ServiceWithSteps[]> {
  const { data, error } = await sb
    .from("services")
    .select("*, steps:service_steps(*)")
    .order("sort_order");
  if (error) throw error;
  return (data ?? []).map((s: ServiceWithSteps) => ({
    ...s,
    steps: [...(s.steps ?? [])].sort((a, b) => a.step_order - b.step_order),
  }));
}

export async function loadStaff(
  sb: SupabaseClient,
  bookableOnly = true
): Promise<Staff[]> {
  let q = sb.from("staff").select("*").eq("active", true).order("sort_order");
  if (bookableOnly) q = q.eq("bookable", true);
  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

// 管理画面のスタッフ管理用：非表示・退職も含めた全件
export async function loadAllStaff(sb: SupabaseClient): Promise<Staff[]> {
  const { data, error } = await sb
    .from("staff")
    .select("*")
    .order("sort_order");
  if (error) throw error;
  return data ?? [];
}

// スタッフ×メニュー 対応表
export async function loadStaffServices(
  sb: SupabaseClient
): Promise<{ staff_id: string; service_id: string }[]> {
  const { data, error } = await sb.from("staff_services").select("staff_id, service_id");
  if (error) throw error;
  return data ?? [];
}

// 料金（スタッフ別・初診/再診）
export async function loadServicePrices(sb: SupabaseClient): Promise<ServicePrice[]> {
  const { data, error } = await sb.from("service_prices").select("*");
  if (error) throw error;
  return data ?? [];
}

// 予約 基本設定（1行。無ければ既定値）
export async function loadSettings(sb: SupabaseClient): Promise<Settings> {
  const { data } = await sb.from("settings").select("*").eq("id", 1).maybeSingle();
  const defaults: Settings = {
    id: 1,
    slot_unit: 30,
    same_day_ok: true,
    last_accept_min: null,
    ah_last_end_min: 1320, // 時間外は既定22:00まで（終了がこれを超える枠は出さない）
    cancel_deadline_hours: 0,
    change_deadline_hours: 0,
    autofill: true,
    recheck_on_book: true,
    board_start_min: 600,
    board_end_min: 1320,
    logo_url: null,
    clinics: null,
    confirm_text: null,
    cancel_text: null,
    questionnaire_url: null,
    questionnaire_admin_url: null,
    questionnaire_text: null,
    questionnaire_auto: false,
    questionnaire_inapp: false,
    questionnaire_gap_days: 60,
    class_application_url: null,
    class_application_text: null,
    class_application_auto: false,
    class_application_inapp: false,
    remind_eve_enabled: true,
    remind_eve_hour: 18,
    remind_eve_text: null,
    remind_morning_enabled: true,
    remind_morning_hour: 9,
    remind_morning_text: null,
    class_done_text: null,
    personal_done_text: null,
    line_oa_url: null,
    notice_ibaraki: null,
    notice_kawanishi: null,
    questionnaire_schema: null,
    application_schema: null,
  };
  if (!data) return defaults;
  // 移行前で列が無い場合も既定で補完
  return {
    ...defaults,
    ...data,
    board_start_min: data.board_start_min ?? defaults.board_start_min,
    board_end_min: data.board_end_min ?? defaults.board_end_min,
    logo_url: data.logo_url ?? null,
    clinics: data.clinics ?? null,
    confirm_text: data.confirm_text ?? null,
    cancel_text: data.cancel_text ?? null,
    questionnaire_url: data.questionnaire_url ?? null,
    questionnaire_admin_url: data.questionnaire_admin_url ?? null,
    questionnaire_text: data.questionnaire_text ?? null,
    questionnaire_auto: data.questionnaire_auto ?? false,
    questionnaire_inapp: data.questionnaire_inapp ?? false,
    questionnaire_gap_days: data.questionnaire_gap_days ?? 60,
    class_application_url: data.class_application_url ?? null,
    class_application_text: data.class_application_text ?? null,
    class_application_auto: data.class_application_auto ?? false,
    class_application_inapp: data.class_application_inapp ?? false,
    remind_eve_enabled: data.remind_eve_enabled ?? true,
    remind_eve_hour: data.remind_eve_hour ?? 18,
    remind_eve_text: data.remind_eve_text ?? null,
    remind_morning_enabled: data.remind_morning_enabled ?? true,
    remind_morning_hour: data.remind_morning_hour ?? 9,
    remind_morning_text: data.remind_morning_text ?? null,
    class_done_text: data.class_done_text ?? null,
    personal_done_text: data.personal_done_text ?? null,
    line_oa_url: data.line_oa_url ?? null,
    notice_ibaraki: data.notice_ibaraki ?? null,
    notice_kawanishi: data.notice_kawanishi ?? null,
    questionnaire_schema: data.questionnaire_schema ?? null,
    application_schema: data.application_schema ?? null,
  };
}

// 予約公開設定（月別）
export async function loadBookingWindows(
  sb: SupabaseClient
): Promise<BookingWindow[]> {
  const { data, error } = await sb
    .from("booking_windows")
    .select("*")
    .order("year_month");
  if (error) throw error;
  return data ?? [];
}

export async function loadEquipment(sb: SupabaseClient): Promise<Equipment[]> {
  const { data, error } = await sb
    .from("equipment")
    .select("*")
    .order("sort_order");
  if (error) throw error;
  return data ?? [];
}

export async function loadSchedules(
  sb: SupabaseClient,
  staffId?: string
): Promise<StaffSchedule[]> {
  let q = sb.from("staff_schedules").select("*");
  if (staffId) q = q.eq("staff_id", staffId);
  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

export async function loadClosures(
  sb: SupabaseClient,
  dates: string[]
): Promise<Closure[]> {
  if (dates.length === 0) return [];
  const { data, error } = await sb
    .from("closures")
    .select("*")
    .in("date", dates);
  if (error) throw error;
  return data ?? [];
}

// 臨時の予約可能枠（昼休み開放など）。テーブル未作成でも落ちないよう空配列へ。
export async function loadOpenings(
  sb: SupabaseClient,
  dates: string[]
): Promise<Opening[]> {
  if (dates.length === 0) return [];
  const { data, error } = await sb.from("openings").select("*").in("date", dates);
  if (error || !data) return [];
  return data;
}

// カレンダーの自由メモ（受付シフト・zoom等）。テーブル未作成でも落ちない。
export async function loadCalendarNotes(
  sb: SupabaseClient,
  dates: string[]
): Promise<CalendarNote[]> {
  if (dates.length === 0) return [];
  // 表示範囲と重なるメモを取得（複数日メモ＝end_date が範囲にかかるものも含む）
  const min = dates.reduce((a, b) => (a < b ? a : b));
  const max = dates.reduce((a, b) => (a > b ? a : b));
  const { data, error } = await sb
    .from("calendar_notes")
    .select("*")
    .lte("date", max)
    .or(`end_date.gte.${min},date.gte.${min}`);
  if (error || !data) return [];
  return data;
}

export async function loadAppointmentSteps(
  sb: SupabaseClient,
  dates: string[]
): Promise<AppointmentStep[]> {
  if (dates.length === 0) return [];
  const { data, error } = await sb
    .from("appointment_steps")
    .select("*")
    .in("date", dates);
  if (error) throw error;
  return data ?? [];
}
