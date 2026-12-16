import { Hono } from 'hono';
import { z } from 'zod';
import {
  getLocalParts,
  parseWeeklyOffDays,
  roundLeaveDays,
  type LeaveRequest,
  type LeaveType,
} from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { writeAuditLog } from '../lib/audit.js';
import { getTenantSettings } from '../lib/punch-helpers.js';
import {
  creditMonthlyLeavesForTenant,
  ensureEmployeeBalanceRow,
  getEmployeeLeaveSummary,
  getLeavePolicy,
  getTenantLeaveSummaries,
  listMandatoryHolidays,
} from '../lib/leave-helpers.js';

const adminLeaveRoutes = new Hono<AppEnv>();

adminLeaveRoutes.use('*', async (c, next) => {
  const session = c.get('session');
  const settings = await getTenantSettings(c.env.DB, session.tenant_id!);
  if (settings.sa_leave_control !== 1) {
    return c.json({ error: 'Leave module is not enabled for this organization' }, 403);
  }
  await next();
});

adminLeaveRoutes.get('/overview', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const tz = session.timezone;
  const nowParts = getLocalParts(new Date().toISOString(), tz);
  const currentYear = nowParts.year;
  const currentYm = nowParts.dateStr.slice(0, 7);

  const rawYear = Number(c.req.query('year') || currentYear);
  const year =
    Number.isInteger(rawYear) && rawYear >= 2020 && rawYear <= 2100 ? rawYear : currentYear;
  const statusFilter = (c.req.query('status') || '').trim();

  const [policy, holidays, settings] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listMandatoryHolidays(c.env.DB, tenantId, year),
    getTenantSettings(c.env.DB, tenantId),
  ]);

  const balances = await getTenantLeaveSummaries(c.env.DB, tenantId, year, policy);

  const reqWhere = ['r.tenant_id = ?', 'r.year = ?'];
  const reqParams: unknown[] = [tenantId, year];
  if (statusFilter && ['pending', 'approved', 'rejected', 'cancelled'].includes(statusFilter)) {
    reqWhere.push('r.status = ?');
    reqParams.push(statusFilter);
  }

  const requestsRes = await c.env.DB.prepare(
    `SELECT r.*,
            e.name as employee_name,
            e.emp_code as emp_code,
            COALESCE(adm.name, sa.name) as reviewed_by_name
     FROM leave_requests r
     INNER JOIN employees e ON e.id = r.employee_id AND e.tenant_id = r.tenant_id
     LEFT JOIN admins adm ON adm.id = r.reviewed_by AND adm.tenant_id = r.tenant_id
     LEFT JOIN superadmins sa ON sa.id = r.reviewed_by
     WHERE ${reqWhere.join(' AND ')}
     ORDER BY
       CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END ASC,
       r.created_at DESC
     LIMIT 300`
  )
    .bind(...reqParams)
    .all<LeaveRequest>();

  return c.json({
    year,
    current_year: currentYear,
    current_ym: currentYm,
    policy,
    holidays,
    balances,
    requests: requestsRes.results,
    weekly_off_days: parseWeeklyOffDays(settings.weekly_off_days),
  });
});

const updatePolicySchema = z.object({
  el_credit_mode: z.enum(['annual', 'monthly']),
  el_annual_quota: z.number().min(0).max(365),
  el_monthly_credit: z.number().min(0).max(31),
  cl_credit_mode: z.enum(['annual', 'monthly']),
  cl_annual_quota: z.number().min(0).max(365),
  cl_monthly_credit: z.number().min(0).max(31),
  ml_credit_mode: z.enum(['annual', 'monthly']),
  ml_annual_quota: z.number().min(0).max(365),
  ml_monthly_credit: z.number().min(0).max(31),
  menstrual_leave_enabled: z.number().int().min(0).max(1).optional(),
  menstrual_monthly_credit: z.number().min(0).max(31).optional(),
  mandatory_leave_limit: z.number().int().min(1).max(10).optional(),
  apply_to_existing: z.boolean().optional(),
  credit_current_month: z.boolean().optional(),
});

