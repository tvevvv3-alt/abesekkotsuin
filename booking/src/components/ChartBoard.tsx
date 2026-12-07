"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { loadAllStaff } from "@/lib/data";
import { minToLabel, toDateStr, WEEKDAY_LABELS } from "@/lib/booking";
import { ageAt } from "@/lib/pricing";
import type { Staff } from "@/lib/types";
import QuestionnaireForm from "@/components/QuestionnaireForm";
import { DEFAULT_SECTIONS, parseSections, toIntakeLinked, type QSection, type QValue } from "@/lib/questionnaire";
import { BodyMap, Pad, toStrokes, type MarkType, type Stroke } from "@/components/chart/marks";
import { learnLexicon } from "@/lib/lexicon";

const normName = (s: string | null | undefined) => (s || "").replace(/[\s　]/g, "").trim();
const TEAL = "#0d9488";

// Apple Pencil（Scribble）で入力欄にフォーカスすると iOS が画面を下げてしまう対策。
// フォーカス後に iOS の自動スクロールが落ち着いてから、入力欄を画面中央に保つ。
function keepInView(e: { currentTarget: HTMLElement }) {
  const el = e.currentTarget;
  setTimeout(() => { try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch { /* noop */ } }, 350);
}

type ApptRow = {
  id: string;
  patient_id: string | null;
  patient_name: string | null;
  date: string;
  start_min: number;
  end_min: number;
  status: string;
  service_id: string | null;
  service_name: string | null;
  staff_id: string | null;
};
type PatRow = {
  id: string;
  name: string;
  name_kana: string | null;
  birth_date: string | null;
  phone: string | null;
  chart_note: string | null;
};
type Person = {
  key: string;
  patient_id: string | null;
  name: string;
  name_kana: string | null;
  birth_date: string | null;
  phone: string | null;
  chart_note: string | null;
  visits: ApptRow[]; // 新しい順
  lastVisit: string | null;
  visitCount: number; // 当日以前の来院回数
  hasToday: boolean;
  hasFuture: boolean;
  todayStart: number; // 当日来院の最早時刻（分）。当日なしは Infinity
};

// 予約1件がどの「人（カルテ）」に属するかのキー。
// ★同じ端末（＝同じ電話番号で1つの患者台帳に相乗り）で、母が兄弟・友人を別々の名前で予約するケースが多い。
//   台帳名は予約のたびに最新の予約者名へ更新されてしまい当てにならないので、
//   「患者ID＋予約名」で常に名前ごとに別カルテとして扱う（台帳名との一致で畳まない）。
//   予約名が空のときだけ患者ID（台帳の1人）に寄せる。
const apptPersonKey = (a: ApptRow) => {
  const an = normName(a.patient_name);
  if (a.patient_id) return an ? a.patient_id + "|" + an : a.patient_id;
  return "name:" + an;
};

type ChartFields = {
  complaint: string;
  findings: string;
  treatment: string;
  progress: string;
  note: string;
  body_marks: Stroke[];
  memo_marks: Stroke[]; // その回の手書きメモ
};
const EMPTY: ChartFields = { complaint: "", findings: "", treatment: "", progress: "", note: "", body_marks: [], memo_marks: [] };

// 初診時ページ（問診票の内容＋人体図）。患者ごとに1件保存。
type JointView = "front" | "back" | "left" | "right";
type JointDrawing = Record<JointView, Stroke[]>;
type Intake = {
  sport: string;        // 競技名
  weekly_freq: string;  // 週何回
  symptom_area: string; // 症状部位
  onset: string;        // いつから
  history: string;      // 過去の既往
  body_marks: Stroke[]; // 全身図の描き込み
  memo_marks: Stroke[]; // 手書きメモ（自由記入）
  joint_details: Record<string, JointDrawing>; // 関節ごとの前後左右
  questionnaire: QValue; // 問診票の全回答
  submitted_at: string | null; // 患者がLINEから送信した日時
};
const EMPTY_INTAKE: Intake = { sport: "", weekly_freq: "", symptom_area: "", onset: "", history: "", body_marks: [], memo_marks: [], joint_details: {}, questionnaire: {}, submitted_at: null };
const emptyJoint = (): JointDrawing => ({ front: [], back: [], left: [], right: [] });
// 選択できる関節（全身図から拡大）
const JOINTS = ["頸部", "右肩", "左肩", "右肘", "左肘", "右手首", "左手首", "腰", "右股関節", "左股関節", "右膝", "左膝", "右足首", "左足首"];
const VIEWS: { key: JointView; label: string }[] = [
  { key: "front", label: "前面" }, { key: "back", label: "後面" }, { key: "left", label: "左側面" }, { key: "right", label: "右側面" },
];
function normIntake(row: Record<string, unknown> | null): Intake {
  if (!row) return { ...EMPTY_INTAKE, joint_details: {} };
  const jd: Record<string, JointDrawing> = {};
  const raw = row.joint_details;
  const obj = typeof raw === "string" ? safeParse(raw) : raw;
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const vv = (v || {}) as Record<string, unknown>;
      jd[k] = { front: toStrokes(vv.front), back: toStrokes(vv.back), left: toStrokes(vv.left), right: toStrokes(vv.right) };
    }
  }
  const q = typeof row.questionnaire === "string" ? safeParse(row.questionnaire) : row.questionnaire;
  return {
    sport: (row.sport as string) ?? "",
    weekly_freq: (row.weekly_freq as string) ?? "",
    symptom_area: (row.symptom_area as string) ?? "",
    onset: (row.onset as string) ?? "",
    history: (row.history as string) ?? "",
    body_marks: toStrokes(typeof row.body_marks === "string" ? safeParse(row.body_marks) : row.body_marks),
    memo_marks: toStrokes(typeof row.memo_marks === "string" ? safeParse(row.memo_marks) : row.memo_marks),
    joint_details: jd,
    questionnaire: (q && typeof q === "object" ? (q as QValue) : {}),
    submitted_at: (row.submitted_at as string) ?? null,
  };
}
function safeParse(s: unknown): unknown { try { return typeof s === "string" ? JSON.parse(s) : s; } catch { return null; } }

// ペン（手書き変換）向けのテキスト欄。スペース/改行/1字消す ボタンは
// 誤タップ（ペンの点）防止のため、テキスト枠から離れた「保存の列」に ChartEditKeys で置く。
type PenHandle = { insert: (s: string) => void; backspace: () => void; toggleCase: () => void };

const PenTextarea = forwardRef<PenHandle, {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  autoFocusOpen?: boolean;
}>(function PenTextarea({ value, onChange, placeholder, className, autoFocusOpen }, apiRef) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const caretRef = useRef<number | null>(null);
  // 開いた時にカーソルを点灯させる（末尾に配置）。症状・アプローチ用。
  useEffect(() => {
    if (!autoFocusOpen) return;
    const t = setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      try { el.focus(); const end = el.value.length; el.setSelectionRange(end, end); caretRef.current = end; } catch { /* noop */ }
    }, 120);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // ボタン操作は「こちらで覚えたカーソル位置(caretRef)」を基準に編集する。
  // テキスト欄へフォーカスを当て直さない＝再フォーカスによるScribbleの点やiOSのカーソルずれを防ぐ。
  const applyAt = (make: (start: number, end: number) => { next: string; caret: number } | null) => {
    const el = ref.current;
    const focused = !!el && typeof document !== "undefined" && document.activeElement === el;
    // 位置：フォーカス中に実選択があればそれを尊重。無ければ記録済みカーソル、最後は末尾。
    let start: number;
    let end: number;
    if (focused && el!.selectionStart != null && el!.selectionStart !== el!.selectionEnd) {
      start = el!.selectionStart;
      end = el!.selectionEnd;
    } else {
      const pos = caretRef.current ?? (focused && el!.selectionStart != null ? el!.selectionStart : value.length);
      start = pos;
      end = pos;
    }
    const r = make(start, end);
    if (!r) return;
    onChange(r.next);
    caretRef.current = r.caret;
    // ボタンは文字枠から離れた保存列にあり onClick（ペンを離した後に発火）なので、
    // ここでフォーカスを当て直してもScribbleの点は出ない。カーソルを常に点灯させるため再フォーカスする。
    requestAnimationFrame(() => { const e2 = ref.current; if (e2) { e2.focus(); try { e2.setSelectionRange(r.caret, r.caret); } catch { /* noop */ } } });
  };
  const insert = (s: string) => applyAt((start, end) => ({ next: value.slice(0, start) + s + value.slice(end), caret: start + s.length }));
  // backspace：選択があればその範囲、無ければカーソル直前の1文字を消す（キーボードの⌫と同じ）。
  const backspace = () => applyAt((start, end) => {
    if (start !== end) return { next: value.slice(0, start) + value.slice(end), caret: start };
    if (start > 0) return { next: value.slice(0, start - 1) + value.slice(start), caret: start - 1 };
    return null;
  });
  // 選択範囲（無ければカーソル直前の英字のかたまり）の大文字⇄小文字を切り替える。
  // iPad標準の手書き（Scribble）は小文字で出るため、書いた後にこれで大文字化できる。
  const toggleCase = () => applyAt((start, end) => {
    let s = start;
    let e = end;
    if (s === e) {
      let i = s;
      while (i > 0 && /[A-Za-z]/.test(value[i - 1])) i--;
      s = i;
      e = start;
    }
    if (s === e) return null;
    const seg = value.slice(s, e);
    const conv = /[a-z]/.test(seg) ? seg.toUpperCase() : seg.toLowerCase();
    if (conv === seg) return null;
    return { next: value.slice(0, s) + conv + value.slice(e), caret: e };
  });
  useImperativeHandle(apiRef, () => ({ insert, backspace, toggleCase }));
  // ペンでタップした位置にカーソルを置く（Scribbleで書かずにカーソル指定）。指・マウスは従来どおり。
  const penCaret = (e: ReactPointerEvent<HTMLTextAreaElement>) => {
    if (e.pointerType !== "pen") return;
    e.preventDefault();
    const el = ref.current;
    if (!el) return;
    el.focus();
    const d = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    let pos: number | null = null;
    try {
      if (typeof d.caretPositionFromPoint === "function") { const cp = d.caretPositionFromPoint(e.clientX, e.clientY); if (cp) pos = cp.offset; }
      else if (typeof d.caretRangeFromPoint === "function") { const r = d.caretRangeFromPoint(e.clientX, e.clientY); if (r) pos = r.startOffset; }
    } catch { /* noop */ }
    if (pos == null) pos = value.length;
    caretRef.current = pos;
    try { el.setSelectionRange(pos, pos); } catch { /* noop */ }
  };
  const trackCaret = () => { const el = ref.current; if (el && el.selectionStart != null) caretRef.current = el.selectionStart; };
  return (
    <textarea ref={ref} value={value} onChange={(e) => onChange(e.target.value)} onPointerDown={penCaret} onSelect={trackCaret} onKeyUp={trackCaret} onClick={trackCaret} onFocus={keepInView} placeholder={placeholder} autoCorrect="off" autoComplete="off" spellCheck={false} className={className} />
  );
});

