import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { lineMessagingConfigured, pushText, resolveLineUserId } from "@/lib/line";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 管理者が、予約の患者（LINE連携済み）へ任意のメッセージをプッシュ送信する。
// トーク一覧に出てこない（＝相手から返信が無い）人にも、プッシュなので届く。
export async function POST(req: NextRequest) {
  const sb = createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, reason: "auth" }, { status: 401 });

  let appointmentId = "";
  let preview = false;
  let text = "";
  try {
    const b = (await req.json()) as { appointmentId?: string; preview?: boolean; text?: string };
    appointmentId = b.appointmentId || "";
    preview = !!b.preview;
    text = (b.text || "").toString();
  } catch { /* noop */ }
  if (!appointmentId) return NextResponse.json({ ok: false, reason: "bad" }, { status: 400 });

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ ok: false, reason: "server" }, { status: 500 });

  const { data: appt } = await admin
    .from("appointments")
    .select("id, line_user_id, patient_id, patient_name")
    .eq("id", appointmentId)
    .maybeSingle();
  if (!appt) return NextResponse.json({ ok: false, reason: "notfound" }, { status: 404 });

  // プレビュー：自由入力なので空文字を返す（スタッフがその場で本文を入力）。
  if (preview) return NextResponse.json({ ok: true, preview: "" });

  if (!text.trim()) return NextResponse.json({ ok: false, reason: "bad" }, { status: 400 });
  if (!lineMessagingConfigured()) return NextResponse.json({ ok: false, reason: "notconfigured" }, { status: 400 });

  const lineId = await resolveLineUserId(admin, appt);
  if (!lineId) return NextResponse.json({ ok: false, reason: "noline" });

  const r = await pushText(lineId, text.trim());
  if (!r.ok) return NextResponse.json({ ok: false, reason: "send", detail: r.error }, { status: 502 });
  return NextResponse.json({ ok: true });
}
