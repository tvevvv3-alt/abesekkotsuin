"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { loadSettings } from "@/lib/data";
import PushToggle from "./PushToggle";
import LineFab from "./LineFab";

// 院内システムの左メニュー（親＋子のグループ構造）。
// 営業時間・予約公開設定は「基本設定」内から開くのでサイドバーには出さない。
type NavItem = { href?: string; label: string; icon?: string; soon?: boolean; ext?: "form"; children?: NavItem[] };
const DEFAULT_NAV: NavItem[] = [
  { href: "/admin", label: "予約一覧", icon: "🗓️" },
  { href: "/admin/history", label: "予約履歴", icon: "🕘" },
  {
    href: "/admin/class", label: "体幹教室", icon: "🤸", children: [
      { href: "/admin/core-eval", label: "体幹評価" },
      { href: "/admin/application", label: "申込書" },
    ],
  },
  {
    href: "/admin/patients", label: "患者管理", icon: "👥", children: [
      { href: "/admin/new-patients", label: "新患名簿" },
      { href: "/admin/intake", label: "問診票" },
      { href: "/admin/personal", label: "回数券（パーソナル）" },
      { href: "/admin/chart", label: "自費カルテ" },
    ],
  },
  {
    href: "/admin/staff", label: "スタッフ管理", icon: "🧑‍⚕️", children: [
      { href: "/admin/shifts", label: "シフト" },
      { href: "/admin/timecard", label: "タイムカード（打刻）" },
      { href: "/admin/timecard/report", label: "勤怠集計" },
      { href: "/admin/sales", label: "売上（個別）" },
    ],
  },
  { href: "/admin/retail", label: "物販", icon: "🛍️" },
  { href: "/admin/rental", label: "レンタル", icon: "🎒" },
  { href: "/admin/sales", label: "売上", icon: "📈" },
  { href: "/admin/closures", label: "休日・休診登録", icon: "🚫" },
  { href: "/admin/services", label: "施術メニュー管理", icon: "📋" },
  { href: "/admin/equipment", label: "機器管理", icon: "🔌" },
  { href: "/admin/settings", label: "設定", icon: "⚙️" },
];
const navId = (n: NavItem) => n.href ?? "grp:" + n.label;
const NAV_ORDER_KEY = "admin_nav_order_v2";

