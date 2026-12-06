import { NextRequest, NextResponse } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// スタッフ用：ログイン画面を出さずに自動でログイン状態を作る。
// URL を知っている人だけがアクセスする前提（院の運用方針）。
// 患者データのRLSは「ログイン済みのみ」なので、固定アカウントでサインインして
// Cookieセッションを張る。サービスロールキーはサーバー専用でブラウザには出ない。
const EMAIL = (process.env.ADMIN_AUTO_EMAIL || process.env.NEXT_PUBLIC_ADMIN_EMAIL || "abesekkotsuin.ibaraki@gmail.com").trim();
const PW = process.env.ADMIN_AUTO_PW || "tra2016";

export async function GET(req: NextRequest) {
  const diag = req.nextUrl.searchParams.get("diag") === "1";
  const fail = (code: string) =>
    NextResponse.redirect(new URL(`/admin/login?manual=1&err=${code}`, req.url));

  // サインイン成功時に返すリダイレクト応答（ここにCookieを載せる）
  const dest = req.nextUrl.searchParams.get("next") || "/admin";
  const safeDest = dest.startsWith("/admin") ? dest : "/admin";
  const res = NextResponse.redirect(new URL(safeDest, req.url));

  const sb = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return req.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
        },
      },
    }
  );

  // まず現状のパスワードでサインインを試す（毎回パスワードを変更しない＝既存セッションを壊さない）
  let { error } = await sb.auth.signInWithPassword({ email: EMAIL, password: PW });

  // 失敗したときだけ、サービスロールでアカウントを用意＆パスワードを既定値にそろえて再試行
  if (error) {
    const admin = createAdminClient();
    if (!admin) {
      if (diag) return NextResponse.json({ ok: false, step: "nokey" }, { status: 500 });
      return fail("nokey");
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
      if (diag) return NextResponse.json({ ok: false, step: "reset", detail: String(e).slice(0, 300) }, { status: 500 });
      return fail("reset");
    }
    ({ error } = await sb.auth.signInWithPassword({ email: EMAIL, password: PW }));
  }

  if (error) {
    if (diag) return NextResponse.json({ ok: false, step: "signin", detail: error.message }, { status: 500 });
    return fail("signin");
  }

  if (diag) {
    const { data } = await sb.auth.getUser();
    return NextResponse.json({ ok: true, email: EMAIL, user: !!data.user });
  }

  // ループ防止用カウンタをクリア
  res.cookies.set("ent_try", "", { maxAge: 0, path: "/" });
  return res;
}
