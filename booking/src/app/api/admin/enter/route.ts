import { NextRequest, NextResponse } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// スタッフ用：ログイン画面を出さずに自動でログイン状態を作る。
// URL を知っている人だけがアクセスする前提（院の運用方針）。
// 患者データのRLSは「ログイン済みのみ」なので、ここでサーバー側のサービスロールを使い、
// 固定アカウントのパスワードを既知の値にそろえた上でサインインし、Cookieセッションを張る。
// サービスロールキーはサーバー専用環境変数で、ブラウザには出ない。
const EMAIL = (process.env.ADMIN_AUTO_EMAIL || process.env.NEXT_PUBLIC_ADMIN_EMAIL || "abesekkotsuin.ibaraki@gmail.com").trim();
const PW = process.env.ADMIN_AUTO_PW || "tra2016";

export async function GET(req: NextRequest) {
  const loginUrl = new URL("/admin/login", req.url);

  const admin = createAdminClient();
  if (!admin) {
    // サービスロール未設定なら従来のログイン画面にフォールバック
    return NextResponse.redirect(loginUrl);
  }

  // 固定アカウントのパスワードを既知値にそろえる（無ければ作成）
  try {
    const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
    const found = list?.users?.find((u) => u.email?.toLowerCase() === EMAIL.toLowerCase());
    if (found) {
      await admin.auth.admin.updateUserById(found.id, { password: PW, email_confirm: true });
    } else {
      await admin.auth.admin.createUser({ email: EMAIL, password: PW, email_confirm: true });
    }
  } catch {
    return NextResponse.redirect(loginUrl);
  }

  // リダイレクト応答にCookieを載せる形でサインイン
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

  const { error } = await sb.auth.signInWithPassword({ email: EMAIL, password: PW });
  if (error) {
    return NextResponse.redirect(loginUrl);
  }
  return res;
}
