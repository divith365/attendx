import type { Punch, Shift, TenantSettings } from '@attendance/shared';
import { DEFAULT_SETTINGS, getLocalParts } from '@attendance/shared';

export async function getTenantSettings(
  db: D1Database,
  tenantId: string
): Promise<TenantSettings> {
  const row = await db
    .prepare('SELECT * FROM settings WHERE tenant_id = ?')
    .bind(tenantId)
    .first<TenantSettings>();

  if (row) return row;

  return {
    tenant_id: tenantId,
    ...DEFAULT_SETTINGS,
    updated_at: new Date().toISOString(),
  };
}

export async function findOpenPunchIn(
  db: D1Database,
  tenantId: string,
  employeeId: string
): Promise<Punch | null> {
  const latest = await db
    .prepare(
      `SELECT * FROM punches
       WHERE tenant_id = ? AND employee_id = ? AND status != 'rejected'
       ORDER BY effective_time DESC, created_at DESC
       LIMIT 1`
    )
    .bind(tenantId, employeeId)
    .first<Punch>();

  if (!latest) return null;
  if (latest.type !== 'in') return null;

  const flagList = (latest.flags ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (flagList.includes('missed_out')) {
    return null;
  }

  return latest;
}

export async function getEmployeeShift(
  db: D1Database,
  tenantId: string,
  shiftId: string | null
): Promise<Shift | null> {
  if (!shiftId) return null;
  return db
    .prepare('SELECT * FROM shifts WHERE id = ? AND tenant_id = ?')
    .bind(shiftId, tenantId)
    .first<Shift>();
}

export function appendFlag(existingFlags: string | null, flag: string): string {
  const parts = (existingFlags ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.includes(flag)) {
    parts.push(flag);
  }
  return parts.join(',');
}

/**
 * Checks whether a punch list already contains at least one non-rejected IN and
 * one non-rejected OUT for the employee on today's local date in the tenant timezone.
 */
export function hasCompletedDailyAttendanceFromRows(
  rows: Array<Pick<Punch, 'type' | 'status' | 'effective_time'>>,
  timeZone: string,
  referenceTimeIso: string = new Date().toISOString()
): boolean {
  const todayLocal = getLocalParts(referenceTimeIso, timeZone).dateStr;
  let hasIn = false;
  let hasOut = false;
  for (const r of rows) {
    if (r.status === 'rejected') continue;
    if (getLocalParts(r.effective_time, timeZone).dateStr !== todayLocal) continue;
    if (r.type === 'in') hasIn = true;
    if (r.type === 'out') hasOut = true;
    if (hasIn && hasOut) return true;
  }
  return false;
}

export async function hasCompletedDailyAttendance(
  db: D1Database,
  tenantId: string,
  employeeId: string,
  timeZone: string,
  referenceTimeIso: string = new Date().toISOString()
): Promise<boolean> {
  const rows = await db
    .prepare(
      `SELECT type, status, effective_time
       FROM punches
       WHERE tenant_id = ? AND employee_id = ? AND status != 'rejected'
       ORDER BY effective_time DESC, created_at DESC
       LIMIT 20`
    )
    .bind(tenantId, employeeId)
    .all<Pick<Punch, 'type' | 'status' | 'effective_time'>>();

  return hasCompletedDailyAttendanceFromRows(rows.results, timeZone, referenceTimeIso);
}