adminLeaveRoutes.put('/policy', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = updatePolicySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid leave policy payload', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  const oldPolicy = await getLeavePolicy(c.env.DB, tenantId);
  const now = new Date();
  const nowIso = now.toISOString();
  const nowParts = getLocalParts(nowIso, session.timezone);
  const currentYear = nowParts.year;
  const currentYm = nowParts.dateStr.slice(0, 7);

  const menstrualEnabled =
    d.menstrual_leave_enabled !== undefined
      ? d.menstrual_leave_enabled
      : oldPolicy.menstrual_leave_enabled;
  const menstrualMonthlyCredit =
    d.menstrual_monthly_credit !== undefined
      ? roundLeaveDays(d.menstrual_monthly_credit)
      : oldPolicy.menstrual_monthly_credit;

  const hasMonthly =
    d.el_credit_mode === 'monthly' ||
    d.cl_credit_mode === 'monthly' ||
    d.ml_credit_mode === 'monthly' ||
    menstrualEnabled === 1;

  // If enabling monthly credit for the first time without explicitly crediting this month,
  // anchor last_monthly_credit_ym to currentYm so automatic cron starts from next month.
  const nextLastMonthlyYm =
    hasMonthly && !oldPolicy.last_monthly_credit_ym && !d.credit_current_month
      ? currentYm
      : oldPolicy.last_monthly_credit_ym;

  const mandatoryLimit = d.mandatory_leave_limit ?? oldPolicy.mandatory_leave_limit ?? 10;

  await c.env.DB.prepare(
    `INSERT INTO leave_policies (
       tenant_id,
       el_credit_mode, el_annual_quota, el_monthly_credit,
       cl_credit_mode, cl_annual_quota, cl_monthly_credit,
       ml_credit_mode, ml_annual_quota, ml_monthly_credit,
       menstrual_leave_enabled, menstrual_monthly_credit,
       mandatory_leave_limit, last_monthly_credit_ym, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET
       el_credit_mode = excluded.el_credit_mode,
       el_annual_quota = excluded.el_annual_quota,
       el_monthly_credit = excluded.el_monthly_credit,
       cl_credit_mode = excluded.cl_credit_mode,
       cl_annual_quota = excluded.cl_annual_quota,
       cl_monthly_credit = excluded.cl_monthly_credit,
       ml_credit_mode = excluded.ml_credit_mode,
       ml_annual_quota = excluded.ml_annual_quota,
       ml_monthly_credit = excluded.ml_monthly_credit,
       menstrual_leave_enabled = excluded.menstrual_leave_enabled,
       menstrual_monthly_credit = excluded.menstrual_monthly_credit,
       mandatory_leave_limit = excluded.mandatory_leave_limit,
       last_monthly_credit_ym = excluded.last_monthly_credit_ym,
       updated_at = excluded.updated_at`
  )
    .bind(
      tenantId,
      d.el_credit_mode,
      roundLeaveDays(d.el_annual_quota),
      roundLeaveDays(d.el_monthly_credit),
      d.cl_credit_mode,
      roundLeaveDays(d.cl_annual_quota),
      roundLeaveDays(d.cl_monthly_credit),
      d.ml_credit_mode,
      roundLeaveDays(d.ml_annual_quota),
      roundLeaveDays(d.ml_monthly_credit),
      menstrualEnabled,
      menstrualMonthlyCredit,
      mandatoryLimit,
      nextLastMonthlyYm,
      nowIso
    )
    .run();

  const updatedPolicy = await getLeavePolicy(c.env.DB, tenantId);

  if (d.apply_to_existing) {
    // Ensure rows exist, then sync annual-mode quotas to current policy defaults
    await getTenantLeaveSummaries(c.env.DB, tenantId, currentYear, updatedPolicy);
    const setClauses: string[] = ['updated_at = ?'];
    const bindParams: unknown[] = [nowIso];
    if (updatedPolicy.el_credit_mode === 'annual') {
      setClauses.push('el_allocated = ?');
      bindParams.push(updatedPolicy.el_annual_quota);
    }
    if (updatedPolicy.cl_credit_mode === 'annual') {
      setClauses.push('cl_allocated = ?');
      bindParams.push(updatedPolicy.cl_annual_quota);
    }
    if (updatedPolicy.ml_credit_mode === 'annual') {
      setClauses.push('ml_allocated = ?');
      bindParams.push(updatedPolicy.ml_annual_quota);
    }
    await c.env.DB.prepare(
      `UPDATE employee_leave_balances
       SET ${setClauses.join(', ')}
       WHERE tenant_id = ? AND year = ?`
    )
      .bind(...bindParams, tenantId, currentYear)
      .run();
  }

  let monthlyCreditResult: { creditedCount: number; currentYm: string; skipped: boolean } | null =
    null;
  if (d.credit_current_month && hasMonthly) {
    monthlyCreditResult = await creditMonthlyLeavesForTenant(
      c.env.DB,
      tenantId,
      session.timezone,
      now,
      {
        actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
        actorId: session.sub,
        forceThisMonth: true,
      }
    );
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'leave_policy_updated',
    oldValue: oldPolicy,
    newValue: updatedPolicy,
    reason: 'Admin updated company leave policy',
  });

  const finalPolicy = await getLeavePolicy(c.env.DB, tenantId);
  return c.json({ policy: finalPolicy, monthly_credit: monthlyCreditResult });
});

const addHolidaySchema = z.object({
  holiday_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().trim().min(2).max(80),
});

