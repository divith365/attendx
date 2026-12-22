import { Hono } from 'hono';
import { z } from 'zod';
import {
  DEFAULT_SETTINGS,
  DEFAULT_TIMEZONE,
  getLocalParts,
  normalizeTenDigitPhone,
  PHONE_FORMAT_ERROR,
  recommendMatchThreshold,
  type FaceBreakdownRow,
  type FaceStatsDailyRow,
  type LabelledMatchSample,
  type Punch,
  type ScoreHistBucketRow,
} from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { hashSecret, signFileUrl } from '../lib/crypto.js';
import { writeAuditLog } from '../lib/audit.js';
import { greetingCreateSchema, greetingUpdateSchema, resolveGreetingDateRange } from '../lib/greetings.js';
import { getTenantSettings } from '../lib/punch-helpers.js';
import { deleteTenantLogo, deriveLogo192Key, storeTenantLogo } from '../lib/tenant-logo.js';
import { runTenantFaceRollup } from '../lib/face-rollup.js';
import {
  dispatchGithubWorkflow,
  fetchWorkflowRunJobs,
  fetchWorkflowRuns,
  listDbBackupSnapshots,
  normalizeGithubRepo,
  type WorkflowRunSummary,
} from '../lib/github-actions.js';
import { requireAuth } from '../middleware/auth.js';

const superadminRoutes = new Hono<AppEnv>();

superadminRoutes.use('*', requireAuth({ roles: ['superadmin'] }));

const slugRegex = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;

const mobilePhoneSchema = z
  .string()
  .trim()
  .transform((val, ctx) => {
    const normalized = normalizeTenDigitPhone(val);
    if (!normalized) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: PHONE_FORMAT_ERROR });
      return z.NEVER;
    }
    return normalized;
  });

const optionalEmailSchema = z
  .union([z.string().trim().email('Invalid tenant email').max(160), z.literal('')])
  .nullable()
  .optional();

const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(slugRegex, 'Slug must be 3-50 lowercase alphanumeric/hyphen characters'),
  plan: z.string().trim().min(1).max(40).default('standard'),
  timezone: z.string().trim().min(1).max(64).default(DEFAULT_TIMEZONE),
  address: z.string().trim().max(400).nullable().optional(),
  gst_number: z.string().trim().max(30).nullable().optional(),
  email: optionalEmailSchema,
  admin_name: z.string().trim().min(2).max(100),
  admin_phone: mobilePhoneSchema,
  admin_pin: z.string().regex(/^\d{6}$/, 'Temporary admin PIN must be 6 digits'),
});

const updateTenantSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(slugRegex, 'Slug must be 3-50 lowercase alphanumeric/hyphen characters')
    .optional(),
  status: z.enum(['active', 'suspended']).optional(),
  plan: z.string().trim().min(1).max(40).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  address: z.string().trim().max(400).nullable().optional(),
  gst_number: z.string().trim().max(30).nullable().optional(),
  email: optionalEmailSchema,
  remove_logo: z.boolean().optional(),
});

const createTenantAdminSchema = z.object({
  name: z.string().trim().min(2).max(100),
  phone: mobilePhoneSchema,
  pin: z.string().regex(/^\d{6}$/, 'Temporary PIN must be 6 digits'),
});

const resetPinSchema = z.object({
  pin: z.string().regex(/^\d{6}$/, 'Temporary PIN must be 6 digits'),
});

async function parseTenantRequestPayload(req: Request): Promise<{
  fields: Record<string, unknown>;
  logoFile: File | null;
  logo192File: File | null;
}> {
  const ct = req.headers.get('content-type') || '';
  if (ct.includes('multipart/form-data')) {
    const form = await req.formData();
    const fields: Record<string, unknown> = {};
    for (const key of [
      'name',
      'slug',
      'plan',
      'timezone',
      'status',
      'address',
      'gst_number',
      'email',
      'admin_name',
      'admin_phone',
      'admin_pin',
    ]) {
      const val = form.get(key);
      if (typeof val === 'string') {
        fields[key] = val;
      }
    }
    const rmLogo = form.get('remove_logo');
    if (rmLogo === 'true' || rmLogo === '1') {
      fields.remove_logo = true;
    }
    const rawLogo = form.get('logo') as unknown;
    const logoFile =
      typeof rawLogo === 'object' && rawLogo !== null && 'arrayBuffer' in rawLogo
        ? (rawLogo as File)
        : null;
    const rawLogo192 = form.get('logo_192') as unknown;
    const logo192File =
      typeof rawLogo192 === 'object' && rawLogo192 !== null && 'arrayBuffer' in rawLogo192
        ? (rawLogo192 as File)
        : null;
    return { fields, logoFile, logo192File };
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  return { fields: body && typeof body === 'object' ? body : {}, logoFile: null, logo192File: null };
}

async function withTenantLogoUrl<T extends Record<string, unknown>>(
  row: T | null,
  secret: string
): Promise<(T & { logo_url: string | null }) | null> {
  if (!row) return null;
  const r2Key = typeof row.logo_r2_key === 'string' && row.logo_r2_key ? row.logo_r2_key : null;
  return {
    ...row,
    logo_url: r2Key ? await signFileUrl(r2Key, secret, 3600) : null,
  };
}

superadminRoutes.get('/tenants', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT t.*,
       COALESCE(s.sa_gps_control, 0) as sa_gps_control,
       COALESCE(s.sa_photo_control, 0) as sa_photo_control,
       COALESCE(s.sa_wifi_ip_control, 0) as sa_wifi_ip_control,
       COALESCE(s.sa_leave_control, 0) as sa_leave_control,
       COALESCE(s.gps_required, 1) as gps_required,
       COALESCE(s.photo_required, 1) as photo_required,
       COALESCE(s.emp_gps_override, 0) as emp_gps_override,
       COALESCE(s.emp_photo_override, 0) as emp_photo_override,
       (SELECT COUNT(*) FROM admins a WHERE a.tenant_id = t.id AND a.active = 1) as admin_count,
       (SELECT COUNT(*) FROM employees e WHERE e.tenant_id = t.id AND e.active = 1) as employee_count,
       (SELECT COUNT(*) FROM punches p WHERE p.tenant_id = t.id) as punch_count
     FROM tenants t
     LEFT JOIN settings s ON s.tenant_id = t.id
     ORDER BY t.created_at DESC`
  ).all<Record<string, unknown>>();

  const tenants = await Promise.all(
    rows.results.map((t) => withTenantLogoUrl(t, c.env.FILE_SIGNING_SECRET))
  );

  return c.json({ tenants });
});

superadminRoutes.post('/tenants', async (c) => {
  const session = c.get('session');
  const { fields, logoFile, logo192File } = await parseTenantRequestPayload(c.req.raw);
  const parsed = createTenantSchema.safeParse(fields);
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

  let logoR2Key: string | null = null;
  if (logoFile) {
    const stored = await storeTenantLogo(c.env.SELFIE_BUCKET, tenantId, logoFile, logo192File);
    if (stored.error) return c.json({ error: stored.error }, 400);
    logoR2Key = stored.key ?? null;
  }

  const addressVal = data.address && data.address.length > 0 ? data.address : null;
  const gstVal = data.gst_number && data.gst_number.length > 0 ? data.gst_number.toUpperCase() : null;
  const emailVal = data.email && data.email.length > 0 ? data.email.toLowerCase() : null;

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO tenants (id, slug, name, status, plan, timezone, address, gst_number, email, logo_r2_key, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      tenantId,
      data.slug,
      data.name,
      data.plan,
      data.timezone,
      addressVal,
      gstVal,
      emailVal,
      logoR2Key,
      now,
      now
    ),
    c.env.DB.prepare(
      `INSERT INTO settings (tenant_id, match_threshold, min_gps_accuracy_m, liveness_required, selfie_retention_days, lookalike_margin, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      tenantId,
      DEFAULT_SETTINGS.match_threshold,
      DEFAULT_SETTINGS.min_gps_accuracy_m,
      DEFAULT_SETTINGS.liveness_required,
      DEFAULT_SETTINGS.selfie_retention_days,
      DEFAULT_SETTINGS.lookalike_margin,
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
    newValue: {
      slug: data.slug,
      name: data.name,
      plan: data.plan,
      address: addressVal,
      gst_number: gstVal,
      email: emailVal,
      has_logo: Boolean(logoR2Key),
      admin_phone: data.admin_phone,
    },
    reason: 'Superadmin created tenant',
  });

  const tenantRow = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<Record<string, unknown>>();
  const tenant = await withTenantLogoUrl(tenantRow, c.env.FILE_SIGNING_SECRET);

  return c.json({ tenant, admin_id: adminId, default_shift_id: shiftId }, 201);
});

