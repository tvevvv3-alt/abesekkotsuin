"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function AdminLoginPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-slate-100 px-6">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
        </main>
      }
    >
      <LoginInner />
    </Suspense>
  );
}

// 暗証番号ロック：毎朝8時にロックし、1日1回だけ暗証番号を要求する。
const LOCK_HOUR = 8;
const UNLOCK_KEY = "admin_unlock_at";
function lastLockBoundary(): number {
  const b = new Date();
  b.setHours(LOCK_HOUR, 0, 0, 0);
  if (Date.now() < b.getTime()) b.setDate(b.getDate() - 1);
  return b.getTime();
}
function unlockedToday(): boolean {
  try {
    return (parseInt(localStorage.getItem(UNLOCK_KEY) || "0", 10) || 0) >= lastLockBoundary();
  } catch {
    return false;
  }
}

function LoginInner() {
  const router = useRouter();
  const search = useSearchParams();
  const supabase = useMemo(() => createClient(), []);
  const next = search.get("next") || "/admin";

  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [checking, setChecking] = useState(true); // 既存ログインの確認中

  // すでにログイン済みで、かつ「今日(朝8時以降)に解錠済み」ならそのまま入る。
  // 8時の境界を越えている場合はセッションがあっても暗証番号を要求する。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        if (data.session && unlockedToday()) {
          if (!cancelled) {
            router.replace(next.startsWith("/admin") ? next : "/admin");
            router.refresh();
            return;
          }
        }
      } catch {
        /* noop */
      }
      if (!cancelled) setChecking(false);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(code: string) {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch("/api/admin/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: code }),
      });
      const j = (await res.json()) as {
        ok: boolean;
        access_token?: string;
        refresh_token?: string;
      };
      if (!j.ok || !j.access_token || !j.refresh_token) {
        setError(true);
        setPin("");
        setBusy(false);
        return;
      }
      const { error: setErr } = await supabase.auth.setSession({
        access_token: j.access_token,
        refresh_token: j.refresh_token,
      });
      if (setErr) {
        setError(true);
        setPin("");
        setBusy(false);
        return;
      }
      // 「今日は解錠済み」を記録（次は翌朝8時までは暗証番号なしで入れる）
      try { localStorage.setItem(UNLOCK_KEY, String(Date.now())); } catch { /* noop */ }
      router.replace(next.startsWith("/admin") ? next : "/admin");
      router.refresh();
    } catch {
      setError(true);
      setPin("");
      setBusy(false);
    }
  }

  function press(d: string) {
    if (busy) return;
    setError(false);
    setPin((prev) => {
      if (prev.length >= 4) return prev;
      const nextPin = prev + d;
      if (nextPin.length === 4) {
        // 4桁そろったら自動で照合（次フレームで＝4つ目のドットを描画してから）
        requestAnimationFrame(() => submit(nextPin));
      }
      return nextPin;
    });
  }

  function back() {
    if (busy) return;
    setError(false);
    setPin((prev) => prev.slice(0, -1));
  }

  if (checking) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100 px-6">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
      </main>
    );
  }

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-6">
      <div className="w-full max-w-xs rounded-2xl bg-white p-6 shadow">
        <div className="text-center">
          <h1 className="text-xl font-bold text-slate-800">阿部接骨院</h1>
          <p className="mt-1 text-sm text-slate-500">暗証番号を入力してください</p>
        </div>

        {/* 入力ドット */}
        <div className={`mt-6 flex justify-center gap-4 ${error ? "animate-pulse" : ""}`}>
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className={`h-4 w-4 rounded-full border-2 transition-colors ${
                i < pin.length
                  ? "border-blue-600 bg-blue-600"
                  : error
                  ? "border-red-400"
                  : "border-slate-300"
              }`}
            />
          ))}
        </div>

        <p className={`mt-3 h-5 text-center text-sm ${error ? "text-red-600" : "text-transparent"}`}>
          暗証番号が違います
        </p>

        {/* テンキー */}
        <div className="mt-2 grid grid-cols-3 gap-3">
          {keys.map((k) => (
            <button
              key={k}
              type="button"
              onPointerDown={(e) => { e.preventDefault(); press(k); }}
              disabled={busy}
              className="touch-manipulation select-none rounded-xl bg-slate-100 py-4 text-2xl font-semibold text-slate-800 transition-colors active:bg-blue-200 disabled:opacity-50"
            >
              {k}
            </button>
          ))}
          <span />
          <button
            type="button"
            onPointerDown={(e) => { e.preventDefault(); press("0"); }}
            disabled={busy}
            className="touch-manipulation select-none rounded-xl bg-slate-100 py-4 text-2xl font-semibold text-slate-800 transition-colors active:bg-blue-200 disabled:opacity-50"
          >
            0
          </button>
          <button
            type="button"
            onPointerDown={(e) => { e.preventDefault(); back(); }}
            disabled={busy}
            className="touch-manipulation select-none rounded-xl py-4 text-xl font-medium text-slate-500 active:bg-slate-100 disabled:opacity-50"
            aria-label="一文字消す"
          >
            ⌫
          </button>
        </div>

        {busy && (
          <p className="mt-4 text-center text-sm text-slate-400">確認中…</p>
        )}
      </div>
    </main>
  );
}