adminLeaveRoutes.post('/holidays', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = addHolidaySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid holiday payload', details: parsed.error.flatten() }, 400);
  }

  const { holiday_date, name } = parsed.data;
  const year = Number(holiday_date.slice(0, 4));
  const [policy, existingForYear, dup] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listMandatoryHolidays(c.env.DB, tenantId, year),
    c.env.DB.prepare(
      'SELECT id FROM mandatory_holidays WHERE tenant_id = ? AND holiday_date = ?'
    )
      .bind(tenantId, holiday_date)
      .first(),
  ]);

  if (dup) {
    return c.json({ error: `Mandatory holiday already exists on ${holiday_date}` }, 409);
  }
  const limit = Math.min(10, Math.max(1, policy.mandatory_leave_limit || 10));
  if (existingForYear.length >= limit) {
    return c.json(
      { error: `Maximum ${limit} mandatory holidays allowed for ${year}` },
      400
    );
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO mandatory_holidays (id, tenant_id, year, holiday_date, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(id, tenantId, year, holiday_date, name, now)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'mandatory_holiday_added',
    newValue: { id, year, holiday_date, name },
    reason: `Added mandatory holiday: ${name} (${holiday_date})`,
  });

  return c.json(
    { holiday: { id, tenant_id: tenantId, year, holiday_date, name, created_at: now } },
    201
  );
});

adminLeaveRoutes.delete('/holidays/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const id = c.req.param('id');

  const existing = await c.env.DB.prepare(
    'SELECT * FROM mandatory_holidays WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first();
  if (!existing) {
    return c.json({ error: 'Mandatory holiday not found' }, 404);
  }

  await c.env.DB.prepare('DELETE FROM mandatory_holidays WHERE id = ? AND tenant_id = ?')
    .bind(id, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'mandatory_holiday_deleted',
    oldValue: existing,
    reason: 'Removed mandatory holiday',
  });

  return c.json({ ok: true });
});

const updateEmployeeBalanceSchema = z.object({
  year: z.number().int().min(2020).max(2100),
  el_allocated: z.number().min(0).max(365),
  cl_allocated: z.number().min(0).max(365),
  ml_allocated: z.number().min(0).max(365),
  menstrual_allocated: z.number().min(0).max(365).optional(),
  el_monthly_rate: z.number().min(0).max(31).nullable().optional(),
  cl_monthly_rate: z.number().min(0).max(31).nullable().optional(),
  ml_monthly_rate: z.number().min(0).max(31).nullable().optional(),
  menstrual_monthly_rate: z.number().min(0).max(31).nullable().optional(),
  gender: z.enum(['female', 'male', 'other']).nullable().optional(),
});

adminLeaveRoutes.put('/balances/:employeeId', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const employeeId = c.req.param('employeeId');
  const body = await c.req.json().catch(() => null);
  const parsed = updateEmployeeBalanceSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid balance payload', details: parsed.error.flatten() }, 400);
  }

  const emp = await c.env.DB.prepare(
    'SELECT id, name, emp_code FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(employeeId, tenantId)
    .first<{ id: string; name: string; emp_code: string }>();
  if (!emp) return c.json({ error: 'Employee not found' }, 404);

  const policy = await getLeavePolicy(c.env.DB, tenantId);
  const oldRow = await ensureEmployeeBalanceRow(
    c.env.DB,
    tenantId,
    employeeId,
    parsed.data.year,
    policy
  );
  const now = new Date().toISOString();
  const d = parsed.data;

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE employee_leave_balances
       SET el_allocated = ?, cl_allocated = ?, ml_allocated = ?, menstrual_allocated = ?,
           el_monthly_rate = ?, cl_monthly_rate = ?, ml_monthly_rate = ?, menstrual_monthly_rate = ?,
           updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      roundLeaveDays(d.el_allocated),
      roundLeaveDays(d.cl_allocated),
      roundLeaveDays(d.ml_allocated),
      d.menstrual_allocated === undefined
        ? (oldRow.menstrual_allocated ?? 0)
        : roundLeaveDays(d.menstrual_allocated),
      d.el_monthly_rate === undefined
        ? oldRow.el_monthly_rate
        : d.el_monthly_rate === null
          ? null
          : roundLeaveDays(d.el_monthly_rate),
      d.cl_monthly_rate === undefined
        ? oldRow.cl_monthly_rate
        : d.cl_monthly_rate === null
          ? null
          : roundLeaveDays(d.cl_monthly_rate),
      d.ml_monthly_rate === undefined
        ? oldRow.ml_monthly_rate
        : d.ml_monthly_rate === null
          ? null
          : roundLeaveDays(d.ml_monthly_rate),
      d.menstrual_monthly_rate === undefined
        ? (oldRow.menstrual_monthly_rate ?? null)
        : d.menstrual_monthly_rate === null
          ? null
          : roundLeaveDays(d.menstrual_monthly_rate),
      now,
      oldRow.id,
      tenantId
    ),
  ];

  if (d.gender !== undefined) {
    stmts.push(
      c.env.DB.prepare('UPDATE employees SET gender = ? WHERE id = ? AND tenant_id = ?').bind(
        d.gender,
        employeeId,
        tenantId
      )
    );
  }

  await c.env.DB.batch(stmts);

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    employeeId,
    action: 'leave_balance_updated',
    oldValue: oldRow,
    newValue: d,
    reason: `Updated ${d.year} leave quota for ${emp.name} (${emp.emp_code})`,
  });

  const summary = await getEmployeeLeaveSummary(c.env.DB, tenantId, employeeId, d.year, policy);
  return c.json({ balance: { ...summary, emp_code: emp.emp_code, name: emp.name } });
});

