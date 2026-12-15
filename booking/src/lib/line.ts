// LINE Messaging API 連携ヘルパー（サーバー専用）
// 送信・メッセージ文面・日時整形をまとめる。
import type { SupabaseClient } from "@supabase/supabase-js";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

// Messaging API（プッシュ送信）が使えるか
export function lineMessagingConfigured(): boolean {
  return Boolean(process.env.LINE_CHANNEL_ACCESS_TOKEN);
}

// LINEログイン（本人とのひも付け）が使えるか
export function lineLoginConfigured(): boolean {
  return Boolean(
    process.env.LINE_LOGIN_CHANNEL_ID && process.env.LINE_LOGIN_CHANNEL_SECRET
  );
}

// LIFFのid_tokenを検証し、本人のLINEユーザーID(sub)を返す。失敗時null。
export async function verifyLineUser(idToken: string): Promise<string | null> {
  const clientId = process.env.LINE_LOGIN_CHANNEL_ID;
  if (!clientId || !idToken) return null;
  try {
    const vr = await fetch("https://api.line.me/oauth2/v2.1/verify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id_token: idToken, client_id: clientId }),
    });
    if (!vr.ok) return null;
    const claims = (await vr.json()) as { sub?: string };
    return claims.sub || null;
  } catch {
    return null;
  }
}

// "YYYY-MM-DD" + 分 → "7/23（木）10:00"
export function fmtDateTime(dateStr: string, startMin: number): string {
  const [y, m, d] = dateStr.split("-").map((n) => parseInt(n, 10));
  const dow = new Date(y, m - 1, d).getDay();
  const hh = Math.floor(startMin / 60);
  const mm = startMin % 60;
  return `${m}/${d}（${WEEKDAYS[dow]}）${hh}:${String(mm).padStart(2, "0")}`;
}

export interface ApptInfo {
  clinicName: string;
  serviceName: string;
  dateTime: string; // fmtDateTime 済み
  staffName?: string | null;
  option?: string | null; // 追加オプション（例：全身通電20分（保護者）＋¥1,500）
  visitTime: string; // "10:00"
  startMin?: number; // 開始時刻（分）。20:30以降は時間外予約の注記を付ける
  patientName?: string | null; // 予約者名（{名前}タグ用）
}

// これ以降の予約は「時間外予約」扱い（20:30＝1230分）
const AFTER_HOURS_MIN = 20 * 60 + 30;

const CLINIC_LABEL = "阿部接骨院 / Total Recoverytation Abe";

// 差し込みタグ付きの既定テンプレート（管理画面で上書き可能）
export const DEFAULT_CONFIRM_TEXT = [
  "【ご予約ありがとうございます】",
  "",
  "{名前}様",
  "",
  "■院　　：{院}",
  "■メニュー：{メニュー}",
  "■日時　：{日時}",
  "■担当　：{担当}",
  "",
  "ご来院お待ちしております。",
  `― ${CLINIC_LABEL}`,
].join("\n");

export const DEFAULT_EVE_TEXT = [
  "【明日のご予約のお知らせ】",
  "",
  "■院　　：{院}",
  "■メニュー：{メニュー}",
  "■日時　：{日時}",
  "■担当　：{担当}",
  "",
  "ご来院時刻は {来院時刻} です。",
  "ご来院お待ちしております。",
  `― ${CLINIC_LABEL}`,
].join("\n");

export const DEFAULT_MORNING_TEXT = DEFAULT_EVE_TEXT.replace(
  "【明日のご予約のお知らせ】",
  "【本日のご予約のお知らせ】"
);

// キャンセル完了メッセージの既定テンプレート（管理画面で上書き可能）
export const DEFAULT_CANCEL_TEXT = [
  "【キャンセル完了】",
  "",
  "■院　　：{院}",
  "■メニュー：{メニュー}",
  "■日時　：{日時}",
  "■担当　：{担当}",
  "",
  "ご予約をキャンセルしました。",
  "またのご利用をお待ちしております。",
  `― ${CLINIC_LABEL}`,
].join("\n");

// 体幹教室「終了」時に送るお礼メッセージの既定テンプレート（管理画面で上書き可能）
export const DEFAULT_CLASS_DONE_TEXT = [
  "本日は体幹教室へのご参加ありがとうございました！（{来場日}）",
  "今月 {回数}回目・{残り}",
  "",
  "またのお越しをお待ちしております。",
  "次回のご予約はこちら↓",
  "{予約URL}",
].join("\n");

