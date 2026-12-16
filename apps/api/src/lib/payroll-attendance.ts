import {
  addDaysToDateStr, classifyDailyAttendance, expandApprovedLeaveWorkingDates, getLocalParts,
  isWeeklyOffDate, localDateTimeToUtcIso, pairAttendanceSessions,
  type PairablePunch, type TenantSettings,
} from '@attendance/shared';
import { getTenantSettings } from './punch-helpers.js';

type PunchDay = { date: string; ins: number; outs: number; pending: number; rejected: number };
type ApprovedLeave = { name: string; from: string; to: string; half: 'first_half' | 'second_half' | null };
type Employment = { id: string; joined: string | null; left: string | null };
type Work = { durationMs: number; incomplete: boolean };
type Entry = { trackingStart: string; days: Map<string, PunchDay>; leave: ApprovedLeave[] };
const maxSessionMs = 24 * 60 * 60 * 1000;

function monthlySummary(
  entry: Entry, workByDate: Map<string, Work> | undefined, employment: Employment,
  from: string, until: string, today: string, holidays: Map<string, string>, settings: TenantSettings
) {
  const start = employment.joined && employment.joined > from ? employment.joined : from;
  const lastOfMonth = addDaysToDateStr(until, -1);
  const lastInMonth = employment.left && employment.left < lastOfMonth ? employment.left : lastOfMonth;
  const last = lastInMonth < today ? lastInMonth : today;
  const totals = { present: 0, absent: 0, leave: 0, review: 0, weeklyOff: 0, holidays: 0 };
  const leaveByDate = new Map<string, number>();
  for (const leave of entry.leave) {
    const workingDates = expandApprovedLeaveWorkingDates({
      fromDate: leave.from, toDate: leave.to, weeklyOffCsv: settings.weekly_off_days,
      holidayDates: new Set(holidays.keys()), minDateYmd: start, maxDateYmd: last,
    });
    for (const date of workingDates) {
      leaveByDate.set(date, Math.min(1, (leaveByDate.get(date) ?? 0) + (leave.half ? 0.5 : 1)));
    }
  }

  const details = [];
  for (let date = start; date <= last; date = addDaysToDateStr(date, 1)) {
    const punches = entry.days.get(date);
    const work = workByDate?.get(date);
    const holiday = holidays.get(date);
    const leaveDays = leaveByDate.get(date) ?? 0;
    let present = 0;
    let status: string;
    let review = 0;
    if (holiday !== undefined) {
      totals.holidays++;
      status = 'Holiday';
    } else if (isWeeklyOffDate(date, settings.weekly_off_days)) {
      totals.weeklyOff++;
      status = 'Weekly off';
    } else if (leaveDays === 1) {
      status = 'Approved leave';
    } else if (work?.incomplete || punches?.pending || (punches?.rejected && !work?.durationMs)) {
      review = 1 - leaveDays;
      status = 'Needs review';
    } else if (work?.durationMs) {
      const worked = settings.half_day_enabled === 1 ? classifyDailyAttendance({
        totalDurationMs: work.durationMs, hasOpenShift: false, isMissedOutOrPast: false,
        halfDayHours: settings.half_day_hours ?? 4, fullDayHours: settings.full_day_hours ?? 8,
      }).credit : 1;
      present = Math.min(1 - leaveDays, worked);
      review = 1 - leaveDays - present;
      status = worked === 0 ? 'Short attendance' : leaveDays ? 'Present with half-day leave' : worked === 0.5 ? 'Half day present' : 'Present';
    } else if (leaveDays) {
      review = 1 - leaveDays;
      status = 'Approved half-day leave';
    } else if (date < entry.trackingStart) {
      status = 'Before AttendX tracking';
    } else if (date === today) {
      status = 'Day in progress';
    } else {
      status = 'Absent';
      totals.absent++;
    }

    totals.present += present;
    totals.leave += leaveDays;
    totals.review += review;
    details.push({
      date, status, holiday, present, leave: leaveDays, review,
      ins: punches?.ins ?? 0, outs: punches?.outs ?? 0,
      pending: punches?.pending ?? 0, rejected: punches?.rejected ?? 0,
    });
  }
  return { totals, details };
}

