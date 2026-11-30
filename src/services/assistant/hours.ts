// Working hours of the library (pure module, no I/O).
//
// A week = 7 entries, index 0 = Sunday … 6 = Saturday. Each entry is null (closed) or { open, close } in MINUTES from
// that day's midnight; `close` may go past 1440 when the library closes after midnight (Thursday 8:00 -> 25:00 =
// 1:00 at dawn on Friday). Time zone: Asia/Amman.
//
// OWNER_WEEKLY_HOURS = the owner's approved hours (2026-12-01, from the reviewed opening-hours picture). No holiday or
// special-occasion hours are known: the assistant never assumes any.
// "Open now" is shown ONLY when the browser can really compute Amman time (Intl with the Asia/Amman zone); otherwise
// the assistant gives the hours without an open/closed status. The status says it is based on the device clock.

export interface DayHours { open: number; close: number }
export type WeeklyHours = readonly (DayHours | null)[];

export const AMMAN_TZ = 'Asia/Amman';
export const DAY_NAMES_AR = Object.freeze(['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']);
const h = (hh: number, mm = 0) => hh * 60 + mm;

export const OWNER_WEEKLY_HOURS: WeeklyHours = Object.freeze([
  { open: h(8), close: h(24) },      // الأحد 8:00 – 12:00 منتصف الليل
  { open: h(8), close: h(24) },      // الإثنين
  { open: h(8), close: h(24) },      // الثلاثاء
  { open: h(8), close: h(24) },      // الأربعاء
  { open: h(8), close: h(25) },      // الخميس 8:00 – 1:00 بعد منتصف الليل (فجر الجمعة)
  { open: h(9), close: h(24) },      // الجمعة 9:00 – 12:00 منتصف الليل
  { open: h(9), close: h(24) },      // السبت
]);

/** latest allowed closing: 6:00 the next morning (a longer "day" is a data error) */
export const MAX_CLOSE = h(30);

/** Validates a schedule from the owner's settings. Returns null when it is not a valid 7-day schedule. */
export function sanitizeWeeklyHours(raw: unknown): WeeklyHours | null {
  if (!Array.isArray(raw) || raw.length !== 7) return null;
  const out: (DayHours | null)[] = [];
  for (const d of raw) {
    if (d === null) { out.push(null); continue; }
    if (!d || typeof d !== 'object') return null;
    const { open, close } = d as Record<string, unknown>;
    if (!Number.isInteger(open) || !Number.isInteger(close)) return null;
    const o = open as number, c = close as number;
    if (o < 0 || o >= h(24) || c <= o || c > MAX_CLOSE || c - o > h(24)) return null;
    out.push({ open: o, close: c });
  }
  // a day that runs past midnight must not overlap the next day's opening
  for (let i = 0; i < 7; i++) {
    const d = out[i], next = out[(i + 1) % 7];
    if (d && next && d.close > h(24) && d.close - h(24) > next.open) return null;
  }
  return out;
}