// 体幹教室の終了メッセージにタグを差し込む
// {名前}=患者名 / {予約URL}=予約リンク / {来場日}=M月D日 / {回数}=今月何回目 / {残り}=あとN回 or フリーパス
export function renderClassDone(
  tpl: string,
  vals: {
    name?: string | null;
    url: string;
    visitDate?: string;
    nth?: number;
    remaining?: string;
  }
): string {
  const out = tpl
    .split("{名前}").join((vals.name ?? "").trim())
    .split("{予約URL}").join(vals.url)
    .split("{来場日}").join(vals.visitDate ?? "")
    .split("{回数}").join(vals.nth != null ? String(vals.nth) : "")
    .split("{残り}").join(vals.remaining ?? "");
  // {残り}が空（フリーパス等）で行末に区切り（・／、や全角空白）が残ったら除去。
  // 半角スラッシュはURL保護のため残す。
  return out
    .split("\n")
    .map((line) => line.replace(/[　・･／、][ 　]*$/u, "").replace(/[ 　]+$/u, ""))
    .join("\n");
}

export const DEFAULT_PERSONAL_DONE_TEXT = [
  "本日はパーソナルトレーニングお疲れさまでした！",
  "回数券の残りは {残り} です。",
  "",
  "次回のご予約はこちら↓",
  "{予約URL}",
].join("\n");

// パーソナルの終了メッセージにタグを差し込む
// {名前}=患者名 / {予約URL}=予約リンク / {残り}=あとN回
export function renderPersonalDone(
  tpl: string,
  vals: { name?: string | null; url: string; remaining?: string }
): string {
  const out = tpl
    .split("{名前}").join((vals.name ?? "").trim())
    .split("{予約URL}").join(vals.url)
    .split("{残り}").join(vals.remaining ?? "");
  return out
    .split("\n")
    .map((line) => line.replace(/[　・･／、][ 　]*$/u, "").replace(/[ 　]+$/u, ""))
    .join("\n");
}

// 問診票・申込書のLINE本文（設定で編集可）。{URL} の位置にリンクが入る。
export const DEFAULT_QUESTIONNAIRE_TEXT = [
  "【問診票のお願い】",
  "ご来院前に、下記より問診票のご記入をお願いいたします。",
  "{URL}",
].join("\n");

export const DEFAULT_APPLICATION_TEXT = [
  "【体幹教室 申込書のお願い】",
  "下記より体幹教室の申込書のご記入をお願いいたします。",
  "{URL}",
].join("\n");

// リンク系メッセージ：本文の {URL} をリンクに置換。{URL} が無ければ末尾に付与。
export function renderLinkMessage(tpl: string, url: string): string {
  const t = (tpl || "").trim();
  if (!t) return url;
  return t.includes("{URL}") ? t.split("{URL}").join(url) : `${t}\n${url}`;
}

// テンプレートに予約情報を差し込む。値が空の「ラベル：」行は自動で消す。
export function renderMessage(tpl: string, i: ApptInfo): string {
  // 20:30以降の予約はメニュー名に「（時間外予約）」を付ける
  const menuText = (i.startMin != null && i.startMin >= AFTER_HOURS_MIN)
    ? `${i.serviceName}（時間外予約）`
    : i.serviceName;
  let out = tpl
    .split("{名前}").join((i.patientName ?? "").trim())
    .split("{院}").join(i.clinicName)
    .split("{メニュー}").join(menuText)
    .split("{日時}").join(i.dateTime)
    .split("{担当}").join(i.staffName || "")
    .split("{来院時刻}").join(i.visitTime);
  // オプション行：{オプション}があればそこ、無ければ「■メニュー：」行の直後に挿入
  const optLine = i.option && i.option.trim() ? `■オプション：${i.option.trim()}` : "";
  if (out.includes("{オプション}")) {
    out = out.split("{オプション}").join(optLine);
  } else if (optLine) {
    const lines = out.split("\n");
    const mi = lines.findIndex((l) => l.includes("メニュー"));
    if (mi >= 0) lines.splice(mi + 1, 0, optLine);
    else lines.push(optLine);
    out = lines.join("\n");
  }
  // 「■担当　：」のように値が空になったラベル行・空の{オプション}行・名前が空の「様」だけの行を削除
  return out
    .split("\n")
    .filter((line) => !/^[^：\n]*：\s*$/.test(line))
    .filter((line) => !/^(様|さん|さま)\s*$/.test(line.trim()))
    .join("\n");
}

