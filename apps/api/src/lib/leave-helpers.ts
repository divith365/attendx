import {
  canAdminCancelApprovedLeave,
  DEFAULT_LEAVE_POLICY,
  DEFAULT_TIMEZONE,
  expandApprovedLeaveWorkingDates,
  formatIsoDateToDDMMYYYY,
  getLeaveTypeFullLabel,
  getLeaveTypeShortLabel,
  getLocalParts,
  isBuiltinLeaveType,
  localDateTimeToUtcIso,
  roundLeaveDays,
  type ApprovedLeaveAttendanceEntry,
  type BuiltinLeaveType,
  type CustomLeaveType,
  type EmployeeGender,
  type EmployeeLeaveBalanceRow,
  type EmployeeLeaveBalanceSummary,
  type LeavePolicy,
  type LeaveRequest,
  type LeaveTypeBalanceSummary,
  type MandatoryHoliday,
} from '@attendance/shared';
import { writeAuditLog } from './audit.js';
import { getTenantSettings } from './punch-helpers.js';

interface EmployeeCustomBalanceRow {
  id: string;
  tenant_id: string;
  employee_id: string;
  leave_type_id: string;
  year: number;
  allocated: number;
  monthly_rate: number | null;
  archived_used?: number;
  last_credited_ym: string | null;
  updated_at: string;
}

export async function getLeavePolicy(db: D1Database, tenantId: string): Promise<LeavePolicy> {
  const row = await db
    .prepare('SELECT * FROM leave_policies WHERE tenant_id = ?')
    .bind(tenantId)
    .first<LeavePolicy>();

  if (row) return row;

  return {
    tenant_id: tenantId,
    ...DEFAULT_LEAVE_POLICY,
    last_monthly_credit_ym: null,
    updated_at: new Date().toISOString(),
  };
}

export async function listCustomLeaveTypes(
  db: D1Database,
  tenantId: string,
  activeOnly = true
): Promise<CustomLeaveType[]> {
  const sql = activeOnly
    ? 'SELECT * FROM custom_leave_types WHERE tenant_id = ? AND is_active = 1 ORDER BY sort_order ASC, created_at ASC'
    : 'SELECT * FROM custom_leave_types WHERE tenant_id = ? ORDER BY is_active DESC, sort_order ASC, created_at ASC';
  const res = await db.prepare(sql).bind(tenantId).all<CustomLeaveType>();
  return res.results;
}

export async function listMandatoryHolidays(
  db: D1Database,
  tenantId: string,
  year?: number
): Promise<MandatoryHoliday[]> {
  if (year !== undefined) {
    const res = await db
      .prepare(
        'SELECT * FROM mandatory_holidays WHERE tenant_id = ? AND year = ? ORDER BY holiday_date ASC'
      )
      .bind(tenantId, year)
      .all<MandatoryHoliday>();
    return res.results;
  }

  const res = await db
    .prepare('SELECT * FROM mandatory_holidays WHERE tenant_id = ? ORDER BY holiday_date ASC')
    .bind(tenantId)
    .all<MandatoryHoliday>();
  return res.results;
}

function initialAllocatedForPolicy(policy: LeavePolicy) {
  return {
    el: policy.el_credit_mode === 'annual' ? policy.el_annual_quota : 0,
    cl: policy.cl_credit_mode === 'annual' ? policy.cl_annual_quota : 0,
    ml: policy.ml_credit_mode === 'annual' ? policy.ml_annual_quota : 0,
    menstrual: 0,
  };
}

