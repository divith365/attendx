import {
  formatDateDDMMYYYY,
  formatDurationMs,
  formatTime12Hour,
} from './time.js';
import { DEFAULT_TIMEZONE, type PunchStatus, type PunchType } from './types.js';

export interface PairablePunch {
  id: string;
  employee_id: string;
  type: PunchType;
  effective_time: string;
  created_at?: string;
  status: PunchStatus;
  source?: string;
  flags?: string | null;
}

export interface PairedAttendanceSession<T extends PairablePunch> {
  sessionId: string;
  employeeId: string;
  dateStr: string; // DD-MM-YYYY in tenant timezone
  sortTimeMs: number;
  inTimeLabel: string;
  outTimeLabel: string;
  durationMs: number | null;
  durationLabel: string;
  inPunch: T | null;
  outPunch: T | null;
  flags: string[];
  isManual: boolean;
}

export function collectPunchFlags(
  inPunch: PairablePunch | null,
  outPunch: PairablePunch | null
): { flags: string[]; isManual: boolean } {
  const flagSet = new Set<string>();
  let isManual = false;
  for (const p of [inPunch, outPunch]) {
    if (!p) continue;
    if (p.source === 'admin') {
      isManual = true;
      flagSet.add('admin');
    }
    if (p.flags) {
      for (const raw of p.flags.split(',')) {
        const clean = raw.trim();
        if (!clean) continue;
        flagSet.add(clean);
        if (clean === 'manual') isManual = true;
      }
    }
  }
  return { flags: Array.from(flagSet), isManual };
}

/**
 * Pairs accepted punches per employee into single-row IN/OUT sessions with duration,
 * while returning pending/rejected punches separately so rejected attempts remain visible
 * without affecting session duration math.
 */
export function pairAttendanceSessions<T extends PairablePunch>(
  punches: T[],
  timeZone = DEFAULT_TIMEZONE,
  order: 'asc' | 'desc' = 'asc'
): {
  sessions: PairedAttendanceSession<T>[];
  exceptions: T[];
} {
  const exceptions: T[] = [];
  const byEmployee = new Map<string, T[]>();

  const sorted = [...punches].sort((a, b) => {
    const tDiff = Date.parse(a.effective_time) - Date.parse(b.effective_time);
    if (tDiff !== 0) return tDiff;
    return (a.created_at ?? '').localeCompare(b.created_at ?? '');
  });

  for (const p of sorted) {
    if (p.status !== 'accepted') {
      exceptions.push(p);
      continue;
    }
    const list = byEmployee.get(p.employee_id) ?? [];
    list.push(p);
    byEmployee.set(p.employee_id, list);
  }

  const sessions: PairedAttendanceSession<T>[] = [];

  const pushSession = (inPunch: T | null, outPunch: T | null) => {
    const anchor = inPunch ?? outPunch!;
    const durationMs =
      inPunch && outPunch
        ? Math.max(0, Date.parse(outPunch.effective_time) - Date.parse(inPunch.effective_time))
        : null;
    const { flags, isManual } = collectPunchFlags(inPunch, outPunch);
    sessions.push({
      sessionId: inPunch ? inPunch.id : `orphan-out-${outPunch!.id}`,
      employeeId: anchor.employee_id,
      dateStr: formatDateDDMMYYYY(anchor.effective_time, timeZone),
      sortTimeMs: Date.parse(anchor.effective_time),
      inTimeLabel: inPunch ? formatTime12Hour(inPunch.effective_time, timeZone) : '—',
      outTimeLabel: outPunch ? formatTime12Hour(outPunch.effective_time, timeZone) : '—',
      durationMs,
      durationLabel: formatDurationMs(durationMs),
      inPunch,
      outPunch,
      flags,
      isManual,
    });
  };

  for (const empPunches of byEmployee.values()) {
    let openIn: T | null = null;
    for (const p of empPunches) {
      if (p.type === 'in') {
        if (openIn) {
          pushSession(openIn, null);
        }
        openIn = p;
      } else {
        if (openIn) {
          pushSession(openIn, p);
          openIn = null;
        } else {
          pushSession(null, p);
        }
      }
    }
    if (openIn) {
      pushSession(openIn, null);
    }
  }

  sessions.sort((a, b) =>
    order === 'desc' ? b.sortTimeMs - a.sortTimeMs : a.sortTimeMs - b.sortTimeMs
  );
  exceptions.sort((a, b) =>
    order === 'desc'
      ? Date.parse(b.effective_time) - Date.parse(a.effective_time)
      : Date.parse(a.effective_time) - Date.parse(b.effective_time)
  );

  return { sessions, exceptions };
}

export type DayAttendanceClassification =
  | 'Full Day'
  | 'Half Day'
  | 'Short'
  | 'Open'
  | 'Missed Out';

export interface DailyAttendanceBreakdown {
  classification: DayAttendanceClassification;
  credit: number;
  totalDurationMs: number;
}

/**
 * Classifies a local calendar day's total worked duration using company-wide Half-Day & Full-Day hour thresholds.
 */
export function classifyDailyAttendance(params: {
  totalDurationMs: number;
  hasOpenShift: boolean;
  isMissedOutOrPast: boolean;
  halfDayHours: number;
  fullDayHours: number;
}): DailyAttendanceBreakdown {
  const halfMs = params.halfDayHours * 3_600_000;
  const fullMs = params.fullDayHours * 3_600_000;

  if (params.totalDurationMs >= fullMs) {
    return { classification: 'Full Day', credit: 1, totalDurationMs: params.totalDurationMs };
  }
  if (params.totalDurationMs >= halfMs) {
    return { classification: 'Half Day', credit: 0.5, totalDurationMs: params.totalDurationMs };
  }
  if (params.totalDurationMs > 0) {
    return { classification: 'Short', credit: 0, totalDurationMs: params.totalDurationMs };
  }
  if (params.hasOpenShift) {
    return {
      classification: params.isMissedOutOrPast ? 'Missed Out' : 'Open',
      credit: 0,
      totalDurationMs: 0,
    };
  }
  return { classification: 'Short', credit: 0, totalDurationMs: 0 };
}