superadminRoutes.patch('/tenants/:id', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');
  const { fields, logoFile, logo192File } = await parseTenantRequestPayload(c.req.raw);
  const parsed = updateTenantSchema.safeParse(fields);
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
  if (updates.slug && updates.slug !== existing.slug) {
    const conflict = await c.env.DB.prepare('SELECT id FROM tenants WHERE slug = ? AND id != ?')
      .bind(updates.slug, tenantId)
      .first();
    if (conflict) {
      return c.json({ error: 'Tenant slug already exists' }, 409);
    }
  }
  if (updates.timezone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: updates.timezone });
    } catch {
      return c.json({ error: 'Invalid IANA timezone' }, 400);
    }
  }

  let nextLogoKey = (existing.logo_r2_key as string | null) ?? null;
  if (logoFile) {
    const stored = await storeTenantLogo(c.env.SELFIE_BUCKET, tenantId, logoFile, logo192File);
    if (stored.error) return c.json({ error: stored.error }, 400);
    if (stored.key) {
      if (nextLogoKey) {
        await deleteTenantLogo(c.env.SELFIE_BUCKET, nextLogoKey);
      }
      nextLogoKey = stored.key;
    }
  } else if (updates.remove_logo && nextLogoKey) {
    await deleteTenantLogo(c.env.SELFIE_BUCKET, nextLogoKey);
    nextLogoKey = null;
  }

  const nextAddress =
    updates.address !== undefined
      ? updates.address && updates.address.length > 0
        ? updates.address
        : null
      : ((existing.address as string | null) ?? null);
  const nextGst =
    updates.gst_number !== undefined
      ? updates.gst_number && updates.gst_number.length > 0
        ? updates.gst_number.toUpperCase()
        : null
      : ((existing.gst_number as string | null) ?? null);
  const nextEmail =
    updates.email !== undefined
      ? updates.email && updates.email.length > 0
        ? updates.email.toLowerCase()
        : null
      : ((existing.email as string | null) ?? null);

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE tenants
     SET name = COALESCE(?, name),
         slug = COALESCE(?, slug),
         status = COALESCE(?, status),
         plan = COALESCE(?, plan),
         timezone = COALESCE(?, timezone),
         address = ?,
         gst_number = ?,
         email = ?,
         logo_r2_key = ?,
         updated_at = ?
     WHERE id = ?`
  )
    .bind(
      updates.name ?? null,
      updates.slug ?? null,
      updates.status ?? null,
      updates.plan ?? null,
      updates.timezone ?? null,
      nextAddress,
      nextGst,
      nextEmail,
      nextLogoKey,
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
    newValue: {
      ...updates,
      address: nextAddress,
      gst_number: nextGst,
      email: nextEmail,
      logo_r2_key: nextLogoKey,
    },
    reason: 'Superadmin updated tenant',
  });

  const updatedRow = await c.env.DB.prepare('SELECT * FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<Record<string, unknown>>();
  const updated = await withTenantLogoUrl(updatedRow, c.env.FILE_SIGNING_SECRET);
  return c.json({ tenant: updated });
});

superadminRoutes.delete('/tenants/:id', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');

  const tenant = await c.env.DB.prepare(
    'SELECT id, slug, name, logo_r2_key FROM tenants WHERE id = ?'
  )
    .bind(tenantId)
    .first<{ id: string; slug: string; name: string; logo_r2_key: string | null }>();

  if (!tenant) {
    return c.json({ error: 'Tenant not found' }, 404);
  }

  const [faceKeys, selfieKeys] = await Promise.all([
    c.env.DB.prepare(
      'SELECT photo_r2_key FROM employee_faces WHERE tenant_id = ?'
    )
      .bind(tenantId)
      .all<{ photo_r2_key: string }>(),
    c.env.DB.prepare(
      'SELECT selfie_r2_key FROM punches WHERE tenant_id = ? AND selfie_r2_key IS NOT NULL'
    )
      .bind(tenantId)
      .all<{ selfie_r2_key: string }>(),
  ]);

  const r2Keys: string[] = [];
  if (tenant.logo_r2_key) {
    r2Keys.push(tenant.logo_r2_key);
    const key192 = deriveLogo192Key(tenant.logo_r2_key);
    if (key192) r2Keys.push(key192);
  }
  for (const r of faceKeys.results) {
    if (r.photo_r2_key) r2Keys.push(r.photo_r2_key);
  }
  for (const r of selfieKeys.results) {
    if (r.selfie_r2_key) r2Keys.push(r.selfie_r2_key);
  }

  if (r2Keys.length > 0) {
    await Promise.allSettled(r2Keys.map((k) => c.env.SELFIE_BUCKET.delete(k)));
  }

  // Delete child rows in dependency order before deleting the tenant row
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM leave_requests WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM employee_custom_leave_balances WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM employee_leave_balances WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM custom_leave_types WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM mandatory_holidays WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM leave_policies WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM face_stats_daily WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM score_hist_weekly WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM face_stats_breakdown WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM employee_face_health WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM employee_locations WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM employee_faces WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM devices WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM punches WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM shifts WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM locations WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM employees WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM admins WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM settings WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM audit_log WHERE tenant_id = ?').bind(tenantId),
    c.env.DB.prepare('DELETE FROM tenants WHERE id = ?').bind(tenantId),
  ]);

  await writeAuditLog(c.env.DB, {
    tenantId: null,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'delete_tenant',
    oldValue: { id: tenant.id, slug: tenant.slug, name: tenant.name, r2_deleted: r2Keys.length },
    reason: `Superadmin permanently deleted tenant ${tenant.name} (${tenant.slug})`,
  });

  return c.json({ ok: true, deleted_id: tenantId });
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

superadminRoutes.delete('/tenants/:id/admins/:adminId', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');
  const adminId = c.req.param('adminId');

  const existing = await c.env.DB.prepare(
    'SELECT id, name, phone, active FROM admins WHERE id = ? AND tenant_id = ?'
  )
    .bind(adminId, tenantId)
    .first<{ id: string; name: string; phone: string; active: number }>();

  if (!existing) {
    return c.json({ error: 'Tenant admin not found' }, 404);
  }

  const counts = await c.env.DB.prepare(
    `SELECT
       COUNT(*) as total_count,
       SUM(CASE WHEN active = 1 AND id != ? THEN 1 ELSE 0 END) as other_active_count
     FROM admins
     WHERE tenant_id = ?`
  )
    .bind(adminId, tenantId)
    .first<{ total_count: number; other_active_count: number | null }>();

  if ((counts?.total_count ?? 0) <= 1) {
    return c.json(
      { error: 'Cannot delete the last admin for this tenant. Add another admin first.' },
      400
    );
  }

  if (existing.active === 1 && (counts?.other_active_count ?? 0) === 0) {
    return c.json(
      { error: 'Cannot delete the last active admin for this tenant. Add another admin first.' },
      400
    );
  }

  await c.env.DB.prepare('DELETE FROM admins WHERE id = ? AND tenant_id = ?')
    .bind(adminId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'delete_tenant_admin',
    oldValue: { admin_id: adminId, name: existing.name, phone: existing.phone },
    reason: `Superadmin deleted tenant admin ${existing.name} (${existing.phone})`,
  });

  return c.json({ ok: true, deleted_id: adminId });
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

// ==================== FACE QUALITY STATS, AUDIT SAMPLES & TUNING ====================

const faceTuningSchema = z.object({
  match_threshold: z.number().min(0.1).max(1.2),
  lookalike_margin: z.number().min(0).max(0.5),
  min_face_det_score: z.number().min(0).max(1),
  min_face_size_px: z.number().int().min(20).max(1000),
  min_brightness: z.number().int().min(0).max(255),
  max_blur: z.number().min(1).max(200),
  liveness_required: z.number().int().min(0).max(1),
  audit_sample_pct: z.number().int().min(0).max(100),
  rereg_avg_dist_limit: z.number().min(0.1).max(1.2),
  rereg_pending_count_limit: z.number().int().min(1).max(10),
  rereg_spread_max: z.number().min(0.05).max(1.5),
  rereg_spread_min: z.number().min(0).max(0.5),
  min_gps_accuracy_m: z.number().int().min(5).max(5000).optional(),
  selfie_retention_days: z.number().int().min(1).max(3650).optional(),
  block_shared_device: z.number().int().min(0).max(1).optional(),
  require_device_approval: z.number().int().min(0).max(1).optional(),
});

const auditSampleDecisionSchema = z.object({
  result: z.enum(['genuine', 'wrong_person']),
});

superadminRoutes.get('/face-health', async (c) => {
  const since7d = getLocalParts(new Date(Date.now() - 7 * 86_400_000).toISOString()).dateStr;
  const [tenantsRes, statsRes, reregRes, confusableRes] = await Promise.all([
    c.env.DB.prepare('SELECT id, name, slug, status FROM tenants ORDER BY created_at DESC').all<{
      id: string;
      name: string;
      slug: string;
      status: string;
    }>(),
    c.env.DB.prepare(
      `SELECT tenant_id,
              SUM(punches) as punches_7d,
              SUM(pending) as pending_7d,
              SUM(pending_approved) as pending_approved_7d,
              SUM(pending_rejected) as pending_rejected_7d,
              SUM(near_threshold) as near_threshold_7d,
              SUM(accepted) as accepted_7d,
              SUM(audit_wrong_person) as audit_wrong_7d,
              SUM(lookalike_flags) as lookalike_7d
       FROM face_stats_daily
       WHERE day >= ?
       GROUP BY tenant_id`
    )
      .bind(since7d)
      .all<{
        tenant_id: string;
        punches_7d: number;
        pending_7d: number;
        pending_approved_7d: number;
        pending_rejected_7d: number;
        near_threshold_7d: number;
        accepted_7d: number;
        audit_wrong_7d: number;
        lookalike_7d: number;
      }>(),
    c.env.DB.prepare(
      'SELECT tenant_id, COUNT(*) as cnt FROM employee_face_health WHERE rereg_flag = 1 GROUP BY tenant_id'
    ).all<{ tenant_id: string; cnt: number }>(),
    c.env.DB.prepare(
      'SELECT tenant_id, COUNT(*) as cnt FROM employee_face_health WHERE confusable_with IS NOT NULL GROUP BY tenant_id'
    ).all<{ tenant_id: string; cnt: number }>(),
  ]);

  const statsMap = new Map(statsRes.results.map((s) => [s.tenant_id, s]));
  const reregMap = new Map(reregRes.results.map((r) => [r.tenant_id, r.cnt]));
  const confusableMap = new Map(confusableRes.results.map((r) => [r.tenant_id, r.cnt]));

  const summaries = tenantsRes.results.map((t) => {
    const s = statsMap.get(t.id);
    const punches = s?.punches_7d ?? 0;
    const pendingTotal = (s?.pending_7d ?? 0) + (s?.pending_approved_7d ?? 0) + (s?.pending_rejected_7d ?? 0);
    const reviewed = (s?.pending_approved_7d ?? 0) + (s?.pending_rejected_7d ?? 0);
    const pendingRate = punches > 0 ? Math.round((pendingTotal / punches) * 1000) / 10 : 0;
    const pendingApprovalRate =
      reviewed > 0 ? Math.round(((s?.pending_approved_7d ?? 0) / reviewed) * 1000) / 10 : 0;
    const nearShare =
      (s?.accepted_7d ?? 0) > 0
        ? Math.round(((s?.near_threshold_7d ?? 0) / (s?.accepted_7d ?? 1)) * 1000) / 10
        : 0;
    const auditWrong = s?.audit_wrong_7d ?? 0;
    const reregCount = reregMap.get(t.id) ?? 0;
    const confusableCount = confusableMap.get(t.id) ?? 0;

    let health: 'green' | 'amber' | 'red' = 'green';
    const hints: string[] = [];
    if (auditWrong > 0) {
      health = 'red';
      hints.push(`${auditWrong} audit false accept(s)`);
    }
    if (pendingRate > 20) {
      health = 'red';
      hints.push(`High pending rate (${pendingRate}%)`);
    } else if (pendingRate > 10 && health !== 'red') {
      health = 'amber';
      hints.push(`Elevated pending rate (${pendingRate}%)`);
    }
    if (reviewed >= 3 && pendingApprovalRate > 70) {
      if (health === 'green') health = 'amber';
      hints.push(`Wrong rejects (${pendingApprovalRate}% pending approved)`);
    }
    if (nearShare > 15) {
      if (health === 'green') health = 'amber';
      hints.push(`Near-threshold matches (${nearShare}%)`);
    }
    if (confusableCount > 0) {
      if (health === 'green') health = 'amber';
      hints.push(`${confusableCount} confusable face(s)`);
    }

    return {
      tenant_id: t.id,
      tenant_name: t.name,
      tenant_slug: t.slug,
      tenant_status: t.status,
      punches_7d: punches,
      pending_rate: pendingRate,
      pending_approval_rate: pendingApprovalRate,
      near_threshold_share: nearShare,
      audit_wrong_person: auditWrong,
      lookalike_flags: s?.lookalike_7d ?? 0,
      rereg_count: reregCount,
      confusable_count: confusableCount,
      health,
      hints,
    };
  });

  return c.json({ tenants: summaries });
});

superadminRoutes.post('/tenants/:id/face-stats/recompute', async (c) => {
  const tenantId = c.req.param('id');
  const tenant = await c.env.DB.prepare('SELECT id FROM tenants WHERE id = ?').bind(tenantId).first();
  if (!tenant) return c.json({ error: 'Tenant not found' }, 404);

  const res = await runTenantFaceRollup(c.env.DB, tenantId);
  return c.json({ ok: true, ...res });
});

superadminRoutes.get('/tenants/:id/face-stats', async (c) => {
  const tenantId = c.req.param('id');
  const tenant = await c.env.DB.prepare('SELECT id, name, slug, timezone FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<{ id: string; name: string; slug: string; timezone: string }>();
  if (!tenant) return c.json({ error: 'Tenant not found' }, 404);

  const days = Math.min(90, Math.max(1, Number(c.req.query('days') || 14)));
  const sinceDay = getLocalParts(new Date(Date.now() - days * 86_400_000).toISOString()).dateStr;

  const [dailyRes, histRes, breakdownRes, healthRes, settings, labelledRes] = await Promise.all([
    c.env.DB.prepare(
      'SELECT * FROM face_stats_daily WHERE tenant_id = ? AND day >= ? ORDER BY day ASC'
    )
      .bind(tenantId, sinceDay)
      .all<FaceStatsDailyRow>(),
    c.env.DB.prepare(
      `SELECT bucket,
              SUM(accepted_n) as accepted_n,
              SUM(pending_approved_n) as pending_approved_n,
              SUM(pending_rejected_n) as pending_rejected_n,
              SUM(audit_wrong_n) as audit_wrong_n
       FROM score_hist_weekly
       WHERE tenant_id = ?
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
      .bind(tenantId)
      .all<Pick<ScoreHistBucketRow, 'bucket' | 'accepted_n' | 'pending_approved_n' | 'pending_rejected_n' | 'audit_wrong_n'>>(),
    c.env.DB.prepare(
      `SELECT dimension, key,
              SUM(punches) as punches,
              ROUND(AVG(pending_rate), 1) as pending_rate,
              ROUND(AVG(avg_best_distance), 4) as avg_best_distance
       FROM face_stats_breakdown
       WHERE tenant_id = ?
       GROUP BY dimension, key
       ORDER BY punches DESC`
    )
      .bind(tenantId)
      .all<Pick<FaceBreakdownRow, 'dimension' | 'key' | 'punches' | 'pending_rate' | 'avg_best_distance'>>(),
    c.env.DB.prepare(
      `SELECT h.*,
              e.name as employee_name, e.emp_code as emp_code,
              ce.name as confusable_with_name, ce.emp_code as confusable_with_code
       FROM employee_face_health h
       INNER JOIN employees e ON e.id = h.employee_id AND e.tenant_id = h.tenant_id
       LEFT JOIN employees ce ON ce.id = h.confusable_with AND ce.tenant_id = h.tenant_id
       WHERE h.tenant_id = ?
       ORDER BY h.rereg_flag DESC, h.avg_best_10 DESC`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
    getTenantSettings(c.env.DB, tenantId),
    c.env.DB.prepare(
      `SELECT COALESCE(best_distance, match_score) as score, review_outcome, audit_result
       FROM punches
       WHERE tenant_id = ?
         AND (review_outcome IN ('approved', 'rejected') OR audit_result IN ('genuine', 'wrong_person'))`
    )
      .bind(tenantId)
      .all<{ score: number | null; review_outcome: string | null; audit_result: string | null }>(),
  ]);

  const samples: LabelledMatchSample[] = [];
  for (const row of labelledRes.results) {
    if (row.score === null || !Number.isFinite(row.score)) continue;
    if (row.audit_result === 'wrong_person' || row.review_outcome === 'rejected') {
      samples.push({ score: row.score, label: 'impostor' });
    } else if (row.audit_result === 'genuine' || row.review_outcome === 'approved') {
      samples.push({ score: row.score, label: 'genuine' });
    }
  }
  const recommendation = recommendMatchThreshold(samples);

  const reregEmployees = healthRes.results.filter((r) => Number(r.rereg_flag) === 1);
  const confusablePairs = healthRes.results.filter((r) => Boolean(r.confusable_with));

  return c.json({
    tenant,
    daily: dailyRes.results,
    histogram: histRes.results,
    breakdowns: breakdownRes.results,
    rereg_employees: reregEmployees,
    confusable_pairs: confusablePairs,
    settings,
    recommendation,
  });
});