export async function ensureEmployeeBalanceRow(
  db: D1Database,
  tenantId: string,
  employeeId: string,
  year: number,
  policy: LeavePolicy
): Promise<EmployeeLeaveBalanceRow> {
  const existing = await db
    .prepare(
      'SELECT * FROM employee_leave_balances WHERE tenant_id = ? AND employee_id = ? AND year = ?'
    )
    .bind(tenantId, employeeId, year)
    .first<EmployeeLeaveBalanceRow>();

  if (existing) return existing;

  const prevYear = await db
    .prepare(
      `SELECT el_monthly_rate, cl_monthly_rate, ml_monthly_rate, menstrual_monthly_rate
       FROM employee_leave_balances
       WHERE tenant_id = ? AND employee_id = ? AND year = ?`
    )
    .bind(tenantId, employeeId, year - 1)
    .first<
      Pick<
        EmployeeLeaveBalanceRow,
        'el_monthly_rate' | 'cl_monthly_rate' | 'ml_monthly_rate' | 'menstrual_monthly_rate'
      >
    >();

  const init = initialAllocatedForPolicy(policy);
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO employee_leave_balances (
         id, tenant_id, employee_id, year,
         el_allocated, cl_allocated, ml_allocated, menstrual_allocated,
         el_monthly_rate, cl_monthly_rate, ml_monthly_rate, menstrual_monthly_rate,
         last_credited_ym, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT(tenant_id, employee_id, year) DO NOTHING`
    )
    .bind(
      crypto.randomUUID(),
      tenantId,
      employeeId,
      year,
      init.el,
      init.cl,
      init.ml,
      init.menstrual,
      prevYear?.el_monthly_rate ?? null,
      prevYear?.cl_monthly_rate ?? null,
      prevYear?.ml_monthly_rate ?? null,
      prevYear?.menstrual_monthly_rate ?? null,
      now
    )
    .run();

  const created = await db
    .prepare(
      'SELECT * FROM employee_leave_balances WHERE tenant_id = ? AND employee_id = ? AND year = ?'
    )
    .bind(tenantId, employeeId, year)
    .first<EmployeeLeaveBalanceRow>();

  return created!;
}

export async function ensureEmployeeCustomBalances(
  db: D1Database,
  tenantId: string,
  employeeId: string,
  year: number,
  customTypes: CustomLeaveType[]
): Promise<EmployeeCustomBalanceRow[]> {
  if (customTypes.length === 0) return [];

  const existingRes = await db
    .prepare(
      `SELECT * FROM employee_custom_leave_balances
       WHERE tenant_id = ? AND employee_id = ? AND year = ?`
    )
    .bind(tenantId, employeeId, year)
    .all<EmployeeCustomBalanceRow>();

  const existingIds = new Set(existingRes.results.map((r) => r.leave_type_id));
  const missingTypes = customTypes.filter((t) => !existingIds.has(t.id));
  if (missingTypes.length === 0) return existingRes.results;

  const prevRatesRes = await db
    .prepare(
      `SELECT leave_type_id, monthly_rate
       FROM employee_custom_leave_balances
       WHERE tenant_id = ? AND employee_id = ? AND year = ?`
    )
    .bind(tenantId, employeeId, year - 1)
    .all<{ leave_type_id: string; monthly_rate: number | null }>();
  const prevRateMap = new Map(prevRatesRes.results.map((r) => [r.leave_type_id, r.monthly_rate]));

  const now = new Date().toISOString();
  const stmts = missingTypes.map((ct) =>
    db
      .prepare(
        `INSERT INTO employee_custom_leave_balances (
           id, tenant_id, employee_id, leave_type_id, year,
           allocated, monthly_rate, last_credited_ym, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
         ON CONFLICT(tenant_id, employee_id, leave_type_id, year) DO NOTHING`
      )
      .bind(
        crypto.randomUUID(),
        tenantId,
        employeeId,
        ct.id,
        year,
        ct.credit_mode === 'annual' ? ct.annual_quota : 0,
        prevRateMap.get(ct.id) ?? null,
        now
      )
  );
  await db.batch(stmts);

  const reloaded = await db
    .prepare(
      `SELECT * FROM employee_custom_leave_balances
       WHERE tenant_id = ? AND employee_id = ? AND year = ?`
    )
    .bind(tenantId, employeeId, year)
    .all<EmployeeCustomBalanceRow>();
  return reloaded.results;
}

function buildTypeSummary(
  allocated: number,
  used: number,
  pending: number,
  monthlyRate: number | null
): LeaveTypeBalanceSummary {
  const alloc = roundLeaveDays(allocated);
  const usedRounded = roundLeaveDays(used);
  const pendingRounded = roundLeaveDays(pending);
  const remaining = roundLeaveDays(alloc - usedRounded);
  const available = roundLeaveDays(Math.max(0, alloc - usedRounded - pendingRounded));
  return {
    allocated: alloc,
    used: usedRounded,
    pending: pendingRounded,
    remaining,
    available,
    monthly_rate: monthlyRate,
  };
}

function emptyUsageMap(): Record<string, { approved: number; pending: number }> {
  return {
    el: { approved: 0, pending: 0 },
    cl: { approved: 0, pending: 0 },
    ml: { approved: 0, pending: 0 },
    menstrual: { approved: 0, pending: 0 },
  };
}

export async function getEmployeeLeaveSummary(
  db: D1Database,
  tenantId: string,
  employeeId: string,
  year: number,
  policy: LeavePolicy,
  preloadedCustomTypes?: CustomLeaveType[]
): Promise<EmployeeLeaveBalanceSummary> {
  const customTypes = preloadedCustomTypes ?? (await listCustomLeaveTypes(db, tenantId, false));

  const [empRow, balanceRow, customRows, usageRes] = await Promise.all([
    db
      .prepare('SELECT gender FROM employees WHERE id = ? AND tenant_id = ?')
      .bind(employeeId, tenantId)
      .first<{ gender: EmployeeGender | null }>(),
    ensureEmployeeBalanceRow(db, tenantId, employeeId, year, policy),
    ensureEmployeeCustomBalances(db, tenantId, employeeId, year, customTypes),
    db
      .prepare(
        `SELECT leave_type, status, COALESCE(SUM(days_count), 0) as total_days
         FROM leave_requests
         WHERE tenant_id = ? AND employee_id = ? AND year = ? AND status IN ('approved', 'pending')
         GROUP BY leave_type, status`
      )
      .bind(tenantId, employeeId, year)
      .all<{ leave_type: string; status: 'approved' | 'pending'; total_days: number }>(),
  ]);

  const totals = emptyUsageMap();
  for (const r of usageRes.results) {
    if (!totals[r.leave_type]) {
      totals[r.leave_type] = { approved: 0, pending: 0 };
    }
    totals[r.leave_type][r.status] = r.total_days ?? 0;
  }

  const customRowByTypeId = new Map(customRows.map((row) => [row.leave_type_id, row]));
  const custom: Record<string, LeaveTypeBalanceSummary> = {};
  for (const ct of customTypes) {
    const bal = customRowByTypeId.get(ct.id);
    const usage = totals[ct.code] ?? { approved: 0, pending: 0 };
    custom[ct.code] = buildTypeSummary(
      bal?.allocated ?? 0,
      usage.approved + (bal?.archived_used ?? 0),
      usage.pending,
      bal?.monthly_rate ?? null
    );
  }

  return {
    employee_id: employeeId,
    gender: empRow?.gender ?? null,
    year,
    el: buildTypeSummary(
      balanceRow.el_allocated,
      totals.el.approved + (balanceRow.el_archived_used ?? 0),
      totals.el.pending,
      balanceRow.el_monthly_rate
    ),
    cl: buildTypeSummary(
      balanceRow.cl_allocated,
      totals.cl.approved + (balanceRow.cl_archived_used ?? 0),
      totals.cl.pending,
      balanceRow.cl_monthly_rate
    ),
    ml: buildTypeSummary(
      balanceRow.ml_allocated,
      totals.ml.approved + (balanceRow.ml_archived_used ?? 0),
      totals.ml.pending,
      balanceRow.ml_monthly_rate
    ),
    menstrual: buildTypeSummary(
      balanceRow.menstrual_allocated ?? 0,
      totals.menstrual.approved + (balanceRow.menstrual_archived_used ?? 0),
      totals.menstrual.pending,
      balanceRow.menstrual_monthly_rate ?? null
    ),
    custom,
    last_credited_ym: balanceRow.last_credited_ym,
  };
}

export async function getTenantLeaveSummaries(
  db: D1Database,
  tenantId: string,
  year: number,
  policy: LeavePolicy,
  preloadedCustomTypes?: CustomLeaveType[]
): Promise<EmployeeLeaveBalanceSummary[]> {
  const customTypes = preloadedCustomTypes ?? (await listCustomLeaveTypes(db, tenantId, false));

  const [
    employeesRes,
    balancesRes,
    prevRatesRes,
    customBalancesRes,
    prevCustomRatesRes,
    usageRes,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT id, emp_code, name, gender
         FROM employees
         WHERE tenant_id = ? AND active = 1
         ORDER BY emp_code ASC`
      )
      .bind(tenantId)
      .all<{ id: string; emp_code: string; name: string; gender: EmployeeGender | null }>(),
    db
      .prepare('SELECT * FROM employee_leave_balances WHERE tenant_id = ? AND year = ?')
      .bind(tenantId, year)
      .all<EmployeeLeaveBalanceRow>(),
    db
      .prepare(
        `SELECT employee_id, el_monthly_rate, cl_monthly_rate, ml_monthly_rate, menstrual_monthly_rate
         FROM employee_leave_balances
         WHERE tenant_id = ? AND year = ?`
      )
      .bind(tenantId, year - 1)
      .all<
        Pick<
          EmployeeLeaveBalanceRow,
          | 'employee_id'
          | 'el_monthly_rate'
          | 'cl_monthly_rate'
          | 'ml_monthly_rate'
          | 'menstrual_monthly_rate'
        >
      >(),
    customTypes.length > 0
      ? db
          .prepare('SELECT * FROM employee_custom_leave_balances WHERE tenant_id = ? AND year = ?')
          .bind(tenantId, year)
          .all<EmployeeCustomBalanceRow>()
      : Promise.resolve({ results: [] as EmployeeCustomBalanceRow[] }),
    customTypes.length > 0
      ? db
          .prepare(
            `SELECT employee_id, leave_type_id, monthly_rate
             FROM employee_custom_leave_balances
             WHERE tenant_id = ? AND year = ?`
          )
          .bind(tenantId, year - 1)
          .all<{ employee_id: string; leave_type_id: string; monthly_rate: number | null }>()
      : Promise.resolve({
          results: [] as Array<{
            employee_id: string;
            leave_type_id: string;
            monthly_rate: number | null;
          }>,
        }),
    db
      .prepare(
        `SELECT employee_id, leave_type, status, COALESCE(SUM(days_count), 0) as total_days
         FROM leave_requests
         WHERE tenant_id = ? AND year = ? AND status IN ('approved', 'pending')
         GROUP BY employee_id, leave_type, status`
      )
      .bind(tenantId, year)
      .all<{
        employee_id: string;
        leave_type: string;
        status: 'approved' | 'pending';
        total_days: number;
      }>(),
  ]);

  const balanceMap = new Map(balancesRes.results.map((b) => [b.employee_id, b]));
  const prevRateMap = new Map(prevRatesRes.results.map((r) => [r.employee_id, r]));
  const missingEmployees = employeesRes.results.filter((e) => !balanceMap.has(e.id));

  const initStmts: D1PreparedStatement[] = [];
  const now = new Date().toISOString();

  if (missingEmployees.length > 0) {
    const init = initialAllocatedForPolicy(policy);
    for (const emp of missingEmployees) {
      const prev = prevRateMap.get(emp.id);
      const newRow: EmployeeLeaveBalanceRow = {
        id: crypto.randomUUID(),
        tenant_id: tenantId,
        employee_id: emp.id,
        year,
        el_allocated: init.el,
        cl_allocated: init.cl,
        ml_allocated: init.ml,
        menstrual_allocated: init.menstrual,
        el_monthly_rate: prev?.el_monthly_rate ?? null,
        cl_monthly_rate: prev?.cl_monthly_rate ?? null,
        ml_monthly_rate: prev?.ml_monthly_rate ?? null,
        menstrual_monthly_rate: prev?.menstrual_monthly_rate ?? null,
        last_credited_ym: null,
        updated_at: now,
      };
      balanceMap.set(emp.id, newRow);
      initStmts.push(
        db
          .prepare(
            `INSERT INTO employee_leave_balances (
               id, tenant_id, employee_id, year,
               el_allocated, cl_allocated, ml_allocated, menstrual_allocated,
               el_monthly_rate, cl_monthly_rate, ml_monthly_rate, menstrual_monthly_rate,
               last_credited_ym, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
             ON CONFLICT(tenant_id, employee_id, year) DO NOTHING`
          )
          .bind(
            newRow.id,
            tenantId,
            emp.id,
            year,
            newRow.el_allocated,
            newRow.cl_allocated,
            newRow.ml_allocated,
            newRow.menstrual_allocated,
            newRow.el_monthly_rate,
            newRow.cl_monthly_rate,
            newRow.ml_monthly_rate,
            newRow.menstrual_monthly_rate,
            now
          )
      );
    }
  }

  // Ensure employee_custom_leave_balances rows for missing employee + custom type pairs
  const customBalMap = new Map<string, EmployeeCustomBalanceRow>();
  for (const r of customBalancesRes.results) {
    customBalMap.set(`${r.employee_id}:${r.leave_type_id}`, r);
  }
  const prevCustomRateMap = new Map<string, number | null>();
  for (const r of prevCustomRatesRes.results) {
    prevCustomRateMap.set(`${r.employee_id}:${r.leave_type_id}`, r.monthly_rate);
  }

  for (const emp of employeesRes.results) {
    for (const ct of customTypes) {
      const key = `${emp.id}:${ct.id}`;
      if (!customBalMap.has(key)) {
        const newCustomRow: EmployeeCustomBalanceRow = {
          id: crypto.randomUUID(),
          tenant_id: tenantId,
          employee_id: emp.id,
          leave_type_id: ct.id,
          year,
          allocated: ct.credit_mode === 'annual' ? ct.annual_quota : 0,
          monthly_rate: prevCustomRateMap.get(key) ?? null,
          last_credited_ym: null,
          updated_at: now,
        };
        customBalMap.set(key, newCustomRow);
        initStmts.push(
          db
            .prepare(
              `INSERT INTO employee_custom_leave_balances (
                 id, tenant_id, employee_id, leave_type_id, year,
                 allocated, monthly_rate, last_credited_ym, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
               ON CONFLICT(tenant_id, employee_id, leave_type_id, year) DO NOTHING`
            )
            .bind(
              newCustomRow.id,
              tenantId,
              emp.id,
              ct.id,
              year,
              newCustomRow.allocated,
              newCustomRow.monthly_rate,
              now
            )
        );
      }
    }
  }

  if (initStmts.length > 0) {
    await db.batch(initStmts);
  }

  const usageMap = new Map<string, Record<string, { approved: number; pending: number }>>();
  for (const r of usageRes.results) {
    let entry = usageMap.get(r.employee_id);
    if (!entry) {
      entry = emptyUsageMap();
      usageMap.set(r.employee_id, entry);
    }
    if (!entry[r.leave_type]) {
      entry[r.leave_type] = { approved: 0, pending: 0 };
    }
    entry[r.leave_type][r.status] = r.total_days ?? 0;
  }

  return employeesRes.results.map((emp) => {
    const b = balanceMap.get(emp.id)!;
    const u = usageMap.get(emp.id) ?? emptyUsageMap();
    const custom: Record<string, LeaveTypeBalanceSummary> = {};
    for (const ct of customTypes) {
      const cb = customBalMap.get(`${emp.id}:${ct.id}`);
      const cu = u[ct.code] ?? { approved: 0, pending: 0 };
      custom[ct.code] = buildTypeSummary(
        cb?.allocated ?? 0,
        cu.approved + (cb?.archived_used ?? 0),
        cu.pending,
        cb?.monthly_rate ?? null
      );
    }
    return {
      employee_id: emp.id,
      emp_code: emp.emp_code,
      name: emp.name,
      gender: emp.gender ?? null,
      year,
      el: buildTypeSummary(
        b.el_allocated,
        u.el.approved + (b.el_archived_used ?? 0),
        u.el.pending,
        b.el_monthly_rate
      ),
      cl: buildTypeSummary(
        b.cl_allocated,
        u.cl.approved + (b.cl_archived_used ?? 0),
        u.cl.pending,
        b.cl_monthly_rate
      ),
      ml: buildTypeSummary(
        b.ml_allocated,
        u.ml.approved + (b.ml_archived_used ?? 0),
        u.ml.pending,
        b.ml_monthly_rate
      ),
      menstrual: buildTypeSummary(
        b.menstrual_allocated ?? 0,
        u.menstrual.approved + (b.menstrual_archived_used ?? 0),
        u.menstrual.pending,
        b.menstrual_monthly_rate ?? null
      ),
      custom,
      last_credited_ym: b.last_credited_ym,
    };
  });
}

