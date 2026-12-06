import { NextRequest, NextResponse } from "next/server";
import { createClient as createRaw } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// スタッフ用ログイン：4桁の暗証番号(PIN)を照合し、正しければ固定アカウントの
// セッション用トークンを返す。PINはサーバー側のみで、ブラウザのコードには出ない。
// Cookieはクライアント側で張る（リダイレクトでCookieを載せる方式のような取りこぼし無し）。
const EMAIL = (process.env.ADMIN_AUTO_EMAIL || process.env.NEXT_PUBLIC_ADMIN_EMAIL || "abesekkotsuin.ibaraki@gmail.com").trim();
const PW = process.env.ADMIN_AUTO_PW || "tra2016";
const PIN = (process.env.ADMIN_PIN || "1227").trim();

export async function POST(req: NextRequest) {
  let pin = "";
  try {
    const body = (await req.json()) as { pin?: string };
    pin = String(body.pin || "").trim();
  } catch {
    /* noop */
  }

  // 暗証番号の照合（桁ずれ等も弾く）
  if (!pin || pin !== PIN) {
    return NextResponse.json({ ok: false, reason: "pin" }, { status: 401 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
  if (!url || !anon) {
    return NextResponse.json({ ok: false, reason: "config" }, { status: 500 });
  }

  const raw = createRaw(url, anon, { auth: { persistSession: false } });

  // まず現状のパスワードでサインイン
  let signin = await raw.auth.signInWithPassword({ email: EMAIL, password: PW });

  // 失敗時だけ、サービスロールでアカウントを用意＆パスワードを既定値にそろえて再試行
  if (signin.error) {
    const admin = createAdminClient();
    if (!admin) {
      return NextResponse.json({ ok: false, reason: "nokey" }, { status: 500 });
    }
    try {
      const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
      const found = list?.users?.find((u) => u.email?.toLowerCase() === EMAIL.toLowerCase());
      if (found) {
        await admin.auth.admin.updateUserById(found.id, { password: PW, email_confirm: true });
      } else {
        await admin.auth.admin.createUser({ email: EMAIL, password: PW, email_confirm: true });
      }
    } catch (e) {
      return NextResponse.json({ ok: false, reason: "reset", detail: String(e).slice(0, 300) }, { status: 500 });
    }
    signin = await raw.auth.signInWithPassword({ email: EMAIL, password: PW });
  }

  if (signin.error || !signin.data.session) {
    return NextResponse.json({ ok: false, reason: "signin", detail: signin.error?.message || "no session" }, { status: 500 });
  }

  return NextResponse.json(
    {
      ok: true,
      access_token: signin.data.session.access_token,
      refresh_token: signin.data.session.refresh_token,
    },
    { headers: { "cache-control": "no-store, max-age=0" } }
  );
}