// 暗証番号ロック：毎朝8時にロックし、1日1回だけ暗証番号を要求する。
const LOCK_HOUR = 8; // この時刻(朝8時)を越えると要再入力
const UNLOCK_KEY = "admin_unlock_at";
// 直近のロック境界（＝今日の8:00。まだ8時前なら昨日の8:00）。
// これより後に暗証番号を入れていれば「今日は解錠済み」。
function lastLockBoundary(): number {
  const b = new Date();
  b.setHours(LOCK_HOUR, 0, 0, 0);
  if (Date.now() < b.getTime()) b.setDate(b.getDate() - 1);
  return b.getTime();
}

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState<string[]>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [formUrl, setFormUrl] = useState<string | null>(null);

  useEffect(() => {
    try {
      const s = localStorage.getItem(NAV_ORDER_KEY);
      if (s) setOrder(JSON.parse(s) as string[]);
    } catch { /* noop */ }
    // メニュー「問診票」は管理用の回答閲覧ページを開く（無ければ患者用フォーム）
    loadSettings(supabase)
      .then((st) => setFormUrl(st.questionnaire_admin_url?.trim() || st.questionnaire_url?.trim() || null))
      .catch(() => {});
  }, [supabase]);

  async function logout() {
    const sb = createClient();
    try { localStorage.removeItem(UNLOCK_KEY); } catch { /* noop */ }
    await sb.auth.signOut();
    router.replace("/admin/login");
    router.refresh();
  }

  // 毎朝8時にロック＝1日1回だけ暗証番号。境界を越えたらサインアウトして
  // ログイン画面へ（サインアウトしないと middleware がログイン済みを /admin へ
  // 跳ね返し、暗証番号が出ないまま予約一覧に飛ばされてしまうため）。
  // 元のページは next で保持し、暗証番号入力後に同じ画面へ戻す。
  useEffect(() => {
    const readUnlock = () => {
      try { return parseInt(localStorage.getItem(UNLOCK_KEY) || "0", 10) || 0; } catch { return 0; }
    };
    let locking = false;
    const lock = async () => {
      if (locking) return;
      locking = true;
      try { localStorage.removeItem(UNLOCK_KEY); } catch { /* noop */ }
      try { await createClient().auth.signOut(); } catch { /* noop */ }
      const here = typeof window !== "undefined" ? window.location.pathname : "/admin";
      const q = here && here !== "/admin" ? `?next=${encodeURIComponent(here)}` : "";
      router.replace(`/admin/login${q}`);
      router.refresh();
    };
    // 入力中(カルテ記入など)は割り込まない。フォーム要素にフォーカスがある間はロックしない。
    const isEditing = () => {
      const el = typeof document !== "undefined" ? document.activeElement : null;
      const tag = el?.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el as HTMLElement | null)?.isContentEditable === true;
    };
    const check = () => {
      if (isEditing()) return; // 記入中は飛ばさない
      if (readUnlock() < lastLockBoundary()) lock();
    };
    check(); // 開いた時点で8時境界を越えていれば即ロック

    // 定期チェックは廃止（記入中に予約一覧へ戻される不具合の原因だったため）。
    // 判定は「アプリを開いた時」と「タブに戻った時」のみ。これらは入力中には発火しない。
    const onFocus = () => check();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [router]);

  const isActive = (href: string) =>
    href === "/admin" ? pathname === "/admin" : pathname.startsWith(href);

  // 保存済みの並び順を反映（上位項目のみ。未知/新規項目は既定順で末尾に追加）
  const nav = useMemo(() => {
    const byId = new Map(DEFAULT_NAV.map((n) => [navId(n), n]));
    const out: NavItem[] = [];
    order.forEach((id) => { const n = byId.get(id); if (n) { out.push(n); byId.delete(id); } });
    DEFAULT_NAV.forEach((n) => { if (byId.has(navId(n))) out.push(n); });
    return out;
  }, [order]);

  const reorder = (from: number, to: number) => {
    const arr = nav.map(navId);
    const [x] = arr.splice(from, 1);
    arr.splice(to, 0, x);
    setOrder(arr);
    try { localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(arr)); } catch { /* noop */ }
  };

  const linkClass = (href: string) =>
    `flex flex-1 items-center gap-2.5 rounded-lg px-2 py-2.5 text-sm font-medium ${
      isActive(href) ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"
    }`;

  const childBase = "flex items-center gap-2 rounded-lg px-2 py-1.5 pl-8 text-[13px]";
  const renderChild = (c: NavItem) => {
    // 問診票：設定のURLがあれば外部リンク（新しいタブ）、無ければ準備中
    if (c.ext === "form") {
      return formUrl ? (
        <a key={navId(c)} href={formUrl} target="_blank" rel="noreferrer" className={`${childBase} font-medium text-slate-500 hover:bg-slate-100`}>
          <span className="text-slate-300">└</span>
          {c.label}
          <span className="ml-auto text-[10px] text-slate-400">↗</span>
        </a>
      ) : (
        <div key={navId(c)} className={`${childBase} text-slate-300`}>
          <span className="text-slate-300">└</span>
          {c.label}
          <span className="ml-auto rounded bg-slate-100 px-1 text-[9px] font-bold text-slate-400">設定でURL登録</span>
        </div>
      );
    }
    if (c.soon || !c.href) {
      return (
        <div key={navId(c)} className={`${childBase} text-slate-300`}>
          <span className="text-slate-300">└</span>
          {c.label}
          <span className="ml-auto rounded bg-slate-100 px-1 text-[9px] font-bold text-slate-400">準備中</span>
        </div>
      );
    }
    return (
      <Link
        key={navId(c)}
        href={c.href}
        onClick={() => setOpen(false)}
        className={`${childBase} font-medium ${isActive(c.href) ? "bg-blue-50 text-blue-700" : "text-slate-500 hover:bg-slate-100"}`}
      >
        <span className="text-slate-300">└</span>
        {c.label}
      </Link>
    );
  };

  const navList = (
    <nav className="flex flex-col gap-0.5 p-3">
      {nav.map((n, i) => (
        <div key={navId(n)}>
          <div
            onDragOver={(e) => { e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); if (dragIdx !== null && dragIdx !== i) reorder(dragIdx, i); setDragIdx(null); }}
            className={`flex items-center rounded-lg ${dragIdx === i ? "opacity-40" : ""}`}
          >
            <span
              draggable
              onDragStart={() => setDragIdx(i)}
              onDragEnd={() => setDragIdx(null)}
              className="cursor-grab select-none px-1 text-sm text-slate-300 hover:text-slate-500 active:cursor-grabbing"
              title="ドラッグで並び替え"
            >
              ⠿
            </span>
            {n.href ? (
              <Link href={n.href} onClick={() => setOpen(false)} className={linkClass(n.href)}>
                <span className="text-base">{n.icon}</span>
                {n.label}
              </Link>
            ) : (
              <span className="flex flex-1 items-center gap-2.5 px-2 py-2.5 text-sm font-bold text-slate-700">
                <span className="text-base">{n.icon}</span>
                {n.label}
              </span>
            )}
          </div>
          {n.children && <div className="mb-1">{n.children.map(renderChild)}</div>}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-slate-100">
      {/* モバイル用ヘッダ（ハンバーガー） */}
      <header className="sticky top-0 z-40 flex items-center justify-between border-b bg-white px-4 py-3 md:hidden print:hidden">
        <button
          onClick={() => setOpen(true)}
          className="rounded-md p-1.5 text-slate-700 hover:bg-slate-100"
          aria-label="メニュー"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="3" y1="6" x2="21" y2="6" />
            <line x1="3" y1="12" x2="21" y2="12" />
            <line x1="3" y1="18" x2="21" y2="18" />
          </svg>
        </button>
        <span className="font-bold text-slate-800">阿部接骨院</span>
        <div className="flex items-center gap-3">
          <Link href="/admin/history" aria-label="予約履歴" className="text-xl leading-none active:opacity-60">
            📢
          </Link>
          <button onClick={logout} className="text-xs text-slate-500">
            ログアウト
          </button>
        </div>
      </header>

      {/* モバイル：ドロワー */}
      {open && (
        <div className="fixed inset-0 z-50 md:hidden print:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-0 flex h-full w-64 flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b px-4 py-3">
              <span className="font-bold text-slate-800">メニュー</span>
              <button onClick={() => setOpen(false)} className="text-slate-400">
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">{navList}</div>
            <PushToggle />
          </div>
        </div>
      )}

      <div className="flex w-full">
        {/* デスクトップ：サイドメニュー */}
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-white md:flex print:hidden">
          <div className="border-b px-4 py-4">
            <div className="font-bold text-slate-800">阿部接骨院</div>
            <div className="text-xs text-slate-400">予約管理</div>
          </div>
          <div className="flex-1 overflow-y-auto">{navList}</div>
          <PushToggle />
          <button
            onClick={logout}
            className="border-t px-4 py-3 text-left text-sm text-slate-500 hover:bg-slate-50"
          >
            ログアウト
          </button>
        </aside>

        <main className="min-w-0 flex-1 px-2 py-4 md:px-3 print:px-0 print:py-0">{children}</main>
      </div>
      <div className="print:hidden"><LineFab /></div>
    </div>
  );
}
