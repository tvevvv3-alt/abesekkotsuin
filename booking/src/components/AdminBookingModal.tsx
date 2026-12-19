"use client";

import { useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type {
  Appointment,
  AppointmentStep,
  Equipment,
  Patient,
  ServiceWithSteps,
  Staff,
} from "@/lib/types";
import { minToLabel } from "@/lib/booking";
import SendMessageModal from "@/components/SendMessageModal";

interface Props {
  mode: "add" | "edit";
  appt?: Appointment & { steps: AppointmentStep[] };
  // 追加モードで担当者・メニュー・来院時刻をプリセット（予約表のドラッグから）
  initialStaffId?: string;
  initialServiceId?: string;
  initialStartMin?: number;
  date: string;
  staff: Staff[];
  services: ServiceWithSteps[];
  equipment: Equipment[];
  onClose: () => void;
  onDone: () => void;
  // 編集中の予約の時間に対して「急な休診」「予約追加」をする（埋まった枠でも操作できるように）
  onQuickClose?: () => void;
  onQuickAdd?: () => void;
}

export default function AdminBookingModal({
  mode,
  appt,
  initialStaffId,
  initialServiceId,
  initialStartMin,
  date,
  staff,
  services,
  equipment,
  onClose,
  onDone,
  onQuickClose,
  onQuickAdd,
}: Props) {
  const supabase = useMemo(() => createClient(), []);

  const [serviceId, setServiceId] = useState(
    appt?.service_id || initialServiceId || services[0]?.id || ""
  );
  const [staffId, setStaffId] = useState(
    appt?.staff_id || initialStaffId || staff[0]?.id || ""
  );
  const [theDate, setTheDate] = useState(appt?.date || date);
  const [startMin, setStartMin] = useState<number | null>(
    appt?.start_min ?? initialStartMin ?? null
  );

  const [name, setName] = useState(appt?.patient_name || "");
  const [qSentAt, setQSentAt] = useState<string | null>(appt?.questionnaire_sent_at ?? null);
  const [qCopied, setQCopied] = useState(false);
  // 送信前プレビュー＆編集モーダル
  const [sendMsg, setSendMsg] = useState<
    | {
        title: string;
        endpoint: string;
        payload: Record<string, unknown>;
        note?: string;
        afterSend?: (result: { ok: boolean } & Record<string, unknown>) => void | Promise<void>;
      }
    | null
  >(null);
  const [kana, setKana] = useState("");
  const [birth, setBirth] = useState("");
  const [phone, setPhone] = useState("");
  // 保護者・全身通電オプション：メモに下記マーカーを含めて記録（⚡️・LINE・個別売上バッジが判定に使う）
  const PARENT_MARK = "全身通電20分（保護者）+¥1,500";
  const stripMark = (s: string) => (s || "").replace(/\s*全身通電20分（保護者）[^\n]*/g, "").replace(/\n{2,}/g, "\n").trim();
  const [note, setNote] = useState(stripMark(appt?.note || ""));
  const [parentTsuden, setParentTsuden] = useState(/全身通電/.test(appt?.note || "") && /保護者/.test(appt?.note || ""));

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 患者検索
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResults, setSearchResults] = useState<Patient[]>([]);

  const service = services.find((s) => s.id === serviceId) || null;
  const isClass = !!service && service.capacity > 1;

  async function searchPatients() {
    const term = searchTerm.trim();
    if (!term) return;
    const { data } = await supabase
      .from("patients")
      .select("*")
      .or(`name.ilike.%${term}%,name_kana.ilike.%${term}%,phone.ilike.%${term}%`)
      .limit(10);
    setSearchResults(data ?? []);
  }

  function applyPatient(p: Patient) {
    setName(p.name);
    setKana(p.name_kana || "");
    setBirth(p.birth_date || "");
    setPhone(p.phone || "");
    setSearchResults([]);
    setSearchTerm("");
  }

  // 保護者・全身通電オプションの機器工程を予約に合わせて入れ直す（edit時）。
  async function syncParentTsudenStep(apptId: string, on: boolean, dateStr: string, start: number, svcId: string) {
    try {
      await supabase.from("appointment_steps").delete().eq("appointment_id", apptId).ilike("name", "%保護者%");
      if (!on) return;
      const { data: eq } = await supabase.from("equipment").select("id").eq("name", "全身通電").maybeSingle();
      const eqId = (eq as { id?: string } | null)?.id;
      if (!eqId) return;
      await supabase.from("appointment_steps").insert({
        appointment_id: apptId, step_order: 99, name: "全身通電(保護者)",
        date: dateStr, start_min: start, end_min: start + 20,
        uses_staff: false, staff_id: null, equipment_id: eqId, service_id: svcId, headcount: 1,
      });
    } catch { /* 機器未設定などは無視 */ }
  }

  async function save() {
    if (!service || startMin === null || (!isClass && !staffId)) {
      setError(isClass ? "時間を選択してください" : "メニュー・担当者・時間を選択してください");
      return;
    }
    if (mode === "add" && !name.trim()) {
      setError("患者名を入力してください");
      return;
    }
    // クラスは担当者に紐づかない
    const staffParam = isClass ? null : staffId;
    // メモ＋保護者オプションのマーカーを合成（オフならマーカー無し）
    const finalNote = (parentTsuden ? [stripMark(note), PARENT_MARK].filter(Boolean).join("\n") : stripMark(note)) || null;
    setBusy(true);
    setError(null);
    try {
      if (mode === "add") {
        const { data, error } = await supabase.rpc("book_appointment", {
          p_service_id: service.id,
          p_staff_id: staffParam,
          p_date: theDate,
          p_start_min: startMin,
          p_name: name.replace(/[\s　]/g, "").trim(),
          p_name_kana: kana.replace(/[\s　]/g, "").trim() || null,
          p_birth_date: birth || null,
          p_phone: phone.trim() || null,
          p_note: finalNote,
          p_source: "admin",
          ...(parentTsuden ? { p_parent_tsuden: true } : {}),
        });
        if (error) throw new Error(error.message);
        const res = data as { ok: boolean; reason?: string; appointment_id?: string };
        if (!res.ok) {
          setError(res.reason === "denden_full" ? "全身通電の枠が満員です（同時3名）。オプションを外すか別の時間へ。" : res.reason || "予約不可");
          return;
        }
      } else if (appt) {
        const { data, error } = await supabase.rpc("reschedule_appointment", {
          p_appointment_id: appt.id,
          p_service_id: service.id,
          p_staff_id: staffParam,
          p_date: theDate,
          p_start_min: startMin,
          p_note: finalNote,
        });
        if (error) throw new Error(error.message);
        const res = data as { ok: boolean; reason?: string };
        if (!res.ok) {
          setError(res.reason || "変更不可");
          return;
        }
        // 氏名の変更を反映（同姓同名/兄弟の付け替え）
        if (name.trim() && name.trim() !== (appt.patient_name ?? "")) {
          await supabase.from("appointments").update({ patient_name: name.trim() }).eq("id", appt.id);
          // 個別売上（sales）側の氏名も揃える＝予約名と売上名の食い違いを防ぐ
          await supabase.from("sales").update({ patient_name: name.trim() }).eq("appointment_id", appt.id);
        }
        // メモを明示的に上書き（reschedule は coalesce で古いメモを残すため、
        //  保護者オプションを外した＝マークのみのメモが null になるケースで消えない問題を防ぐ）。
        await supabase.from("appointments").update({ note: finalNote }).eq("id", appt.id);
        // 保護者・全身通電オプションの機器枠(全身通電)をこの予約に反映（reschedule は工程を作り直すため毎回入れ直す）
        await syncParentTsudenStep(appt.id, parentTsuden, theDate, startMin, service.id);
      }
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "エラー");
    } finally {
      setBusy(false);
    }
  }

  async function cancelAppt() {
    if (!appt) return;
    if (!confirm("この予約をキャンセルしますか？（LINE連携の方にはキャンセル通知が届きます）")) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: appt.id }),
      });
      const j = (await res.json()) as { ok: boolean; reason?: string };
      if (!j.ok) {
        setError(j.reason === "auth" ? "ログインが必要です" : "キャンセルに失敗しました");
        setBusy(false);
        return;
      }
    } catch {
      setError("通信エラー");
      setBusy(false);
      return;
    }
    setBusy(false);
    onDone();
  }

  // 体幹教室の「終了」→ 予約を終了(done)にし、LINE連携済みならお礼＋次回案内を送信
  // 問診票リンク：送信前にプレビュー＆編集
  function sendQuestionnaire() {
    if (!appt) return;
    setError(null);
    setSendMsg({
      title: "問診票をLINEで送る",
      endpoint: "/api/admin/send-questionnaire",
      payload: { appointmentId: appt.id },
      afterSend: (j) => setQSentAt((j.sentAt as string) ?? new Date().toISOString()),
    });
  }

  // 体幹教室：終了＋LINE。送信前にプレビュー＆編集し、送信成功で「終了」にする。
  function finishClass() {
    if (!appt) return;
    setError(null);
    setSendMsg({
      title: "体幹教室 終了＋LINE",
      endpoint: "/api/class/done",
      payload: { appointmentId: appt.id },
      note: "送信すると、この予約は「終了」になります。",
      afterSend: async () => {
        await supabase.from("appointments").update({ status: "done" }).eq("id", appt.id);
        onDone();
      },
    });
  }

  // 体幹教室の申込書リンク：送信前にプレビュー＆編集
  function sendApplication() {
    if (!appt) return;
    setError(null);
    setSendMsg({
      title: "体幹教室 申込書をLINEで送る",
      endpoint: "/api/admin/send-application",
      payload: { appointmentId: appt.id },
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-4 sm:rounded-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-800">
            {mode === "add" ? "予約を追加" : "予約を変更"}
          </h2>
          <button onClick={onClose} className="text-slate-400">
            ✕
          </button>
        </div>

        {/* 患者情報 */}
        {mode === "add" ? (
          <div className="mb-3 rounded-lg border p-3">
            <div className="mb-2 flex gap-2">
              <input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="患者検索（氏名・カナ・電話）"
                className="flex-1 rounded-md border px-2 py-1.5 text-sm"
              />
              <button
                onClick={searchPatients}
                className="rounded-md bg-slate-700 px-3 text-sm text-white"
              >
                検索
              </button>
            </div>
            {searchResults.length > 0 && (
              <div className="mb-2 max-h-32 overflow-y-auto rounded-md border">
                {searchResults.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => applyPatient(p)}
                    className="block w-full border-b px-2 py-1.5 text-left text-sm last:border-0 hover:bg-slate-50"
                  >
                    {p.name}{" "}
                    <span className="text-xs text-slate-400">
                      {p.name_kana} {p.phone}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="氏名 *"
                className="rounded-md border px-2 py-1.5 text-sm"
              />
              <input
                value={kana}
                onChange={(e) => setKana(e.target.value)}
                placeholder="フリガナ"
                className="rounded-md border px-2 py-1.5 text-sm"
              />
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="電話番号"
                className="rounded-md border px-2 py-1.5 text-sm"
              />
              <input
                type="date"
                value={birth}
                onChange={(e) => setBirth(e.target.value)}
                className="rounded-md border px-2 py-1.5 text-sm"
              />
            </div>
          </div>
        ) : (
          <div className="mb-3 rounded-lg border p-3">
            <label className="mb-1 block text-xs font-medium text-slate-600">氏名（編集可・同姓同名/兄弟の付け替え用）</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="氏名"
              className="w-full rounded-md border px-2 py-1.5 text-sm"
            />
          </div>
        )}

        {/* メニュー */}
        <label className="mb-2 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">メニュー</span>
          <select
            value={serviceId}
            onChange={(e) => setServiceId(e.target.value)}
            className="w-full rounded-md border px-2 py-1.5 text-sm"
          >
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>

        {/* 担当者（定員制クラスは担当者を選ばない）*/}
        {isClass ? (
          <div className="mb-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
            定員{service?.capacity}名のグループレッスンです（担当者の指定なし）。
          </div>
        ) : (
          <div className="mb-2">
            <span className="mb-1 block text-xs font-medium text-slate-600">担当者</span>
            <div className="grid grid-cols-4 gap-1.5">
              {staff.map((s) => (
                <button
                  key={s.id}
                  onClick={() => setStaffId(s.id)}
                  className="rounded-md py-1.5 text-sm font-bold text-white"
                  style={{ backgroundColor: s.id === staffId ? s.color || "#334155" : "#cbd5e1" }}
                >
                  {s.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 日付 */}
        <label className="mb-2 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">日付</span>
          <input
            type="date"
            value={theDate}
            onChange={(e) => setTheDate(e.target.value)}
            className="w-full rounded-md border px-2 py-1.5 text-sm"
          />
        </label>

        {/* 来院時刻（タップ位置で決定・あとからドラッグで変更可） */}
        <div className="mb-3">
          <span className="mb-1 block text-xs font-medium text-slate-600">来院時刻</span>
          <div className="flex items-center gap-2">
            {(() => {
              const cur = startMin ?? 600;
              const h = Math.floor(cur / 60);
              const mnRaw = cur % 60;
              const mn = [0, 15, 30, 45].reduce((a, b) => (Math.abs(b - mnRaw) < Math.abs(a - mnRaw) ? b : a), 0);
              return (
                <div className="flex items-center gap-1 tabnum">
                  <select
                    value={h}
                    onChange={(e) => setStartMin(parseInt(e.target.value, 10) * 60 + mn)}
                    className="rounded-md border px-2 py-1.5 text-sm"
                  >
                    {Array.from({ length: 24 }, (_, i) => i).map((i) => (
                      <option key={i} value={i}>{i}時</option>
                    ))}
                  </select>
                  <select
                    value={mn}
                    onChange={(e) => setStartMin(h * 60 + parseInt(e.target.value, 10))}
                    className="rounded-md border px-2 py-1.5 text-sm"
                  >
                    {[0, 15, 30, 45].map((m) => (
                      <option key={m} value={m}>{String(m).padStart(2, "0")}分</option>
                    ))}
                  </select>
                </div>
              );
            })()}
            <span className="text-[11px] text-slate-400">時間外もOK・あとからドラッグで変更できます</span>
          </div>
        </div>

        {/* 工程プレビュー */}
        {service && startMin !== null && (
          <div className="mb-3 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
            {(() => {
              let cur = startMin;
              return service.steps.map((st) => {
                const seg = (
                  <div key={st.id} className="flex justify-between">
                    <span>
                      {minToLabel(cur)}–{minToLabel(cur + st.duration_min)}
                    </span>
                    <span>
                      {st.name}
                      {st.uses_staff ? "（担当者）" : st.equipment_id ? "（機器）" : ""}
                    </span>
                  </div>
                );
                cur += st.duration_min;
                return seg;
              });
            })()}
          </div>
        )}

        <label className="mb-3 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">メモ</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="w-full rounded-md border px-2 py-1.5 text-sm"
          />
        </label>

        {/* 保護者・全身通電オプション（＋¥1,500） */}
        {service && service.category !== "川西整体院" && (
          <button
            type="button"
            onClick={() => setParentTsuden((v) => !v)}
            className={`mb-3 flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm font-bold transition ${
              parentTsuden ? "border-amber-400 bg-amber-50 text-amber-700" : "border-slate-300 bg-white text-slate-500"
            }`}
          >
            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border-2 text-[13px] leading-none ${parentTsuden ? "border-amber-500 bg-amber-500 text-white" : "border-slate-300 text-slate-300"}`}>✓</span>
            ⚡️ 保護者 全身通電20分（＋¥1,500）
          </button>
        )}

        {error && (
          <p className="mb-2 rounded-md bg-red-50 px-2 py-1.5 text-sm text-red-600">{error}</p>
        )}

        {/* 埋まった枠でも「急な休診・予約追加」ができるように（この予約の時間に対して） */}
        {mode === "edit" && (onQuickClose || onQuickAdd) && (
          <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-2">
            <p className="mb-1.5 text-[11px] font-bold text-slate-500">この時間の操作</p>
            <div className="flex gap-2">
              {onQuickClose && (
                <button
                  type="button"
                  onClick={onQuickClose}
                  disabled={busy}
                  className="flex-1 rounded-lg border border-rose-300 bg-rose-50 py-2 text-sm font-bold text-rose-700 active:bg-rose-100 disabled:opacity-50"
                >
                  この時間を休診にする
                </button>
              )}
              {onQuickAdd && (
                <button
                  type="button"
                  onClick={onQuickAdd}
                  disabled={busy}
                  className="flex-1 rounded-lg border border-blue-300 bg-blue-50 py-2 text-sm font-bold text-blue-700 active:bg-blue-100 disabled:opacity-50"
                >
                  この時間に予約追加
                </button>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {mode === "edit" && (
            <button
              onClick={cancelAppt}
              disabled={busy}
              className="rounded-lg border border-red-300 px-3 py-2 text-sm font-medium text-red-600"
            >
              予約をキャンセル
            </button>
          )}
          {/* 治療の予約：問診票 */}
          {mode === "edit" && !isClass && (
            <div className="inline-flex flex-col items-center gap-0.5">
              <div className="flex items-center gap-1">
                <button
                  onClick={sendQuestionnaire}
                  disabled={busy}
                  className="rounded-lg border border-emerald-300 px-3 py-2 text-sm font-medium text-emerald-600 active:bg-emerald-50 disabled:opacity-50"
                >
                  問診票を送る
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!appt) return;
                    const url = `${window.location.origin}/intake?a=${appt.id}`;
                    try { await navigator.clipboard.writeText(url); setQCopied(true); setTimeout(() => setQCopied(false), 1500); }
                    catch { window.prompt("このリンクをコピーしてください", url); }
                  }}
                  title="問診票リンクをコピー（LINEが届かない時の予備）"
                  className="rounded-lg border border-slate-300 px-2 py-2 text-xs font-bold text-slate-500 active:bg-slate-100"
                >
                  {qCopied ? "コピー済✓" : "🔗リンク"}
                </button>
              </div>
              {qSentAt && (
                <span className="text-[10px] font-bold text-emerald-600">
                  {new Date(qSentAt).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" })}送信済
                </span>
              )}
            </div>
          )}
          {/* 体幹教室の予約：申込書＋終了＋LINE */}
          {mode === "edit" && isClass && (
            <button
              onClick={sendApplication}
              disabled={busy}
              className="rounded-lg border border-orange-300 px-3 py-2 text-sm font-medium text-orange-600 active:bg-orange-50 disabled:opacity-50"
            >
              体幹教室申込書を送る
            </button>
          )}
          {mode === "edit" && isClass && (
            <button
              onClick={finishClass}
              disabled={busy}
              className="rounded-lg bg-green-600 px-4 py-2 text-sm font-bold text-white active:bg-green-700 disabled:bg-slate-300"
            >
              {busy ? "処理中…" : "終了＋LINE"}
            </button>
          )}
          <button
            onClick={save}
            disabled={busy || startMin === null}
            className="ml-auto rounded-lg bg-blue-600 px-5 py-2 text-sm font-bold text-white disabled:bg-slate-300"
          >
            {busy ? "保存中…" : mode === "add" ? "予約する" : "変更を保存"}
          </button>
        </div>
      </div>

      {sendMsg && (
        <SendMessageModal
          title={sendMsg.title}
          endpoint={sendMsg.endpoint}
          payload={sendMsg.payload}
          note={sendMsg.note}
          onClose={() => setSendMsg(null)}
          onSent={async (j) => { await sendMsg.afterSend?.(j); }}
        />
      )}
    </div>
  );
}
