import { Hono } from 'hono';
import { z } from 'zod';
import {
  calculateLeaveDays,
  canEmployeeCancelPendingLeave,
  datesOverlap,
  getLeaveTypeShortLabel,
  getLocalParts,
  isBuiltinLeaveType,
  parseWeeklyOffDays,
  type LeaveRequest,
} from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { writeAuditLog } from '../lib/audit.js';
import { getTenantSettings } from '../lib/punch-helpers.js';
import {
  getEmployeeLeaveSummary,
  getLeavePolicy,
  getSummaryForLeaveType,
  listCustomLeaveTypes,
  listMandatoryHolidays,
} from '../lib/leave-helpers.js';

const employeeLeaveRoutes = new Hono<AppEnv>();

employeeLeaveRoutes.use('*', async (c, next) => {
  const session = c.get('session');
  const settings = await getTenantSettings(c.env.DB, session.tenant_id!);
  if (settings.sa_leave_control !== 1) {
    return c.json({ error: 'Leave module is not enabled for this organization' }, 403);
  }
  await next();
});

employeeLeaveRoutes.get('/', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const employeeId = session.sub;
  const nowParts = getLocalParts(new Date().toISOString(), session.timezone);
  const currentYear = nowParts.year;
  const todayLocal = nowParts.dateStr;
  const rawYear = Number(c.req.query('year') || currentYear);
  const year =
    Number.isInteger(rawYear) && rawYear >= 2020 && rawYear <= 2100 ? rawYear : currentYear;

  const [policy, customTypes, holidays, settings, requestsRes] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listCustomLeaveTypes(c.env.DB, tenantId, false),
    listMandatoryHolidays(c.env.DB, tenantId, year),
    getTenantSettings(c.env.DB, tenantId),
    c.env.DB.prepare(
      `SELECT r.*,
              COALESCE(adm.name, sa.name) as reviewed_by_name
       FROM leave_requests r
       LEFT JOIN admins adm ON adm.id = r.reviewed_by AND adm.tenant_id = r.tenant_id
       LEFT JOIN superadmins sa ON sa.id = r.reviewed_by
       WHERE r.tenant_id = ? AND r.employee_id = ? AND r.year = ?
       ORDER BY r.created_at DESC
       LIMIT 100`
    )
      .bind(tenantId, employeeId, year)
      .all<LeaveRequest>(),
  ]);

  const balance = await getEmployeeLeaveSummary(
    c.env.DB,
    tenantId,
    employeeId,
    year,
    policy,
    customTypes
  );

  return c.json({
    year,
    current_year: currentYear,
    today_date: todayLocal,
    policy,
    custom_types: customTypes,
    holidays,
    weekly_off_days: parseWeeklyOffDays(settings.weekly_off_days),
    balance,
    requests: requestsRes.results,
  });
});

const applyLeaveSchema = z.object({
  leave_type: z.string().trim().min(1).max(60),
  from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  is_half_day: z.boolean().optional(),
  half_day_session: z.enum(['first_half', 'second_half']).nullable().optional(),
  apply_comment: z.string().trim().max(500).optional().default(''),
});