// 確認テンプレに {名前} が無ければ、見出し【…】の直後に「{名前}様」を差し込む。
export function withNameLine(tpl: string): string {
  const t = tpl || "";
  if (t.includes("{名前}")) return t;
  const lines = t.split("\n");
  const headIdx = lines.findIndex((l) => /^【.*】/.test(l.trim()));
  const insertAt = headIdx >= 0 ? headIdx + 1 : 0;
  lines.splice(insertAt, 0, "", "{名前}様");
  return lines.join("\n");
}

export function buildConfirmText(i: ApptInfo): string {
  return renderMessage(withNameLine(DEFAULT_CONFIRM_TEXT), i);
}

// キャンセル完了メッセージ（tpl未指定なら既定）
export function buildCancelText(i: ApptInfo, tpl?: string | null): string {
  return renderMessage(tpl?.trim() || DEFAULT_CANCEL_TEXT, i);
}

export function buildReminderText(i: ApptInfo, when: "eve" | "morning"): string {
  return renderMessage(when === "eve" ? DEFAULT_EVE_TEXT : DEFAULT_MORNING_TEXT, i);
}

// 予約行から、メッセージ組み立てに必要な情報を集める。
// clinicsMap を渡すと settings の再取得を省ける（cron のループ用）。
export interface ApptRow {
  service_id: string | null;
  staff_id: string | null;
  date: string;
  start_min: number;
  service_name: string | null;
  note?: string | null;
  patient_name?: string | null;
}

// 予約メモから患者向けのオプション表記を作る（保護者・全身通電など）
function optionFromNote(note: string | null | undefined): string | null {
  const n = (note || "").trim();
  if (!n) return null;
  if (/全身通電/.test(n) && /保護者/.test(n)) return "全身通電20分（保護者）＋¥1,500";
  return null;
}
type ClinicsMap =
  | { ibaraki?: { name?: string }; kawanishi?: { name?: string } }
  | null;

export async function buildApptInfo(
  admin: SupabaseClient,
  a: ApptRow,
  clinicsMap?: ClinicsMap
): Promise<ApptInfo> {
  let serviceName = a.service_name || "ご予約";
  let category = "";
  if (a.service_id) {
    const { data } = await admin
      .from("services")
      .select("name, patient_name, category")
      .eq("id", a.service_id)
      .maybeSingle();
    if (data) {
      serviceName = data.patient_name || data.name || serviceName;
      category = data.category || "";
    }
  }
  let staffName: string | null = null;
  if (a.staff_id) {
    const { data } = await admin
      .from("staff")
      .select("name, display_name")
      .eq("id", a.staff_id)
      .maybeSingle();
    if (data) staffName = data.display_name || data.name || null;
  }
  let clinics = clinicsMap;
  if (clinics === undefined) {
    const { data } = await admin
      .from("settings")
      .select("clinics")
      .eq("id", 1)
      .maybeSingle();
    clinics = (data?.clinics as ClinicsMap) ?? null;
  }
  const isKawa = category === "川西整体院";
  const defName = isKawa ? "川西整体院" : "茨木本院";
  const clinicName =
    (isKawa ? clinics?.kawanishi?.name : clinics?.ibaraki?.name)?.trim() ||
    defName;
  const hh = Math.floor(a.start_min / 60);
  const mm = a.start_min % 60;
  return {
    clinicName,
    serviceName,
    dateTime: fmtDateTime(a.date, a.start_min),
    staffName,
    option: optionFromNote(a.note),
    visitTime: `${hh}:${String(mm).padStart(2, "0")}`,
    startMin: a.start_min,
    patientName: a.patient_name ?? null,
  };
}