// ---- admin form helpers ("HH:MM" from <input type=time>)
/** "08:30" -> 510; NaN when not a valid 24-hour time */
export function hhmmToMinutes(v: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(String(v ?? ''));
  if (!m) return NaN;
  const hh = Number(m[1]), mm = Number(m[2]);
  return hh < 24 && mm < 60 ? hh * 60 + mm : NaN;
}
/** 1500 -> "01:00" (the time of day, for the form) */
export function minutesToHHMM(min: number): string {
  const m = ((min % h(24)) + h(24)) % h(24);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
/**
 * 7 rows of form times -> a validated schedule (null if anything is invalid). A closing time earlier than or equal to
 * the opening time means after midnight ("08:00" -> "01:00" = until 1:00 the next morning; "08:00" -> "00:00" = midnight).
 */
export function weekFromTimes(rows: readonly ({ open: string; close: string } | null)[]): WeeklyHours | null {
  const raw = rows.map((r) => {
    if (!r) return null;
    const o = hhmmToMinutes(r.open); let c = hhmmToMinutes(r.close);
    if (!Number.isFinite(o) || !Number.isFinite(c)) return { open: NaN, close: NaN };
    if (c <= o) c += h(24);
    return { open: o, close: c };
  });
  return sanitizeWeeklyHours(raw);
}

/** "8:00 الصبح", "12:00 منتصف الليل", "1:00 بعد منتصف الليل" — 12-hour clock with an unambiguous period word */
export function formatTimeAr(minutes: number): string {
  const m = ((minutes % h(24)) + h(24)) % h(24);
  const hh = Math.floor(m / 60), mm = m % 60;
  const clock = `${hh % 12 === 0 ? 12 : hh % 12}:${String(mm).padStart(2, '0')}`;
  if (m === 0) return `${clock} منتصف الليل`;
  if (hh === 12 && mm === 0) return `${clock} الظهر`;
  if (hh < 5) return `${clock} بعد منتصف الليل`;
  if (hh < 12) return `${clock} الصبح`;
  if (hh < 15) return `${clock} الظهر`;
  if (hh < 18) return `${clock} العصر`;
  return `${clock} المسا`;
}

/** one day as a sentence: "الخميس: من 8:00 الصبح لـ 1:00 بعد منتصف الليل (فجر الجمعة)" */
export function dayLineAr(week: WeeklyHours, day: number): string {
  const d = week[day];
  if (!d) return `${DAY_NAMES_AR[day]}: مسكّرين`;
  const next = DAY_NAMES_AR[(day + 1) % 7];
  const close = d.close > h(24) ? `${formatTimeAr(d.close)} (فجر ${next})` : formatTimeAr(d.close);
  return `${DAY_NAMES_AR[day]}: من ${formatTimeAr(d.open)} لحد ${close}`;
}

/** the whole week, with identical consecutive days kept separate (clearer on a phone than "الأحد–الأربعاء") */
export function weekLinesAr(week: WeeklyHours): string[] {
  return DAY_NAMES_AR.map((_, i) => dayLineAr(week, i));
}

/** Amman weekday (0 = Sunday) and minutes since Amman midnight for an instant; null if the runtime cannot tell */
export function ammanClock(at: Date): { day: number; minutes: number } | null {
  try {
    if (!(at instanceof Date) || Number.isNaN(at.getTime())) return null;
    const f = new Intl.DateTimeFormat('en-US', { timeZone: AMMAN_TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    if (f.resolvedOptions().timeZone !== AMMAN_TZ) return null;
    const parts = Object.fromEntries(f.formatToParts(at).map((p) => [p.type, p.value]));
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
    const hh = Number(parts.hour) % 24, mm = Number(parts.minute);
    if (day < 0 || !Number.isInteger(hh) || !Number.isInteger(mm)) return null;
    return { day, minutes: hh * 60 + mm };
  } catch {
    return null;
  }
}

export interface OpenStatus {
  open: boolean;
  /** open: closing time; closed: the next opening */
  untilAr?: string;
  nextAr?: string;
}

/** open / closed at an instant, in Amman time; null when Amman time cannot be computed reliably */
export function openStatus(week: WeeklyHours, at: Date): OpenStatus | null {
  const c = ammanClock(at);
  if (!c) return null;
  const today = week[c.day], prev = week[(c.day + 6) % 7];
  // the previous day still running after midnight (Thursday -> Friday 0:00–1:00)
  if (prev && prev.close > h(24) && c.minutes < prev.close - h(24)) return { open: true, untilAr: `${formatTimeAr(prev.close)} (تكملة دوام ${DAY_NAMES_AR[(c.day + 6) % 7]})` };
  if (today && c.minutes >= today.open && c.minutes < today.close) {
    return { open: true, untilAr: today.close > h(24) ? `${formatTimeAr(today.close)} (فجر ${DAY_NAMES_AR[(c.day + 1) % 7]})` : formatTimeAr(today.close) };
  }
  if (today && c.minutes < today.open) return { open: false, nextAr: `اليوم الساعة ${formatTimeAr(today.open)}` };
  for (let k = 1; k <= 7; k++) {
    const d = week[(c.day + k) % 7];
    if (d) return { open: false, nextAr: `${k === 1 ? 'بكرة' : DAY_NAMES_AR[(c.day + k) % 7]} الساعة ${formatTimeAr(d.open)}` };
  }
  return { open: false };
}

/** the Amman weekday of an instant (for "اليوم" / "بكرة"); null when unknown */
export function ammanDay(at: Date): number | null {
  return ammanClock(at)?.day ?? null;
}
