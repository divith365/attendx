import {
  addDaysToDateStr,
  getLocalParts,
  isWeeklyOffDate,
  localDateTimeToUtcIso,
} from './time.js';
import {
  DEFAULT_TIMEZONE,
  type BuiltinLeaveType,
  type CustomLeaveType,
  type CustomLeaveTypeColor,
  type LeavePolicy,
  type LeaveType,
  type MandatoryHoliday,
} from './types.js';

export const LEAVE_TYPE_LABELS: Record<BuiltinLeaveType, string> = {
  el: 'Earned Leave (EL)',
  cl: 'Casual Leave (CL)',
  ml: 'Medical Leave (ML)',
  menstrual: 'Menstrual Leave (Women)',
};

export const LEAVE_TYPE_SHORT: Record<BuiltinLeaveType, string> = {
  el: 'EL',
  cl: 'CL',
  ml: 'ML',
  menstrual: 'Menstrual',
};

const BUILTIN_DEFAULT_NAMES: Record<BuiltinLeaveType, string> = {
  el: 'Earned Leave',
  cl: 'Casual Leave',
  ml: 'Medical Leave',
  menstrual: 'Menstrual Leave (Women)',
};

const BUILTIN_DEFAULT_COLORS: Record<BuiltinLeaveType, CustomLeaveTypeColor> = {
  el: 'blue',
  cl: 'amber',
  ml: 'emerald',
  menstrual: 'rose',
};

export function isBuiltinLeaveType(code: string): code is BuiltinLeaveType {
  return code === 'el' || code === 'cl' || code === 'ml' || code === 'menstrual';
}

export function getLeaveTypeName(
  typeCode: LeaveType,
  policy?: Partial<LeavePolicy> | null,
  customTypes?: CustomLeaveType[]
): string {
  if (isBuiltinLeaveType(typeCode)) {
    const customName =
      typeCode === 'el'
        ? policy?.el_label
        : typeCode === 'cl'
          ? policy?.cl_label
          : typeCode === 'ml'
            ? policy?.ml_label
            : policy?.menstrual_label;
    return customName?.trim() || BUILTIN_DEFAULT_NAMES[typeCode];
  }
  const found = customTypes?.find((t) => t.code === typeCode);
  return found?.name || typeCode.toUpperCase();
}

export function getLeaveTypeShortLabel(
  typeCode: LeaveType,
  policy?: Partial<LeavePolicy> | null,
  customTypes?: CustomLeaveType[]
): string {
  if (isBuiltinLeaveType(typeCode)) {
    const customShort =
      typeCode === 'el'
        ? policy?.el_short
        : typeCode === 'cl'
          ? policy?.cl_short
          : typeCode === 'ml'
            ? policy?.ml_short
            : policy?.menstrual_short;
    return customShort?.trim() || LEAVE_TYPE_SHORT[typeCode];
  }
  const found = customTypes?.find((t) => t.code === typeCode);
  return found?.short_name || typeCode.slice(0, 6).toUpperCase();
}

export function getLeaveTypeFullLabel(
  typeCode: LeaveType,
  policy?: Partial<LeavePolicy> | null,
  customTypes?: CustomLeaveType[]
): string {
  const name = getLeaveTypeName(typeCode, policy, customTypes);
  const short = getLeaveTypeShortLabel(typeCode, policy, customTypes);
  if (name.toUpperCase().includes(`(${short.toUpperCase()})`) || name.toUpperCase() === short.toUpperCase()) {
    return name;
  }
  return `${name} (${short})`;
}

export function getLeaveTypeColor(
  typeCode: LeaveType,
  customTypes?: CustomLeaveType[]
): CustomLeaveTypeColor {
  if (isBuiltinLeaveType(typeCode)) return BUILTIN_DEFAULT_COLORS[typeCode];
  return customTypes?.find((t) => t.code === typeCode)?.color ?? 'purple';
}

export interface MandatoryHolidayPreset {
  date: string; // YYYY-MM-DD
  name: string;
  mandatory?: boolean;
}