// スペース／改行／大小／1字消す ボタン。テキスト枠から離れた「保存の列」に置く。
// タップの取りこぼしを防ぐため通常の onClick で実行する（文字枠から離れているのでScribble誤反応の心配なし）。
const chartNoScribble = { WebkitUserSelect: "none" as const, userSelect: "none" as const, WebkitTouchCallout: "none" as const };
function ChartEditKeys({ handle, hasValue }: { handle: React.RefObject<PenHandle>; hasValue: boolean }) {
  const btn = "select-none rounded-md border border-slate-300 px-3 py-2 text-xs font-bold text-slate-600 active:bg-slate-200 disabled:opacity-40";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" style={chartNoScribble} onClick={() => handle.current?.insert(" ")} className={btn}>␣ スペース</button>
      <button type="button" style={chartNoScribble} onClick={() => handle.current?.insert("\n")} className={btn}>↵ 改行</button>
      <button type="button" style={chartNoScribble} onClick={() => handle.current?.toggleCase()} disabled={!hasValue} className={btn}>⇧ 大/小</button>
      <button type="button" style={chartNoScribble} onClick={() => handle.current?.backspace()} disabled={!hasValue} className={btn}>⌫ 1字消す</button>
    </div>
  );
}

// 症状・アプローチ：上下2分割エディタ。
//  上＝テキスト箱（タップでカーソル指定。キーボードは基本出さず、⌨️で必要時のみ）。
//  下＝手書きフリースペース（ペンで書く→止めると自動変換し、上のカーソル位置に挿入）。
function SymptomPad({ value, onChange, placeholder }: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const caretRef = useRef<number | null>(null);
  const [kb, setKb] = useState(false); // キーボードを出すか（既定は出さない＝手書き中心）
  const [strokes, setStrokes] = useState<Stroke[]>([]);

  // 開いたらカーソルを点灯（末尾）。キーボードは出さない（inputMode=none）。
  useEffect(() => {
    const t = setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      try { el.focus(); const end = el.value.length; el.setSelectionRange(end, end); caretRef.current = end; } catch { /* noop */ }
    }, 120);
    return () => clearTimeout(t);
  }, []);

  const trackCaret = () => { const el = ref.current; if (el && el.selectionStart != null) caretRef.current = el.selectionStart; };
  const refocus = (pos: number) => requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* noop */ } } });

  const curPos = () => {
    const el = ref.current;
    if (el && document.activeElement === el && el.selectionStart != null) return el.selectionStart;
    return caretRef.current ?? value.length;
  };
  const insert = (s: string) => {
    const pos = Math.max(0, Math.min(curPos(), value.length));
    const next = value.slice(0, pos) + s + value.slice(pos);
    onChange(next);
    const caret = pos + s.length;
    caretRef.current = caret;
    refocus(caret);
  };
  const backspace = () => {
    const el = ref.current;
    const focused = el && document.activeElement === el;
    let s: number, e: number;
    if (focused && el!.selectionStart != null && el!.selectionStart !== el!.selectionEnd) { s = el!.selectionStart; e = el!.selectionEnd; }
    else { const p = Math.max(0, Math.min(curPos(), value.length)); s = p; e = p; }
    let caret = s;
    let next: string;
    if (s !== e) { next = value.slice(0, s) + value.slice(e); caret = s; }
    else if (s > 0) { next = value.slice(0, s - 1) + value.slice(s); caret = s - 1; }
    else return;
    onChange(next);
    caretRef.current = caret;
    refocus(caret);
  };
  const toggleCase = () => {
    const el = ref.current;
    const focused = el && document.activeElement === el;
    let s: number, e: number;
    if (focused && el!.selectionStart != null && el!.selectionStart !== el!.selectionEnd) { s = el!.selectionStart; e = el!.selectionEnd; }
    else { let p = Math.max(0, Math.min(curPos(), value.length)); let i = p; while (i > 0 && /[A-Za-z]/.test(value[i - 1])) i--; s = i; e = p; }
    if (s === e) return;
    const seg = value.slice(s, e);
    const conv = /[a-z]/.test(seg) ? seg.toUpperCase() : seg.toLowerCase();
    if (conv === seg) return;
    onChange(value.slice(0, s) + conv + value.slice(e));
    caretRef.current = e;
    refocus(e);
  };
  // 手書き→変換結果をカーソル位置へ挿入
  const onTranscribed = (t: string) => {
    const text = t.trim();
    if (!text) { setStrokes([]); return; }
    const pos = Math.max(0, Math.min(curPos(), value.length));
    const next = value.slice(0, pos) + text + value.slice(pos);
    onChange(next);
    const caret = pos + text.length;
    caretRef.current = caret;
    setStrokes([]);
    refocus(caret);
  };
  // ペンでタップした位置にカーソルを置く（上の箱では書かずにカーソル指定）
  const penCaret = (e: ReactPointerEvent<HTMLTextAreaElement>) => {
    if (e.pointerType !== "pen") return;
    e.preventDefault();
    const el = ref.current;
    if (!el) return;
    el.focus();
    const d = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    let pos: number | null = null;
    try {
      if (typeof d.caretPositionFromPoint === "function") { const cp = d.caretPositionFromPoint(e.clientX, e.clientY); if (cp) pos = cp.offset; }
      else if (typeof d.caretRangeFromPoint === "function") { const r = d.caretRangeFromPoint(e.clientX, e.clientY); if (r) pos = r.startOffset; }
    } catch { /* noop */ }
    if (pos == null) pos = value.length;
    caretRef.current = pos;
    try { el.setSelectionRange(pos, pos); } catch { /* noop */ }
  };
  const toggleKb = () => {
    setKb((prev) => {
      const next = !prev;
      requestAnimationFrame(() => { const el = ref.current; if (!el) return; if (next) el.focus(); else el.blur(); });
      return next;
    });
  };
  const btn = "select-none rounded-md border border-slate-300 px-3 py-2 text-xs font-bold text-slate-600 active:bg-slate-200 disabled:opacity-40";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 上：テキスト箱（タップでカーソル。キーボードは基本出さない） */}
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onPointerDown={penCaret}
        onSelect={trackCaret}
        onKeyUp={trackCaret}
        onClick={trackCaret}
        onFocus={keepInView}
        inputMode={kb ? "text" : "none"}
        placeholder={placeholder}
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        className="h-32 w-full resize-y rounded-md border border-slate-200 px-2 py-1 text-sm focus:border-teal-500 focus:outline-none"
      />
      {/* 編集ボタン */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" style={chartNoScribble} onClick={() => insert(" ")} className={btn}>␣ スペース</button>
        <button type="button" style={chartNoScribble} onClick={() => insert("\n")} className={btn}>↵ 改行</button>
        <button type="button" style={chartNoScribble} onClick={toggleCase} disabled={!value.length} className={btn}>⇧ 大/小</button>
        <button type="button" style={chartNoScribble} onClick={backspace} disabled={!value.length} className={btn}>⌫ 1字消す</button>
        <button type="button" style={chartNoScribble} onClick={toggleKb}
          className={`select-none rounded-md px-3 py-2 text-xs font-bold ${kb ? "bg-slate-700 text-white" : "border border-slate-300 text-slate-600 active:bg-slate-200"}`}>⌨️ キーボード</button>
      </div>
      {/* 下：手書きフリースペース（ペンで書く→カーソル位置へ挿入） */}
      <div className="mt-2 text-[11px] font-bold text-teal-600">✍️ ここに手書き（止めると上のカーソル位置へ入ります）</div>
      <div className="mt-1 rounded-lg border border-slate-200 p-2">
        <Pad strokes={strokes} onChange={setStrokes} penType="treat" penColor="#0f172a" aspect="2 / 1" onTranscribed={onTranscribed} />
        <div className="mt-1 flex justify-end">
          <button type="button" style={chartNoScribble} onClick={() => setStrokes([])} disabled={!strokes.length} className={btn}>消す</button>
        </div>
      </div>
    </div>
  );
}