adminLeaveRoutes.post('/credit-monthly', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const policy = await getLeavePolicy(c.env.DB, tenantId);

  const hasMonthly =
    policy.el_credit_mode === 'monthly' ||
    policy.cl_credit_mode === 'monthly' ||
    policy.ml_credit_mode === 'monthly' ||
    policy.menstrual_leave_enabled === 1;
  if (!hasMonthly) {
    return c.json(
      { error: 'No leave type is currently configured for monthly crediting' },
      400
    );
  }

  const res = await creditMonthlyLeavesForTenant(
    c.env.DB,
    tenantId,
    session.timezone,
    new Date(),
    {
      actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
      actorId: session.sub,
      forceThisMonth: true,
    }
  );

  return c.json({ ok: true, credited_count: res.creditedCount, current_ym: res.currentYm });
});

const approveSchema = z.object({
  review_comment: z.string().trim().max(500).optional(),
});

const rejectSchema = z.object({
  review_comment: z.string().trim().min(2, 'Rejection comment is required').max(500),
});

adminLeaveRoutes.post('/requests/:id/approve', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const parsed = approveSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid approval payload', details: parsed.error.flatten() }, 400);
  }

  const reqRow = await c.env.DB.prepare(
    'SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<LeaveRequest>();
  if (!reqRow) return c.json({ error: 'Leave request not found' }, 404);
  if (reqRow.status !== 'pending') {
    return c.json({ error: `Leave request is already ${reqRow.status}` }, 400);
  }

  const policy = await getLeavePolicy(c.env.DB, tenantId);
  const summary = await getEmployeeLeaveSummary(
    c.env.DB,
    tenantId,
    reqRow.employee_id,
    reqRow.year,
    policy
  );
  const typeSummary = summary[reqRow.leave_type as LeaveType];
  if (typeSummary.remaining < reqRow.days_count) {
    return c.json(
      {
        error: `Insufficient ${reqRow.leave_type.toUpperCase()} balance (remaining: ${typeSummary.remaining}, requested: ${reqRow.days_count})`,
      },
      400
    );
  }

  const now = new Date().toISOString();
  const comment = parsed.data.review_comment?.trim() || null;

  await c.env.DB.prepare(
    `UPDATE leave_requests
     SET status = 'approved', review_comment = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(comment, session.sub, now, now, id, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    employeeId: reqRow.employee_id,
    action: 'leave_approved',
    oldValue: { status: reqRow.status },
    newValue: { status: 'approved', review_comment: comment, days_count: reqRow.days_count },
    reason: comment || `Approved ${reqRow.leave_type.toUpperCase()} leave (${reqRow.from_date} to ${reqRow.to_date})`,
  });

  const updated = await c.env.DB.prepare(
    'SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<LeaveRequest>();
  return c.json({ request: updated });
});

adminLeaveRoutes.post('/requests/:id/reject', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = rejectSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message || 'Rejection comment is required' },
      400
    );
  }

  const reqRow = await c.env.DB.prepare(
    'SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<LeaveRequest>();
  if (!reqRow) return c.json({ error: 'Leave request not found' }, 404);
  if (reqRow.status !== 'pending') {
    return c.json({ error: `Leave request is already ${reqRow.status}` }, 400);
  }

  const now = new Date().toISOString();
  const comment = parsed.data.review_comment;

  await c.env.DB.prepare(
    `UPDATE leave_requests
     SET status = 'rejected', review_comment = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(comment, session.sub, now, now, id, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    employeeId: reqRow.employee_id,
    action: 'leave_rejected',
    oldValue: { status: reqRow.status },
    newValue: { status: 'rejected', review_comment: comment },
    reason: comment,
  });

  const updated = await c.env.DB.prepare(
    'SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<LeaveRequest>();
  return c.json({ request: updated });
});

export default adminLeaveRoutes;
