import { Hono } from 'hono';
import { z } from 'zod';
import {
  addDaysToDateStr,
  classifyDailyAttendance,
  computeNextEmpCode,
  DEFAULT_EMP_CODE_START,
  deriveDefaultPinFromPhone,
  deriveTenantShortName,
  expandApprovedLeaveWorkingDates,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY12Hr,
  formatDurationMs,
  formatMonthLabel,
  formatPunchLocationText,
  formatTenantAppName,
  formatTime12Hour,
  getLeaveTypeFullLabel,
  getLeaveTypeShortLabel,
  getLocalParts,
  isValidDateOfBirth,
  isValidEmpCodeStart,
  isWeeklyOffDate,
  MIN_REGISTRATION_QUALITY_SCORE,
  MONTH_ABBR,
  normalizeTenDigitPhone,
  pairAttendanceSessions,
  parseStaticIpsInput,
  parseWeeklyOffDays,
  PHONE_FORMAT_ERROR,
  roundLeaveDays,
  toCsv,
  type Punch,
} from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { hashSecret, signFileUrl } from '../lib/crypto.js';
import { writeAuditLog } from '../lib/audit.js';
import { greetingCreateSchema, greetingUpdateSchema, resolveGreetingDateRange } from '../lib/greetings.js';
import {
  getLeavePolicy,
  listApprovedLeaveAttendanceEntries,
  listCustomLeaveTypes,
} from '../lib/leave-helpers.js';
import {
  computeDescriptorSpread,
  evaluateEmployeeDevice,
  fetchEmployeeAndSharedDevices,
  getClientIp,
  getEmployeeShift,
  getTenantSettings,
  parseFaceRegistrationFormData,
  prepareUpsertEmployeeDeviceStmt,
  recomputeAdjustedPunchFlags,
} from '../lib/punch-helpers.js';
import { deleteTenantLogo, storeTenantLogo } from '../lib/tenant-logo.js';
import { requireAuth } from '../middleware/auth.js';
import adminLeaveRoutes from './leaves-admin.js';

const adminRoutes = new Hono<AppEnv>();

adminRoutes.use('*', requireAuth({ roles: ['admin'], allowSuperadminTenantScope: true }));
adminRoutes.route('/leaves', adminLeaveRoutes);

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

const createEmployeeSchema = z.object({
  emp_code: z.string().trim().max(32).optional(),
  name: z.string().trim().min(2).max(100),
  phone: mobilePhoneSchema,
  gender: z.enum(['female', 'male', 'other']).nullable().optional().default(null),
  pin: z.string().regex(/^\d{6}$/, 'Temporary PIN must be 6 digits'),
  shift_id: z.string().uuid().nullable().optional(),
  location_ids: z.array(z.string().uuid()).optional().default([]),
  wfh_allowed: z.number().int().min(0).max(1).optional().default(0),
  gps_required: z.number().int().min(0).max(1).nullable().optional().default(null),
  photo_required: z.number().int().min(0).max(1).nullable().optional().default(null),
  date_of_birth: z
    .string()
    .trim()
    .refine((v) => isValidDateOfBirth(v), 'Date of birth must be a valid YYYY-MM-DD date')
    .nullable()
    .optional()
    .default(null),
});

const updateEmployeeSchema = z.object({
  emp_code: z.string().trim().min(1).max(32).optional(),
  name: z.string().trim().min(2).max(100).optional(),
  phone: mobilePhoneSchema.optional(),
  gender: z.enum(['female', 'male', 'other']).nullable().optional(),
  date_of_birth: z
    .string()
    .trim()
    .refine((v) => isValidDateOfBirth(v), 'Date of birth must be a valid YYYY-MM-DD date')
    .nullable()
    .optional(),
  shift_id: z.string().uuid().nullable().optional(),
  location_ids: z.array(z.string().uuid()).optional(),
  wfh_allowed: z.number().int().min(0).max(1).optional(),
  gps_required: z.number().int().min(0).max(1).nullable().optional(),
  photo_required: z.number().int().min(0).max(1).nullable().optional(),
  active: z.number().int().min(0).max(1).optional(),
});

const resetPinSchema = z.object({
  pin: z.string().regex(/^\d{6}$/, 'Temporary PIN must be 6 digits'),
});

const locationSchema = z.object({
  name: z.string().trim().min(2).max(100),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radius_m: z.number().int().min(10).max(50_000),
  static_ips: z.string().trim().max(1000).nullable().optional(),
  active: z.number().int().min(0).max(1).optional().default(1),
});

const shiftSchema = z.object({
  name: z.string().trim().min(2).max(100),
  start_time: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:mm format'),
  end_time: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:mm format'),
  earliest_in_min: z.number().int().min(0).max(720).default(60),
  grace_late_min: z.number().int().min(0).max(1440).default(15),
  punch_out_window_min: z.number().int().min(0).max(1440).default(120),
  timeout_hours: z.number().min(1).max(24).default(12),
  timeout_action: z.enum(['flag', 'auto_close']).default('flag'),
});

const settingsSchema = z.object({
  match_threshold: z.number().min(0.1).max(1.2).optional().default(0.5),
  min_gps_accuracy_m: z.number().int().min(5).max(5000).optional().default(50),
  liveness_required: z.number().int().min(0).max(1).optional().default(1),
  selfie_retention_days: z.number().int().min(1).max(3650).optional().default(90),
  one_punch_per_day: z.number().int().min(0).max(1).optional().default(1),
  allow_self_face_reg: z.number().int().min(0).max(1).optional().default(0),
  lookalike_margin: z.number().min(0).max(0.5).optional().default(0),
  min_face_det_score: z.number().min(0).max(1).optional().default(0.5),
  min_face_size_px: z.number().int().min(20).max(1000).optional().default(80),
  min_brightness: z.number().int().min(0).max(255).optional().default(45),
  max_blur: z.number().min(1).max(200).optional().default(25),
  audit_sample_pct: z.number().int().min(0).max(100).optional().default(5),
  rereg_avg_dist_limit: z.number().min(0.1).max(1.2).optional().default(0.45),
  rereg_pending_count_limit: z.number().int().min(1).max(10).optional().default(3),
  rereg_spread_max: z.number().min(0.05).max(1.5).optional().default(0.4),
  rereg_spread_min: z.number().min(0).max(0.5).optional().default(0.1),
  weekly_off_days: z.string().max(32).optional(),
  emp_code_start: z
    .string()
    .trim()
    .refine((v) => isValidEmpCodeStart(v), {
      message: 'First employee code must be 1–24 characters and end with a number (e.g. EMP001)',
    })
    .optional(),
  block_shared_device: z.number().int().min(0).max(1).optional().default(1),
  require_device_approval: z.number().int().min(0).max(1).optional().default(1),
  gps_required: z.number().int().min(0).max(1).optional().default(1),
  photo_required: z.number().int().min(0).max(1).optional().default(1),
  emp_gps_override: z.number().int().min(0).max(1).optional().default(0),
  emp_photo_override: z.number().int().min(0).max(1).optional().default(0),
  half_day_enabled: z.number().int().min(0).max(1).optional().default(0),
  half_day_hours: z.number().min(0.5).max(12).optional().default(4),
  full_day_hours: z.number().min(1).max(24).optional().default(8),
});

const manualPunchSchema = z.object({
  employee_id: z.string().uuid(),
  type: z.enum(['in', 'out']),
  effective_time: z.string().datetime(),
  location_id: z.string().uuid().nullable().optional(),
  reason: z.string().trim().min(3).max(300),
});

const editPunchTimeSchema = z.object({
  effective_time: z.string().datetime(),
  reason: z.string().trim().min(3).max(300),
});

const reviewSchema = z.object({
  note: z.string().trim().max(300).optional(),
});

// ==================== EMPLOYEES ====================

adminRoutes.get('/employees', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const rows = await c.env.DB.prepare(
    `SELECT e.id, e.tenant_id, e.emp_code, e.name, e.phone, e.gender, e.date_of_birth, e.must_change_pin,
            e.failed_pin_count, e.locked_until, e.shift_id, e.face_consent_at,
            e.rereg_requested, e.wfh_allowed, e.gps_required, e.photo_required, e.active, e.created_at,
            s.name as shift_name,
            COALESCE(h.rereg_flag, 0) as rereg_flag,
            h.rereg_reason as rereg_reason,
            (SELECT COUNT(*) FROM employee_faces f WHERE f.employee_id = e.id AND f.tenant_id = e.tenant_id AND f.status = 'approved') as face_count,
            (SELECT COUNT(*) FROM employee_faces f WHERE f.employee_id = e.id AND f.tenant_id = e.tenant_id AND f.status = 'pending') as pending_face_count,
            (SELECT ROUND(AVG(f.quality_score))
               FROM employee_faces f
              WHERE f.employee_id = e.id
                AND f.tenant_id = e.tenant_id
                AND f.quality_score IS NOT NULL
                AND f.status = CASE
                  WHEN EXISTS (SELECT 1 FROM employee_faces p WHERE p.employee_id = e.id AND p.tenant_id = e.tenant_id AND p.status = 'pending')
                  THEN 'pending'
                  ELSE 'approved'
                END) as avg_face_quality
     FROM employees e
     LEFT JOIN shifts s ON s.id = e.shift_id AND s.tenant_id = e.tenant_id
     LEFT JOIN employee_face_health h ON h.employee_id = e.id AND h.tenant_id = e.tenant_id
     WHERE e.tenant_id = ?
     ORDER BY e.created_at DESC`
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();

  const locLinks = await c.env.DB.prepare(
    'SELECT employee_id, location_id FROM employee_locations WHERE tenant_id = ?'
  )
    .bind(tenantId)
    .all<{ employee_id: string; location_id: string }>();

  const locMap = new Map<string, string[]>();
  for (const link of locLinks.results) {
    const arr = locMap.get(link.employee_id) ?? [];
    arr.push(link.location_id);
    locMap.set(link.employee_id, arr);
  }

  const employees = rows.results.map((r) => ({
    ...r,
    location_ids: locMap.get(String(r.id)) ?? [],
  }));

  return c.json({ employees });
});

adminRoutes.post('/employees', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = createEmployeeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: parsed.error.issues[0]?.message || 'Invalid employee payload',
        details: parsed.error.flatten(),
      },
      400
    );
  }

  const data = parsed.data;
  const needsSettings =
    !((data.emp_code ?? '').trim()) || data.gps_required !== null || data.photo_required !== null;
  const settings = needsSettings ? await getTenantSettings(c.env.DB, tenantId) : null;

  if (data.gps_required !== null && settings && !(settings.sa_gps_control === 1 && settings.emp_gps_override === 1)) {
    return c.json({ error: 'Per-employee GPS override is not enabled for this organization' }, 403);
  }
  if (
    data.photo_required !== null &&
    settings &&
    !(settings.sa_photo_control === 1 && settings.emp_photo_override === 1)
  ) {
    return c.json({ error: 'Per-employee Photo override is not enabled for this organization' }, 403);
  }

  let empCode = (data.emp_code ?? '').trim();
  if (!empCode) {
    const codeRows = await c.env.DB.prepare('SELECT emp_code FROM employees WHERE tenant_id = ?')
      .bind(tenantId)
      .all<{ emp_code: string }>();
    empCode = computeNextEmpCode(
      settings!.emp_code_start || DEFAULT_EMP_CODE_START,
      codeRows.results.map((r) => r.emp_code)
    );
  }

  const dup = await c.env.DB.prepare(
    'SELECT id FROM employees WHERE tenant_id = ? AND (phone = ? OR emp_code = ?)'
  )
    .bind(tenantId, data.phone, empCode)
    .first();
  if (dup) {
    return c.json({ error: 'Phone number or employee code already exists in this tenant' }, 409);
  }

  if (data.shift_id) {
    const shift = await c.env.DB.prepare(
      'SELECT id FROM shifts WHERE id = ? AND tenant_id = ?'
    )
      .bind(data.shift_id, tenantId)
      .first();
    if (!shift) {
      return c.json({ error: 'Shift not found in this tenant' }, 400);
    }
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const { hash, salt } = await hashSecret(data.pin);

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO employees (id, tenant_id, emp_code, name, phone, gender, date_of_birth, pin_hash, pin_salt, must_change_pin, shift_id, wfh_allowed, gps_required, photo_required, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 1, ?)`
    ).bind(
      id,
      tenantId,
      empCode,
      data.name,
      data.phone,
      data.gender ?? null,
      data.date_of_birth ?? null,
      hash,
      salt,
      data.shift_id ?? null,
      data.wfh_allowed,
      data.gps_required ?? null,
      data.photo_required ?? null,
      now
    ),
  ];

  let targetLocationIds = data.location_ids;
  if (targetLocationIds.length === 0) {
    const allActiveLocs = await c.env.DB.prepare(
      'SELECT id FROM locations WHERE tenant_id = ? AND active = 1'
    )
      .bind(tenantId)
      .all<{ id: string }>();
    targetLocationIds = allActiveLocs.results.map((l) => l.id);
  }

  for (const locId of targetLocationIds) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO employee_locations (tenant_id, employee_id, location_id)
         SELECT ?, ?, id FROM locations WHERE id = ? AND tenant_id = ?`
      ).bind(tenantId, id, locId, tenantId)
    );
  }

  await c.env.DB.batch(stmts);

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'create_employee',
    employeeId: id,
    newValue: {
      emp_code: empCode,
      name: data.name,
      phone: data.phone,
      wfh_allowed: data.wfh_allowed,
      gps_required: data.gps_required ?? null,
      photo_required: data.photo_required ?? null,
    },
    reason: 'Admin created employee',
  });

  return c.json({ id, emp_code: empCode }, 201);
});

adminRoutes.get('/employees/:id', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const empId = c.req.param('id');

  const emp = await c.env.DB.prepare(
    `SELECT id, tenant_id, emp_code, name, phone, must_change_pin, failed_pin_count,
            locked_until, shift_id, face_consent_at, wfh_allowed, gps_required, photo_required, active, created_at
     FROM employees WHERE id = ? AND tenant_id = ?`
  )
    .bind(empId, tenantId)
    .first();

  if (!emp) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const [locs, faces, devices] = await Promise.all([
    c.env.DB.prepare(
      'SELECT location_id FROM employee_locations WHERE tenant_id = ? AND employee_id = ?'
    )
      .bind(tenantId, empId)
      .all<{ location_id: string }>(),
    c.env.DB.prepare(
      'SELECT id, photo_r2_key, status, quality_score, created_at FROM employee_faces WHERE tenant_id = ? AND employee_id = ? ORDER BY created_at ASC'
    )
      .bind(tenantId, empId)
      .all<{
        id: string;
        photo_r2_key: string;
        status: 'approved' | 'pending';
        quality_score: number | null;
        created_at: string;
      }>(),
    c.env.DB.prepare(
      'SELECT * FROM devices WHERE tenant_id = ? AND employee_id = ? ORDER BY last_seen_at DESC'
    )
      .bind(tenantId, empId)
      .all(),
  ]);

  const facePhotos = await Promise.all(
    faces.results.map(async (f) => ({
      id: f.id,
      photo_url: await signFileUrl(f.photo_r2_key, c.env.FILE_SIGNING_SECRET, 600),
      status: f.status ?? 'approved',
      quality_score: f.quality_score ?? null,
      created_at: f.created_at,
    }))
  );

  return c.json({
    employee: {
      ...emp,
      location_ids: locs.results.map((l) => l.location_id),
    },
    faces: facePhotos,
    devices: devices.results,
  });
});

