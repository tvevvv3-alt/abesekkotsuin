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

  // 自動ログインを試みる共通処理。無限ループ防止のため試行回数をCookieで数え、
  // 2回で入れなければ手動ログイン画面にフォールバックする。
  const goEnter = (nextPath: string) => {
    const tries = parseInt(request.cookies.get("ent_try")?.value || "0", 10) || 0;
    if (tries >= 2) {
      const url = request.nextUrl.clone();
      url.pathname = "/admin/login";
      url.search = "";
      url.searchParams.set("manual", "1");
      url.searchParams.set("err", "loop");
      const r = NextResponse.redirect(url);
      r.cookies.set("ent_try", "", { maxAge: 0, path: "/" });
      return r;
    }
    const url = request.nextUrl.clone();
    url.pathname = "/api/admin/enter";
    url.search = "";
    url.searchParams.set("next", nextPath);
    const r = NextResponse.redirect(url);
    r.cookies.set("ent_try", String(tries + 1), { maxAge: 30, path: "/" });
    return r;
  };

  // 管理画面（ログインページ以外）は、未ログインなら自動ログインへ。
  // スタッフはURLを開くだけでよく、ログイン画面は出ない（院の運用方針）。
  if (isAdmin && !isAdminLogin && !user) {
    return goEnter(path);
  }
  // ログイン画面に来ても、未ログインなら自動ログインへ（ブックマークが /admin/login でもOK）。
  // ただし ?manual=1 のときは手動ログイン画面を出す＝ループ防止。
  if (isAdminLogin && !user && request.nextUrl.searchParams.get("manual") !== "1") {
    return goEnter("/admin");
  }
  // ログイン済みでログインページに来たらダッシュボードへ
  if (isAdminLogin && user) {
    const url = request.nextUrl.clone();
    url.pathname = "/admin";
    const r = NextResponse.redirect(url);
    r.cookies.set("ent_try", "", { maxAge: 0, path: "/" });
    return r;
  }

  // ログイン済みでダッシュボードが見えたら試行カウンタをクリア
  if (isAdmin && !isAdminLogin && user) {
    response.cookies.set("ent_try", "", { maxAge: 0, path: "/" });
  }

  return response;
}
