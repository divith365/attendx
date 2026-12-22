import { DEFAULT_TIMEZONE, type Shift } from './types.js';

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:mm
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  const tz = timeZone || DEFAULT_TIMEZONE;
  let fmt = formatterCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    formatterCache.set(tz, fmt);
  }
  return fmt;
}

export function getLocalParts(utcIso: string | Date, timeZone = DEFAULT_TIMEZONE): LocalDateTimeParts {
  const date = typeof utcIso === 'string' ? new Date(utcIso) : utcIso;
  const parts = getFormatter(timeZone).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value;
    }
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const rawHour = Number(map.hour);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.minute);
  const second = Number(map.second);

  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr: `${year}-${pad(month)}-${pad(day)}`,
    timeStr: `${pad(hour)}:${pad(minute)}`,
  };
}

/**
 * Converts a local wall-clock date (YYYY-MM-DD) and time (HH:mm or HH:mm:ss)
 * in the given IANA timezone into a UTC ISO string.
 */
export function localDateTimeToUtcIso(
  dateStr: string,
  timeStr: string,
  timeZone = DEFAULT_TIMEZONE
): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const timeParts = timeStr.split(':').map(Number);
  const hh = timeParts[0] ?? 0;
  const mm = timeParts[1] ?? 0;
  const ss = timeParts[2] ?? 0;

  // Initial UTC guess equal to the wall-clock numbers
  let utcMs = Date.UTC(y, m - 1, d, hh, mm, ss);
  const targetMs = utcMs;

  // Two-pass offset convergence works cleanly across DST & non-DST zones
  for (let i = 0; i < 2; i++) {
    const local = getLocalParts(new Date(utcMs), timeZone);
    const localAsUtcMs = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second
    );
    const diffMs = targetMs - localAsUtcMs;
    utcMs += diffMs;
  }

  return new Date(utcMs).toISOString();
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function getLocalDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function parseWeeklyOffDays(csv: string | null | undefined): number[] {
  if (!csv) return [];
  const unique = new Set<number>();
  for (const part of String(csv).split(',')) {
    const trimmed = part.trim();
    if (!/^[0-6]$/.test(trimmed)) continue;
    unique.add(Number(trimmed));
  }
  return Array.from(unique).sort((a, b) => a - b);
}

export function isWeeklyOffDate(
  dateStr: string,
  weeklyOffCsv: string | null | undefined
): boolean {
  const days = parseWeeklyOffDays(weeklyOffCsv);
  if (days.length === 0) return false;
  return days.includes(getLocalDayOfWeek(dateStr));
}

export function formatDisplayDateTime(
  utcIso: string | null | undefined,
  timeZone = DEFAULT_TIMEZONE
): string {
  if (!utcIso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(utcIso));
}

export function formatDisplayTime(
  utcIso: string | null | undefined,
  timeZone = DEFAULT_TIMEZONE
): string {
  if (!utcIso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(utcIso));
}

export function formatIsoDateToDDMMYYYY(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  if (!y || !m || !d) return dateStr;
  return `${d}-${m}-${y}`;
}

export function formatDateDDMMYYYY(
  utcIso: string | null | undefined,
  timeZone = DEFAULT_TIMEZONE
): string {
  if (!utcIso) return '—';
  const parts = getLocalParts(utcIso, timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(parts.day)}-${pad(parts.month)}-${parts.year}`;
}

export function formatTime12Hour(
  utcIso: string | null | undefined,
  timeZone = DEFAULT_TIMEZONE
): string {
  if (!utcIso) return '—';
  const parts = getLocalParts(utcIso, timeZone);
  const period = parts.hour >= 12 ? 'PM' : 'AM';
  const hour12 = parts.hour % 12 === 0 ? 12 : parts.hour % 12;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hour12)}:${pad(parts.minute)} ${period}`;
}

