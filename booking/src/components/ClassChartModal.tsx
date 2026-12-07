"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { createClient } from "@/lib/supabase/client";
import { minToLabel } from "@/lib/booking";
import { Pad, toStrokes, type Stroke } from "@/components/chart/marks";

const PER_COURSE = 8; // 8回で1クール
const safeParse = (s: unknown): unknown => { try { return typeof s === "string" ? JSON.parse(s) : s; } catch { return null; } };
const asStrokes = (v: unknown): Stroke[] => toStrokes(typeof v === "string" ? safeParse(v) : v);

// 内容に合わせて高さが自動で伸びるテキストエリア（内部スクロール無し＝書いた分を全部表示）
// withBackspace=true で、ペン変換の誤字をカーソル位置から1文字ずつ消せる「⌫ 1字消す」を表示。
// テキストエリアの操作API（ボタンやパッドから呼ぶ）。
type PenHandle = {
  insert: (s: string) => void;
  backspace: () => void;
  insertSmart: (s: string) => void; // 文字起こし結果を「今のカーソル位置」に挿入（未指定なら末尾）
};

const AutoTextarea = forwardRef<PenHandle, {
  value: string;
  onChange?: (v: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
}>(function AutoTextarea({ value, onChange, disabled, placeholder, className }, apiRef) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const caretRef = useRef<number | null>(null); // 明示的に置かれたカーソル位置（null＝末尾に追記）
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(fit, [value]);
  const applyAt = (make: (start: number, end: number) => { next: string; caret: number } | null) => {
    if (!onChange) return;
    const el = ref.current;
    const hasSel = el && el.selectionStart != null;
    const start = hasSel ? el!.selectionStart : value.length;
    const end = hasSel ? el!.selectionEnd : value.length;
    const r = make(start, end);
    if (!r) return;
    onChange(r.next);
    caretRef.current = r.caret;
    requestAnimationFrame(() => { const e2 = ref.current; if (e2) { e2.focus(); try { e2.setSelectionRange(r.caret, r.caret); } catch { /* noop */ } } });
  };
  const insert = (s: string) => applyAt((start, end) => ({ next: value.slice(0, start) + s + value.slice(end), caret: start + s.length }));
  const backspace = () => applyAt((start, end) => {
    if (start !== end) return { next: value.slice(0, start) + value.slice(end), caret: start };
    if (start > 0) return { next: value.slice(0, start - 1) + value.slice(start), caret: start - 1 };
    return null;
  });
  // 文字起こし結果を「今カーソルがある位置」に挿入。カーソル未指定なら末尾へ（従来どおり改行区切り）。
  const insertSmart = (s: string) => {
    if (!onChange) return;
    const text = s.trim();
    if (!text) return;
    const el = ref.current;
    let pos = caretRef.current;
    if (pos == null && el && el.selectionStart != null && document.activeElement === el) pos = el.selectionStart;
    if (pos == null) pos = value.length;
    pos = Math.max(0, Math.min(pos, value.length));
    const atEnd = pos >= value.length;
    const ins = atEnd && value && !value.endsWith("\n") ? "\n" + text : text;
    const next = value.slice(0, pos) + ins + value.slice(pos);
    onChange(next);
    const caret = pos + ins.length;
    caretRef.current = caret;
    requestAnimationFrame(() => { const e2 = ref.current; if (e2) { try { e2.setSelectionRange(caret, caret); } catch { /* noop */ } } });
  };
  useImperativeHandle(apiRef, () => ({ insert, backspace, insertSmart }));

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
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => { onChange?.(e.target.value); fit(); }}
      onPointerDown={penCaret}
      onSelect={trackCaret}
      onKeyUp={trackCaret}
      onClick={trackCaret}
      disabled={disabled}
      placeholder={placeholder}
      rows={2}
      autoCorrect="off"
      autoCapitalize="none"
      autoComplete="off"
      spellCheck={false}
      className={className}
    />
  );
});