// 送信先の line_user_id を解決する。
// この予約が未連携(null)でも、同じ患者の他予約にLINE連携があればそれを使う。
// （体幹教室などで、予約時の自動連携がこけた回だけ line_user_id が空になり
//   「終了通知が送れない／遅れる」問題への対策。見つかったら書き戻して次回以降は直送。）
export async function resolveLineUserId(
  admin: SupabaseClient,
  appt: {
    id: string;
    line_user_id: string | null;
    patient_id?: string | null;
    patient_name?: string | null;
  }
): Promise<string | null> {
  if (appt.line_user_id) return appt.line_user_id;
  let found: string | null = null;
  if (appt.patient_id) {
    const { data } = await admin
      .from("appointments")
      .select("line_user_id")
      .eq("patient_id", appt.patient_id)
      .not("line_user_id", "is", null)
      .order("date", { ascending: false })
      .limit(1);
    found = (data?.[0]?.line_user_id as string | null) ?? null;
  }
  if (!found && appt.patient_name && appt.patient_name.trim()) {
    const { data } = await admin
      .from("appointments")
      .select("line_user_id")
      .eq("patient_name", appt.patient_name)
      .not("line_user_id", "is", null)
      .order("date", { ascending: false })
      .limit(1);
    found = (data?.[0]?.line_user_id as string | null) ?? null;
  }
  if (found) {
    await admin.from("appointments").update({ line_user_id: found }).eq("id", appt.id);
  }
  return found;
}

// 初診 or 前回来院から一定日数あいた予約なら、問診票リンクを自動送信する。
// 同一アカウント(同じ電話番号)の兄弟姉妹は患者IDを共有するため、前回来院は
// 「本人＝氏名が一致する来院」だけで判定する（別の兄弟の来院に引っ張られない）。
export async function maybeAutoSendQuestionnaire(
  admin: SupabaseClient,
  appt: {
    id: string;
    patient_id?: string | null;
    patient_name?: string | null;
    line_user_id: string | null;
    date: string;
    questionnaire_sent_at?: string | null;
  },
  baseUrl?: string // アプリ内問診票のベースURL（呼び出し側のリクエストから）
): Promise<{ sent: boolean; reason?: string }> {
  // 送信済み判定は列が無くても壊れないよう個別に取得（未マイグレーションでも連携を止めない）
  try {
    const { data: a2, error } = await admin.from("appointments").select("questionnaire_sent_at").eq("id", appt.id).maybeSingle();
    if (!error && (a2 as { questionnaire_sent_at?: string | null } | null)?.questionnaire_sent_at) return { sent: false, reason: "already" };
  } catch { /* 列が無ければ未送信として続行 */ }
  const { data: s } = await admin
    .from("settings")
    .select("questionnaire_url, questionnaire_text, questionnaire_auto, questionnaire_inapp")
    .eq("id", 1)
    .maybeSingle();
  if (!s || !(s as { questionnaire_auto?: boolean }).questionnaire_auto) return { sent: false, reason: "off" };
  // 体幹教室（定員制クラス）の予約には施術の問診票を送らない（申込書は別途送付）。
  // service_id だけでなくメニュー名でも判定（service_id が空でも確実に除外）。
  try {
    const { data: a3 } = await admin.from("appointments").select("service_id, service_name").eq("id", appt.id).maybeSingle();
    const svcId = (a3 as { service_id?: string | null } | null)?.service_id ?? null;
    const svcName = (a3 as { service_name?: string | null } | null)?.service_name ?? "";
    let isClass = /体幹/.test(svcName);
    if (!isClass && svcId) {
      const { data: svs } = await admin.from("services").select("id, category, capacity");
      const classIds = ((svs as { id: string; category: string | null; capacity: number | null }[] | null) ?? [])
        .filter((v) => v.category === "体幹教室" || (v.capacity ?? 0) > 1)
        .map((v) => v.id);
      if (classIds.includes(svcId)) isClass = true;
    }
    if (isClass) return { sent: false, reason: "class" };
  } catch { /* 取得できない場合は従来どおり続行 */ }
  // 問診票はアプリ内フォームのみ（この予約専用の入力ページURLを送る）
  const siteBase = (baseUrl || process.env.NEXT_PUBLIC_SITE_URL || "https://abesekkotsuin.vercel.app").replace(/\/$/, "");
  const url = `${siteBase}/intake?a=${appt.id}`;
  if (!lineMessagingConfigured()) return { sent: false, reason: "notconfigured" };
  const lineId = await resolveLineUserId(admin, appt);
  if (!lineId) return { sent: false, reason: "noline" };

  // 前回来院（この予約より前・キャンセル除く）を探す。
  // ★同一アカウント(同じ電話番号)で予約した兄弟姉妹は患者IDを共有するため、
  //   patient_id だけで探すと「別の兄弟の来院」を本人の前回来院と誤認してしまう。
  //   そこで「本人＝氏名が一致する来院」だけを前回来院として扱う。
  //   - patient_id がある場合：同じ患者ID かつ 同じ氏名（＝同一アカウント内の本人）
  //   - さらに氏名一致（患者レコードが分かれていても本人を拾う。別名の兄弟は拾わない）
  const priors: string[] = [];
  const name = (appt.patient_name || "").trim();
  const base = () =>
    admin
      .from("appointments")
      .select("date")
      .neq("status", "cancelled")
      .lt("date", appt.date)
      .order("date", { ascending: false })
      .limit(1);
  if (appt.patient_id && name) {
    const { data } = await base().eq("patient_id", appt.patient_id).eq("patient_name", name);
    const d = (data as { date: string }[] | null)?.[0]?.date;
    if (d) priors.push(d);
  }
  if (name) {
    const { data } = await base().eq("patient_name", name);
    const d = (data as { date: string }[] | null)?.[0]?.date;
    if (d) priors.push(d);
  }
  const priorDate = priors.length ? priors.sort().slice(-1)[0] : null; // 直近の前回来院

  // 初診 or「最終来院月＋2ヶ月の末日を過ぎた再来」＝アプリの初診判定(月差3以上)と同じ基準。
  // 例）最終5/10 → 7月末まで再診、8月以降は初診扱い＝自動送信。
  let qualify = false;
  if (!priorDate) qualify = true; // 初診（過去の来院なし）
  else {
    const [py, pm] = priorDate.slice(0, 7).split("-").map((n) => parseInt(n, 10));
    const [ay, am] = appt.date.slice(0, 7).split("-").map((n) => parseInt(n, 10));
    const monthGap = ay * 12 + am - (py * 12 + pm);
    if (monthGap >= 3) qualify = true;
  }
  if (!qualify) return { sent: false, reason: "notdue" };

  const tpl = ((s as { questionnaire_text?: string | null }).questionnaire_text || "").trim() || DEFAULT_QUESTIONNAIRE_TEXT;
  const r = await pushText(lineId, renderLinkMessage(tpl, url));
  if (!r.ok) return { sent: false, reason: "send" };
  await admin.from("appointments").update({ questionnaire_sent_at: new Date().toISOString() }).eq("id", appt.id);
  return { sent: true };
}