const YEAR_FESTIVAL_PRESETS: Record<number, Array<{ mmdd: string; name: string }>> = {
  2026: [
    { mmdd: '01-14', name: 'Makar Sankranti / Pongal' },
    { mmdd: '02-15', name: 'Maha Shivaratri' },
    { mmdd: '03-04', name: 'Holi' },
    { mmdd: '03-19', name: 'Ugadi / Gudi Padwa' },
    { mmdd: '03-21', name: 'Eid-ul-Fitr (Ramzan)' },
    { mmdd: '04-03', name: 'Good Friday' },
    { mmdd: '05-28', name: 'Bakrid (Eid-ul-Adha)' },
    { mmdd: '08-26', name: 'Onam (Thiruvonam)' },
    { mmdd: '08-28', name: 'Raksha Bandhan' },
    { mmdd: '09-04', name: 'Janmashtami' },
    { mmdd: '09-14', name: 'Ganesh Chaturthi' },
    { mmdd: '10-19', name: 'Ayudha Pooja / Mahanavami' },
    { mmdd: '10-20', name: 'Dussehra / Vijayadashami' },
    { mmdd: '11-08', name: 'Diwali / Deepavali' },
    { mmdd: '11-24', name: 'Guru Nanak Jayanti' },
  ],
  2027: [
    { mmdd: '01-15', name: 'Makar Sankranti / Pongal' },
    { mmdd: '03-10', name: 'Eid-ul-Fitr (Ramzan)' },
    { mmdd: '03-22', name: 'Holi' },
    { mmdd: '03-26', name: 'Good Friday' },
    { mmdd: '04-07', name: 'Ugadi / Gudi Padwa' },
    { mmdd: '05-17', name: 'Bakrid (Eid-ul-Adha)' },
    { mmdd: '09-04', name: 'Ganesh Chaturthi' },
    { mmdd: '10-08', name: 'Ayudha Pooja / Mahanavami' },
    { mmdd: '10-09', name: 'Dussehra / Vijayadashami' },
    { mmdd: '10-29', name: 'Diwali / Deepavali' },
  ],
};

export function getCommonMandatoryHolidayPresets(year: number): MandatoryHolidayPreset[] {
  const fixed: Array<{ mmdd: string; name: string; mandatory?: boolean }> = [
    { mmdd: '01-01', name: "New Year's Day" },
    { mmdd: '01-26', name: 'Republic Day', mandatory: true },
    { mmdd: '04-14', name: 'Ambedkar Jayanti / Vishu' },
    { mmdd: '05-01', name: 'May Day / Labour Day', mandatory: true },
    { mmdd: '08-15', name: 'Independence Day', mandatory: true },
    { mmdd: '10-02', name: 'Gandhi Jayanti', mandatory: true },
    { mmdd: '11-01', name: 'Kannada Rajyotsava', mandatory: true },
    { mmdd: '12-25', name: 'Christmas Day' },
  ];
  const combined: Array<{ mmdd: string; name: string; mandatory?: boolean }> = [
    ...fixed,
    ...(YEAR_FESTIVAL_PRESETS[year] ?? []),
  ];
  combined.sort((a, b) => a.mmdd.localeCompare(b.mmdd));
  return combined.map((item) => ({
    date: `${year}-${item.mmdd}`,
    name: item.name,
    mandatory: Boolean(item.mandatory),
  }));
}