superadminRoutes.put('/tenants/:id/face-settings', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = faceTuningSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid tuning payload', details: parsed.error.flatten() }, 400);
  }

  const tenant = await c.env.DB.prepare('SELECT id FROM tenants WHERE id = ?').bind(tenantId).first();
  if (!tenant) return c.json({ error: 'Tenant not found' }, 404);

  const oldSettings = await getTenantSettings(c.env.DB, tenantId);
  const d = parsed.data;
  const now = new Date().toISOString();

  const minGpsAccuracyM = d.min_gps_accuracy_m ?? oldSettings.min_gps_accuracy_m;
  const selfieRetentionDays = d.selfie_retention_days ?? oldSettings.selfie_retention_days;
  const blockSharedDevice = d.block_shared_device ?? oldSettings.block_shared_device;
  const requireDeviceApproval = d.require_device_approval ?? oldSettings.require_device_approval;

  await c.env.DB.prepare(
    `INSERT INTO settings (
       tenant_id, match_threshold, min_gps_accuracy_m, liveness_required,
       selfie_retention_days, one_punch_per_day, lookalike_margin,
       min_face_det_score, min_face_size_px, min_brightness, max_blur,
       audit_sample_pct, rereg_avg_dist_limit, rereg_pending_count_limit,
       rereg_spread_max, rereg_spread_min, weekly_off_days, emp_code_start,
       block_shared_device, require_device_approval, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET
       match_threshold = excluded.match_threshold,
       min_gps_accuracy_m = excluded.min_gps_accuracy_m,
       selfie_retention_days = excluded.selfie_retention_days,
       block_shared_device = excluded.block_shared_device,
       require_device_approval = excluded.require_device_approval,
       lookalike_margin = excluded.lookalike_margin,
       min_face_det_score = excluded.min_face_det_score,
       min_face_size_px = excluded.min_face_size_px,
       min_brightness = excluded.min_brightness,
       max_blur = excluded.max_blur,
       liveness_required = excluded.liveness_required,
       audit_sample_pct = excluded.audit_sample_pct,
       rereg_avg_dist_limit = excluded.rereg_avg_dist_limit,
       rereg_pending_count_limit = excluded.rereg_pending_count_limit,
       rereg_spread_max = excluded.rereg_spread_max,
       rereg_spread_min = excluded.rereg_spread_min,
       updated_at = excluded.updated_at`
  )
    .bind(
      tenantId,
      d.match_threshold,
      minGpsAccuracyM,
      d.liveness_required,
      selfieRetentionDays,
      oldSettings.one_punch_per_day,
      d.lookalike_margin,
      d.min_face_det_score,
      d.min_face_size_px,
      d.min_brightness,
      d.max_blur,
      d.audit_sample_pct,
      d.rereg_avg_dist_limit,
      d.rereg_pending_count_limit,
      d.rereg_spread_max,
      d.rereg_spread_min,
      oldSettings.weekly_off_days,
      oldSettings.emp_code_start,
      blockSharedDevice,
      requireDeviceApproval,
      now
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'superadmin_update_face_settings',
    oldValue: oldSettings,
    newValue: d,
    reason: 'Superadmin updated tenant face quality & threshold settings',
  });

  const updated = await getTenantSettings(c.env.DB, tenantId);
  return c.json({ settings: updated });
});