// 体幹教室を「初めて」予約した人に、体幹教室の申込書リンクを自動送信する。
export async function maybeAutoSendApplication(
  admin: SupabaseClient,
  appt: {
    id: string;
    patient_id?: string | null;
    patient_name?: string | null;
    line_user_id: string | null;
    date: string;
    service_id?: string | null;
    application_sent_at?: string | null;
  },
  baseUrl?: string, // アプリ内申込書のベースURL（呼び出し側のリクエストから）
  opts?: { dryRun?: boolean } // dryRun=true のとき実際には送らず、判定理由だけ返す（診断用）
): Promise<{ sent: boolean; reason?: string }> {
  // 送信済み判定は列が無くても壊れないよう個別に取得（未マイグレーションでも連携を止めない）
  try {
    const { data: a2, error } = await admin.from("appointments").select("application_sent_at").eq("id", appt.id).maybeSingle();
    if (!error && (a2 as { application_sent_at?: string | null } | null)?.application_sent_at) return { sent: false, reason: "already" };
  } catch { /* 列が無ければ未送信として続行 */ }
  // 保証済みの列だけで取得（未マイグレーションの環境でも設定取得が失敗しない）。
  const { data: s } = await admin
    .from("settings")
    .select("class_application_url, class_application_text, class_application_auto")
    .eq("id", 1)
    .maybeSingle();
  if (!s || !(s as { class_application_auto?: boolean }).class_application_auto) return { sent: false, reason: "off" };
  // 申込書はアプリ内フォームのみ（この予約専用の入力ページURLを送る）
  const siteBase = (baseUrl || process.env.NEXT_PUBLIC_SITE_URL || "https://abesekkotsuin.vercel.app").replace(/\/$/, "");
  const url = `${siteBase}/application?a=${appt.id}`;
  if (!lineMessagingConfigured()) return { sent: false, reason: "notconfigured" };

  // 体幹教室サービスのid一覧（category=体幹教室 or 定員制）
  const { data: svs } = await admin.from("services").select("id, category, capacity");
  const classIds = ((svs as { id: string; category: string | null; capacity: number | null }[] | null) ?? [])
    .filter((v) => v.category === "体幹教室" || (v.capacity ?? 0) > 1)
    .map((v) => v.id);
  // 体幹教室か（service_id or メニュー名で判定。service_id が空でも拾う）
  let isClass = !!(appt.service_id && classIds.includes(appt.service_id));
  if (!isClass) {
    const { data: a4 } = await admin.from("appointments").select("service_name").eq("id", appt.id).maybeSingle();
    if (/体幹/.test((a4 as { service_name?: string | null } | null)?.service_name ?? "")) isClass = true;
  }
  if (!isClass) return { sent: false, reason: "notclass" };

  const lineId = await resolveLineUserId(admin, appt);
  if (!lineId) return { sent: false, reason: "noline" };

  // 初めての体幹予約か（この予約より前に体幹の来院が無い）。氏名でも照合。
  const base = () =>
    admin
      .from("appointments")
      .select("id")
      .neq("status", "cancelled")
      .in("service_id", classIds)
      .lt("date", appt.date)
      .limit(1);
  let hasPrior = false;
  if (appt.patient_id) {
    const { data } = await base().eq("patient_id", appt.patient_id);
    if ((data as unknown[] | null)?.length) hasPrior = true;
  }
  if (!hasPrior && (appt.patient_name || "").trim()) {
    const { data } = await base().eq("patient_name", appt.patient_name);
    if ((data as unknown[] | null)?.length) hasPrior = true;
  }
  if (hasPrior) return { sent: false, reason: "notfirst" };

  // 診断モード：ここまで来れば本来は送信される。実際には送らず理由を返す。
  if (opts?.dryRun) return { sent: false, reason: "would-send" };

  const tpl = ((s as { class_application_text?: string | null }).class_application_text || "").trim() || DEFAULT_APPLICATION_TEXT;
  const r = await pushText(lineId, renderLinkMessage(tpl, url));
  if (!r.ok) return { sent: false, reason: "send" };
  await admin.from("appointments").update({ application_sent_at: new Date().toISOString() }).eq("id", appt.id);
  return { sent: true };
}