employeeLeaveRoutes.post('/', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const employeeId = session.sub;
  const body = await c.req.json().catch(() => null);
  const parsed = applyLeaveSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message || 'Invalid leave application payload' },
      400
    );
  }

  const d = parsed.data;
  const year = Number(d.from_date.slice(0, 4));
  const isHalfDay = Boolean(d.is_half_day);
  const halfDaySession = isHalfDay ? d.half_day_session || 'first_half' : null;

  const [policy, customTypes, holidays, settings, existingRes] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listCustomLeaveTypes(c.env.DB, tenantId, false),
    listMandatoryHolidays(c.env.DB, tenantId, year),
    getTenantSettings(c.env.DB, tenantId),
    c.env.DB.prepare(
      `SELECT id, from_date, to_date, status
       FROM leave_requests
       WHERE tenant_id = ? AND employee_id = ? AND year = ? AND status IN ('pending', 'approved')`
    )
      .bind(tenantId, employeeId, year)
      .all<Pick<LeaveRequest, 'id' | 'from_date' | 'to_date' | 'status'>>(),
  ]);

  if (!isBuiltinLeaveType(d.leave_type)) {
    const matchedCustom = customTypes.find((ct) => ct.code === d.leave_type && ct.is_active === 1);
    if (!matchedCustom) {
      return c.json({ error: 'Selected leave type is invalid or inactive' }, 400);
    }
  }

  const calc = calculateLeaveDays({
    fromDate: d.from_date,
    toDate: d.to_date,
    weeklyOffCsv: settings.weekly_off_days,
    mandatoryHolidays: holidays,
    isHalfDay,
  });

  if (!calc.ok) {
    return c.json({ error: calc.error }, 400);
  }

  const overlap = existingRes.results.find((r) =>
    datesOverlap(d.from_date, d.to_date, r.from_date, r.to_date)
  );
  if (overlap) {
    return c.json(
      {
        error: `Overlaps with an existing ${overlap.status} leave request (${overlap.from_date} to ${overlap.to_date})`,
      },
      409
    );
  }

  const summary = await getEmployeeLeaveSummary(
    c.env.DB,
    tenantId,
    employeeId,
    year,
    policy,
    customTypes
  );
  if (d.leave_type === 'menstrual') {
    if (policy.menstrual_leave_enabled !== 1) {
      return c.json({ error: 'Menstrual leave is not enabled for this organization' }, 403);
    }
    if (summary.gender !== 'female') {
      return c.json(
        { error: 'Menstrual leave is only available for women employees' },
        403
      );
    }
  }

  const typeSummary = getSummaryForLeaveType(summary, d.leave_type);
  const available = typeSummary?.available ?? 0;
  const typeShort = getLeaveTypeShortLabel(d.leave_type, policy, customTypes);
  if (calc.daysCount > available) {
    return c.json(
      {
        error: `Insufficient ${typeShort} balance (available: ${available}, requested: ${calc.daysCount})`,
      },
      400
    );
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO leave_requests (
       id, tenant_id, employee_id, leave_type, from_date, to_date, year,
       days_count, calendar_days, is_half_day, half_day_session,
       excluded_days_note, apply_comment, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  )
    .bind(
      id,
      tenantId,
      employeeId,
      d.leave_type,
      d.from_date,
      d.to_date,
      year,
      calc.daysCount,
      calc.calendarDays,
      isHalfDay ? 1 : 0,
      halfDaySession,
      calc.excludedNote,
      d.apply_comment,
      now,
      now
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'employee',
    actorId: employeeId,
    employeeId,
    action: 'leave_applied',
    newValue: {
      id,
      leave_type: d.leave_type,
      from_date: d.from_date,
      to_date: d.to_date,
      days_count: calc.daysCount,
      apply_comment: d.apply_comment,
    },
    reason: d.apply_comment || undefined,
  });

  const created = await c.env.DB.prepare(
    'SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<LeaveRequest>();

  return c.json({ request: created }, 201);
});

employeeLeaveRoutes.post('/:id/cancel', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const employeeId = session.sub;
  const id = c.req.param('id');

  const reqRow = await c.env.DB.prepare(
    'SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ? AND employee_id = ?'
  )
    .bind(id, tenantId, employeeId)
    .first<LeaveRequest>();
  if (!reqRow) return c.json({ error: 'Leave request not found' }, 404);
  if (reqRow.status !== 'pending') {
    return c.json({ error: `Only pending requests can be cancelled (current: ${reqRow.status})` }, 400);
  }

  const now = new Date().toISOString();
  if (
    !canEmployeeCancelPendingLeave({
      fromDate: reqRow.from_date,
      timeZone: session.timezone,
      nowIso: now,
    })
  ) {
    return c.json(
      {
        error: `Pending leave can only be cancelled before ${reqRow.from_date} begins`,
      },
      400
    );
  }

  await c.env.DB.prepare(
    `UPDATE leave_requests
     SET status = 'cancelled', updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(now, id, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'employee',
    actorId: employeeId,
    employeeId,
    action: 'leave_cancelled',
    oldValue: { status: reqRow.status },
    newValue: { status: 'cancelled' },
    reason: `Employee cancelled pending ${reqRow.leave_type.toUpperCase()} request (${reqRow.from_date} to ${reqRow.to_date})`,
  });

  return c.json({ ok: true });
});

export default employeeLeaveRoutes;
