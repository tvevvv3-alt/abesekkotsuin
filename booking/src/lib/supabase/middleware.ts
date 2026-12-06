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

  // 管理画面（ログインページ以外）は、未ログインなら自動ログインへ。
  // スタッフはURLを開くだけでよく、ログイン画面は出ない（院の運用方針）。
  if (isAdmin && !isAdminLogin && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/api/admin/enter";
    url.search = "";
    url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }
  // ログイン画面に来ても、未ログインなら自動ログインへ（ブックマークが /admin/login でもOK）。
  // ただし自動ログインに失敗したとき（?manual=1）は手動ログイン画面を出す＝ループ防止。
  if (isAdminLogin && !user && request.nextUrl.searchParams.get("manual") !== "1") {
    const url = request.nextUrl.clone();
    url.pathname = "/api/admin/enter";
    url.search = "";
    url.searchParams.set("next", "/admin");
    return NextResponse.redirect(url);
  }
  // ログイン済みでログインページに来たらダッシュボードへ
  if (isAdminLogin && user) {
    const url = request.nextUrl.clone();
    url.pathname = "/admin";
    return NextResponse.redirect(url);
  }

  return response;
}
