import { Hono } from 'hono';
import { z } from 'zod';
import {
  canAdminCancelApprovedLeave,
  getLeaveTypeFullLabel,
  getLeaveTypeShortLabel,
  getLocalParts,
  isBuiltinLeaveType,
  parseWeeklyOffDays,
  roundLeaveDays,
  type BuiltinLeaveType,
  type CustomLeaveType,
  type LeaveRequest,
} from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { writeAuditLog } from '../lib/audit.js';
import { getTenantSettings } from '../lib/punch-helpers.js';
import {
  creditMonthlyLeavesForTenant,
  ensureEmployeeBalanceRow,
  ensureEmployeeCustomBalances,
  getEmployeeLeaveSummary,
  getEmployeeShiftStartMap,
  getLeavePolicy,
  getSummaryForLeaveType,
  getTenantLeaveSummaries,
  listCustomLeaveTypes,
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
  const nowIso = new Date().toISOString();
  const nowParts = getLocalParts(nowIso, tz);
  const currentYear = nowParts.year;
  const currentYm = nowParts.dateStr.slice(0, 7);

  const rawYear = Number(c.req.query('year') || currentYear);
  const year =
    Number.isInteger(rawYear) && rawYear >= 2020 && rawYear <= 2100 ? rawYear : currentYear;
  const statusFilter = (c.req.query('status') || '').trim();

  const [policy, customTypes, holidays, settings, shiftInfo] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listCustomLeaveTypes(c.env.DB, tenantId, false),
    listMandatoryHolidays(c.env.DB, tenantId, year),
    getTenantSettings(c.env.DB, tenantId),
    getEmployeeShiftStartMap(c.env.DB, tenantId),
  ]);

  const balances = await getTenantLeaveSummaries(c.env.DB, tenantId, year, policy, customTypes);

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

  const requests = requestsRes.results.map((r) => {
    const shiftStartTime =
      shiftInfo.byEmployeeId.get(r.employee_id) ?? shiftInfo.defaultStartTime;
    const cancelCheck =
      r.status === 'approved'
        ? canAdminCancelApprovedLeave({
            fromDate: r.from_date,
            shiftStartTime,
            timeZone: tz,
            nowIso,
          })
        : { canCancel: false, shiftStartTime };
    return {
      ...r,
      shift_start_time: cancelCheck.shiftStartTime,
      can_admin_cancel: cancelCheck.canCancel,
    };
  });

  return c.json({
    year,
    current_year: currentYear,
    current_ym: currentYm,
    today_date: nowParts.dateStr,
    policy,
    custom_types: customTypes,
    holidays,
    balances,
    requests,
    weekly_off_days: parseWeeklyOffDays(settings.weekly_off_days),
  });
});

