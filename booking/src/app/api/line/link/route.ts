import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildApptInfo,
  DEFAULT_CONFIRM_TEXT,
  fmtDateTime,
  lineMessagingConfigured,
  maybeAutoSendApplication,
  maybeAutoSendQuestionnaire,
  pushText,
  renderMessage,
  withNameLine,
} from "@/lib/line";
import { notifyStaff } from "@/lib/push";
import { getBaseUrl } from "@/lib/url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// LIFF（LINE内ブラウザ）から取得した id_token を検証し、予約に userId をひも付ける。
// リッチメニュー経由の来訪者はここでタップ0回のまま自動連携される。
export async function POST(req: NextRequest) {
  const ok = (body: object, status = 200) => NextResponse.json(body, { status });
  let appointmentId = "";
  let idToken = "";
  try {
    const b = (await req.json()) as { appointmentId?: string; idToken?: string };
    appointmentId = b.appointmentId || "";
    idToken = b.idToken || "";
  } catch {
    return ok({ ok: false, error: "bad request" }, 400);
  }
  if (!appointmentId || !idToken) return ok({ ok: false, error: "bad request" }, 400);

  const clientId = process.env.LINE_LOGIN_CHANNEL_ID;
  if (!clientId) return ok({ ok: false, error: "not configured" });

  // id_token を LINE で検証（署名・aud・exp を確認して sub を得る）
  const vr = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: idToken, client_id: clientId }),
  });
  if (!vr.ok) return ok({ ok: false, error: "verify failed" });
  const claims = (await vr.json()) as { sub?: string };
  const userId = claims.sub;
  if (!userId) return ok({ ok: false, stage: "verify", error: "no sub" });

  const admin = createAdminClient();
  if (!admin) return ok({ ok: false, stage: "admin", error: "service role 未設定" });

  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .select("id, service_id, staff_id, date, start_min, service_name, note, patient_id, patient_name, confirm_sent_at")
    .eq("id", appointmentId)
    .maybeSingle();
  if (apptErr) return ok({ ok: false, stage: "select", error: apptErr.message });
  if (!appt) return ok({ ok: false, stage: "select", error: "予約が見つかりません" });

  const { error: upErr } = await admin
    .from("appointments")
    .update({ line_user_id: userId })
    .eq("id", appointmentId);
  if (upErr) return ok({ ok: false, stage: "update", error: upErr.message });

  const { data: s } = await admin
    .from("settings")
    .select("clinics, confirm_text")
    .eq("id", 1)
    .maybeSingle();
  const info = await buildApptInfo(admin, appt, (s?.clinics as never) ?? null);

  // 運営端末へプッシュ（初回連携＝新規予約のときだけ）
  if (!appt.confirm_sent_at) {
    await notifyStaff(admin, {
      title: "🆕 新規予約（LINE）",
      body: `${fmtDateTime(appt.date, appt.start_min)}\n${appt.patient_name ?? ""}様\n${info.serviceName}${info.staffName ? `／担当 ${info.staffName}` : ""}`,
      url: "/admin",
      tag: "appt-" + appointmentId,
    });
  }

  // ① 予約確認メッセージを先に送る（未送信のときだけ）。問診票より先。
  let confirmSent = false;
  let sendStage: string | undefined;
  let sendError: string | undefined;
  if (!lineMessagingConfigured()) {
    sendStage = "push";
    sendError = "アクセストークン未設定";
  } else if (appt.confirm_sent_at) {
    sendError = "already sent";
  } else {
    const tpl = withNameLine(s?.confirm_text?.trim() || DEFAULT_CONFIRM_TEXT);
    const r = await pushText(userId, renderMessage(tpl, info));
    if (r.ok) {
      await admin
        .from("appointments")
        .update({ confirm_sent_at: new Date().toISOString() })
        .eq("id", appointmentId);
      confirmSent = true;
    } else {
      sendStage = "push";
      sendError = r.error;
    }
  }

  // ② 予約確認のあとに問診票を自動送信（初診 or 前回来院から一定日数あいた場合。設定ONのときのみ）
  try {
    await maybeAutoSendQuestionnaire(admin, {
      id: appointmentId,
      patient_id: (appt as { patient_id?: string | null }).patient_id ?? null,
      patient_name: appt.patient_name,
      line_user_id: userId,
      date: appt.date,
      questionnaire_sent_at: null,
    }, getBaseUrl(req));
  } catch { /* 自動送信の失敗で予約連携は止めない */ }

  // ③ 体幹教室 申込書の自動送信（初めての体幹予約・設定ONのときのみ）
  try {
    await maybeAutoSendApplication(admin, {
      id: appointmentId,
      patient_id: (appt as { patient_id?: string | null }).patient_id ?? null,
      patient_name: appt.patient_name,
      line_user_id: userId,
      date: appt.date,
      service_id: appt.service_id ?? null,
      application_sent_at: null,
    }, getBaseUrl(req));
  } catch { /* 自動送信の失敗で予約連携は止めない */ }

  return ok({ ok: true, linked: true, sent: confirmSent, stage: sendStage, error: sendError });
}