export function formatDateTimeDDMMYYYY12Hr(
  utcIso: string | null | undefined,
  timeZone = DEFAULT_TIMEZONE
): string {
  if (!utcIso) return '—';
  return `${formatDateDDMMYYYY(utcIso, timeZone)} ${formatTime12Hour(utcIso, timeZone)}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const totalMinutes = Math.round(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

export interface ShiftBounds {
  shiftStartUtcMs: number;
  shiftEndUtcMs: number;
  earliestInUtcMs: number;
  graceLateUtcMs: number;
  punchOutStartUtcMs: number;
  punchOutEndUtcMs: number;
}

/**
 * Computes shift window bounds in UTC ms for the shift anchored on localDateStr.
 * Handles overnight shifts where end_time <= start_time.
 */
export function getShiftBoundsForDate(
  shift: Pick<
    Shift,
    'start_time' | 'end_time' | 'earliest_in_min' | 'grace_late_min' | 'punch_out_window_min'
  >,
  localDateStr: string,
  timeZone = DEFAULT_TIMEZONE
): ShiftBounds {
  const startIso = localDateTimeToUtcIso(localDateStr, shift.start_time, timeZone);
  const startMs = Date.parse(startIso);

  const isOvernight = shift.end_time <= shift.start_time;
  const endDateStr = isOvernight ? addDaysToDateStr(localDateStr, 1) : localDateStr;
  const endIso = localDateTimeToUtcIso(endDateStr, shift.end_time, timeZone);
  const endMs = Date.parse(endIso);

  const earliestInUtcMs = startMs - shift.earliest_in_min * 60_000;
  const graceLateUtcMs = startMs + shift.grace_late_min * 60_000;
  const punchOutStartUtcMs = Math.max(startMs, endMs - shift.punch_out_window_min * 60_000);
  const punchOutEndUtcMs = endMs + shift.punch_out_window_min * 60_000;

  return {
    shiftStartUtcMs: startMs,
    shiftEndUtcMs: endMs,
    earliestInUtcMs,
    graceLateUtcMs,
    punchOutStartUtcMs,
    punchOutEndUtcMs,
  };
}

function resolveShiftBoundsForPunchIn(
  utcIso: string,
  shift: Shift,
  timeZone: string
): ShiftBounds {
  const ms = Date.parse(utcIso);
  const local = getLocalParts(utcIso, timeZone);
  const todayBounds = getShiftBoundsForDate(shift, local.dateStr, timeZone);
  const yesterdayBounds = getShiftBoundsForDate(
    shift,
    addDaysToDateStr(local.dateStr, -1),
    timeZone
  );
  const tomorrowBounds = getShiftBoundsForDate(
    shift,
    addDaysToDateStr(local.dateStr, 1),
    timeZone
  );

  const active = [todayBounds, yesterdayBounds, tomorrowBounds].find(
    (b) => ms >= b.earliestInUtcMs && ms <= b.shiftEndUtcMs
  );
  if (active) {
    return active;
  }

  const isOvernight = shift.end_time <= shift.start_time;
  if (isOvernight && ms <= yesterdayBounds.shiftEndUtcMs + 6 * 3_600_000) {
    return yesterdayBounds;
  }

  return todayBounds;
}

export interface ShiftInEvaluation {
  allowed: boolean;
  reason: string | null;
  late: boolean;
  earlyIn: boolean;
}

export function evaluatePunchInShift(
  nowUtcIso: string,
  shift: Shift | null,
  timeZone = DEFAULT_TIMEZONE
): ShiftInEvaluation {
  if (!shift) {
    return { allowed: true, reason: null, late: false, earlyIn: false };
  }
  const nowMs = Date.parse(nowUtcIso);
  const target = resolveShiftBoundsForPunchIn(nowUtcIso, shift, timeZone);

  // Allow the entire final grace minute (e.g. 09:10:00–09:10:59 for 09:00 + 10m); 09:11:00+ is late.
  return {
    allowed: true,
    reason: null,
    earlyIn: nowMs < target.earliestInUtcMs,
    late: nowMs >= target.graceLateUtcMs + 60_000,
  };
}

export interface ShiftOutEvaluation {
  allowed: boolean;
  reason: string | null;
  earlyOut: boolean;
  lateOut: boolean;
}

export function evaluatePunchOutShift(
  nowUtcIso: string,
  openInUtcIso: string,
  shift: Shift | null,
  timeZone = DEFAULT_TIMEZONE
): ShiftOutEvaluation {
  if (!shift) {
    return { allowed: true, reason: null, earlyOut: false, lateOut: false };
  }

  const nowMs = Date.parse(nowUtcIso);
  const openMs = Date.parse(openInUtcIso);
  const targetBounds = resolveShiftBoundsForPunchIn(openInUtcIso, shift, timeZone);
  const timeoutHours = shift.timeout_hours > 0 ? shift.timeout_hours : 12;
  const maxOutMs = Math.max(targetBounds.punchOutEndUtcMs, openMs + timeoutHours * 3_600_000);

  if (nowMs >= openMs && nowMs <= maxOutMs) {
    return {
      allowed: true,
      reason: null,
      earlyOut: nowMs < targetBounds.punchOutStartUtcMs,
      lateOut: nowMs >= targetBounds.punchOutEndUtcMs + 60_000,
    };
  }

  return { allowed: false, reason: 'outside_punch_out_window', earlyOut: false, lateOut: false };
}

/**
 * Computes the shift end time corresponding to a punch-in timestamp.
 */
export function getShiftEndIsoForPunchIn(
  punchInUtcIso: string,
  shift: Shift | null,
  timeZone = DEFAULT_TIMEZONE
): string {
  if (!shift) {
    return punchInUtcIso;
  }
  const match = resolveShiftBoundsForPunchIn(punchInUtcIso, shift, timeZone);
  return new Date(match.shiftEndUtcMs).toISOString();
}

export const MONTH_ABBR = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

/**
 * Formats YYYY-MM (e.g. "2026-12") as "DEC-2026".
 */
export function formatMonthLabel(yearMonth: string): string {
  const [year, monthStr] = yearMonth.split('-');
  const m = Number(monthStr);
  if (!year || !Number.isInteger(m) || m < 1 || m > 12) {
    return yearMonth;
  }
  return `${MONTH_ABBR[m - 1]}-${year}`;
}

function isRealCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Normalizes a date of birth input into canonical storage format:
 * - Full date (`YYYY-MM-DD`, `DD-MM-YYYY`, or `DD/MM/YYYY`) -> `YYYY-MM-DD` (1900..today)
 * - Month & day only (`--MM-DD`, `DD-MM`, or `DD/MM`) -> `--MM-DD` (leap-year-safe, e.g. 29-02)
 * Returns null if invalid.
 */
export function normalizeDateOfBirthInput(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const nowYear = new Date().getUTCFullYear();
    if (y < 1900 || y > nowYear || !isRealCalendarDate(y, m, d)) return null;
    if (Date.UTC(y, m - 1, d) > Date.now()) return null;
    return v;
  }

  const dmyMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(v);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    const nowYear = new Date().getUTCFullYear();
    if (y < 1900 || y > nowYear || !isRealCalendarDate(y, m, d)) return null;
    if (Date.UTC(y, m - 1, d) > Date.now()) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  const isoYearlessMatch = /^--(\d{2})-(\d{2})$/.exec(v);
  if (isoYearlessMatch) {
    const m = Number(isoYearlessMatch[1]);
    const d = Number(isoYearlessMatch[2]);
    if (!isRealCalendarDate(2000, m, d)) return null;
    return v;
  }

  const dmMatch = /^(\d{1,2})[-/](\d{1,2})$/.exec(v);
  if (dmMatch) {
    const d = Number(dmMatch[1]);
    const m = Number(dmMatch[2]);
    if (!isRealCalendarDate(2000, m, d)) return null;
    return `--${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  return null;
}

/**
 * Validates a date of birth in `YYYY-MM-DD`, `DD-MM-YYYY`, `--MM-DD`, or `DD-MM` format.
 */
export function isValidDateOfBirth(dob: string): boolean {
  return normalizeDateOfBirthInput(dob) !== null;
}

/**
 * Normalizes a general calendar date (`YYYY-MM-DD` or `DD-MM-YYYY` / `DD/MM/YYYY`) to `YYYY-MM-DD`.
 */
export function normalizeDateInput(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (y < 1950 || y > 2100 || !isRealCalendarDate(y, m, d)) return null;
    return v;
  }

  const dmyMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(v);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    if (y < 1950 || y > 2100 || !isRealCalendarDate(y, m, d)) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  return null;
}