adminRoutes.patch('/employees/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = updateEmployeeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: parsed.error.issues[0]?.message || 'Invalid employee update',
        details: parsed.error.flatten(),
      },
      400
    );
  }

  const existing = await c.env.DB.prepare(
    'SELECT id, emp_code, name, phone, shift_id, wfh_allowed, gps_required, photo_required, active FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(empId, tenantId)
    .first<Record<string, unknown>>();
  if (!existing) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const data = parsed.data;
  if (data.gps_required !== undefined || data.photo_required !== undefined) {
    const settings = await getTenantSettings(c.env.DB, tenantId);
    if (
      data.gps_required !== undefined &&
      !(settings.sa_gps_control === 1 && settings.emp_gps_override === 1)
    ) {
      return c.json({ error: 'Per-employee GPS control is not enabled for this organization' }, 403);
    }
    if (
      data.photo_required !== undefined &&
      !(settings.sa_photo_control === 1 && settings.emp_photo_override === 1)
    ) {
      return c.json({ error: 'Per-employee Photo control is not enabled for this organization' }, 403);
    }
  }

  if (data.emp_code !== undefined || data.phone !== undefined) {
    const nextCode = data.emp_code ?? String(existing.emp_code);
    const nextPhone = data.phone ?? String(existing.phone);
    const dup = await c.env.DB.prepare(
      'SELECT id FROM employees WHERE tenant_id = ? AND id != ? AND (phone = ? OR emp_code = ?)'
    )
      .bind(tenantId, empId, nextPhone, nextCode)
      .first();
    if (dup) {
      return c.json({ error: 'Phone number or employee code already exists in this tenant' }, 409);
    }
  }

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE employees
       SET emp_code = COALESCE(?, emp_code),
           name = COALESCE(?, name),
           phone = COALESCE(?, phone),
           gender = CASE WHEN ? THEN ? ELSE gender END,
           date_of_birth = CASE WHEN ? THEN ? ELSE date_of_birth END,
           shift_id = CASE WHEN ? THEN ? ELSE shift_id END,
           wfh_allowed = COALESCE(?, wfh_allowed),
           gps_required = CASE WHEN ? THEN ? ELSE gps_required END,
           photo_required = CASE WHEN ? THEN ? ELSE photo_required END,
           active = COALESCE(?, active)
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      data.emp_code ?? null,
      data.name ?? null,
      data.phone ?? null,
      data.gender !== undefined ? 1 : 0,
      data.gender ?? null,
      data.date_of_birth !== undefined ? 1 : 0,
      data.date_of_birth ?? null,
      data.shift_id !== undefined ? 1 : 0,
      data.shift_id ?? null,
      data.wfh_allowed ?? null,
      data.gps_required !== undefined ? 1 : 0,
      data.gps_required ?? null,
      data.photo_required !== undefined ? 1 : 0,
      data.photo_required ?? null,
      data.active ?? null,
      empId,
      tenantId
    ),
  ];

  if (data.location_ids !== undefined) {
    stmts.push(
      c.env.DB.prepare(
        'DELETE FROM employee_locations WHERE tenant_id = ? AND employee_id = ?'
      ).bind(tenantId, empId)
    );
    for (const locId of data.location_ids) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO employee_locations (tenant_id, employee_id, location_id)
           SELECT ?, ?, id FROM locations WHERE id = ? AND tenant_id = ?`
        ).bind(tenantId, empId, locId, tenantId)
      );
    }
  }

  await c.env.DB.batch(stmts);

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: data.active === 0 ? 'deactivate_employee' : 'update_employee',
    employeeId: empId,
    oldValue: existing,
    newValue: data,
    reason:
      data.active === 0
        ? 'Admin temporarily deactivated employee (photos & history preserved)'
        : 'Admin updated employee',
  });

  return c.json({ ok: true });
});

async function permanentlyDeleteEmployees(
  db: D1Database,
  bucket: R2Bucket,
  tenantId: string,
  employeeIds: string[]
): Promise<Array<{ id: string; emp_code: string; name: string }>> {
  if (employeeIds.length === 0) return [];
  const placeholders = employeeIds.map(() => '?').join(', ');

  const existingRes = await db
    .prepare(
      `SELECT id, emp_code, name FROM employees WHERE tenant_id = ? AND id IN (${placeholders})`
    )
    .bind(tenantId, ...employeeIds)
    .all<{ id: string; emp_code: string; name: string }>();

  const targetIds = existingRes.results.map((r) => r.id);
  if (targetIds.length === 0) return [];
  const idPlaceholders = targetIds.map(() => '?').join(', ');

  const [faceKeys, selfieKeys] = await Promise.all([
    db
      .prepare(
        `SELECT photo_r2_key FROM employee_faces WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds)
      .all<{ photo_r2_key: string }>(),
    db
      .prepare(
        `SELECT selfie_r2_key FROM punches WHERE tenant_id = ? AND employee_id IN (${idPlaceholders}) AND selfie_r2_key IS NOT NULL`
      )
      .bind(tenantId, ...targetIds)
      .all<{ selfie_r2_key: string }>(),
  ]);

  const r2Keys: string[] = [];
  for (const r of faceKeys.results) {
    if (r.photo_r2_key) r2Keys.push(r.photo_r2_key);
  }
  for (const r of selfieKeys.results) {
    if (r.selfie_r2_key) r2Keys.push(r.selfie_r2_key);
  }
  if (r2Keys.length > 0) {
    await Promise.allSettled(r2Keys.map((k) => bucket.delete(k)));
  }

  await db.batch([
    db
      .prepare(
        `DELETE FROM leave_requests WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds),
    db
      .prepare(
        `DELETE FROM employee_leave_balances WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds),
    db
      .prepare(
        `DELETE FROM employee_face_health WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds),
    db
      .prepare(
        `DELETE FROM employee_locations WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds),
    db
      .prepare(
        `DELETE FROM employee_faces WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds),
    db
      .prepare(
        `DELETE FROM devices WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds),
    db
      .prepare(
        `DELETE FROM punches WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds),
    db
      .prepare(
        `DELETE FROM audit_log WHERE tenant_id = ? AND employee_id IN (${idPlaceholders})`
      )
      .bind(tenantId, ...targetIds),
    db
      .prepare(`DELETE FROM employees WHERE tenant_id = ? AND id IN (${idPlaceholders})`)
      .bind(tenantId, ...targetIds),
  ]);

  return existingRes.results;
}

adminRoutes.delete('/employees/:id/permanent', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');

  const deleted = await permanentlyDeleteEmployees(c.env.DB, c.env.SELFIE_BUCKET, tenantId, [empId]);
  if (deleted.length === 0) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'permanent_delete_employee',
    oldValue: deleted[0],
    reason: `Admin permanently deleted ${deleted[0].name} (${deleted[0].emp_code})`,
  });

  return c.json({ ok: true, count: 1 });
});

adminRoutes.delete('/employees/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');

  const existing = await c.env.DB.prepare(
    'SELECT id FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(empId, tenantId)
    .first();
  if (!existing) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  await c.env.DB.prepare('UPDATE employees SET active = 0 WHERE id = ? AND tenant_id = ?')
    .bind(empId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'deactivate_employee',
    employeeId: empId,
    reason: 'Admin temporarily deactivated employee (photos & history preserved)',
  });

  return c.json({ ok: true });
});

const bulkStatusSchema = z.object({
  employee_ids: z.array(z.string().uuid()).min(1).max(200),
  active: z.number().int().min(0).max(1),
});

const bulkWfhSchema = z.object({
  employee_ids: z.array(z.string().uuid()).min(1).max(200),
  wfh_allowed: z.number().int().min(0).max(1),
});

const bulkDeleteSchema = z.object({
  employee_ids: z.array(z.string().uuid()).min(1).max(200),
});

adminRoutes.post('/employees/bulk-wfh', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = bulkWfhSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid bulk WFH payload', details: parsed.error.flatten() }, 400);
  }

  const { employee_ids, wfh_allowed } = parsed.data;
  const stmts = employee_ids.map((empId) =>
    c.env.DB.prepare(
      'UPDATE employees SET wfh_allowed = ? WHERE id = ? AND tenant_id = ?'
    ).bind(wfh_allowed, empId, tenantId)
  );
  if (stmts.length > 0) {
    await c.env.DB.batch(stmts);
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: wfh_allowed === 1 ? 'bulk_enable_wfh' : 'bulk_disable_wfh',
    newValue: { employee_ids, wfh_allowed },
    reason: `Admin ${wfh_allowed === 1 ? 'enabled' : 'disabled'} WFH for ${employee_ids.length} employee(s)`,
  });

  return c.json({ ok: true, count: employee_ids.length });
});

const bulkSettingsSchema = z.object({
  employee_ids: z.array(z.string().uuid()).min(1).max(500),
  active: z.number().int().min(0).max(1).optional(),
  wfh_allowed: z.number().int().min(0).max(1).optional(),
  gps_required: z.number().int().min(0).max(1).nullable().optional(),
  photo_required: z.number().int().min(0).max(1).nullable().optional(),
  shift_id: z.string().uuid().nullable().optional(),
});

adminRoutes.post('/employees/bulk-settings', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = bulkSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid bulk settings payload', details: parsed.error.flatten() }, 400);
  }

  const data = parsed.data;
  if (
    data.active === undefined &&
    data.wfh_allowed === undefined &&
    data.gps_required === undefined &&
    data.photo_required === undefined &&
    data.shift_id === undefined
  ) {
    return c.json({ error: 'Select at least one setting to update' }, 400);
  }

  if (data.shift_id) {
    const validShift = await c.env.DB.prepare(
      'SELECT id FROM shifts WHERE id = ? AND tenant_id = ?'
    )
      .bind(data.shift_id, tenantId)
      .first();
    if (!validShift) {
      return c.json({ error: 'Invalid shift' }, 400);
    }
  }

  if (data.gps_required !== undefined || data.photo_required !== undefined) {
    const settings = await getTenantSettings(c.env.DB, tenantId);
    if (
      data.gps_required !== undefined &&
      !(settings.sa_gps_control === 1 && settings.emp_gps_override === 1)
    ) {
      return c.json({ error: 'Per-employee GPS control is not enabled for this organization' }, 403);
    }
    if (
      data.photo_required !== undefined &&
      !(settings.sa_photo_control === 1 && settings.emp_photo_override === 1)
    ) {
      return c.json({ error: 'Per-employee Photo control is not enabled for this organization' }, 403);
    }
  }

  const uniqueIds = Array.from(new Set(data.employee_ids));
  const stmts = uniqueIds.map((empId) =>
    c.env.DB.prepare(
      `UPDATE employees
       SET active = COALESCE(?, active),
           wfh_allowed = COALESCE(?, wfh_allowed),
           gps_required = CASE WHEN ? THEN ? ELSE gps_required END,
           photo_required = CASE WHEN ? THEN ? ELSE photo_required END,
           shift_id = CASE WHEN ? THEN ? ELSE shift_id END
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      data.active ?? null,
      data.wfh_allowed ?? null,
      data.gps_required !== undefined ? 1 : 0,
      data.gps_required ?? null,
      data.photo_required !== undefined ? 1 : 0,
      data.photo_required ?? null,
      data.shift_id !== undefined ? 1 : 0,
      data.shift_id ?? null,
      empId,
      tenantId
    )
  );
  for (let i = 0; i < stmts.length; i += 100) {
    await c.env.DB.batch(stmts.slice(i, i + 100));
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'bulk_update_employee_settings',
    newValue: { ...data, employee_ids: uniqueIds },
    reason: `Admin updated settings for ${uniqueIds.length} employee(s)`,
  });

  return c.json({ ok: true, count: uniqueIds.length });
});

adminRoutes.post('/employees/bulk-delete', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = bulkDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid bulk delete payload', details: parsed.error.flatten() }, 400);
  }

  const deleted = await permanentlyDeleteEmployees(
    c.env.DB,
    c.env.SELFIE_BUCKET,
    tenantId,
    parsed.data.employee_ids
  );

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'bulk_permanent_delete_employees',
    oldValue: { employees: deleted },
    reason: `Admin permanently deleted ${deleted.length} employee(s)`,
  });

  return c.json({ ok: true, count: deleted.length });
});

const bulkEmployeeItemSchema = z.object({
  row: z.number().int().min(1).optional(),
  emp_code: z.string().trim().max(32).optional(),
  name: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(6).max(30),
  pin: z.string().trim().max(12).optional(),
  shift_id: z.string().uuid().nullable().optional(),
  location_mode: z.enum(['all', 'none', 'selected']).optional().default('all'),
  location_ids: z.array(z.string().uuid()).optional().default([]),
  wfh_allowed: z.number().int().min(0).max(1).optional().default(0),
});

const bulkEmployeesSchema = z.object({
  employees: z.array(z.unknown()).min(1).max(25),
});

