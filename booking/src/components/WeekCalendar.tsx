"use client";

import { useMemo } from "react";
import type {
  AppointmentStep,
  BookingWindow,
  BusinessHours,
  Closure,
  Equipment,
  Opening,
  ServiceStep,
  StaffSchedule,
} from "@/lib/types";
import {
  acceptsDate,
  addDays,
  checkAvailability,
  classSlot,
  isClassService,
  isMonthOpen,
  minToLabel,
  monthKey,
  timeRows,
  toDateStr,
  WEEKDAY_LABELS,
  type DayContext,
} from "@/lib/booking";

interface Props {
  serviceId: string;
  serviceSteps: ServiceStep[];
  capacity: number; // 1=通常 / 2以上=定員制クラス
  classStarts?: number[]; // クラスの開始時刻を固定する場合（分）
  afterHours?: boolean; // 時間外予約（勤務時間外の固定夜枠のみ）
  afterHoursStarts?: number[]; // 時間外の固定開始時刻（分）例: 20:30/21:00/21:30
  staffId: string;
  weekStart: Date; // 月曜
  schedules: StaffSchedule[]; // 通常=当該担当者 / クラス=全担当者
  openings?: Opening[]; // 臨時の予約可能枠（昼休み開放など）
  closures: Closure[];
  apptSteps: AppointmentStep[];
  equipment: Equipment[];
  slotUnit?: number; // 表示単位 15/30
  sameDayOk?: boolean; // 当日予約可否
  lastAcceptMin?: number | null; // 最終受付時刻
  ahLastEndMin?: number | null; // 時間外：終了がこの時刻を超える枠は出さない（予約可で開放された枠は例外）
  windows?: BookingWindow[]; // 月別公開設定
  maxMonth?: string | null; // これより後の月(YYYY-MM)は非表示（未解放の月を隠す）
  roomBusyByDate?: Record<string, { s: number; e: number }[]>; // 日付→部屋使用中区間（部屋排他）
  businessHours?: BusinessHours[]; // 医院の営業時間（曜日ごと）
  restrictToBusinessHours?: boolean; // true=営業時間内のみ予約可（パーソナル用。時間外は×）
  openingOnly?: boolean; // true=解放枠がある日だけ予約可（川西院用。基本休診）
  openingServiceIds?: string[]; // 解放制カテゴリー(川西)の全サービスID。解放枠の判定をメニュー横断で共有するため
  kawanishiDates?: string[]; // 川西整体院が開いている日（担当が川西へ＝茨木は休診）。列見出しに「川西院」表示
  selected: { date: string; startMin: number } | null;
  onSelect: (date: string, startMin: number) => void;
  accentColor?: string | null; // 担当カラー（空き○の色分け）
  excludeApptId?: string | null; // 変更(リスケ)中の予約ID。空き判定から除外（自分の枠を埋まり扱いしない）
}

// セル表示の種類
type Cell =
  | { kind: "off" }
  | { kind: "busy" } // 通常メニューの ×
  | { kind: "ok" } // 通常メニューの ○
  | { kind: "class-ok"; remaining: number }
  | { kind: "class-full" }
  | { kind: "class-closed" };

