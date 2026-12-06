import { Hono } from 'hono';
import { z } from 'zod';
import { DEFAULT_SETTINGS, DEFAULT_TIMEZONE } from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { hashSecret } from '../lib/crypto.js';
import { writeAuditLog } from '../lib/audit.js';
import { requireAuth } from '../middleware/auth.js';

const superadminRoutes = new Hono<AppEnv>();

superadminRoutes.use('*', requireAuth({ roles: ['superadmin'] }));

const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/, 'Slug must be 3-50 lowercase alphanumeric/hyphen characters'),
  plan: z.string().trim().min(1).max(40).default('standard'),
  timezone: z.string().trim().min(1).max(64).default(DEFAULT_TIMEZONE),
  admin_name: z.string().trim().min(2).max(100),
  admin_phone: z.string().trim().min(6).max(20),
  admin_pin: z.string().regex(/^\d{6}$/, 'Temporary admin PIN must be 6 digits'),
});

const updateTenantSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  status: z.enum(['active', 'suspended']).optional(),
  plan: z.string().trim().min(1).max(40).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
});

const createTenantAdminSchema = z.object({
  name: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(6).max(20),
  pin: z.string().regex(/^\d{6}$/, 'Temporary PIN must be 6 digits'),
});

const resetPinSchema = z.object({
  pin: z.string().regex(/^\d{6}$/, 'Temporary PIN must be 6 digits'),
});

superadminRoutes.get('/tenants', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT t.*,
       (SELECT COUNT(*) FROM admins a WHERE a.tenant_id = t.id AND a.active = 1) as admin_count,
       (SELECT COUNT(*) FROM employees e WHERE e.tenant_id = t.id AND e.active = 1) as employee_count,
       (SELECT COUNT(*) FROM punches p WHERE p.tenant_id = t.id) as punch_count
     FROM tenants t
     ORDER BY t.created_at DESC`
  ).all();

  return c.json({ tenants: rows.results });
});

superadminRoutes.post('/tenants', async (c) => {
  const session = c.get('session');
  const body = await c.req.json().catch(() => null);
  const parsed = createTenantSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid tenant payload', details: parsed.error.flatten() }, 400);
  }

  const data = parsed.data;
  const existing = await c.env.DB.prepare('SELECT id FROM tenants WHERE slug = ?')
    .bind(data.slug)
    .first();
  if (existing) {
    return c.json({ error: 'Tenant slug already exists' }, 409);
  }

  // Validate timezone using Intl
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: data.timezone });
  } catch {
    return c.json({ error: 'Invalid IANA timezone' }, 400);
  }

  const now = new Date().toISOString();
  const tenantId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const shiftId = crypto.randomUUID();
  const { hash, salt } = await hashSecret(data.admin_pin);

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO tenants (id, slug, name, status, plan, timezone, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?)`
    ).bind(tenantId, data.slug, data.name, data.plan, data.timezone, now, now),
    c.env.DB.prepare(
      `INSERT INTO settings (tenant_id, match_threshold, min_gps_accuracy_m, liveness_required, selfie_retention_days, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(
      tenantId,
      DEFAULT_SETTINGS.match_threshold,
      DEFAULT_SETTINGS.min_gps_accuracy_m,
      DEFAULT_SETTINGS.liveness_required,
      DEFAULT_SETTINGS.selfie_retention_days,
      now
    ),
    c.env.DB.prepare(
      `INSERT INTO shifts (id, tenant_id, name, start_time, end_time, earliest_in_min, grace_late_min, punch_out_window_min, timeout_hours, timeout_action, created_at)
       VALUES (?, ?, 'General Shift', '09:30', '18:30', 60, 15, 120, 12, 'flag', ?)`
    ).bind(shiftId, tenantId, now),
    c.env.DB.prepare(
      `INSERT INTO admins (id, tenant_id, name, phone, pin_hash, pin_salt, must_change_pin, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)`
    ).bind(adminId, tenantId, data.admin_name, data.admin_phone, hash, salt, now),
  ]);

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'create_tenant',
    newValue: { slug: data.slug, name: data.name, plan: data.plan, admin_phone: data.admin_phone },
    reason: 'Superadmin created tenant',
  });

  const tenant = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first();

  return c.json({ tenant, admin_id: adminId, default_shift_id: shiftId }, 201);
});

superadminRoutes.patch('/tenants/:id', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = updateTenantSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid update payload', details: parsed.error.flatten() }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<Record<string, unknown>>();
  if (!existing) {
    return c.json({ error: 'Tenant not found' }, 404);
  }

  const updates = parsed.data;
  if (updates.timezone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: updates.timezone });
    } catch {
      return c.json({ error: 'Invalid IANA timezone' }, 400);
    }
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE tenants
     SET name = COALESCE(?, name),
         status = COALESCE(?, status),
         plan = COALESCE(?, plan),
         timezone = COALESCE(?, timezone),
         updated_at = ?
     WHERE id = ?`
  )
    .bind(
      updates.name ?? null,
      updates.status ?? null,
      updates.plan ?? null,
      updates.timezone ?? null,
      now,
      tenantId
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'update_tenant',
    oldValue: existing,
    newValue: updates,
    reason: 'Superadmin updated tenant',
  });

  const updated = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first();
  return c.json({ tenant: updated });
});

superadminRoutes.get('/tenants/:id/admins', async (c) => {
  const tenantId = c.req.param('id');
  const rows = await c.env.DB.prepare(
    `SELECT id, tenant_id, name, phone, must_change_pin, failed_pin_count, locked_until, active, created_at
     FROM admins WHERE tenant_id = ? ORDER BY created_at DESC`
  )
    .bind(tenantId)
    .all();
  return c.json({ admins: rows.results });
});