// touch-none＝Apple PencilのScribbleにペンを渡さない（ボタン上で点が書かれるのを防ぐ）
const noScribble = { touchAction: "none" as const, WebkitUserSelect: "none" as const, userSelect: "none" as const, WebkitTouchCallout: "none" as const };
const editBtn = "touch-none select-none rounded-md border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600 active:bg-slate-100 disabled:opacity-40";

// スペース／改行／1字消す ボタン（カーソル位置に作用。ペンで押しても手書きにならない）
function EditKeys({ handle, hasValue, disabled }: { handle: React.RefObject<PenHandle>; hasValue: boolean; disabled?: boolean }) {
  return (
    <>
      <button type="button" style={noScribble} onPointerDown={(e) => { e.preventDefault(); handle.current?.insert(" "); }} disabled={disabled} className={editBtn}>␣ スペース</button>
      <button type="button" style={noScribble} onPointerDown={(e) => { e.preventDefault(); handle.current?.insert("\n"); }} disabled={disabled} className={editBtn}>↵ 改行</button>
      <button type="button" style={noScribble} onPointerDown={(e) => { e.preventDefault(); handle.current?.backspace(); }} disabled={disabled || !hasValue} className={editBtn}>⌫ 1字消す</button>
    </>
  );
}

// 手書き（文字起こし）トグル＋パッド。変換結果はカーソル位置へ挿入する。
// showEditKeys=true のときは スペース/改行/1字消す もこの行に並べる（従来レイアウト）。
function PenToolbar({ handle, hasValue, disabled, showEditKeys = true }: {
  handle: React.RefObject<PenHandle>;
  hasValue: boolean;
  disabled?: boolean;
  showEditKeys?: boolean;
}) {
  const [penOpen, setPenOpen] = useState(false);
  const [penStrokes, setPenStrokes] = useState<Stroke[]>([]);
  const onTranscribed = (t: string) => { handle.current?.insertSmart(t); setPenStrokes([]); };
  return (
    <div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {showEditKeys && <EditKeys handle={handle} hasValue={hasValue} disabled={disabled} />}
        <button type="button" style={noScribble} onPointerDown={(e) => { e.preventDefault(); setPenOpen((o) => !o); }} disabled={disabled}
          className={`touch-none select-none rounded-md px-3 py-1.5 text-xs font-bold ${penOpen ? "bg-orange-600 text-white" : "border border-orange-300 text-orange-700"} disabled:opacity-40`}>
          {penOpen ? "✍️ 手書きを閉じる" : "✍️ 手書きで文字起こし"}
        </button>
      </div>
      {penOpen && !disabled && (
        <div className="mt-2 rounded-lg border border-slate-200 p-2">
          <Pad strokes={penStrokes} onChange={setPenStrokes} penType="treat" penColor="#0f172a" aspect="3 / 1" onTranscribed={onTranscribed} />
          <div className="mt-1 flex items-center justify-between">
            <p className="text-[11px] text-slate-400">手書きして止めると自動で変換され、<b>カーソルの位置</b>に挿入されます。</p>
            <button type="button" style={noScribble} onPointerDown={(e) => { e.preventDefault(); setPenStrokes([]); }} disabled={!penStrokes.length} className={editBtn}>消す</button>
          </div>
        </div>
      )}
    </div>
  );
}

type Visit = { id: string; date: string; start_min: number; status: string };