// LINE へテキストを1通プッシュ送信
export async function pushText(
  userId: string,
  text: string
): Promise<{ ok: boolean; error?: string }> {
  const token = (process.env.LINE_CHANNEL_ACCESS_TOKEN || "").trim();
  if (!token) return { ok: false, error: "LINE_CHANNEL_ACCESS_TOKEN 未設定" };
  try {
    const res = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        to: userId,
        messages: [{ type: "text", text }],
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      return { ok: false, error: `LINE ${res.status}: ${body}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "送信失敗" };
  }
}

// Webhookの返信（replyToken を使う。任意のメッセージオブジェクト配列を送れる）。
export async function replyMessages(
  replyToken: string,
  messages: unknown[]
): Promise<{ ok: boolean; error?: string }> {
  const token = (process.env.LINE_CHANNEL_ACCESS_TOKEN || "").trim();
  if (!token) return { ok: false, error: "LINE_CHANNEL_ACCESS_TOKEN 未設定" };
  try {
    const res = await fetch("https://api.line.me/v2/bot/message/reply", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ replyToken, messages }),
    });
    if (!res.ok) {
      const body = await res.text();
      return { ok: false, error: `LINE ${res.status}: ${body}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "返信失敗" };
  }
}

// 任意のメッセージオブジェクト配列を push 送信（standby時の返信代替に使う）。
export async function pushMessages(
  userId: string,
  messages: unknown[]
): Promise<{ ok: boolean; error?: string }> {
  const token = (process.env.LINE_CHANNEL_ACCESS_TOKEN || "").trim();
  if (!token) return { ok: false, error: "LINE_CHANNEL_ACCESS_TOKEN 未設定" };
  try {
    const res = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ to: userId, messages }),
    });
    if (!res.ok) {
      const body = await res.text();
      return { ok: false, error: `LINE ${res.status}: ${body}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "送信失敗" };
  }
}

// LINEに画像メッセージを送る（originalContentUrl / previewImageUrl は共に公開HTTPS必須）。
export async function pushImage(
  userId: string,
  imageUrl: string,
  previewUrl?: string
): Promise<{ ok: boolean; error?: string }> {
  const token = (process.env.LINE_CHANNEL_ACCESS_TOKEN || "").trim();
  if (!token) return { ok: false, error: "LINE_CHANNEL_ACCESS_TOKEN 未設定" };
  try {
    const res = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        to: userId,
        messages: [
          { type: "image", originalContentUrl: imageUrl, previewImageUrl: previewUrl || imageUrl },
        ],
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      return { ok: false, error: `LINE ${res.status}: ${body}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "送信失敗" };
  }
}