adminRoutes.post('/employees/bulk', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsedEnvelope = bulkEmployeesSchema.safeParse(body);
  if (!parsedEnvelope.success) {
    return c.json(
      { error: 'Invalid bulk import payload (expected 1–25 rows per batch)', details: parsedEnvelope.error.flatten() },
      400
    );
  }

  const [settings, existingRows, shiftRows, activeLocationRows] = await Promise.all([
    getTenantSettings(c.env.DB, tenantId),
    c.env.DB.prepare('SELECT emp_code, phone FROM employees WHERE tenant_id = ?')
      .bind(tenantId)
      .all<{ emp_code: string; phone: string }>(),
    c.env.DB.prepare('SELECT id FROM shifts WHERE tenant_id = ?')
      .bind(tenantId)
      .all<{ id: string }>(),
    c.env.DB.prepare('SELECT id FROM locations WHERE tenant_id = ? AND active = 1')
      .bind(tenantId)
      .all<{ id: string }>(),
  ]);

  const existingPhones = new Set<string>();
  const existingCodesLower = new Set<string>();
  const runningCodes: string[] = [];
  for (const r of existingRows.results) {
    existingPhones.add(r.phone);
    const norm = normalizeTenDigitPhone(r.phone);
    if (norm) existingPhones.add(norm);
    existingCodesLower.add(r.emp_code.toLowerCase());
    runningCodes.push(r.emp_code);
  }

  const validShiftIds = new Set(shiftRows.results.map((s) => s.id));
  const activeLocationIds = activeLocationRows.results.map((l) => l.id);
  const activeLocationSet = new Set(activeLocationIds);
  const empCodeStart = settings.emp_code_start || DEFAULT_EMP_CODE_START;

  const created: Array<{ row?: number; id: string; emp_code: string; name: string; phone: string }> = [];
  const skipped: Array<{ row?: number; emp_code?: string; name?: string; phone?: string; reason: string }> = [];
  const errors: Array<{ row?: number; emp_code?: string; name?: string; phone?: string; error: string }> = [];

  const stmts: D1PreparedStatement[] = [];
  const now = new Date().toISOString();

  for (let idx = 0; idx < parsedEnvelope.data.employees.length; idx++) {
    const rawItem = parsedEnvelope.data.employees[idx];
    const parsedItem = bulkEmployeeItemSchema.safeParse(rawItem);
    const rawObj = (rawItem && typeof rawItem === 'object' ? rawItem : {}) as Record<string, unknown>;
    const rowNum = typeof rawObj.row === 'number' ? rawObj.row : idx + 1;

    if (!parsedItem.success) {
      errors.push({
        row: rowNum,
        emp_code: typeof rawObj.emp_code === 'string' ? rawObj.emp_code : undefined,
        name: typeof rawObj.name === 'string' ? rawObj.name : undefined,
        phone: typeof rawObj.phone === 'string' ? rawObj.phone : undefined,
        error: parsedItem.error.issues[0]?.message || 'Invalid employee row',
      });
      continue;
    }

    const item = parsedItem.data;
    const phone10 = normalizeTenDigitPhone(item.phone);
    if (!phone10) {
      errors.push({
        row: rowNum,
        emp_code: item.emp_code || undefined,
        name: item.name,
        phone: item.phone,
        error: 'Phone must be a valid 10-digit number (e.g. 9876543210)',
      });
      continue;
    }

    if (existingPhones.has(phone10)) {
      skipped.push({
        row: rowNum,
        emp_code: item.emp_code || undefined,
        name: item.name,
        phone: phone10,
        reason: 'Duplicate phone number',
      });
      continue;
    }

    let pin = (item.pin ?? '').trim();
    if (!pin) {
      pin = deriveDefaultPinFromPhone(phone10);
    }
    if (!/^\d{6}$/.test(pin)) {
      errors.push({
        row: rowNum,
        emp_code: item.emp_code || undefined,
        name: item.name,
        phone: phone10,
        error: 'Temp PIN must be 6 digits',
      });
      continue;
    }

    if (item.shift_id && !validShiftIds.has(item.shift_id)) {
      errors.push({
        row: rowNum,
        emp_code: item.emp_code || undefined,
        name: item.name,
        phone: phone10,
        error: 'Shift not found in this tenant',
      });
      continue;
    }

    let targetLocationIds: string[] = [];
    if (item.location_mode === 'all') {
      targetLocationIds = activeLocationIds;
    } else if (item.location_mode === 'selected') {
      const unknownLoc = item.location_ids.find((id) => !activeLocationSet.has(id));
      if (unknownLoc) {
        errors.push({
          row: rowNum,
          emp_code: item.emp_code || undefined,
          name: item.name,
          phone: phone10,
          error: 'One or more selected locations are not active in this tenant',
        });
        continue;
      }
      targetLocationIds = item.location_ids;
    }

    let empCode = (item.emp_code ?? '').trim();
    if (empCode) {
      if (existingCodesLower.has(empCode.toLowerCase())) {
        skipped.push({
          row: rowNum,
          emp_code: empCode,
          name: item.name,
          phone: phone10,
          reason: 'Duplicate employee code',
        });
        continue;
      }
    } else {
      empCode = computeNextEmpCode(empCodeStart, runningCodes);
    }

    const id = crypto.randomUUID();
    const { hash, salt } = await hashSecret(pin);

    existingPhones.add(phone10);
    existingCodesLower.add(empCode.toLowerCase());
    runningCodes.push(empCode);

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO employees (id, tenant_id, emp_code, name, phone, pin_hash, pin_salt, must_change_pin, shift_id, wfh_allowed, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1, ?)`
      ).bind(
        id,
        tenantId,
        empCode,
        item.name,
        phone10,
        hash,
        salt,
        item.shift_id ?? null,
        item.wfh_allowed,
        now
      )
    );

    for (const locId of targetLocationIds) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO employee_locations (tenant_id, employee_id, location_id)
           VALUES (?, ?, ?)`
        ).bind(tenantId, id, locId)
      );
    }

    created.push({ row: rowNum, id, emp_code: empCode, name: item.name, phone: phone10 });
  }

  if (stmts.length > 0) {
    await c.env.DB.batch(stmts);
    await writeAuditLog(c.env.DB, {
      tenantId,
      actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
      actorId: session.sub,
      action: 'bulk_create_employees',
      newValue: {
        created_count: created.length,
        skipped_count: skipped.length,
        error_count: errors.length,
        emp_codes: created.map((e) => e.emp_code),
      },
      reason: `Admin bulk imported ${created.length} employee(s) (${skipped.length} skipped, ${errors.length} error(s))`,
    });
  }

  return c.json({ created, skipped, errors });
});

adminRoutes.post('/employees/bulk-status', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = bulkStatusSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid bulk status payload', details: parsed.error.flatten() }, 400);
  }

  const { employee_ids, active } = parsed.data;
  const stmts: D1PreparedStatement[] = [];

  for (const empId of employee_ids) {
    stmts.push(
      c.env.DB.prepare(
        'UPDATE employees SET active = ? WHERE id = ? AND tenant_id = ?'
      ).bind(active, empId, tenantId)
    );
  }

  if (stmts.length > 0) {
    await c.env.DB.batch(stmts);
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: active === 1 ? 'bulk_activate_employees' : 'bulk_deactivate_employees',
    newValue: { employee_ids, active },
    reason:
      active === 1
        ? `Admin activated ${employee_ids.length} employee(s)`
        : `Admin temporarily deactivated ${employee_ids.length} employee(s) (photos & history preserved)`,
  });

  return c.json({ ok: true, count: employee_ids.length, active });
});

adminRoutes.post('/employees/:id/faces', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');

  const emp = await c.env.DB.prepare(
    'SELECT id FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(empId, tenantId)
    .first();
  if (!emp) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const form = await c.req.formData();
  const parsedForm = parseFaceRegistrationFormData(form, MIN_REGISTRATION_QUALITY_SCORE);
  if (!parsedForm.ok) {
    return c.json({ error: parsedForm.error }, 400);
  }
  const { descriptors, photos, qualityScores } = parsedForm.data;

  // Delete prior face photos/descriptors if re-capturing
  const prior = await c.env.DB.prepare(
    'SELECT photo_r2_key FROM employee_faces WHERE tenant_id = ? AND employee_id = ?'
  )
    .bind(tenantId, empId)
    .all<{ photo_r2_key: string }>();
  for (const row of prior.results) {
    await c.env.SELFIE_BUCKET.delete(row.photo_r2_key);
  }

  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare('DELETE FROM employee_faces WHERE tenant_id = ? AND employee_id = ?').bind(
      tenantId,
      empId
    ),
    c.env.DB.prepare(
      'UPDATE employees SET face_consent_at = ?, rereg_requested = 0 WHERE id = ? AND tenant_id = ?'
    ).bind(now, empId, tenantId),
  ];

  for (let i = 0; i < descriptors.length; i++) {
    const faceId = crypto.randomUUID();
    const r2Key = `tenants/${tenantId}/faces/${empId}/${faceId}.jpg`;
    const buf = await photos[i].arrayBuffer();
    await c.env.SELFIE_BUCKET.put(r2Key, buf, {
      httpMetadata: { contentType: photos[i].type || 'image/jpeg' },
    });
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO employee_faces (id, tenant_id, employee_id, descriptor_json, photo_r2_key, status, quality_score, created_at)
         VALUES (?, ?, ?, ?, ?, 'approved', ?, ?)`
      ).bind(faceId, tenantId, empId, JSON.stringify(descriptors[i]), r2Key, qualityScores[i], now)
    );
  }

  const { regSpread, regMinGap } = computeDescriptorSpread(descriptors);

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO employee_face_health (
         tenant_id, employee_id, avg_best_10, mismatch_10, trend_90d,
         reg_spread, reg_min_gap, rereg_flag, rereg_reason, updated_at
       ) VALUES (?, ?, NULL, 0, NULL, ?, ?, 0, NULL, ?)
       ON CONFLICT(tenant_id, employee_id) DO UPDATE SET
         avg_best_10 = NULL,
         mismatch_10 = 0,
         trend_90d = NULL,
         reg_spread = excluded.reg_spread,
         reg_min_gap = excluded.reg_min_gap,
         rereg_flag = 0,
         rereg_reason = NULL,
         updated_at = excluded.updated_at`
    ).bind(tenantId, empId, regSpread, regMinGap, now)
  );

  await c.env.DB.batch(stmts);

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'register_faces',
    employeeId: empId,
    newValue: {
      photo_count: descriptors.length,
      quality_scores: qualityScores,
      consent_at: now,
      reg_spread: regSpread,
      reg_min_gap: regMinGap,
    },
    reason: 'Admin registered employee face photos with consent',
  });

  return c.json({ ok: true, count: descriptors.length, consent_at: now }, 201);
});

adminRoutes.delete('/employees/:id/faces', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');

  const prior = await c.env.DB.prepare(
    'SELECT photo_r2_key FROM employee_faces WHERE tenant_id = ? AND employee_id = ?'
  )
    .bind(tenantId, empId)
    .all<{ photo_r2_key: string }>();
  for (const row of prior.results) {
    await c.env.SELFIE_BUCKET.delete(row.photo_r2_key);
  }

  await c.env.DB.prepare(
    'DELETE FROM employee_faces WHERE tenant_id = ? AND employee_id = ?'
  )
    .bind(tenantId, empId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'delete_faces',
    employeeId: empId,
    reason: 'Admin deleted employee face data',
  });

  return c.json({ ok: true });
});

adminRoutes.post('/employees/:id/faces/approve', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');

  const emp = await c.env.DB.prepare(
    'SELECT id, name FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(empId, tenantId)
    .first<{ id: string; name: string }>();
  if (!emp) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const pendingFaces = await c.env.DB.prepare(
    `SELECT id, descriptor_json, quality_score
     FROM employee_faces
     WHERE tenant_id = ? AND employee_id = ? AND status = 'pending'`
  )
    .bind(tenantId, empId)
    .all<{ id: string; descriptor_json: string; quality_score: number | null }>();

  if (pendingFaces.results.length === 0) {
    return c.json({ error: 'No pending face photos to approve' }, 400);
  }

  // Delete old approved R2 photos before promoting pending ones
  const oldApproved = await c.env.DB.prepare(
    `SELECT photo_r2_key FROM employee_faces WHERE tenant_id = ? AND employee_id = ? AND status = 'approved'`
  )
    .bind(tenantId, empId)
    .all<{ photo_r2_key: string }>();
  for (const row of oldApproved.results) {
    await c.env.SELFIE_BUCKET.delete(row.photo_r2_key);
  }

  const descriptors: number[][] = [];
  for (const f of pendingFaces.results) {
    try {
      const parsed = JSON.parse(f.descriptor_json) as number[];
      if (Array.isArray(parsed) && parsed.length === 128) descriptors.push(parsed);
    } catch {
      // ignore malformed
    }
  }
  const { regSpread, regMinGap } = computeDescriptorSpread(descriptors);
  const now = new Date().toISOString();

  await c.env.DB.batch([
    c.env.DB.prepare(
      `DELETE FROM employee_faces WHERE tenant_id = ? AND employee_id = ? AND status = 'approved'`
    ).bind(tenantId, empId),
    c.env.DB.prepare(
      `UPDATE employee_faces SET status = 'approved' WHERE tenant_id = ? AND employee_id = ? AND status = 'pending'`
    ).bind(tenantId, empId),
    c.env.DB.prepare(
      `UPDATE employees
       SET rereg_requested = 0, face_consent_at = COALESCE(face_consent_at, ?)
       WHERE id = ? AND tenant_id = ?`
    ).bind(now, empId, tenantId),
    c.env.DB.prepare(
      `INSERT INTO employee_face_health (
         tenant_id, employee_id, avg_best_10, mismatch_10, trend_90d,
         reg_spread, reg_min_gap, rereg_flag, rereg_reason, updated_at
       ) VALUES (?, ?, NULL, 0, NULL, ?, ?, 0, NULL, ?)
       ON CONFLICT(tenant_id, employee_id) DO UPDATE SET
         avg_best_10 = NULL,
         mismatch_10 = 0,
         trend_90d = NULL,
         reg_spread = excluded.reg_spread,
         reg_min_gap = excluded.reg_min_gap,
         rereg_flag = 0,
         rereg_reason = NULL,
         updated_at = excluded.updated_at`
    ).bind(tenantId, empId, regSpread, regMinGap, now),
  ]);

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'approve_faces',
    employeeId: empId,
    newValue: {
      approved_count: pendingFaces.results.length,
      quality_scores: pendingFaces.results.map((f) => f.quality_score),
    },
    reason: `Admin approved ${pendingFaces.results.length} self-registered face photo(s) for ${emp.name}`,
  });

  return c.json({ ok: true, approved_count: pendingFaces.results.length });
});

adminRoutes.post('/employees/:id/faces/reject', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as { reason?: string } | null;
  const note = body?.reason?.trim() || 'Rejected by admin — please retake clear photos';

  const emp = await c.env.DB.prepare(
    'SELECT id, name FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(empId, tenantId)
    .first<{ id: string; name: string }>();
  if (!emp) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const pendingFaces = await c.env.DB.prepare(
    `SELECT photo_r2_key FROM employee_faces WHERE tenant_id = ? AND employee_id = ? AND status = 'pending'`
  )
    .bind(tenantId, empId)
    .all<{ photo_r2_key: string }>();
  for (const row of pendingFaces.results) {
    await c.env.SELFIE_BUCKET.delete(row.photo_r2_key);
  }

  await c.env.DB.prepare(
    `DELETE FROM employee_faces WHERE tenant_id = ? AND employee_id = ? AND status = 'pending'`
  )
    .bind(tenantId, empId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'reject_faces',
    employeeId: empId,
    reason: `${emp.name}: ${note}`,
  });

  return c.json({ ok: true });
});

adminRoutes.post('/employees/:id/request-rereg', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');

  const emp = await c.env.DB.prepare(
    'SELECT id, name FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(empId, tenantId)
    .first<{ id: string; name: string }>();
  if (!emp) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  await c.env.DB.prepare(
    'UPDATE employees SET rereg_requested = 1 WHERE id = ? AND tenant_id = ?'
  )
    .bind(empId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'request_rereg',
    employeeId: empId,
    reason: `Admin requested face re-registration for ${emp.name} (existing approved photos remain active)`,
  });

  return c.json({ ok: true });
});

adminRoutes.post('/employees/:id/reset-pin', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = resetPinSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid PIN format' }, 400);
  }

  const emp = await c.env.DB.prepare(
    'SELECT id FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(empId, tenantId)
    .first();
  if (!emp) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const { hash, salt } = await hashSecret(parsed.data.pin);
  await c.env.DB.prepare(
    `UPDATE employees
     SET pin_hash = ?, pin_salt = ?, must_change_pin = 1, failed_pin_count = 0, locked_until = NULL
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(hash, salt, empId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'reset_pin',
    employeeId: empId,
    reason: 'Admin reset employee PIN',
  });

  return c.json({ ok: true });
});

adminRoutes.get('/employees/:id/devices', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const empId = c.req.param('id');
  const rows = await c.env.DB.prepare(
    'SELECT * FROM devices WHERE tenant_id = ? AND employee_id = ? ORDER BY last_seen_at DESC'
  )
    .bind(tenantId, empId)
    .all();
  return c.json({ devices: rows.results });
});

adminRoutes.delete('/employees/:id/devices/:deviceRowId', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const empId = c.req.param('id');
  const deviceRowId = c.req.param('deviceRowId');

  const existing = await c.env.DB.prepare(
    'SELECT id, device_id FROM devices WHERE id = ? AND employee_id = ? AND tenant_id = ?'
  )
    .bind(deviceRowId, empId, tenantId)
    .first<{ id: string; device_id: string }>();
  if (!existing) {
    return c.json({ error: 'Device record not found' }, 404);
  }

  await c.env.DB.prepare(
    'DELETE FROM devices WHERE id = ? AND employee_id = ? AND tenant_id = ?'
  )
    .bind(deviceRowId, empId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'unbind_device',
    employeeId: empId,
    oldValue: { device_id: existing.device_id },
    reason: 'Admin unbound employee device',
  });

  return c.json({ ok: true });
});

// ==================== LOCATIONS ====================

adminRoutes.get('/my-ip', async (c) => {
  return c.json({ ip: getClientIp(c.req.raw) });
});

adminRoutes.get('/locations', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const rows = await c.env.DB.prepare(
    'SELECT * FROM locations WHERE tenant_id = ? ORDER BY created_at DESC'
  )
    .bind(tenantId)
    .all();
  return c.json({ locations: rows.results });
});

adminRoutes.post('/locations', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = locationSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid location payload', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  let normalizedStaticIps: string | null = null;
  if (d.static_ips !== undefined && d.static_ips !== null && d.static_ips.trim() !== '') {
    const parsedIps = parseStaticIpsInput(d.static_ips);
    if (!parsedIps.ok) {
      return c.json({ error: parsedIps.error }, 400);
    }
    if (parsedIps.normalized !== null) {
      const settings = await getTenantSettings(c.env.DB, tenantId);
      if (settings.sa_wifi_ip_control !== 1) {
        return c.json(
          { error: 'Office Wi-Fi Static IP fallback is locked by platform Superadmin' },
          403
        );
      }
      normalizedStaticIps = parsedIps.normalized;
    }
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO locations (id, tenant_id, name, lat, lng, radius_m, static_ips, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, tenantId, d.name, d.lat, d.lng, d.radius_m, normalizedStaticIps, d.active, now)
    .run();

  if (d.active === 1) {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO employee_locations (tenant_id, employee_id, location_id)
       SELECT e.tenant_id, e.id, ?
       FROM employees e
       WHERE e.tenant_id = ? AND e.active = 1
         AND NOT EXISTS (
           SELECT 1 FROM employee_locations el
           WHERE el.tenant_id = e.tenant_id AND el.employee_id = e.id
         )`
    )
      .bind(id, tenantId)
      .run();
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'create_location',
    newValue: { ...d, static_ips: normalizedStaticIps },
    reason: 'Admin created location',
  });

  return c.json({ id }, 201);
});

