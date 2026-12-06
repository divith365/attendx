import type { UserRole } from '@attendance/shared';

export interface AuditEntryInput {
  tenantId: string | null;
  actorType: UserRole | 'system';
  actorId: string;
  action: string;
  punchId?: string | null;
  employeeId?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  reason?: string | null;
}

export async function writeAuditLog(db: D1Database, entry: AuditEntryInput): Promise<void> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const oldVal =
    entry.oldValue === undefined || entry.oldValue === null
      ? null
      : typeof entry.oldValue === 'string'
        ? entry.oldValue
        : JSON.stringify(entry.oldValue);
  const newVal =
    entry.newValue === undefined || entry.newValue === null
      ? null
      : typeof entry.newValue === 'string'
        ? entry.newValue
        : JSON.stringify(entry.newValue);

  await db
    .prepare(
      `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, punch_id, employee_id, old_value, new_value, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      entry.tenantId,
      entry.actorType,
      entry.actorId,
      entry.action,
      entry.punchId ?? null,
      entry.employeeId ?? null,
      oldVal,
      newVal,
      entry.reason ?? null,
      now
    )
    .run();
}
