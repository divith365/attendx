import {
  DEFAULT_LEAVE_POLICY,
  DEFAULT_TIMEZONE,
  getLocalParts,
  roundLeaveDays,
  type EmployeeGender,
  type EmployeeLeaveBalanceRow,
  type EmployeeLeaveBalanceSummary,
  type LeavePolicy,
  type LeaveType,
  type LeaveTypeBalanceSummary,
  type MandatoryHoliday,
} from '@attendance/shared';
import { writeAuditLog } from './audit.js';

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

function emptyUsageMap() {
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
  policy: LeavePolicy
): Promise<EmployeeLeaveBalanceSummary> {
  const [empRow, balanceRow, usageRes] = await Promise.all([
    db
      .prepare('SELECT gender FROM employees WHERE id = ? AND tenant_id = ?')
      .bind(employeeId, tenantId)
      .first<{ gender: EmployeeGender | null }>(),
    ensureEmployeeBalanceRow(db, tenantId, employeeId, year, policy),
    db
      .prepare(
        `SELECT leave_type, status, COALESCE(SUM(days_count), 0) as total_days
         FROM leave_requests
         WHERE tenant_id = ? AND employee_id = ? AND year = ? AND status IN ('approved', 'pending')
         GROUP BY leave_type, status`
      )
      .bind(tenantId, employeeId, year)
      .all<{ leave_type: LeaveType; status: 'approved' | 'pending'; total_days: number }>(),
  ]);

  const totals = emptyUsageMap();
  for (const r of usageRes.results) {
    totals[r.leave_type][r.status] = r.total_days ?? 0;
  }

  return {
    employee_id: employeeId,
    gender: empRow?.gender ?? null,
    year,
    el: buildTypeSummary(
      balanceRow.el_allocated,
      totals.el.approved,
      totals.el.pending,
      balanceRow.el_monthly_rate
    ),
    cl: buildTypeSummary(
      balanceRow.cl_allocated,
      totals.cl.approved,
      totals.cl.pending,
      balanceRow.cl_monthly_rate
    ),
    ml: buildTypeSummary(
      balanceRow.ml_allocated,
      totals.ml.approved,
      totals.ml.pending,
      balanceRow.ml_monthly_rate
    ),
    menstrual: buildTypeSummary(
      balanceRow.menstrual_allocated ?? 0,
      totals.menstrual.approved,
      totals.menstrual.pending,
      balanceRow.menstrual_monthly_rate ?? null
    ),
    last_credited_ym: balanceRow.last_credited_ym,
  };
}

export async function getTenantLeaveSummaries(
  db: D1Database,
  tenantId: string,
  year: number,
  policy: LeavePolicy
): Promise<EmployeeLeaveBalanceSummary[]> {
  const [employeesRes, balancesRes, prevRatesRes, usageRes] = await Promise.all([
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
        leave_type: LeaveType;
        status: 'approved' | 'pending';
        total_days: number;
      }>(),
  ]);

  const balanceMap = new Map(balancesRes.results.map((b) => [b.employee_id, b]));
  const prevRateMap = new Map(prevRatesRes.results.map((r) => [r.employee_id, r]));
  const missingEmployees = employeesRes.results.filter((e) => !balanceMap.has(e.id));

  if (missingEmployees.length > 0) {
    const init = initialAllocatedForPolicy(policy);
    const now = new Date().toISOString();
    const stmts: D1PreparedStatement[] = [];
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
      stmts.push(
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
    await db.batch(stmts);
  }

  const usageMap = new Map<string, ReturnType<typeof emptyUsageMap>>();
  for (const r of usageRes.results) {
    let entry = usageMap.get(r.employee_id);
    if (!entry) {
      entry = emptyUsageMap();
      usageMap.set(r.employee_id, entry);
    }
    entry[r.leave_type][r.status] = r.total_days ?? 0;
  }

  return employeesRes.results.map((emp) => {
    const b = balanceMap.get(emp.id)!;
    const u = usageMap.get(emp.id) ?? emptyUsageMap();
    return {
      employee_id: emp.id,
      emp_code: emp.emp_code,
      name: emp.name,
      gender: emp.gender ?? null,
      year,
      el: buildTypeSummary(b.el_allocated, u.el.approved, u.el.pending, b.el_monthly_rate),
      cl: buildTypeSummary(b.cl_allocated, u.cl.approved, u.cl.pending, b.cl_monthly_rate),
      ml: buildTypeSummary(b.ml_allocated, u.ml.approved, u.ml.pending, b.ml_monthly_rate),
      menstrual: buildTypeSummary(
        b.menstrual_allocated ?? 0,
        u.menstrual.approved,
        u.menstrual.pending,
        b.menstrual_monthly_rate ?? null
      ),
      last_credited_ym: b.last_credited_ym,
    };
  });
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
  const policy = await getLeavePolicy(db, tenantId);

  const hasMonthlyType =
    policy.el_credit_mode === 'monthly' ||
    policy.cl_credit_mode === 'monthly' ||
    policy.ml_credit_mode === 'monthly' ||
    policy.menstrual_leave_enabled === 1;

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

  await getTenantLeaveSummaries(db, tenantId, year, policy);

  const rowsRes = await db
    .prepare(
      `SELECT b.*, e.gender as employee_gender
       FROM employee_leave_balances b
       INNER JOIN employees e ON e.id = b.employee_id AND e.tenant_id = b.tenant_id
       WHERE b.tenant_id = ? AND b.year = ? AND e.active = 1`
    )
    .bind(tenantId, year)
    .all<EmployeeLeaveBalanceRow & { employee_gender: EmployeeGender | null }>();

  const stmts: D1PreparedStatement[] = [];
  let creditedCount = 0;

  for (const row of rowsRes.results) {
    if (row.last_credited_ym && row.last_credited_ym >= currentYm) {
      continue;
    }
    const elAdd =
      policy.el_credit_mode === 'monthly' ? (row.el_monthly_rate ?? policy.el_monthly_credit) : 0;
    const clAdd =
      policy.cl_credit_mode === 'monthly' ? (row.cl_monthly_rate ?? policy.cl_monthly_credit) : 0;
    const mlAdd =
      policy.ml_credit_mode === 'monthly' ? (row.ml_monthly_rate ?? policy.ml_monthly_credit) : 0;
    const menstrualAdd =
      policy.menstrual_leave_enabled === 1 && row.employee_gender === 'female'
        ? (row.menstrual_monthly_rate ?? policy.menstrual_monthly_credit)
        : 0;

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
    if (elAdd > 0 || clAdd > 0 || mlAdd > 0 || menstrualAdd > 0) {
      creditedCount++;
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

  if (creditedCount > 0) {
    const creditedParts: string[] = [];
    if (policy.el_credit_mode === 'monthly') creditedParts.push(`EL +${policy.el_monthly_credit}`);
    if (policy.cl_credit_mode === 'monthly') creditedParts.push(`CL +${policy.cl_monthly_credit}`);
    if (policy.ml_credit_mode === 'monthly') creditedParts.push(`ML +${policy.ml_monthly_credit}`);
    if (policy.menstrual_leave_enabled === 1) {
      creditedParts.push(`Menstrual (Women) +${policy.menstrual_monthly_credit}`);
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