// 体幹教室カルテ（8回枠）。日付は予約から自動、各回は自由メモ。
export default function ClassChartModal({
  name, classId, supabase, onClose,
}: {
  name: string;
  classId: string;
  supabase: ReturnType<typeof createClient>;
  onClose: () => void;
}) {
  const [visits, setVisits] = useState<Visit[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [bodyMarks, setBodyMarks] = useState<Record<string, Stroke[]>>({});
  const [memoMarks, setMemoMarks] = useState<Record<string, Stroke[]>>({});
  const [openVisit, setOpenVisit] = useState<{ v: Visit; no: number } | null>(null);
  const [memo, setMemo] = useState("");
  const memoRef = useRef<PenHandle>(null);
  const detailRef = useRef<PenHandle>(null);
  const [sport, setSport] = useState("");
  const [grade, setGrade] = useState("");
  const [team, setTeam] = useState("");
  const [course, setCourse] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const { data: ap } = await supabase
      .from("appointments")
      .select("id, date, start_min, status")
      .eq("service_id", classId)
      .eq("patient_name", name)
      .neq("status", "cancelled")
      .order("date")
      .order("start_min");
    const vs = (ap as Visit[]) ?? [];
    setVisits(vs);
    // 各回メモ＋身体図＋手書きメモ（テーブル・列が未作成でも落ちない）
    const nm: Record<string, string> = {};
    const bm: Record<string, Stroke[]> = {};
    const mm: Record<string, Stroke[]> = {};
    const ids = vs.map((v) => v.id);
    if (ids.length) {
      const full = await supabase.from("class_notes").select("appointment_id, note, body_marks, memo_marks").in("appointment_id", ids);
      const rows = full.error
        ? ((await supabase.from("class_notes").select("appointment_id, note").in("appointment_id", ids)).data as Record<string, unknown>[] | null)
        : (full.data as Record<string, unknown>[] | null);
      (rows ?? []).forEach((r) => {
        const id = r.appointment_id as string;
        nm[id] = (r.note as string | null) ?? "";
        bm[id] = asStrokes(r.body_marks);
        mm[id] = asStrokes(r.memo_marks);
      });
    }
    setNotes(nm);
    setBodyMarks(bm);
    setMemoMarks(mm);
    // 全体メモ＋競技/学年/チーム（列が無くても落ちない）
    type Mem = { note?: string | null; sport?: string | null; grade?: string | null; team?: string | null };
    let mem: Mem | null = null;
    const full = await supabase.from("class_members").select("note, sport, grade, team").eq("name", name).maybeSingle();
    if (full.error) {
      const base = await supabase.from("class_members").select("note").eq("name", name).maybeSingle();
      mem = (base.data as Mem | null) ?? null;
    } else mem = (full.data as Mem | null) ?? null;
    setMemo(mem?.note ?? "");
    setSport(mem?.sport ?? "");
    setGrade(mem?.grade ?? "");
    setTeam(mem?.team ?? "");
    // 既定は最新クール
    const courses = Math.max(1, Math.ceil(vs.length / PER_COURSE));
    setCourse(courses - 1);
    setLoading(false);
  }, [supabase, classId, name]);

  useEffect(() => { load(); }, [load]);

  const courses = Math.max(1, Math.ceil(visits.length / PER_COURSE));
  // 現在クールの8枠（予約があればその日付、無ければ空）
  const slots = useMemo(() => {
    return Array.from({ length: PER_COURSE }, (_, i) => visits[course * PER_COURSE + i] ?? null);
  }, [visits, course]);

  // 各回のレコードを保存（身体図・手書きメモ列が無くてもメモだけは残す）
  async function persistNotes(ids: string[]): Promise<string | null> {
    if (!ids.length) return null;
    const base = ids.map((id) => ({ appointment_id: id, note: (notes[id] ?? "").trim() || null, updated_at: new Date().toISOString() }));
    const full = base.map((b) => ({ ...b, body_marks: bodyMarks[b.appointment_id] ?? [], memo_marks: memoMarks[b.appointment_id] ?? [] }));
    const { error } = await supabase.from("class_notes").upsert(full, { onConflict: "appointment_id" });
    if (!error) return null;
    const { error: e2 } = await supabase.from("class_notes").upsert(base, { onConflict: "appointment_id" });
    return e2 ? "各回メモの保存に失敗（class_notes の作成が必要です）" : "身体図・手書きは列追加が必要です（メモは保存）";
  }

  // 詳細ページ（1回分）の保存
  async function saveVisit(id: string) {
    setSaving(true);
    setMsg(null);
    const err = await persistNotes([id]);
    setSaving(false);
    setMsg(err ?? "保存しました");
  }

  async function save() {
    setSaving(true);
    setMsg(null);
    // 各回メモ・身体図（記入のある予約だけ）
    const ids = [...new Set([...Object.keys(notes), ...Object.keys(bodyMarks), ...Object.keys(memoMarks)])]
      .filter((id) => (notes[id] ?? "").trim() || (bodyMarks[id]?.length) || (memoMarks[id]?.length));
    let err = await persistNotes(ids);
    // 全体メモ＋競技/学年/チーム（会員台帳）
    const full = { name, note: memo.trim() || null, sport: sport.trim() || null, grade: grade.trim() || null, team: team.trim() || null };
    const { error: e2 } = await supabase.from("class_members").upsert(full, { onConflict: "name" });
    if (e2) {
      const { error: e3 } = await supabase.from("class_members").upsert({ name, note: memo.trim() || null }, { onConflict: "name" });
      if (!e3 && !err) err = "競技/学年/チームは列追加が必要です（メモは保存）";
      else if (e3 && !err) err = "全体メモの保存に失敗しました";
    }
    setSaving(false);
    setMsg(err ?? "保存しました");
  }

  return (
    <>
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-3">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <div>
            <h2 className="text-base font-bold text-slate-800">{name} <span className="text-xs font-normal text-slate-400">体幹カルテ（8回枠）</span></h2>
          </div>
          <button onClick={onClose} className="rounded-lg px-2 py-1 text-slate-400 active:bg-slate-100">✕</button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? (
            <p className="py-10 text-center text-sm text-slate-400">読み込み中…</p>
          ) : (
            <>
              {/* 競技・学年・チーム */}
              <div className="mb-3 grid grid-cols-3 gap-2">
                {([["競技", sport, setSport, "例：サッカー"], ["学年", grade, setGrade, "例：高3"], ["チーム", team, setTeam, "例：○○FC"]] as const).map(([label, val, setter, ph]) => (
                  <div key={label}>
                    <label className="mb-1 block text-xs font-bold text-slate-500">{label}</label>
                    <input value={val} onChange={(e) => setter(e.target.value)} placeholder={ph}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm focus:border-orange-500 focus:outline-none" />
                  </div>
                ))}
              </div>

              {/* 全体メモ */}
              <div className="mb-3">
                <label className="mb-1 block text-xs font-bold text-slate-500">メモ（目標・申し送りなど）</label>
                <AutoTextarea ref={memoRef} value={memo} onChange={setMemo}
                  className="w-full resize-none overflow-hidden rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none" />
                <PenToolbar handle={memoRef} hasValue={!!memo.length} />
              </div>

              {/* クール切替 */}
              {courses > 1 && (
                <div className="mb-2 flex items-center justify-center gap-3 text-sm">
                  <button onClick={() => setCourse((c) => Math.max(0, c - 1))} disabled={course === 0} className="rounded-lg border px-3 py-1 font-bold text-slate-600 disabled:opacity-40">‹</button>
                  <span className="font-bold text-slate-700">クール {course + 1} / {courses}</span>
                  <button onClick={() => setCourse((c) => Math.min(courses - 1, c + 1))} disabled={course >= courses - 1} className="rounded-lg border px-3 py-1 font-bold text-slate-600 disabled:opacity-40">›</button>
                </div>
              )}

              {/* 8回枠（直近を上に） */}
              <div className="divide-y rounded-xl border">
                {slots.map((v, i) => {
                  const no = course * PER_COURSE + i + 1;
                  return (
                    <div key={i} className="flex items-start gap-2 p-2">
                      <button
                        type="button"
                        onClick={() => { if (v) setOpenVisit({ v, no }); }}
                        disabled={!v}
                        className="w-12 shrink-0 rounded-lg py-1 text-center active:bg-orange-50 disabled:cursor-default"
                      >
                        <div className="text-[10px] font-bold text-orange-500">{no}回</div>
                        <div className="mt-0.5 whitespace-nowrap text-[10px] text-slate-600">
                          {v ? `${v.date.slice(5).replace("-", "/")}` : "—"}
                        </div>
                        {v && <div className="text-[9px] text-slate-400">{minToLabel(v.start_min)}</div>}
                        {v && <div className="mt-0.5 text-[9px] font-bold text-sky-500">詳細 ›</div>}
                      </button>
                      <AutoTextarea
                        value={v ? (notes[v.id] ?? "") : ""}
                        onChange={(val) => { if (v) setNotes((n) => ({ ...n, [v.id]: val })); }}
                        disabled={!v}
                        placeholder={v ? "この回のメモ" : "未実施"}
                        className="min-h-0 w-full resize-none overflow-hidden rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm focus:border-orange-500 focus:outline-none disabled:bg-slate-50 disabled:text-slate-300"
                      />
                    </div>
                  );
                }).reverse()}
              </div>
              <p className="mt-2 text-[11px] text-slate-400">日付は体幹教室の予約から自動。各回に自由にメモできます。</p>
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t px-4 py-3">
          <span className={`text-sm font-bold ${msg === "保存しました" ? "text-emerald-600" : "text-rose-600"}`}>{msg}</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="rounded-lg border px-4 py-2 text-sm font-bold text-slate-600 active:bg-slate-100">閉じる</button>
            <button onClick={save} disabled={saving || loading} className="rounded-lg bg-orange-600 px-6 py-2 text-sm font-bold text-white active:bg-orange-700 disabled:opacity-50">{saving ? "保存中…" : "保存"}</button>
          </div>
        </div>
      </div>
    </div>

    {/* 1回分の詳細ページ（トレーニング内容） */}
    {openVisit && (() => {
      const { v, no } = openVisit;
      return (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-3">
          <div className="absolute inset-0 bg-black/50" onClick={() => setOpenVisit(null)} />
          <div className="relative flex max-h-[92vh] w-full max-w-lg flex-col rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b px-4 py-3">
              <h2 className="text-base font-bold text-slate-800">
                {name} <span className="text-sm font-bold text-orange-600">{no}回</span>
                <span className="ml-2 text-xs font-normal text-slate-400">{v.date.replace(/-/g, "/")}・{minToLabel(v.start_min)}</span>
              </h2>
              <button onClick={() => setOpenVisit(null)} className="rounded-lg px-2 py-1 text-slate-400 active:bg-slate-100">✕</button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <label className="mb-1 block text-xs font-bold text-orange-600">🏋 トレーニング内容</label>
              <AutoTextarea ref={detailRef} value={notes[v.id] ?? ""} onChange={(val) => setNotes((n) => ({ ...n, [v.id]: val }))}
                placeholder="この回のトレーニング内容を記入。例）ベア→ハイベア→フルスクワット"
                className="min-h-[50vh] w-full resize-none overflow-hidden rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none" />
              {/* 手書き（文字起こし）。スペース/改行/1字消すは誤タップ防止のため下の保存列に配置。 */}
              <PenToolbar handle={detailRef} hasValue={!!(notes[v.id]?.length)} showEditKeys={false} />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
              {/* スペース/改行/1字消す（文字枠から離して誤反応を防止） */}
              <div className="flex flex-wrap items-center gap-2">
                <EditKeys handle={detailRef} hasValue={!!(notes[v.id]?.length)} />
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-sm font-bold ${msg === "保存しました" ? "text-emerald-600" : "text-rose-600"}`}>{msg}</span>
                <button onClick={() => setOpenVisit(null)} className="rounded-lg border px-4 py-2 text-sm font-bold text-slate-600 active:bg-slate-100">閉じる</button>
                <button onClick={() => saveVisit(v.id)} disabled={saving} className="rounded-lg bg-orange-600 px-6 py-2 text-sm font-bold text-white active:bg-orange-700 disabled:opacity-50">{saving ? "保存中…" : "保存"}</button>
              </div>
            </div>
          </div>
        </div>
      );
    })()}
    </>
  );
}
