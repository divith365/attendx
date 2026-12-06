import {
  DEFAULT_SETTINGS,
  DEFAULT_TIMEZONE,
  getShiftEndIsoForPunchIn,
  type Punch,
  type Shift,
  type Tenant,
} from '@attendance/shared';
import type { Bindings } from './types.js';
import { writeAuditLog } from './lib/audit.js';
import { appendFlag } from './lib/punch-helpers.js';
import { runAllTenantsFaceRollup } from './lib/face-rollup.js';

export async function runScheduledMaintenance(
  env: Bindings,
  now: Date = new Date(),
  options: { forceRollup?: boolean } = {}
): Promise<{ flagged: number; autoClosed: number; selfiesPurged: number; rollupTenants: number }> {
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  let flagged = 0;
  let autoClosed = 0;
  let selfiesPurged = 0;
  let rollupTenants = 0;

  const tenants = await env.DB.prepare(
    "SELECT id, timezone FROM tenants WHERE status = 'active'"
  ).all<Pick<Tenant, 'id' | 'timezone'>>();

  for (const tenant of tenants.results) {
    const tz = tenant.timezone || DEFAULT_TIMEZONE;

    // 1. Timeout handling for open punch-ins
    const employees = await env.DB.prepare(
      'SELECT id, shift_id FROM employees WHERE tenant_id = ? AND active = 1'
    )
      .bind(tenant.id)
      .all<{ id: string; shift_id: string | null }>();

    const shiftsRes = await env.DB.prepare('SELECT * FROM shifts WHERE tenant_id = ?')
      .bind(tenant.id)
      .all<Shift>();
    const shiftMap = new Map(shiftsRes.results.map((s) => [s.id, s]));

    for (const emp of employees.results) {
      const latest = await env.DB.prepare(
        `SELECT * FROM punches
         WHERE tenant_id = ? AND employee_id = ? AND status != 'rejected'
         ORDER BY effective_time DESC, created_at DESC
         LIMIT 1`
      )
        .bind(tenant.id, emp.id)
        .first<Punch>();

      if (!latest || latest.type !== 'in') continue;
      const flags = (latest.flags ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (flags.includes('missed_out')) continue;

      const shift = emp.shift_id ? shiftMap.get(emp.shift_id) ?? null : null;
      const timeoutHours = shift?.timeout_hours ?? 12;
      const timeoutAction = shift?.timeout_action ?? 'flag';

      const elapsedMs = nowMs - Date.parse(latest.effective_time);
      if (elapsedMs < timeoutHours * 3_600_000) continue;

      if (timeoutAction === 'auto_close') {
        const shiftEndIso = getShiftEndIsoForPunchIn(latest.effective_time, shift, tz);
        const closeEffectiveIso =
          Date.parse(shiftEndIso) > Date.parse(latest.effective_time)
            ? shiftEndIso
            : nowIso;
        const closeId = crypto.randomUUID();

        await env.DB.prepare(
          `INSERT INTO punches (
             id, tenant_id, employee_id, type, server_time, effective_time,
             status, reason, source, flags, created_at
           ) VALUES (?, ?, ?, 'out', ?, ?, 'accepted', 'Auto-closed after timeout', 'admin', 'manual', ?)`
        )
          .bind(closeId, tenant.id, emp.id, nowIso, closeEffectiveIso, nowIso)
          .run();

        await writeAuditLog(env.DB, {
          tenantId: tenant.id,
          actorType: 'system',
          actorId: 'cron',
          action: 'timeout_auto_close',
          punchId: closeId,
          employeeId: emp.id,
          oldValue: { open_punch_id: latest.id, in_time: latest.effective_time },
          newValue: { out_punch_id: closeId, effective_time: closeEffectiveIso, flags: 'manual' },
          reason: `Auto-closed after ${timeoutHours}h timeout`,
        });
        autoClosed++;
      } else {
        const updatedFlags = appendFlag(latest.flags, 'missed_out');
        await env.DB.prepare(
          'UPDATE punches SET flags = ? WHERE id = ? AND tenant_id = ?'
        )
          .bind(updatedFlags, latest.id, tenant.id)
          .run();

        await writeAuditLog(env.DB, {
          tenantId: tenant.id,
          actorType: 'system',
          actorId: 'cron',
          action: 'timeout_flag',
          punchId: latest.id,
          employeeId: emp.id,
          oldValue: { flags: latest.flags },
          newValue: { flags: updatedFlags },
          reason: `Flagged missed_out after ${timeoutHours}h timeout`,
        });
        flagged++;
      }
    }

    // 2. Selfie retention cleanup
    const settings = await env.DB.prepare(
      'SELECT selfie_retention_days FROM settings WHERE tenant_id = ?'
    )
      .bind(tenant.id)
      .first<{ selfie_retention_days: number }>();
    const retentionDays = settings?.selfie_retention_days ?? DEFAULT_SETTINGS.selfie_retention_days;
    const cutoffIso = new Date(nowMs - retentionDays * 86_400_000).toISOString();

    const expired = await env.DB.prepare(
      `SELECT id, selfie_r2_key FROM punches
       WHERE tenant_id = ? AND selfie_r2_key IS NOT NULL AND created_at < ?
       LIMIT 200`
    )
      .bind(tenant.id, cutoffIso)
      .all<{ id: string; selfie_r2_key: string }>();

    for (const row of expired.results) {
      await env.SELFIE_BUCKET.delete(row.selfie_r2_key);
      await env.DB.prepare('UPDATE punches SET selfie_r2_key = NULL WHERE id = ?')
        .bind(row.id)
        .run();
      selfiesPurged++;
    }
  }

  if (options.forceRollup || now.getUTCHours() === 18) {
    const rollup = await runAllTenantsFaceRollup(env.DB, now);
    rollupTenants = rollup.tenantsProcessed;
  }

  return { flagged, autoClosed, selfiesPurged, rollupTenants };
}