superadminRoutes.post('/tenants/:id/admins', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = createTenantAdminSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid admin payload', details: parsed.error.flatten() }, 400);
  }

  const tenant = await c.env.DB.prepare('SELECT id FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first();
  if (!tenant) {
    return c.json({ error: 'Tenant not found' }, 404);
  }

  const dup = await c.env.DB.prepare(
    'SELECT id FROM admins WHERE tenant_id = ? AND phone = ?'
  )
    .bind(tenantId, parsed.data.phone)
    .first();
  if (dup) {
    return c.json({ error: 'An admin with this phone already exists in this tenant' }, 409);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const { hash, salt } = await hashSecret(parsed.data.pin);
  await c.env.DB.prepare(
    `INSERT INTO admins (id, tenant_id, name, phone, pin_hash, pin_salt, must_change_pin, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)`
  )
    .bind(id, tenantId, parsed.data.name, parsed.data.phone, hash, salt, now)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'create_tenant_admin',
    newValue: { admin_id: id, name: parsed.data.name, phone: parsed.data.phone },
    reason: 'Superadmin added tenant admin',
  });

  return c.json(
    {
      admin: {
        id,
        tenant_id: tenantId,
        name: parsed.data.name,
        phone: parsed.data.phone,
        must_change_pin: 1,
        active: 1,
        created_at: now,
      },
    },
    201
  );
});

superadminRoutes.post('/tenants/:id/admins/:adminId/reset-pin', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');
  const adminId = c.req.param('adminId');
  const body = await c.req.json().catch(() => null);
  const parsed = resetPinSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid PIN format' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT id FROM admins WHERE id = ? AND tenant_id = ?'
  )
    .bind(adminId, tenantId)
    .first();
  if (!existing) {
    return c.json({ error: 'Tenant admin not found' }, 404);
  }

  const { hash, salt } = await hashSecret(parsed.data.pin);
  await c.env.DB.prepare(
    'UPDATE admins SET pin_hash = ?, pin_salt = ?, must_change_pin = 1, failed_pin_count = 0, locked_until = NULL WHERE id = ? AND tenant_id = ?'
  )
    .bind(hash, salt, adminId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'reset_admin_pin',
    newValue: { admin_id: adminId },
    reason: 'Superadmin reset tenant admin PIN',
  });

  return c.json({ ok: true });
});

function buildAuditWhereClause(
  tenantId: string | undefined,
  actorType: string | undefined,
  actionFilter: string | undefined,
  alias = ''
): { whereClause: string; params: unknown[] } {
  const prefix = alias ? `${alias}.` : '';
  const where: string[] = [];
  const params: unknown[] = [];

  if (tenantId === 'platform') {
    where.push(`${prefix}tenant_id IS NULL`);
  } else if (tenantId && tenantId !== 'all') {
    where.push(`${prefix}tenant_id = ?`);
    params.push(tenantId);
  }

  if (actorType && actorType !== 'all') {
    where.push(`${prefix}actor_type = ?`);
    params.push(actorType);
  }

  if (actionFilter && actionFilter !== 'all') {
    if (actionFilter === 'login_events') {
      where.push(`${prefix}action LIKE '%login%'`);
    } else if (actionFilter === 'login_failed') {
      where.push(`${prefix}action LIKE '%login_failed%'`);
    } else if (actionFilter === 'admin_changes') {
      where.push(`${prefix}action NOT LIKE '%login%' AND ${prefix}actor_type = 'admin'`);
    } else {
      where.push(`${prefix}action LIKE ?`);
      params.push(`%${actionFilter.trim()}%`);
    }
  }

  return {
    whereClause: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
    params,
  };
}

superadminRoutes.get('/audit', async (c) => {
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') || 150)));
  const { whereClause, params } = buildAuditWhereClause(
    c.req.query('tenant_id'),
    c.req.query('actor_type'),
    c.req.query('action'),
    'a'
  );

  const sql = `
    SELECT a.*,
           t.name as tenant_name,
           t.slug as tenant_slug,
           COALESCE(
             sa.name,
             adm.name,
             emp.name,
             CASE WHEN a.actor_type = 'system' THEN 'System Cron' ELSE NULL END
           ) as actor_name,
           target_emp.name as employee_name,
           target_emp.emp_code as emp_code
    FROM audit_log a
    LEFT JOIN tenants t ON t.id = a.tenant_id
    LEFT JOIN superadmins sa ON a.actor_type = 'superadmin' AND sa.id = a.actor_id
    LEFT JOIN admins adm ON a.actor_type = 'admin' AND adm.id = a.actor_id
    LEFT JOIN employees emp ON a.actor_type = 'employee' AND emp.id = a.actor_id
    LEFT JOIN employees target_emp ON target_emp.id = a.employee_id AND target_emp.tenant_id = a.tenant_id
    ${whereClause}
    ORDER BY a.created_at DESC
    LIMIT ?
  `;

  const rows = await c.env.DB.prepare(sql).bind(...params, limit).all();
  return c.json({ logs: rows.results });
});

superadminRoutes.delete('/audit', async (c) => {
  const { whereClause, params } = buildAuditWhereClause(
    c.req.query('tenant_id'),
    c.req.query('actor_type'),
    c.req.query('action')
  );
  const res = await c.env.DB.prepare(`DELETE FROM audit_log ${whereClause}`)
    .bind(...params)
    .run();

  return c.json({ ok: true, deleted: res.meta?.changes ?? 0 });
});

export default superadminRoutes;