export async function readPayrollAttendance(
  db: D1Database, tenant: { id: string; timezone: string }, companyId: string, month: string,
  employeeIds: string[], employment?: Employment[]
) {
  const [year, monthNumber] = month.split('-').map(Number);
  const from = `${month}-01`;
  const until = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const timezone = tenant.timezone;
  const localDate = (value: string) => getLocalParts(value, timezone).dateStr;
  // Include neighbouring punches so a session crossing midnight at a month boundary can be paired.
  const utcFrom = localDateTimeToUtcIso(addDaysToDateStr(from, -1), '00:00', timezone);
  const utcUntil = localDateTimeToUtcIso(addDaysToDateStr(until, 1), '00:00', timezone);
  const scope = `
    FROM attendx_payroll_employees m
    JOIN attendx_payroll_connections c
      ON c.tenant_id = m.tenant_id AND c.payroll_company_id = m.payroll_company_id
  `;
  const filter = `
    WHERE m.tenant_id = ? AND m.payroll_company_id = ?
      AND m.payroll_employee_id IN (${employeeIds.map(() => '?').join(', ')})
  `;
  const bindings = [tenant.id, companyId, ...employeeIds];
  const linked = db.prepare(`
    SELECT m.payroll_employee_id AS id, e.created_at ${scope}
    JOIN employees e ON e.id = m.employee_id AND e.tenant_id = m.tenant_id
    ${filter}
  `).bind(...bindings);
  const punches = db.prepare(`
    SELECT p.id, m.payroll_employee_id AS employee_id, p.type, p.status, p.effective_time, p.created_at, p.flags ${scope}
    JOIN punches p ON p.tenant_id = m.tenant_id AND p.employee_id = m.employee_id
    ${filter} AND p.effective_time >= ? AND p.effective_time < ?
    ORDER BY p.effective_time, p.created_at
  `).bind(...bindings, utcFrom, utcUntil);
  const leaves = db.prepare(`
    SELECT m.payroll_employee_id AS id, coalesce(t.name, upper(replace(l.leave_type, '_', ' '))) AS name,
      l.from_date, l.to_date, l.is_half_day, l.half_day_session AS half ${scope}
    JOIN leave_requests l ON l.tenant_id = m.tenant_id AND l.employee_id = m.employee_id
    LEFT JOIN custom_leave_types t ON t.tenant_id = l.tenant_id AND t.code = l.leave_type
    ${filter} AND l.status = 'approved' AND l.from_date < ? AND l.to_date >= ?
    ORDER BY l.from_date, l.to_date
  `).bind(...bindings, until, from);

  type Leave = { id: string; name: string; from_date: string; to_date: string; is_half_day: number; half: ApprovedLeave['half'] };
  const [linkedResult, punchResult, leaveResult] = await db.batch([linked, punches, leaves]);
  const entries = new Map<string, Entry>((linkedResult.results as { id: string; created_at: string }[]).map(row =>
    [row.id, { trackingStart: localDate(row.created_at), days: new Map(), leave: [] }]));
  const punchRows = punchResult.results as PairablePunch[];
  for (const punch of punchRows) {
    const entry = entries.get(punch.employee_id);
    if (!entry) continue;
    const date = localDate(punch.effective_time);
    if (date < from || date >= until) continue;
    const day = entry.days.get(date) ?? { date, ins: 0, outs: 0, pending: 0, rejected: 0 };
    if (punch.status === 'accepted') {
      if (punch.type === 'in') day.ins += 1;
      if (punch.type === 'out') day.outs += 1;
    }
    if (punch.status === 'pending') day.pending += 1;
    if (punch.status === 'rejected') day.rejected += 1;
    entry.days.set(date, day);
  }
  for (const leave of leaveResult.results as Leave[]) {
    entries.get(leave.id)?.leave.push({
      name: leave.name, from: leave.from_date, to: leave.to_date, half: leave.is_half_day ? leave.half : null,
    });
  }

  // Keep the raw preview available while the two apps are deployed separately.
  const records = employeeIds.map(id => {
    const entry = entries.get(id);
    return { id, linked: Boolean(entry), days: entry ? [...entry.days.values()] : [], leave: entry?.leave ?? [] };
  });
  if (!employment) return records;

  const [settings, holidayRows] = await Promise.all([
    getTenantSettings(db, tenant.id),
    db.prepare('SELECT holiday_date, name FROM mandatory_holidays WHERE tenant_id = ? AND holiday_date >= ? AND holiday_date < ?')
      .bind(tenant.id, from, until).all<{ holiday_date: string; name: string }>(),
  ]);
  const holidays = new Map(holidayRows.results.map(row => [row.holiday_date, row.name]));
  const { sessions } = pairAttendanceSessions(punchRows, timezone);
  const workByEmployee = new Map<string, Map<string, Work>>();
  for (const session of sessions) {
    const anchor = session.inPunch ?? session.outPunch!;
    const date = localDate(anchor.effective_time);
    if (date < from || date >= until) continue;
    const workByDate = workByEmployee.get(session.employeeId) ?? new Map<string, Work>();
    const work = workByDate.get(date) ?? { durationMs: 0, incomplete: false };
    if (!session.durationMs || session.durationMs > maxSessionMs || session.flags.includes('missed_out')) {
      work.incomplete = true;
    } else {
      work.durationMs += session.durationMs;
    }
    workByDate.set(date, work);
    workByEmployee.set(session.employeeId, workByDate);
  }
  const employmentById = new Map(employment.map(row => [row.id, row]));
  const today = getLocalParts(new Date(), timezone).dateStr;
  return records.map(record => {
    const entry = entries.get(record.id);
    const terms = employmentById.get(record.id);
    const summary = entry && terms
      ? monthlySummary(entry, workByEmployee.get(record.id), terms, from, until, today, holidays, settings)
      : null;
    return { ...record, summary };
  });
}
