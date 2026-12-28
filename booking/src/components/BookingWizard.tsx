"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  loadAllStaff,
  loadAppointmentSteps,
  loadBookingWindows,
  loadBusinessHours,
  loadClosures,
  loadEquipment,
  loadOpenings,
  loadSchedules,
  loadServicePrices,
  loadServices,
  loadSettings,
  loadStaffServices,
} from "@/lib/data";
import { DEFAULT_OPTIONS, defaultPrices, menuPrices, menuHasTsuden, type SelfPrices, type SelfOptions } from "@/lib/pricing";
import MyStatusBanner from "@/components/MyStatusBanner";
import { TraBadge, TraLoading } from "@/components/TraLogo";
import type {
  AppointmentStep,
  BookingWindow,
  BusinessHours,
  Closure,
  Equipment,
  Opening,
  SavedPatient,
  ServicePrice,
  ServiceWithSteps,
  Settings,
  Staff,
  StaffSchedule,
} from "@/lib/types";
import {
  addDays,
  fromDateStr,
  isMonthOpen,
  minToLabel,
  monthKey,
  startOfWeek,
  toDateStr,
  totalDuration,
  WEEKDAY_LABELS,
} from "@/lib/booking";
import WeekCalendar from "./WeekCalendar";

const STORAGE_KEY = "abe_booking_patient";
const STORAGE_KEY_LIST = "abe_booking_patients"; // 端末に保存した家族分の一覧
const STORAGE_KEY_LAST_STAFF = "abe_booking_last_staff"; // 前回担当した人（次回の初期選択に）

// hex色を薄い背景色に（未選択の担当ピル用）。#rgb / #rrggbb 対応。
function hexToRgba(hex: string, a: number): string {
  const h = (hex || "").replace("#", "");
  const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const r = parseInt(n.slice(0, 2), 16) || 51;
  const g = parseInt(n.slice(2, 4), 16) || 65;
  const b = parseInt(n.slice(4, 6), 16) || 85;
  return `rgba(${r},${g},${b},${a})`;
}

// LIFF SDK の最小型（CDN読み込みのため型定義だけ用意）
interface LiffApi {
  init: (config: { liffId: string }) => Promise<void>;
  isLoggedIn: () => boolean;
  getIDToken: () => string | null;
  login: (config?: { redirectUri?: string }) => void;
  isInClient: () => boolean;
}

type Step = 1 | 2 | 3 | 4 | 5;

// 冪等キー（UUID）。crypto.randomUUID が無い環境向けにフォールバックも用意。
function newIdemKey(): string {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  } catch {
    /* noop */
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// 院（拠点）。川西整体院メニューだけ川西、それ以外は茨木本院。
type ClinicId = "" | "ibaraki" | "kawanishi";
const CLINICS: { id: Exclude<ClinicId, "">; name: string; sub: string; icon: string }[] = [
  { id: "ibaraki", name: "茨木本院", sub: "接骨・鍼灸・全身通電・体幹教室", icon: "🏥" },
  { id: "kawanishi", name: "川西整体院", sub: "整体（施術50分）", icon: "🌿" },
];

// ブランドカラー
const NAVY = "#0f1f40";
const GOLD = "#c9a24b";

// TRA 円形ロゴバッジ（公式ロゴ準拠のSVG再現）
// スタッフのアバター（顔写真 or 頭文字）
function StaffAvatar({ staff, size = 60 }: { staff: Staff; size?: number }) {
  if (staff.image_path) {
    return (
      <div
        className="shrink-0 overflow-hidden rounded-full bg-slate-100"
        style={{ width: size, height: size }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={staff.image_path}
          alt={staff.display_name || staff.name}
          className="h-full w-full object-cover"
          style={{
            transform: `translate(${(staff.image_pos_x ?? 50) - 50}%, ${(staff.image_pos_y ?? 50) - 50}%) scale(${staff.image_scale ?? 1})`,
          }}
        />
      </div>
    );
  }
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full font-bold text-white"
      style={{ width: size, height: size, backgroundColor: staff.color || "#334155" }}
    >
      {(staff.display_name || staff.name).slice(0, 1)}
    </div>
  );
}

// メニューカードのサムネイル（画像 or 仮アイコン）。big=主役カード用に一回り大きく。
function MenuThumb({ service, big }: { service: ServiceWithSteps; big?: boolean }) {
  return (
    <div
      className={`aspect-square shrink-0 self-start overflow-hidden rounded-xl bg-slate-100 ${
        big ? "w-[34%] max-w-[150px]" : "w-[30%] max-w-[130px]"
      }`}
    >
      {service.image_path ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={service.image_path} alt="" className="h-full w-full object-cover" />
      ) : (
        <div className={`flex h-full w-full items-center justify-center ${big ? "text-4xl" : "text-3xl"}`}>
          {menuIcon(service)}
        </div>
      )}
    </div>
  );
}

// メニューカードのバッジ
function MenuBadge({ service, stopped }: { service: ServiceWithSteps; stopped: boolean }) {
  const base = "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold";
  if (stopped)
    return <span className={`${base} bg-slate-400 text-white`}>新規受付停止中</span>;
  if (service.recommended)
    return <span className={`${base} bg-blue-600 text-white`}>イチオシ</span>;
  if (service.badge)
    return (
      <span className={base} style={{ backgroundColor: "#f4edda", color: "#a9822f" }}>
        {service.badge}
      </span>
    );
  return null;
}

// メニューカードの先頭アイコン
function menuIcon(s: ServiceWithSteps): string {
  if (s.after_hours) return "🌙";
  if (s.capacity > 1) return "🤸"; // 体幹教室など定員制クラス
  if (s.category === "川西整体院") return "🌿";
  if (s.recommended) return "⭐";
  return "💪"; // 通常施術
}

// 生年月日を「年／月／日」のプルダウンで選ぶ（カレンダーを何度も送る手間をなくす）。
// 値は "YYYY-MM-DD"（空なら未確定）。外部からの自動入力（患者照合）にも追従する。
function BirthDateSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const parse = (v: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || "");
    return m ? { y: m[1], mo: String(+m[2]), d: String(+m[3]) } : { y: "", mo: "", d: "" };
  };
  const [st, setSt] = useState(() => parse(value));
  const lastRef = useRef(value);
  useEffect(() => {
    if (value !== lastRef.current) { lastRef.current = value; setSt(parse(value)); }
  }, [value]);
  const thisYear = new Date().getFullYear();
  const years: number[] = [];
  for (let y = thisYear; y >= 1920; y--) years.push(y);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const dim = (y: number, mo: number) => new Date(y, mo, 0).getDate();
  const maxDay = st.y && st.mo ? dim(+st.y, +st.mo) : 31;
  const days = Array.from({ length: maxDay }, (_, i) => i + 1);
  const update = (patch: Partial<{ y: string; mo: string; d: string }>) => {
    const next = { ...st, ...patch };
    if (next.y && next.mo && next.d) {
      const md = dim(+next.y, +next.mo);
      if (+next.d > md) next.d = String(md); // 月末を超えたら丸める（例：2/31→2/28）
    }
    setSt(next);
    if (next.y && next.mo && next.d) {
      const iso = `${next.y}-${next.mo.padStart(2, "0")}-${next.d.padStart(2, "0")}`;
      lastRef.current = iso; onChange(iso);
    } else { lastRef.current = ""; onChange(""); }
  };
  const cls = "min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-base";
  return (
    <div className="flex items-center gap-2">
      <select value={st.y} onChange={(e) => update({ y: e.target.value })} className={`${cls} flex-[1.4]`} aria-label="年">
        <option value="">年</option>
        {years.map((y) => <option key={y} value={String(y)}>{y}年</option>)}
      </select>
      <select value={st.mo} onChange={(e) => update({ mo: e.target.value })} className={`${cls} flex-1`} aria-label="月">
        <option value="">月</option>
        {months.map((m) => <option key={m} value={String(m)}>{m}月</option>)}
      </select>
      <select value={st.d} onChange={(e) => update({ d: e.target.value })} className={`${cls} flex-1`} aria-label="日">
        <option value="">日</option>
        {days.map((d) => <option key={d} value={String(d)}>{d}日</option>)}
      </select>
    </div>
  );
}

