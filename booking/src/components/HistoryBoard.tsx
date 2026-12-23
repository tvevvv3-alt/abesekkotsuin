"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import SendMessageModal from "@/components/SendMessageModal";

interface Log {
  id: string;
  appointment_id: string | null;
  action: "created" | "moved" | "cancelled" | string;
  patient_name: string | null;
  detail: string | null;
  created_at: string;
}

const META: Record<string, { label: string; dot: string }> = {
  created: { label: "予約", dot: "#3b82f6" },   // 青
  moved: { label: "変更", dot: "#f59e0b" },     // 黄
  cancelled: { label: "キャンセル", dot: "#ef4444" }, // 赤
};

// 担当者の色（阿部→青、澁谷→緑、萩原→紫、林→黄）
const STAFF_COLOR: Record<string, string> = {
  阿部: "#2563eb",
  澁谷: "#16a34a",
  萩原: "#9333ea",
  林: "#ca8a04",
};
const staffColor = (name: string | null | undefined): string | null => {
  if (!name) return null;
  for (const key of Object.keys(STAFF_COLOR)) if (name.includes(key)) return STAFF_COLOR[key];
  return null;
};

export default function HistoryBoard() {
  const supabase = useMemo(() => createClient(), []);
  const [logs, setLogs] = useState<Log[]>([]);
  const [appts, setAppts] = useState<Map<string, { service_name: string | null; staff_id: string | null; note: string | null; line_user_id: string | null }>>(new Map());
  const [staff, setStaff] = useState<Map<string, { name: string; color: string | null }>>(new Map());
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "moved" | "cancelled">("all");
  const [msgTarget, setMsgTarget] = useState<{ appointmentId: string; name: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [{ data: logRows }, { data: staffRows }] = await Promise.all([
      supabase
        .from("appointment_logs")
        .select("id, appointment_id, action, patient_name, detail, created_at")
        .order("created_at", { ascending: false })
        .limit(300),
      supabase.from("staff").select("id, name, color"),
    ]);
    const ls = (logRows as Log[]) ?? [];
    setLogs(ls);
    setStaff(new Map((staffRows ?? []).map((s) => [s.id as string, { name: s.name as string, color: (s.color as string) ?? null }])));
    // メニュー名・担当色を出すため、対象予約をまとめて取得
    const ids = Array.from(new Set(ls.map((l) => l.appointment_id).filter((x): x is string => !!x)));
    if (ids.length) {
      const { data: apRows } = await supabase.from("appointments").select("id, service_name, staff_id, note, line_user_id").in("id", ids);
      setAppts(new Map((apRows ?? []).map((a) => [a.id as string, { service_name: (a.service_name as string) ?? null, staff_id: (a.staff_id as string) ?? null, note: (a.note as string) ?? null, line_user_id: (a.line_user_id as string) ?? null }])));
    } else {
      setAppts(new Map());
    }
    setLoading(false);
  }, [supabase]);

  useEffect(() => { load(); }, [load]);

  const shown = useMemo(
    () => (filter === "all" ? logs : logs.filter((l) => l.action === filter)),
    [logs, filter]
  );

  const fmt = (iso: string) => {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Link href="/admin" className="shrink-0 rounded-md bg-slate-600 px-2 py-1 text-[11px] font-bold text-white active:bg-slate-700">← 予約一覧</Link>
        <h1 className="text-lg font-bold text-slate-800">予約履歴</h1>
        <button onClick={load} disabled={loading}
          className="shrink-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-600 active:bg-slate-100 disabled:opacity-50">
          {loading ? "更新中…" : "🔄 更新"}
        </button>
        <div className="ml-auto inline-flex rounded-md border border-slate-300 bg-white p-0.5 text-[11px] font-bold">
          {(["all", "moved", "cancelled"] as const).map((f) => (
            <button key={f} onClick={() => setFilter(f)}
              className={`rounded px-2 py-1 ${filter === f ? "bg-blue-600 text-white" : "text-slate-600"}`}>
              {f === "all" ? "すべて" : f === "moved" ? "変更" : "キャンセル"}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border bg-white">
        {loading ? (
          <div className="px-3 py-10 text-center text-sm text-slate-400">読み込み中…</div>
        ) : shown.length === 0 ? (
          <div className="px-3 py-10 text-center text-sm text-slate-400">履歴はまだありません。</div>
        ) : (
          <ul className="divide-y">
            {shown.map((l) => {
              const m = META[l.action] ?? { label: l.action, cls: "bg-slate-100 text-slate-600" };
              const ap = l.appointment_id ? appts.get(l.appointment_id) : null;
              const st = ap?.staff_id ? staff.get(ap.staff_id) : null;
              const menu = ap?.service_name ? ap.service_name.replace(/全身通電/g, "全通") : null;
              const parentTsuden = /全身通電[（(]保護者|保護者[）)]/.test(ap?.note || "");
              // 「… / 担当名」で終わる detail は担当名を分離して色付け表示にする
              let detailText = l.detail || "";
              let staffName: string | null = null;
              if (st && detailText.endsWith(` / ${st.name}`)) {
                staffName = st.name;
                detailText = detailText.slice(0, detailText.length - ` / ${st.name}`.length);
              }
              // detail に担当が含まれていなくても（キャンセル等）、予約の担当を表示
              if (!staffName && st) staffName = st.name;
              const canLine = !!(l.appointment_id && ap?.line_user_id);
              const isTaikan = /体幹/.test(ap?.service_name || "") || /体幹/.test(l.detail || "");
              // 左の印: キャンセル=赤□ / 変更=グレー□ / それ以外は担当の色○（体幹教室=オレンジ）
              const isMoved = l.action === "moved";
              const isCancelled = l.action === "cancelled";
              const dotColor = isCancelled ? "#ef4444"
                : isMoved ? "#94a3b8"
                : isTaikan ? "#f97316"
                : (staffColor(staffName) || st?.color || "#94a3b8");
              // 名前の下線: 標準グレー / 担当ごとに色（体幹=オレンジ）/ キャンセルは赤
              const underlineColor = isCancelled ? "#ef4444"
                : isTaikan ? "#f97316"
                : (staffColor(staffName) || st?.color || "#94a3b8");
              return (
                <li key={l.id} className="flex items-center gap-1.5 px-2.5 py-2">
                  {/* 状態: 変更=折り返し矢印↪︎ / キャンセル=赤□ / 予約=担当の色○（阿部青・澁谷緑・萩原紫・林黄・体幹教室橙 …） */}
                  {isMoved ? (
                    <span className="inline-flex h-4 w-3 shrink-0 items-center justify-center text-[15px] leading-none text-slate-800" title={`${m.label}${staffName ? " / " + staffName : ""}`} aria-label={`${m.label}${staffName ? " / " + staffName : ""}`}>↪︎</span>
                  ) : (
                    <span className={`shrink-0 inline-block h-3 w-3 ${isCancelled ? "rounded-[3px]" : "rounded-full"}`} style={{ backgroundColor: dotColor }} title={`${m.label}${staffName ? " / " + staffName : ""}`} aria-label={`${m.label}${staffName ? " / " + staffName : ""}`} />
                  )}
                  {/* 名前（列を固定して整列・LINE友だちは押すと送信） */}
                  {canLine ? (
                    <button
                      type="button"
                      onClick={() => setMsgTarget({ appointmentId: l.appointment_id as string, name: l.patient_name || "" })}
                      title="押すとLINEメッセージを送れます"
                      className="w-20 shrink-0 truncate text-left text-sm font-bold text-slate-800 underline decoration-[1px] underline-offset-2 active:opacity-50"
                      style={{ textDecorationColor: underlineColor }}
                    >
                      {l.patient_name || "（未登録）"}
                    </button>
                  ) : (
                    <span className="w-20 shrink-0 truncate text-sm font-bold text-slate-800">{l.patient_name || "（未登録）"}</span>
                  )}
                  {/* 予約日時。列は固定幅で整列。変更行は「12/24 15:30」「→ 16:00」の
                      2段表示にして、横幅を取らずメニューも見えるようにする。 */}
                  {isMoved && detailText.includes("→") ? (
                    <span className="flex w-[5.25rem] shrink-0 flex-col whitespace-nowrap text-[12px] leading-tight tabnum text-slate-500" title={detailText}>
                      <span className="truncate">{detailText.slice(0, detailText.indexOf("→")).trim()}</span>
                      <span className="truncate">{detailText.slice(detailText.indexOf("→") + 1).trim()}</span>
                    </span>
                  ) : (
                    <span className="w-[5.25rem] shrink-0 overflow-hidden truncate whitespace-nowrap text-[12px] tabnum text-slate-500" title={detailText}>
                      {detailText}
                    </span>
                  )}
                  {/* オプション通電マーク ＋ メニュー */}
                  <span className="flex min-w-0 flex-1 items-center gap-1">
                    {parentTsuden && (
                      <span title="保護者・全身通電オプション" className="shrink-0 text-[11px] leading-none">⚡️</span>
                    )}
                    {menu && (
                      <span className="max-w-full truncate rounded bg-slate-100 px-1 py-0.5 text-[10px] font-bold text-slate-500">{menu}</span>
                    )}
                  </span>
                  {/* 予約取得時間 */}
                  <span className="shrink-0 text-[11px] tabnum text-slate-400">{fmt(l.created_at)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="mt-3 text-xs text-slate-400">
        予約の作成・日時／担当の変更・キャンセルを自動記録します（新しい順・最大300件）。ドラッグで誤って動かした場合もここで確認できます。
      </p>

      {msgTarget && (
        <SendMessageModal
          title={`${msgTarget.name || "この方"} さんへLINE送信`}
          endpoint="/api/admin/send-message"
          payload={{ appointmentId: msgTarget.appointmentId }}
          note="この予約者のLINEへ直接送ります（トーク一覧に出ない方にも届きます）。"
          sendLabel="LINEで送信"
          onClose={() => setMsgTarget(null)}
        />
      )}
    </div>
  );
}