adminRoutes.patch('/locations/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const locId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = locationSchema.partial().safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid location update' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT * FROM locations WHERE id = ? AND tenant_id = ?'
  )
    .bind(locId, tenantId)
    .first();
  if (!existing) {
    return c.json({ error: 'Location not found' }, 404);
  }

  const d = parsed.data;
  const hasStaticIpsUpdate = d.static_ips !== undefined;
  let normalizedStaticIps: string | null = null;
  if (hasStaticIpsUpdate) {
    const parsedIps = parseStaticIpsInput(d.static_ips);
    if (!parsedIps.ok) {
      return c.json({ error: parsedIps.error }, 400);
    }
    if (parsedIps.normalized !== null) {
      const settings = await getTenantSettings(c.env.DB, tenantId);
      if (settings.sa_wifi_ip_control !== 1) {
        return c.json(
          { error: 'Office Wi-Fi Static IP fallback is locked by platform Superadmin' },
          403
        );
      }
    }
    normalizedStaticIps = parsedIps.normalized;
  }

  await c.env.DB.prepare(
    `UPDATE locations
     SET name = COALESCE(?, name),
         lat = COALESCE(?, lat),
         lng = COALESCE(?, lng),
         radius_m = COALESCE(?, radius_m),
         static_ips = CASE WHEN ? THEN ? ELSE static_ips END,
         active = COALESCE(?, active)
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(
      d.name ?? null,
      d.lat ?? null,
      d.lng ?? null,
      d.radius_m ?? null,
      hasStaticIpsUpdate ? 1 : 0,
      normalizedStaticIps,
      d.active ?? null,
      locId,
      tenantId
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'update_location',
    oldValue: existing,
    newValue: { ...d, ...(hasStaticIpsUpdate ? { static_ips: normalizedStaticIps } : {}) },
    reason: 'Admin updated location',
  });

  return c.json({ ok: true });
});

adminRoutes.delete('/locations/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const locId = c.req.param('id');
  await c.env.DB.prepare('DELETE FROM locations WHERE id = ? AND tenant_id = ?')
    .bind(locId, tenantId)
    .run();
  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'delete_location',
    oldValue: { location_id: locId },
    reason: 'Admin deleted location',
  });
  return c.json({ ok: true });
});

// ==================== SHIFTS ====================

adminRoutes.get('/shifts', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const rows = await c.env.DB.prepare(
    'SELECT * FROM shifts WHERE tenant_id = ? ORDER BY created_at ASC'
  )
    .bind(tenantId)
    .all();
  return c.json({ shifts: rows.results });
});

adminRoutes.post('/shifts', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = shiftSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid shift payload', details: parsed.error.flatten() }, 400);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const d = parsed.data;
  await c.env.DB.prepare(
    `INSERT INTO shifts (id, tenant_id, name, start_time, end_time, earliest_in_min, grace_late_min, punch_out_window_min, timeout_hours, timeout_action, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      tenantId,
      d.name,
      d.start_time,
      d.end_time,
      d.earliest_in_min,
      d.grace_late_min,
      d.punch_out_window_min,
      d.timeout_hours,
      d.timeout_action,
      now
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'create_shift',
    newValue: d,
    reason: 'Admin created shift',
  });

  return c.json({ id }, 201);
});