const punchControlsSchema = z.object({
  sa_gps_control: z.number().int().min(0).max(1),
  sa_photo_control: z.number().int().min(0).max(1),
  sa_wifi_ip_control: z.number().int().min(0).max(1).optional(),
  sa_leave_control: z.number().int().min(0).max(1).optional(),
});

superadminRoutes.put('/tenants/:id/punch-controls', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = punchControlsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid punch controls payload', details: parsed.error.flatten() }, 400);
  }

  const tenant = await c.env.DB.prepare('SELECT id FROM tenants WHERE id = ?').bind(tenantId).first();
  if (!tenant) return c.json({ error: 'Tenant not found' }, 404);

  const oldSettings = await getTenantSettings(c.env.DB, tenantId);
  const sa_gps_control = parsed.data.sa_gps_control;
  const sa_photo_control = parsed.data.sa_photo_control;
  const sa_wifi_ip_control =
    parsed.data.sa_wifi_ip_control !== undefined
      ? parsed.data.sa_wifi_ip_control
      : oldSettings.sa_wifi_ip_control;
  const sa_leave_control =
    parsed.data.sa_leave_control !== undefined
      ? parsed.data.sa_leave_control
      : oldSettings.sa_leave_control;
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO settings (
       tenant_id, match_threshold, min_gps_accuracy_m, liveness_required,
       selfie_retention_days, sa_gps_control, sa_photo_control, sa_wifi_ip_control, sa_leave_control, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET
       sa_gps_control = excluded.sa_gps_control,
       sa_photo_control = excluded.sa_photo_control,
       sa_wifi_ip_control = excluded.sa_wifi_ip_control,
       sa_leave_control = excluded.sa_leave_control,
       updated_at = excluded.updated_at`
  )
    .bind(
      tenantId,
      oldSettings.match_threshold,
      oldSettings.min_gps_accuracy_m,
      oldSettings.liveness_required,
      oldSettings.selfie_retention_days,
      sa_gps_control,
      sa_photo_control,
      sa_wifi_ip_control,
      sa_leave_control,
      now
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'superadmin_update_punch_controls',
    oldValue: {
      sa_gps_control: oldSettings.sa_gps_control,
      sa_photo_control: oldSettings.sa_photo_control,
      sa_wifi_ip_control: oldSettings.sa_wifi_ip_control,
      sa_leave_control: oldSettings.sa_leave_control,
    },
    newValue: { sa_gps_control, sa_photo_control, sa_wifi_ip_control, sa_leave_control },
    reason: `Superadmin updated tenant feature permissions (GPS=${sa_gps_control}, Photo=${sa_photo_control}, WiFi_IP=${sa_wifi_ip_control}, Leave=${sa_leave_control})`,
  });

  const updated = await getTenantSettings(c.env.DB, tenantId);
  return c.json({ settings: updated });
});

superadminRoutes.get('/tenants/:id/audit-samples', async (c) => {
  const tenantId = c.req.param('id');
  const rows = await c.env.DB.prepare(
    `SELECT p.*, e.name as employee_name, e.emp_code as emp_code, l.name as location_name
     FROM punches p
     INNER JOIN employees e ON e.id = p.employee_id AND e.tenant_id = p.tenant_id
     LEFT JOIN locations l ON l.id = p.location_id AND l.tenant_id = p.tenant_id
     WHERE p.tenant_id = ? AND p.audit_sampled = 1
     ORDER BY CASE WHEN p.audit_result IS NULL THEN 0 ELSE 1 END, p.effective_time DESC
     LIMIT 60`
  )
    .bind(tenantId)
    .all<Punch & { employee_name: string; emp_code: string; location_name: string | null }>();

  const empIds = Array.from(new Set(rows.results.map((r) => r.employee_id)));
  const refPhotoMap = new Map<string, string>();
  for (const eid of empIds) {
    const face = await c.env.DB.prepare(
      'SELECT photo_r2_key FROM employee_faces WHERE tenant_id = ? AND employee_id = ? ORDER BY created_at ASC LIMIT 1'
    )
      .bind(tenantId, eid)
      .first<{ photo_r2_key: string }>();
    if (face) {
      refPhotoMap.set(eid, await signFileUrl(face.photo_r2_key, c.env.FILE_SIGNING_SECRET, 300));
    }
  }

  const samples = await Promise.all(
    rows.results.map(async (p) => ({
      ...p,
      selfie_url: p.selfie_r2_key
        ? await signFileUrl(p.selfie_r2_key, c.env.FILE_SIGNING_SECRET, 300)
        : null,
      reference_photo_url: refPhotoMap.get(p.employee_id) ?? null,
    }))
  );

  return c.json({ samples });
});

superadminRoutes.post('/tenants/:id/audit-samples/:punchId', async (c) => {
  const session = c.get('session');
  const tenantId = c.req.param('id');
  const punchId = c.req.param('punchId');
  const body = await c.req.json().catch(() => null);
  const parsed = auditSampleDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid audit decision' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT id, employee_id, audit_result FROM punches WHERE id = ? AND tenant_id = ?'
  )
    .bind(punchId, tenantId)
    .first<{ id: string; employee_id: string; audit_result: string | null }>();
  if (!existing) return c.json({ error: 'Sampled punch not found' }, 404);

  await c.env.DB.prepare(
    'UPDATE punches SET audit_result = ? WHERE id = ? AND tenant_id = ?'
  )
    .bind(parsed.data.result, punchId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'superadmin_audit_sample',
    punchId,
    employeeId: existing.employee_id,
    oldValue: { audit_result: existing.audit_result },
    newValue: { audit_result: parsed.data.result },
    reason: `Audit sample marked ${parsed.data.result}`,
  });

  await runTenantFaceRollup(c.env.DB, tenantId);
  return c.json({ ok: true, audit_result: parsed.data.result });
});

// =========================================================================
// GitHub Actions Backup & Restore Monitoring + Manual Dispatch
// =========================================================================

const BACKUP_WORKFLOW_FILE = 'backup.yml';
const RESTORE_WORKFLOW_FILE = 'restore.yml';

const triggerBackupSchema = z.object({
  scope: z.enum(['both', 'db_only', 'photos_only']).default('both'),
  retention_days: z.coerce.number().int().min(1).max(365).default(30),
  include_daily_selfies: z.boolean().default(false),
});

function isSafeBackupKey(val: string): boolean {
  if (val === 'latest') return true;
  if (!val.startsWith('db/') || !val.endsWith('.sql.gz')) return false;
  if (val.includes('..') || /\s/.test(val)) return false;
  return /^[a-zA-Z0-9/_.-]+$/.test(val);
}

const triggerRestoreSchema = z.object({
  confirm: z.literal('RESTORE', {
    errorMap: () => ({ message: 'Confirmation must be exactly "RESTORE"' }),
  }),
  scope: z.enum(['db_only', 'photos_only', 'both']).default('db_only'),
  db_backup_key: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine(isSafeBackupKey, 'Backup key must be "latest" or a valid db/*.sql.gz path'),
  target_db: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'Invalid target D1 database name')
    .default('attendance-db'),
});

async function enrichActiveRunsWithJobs(
  token: string,
  repo: string,
  runs: WorkflowRunSummary[]
): Promise<WorkflowRunSummary[]> {
  return Promise.all(
    runs.map(async (run) => {
      if (run.status === 'completed') return run;
      try {
        const jobs = await fetchWorkflowRunJobs(token, repo, run.id);
        return { ...run, jobs };
      } catch {
        return run;
      }
    })
  );
}

superadminRoutes.get('/backups/status', async (c) => {
  const token = c.env.GITHUB_DISPATCH_TOKEN?.trim();
  const repo = normalizeGithubRepo(c.env.GITHUB_REPO);
  const ref = (c.env.GITHUB_REF || 'main').trim();

  const snapshotsPromise = listDbBackupSnapshots(c.env.BACKUP_BUCKET).catch(() => []);

  if (!token) {
    const snapshots = await snapshotsPromise;
    return c.json({
      configured: false,
      repo,
      ref,
      backup_runs: [],
      restore_runs: [],
      snapshots,
      github_error: null,
    });
  }

  let backupRuns: WorkflowRunSummary[] = [];
  let restoreRuns: WorkflowRunSummary[] = [];
  let githubError: string | null = null;

  try {
    const [rawBackup, rawRestore] = await Promise.all([
      fetchWorkflowRuns(token, repo, BACKUP_WORKFLOW_FILE, 10),
      fetchWorkflowRuns(token, repo, RESTORE_WORKFLOW_FILE, 10),
    ]);
    [backupRuns, restoreRuns] = await Promise.all([
      enrichActiveRunsWithJobs(token, repo, rawBackup),
      enrichActiveRunsWithJobs(token, repo, rawRestore),
    ]);
  } catch (err) {
    githubError = err instanceof Error ? err.message : 'Failed to query GitHub Actions';
  }

  const snapshots = await snapshotsPromise;

  return c.json({
    configured: true,
    repo,
    ref,
    backup_runs: backupRuns,
    restore_runs: restoreRuns,
    snapshots,
    github_error: githubError,
  });
});

superadminRoutes.get('/backups/runs/:runId/jobs', async (c) => {
  const token = c.env.GITHUB_DISPATCH_TOKEN?.trim();
  if (!token) {
    return c.json({ error: 'GITHUB_DISPATCH_TOKEN is not configured on API Worker' }, 503);
  }
  const runId = Number(c.req.param('runId'));
  if (!Number.isInteger(runId) || runId <= 0) {
    return c.json({ error: 'Invalid run ID' }, 400);
  }

  const repo = normalizeGithubRepo(c.env.GITHUB_REPO);
  try {
    const jobs = await fetchWorkflowRunJobs(token, repo, runId);
    return c.json({ jobs });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch run jobs' },
      502
    );
  }
});

superadminRoutes.post('/backups/trigger', async (c) => {
  const token = c.env.GITHUB_DISPATCH_TOKEN?.trim();
  if (!token) {
    return c.json(
      {
        error:
          'GITHUB_DISPATCH_TOKEN secret is not configured. Run "npx wrangler secret put GITHUB_DISPATCH_TOKEN" on apps/api.',
      },
      503
    );
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = triggerBackupSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Invalid backup inputs' }, 400);
  }

  const session = c.get('session');
  const repo = normalizeGithubRepo(c.env.GITHUB_REPO);
  const ref = (c.env.GITHUB_REF || 'main').trim();
  const inputs = {
    scope: parsed.data.scope,
    retention_days: String(parsed.data.retention_days),
    include_daily_selfies: parsed.data.include_daily_selfies ? 'true' : 'false',
  };

  try {
    await dispatchGithubWorkflow(token, repo, BACKUP_WORKFLOW_FILE, ref, inputs);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to trigger backup workflow' },
      502
    );
  }

  await writeAuditLog(c.env.DB, {
    tenantId: null,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'superadmin_trigger_backup',
    newValue: { workflow: BACKUP_WORKFLOW_FILE, ref, ...inputs },
    reason: `Manual backup dispatched (${inputs.scope})`,
  });

  return c.json({ ok: true, workflow: BACKUP_WORKFLOW_FILE, ref, inputs }, 202);
});

superadminRoutes.post('/backups/restore', async (c) => {
  const token = c.env.GITHUB_DISPATCH_TOKEN?.trim();
  if (!token) {
    return c.json(
      {
        error:
          'GITHUB_DISPATCH_TOKEN secret is not configured. Run "npx wrangler secret put GITHUB_DISPATCH_TOKEN" on apps/api.',
      },
      503
    );
  }

  const body = await c.req.json().catch(() => null);
  const parsed = triggerRestoreSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Invalid restore inputs' }, 400);
  }

  const session = c.get('session');
  const repo = normalizeGithubRepo(c.env.GITHUB_REPO);
  const ref = (c.env.GITHUB_REF || 'main').trim();
  const inputs = {
    confirm: parsed.data.confirm,
    scope: parsed.data.scope,
    db_backup_key: parsed.data.db_backup_key,
    target_db: parsed.data.target_db,
  };

  try {
    await dispatchGithubWorkflow(token, repo, RESTORE_WORKFLOW_FILE, ref, inputs);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to trigger restore workflow' },
      502
    );
  }

  await writeAuditLog(c.env.DB, {
    tenantId: null,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'superadmin_trigger_restore',
    newValue: {
      workflow: RESTORE_WORKFLOW_FILE,
      ref,
      scope: inputs.scope,
      db_backup_key: inputs.db_backup_key,
      target_db: inputs.target_db,
    },
    reason: `Manual restore dispatched (${inputs.scope}, key=${inputs.db_backup_key})`,
  });

  return c.json({ ok: true, workflow: RESTORE_WORKFLOW_FILE, ref, inputs }, 202);
});

superadminRoutes.get('/backups/snapshots/download', async (c) => {
  if (!c.env.BACKUP_BUCKET) {
    return c.json({ error: 'BACKUP_BUCKET binding is not configured' }, 503);
  }
  const key = (c.req.query('key') || '').trim();
  if (!key || key === 'latest' || !isSafeBackupKey(key)) {
    return c.json({ error: 'Invalid backup snapshot key' }, 400);
  }

  const obj = await c.env.BACKUP_BUCKET.get(key);
  if (!obj) {
    return c.json({ error: 'Backup snapshot not found' }, 404);
  }

  const session = c.get('session');
  await writeAuditLog(c.env.DB, {
    tenantId: null,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'superadmin_download_backup',
    newValue: { key, size: obj.size },
    reason: `Downloaded backup snapshot ${key}`,
  });

  const filename = key.split('/').pop() || 'backup.sql.gz';
  const headers = new Headers();
  headers.set('Content-Type', 'application/gzip');
  headers.set('Content-Disposition', `attachment; filename="${filename}"`);
  headers.set('Cache-Control', 'no-store');
  return new Response(obj.body, { status: 200, headers });
});

superadminRoutes.delete('/backups/snapshots', async (c) => {
  if (!c.env.BACKUP_BUCKET) {
    return c.json({ error: 'BACKUP_BUCKET binding is not configured' }, 503);
  }

  let rawKey = (c.req.query('key') || '').trim();
  if (!rawKey) {
    const body = (await c.req.json().catch(() => null)) as { key?: unknown } | null;
    if (body && typeof body.key === 'string') {
      rawKey = body.key.trim();
    }
  }

  if (!rawKey || rawKey === 'latest' || !isSafeBackupKey(rawKey)) {
    return c.json({ error: 'Invalid backup snapshot key' }, 400);
  }

  const head = await c.env.BACKUP_BUCKET.head(rawKey);
  if (!head) {
    return c.json({ error: 'Backup snapshot not found' }, 404);
  }

  await c.env.BACKUP_BUCKET.delete(rawKey);

  const session = c.get('session');
  await writeAuditLog(c.env.DB, {
    tenantId: null,
    actorType: 'superadmin',
    actorId: session.sub,
    action: 'superadmin_delete_backup',
    newValue: { key: rawKey, size: head.size },
    reason: `Deleted backup snapshot ${rawKey}`,
  });

  return c.json({ ok: true, deleted: rawKey });
});

const superadminGreetingCreateSchema = greetingCreateSchema.extend({
  tenant_id: z.string().uuid().nullable().optional().default(null),
});

const superadminGreetingUpdateSchema = greetingUpdateSchema.extend({
  tenant_id: z.string().uuid().nullable().optional(),
});

superadminRoutes.get('/greetings', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT g.id, g.tenant_id, t.name as tenant_name, g.title, g.message, g.show_date,
            COALESCE(g.end_date, g.show_date) as end_date,
            g.effect, g.active, g.created_by_role, g.created_at
     FROM tenant_greetings g
     LEFT JOIN tenants t ON t.id = g.tenant_id
     ORDER BY g.show_date DESC, g.created_at DESC`
  ).all<Record<string, unknown>>();
  return c.json({ greetings: rows.results });
});