/**
 * Formats stored `YYYY-MM-DD` as `DD-MM-YYYY`, or `--MM-DD` as `DD-MM`, for display.
 */
export function formatDobDisplay(dob: string | null | undefined): string {
  if (!dob) return '';
  if (dob.startsWith('--')) {
    const parts = dob.slice(2).split('-');
    if (parts.length === 2) return `${parts[1]}-${parts[0]}`;
  }
  const parts = dob.split('-');
  if (parts.length !== 3) return dob;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

/**
 * Returns true if the given `YYYY-MM-DD` or `--MM-DD` date of birth matches the month/day of localDateStr (`YYYY-MM-DD`).
 * Feb 29 birthdays match Feb 28 in non-leap years.
 */
export function isBirthdayOnDate(dob: string | null | undefined, localDateStr: string): boolean {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(localDateStr)) {
    return false;
  }
  let dobMonthDay: string | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    dobMonthDay = dob.slice(5);
  } else if (/^--\d{2}-\d{2}$/.test(dob)) {
    dobMonthDay = dob.slice(2);
  }
  if (!dobMonthDay) return false;

  const localYear = Number(localDateStr.slice(0, 4));
  const localMonthDay = localDateStr.slice(5);
  if (dobMonthDay === localMonthDay) return true;
  if (dobMonthDay === '02-29' && localMonthDay === '02-28') {
    const isLeap = (localYear % 4 === 0 && localYear % 100 !== 0) || localYear % 400 === 0;
    return !isLeap;
  }
  return false;
}
