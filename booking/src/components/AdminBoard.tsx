"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { toDateStr } from "@/lib/booking";
import {
  loadAllStaff,
  loadClosures,
  loadEquipment,
  loadOpenings,
  loadSchedules,
  loadServices,
  loadSettings,
} from "@/lib/data";
import type {
  Appointment,
  AppointmentStep,
  Closure,
  Equipment,
  Opening,
  ServiceWithSteps,
  Settings,
  Staff,
  StaffSchedule,
} from "@/lib/types";
import { minToLabel, WEEKDAY_LABELS } from "@/lib/booking";
import { holidayName } from "@/lib/holidays";
import AdminBookingModal from "./AdminBookingModal";

const PX_PER_MIN = 0.9; // カレンダーに合わせて縦を詰める（30分＝27px）
const GRID_STEP = 30; // 目盛り・スナップ（分）
const normName = (s: string | null | undefined) => (s || "").replace(/[\s　]/g, "").trim();

// 列コンテキスト：担当者列 or メニュー列（体幹/川西/ハイチャージ）
type ColCtx = { staffId?: string; serviceId?: string; canClose: boolean; noOpening?: boolean };
const ctxKey = (c: ColCtx) => c.staffId ?? `svc:${c.serviceId}`;

// 重なる予約を横に並べる（lane=何列目 / cols=同時最大列数）
function layoutLanes<T extends { s: number; e: number }>(
  items: T[]
): (T & { lane: number; cols: number })[] {
  const sorted = [...items].sort((a, b) => a.s - b.s || a.e - b.e);
  const out: (T & { lane: number; cols: number })[] = [];
  let cluster: (T & { lane: number; cols: number })[] = [];
  let clusterEnd = -Infinity;
  const laneEnd: number[] = [];
  const flush = () => {
    const cols = cluster.reduce((m, c) => Math.max(m, c.lane + 1), 0);
    cluster.forEach((c) => (c.cols = cols));
    out.push(...cluster);
    cluster = [];
    laneEnd.length = 0;
  };
  for (const it of sorted) {
    if (cluster.length && it.s >= clusterEnd) flush();
    let lane = laneEnd.findIndex((end) => end <= it.s);
    if (lane === -1) {
      lane = laneEnd.length;
      laneEnd.push(it.e);
    } else laneEnd[lane] = it.e;
    cluster.push({ ...it, lane, cols: 1 });
    clusterEnd = Math.max(clusterEnd, it.e);
  }
  if (cluster.length) flush();
  return out;
}

interface ApptWithSteps extends Appointment {
  steps: AppointmentStep[];
  line_user_id?: string | null; // LINE連携済みなら値あり（終了時に自動送信された＝✅判定に使用）
}

const KAWANISHI_COLOR = "#3F51B5"; // 川西整体院＝阿部の青（カレンダーに合わせる）
const CLASS_COLOR = "#EF6C00"; // 体幹教室＝オレンジ
const DENDEN_COLOR = "#A61E3C"; // 全身通電＝赤みの強いワインレッド（他の担当色と被らない）
// 白文字用の黒縁取り（ぼかし0＝Windowsでもにじまずシャキッと）。どの色の帯でも白字が読める。
const TEXT_SHADOW =
  "1px 1px 0 rgba(0,0,0,.55), -1px 1px 0 rgba(0,0,0,.4), 1px -1px 0 rgba(0,0,0,.4), -1px -1px 0 rgba(0,0,0,.4)";

// カレンダーと同じ：白文字が読めるよう明るすぎる色は暗くし、通電(light)は少し薄くする
function segColor(hex: string, tone: "light" | "dark"): string {
  const h = hex.replace("#", "");
  const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  let r = parseInt(n.slice(0, 2), 16);
  let g = parseInt(n.slice(2, 4), 16);
  let b = parseInt(n.slice(4, 6), 16);
  if ([r, g, b].some(isNaN)) return hex;
  // 通電（薄）＝原色を白寄りに薄める（施術との区別用。薄すぎないよう控えめに）
  if (tone === "light") {
    const a = 0.3;
    r += (255 - r) * a;
    g += (255 - g) * a;
    b += (255 - b) * a;
  }
  // 白文字が読めるよう、明るすぎる背景（黄色・薄帯など）は暗くする
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const cap = tone === "light" ? 205 : 165;
  if (lum > cap) {
    const k = cap / lum;
    r *= k; g *= k; b *= k;
  }
  return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
}

// 工程の色分け：通電＝薄い / 施術＝濃い
function stepTone(st: AppointmentStep): "light" | "dark" {
  if (/通電/.test(st.name)) return "light";
  if (/施術|手技|整体|矯正|マッサージ|検査|カウンセリング/.test(st.name)) return "dark";
  return st.uses_staff ? "dark" : "light";
}

// 保護者・全身通電オプション付きの予約か（工程名「全身通電(保護者)」またはメモで判定）
function hasParentTsuden(a: ApptWithSteps): boolean {
  if ((a.steps ?? []).some((st) => /保護者/.test(st.name || ""))) return true;
  return /全身通電[（(]保護者|保護者[）)]/.test((a as { note?: string | null }).note || "");
}

// 予約を「薄い通電 / 濃い施術」のセグメントへ分解（30分グリッドで区切る＝カレンダーと同じ）
function apptSegments(
  a: ApptWithSteps,
  s: number,
  e: number
): { s: number; e: number; tone: "light" | "dark" }[] {
  const snap30 = (m: number) => Math.round(m / 30) * 30;
  const blockStart = snap30(s);
  const blockEnd = Math.max(snap30(e), blockStart + 30);
  const steps = (a.steps ?? [])
    // 保護者オプションの全身通電工程は帯を作らない（⚡️マークだけで表す）
    .filter((st) => st.start_min != null && st.end_min != null && !/保護者/.test(st.name || ""))
    .sort((x, y) => x.start_min - y.start_min);
  if (steps.length === 0) return [{ s: blockStart, e: blockEnd, tone: "dark" }];
  const merged: { s: number; e: number; tone: "light" | "dark" }[] = [];
  for (const st of steps) {
    const tone = stepTone(st);
    const last = merged[merged.length - 1];
    if (last && last.tone === tone && st.start_min <= last.e) {
      last.e = Math.max(last.e, st.end_min);
    } else {
      merged.push({ s: st.start_min, e: st.end_min, tone });
    }
  }
  let cursor = blockStart;
  const out: { s: number; e: number; tone: "light" | "dark" }[] = [];
  for (const seg of merged) {
    let end = snap30(seg.e);
    if (end <= cursor) end = cursor + 30;
    out.push({ s: cursor, e: end, tone: seg.tone });
    cursor = end;
  }
  return out;
}

// 列に描く休診バンド
interface ClosureBand {
  id: string;
  start: number;
  end: number;
  reason: string | null;
}

