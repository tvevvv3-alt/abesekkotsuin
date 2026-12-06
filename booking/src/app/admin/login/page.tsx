"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

const DEFAULT_EMAIL = (process.env.NEXT_PUBLIC_ADMIN_EMAIL || "abesekkotsuin.ibaraki@gmail.com").trim();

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

function LoginInner() {
  const router = useRouter();
  const search = useSearchParams();
  const supabase = useMemo(() => createClient(), []);
  const manual = search.get("manual") === "1";
  const next = search.get("next") || "/admin";

  const [email, setEmail] = useState(DEFAULT_EMAIL);
  const [showEmail, setShowEmail] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // 手動指定でなければ、まずは自動ログインを試す（スタッフはURLを開くだけ）
  const [autoBusy, setAutoBusy] = useState(!manual);

  async function goNext() {
    router.replace(next.startsWith("/admin") ? next : "/admin");
    router.refresh();
  }

  // ブラウザ側で自動ログイン（サーバーのリダイレクトでCookieを張らない＝ループしない）
  useEffect(() => {
    if (manual) return;
    let cancelled = false;

    // ループ防止：この表示で一度試したら、次に戻ってきたら手動フォームにする
    let tried = false;
    try {
      tried = sessionStorage.getItem("adminAutoLoginTried") === "1";
      sessionStorage.setItem("adminAutoLoginTried", "1");
    } catch {
      /* noop */
    }

    (async () => {
      try {
        // すでにログイン済みならそのまま進む
        const { data: s } = await supabase.auth.getSession();
        if (s.session) {
          if (!cancelled) await goNext();
          return;
        }
        if (tried) {
          // 2回目に来た＝自動ログインがうまくいっていない。手動フォームを出す。
          if (!cancelled) setAutoBusy(false);
          return;
        }
        // サーバーからセッション用トークンを取得し、ブラウザでCookieを張る
        const res = await fetch("/api/admin/session", { cache: "no-store" });
        const j = (await res.json()) as {
          ok: boolean;
          access_token?: string;
          refresh_token?: string;
        };
        if (!j.ok || !j.access_token || !j.refresh_token) {
          if (!cancelled) setAutoBusy(false);
          return;
        }
        const { error: setErr } = await supabase.auth.setSession({
          access_token: j.access_token,
          refresh_token: j.refresh_token,
        });
        if (setErr) {
          if (!cancelled) setAutoBusy(false);
          return;
        }
        try {
          sessionStorage.removeItem("adminAutoLoginTried");
        } catch {
          /* noop */
        }
        if (!cancelled) await goNext();
      } catch {
        if (!cancelled) setAutoBusy(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manual]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!password) return;
    setLoading(true);
    setError(null);
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password: password.trim(),
    });
    if (error) {
      setError("パスワードが正しくありません");
      setShowEmail(true);
      setLoading(false);
      return;
    }
    try {
      sessionStorage.removeItem("adminAutoLoginTried");
    } catch {
      /* noop */
    }
    await goNext();
  }

  // 自動ログイン中は読み込み表示（フォームのちらつきを防ぐ）
  if (autoBusy) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100 px-6">
        <div className="flex flex-col items-center gap-3 text-slate-500">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
          <p className="text-sm">読み込み中…</p>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm space-y-5 rounded-2xl bg-white p-6 shadow"
      >
        <div className="text-center">
          <h1 className="text-xl font-bold text-slate-800">阿部接骨院</h1>
          <p className="mt-1 text-sm text-slate-500">予約管理 ログイン</p>
        </div>

        {showEmail && (
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">メールアドレス</label>
            <input
              type="email"
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              required
            />
          </div>
        )}

        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700">パスワード</label>
          <input
            type="password"
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            autoFocus
            required
          />
        </div>

        {error && <p className="text-sm text-red-600">{error}</p>}
        <button
          type="submit"
          className="w-full rounded-lg bg-blue-600 py-2.5 font-bold text-white disabled:bg-slate-300"
          disabled={loading}
        >
          {loading ? "ログイン中…" : "ログイン"}
        </button>

        {!showEmail && (
          <button
            type="button"
            onClick={() => setShowEmail(true)}
            className="w-full text-center text-[11px] text-slate-400"
          >
            メールアドレスを変更
          </button>
        )}
      </form>
    </main>
  );
}