const updatePolicySchema = z.object({
  el_credit_mode: z.enum(['annual', 'monthly']),
  el_annual_quota: z.number().min(0).max(365),
  el_monthly_credit: z.number().min(0).max(31),
  el_label: z.string().trim().min(1).max(40).optional(),
  el_short: z.string().trim().min(1).max(12).optional(),
  cl_credit_mode: z.enum(['annual', 'monthly']),
  cl_annual_quota: z.number().min(0).max(365),
  cl_monthly_credit: z.number().min(0).max(31),
  cl_label: z.string().trim().min(1).max(40).optional(),
  cl_short: z.string().trim().min(1).max(12).optional(),
  ml_credit_mode: z.enum(['annual', 'monthly']),
  ml_annual_quota: z.number().min(0).max(365),
  ml_monthly_credit: z.number().min(0).max(31),
  ml_label: z.string().trim().min(1).max(40).optional(),
  ml_short: z.string().trim().min(1).max(12).optional(),
  menstrual_leave_enabled: z.number().int().min(0).max(1).optional(),
  menstrual_monthly_credit: z.number().min(0).max(31).optional(),
  menstrual_label: z.string().trim().min(1).max(40).optional(),
  menstrual_short: z.string().trim().min(1).max(12).optional(),
  mandatory_leave_limit: z.number().int().min(1).max(365).optional(),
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

  const elLabel = d.el_label ?? oldPolicy.el_label ?? 'Earned Leave';
  const elShort = d.el_short ?? oldPolicy.el_short ?? 'EL';
  const clLabel = d.cl_label ?? oldPolicy.cl_label ?? 'Casual Leave';
  const clShort = d.cl_short ?? oldPolicy.cl_short ?? 'CL';
  const mlLabel = d.ml_label ?? oldPolicy.ml_label ?? 'Medical Leave';
  const mlShort = d.ml_short ?? oldPolicy.ml_short ?? 'ML';
  const menstrualLabel =
    d.menstrual_label ?? oldPolicy.menstrual_label ?? 'Menstrual Leave (Women)';
  const menstrualShort = d.menstrual_short ?? oldPolicy.menstrual_short ?? 'MENS';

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
       el_credit_mode, el_annual_quota, el_monthly_credit, el_label, el_short,
       cl_credit_mode, cl_annual_quota, cl_monthly_credit, cl_label, cl_short,
       ml_credit_mode, ml_annual_quota, ml_monthly_credit, ml_label, ml_short,
       menstrual_leave_enabled, menstrual_monthly_credit, menstrual_label, menstrual_short,
       mandatory_leave_limit, last_monthly_credit_ym, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET
       el_credit_mode = excluded.el_credit_mode,
       el_annual_quota = excluded.el_annual_quota,
       el_monthly_credit = excluded.el_monthly_credit,
       el_label = excluded.el_label,
       el_short = excluded.el_short,
       cl_credit_mode = excluded.cl_credit_mode,
       cl_annual_quota = excluded.cl_annual_quota,
       cl_monthly_credit = excluded.cl_monthly_credit,
       cl_label = excluded.cl_label,
       cl_short = excluded.cl_short,
       ml_credit_mode = excluded.ml_credit_mode,
       ml_annual_quota = excluded.ml_annual_quota,
       ml_monthly_credit = excluded.ml_monthly_credit,
       ml_label = excluded.ml_label,
       ml_short = excluded.ml_short,
       menstrual_leave_enabled = excluded.menstrual_leave_enabled,
       menstrual_monthly_credit = excluded.menstrual_monthly_credit,
       menstrual_label = excluded.menstrual_label,
       menstrual_short = excluded.menstrual_short,
       mandatory_leave_limit = excluded.mandatory_leave_limit,
       last_monthly_credit_ym = excluded.last_monthly_credit_ym,
       updated_at = excluded.updated_at`
  )
    .bind(
      tenantId,
      d.el_credit_mode,
      roundLeaveDays(d.el_annual_quota),
      roundLeaveDays(d.el_monthly_credit),
      elLabel,
      elShort,
      d.cl_credit_mode,
      roundLeaveDays(d.cl_annual_quota),
      roundLeaveDays(d.cl_monthly_credit),
      clLabel,
      clShort,
      d.ml_credit_mode,
      roundLeaveDays(d.ml_annual_quota),
      roundLeaveDays(d.ml_monthly_credit),
      mlLabel,
      mlShort,
      menstrualEnabled,
      menstrualMonthlyCredit,
      menstrualLabel,
      menstrualShort,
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
  const limit = Math.max(1, policy.mandatory_leave_limit || 10);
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

const customLeaveTypeColorEnum = z.enum([
  'blue',
  'amber',
  'emerald',
  'rose',
  'purple',
  'indigo',
  'teal',
  'cyan',
]);

const createCustomLeaveTypeSchema = z.object({
  name: z.string().trim().min(2).max(40),
  short_name: z.string().trim().min(1).max(12),
  color: customLeaveTypeColorEnum.optional().default('purple'),
  credit_mode: z.enum(['annual', 'monthly']).default('annual'),
  annual_quota: z.number().min(0).max(365).default(0),
  monthly_credit: z.number().min(0).max(31).default(0),
  apply_to_existing: z.boolean().optional().default(true),
  credit_current_month: z.boolean().optional().default(false),
});

const updateCustomLeaveTypeSchema = z.object({
  name: z.string().trim().min(2).max(40),
  short_name: z.string().trim().min(1).max(12),
  color: customLeaveTypeColorEnum.optional(),
  credit_mode: z.enum(['annual', 'monthly']),
  annual_quota: z.number().min(0).max(365),
  monthly_credit: z.number().min(0).max(31),
  is_active: z.number().int().min(0).max(1).optional(),
  apply_to_existing: z.boolean().optional(),
  credit_current_month: z.boolean().optional(),
});

function buildCustomLeaveCode(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 18);
  const rand = crypto.randomUUID().slice(0, 6);
  return `c_${slug || 'leave'}_${rand}`;
}

adminLeaveRoutes.post('/types', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = createCustomLeaveTypeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid custom leave type payload', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  const now = new Date();
  const nowIso = now.toISOString();
  const currentYear = getLocalParts(nowIso, session.timezone).year;
  const id = crypto.randomUUID();
  const code = buildCustomLeaveCode(d.name);

  const countRow = await c.env.DB.prepare(
    'SELECT COUNT(*) as cnt FROM custom_leave_types WHERE tenant_id = ?'
  )
    .bind(tenantId)
    .first<{ cnt: number }>();
  const sortOrder = countRow?.cnt ?? 0;

  const createdType: CustomLeaveType = {
    id,
    tenant_id: tenantId,
    code,
    name: d.name,
    short_name: d.short_name.toUpperCase(),
    color: d.color,
    credit_mode: d.credit_mode,
    annual_quota: roundLeaveDays(d.annual_quota),
    monthly_credit: roundLeaveDays(d.monthly_credit),
    sort_order: sortOrder,
    is_active: 1,
    created_at: nowIso,
    updated_at: nowIso,
  };

  await c.env.DB.prepare(
    `INSERT INTO custom_leave_types (
       id, tenant_id, code, name, short_name, color,
       credit_mode, annual_quota, monthly_credit,
       sort_order, is_active, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  )
    .bind(
      createdType.id,
      tenantId,
      createdType.code,
      createdType.name,
      createdType.short_name,
      createdType.color,
      createdType.credit_mode,
      createdType.annual_quota,
      createdType.monthly_credit,
      createdType.sort_order,
      nowIso,
      nowIso
    )
    .run();

  if (d.apply_to_existing) {
    const emps = await c.env.DB.prepare(
      'SELECT id FROM employees WHERE tenant_id = ? AND active = 1'
    )
      .bind(tenantId)
      .all<{ id: string }>();
    const initialAlloc =
      createdType.credit_mode === 'annual' ? createdType.annual_quota : 0;
    if (emps.results.length > 0) {
      await c.env.DB.batch(
        emps.results.map((emp) =>
          c.env.DB.prepare(
            `INSERT INTO employee_custom_leave_balances (
               id, tenant_id, employee_id, leave_type_id, year,
               allocated, monthly_rate, last_credited_ym, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)
             ON CONFLICT(tenant_id, employee_id, leave_type_id, year) DO NOTHING`
          ).bind(crypto.randomUUID(), tenantId, emp.id, createdType.id, currentYear, initialAlloc, nowIso)
        )
      );
    }
  }

  if (d.credit_current_month && createdType.credit_mode === 'monthly') {
    await creditMonthlyLeavesForTenant(c.env.DB, tenantId, session.timezone, now, {
      actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
      actorId: session.sub,
      forceThisMonth: true,
    });
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'custom_leave_type_created',
    newValue: createdType,
    reason: `Created custom leave type: ${createdType.name} (${createdType.short_name})`,
  });

  return c.json({ leave_type: createdType }, 201);
});

