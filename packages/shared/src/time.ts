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

export interface ShiftInEvaluation {
  allowed: boolean;
  reason: string | null;
  late: boolean;
}

export function evaluatePunchInShift(
  nowUtcIso: string,
  shift: Shift | null,
  timeZone = DEFAULT_TIMEZONE
): ShiftInEvaluation {
  if (!shift) {
    return { allowed: true, reason: null, late: false };
  }
  const nowMs = Date.parse(nowUtcIso);
  const local = getLocalParts(nowUtcIso, timeZone);

  // Check both today's shift and (for overnight shifts near midnight) yesterday's shift
  const candidates = [
    getShiftBoundsForDate(shift, local.dateStr, timeZone),
    getShiftBoundsForDate(shift, addDaysToDateStr(local.dateStr, -1), timeZone),
    getShiftBoundsForDate(shift, addDaysToDateStr(local.dateStr, 1), timeZone),
  ];

  // Pick the shift instance whose [earliestIn, shiftEnd] contains nowMs, or nearest upcoming
  const active = candidates.find(
    (b) => nowMs >= b.earliestInUtcMs && nowMs <= b.shiftEndUtcMs
  );

  if (active) {
    // Allow the entire final grace minute (e.g. 09:10:00–09:10:59 for 09:00 + 10m); 09:11:00+ is late.
    return {
      allowed: true,
      reason: null,
      late: nowMs >= active.graceLateUtcMs + 60_000,
    };
  }

  return {
    allowed: false,
    reason: 'outside_shift_window',
    late: false,
  };
}

export interface ShiftOutEvaluation {
  allowed: boolean;
  reason: string | null;
}

export function evaluatePunchOutShift(
  nowUtcIso: string,
  openInUtcIso: string,
  shift: Shift | null,
  timeZone = DEFAULT_TIMEZONE
): ShiftOutEvaluation {
  if (!shift) {
    return { allowed: true, reason: null };
  }

  const nowMs = Date.parse(nowUtcIso);
  const openLocal = getLocalParts(openInUtcIso, timeZone);
  const bounds = getShiftBoundsForDate(shift, openLocal.dateStr, timeZone);

  // Also check if openIn was just before midnight for an overnight or early-in shift starting next day
  const openMs = Date.parse(openInUtcIso);
  let targetBounds = bounds;
  if (openMs < bounds.earliestInUtcMs) {
    targetBounds = getShiftBoundsForDate(shift, addDaysToDateStr(openLocal.dateStr, -1), timeZone);
  } else if (openMs > bounds.shiftEndUtcMs) {
    targetBounds = getShiftBoundsForDate(shift, addDaysToDateStr(openLocal.dateStr, 1), timeZone);
  }

  if (nowMs >= targetBounds.punchOutStartUtcMs && nowMs <= targetBounds.punchOutEndUtcMs) {
    return { allowed: true, reason: null };
  }

  return { allowed: false, reason: 'outside_punch_out_window' };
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
  const openLocal = getLocalParts(punchInUtcIso, timeZone);
  const openMs = Date.parse(punchInUtcIso);
  const candidates = [
    getShiftBoundsForDate(shift, addDaysToDateStr(openLocal.dateStr, -1), timeZone),
    getShiftBoundsForDate(shift, openLocal.dateStr, timeZone),
    getShiftBoundsForDate(shift, addDaysToDateStr(openLocal.dateStr, 1), timeZone),
  ];
  const match =
    candidates.find((b) => openMs >= b.earliestInUtcMs && openMs <= b.shiftEndUtcMs) ??
    candidates[1];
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