superadminRoutes.post('/greetings', async (c) => {
  const session = c.get('session');
  const body = await c.req.json().catch(() => null);
  const parsed = superadminGreetingCreateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Invalid greeting' }, 400);
  }
  const d = parsed.data;
  const range = resolveGreetingDateRange(d.show_date, d.end_date);
  if (range.error) {
    return c.json({ error: range.error }, 400);
  }
  if (d.tenant_id) {
    const t = await c.env.DB.prepare('SELECT id FROM tenants WHERE id = ?')
      .bind(d.tenant_id)
      .first();
    if (!t) return c.json({ error: 'Target organization not found' }, 404);
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO tenant_greetings (id, tenant_id, title, message, show_date, end_date, effect, active, created_by_role, created_by_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'superadmin', ?, ?)`
  )
    .bind(id, d.tenant_id ?? null, d.title, d.message || null, d.show_date, range.endDate, d.effect, d.active, session.sub, now)
    .run();
  return c.json({ ok: true, id }, 201);
});

superadminRoutes.patch('/greetings/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = superadminGreetingUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Invalid greeting update' }, 400);
  }
  const existing = await c.env.DB.prepare(
    'SELECT id, show_date, end_date FROM tenant_greetings WHERE id = ?'
  )
    .bind(id)
    .first<{ id: string; show_date: string; end_date: string | null }>();
  if (!existing) return c.json({ error: 'Greeting not found' }, 404);
  const d = parsed.data;
  const nextStart = d.show_date ?? existing.show_date;
  const nextEnd = d.end_date !== undefined ? d.end_date : existing.end_date;
  const range = resolveGreetingDateRange(nextStart, nextEnd);
  if (range.error) {
    return c.json({ error: range.error }, 400);
  }
  await c.env.DB.prepare(
    `UPDATE tenant_greetings
     SET tenant_id = CASE WHEN ? THEN ? ELSE tenant_id END,
         title = COALESCE(?, title),
         message = CASE WHEN ? THEN ? ELSE message END,
         show_date = COALESCE(?, show_date),
         end_date = ?,
         effect = COALESCE(?, effect),
         active = COALESCE(?, active)
     WHERE id = ?`
  )
    .bind(
      d.tenant_id !== undefined ? 1 : 0,
      d.tenant_id ?? null,
      d.title ?? null,
      d.message !== undefined ? 1 : 0,
      d.message ?? null,
      d.show_date ?? null,
      range.endDate,
      d.effect ?? null,
      d.active ?? null,
      id
    )
    .run();
  return c.json({ ok: true });
});

superadminRoutes.delete('/greetings/:id', async (c) => {
  const id = c.req.param('id');
  await c.env.DB.prepare('DELETE FROM tenant_greetings WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

export default superadminRoutes;