export default function ChartBoard() {
  const supabase = useMemo(() => createClient(), []);
  const today = toDateStr(new Date());
  // URLの検索条件（?appt=&p=&n=&date=&staff=&from=）。個別売上/予約一覧から開く度に変わる＝その都度最新化の起点。
  const searchParams = useSearchParams();
  const navKey = searchParams.toString();

  const [staff, setStaff] = useState<Staff[]>([]);
  const [appts, setAppts] = useState<ApptRow[]>([]);
  const [freshAppt, setFreshAppt] = useState<ApptRow | null>(null); // クリックした予約の最新1件（全件取得に上書きされないよう別保持）
  const [freshDay, setFreshDay] = useState<ApptRow[]>([]); // 個別売上の対象日(salesDate)の予約を丸ごと最新化（「次の人」の並び用）
  const [pats, setPats] = useState<PatRow[]>([]);
  // 全件(appts)に「対象日の最新(freshDay)」と「クリックした最新1件(freshAppt)」を必ず優先合成した配列。
  // グループ化・並び・選択はこれを使う＝全件取得(load)が古くても、対象日とクリック予約は常に最新になる。
  const effAppts = useMemo<ApptRow[]>(() => {
    const override = new Map<string, ApptRow>();
    for (const a of freshDay) override.set(a.id, a);
    if (freshAppt) override.set(freshAppt.id, freshAppt);
    if (override.size === 0) return appts;
    const seen = new Set<string>();
    const merged = appts.map((a) => { seen.add(a.id); return override.get(a.id) ?? a; });
    for (const [id, a] of override) if (!seen.has(id)) merged.push(a);
    return merged;
  }, [appts, freshDay, freshAppt]);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "visiting" | "booked" | "repeat">("all");
  const [selKey, setSelKey] = useState<string | null>(null);
  const [tab, setTab] = useState<"hatsushin" | "keika">("keika");
  const [keikaView, setKeikaView] = useState<"list" | "cards">("list"); // 経過記録の表示：縦一覧／横並び
  const [openVisit, setOpenVisit] = useState<{ v: ApptRow; idx: number } | null>(null); // その回の詳細ページ（身体図＋手書きメモ）

  // 選択患者の明細
  const [chartMap, setChartMap] = useState<Record<string, ChartFields & { is_draft?: boolean }>>({});
  const [referrer, setReferrer] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // 初診時ページ
  const [intake, setIntake] = useState<Intake>(EMPTY_INTAKE);
  // 初診時の補足メモ（問診票JSON内の予約キーに保存＝DB列追加不要）
  const intakeMemo = typeof intake.questionnaire["__memo"] === "string" ? (intake.questionnaire["__memo"] as string) : "";
  const setIntakeMemo = (t: string) => setIntake((it) => ({ ...it, questionnaire: { ...it.questionnaire, __memo: t } }));
  const intakeMemoRef = useRef<PenHandle>(null);
  const [qSections, setQSections] = useState<QSection[]>(DEFAULT_SECTIONS);
  const [selJoint, setSelJoint] = useState<string | null>(null);
  const [jointPen, setJointPen] = useState<MarkType>("pain");
  const [intakeSaving, setIntakeSaving] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [autoSelDone, setAutoSelDone] = useState(false);
  const salesReloadedRef = useRef(false); // 自動選択で本人が見つからない時、最新を1回だけ読み直す
  // 個別売上の担当別一覧から来た場合の戻り先（?from=sales&staff=&date=）
  const [backSales, setBackSales] = useState<string | null>(null);
  // その日の個別売上順に「次の人」へ移動するための日付
  const [salesDate, setSalesDate] = useState<string | null>(null);
  // 個別売上の“表示順そのまま”の予約IDリスト（あれば時刻再構成より優先）
  const [salesSeqIds, setSalesSeqIds] = useState<string[] | null>(null);
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    if (sp.get("from") !== "sales") { setBackSales(null); setSalesDate(null); setSalesSeqIds(null); return; }
    const qs = new URLSearchParams();
    const staffId = sp.get("staff"); const d = sp.get("date");
    if (staffId) qs.set("staff", staffId);
    if (d) qs.set("date", d);
    setBackSales(`/admin/sales${qs.toString() ? `?${qs.toString()}` : ""}`);
    setSalesDate(d || null);
    // 個別売上が保存した「表示順の予約ID」を読む（同じ日付のときのみ採用）
    try {
      const raw = sessionStorage.getItem("chartDaySeq");
      if (raw) {
        const parsed = JSON.parse(raw) as { date?: string; ids?: string[] };
        if (parsed && Array.isArray(parsed.ids) && (!d || !parsed.date || parsed.date === d)) {
          setSalesSeqIds(parsed.ids);
        } else {
          setSalesSeqIds(null);
        }
      } else {
        setSalesSeqIds(null);
      }
    } catch { /* noop */ }
  }, [navKey]);

  const staffName = useCallback((id: string | null) => staff.find((s) => s.id === id)?.name ?? "", [staff]);

  // 全件取得（1000件上限を超えるぶんはページングで集める）
  const fetchAllAppts = useCallback(async () => {
    const PAGE = 1000;
    const out: ApptRow[] = [];
    for (let i = 0; i < 20; i++) {
      const { data, error } = await supabase
        .from("appointments")
        .select("id, patient_id, patient_name, date, start_min, end_min, status, service_id, service_name, staff_id")
        .neq("status", "cancelled")
        .order("date", { ascending: false })
        .range(i * PAGE, i * PAGE + PAGE - 1);
      if (error || !data || data.length === 0) break;
      out.push(...(data as ApptRow[]));
      if (data.length < PAGE) break;
    }
    return out;
  }, [supabase]);

  const load = useCallback(async () => {
    setLoading(true);
    const [st, ap, { data: pd }] = await Promise.all([
      loadAllStaff(supabase),
      fetchAllAppts(),
      supabase.from("patients").select("id, name, name_kana, birth_date, phone, chart_note").order("name"),
    ]);
    setStaff(st);
    setAppts(ap);
    setPats((pd as PatRow[]) ?? []);
    setLoading(false);
  }, [supabase, fetchAllAppts]);

  // マウント時＋個別売上/予約一覧から別の人を開く度（URLが変わる度）に最新取得し、自動選択をやり直す。
  // （Next.jsのルーターキャッシュで再マウントされなくても、URL変化で確実に最新化＝古い予約名の取り違えを防ぐ）
  useEffect(() => {
    setAutoSelDone(false);
    salesReloadedRef.current = false;
    load();
  }, [navKey, load]);

  // 個別売上の対象日(salesDate)の予約を丸ごとサーバー経由(常に最新)で取得（軽量＝その日だけ）。
  // ＝「次の人」の並びが、その日の最新の予約名で正しく作られる（古い名前で別人に統合→抜けるのを防ぐ）。
  useEffect(() => {
    if (!salesDate) { setFreshDay([]); return; }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/admin/appts-day?date=${encodeURIComponent(salesDate)}`, { cache: "no-store" });
        const j = (await res.json()) as { ok?: boolean; appts?: ApptRow[] };
        if (cancelled || !j.ok || !Array.isArray(j.appts)) return;
        setFreshDay(j.appts);
        setAutoSelDone(false);
        salesReloadedRef.current = false;
      } catch { /* 取得失敗時は従来データのまま */ }
    })();
    return () => { cancelled = true; };
  }, [salesDate, navKey]);

  // クリックした予約1件だけ「サーバー経由で常に最新」照合し、古ければその1件を差し替える（表示全体は壊さない）。
  // ＝ブラウザのキャッシュで古い予約名を読み、別人のカルテを開く／「次の人」から漏れる問題を軽量に防ぐ。
  useEffect(() => {
    const apptId = searchParams.get("appt");
    if (!apptId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/admin/appt?id=${encodeURIComponent(apptId)}`, { cache: "no-store" });
        const j = (await res.json()) as { ok?: boolean; appt?: ApptRow | null };
        if (cancelled || !j.ok || !j.appt) return;
        // 最新1件は別状態で保持（全件取得(load)に上書きされないよう、グループ化時に必ず優先合成する）。
        setFreshAppt(j.appt);
        setAutoSelDone(false);
        salesReloadedRef.current = false;
      } catch { /* 取得失敗時は従来データのまま */ }
    })();
    return () => { cancelled = true; };
  }, [navKey, searchParams]);

  // 予約一覧など別画面で名前を直したら、カルテ画面に戻った時に最新を反映（スピナーなしで静かに再取得）。
  useEffect(() => {
    const refresh = async () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const [ap, { data: pd }] = await Promise.all([
        fetchAllAppts(),
        supabase.from("patients").select("id, name, name_kana, birth_date, phone, chart_note").order("name"),
      ]);
      setAppts(ap);
      setPats((pd as PatRow[]) ?? []);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [fetchAllAppts, supabase]);

  // 問診票の質問定義（管理画面で編集した内容）を読み込み
  useEffect(() => {
    (async () => {
      try {
        const { data } = await supabase.from("settings").select("questionnaire_schema").eq("id", 1).maybeSingle();
        setQSections(parseSections((data as { questionnaire_schema?: unknown } | null)?.questionnaire_schema));
      } catch { /* 未マイグレーションなら既定 */ }
    })();
  }, [supabase]);

  // 患者（予約の氏名＋患者台帳）を1人にまとめる
  const persons = useMemo<Person[]>(() => {
    const map = new Map<string, Person>();
    const patById = new Map(pats.map((p) => [p.id, p]));
    for (const p of pats) {
      map.set(p.id, {
        key: p.id, patient_id: p.id, name: p.name, name_kana: p.name_kana, birth_date: p.birth_date,
        phone: p.phone, chart_note: p.chart_note, visits: [], lastVisit: null, visitCount: 0, hasToday: false, hasFuture: false, todayStart: Infinity,
      });
    }
    // 家族・友人など「同じ端末（患者ID）で名前を変えずに予約」したケース：
    // 予約一覧で名前を変更したら、その名前ごとに別カルテとして扱う（端末所有者名に埋もれない）。
    for (const a of effAppts) {
      const key = apptPersonKey(a);
      let person = map.get(key);
      if (!person) {
        // 台帳（患者ID）があれば かな・生年月日・電話・メモ は引き継ぐ（名前は予約名を使う）
        const rec = a.patient_id ? patById.get(a.patient_id) : undefined;
        person = {
          key, patient_id: a.patient_id, name: a.patient_name || rec?.name || "（未登録）",
          name_kana: rec?.name_kana ?? null, birth_date: rec?.birth_date ?? null,
          phone: rec?.phone ?? null, chart_note: rec?.chart_note ?? null,
          visits: [], lastVisit: null, visitCount: 0, hasToday: false, hasFuture: false, todayStart: Infinity,
        };
        map.set(key, person);
      }
      person.visits.push(a);
    }
    const arr: Person[] = [];
    for (const p of map.values()) {
      const vs = [...p.visits].sort((x, y) => y.date.localeCompare(x.date) || y.start_min - x.start_min);
      const pastOrToday = vs.filter((v) => v.date <= today);
      p.visits = vs;
      p.lastVisit = pastOrToday[0]?.date ?? null;
      p.visitCount = pastOrToday.length;
      p.hasToday = vs.some((v) => v.date === today);
      p.hasFuture = vs.some((v) => v.date > today);
      const todayVs = vs.filter((v) => v.date === today);
      p.todayStart = todayVs.length ? Math.min(...todayVs.map((v) => v.start_min)) : Infinity;
      arr.push(p);
    }
    // 台帳由来（key===patient_id）で来院0の人は、同じ患者ID、または同じ氏名の
    // 「来院のある人」がいれば重複なので隠す（別端末の同一人物を統合したあとの“空ダブり”も消える）。
    const pidWithVisits = new Set(arr.filter((p) => p.visits.length > 0 && p.patient_id).map((p) => p.patient_id));
    const nameWithVisits = new Set(arr.filter((p) => p.visits.length > 0).map((p) => normName(p.name)));
    const cleaned = arr.filter((p) => !(
      p.visits.length === 0 && p.patient_id && p.key === p.patient_id &&
      (pidWithVisits.has(p.patient_id) || nameWithVisits.has(normName(p.name)))
    ));
    // 当日の来院者を最上部（来院時刻の早い順）→ その他は最終来院が新しい順
    cleaned.sort((a, b) =>
      (Number(b.hasToday) - Number(a.hasToday)) ||
      (a.hasToday ? a.todayStart - b.todayStart : (b.lastVisit || "").localeCompare(a.lastVisit || "")) ||
      a.name.localeCompare(b.name, "ja")
    );
    return cleaned;
  }, [effAppts, pats, today]);

  // 個別売上から来たとき：その日（＋担当）の来院を個別売上と同じ並び（来院時刻順）で並べ、
  // 「前の人／次の人」へワンタップで移動できるようにする。
  const daySeqKeys = useMemo<string[]>(() => {
    if (!salesDate) return [];
    const apptById = new Map(effAppts.map((a) => [a.id, a]));
    // その日の全来院（時刻順）。誰も取りこぼさない“土台”。
    const dayAppts = effAppts
      .filter((a) => a.date === salesDate)
      .sort((x, y) => x.start_min - y.start_min);
    // 個別売上が渡した「表示順の予約ID」を先頭に、残りの当日予約を時刻順で補う（＝並びは個別売上準拠、取りこぼしゼロ）。
    const ordered: ApptRow[] = [];
    const usedIds = new Set<string>();
    if (salesSeqIds && salesSeqIds.length) {
      for (const id of salesSeqIds) {
        const a = apptById.get(id);
        if (a && !usedIds.has(a.id)) { ordered.push(a); usedIds.add(a.id); }
      }
    }
    for (const a of dayAppts) {
      if (!usedIds.has(a.id)) { ordered.push(a); usedIds.add(a.id); }
    }
    const seen = new Set<string>();
    const keys: string[] = [];
    for (const a of ordered) {
      const k = apptPersonKey(a);
      if (!seen.has(k)) { seen.add(k); keys.push(k); }
    }
    return keys;
  }, [salesDate, salesSeqIds, effAppts, pats]);

  const shown = useMemo(() => {
    const key = normName(q);
    return persons.filter((p) => {
      if (filter === "visiting" && !p.hasToday) return false;
      if (filter === "booked" && !p.hasFuture) return false;
      if (filter === "repeat" && p.visitCount < 2) return false;
      if (!key) return true;
      return (
        normName(p.name).includes(key) ||
        normName(p.name_kana).includes(key) ||
        (p.phone || "").replace(/[^0-9]/g, "").includes(q.replace(/[^0-9]/g, "")) && !!q.replace(/[^0-9]/g, "")
      );
    });
  }, [persons, q, filter]);

  const selected = useMemo(() => persons.find((p) => p.key === selKey) ?? null, [persons, selKey]);

  // 個別売上順の前後ナビ（selected 確定後に算出）
  const dayNav = useMemo(() => {
    if (!selected || daySeqKeys.length === 0) return null;
    const idx = daySeqKeys.indexOf(selected.key);
    if (idx === -1) return null;
    const byKey = (k: string | null) => (k ? persons.find((p) => p.key === k) ?? null : null);
    return {
      idx,
      total: daySeqKeys.length,
      prev: byKey(idx > 0 ? daySeqKeys[idx - 1] : null),
      next: byKey(idx < daySeqKeys.length - 1 ? daySeqKeys[idx + 1] : null),
    };
  }, [selected, daySeqKeys, persons]);

  // 患者を選んだら：経過記録（カルテ）＋初診時（問診票・人体図）＋紹介元を読み込み
  const openPerson = useCallback(async (p: Person) => {
    setSelKey(p.key);
    setTab("keika");
    setSelJoint(null);
    setMsg(null);
    setChartMap({});
    setReferrer(null);
    setIntake(EMPTY_INTAKE);

    const apptIds = p.visits.map((v) => v.id);
    // 経過記録（列未マイグレーションでも落ちないよう段階的に）
    const cm: Record<string, ChartFields & { is_draft?: boolean }> = {};
    if (apptIds.length) {
      let rows: Record<string, unknown>[] | null = null;
      const full = await supabase
        .from("chart_entries")
        .select("appointment_id, complaint, findings, progress, treatment, note, body_marks, memo_marks, is_draft")
        .in("appointment_id", apptIds);
      if (full.error) {
        // memo_marks 未マイグレーションでも body_marks は残す
        const mid = await supabase
          .from("chart_entries")
          .select("appointment_id, complaint, findings, progress, treatment, note, body_marks, is_draft")
          .in("appointment_id", apptIds);
        if (mid.error) {
          const base = await supabase
            .from("chart_entries")
            .select("appointment_id, complaint, findings, progress, treatment, note")
            .in("appointment_id", apptIds);
          rows = (base.data as Record<string, unknown>[] | null) ?? [];
        } else {
          rows = (mid.data as Record<string, unknown>[] | null) ?? [];
        }
      } else {
        rows = (full.data as Record<string, unknown>[] | null) ?? [];
      }
      rows.forEach((r) => {
        const bm = r.body_marks;
        const mm = r.memo_marks;
        // 「症状の変化」と「施術内容」は1つにまとめる。旧データの施術内容は症状欄へ統合（保存で正式に一本化）。
        const prog = ((r.progress as string) ?? "").trim();
        const treat = ((r.treatment as string) ?? "").trim();
        cm[r.appointment_id as string] = {
          complaint: (r.complaint as string) ?? "",
          findings: (r.findings as string) ?? "",
          progress: [prog, treat].filter(Boolean).join("\n"),
          treatment: "",
          note: (r.note as string) ?? "",
          body_marks: toStrokes(Array.isArray(bm) ? bm : (typeof bm === "string" && bm ? JSON.parse(bm) : [])),
          memo_marks: toStrokes(Array.isArray(mm) ? mm : (typeof mm === "string" && mm ? JSON.parse(mm) : [])),
          is_draft: (r.is_draft as boolean) ?? false,
        };
      });
    }
    setChartMap(cm);

    // 初診時（問診票の内容＋人体図）。テーブル未作成でも落ちない。
    if (p.patient_id) {
      try {
        const { data: it } = await supabase.from("patient_intake").select("*").eq("patient_id", p.patient_id).maybeSingle();
        setIntake(normIntake((it as Record<string, unknown>) ?? null));
      } catch { setIntake(EMPTY_INTAKE); }
    }

    // 紹介元（新患名簿の紹介者を氏名でリンク）
    try {
      const { data: np } = await supabase.from("new_patients").select("name, referrer, date").order("date", { ascending: false }).limit(3000);
      const key = normName(p.name);
      const hit = ((np as { name: string; referrer: string | null }[] | null) ?? []).find((r) => normName(r.name) === key && (r.referrer || "").trim());
      setReferrer(hit?.referrer?.trim() || null);
    } catch { setReferrer(null); }
  }, [supabase]);

  // 個別売上などから ?appt=<予約ID> / ?p=<patient_id> / ?n=<氏名> で開かれたら、その患者を自動で選択
  useEffect(() => {
    if (autoSelDone || loading || persons.length === 0) return;
    const sp = new URLSearchParams(window.location.search);
    const apptId = sp.get("appt");
    const p = sp.get("p");
    const n = sp.get("n");
    const patById = new Map(pats.map((pp) => [pp.id, pp]));
    let target: Person | null = null;

    // ① クリックした予約そのもの（appt id）を最優先で解決する。
    //    クリック予約は freshAppt（サーバー直取得＝常に最新）を使い、同じ端末(患者ID)で
    //    名前だけ違う家族・友人でも、必ず「その予約の人」を表示する（端末所有者に化けない）。
    if (apptId) {
      const a = (freshAppt && freshAppt.id === apptId ? freshAppt : effAppts.find((x) => x.id === apptId)) || null;
      if (!a) {
        // 予約データがまだ無い＝最新待ち。1回だけ読み直し、autoSelDoneは立てずに再試行する
        // （ここで患者IDへ落とすと端末所有者のカルテが出てしまうので、絶対に落とさない）。
        if (!salesReloadedRef.current) { salesReloadedRef.current = true; load(); }
        return;
      }
      const key = apptPersonKey(a);
      target = persons.find((x) => x.key === key) ?? null;
      if (!target) {
        // 一覧(persons)にまだ無い場合は、その予約の人物を合成して必ず表示する。
        const visits = effAppts
          .filter((x) => apptPersonKey(x) === key)
          .sort((x, y) => y.date.localeCompare(x.date) || y.start_min - x.start_min);
        const rec = a.patient_id ? patById.get(a.patient_id) : undefined;
        const past = visits.filter((v) => v.date <= today);
        target = {
          key, patient_id: a.patient_id, name: a.patient_name || rec?.name || "（未登録）",
          name_kana: rec?.name_kana ?? null, birth_date: rec?.birth_date ?? null, phone: rec?.phone ?? null,
          chart_note: rec?.chart_note ?? null, visits, lastVisit: past[0]?.date ?? null, visitCount: past.length,
          hasToday: visits.some((v) => v.date === today), hasFuture: visits.some((v) => v.date > today), todayStart: Infinity,
        };
      }
      openPerson(target);
      setAutoSelDone(true);
      return;
    }

    // ② 名前が分かっていれば「名前一致」を最優先（別名の別カルテ＝沖田壽朗/沖田直美を取り違えない）
    if (n) {
      target = persons.find((x) => normName(x.name) === normName(n) && (!p || x.patient_id === p))
        ?? persons.find((x) => normName(x.name) === normName(n)) ?? null;
    }
    // ③ 本人がまだ見つからない＝一覧が古い可能性 → 最新を1回だけ読み直して再解決（autoSelDoneは立てない）
    if (!target && n && !salesReloadedRef.current) {
      salesReloadedRef.current = true;
      load();
      return;
    }
    // ④ 最後の手段：患者ID一致（apptId の無い古いリンク対策のみ）
    if (!target && p) target = persons.find((x) => x.patient_id === p) ?? null;
    if (target) openPerson(target);
    setAutoSelDone(true);
  }, [autoSelDone, loading, persons, effAppts, freshAppt, pats, openPerson, load, today]);

  // 経過記録カードの編集（その場でchartMapを更新）
  const getEntry = (id: string): ChartFields & { is_draft?: boolean } => chartMap[id] ?? EMPTY;
  function updateEntry(id: string, patch: Partial<ChartFields>) {
    setChartMap((m) => ({ ...m, [id]: { ...(m[id] ?? EMPTY), ...patch } }));
  }
  // 1来院分のカルテ記録を保存
  async function saveEntry(v: ApptRow) {
    if (!selected) return;
    setSaving(true);
    setMsg(null);
    const d = getEntry(v.id);
    const base = {
      appointment_id: v.id,
      patient_id: selected.patient_id,
      staff_id: v.staff_id,
      date: v.date,
      complaint: (d.complaint || "").trim() || null,
      findings: (d.findings || "").trim() || null,
      progress: (d.progress || "").trim() || null,
      treatment: (d.treatment || "").trim() || null,
      note: (d.note || "").trim() || null,
      updated_at: new Date().toISOString(),
    };
    // 入力した語を辞書に記憶（次回以降の手書き読み取りの候補にする）
    learnLexicon([d.complaint, d.findings, d.progress, d.treatment, d.note].filter(Boolean).join(" "));
    const full = { ...base, body_marks: d.body_marks ?? [], memo_marks: d.memo_marks ?? [] };
    let marksSaved = true;
    let { error } = await supabase.from("chart_entries").upsert(full, { onConflict: "appointment_id" });
    if (error) {
      // memo_marks 未マイグレーションなら body_marks だけで再試行、さらに失敗なら最小列で
      const mid = { ...base, body_marks: d.body_marks ?? [] };
      ({ error } = await supabase.from("chart_entries").upsert(mid, { onConflict: "appointment_id" }));
      if (error) {
        marksSaved = false; // body_marks 列が無い＝人体図は保存できていない
        ({ error } = await supabase.from("chart_entries").upsert(base, { onConflict: "appointment_id" }));
      }
    }
    setSaving(false);
    // 人体図に描き込みがあるのに列が無くて保存できなかった場合は、はっきり知らせる（黙って成功にしない）
    if (!error && !marksSaved && (d.body_marks?.length || d.memo_marks?.length)) {
      setMsg("保存しました（※人体図はDBに列追加が必要です）");
    } else {
      setMsg(error ? "保存に失敗しました" : "保存しました");
    }
  }
  // 詳細ページを閉じる：内容があれば自動保存してから閉じる（人体図・手書きの消失を防ぐ）
  async function closeVisit() {
    const ov = openVisit;
    setOpenVisit(null);
    if (!ov || !selected) return;
    const d = getEntry(ov.v.id);
    const hasContent = !!((d.progress || "").trim() || (d.complaint || "").trim() || (d.findings || "").trim() || (d.note || "").trim() || d.body_marks?.length || d.memo_marks?.length);
    if (hasContent) { try { await saveEntry(ov.v); } catch { /* noop */ } }
  }
  // 経過記録（縦一覧）をまとめて保存：内容のある回だけ upsert
  async function saveAllEntries() {
    if (!selected) return;
    setSaving(true);
    setMsg(null);
    let err: unknown = null;
    for (const v of pastVisits) {
      const d = getEntry(v.id);
      const empty = !(d.progress || "").trim() && !(d.treatment || "").trim() && !(d.complaint || "").trim() && !(d.findings || "").trim() && !(d.note || "").trim() && !(d.body_marks?.length);
      if (empty) continue;
      const base = {
        appointment_id: v.id, patient_id: selected.patient_id, staff_id: v.staff_id, date: v.date,
        complaint: (d.complaint || "").trim() || null, findings: (d.findings || "").trim() || null,
        progress: (d.progress || "").trim() || null, treatment: (d.treatment || "").trim() || null,
        note: (d.note || "").trim() || null, updated_at: new Date().toISOString(),
      };
      const full = { ...base, body_marks: d.body_marks ?? [], memo_marks: d.memo_marks ?? [] };
      let { error } = await supabase.from("chart_entries").upsert(full, { onConflict: "appointment_id" });
      if (error) {
        const mid = { ...base, body_marks: d.body_marks ?? [] };
        ({ error } = await supabase.from("chart_entries").upsert(mid, { onConflict: "appointment_id" }));
        if (error) ({ error } = await supabase.from("chart_entries").upsert(base, { onConflict: "appointment_id" }));
      }
      if (error) err = error;
    }
    setSaving(false);
    setMsg(err ? "一部の保存に失敗しました" : "保存しました");
  }

  // 初診時ページ（問診票＋人体図）を保存
  async function saveIntake() {
    if (!selected?.patient_id) { setMsg("この患者は予約から登録されていないため初診時ページを保存できません"); return; }
    setIntakeSaving(true);
    setMsg(null);
    const linked = toIntakeLinked(intake.questionnaire, qSections);
    const row = {
      patient_id: selected.patient_id,
      sport: linked.sport || null,
      weekly_freq: linked.weekly_freq || null,
      symptom_area: linked.symptom_area || null,
      onset: linked.onset || null,
      history: linked.history || null,
      body_marks: intake.body_marks,
      memo_marks: intake.memo_marks,
      joint_details: intake.joint_details,
      questionnaire: intake.questionnaire,
      updated_at: new Date().toISOString(),
    };
    let { error } = await supabase.from("patient_intake").upsert(row, { onConflict: "patient_id" });
    if (error) {
      // questionnaire 列が未マイグレーションでも保存できるようにフォールバック
      const { questionnaire: _q, memo_marks: _m, ...base } = row;
      void _q; void _m;
      ({ error } = await supabase.from("patient_intake").upsert(base, { onConflict: "patient_id" }));
      if (!error) { setIntakeSaving(false); setMsg("保存しました（※問診票は列追加が必要です）"); return; }
    }
    setIntakeSaving(false);
    setMsg(error ? "初診時ページの保存に失敗しました（patient_intake の作成が必要です）" : "初診時ページを保存しました");
  }

  // 関節詳細の1ビューを更新
  function setJointView(joint: string, view: JointView, strokes: Stroke[]) {
    setIntake((it) => {
      const jd = { ...it.joint_details };
      const cur = jd[joint] ?? emptyJoint();
      jd[joint] = { ...cur, [view]: strokes };
      return { ...it, joint_details: jd };
    });
  }

  const statusBadge = (p: Person) =>
    p.hasToday ? { t: "来院中", c: "bg-teal-100 text-teal-700" }
    : p.hasFuture ? { t: "予約あり", c: "bg-blue-100 text-blue-700" }
    : p.visitCount >= 2 ? { t: "再来", c: "bg-slate-100 text-slate-500" }
    : { t: "初診", c: "bg-amber-100 text-amber-700" };

  // 実来院（当日以前）を古い順に（1回目＝初診）
  const pastVisits = useMemo(
    () => (selected ? [...selected.visits].filter((v) => v.date <= today).sort((a, b) => a.date.localeCompare(b.date) || a.start_min - b.start_min) : []),
    [selected, today]
  );

  return (
    <div className="flex h-[calc(100dvh-110px)] flex-col gap-2">
      {/* ── 上部バー：戻る＋検索（結果はドロップダウン）＋新規登録 ── */}
      <div className="flex flex-wrap items-center gap-2">
        {backSales && (
          <a href={backSales} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-2 text-sm font-bold text-white shadow-sm active:bg-blue-700">
            ← 個別売上に戻る
          </a>
        )}
        <div className="relative w-full max-w-xs">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="患者名・かな・電話番号で検索"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
          />
          {q.trim() && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-[65vh] overflow-y-auto rounded-xl border bg-white shadow-lg">
              <div className="sticky top-0 flex gap-1 border-b bg-white p-2 text-xs font-bold">
                {([["all", "すべて"], ["visiting", "来院中"], ["booked", "予約あり"], ["repeat", "再来"]] as const).map(([k, l]) => (
                  <button key={k} onClick={() => setFilter(k)}
                    className={`flex-1 whitespace-nowrap rounded-md px-0.5 py-1 text-[11px] ${filter === k ? "bg-teal-600 text-white" : "bg-slate-100 text-slate-500"}`}>
                    {l}
                  </button>
                ))}
              </div>
              {loading ? (
                <p className="py-8 text-center text-sm text-slate-400">読み込み中…</p>
              ) : shown.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-400">該当なし</p>
              ) : (
                shown.map((p) => {
                  const b = statusBadge(p);
                  const age = ageAt(p.birth_date, today);
                  const active = p.key === selKey;
                  return (
                    <button
                      key={p.key}
                      onClick={() => { openPerson(p); setQ(""); }}
                      className={`flex w-full items-center gap-2 border-b px-3 py-2.5 text-left ${active ? "bg-teal-50" : "active:bg-slate-50"}`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-bold text-slate-800">{p.name}</span>
                          {age != null && <span className="shrink-0 text-xs text-slate-400">{age}歳</span>}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">最終来院 {p.lastVisit ? p.lastVisit.replace(/-/g, "/") : "—"}</div>
                      </div>
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${b.c}`}>{b.t}</span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
        <button onClick={() => setAddOpen(true)} className="rounded-lg bg-teal-600 px-2.5 py-2 text-xs font-bold text-white active:bg-teal-700">＋ 新規登録</button>
      </div>

      {/* ── カルテ本体（全幅） ── */}
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto rounded-xl border bg-white">
        {!selected ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-400">上の検索から患者を選んでください</div>
        ) : (
          <div className="p-4">
            {/* 患者ヘッダー */}
            <div className="mb-3 flex flex-wrap items-center gap-2 border-b pb-3">
              <h1 className="text-xl font-bold text-slate-800">{selected.name}</h1>
              {/* 個別売上から来たとき：名前の右で、その日の個別売上順に前後の患者へ移動 */}
              {dayNav && (
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => dayNav.prev && openPerson(dayNav.prev)}
                    disabled={!dayNav.prev}
                    title={dayNav.prev ? `← ${dayNav.prev.name}` : "最初の人です"}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-bold text-slate-600 shadow-sm active:bg-slate-50 disabled:opacity-40"
                  >←</button>
                  <span className="min-w-[2.5rem] text-center text-[11px] font-bold text-slate-400">{dayNav.idx + 1}/{dayNav.total}</span>
                  <button
                    onClick={() => dayNav.next && openPerson(dayNav.next)}
                    disabled={!dayNav.next}
                    title={dayNav.next ? `${dayNav.next.name} →` : "最後の人です"}
                    className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1.5 text-sm font-bold text-white shadow-sm active:bg-teal-700 disabled:opacity-40"
                  >次の人 →</button>
                </div>
              )}
              {ageAt(selected.birth_date, today) != null && <span className="text-sm text-slate-500">{ageAt(selected.birth_date, today)}歳</span>}
              {(() => { const b = statusBadge(selected); return <span className={`rounded px-2 py-0.5 text-xs font-bold ${b.c}`}>{b.t}</span>; })()}
              {selected.phone && <span className="ml-auto text-xs text-slate-400">{selected.phone}</span>}
            </div>

            {/* サマリ */}
            <div className="mb-3 grid grid-cols-3 gap-2 text-center text-sm">
              {([["初診日", selected.visits.filter((v) => v.date <= today).slice(-1)[0]?.date?.replace(/-/g, "/") ?? "—"],
                 ["来院回数", `${selected.visitCount}回`],
                 ["紹介元", referrer || "—"]] as const).map(([l, v]) => (
                <div key={l} className="rounded-lg border bg-slate-50 px-2 py-1.5">
                  <div className="text-[10px] font-bold text-slate-400">{l}</div>
                  <div className="truncate text-sm font-bold text-slate-700">{v}</div>
                </div>
              ))}
            </div>

            {/* タブ */}
            <div className="mb-3 flex gap-4 border-b text-sm font-bold">
              {([["hatsushin", "初診時"], ["keika", "経過記録"]] as const).map(([k, l]) => (
                <button
                  key={k}
                  onClick={() => setTab(k)}
                  className={`-mb-px border-b-2 px-1 pb-2 ${tab === k ? "border-teal-600 text-teal-700" : "border-transparent text-slate-400"}`}
                >
                  {l}
                </button>
              ))}
            </div>

            {msg && <p className="mb-2 rounded-md bg-teal-50 px-3 py-1.5 text-sm font-bold text-teal-700">{msg}</p>}

            {/* ── 初診時ページ ── */}
            {tab === "hatsushin" && (
              <div>
                {!selected.patient_id && (
                  <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-700">この患者は予約から登録されていないため、初診時ページの保存はできません（閲覧のみ）。</p>
                )}
                {/* 概要（問診票から自動反映） */}
                {(() => {
                  const lk = toIntakeLinked(intake.questionnaire, qSections);
                  const chips: [string, string][] = [["競技", lk.sport], ["週何回", lk.weekly_freq], ["症状部位", lk.symptom_area], ["いつから", lk.onset], ["既往", lk.history]];
                  return (
                    <div className="mb-3 rounded-xl border bg-slate-50 p-2.5">
                      <div className="mb-1 flex items-center gap-2 text-[11px] font-bold text-slate-400">
                        問診票サマリ
                        {intake.submitted_at && <span className="rounded bg-emerald-100 px-1 text-[10px] font-bold text-emerald-700">患者送信 {new Date(intake.submitted_at).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" })}</span>}
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {chips.map(([l, v]) => (
                          <span key={l} className="text-sm"><span className="mr-1 text-[11px] font-bold text-teal-600">{l}</span><span className="font-bold text-slate-700">{v || "—"}</span></span>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                <div className="grid gap-4 lg:grid-cols-2">
                  {/* 左：人体図＋メモ */}
                  <div className="space-y-3">
                    <div className="rounded-xl border p-3">
                      <div className="mb-2 text-sm font-bold text-slate-600">人体図（痛み・損傷部位）</div>
                      <BodyMap value={intake.body_marks} onChange={(bm) => setIntake((it) => ({ ...it, body_marks: bm }))} />
                    </div>
                    <div className="flex flex-col rounded-xl border p-3">
                      <div className="mb-1 text-sm font-bold text-slate-600">メモ（補足・申し送り）</div>
                      <PenTextarea ref={intakeMemoRef} value={intakeMemo} onChange={setIntakeMemo}
                        placeholder="施術内容・申し送りなど"
                        className="min-h-[320px] w-full flex-1 resize-y rounded-md border border-slate-200 px-2 py-1 text-sm focus:border-teal-500 focus:outline-none" />
                    </div>
                  </div>

                  {/* 右：問診票（全項目・編集可。初診時は省スペース2列表示） */}
                  <div>
                    <div className="mb-2 text-sm font-bold text-slate-600">問診票</div>
                    <QuestionnaireForm value={intake.questionnaire} onChange={(q) => setIntake((it) => ({ ...it, questionnaire: q }))} sections={qSections} compact />
                  </div>
                </div>

                {/* メモの スペース/改行/1字消す を保存ボタンの横にまとめる（文字枠から離しペンの誤反応＝点を防止） */}
                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  <ChartEditKeys handle={intakeMemoRef} hasValue={!!intakeMemo.length} />
                  <button onClick={saveIntake} disabled={intakeSaving || !selected.patient_id} className="rounded-lg bg-teal-600 px-6 py-2 text-sm font-bold text-white active:bg-teal-700 disabled:opacity-50">{intakeSaving ? "保存中…" : "初診時ページを保存"}</button>
                </div>
              </div>
            )}

            {/* ── 経過記録ページ ── */}
            {tab === "keika" && (
              <div>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <div className="inline-flex overflow-hidden rounded-lg border">
                    <button onClick={() => setKeikaView("list")} className={`px-3 py-1 text-xs font-bold ${keikaView === "list" ? "bg-teal-600 text-white" : "bg-white text-slate-500"}`}>一覧（縦）</button>
                    <button onClick={() => setKeikaView("cards")} className={`px-3 py-1 text-xs font-bold ${keikaView === "cards" ? "bg-teal-600 text-white" : "bg-white text-slate-500"}`}>横並び</button>
                  </div>
                  <span className="text-xs text-slate-400">{keikaView === "list" ? "複数回をまとめて確認・記入" : "横スクロールで見比べ"}</span>
                  <button onClick={() => setTab("hatsushin")} className="ml-auto rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-700 active:bg-teal-100">初診時を見る ›</button>
                </div>
                {pastVisits.length === 0 ? (
                  <p className="rounded-lg border bg-slate-50 py-6 text-center text-sm text-slate-400">来院記録がありません</p>
                ) : keikaView === "list" ? (
                  <div className="space-y-2">
                    {pastVisits.map((v, i) => {
                      const d = getEntry(v.id);
                      return (
                        <div key={v.id} className="flex gap-3 rounded-xl border p-3">
                          <button onClick={() => setOpenVisit({ v, idx: i })} title="この回のページを開く（身体図・手書きメモ）"
                            className="w-14 shrink-0 rounded-lg px-1 py-1 text-center hover:bg-teal-50 active:bg-teal-100">
                            <div className="text-sm font-bold text-teal-600 underline decoration-teal-300 underline-offset-2">{i === 0 ? "初診" : `${i + 1}回`}</div>
                            <div className="mt-0.5 text-[11px] font-bold text-slate-500">{v.date.slice(5).replace("-", "/")}</div>
                            <div className="text-[10px] text-slate-400">（{WEEKDAY_LABELS[new Date(v.date + "T00:00:00").getDay()]}）</div>
                            <div className="text-[10px] text-slate-400">{minToLabel(v.start_min)}</div>
                          </button>
                          <textarea value={d.progress} onChange={(e) => updateEntry(v.id, { progress: e.target.value })} onBlur={() => saveEntry(v)} onFocus={keepInView} rows={3} autoCorrect="off" autoComplete="off" spellCheck={false}
                            placeholder="症状・アプローチ（例）出力四肢低い→脊柱通電"
                            className="min-w-0 flex-1 resize-y rounded-md border border-slate-200 px-2 py-1 text-sm focus:border-teal-500 focus:outline-none" />
                        </div>
                      );
                    }).reverse()}
                    <div className="pt-1 text-right">
                      <button onClick={saveAllEntries} disabled={saving} className="rounded-lg bg-teal-600 px-6 py-2 text-sm font-bold text-white active:bg-teal-700 disabled:opacity-50">{saving ? "保存中…" : "まとめて保存"}</button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-3 overflow-x-auto pb-2">
                    {pastVisits.map((v, i) => {
                      const d = getEntry(v.id);
                      return (
                        <div key={v.id} className="flex w-64 shrink-0 flex-col rounded-xl border">
                          <div className="rounded-t-xl bg-slate-50 px-3 py-2 text-center text-sm font-bold text-slate-700">
                            {i === 0 ? "初診（1回目）" : `${i + 1}回目`}
                          </div>
                          <div className="flex-1 space-y-2 p-3">
                            <div>
                              <div className="mb-0.5 text-[11px] font-bold text-teal-600">📅 日付</div>
                              <div className="rounded-md bg-slate-100 px-2 py-1 text-sm font-bold text-slate-700">
                                {v.date.replace(/-/g, "/")}（{WEEKDAY_LABELS[new Date(v.date + "T00:00:00").getDay()]}）{minToLabel(v.start_min)}
                              </div>
                            </div>
                            <div>
                              <div className="mb-0.5 text-[11px] font-bold text-teal-600">📊 症状・アプローチ</div>
                              <textarea value={d.progress} onChange={(e) => updateEntry(v.id, { progress: e.target.value })} onFocus={keepInView} rows={9} placeholder="症状に対してのアプローチを横に。例）出力四肢低い→脊柱通電" autoCorrect="off" autoComplete="off" spellCheck={false} className="w-full resize-y rounded-md border border-slate-200 px-2 py-1 text-sm focus:border-teal-500 focus:outline-none" />
                            </div>
                          </div>
                          <div className="border-t p-2 text-right">
                            <button onClick={() => saveEntry(v)} disabled={saving} className="rounded-lg bg-teal-600 px-4 py-1.5 text-xs font-bold text-white active:bg-teal-700 disabled:opacity-50">保存</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {addOpen && <AddPatientModal supabase={supabase} onClose={() => setAddOpen(false)} onAdded={async (id) => { setAddOpen(false); await load(); setSelKey(id); }} />}

      {/* その回の詳細ページ（身体図＋手書きメモ＋症状・アプローチ） */}
      {openVisit && (() => {
        const v = openVisit.v;
        const i = openVisit.idx;
        const d = getEntry(v.id);
        const title = i === 0 ? "初診（1回目）" : `${i + 1}回目`;
        return (
          <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/40 p-3 sm:p-6" onClick={closeVisit}>
            <div className="w-full max-w-5xl rounded-2xl bg-white p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-teal-50 px-2 py-0.5 text-sm font-bold text-teal-700">{title}</span>
                <span className="text-sm font-bold text-slate-700">{selected?.name}</span>
                <span className="text-xs text-slate-500">{v.date.replace(/-/g, "/")}（{WEEKDAY_LABELS[new Date(v.date + "T00:00:00").getDay()]}）{minToLabel(v.start_min)}</span>
                {backSales && (
                  <a href={backSales} onClick={async (e) => {
                    e.preventDefault();
                    const ov = openVisit;
                    if (ov && selected) {
                      const dd = getEntry(ov.v.id);
                      const has = !!((dd.progress || "").trim() || (dd.complaint || "").trim() || (dd.findings || "").trim() || (dd.note || "").trim() || dd.body_marks?.length || dd.memo_marks?.length);
                      if (has) { try { await saveEntry(ov.v); } catch { /* noop */ } }
                    }
                    window.location.href = backSales;
                  }} className="ml-auto inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm active:bg-blue-700">
                    ← 個別売上に戻る
                  </a>
                )}
                <button onClick={closeVisit} className={`${backSales ? "" : "ml-auto"} rounded px-2 text-lg text-slate-400 active:bg-slate-100`}>✕</button>
              </div>
              <div className="grid items-stretch gap-4 lg:grid-cols-2">
                <div className="flex flex-col">
                  <div className="flex flex-1 flex-col rounded-xl border p-3">
                    <div className="mb-2 text-sm font-bold text-slate-600">人体図（痛み・損傷部位）</div>
                    <BodyMap value={d.body_marks} onChange={(bm) => updateEntry(v.id, { body_marks: bm })} />
                  </div>
                </div>
                <div className="flex flex-col">
                  <div className="flex flex-1 flex-col rounded-xl border p-3">
                    <div className="mb-1 text-[11px] font-bold text-teal-600">📊 症状・アプローチ</div>
                    <SymptomPad value={d.progress} onChange={(val) => updateEntry(v.id, { progress: val })}
                      placeholder="症状に対してのアプローチを横に。例）出力四肢低い→脊柱通電" />
                  </div>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                <button onClick={closeVisit} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold text-slate-600 active:bg-slate-100">閉じる</button>
                <button onClick={() => saveEntry(v)} disabled={saving} className="rounded-lg bg-teal-600 px-6 py-2 text-sm font-bold text-white active:bg-teal-700 disabled:opacity-50">{saving ? "保存中…" : "保存"}</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

// 来院履歴テーブル
function VisitTable({
  visits, chartMap, today, staffName, onPick, selId, compact,
}: {
  visits: ApptRow[];
  chartMap: Record<string, ChartFields & { is_draft?: boolean }>;
  today: string;
  staffName: (id: string | null) => string;
  onPick: (v: ApptRow) => void;
  selId: string | null;
  compact?: boolean;
}) {
  const rows = compact ? visits.filter((v) => v.date <= today).slice(0, 6) : visits;
  if (rows.length === 0) return <p className="py-6 text-center text-sm text-slate-400">来院履歴はありません</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-slate-400">
            <th className="py-1.5 pr-2 font-bold">日付</th>
            <th className="py-1.5 pr-2 font-bold">症状・アプローチ（抜粋）</th>
            <th className="py-1.5 pr-2 font-bold">担当</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((v) => {
            const c = chartMap[v.id];
            const future = v.date > today;
            return (
              <tr
                key={v.id}
                onClick={() => onPick(v)}
                className={`cursor-pointer border-b align-top last:border-0 ${v.id === selId ? "bg-teal-50" : "hover:bg-slate-50"}`}
              >
                <td className="whitespace-nowrap py-2 pr-2">
                  <span className="font-bold text-slate-700">{v.date.slice(5).replace("-", "/")}</span>
                  {v.date === today && <span className="ml-1 rounded bg-teal-600 px-1 text-[10px] font-bold text-white">本日</span>}
                  {future && <span className="ml-1 rounded bg-blue-100 px-1 text-[10px] font-bold text-blue-600">予約</span>}
                </td>
                <td className="py-2 pr-2 text-slate-600">
                  <span className="line-clamp-2">{[(c?.progress || "").trim(), (c?.treatment || "").trim()].filter(Boolean).join(" / ") || v.service_name || "—"}</span>
                </td>
                <td className="whitespace-nowrap py-2 pr-2 text-slate-500">{staffName(v.staff_id) || "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// 簡易な関節線画（下地のプレースホルダ）。public/joints/ に画像を置けば差し替わる。
function JointSketch({ view }: { view: JointView }) {
  const g = { fill: "none", stroke: "#cbd5e1", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (view === "front" || view === "back") {
    return (
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full">
        <g {...g}>
          <path d="M40,6 C37,24 37,36 44,45 L56,45 C63,36 63,24 60,6" />
          <path d="M44,57 C40,74 40,86 43,96 M56,57 C60,74 60,86 57,96" />
          {view === "front" ? (
            <>
              <ellipse cx="50" cy="51" rx="15" ry="8" />
              <circle cx="50" cy="50" r="6" />
            </>
          ) : (
            <>
              <circle cx="44" cy="51" r="5" />
              <circle cx="56" cy="51" r="5" />
              <line x1="50" y1="45" x2="50" y2="58" />
            </>
          )}
        </g>
      </svg>
    );
  }
  const flip = view === "left" ? "translate(100,0) scale(-1,1)" : undefined;
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full">
      <g {...g} transform={flip}>
        <path d="M44,6 C41,26 41,38 45,47" />
        <path d="M60,6 C64,26 61,38 56,45" />
        <ellipse cx="53" cy="51" rx="11" ry="12" />
        <path d="M46,58 C42,76 42,86 45,96" />
        <path d="M58,56 C61,76 59,86 56,96" />
      </g>
    </svg>
  );
}


// 新規患者の簡易登録
function AddPatientModal({
  supabase, onClose, onAdded,
}: {
  supabase: ReturnType<typeof createClient>;
  onClose: () => void;
  onAdded: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [kana, setKana] = useState("");
  const [birth, setBirth] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    const nm = name.replace(/[\s　]/g, "").trim();
    if (!nm) { setErr("お名前を入力してください"); return; }
    setBusy(true);
    setErr(null);
    // 患者番号を採番（B + 通し番号。book_appointment と同じ方式）
    const { count } = await supabase.from("patients").select("id", { count: "exact", head: true });
    const num = "B" + String((count ?? 0) + 1).padStart(5, "0");
    const { data, error } = await supabase
      .from("patients")
      .insert({ patient_number: num, name: nm, name_kana: kana.replace(/[\s　]/g, "").trim() || null, birth_date: birth || null, phone: phone.trim() || null })
      .select("id")
      .single();
    setBusy(false);
    if (error || !data) { setErr("登録に失敗しました：" + (error?.message || "?")); return; }
    onAdded((data as { id: string }).id);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl">
        <h2 className="mb-3 text-base font-bold text-slate-800">患者の新規登録</h2>
        <div className="space-y-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="お名前（漢字フルネーム）" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input value={kana} onChange={(e) => setKana(e.target.value)} placeholder="ふりがな" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input value={birth} onChange={(e) => setBirth(e.target.value)} type="date" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="電話番号" inputMode="tel" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>
        {err && <p className="mt-2 rounded bg-red-50 px-2 py-1 text-sm text-red-600">{err}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg border px-4 py-2 text-sm font-bold text-slate-600 active:bg-slate-100">キャンセル</button>
          <button onClick={save} disabled={busy} className="rounded-lg bg-teal-600 px-5 py-2 text-sm font-bold text-white active:bg-teal-700 disabled:opacity-50">{busy ? "登録中…" : "登録"}</button>
        </div>
      </div>
    </div>
  );
}