export default function AdminBoard({ date, onShiftDay }: { date: string; onShiftDay?: (dir: number) => void }) {
  const supabase = useMemo(() => createClient(), []);

  const [staff, setStaff] = useState<Staff[]>([]);
  const [equipment, setEquipment] = useState<Equipment[]>([]);
  const [services, setServices] = useState<ServiceWithSteps[]>([]);
  const [schedules, setSchedules] = useState<StaffSchedule[]>([]);
  const [, setSettings] = useState<Settings | null>(null);
  const [appts, setAppts] = useState<ApptWithSteps[]>([]);
  const [closures, setClosures] = useState<Closure[]>([]);
  const [openings, setOpenings] = useState<Opening[]>([]);
  const [loading, setLoading] = useState(true);

  // モーダル：追加は担当者・時刻をプリセットできる
  const [modal, setModal] = useState<
    | { mode: "add"; staffId?: string; serviceId?: string; startMin?: number }
    | { mode: "edit"; appt: ApptWithSteps }
    | null
  >(null);

  // ドラッグ選択の状態（列コンテキスト付き：担当者列 or メニュー列）
  const [drag, setDrag] = useState<{ ctx: ColCtx; a: number; b: number } | null>(null);
  // ドラッグ確定後に出す2択メニュー
  const [pop, setPop] = useState<
    { ctx: ColCtx; start: number; end: number; x: number; y: number; closureId?: string } | null
  >(null);
  const trackTopRef = useRef(0);
  const downRef = useRef<
    { ctx: ColCtx; x: number; y: number; startMin: number; mouse: boolean } | null
  >(null);

  // 予約カードのドラッグ移動（上下＝時刻／左右＝担当列）
  const [cardDrag, setCardDrag] = useState<null | {
    id: string; dx: number; dy: number; targetStart: number; targetStaffId: string | null; staffName: string;
  }>(null);
  const cardPressRef = useRef<null | {
    id: string; appt: ApptWithSteps; startX: number; startY: number;
    origStart: number; origEnd: number; origStaff: string | null;
    timer: number | null; source: "mouse" | "touch"; allowStaff: boolean;
  }>(null);
  const cardActiveRef = useRef(false);
  const cardDraggedRef = useRef(false);
  // 横スワイプで前後の日へ（列の横スクロールが端に達した状態からさらにスワイプしたとき）
  const daySwipeRef = useRef<null | { x: number; y: number; atLeft: boolean; atRight: boolean; onCard: boolean }>(null);
  function onBoardTouchStart(e: React.TouchEvent) {
    const el = boardScrollRef.current;
    if (!el || e.touches.length !== 1) { daySwipeRef.current = null; return; }
    const t = e.touches[0];
    const tgt = e.target as HTMLElement;
    const onCard = !!tgt.closest?.("[data-appt-id]");
    const atLeft = el.scrollLeft <= 2;
    const atRight = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
    daySwipeRef.current = { x: t.clientX, y: t.clientY, atLeft, atRight, onCard };
  }
  function onBoardTouchEnd(e: React.TouchEvent) {
    const s = daySwipeRef.current;
    daySwipeRef.current = null;
    if (!s || s.onCard || cardActiveRef.current || cardDraggedRef.current) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    // 横方向がはっきり優勢で、かつ十分な距離のときだけ日付変更
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx > 0 && s.atLeft) onShiftDay?.(-1);      // 右へスワイプ＝前の日
    else if (dx < 0 && s.atRight) onShiftDay?.(1); // 左へスワイプ＝次の日
  }
  const cardLatestRef = useRef<{ targetStart: number; targetStaffId: string | null } | null>(null);
  const [confirmMove, setConfirmMove] = useState<null | { title: string; detail: string; run: () => void }>(null);
  // 体幹教室フリーパスの会員名（LINE不要 → ♾️表示）
  const [freePassNames, setFreePassNames] = useState<Set<string>>(new Set());
  // 前回来院で保険金額が入っていた患者（＝保険併用→手書きカルテ準備が必要）に丸印
  const [prevInsured, setPrevInsured] = useState<Set<string>>(new Set());
  // 体幹教室（定員制）の同時刻グループ：多人数は畳んで「1人目＋人数」表示、タップで展開
  const [expandedClass, setExpandedClass] = useState<Set<string>>(new Set());
  const toggleClassGroup = (key: string) =>
    setExpandedClass((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  // カードのドラッグ中はボードのスクロールを止める（タッチでテーブルごと動くのを防ぐ）
  useEffect(() => {
    const el = boardScrollRef.current;
    if (!el) return;
    const onMove = (e: TouchEvent) => { if (cardActiveRef.current) e.preventDefault(); };
    el.addEventListener("touchmove", onMove, { passive: false });
    return () => el.removeEventListener("touchmove", onMove);
  }, []);

  // ボード枠の高さを「自分の上端〜画面下端」ぴったりに合わせ、ページ側のスクロールを無くす
  // （カレンダーと同じ“枠内だけスクロール”に統一。二度スクロール問題の解消）
  const boardScrollRef = useRef<HTMLDivElement | null>(null);
  const [boardMaxH, setBoardMaxH] = useState<number | null>(null);
  useEffect(() => {
    let raf = 0;
    const measure = () => {
      const el = boardScrollRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      // 画面高さは innerHeight を優先（visualViewport はズーム等で小さく出ることがある）
      const vh = Math.max(
        window.innerHeight || 0,
        document.documentElement?.clientHeight || 0,
        window.visualViewport?.height || 0
      );
      const h = vh - top - 8;
      // 一時的に極端に小さい値が取れても採用しない（枠が縮む不具合の防止）
      if (h > 240) setBoardMaxH(h);
    };
    measure();
    raf = requestAnimationFrame(measure);
    const t = window.setTimeout(measure, 200);
    const vv = window.visualViewport;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    vv?.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      vv?.removeEventListener("resize", measure);
    };
  }, [loading]);

  // マスタ（初回）
  useEffect(() => {
    (async () => {
      const [st, eq, sv, sc, se] = await Promise.all([
        loadAllStaff(supabase),
        loadEquipment(supabase),
        loadServices(supabase),
        loadSchedules(supabase),
        loadSettings(supabase),
      ]);
      // 管理画面に表示するスタッフ（退職は列から除外、過去予約は保持）
      setStaff(st.filter((s) => s.admin_visible && s.status !== "retired"));
      setEquipment(eq);
      setServices(sv);
      setSchedules(sc);
      setSettings(se);
      // 体幹教室フリーパスの会員名（LINE不要 → ♾️表示）
      const { data: mem } = await supabase.from("class_members").select("name, pass_type");
      setFreePassNames(
        new Set(
          ((mem as { name: string; pass_type: string }[] | null) ?? [])
            .filter((m) => m.pass_type === "free")
            .map((m) => (m.name || "").trim())
            .filter(Boolean)
        )
      );
    })();
  }, [supabase]);

  const reload = useCallback(async () => {
    setLoading(true);
    const [{ data: aData }, { data: sData }, cl, op] = await Promise.all([
      supabase.from("appointments").select("*").eq("date", date).neq("status", "cancelled"),
      supabase.from("appointment_steps").select("*").eq("date", date),
      loadClosures(supabase, [date]),
      loadOpenings(supabase, [date]),
    ]);
    const stepsByAppt: Record<string, AppointmentStep[]> = {};
    (sData ?? []).forEach((s: AppointmentStep) => {
      (stepsByAppt[s.appointment_id] ||= []).push(s);
    });
    const merged: ApptWithSteps[] = (aData ?? []).map((a: Appointment) => ({
      ...a,
      steps: (stepsByAppt[a.id] || []).sort((x, y) => x.start_min - y.start_min),
    }));
    setAppts(merged);
    setClosures(cl);
    setOpenings(op);
    setLoading(false);

    // 前回来院（この日より前）の売上で保険金額>0だった患者に丸印（手書きカルテ準備用）
    try {
      const names = Array.from(new Set(merged.map((a) => (a.patient_name || "").trim()).filter(Boolean)));
      if (names.length) {
        const { data: sl } = await supabase
          .from("sales")
          .select("patient_name, date, insurance")
          .in("patient_name", names)
          .lt("date", date)
          .order("date", { ascending: false });
        const seen = new Set<string>();
        const insured = new Set<string>();
        ((sl as { patient_name: string | null; date: string; insurance: number | null }[] | null) ?? []).forEach((r) => {
          const key = normName(r.patient_name);
          if (!key || seen.has(key)) return; // 患者ごとに直近1件（＝前回来院）のみ判定
          seen.add(key);
          if ((r.insurance ?? 0) > 0) insured.add(key);
        });
        setPrevInsured(insured);
      } else setPrevInsured(new Set());
    } catch { setPrevInsured(new Set()); }
  }, [supabase, date]);

  useEffect(() => {
    reload();
  }, [reload]);

  const weekday = useMemo(() => {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(y, m - 1, d).getDay();
  }, [date]);

  const daySchedules = useMemo(
    () => schedules.filter((s) => s.weekday === weekday),
    [schedules, weekday]
  );

  // ボード表示範囲。勤務時間外（例: 20:30以降の時間外予約）もドラッグで追加できるよう
  // 設定の board_start/board_end まで常に広げて表示する。
  const [minMin, maxMin] = useMemo(() => {
    // 基準表示は 8:00〜23:00。シフト・予約・解放枠が外側にあるぶんだけ広げる
    // （夜の時間外予約なども切れずに収まる。22:00以降の枠も休診設定できるよう23:00まで出す）。
    let lo = 480; // 8:00 ベース
    let hi = 1380; // 23:00 ベース
    daySchedules.forEach((s) => { lo = Math.min(lo, s.start_min); hi = Math.max(hi, s.end_min); });
    appts.forEach((a) => { lo = Math.min(lo, a.start_min); hi = Math.max(hi, a.end_min ?? a.start_min + 30); });
    openings.forEach((o) => { lo = Math.min(lo, o.start_min); hi = Math.max(hi, o.end_min); });
    return [lo, hi];
  }, [daySchedules, appts, openings]);

  // 昼(13-16)などの内部ギャップも圧縮せず、カレンダーと同じ一定スケールで表示する
  const BREAK_SCALE = 1;
  const breakGap = useMemo<[number, number] | null>(() => null, []);

  // 1分あたりの高さ。予約が短い日はボード枠（画面下端まで）いっぱいに引き伸ばし、
  // 余白をなくす。範囲が長い日は基準スケール(PX_PER_MIN)のままスクロールで見せる。
  const HEADER_H = 32; // 上部の固定ヘッダー(h-8)ぶん
  const ppm = useMemo(() => {
    const total = maxMin - minMin;
    if (!boardMaxH || total <= 0) return PX_PER_MIN;
    const fit = (boardMaxH - HEADER_H - 4) / total;
    return Math.max(PX_PER_MIN, fit);
  }, [boardMaxH, minMin, maxMin]);

  // 現在時刻バー（今日の表示のときだけ・Googleカレンダー風）。1分ごとに更新。
  const [nowMin, setNowMin] = useState(() => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); });
  useEffect(() => {
    const id = setInterval(() => { const d = new Date(); setNowMin(d.getHours() * 60 + d.getMinutes()); }, 30000);
    return () => clearInterval(id);
  }, []);
  const isToday = date === toDateStr(new Date());

  const yFor = useCallback(
    (m: number) => {
      const x = Math.max(minMin, Math.min(maxMin, m));
      if (!breakGap) return (x - minMin) * ppm;
      const [gs, ge] = breakGap;
      if (x <= gs) return (x - minMin) * ppm;
      if (x >= ge) return (gs - minMin + (ge - gs) * BREAK_SCALE + (x - ge)) * ppm;
      return (gs - minMin + (x - gs) * BREAK_SCALE) * ppm;
    },
    [minMin, maxMin, breakGap, ppm]
  );
  const minForY = useCallback(
    (y: number) => {
      if (!breakGap) return minMin + y / ppm;
      const [gs, ge] = breakGap;
      const yGs = (gs - minMin) * ppm;
      const yGe = yGs + (ge - gs) * BREAK_SCALE * ppm;
      if (y <= yGs) return minMin + y / ppm;
      if (y >= yGe) return ge + (y - yGe) / ppm;
      return gs + (y - yGs) / (ppm * BREAK_SCALE);
    },
    [minMin, maxMin, breakGap, ppm]
  );

  const height = yFor(maxMin);
  const nowYVal = isToday && nowMin >= minMin && nowMin <= maxMin ? yFor(nowMin) : null;
  const ticks: number[] = [];
  for (let t = Math.ceil(minMin / GRID_STEP) * GRID_STEP; t <= maxMin; t += GRID_STEP) {
    // 圧縮した昼休み内は毎時のみ表示（ラベル重なり防止）
    if (breakGap && t > breakGap[0] && t < breakGap[1] && t % 60 !== 0) continue;
    ticks.push(t);
  }

  function staffOffRanges(staffId: string): Array<[number, number]> {
    const shifts = daySchedules
      .filter((s) => s.staff_id === staffId)
      .sort((a, b) => a.start_min - b.start_min);
    const ranges: Array<[number, number]> = [];
    let cursor = minMin;
    for (const s of shifts) {
      if (s.start_min > cursor) ranges.push([cursor, s.start_min]);
      cursor = Math.max(cursor, s.end_min);
    }
    if (cursor < maxMin) ranges.push([cursor, maxMin]);
    if (shifts.length === 0) ranges.push([minMin, maxMin]);
    return ranges;
  }

  // 体幹教室（クラス）の勤務外グレー＝開始枠（17:00/18:00/19:30など）以外はすべてグレー。
  // 開け閉めは手動（予約可能にする／休診にする）で行う。
  function classOffRanges(cls: ServiceWithSteps): Array<[number, number]> {
    const starts = (cls.class_starts ?? "")
      .split(",")
      .map((x) => parseInt(x.trim(), 10))
      .filter((n) => !isNaN(n))
      .sort((a, b) => a - b);
    // 開始枠が未設定なら終日グレー（手動で開ける）
    if (starts.length === 0) return [[minMin, maxMin]];
    const dur = Math.max(30, cls.steps.reduce((s, st) => s + st.duration_min, 0));
    const windows: Array<[number, number]> = [];
    for (const s of starts) {
      const w: [number, number] = [s, s + dur];
      const last = windows[windows.length - 1];
      if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
      else windows.push(w);
    }
    // 開始枠ウィンドウの「すき間」をグレーにする
    const ranges: Array<[number, number]> = [];
    let cursor = minMin;
    for (const [a, b] of windows) {
      if (a > cursor) ranges.push([cursor, Math.min(a, maxMin)]);
      cursor = Math.max(cursor, b);
    }
    if (cursor < maxMin) ranges.push([cursor, maxMin]);
    return ranges;
  }

  // 当該担当者に効く休診（院全体 or 個別）をバンド化
  function closureBands(staffId: string): ClosureBand[] {
    return closures
      .filter(
        (c) => c.service_id === null && (c.staff_id === null || c.staff_id === staffId)
      )
      .map((c) => ({
        id: c.id,
        start: c.start_min ?? minMin,
        end: c.end_min ?? maxMin,
        reason: c.reason,
      }));
  }

  // 川西整体院（別院）：列は廃止し、阿部の列に茶色で表示する
  const kawanishiService = useMemo(
    () => services.find((s) => s.category === "川西整体院") || null,
    [services]
  );
  // 川西整体院カテゴリーの全メニュー（複数可）を1つの川西列にまとめる
  const kawaServiceIds = useMemo(
    () => new Set(services.filter((s) => s.category === "川西整体院").map((s) => s.id)),
    [services]
  );

  // 定員制クラス（体幹教室）：同時刻でグループ化して人数を表示
  const classServices = useMemo(
    () => services.filter((s) => s.capacity > 1),
    [services]
  );
  // 全身通電（担当を使わない工程だけ＝機器のみ・定員1）→ 専用列にまとめる
  const dendenServices = useMemo(
    () =>
      services.filter(
        (s) =>
          (s.capacity ?? 1) === 1 &&
          s.category !== "川西整体院" &&
          (s.steps?.length ?? 0) > 0 &&
          !s.steps.some((x) => x.uses_staff)
      ),
    [services]
  );
  const dendenServiceIds = useMemo(() => new Set(dendenServices.map((s) => s.id)), [dendenServices]);
  // 予約追加の初期メニュー＝公開中で最短（＝20分）の全身通電メニュー
  const dendenDefaultId = useMemo(() => {
    const pub = dendenServices.filter((s) => s.published);
    const pool = pub.length ? pub : dendenServices;
    const withDur = pool.map((s) => ({ id: s.id, d: s.steps.reduce((x, st) => x + st.duration_min, 0) }));
    withDur.sort((a, b) => a.d - b.d);
    return withDur[0]?.id ?? undefined;
  }, [dendenServices]);
  // 全身通電機の同時利用枠（見出し用）
  const dendenCap = useMemo(
    () => equipment.find((e) => e.name === "全身通電")?.capacity ?? null,
    [equipment]
  );
  // パーソナル回数券メニュー（名前の前にPマーク）
  const personalIds = useMemo(
    () => new Set(services.filter((s) => (s as unknown as { personal?: boolean }).personal).map((s) => s.id)),
    [services]
  );

  // 担当者列から除外するサービス（体幹教室＝別列 / 川西＝阿部列に別枠で追加）
  const excludeFromStaff = useMemo(() => {
    const set = new Set<string>();
    classServices.forEach((c) => set.add(c.id));
    dendenServiceIds.forEach((id) => set.add(id));
    kawaServiceIds.forEach((id) => set.add(id));
    return set;
  }, [classServices, dendenServiceIds, kawaServiceIds]);

  // 担当者列のカード（通常予約＋阿部列には川西を茶色で追加）→ 重なりはレーン分割
  function columnCards(st: Staff) {
    type Card = {
      appt: ApptWithSteps;
      s: number;
      e: number;
      color: string;
      kawanishi: boolean;
    };
    const cards: Card[] = [];
    appts
      .filter((a) => !excludeFromStaff.has(a.service_id ?? ""))
      .filter((a) =>
        a.staff_id
          ? a.staff_id === st.id
          : a.steps.some((x) => x.uses_staff && x.staff_id === st.id)
      )
      .forEach((a) => {
        const withT = a.steps.filter((x) => x.start_min != null);
        const s = withT.length ? Math.min(...withT.map((x) => x.start_min)) : a.start_min;
        const e = withT.length ? Math.max(...withT.map((x) => x.end_min)) : a.end_min;
        cards.push({ appt: a, s, e, color: st.color || "#334155", kawanishi: false });
      });
    return layoutLanes(cards);
  }
  // 川西整体院：専用列に単色カードで表示（重なりはレーン分割）
  function kawanishiCards() {
    if (!kawanishiService) return [];
    const cards = appts
      .filter((a) => kawaServiceIds.has(a.service_id ?? ""))
      .map((a) => ({ appt: a, s: a.start_min, e: a.end_min }));
    return layoutLanes(cards);
  }
  // 全身通電：専用列に単色カードで表示（重なりはレーン分割＝機器の同時利用がひと目で分かる）
  function dendenCards() {
    const cards = appts
      .filter((a) => dendenServiceIds.has(a.service_id ?? ""))
      .map((a) => ({ appt: a, s: a.start_min, e: a.end_min }));
    return layoutLanes(cards);
  }
  function classGroups(serviceId: string) {
    const map: Record<string, { start: number; end: number; list: ApptWithSteps[] }> = {};
    appts
      .filter((a) => a.service_id === serviceId)
      .forEach((a) => {
        const k = `${a.start_min}-${a.end_min}`;
        (map[k] ||= { start: a.start_min, end: a.end_min, list: [] }).list.push(a);
      });
    return Object.values(map);
  }

  // ---- ドラッグ選択 ----
  const snap = (m: number) => Math.round(m / GRID_STEP) * GRID_STEP;
  const yToMin = (clientY: number) => minForY(clientY - trackTopRef.current);

  // ---- 予約カードのドラッグ移動 ----
  function cardCancel() {
    const p = cardPressRef.current;
    if (p?.timer) window.clearTimeout(p.timer);
    cardPressRef.current = null;
  }
  function cardActivate() {
    const p = cardPressRef.current;
    if (!p || cardActiveRef.current) return;
    cardActiveRef.current = true;
    setDrag(null);
    try { if (navigator.vibrate) navigator.vibrate(8); } catch {}
    const name = staff.find((s) => s.id === p.origStaff)?.name ?? "";
    cardLatestRef.current = { targetStart: p.origStart, targetStaffId: p.origStaff };
    setCardDrag({ id: p.id, dx: 0, dy: 0, targetStart: p.origStart, targetStaffId: p.origStaff, staffName: name });
  }
  function cardBegin(appt: ApptWithSteps, allowStaff: boolean, x: number, y: number, source: "mouse" | "touch") {
    cardCancel();
    cardDraggedRef.current = false;
    cardPressRef.current = {
      id: appt.id, appt, startX: x, startY: y,
      origStart: appt.start_min, origEnd: appt.end_min, origStaff: appt.staff_id,
      timer: window.setTimeout(cardActivate, 240), source, allowStaff,
    };
  }
  function cardMove(x: number, y: number) {
    const p = cardPressRef.current;
    if (!p) return;
    if (!cardActiveRef.current) {
      const moved = Math.hypot(x - p.startX, y - p.startY);
      if (p.source === "mouse") { if (moved <= 4) return; cardActivate(); }
      else { if (moved > 10) cardCancel(); return; }
    }
    const dx = x - p.startX;
    const dy = y - p.startY;
    const dur = p.origEnd - p.origStart;
    const targetStart = Math.max(minMin, Math.min(maxMin - dur, snap(minForY(yFor(p.origStart) + dy))));
    let targetStaffId = p.origStaff;
    if (p.allowStaff) {
      // ドラッグ中のカードは指の下に来るので除外し、その下の担当列を拾う
      const els = document.elementsFromPoint(x, y) as HTMLElement[];
      for (const el of els) {
        if (el.closest?.("[data-appt-card]")) continue;
        const col = el.closest?.("[data-col-staff]") as HTMLElement | null;
        if (col) { targetStaffId = col.getAttribute("data-col-staff"); break; }
      }
    }
    const name = staff.find((s) => s.id === targetStaffId)?.name ?? "";
    cardLatestRef.current = { targetStart, targetStaffId };
    setCardDrag({ id: p.id, dx, dy, targetStart, targetStaffId, staffName: name });
  }
  function cardEnd() {
    const p = cardPressRef.current;
    const active = cardActiveRef.current;
    const latest = cardLatestRef.current;
    cardCancel();
    cardActiveRef.current = false;
    setCardDrag(null);
    cardLatestRef.current = null;
    if (!active || !p || !latest) return;
    const changed = latest.targetStart !== p.origStart || (p.allowStaff && latest.targetStaffId !== p.origStaff);
    cardDraggedRef.current = changed;
    if (!changed) return;
    const nm = p.appt.patient_name || "（未登録）";
    const from = staff.find((s) => s.id === p.origStaff)?.name ?? "-";
    const to = staff.find((s) => s.id === latest.targetStaffId)?.name ?? "-";
    const parts: string[] = [];
    if (latest.targetStart !== p.origStart) parts.push(`${minToLabel(p.origStart)} → ${minToLabel(latest.targetStart)}`);
    if (p.allowStaff && latest.targetStaffId !== p.origStaff) parts.push(`担当：${from} → ${to}`);
    const ts = latest.targetStart, tstaff = latest.targetStaffId, appt = p.appt;
    setConfirmMove({ title: "予約を変更", detail: `${nm}\n${parts.join("\n")}`, run: () => void commitCardMove(appt, ts, tstaff) });
  }
  async function commitCardMove(appt: ApptWithSteps, newStart: number, newStaff: string | null) {
    await supabase.rpc("reschedule_appointment", {
      p_appointment_id: appt.id,
      p_service_id: appt.service_id,
      p_staff_id: newStaff,
      p_date: date,
      p_start_min: newStart,
      p_note: null,
    });
    reload();
  }
  // カードに付けるドラッグ用ハンドラ（マウス＝即／タッチ＝長押し）
  const cardHandlers = (appt: ApptWithSteps, allowStaff: boolean) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.stopPropagation();
      try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch {}
      cardBegin(appt, allowStaff, e.clientX, e.clientY, e.pointerType === "mouse" ? "mouse" : "touch");
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!cardPressRef.current) return;
      if (cardActiveRef.current) e.preventDefault();
      cardMove(e.clientX, e.clientY);
    },
    onPointerUp: () => cardEnd(),
    onPointerCancel: () => cardEnd(),
  });

  // タッチ＝スクロール優先／マウス＝ドラッグ選択。タップ(=ほぼ動かない)で30分枠のメニュー表示。
  function beginDrag(ctx: ColCtx, e: React.PointerEvent) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    trackTopRef.current = rect.top;
    downRef.current = {
      ctx,
      x: e.clientX,
      y: e.clientY,
      startMin: snap(yToMin(e.clientY)),
      mouse: e.pointerType === "mouse",
    };
    setPop(null);
    // マウスのみ即キャプチャしてドラッグ選択（タッチはブラウザのスクロールに任せる）
    if (e.pointerType === "mouse") {
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {}
    }
  }
  function moveDrag(e: React.PointerEvent) {
    const d = downRef.current;
    if (!d || !d.mouse) return; // タッチはスクロールさせる
    const m = snap(yToMin(e.clientY));
    if (!drag) {
      if (Math.abs(e.clientY - d.y) < 4 && Math.abs(e.clientX - d.x) < 4) return;
      setDrag({ ctx: d.ctx, a: d.startMin, b: m });
    } else {
      setDrag((dd) => (dd ? { ...dd, b: m } : dd));
    }
  }
  function endDrag(e: React.PointerEvent) {
    const d = downRef.current;
    downRef.current = null;
    if (drag) {
      const lo = Math.max(minMin, Math.min(drag.a, drag.b));
      let hi = Math.min(maxMin, Math.max(drag.a, drag.b));
      if (hi <= lo) hi = Math.min(maxMin, lo + GRID_STEP);
      const ctx = drag.ctx;
      setDrag(null);
      setPop({ ctx, start: lo, end: hi, x: e.clientX, y: e.clientY });
      return;
    }
    // タップ（ほぼ動いていない）→ 30分枠のメニュー
    if (d && Math.abs(e.clientY - d.y) < 8 && Math.abs(e.clientX - d.x) < 8) {
      const lo = Math.max(minMin, d.startMin);
      const hi = Math.min(maxMin, lo + GRID_STEP);
      setPop({ ctx: d.ctx, start: lo, end: hi, x: e.clientX, y: e.clientY });
    }
  }
  function cancelDrag() {
    downRef.current = null;
    setDrag(null);
  }

  function bandFor(ctx: ColCtx): [number, number] | null {
    if (drag && ctxKey(drag.ctx) === ctxKey(ctx))
      return [Math.min(drag.a, drag.b), Math.max(drag.a, drag.b)];
    if (pop && ctxKey(pop.ctx) === ctxKey(ctx)) return [pop.start, pop.end];
    return null;
  }

  // 編集ポップアップから：この予約の時間を休診にする（埋まった枠でも急な休診ができる）
  async function quickCloseAppt(appt: ApptWithSteps) {
    const closeStaff = appt.staff_id ?? null;
    const closeSvc = appt.staff_id ? null : (appt.service_id ?? null);
    if (!confirm(`${minToLabel(appt.start_min)}〜${minToLabel(appt.end_min)} を休診にしますか？（既存の予約はそのまま残ります）`)) return;
    await supabase.from("closures").insert({
      date,
      staff_id: closeStaff,
      service_id: closeSvc,
      start_min: appt.start_min,
      end_min: Math.max(appt.end_min, appt.start_min + GRID_STEP),
      reason: null,
    });
    setModal(null);
    reload();
  }
  // 編集ポップアップから：この予約の時間・担当で予約追加（追加モーダルを開く）
  function quickAddAtAppt(appt: ApptWithSteps) {
    setModal({
      mode: "add",
      staffId: appt.staff_id ?? undefined,
      serviceId: appt.staff_id ? undefined : (appt.service_id ?? undefined),
      startMin: appt.start_min,
    });
  }

  async function makeClosure() {
    if (!pop) return;
    await supabase.from("closures").insert({
      date,
      staff_id: pop.ctx.staffId ?? null,
      service_id: pop.ctx.serviceId ?? null,
      start_min: pop.start,
      end_min: pop.end,
      reason: null,
    });
    setPop(null);
    reload();
  }

  // タップ位置から営業終了までを一括休診（急な「17時以降ドーンと休診」用）
  async function makeClosureFromHere() {
    if (!pop) return;
    await supabase.from("closures").insert({
      date,
      staff_id: pop.ctx.staffId ?? null,
      service_id: pop.ctx.serviceId ?? null,
      start_min: pop.start,
      end_min: maxMin,
      reason: null,
    });
    setPop(null);
    reload();
  }

  async function removeClosure(id: string) {
    if (!confirm("この休診を解除しますか？")) return;
    await supabase.from("closures").delete().eq("id", id);
    reload();
  }

  // 臨時の予約可能枠（昼休み開放・体幹の臨時開催など）を作成／解除
  async function makeOpening() {
    if (!pop || (!pop.ctx.staffId && !pop.ctx.serviceId)) return;
    await supabase.from("openings").insert({
      date,
      staff_id: pop.ctx.staffId ?? null,
      service_id: pop.ctx.serviceId ?? null,
      start_min: pop.start,
      end_min: pop.end,
    });
    setPop(null);
    reload();
  }
  async function removeOpening(id: string) {
    if (!confirm("この予約可能枠を解除しますか？")) return;
    await supabase.from("openings").delete().eq("id", id);
    reload();
  }
  // 当該担当者の臨時開放枠
  function openingBands(staffId: string): Opening[] {
    return openings.filter((o) => o.staff_id === staffId);
  }
  // 当該クラス（体幹教室）の臨時開放枠
  function classOpeningBands(serviceId: string): Opening[] {
    return openings.filter((o) => o.service_id === serviceId);
  }

  const dObj = (() => {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(y, m - 1, d);
  })();

  return (
    <div>
      {/* 日付（左）＋予約追加（右）を1段にコンパクトに（前後・今日・個別売上は上部の共通ツールバー） */}
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className={`truncate text-sm font-bold ${holidayName(date) ? "text-rose-500" : "text-slate-700"}`}>
          {dObj.getMonth() + 1}/{dObj.getDate()}（{WEEKDAY_LABELS[dObj.getDay()]}）
          {holidayName(date) && <span className="ml-1 text-[11px] font-bold text-rose-500">{holidayName(date)}</span>}
        </span>
        <button
          onClick={() => setModal({ mode: "add" })}
          className="shrink-0 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-bold text-white active:bg-blue-700"
        >
          ＋ 予約追加
        </button>
      </div>

      {loading ? (
        <p className="py-10 text-center text-sm text-slate-500">読み込み中…</p>
      ) : (
        <div
          ref={boardScrollRef}
          onTouchStart={onBoardTouchStart}
          onTouchEnd={onBoardTouchEnd}
          className="overflow-auto overscroll-contain rounded-xl border bg-white"
          // 枠を画面下端まで固定（内容が短い日でも縮まず画面いっぱいに）。
          style={{ height: boardMaxH ? `${boardMaxH}px` : "calc(100dvh - 200px)" }}
        >
          <div className="flex w-full">
            {/* 時間ラベル列 */}
            <div className="w-12 shrink-0 border-r bg-slate-50">
              <div className="sticky top-0 z-30 h-8 border-b bg-slate-50" />
              <div className="relative" style={{ height }}>
                {ticks.map((t) => (
                  <div
                    key={t}
                    className="absolute left-0 w-full pr-1 text-right text-[10px] text-slate-400"
                    style={{ top: yFor(t) - 6 }}
                  >
                    {minToLabel(t)}
                  </div>
                ))}
              </div>
            </div>

            {/* 担当者列 */}
            {staff.map((st) => {
              const ctx: ColCtx = { staffId: st.id, canClose: true };
              return (
                <Column
                  key={st.id}
                  header={st.name}
                  headerColor={st.color || "#334155"}
                  colStaffId={st.id}
                  nowY={nowYVal}
                  height={height}
                  yFor={yFor}
                  ticks={ticks}
                  offRanges={staffOffRanges(st.id)}
                  closureBands={closureBands(st.id)}
                  onClosureClick={(id, start, end, x, y) => setPop({ ctx, start, end, x, y, closureId: id })}
                  openingBands={openingBands(st.id)}
                  onOpeningClick={removeOpening}
                  band={bandFor(ctx)}
                  onPointerDownTrack={(e) => beginDrag(ctx, e)}
                  onPointerMoveTrack={moveDrag}
                  onPointerUpTrack={endDrag}
                  onPointerCancelTrack={cancelDrag}
                >
                  {columnCards(st).map(({ appt, s, e, color, kawanishi, lane, cols }) => {
                    const topSnap = snap(s);
                    const botSnap = Math.max(snap(e), topSnap + GRID_STEP);
                    const cardTop = yFor(topSnap);
                    const w = 100 / cols;
                    // 川西は単色、通常予約は通電（薄）＋施術（濃）の2段
                    const segs = kawanishi
                      ? [{ s: topSnap, e: botSnap, tone: "dark" as const }]
                      : apptSegments(appt, topSnap, botSnap);
                    const cd = cardDrag && cardDrag.id === appt.id ? cardDrag : null;
                    return (
                      <button
                        key={`${appt.id}-${lane}`}
                        data-appt-card="1"
                        {...cardHandlers(appt, true)}
                        onClick={() => {
                          if (cardDraggedRef.current) { cardDraggedRef.current = false; return; }
                          setModal({ mode: "edit", appt });
                        }}
                        className="absolute z-20"
                        style={{
                          top: cardTop,
                          height: yFor(botSnap) - cardTop - 2,
                          left: `${lane * w}%`,
                          width: `${w}%`,
                          background: "transparent",
                          touchAction: "none",
                          opacity: appt.status === "done" ? 0.5 : undefined,
                          ...(cd ? { transform: `translate(${cd.dx}px, ${cd.dy}px)`, zIndex: 50, opacity: 0.9, filter: "drop-shadow(0 10px 20px rgba(0,0,0,.3))" } : {}),
                        }}
                        title={`${minToLabel(appt.start_min)} ${appt.patient_name ?? ""}`}
                      >
                        {cd && (
                          <span className="absolute -top-5 left-0 z-40 whitespace-nowrap rounded bg-slate-900/90 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            {cd.staffName || "担当なし"} {minToLabel(cd.targetStart)}
                          </span>
                        )}
                        {appt.status === "done" && (
                          <span className="absolute right-0.5 top-0.5 z-30 rounded bg-white/90 px-1 text-[9px] font-bold text-slate-600">
                            済
                          </span>
                        )}
                        {hasParentTsuden(appt) && (
                          <span title="保護者・全身通電オプション" className="absolute left-0.5 top-0.5 z-30 rounded bg-white/90 px-0.5 text-[10px] leading-none">⚡️</span>
                        )}
                        {segs.map((sg, i) => (
                          <div
                            key={i}
                            className="absolute inset-x-0 flex items-center justify-start overflow-hidden rounded-[4px] px-1 text-left"
                            style={{
                              top: yFor(sg.s) - cardTop,
                              height: yFor(sg.e) - yFor(sg.s),
                              backgroundColor: kawanishi ? color : segColor(color, sg.tone),
                              border: "0.5px solid rgba(255,255,255,.95)",
                            }}
                          >
                            <span
                              className="w-full overflow-hidden whitespace-nowrap text-[11.5px] font-medium leading-[1.15] text-white"
                              style={{ textShadow: TEXT_SHADOW }}
                            >
                              {/* 保護者オプションの通電帯は出さない（⚡️で分かる）。通電(薄)・施術(濃)とも患者名を表示。バッジは施術側のみ */}
                              {sg.tone !== "light" && (
                                <>
                                  {prevInsured.has(normName(appt.patient_name)) && (
                                    <span
                                      className="mr-0.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full border-2 border-white bg-rose-500 align-middle"
                                      title="前回保険あり：手書きカルテの準備を"
                                    />
                                  )}
                                  {personalIds.has(appt.service_id ?? "") && (
                                    <span className="mr-0.5 rounded-[3px] bg-white px-0.5 text-[9px] font-black text-indigo-700 align-middle">P</span>
                                  )}
                                </>
                              )}
                              {appt.patient_name || "（未登録）"}
                            </span>
                          </div>
                        ))}
                      </button>
                    );
                  })}
                </Column>
              );
            })}


            {/* 定員制クラス列（体幹教室）：予約人数 N/定員 を表示 */}
            {classServices.map((cls) => {
              const ctx: ColCtx = { serviceId: cls.id, canClose: true };
              return (
              <Column
                key={cls.id}
                header={cls.name}
                subHeader={`定員${cls.capacity}名`}
                headerColor={CLASS_COLOR}
                nowY={nowYVal}
                height={height}
                yFor={yFor}
                ticks={ticks}
                offRanges={classOffRanges(cls)}
                closureBands={closures
                  .filter(
                    (c) =>
                      (c.staff_id === null && c.service_id === null) ||
                      c.service_id === cls.id
                  )
                  .map((c) => ({
                    id: c.id,
                    start: c.start_min ?? minMin,
                    end: c.end_min ?? maxMin,
                    reason: c.reason,
                  }))}
                onClosureClick={removeClosure}
                openingBands={classOpeningBands(cls.id)}
                onOpeningClick={removeOpening}
                band={bandFor(ctx)}
                onPointerDownTrack={(e) => beginDrag(ctx, e)}
                onPointerMoveTrack={moveDrag}
                onPointerUpTrack={endDrag}
                onPointerCancelTrack={cancelDrag}
              >
                {classGroups(cls.id).map((g, i) => {
                  const gkey = `${cls.id}-${g.start}-${g.end}`;
                  const multi = g.list.length >= 2;
                  const expanded = expandedClass.has(gkey);
                  const nameBtn = (a: ApptWithSteps) => (
                    <button
                      key={a.id}
                      onClick={(e) => { e.stopPropagation(); setModal({ mode: "edit", appt: a }); }}
                      className="flex w-full items-center gap-1 text-left text-[10px] font-medium leading-tight text-white hover:underline"
                      style={{ textShadow: TEXT_SHADOW }}
                    >
                      {/* 1行表示（収まらなければ省略。担当列と同じスタイル） */}
                      <span className="min-w-0 flex-1 truncate">{a.patient_name || "（未登録）"}</span>
                      {freePassNames.has((a.patient_name || "").trim()) ? (
                        // フリーパス＝LINE不要
                        <span className="shrink-0" title="フリーパス（LINE不要）">♾️</span>
                      ) : (
                        a.status === "done" &&
                        (a.line_user_id ? <span className="shrink-0">✅</span> : <span className="shrink-0 text-[9px] opacity-80">済</span>)
                      )}
                    </button>
                  );
                  // 多人数を畳んでいるときは高さを1行ぶんに抑える（下の枠と重ならない）
                  const collapsedHeight = multi && !expanded;
                  return (
                    <div
                      key={i}
                      onClick={() => { if (multi) toggleClassGroup(gkey); }}
                      className={`absolute left-0.5 right-0.5 rounded-[4px] px-1 py-1 ${expanded ? "z-40 shadow-lg" : "z-20"} ${multi ? "cursor-pointer" : ""}`}
                      style={{
                        top: yFor(g.start),
                        minHeight: collapsedHeight ? undefined : yFor(g.end) - yFor(g.start) - 2,
                        backgroundColor: CLASS_COLOR,
                        border: "0.5px solid rgba(255,255,255,.95)",
                      }}
                    >
                      {multi && !expanded ? (
                        // 畳んだ表示：人数だけ（1行）。タップで下に名前を展開。
                        <div className="flex items-center justify-center" style={{ textShadow: TEXT_SHADOW }}>
                          <span className="whitespace-nowrap rounded bg-white/30 px-1.5 text-[11px] font-bold text-white">{g.list.length}人 ▾</span>
                        </div>
                      ) : (
                        <>
                          {/* 展開中の畳むボタン（人数・満は出さない） */}
                          {multi && (
                            <div className="mb-0.5 flex items-center" style={{ textShadow: TEXT_SHADOW }}>
                              <span className="ml-auto rounded bg-white/30 px-1 text-[10px] font-bold text-white">▴</span>
                            </div>
                          )}
                          {g.list.map((a) => nameBtn(a))}
                        </>
                      )}
                    </div>
                  );
                })}
              </Column>
              );
            })}


            {/* 全身通電 専用列（担当なし・機器のみ。重なりは横に分割＝同時利用が分かる） */}
            {dendenServices.length > 0 && (() => {
              const dCtx: ColCtx = { serviceId: dendenDefaultId, canClose: false, noOpening: true };
              return (
              <Column
                key="denden"
                header="全身通電"
                subHeader={dendenCap ? `同時${dendenCap}名` : undefined}
                headerColor={DENDEN_COLOR}
                nowY={nowYVal}
                height={height}
                yFor={yFor}
                ticks={ticks}
                offRanges={[]}
                closureBands={[]}
                band={bandFor(dCtx)}
                onPointerDownTrack={(e) => beginDrag(dCtx, e)}
                onPointerMoveTrack={moveDrag}
                onPointerUpTrack={endDrag}
                onPointerCancelTrack={cancelDrag}
              >
                {dendenCards().map(({ appt, s, e, lane, cols }) => {
                  const topSnap = snap(s);
                  // 40分など枠をまたぐ予約は、占有する枠の末端まで伸ばす（＝2枠分の高さ）
                  const botSnap = Math.max(Math.ceil(e / GRID_STEP) * GRID_STEP, topSnap + GRID_STEP);
                  const cardTop = yFor(topSnap);
                  const w = 100 / cols;
                  return (
                    <button
                      key={`${appt.id}-${lane}`}
                      onClick={() => setModal({ mode: "edit", appt })}
                      className="absolute z-20"
                      style={{
                        top: cardTop,
                        height: yFor(botSnap) - cardTop - 2,
                        left: `${lane * w}%`,
                        width: `${w}%`,
                        background: "transparent",
                        opacity: appt.status === "done" ? 0.5 : undefined,
                      }}
                      title={`${minToLabel(appt.start_min)} ${appt.patient_name ?? ""}`}
                    >
                      {appt.status === "done" && (
                        <span className="absolute right-0.5 top-0.5 z-30 rounded bg-white/90 px-1 text-[9px] font-bold text-slate-600">済</span>
                      )}
                      {/* ワインレッド＋白文字（名前のみ） */}
                      <div
                        className="absolute inset-0 flex items-start justify-start overflow-hidden rounded-[4px] px-1 py-0.5 text-left"
                        style={{ backgroundColor: DENDEN_COLOR, border: "0.5px solid rgba(255,255,255,.95)" }}
                      >
                        <span
                          className="w-full overflow-hidden whitespace-nowrap text-[11.5px] font-semibold leading-[1.15] text-white"
                          style={{ textShadow: TEXT_SHADOW }}
                        >
                          {appt.patient_name || "（未登録）"}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </Column>
              );
            })()}

            {/* 川西整体院 専用列（予約管理用） */}
            {kawanishiService && (() => {
              const ctx: ColCtx = { serviceId: kawanishiService.id, canClose: true };
              return (
                <Column
                  key="kawanishi"
                  header={kawanishiService.name}
                  headerColor={KAWANISHI_COLOR}
                  nowY={nowYVal}
                  height={height}
                  yFor={yFor}
                  ticks={ticks}
                  offRanges={[]}
                  closureBands={closures
                    .filter(
                      (c) =>
                        (c.staff_id === null && c.service_id === null) ||
                        c.service_id === kawanishiService.id
                    )
                    .map((c) => ({
                      id: c.id,
                      start: c.start_min ?? minMin,
                      end: c.end_min ?? maxMin,
                      reason: c.reason,
                    }))}
                  onClosureClick={removeClosure}
                  openingBands={classOpeningBands(kawanishiService.id)}
                  onOpeningClick={removeOpening}
                  band={bandFor(ctx)}
                  onPointerDownTrack={(e) => beginDrag(ctx, e)}
                  onPointerMoveTrack={moveDrag}
                  onPointerUpTrack={endDrag}
                  onPointerCancelTrack={cancelDrag}
                >
                  {kawanishiCards().map(({ appt, s, e, lane, cols }) => {
                    const topSnap = snap(s);
                    const botSnap = Math.max(snap(e), topSnap + GRID_STEP);
                    const cardTop = yFor(topSnap);
                    const w = 100 / cols;
                    return (
                      <button
                        key={`${appt.id}-${lane}`}
                        onClick={() => setModal({ mode: "edit", appt })}
                        className="absolute z-20"
                        style={{
                          top: cardTop,
                          height: yFor(botSnap) - cardTop - 2,
                          left: `${lane * w}%`,
                          width: `${w}%`,
                          background: "transparent",
                          opacity: appt.status === "done" ? 0.5 : undefined,
                        }}
                        title={`${minToLabel(appt.start_min)} ${appt.patient_name ?? ""}`}
                      >
                        {appt.status === "done" && (
                          <span className="absolute right-0.5 top-0.5 z-30 rounded bg-white/90 px-1 text-[9px] font-bold text-slate-600">
                            済
                          </span>
                        )}
                        <div
                          className="absolute inset-x-0 flex items-center justify-start overflow-hidden rounded-[4px] px-1 text-left"
                          style={{
                            top: 0,
                            height: yFor(botSnap) - cardTop - 2,
                            backgroundColor: KAWANISHI_COLOR,
                            border: "0.5px solid rgba(255,255,255,.95)",
                          }}
                        >
                          <span
                            className="w-full overflow-hidden whitespace-nowrap text-[11.5px] font-medium leading-[1.15] text-white"
                            style={{ textShadow: TEXT_SHADOW }}
                          >
                            {appt.patient_name || "（未登録）"}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </Column>
              );
            })()}

          </div>
        </div>
      )}

      {/* ドラッグ後の2択ポップアップ */}
      {pop && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setPop(null)} />
          <div
            className="fixed z-50 max-h-[80vh] w-56 -translate-x-1/2 overflow-auto rounded-xl border bg-white p-3 shadow-xl"
            style={{
              left: Math.min(Math.max(pop.x, 130), window.innerWidth - 130),
              // 画面下寄りでタップしたら上向きに出す（見切れ防止）
              ...(pop.y > window.innerHeight * 0.55
                ? { bottom: Math.max(8, window.innerHeight - pop.y + 8) }
                : { top: pop.y + 8 }),
            }}
          >
            <div className="mb-2 text-center text-xs text-slate-500">
              {minToLabel(pop.start)}〜{minToLabel(pop.end)} をどうしますか？
            </div>
            <button
              onClick={() => {
                setModal({
                  mode: "add",
                  staffId: pop.ctx.staffId,
                  serviceId: pop.ctx.serviceId,
                  startMin: pop.start,
                });
                setPop(null);
              }}
              className="w-full rounded-lg bg-blue-600 py-2.5 text-sm font-bold text-white active:bg-blue-700"
            >
              予約を追加
            </button>
            {pop.closureId && (
              <button
                onClick={() => {
                  removeClosure(pop.closureId as string);
                  setPop(null);
                }}
                className="mt-2 w-full rounded-lg border border-slate-300 bg-slate-50 py-2.5 text-sm font-bold text-slate-600 active:bg-slate-100"
              >
                休診を解除
              </button>
            )}
            {(pop.ctx.staffId || pop.ctx.serviceId) && !pop.ctx.noOpening &&
              (() => {
                const sid = pop.ctx.staffId;
                const svc = pop.ctx.serviceId;
                const overlap = openings.find(
                  (o) =>
                    (sid ? o.staff_id === sid : o.service_id === svc) &&
                    o.start_min < pop.end &&
                    o.end_min > pop.start
                );
                return overlap ? (
                  <button
                    onClick={() => {
                      removeOpening(overlap.id);
                      setPop(null);
                    }}
                    className="mt-2 w-full rounded-lg border border-emerald-300 bg-emerald-50 py-2.5 text-sm font-bold text-emerald-700 active:bg-emerald-100"
                  >
                    予約可能を解除
                  </button>
                ) : (
                  <button
                    onClick={makeOpening}
                    className="mt-2 w-full rounded-lg border border-emerald-500 bg-emerald-500 py-2.5 text-sm font-bold text-white active:bg-emerald-600"
                  >
                    予約可能にする
                  </button>
                );
              })()}
            {pop.ctx.canClose && (
              <button
                onClick={makeClosure}
                className="mt-2 w-full rounded-lg border border-slate-300 py-2.5 text-sm font-bold text-slate-700 active:bg-slate-100"
              >
                この枠を休診にする
              </button>
            )}
            {pop.ctx.canClose && pop.start < maxMin && (
              <button
                onClick={makeClosureFromHere}
                className="mt-2 w-full rounded-lg border border-rose-300 bg-rose-50 py-2.5 text-sm font-bold text-rose-700 active:bg-rose-100"
              >
                {minToLabel(pop.start)}以降ぜんぶ休診
              </button>
            )}
          </div>
        </>
      )}

      {modal && (
        <AdminBookingModal
          mode={modal.mode}
          appt={modal.mode === "edit" ? modal.appt : undefined}
          initialStaffId={modal.mode === "add" ? modal.staffId : undefined}
          initialServiceId={modal.mode === "add" ? modal.serviceId : undefined}
          initialStartMin={modal.mode === "add" ? modal.startMin : undefined}
          date={date}
          staff={staff}
          services={services}
          equipment={equipment}
          onClose={() => setModal(null)}
          onDone={() => {
            setModal(null);
            reload();
          }}
          onQuickClose={modal.mode === "edit" ? () => quickCloseAppt(modal.appt) : undefined}
          onQuickAdd={modal.mode === "edit" ? () => quickAddAtAppt(modal.appt) : undefined}
        />
      )}

      {confirmMove && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-6">
          <div className="absolute inset-0 bg-black/40" onClick={() => setConfirmMove(null)} />
          <div className="relative w-full max-w-xs rounded-2xl bg-white p-5 shadow-xl">
            <div className="mb-2 text-sm font-bold text-slate-800">{confirmMove.title}</div>
            <div className="mb-4 whitespace-pre-line text-sm text-slate-600">{confirmMove.detail}</div>
            <div className="flex gap-2">
              <button onClick={() => setConfirmMove(null)} className="flex-1 rounded-lg border px-3 py-2 text-sm font-bold text-slate-600 active:bg-slate-100">元に戻す</button>
              <button onClick={() => { confirmMove.run(); setConfirmMove(null); }} className="flex-1 rounded-lg bg-blue-600 px-3 py-2 text-sm font-bold text-white active:bg-blue-700">変更を確定</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Column({
  header,
  subHeader,
  headerColor,
  height,
  yFor,
  ticks,
  offRanges,
  closureBands,
  onClosureClick,
  openingBands = [],
  onOpeningClick,
  band,
  onPointerDownTrack,
  onPointerMoveTrack,
  onPointerUpTrack,
  onPointerCancelTrack,
  colStaffId,
  nowY = null,
  children,
}: {
  header: string;
  subHeader?: string;
  headerColor: string;
  colStaffId?: string;
  nowY?: number | null;
  height: number;
  yFor: (m: number) => number;
  ticks: number[];
  offRanges: Array<[number, number]>;
  closureBands: ClosureBand[];
  onClosureClick?: (id: string, start: number, end: number, x: number, y: number) => void;
  openingBands?: Opening[];
  onOpeningClick?: (id: string) => void;
  band?: [number, number] | null;
  onPointerDownTrack?: (e: React.PointerEvent) => void;
  onPointerMoveTrack?: (e: React.PointerEvent) => void;
  onPointerUpTrack?: (e: React.PointerEvent) => void;
  onPointerCancelTrack?: (e: React.PointerEvent) => void;
  children: React.ReactNode;
}) {
  const draggable = Boolean(onPointerDownTrack);
  return (
    <div className="min-w-0 flex-1 border-r last:border-r-0">
      <div
        className="sticky top-0 z-30 flex h-8 flex-col items-center justify-center border-b text-xs font-bold text-white"
        style={{ backgroundColor: headerColor }}
      >
        <span>{header}</span>
        {subHeader && <span className="text-[9px] font-normal opacity-80">{subHeader}</span>}
      </div>
      <div className="relative select-none" style={{ height }} data-col-staff={colStaffId}>
        {/* 目盛り線 */}
        {ticks.map((t) => (
          <div
            key={t}
            className="absolute left-0 w-full border-t border-slate-100"
            style={{ top: yFor(t) }}
          />
        ))}
        {/* 現在時刻バー（今日のみ・親が算出したY） */}
        {nowY != null && (
          <div className="pointer-events-none absolute left-0 z-20 w-full" style={{ top: nowY }}>
            <div className="absolute -left-[3px] -top-[4px] h-[8px] w-[8px] rounded-full bg-rose-500" />
            <div className="h-[2px] w-full bg-rose-500" />
          </div>
        )}
        {/* 勤務外グレー */}
        {offRanges.map(([s, e], i) => (
          <div
            key={i}
            className="absolute left-0 w-full bg-slate-200/60"
            style={{ top: yFor(s), height: yFor(e) - yFor(s) }}
          />
        ))}
        {/* ドラッグ用オーバーレイ（空き部分の入力を拾う。カードは z-20 で上） */}
        {draggable && (
          <div
            className="absolute inset-0 z-0"
            style={{ touchAction: "auto" }}
            onPointerDown={onPointerDownTrack}
            onPointerMove={onPointerMoveTrack}
            onPointerUp={onPointerUpTrack}
            onPointerCancel={onPointerCancelTrack}
          />
        )}
        {/* 休診バンド（タップで「予約追加／休診解除」メニュー）*/}
        {closureBands.map((c) => (
          <button
            key={c.id}
            onClick={(e) => { e.stopPropagation(); onClosureClick?.(c.id, c.start, c.end, e.clientX, e.clientY); }}
            title="タップで予約追加／休診解除"
            className="absolute left-0 z-10 w-full overflow-hidden border-y border-slate-400/40 bg-slate-400/45 text-[10px] font-bold text-slate-600"
            style={{
              top: yFor(c.start),
              height: yFor(c.end) - yFor(c.start),
              backgroundImage:
                "repeating-linear-gradient(45deg, transparent, transparent 6px, rgba(100,116,139,.15) 6px, rgba(100,116,139,.15) 12px)",
            }}
          >
            休診{c.reason ? `・${c.reason}` : ""}
          </button>
        ))}
        {/* 臨時の予約可能枠（クリックで解除）*/}
        {openingBands.map((o) => (
          <button
            key={o.id}
            onClick={() => onOpeningClick?.(o.id)}
            title="クリックで予約可能を解除"
            className="absolute left-0 z-10 flex w-full items-center justify-center overflow-hidden border-y border-emerald-400/50 bg-emerald-400/25 text-[10px] font-bold text-emerald-700"
            style={{
              top: yFor(o.start_min),
              height: yFor(o.end_min) - yFor(o.start_min),
            }}
          >
            予約可
          </button>
        ))}
        {/* 選択バンド */}
        {band && (
          <div
            className="pointer-events-none absolute left-0 z-10 w-full rounded-sm border-2 border-blue-500 bg-blue-500/25"
            style={{
              top: yFor(band[0]),
              height: Math.max(2, yFor(band[1]) - yFor(band[0])),
            }}
          />
        )}
        {children}
      </div>
    </div>
  );
}
