import { addDaysToDateStr, isWeeklyOffDate } from './time.js';
import type { LeaveType, MandatoryHoliday } from './types.js';

export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  el: 'Earned Leave (EL)',
  cl: 'Casual Leave (CL)',
  ml: 'Medical Leave (ML)',
  menstrual: 'Menstrual Leave (Women)',
};

export const LEAVE_TYPE_SHORT: Record<LeaveType, string> = {
  el: 'EL',
  cl: 'CL',
  ml: 'ML',
  menstrual: 'Menstrual',
};

export interface MandatoryHolidayPreset {
  date: string; // YYYY-MM-DD
  name: string;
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
  const fixed: Array<{ mmdd: string; name: string }> = [
    { mmdd: '01-01', name: "New Year's Day" },
    { mmdd: '01-26', name: 'Republic Day' },
    { mmdd: '04-14', name: 'Ambedkar Jayanti / Vishu' },
    { mmdd: '05-01', name: 'May Day / Labour Day' },
    { mmdd: '08-15', name: 'Independence Day' },
    { mmdd: '10-02', name: 'Gandhi Jayanti' },
    { mmdd: '11-01', name: 'Kannada Rajyotsava' },
    { mmdd: '12-25', name: 'Christmas Day' },
  ];
  const combined = [...fixed, ...(YEAR_FESTIVAL_PRESETS[year] ?? [])];
  combined.sort((a, b) => a.mmdd.localeCompare(b.mmdd));
  return combined.map((item) => ({
    date: `${year}-${item.mmdd}`,
    name: item.name,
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