export default function WeekCalendar({
  serviceId,
  serviceSteps,
  capacity,
  classStarts,
  afterHours = false,
  afterHoursStarts,
  staffId,
  weekStart,
  schedules,
  openings = [],
  closures,
  apptSteps,
  equipment,
  slotUnit = 30,
  sameDayOk = true,
  lastAcceptMin = null,
  ahLastEndMin = null,
  windows = [],
  maxMonth = null,
  roomBusyByDate = {},
  businessHours = [],
  restrictToBusinessHours = false,
  openingOnly = false,
  openingServiceIds,
  kawanishiDates,
  selected,
  onSelect,
  accentColor,
  excludeApptId = null,
}: Props) {
  const isClass = isClassService(capacity);
  const bhByWeekday = useMemo(
    () => Object.fromEntries(businessHours.map((b) => [b.weekday, b])) as Record<number, BusinessHours>,
    [businessHours]
  );
  // 予約全体[start,end]が営業時間の枠（午前 or 午後）に収まっているか
  const withinBusinessHours = (weekday: number, start: number, end: number): boolean => {
    const b = bhByWeekday[weekday];
    if (!b || !b.is_open) return false;
    const inSeg1 =
      b.seg1_start != null && b.seg1_end != null && b.seg1_start <= start && b.seg1_end >= end;
    const inSeg2 =
      b.seg2_start != null && b.seg2_end != null && b.seg2_start <= start && b.seg2_end >= end;
    return inSeg1 || inSeg2;
  };
  const accent = accentColor && /^#[0-9a-f]{6}$/i.test(accentColor) ? accentColor : null;
  const windowByMonth = useMemo(
    () => Object.fromEntries(windows.map((w) => [w.year_month, w])) as Record<string, BookingWindow>,
    [windows]
  );

  const equipmentById = useMemo(
    () => Object.fromEntries(equipment.map((e) => [e.id, e])) as Record<string, Equipment>,
    [equipment]
  );

  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart]
  );

  // 解放制(川西)の判定に使うサービスID集合。メニュー(初めて/施術50等)が違っても
  // 同カテゴリーの解放枠を共有する。未指定なら自メニューのみ。
  const kawaIdSet = useMemo(
    () => new Set(openingServiceIds && openingServiceIds.length ? openingServiceIds : [serviceId]),
    [openingServiceIds, serviceId]
  );
  // 川西解放枠か（解放制メニューの枠）。担当別(staff_id)に紐づく。
  const isKawaOpening = (o: Opening) => kawaIdSet.has(o.service_id ?? "");

  const rows = useMemo(() => {
    // 時間外予約は勤務時間ではなく、固定の夜枠だけを行にする
    if (afterHours) return [...(afterHoursStarts ?? [])].sort((a, b) => a - b);
    // 解放制(川西など)：勤務時間ではなく解放枠の範囲を60分単位で（毎正時スタート）。担当別。
    if (openingOnly) {
      // 担当別の川西枠。旧データ(staff_id=null)は後方互換で全員に表示（反映し直すと担当付きに置換）。
      const opens = openings.filter(
        (o) => kawaIdSet.has(o.service_id ?? "") && (o.staff_id === staffId || o.staff_id == null)
      );
      if (opens.length === 0) return [];
      return timeRows(opens.map((o) => ({ start_min: o.start_min, end_min: o.end_min })), 60);
    }
    // 臨時開放枠(openings)が通常シフトの範囲外（例：9:00に開けた）でも行を出せるよう範囲に含める。
    // 川西解放枠(service_idが川西)は茨木の勤務枠に混ぜない。
    const opens = openings.filter((o) =>
      isClass ? o.service_id === serviceId : o.staff_id === staffId && !kawaIdSet.has(o.service_id ?? "")
    );
    const combined = [
      ...schedules.map((s) => ({ start_min: s.start_min, end_min: s.end_min })),
      ...opens.map((o) => ({ start_min: o.start_min, end_min: o.end_min })),
    ];
    return timeRows(combined, slotUnit);
  }, [afterHours, afterHoursStarts, openingOnly, schedules, openings, slotUnit, isClass, serviceId, staffId, kawaIdSet]);

  const grid = useMemo(() => {
    const now = new Date();
    const todayStr = toDateStr(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    return days.map((d) => {
      const dateStr = toDateStr(d);
      const weekday = d.getDay();
      const baseSchedules = schedules.filter((s) => s.weekday === weekday);
      // 臨時開放枠（当該担当者・当日）を勤務枠として追加
      const dayOpenings =
        !isClass && !afterHours
          ? openings.filter((o) => o.date === dateStr && o.staff_id === staffId && !isKawaOpening(o))
          : [];
      const daySchedules = dayOpenings.length
        ? [
            ...baseSchedules,
            ...dayOpenings.map((o) => ({
              id: o.id,
              staff_id: staffId,
              weekday,
              start_min: o.start_min,
              end_min: o.end_min,
            })),
          ]
        : baseSchedules;
      const dayClosures = closures.filter((c) => c.date === dateStr);
      // 変更中(リスケ)の予約は空き判定から除外＝自分の枠を「埋まってる」と数えない
      // （時間外のカスケードで自分の21:00を埋まり扱いして21:30が開く不具合の防止）
      const dayApptSteps = apptSteps.filter(
        (a) => a.date === dateStr && (!excludeApptId || a.appointment_id !== excludeApptId)
      );
      const isPastDay = dateStr < todayStr;
      const isToday = dateStr === todayStr;
      const win = windowByMonth[monthKey(dateStr)];
      // 月が未公開 or 受付期間外 or 当日不可 → 予約枠を出さない
      const dayBlocked =
        (maxMonth != null && monthKey(dateStr) > maxMonth) || // 未解放の先の月は隠す
        !isMonthOpen(win, now) ||
        !acceptsDate(win, dateStr) ||
        (isToday && !sameDayOk);

      // 時間外の固定枠が休診にかかっているか（院全体 or 当該担当者）。
      // 休診の終了時刻ちょうどに始まる枠（例：〜21:30の休診→21:30枠）も塞ぐため、
      // 開始時刻を「終了時刻を含めて」判定する（end_min >= t）。終日(start_min=null)も休診。
      const ahBlockers = dayClosures.filter(
        (c) => c.service_id === null && (c.staff_id === null || c.staff_id === staffId)
      );
      const ahClosedAt = (t: number) =>
        ahBlockers.some(
          (c) => c.start_min === null || ((c.start_min as number) <= t && (c.end_min ?? 0) >= t)
        );
      // 時間外：受付終了時刻を超える（終了がahLastEndMin超）枠は出さない。
      // ただし管理が「予約可」で開放した枠（openings）は例外で受け付ける。
      const ahDur = serviceSteps.reduce((sum, s) => sum + s.duration_min, 0);
      const ahOpened = (t: number) =>
        openings.some(
          (o) =>
            (o.staff_id === staffId || o.service_id === serviceId) &&
            o.date === dateStr &&
            o.start_min <= t &&
            o.end_min >= t + ahDur
        );
      const ahCapped = (t: number) =>
        ahLastEndMin != null && t + ahDur > ahLastEndMin && !ahOpened(t);

      // 時間外予約：順次解放。最も早い「予約可能な枠」だけ◯、あとは✕。
      // 休診枠は checkAvailability が不可を返すので✕のまま（＝スキップして次が開く）。
      let activeAh: number | null = null;
      if (afterHours && !isPastDay && !dayBlocked && daySchedules.length > 0) {
        const ahCtx: DayContext = {
          date: dateStr,
          weekday,
          schedules: daySchedules,
          closures: dayClosures.filter(
            (c) => c.service_id === null && (c.staff_id === null || c.staff_id === staffId)
          ),
          staffSteps: dayApptSteps.filter((a) => a.uses_staff && a.staff_id === staffId),
          equipmentSteps: dayApptSteps.filter((a) => a.equipment_id !== null),
          equipmentById,
          roomBusy: roomBusyByDate[dateStr] ?? [],
        };
        for (const t of rows) {
          if (isToday && t <= nowMin) continue;
          if (ahClosedAt(t)) continue; // 休診の枠は飛ばす（終了時刻ちょうどの枠も含む）
          if (ahCapped(t)) continue; // 受付終了時刻を超える枠は出さない（予約可で開放されていなければ）
          if (checkAvailability(serviceSteps, staffId, t, ahCtx, undefined, true).ok) {
            activeAh = t;
            break;
          }
        }
      }

      return rows.map((t): Cell => {
        // 過去の日付・過ぎた時間・最終受付超過・未公開などは予約不可
        if (isPastDay || (isToday && t <= nowMin)) return { kind: "off" };
        if (dayBlocked) return { kind: "off" };

        // 解放制(川西など)：解放枠がある日・時間だけ予約可。前後の予約と10分あける（詰めて効率よく）。
        if (openingOnly) {
          const dur = serviceSteps.reduce((sum, s) => sum + s.duration_min, 0);
          // 川西：同カテゴリーの解放枠を共有しつつ、担当別(staff_id)で判定。
          const opened = openings.some(
            (o) =>
              isKawaOpening(o) && (o.staff_id === staffId || o.staff_id == null) &&
              o.date === dateStr && o.start_min <= t && o.end_min >= t + dur
          );
          if (!opened) return { kind: "off" };
          const closed = dayClosures.some(
            (c) =>
              (c.service_id === serviceId || (c.staff_id === null && c.service_id === null)) &&
              (c.start_min === null || ((c.start_min as number) < t + dur && (c.end_min ?? 0) > t))
          );
          if (closed) return { kind: "off" };
          // 担当(阿部)の他予約と10分以上あける＝前の予約終わり＋10分から次が取れる
          const BUF = 10;
          const busy = dayApptSteps.some(
            (a) =>
              a.uses_staff && a.staff_id === staffId && a.appointment_id !== excludeApptId &&
              a.start_min < t + dur + BUF && a.end_min + BUF > t
          );
          return busy ? { kind: "busy" } : { kind: "ok" };
        }
        // パーソナル：医院の営業時間外は予約不可（after_hours 設定に関係なく必ず締める）
        if (restrictToBusinessHours) {
          const end = t + serviceSteps.reduce((sum, s) => sum + s.duration_min, 0);
          if (!withinBusinessHours(weekday, t, end)) return { kind: "off" };
        }
        // 時間外予約は勤務時間・最終受付に縛られない（固定の夜枠のみ）。
        // ただし営業日（その曜日に勤務がある日）でなければ出さない＝通常と同じ休診曜日。
        if (!afterHours) {
          if (lastAcceptMin != null && t > lastAcceptMin) return { kind: "off" };
          const inAnyShift = daySchedules.some((s) => s.start_min <= t && s.end_min > t);
          if (!inAnyShift) return { kind: "off" };
        } else if (!openingOnly && daySchedules.length === 0) {
          return { kind: "off" };
        }

        if (isClass) {
          // その日の当該クラスの臨時開放枠
          const classOpenings = openings.filter(
            (o) => o.date === dateStr && o.service_id === serviceId
          );
          const openedHere = classOpenings.some(
            (o) => o.start_min <= t && o.end_min > t
          );
          // 開始時刻が固定されているクラスは、その時刻＋臨時開放枠 以外は表示しない
          if (
            classStarts &&
            classStarts.length > 0 &&
            !classStarts.includes(t) &&
            !openedHere
          ) {
            return { kind: "off" };
          }
          const r = classSlot(
            serviceId,
            capacity,
            serviceSteps,
            t,
            daySchedules,
            dayClosures,
            dayApptSteps,
            undefined,
            classOpenings,
            roomBusyByDate[dateStr] ?? []
          );
          if (r.state === "off") return { kind: "off" };
          if (r.state === "closed") return { kind: "class-closed" };
          if (r.state === "full") return { kind: "class-full" };
          return { kind: "class-ok", remaining: r.remaining };
        }

        const ctx: DayContext = {
          date: dateStr,
          weekday,
          schedules: daySchedules,
          closures: dayClosures.filter(
            (c) =>
              c.service_id === null && (c.staff_id === null || c.staff_id === staffId)
          ),
          staffSteps: dayApptSteps.filter(
            (a) => a.uses_staff && a.staff_id === staffId
          ),
          equipmentSteps: dayApptSteps.filter((a) => a.equipment_id !== null),
          equipmentById,
          roomBusy: roomBusyByDate[dateStr] ?? [],
        };

        // 時間外は順次解放：activeAh（最も早い予約可能枠）だけ◯。
        // 予約が入っている枠だけ✕、順次解放前・休診などは ・（off）にする。
        if (afterHours) {
          // 休診にかかる枠は予約不可（終了時刻ちょうどに始まる枠も含めて締める）
          if (!openingOnly && ahClosedAt(t)) return { kind: "off" };
          // 受付終了時刻を超える枠は出さない（予約可で開放されていなければ）
          if (!openingOnly && ahCapped(t)) return { kind: "off" };
          // 川西院：解放枠(openings)がある日・時間だけ予約可。基本は休診(・)。
          if (openingOnly) {
            const dur = serviceSteps.reduce((sum, s) => sum + s.duration_min, 0);
            const opened = openings.some(
              (o) =>
                isKawaOpening(o) && (o.staff_id === staffId || o.staff_id == null) &&
                o.date === dateStr &&
                o.start_min <= t &&
                o.end_min >= t + dur
            );
            if (!opened) return { kind: "off" };
            // 担当が同時刻に他予約（茨木含む）を持っていれば不可
            const busy = dayApptSteps.some(
              (a) => a.uses_staff && a.staff_id === staffId && a.start_min < t + dur && a.end_min > t
            );
            return busy ? { kind: "busy" } : { kind: "ok" };
          }
          if (t === activeAh) return { kind: "ok" };
          const r = checkAvailability(serviceSteps, staffId, t, ctx, undefined, true);
          const booked =
            !r.ok &&
            (r.reason === "担当者の空きなし" ||
              r.reason === "機器の空きなし" ||
              r.reason === "満");
          return booked ? { kind: "busy" } : { kind: "off" };
        }

        const res = checkAvailability(serviceSteps, staffId, t, ctx, undefined, afterHours);
        return res.ok ? { kind: "ok" } : { kind: "busy" };
      });
    });
  }, [
    days,
    rows,
    schedules,
    openings,
    closures,
    apptSteps,
    staffId,
    serviceId,
    serviceSteps,
    capacity,
    classStarts,
    afterHours,
    openingOnly,
    restrictToBusinessHours,
    bhByWeekday,
    isClass,
    equipmentById,
    windowByMonth,
    sameDayOk,
    lastAcceptMin,
    ahLastEndMin,
    excludeApptId,
    roomBusyByDate,
    kawaIdSet,
  ]);

  // 川西院が開いている日＝担当が川西へ行くため茨木は予約不可。
  // その日にこの担当の空きが1つも無ければ列見出しに「川西院」を表示。
  const kawaSet = useMemo(() => new Set(kawanishiDates ?? []), [kawanishiDates]);
  const kawaDayFlags = useMemo(
    () =>
      days.map(
        (d, di) =>
          kawaSet.has(toDateStr(d)) &&
          !grid[di].some((c) => c.kind === "ok" || c.kind === "class-ok")
      ),
    [days, grid, kawaSet]
  );

  if (rows.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-slate-500">
        受付時間が設定されていません。
      </p>
    );
  }

  const today = toDateStr(new Date());

  return (
    <div className="scroll-x overflow-x-auto">
      <table className="w-full border-collapse text-center tabnum">
        <thead>
          <tr>
            <th className="sticky left-0 z-10 bg-slate-50 p-1 text-xs font-normal text-slate-400">
              時間
            </th>
            {days.map((d, di) => {
              const ds = toDateStr(d);
              const isToday = ds === today;
              const isPast = ds < today;
              return (
                <th
                  key={ds}
                  className={`min-w-[42px] p-1 text-xs font-medium ${
                    isPast ? "text-slate-300" : isToday ? "text-blue-600" : "text-slate-600"
                  }`}
                >
                  <div>{WEEKDAY_LABELS[d.getDay()]}</div>
                  <div className={isToday ? "font-bold" : ""}>
                    {d.getMonth() + 1}/{d.getDate()}
                  </div>
                  {kawaDayFlags[di] && (
                    <div className="mt-0.5 rounded bg-emerald-100 px-0.5 py-px text-[9px] font-bold leading-tight text-emerald-700">
                      川西院
                    </div>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((t, ri) => {
            // どの曜日も勤務外の行（昼休みなど）は細く表示して 10-20時を見やすく。
            // 時間外予約は行そのものが予約枠なので圧縮しない。
            const isBreak =
              !afterHours &&
              !schedules.some((s) => s.start_min <= t && s.end_min > t) &&
              !openings.some((o) => o.start_min <= t && o.end_min > t);
            if (isBreak) {
              return (
                <tr key={t}>
                  <td className="sticky left-0 z-10 whitespace-nowrap bg-slate-50 px-1 py-0 text-[10px] leading-none text-slate-300">
                    {minToLabel(t)}
                  </td>
                  {days.map((d) => (
                    <td key={toDateStr(d)} className="p-0">
                      <div className="h-2.5" />
                    </td>
                  ))}
                </tr>
              );
            }
            return (
            <tr key={t}>
              <td className="sticky left-0 z-10 whitespace-nowrap bg-slate-50 px-1 py-0 text-[11px] leading-none text-slate-500">
                {minToLabel(t)}
              </td>
              {days.map((d, di) => {
                const cell = grid[di][ri];
                const ds = toDateStr(d);
                const isSel =
                  selected && selected.date === ds && selected.startMin === t;

                // 予約可能セル（通常○ / クラス残N）
                const clickable = cell.kind === "ok" || cell.kind === "class-ok";
                if (clickable) {
                  const label =
                    cell.kind === "class-ok" ? `残${cell.remaining}` : "○";
                  return (
                    <td key={ds} className="p-px">
                      <button
                        type="button"
                        onClick={() => onSelect(ds, t)}
                        style={
                          accent
                            ? isSel
                              ? { backgroundColor: accent, color: "#fff" }
                              : { backgroundColor: accent + "20", color: accent }
                            : undefined
                        }
                        className={`flex h-7 w-full items-center justify-center rounded-md font-bold transition ${
                          cell.kind === "class-ok" ? "text-[11px]" : "text-sm"
                        } ${
                          accent
                            ? "active:opacity-80"
                            : isSel
                            ? "bg-blue-600 text-white"
                            : "bg-blue-50 text-blue-600 active:bg-blue-100"
                        }`}
                      >
                        {label}
                      </button>
                    </td>
                  );
                }

                // 満（クラス）
                if (cell.kind === "class-full") {
                  return (
                    <td key={ds} className="p-px">
                      <div className="flex h-7 items-center justify-center rounded-md bg-slate-100 text-[11px] font-bold text-slate-400">
                        満
                      </div>
                    </td>
                  );
                }

                // × / 休 / 時間外
                const mark =
                  cell.kind === "busy" || cell.kind === "class-closed" ? "×" : "·";
                return (
                  <td key={ds} className="p-px">
                    <div className="flex h-7 items-center justify-center text-slate-300">
                      {mark}
                    </div>
                  </td>
                );
              })}
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
