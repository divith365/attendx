import type { Punch, Shift, TenantSettings } from '@attendance/shared';
import { DEFAULT_SETTINGS } from '@attendance/shared';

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