adminRoutes.patch('/shifts/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const shiftId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = shiftSchema.partial().safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid shift update' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT * FROM shifts WHERE id = ? AND tenant_id = ?'
  )
    .bind(shiftId, tenantId)
    .first();
  if (!existing) {
    return c.json({ error: 'Shift not found' }, 404);
  }

  const d = parsed.data;
  await c.env.DB.prepare(
    `UPDATE shifts
     SET name = COALESCE(?, name),
         start_time = COALESCE(?, start_time),
         end_time = COALESCE(?, end_time),
         earliest_in_min = COALESCE(?, earliest_in_min),
         grace_late_min = COALESCE(?, grace_late_min),
         punch_out_window_min = COALESCE(?, punch_out_window_min),
         timeout_hours = COALESCE(?, timeout_hours),
         timeout_action = COALESCE(?, timeout_action)
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(
      d.name ?? null,
      d.start_time ?? null,
      d.end_time ?? null,
      d.earliest_in_min ?? null,
      d.grace_late_min ?? null,
      d.punch_out_window_min ?? null,
      d.timeout_hours ?? null,
      d.timeout_action ?? null,
      shiftId,
      tenantId
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'update_shift',
    oldValue: existing,
    newValue: d,
    reason: 'Admin updated shift',
  });

  return c.json({ ok: true });
});

adminRoutes.delete('/shifts/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const shiftId = c.req.param('id');
  await c.env.DB.prepare('DELETE FROM shifts WHERE id = ? AND tenant_id = ?')
    .bind(shiftId, tenantId)
    .run();
  return c.json({ ok: true });
});

// ==================== SETTINGS ====================

adminRoutes.get('/settings', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const settings = await getTenantSettings(c.env.DB, tenantId);
  return c.json({ settings });
});

adminRoutes.put('/settings', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = settingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid settings payload', details: parsed.error.flatten() }, 400);
  }

  const d = parsed.data;
  const now = new Date().toISOString();
  const oldSettings = await getTenantSettings(c.env.DB, tenantId);
  const rawBody = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const pickNum = (k: keyof typeof oldSettings, parsedVal: number) =>
    rawBody[k] !== undefined ? parsedVal : Number(oldSettings[k]);

  if (oldSettings.sa_gps_control !== 1) {
    if (
      (rawBody.gps_required !== undefined && d.gps_required === 0) ||
      (rawBody.emp_gps_override !== undefined && d.emp_gps_override === 1)
    ) {
      return c.json(
        { error: 'GPS customization is locked by platform Superadmin for this organization' },
        403
      );
    }
  }
  if (oldSettings.sa_photo_control !== 1) {
    if (
      (rawBody.photo_required !== undefined && d.photo_required === 0) ||
      (rawBody.emp_photo_override !== undefined && d.emp_photo_override === 1)
    ) {
      return c.json(
        { error: 'Photo customization is locked by platform Superadmin for this organization' },
        403
      );
    }
  }

  const merged = {
    match_threshold: pickNum('match_threshold', d.match_threshold),
    min_gps_accuracy_m: pickNum('min_gps_accuracy_m', d.min_gps_accuracy_m),
    liveness_required: pickNum('liveness_required', d.liveness_required),
    selfie_retention_days: pickNum('selfie_retention_days', d.selfie_retention_days),
    one_punch_per_day: rawBody.one_punch_per_day !== undefined ? d.one_punch_per_day : oldSettings.one_punch_per_day,
    allow_self_face_reg:
      rawBody.allow_self_face_reg !== undefined
        ? d.allow_self_face_reg
        : oldSettings.allow_self_face_reg,
    lookalike_margin: pickNum('lookalike_margin', d.lookalike_margin),
    min_face_det_score: pickNum('min_face_det_score', d.min_face_det_score),
    min_face_size_px: pickNum('min_face_size_px', d.min_face_size_px),
    min_brightness: pickNum('min_brightness', d.min_brightness),
    max_blur: pickNum('max_blur', d.max_blur),
    audit_sample_pct: pickNum('audit_sample_pct', d.audit_sample_pct),
    rereg_avg_dist_limit: pickNum('rereg_avg_dist_limit', d.rereg_avg_dist_limit),
    rereg_pending_count_limit: pickNum('rereg_pending_count_limit', d.rereg_pending_count_limit),
    rereg_spread_max: pickNum('rereg_spread_max', d.rereg_spread_max),
    rereg_spread_min: pickNum('rereg_spread_min', d.rereg_spread_min),
    weekly_off_days:
      rawBody.weekly_off_days !== undefined
        ? parseWeeklyOffDays(String(rawBody.weekly_off_days)).join(',')
        : oldSettings.weekly_off_days,
    emp_code_start:
      rawBody.emp_code_start !== undefined && d.emp_code_start
        ? d.emp_code_start
        : oldSettings.emp_code_start || DEFAULT_EMP_CODE_START,
    block_shared_device:
      rawBody.block_shared_device !== undefined
        ? d.block_shared_device
        : oldSettings.block_shared_device,
    require_device_approval:
      rawBody.require_device_approval !== undefined
        ? d.require_device_approval
        : oldSettings.require_device_approval,
    gps_required:
      oldSettings.sa_gps_control === 1
        ? rawBody.gps_required !== undefined
          ? d.gps_required
          : oldSettings.gps_required
        : 1,
    photo_required:
      oldSettings.sa_photo_control === 1
        ? rawBody.photo_required !== undefined
          ? d.photo_required
          : oldSettings.photo_required
        : 1,
    emp_gps_override:
      oldSettings.sa_gps_control === 1
        ? rawBody.emp_gps_override !== undefined
          ? d.emp_gps_override
          : oldSettings.emp_gps_override
        : 0,
    emp_photo_override:
      oldSettings.sa_photo_control === 1
        ? rawBody.emp_photo_override !== undefined
          ? d.emp_photo_override
          : oldSettings.emp_photo_override
        : 0,
    half_day_enabled: pickNum('half_day_enabled', d.half_day_enabled),
    half_day_hours: pickNum('half_day_hours', d.half_day_hours),
    full_day_hours: pickNum('full_day_hours', d.full_day_hours),
  };

  if (
    (merged.half_day_enabled === 1 ||
      rawBody.half_day_hours !== undefined ||
      rawBody.full_day_hours !== undefined) &&
    merged.full_day_hours <= merged.half_day_hours
  ) {
    return c.json(
      { error: 'Full-Day minimum hours must be greater than Half-Day minimum hours' },
      400
    );
  }

  await c.env.DB.prepare(
    `INSERT INTO settings (
       tenant_id, match_threshold, min_gps_accuracy_m, liveness_required,
       selfie_retention_days, one_punch_per_day, allow_self_face_reg, lookalike_margin,
       min_face_det_score, min_face_size_px, min_brightness, max_blur,
       audit_sample_pct, rereg_avg_dist_limit, rereg_pending_count_limit,
       rereg_spread_max, rereg_spread_min, weekly_off_days, emp_code_start,
       block_shared_device, require_device_approval,
       gps_required, photo_required, emp_gps_override, emp_photo_override,
       half_day_enabled, half_day_hours, full_day_hours, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET
       match_threshold = excluded.match_threshold,
       min_gps_accuracy_m = excluded.min_gps_accuracy_m,
       liveness_required = excluded.liveness_required,
       selfie_retention_days = excluded.selfie_retention_days,
       one_punch_per_day = excluded.one_punch_per_day,
       allow_self_face_reg = excluded.allow_self_face_reg,
       lookalike_margin = excluded.lookalike_margin,
       min_face_det_score = excluded.min_face_det_score,
       min_face_size_px = excluded.min_face_size_px,
       min_brightness = excluded.min_brightness,
       max_blur = excluded.max_blur,
       audit_sample_pct = excluded.audit_sample_pct,
       rereg_avg_dist_limit = excluded.rereg_avg_dist_limit,
       rereg_pending_count_limit = excluded.rereg_pending_count_limit,
       rereg_spread_max = excluded.rereg_spread_max,
       rereg_spread_min = excluded.rereg_spread_min,
       weekly_off_days = excluded.weekly_off_days,
       emp_code_start = excluded.emp_code_start,
       block_shared_device = excluded.block_shared_device,
       require_device_approval = excluded.require_device_approval,
       gps_required = excluded.gps_required,
       photo_required = excluded.photo_required,
       emp_gps_override = excluded.emp_gps_override,
       emp_photo_override = excluded.emp_photo_override,
       half_day_enabled = excluded.half_day_enabled,
       half_day_hours = excluded.half_day_hours,
       full_day_hours = excluded.full_day_hours,
       updated_at = excluded.updated_at`
  )
    .bind(
      tenantId,
      merged.match_threshold,
      merged.min_gps_accuracy_m,
      merged.liveness_required,
      merged.selfie_retention_days,
      merged.one_punch_per_day,
      merged.allow_self_face_reg,
      merged.lookalike_margin,
      merged.min_face_det_score,
      merged.min_face_size_px,
      merged.min_brightness,
      merged.max_blur,
      merged.audit_sample_pct,
      merged.rereg_avg_dist_limit,
      merged.rereg_pending_count_limit,
      merged.rereg_spread_max,
      merged.rereg_spread_min,
      merged.weekly_off_days,
      merged.emp_code_start,
      merged.block_shared_device,
      merged.require_device_approval,
      merged.gps_required,
      merged.photo_required,
      merged.emp_gps_override,
      merged.emp_photo_override,
      merged.half_day_enabled,
      merged.half_day_hours,
      merged.full_day_hours,
      now
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'update_settings',
    oldValue: oldSettings,
    newValue: merged,
    reason: 'Admin updated attendance rules',
  });

  return c.json({ settings: { tenant_id: tenantId, ...merged, updated_at: now } });
});

adminRoutes.patch('/settings/emp-code-start', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    emp_code_start: z
      .string()
      .trim()
      .refine((v) => isValidEmpCodeStart(v), {
        message: 'First employee code must be 1–24 characters and end with a number (e.g. EMP001)',
      }),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error:
          parsed.error.issues[0]?.message ||
          'First employee code must be 1–24 characters and end with a number (e.g. EMP001)',
      },
      400
    );
  }

  const oldSettings = await getTenantSettings(c.env.DB, tenantId);
  const now = new Date().toISOString();
  const nextStart = parsed.data.emp_code_start;

  await c.env.DB.prepare(
    `INSERT INTO settings (tenant_id, emp_code_start, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(tenant_id) DO UPDATE SET
       emp_code_start = excluded.emp_code_start,
       updated_at = excluded.updated_at`
  )
    .bind(tenantId, nextStart, now)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'update_emp_code_start',
    oldValue: { emp_code_start: oldSettings.emp_code_start },
    newValue: { emp_code_start: nextStart },
    reason: 'Admin updated starting employee code pattern',
  });

  const updated = await getTenantSettings(c.env.DB, tenantId);
  return c.json({ settings: updated });
});

adminRoutes.post('/branding', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;

  const existing = await c.env.DB.prepare(
    'SELECT id, name, short_name, logo_r2_key FROM tenants WHERE id = ?'
  )
    .bind(tenantId)
    .first<{
      id: string;
      name: string;
      short_name: string | null;
      logo_r2_key: string | null;
    }>();

  if (!existing) {
    return c.json({ error: 'Organization not found' }, 404);
  }

  let nextShortName: string | null = existing.short_name;
  let removeLogo = false;
  let logoFile: { arrayBuffer: () => Promise<ArrayBuffer>; type?: string } | null = null;
  let logo192File: { arrayBuffer: () => Promise<ArrayBuffer>; type?: string } | null = null;

  const ct = c.req.header('content-type') || '';
  if (ct.includes('multipart/form-data')) {
    const form = await c.req.formData();
    const rawShort = form.get('short_name');
    if (typeof rawShort === 'string') {
      const trimmed = rawShort.trim();
      if (trimmed.length > 20) {
        return c.json({ error: 'Short name must be 20 characters or less' }, 400);
      }
      nextShortName = trimmed.length > 0 ? trimmed : null;
    }
    const rmVal = form.get('remove_logo');
    if (rmVal === 'true' || rmVal === '1') {
      removeLogo = true;
    }
    const rawLogo = form.get('logo') as unknown;
    if (typeof rawLogo === 'object' && rawLogo !== null && 'arrayBuffer' in rawLogo) {
      logoFile = rawLogo as { arrayBuffer: () => Promise<ArrayBuffer>; type?: string };
    }
    const rawLogo192 = form.get('logo_192') as unknown;
    if (typeof rawLogo192 === 'object' && rawLogo192 !== null && 'arrayBuffer' in rawLogo192) {
      logo192File = rawLogo192 as { arrayBuffer: () => Promise<ArrayBuffer>; type?: string };
    }
  } else {
    const body = (await c.req.json().catch(() => null)) as {
      short_name?: string | null;
      remove_logo?: boolean;
    } | null;
    if (body && body.short_name !== undefined) {
      const trimmed = (body.short_name || '').trim();
      if (trimmed.length > 20) {
        return c.json({ error: 'Short name must be 20 characters or less' }, 400);
      }
      nextShortName = trimmed.length > 0 ? trimmed : null;
    }
    if (body?.remove_logo) {
      removeLogo = true;
    }
  }

  let nextLogoKey = existing.logo_r2_key;
  if (logoFile) {
    const stored = await storeTenantLogo(c.env.SELFIE_BUCKET, tenantId, logoFile, logo192File);
    if (stored.error) {
      return c.json({ error: stored.error }, 400);
    }
    if (stored.key) {
      if (nextLogoKey) {
        await deleteTenantLogo(c.env.SELFIE_BUCKET, nextLogoKey);
      }
      nextLogoKey = stored.key;
    }
  } else if (removeLogo && nextLogoKey) {
    await deleteTenantLogo(c.env.SELFIE_BUCKET, nextLogoKey);
    nextLogoKey = null;
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    'UPDATE tenants SET short_name = ?, logo_r2_key = ?, updated_at = ? WHERE id = ?'
  )
    .bind(nextShortName, nextLogoKey, now, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'update_tenant_branding',
    oldValue: { short_name: existing.short_name, logo_r2_key: existing.logo_r2_key },
    newValue: { short_name: nextShortName, logo_r2_key: nextLogoKey },
    reason: 'Admin updated organization logo / app short name',
  });

  const logoUrl = nextLogoKey
    ? await signFileUrl(nextLogoKey, c.env.FILE_SIGNING_SECRET, 3600)
    : null;

  return c.json({
    ok: true,
    short_name: deriveTenantShortName(existing.name, nextShortName),
    custom_short_name: nextShortName,
    app_name: formatTenantAppName(existing.name, nextShortName),
    logo_url: logoUrl,
  });
});

// ==================== PUNCHES & REVIEW QUEUE ====================

adminRoutes.get('/punches', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const status = c.req.query('status');
  const employeeId = c.req.query('employee_id');
  const newDevice = c.req.query('new_device');
  const date = c.req.query('date'); // YYYY-MM-DD in tenant tz
  const from = c.req.query('from');
  const to = c.req.query('to');

  const where: string[] = ['p.tenant_id = ?'];
  const params: unknown[] = [tenantId];

  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }
  if (employeeId) {
    where.push('p.employee_id = ?');
    params.push(employeeId);
  }
  if (newDevice === '1' || newDevice === 'true') {
    where.push('p.new_device = 1');
  }
  if (from) {
    where.push('p.effective_time >= ?');
    params.push(from);
  }
  if (to) {
    where.push('p.effective_time <= ?');
    params.push(to);
  }

  const sql = `
    SELECT p.*, e.name as employee_name, e.emp_code as emp_code, e.phone as employee_phone,
           l.name as location_name
    FROM punches p
    INNER JOIN employees e ON e.id = p.employee_id AND e.tenant_id = p.tenant_id
    LEFT JOIN locations l ON l.id = p.location_id AND l.tenant_id = p.tenant_id
    WHERE ${where.join(' AND ')}
    ORDER BY p.effective_time DESC, p.created_at DESC
    LIMIT 250
  `;

  const rows = await c.env.DB.prepare(sql).bind(...params).all<
    Punch & { employee_name: string; emp_code: string; employee_phone: string; location_name: string | null }
  >();

  let filtered = rows.results;
  if (date) {
    filtered = filtered.filter(
      (p) => getLocalParts(p.effective_time, session.timezone).dateStr === date
    );
  }

  // Attach signed selfie URLs and first registered photo URL for side-by-side audit comparison
  const empIds = Array.from(new Set(filtered.map((p) => p.employee_id)));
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

  const punches = await Promise.all(
    filtered.map(async (p) => ({
      ...p,
      selfie_url: p.selfie_r2_key
        ? await signFileUrl(p.selfie_r2_key, c.env.FILE_SIGNING_SECRET, 300)
        : null,
      reference_photo_url: refPhotoMap.get(p.employee_id) ?? null,
    }))
  );

  const includeLeaves = (!status || status === 'accepted') && !(newDevice === '1' || newDevice === 'true');
  const todayLocal = getLocalParts(new Date().toISOString(), session.timezone).dateStr;
  const leaveFromYmd =
    date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : addDaysToDateStr(todayLocal, -60);
  const leaveToYmd = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayLocal;
  const leaveEntries = includeLeaves
    ? await listApprovedLeaveAttendanceEntries({
        db: c.env.DB,
        tenantId,
        timeZone: session.timezone,
        fromYmd: leaveFromYmd,
        toYmd: leaveToYmd,
        employeeId: employeeId || undefined,
        order: 'desc',
        includeCancelEligibility: true,
      })
    : [];

  return c.json({ punches, leave_entries: leaveEntries });
});

adminRoutes.post('/punches/:id/approve', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const punchId = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const parsed = reviewSchema.safeParse(body);
  const note = parsed.success ? parsed.data.note ?? null : null;

  const punch = await c.env.DB.prepare(
    'SELECT * FROM punches WHERE id = ? AND tenant_id = ?'
  )
    .bind(punchId, tenantId)
    .first<Punch>();
  if (!punch) {
    return c.json({ error: 'Punch not found' }, 404);
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE punches
     SET status = 'accepted', review_outcome = 'approved', reviewed_by = ?, reviewed_at = ?, review_note = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(session.sub, now, note, punchId, tenantId)
    .run();

  let replacedDeviceIds: string[] = [];
  if (punch.device_id) {
    const [settings, devRows] = await Promise.all([
      getTenantSettings(c.env.DB, tenantId),
      fetchEmployeeAndSharedDevices(c.env.DB, tenantId, punch.employee_id, punch.device_id),
    ]);
    const { existingDevice, sharedOwner } = evaluateEmployeeDevice(
      devRows,
      punch.employee_id,
      punch.device_id
    );
    if (!(sharedOwner && settings.block_shared_device !== 0)) {
      if (punch.reason === 'new_device_approval' || punch.new_device === 1) {
        replacedDeviceIds = devRows
          .filter((r) => r.employee_id === punch.employee_id && r.device_id !== punch.device_id)
          .map((r) => r.device_id);
        if (replacedDeviceIds.length > 0) {
          await c.env.DB.prepare(
            'DELETE FROM devices WHERE tenant_id = ? AND employee_id = ? AND device_id != ?'
          )
            .bind(tenantId, punch.employee_id, punch.device_id)
            .run();
        }
      }
      await prepareUpsertEmployeeDeviceStmt(c.env.DB, {
        existingDeviceId: existingDevice?.id ?? null,
        tenantId,
        employeeId: punch.employee_id,
        deviceId: punch.device_id,
        now,
        meta: { platform: punch.platform ?? undefined },
      }).run();
    }
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'approve',
    punchId,
    employeeId: punch.employee_id,
    oldValue: {
      status: punch.status,
      reason: punch.reason,
      ...(replacedDeviceIds.length > 0 ? { replaced_device_ids: replacedDeviceIds } : {}),
    },
    newValue: {
      status: 'accepted',
      note,
      ...(replacedDeviceIds.length > 0 ? { active_device_id: punch.device_id } : {}),
    },
    reason: note || 'Approved pending punch',
  });

  return c.json({ ok: true });
});

adminRoutes.post('/punches/:id/reject', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const punchId = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const parsed = reviewSchema.safeParse(body);
  const note = parsed.success ? parsed.data.note ?? null : null;

  const punch = await c.env.DB.prepare(
    'SELECT * FROM punches WHERE id = ? AND tenant_id = ?'
  )
    .bind(punchId, tenantId)
    .first<Punch>();
  if (!punch) {
    return c.json({ error: 'Punch not found' }, 404);
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE punches
     SET status = 'rejected', review_outcome = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(session.sub, now, note, punchId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'reject',
    punchId,
    employeeId: punch.employee_id,
    oldValue: { status: punch.status, reason: punch.reason },
    newValue: { status: 'rejected', note },
    reason: note || 'Rejected pending punch',
  });

  return c.json({ ok: true });
});

adminRoutes.post('/punches', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = manualPunchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid manual punch payload', details: parsed.error.flatten() }, 400);
  }

  const data = parsed.data;
  const emp = await c.env.DB.prepare(
    'SELECT id FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(data.employee_id, tenantId)
    .first();
  if (!emp) {
    return c.json({ error: 'Employee not found in this tenant' }, 404);
  }

  if (data.location_id) {
    const loc = await c.env.DB.prepare(
      'SELECT id FROM locations WHERE id = ? AND tenant_id = ?'
    )
      .bind(data.location_id, tenantId)
      .first();
    if (!loc) {
      return c.json({ error: 'Location not found in this tenant' }, 400);
    }
  }

  const punchId = crypto.randomUUID();
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO punches (
       id, tenant_id, employee_id, type, server_time, effective_time,
       status, reason, source, location_id, flags, reviewed_by, reviewed_at, review_note, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'accepted', ?, 'admin', ?, 'manual', ?, ?, ?, ?)`
  )
    .bind(
      punchId,
      tenantId,
      data.employee_id,
      data.type,
      now,
      data.effective_time,
      data.reason,
      data.location_id ?? null,
      session.sub,
      now,
      data.reason,
      now
    )
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'manual_punch',
    punchId,
    employeeId: data.employee_id,
    newValue: {
      type: data.type,
      effective_time: data.effective_time,
      source: 'admin',
      flags: 'manual',
    },
    reason: data.reason,
  });

  return c.json({ id: punchId }, 201);
});

