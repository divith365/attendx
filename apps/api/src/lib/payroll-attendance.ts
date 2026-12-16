import { getLocalParts, localDateTimeToUtcIso } from '@attendance/shared';

type PunchDay = { date: string; ins: number; outs: number; pending: number; rejected: number };
type ApprovedLeave = { name: string; from: string; to: string; half: 'first_half' | 'second_half' | null };

export async function readPayrollAttendance(
  db: D1Database,
  tenant: { id: string; timezone: string },
  companyId: string,
  month: string,
  employeeIds: string[]
) {
  const [year, monthNumber] = month.split('-').map(Number);
  const from = `${month}-01`;
  const until = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const timezone = tenant.timezone;
  const utcFrom = localDateTimeToUtcIso(from, '00:00', timezone);
  const utcUntil = localDateTimeToUtcIso(until, '00:00', timezone);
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
  const linked = db.prepare(`SELECT m.payroll_employee_id AS id ${scope} ${filter}`).bind(...bindings);
  const punches = db.prepare(`
    SELECT m.payroll_employee_id AS id, p.type, p.status, p.effective_time ${scope}
    JOIN punches p ON p.tenant_id = m.tenant_id AND p.employee_id = m.employee_id
    ${filter} AND p.effective_time >= ? AND p.effective_time < ?
    ORDER BY p.effective_time
  `).bind(...bindings, utcFrom, utcUntil);
  const leaves = db.prepare(`
    SELECT m.payroll_employee_id AS id, coalesce(t.name, replace(l.leave_type, '_', ' ')) AS name,
      l.from_date, l.to_date, l.is_half_day, l.half_day_session AS half ${scope}
    JOIN leave_requests l ON l.tenant_id = m.tenant_id AND l.employee_id = m.employee_id
    LEFT JOIN custom_leave_types t ON t.tenant_id = l.tenant_id AND t.code = l.leave_type
    ${filter} AND l.status = 'approved' AND l.from_date < ? AND l.to_date >= ?
    ORDER BY l.from_date, l.to_date
  `).bind(...bindings, until, from);

  type Punch = { id: string; type: 'in' | 'out'; status: string; effective_time: string };
  type Leave = { id: string; name: string; from_date: string; to_date: string; is_half_day: number; half: ApprovedLeave['half'] };
  const [linkedResult, punchResult, leaveResult] = await db.batch([linked, punches, leaves]);
  const entries = new Map((linkedResult.results as {id: string}[]).map(({ id }) =>
    [id, { days: new Map<string, PunchDay>(), leave: [] as ApprovedLeave[] }]));
  for (const punch of punchResult.results as Punch[]) {
    const entry = entries.get(punch.id);
    if (!entry) continue;
    const date = getLocalParts(punch.effective_time, timezone).dateStr;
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
      name: leave.name,
      from: leave.from_date,
      to: leave.to_date,
      half: leave.is_half_day ? leave.half : null,
    });
  }
  return employeeIds.map(id => {
    const entry = entries.get(id);
    return { id, linked: Boolean(entry), days: entry ? [...entry.days.values()] : [], leave: entry?.leave ?? [] };
  });
}