adminLeaveRoutes.put('/types/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = updateCustomLeaveTypeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid custom leave type payload', details: parsed.error.flatten() }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT * FROM custom_leave_types WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<CustomLeaveType>();
  if (!existing) {
    return c.json({ error: 'Custom leave type not found' }, 404);
  }

  const d = parsed.data;
  const now = new Date();
  const nowIso = now.toISOString();
  const currentYear = getLocalParts(nowIso, session.timezone).year;

  const updated: CustomLeaveType = {
    ...existing,
    name: d.name,
    short_name: d.short_name.toUpperCase(),
    color: d.color ?? existing.color,
    credit_mode: d.credit_mode,
    annual_quota: roundLeaveDays(d.annual_quota),
    monthly_credit: roundLeaveDays(d.monthly_credit),
    is_active: d.is_active !== undefined ? d.is_active : existing.is_active,
    updated_at: nowIso,
  };

  await c.env.DB.prepare(
    `UPDATE custom_leave_types
     SET name = ?, short_name = ?, color = ?, credit_mode = ?,
         annual_quota = ?, monthly_credit = ?, is_active = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(
      updated.name,
      updated.short_name,
      updated.color,
      updated.credit_mode,
      updated.annual_quota,
      updated.monthly_credit,
      updated.is_active,
      nowIso,
      id,
      tenantId
    )
    .run();

  if (d.apply_to_existing && updated.credit_mode === 'annual') {
    const emps = await c.env.DB.prepare(
      'SELECT id FROM employees WHERE tenant_id = ? AND active = 1'
    )
      .bind(tenantId)
      .all<{ id: string }>();
    if (emps.results.length > 0) {
      await c.env.DB.batch(
        emps.results.map((emp) =>
          c.env.DB.prepare(
            `INSERT INTO employee_custom_leave_balances (
               id, tenant_id, employee_id, leave_type_id, year,
               allocated, monthly_rate, last_credited_ym, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)
             ON CONFLICT(tenant_id, employee_id, leave_type_id, year) DO UPDATE SET
               allocated = excluded.allocated,
               updated_at = excluded.updated_at`
          ).bind(crypto.randomUUID(), tenantId, emp.id, id, currentYear, updated.annual_quota, nowIso)
        )
      );
    }
  }

  if (d.credit_current_month && updated.credit_mode === 'monthly') {
    await creditMonthlyLeavesForTenant(c.env.DB, tenantId, session.timezone, now, {
      actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
      actorId: session.sub,
      forceThisMonth: true,
    });
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'custom_leave_type_updated',
    oldValue: existing,
    newValue: updated,
    reason: `Updated custom leave type: ${updated.name} (${updated.short_name})`,
  });

  return c.json({ leave_type: updated });
});

adminLeaveRoutes.delete('/types/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const id = c.req.param('id');

  const existing = await c.env.DB.prepare(
    'SELECT * FROM custom_leave_types WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<CustomLeaveType>();
  if (!existing) {
    return c.json({ error: 'Custom leave type not found' }, 404);
  }

  const reqRef = await c.env.DB.prepare(
    `SELECT COUNT(*) as cnt
     FROM leave_requests
     WHERE tenant_id = ? AND leave_type = ? AND status != 'cancelled'`
  )
    .bind(tenantId, existing.code)
    .first<{ cnt: number }>();

  if ((reqRef?.cnt ?? 0) > 0) {
    const nowIso = new Date().toISOString();
    await c.env.DB.prepare(
      'UPDATE custom_leave_types SET is_active = 0, updated_at = ? WHERE id = ? AND tenant_id = ?'
    )
      .bind(nowIso, id, tenantId)
      .run();
    await writeAuditLog(c.env.DB, {
      tenantId,
      actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
      actorId: session.sub,
      action: 'custom_leave_type_archived',
      oldValue: existing,
      reason: `Archived custom leave type with existing requests: ${existing.name}`,
    });
    return c.json({ ok: true, archived: true });
  }

  await c.env.DB.prepare('DELETE FROM custom_leave_types WHERE id = ? AND tenant_id = ?')
    .bind(id, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'custom_leave_type_deleted',
    oldValue: existing,
    reason: `Removed custom leave type: ${existing.name}`,
  });

  return c.json({ ok: true, deleted: true });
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
  custom_balances: z
    .record(
      z.string(),
      z.object({
        allocated: z.number().min(0).max(365),
        monthly_rate: z.number().min(0).max(31).nullable().optional(),
      })
    )
    .optional(),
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

  const [policy, customTypes] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listCustomLeaveTypes(c.env.DB, tenantId, false),
  ]);
  const oldRow = await ensureEmployeeBalanceRow(
    c.env.DB,
    tenantId,
    employeeId,
    parsed.data.year,
    policy
  );
  await ensureEmployeeCustomBalances(c.env.DB, tenantId, employeeId, parsed.data.year, customTypes);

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

  if (d.custom_balances) {
    const customByCode = new Map(customTypes.map((ct) => [ct.code, ct]));
    for (const [code, val] of Object.entries(d.custom_balances)) {
      const ct = customByCode.get(code);
      if (!ct) continue;
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO employee_custom_leave_balances (
             id, tenant_id, employee_id, leave_type_id, year,
             allocated, monthly_rate, last_credited_ym, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
           ON CONFLICT(tenant_id, employee_id, leave_type_id, year) DO UPDATE SET
             allocated = excluded.allocated,
             monthly_rate = COALESCE(?, employee_custom_leave_balances.monthly_rate),
             updated_at = excluded.updated_at`
        ).bind(
          crypto.randomUUID(),
          tenantId,
          employeeId,
          ct.id,
          d.year,
          roundLeaveDays(val.allocated),
          val.monthly_rate === undefined || val.monthly_rate === null
            ? null
            : roundLeaveDays(val.monthly_rate),
          now,
          val.monthly_rate === undefined
            ? null
            : val.monthly_rate === null
              ? null
              : roundLeaveDays(val.monthly_rate)
        )
      );
      if (val.monthly_rate === null) {
        stmts.push(
          c.env.DB.prepare(
            `UPDATE employee_custom_leave_balances
             SET monthly_rate = NULL, updated_at = ?
             WHERE tenant_id = ? AND employee_id = ? AND leave_type_id = ? AND year = ?`
          ).bind(now, tenantId, employeeId, ct.id, d.year)
        );
      }
    }
  }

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

  const summary = await getEmployeeLeaveSummary(
    c.env.DB,
    tenantId,
    employeeId,
    d.year,
    policy,
    customTypes
  );
  return c.json({ balance: { ...summary, emp_code: emp.emp_code, name: emp.name } });
});