export function roundLeaveDays(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatLeaveDays(days: number): string {
  const rounded = roundLeaveDays(days);
  return Number.isInteger(rounded) ? `${rounded}` : `${rounded}`;
}

export function datesOverlap(aFrom: string, aTo: string, bFrom: string, bTo: string): boolean {
  return aFrom <= bTo && bFrom <= aTo;
}

export interface LeaveDaysCalculationResult {
  ok: true;
  daysCount: number;
  calendarDays: number;
  weeklyOffExcluded: number;
  holidayExcludedNames: string[];
  excludedNote: string | null;
}

export interface LeaveDaysCalculationError {
  ok: false;
  error: string;
}

const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Calculates chargeable leave days between fromDate and toDate (inclusive),
 * automatically excluding configured weekly off days and mandatory holidays.
 */
export function calculateLeaveDays(params: {
  fromDate: string;
  toDate: string;
  weeklyOffCsv: string | null | undefined;
  mandatoryHolidays: Array<Pick<MandatoryHoliday, 'holiday_date' | 'name'>>;
  isHalfDay?: boolean;
}): LeaveDaysCalculationResult | LeaveDaysCalculationError {
  const { fromDate, toDate, weeklyOffCsv, mandatoryHolidays, isHalfDay = false } = params;

  if (!YMD_REGEX.test(fromDate) || !YMD_REGEX.test(toDate)) {
    return { ok: false, error: 'Invalid date format (expected YYYY-MM-DD)' };
  }
  if (fromDate > toDate) {
    return { ok: false, error: 'From date cannot be after To date' };
  }
  if (fromDate.slice(0, 4) !== toDate.slice(0, 4)) {
    return { ok: false, error: 'Leave dates must be within the same calendar year' };
  }
  if (isHalfDay && fromDate !== toDate) {
    return { ok: false, error: 'Half-day leave can only be applied for a single date' };
  }

  const holidayMap = new Map<string, string>();
  for (const h of mandatoryHolidays) {
    holidayMap.set(h.holiday_date, h.name);
  }

  let cursor = fromDate;
  let calendarDays = 0;
  let weeklyOffExcluded = 0;
  const holidayExcludedNames: string[] = [];
  let workingDays = 0;

  while (cursor <= toDate) {
    calendarDays++;
    if (calendarDays > 90) {
      return { ok: false, error: 'Single leave request cannot exceed 90 calendar days' };
    }

    const holidayName = holidayMap.get(cursor);
    if (holidayName) {
      holidayExcludedNames.push(holidayName);
    } else if (isWeeklyOffDate(cursor, weeklyOffCsv)) {
      weeklyOffExcluded++;
    } else {
      workingDays++;
    }

    cursor = addDaysToDateStr(cursor, 1);
  }

  if (workingDays === 0) {
    if (holidayExcludedNames.length > 0 && weeklyOffExcluded === 0) {
      return {
        ok: false,
        error: `Selected date(s) fall on mandatory holiday: ${holidayExcludedNames.join(', ')}`,
      };
    }
    if (weeklyOffExcluded > 0 && holidayExcludedNames.length === 0) {
      return { ok: false, error: 'Selected date(s) fall on configured weekly off day(s)' };
    }
    return {
      ok: false,
      error: 'Selected date(s) fall entirely on weekly off days or mandatory holidays',
    };
  }

  const daysCount = isHalfDay ? 0.5 : workingDays;
  const noteParts: string[] = [];
  if (weeklyOffExcluded > 0) {
    noteParts.push(`${weeklyOffExcluded} weekly off`);
  }
  if (holidayExcludedNames.length > 0) {
    noteParts.push(
      `${holidayExcludedNames.length} mandatory holiday (${holidayExcludedNames.join(', ')})`
    );
  }

  return {
    ok: true,
    daysCount,
    calendarDays,
    weeklyOffExcluded,
    holidayExcludedNames,
    excludedNote: noteParts.length > 0 ? `Excludes ${noteParts.join(', ')}` : null,
  };
}

/**
 * Employee can delete/cancel a pending leave only before that leave's first calendar day begins.
 */
export function canEmployeeCancelPendingLeave(params: {
  fromDate: string;
  timeZone?: string;
  nowIso?: string;
}): boolean {
  const { fromDate, timeZone = DEFAULT_TIMEZONE, nowIso = new Date().toISOString() } = params;
  if (!YMD_REGEX.test(fromDate)) return false;
  const todayLocal = getLocalParts(nowIso, timeZone).dateStr;
  return todayLocal < fromDate;
}

/**
 * Admin can cancel an already-approved leave only before the employee's shift starts on from_date.
 */
export function canAdminCancelApprovedLeave(params: {
  fromDate: string;
  shiftStartTime?: string | null;
  timeZone?: string;
  nowIso?: string;
}): { canCancel: boolean; shiftStartTime: string; shiftStartIso: string | null } {
  const {
    fromDate,
    shiftStartTime,
    timeZone = DEFAULT_TIMEZONE,
    nowIso = new Date().toISOString(),
  } = params;
  const effectiveStart =
    shiftStartTime && /^\d{2}:\d{2}$/.test(shiftStartTime) ? shiftStartTime : '09:30';
  if (!YMD_REGEX.test(fromDate)) {
    return { canCancel: false, shiftStartTime: effectiveStart, shiftStartIso: null };
  }
  const shiftStartIso = localDateTimeToUtcIso(fromDate, effectiveStart, timeZone);
  const canCancel = Date.parse(nowIso) < Date.parse(shiftStartIso);
  return { canCancel, shiftStartTime: effectiveStart, shiftStartIso };
}

/**
 * Expands a leave date range into working YYYY-MM-DD dates (excluding weekly off days and mandatory holidays),
 * optionally bounded to [minDateYmd, maxDateYmd].
 */
export function expandApprovedLeaveWorkingDates(params: {
  fromDate: string;
  toDate: string;
  weeklyOffCsv: string | null | undefined;
  holidayDates: Set<string>;
  minDateYmd?: string;
  maxDateYmd?: string;
}): string[] {
  const { fromDate, toDate, weeklyOffCsv, holidayDates, minDateYmd, maxDateYmd } = params;
  if (!YMD_REGEX.test(fromDate) || !YMD_REGEX.test(toDate) || fromDate > toDate) {
    return [];
  }
  const start = minDateYmd && minDateYmd > fromDate ? minDateYmd : fromDate;
  const end = maxDateYmd && maxDateYmd < toDate ? maxDateYmd : toDate;
  if (start > end) return [];

  const dates: string[] = [];
  let cursor = start;
  let guard = 0;
  while (cursor <= end && guard < 366) {
    guard++;
    if (!holidayDates.has(cursor) && !isWeeklyOffDate(cursor, weeklyOffCsv)) {
      dates.push(cursor);
    }
    cursor = addDaysToDateStr(cursor, 1);
  }
  return dates;
}