export default function BookingWizard() {
  const supabase = useMemo(() => createClient(), []);
  const [step, setStep] = useState<Step>(1);

  // マスタ
  const [services, setServices] = useState<ServiceWithSteps[]>([]);
  const [allStaff, setAllStaff] = useState<Staff[]>([]);
  const [allSchedules, setAllSchedules] = useState<StaffSchedule[]>([]);
  const [businessHours, setBusinessHours] = useState<BusinessHours[]>([]);
  const [links, setLinks] = useState<{ staff_id: string; service_id: string }[]>([]);
  const [prices, setPrices] = useState<ServicePrice[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [profileOpen, setProfileOpen] = useState(false); // 担当プロフィールの詳細開閉
  const [menuPickerOpen, setMenuPickerOpen] = useState(false); // メニュー名タップでその場にメニュー一覧を表示
  // 固定ヘッダーの高さ（担当チップをその真下に固定するため測定）
  const headerRef = useRef<HTMLElement>(null);
  const [headerH, setHeaderH] = useState(0);
  useEffect(() => {
    const measure = () => setHeaderH(headerRef.current?.getBoundingClientRect().height ?? 0);
    measure();
    const t = setTimeout(measure, 300); // フォント/レイアウト確定後にもう一度
    window.addEventListener("resize", measure);
    return () => { clearTimeout(t); window.removeEventListener("resize", measure); };
  }, []);
  const [rescheduleId, setRescheduleId] = useState<string | null>(null); // 変更元の予約ID（成功後にキャンセル）
  const [preApplied, setPreApplied] = useState(false); // URLパラメータ（変更導線）の初期反映済みか
  const [windows, setWindows] = useState<BookingWindow[]>([]);
  const [equipment, setEquipment] = useState<Equipment[]>([]);
  const [loadingMaster, setLoadingMaster] = useState(true);
  const [masterError, setMasterError] = useState<string | null>(null);
  // 読み込みが早く終わっても、最低この時間はロゴを回す（一瞬で消えてチラつくのを防ぐ）
  const [minSpin, setMinSpin] = useState(true);

  // 院（拠点）選択。空なら院選択トップを表示。
  const [clinic, setClinic] = useState<ClinicId>("");
  // カテゴリー絞り込み
  const [category, setCategory] = useState<string>("all");

  // 選択
  const [serviceId, setServiceId] = useState<string>("");
  const [fromServiceId, setFromServiceId] = useState<string | null>(null); // 時間外導線の戻り先
  const [ahBooking, setAhBooking] = useState(false); // 時間外枠から選んだ予約（通常メニューのまま20:30以降で確定）
  const [showAfterHours, setShowAfterHours] = useState(false); // 時間外枠のインライン表示
  const [staffId, setStaffId] = useState<string>("");
  const [weekStart, setWeekStart] = useState<Date>(() => startOfWeek(new Date()));
  const [selected, setSelected] = useState<{ date: string; startMin: number } | null>(null);
  const [parentTsuden, setParentTsuden] = useState(false); // 親御さん限定・全身通電20分オプション（+1,500円・時間延長なし）
  const PARENT_TSUDEN_PRICE = 1500; // 保護者限定の特別価格
  const PARENT_TSUDEN_LIST = 3300; // 通常の全身通電20分の料金（取り消し線で表示）

  // 週データ
  const [schedules, setSchedules] = useState<StaffSchedule[]>([]);
  const [closures, setClosures] = useState<Closure[]>([]);
  const [openings, setOpenings] = useState<Opening[]>([]);
  const [apptSteps, setApptSteps] = useState<AppointmentStep[]>([]);
  const [loadingWeek, setLoadingWeek] = useState(false);

  // 患者情報
  const [name, setName] = useState("");
  const [kana, setKana] = useState("");
  const [birth, setBirth] = useState("");
  const [phone, setPhone] = useState("");
  const [isReturning, setIsReturning] = useState(false);
  const [savedList, setSavedList] = useState<SavedPatient[]>([]);

  // 確定
  const [submitting, setSubmitting] = useState(false);
  // 二重送信のハード防止：state更新は非同期なので、同期的に弾くフラグも持つ
  const submitLock = useRef(false);
  // 冪等キー：この予約フォーム1回分につき1つのUUID。連打・戻る→再送信でも
  // 同じキーで送るのでサーバー側で重複予約が作られない。新しい予約を始める
  // （最初に戻る）ときだけ振り直す。
  const [idemKey, setIdemKey] = useState<string>(() => newIdemKey());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lastAppointmentId, setLastAppointmentId] = useState<string | null>(null);
  const [lineEnabled, setLineEnabled] = useState(false);
  const [liffIdToken, setLiffIdToken] = useState<string | null>(null); // LINE内で開いた時の本人トークン
  const [linkedViaLiff, setLinkedViaLiff] = useState(false);
  const [lineSent, setLineSent] = useState<boolean | null>(null); // 確認メッセージ送信の成否
  const [lineErr, setLineErr] = useState<string | null>(null); // 送信失敗時の理由（診断用）

  const service = services.find((s) => s.id === serviceId) || null;
  const isClass = !!service && service.capacity > 1; // 体幹教室など定員制クラス
  // 担当不要メニュー：定員1だが、どの工程も担当者を使わない（全身通電など機器のみ）
  const noStaff = !!service && !isClass && service.steps.length > 0 && !service.steps.some((st) => st.uses_staff);
  const isPersonal = !!service?.personal; // パーソナル（1回／10回分の料金体系）
  // 親御さん向け「全身通電20分」オプションを表示するメニュー：
  // 施術30分／施術30分＋全身通電20分／施術60分／体幹教室
  const parentMenuName = `${service?.name ?? ""} ${service?.patient_name ?? ""}`;
  const parentTsudenEligible = !!service && service.category !== "川西整体院" && (
    isPersonal || // パーソナルトレーニング
    /体幹/.test(parentMenuName) ||
    /はじめて|初めて|初診/.test(parentMenuName) || // 初めての方（50分）など初回メニューも対象
    (/施術/.test(parentMenuName) && /(30|60|３０|６０)\s*分/.test(parentMenuName))
  );
  const parentAddOn = parentTsuden && parentTsudenEligible ? PARENT_TSUDEN_PRICE : 0; // 表示料金に加算する額
  const afterHours = !!service?.after_hours; // 時間外予約（固定の夜枠のみ）
  // 初診専用メニュー（「はじめて方／初めて方／初診専用」など）は再診料金を表示しない
  const initialOnly = /はじめて|初めて|初診専用/.test(`${service?.name ?? ""}${service?.patient_name ?? ""}`);

  // クラスの開始時刻固定（体幹=17:00/18:00/19:30）
  const classStarts = useMemo(() => {
    if (!service?.class_starts) return undefined;
    const arr = service.class_starts
      .split(",")
      .map((x) => parseInt(x.trim(), 10))
      .filter((n) => !isNaN(n));
    return arr.length ? arr : undefined;
  }, [service]);

  // 選択メニュー×担当者の料金（初診/再診）
  const selectedPrice = useMemo(() => {
    if (!service || isClass || !staffId) return null;
    return prices.find((p) => p.service_id === service.id && p.staff_id === staffId) || null;
  }, [service, isClass, prices, staffId]);

  // 明示的に解放された（公開中の窓がある）最後の月。これより後の月は患者に見せない。
  const lastReleasedMonth = useMemo(() => {
    const now = new Date();
    const open = windows.filter((w) => isMonthOpen(w, now)).map((w) => w.year_month);
    return open.length ? open.sort().slice(-1)[0] : null;
  }, [windows]);

  // 次の週に「表示できる日」が1日でもあるか（無ければ＝未解放の月なので次へ進ませない）
  const canNext = useMemo(() => {
    const now = new Date();
    const byM = Object.fromEntries(windows.map((w) => [w.year_month, w]));
    for (let i = 7; i < 14; i++) {
      const ds = toDateStr(addDays(weekStart, i));
      const mk = monthKey(ds);
      if (lastReleasedMonth && mk > lastReleasedMonth) continue; // 未解放の先の月はスキップ
      if (isMonthOpen(byM[mk], now)) return true;
    }
    return false;
  }, [windows, weekStart, lastReleasedMonth]);

  // 表示中の週に未公開の月があれば案内を出す
  const publishNotice = useMemo(() => {
    const now = new Date();
    const byM = Object.fromEntries(windows.map((w) => [w.year_month, w]));
    for (let i = 0; i < 7; i++) {
      const ds = toDateStr(addDays(weekStart, i));
      const w = byM[monthKey(ds)];
      if (!isMonthOpen(w, now)) {
        const m = parseInt(monthKey(ds).split("-")[1], 10);
        const openAt = w?.open_at ? new Date(w.open_at) : null;
        return { month: m, openAt };
      }
    }
    return null;
  }, [windows, weekStart]);

  // 患者に見せられるメニュー（公開中）。選択中の院 → カテゴリーで絞り込み。
  const publicServices = useMemo(
    () => services.filter((s) => s.published),
    [services]
  );
  // 院の表示（名称・サブ・ロゴ）を設定で上書き
  const clinicList = useMemo(
    () =>
      CLINICS.map((c) => {
        const o = settings?.clinics?.[c.id];
        return {
          ...c,
          name: o?.name?.trim() || c.name,
          sub: o?.sub?.trim() || c.sub,
          logo_url: o?.logo_url || null,
          logo_scale: o?.logo_scale ?? 1,
          logo_pos_x: o?.logo_pos_x ?? 50,
          logo_pos_y: o?.logo_pos_y ?? 50,
        };
      }),
    [settings]
  );
  // 院で絞る（川西整体院メニューだけ川西、それ以外は茨木本院）
  const clinicServices = useMemo(() => {
    if (!clinic) return [];
    return publicServices.filter((s) =>
      clinic === "kawanishi"
        ? s.category === "川西整体院"
        : s.category !== "川西整体院"
    );
  }, [publicServices, clinic]);
  // 通常メニュー（時間外予約は除外＝最初のメニュー一覧には出さず、🌙時間外フローでのみ選ばせる）
  const mainServices = useMemo(() => clinicServices.filter((s) => !s.after_hours), [clinicServices]);
  const categories = useMemo(() => {
    const set: string[] = [];
    mainServices.forEach((s) => {
      if (!set.includes(s.category)) set.push(s.category);
    });
    return set;
  }, [mainServices]);
  // 川西整体院メニューが開放されている日＝担当（阿部）が川西へ行くため茨木は休診。
  // 茨木側カレンダーの列見出しに「川西院」と出して、休診理由が分かるようにする。
  const kawaServiceIds = useMemo(
    () => services.filter((s) => s.category === "川西整体院").map((s) => s.id),
    [services]
  );
  const kawanishiOpenDates = useMemo(() => {
    const kawaIds = new Set(kawaServiceIds);
    if (kawaIds.size === 0) return [];
    return Array.from(
      new Set(
        openings
          .filter((o) => o.service_id != null && kawaIds.has(o.service_id))
          .map((o) => o.date)
      )
    );
  }, [kawaServiceIds, openings]);
  const shownServices = useMemo(() => {
    const base =
      category === "all"
        ? mainServices
        : mainServices.filter((s) => s.category === category);
    // 管理画面（メニュー・工程設定）で並び替えた順（sort_order）をそのまま表示する。
    return base;
  }, [mainServices, category]);
  // 時間バリエーション：同じ variant_group のメニューを1カードにまとめる。
  // 表示順は最初に出てきた位置。グループ内は所要時間の短い順（20分→40分）。
  type DisplayUnit =
    | { kind: "single"; svc: ServiceWithSteps }
    | { kind: "group"; key: string; svcs: ServiceWithSteps[]; rep: ServiceWithSteps };
  const displayUnits = useMemo<DisplayUnit[]>(() => {
    const out: DisplayUnit[] = [];
    const groups = new Map<string, ServiceWithSteps[]>();
    for (const s of shownServices) {
      const g = (s.variant_group || "").trim();
      if (g) {
        if (!groups.has(g)) {
          groups.set(g, []);
          out.push({ kind: "group", key: g, svcs: [], rep: s });
        }
        groups.get(g)!.push(s);
      } else {
        out.push({ kind: "single", svc: s });
      }
    }
    return out.map((u) => {
      if (u.kind !== "group") return u;
      const svcs = [...(groups.get(u.key) || [])].sort(
        (a, b) => totalDuration(a.steps) - totalDuration(b.steps) || a.sort_order - b.sort_order
      );
      // グループに1件しかなければ通常カード扱い
      if (svcs.length <= 1) return { kind: "single", svc: svcs[0] } as DisplayUnit;
      return { kind: "group", key: u.key, svcs, rep: svcs[0] };
    });
  }, [shownServices]);
  // 時間外予約メニュー（この院で受付中の after_hours サービス。複数可＝患者が選ぶ）
  const afterHoursServices = useMemo(
    () =>
      clinicServices
        .filter((s) => s.after_hours && s.new_booking)
        .sort((a, b) => a.sort_order - b.sort_order),
    [clinicServices]
  );
  const [ahServiceId, setAhServiceId] = useState<string>("");
  const [openGroup, setOpenGroup] = useState<string | null>(null); // 時間バリエーション：展開中グループ
  // 実際に表示・予約に使う時間外サービス（選択中／未選択なら先頭）
  const afterHoursService = useMemo(
    () => afterHoursServices.find((s) => s.id === ahServiceId) || afterHoursServices[0] || null,
    [afterHoursServices, ahServiceId]
  );
  // メニューカードの料金表示（スタッフ差があれば最小額＋「〜」）
  function menuPriceLabel(serviceId: string): string | null {
    const ps = prices.filter((p) => p.service_id === serviceId);
    const sv = services.find((s) => s.id === serviceId);
    const personal = !!sv?.personal;
    const initOnly = /はじめて|初めて|初診専用/.test(`${sv?.name ?? ""}${sv?.patient_name ?? ""}`);
    const fmt = (n: number) => `¥${n.toLocaleString()}`;
    const part = (arr: number[], label: string) => {
      if (!arr.length) return null;
      const mn = Math.min(...arr);
      const mx = Math.max(...arr);
      return `${label} ${fmt(mn)}${mn !== mx ? "〜" : ""}`;
    };
    const inis = ps
      .map((p) => p.initial_price)
      .filter((n): n is number => n != null);
    const reps = ps
      .map((p) => p.repeat_price)
      .filter((n): n is number => n != null);
    const parts = personal
      ? [part(inis, "1回"), part(reps, "10回分")].filter(Boolean)
      : initOnly
        ? [part(inis, "初診")].filter(Boolean)
        : [part(inis, "初診"), part(reps, "再診")].filter(Boolean);
    return parts.length ? parts.join(" ・ ") : null;
  }

  // メニューカード（通常／グループ代表で共用）。
  // override.durationText / priceText で表示を差し替え、caretDown でグループの展開カードにする。
  function renderServiceCard(
    s: ServiceWithSteps,
    onClick: () => void,
    override?: { durationText?: string; priceText?: string | null; caretDown?: boolean; open?: boolean; k?: string }
  ) {
    const stopped = !s.new_booking;
    const label = s.patient_name || s.name;
    const d = s.short_desc || s.description;
    const hero = s.recommended && !stopped;
    const ribbon = !hero && !stopped && !!s.badge;
    const priceLabel = override && "priceText" in override ? override.priceText : (s.price_note?.trim() || menuPriceLabel(s.id));
    const durationText = override?.durationText ?? `所要 約${totalDuration(s.steps)}分${s.capacity > 1 ? `・定員${s.capacity}名` : ""}`;
    return (
      <button
        key={override?.k ?? s.id}
        onClick={onClick}
        className={`relative flex w-full items-stretch text-left transition ${
          hero
            ? "mt-1.5 gap-3.5 rounded-2xl border-2 border-amber-400 bg-gradient-to-b from-amber-50 to-white p-4 pt-6 shadow-md active:bg-amber-100/60"
            : ribbon
            ? "mt-1.5 gap-3 rounded-2xl border border-slate-200 bg-white p-3 pt-5 active:bg-slate-50"
            : "gap-3 rounded-2xl border border-slate-200 bg-white p-3 active:bg-slate-50"
        }`}
      >
        {hero && (
          <span className="absolute -top-3 left-3 z-10 inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-amber-500 to-amber-600 px-3.5 py-1 text-[12.5px] font-black text-white shadow-md ring-2 ring-white">
            ★ 迷ったらコレ！
          </span>
        )}
        {ribbon && (
          <span className="absolute -top-3 left-3 z-10 inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-sky-500 to-blue-600 px-3.5 py-1 text-[12.5px] font-black text-white shadow-md ring-2 ring-white">
            {s.badge}
          </span>
        )}
        <MenuThumb service={s} big={hero} />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`font-bold text-slate-900 ${hero ? "text-[17px] leading-snug" : ""}`}>{label}</span>
            {!hero && !ribbon && <MenuBadge service={s} stopped={stopped} />}
            {hero && stopped && <MenuBadge service={s} stopped={stopped} />}
          </div>
          {d && (
            <p className={`mt-1 leading-relaxed ${hero ? "text-[13px] text-slate-600" : "line-clamp-2 text-xs text-slate-500"}`}>
              {d}
            </p>
          )}
          <div className="mt-auto pt-1.5">
            {priceLabel && (
              <div className={`font-bold ${hero ? "text-[12.5px]" : "text-[11px]"}`} style={{ color: GOLD }}>
                {priceLabel}
              </div>
            )}
            <div className={`text-slate-400 ${hero ? "text-[11.5px]" : "text-[11px]"}`}>{durationText}</div>
          </div>
        </div>
        <span className={`flex shrink-0 items-center ${hero ? "text-xl text-amber-500" : "text-lg text-slate-300"}`}>
          {override?.caretDown ? (override.open ? "⌄" : "›") : "›"}
        </span>
      </button>
    );
  }
  // グループの料金表示（各時間の最小額〜）
  function groupPriceLabel(svcs: ServiceWithSteps[]): string | null {
    const labels = svcs.map((v) => v.price_note?.trim() || menuPriceLabel(v.id)).filter(Boolean) as string[];
    if (!labels.length) return null;
    // 全部同じならその1つ、違えば「20分 …／40分 …」をまとめず代表のみ（詳細は展開で表示）
    return labels[0];
  }

  // 時間外の固定開始時刻（インライン表示用）
  const ahStarts = useMemo(() => {
    if (!afterHoursService?.class_starts) return undefined;
    const arr = afterHoursService.class_starts
      .split(",")
      .map((x) => parseInt(x.trim(), 10))
      .filter((n) => !isNaN(n));
    return arr.length ? arr : undefined;
  }, [afterHoursService]);

  // 選択メニューに対応できるスタッフ（患者表示・受付中・在籍中のみ）
  const capableStaff = useMemo(() => {
    if (!service) return [];
    const ids = new Set(
      links.filter((l) => l.service_id === service.id).map((l) => l.staff_id)
    );
    return allStaff.filter(
      (s) =>
        ids.has(s.id) &&
        s.patient_visible &&
        s.bookable &&
        s.status === "active"
    );
  }, [service, links, allStaff]);

  const selectedStaff = allStaff.find((s) => s.id === staffId) || null;

  // 担当×メニューの自費料金（担当プロフィール下に表示）。料金設定(self_prices)から算出。
  // 時間外割増（設定値。既定：一般2,750／学生550）
  const jikangai = useMemo(() => {
    const opt: SelfOptions = { ...DEFAULT_OPTIONS, ...((settings as unknown as { self_options?: Partial<SelfOptions> })?.self_options || {}) };
    return { ippan: opt.jikangai_ippan, gakusei: opt.jikangai_gakusei };
  }, [settings]);

  const staffMenuPrice = useMemo(() => {
    if (!service || isClass || !selectedStaff) return null;
    const opt: SelfOptions = { ...DEFAULT_OPTIONS, ...((settings as unknown as { self_options?: Partial<SelfOptions> })?.self_options || {}) };
    // 川西整体院は独立料金（30/60・通電・学生の計算はしない）。
    if (service.category === "川西整体院") {
      const ini = selectedPrice?.initial_price ?? 12000;
      const rep = selectedPrice?.repeat_price ?? 10000;
      return { initialIppan: ini, initialGakusei: ini, repeatIppan: rep, repeatGakusei: rep, studentDiffers: false };
    }
    // メニュー料金(service_prices)がスタッフ別に設定されていればそれを優先（＝一般料金）。
    // ただし通電メニューは、設定額(一般)から通電の学生割引分を引いて学生料金を算出する。
    if (selectedPrice && (selectedPrice.initial_price != null || selectedPrice.repeat_price != null)) {
      const ini = selectedPrice.initial_price ?? selectedPrice.repeat_price ?? 0;
      const rep = selectedPrice.repeat_price ?? selectedPrice.initial_price ?? 0;
      const tsudenDiff = menuHasTsuden(service.name) ? Math.max(0, opt.tsuden_ippan - opt.tsuden_gakusei) : 0;
      return {
        initialIppan: ini,
        initialGakusei: ini - tsudenDiff,
        repeatIppan: rep,
        repeatGakusei: rep - tsudenDiff,
        studentDiffers: tsudenDiff > 0,
      };
    }
    const sp = (selectedStaff as unknown as { self_prices?: Partial<SelfPrices> }).self_prices;
    const p: SelfPrices = { ...defaultPrices(selectedStaff.name), ...(sp || {}) };
    return menuPrices(service.name, p, opt);
  }, [service, isClass, selectedStaff, settings, selectedPrice]);

  // ---- ローディングロゴの最低表示時間（1.8秒） ----
  useEffect(() => {
    const t = setTimeout(() => setMinSpin(false), 1800);
    return () => clearTimeout(t);
  }, []);

  // ---- マスタ読み込み ----
  useEffect(() => {
    (async () => {
      try {
        const [sv, st, ls, pr, se, bw, eq, allsc, bh] = await Promise.all([
          loadServices(supabase),
          loadAllStaff(supabase),
          loadStaffServices(supabase),
          loadServicePrices(supabase),
          loadSettings(supabase),
          loadBookingWindows(supabase),
          loadEquipment(supabase),
          loadSchedules(supabase), // 全担当者の勤務時間（＝営業時間。体幹教室の開催枠判定に使う）
          loadBusinessHours(supabase), // 医院の営業時間（パーソナルの時間外締めに使う）
        ]);
        setServices(sv);
        setAllStaff(st);
        setLinks(ls);
        setPrices(pr);
        setSettings(se);
        setWindows(bw);
        setEquipment(eq);
        setAllSchedules(allsc);
        setBusinessHours(bh);
      } catch (e) {
        setMasterError(e instanceof Error ? e.message : "読み込みに失敗しました");
      } finally {
        setLoadingMaster(false);
      }
    })();
  }, [supabase]);

  // ---- 端末保存された患者情報を復元（2回目以降の自動入力）----
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw) as SavedPatient;
        setName(p.name || "");
        setKana(p.name_kana || "");
        setBirth(p.birth_date || "");
        setPhone(p.phone || "");
        setIsReturning(Boolean(p.name));
      }
      // 家族分の一覧（無ければ単体保存から作る）
      const rawList = localStorage.getItem(STORAGE_KEY_LIST);
      if (rawList) {
        const list = JSON.parse(rawList) as SavedPatient[];
        if (Array.isArray(list)) setSavedList(list.filter((p) => p && p.name));
      } else if (raw) {
        const p = JSON.parse(raw) as SavedPatient;
        if (p.name) setSavedList([p]);
      }
    } catch {
      /* noop */
    }
  }, []);

  // ---- LINE連携が使えるか確認（設定済みならボタンを表示）----
  useEffect(() => {
    let alive = true;
    fetch("/api/line/status")
      .then((r) => r.json())
      .then((d) => {
        if (alive) setLineEnabled(Boolean(d?.enabled));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // ---- LIFF初期化（リッチメニュー経由＝LINE内で開いた場合、本人を自動判別）----
  useEffect(() => {
    const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
    if (!liffId) return;
    let cancelled = false;
    (async () => {
      // LIFF SDK を CDN から読み込み
      const w = window as unknown as { liff?: LiffApi };
      if (!w.liff) {
        await new Promise<void>((resolve, reject) => {
          const s = document.createElement("script");
          s.src = "https://static.line-scdn.net/liff/edge/2/sdk.js";
          s.onload = () => resolve();
          s.onerror = () => reject(new Error("liff sdk load failed"));
          document.head.appendChild(s);
        });
      }
      const liff = (window as unknown as { liff?: LiffApi }).liff;
      if (!liff) return;
      await liff.init({ liffId });
      if (cancelled) return;
      if (liff.isLoggedIn()) {
        // ログイン済み → 本人トークンを取得（サイレント連携）
        const token = liff.getIDToken();
        if (token) setLiffIdToken(token);
      }
      // 未ログイン時に liff.login() を呼ぶと access.line.me で
      // 「Invalid redirect custom scheme」400 になり予約が止まるため呼ばない。
      // 連携は完了画面のOAuth（https コールバック）にフォールバックする。
    })().catch(() => {
      /* LINE外ブラウザ等では無視（OAuthボタンにフォールバック）*/
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // ---- 週データ読み込み（担当者・週が変わるたび）----
  const weekDates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => toDateStr(addDays(weekStart, i))),
    [weekStart]
  );

  const reloadWeek = useCallback(async () => {
    setLoadingWeek(true);
    try {
      const [sc, cl, ap, op] = await Promise.all([
        // クラス・担当不要メニューは担当者に紐づかないため全担当者の勤務時間（＝営業時間）を使う
        loadSchedules(supabase, (isClass || noStaff) ? undefined : staffId),
        loadClosures(supabase, weekDates),
        loadAppointmentSteps(supabase, weekDates),
        loadOpenings(supabase, weekDates),
      ]);
      setSchedules(sc);
      setClosures(cl);
      setApptSteps(ap);
      setOpenings(op);
    } finally {
      setLoadingWeek(false);
    }
  }, [supabase, staffId, weekDates, isClass, noStaff]);

  // 部屋（トレーニングルーム）排他：現在のメニューがパーソナル/体幹なら、日付ごとに使用中区間を作る
  const roomBusyByDate = useMemo(() => {
    const personalIds = new Set(services.filter((s) => s.personal).map((s) => s.id));
    const classIds = new Set(services.filter((s) => s.capacity > 1).map((s) => s.id));
    const curPersonal = personalIds.has(serviceId);
    const curClass = classIds.has(serviceId);
    const out: Record<string, { s: number; e: number }[]> = {};
    if (!curPersonal && !curClass) return out; // 部屋を使わないメニュー
    // ① 既存予約（パーソナル／体幹）で部屋がふさがる区間
    //    ※患者(anon)は appointments を読めないため、匿名でも読める appointment_steps から作る
    for (const st of apptSteps) {
      if (rescheduleId && st.appointment_id === rescheduleId) continue; // 変更中の自分は除外
      const isP = !!st.service_id && personalIds.has(st.service_id);
      const isC = !!st.service_id && classIds.has(st.service_id);
      const block = curPersonal ? (isP || isC) : isP; // パーソナル→両方 / 体幹→パーソナルのみ
      if (block) (out[st.date] ??= []).push({ s: st.start_min, e: st.end_min });
    }
    // ② パーソナル予約時は、体幹教室が「開催枠（解放）」の時間も部屋がふさがる＝全て×
    if (curPersonal) {
      const classSv = services.find((s) => s.capacity > 1);
      const starts = (classSv?.class_starts ?? "").split(",").map((x) => parseInt(x.trim(), 10)).filter((n) => !isNaN(n));
      if (classSv && starts.length) {
        const dur = totalDuration(classSv.steps);
        const byM = Object.fromEntries(windows.map((w) => [w.year_month, w]));
        const now = new Date();
        for (const ds of weekDates) {
          if (!isMonthOpen(byM[monthKey(ds)], now)) continue;
          const dow = new Date(ds + "T00:00:00").getDay();
          for (const cs of starts) {
            const ce = cs + dur;
            const open = allSchedules.some((sc) => sc.weekday === dow && sc.start_min <= cs && sc.end_min >= ce);
            if (!open) continue;
            const closed = closures.some((c) => c.date === ds && ((c.staff_id == null && c.service_id == null) || c.service_id === classSv.id) && (c.start_min == null || (c.start_min < ce && (c.end_min ?? 1440) > cs)));
            if (closed) continue;
            (out[ds] ??= []).push({ s: cs, e: ce });
          }
        }
      }
    }
    return out;
  }, [services, serviceId, apptSteps, rescheduleId, weekDates, windows, closures, allSchedules]);

  useEffect(() => {
    if (step === 2) reloadWeek();
  }, [step, reloadWeek]);

  // 担当者を切り替えても画面遷移しない（週データだけ差し替え）
  function pickStaff(id: string) {
    setStaffId(id);
    setSelected(null);
  }

  // 変更（リスケ）導線：/?svc=&stf=&resched= で来たらメニュー・担当を引き継いで日時選択へ
  useEffect(() => {
    if (preApplied) return;
    if (!services.length || !allStaff.length) return; // マスタ読み込み待ち
    const sp = new URLSearchParams(window.location.search);
    const svc = sp.get("svc");
    const stf = sp.get("stf");
    const resched = sp.get("resched");
    if (svc && services.find((s) => s.id === svc)) {
      const cat = services.find((s) => s.id === svc)?.category;
      setClinic(cat === "川西整体院" ? "kawanishi" : "ibaraki");
      pickService(svc);
      if (stf) setStaffId(stf);
      if (resched) setRescheduleId(resched);
    }
    setPreApplied(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services, allStaff, links, preApplied]);

  function pickService(id: string, from: string | null = null) {
    // 新規受付停止メニュー（体幹教室など）も、既存会員の予約用にタップ可。
    // 「新規停止」は表示で案内する。
    // from: 時間外導線など「元のメニュー」を記録し、戻るで戻れるようにする。
    setFromServiceId(from);
    setServiceId(id);
    setSelected(null);
    setParentTsuden(false); // メニューを変えたらオプションは外す
    // 初期選択：前回担当した人が対応可能ならその人、いなければ対応できる先頭（クラスは担当者不使用）
    const ids = new Set(links.filter((l) => l.service_id === id).map((l) => l.staff_id));
    const capable = allStaff.filter(
      (s) => ids.has(s.id) && s.patient_visible && s.bookable && s.status === "active"
    );
    let last: string | null = null;
    try { last = localStorage.getItem(STORAGE_KEY_LAST_STAFF); } catch { /* noop */ }
    const chosen = (last && capable.some((s) => s.id === last) ? last : capable[0]?.id) || "";
    setStaffId(chosen);
    setShowAfterHours(false);
    setStep(2);
  }

  function onSelectSlot(date: string, startMin: number) {
    setAhBooking(false);
    setSelected({ date, startMin });
  }

  // 確認モーダルを閉じる
  function closeConfirm() {
    setSelected(null);
    setAhBooking(false);
  }

  // 時間外枠を選択：メニューは切り替えず、最初に選んだ通常メニューのまま20:30以降で予約する。
  function selectAfterHours(date: string, startMin: number) {
    setAhBooking(true);
    setSelected({ date, startMin });
  }

  async function submit() {
    if (!service || !selected) return;
    if (!isClass && !noStaff && !selectedStaff) return;
    // 二重送信ガード：連打・Enter連打でも1回しか実行しない（stateより先に同期で弾く）
    if (submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      // 通常予約は p_after_hours を送らない（旧DB関数とも互換）。時間外枠のときだけ付与。
      const params: Record<string, unknown> = {
        p_service_id: service.id,
        // クラス・担当不要メニューは担当者に紐づかない
        p_staff_id: (isClass || noStaff) ? null : selectedStaff!.id,
        p_date: selected.date,
        p_start_min: selected.startMin,
        p_name: name.trim(),
        p_name_kana: kana.trim() || null,
        p_birth_date: birth || null,
        p_phone: phone.trim() || null,
        // 親御さん全身通電オプションは予約メモに記録（スタッフが売上で+1,500円を計上）
        p_note: parentAddOn > 0 ? `全身通電20分（保護者）+¥${PARENT_TSUDEN_PRICE.toLocaleString()}` : null,
        p_source: "patient",
        // 冪等キー（同じキーの再送信は既存予約を返す＝重複しない）
        p_idempotency_key: idemKey,
      };
      // 時間外枠（20:30以降）＝勤務時間チェックのみ免除（休診・重複は従来どおり）
      if (ahBooking) params.p_after_hours = true;
      // 保護者・全身通電オプション選択時のみ送る（未適用環境でも通常予約は従来の関数で動く）
      if (parentAddOn > 0) params.p_parent_tsuden = true;
      const { data, error } = await supabase.rpc("book_appointment", params);
      if (error) throw new Error(error.message);
      const res = data as { ok: boolean; reason?: string; appointment_id?: string; duplicate?: boolean };
      if (!res.ok) {
        // 枠が埋まった（同時に他の人が取った）／全身通電が満員／その他の予約不可
        setSubmitError(
          res.reason === "slot_taken"
            ? "申し訳ありません、その枠は先ほど埋まりました。別のお時間をお選びください。"
            : res.reason === "denden_full"
              ? "申し訳ありません、その時間は全身通電（保護者オプション）の枠が満員です。オプションを外すか、別のお時間をお選びください。"
              : res.reason || "予約できませんでした。別の時間をお選びください。"
        );
        await reloadWeek();
        setStep(2);
        setSelected(null);
        return;
      }
      // 端末に保存（次回自動入力＋家族分の一覧）
      const saved: SavedPatient = {
        name: name.trim(),
        name_kana: kana.trim(),
        birth_date: birth,
        phone: phone.trim(),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      // 同一人物（名前＋電話が一致）は上書き、それ以外は追加。最大8件・新しい順。
      const merged = [
        saved,
        ...savedList.filter(
          (p) => !(p.name === saved.name && p.phone === saved.phone)
        ),
      ].slice(0, 8);
      setSavedList(merged);
      localStorage.setItem(STORAGE_KEY_LIST, JSON.stringify(merged));
      // 前回担当した人を記憶（次回の初期選択に）。体幹教室など担当者なしは保存しない。
      if (!isClass && staffId) { try { localStorage.setItem(STORAGE_KEY_LAST_STAFF, staffId); } catch { /* noop */ } }
      setLastAppointmentId(res.appointment_id ?? null);
      // 変更（リスケ）で来た場合：新しい予約が取れたので、元の予約をキャンセル。
      // LIFF内なら idToken、/my からのCookieログインなら line_uid Cookie で本人確認される
      // （/api/my/cancel は Cookie を優先して読むので idToken 空でも可）。
      if (rescheduleId && res.appointment_id) {
        try {
          await fetch("/api/my/cancel", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ idToken: liffIdToken || "", appointmentId: rescheduleId, silent: true }),
          });
        } catch {
          /* 元予約の取消に失敗しても新規予約は成立している */
        }
        setRescheduleId(null);
        // 変更後の新しい予約について、本人へ確認メッセージを送信（Cookie/idTokenで本人確認）。
        // ここで完結させ、OAuth再ログインへは飛ばさない。
        try {
          await fetch("/api/my/confirm", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ idToken: liffIdToken || "", appointmentId: res.appointment_id, reschedule: true }),
          });
        } catch {
          /* 確認送信に失敗しても予約自体は成立している */
        }
        setStep(5);
        return;
      }
      // ① LINE内（リッチメニュー経由）なら、タップ0回で自動連携＋確認送信
      if (liffIdToken && res.appointment_id) {
        setLinkedViaLiff(true);
        setLineSent(null);
        setLineErr(null);
        setStep(5);
        try {
          const resp = await fetch("/api/line/link", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              appointmentId: res.appointment_id,
              idToken: liffIdToken,
            }),
          }).then((r) => r.json());
          setLineSent(Boolean(resp?.sent));
          if (!resp?.sent) setLineErr(resp?.error || resp?.stage || "unknown");
        } catch (e) {
          setLineSent(false);
          setLineErr(e instanceof Error ? e.message : "network");
        }
        return;
      }
      // ② LINE外ブラウザだがOAuth設定済みなら、完了と同時にLINEログインへ誘導
      if (lineEnabled && res.appointment_id) {
        window.location.assign(`/api/line/login?a=${res.appointment_id}`);
        return;
      }
      setStep(5);
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : "エラーが発生しました");
    } finally {
      setSubmitting(false);
      // 同期ロックは解除。以降の再送信は冪等キーで重複が防がれる
      // （同じキー＝既存予約を返すだけ。新規は作られない）。
      submitLock.current = false;
    }
  }

  // 完了画面から最初へ戻す
  function resetWizard() {
    setStep(1);
    setServiceId("");
    setSelected(null);
    setSubmitError(null);
    setLastAppointmentId(null);
    setLinkedViaLiff(false);
    setLineSent(null);
    setLineErr(null);
    // 新しい予約を始めるので冪等キーを振り直す（別予約として登録できるように）
    setIdemKey(newIdemKey());
  }

  // 保存済みの家族情報をフォームへ反映
  function applySavedPatient(p: SavedPatient) {
    setName(p.name || "");
    setKana(p.name_kana || "");
    setBirth(p.birth_date || "");
    setPhone(p.phone || "");
    setIsReturning(false);
  }
  // フォームを空にして新規入力
  function clearPatientForm() {
    setName("");
    setKana("");
    setBirth("");
    setPhone("");
    setIsReturning(false);
  }
  // 家族一覧から1件削除
  function removeSavedPatient(idx: number) {
    const next = savedList.filter((_, i) => i !== idx);
    setSavedList(next);
    try {
      localStorage.setItem(STORAGE_KEY_LIST, JSON.stringify(next));
    } catch {
      /* noop */
    }
  }

  // ---- 画面 ----
  if (masterError) {
    return (
      <Centered>
        <p className="text-red-600">読み込みエラー</p>
        <p className="mt-1 text-xs text-slate-500">{masterError}</p>
      </Centered>
    );
  }
  if (loadingMaster || minSpin) {
    return <TraLoading logoUrl={settings?.logo_url} />;
  }

  // ===== 院選択トップ（ブランド） =====
  if (!clinic) {
    return (
      <div className="mx-auto min-h-screen max-w-md bg-slate-50 pb-16 shadow-sm">
        <div
          className="px-6 pb-4 pt-5 text-center"
          style={{ background: `linear-gradient(180deg, ${NAVY} 0%, #172c56 100%)` }}
        >
          <div className="flex justify-center">
            {settings?.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={settings.logo_url}
                alt="Total Recoverytation Abe"
                className="h-20 w-20 rounded-full object-cover"
              />
            ) : (
              <TraBadge size={80} />
            )}
          </div>
          <p className="mt-1.5 text-xs font-medium tracking-widest text-white/70">WEB予約</p>
        </div>
        <div className="px-5 pb-6 pt-4">
          {(settings?.notice_ibaraki?.trim() || settings?.notice_kawanishi?.trim()) && (
            <div className="mb-3 overflow-hidden rounded-2xl border border-amber-200 bg-amber-50">
              <div className="flex items-center gap-1.5 border-b border-amber-200 bg-amber-100/70 px-3 py-1.5 text-[12px] font-bold text-amber-800">
                <span>📢</span>お知らせ
              </div>
              <div className="divide-y divide-amber-100">
                {settings?.notice_ibaraki?.trim() && (
                  <div className="px-3 py-2">
                    <span className="mb-0.5 inline-block rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">茨木本院</span>
                    <p className="whitespace-pre-wrap text-[13px] leading-snug text-slate-700">{settings.notice_ibaraki}</p>
                  </div>
                )}
                {settings?.notice_kawanishi?.trim() && (
                  <div className="px-3 py-2">
                    <span className="mb-0.5 inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">川西整体院</span>
                    <p className="whitespace-pre-wrap text-[13px] leading-snug text-slate-700">{settings.notice_kawanishi}</p>
                  </div>
                )}
              </div>
            </div>
          )}
          <MyStatusBanner />
          <h2 className="mb-3 text-center text-sm font-bold text-slate-700">
            ご予約の院をお選びください
          </h2>
          <div className="grid grid-cols-2 gap-3">
            {clinicList.map((c) => (
              <button
                key={c.id}
                onClick={() => {
                  setClinic(c.id);
                  setCategory("all");
                }}
                className="flex flex-col items-center gap-2.5 rounded-2xl border border-slate-200 bg-white px-3 py-5 text-center shadow-sm transition active:scale-[.98] active:bg-slate-50"
              >
                {c.logo_url ? (
                  <span
                    className="block h-16 w-16 shrink-0 overflow-hidden rounded-full"
                    style={{ border: `1.5px solid ${GOLD}` }}
                  >
                    <img
                      src={c.logo_url}
                      alt={c.name}
                      className="h-full w-full object-cover"
                      style={{
                        transform: `translate(${c.logo_pos_x - 50}%, ${c.logo_pos_y - 50}%) scale(${c.logo_scale})`,
                      }}
                    />
                  </span>
                ) : (
                  <span
                    className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full text-3xl"
                    style={{ backgroundColor: "#f4edda", border: `1.5px solid ${GOLD}` }}
                  >
                    {c.icon}
                  </span>
                )}
                <span className="block">
                  <span className="block font-bold text-slate-800">{c.name}</span>
                  <span className="mt-1 block text-[11px] leading-snug text-slate-500">{c.sub}</span>
                </span>
              </button>
            ))}
          </div>
          <p className="mt-4 text-center text-[11px] text-slate-400">
            Total Recoverytation Abe ／ 阿部接骨院
          </p>
        </div>
      </div>
    );
  }

  const clinicName = clinicList.find((c) => c.id === clinic)?.name ?? "";

  return (
    <div className="mx-auto min-h-screen max-w-md bg-white pb-24 shadow-sm">
      {/* ヘッダ */}
      <header ref={headerRef} className="sticky top-0 z-20 bg-white/95 backdrop-blur">
        <div
          className="flex items-center justify-center gap-2 px-4 py-2"
          style={{ background: NAVY }}
        >
          <span
            className="rounded-md px-1.5 py-0.5 text-[11px] font-black tracking-wider"
            style={{ background: GOLD, color: NAVY }}
          >
            TRA
          </span>
          <h1 className="text-sm font-bold text-white">Total Recoverytation Abe</h1>
        </div>
        <div className="border-b px-4 pb-1 pt-1.5">
          <p className="text-center text-[11px]" style={{ color: GOLD }}>
            {clinicName} ／ WEB予約
          </p>
          <StepBar step={step} />
        </div>
      </header>

      {/* ① メニュー選択 */}
      {step === 1 && (
        <Section
          title="メニューを選ぶ"
          onBack={() => {
            setClinic("");
            setCategory("all");
          }}
        >
          {/* 時間外予約の案内 */}
          {afterHoursService && (
            <div className="mb-4 rounded-xl border px-3 py-2 text-[11px] font-bold leading-relaxed" style={{ borderColor: GOLD, background: "#fffdf5", color: GOLD }}>
              🌙 20:30以降は時間外予約も可能です（時間外料金：通常料金＋一般¥{jikangai.ippan.toLocaleString()}・学生¥{jikangai.gakusei.toLocaleString()}）。<br />
              メニューを選び、日時選択のカレンダー下にある「時間外予約」からお進みください。
            </div>
          )}
          {/* カテゴリー絞り込み */}
          {categories.length > 1 && (
            <div className="scroll-x mb-4 flex gap-1.5 overflow-x-auto pb-1">
              <CatBtn on={category === "all"} onClick={() => setCategory("all")}>
                すべて
              </CatBtn>
              {categories.map((c) => (
                <CatBtn key={c} on={category === c} onClick={() => setCategory(c)}>
                  {c}
                </CatBtn>
              ))}
            </div>
          )}
          <div className="space-y-3">
            {displayUnits.map((u) => {
              if (u.kind === "single") {
                return renderServiceCard(u.svc, () => pickService(u.svc.id));
              }
              // 時間バリエーション：1カードにまとめ、タップで時間を選ばせる
              const open = openGroup === u.key;
              return (
                <div key={`grp-${u.key}`}>
                  {renderServiceCard(
                    u.rep,
                    () => setOpenGroup(open ? null : u.key),
                    {
                      k: `grp-card-${u.key}`,
                      durationText: `時間を選べます（${u.svcs.map((v) => v.variant_label || `${totalDuration(v.steps)}分`).join("・")}）`,
                      priceText: groupPriceLabel(u.svcs),
                      caretDown: true,
                      open,
                    }
                  )}
                  {open && (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {u.svcs.map((v) => {
                        const vLabel = v.variant_label || `${totalDuration(v.steps)}分`;
                        const vPrice = v.price_note?.trim() || menuPriceLabel(v.id);
                        const vStopped = !v.new_booking;
                        return (
                          <button
                            key={v.id}
                            onClick={() => pickService(v.id)}
                            disabled={vStopped}
                            className="flex flex-col items-center rounded-xl border-2 border-amber-300 bg-amber-50 px-3 py-3 text-center active:bg-amber-100 disabled:opacity-50"
                          >
                            <span className="text-base font-black text-slate-900">{vLabel}</span>
                            <span className="mt-0.5 text-[11px] text-slate-500">所要 約{totalDuration(v.steps)}分</span>
                            {vPrice && (
                              <span className="mt-1 text-[11px] font-bold" style={{ color: GOLD }}>{vPrice}</span>
                            )}
                            {vStopped && <span className="mt-1 text-[10px] font-bold text-slate-400">新規受付停止中</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {/* ② 担当者・日時選択 */}
      {step === 2 && service && (
        <Section
          title="担当者・日時を選ぶ"
          onBack={() => {
            // 時間外導線から来た場合は、元のメニューの日時選択に戻す
            if (fromServiceId) {
              const back = fromServiceId;
              pickService(back);
            } else {
              setStep(1);
            }
          }}
        >
          {/* メニュー名＋担当チップは、スクロールしても見えるようヘッダー直下に固定 */}
          <div className="sticky z-10 -mx-4 border-b border-slate-100 bg-white px-4 pb-1.5 pt-1 shadow-sm" style={{ top: headerH }}>
            {/* メニュー名：タップでその場にメニュー一覧を表示→選ぶと切替（戻る不要） */}
            <div className="relative mb-1.5">
              <button
                type="button"
                onClick={() => setMenuPickerOpen((o) => !o)}
                className="flex w-full items-center justify-between gap-2 rounded-xl border-2 px-3 py-1.5 text-left active:opacity-90"
                style={{ borderColor: NAVY, background: "#eef2ff" }}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-bold text-slate-900">{service.patient_name || service.name}</span>
                  <span className="text-[11px] text-slate-500">所要 約{totalDuration(service.steps)}分{isClass ? `・定員${service.capacity}名` : ""}</span>
                </span>
                <span className="shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-white" style={{ background: NAVY }}>メニュー変更 {menuPickerOpen ? "▲" : "▼"}</span>
              </button>
              {menuPickerOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setMenuPickerOpen(false)} />
                  <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-[55vh] overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
                    {shownServices.map((s) => {
                      const on = s.id === service.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => { pickService(s.id); setMenuPickerOpen(false); }}
                          className={`flex w-full items-center justify-between gap-2 border-b px-3 py-2.5 text-left ${on ? "bg-blue-50" : "active:bg-slate-50"}`}
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-bold text-slate-800">{s.patient_name || s.name}</span>
                            <span className="text-[11px] text-slate-500">所要 約{totalDuration(s.steps)}分</span>
                          </span>
                          {on && <span className="shrink-0 text-[11px] font-bold text-blue-600">選択中</span>}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            {/* 担当者ボタン：押しても画面遷移せずカレンダーだけ切替。
                このメニューに対応できるスタッフのみ表示。
                定員制クラス（体幹教室）は担当者を選ばない。 */}
            {noStaff ? (
              <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
                担当者の指名はありません。空いているお時間をお選びください。
              </div>
            ) : isClass ? (
              <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
                定員{service.capacity}名のグループレッスンです。空いている時間を選んでください（残り人数を表示）。
              </div>
            ) : capableStaff.length === 0 ? (
              <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
                このメニューに対応できる担当者が現在いません。お手数ですがお電話ください。
              </div>
            ) : (
              <div className="grid grid-cols-4 gap-2">
                {capableStaff.map((s) => {
                  const active = s.id === staffId;
                  const col = s.color || "#334155";
                  return (
                    <button
                      key={s.id}
                      onClick={() => pickStaff(s.id)}
                      className="rounded-lg py-1.5 text-sm font-bold transition"
                      style={
                        active
                          ? { backgroundColor: col, color: "#fff", border: `1.5px solid ${col}` }
                          : { backgroundColor: hexToRgba(col, 0.14), color: col, border: `1.5px solid ${hexToRgba(col, 0.45)}` }
                      }
                    >
                      {s.display_name || s.name}
                    </button>
                  );
                })}
              </div>
            )}

            {/* スタッフ紹介も固定領域に含める（既定は閉じる。「詳細」で紹介文を開く） */}
            {!isClass && selectedStaff && (
            <div
              onClick={() => { if (selectedStaff.bio) setProfileOpen((o) => !o); }}
              className={`mt-1.5 rounded-xl border-2 p-2 ${selectedStaff.bio ? "cursor-pointer select-none" : ""}`}
              style={{ borderColor: selectedStaff.color || "#334155", background: hexToRgba(selectedStaff.color || "#334155", 0.07) }}
            >
              <div className="flex items-center gap-2.5">
                <StaffAvatar staff={selectedStaff} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="leading-snug text-slate-800">
                    <span className="font-bold">
                      {selectedStaff.display_name || selectedStaff.name}
                    </span>
                    {selectedStaff.role && (
                      <span className="ml-1.5 text-[11px]" style={{ color: GOLD }}>
                        {selectedStaff.role}
                      </span>
                    )}
                  </div>
                  {selectedStaff.bio && !profileOpen && (
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-500">
                      {selectedStaff.bio}
                    </p>
                  )}
                </div>
                {selectedStaff.bio && (
                  <span className="shrink-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-600">
                    {profileOpen ? "閉じる ▲" : "詳細 ▼"}
                  </span>
                )}
              </div>
              {profileOpen && selectedStaff.bio && (
                <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-600">
                  {selectedStaff.bio}
                </p>
              )}
            </div>
            )}
          </div>

          {/* 新規受付停止メニュー（体幹教室など）：既存の方のみ案内 */}
          {!service.new_booking && (
            <div className="mb-3 mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              こちらは<b>新規受付を停止中</b>のメニューです。<b>すでに通われている方のみ</b>ご予約いただけます。はじめての方は受付できませんのでご了承ください。
            </div>
          )}

          {/* パーソナル：1回／10回分の料金 */}
          {!isClass && isPersonal && selectedStaff && (
            <div className="mb-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
              <div className="mb-2 text-xs font-bold text-slate-700">
                料金 <span className="font-normal text-slate-400">（{service?.patient_name || service?.name}）</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-slate-100 bg-white p-2 text-center">
                  <div className="text-[10px] text-slate-400">1回</div>
                  <div className="text-base font-bold text-slate-800">¥{(selectedPrice?.initial_price ?? 0).toLocaleString()}</div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-white p-2 text-center">
                  <div className="text-[10px] text-slate-400">10回分（回数券）</div>
                  <div className="text-base font-bold text-slate-800">¥{(selectedPrice?.repeat_price ?? 0).toLocaleString()}</div>
                </div>
              </div>
              <p className="mt-1.5 text-[10px] leading-snug text-slate-400">
                10回分の回数券もご用意しています（60分は2回分の消費）。有効期限は{service?.personal_valid_months ?? 5}ヶ月。
              </p>
            </div>
          )}
          {/* 担当×メニューの料金表 */}
          {!isClass && !isPersonal && selectedStaff && staffMenuPrice && (
            <div className="mb-3 rounded-xl border border-slate-200 bg-white p-3">
              <div className="mb-2 text-xs font-bold text-slate-700">
                料金 <span className="font-normal text-slate-400">（{service?.patient_name || service?.name}）</span>
              </div>
              <div className={`grid gap-2 ${initialOnly ? "grid-cols-1" : "grid-cols-2"}`}>
                {(initialOnly
                  ? ([["初診", staffMenuPrice.initialIppan, staffMenuPrice.initialGakusei]] as const)
                  : ([["初診", staffMenuPrice.initialIppan, staffMenuPrice.initialGakusei], ["再診", staffMenuPrice.repeatIppan, staffMenuPrice.repeatGakusei]] as const)
                ).map(([label, ippan, gakusei]) => (
                  <div key={label} className="rounded-lg border border-slate-100 bg-slate-50 p-2 text-center">
                    <div className="text-[10px] text-slate-400">{label}</div>
                    <div className="text-base font-bold text-slate-800">¥{(ippan + parentAddOn).toLocaleString()}</div>
                    {staffMenuPrice.studentDiffers && (
                      <div className="text-[10px] text-slate-500">学生 ¥{(gakusei + parentAddOn).toLocaleString()}</div>
                    )}
                  </div>
                ))}
              </div>
              <p className="mt-1.5 text-[10px] leading-snug text-slate-400">
                {!initialOnly && "2ヶ月以内（例：最終8/9→10月末日）は再診料金です。"}
                {service?.category !== "川西整体院" && "怪我の内容により健康保険適用の場合は窓口負担が多少軽減されます。"}
              </p>
            </div>
          )}


          {/* 週切替（今週より前へは戻れない） */}
          <div className="mb-2 flex items-center justify-between gap-2">
            <button
              onClick={() => setWeekStart(addDays(weekStart, -7))}
              disabled={toDateStr(weekStart) <= toDateStr(startOfWeek(new Date()))}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 shadow-sm active:bg-slate-100 disabled:opacity-30"
            >
              ‹ 前の週
            </button>
            <span className="text-sm font-bold text-slate-800">
              {weekStart.getMonth() + 1}/{weekStart.getDate()} の週
            </span>
            <button
              onClick={() => setWeekStart(addDays(weekStart, 7))}
              disabled={!canNext}
              title={!canNext ? "翌月以降はまだ予約を受け付けていません" : undefined}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 shadow-sm active:bg-slate-100 disabled:opacity-30"
            >
              次の週 ›
            </button>
          </div>

          {publishNotice && (
            <div className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {publishNotice.openAt
                ? `${publishNotice.month}月分の予約は ${publishNotice.openAt.getMonth() + 1}月${publishNotice.openAt.getDate()}日 ${String(
                    publishNotice.openAt.getHours()
                  ).padStart(2, "0")}:${String(publishNotice.openAt.getMinutes()).padStart(2, "0")} から受付開始予定です。`
                : `${publishNotice.month}月分は現在受付停止中です。`}
            </div>
          )}
          {loadingWeek ? (
            <p className="py-8 text-center text-sm text-slate-500">読み込み中…</p>
          ) : (
            <WeekCalendar
              serviceId={service.id}
              serviceSteps={service.steps}
              capacity={service.capacity}
              classStarts={classStarts}
              afterHours={afterHours}
              afterHoursStarts={afterHours ? classStarts : undefined}
              staffId={noStaff ? "" : staffId}
              weekStart={weekStart}
              schedules={schedules}
              openings={openings}
              closures={closures}
              apptSteps={apptSteps}
              equipment={equipment}
              slotUnit={settings?.slot_unit ?? 30}
              sameDayOk={settings?.same_day_ok ?? true}
              lastAcceptMin={settings?.last_accept_min ?? null}
              ahLastEndMin={settings?.ah_last_end_min ?? null}
              windows={windows}
              maxMonth={lastReleasedMonth}
              roomBusyByDate={roomBusyByDate}
              businessHours={businessHours}
              restrictToBusinessHours={isPersonal}
              openingOnly={service.category === "川西整体院"}
              openingServiceIds={kawaServiceIds}
              kawanishiDates={service.category === "川西整体院" ? undefined : kawanishiOpenDates}
              selected={selected}
              onSelect={onSelectSlot}
              accentColor={!isClass ? selectedStaff?.color : null}
              excludeApptId={rescheduleId}
            />
          )}

          <p className="mt-2 text-center text-[11px] text-slate-400">
            {isClass
              ? "残○＝空き人数 満＝定員 ×＝休診 ·＝受付時間外"
              : "○＝予約可 ×＝空きなし ·＝受付時間外"}
          </p>

          {/* 時間外への導線（時間外メニュー・体幹教室・パーソナルでは出さない）。その場で下に展開。 */}
          {!afterHours && !isClass && !isPersonal && afterHoursService && (
            <div className="mt-3">
              <button
                onClick={() => setShowAfterHours((v) => !v)}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-slate-50 py-3 text-sm font-bold text-slate-700 active:bg-slate-100"
              >
                🌙 20:30以降の「時間外予約」はこちら
                <span style={{ color: GOLD }}>{showAfterHours ? "▲" : "▼"}</span>
              </button>
              {showAfterHours && (
                <div className="mt-3 rounded-xl border border-slate-200 p-2">
                  <div className="mb-1 px-1 text-xs font-bold text-slate-600">
                    時間外予約（20:30以降）
                  </div>
                  <div className="mb-2 px-1 text-[11px] text-slate-500">
                    「{service.patient_name || service.name}」を20:30以降の枠で予約できます。
                  </div>
                  {/* 時間外料金の案内 */}
                  <div className="mb-2 rounded-lg border px-2.5 py-2 text-[12px] font-bold leading-relaxed" style={{ borderColor: GOLD, background: "#fffdf5", color: GOLD }}>
                    🌙 20:30以降は「時間外料金」になります。<br />
                    通常料金に ＋一般 ¥{jikangai.ippan.toLocaleString()}／学生 ¥{jikangai.gakusei.toLocaleString()} が加算されます。
                  </div>
                  {/* メニューは切り替えず、最初に選んだ通常メニューのまま時間外の枠を表示・予約する */}
                  <WeekCalendar
                    serviceId={service.id}
                    serviceSteps={service.steps}
                    capacity={service.capacity}
                    classStarts={ahStarts}
                    afterHours={true}
                    afterHoursStarts={ahStarts}
                    staffId={staffId}
                    weekStart={weekStart}
                    schedules={schedules}
                    closures={closures}
                    apptSteps={apptSteps}
                    equipment={equipment}
                    slotUnit={settings?.slot_unit ?? 30}
                    sameDayOk={settings?.same_day_ok ?? true}
                    lastAcceptMin={null}
                    ahLastEndMin={settings?.ah_last_end_min ?? null}
                    windows={windows}
                    maxMonth={lastReleasedMonth}
                    roomBusyByDate={roomBusyByDate}
                    kawanishiDates={kawanishiOpenDates}
                    selected={selected}
                    onSelect={selectAfterHours}
                    accentColor={selectedStaff?.color}
                    excludeApptId={rescheduleId}
                  />
                </div>
              )}
            </div>
          )}

          {/* 日時を選ぶと中央にモーダルで確認 */}
          {selected && (
            <div
              className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4"
              onClick={closeConfirm}
            >
              <div
                className="my-auto w-full max-w-xs rounded-2xl bg-white p-5 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-4 flex items-center justify-between">
                  <h3 className="text-base font-bold text-slate-800">予約日時を確認</h3>
                  <button
                    onClick={closeConfirm}
                    aria-label="閉じる"
                    className="-mr-1 -mt-1 text-2xl leading-none text-slate-400 active:text-slate-600"
                  >
                    ×
                  </button>
                </div>

                <div className="space-y-3">
                  {!isClass && selectedStaff && (
                    <div>
                      <div className="text-[11px] text-slate-400">担当</div>
                      <div className="font-bold text-slate-800">
                        {selectedStaff.display_name || selectedStaff.name}
                      </div>
                    </div>
                  )}
                  <div>
                    <div className="text-[11px] text-slate-400">日時</div>
                    <div className="font-bold text-slate-800">{fullDate(selected)}</div>
                    <div className="font-bold text-slate-800">
                      {minToLabel(selected.startMin)}〜
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400">メニュー</div>
                    <div className="font-bold text-slate-800">
                      {service.patient_name || service.name}
                    </div>
                  </div>
                  {/* 学生のお子さまの保護者限定・全身通電オプション（この確認ポップアップで選択） */}
                  {parentTsudenEligible && (
                    <div>
                      <div className="mb-1 text-[11px] text-slate-400">オプション</div>
                      {/* 背景にイメージ図（お子さま＝施術／保護者さまご本人＝全身通電）を薄く敷く。文字が読めるよう白を重ねる */}
                      <label
                        className="flex cursor-pointer items-center gap-3 rounded-xl border p-2.5 transition active:opacity-90"
                        style={{
                          borderColor: parentTsuden ? GOLD : "#e2e8f0",
                          backgroundColor: parentTsuden ? "#fffdf5" : "#fff",
                          backgroundImage: `linear-gradient(${parentTsuden ? "rgba(255,253,245,0.62)" : "rgba(255,255,255,0.66)"}, ${parentTsuden ? "rgba(255,253,245,0.62)" : "rgba(255,255,255,0.66)"}), url('/parent-tsuden.jpg')`,
                          backgroundSize: "cover, contain",
                          backgroundRepeat: "no-repeat, no-repeat",
                          backgroundPosition: "center, center",
                        }}
                      >
                        {/* 本体は隠し、見た目は自前。未チェックでも薄い✓が透けて見える */}
                        <input type="checkbox" checked={parentTsuden} onChange={(e) => setParentTsuden(e.target.checked)} className="sr-only" />
                        <span
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border-2 text-[17px] font-black leading-none"
                          style={{ borderColor: parentTsuden ? GOLD : "#cbd5e1", background: parentTsuden ? GOLD : "#fff", color: parentTsuden ? "#fff" : "#cbd5e1" }}
                          aria-hidden
                        >
                          ✓
                        </span>
                        <div className="min-w-0">
                          {/* 補足：限定条件（小さく） */}
                          <span className="inline-block rounded px-1.5 py-0.5 text-[10px] font-bold" style={{ color: "#dc2626", background: "#fef2f2" }}>学生のお子さまの保護者さま限定</span>
                          {/* 見出し：受けるのは保護者さまご本人だと明確に（大きく） */}
                          <div className="mt-1 text-[15px] font-black leading-snug text-slate-900">
                            保護者さま<span className="px-0.5 underline decoration-2 underline-offset-2" style={{ color: GOLD, textDecorationColor: GOLD }}>ご本人</span>の全身通電（20分）
                          </div>
                          {/* 説明 */}
                          <p className="mt-0.5 text-[11.5px] leading-snug text-slate-600">
                            学生のお子さまの施術中に、保護者さまご本人が受けられるオプションです。
                          </p>
                          {/* 料金：3,300円 → 1,500円 */}
                          <div className="mt-1.5 flex items-center gap-1.5">
                            <span className="text-[12px] font-bold text-slate-400 line-through">¥{PARENT_TSUDEN_LIST.toLocaleString()}</span>
                            <span className="text-[12px] font-bold text-slate-400">→</span>
                            <span className="rounded-md px-2 py-0.5 text-[14px] font-black text-white" style={{ background: GOLD }}>¥{PARENT_TSUDEN_PRICE.toLocaleString()}</span>
                          </div>
                          <p className="mt-1 text-[10.5px] leading-snug text-slate-400">
                            ミトコンドリアの働きをサポートし、代謝向上・自律神経・睡眠の質・疲労回復・免疫機能を整える効果が期待できます。
                          </p>
                        </div>
                      </label>
                    </div>
                  )}
                </div>

                <div className="mt-5 space-y-2">
                  <button
                    onClick={() => setStep(3)}
                    className="w-full rounded-xl py-3.5 text-base font-bold text-white active:opacity-90"
                    style={{ backgroundColor: "#2563eb" }}
                  >
                    この日時で予約する
                  </button>
                  <button
                    onClick={closeConfirm}
                    className="w-full rounded-xl border border-slate-300 bg-white py-3 font-bold text-slate-600 active:bg-slate-50"
                  >
                    戻る
                  </button>
                </div>
              </div>
            </div>
          )}
        </Section>
      )}

      {/* ③ 患者情報入力 */}
      {step === 3 && (
        <Section title="お客様情報" onBack={() => setStep(2)}>
          {isReturning && (
            <div className="mb-3 rounded-lg bg-green-50 px-3 py-2 text-xs text-green-700">
              前回の情報を自動入力しました。変更があれば修正してください。
            </div>
          )}
          {savedList.length > 0 && (
            <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="mb-2 text-xs font-bold text-slate-600">
                ご予約される方を選択（ご家族の情報から）
              </div>
              <div className="flex flex-wrap gap-2">
                {savedList.map((p, i) => {
                  const active = p.name === name && p.phone === phone;
                  return (
                    <div key={`${p.name}-${p.phone}-${i}`} className="relative">
                      <button
                        onClick={() => applySavedPatient(p)}
                        className={`rounded-full border px-3 py-1.5 pr-7 text-sm font-medium transition ${
                          active
                            ? "border-blue-600 bg-blue-600 text-white"
                            : "border-slate-300 bg-white text-slate-700 active:bg-slate-100"
                        }`}
                      >
                        {p.name}
                      </button>
                      <button
                        onClick={() => removeSavedPatient(i)}
                        aria-label="削除"
                        className={`absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full px-1 text-xs leading-none ${
                          active ? "text-white/80" : "text-slate-400"
                        }`}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                <button
                  onClick={clearPatientForm}
                  className="rounded-full border border-dashed border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-500 active:bg-slate-100"
                >
                  ＋ 新しい方
                </button>
              </div>
              <p className="mt-2 text-[11px] text-slate-400">
                親子・ご家族でご利用の方は、名前をタップすると情報が切り替わります。
              </p>
            </div>
          )}
          <div className="space-y-3">
            <Field label="お名前（フルネーム・漢字）" required>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
                placeholder="山田 太郎"
              />
              <p className="mt-1 text-[11px] text-slate-400">姓と名をフルネーム（漢字）でご入力ください。</p>
            </Field>
            <Field label="フリガナ">
              <input
                value={kana}
                onChange={(e) => setKana(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
                placeholder="ヤマダ タロウ"
              />
            </Field>
            <Field label="生年月日" required>
              <BirthDateSelect value={birth} onChange={setBirth} />
            </Field>
            <Field label="電話番号" required>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
                placeholder="090-1234-5678"
              />
            </Field>
          </div>
          <button
            disabled={!name.trim() || !phone.trim() || !birth}
            onClick={() => {
              // 氏名・フリガナのスペースは除去して統一（苗字と名前の間の空白なし）
              setName(name.replace(/[\s　]/g, ""));
              setKana(kana.replace(/[\s　]/g, ""));
              setStep(4);
            }}
            className="mt-5 w-full rounded-xl bg-blue-600 py-3 font-bold text-white disabled:bg-slate-300"
          >
            確認へ進む
          </button>
        </Section>
      )}

      {/* ④ 確認 */}
      {step === 4 && service && selected && (
        <Section title="ご予約内容の確認" onBack={() => setStep(3)}>
          <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            <Row label="院" value={clinicName} />
            <Row label="メニュー" value={service.patient_name || service.name} />
            {!isClass && (
              <Row label="担当" value={selectedStaff?.display_name || selectedStaff?.name || ""} />
            )}
            <Row label="日時" value={formatSelected(selected)} />
            <Row label="お名前" value={name} />
            <Row label="フリガナ" value={kana || "—"} />
            <Row label="生年月日" value={birth || "—"} />
            <Row label="電話番号" value={phone} />
            {selectedPrice &&
              (selectedPrice.initial_price || selectedPrice.repeat_price) && (
                <Row
                  label="料金"
                  value={
                    isPersonal
                      ? `1回 ¥${(selectedPrice.initial_price ?? 0).toLocaleString()} / 10回分 ¥${(selectedPrice.repeat_price ?? 0).toLocaleString()}`
                      : initialOnly
                        ? `初診 ¥${(selectedPrice.initial_price ?? 0).toLocaleString()}`
                        : `初診 ¥${(selectedPrice.initial_price ?? 0).toLocaleString()} / 再診 ¥${(selectedPrice.repeat_price ?? 0).toLocaleString()}`
                  }
                />
              )}
          </dl>

          {/* 来院〜終了の目安（工程の内訳は患者には表示しない）*/}
          <div className="mt-3 flex items-center justify-between rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-900">
            <span className="font-bold">
              ご来院 {minToLabel(selected.startMin)}
            </span>
            <span className="text-blue-700">
              終了予定 {minToLabel(selected.startMin + totalDuration(service.steps))}
              （約{totalDuration(service.steps)}分）
            </span>
          </div>

          {submitError && (
            <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
              {submitError}
            </p>
          )}

          <button
            type="button"
            disabled={submitting}
            onClick={submit}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-3 font-bold text-white disabled:bg-slate-400"
          >
            {submitting && (
              <svg className="h-5 w-5 animate-spin text-white" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
              </svg>
            )}
            {submitting ? "送信中…（画面が変わるまでお待ちください）" : "予約を確定する"}
          </button>
          {submitting ? (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-center text-[12px] font-bold text-amber-700">
              ⚠️ 処理中です。LINEに移動するまで数秒かかります。<br />何度も押さないでお待ちください。
            </p>
          ) : (
            <p className="mt-2 text-center text-[11px] text-slate-500">
              {liffIdToken
                ? "予約確認・リマインドをLINEにお届けします"
                : "確定後、数秒でLINEに移動します（予約確認・問診票・リマインドをLINEでお届け）。"}
            </p>
          )}
        </Section>
      )}

      {/* ⑤ 完了 */}
      {step === 5 && service && selected && (
        <Section title="">
          <div className="py-6 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-green-100 text-3xl text-green-600">
              ✓
            </div>
            <h2 className="text-lg font-bold text-slate-800">予約が完了しました</h2>
            <p className="mt-1 text-sm font-bold" style={{ color: GOLD }}>
              {clinicName}
            </p>
            <p className="mt-2 text-sm text-slate-600">
              {formatSelected(selected)}
              <br />
              {service.patient_name || service.name}
              {!isClass && selectedStaff
                ? ` / ${selectedStaff.display_name || selectedStaff.name}`
                : ""}
            </p>
            <p className="mt-4 text-xs text-slate-400">
              ご来院時刻は {minToLabel(selected.startMin)} です。
            </p>

            {linkedViaLiff ? (
              <div
                className="mt-6 rounded-2xl border-2 bg-white p-4 text-left shadow-sm"
                style={{ borderColor: "#06C755" }}
              >
                {lineSent === false ? (
                  <div
                    className="rounded-xl px-4 py-3 text-left text-sm"
                    style={{ backgroundColor: "#fff7e6", color: "#8a6d1a" }}
                  >
                    <div className="font-bold">⚠ LINE通知の送信に失敗しました</div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      予約自体は完了しています。{lineErr ? `（${lineErr}）` : ""}
                    </div>
                  </div>
                ) : (
                  <div
                    className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold"
                    style={{ backgroundColor: "#e7f8ee", color: "#06860f" }}
                  >
                    <span className="text-lg">💬</span>
                    {lineSent === null
                      ? "LINEに送信中…"
                      : "予約確認をLINEにお送りしました"}
                  </div>
                )}
                <p className="mt-2 text-center text-[11px] text-slate-400">
                  前日・当日のリマインドや問診票のご案内もLINEに届きます。
                </p>
                <a
                  href="/my"
                  className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl py-4 text-base font-bold text-white shadow-md active:opacity-90"
                  style={{ backgroundColor: "#06C755" }}
                >
                  <span className="text-lg">💬</span>
                  予約情報を確認する
                </a>
              </div>
            ) : lineEnabled && lastAppointmentId ? (
              <>
                <div
                  className="mt-6 rounded-2xl border-2 bg-white p-4 text-left shadow-sm"
                  style={{ borderColor: "#06C755" }}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="rounded-full px-2 py-0.5 text-[11px] font-bold text-white"
                      style={{ backgroundColor: "#06C755" }}
                    >
                      登録おすすめ
                    </span>
                    <span className="text-sm font-bold text-slate-800">
                      LINEで予約を受け取りましょう
                    </span>
                  </div>
                  <ul className="mt-3 space-y-1.5 text-sm text-slate-700">
                    {[
                      "予約内容がLINEにすぐ届く",
                      "前日・当日にリマインドが届く",
                      "予約忘れ・時間の勘違いを防げます",
                    ].map((t) => (
                      <li key={t} className="flex gap-2">
                        <span style={{ color: "#06C755" }}>✓</span>
                        <span>{t}</span>
                      </li>
                    ))}
                  </ul>
                  <a
                    href={`/api/line/login?a=${lastAppointmentId}`}
                    className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl py-4 text-base font-bold text-white shadow-md active:opacity-90"
                    style={{ backgroundColor: "#06C755" }}
                  >
                    <span className="text-lg">💬</span>
                    予約情報を確認する
                  </a>
                  <p className="mt-2 text-center text-[11px] text-slate-500">
                    予約の確認・変更・キャンセル、リマインドはLINEから行えます。
                  </p>
                </div>
              </>
            ) : (
              <button
                onClick={resetWizard}
                className="mt-6 rounded-xl border border-slate-300 px-6 py-2 text-sm font-medium text-slate-700"
              >
                最初に戻る
              </button>
            )}
          </div>
        </Section>
      )}
    </div>
  );
}

// ---- 補助表示 ------------------------------------------------------

function CatBtn({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-xs font-medium ${
        on ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 text-slate-600"
      }`}
    >
      {children}
    </button>
  );
}

function formatSelected(sel: { date: string; startMin: number }): string {
  const d = fromDateStr(sel.date);
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAY_LABELS[d.getDay()]}）${minToLabel(
    sel.startMin
  )}`;
}

// モーダル用のフル日付（2026年7月17日（金））
function fullDate(sel: { date: string; startMin: number }): string {
  const d = fromDateStr(sel.date);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAY_LABELS[d.getDay()]}）`;
}

function StepBar({ step }: { step: Step }) {
  const labels = ["メニュー", "日時", "情報", "確認", "完了"];
  return (
    <div className="mt-1.5 flex items-center justify-center gap-1">
      {labels.map((l, i) => {
        const n = (i + 1) as Step;
        const done = step >= n;
        return (
          <div key={l} className="flex items-center">
            <div
              className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${
                done ? "bg-blue-600 text-white" : "bg-slate-200 text-slate-400"
              }`}
            >
              {n}
            </div>
            {i < labels.length - 1 && (
              <div
                className={`h-0.5 w-4 ${step > n ? "bg-blue-600" : "bg-slate-200"}`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function Section({
  title,
  children,
  onBack,
  right,
}: {
  title: string;
  children: React.ReactNode;
  onBack?: () => void;
  right?: React.ReactNode;
}) {
  return (
    <section className="px-4 py-4">
      {(title || onBack || right) && (
        <div className="mb-3 flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="shrink-0 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm active:bg-slate-100"
            >
              ‹ 戻る
            </button>
          )}
          {title && <h2 className="text-base font-bold text-slate-800">{title}</h2>}
          {right && <div className="ml-auto shrink-0">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">
        {label}
        {required && <span className="ml-1 text-red-500">*</span>}
      </span>
      {children}
    </label>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between px-3 py-2 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="font-medium text-slate-800">{value}</dd>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-8 text-center text-sm text-slate-600">
      <div>{children}</div>
    </div>
  );
}