adminRoutes.patch('/punches/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const punchId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = editPunchTimeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Effective time and reason are required', details: parsed.error.flatten() }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT * FROM punches WHERE id = ? AND tenant_id = ?'
  )
    .bind(punchId, tenantId)
    .first<Punch>();
  if (!existing) {
    return c.json({ error: 'Punch not found' }, 404);
  }

  const [emp, settings, pairedIn] = await Promise.all([
    c.env.DB.prepare('SELECT shift_id FROM employees WHERE id = ? AND tenant_id = ?')
      .bind(existing.employee_id, tenantId)
      .first<{ shift_id: string | null }>(),
    getTenantSettings(c.env.DB, tenantId),
    existing.type === 'out'
      ? c.env.DB.prepare(
          `SELECT effective_time
           FROM punches
           WHERE tenant_id = ? AND employee_id = ? AND type = 'in' AND status != 'rejected' AND effective_time <= ?
           ORDER BY effective_time DESC, created_at DESC
           LIMIT 1`
        )
          .bind(tenantId, existing.employee_id, parsed.data.effective_time)
          .first<{ effective_time: string }>()
      : Promise.resolve(null),
  ]);
  const shift = await getEmployeeShift(c.env.DB, tenantId, emp?.shift_id ?? null);
  const newFlags = recomputeAdjustedPunchFlags({
    existingFlags: existing.flags,
    type: existing.type,
    status: existing.status,
    effectiveTimeIso: parsed.data.effective_time,
    shift,
    weeklyOffDays: settings.weekly_off_days,
    timeZone: session.timezone,
    openInEffectiveTime: pairedIn?.effective_time ?? null,
  });

  await c.env.DB.prepare(
    `UPDATE punches
     SET effective_time = ?, flags = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(parsed.data.effective_time, newFlags, punchId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'edit_time',
    punchId,
    employeeId: existing.employee_id,
    oldValue: {
      effective_time: existing.effective_time,
      server_time: existing.server_time,
      flags: existing.flags,
    },
    newValue: { effective_time: parsed.data.effective_time, flags: newFlags },
    reason: parsed.data.reason,
  });

  return c.json({ ok: true });
});

adminRoutes.delete('/punches/:id', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const punchId = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const reason =
    typeof body?.reason === 'string' && body.reason.trim().length > 0
      ? body.reason.trim().slice(0, 300)
      : 'Admin deleted punch';

  const existing = await c.env.DB.prepare(
    'SELECT * FROM punches WHERE id = ? AND tenant_id = ?'
  )
    .bind(punchId, tenantId)
    .first<Punch>();
  if (!existing) {
    return c.json({ error: 'Punch not found' }, 404);
  }

  if (existing.selfie_r2_key) {
    await c.env.SELFIE_BUCKET.delete(existing.selfie_r2_key);
  }

  await c.env.DB.prepare('DELETE FROM punches WHERE id = ? AND tenant_id = ?')
    .bind(punchId, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'delete_punch',
    punchId,
    employeeId: existing.employee_id,
    oldValue: existing,
    reason,
  });

  return c.json({ ok: true });
});

const bulkDeletePunchesSchema = z.object({
  punch_ids: z.array(z.string().uuid()).min(1).max(250),
  reason: z.string().trim().max(300).optional(),
});

adminRoutes.post('/punches/bulk-delete', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = bulkDeletePunchesSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid bulk delete payload', details: parsed.error.flatten() }, 400);
  }

  const uniqueIds = Array.from(new Set(parsed.data.punch_ids));
  const reason =
    parsed.data.reason && parsed.data.reason.length > 0
      ? parsed.data.reason
      : `Admin bulk-deleted ${uniqueIds.length} punch(es)`;

  const existingRows: Punch[] = [];
  for (let i = 0; i < uniqueIds.length; i += 80) {
    const chunk = uniqueIds.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await c.env.DB.prepare(
      `SELECT * FROM punches WHERE tenant_id = ? AND id IN (${placeholders})`
    )
      .bind(tenantId, ...chunk)
      .all<Punch>();
    existingRows.push(...res.results);
  }

  if (existingRows.length === 0) {
    return c.json({ ok: true, deleted: 0 });
  }

  for (const row of existingRows) {
    if (row.selfie_r2_key) {
      await c.env.SELFIE_BUCKET.delete(row.selfie_r2_key);
    }
  }

  const stmts = existingRows.map((row) =>
    c.env.DB.prepare('DELETE FROM punches WHERE id = ? AND tenant_id = ?').bind(row.id, tenantId)
  );
  for (let i = 0; i < stmts.length; i += 80) {
    await c.env.DB.batch(stmts.slice(i, i + 80));
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: session.acting_as_superadmin ? 'superadmin' : 'admin',
    actorId: session.sub,
    action: 'bulk_delete_punches',
    oldValue: { punch_ids: existingRows.map((r) => r.id), count: existingRows.length },
    reason,
  });

  return c.json({ ok: true, deleted: existingRows.length });
});

// ==================== AUDIT LOG ====================

const PLATFORM_SECURITY_ACTIONS = [
  'admin_login_failed',
  'admin_login_success',
  'admin_logout',
];

adminRoutes.get('/audit', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 150)));
  const employeeId = (c.req.query('employee_id') || '').trim();
  const category = (c.req.query('category') || 'all').trim();
  const searchQuery = (c.req.query('q') || '').trim().toLowerCase();

  const placeholders = PLATFORM_SECURITY_ACTIONS.map(() => '?').join(', ');
  const where: string[] = [`a.tenant_id = ?`, `a.action NOT IN (${placeholders})`];
  const params: unknown[] = [tenantId, ...PLATFORM_SECURITY_ACTIONS];

  if (employeeId && employeeId !== 'all') {
    where.push(`a.employee_id = ?`);
    params.push(employeeId);
  }

  if (category === 'alerts') {
    where.push(`a.action IN ('punch_rejected', 'punch_pending', 'employee_login_failed')`);
  } else if (category === 'punches') {
    where.push(
      `a.action IN ('punch_accepted', 'punch_pending', 'punch_rejected', 'manual_punch', 'edit_time', 'delete_punch', 'bulk_delete_punches', 'approve', 'reject')`
    );
  } else if (category === 'auth') {
    where.push(
      `a.action IN ('employee_login_success', 'employee_login_failed', 'employee_logout', 'change_pin')`
    );
  } else if (category === 'leaves') {
    where.push(
      `a.action IN ('leave_applied', 'leave_cancelled', 'leave_approved', 'leave_rejected', 'leave_approved_cancelled', 'leave_requests_bulk_deleted', 'leave_policy_updated', 'mandatory_holiday_added', 'mandatory_holiday_deleted', 'custom_leave_type_created', 'custom_leave_type_updated', 'custom_leave_type_archived', 'custom_leave_type_deleted', 'leave_balance_updated', 'leave_monthly_credit')`
    );
  } else if (category === 'admin') {
    where.push(`a.actor_type IN ('admin', 'superadmin')`);
  }

  if (searchQuery) {
    const like = `%${searchQuery}%`;
    where.push(
      `(LOWER(COALESCE(e.name, '')) LIKE ? OR LOWER(COALESCE(e.emp_code, '')) LIKE ? OR LOWER(COALESCE(sa.name, adm.name, emp.name, '')) LIKE ? OR LOWER(COALESCE(a.action, '')) LIKE ? OR LOWER(COALESCE(a.reason, '')) LIKE ?)`
    );
    params.push(like, like, like, like, like);
  }

  const rows = await c.env.DB.prepare(
    `SELECT a.*,
            e.name as employee_name,
            e.emp_code as emp_code,
            COALESCE(
              sa.name,
              adm.name,
              emp.name,
              CASE WHEN a.actor_type = 'system' THEN 'System Cron' ELSE NULL END
            ) as actor_name
     FROM audit_log a
     LEFT JOIN employees e ON e.id = a.employee_id AND e.tenant_id = a.tenant_id
     LEFT JOIN superadmins sa ON a.actor_type = 'superadmin' AND sa.id = a.actor_id
     LEFT JOIN admins adm ON a.actor_type = 'admin' AND adm.id = a.actor_id
     LEFT JOIN employees emp ON a.actor_type = 'employee' AND emp.id = a.actor_id
     WHERE ${where.join(' AND ')}
     ORDER BY a.created_at DESC
     LIMIT ?`
  )
    .bind(...params, limit)
    .all();

  return c.json({ logs: rows.results });
});

adminRoutes.delete('/audit', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const placeholders = PLATFORM_SECURITY_ACTIONS.map(() => '?').join(', ');
  const res = await c.env.DB.prepare(
    `DELETE FROM audit_log WHERE tenant_id = ? AND action NOT IN (${placeholders})`
  )
    .bind(tenantId, ...PLATFORM_SECURITY_ACTIONS)
    .run();

  return c.json({ ok: true, deleted: res.meta?.changes ?? 0 });
});

// ==================== REPORTS ====================

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseYmdUtc(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatYmdUtc(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatYmdShortLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const abbr = MONTH_ABBR[(m || 1) - 1] || 'Jan';
  return `${String(d).padStart(2, '0')} ${abbr} ${y}`;
}

function countPeriodDays(
  startDate: string,
  endDate: string,
  weeklyOffDays: string
): { calendarDays: number; workingDays: number } {
  if (endDate < startDate) return { calendarDays: 0, workingDays: 0 };
  const cur = parseYmdUtc(startDate);
  const endMs = parseYmdUtc(endDate).getTime();
  let calendarDays = 0;
  let workingDays = 0;
  while (cur.getTime() <= endMs) {
    const dStr = formatYmdUtc(cur);
    calendarDays++;
    if (!isWeeklyOffDate(dStr, weeklyOffDays)) {
      workingDays++;
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return { calendarDays, workingDays };
}

adminRoutes.get('/reports', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const month = (c.req.query('month') || '').trim(); // YYYY-MM
  const date = (c.req.query('date') || '').trim(); // YYYY-MM-DD
  const fromDate = (c.req.query('from') || '').trim(); // YYYY-MM-DD
  const toDate = (c.req.query('to') || '').trim(); // YYYY-MM-DD
  const employeeId = (c.req.query('employee_id') || '').trim();
  const searchQuery = (c.req.query('q') || '').trim().toLowerCase();
  const format = c.req.query('format'); // 'csv' or json

  const todayStr = getLocalParts(new Date().toISOString(), session.timezone).dateStr;
  let startDateStr: string;
  let endDateStr: string;
  let targetMonth = /^\d{4}-\d{2}$/.test(month) ? month : todayStr.slice(0, 7);
  let periodLabel: string;
  let filePeriodSlug: string;

  if (fromDate || toDate) {
    if (!YMD_RE.test(fromDate) || !YMD_RE.test(toDate) || fromDate > toDate) {
      return c.json({ error: 'Invalid date range (use YYYY-MM-DD with from <= to)' }, 400);
    }
    const diffDays =
      Math.round(
        (parseYmdUtc(toDate).getTime() - parseYmdUtc(fromDate).getTime()) / 86_400_000
      ) + 1;
    if (diffDays > 366) {
      return c.json({ error: 'Custom date range cannot exceed 366 days' }, 400);
    }
    startDateStr = fromDate;
    endDateStr = toDate;
    periodLabel = `${formatYmdShortLabel(fromDate)} – ${formatYmdShortLabel(toDate)}`;
    filePeriodSlug = `${fromDate}_to_${toDate}`;
  } else if (date) {
    if (!YMD_RE.test(date)) {
      return c.json({ error: 'Invalid date (use YYYY-MM-DD)' }, 400);
    }
    startDateStr = date;
    endDateStr = date;
    periodLabel = formatYmdShortLabel(date);
    filePeriodSlug = date;
  } else {
    const [ty, tm] = targetMonth.split('-').map(Number);
    const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
    startDateStr = `${targetMonth}-01`;
    endDateStr = `${targetMonth}-${String(lastDay).padStart(2, '0')}`;
    periodLabel = formatMonthLabel(targetMonth);
    filePeriodSlug = periodLabel;
  }

  const [employeesRes, punchesRes, sharedDevicesRes, settings] = await Promise.all([
    c.env.DB.prepare(
      'SELECT id, emp_code, name, phone, active FROM employees WHERE tenant_id = ? ORDER BY emp_code ASC'
    )
      .bind(tenantId)
      .all<{ id: string; emp_code: string; name: string; phone: string; active: number }>(),
    c.env.DB.prepare(
      `SELECT p.*, l.name as location_name
       FROM punches p
       LEFT JOIN locations l ON l.id = p.location_id AND l.tenant_id = p.tenant_id
       WHERE p.tenant_id = ?
       ORDER BY p.effective_time ASC`
    )
      .bind(tenantId)
      .all<Punch & { location_name: string | null }>(),
    c.env.DB.prepare(
      `SELECT d.device_id,
              COUNT(DISTINCT d.employee_id) as employee_count,
              GROUP_CONCAT(DISTINCT e.name || ' (' || e.emp_code || ')') as employees
       FROM devices d
       INNER JOIN employees e ON e.id = d.employee_id AND e.tenant_id = d.tenant_id
       WHERE d.tenant_id = ?
       GROUP BY d.device_id
       HAVING COUNT(DISTINCT d.employee_id) > 1`
    )
      .bind(tenantId)
      .all<{ device_id: string; employee_count: number; employees: string }>(),
    getTenantSettings(c.env.DB, tenantId),
  ]);

  const effectiveEndDateStr = endDateStr > todayStr ? todayStr : endDateStr;
  const leaveEntries =
    settings.sa_leave_control === 1
      ? await listApprovedLeaveAttendanceEntries({
          db: c.env.DB,
          tenantId,
          timeZone: session.timezone,
          fromYmd: startDateStr,
          toYmd: effectiveEndDateStr,
          employeeId: employeeId && employeeId !== 'all' ? employeeId : undefined,
          order: 'asc',
        })
      : [];
  const isPartialPeriod = effectiveEndDateStr < endDateStr;
  const { calendarDays: elapsedCalendarDays, workingDays: elapsedWorkingDays } = countPeriodDays(
    startDateStr,
    effectiveEndDateStr,
    settings.weekly_off_days
  );
  const { calendarDays: totalCalendarDays, workingDays: totalWorkingDays } = countPeriodDays(
    startDateStr,
    endDateStr,
    settings.weekly_off_days
  );

  const matchedEmployees = employeesRes.results.filter((emp) => {
    if (employeeId && employeeId !== 'all' && emp.id !== employeeId) return false;
    if (
      searchQuery &&
      !emp.name.toLowerCase().includes(searchQuery) &&
      !emp.emp_code.toLowerCase().includes(searchQuery)
    ) {
      return false;
    }
    return true;
  });
  const matchedEmpIds = new Set(matchedEmployees.map((e) => e.id));

  const filteredPunches = punchesRes.results.filter((p) => {
    if (!matchedEmpIds.has(p.employee_id)) return false;
    const localDate = getLocalParts(p.effective_time, session.timezone).dateStr;
    return localDate >= startDateStr && localDate <= endDateStr;
  });

  const summaryMap = new Map<
    string,
    {
      employee_id: string;
      emp_code: string;
      name: string;
      present_days: Set<string>;
      completed_days: Set<string>;
      in_count: number;
      out_count: number;
      late_count: number;
      missed_out_count: number;
      pending_count: number;
      rejected_count: number;
      manual_count: number;
      total_duration_ms: number;
    }
  >();

  for (const emp of matchedEmployees) {
    summaryMap.set(emp.id, {
      employee_id: emp.id,
      emp_code: emp.emp_code,
      name: emp.name,
      present_days: new Set<string>(),
      completed_days: new Set<string>(),
      in_count: 0,
      out_count: 0,
      late_count: 0,
      missed_out_count: 0,
      pending_count: 0,
      rejected_count: 0,
      manual_count: 0,
      total_duration_ms: 0,
    });
  }

  for (const p of filteredPunches) {
    const entry = summaryMap.get(p.employee_id);
    if (!entry) continue;
    const localDate = getLocalParts(p.effective_time, session.timezone).dateStr;
    const flags = (p.flags ?? '').split(',').map((s) => s.trim()).filter(Boolean);

    if (p.status === 'accepted') {
      if (p.type === 'in') {
        entry.in_count++;
        entry.present_days.add(localDate);
      } else {
        entry.out_count++;
      }
    } else if (p.status === 'pending') {
      entry.pending_count++;
    } else if (p.status === 'rejected') {
      entry.rejected_count++;
    }

    if (flags.includes('late')) entry.late_count++;
    if (flags.includes('missed_out')) entry.missed_out_count++;
    if (flags.includes('manual') || p.source === 'admin') entry.manual_count++;
  }

  const empMap = new Map(matchedEmployees.map((e) => [e.id, e]));
  const { sessions: pairedSessions, exceptions: rawExceptions } = pairAttendanceSessions(
    filteredPunches,
    session.timezone,
    'asc'
  );

  const empDayStats = new Map<
    string,
    Map<string, { durationMs: number; hasOpen: boolean; hasMissedOut: boolean; ymd: string }>
  >();

  for (const s of pairedSessions) {
    const entry = summaryMap.get(s.employeeId);
    if (!entry) continue;
    let empDays = empDayStats.get(s.employeeId);
    if (!empDays) {
      empDays = new Map();
      empDayStats.set(s.employeeId, empDays);
    }
    const [dd, mm, yyyy] = s.dateStr.split('-');
    const ymd = dd && mm && yyyy ? `${yyyy}-${mm}-${dd}` : todayStr;
    const dayStat = empDays.get(s.dateStr) ?? {
      durationMs: 0,
      hasOpen: false,
      hasMissedOut: false,
      ymd,
    };
    if (s.durationMs !== null) {
      entry.total_duration_ms += s.durationMs;
      entry.completed_days.add(s.dateStr);
      dayStat.durationMs += s.durationMs;
    } else {
      dayStat.hasOpen = true;
    }
    if (s.flags.includes('missed_out')) {
      dayStat.hasMissedOut = true;
    }
    empDays.set(s.dateStr, dayStat);
  }

  const halfDayEnabled = settings.half_day_enabled === 1;
  const halfDayHours = settings.half_day_hours ?? 4;
  const fullDayHours = settings.full_day_hours ?? 8;

  const dayClassificationByEmpDate = new Map<string, string>();
  const empDayCounts = new Map<
    string,
    { fullDays: number; halfDays: number; shortDays: number; payableDays: number }
  >();

  for (const [empId, empDays] of empDayStats.entries()) {
    const counts = { fullDays: 0, halfDays: 0, shortDays: 0, payableDays: 0 };
    for (const [dateStr, stat] of empDays.entries()) {
      const classified = classifyDailyAttendance({
        totalDurationMs: stat.durationMs,
        hasOpenShift: stat.hasOpen,
        isMissedOutOrPast: stat.hasMissedOut || stat.ymd < todayStr,
        halfDayHours,
        fullDayHours,
      });
      dayClassificationByEmpDate.set(`${empId}:${dateStr}`, classified.classification);
      if (classified.classification === 'Full Day') {
        counts.fullDays++;
        counts.payableDays += 1;
      } else if (classified.classification === 'Half Day') {
        counts.halfDays++;
        counts.payableDays += 0.5;
      } else if (
        classified.classification === 'Short' ||
        classified.classification === 'Missed Out'
      ) {
        counts.shortDays++;
      }
    }
    empDayCounts.set(empId, counts);
  }

  const matchedLeaveEntries = leaveEntries.filter((le) => matchedEmpIds.has(le.employee_id));
  const leaveDaysByEmp = new Map<string, number>();
  for (const le of matchedLeaveEntries) {
    leaveDaysByEmp.set(
      le.employee_id,
      roundLeaveDays((leaveDaysByEmp.get(le.employee_id) ?? 0) + le.days_value)
    );
  }

  const periodWorkingDenom = elapsedWorkingDays > 0 ? elapsedWorkingDays : elapsedCalendarDays;

  const summary = Array.from(summaryMap.values()).map((s) => {
    const counts = empDayCounts.get(s.employee_id) ?? {
      fullDays: 0,
      halfDays: 0,
      shortDays: 0,
      payableDays: 0,
    };
    return {
      employee_id: s.employee_id,
      emp_code: s.emp_code,
      name: s.name,
      present_days: s.present_days.size,
      leave_days: leaveDaysByEmp.get(s.employee_id) ?? 0,
      completed_days: s.completed_days.size,
      full_days: counts.fullDays,
      half_days: counts.halfDays,
      short_days: counts.shortDays,
      payable_days: counts.payableDays,
      in_count: s.in_count,
      out_count: s.out_count,
      total_duration_ms: s.total_duration_ms,
      total_duration: s.total_duration_ms > 0 ? formatDurationMs(s.total_duration_ms) : '0h 00m',
      avg_duration_worked:
        s.completed_days.size > 0
          ? formatDurationMs(Math.round(s.total_duration_ms / s.completed_days.size))
          : '0h 00m',
      avg_duration_period:
        periodWorkingDenom > 0
          ? formatDurationMs(Math.round(s.total_duration_ms / periodWorkingDenom))
          : '0h 00m',
      late_count: s.late_count,
      missed_out_count: s.missed_out_count,
      pending_count: s.pending_count,
      rejected_count: s.rejected_count,
      manual_count: s.manual_count,
    };
  });

  const formatNewDev = (p: (typeof filteredPunches)[number] | null) =>
    p ? (p.new_device === 1 ? 'Yes' : 'No') : '—';

  const punchSessions = pairedSessions.map((s) => {
    const emp = empMap.get(s.employeeId);
    return {
      session_id: s.sessionId,
      emp_code: emp?.emp_code ?? '',
      employee_name: emp?.name ?? '',
      date: s.dateStr,
      in_time: s.inTimeLabel,
      out_time: s.outTimeLabel,
      duration: s.durationLabel,
      duration_minutes: s.durationMs !== null ? Math.round(s.durationMs / 60_000) : null,
      day_type: dayClassificationByEmpDate.get(`${s.employeeId}:${s.dateStr}`) ?? 'Short',
      status: s.outPunch && s.inPunch ? 'completed' : 'open',
      in_location: formatPunchLocationText(s.inPunch),
      out_location: formatPunchLocationText(s.outPunch),
      in_distance_m: s.inPunch?.distance_m ?? null,
      out_distance_m: s.outPunch?.distance_m ?? null,
      in_match_score: s.inPunch?.match_score ?? null,
      out_match_score: s.outPunch?.match_score ?? null,
      in_new_device: formatNewDev(s.inPunch),
      out_new_device: formatNewDev(s.outPunch),
      manual_entry: s.isManual ? 'Yes' : 'No',
      flags: s.flags.join(', '),
      _sortKey: `${s.dateStr.split('-').reverse().join('-')}_${emp?.emp_code ?? ''}_0`,
    };
  });

  const leaveSessions = matchedLeaveEntries.map((le) => {
    const halfNote = le.is_half_day
      ? `Half Day (${le.half_day_session === 'second_half' ? '2nd Half' : '1st Half'})`
      : 'Full Day';
    return {
      session_id: `leave-${le.leave_request_id}-${le.date_ymd}`,
      emp_code: le.emp_code ?? '',
      employee_name: le.employee_name ?? '',
      date: le.date,
      in_time: `On Leave (${le.leave_short})`,
      out_time: halfNote,
      duration: `${le.days_value} ${le.days_value === 1 || le.days_value === 0.5 ? 'day' : 'days'}`,
      duration_minutes: null as number | null,
      day_type: `Leave (${le.leave_short})`,
      status: 'leave',
      in_location: le.apply_comment || `Approved ${le.leave_full}`,
      out_location: le.review_comment || '—',
      in_distance_m: null as number | null,
      out_distance_m: null as number | null,
      in_match_score: null as number | null,
      out_match_score: null as number | null,
      in_new_device: '—',
      out_new_device: '—',
      manual_entry: 'No',
      flags: ['leave', 'approved', ...(le.is_half_day ? ['half_day'] : [])].join(', '),
      _sortKey: `${le.date_ymd}_${le.emp_code ?? ''}_1`,
    };
  });

  const sessions = [...punchSessions, ...leaveSessions]
    .sort((a, b) => a._sortKey.localeCompare(b._sortKey))
    .map(({ _sortKey: _, ...rest }) => rest);

  const exceptions = rawExceptions.map((p) => {
    const emp = empMap.get(p.employee_id);
    const isManual =
      p.source === 'admin' || (p.flags ?? '').split(',').includes('manual') ? 'Yes' : 'No';
    return {
      id: p.id,
      emp_code: emp?.emp_code ?? '',
      employee_name: emp?.name ?? '',
      date: formatDateDDMMYYYY(p.effective_time, session.timezone),
      time: formatTime12Hour(p.effective_time, session.timezone),
      type: p.type,
      status: p.status,
      reason: p.reason ?? '',
      location_name: formatPunchLocationText(p),
      distance_m: p.distance_m ?? null,
      match_score: p.match_score ?? null,
      new_device: p.new_device === 1 ? 'Yes' : 'No',
      manual_entry: isManual,
      flags: p.flags ?? '',
    };
  });

  const detailedPunches = filteredPunches.map((p) => {
    const emp = empMap.get(p.employee_id);
    const isManual =
      p.source === 'admin' || (p.flags ?? '').split(',').includes('manual') ? 'Yes' : 'No';
    return {
      id: p.id,
      emp_code: emp?.emp_code ?? '',
      employee_name: emp?.name ?? '',
      type: p.type,
      date: formatDateDDMMYYYY(p.effective_time, session.timezone),
      time: formatTime12Hour(p.effective_time, session.timezone),
      effective_local: formatDateTimeDDMMYYYY12Hr(p.effective_time, session.timezone),
      server_time: formatDateTimeDDMMYYYY12Hr(p.server_time, session.timezone),
      status: p.status,
      source: p.source,
      manual_entry: isManual,
      flags: p.flags ?? '',
      location_name: p.location_name || formatPunchLocationText(p) !== '—' ? formatPunchLocationText(p) : '',
      distance_m: p.distance_m ?? null,
      match_score: p.match_score ?? null,
      new_device: p.new_device === 1 ? 'Yes' : 'No',
      reason: p.reason ?? '',
    };
  });

  if (format === 'csv') {
    const csvRows = [
      ...sessions.map((s) => [
        s.emp_code,
        s.employee_name,
        s.date,
        s.in_time,
        s.out_time,
        s.duration,
        ...(halfDayEnabled ? [s.day_type] : []),
        s.status,
        s.in_location,
        s.out_location,
        s.in_distance_m ?? '',
        s.out_distance_m ?? '',
        s.in_match_score ?? '',
        s.out_match_score ?? '',
        s.in_new_device,
        s.out_new_device,
        s.manual_entry,
        s.flags,
      ]),
      ...exceptions.map((ex) => [
        ex.emp_code,
        ex.employee_name,
        ex.date,
        ex.type === 'in' ? ex.time : '—',
        ex.type === 'out' ? ex.time : '—',
        '—',
        ...(halfDayEnabled ? ['—'] : []),
        ex.status,
        ex.type === 'in' ? ex.location_name : '—',
        ex.type === 'out' ? ex.location_name : '—',
        ex.type === 'in' ? (ex.distance_m ?? '') : '',
        ex.type === 'out' ? (ex.distance_m ?? '') : '',
        ex.type === 'in' ? (ex.match_score ?? '') : '',
        ex.type === 'out' ? (ex.match_score ?? '') : '',
        ex.type === 'in' ? ex.new_device : '—',
        ex.type === 'out' ? ex.new_device : '—',
        ex.manual_entry,
        [ex.flags, ex.reason].filter(Boolean).join(' · '),
      ]),
    ];

    const csv = toCsv(
      [
        'Employee Code',
        'Employee Name',
        'Date (DD-MM-YYYY)',
        'In Time',
        'Out Time',
        'Duration',
        ...(halfDayEnabled ? ['Day Type'] : []),
        'Status',
        'In Location',
        'Out Location',
        'In Distance (m)',
        'Out Distance (m)',
        'In Match Score',
        'Out Match Score',
        'In New Device',
        'Out New Device',
        'Manual Entry',
        'Flags / Reason',
      ],
      csvRows
    );

    const empPrefix =
      matchedEmployees.length === 1 && (employeeId || searchQuery)
        ? `${matchedEmployees[0].emp_code}-`
        : '';

    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="attendance-${empPrefix}${filePeriodSlug}.csv"`,
      },
    });
  }

  return c.json({
    period: fromDate && toDate ? `${fromDate}..${toDate}` : date || targetMonth,
    period_label: periodLabel,
    period_meta: {
      start_date: startDateStr,
      end_date: endDateStr,
      effective_end_date: effectiveEndDateStr,
      is_partial_period: isPartialPeriod,
      elapsed_calendar_days: elapsedCalendarDays,
      elapsed_working_days: elapsedWorkingDays,
      total_calendar_days: totalCalendarDays,
      total_working_days: totalWorkingDays,
    },
    half_day_rules: {
      enabled: halfDayEnabled,
      half_day_hours: halfDayHours,
      full_day_hours: fullDayHours,
    },
    timezone: session.timezone,
    summary,
    sessions,
    exceptions,
    punches: detailedPunches,
    shared_devices: sharedDevicesRes.results,
  });
});

