"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import AdminBoard from "./AdminBoard";
import CalendarView from "./CalendarView";
import { addDays, toDateStr } from "@/lib/booking";

// 管理の予定表示：トグル・今日・前後・日付・日数を1行にまとめた共通ツールバー＋本体
export default function AdminSchedule() {
  const [view, setView] = useState<"board" | "calendar">("board");
  const [curDate, setCurDate] = useState<string>(toDateStr(new Date()));
  const [calDays, setCalDays] = useState(3);

  useEffect(() => {
    const v = localStorage.getItem("abe_sched_view");
    if (v === "board" || v === "calendar") setView(v);
  }, []);
  function choose(v: "board" | "calendar") {
    setView(v);
    localStorage.setItem("abe_sched_view", v);
  }
  // 前後：カレンダーは表示日数ぶん、1日ボードは1日ずつ移動
  function shift(dir: number) {
    const step = view === "calendar" ? calDays : 1;
    setCurDate((d) => toDateStr(addDays(new Date(d + "T00:00:00"), dir * step)));
  }

  const arrowCls =
    "flex h-7 w-6 shrink-0 items-center justify-center rounded-md border border-slate-300 bg-white text-xs text-slate-500 active:bg-slate-100";

  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-1 gap-y-1">
        <div className="inline-flex shrink-0 rounded-md border border-slate-300 bg-white p-0.5">
          <button
            onClick={() => choose("board")}
            className={`rounded px-1.5 py-1 text-[11px] font-bold ${
              view === "board" ? "bg-blue-600 text-white" : "text-slate-600"
            }`}
          >
            ボード
          </button>
          <button
            onClick={() => choose("calendar")}
            className={`rounded px-1.5 py-1 text-[11px] font-bold ${
              view === "calendar" ? "bg-blue-600 text-white" : "text-slate-600"
            }`}
          >
            カレンダー
          </button>
        </div>
        <button onClick={() => shift(-1)} className={arrowCls} aria-label="前へ">
          ‹
        </button>
        <button
          onClick={() => setCurDate(toDateStr(new Date()))}
          className="shrink-0 rounded-md bg-blue-600 px-2 py-1 text-[11px] font-bold text-white active:bg-blue-700"
        >
          今日
        </button>
        <button onClick={() => shift(1)} className={arrowCls} aria-label="次へ">
          ›
        </button>
        <input
          type="date"
          value={curDate}
          onChange={(e) => e.target.value && setCurDate(e.target.value)}
          className="min-w-0 rounded-md border border-slate-300 px-1 py-1 text-[11px] text-slate-600"
        />

        <Link
          href="/admin/sales"
          style={{ backgroundColor: "#c9a24b" }}
          className="ml-auto flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-[11px] font-bold text-white active:opacity-90"
        >
          💰 個別売上
        </Link>

        {/* 表示日数の切替は「日付見出しを長押し」で行う（ツールバーをすっきり） */}
      </div>

      {view === "board" ? (
        <AdminBoard date={curDate} onShiftDay={shift} />
      ) : (
        <CalendarView start={curDate} days={calDays} onStartChange={setCurDate} onDaysChange={setCalDays} />
      )}
    </div>
  );
}