adminLeaveRoutes.post('/credit-monthly', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const [policy, customTypes] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listCustomLeaveTypes(c.env.DB, tenantId, true),
  ]);

  const hasMonthly =
    policy.el_credit_mode === 'monthly' ||
    policy.cl_credit_mode === 'monthly' ||
    policy.ml_credit_mode === 'monthly' ||
    policy.menstrual_leave_enabled === 1 ||
    customTypes.some((ct) => ct.credit_mode === 'monthly');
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

  const [policy, customTypes] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listCustomLeaveTypes(c.env.DB, tenantId, false),
  ]);
  const summary = await getEmployeeLeaveSummary(
    c.env.DB,
    tenantId,
    reqRow.employee_id,
    reqRow.year,
    policy,
    customTypes
  );
  const typeSummary = getSummaryForLeaveType(summary, reqRow.leave_type);
  const typeShort = getLeaveTypeShortLabel(reqRow.leave_type, policy, customTypes);
  const typeFull = getLeaveTypeFullLabel(reqRow.leave_type, policy, customTypes);
  if (!typeSummary || typeSummary.remaining < reqRow.days_count) {
    return c.json(
      {
        error: `Insufficient ${typeShort} balance (remaining: ${typeSummary?.remaining ?? 0}, requested: ${reqRow.days_count})`,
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
    reason: comment || `Approved ${typeFull} (${reqRow.from_date} to ${reqRow.to_date})`,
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

adminLeaveRoutes.post('/requests/:id/cancel', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const parsed = approveSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid cancellation payload', details: parsed.error.flatten() }, 400);
  }

  const reqRow = await c.env.DB.prepare(
    'SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<LeaveRequest>();
  if (!reqRow) return c.json({ error: 'Leave request not found' }, 404);
  if (reqRow.status !== 'approved') {
    return c.json(
      { error: `Only approved leave requests can be cancelled here (current: ${reqRow.status})` },
      400
    );
  }

  const [policy, customTypes, shiftInfo] = await Promise.all([
    getLeavePolicy(c.env.DB, tenantId),
    listCustomLeaveTypes(c.env.DB, tenantId, false),
    getEmployeeShiftStartMap(c.env.DB, tenantId),
  ]);
  const shiftStartTime =
    shiftInfo.byEmployeeId.get(reqRow.employee_id) ?? shiftInfo.defaultStartTime;
  const nowIso = new Date().toISOString();
  const cancelCheck = canAdminCancelApprovedLeave({
    fromDate: reqRow.from_date,
    shiftStartTime,
    timeZone: session.timezone,
    nowIso,
  });

  if (!cancelCheck.canCancel) {
    return c.json(
      {
        error: `Approved leave cannot be cancelled after shift start (${cancelCheck.shiftStartTime} on ${reqRow.from_date})`,
      },
      400
    );
  }

  const comment = parsed.data.review_comment?.trim() || null;
  const nextComment = comment
    ? comment
    : reqRow.review_comment
      ? `${reqRow.review_comment} · Cancelled by Admin`
      : 'Cancelled by Admin';

  await c.env.DB.prepare(
    `UPDATE leave_requests
     SET status = 'cancelled', review_comment = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(nextComment, session.sub, nowIso, nowIso, id, tenantId)
    .run();

  const updatedBalance = await getEmployeeLeaveSummary(
    c.env.DB,
    tenantId,
    reqRow.employee_id,
    reqRow.year,
    policy,
    customTypes
  );

  const typeFull = getLeaveTypeFullLabel(reqRow.leave_type, policy, customTypes);
  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    employeeId: reqRow.employee_id,
    action: 'leave_approved_cancelled',
    oldValue: {
      status: reqRow.status,
      leave_type: reqRow.leave_type,
      from_date: reqRow.from_date,
      to_date: reqRow.to_date,
      days_count: reqRow.days_count,
    },
    newValue: {
      status: 'cancelled',
      credited_back_days: reqRow.days_count,
      shift_start_time: cancelCheck.shiftStartTime,
      review_comment: nextComment,
    },
    reason:
      comment ||
      `Admin cancelled approved ${typeFull} (${reqRow.from_date} to ${reqRow.to_date}) before shift start; credited back ${reqRow.days_count} day(s)`,
  });

  const updated = await c.env.DB.prepare(
    `SELECT r.*,
            COALESCE(adm.name, sa.name) as reviewed_by_name
     FROM leave_requests r
     LEFT JOIN admins adm ON adm.id = r.reviewed_by AND adm.tenant_id = r.tenant_id
     LEFT JOIN superadmins sa ON sa.id = r.reviewed_by
     WHERE r.id = ? AND r.tenant_id = ?`
  )
    .bind(id, tenantId)
    .first<LeaveRequest>();

  return c.json({
    request: updated,
    credited_back_days: reqRow.days_count,
    balance: updatedBalance,
  });
});

const bulkDeleteRequestsSchema = z.object({
  request_ids: z.array(z.string().min(1)).min(1).max(300),
});

const ARCHIVED_USED_COL_MAP: Record<BuiltinLeaveType, string> = {
  el: 'el_archived_used',
  cl: 'cl_archived_used',
  ml: 'ml_archived_used',
  menstrual: 'menstrual_archived_used',
};

adminLeaveRoutes.post('/requests/bulk-delete', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = bulkDeleteRequestsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid bulk delete payload', details: parsed.error.flatten() }, 400);
  }

  const uniqueIds = Array.from(new Set(parsed.data.request_ids));
  const existingRows: LeaveRequest[] = [];
  for (let i = 0; i < uniqueIds.length; i += 80) {
    const chunk = uniqueIds.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await c.env.DB.prepare(
      `SELECT * FROM leave_requests WHERE tenant_id = ? AND id IN (${placeholders})`
    )
      .bind(tenantId, ...chunk)
      .all<LeaveRequest>();
    existingRows.push(...res.results);
  }

  if (existingRows.length === 0) {
    return c.json({ error: 'No matching leave requests found' }, 404);
  }

  const pendingRows = existingRows.filter((r) => r.status === 'pending');
  const deletableRows = existingRows.filter((r) => r.status !== 'pending');
  if (deletableRows.length === 0) {
    return c.json(
      { error: 'Pending leave requests cannot be deleted. Approve or reject them first.' },
      400
    );
  }

  const now = new Date().toISOString();
  const approvedRows = deletableRows.filter((r) => r.status === 'approved');
  const rejectedCount = deletableRows.filter((r) => r.status === 'rejected').length;
  const cancelledCount = deletableRows.filter((r) => r.status === 'cancelled').length;

  const batchStmts: D1PreparedStatement[] = [];
  const preservedDaysByType: Record<string, number> = {};

  if (approvedRows.length > 0) {
    const [policy, customTypes] = await Promise.all([
      getLeavePolicy(c.env.DB, tenantId),
      listCustomLeaveTypes(c.env.DB, tenantId, false),
    ]);
    const customTypeByCode = new Map(customTypes.map((ct) => [ct.code, ct]));

    const builtinPairs = new Map<string, { employeeId: string; year: number }>();
    const builtinAgg = new Map<
      string,
      { employeeId: string; year: number; type: BuiltinLeaveType; days: number }
    >();
    const customNeeded = new Map<
      string,
      { employeeId: string; year: number; types: Map<string, CustomLeaveType> }
    >();
    const customAgg = new Map<
      string,
      { employeeId: string; year: number; customTypeId: string; days: number }
    >();

    for (const r of approvedRows) {
      const days = roundLeaveDays(r.days_count);
      if (days <= 0) continue;
      preservedDaysByType[r.leave_type] = roundLeaveDays(
        (preservedDaysByType[r.leave_type] ?? 0) + days
      );

      if (isBuiltinLeaveType(r.leave_type)) {
        const pairKey = `${r.employee_id}|${r.year}`;
        if (!builtinPairs.has(pairKey)) {
          builtinPairs.set(pairKey, { employeeId: r.employee_id, year: r.year });
        }
        const aggKey = `${pairKey}|${r.leave_type}`;
        const existing = builtinAgg.get(aggKey);
        if (existing) {
          existing.days = roundLeaveDays(existing.days + days);
        } else {
          builtinAgg.set(aggKey, {
            employeeId: r.employee_id,
            year: r.year,
            type: r.leave_type as BuiltinLeaveType,
            days,
          });
        }
      } else {
        const ct = customTypeByCode.get(r.leave_type);
        if (ct) {
          const pairKey = `${r.employee_id}|${r.year}`;
          let needEntry = customNeeded.get(pairKey);
          if (!needEntry) {
            needEntry = { employeeId: r.employee_id, year: r.year, types: new Map() };
            customNeeded.set(pairKey, needEntry);
          }
          needEntry.types.set(ct.id, ct);

          const aggKey = `${pairKey}|${ct.id}`;
          const existing = customAgg.get(aggKey);
          if (existing) {
            existing.days = roundLeaveDays(existing.days + days);
          } else {
            customAgg.set(aggKey, {
              employeeId: r.employee_id,
              year: r.year,
              customTypeId: ct.id,
              days,
            });
          }
        }
      }
    }

    for (const pair of builtinPairs.values()) {
      await ensureEmployeeBalanceRow(c.env.DB, tenantId, pair.employeeId, pair.year, policy);
    }
    for (const need of customNeeded.values()) {
      await ensureEmployeeCustomBalances(
        c.env.DB,
        tenantId,
        need.employeeId,
        need.year,
        Array.from(need.types.values())
      );
    }

    for (const item of builtinAgg.values()) {
      const col = ARCHIVED_USED_COL_MAP[item.type];
      batchStmts.push(
        c.env.DB.prepare(
          `UPDATE employee_leave_balances
           SET ${col} = ROUND(COALESCE(${col}, 0) + ?, 2), updated_at = ?
           WHERE tenant_id = ? AND employee_id = ? AND year = ?`
        ).bind(item.days, now, tenantId, item.employeeId, item.year)
      );
    }

    for (const item of customAgg.values()) {
      batchStmts.push(
        c.env.DB.prepare(
          `UPDATE employee_custom_leave_balances
           SET archived_used = ROUND(COALESCE(archived_used, 0) + ?, 2), updated_at = ?
           WHERE tenant_id = ? AND employee_id = ? AND leave_type_id = ? AND year = ?`
        ).bind(item.days, now, tenantId, item.employeeId, item.customTypeId, item.year)
      );
    }
  }

  const deleteIds = deletableRows.map((r) => r.id);
  for (let i = 0; i < deleteIds.length; i += 80) {
    const chunk = deleteIds.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(', ');
    batchStmts.push(
      c.env.DB.prepare(
        `DELETE FROM leave_requests WHERE tenant_id = ? AND id IN (${placeholders})`
      ).bind(tenantId, ...chunk)
    );
  }

  await c.env.DB.batch(batchStmts);

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'leave_requests_bulk_deleted',
    newValue: {
      deleted_count: deletableRows.length,
      skipped_pending_count: pendingRows.length,
      approved_count: approvedRows.length,
      rejected_count: rejectedCount,
      cancelled_count: cancelledCount,
      preserved_days_by_type: preservedDaysByType,
    },
    reason: `Admin deleted ${deletableRows.length} completed leave request record(s) (balances preserved)`,
  });

  return c.json({
    ok: true,
    deleted_count: deletableRows.length,
    skipped_pending_count: pendingRows.length,
    approved_count: approvedRows.length,
    rejected_count: rejectedCount,
    cancelled_count: cancelledCount,
  });
});

export default adminLeaveRoutes;