export function getSummaryForLeaveType(
  summary: EmployeeLeaveBalanceSummary,
  leaveTypeCode: string
): LeaveTypeBalanceSummary | undefined {
  if (isBuiltinLeaveType(leaveTypeCode)) {
    return summary[leaveTypeCode as BuiltinLeaveType];
  }
  return summary.custom?.[leaveTypeCode];
}

export async function creditMonthlyLeavesForTenant(
  db: D1Database,
  tenantId: string,
  timeZone: string = DEFAULT_TIMEZONE,
  now: Date = new Date(),
  options: {
    actorType: 'admin' | 'superadmin' | 'system';
    actorId: string;
    forceThisMonth?: boolean;
  }
): Promise<{ creditedCount: number; currentYm: string; skipped: boolean }> {
  const nowIso = now.toISOString();
  const currentYm = getLocalParts(nowIso, timeZone).dateStr.slice(0, 7);
  const year = Number(currentYm.slice(0, 4));
  const [policy, customTypes] = await Promise.all([
    getLeavePolicy(db, tenantId),
    listCustomLeaveTypes(db, tenantId, true),
  ]);

  const monthlyCustomTypes = customTypes.filter((ct) => ct.credit_mode === 'monthly');
  const hasBuiltinMonthly =
    policy.el_credit_mode === 'monthly' ||
    policy.cl_credit_mode === 'monthly' ||
    policy.ml_credit_mode === 'monthly' ||
    policy.menstrual_leave_enabled === 1;

  const hasMonthlyType = hasBuiltinMonthly || monthlyCustomTypes.length > 0;

  if (!hasMonthlyType) {
    return { creditedCount: 0, currentYm, skipped: true };
  }

  if (
    !options.forceThisMonth &&
    policy.last_monthly_credit_ym &&
    policy.last_monthly_credit_ym >= currentYm
  ) {
    return { creditedCount: 0, currentYm, skipped: true };
  }

  await getTenantLeaveSummaries(db, tenantId, year, policy, customTypes);

  const [rowsRes, customRowsRes] = await Promise.all([
    db
      .prepare(
        `SELECT b.*, e.gender as employee_gender
         FROM employee_leave_balances b
         INNER JOIN employees e ON e.id = b.employee_id AND e.tenant_id = b.tenant_id
         WHERE b.tenant_id = ? AND b.year = ? AND e.active = 1`
      )
      .bind(tenantId, year)
      .all<EmployeeLeaveBalanceRow & { employee_gender: EmployeeGender | null }>(),
    monthlyCustomTypes.length > 0
      ? db
          .prepare(
            `SELECT cb.*
             FROM employee_custom_leave_balances cb
             INNER JOIN employees e ON e.id = cb.employee_id AND e.tenant_id = cb.tenant_id
             WHERE cb.tenant_id = ? AND cb.year = ? AND e.active = 1`
          )
          .bind(tenantId, year)
          .all<EmployeeCustomBalanceRow>()
      : Promise.resolve({ results: [] as EmployeeCustomBalanceRow[] }),
  ]);

  const customRowMap = new Map<string, EmployeeCustomBalanceRow>();
  for (const r of customRowsRes.results) {
    customRowMap.set(`${r.employee_id}:${r.leave_type_id}`, r);
  }

  const stmts: D1PreparedStatement[] = [];
  const creditedEmployees = new Set<string>();

  for (const row of rowsRes.results) {
    let customCreditedForEmp = false;
    for (const ct of monthlyCustomTypes) {
      const cRow = customRowMap.get(`${row.employee_id}:${ct.id}`);
      if (!cRow) continue;
      if (cRow.last_credited_ym && cRow.last_credited_ym >= currentYm) continue;
      const addAmt = cRow.monthly_rate ?? ct.monthly_credit;
      if (addAmt <= 0) continue;
      stmts.push(
        db
          .prepare(
            `UPDATE employee_custom_leave_balances
             SET allocated = ?, last_credited_ym = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(roundLeaveDays(cRow.allocated + addAmt), currentYm, nowIso, cRow.id, tenantId)
      );
      customCreditedForEmp = true;
    }

    const builtinAlreadyCredited = Boolean(
      row.last_credited_ym && row.last_credited_ym >= currentYm
    );

    const elAdd =
      !builtinAlreadyCredited && policy.el_credit_mode === 'monthly'
        ? (row.el_monthly_rate ?? policy.el_monthly_credit)
        : 0;
    const clAdd =
      !builtinAlreadyCredited && policy.cl_credit_mode === 'monthly'
        ? (row.cl_monthly_rate ?? policy.cl_monthly_credit)
        : 0;
    const mlAdd =
      !builtinAlreadyCredited && policy.ml_credit_mode === 'monthly'
        ? (row.ml_monthly_rate ?? policy.ml_monthly_credit)
        : 0;
    const menstrualAdd =
      !builtinAlreadyCredited &&
      policy.menstrual_leave_enabled === 1 &&
      row.employee_gender === 'female'
        ? (row.menstrual_monthly_rate ?? policy.menstrual_monthly_credit)
        : 0;

    if (!builtinAlreadyCredited) {
      const nextEl = roundLeaveDays(row.el_allocated + elAdd);
      const nextCl = roundLeaveDays(row.cl_allocated + clAdd);
      const nextMl = roundLeaveDays(row.ml_allocated + mlAdd);
      const nextMenstrual = roundLeaveDays((row.menstrual_allocated ?? 0) + menstrualAdd);

      stmts.push(
        db
          .prepare(
            `UPDATE employee_leave_balances
             SET el_allocated = ?, cl_allocated = ?, ml_allocated = ?, menstrual_allocated = ?,
                 last_credited_ym = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(nextEl, nextCl, nextMl, nextMenstrual, currentYm, nowIso, row.id, tenantId)
      );
    }

    if (elAdd > 0 || clAdd > 0 || mlAdd > 0 || menstrualAdd > 0 || customCreditedForEmp) {
      creditedEmployees.add(row.employee_id);
    }
  }

  stmts.push(
    db
      .prepare(
        `INSERT INTO leave_policies (
           tenant_id, el_credit_mode, el_annual_quota, el_monthly_credit,
           cl_credit_mode, cl_annual_quota, cl_monthly_credit,
           ml_credit_mode, ml_annual_quota, ml_monthly_credit,
           menstrual_leave_enabled, menstrual_monthly_credit,
           mandatory_leave_limit, last_monthly_credit_ym, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET
           last_monthly_credit_ym = excluded.last_monthly_credit_ym,
           updated_at = excluded.updated_at`
      )
      .bind(
        tenantId,
        policy.el_credit_mode,
        policy.el_annual_quota,
        policy.el_monthly_credit,
        policy.cl_credit_mode,
        policy.cl_annual_quota,
        policy.cl_monthly_credit,
        policy.ml_credit_mode,
        policy.ml_annual_quota,
        policy.ml_monthly_credit,
        policy.menstrual_leave_enabled,
        policy.menstrual_monthly_credit,
        policy.mandatory_leave_limit,
        currentYm,
        nowIso
      )
  );

  await db.batch(stmts);

  const creditedCount = creditedEmployees.size;
  if (creditedCount > 0) {
    const creditedParts: string[] = [];
    if (policy.el_credit_mode === 'monthly') {
      creditedParts.push(`${getLeaveTypeShortLabel('el', policy)} +${policy.el_monthly_credit}`);
    }
    if (policy.cl_credit_mode === 'monthly') {
      creditedParts.push(`${getLeaveTypeShortLabel('cl', policy)} +${policy.cl_monthly_credit}`);
    }
    if (policy.ml_credit_mode === 'monthly') {
      creditedParts.push(`${getLeaveTypeShortLabel('ml', policy)} +${policy.ml_monthly_credit}`);
    }
    if (policy.menstrual_leave_enabled === 1) {
      creditedParts.push(
        `${getLeaveTypeShortLabel('menstrual', policy)} +${policy.menstrual_monthly_credit}`
      );
    }
    for (const ct of monthlyCustomTypes) {
      creditedParts.push(`${ct.short_name} +${ct.monthly_credit}`);
    }

    await writeAuditLog(db, {
      tenantId,
      actorType: options.actorType,
      actorId: options.actorId,
      action: 'leave_monthly_credit',
      newValue: { current_ym: currentYm, credited_count: creditedCount, rates: creditedParts },
      reason: `Credited monthly leave for ${currentYm} to ${creditedCount} employee(s) (${creditedParts.join(', ')})`,
    });
  }

  return { creditedCount, currentYm, skipped: false };
}

/**
 * Resolves each employee's effective shift start time (HH:mm) plus the tenant's default shift start time.
 */
export async function getEmployeeShiftStartMap(
  db: D1Database,
  tenantId: string
): Promise<{ defaultStartTime: string; byEmployeeId: Map<string, string> }> {
  const [shiftsRes, empsRes] = await Promise.all([
    db
      .prepare('SELECT id, start_time FROM shifts WHERE tenant_id = ? ORDER BY created_at ASC')
      .bind(tenantId)
      .all<{ id: string; start_time: string }>(),
    db
      .prepare('SELECT id, shift_id FROM employees WHERE tenant_id = ?')
      .bind(tenantId)
      .all<{ id: string; shift_id: string | null }>(),
  ]);

  const shiftStartById = new Map(shiftsRes.results.map((s) => [s.id, s.start_time]));
  const defaultStartTime = shiftsRes.results[0]?.start_time || '09:30';
  const byEmployeeId = new Map<string, string>();
  for (const emp of empsRes.results) {
    byEmployeeId.set(
      emp.id,
      (emp.shift_id ? shiftStartById.get(emp.shift_id) : undefined) || defaultStartTime
    );
  }
  return { defaultStartTime, byEmployeeId };
}

/**
 * Expands approved leave requests overlapping [fromYmd, toYmd] into per-working-day attendance entries
 * (excluding weekly off days and mandatory holidays).
 */
export async function listApprovedLeaveAttendanceEntries(params: {
  db: D1Database;
  tenantId: string;
  timeZone: string;
  fromYmd: string;
  toYmd: string;
  employeeId?: string;
  order?: 'asc' | 'desc';
  includeCancelEligibility?: boolean;
}): Promise<ApprovedLeaveAttendanceEntry[]> {
  const {
    db,
    tenantId,
    timeZone = DEFAULT_TIMEZONE,
    fromYmd,
    toYmd,
    employeeId,
    order = 'desc',
    includeCancelEligibility = false,
  } = params;

  const settings = await getTenantSettings(db, tenantId);
  if (settings.sa_leave_control !== 1) return [];

  const reqWhere = [
    'r.tenant_id = ?',
    "r.status = 'approved'",
    'r.from_date <= ?',
    'r.to_date >= ?',
  ];
  const reqParams: unknown[] = [tenantId, toYmd, fromYmd];
  if (employeeId) {
    reqWhere.push('r.employee_id = ?');
    reqParams.push(employeeId);
  }

  const fromYear = Number(fromYmd.slice(0, 4));
  const toYear = Number(toYmd.slice(0, 4));

  const [policy, customTypes, holidaysRes, reqsRes, shiftInfo] = await Promise.all([
    getLeavePolicy(db, tenantId),
    listCustomLeaveTypes(db, tenantId, false),
    db
      .prepare(
        'SELECT holiday_date FROM mandatory_holidays WHERE tenant_id = ? AND year >= ? AND year <= ?'
      )
      .bind(tenantId, fromYear, toYear)
      .all<{ holiday_date: string }>(),
    db
      .prepare(
        `SELECT r.*,
                e.name as employee_name,
                e.emp_code as emp_code,
                e.phone as employee_phone,
                COALESCE(adm.name, sa.name) as reviewed_by_name
         FROM leave_requests r
         INNER JOIN employees e ON e.id = r.employee_id AND e.tenant_id = r.tenant_id
         LEFT JOIN admins adm ON adm.id = r.reviewed_by AND adm.tenant_id = r.tenant_id
         LEFT JOIN superadmins sa ON sa.id = r.reviewed_by
         WHERE ${reqWhere.join(' AND ')}`
      )
      .bind(...reqParams)
      .all<LeaveRequest & { employee_phone?: string }>(),
    includeCancelEligibility ? getEmployeeShiftStartMap(db, tenantId) : Promise.resolve(null),
  ]);

  if (reqsRes.results.length === 0) return [];

  const holidaySet = new Set(holidaysRes.results.map((h) => h.holiday_date));
  const nowIso = new Date().toISOString();
  const entries: ApprovedLeaveAttendanceEntry[] = [];

  for (const r of reqsRes.results) {
    const workingDates = expandApprovedLeaveWorkingDates({
      fromDate: r.from_date,
      toDate: r.to_date,
      weeklyOffCsv: settings.weekly_off_days,
      holidayDates: holidaySet,
      minDateYmd: fromYmd,
      maxDateYmd: toYmd,
    });
    if (workingDates.length === 0) continue;

    const leaveShort = getLeaveTypeShortLabel(r.leave_type, policy, customTypes);
    const leaveFull = getLeaveTypeFullLabel(r.leave_type, policy, customTypes);
    const isHalf = r.is_half_day === 1;
    const daysValue = isHalf ? 0.5 : 1;
    const shiftStart =
      shiftInfo?.byEmployeeId.get(r.employee_id) ?? shiftInfo?.defaultStartTime ?? '09:30';
    const canCancel = includeCancelEligibility
      ? canAdminCancelApprovedLeave({
          fromDate: r.from_date,
          shiftStartTime: shiftStart,
          timeZone,
          nowIso,
        }).canCancel
      : undefined;

    for (const dateYmd of workingDates) {
      entries.push({
        leave_request_id: r.id,
        employee_id: r.employee_id,
        employee_name: r.employee_name,
        emp_code: r.emp_code,
        phone: r.employee_phone,
        date_ymd: dateYmd,
        date: formatIsoDateToDDMMYYYY(dateYmd),
        sort_time_iso: localDateTimeToUtcIso(dateYmd, '09:00', timeZone),
        leave_type: r.leave_type,
        leave_short: leaveShort,
        leave_full: leaveFull,
        is_half_day: isHalf,
        half_day_session: r.half_day_session,
        days_value: daysValue,
        apply_comment: r.apply_comment,
        review_comment: r.review_comment,
        reviewed_at: r.reviewed_at,
        reviewed_by_name: r.reviewed_by_name ?? null,
        can_admin_cancel: canCancel,
      });
    }
  }

  entries.sort((a, b) => {
    const dCmp =
      order === 'desc'
        ? b.date_ymd.localeCompare(a.date_ymd)
        : a.date_ymd.localeCompare(b.date_ymd);
    if (dCmp !== 0) return dCmp;
    return (a.employee_name ?? '').localeCompare(b.employee_name ?? '');
  });

  return entries;
}

