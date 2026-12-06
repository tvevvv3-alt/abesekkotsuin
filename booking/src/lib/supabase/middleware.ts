import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// セッション更新＋管理画面(/admin)の認証ガード。
// 患者予約画面は公開のため保護しない。
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(
          cookiesToSet: { name: string; value: string; options?: CookieOptions }[]
        ) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  const isAdmin = path.startsWith("/admin");
  const isAdminLogin = path.startsWith("/admin/login");

  // 管理画面（ログインページ以外）は、未ログインならログインページへ（1ホップのみ）。
  // ログインページ側がブラウザで自動ログインする（院の運用方針：スタッフはURLを開くだけ）。
  // サーバーのリダイレクトでCookieを張らないので、無限ループは起きない。
  if (isAdmin && !isAdminLogin && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/admin/login";
    url.search = "";
    if (path && path !== "/admin") url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }
  // ログイン済みでログインページに来たらダッシュボードへ
  if (isAdminLogin && user) {
    const url = request.nextUrl.clone();
    url.pathname = "/admin";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return response;
}