adminRoutes.get('/dashboard', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const tz = session.timezone;
  const today = getLocalParts(new Date().toISOString(), tz).dateStr;
  const rawMonth = (c.req.query('month') || '').trim();
  const targetMonth = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : today.slice(0, 7);

  const [employeesRes, punchesRes, settings] = await Promise.all([
    c.env.DB.prepare(
      `SELECT e.id, e.emp_code, e.name, e.phone, s.name as shift_name, s.start_time as shift_start
       FROM employees e
       LEFT JOIN shifts s ON s.id = e.shift_id AND s.tenant_id = e.tenant_id
       WHERE e.tenant_id = ? AND e.active = 1
       ORDER BY e.emp_code ASC`
    )
      .bind(tenantId)
      .all<{
        id: string;
        emp_code: string;
        name: string;
        phone: string;
        shift_name: string | null;
        shift_start: string | null;
      }>(),
    c.env.DB.prepare(
      `SELECT id, employee_id, type, effective_time, status, reason, flags
       FROM punches
       WHERE tenant_id = ?
       ORDER BY effective_time ASC`
    )
      .bind(tenantId)
      .all<Pick<Punch, 'id' | 'employee_id' | 'type' | 'effective_time' | 'status' | 'reason' | 'flags'>>(),
    getTenantSettings(c.env.DB, tenantId),
  ]);

  const fiveDayStart = addDaysToDateStr(today, -4);
  const targetStart = `${targetMonth}-01`;
  const targetEnd = `${targetMonth}-31`;
  const leaveRangeStart = fiveDayStart < targetStart ? fiveDayStart : targetStart;
  const leaveRangeEnd = today > targetEnd ? today : targetEnd;

  const leaveEnabled = settings.sa_leave_control === 1;
  const [holidaysRes, approvedLeavesRes, pendingLeavesRow] = leaveEnabled
    ? await Promise.all([
        c.env.DB.prepare(
          `SELECT holiday_date, name
           FROM mandatory_holidays
           WHERE tenant_id = ? AND year IN (?, ?)`
        )
          .bind(tenantId, Number(today.slice(0, 4)), Number(targetMonth.slice(0, 4)))
          .all<{ holiday_date: string; name: string }>(),
        c.env.DB.prepare(
          `SELECT employee_id, leave_type, from_date, to_date, is_half_day, half_day_session, apply_comment
           FROM leave_requests
           WHERE tenant_id = ? AND status = 'approved' AND from_date <= ? AND to_date >= ?`
        )
          .bind(tenantId, leaveRangeEnd, leaveRangeStart)
          .all<{
            employee_id: string;
            leave_type: string;
            from_date: string;
            to_date: string;
            is_half_day: number;
            half_day_session: string | null;
            apply_comment: string;
          }>(),
        c.env.DB.prepare(
          `SELECT COUNT(*) as cnt
           FROM leave_requests
           WHERE tenant_id = ? AND status = 'pending'`
        )
          .bind(tenantId)
          .first<{ cnt: number }>(),
      ])
    : [{ results: [] }, { results: [] }, { cnt: 0 }];

  const holidayNameByDate = new Map(holidaysRes.results.map((h) => [h.holiday_date, h.name]));
  const holidayDateSet = new Set(holidaysRes.results.map((h) => h.holiday_date));
  const mandatoryHolidayTodayName = holidayNameByDate.get(today) ?? null;
  const isMandatoryHolidayToday = Boolean(mandatoryHolidayTodayName);
  const pendingLeavesCount = pendingLeavesRow?.cnt ?? 0;

  const [dashLeavePolicy, dashCustomLeaveTypes] =
    leaveEnabled && approvedLeavesRes.results.length > 0
      ? await Promise.all([
          getLeavePolicy(c.env.DB, tenantId),
          listCustomLeaveTypes(c.env.DB, tenantId, false),
        ])
      : [null, []];

  const approvedLeaveByDateEmp = new Map<string, Map<string, string>>();
  const todayLeaveDetailByEmp = new Map<
    string,
    {
      leave_type: string;
      leave_full: string;
      is_half_day: boolean;
      half_day_session: string | null;
      apply_comment: string;
    }
  >();
  for (const l of approvedLeavesRes.results) {
    const shortLabel = getLeaveTypeShortLabel(l.leave_type, dashLeavePolicy, dashCustomLeaveTypes);
    const fullLabel = getLeaveTypeFullLabel(l.leave_type, dashLeavePolicy, dashCustomLeaveTypes);
    const workingDates = expandApprovedLeaveWorkingDates({
      fromDate: l.from_date,
      toDate: l.to_date,
      weeklyOffCsv: settings.weekly_off_days,
      holidayDates: holidayDateSet,
      minDateYmd: leaveRangeStart,
      maxDateYmd: leaveRangeEnd,
    });
    for (const dStr of workingDates) {
      let dayMap = approvedLeaveByDateEmp.get(dStr);
      if (!dayMap) {
        dayMap = new Map<string, string>();
        approvedLeaveByDateEmp.set(dStr, dayMap);
      }
      dayMap.set(l.employee_id, shortLabel);
      if (dStr === today) {
        todayLeaveDetailByEmp.set(l.employee_id, {
          leave_type: shortLabel,
          leave_full: fullLabel,
          is_half_day: l.is_half_day === 1,
          half_day_session: l.half_day_session,
          apply_comment: l.apply_comment || '',
        });
      }
    }
  }
  const todayLeaveByEmp = approvedLeaveByDateEmp.get(today) ?? new Map<string, string>();

  const weeklyOffDays = parseWeeklyOffDays(settings.weekly_off_days);
  const isWeeklyOffToday = isWeeklyOffDate(today, settings.weekly_off_days);
  const activeEmployees = employeesRes.results;
  const activeIds = new Set(activeEmployees.map((e) => e.id));

  type DashPunchRow = (typeof punchesRes.results)[number];
  const emptyDayMap = new Map<string, DashPunchRow[]>();
  const byDateEmp = new Map<string, Map<string, DashPunchRow[]>>();
  let pendingReviewTotal = 0;

  for (const p of punchesRes.results) {
    if (p.status === 'pending') pendingReviewTotal++;
    if (!activeIds.has(p.employee_id)) continue;
    const localDate = getLocalParts(p.effective_time, tz).dateStr;
    let empMap = byDateEmp.get(localDate);
    if (!empMap) {
      empMap = new Map<string, DashPunchRow[]>();
      byDateEmp.set(localDate, empMap);
    }
    const list = empMap.get(p.employee_id) ?? [];
    list.push(p);
    empMap.set(p.employee_id, list);
  }

  // Today's breakdown: Already In vs Not In Yet / Weekly Off / Leave / Holiday / Absent Today
  const todayMap = byDateEmp.get(today) ?? emptyDayMap;
  const alreadyInEmployees: Array<{
    employee_id: string;
    emp_code: string;
    name: string;
    phone: string;
    shift_name: string | null;
    shift_start: string | null;
    in_time: string;
    out_time: string | null;
    currently_in: boolean;
    late: boolean;
    weekly_off: boolean;
  }> = [];
  const notInYetEmployees: Array<{
    employee_id: string;
    emp_code: string;
    name: string;
    phone: string;
    shift_name: string | null;
    shift_start: string | null;
    status_today:
      | 'absent'
      | 'weekly_off'
      | 'pending_review'
      | 'rejected_attempt'
      | 'on_leave'
      | 'mandatory_holiday';
    leave_type?: string | null;
    last_attempt_reason: string | null;
  }> = [];

  let currentlyInCount = 0;
  let punchedOutCount = 0;
  let lateTodayCount = 0;
  let pendingTodayCount = 0;
  let weeklyOffTodayCount = 0;
  let onLeaveTodayCount = 0;

  for (const emp of activeEmployees) {
    const list = todayMap.get(emp.id) ?? [];
    const acceptedIns = list.filter((p) => p.type === 'in' && p.status === 'accepted');
    const acceptedOuts = list.filter((p) => p.type === 'out' && p.status === 'accepted');
    const pendingIns = list.filter((p) => p.type === 'in' && p.status === 'pending');
    const rejectedIns = list.filter((p) => p.type === 'in' && p.status === 'rejected');

    if (acceptedIns.length > 0) {
      const nonRejected = list.filter((p) => p.status !== 'rejected');
      const latest = nonRejected[nonRejected.length - 1];
      const latestFlags = (latest?.flags ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const isCurrentlyIn =
        latest?.type === 'in' && !latestFlags.includes('missed_out');
      if (isCurrentlyIn) currentlyInCount++;
      else punchedOutCount++;

      const isLate = acceptedIns.some((p) =>
        (p.flags ?? '')
          .split(',')
          .map((s) => s.trim())
          .includes('late')
      );
      if (isLate) lateTodayCount++;

      const workedWeeklyOff =
        isWeeklyOffToday ||
        acceptedIns.some((p) =>
          (p.flags ?? '')
            .split(',')
            .map((s) => s.trim())
            .includes('weekly_off')
        );

      alreadyInEmployees.push({
        employee_id: emp.id,
        emp_code: emp.emp_code,
        name: emp.name,
        phone: emp.phone,
        shift_name: emp.shift_name,
        shift_start: emp.shift_start,
        in_time: formatTime12Hour(acceptedIns[0].effective_time, tz),
        out_time:
          acceptedOuts.length > 0
            ? formatTime12Hour(acceptedOuts[acceptedOuts.length - 1].effective_time, tz)
            : null,
        currently_in: isCurrentlyIn,
        late: isLate,
        weekly_off: workedWeeklyOff,
      });
    } else {
      const empLeaveType = todayLeaveByEmp.get(emp.id) ?? null;
      const statusToday:
        | 'absent'
        | 'weekly_off'
        | 'pending_review'
        | 'rejected_attempt'
        | 'on_leave'
        | 'mandatory_holiday' =
        pendingIns.length > 0
          ? 'pending_review'
          : rejectedIns.length > 0
            ? 'rejected_attempt'
            : empLeaveType
              ? 'on_leave'
              : isMandatoryHolidayToday
                ? 'mandatory_holiday'
                : isWeeklyOffToday
                  ? 'weekly_off'
                  : 'absent';
      if (statusToday === 'pending_review') pendingTodayCount++;
      if (statusToday === 'weekly_off') weeklyOffTodayCount++;
      if (statusToday === 'on_leave') onLeaveTodayCount++;
      const lastAttempt =
        pendingIns[pendingIns.length - 1] ?? rejectedIns[rejectedIns.length - 1] ?? null;

      notInYetEmployees.push({
        employee_id: emp.id,
        emp_code: emp.emp_code,
        name: emp.name,
        phone: emp.phone,
        shift_name: emp.shift_name,
        shift_start: emp.shift_start,
        status_today: statusToday,
        leave_type: empLeaveType,
        last_attempt_reason: lastAttempt?.reason ?? null,
      });
    }
  }

  const summarizeDay = (dateStr: string) => {
    const empMap = byDateEmp.get(dateStr) ?? emptyDayMap;
    const isOff = isWeeklyOffDate(dateStr, settings.weekly_off_days);
    const isHoliday = holidayDateSet.has(dateStr);
    const dayLeaves = approvedLeaveByDateEmp.get(dateStr);
    let present = 0;
    let late = 0;
    let pending = 0;
    let onLeave = 0;
    for (const emp of activeEmployees) {
      const list = empMap.get(emp.id) ?? [];
      const accIn = list.filter((p) => p.type === 'in' && p.status === 'accepted');
      if (accIn.length > 0) {
        present++;
        if (
          accIn.some((p) =>
            (p.flags ?? '')
              .split(',')
              .map((s) => s.trim())
              .includes('late')
          )
        ) {
          late++;
        }
      } else if (list.some((p) => p.type === 'in' && p.status === 'pending')) {
        pending++;
      } else if (!isOff && !isHoliday && dayLeaves?.has(emp.id)) {
        onLeave++;
      }
    }
    const unpunched = Math.max(0, activeEmployees.length - present - pending - onLeave);
    return {
      is_weekly_off: isOff,
      is_holiday: isHoliday,
      present_count: present,
      on_leave_count: onLeave,
      absent_count: isOff || isHoliday ? 0 : unpunched,
      weekly_off_count: isOff || isHoliday ? unpunched : 0,
      late_count: late,
      pending_count: pending,
    };
  };

  // Last 5 days trend (ending today)
  const [ty, tm, td] = today.split('-').map(Number);
  const last5Days: Array<{
    date: string;
    label: string;
    is_weekly_off: boolean;
    is_holiday?: boolean;
    present_count: number;
    on_leave_count?: number;
    absent_count: number;
    weekly_off_count: number;
    late_count: number;
    pending_count: number;
  }> = [];
  for (let offset = 4; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(ty, tm - 1, td - offset));
    const yStr = String(dt.getUTCFullYear());
    const mNum = dt.getUTCMonth();
    const dNum = dt.getUTCDate();
    const dateStr = `${yStr}-${String(mNum + 1).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
    const label = `${String(dNum).padStart(2, '0')} ${MONTH_ABBR[mNum]}`;
    last5Days.push({
      date: dateStr,
      label,
      ...summarizeDay(dateStr),
    });
  }

  // Monthly view
  const [my, mm] = targetMonth.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(my, mm, 0)).getUTCDate();
  const monthlyDaily: Array<{
    day: number;
    date: string;
    is_future: boolean;
    is_weekly_off: boolean;
    is_holiday?: boolean;
    present_count: number;
    on_leave_count?: number;
    absent_count: number;
    weekly_off_count: number;
    late_count: number;
    pending_count: number;
  }> = [];

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${my}-${String(mm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const isFuture = dateStr > today;
    const isOff = isWeeklyOffDate(dateStr, settings.weekly_off_days);
    const isHoliday = holidayDateSet.has(dateStr);
    if (isFuture) {
      monthlyDaily.push({
        day,
        date: dateStr,
        is_future: true,
        is_weekly_off: isOff,
        is_holiday: isHoliday,
        present_count: 0,
        on_leave_count: 0,
        absent_count: 0,
        weekly_off_count: 0,
        late_count: 0,
        pending_count: 0,
      });
    } else {
      monthlyDaily.push({
        day,
        date: dateStr,
        is_future: false,
        ...summarizeDay(dateStr),
      });
    }
  }

  const workingElapsedCount = monthlyDaily.filter(
    (d) => !d.is_future && !d.is_weekly_off && !d.is_holiday
  ).length;
  const monthlyEmployees = activeEmployees.map((emp) => {
    let presentDays = 0;
    let lateDays = 0;
    let absentDays = 0;
    let weeklyOffWorkedDays = 0;
    const byDay: Record<
      string,
      | 'present'
      | 'late'
      | 'pending'
      | 'absent'
      | 'weekly_off'
      | 'weekly_off_work'
      | 'on_leave'
      | 'future'
    > = {};

    for (const d of monthlyDaily) {
      if (d.is_future) {
        byDay[String(d.day)] = 'future';
        continue;
      }
      const list = byDateEmp.get(d.date)?.get(emp.id) ?? [];
      const accIn = list.filter((p) => p.type === 'in' && p.status === 'accepted');
      if (accIn.length > 0) {
        presentDays++;
        const isLate = accIn.some((p) =>
          (p.flags ?? '')
            .split(',')
            .map((s) => s.trim())
            .includes('late')
        );
        if (d.is_weekly_off || d.is_holiday) {
          weeklyOffWorkedDays++;
          byDay[String(d.day)] = 'weekly_off_work';
        } else if (isLate) {
          lateDays++;
          byDay[String(d.day)] = 'late';
        } else {
          byDay[String(d.day)] = 'present';
        }
      } else if (list.some((p) => p.type === 'in' && p.status === 'pending')) {
        byDay[String(d.day)] = 'pending';
      } else if (d.is_weekly_off || d.is_holiday) {
        byDay[String(d.day)] = 'weekly_off';
      } else if (approvedLeaveByDateEmp.get(d.date)?.has(emp.id)) {
        byDay[String(d.day)] = 'on_leave';
      } else {
        absentDays++;
        byDay[String(d.day)] = 'absent';
      }
    }

    const attendancePct =
      workingElapsedCount > 0
        ? Math.min(100, Math.round((presentDays / workingElapsedCount) * 100))
        : presentDays > 0
          ? 100
          : 0;

    return {
      employee_id: emp.id,
      emp_code: emp.emp_code,
      name: emp.name,
      present_days: presentDays,
      absent_days: absentDays,
      late_days: lateDays,
      weekly_off_worked_days: weeklyOffWorkedDays,
      attendance_pct: attendancePct,
      by_day: byDay,
    };
  });

  const punchedInIdSet = new Set(alreadyInEmployees.map((e) => e.employee_id));
  const onLeaveEmployees = activeEmployees
    .filter((emp) => todayLeaveDetailByEmp.has(emp.id))
    .map((emp) => {
      const info = todayLeaveDetailByEmp.get(emp.id)!;
      return {
        employee_id: emp.id,
        emp_code: emp.emp_code,
        name: emp.name,
        phone: emp.phone,
        shift_name: emp.shift_name,
        shift_start: emp.shift_start,
        leave_type: info.leave_type,
        leave_full: info.leave_full,
        is_half_day: info.is_half_day,
        half_day_session: info.half_day_session,
        apply_comment: info.apply_comment,
        punched_in_today: punchedInIdSet.has(emp.id),
      };
    });

  return c.json({
    today,
    month: targetMonth,
    timezone: tz,
    leave_enabled: leaveEnabled,
    is_weekly_off_today: isWeeklyOffToday,
    is_mandatory_holiday_today: isMandatoryHolidayToday,
    mandatory_holiday_name_today: mandatoryHolidayTodayName,
    weekly_off_days: weeklyOffDays,
    summary: {
      total_employees: activeEmployees.length,
      punched_in_today: alreadyInEmployees.length,
      currently_in: currentlyInCount,
      punched_out_today: punchedOutCount,
      not_punched_in_today: notInYetEmployees.length,
      absent_today_count: notInYetEmployees.filter(
        (e) => e.status_today === 'absent' || e.status_today === 'rejected_attempt'
      ).length,
      weekly_off_today_count: weeklyOffTodayCount,
      on_leave_today_count: onLeaveEmployees.length,
      pending_leaves_count: pendingLeavesCount,
      pending_today_count: pendingTodayCount,
      pending_review_total: pendingReviewTotal,
      late_today: lateTodayCount,
    },
    already_in_employees: alreadyInEmployees,
    not_in_yet_employees: notInYetEmployees,
    on_leave_employees: onLeaveEmployees,
    last_5_days: last5Days,
    monthly_daily: monthlyDaily,
    monthly_employees: monthlyEmployees,
  });
});

// ==================== FESTIVAL / CUSTOM GREETINGS ====================

adminRoutes.get('/greetings', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const rows = await c.env.DB.prepare(
    `SELECT id, tenant_id, title, message, show_date, COALESCE(end_date, show_date) as end_date,
            effect, active, created_by_role, created_at
     FROM tenant_greetings
     WHERE tenant_id = ?
     ORDER BY show_date DESC, created_at DESC`
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();
  return c.json({ greetings: rows.results });
});

adminRoutes.post('/greetings', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = greetingCreateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Invalid greeting' }, 400);
  }
  const d = parsed.data;
  const range = resolveGreetingDateRange(d.show_date, d.end_date);
  if (range.error) {
    return c.json({ error: range.error }, 400);
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO tenant_greetings (id, tenant_id, title, message, show_date, end_date, effect, active, created_by_role, created_by_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      tenantId,
      d.title,
      d.message || null,
      d.show_date,
      range.endDate,
      d.effect,
      d.active,
      session.acting_as_superadmin ? 'superadmin' : 'admin',
      session.sub,
      now
    )
    .run();

  return c.json(
    {
      greeting: {
        id,
        tenant_id: tenantId,
        title: d.title,
        message: d.message || null,
        show_date: d.show_date,
        end_date: range.endDate,
        effect: d.effect,
        active: d.active,
        created_by_role: session.acting_as_superadmin ? 'superadmin' : 'admin',
        created_at: now,
      },
    },
    201
  );
});

adminRoutes.patch('/greetings/:id', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = greetingUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Invalid greeting update' }, 400);
  }
  const existing = await c.env.DB.prepare(
    'SELECT id, show_date, end_date FROM tenant_greetings WHERE id = ? AND tenant_id = ?'
  )
    .bind(id, tenantId)
    .first<{ id: string; show_date: string; end_date: string | null }>();
  if (!existing) {
    return c.json({ error: 'Greeting not found' }, 404);
  }
  const d = parsed.data;
  const nextStart = d.show_date ?? existing.show_date;
  const nextEnd = d.end_date !== undefined ? d.end_date : existing.end_date;
  const range = resolveGreetingDateRange(nextStart, nextEnd);
  if (range.error) {
    return c.json({ error: range.error }, 400);
  }
  await c.env.DB.prepare(
    `UPDATE tenant_greetings
     SET title = COALESCE(?, title),
         message = CASE WHEN ? THEN ? ELSE message END,
         show_date = COALESCE(?, show_date),
         end_date = ?,
         effect = COALESCE(?, effect),
         active = COALESCE(?, active)
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(
      d.title ?? null,
      d.message !== undefined ? 1 : 0,
      d.message ?? null,
      d.show_date ?? null,
      range.endDate,
      d.effect ?? null,
      d.active ?? null,
      id,
      tenantId
    )
    .run();
  return c.json({ ok: true });
});

adminRoutes.delete('/greetings/:id', async (c) => {
  const tenantId = c.get('session').tenant_id!;
  const id = c.req.param('id');
  await c.env.DB.prepare('DELETE FROM tenant_greetings WHERE id = ? AND tenant_id = ?')
    .bind(id, tenantId)
    .run();
  return c.json({ ok: true });
});

export default adminRoutes;
