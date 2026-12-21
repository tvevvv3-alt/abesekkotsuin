import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 旧スタッフ用ブックマーク（例: /api/admin/enter?next=/admin/timecard）の互換エンドポイント。
// 以前はここで自動ログインしていたが、現在は暗証番号(PIN)ログインに統一。
// このルートは next で指定された管理画面へ転送するだけ。
// ・ログイン済み（5時間以内）ならそのまま目的のページが開く
// ・未ログインなら middleware が /admin/login?next=... へ誘導 → 暗証番号入力後に目的ページへ
export async function GET(req: NextRequest) {
  const dest = req.nextUrl.searchParams.get("next") || "/admin";
  const safeDest = dest.startsWith("/admin") ? dest : "/admin";
  return NextResponse.redirect(new URL(safeDest, req.url));
}
