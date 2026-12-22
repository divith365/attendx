import { Hono } from 'hono';
import { z } from 'zod';
import {
  addDaysToDateStr,
  checkGeofence,
  DEFAULT_TIMEZONE,
  euclideanDistance,
  findMatchingWifiLocation,
  getLeaveTypeFullLabel,
  getLocalParts,
  isBirthdayOnDate,
  isWeeklyOffDate,
  MIN_REGISTRATION_QUALITY_SCORE,
  normalizeDateInput,
  normalizeDateOfBirthInput,
  normalizeEmailInput,
  normalizeTenDigitPhone,
  parseWeeklyOffDays,
  PHONE_FORMAT_ERROR,
  resolveEmployeePunchRequirements,
  type Location,
  type Punch,
} from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { signFileUrl } from '../lib/crypto.js';
import { writeAuditLog } from '../lib/audit.js';
import {
  getLeavePolicy,
  listApprovedLeaveAttendanceEntries,
  listCustomLeaveTypes,
} from '../lib/leave-helpers.js';
import {
  appendFlag,
  applyShiftTimingFlags,
  computeDescriptorSpread,
  evaluateEmployeeDevice,
  fetchEmployeeAndSharedDevices,
  findOpenPunchIn,
  getClientIp,
  getEmployeeShift,
  getTenantSettings,
  hasCompletedDailyAttendance,
  hasCompletedDailyAttendanceFromRows,
  parseDeviceMeta,
  parseFaceRegistrationFormData,
  prepareUpsertEmployeeDeviceStmt,
} from '../lib/punch-helpers.js';
import { requireAuth } from '../middleware/auth.js';
import employeeLeaveRoutes from './leaves-employee.js';

function buildPunchAuditSummary(params: {
  employeeName: string;
  type: 'in' | 'out';
  status: 'accepted' | 'pending' | 'rejected';
  reason: string | null;
  score: number | null;
  threshold: number;
  distanceM: number | null;
  locationName: string | null;
  accuracy: number | null;
  minGpsAccuracyM: number;
  newDevice: number;
  sharedOwnerName?: string | null;
  isWfh?: boolean;
  usedWifiFallback?: boolean;
  gpsDisabled?: boolean;
  photoDisabled?: boolean;
  lat?: number | null;
  lng?: number | null;
}): { action: string; summary: string } {
  const dir = params.type.toUpperCase();
  const scoreTxt = params.score !== null ? params.score.toFixed(2) : 'N/A';
  const threshTxt = params.threshold.toFixed(2);
  const distTxt = params.distanceM !== null ? `${Math.round(params.distanceM)}m` : null;
  const wfhCoordTxt =
    params.isWfh && typeof params.lat === 'number' && typeof params.lng === 'number'
      ? `WFH (${params.lat.toFixed(5)}, ${params.lng.toFixed(5)})`
      : params.isWfh
        ? params.gpsDisabled
          ? 'WFH (GPS off)'
          : 'WFH'
        : null;

  if (params.status === 'accepted') {
    const parts = [params.photoDisabled ? 'photo off' : `score ${scoreTxt}`];
    if (wfhCoordTxt) {
      parts.push(wfhCoordTxt);
    } else if (params.gpsDisabled) {
      parts.push('GPS off');
    } else if (params.usedWifiFallback && params.locationName) {
      parts.push(`${params.locationName} (Office Wi-Fi)`);
    } else if (distTxt && params.locationName) {
      parts.push(`${distTxt} from ${params.locationName}`);
    }
    if (params.newDevice === 1) parts.push('new device');
    return {
      action: 'punch_accepted',
      summary: `${params.employeeName} punched ${dir} (${parts.join(', ')})`,
    };
  }

  const action = params.status === 'pending' ? 'punch_pending' : 'punch_rejected';
  let summary: string;
  switch (params.reason) {
    case 'shared_device':
      summary = `${params.employeeName} tried punch ${dir} from a phone registered to ${params.sharedOwnerName || 'another employee'}`;
      break;
    case 'new_device_approval':
      summary = `${params.employeeName} punched ${dir} from an unrecognized phone (awaiting admin approval)`;
      break;
    case 'outside_fence':
      summary = `${params.employeeName} tried punch ${dir} from outside fence${
        distTxt && params.locationName ? ` (${distTxt} from ${params.locationName})` : ''
      }`;
      break;
    case 'poor_gps_accuracy':
      summary = `${params.employeeName} tried punch ${dir} with poor GPS accuracy (${
        params.accuracy !== null ? `${Math.round(params.accuracy)}m` : 'N/A'
      } > ${params.minGpsAccuracyM}m)`;
      break;
    case 'no_assigned_location':
      summary = `${params.employeeName} tried punch ${dir} without an assigned work site`;
      break;
    case 'liveness_failed':
      summary = `${params.employeeName} failed liveness check on punch ${dir}`;
      break;
    case 'face_mismatch':
      summary = `${params.employeeName} tried punch ${dir} without proper face match (score ${scoreTxt} > ${threshTxt})`;
      break;
    case 'no_registered_faces':
      summary = `${params.employeeName} tried punch ${dir} with no registered face photos`;
      break;
    case 'lookalike_flag':
      summary = `${params.employeeName} flagged for look-alike check on punch ${dir} (score ${scoreTxt})`;
      break;
    default:
      summary = `${params.employeeName} tried punch ${dir} (${params.reason || params.status})`;
      break;
  }

  return { action, summary };
}

const employeeRoutes = new Hono<AppEnv>();

const requireEmployee = requireAuth({ roles: ['employee'] });
employeeRoutes.use('/me/*', requireEmployee);
employeeRoutes.use('/punch', requireEmployee);
employeeRoutes.route('/me/leaves', employeeLeaveRoutes);

async function getEmployeeLocations(
  db: D1Database,
  tenantId: string,
  employeeId: string
): Promise<Location[]> {
  const rows = await db
    .prepare(
      `SELECT l.*
       FROM locations l
       INNER JOIN employee_locations el ON el.location_id = l.id
       WHERE el.tenant_id = ? AND el.employee_id = ? AND l.tenant_id = ? AND l.active = 1`
    )
    .bind(tenantId, employeeId, tenantId)
    .all<Location>();
  return rows.results;
}

const MAX_PROFILE_PHOTO_BYTES = 5 * 1024 * 1024;
const ALLOWED_PROFILE_PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const optionalNullableString = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .nullable()
    .optional();

const updateMyProfileSchema = z.object({
  date_of_birth: optionalNullableString(20),
  date_of_joining: optionalNullableString(20),
  email: optionalNullableString(120),
  emergency_contact: optionalNullableString(120),
});

employeeRoutes.get('/me/profile', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const emp = await c.env.DB.prepare(
    `SELECT e.id, e.emp_code, e.name, e.phone, e.gender,
            e.date_of_birth, e.date_of_joining, e.email, e.emergency_contact, e.profile_photo_r2_key,
            s.name as shift_name
     FROM employees e
     LEFT JOIN shifts s ON s.id = e.shift_id
     WHERE e.id = ? AND e.tenant_id = ?`
  )
    .bind(session.sub, tenantId)
    .first<{
      id: string;
      emp_code: string;
      name: string;
      phone: string;
      gender: string | null;
      date_of_birth: string | null;
      date_of_joining: string | null;
      email: string | null;
      emergency_contact: string | null;
      profile_photo_r2_key: string | null;
      shift_name: string | null;
    }>();

  if (!emp) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const tenant = await c.env.DB.prepare('SELECT timezone FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<{ timezone: string }>();
  const todayLocal = getLocalParts(
    new Date().toISOString(),
    tenant?.timezone || DEFAULT_TIMEZONE
  ).dateStr;

  const profilePhotoUrl = emp.profile_photo_r2_key
    ? await signFileUrl(emp.profile_photo_r2_key, c.env.FILE_SIGNING_SECRET, 3600)
    : null;

  return c.json({
    profile: {
      id: emp.id,
      emp_code: emp.emp_code,
      name: emp.name,
      phone: emp.phone,
      gender: emp.gender,
      shift_name: emp.shift_name,
      date_of_birth: emp.date_of_birth,
      date_of_joining: emp.date_of_joining,
      email: emp.email,
      emergency_contact: emp.emergency_contact,
      profile_photo_url: profilePhotoUrl,
      is_birthday_today: isBirthdayOnDate(emp.date_of_birth, todayLocal),
    },
  });
});

employeeRoutes.patch('/me/profile', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.json().catch(() => null);
  const parsed = updateMyProfileSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message || 'Invalid profile update' },
      400
    );
  }

  const existing = await c.env.DB.prepare(
    'SELECT date_of_birth, date_of_joining, email, emergency_contact FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(session.sub, tenantId)
    .first<{
      date_of_birth: string | null;
      date_of_joining: string | null;
      email: string | null;
      emergency_contact: string | null;
    }>();
  if (!existing) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const d = parsed.data;
  let nextDob = existing.date_of_birth;
  if (d.date_of_birth !== undefined) {
    if (!d.date_of_birth) {
      nextDob = null;
    } else {
      const normalized = normalizeDateOfBirthInput(d.date_of_birth);
      if (!normalized) {
        return c.json(
          { error: 'Date of birth must be a valid DD-MM or DD-MM-YYYY date' },
          400
        );
      }
      nextDob = normalized;
    }
  }

  let nextDoj = existing.date_of_joining;
  if (d.date_of_joining !== undefined) {
    if (!d.date_of_joining) {
      nextDoj = null;
    } else {
      const normalized = normalizeDateInput(d.date_of_joining);
      if (!normalized) {
        return c.json(
          { error: 'Date of joining must be a valid DD-MM-YYYY or YYYY-MM-DD date' },
          400
        );
      }
      nextDoj = normalized;
    }
  }

  let nextEmail = existing.email;
  if (d.email !== undefined) {
    if (!d.email) {
      nextEmail = null;
    } else {
      const normalized = normalizeEmailInput(d.email);
      if (!normalized) {
        return c.json({ error: 'Please enter a valid email address (e.g. name@company.com)' }, 400);
      }
      nextEmail = normalized;
    }
  }

  let nextEmergency = existing.emergency_contact;
  if (d.emergency_contact !== undefined) {
    if (!d.emergency_contact) {
      nextEmergency = null;
    } else {
      const normalized = normalizeTenDigitPhone(d.emergency_contact);
      if (!normalized) {
        return c.json({ error: PHONE_FORMAT_ERROR }, 400);
      }
      nextEmergency = normalized;
    }
  }

  await c.env.DB.prepare(
    `UPDATE employees
     SET date_of_birth = ?,
         date_of_joining = ?,
         email = ?,
         emergency_contact = ?
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(nextDob, nextDoj, nextEmail, nextEmergency, session.sub, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'employee',
    actorId: session.sub,
    employeeId: session.sub,
    action: 'update_employee_profile',
    oldValue: existing,
    newValue: {
      date_of_birth: nextDob,
      date_of_joining: nextDoj,
      email: nextEmail,
      emergency_contact: nextEmergency,
    },
    reason: 'Employee updated own profile details',
  });

  const tenant = await c.env.DB.prepare('SELECT timezone FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<{ timezone: string }>();
  const todayLocal = getLocalParts(
    new Date().toISOString(),
    tenant?.timezone || DEFAULT_TIMEZONE
  ).dateStr;

  return c.json({
    ok: true,
    date_of_birth: nextDob,
    date_of_joining: nextDoj,
    email: nextEmail,
    emergency_contact: nextEmergency,
    is_birthday_today: isBirthdayOnDate(nextDob, todayLocal),
  });
});

employeeRoutes.post('/me/profile/photo', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const body = await c.req.parseBody().catch(() => null);
  const file = body?.photo;
  if (!(file instanceof File)) {
    return c.json({ error: 'Please select an image file to upload' }, 400);
  }
  const ext = ALLOWED_PROFILE_PHOTO_TYPES[file.type.toLowerCase()];
  if (!ext) {
    return c.json({ error: 'Profile photo must be a JPG, PNG, or WebP image' }, 400);
  }
  if (file.size === 0 || file.size > MAX_PROFILE_PHOTO_BYTES) {
    return c.json({ error: 'Profile photo must be under 5 MB' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT profile_photo_r2_key FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(session.sub, tenantId)
    .first<{ profile_photo_r2_key: string | null }>();
  if (!existing) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const nextKey = `tenants/${tenantId}/profile-photos/${session.sub}-${crypto.randomUUID()}.${ext}`;
  const bytes = await file.arrayBuffer();
  await c.env.SELFIE_BUCKET.put(nextKey, bytes, {
    httpMetadata: { contentType: file.type },
  });

  await c.env.DB.prepare(
    'UPDATE employees SET profile_photo_r2_key = ? WHERE id = ? AND tenant_id = ?'
  )
    .bind(nextKey, session.sub, tenantId)
    .run();

  if (existing.profile_photo_r2_key) {
    await c.env.SELFIE_BUCKET.delete(existing.profile_photo_r2_key).catch(() => undefined);
  }

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'employee',
    actorId: session.sub,
    employeeId: session.sub,
    action: 'update_employee_profile_photo',
    oldValue: { profile_photo_r2_key: existing.profile_photo_r2_key },
    newValue: { profile_photo_r2_key: nextKey },
    reason: 'Employee updated own profile photo',
  });

  const profilePhotoUrl = await signFileUrl(nextKey, c.env.FILE_SIGNING_SECRET, 3600);
  return c.json({ ok: true, profile_photo_url: profilePhotoUrl });
});

employeeRoutes.delete('/me/profile/photo', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const existing = await c.env.DB.prepare(
    'SELECT profile_photo_r2_key FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(session.sub, tenantId)
    .first<{ profile_photo_r2_key: string | null }>();
  if (!existing) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  if (existing.profile_photo_r2_key) {
    await c.env.SELFIE_BUCKET.delete(existing.profile_photo_r2_key).catch(() => undefined);
  }

  await c.env.DB.prepare(
    'UPDATE employees SET profile_photo_r2_key = NULL WHERE id = ? AND tenant_id = ?'
  )
    .bind(session.sub, tenantId)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'employee',
    actorId: session.sub,
    employeeId: session.sub,
    action: 'remove_employee_profile_photo',
    oldValue: { profile_photo_r2_key: existing.profile_photo_r2_key },
    newValue: { profile_photo_r2_key: null },
    reason: 'Employee removed own profile photo',
  });

  return c.json({ ok: true, profile_photo_url: null });
});

employeeRoutes.get('/me/faces', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const rows = await c.env.DB.prepare(
    `SELECT id, descriptor_json, photo_r2_key, created_at
     FROM employee_faces
     WHERE tenant_id = ? AND employee_id = ? AND status = 'approved'
     ORDER BY created_at ASC`
  )
    .bind(tenantId, session.sub)
    .all<{
      id: string;
      descriptor_json: string;
      photo_r2_key: string;
      created_at: string;
    }>();

  const faces = await Promise.all(
    rows.results.map(async (r) => ({
      id: r.id,
      descriptor: JSON.parse(r.descriptor_json) as number[],
      photo_url: await signFileUrl(r.photo_r2_key, c.env.FILE_SIGNING_SECRET, 600),
      created_at: r.created_at,
    }))
  );

  return c.json({ faces });
});

employeeRoutes.post('/me/faces', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;

  const settings = await getTenantSettings(c.env.DB, tenantId);
  if (settings.allow_self_face_reg !== 1) {
    return c.json(
      { error: 'Remote face self-registration is disabled for your organization' },
      403
    );
  }

  const contentType = c.req.header('content-type') || '';
  if (!contentType.includes('multipart/form-data')) {
    return c.json({ error: 'Expected multipart/form-data' }, 400);
  }

  const emp = await c.env.DB.prepare(
    'SELECT id, name, active FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(session.sub, tenantId)
    .first<{ id: string; name: string; active: number }>();
  if (!emp || emp.active !== 1) {
    return c.json({ error: 'Active employee account required' }, 403);
  }

  const form = await c.req.formData();
  const livenessRaw = String(form.get('liveness') || '');
  if (livenessRaw !== 'true' && livenessRaw !== '1') {
    return c.json(
      { error: 'Liveness check must pass before submitting self-registration photos' },
      400
    );
  }

  const parsed = parseFaceRegistrationFormData(form, MIN_REGISTRATION_QUALITY_SCORE);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, 400);
  }

  const { descriptors, photos, qualityScores } = parsed.data;
  const buffers: Array<{ buf: ArrayBuffer; contentType: string }> = [];
  for (let i = 0; i < photos.length; i++) {
    const buf = await photos[i].arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 2 * 1024 * 1024) {
      return c.json({ error: `Photo #${i + 1} must be between 1 byte and 2 MB` }, 400);
    }
    buffers.push({ buf, contentType: photos[i].type || 'image/jpeg' });
  }

  // Replace only prior pending self-registrations; keep any active approved photos intact so
  // re-registration requests never block daily punching while awaiting admin review.
  const oldPending = await c.env.DB.prepare(
    `SELECT photo_r2_key FROM employee_faces WHERE tenant_id = ? AND employee_id = ? AND status = 'pending'`
  )
    .bind(tenantId, session.sub)
    .all<{ photo_r2_key: string }>();
  if (oldPending.results.length > 0) {
    await Promise.allSettled(
      oldPending.results.map((r) => c.env.SELFIE_BUCKET.delete(r.photo_r2_key))
    );
    await c.env.DB.prepare(
      `DELETE FROM employee_faces WHERE tenant_id = ? AND employee_id = ? AND status = 'pending'`
    )
      .bind(tenantId, session.sub)
      .run();
  }

  const now = new Date().toISOString();
  const regDeviceId = (c.req.header('X-Device-Id') || '').trim() || null;
  if (regDeviceId) {
    const devRows = await fetchEmployeeAndSharedDevices(
      c.env.DB,
      tenantId,
      session.sub,
      regDeviceId
    );
    const { existingDevice, ownCount, sharedOwner } = evaluateEmployeeDevice(
      devRows,
      session.sub,
      regDeviceId
    );
    if (sharedOwner && settings.block_shared_device !== 0) {
      return c.json(
        {
          error: `This phone is already registered to another employee (${sharedOwner.employee_name}). Use your own phone or ask your Admin to unbind the device.`,
          code: 'SHARED_DEVICE',
        },
        403
      );
    }
    if (ownCount === 0 || existingDevice) {
      await prepareUpsertEmployeeDeviceStmt(c.env.DB, {
        existingDeviceId: existingDevice?.id ?? null,
        tenantId,
        employeeId: session.sub,
        deviceId: regDeviceId,
        now,
        meta: parseDeviceMeta(form.get('device_meta')),
      }).run();
    }
  }

  for (let i = 0; i < descriptors.length; i++) {
    const faceId = crypto.randomUUID();
    const r2Key = `tenants/${tenantId}/faces/${session.sub}/${faceId}.jpg`;
    await c.env.SELFIE_BUCKET.put(r2Key, buffers[i].buf, {
      httpMetadata: { contentType: buffers[i].contentType },
    });
    await c.env.DB.prepare(
      `INSERT INTO employee_faces
        (id, tenant_id, employee_id, descriptor_json, photo_r2_key, status, quality_score, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`
    )
      .bind(
        faceId,
        tenantId,
        session.sub,
        JSON.stringify(descriptors[i]),
        r2Key,
        qualityScores[i],
        now
      )
      .run();
  }

  await c.env.DB.prepare(
    `UPDATE employees
     SET face_consent_at = COALESCE(face_consent_at, ?)
     WHERE id = ? AND tenant_id = ?`
  )
    .bind(now, session.sub, tenantId)
    .run();

  const { regSpread, regMinGap } = computeDescriptorSpread(descriptors);
  await writeAuditLog(c.env.DB, {
    tenantId,
    actorType: 'employee',
    actorId: session.sub,
    action: 'self_register_faces',
    employeeId: session.sub,
    newValue: {
      count: descriptors.length,
      quality_scores: qualityScores,
      reg_spread: regSpread,
      reg_min_gap: regMinGap,
      liveness_passed: true,
      device_id: regDeviceId ?? undefined,
    },
    reason: `${emp.name} submitted ${descriptors.length} self-registration face photo(s) for admin approval`,
  });

  return c.json(
    {
      ok: true,
      count: descriptors.length,
      status: 'pending',
      quality_scores: qualityScores,
    },
    201
  );
});

employeeRoutes.get('/me/status', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;

  const emp = await c.env.DB.prepare(
    'SELECT id, emp_code, name, phone, shift_id, face_consent_at, active, rereg_requested, wfh_allowed, gps_required, photo_required FROM employees WHERE id = ? AND tenant_id = ?'
  )
    .bind(session.sub, tenantId)
    .first<{
      id: string;
      emp_code: string;
      name: string;
      phone: string;
      shift_id: string | null;
      face_consent_at: string | null;
      active: number;
      rereg_requested: number;
      wfh_allowed: number;
      gps_required: number | null;
      photo_required: number | null;
    }>();

  if (!emp) {
    return c.json({ error: 'Employee not found' }, 404);
  }

  const [openPunch, shift, locations, settings, faceCountsRow, recentPunches] = await Promise.all([
    findOpenPunchIn(c.env.DB, tenantId, session.sub),
    getEmployeeShift(c.env.DB, tenantId, emp.shift_id),
    getEmployeeLocations(c.env.DB, tenantId, session.sub),
    getTenantSettings(c.env.DB, tenantId),
    c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0) as approved_cnt,
         COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) as pending_cnt
       FROM employee_faces
       WHERE tenant_id = ? AND employee_id = ?`
    )
      .bind(tenantId, session.sub)
      .first<{ approved_cnt: number; pending_cnt: number }>(),
    c.env.DB.prepare(
      `SELECT p.*, l.name as location_name
       FROM punches p
       LEFT JOIN locations l ON l.id = p.location_id
       WHERE p.tenant_id = ? AND p.employee_id = ?
       ORDER BY p.effective_time DESC, p.created_at DESC
       LIMIT 20`
    )
      .bind(tenantId, session.sub)
      .all<Punch & { location_name: string | null }>(),
  ]);

  const nowIso = new Date().toISOString();
  const todayLocal = getLocalParts(nowIso, session.timezone).dateStr;
  const todayPunches = recentPunches.results.filter(
    (p) => getLocalParts(p.effective_time, session.timezone).dateStr === todayLocal
  );
  const dailyCompleted =
    settings.one_punch_per_day !== 0 &&
    !openPunch &&
    hasCompletedDailyAttendanceFromRows(todayPunches, session.timezone, nowIso);
  const effectiveReqs = resolveEmployeePunchRequirements(settings, emp);
  const wifiFallbackEnabled =
    effectiveReqs.gpsRequired &&
    settings.sa_wifi_ip_control === 1 &&
    locations.some((l) => l.active === 1 && Boolean(l.static_ips));
  const wifiMatchedLoc = wifiFallbackEnabled
    ? findMatchingWifiLocation(getClientIp(c.req.raw), locations)
    : null;

  const leaveEnabled = settings.sa_leave_control === 1;
  const [todayHoliday, todayLeave] = leaveEnabled
    ? await Promise.all([
        c.env.DB.prepare(
          'SELECT name FROM mandatory_holidays WHERE tenant_id = ? AND holiday_date = ? LIMIT 1'
        )
          .bind(tenantId, todayLocal)
          .first<{ name: string }>(),
        c.env.DB.prepare(
          `SELECT leave_type, is_half_day, half_day_session FROM leave_requests
           WHERE tenant_id = ? AND employee_id = ? AND status = 'approved'
             AND from_date <= ? AND to_date >= ?
           LIMIT 1`
        )
          .bind(tenantId, session.sub, todayLocal, todayLocal)
          .first<{ leave_type: string; is_half_day: number; half_day_session: string | null }>(),
      ])
    : [null, null];

  let onLeaveTodayLabel: string | null = null;
  if (leaveEnabled && todayLeave) {
    const [policy, customTypes] = await Promise.all([
      getLeavePolicy(c.env.DB, tenantId),
      listCustomLeaveTypes(c.env.DB, tenantId, false),
    ]);
    onLeaveTodayLabel = getLeaveTypeFullLabel(todayLeave.leave_type, policy, customTypes);
  }

  return c.json({
    employee: {
      ...emp,
      face_count: faceCountsRow?.approved_cnt ?? 0,
      pending_face_count: faceCountsRow?.pending_cnt ?? 0,
    },
    effective_requirements: {
      gps_required: effectiveReqs.gpsRequired,
      photo_required: effectiveReqs.photoRequired,
      wifi_fallback_available: wifiFallbackEnabled,
      wifi_matched_location: wifiMatchedLoc
        ? { id: wifiMatchedLoc.id, name: wifiMatchedLoc.name }
        : null,
    },
    open_punch: openPunch,
    daily_completed: dailyCompleted,
    leave_enabled: leaveEnabled,
    mandatory_holiday_today: todayHoliday ? todayHoliday.name : null,
    on_leave_today: onLeaveTodayLabel,
    on_leave_today_half_day: todayLeave ? todayLeave.is_half_day === 1 : false,
    on_leave_today_session: todayLeave?.half_day_session ?? null,
    is_weekly_off_today: isWeeklyOffDate(todayLocal, settings.weekly_off_days),
    weekly_off_days: parseWeeklyOffDays(settings.weekly_off_days),
    today_punches: todayPunches,
    shift,
    locations,
    settings,
  });
});

employeeRoutes.get('/me/history', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || 50)));
  const todayLocal = getLocalParts(new Date().toISOString(), session.timezone).dateStr;
  const fromYmd = addDaysToDateStr(todayLocal, -60);

  const [rows, leaveEntries] = await Promise.all([
    c.env.DB.prepare(
      `SELECT p.*, l.name as location_name
       FROM punches p
       LEFT JOIN locations l ON l.id = p.location_id
       WHERE p.tenant_id = ? AND p.employee_id = ?
       ORDER BY p.effective_time DESC, p.created_at DESC
       LIMIT ?`
    )
      .bind(tenantId, session.sub, limit)
      .all<Punch & { location_name: string | null }>(),
    listApprovedLeaveAttendanceEntries({
      db: c.env.DB,
      tenantId,
      timeZone: session.timezone,
      fromYmd,
      toYmd: todayLocal,
      employeeId: session.sub,
      order: 'desc',
    }),
  ]);

  const punches = await Promise.all(
    rows.results.map(async (p) => ({
      ...p,
      selfie_url: p.selfie_r2_key
        ? await signFileUrl(p.selfie_r2_key, c.env.FILE_SIGNING_SECRET, 300)
        : null,
    }))
  );

  return c.json({ punches, leave_entries: leaveEntries });
});

employeeRoutes.post('/punch', async (c) => {
  const session = c.get('session');
  const tenantId = session.tenant_id!;

  const contentType = c.req.header('content-type') || '';
  if (!contentType.includes('multipart/form-data')) {
    return c.json({ error: 'Expected multipart/form-data' }, 400);
  }

  const form = await c.req.formData();
  const type = String(form.get('type') || '');
  if (type !== 'in' && type !== 'out') {
    return c.json({ error: 'Punch type must be in or out' }, 400);
  }

  const parseOptNum = (key: string): number | null => {
    const v = form.get(key);
    if (v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const rawLat = parseOptNum('lat');
  const rawLng = parseOptNum('lng');
  const rawAccuracy = parseOptNum('accuracy');
  const scoreRaw = form.get('score');
  const matchScore =
    scoreRaw !== null && scoreRaw !== '' && Number.isFinite(Number(scoreRaw))
      ? Number(scoreRaw)
      : null;
  const livenessRaw = String(form.get('liveness') ?? '');
  const livenessPassedRaw = livenessRaw === 'true' || livenessRaw === '1' ? 1 : 0;

  const faceDetScore = parseOptNum('face_det_score');
  const faceSizePx = parseOptNum('face_size_px');
  const brightness = parseOptNum('brightness');
  const blurScore = parseOptNum('blur_score');
  const livenessMs = parseOptNum('liveness_ms');
  const explicitPhoneModel = (String(form.get('phone_model') || '').trim() || null);

  let probeDescriptor: number[] | null = null;
  const descriptorRaw = form.get('descriptor');
  if (typeof descriptorRaw === 'string' && descriptorRaw.trim()) {
    try {
      const arr = JSON.parse(descriptorRaw);
      if (Array.isArray(arr) && arr.length === 128 && arr.every((x) => Number.isFinite(x))) {
        probeDescriptor = arr;
      }
    } catch {
      // Ignore malformed optional descriptor
    }
  }

  const deviceId = (c.req.header('X-Device-Id') || '').trim() || null;
  const deviceMeta = parseDeviceMeta(form.get('device_meta'));

  const phoneModel =
    explicitPhoneModel ||
    (deviceMeta.ua
      ? deviceMeta.ua.match(/\(([^)]+)\)/)?.[1]?.split(';').slice(0, 2).join('; ').trim().slice(0, 80) || null
      : null);
  const platformName = deviceMeta.platform || null;

  const selfieRaw = form.get('selfie') as unknown;
  const selfieFile =
    typeof selfieRaw === 'object' && selfieRaw !== null && 'arrayBuffer' in selfieRaw
      ? (selfieRaw as { arrayBuffer: () => Promise<ArrayBuffer>; type?: string })
      : null;

  const [emp, openPunch, settings, deviceRows] = await Promise.all([
    c.env.DB.prepare(
      'SELECT id, shift_id, active, wfh_allowed, gps_required, photo_required FROM employees WHERE id = ? AND tenant_id = ?'
    )
      .bind(session.sub, tenantId)
      .first<{
        id: string;
        shift_id: string | null;
        active: number;
        wfh_allowed: number;
        gps_required: number | null;
        photo_required: number | null;
      }>(),
    findOpenPunchIn(c.env.DB, tenantId, session.sub),
    getTenantSettings(c.env.DB, tenantId),
    fetchEmployeeAndSharedDevices(c.env.DB, tenantId, session.sub, deviceId),
  ]);

  if (!emp || emp.active !== 1) {
    return c.json({ error: 'Employee not active' }, 403);
  }
  if (type === 'in' && openPunch) {
    return c.json(
      { error: 'You already have an open punch-in. Punch out first.', code: 'ALREADY_PUNCHED_IN' },
      409
    );
  }
  if (type === 'out' && !openPunch) {
    return c.json(
      { error: 'No open punch-in found. Punch in first.', code: 'NO_OPEN_PUNCH' },
      409
    );
  }

  const clientIp = getClientIp(c.req.raw);
  const { gpsRequired, photoRequired } = resolveEmployeePunchRequirements(settings, emp);
  const allowedLocations = gpsRequired
    ? await getEmployeeLocations(c.env.DB, tenantId, session.sub)
    : [];
  const wifiMatchedLoc =
    gpsRequired && settings.sa_wifi_ip_control === 1
      ? findMatchingWifiLocation(clientIp, allowedLocations)
      : null;

  const missingCoords = rawLat === null || rawLng === null || rawAccuracy === null;
  if (gpsRequired && missingCoords && !wifiMatchedLoc) {
    return c.json({ error: 'Valid GPS coordinates (lat, lng, accuracy) are required' }, 400);
  }

  const lat = gpsRequired && !missingCoords ? rawLat : null;
  const lng = gpsRequired && !missingCoords ? rawLng : null;
  const accuracy = gpsRequired && !missingCoords ? rawAccuracy : null;

  const serverTime = new Date().toISOString();
  const [shift, dailyCompleted, ownFacesRes, otherFacesRes, selfieBuf] =
    await Promise.all([
      getEmployeeShift(c.env.DB, tenantId, emp.shift_id),
      type === 'in' && settings.one_punch_per_day !== 0
        ? hasCompletedDailyAttendance(
            c.env.DB,
            tenantId,
            session.sub,
            session.timezone,
            serverTime
          )
        : Promise.resolve(false),
      photoRequired
        ? c.env.DB.prepare(
            `SELECT id, employee_id, descriptor_json
             FROM employee_faces
             WHERE tenant_id = ? AND employee_id = ? AND status = 'approved'`
          )
            .bind(tenantId, session.sub)
            .all<{ id: string; employee_id: string; descriptor_json: string }>()
        : Promise.resolve({ results: [] as Array<{ id: string; employee_id: string; descriptor_json: string }> }),
      // Only scan active coworkers' faces when photo & lookalike detection are enabled
      photoRequired && probeDescriptor && settings.lookalike_margin > 0
        ? c.env.DB.prepare(
            `SELECT f.id, f.employee_id, f.descriptor_json
             FROM employee_faces f
             INNER JOIN employees e ON e.id = f.employee_id AND e.tenant_id = f.tenant_id
             WHERE f.tenant_id = ? AND f.employee_id != ? AND e.active = 1 AND f.status = 'approved'`
          )
            .bind(tenantId, session.sub)
            .all<{ id: string; employee_id: string; descriptor_json: string }>()
        : Promise.resolve(null),
      photoRequired && selfieFile ? selfieFile.arrayBuffer() : Promise.resolve(null),
    ]);

  if (selfieBuf && selfieBuf.byteLength > 2 * 1024 * 1024) {
    return c.json({ error: 'Selfie exceeds 2 MB limit' }, 400);
  }

  if (dailyCompleted) {
    return c.json(
      {
        error: 'Daily attendance completed (only 1 IN and 1 OUT allowed per day).',
        code: 'DAILY_LIMIT_REACHED',
      },
      409
    );
  }

  const geofence =
    gpsRequired && lat !== null && lng !== null
      ? checkGeofence(lat, lng, allowedLocations)
      : { inside: false, location: null, distance_m: null };
  const approvedFaceCount = ownFacesRes.results.length;
  const { existingDevice, ownCount, sharedOwner, newDevice } = evaluateEmployeeDevice(
    deviceRows,
    session.sub,
    deviceId
  );

  let status: 'accepted' | 'pending' | 'rejected' = 'accepted';
  let reason: string | null = null;
  let flags: string | null = null;
  if (!gpsRequired) flags = appendFlag(flags, 'no_gps');
  if (!photoRequired) flags = appendFlag(flags, 'no_photo');

  let bestDistance: number | null = photoRequired ? matchScore : null;
  let bestFaceId: string | null = null;
  let nearestOtherDist: number | null = null;
  let nearestOtherEmpId: string | null = null;

  if (photoRequired && probeDescriptor) {
    let ownBest = Infinity;
    for (const tf of ownFacesRes.results) {
      try {
        const desc = JSON.parse(tf.descriptor_json) as number[];
        if (!Array.isArray(desc) || desc.length !== 128) continue;
        const dist = euclideanDistance(probeDescriptor, desc);
        if (dist < ownBest) {
          ownBest = dist;
          bestFaceId = tf.id;
        }
      } catch {
        // Ignore malformed stored descriptor
      }
    }
    if (Number.isFinite(ownBest)) {
      bestDistance = ownBest;
    }

    if (otherFacesRes) {
      let otherBest = Infinity;
      for (const tf of otherFacesRes.results) {
        try {
          const desc = JSON.parse(tf.descriptor_json) as number[];
          if (!Array.isArray(desc) || desc.length !== 128) continue;
          const dist = euclideanDistance(probeDescriptor, desc);
          if (dist < otherBest) {
            otherBest = dist;
            nearestOtherEmpId = tf.employee_id;
          }
        } catch {
          // Ignore malformed stored descriptor
        }
      }
      if (Number.isFinite(otherBest)) {
        nearestOtherDist = otherBest;
      }
    }
  }

  const effectiveScore = photoRequired ? (bestDistance ?? matchScore) : null;
  const livenessPassed = photoRequired ? livenessPassedRaw : null;

  const isWfhEnabled = emp.wfh_allowed === 1;
  let isWfhPunch = false;
  let usedWifiFallback = false;
  const gpsOkInFence =
    !missingCoords &&
    accuracy !== null &&
    accuracy <= settings.min_gps_accuracy_m &&
    geofence.inside;

  // Evaluate rules in server-authoritative order (shared device -> GPS / Wi-Fi IP fallback -> geofence -> shift -> liveness/face -> new device)
  if (sharedOwner && settings.block_shared_device !== 0) {
    status = 'rejected';
    reason = 'shared_device';
    flags = appendFlag(flags, 'shared_device');
  } else if (gpsRequired && !isWfhEnabled && allowedLocations.length === 0) {
    status = 'rejected';
    reason = 'no_assigned_location';
  } else if (gpsRequired && !isWfhEnabled && !gpsOkInFence && !wifiMatchedLoc) {
    if (accuracy !== null && accuracy > settings.min_gps_accuracy_m) {
      status = 'rejected';
      reason = 'poor_gps_accuracy';
    } else {
      status = 'rejected';
      reason = 'outside_fence';
    }
  } else {
    if (gpsRequired && !gpsOkInFence && wifiMatchedLoc) {
      usedWifiFallback = true;
      flags = appendFlag(flags, 'wifi_ip');
    } else if (isWfhEnabled && (!gpsRequired || !geofence.inside)) {
      isWfhPunch = true;
      flags = appendFlag(flags, 'wfh');
    }
    // Shift rules (weekly off days allow flexible OT; working days tag early_in/late/early_out/late_out)
    const shiftTiming = applyShiftTimingFlags({
      flags,
      type,
      effectiveTimeIso: serverTime,
      shift,
      weeklyOffDays: settings.weekly_off_days,
      timeZone: session.timezone,
      openInEffectiveTime: openPunch?.effective_time ?? null,
    });
    flags = shiftTiming.flags;
    if (!shiftTiming.allowed) {
      status = 'rejected';
      reason = shiftTiming.reason;
    }

    if (status === 'accepted') {
      if (photoRequired) {
        if (settings.liveness_required === 1 && livenessPassed !== 1) {
          status = 'rejected';
          reason = 'liveness_failed';
        } else if (approvedFaceCount === 0) {
          status = 'pending';
          reason = 'no_registered_faces';
        } else if (effectiveScore === null || effectiveScore > settings.match_threshold) {
          status = 'rejected';
          reason = 'face_mismatch';
        } else if (
          settings.lookalike_margin > 0 &&
          nearestOtherDist !== null &&
          (nearestOtherDist <= effectiveScore || nearestOtherDist - effectiveScore < settings.lookalike_margin)
        ) {
          status = 'pending';
          reason = 'lookalike_flag';
          flags = appendFlag(flags, 'lookalike');
        }
      }
      if (status === 'accepted' && newDevice === 1 && settings.require_device_approval !== 0) {
        status = 'pending';
        reason = 'new_device_approval';
        flags = appendFlag(flags, 'new_device');
      }
    }
  }

  const auditSampled =
    photoRequired &&
    status === 'accepted' &&
    settings.audit_sample_pct > 0 &&
    Math.random() * 100 < settings.audit_sample_pct
      ? 1
      : 0;

  const punchId = crypto.randomUUID();
  const hasSelfie = Boolean(photoRequired && selfieBuf && selfieBuf.byteLength > 0);
  const selfieR2Key = hasSelfie ? `tenants/${tenantId}/selfies/${punchId}.jpg` : null;

  const locationId =
    isWfhPunch || !gpsRequired
      ? null
      : usedWifiFallback
        ? (wifiMatchedLoc?.id ?? null)
        : (geofence.location?.id ?? null);
  const locationName =
    isWfhPunch || !gpsRequired
      ? null
      : usedWifiFallback
        ? (wifiMatchedLoc?.name ?? null)
        : (geofence.location?.name ?? null);
  const punchDistanceM = usedWifiFallback ? null : geofence.distance_m;
  const roundedFaceSizePx = photoRequired && faceSizePx !== null ? Math.round(faceSizePx) : null;
  const roundedLivenessMs = photoRequired && livenessMs !== null ? Math.round(livenessMs) : null;

  const dbWrites: D1PreparedStatement[] = [];
  if (photoRequired && status === 'accepted' && bestFaceId) {
    dbWrites.push(
      c.env.DB.prepare(
        'UPDATE employee_faces SET best_match_count = best_match_count + 1 WHERE id = ? AND tenant_id = ?'
      ).bind(bestFaceId, tenantId)
    );
  }
  const canBindDeviceNow =
    Boolean(deviceId) &&
    !(sharedOwner && settings.block_shared_device !== 0) &&
    (Boolean(existingDevice) ||
      ownCount === 0 ||
      (status === 'accepted' && settings.require_device_approval === 0));
  if (deviceId && canBindDeviceNow) {
    dbWrites.push(
      prepareUpsertEmployeeDeviceStmt(c.env.DB, {
        existingDeviceId: existingDevice?.id ?? null,
        tenantId,
        employeeId: session.sub,
        deviceId,
        now: serverTime,
        meta: deviceMeta,
      })
    );
  }
  dbWrites.push(
    c.env.DB.prepare(
      `INSERT INTO punches (
         id, tenant_id, employee_id, type, server_time, effective_time,
         status, reason, source, location_id, lat, lng, gps_accuracy_m, distance_m,
         match_score, liveness_passed, selfie_r2_key, device_id, new_device, flags,
         best_distance, nearest_other_distance, nearest_other_employee_id,
         face_det_score, face_size_px, brightness, blur_score, liveness_ms,
         phone_model, platform, audit_sampled, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'self', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      punchId,
      tenantId,
      session.sub,
      type,
      serverTime,
      serverTime,
      status,
      reason,
      locationId,
      lat,
      lng,
      accuracy,
      punchDistanceM,
      effectiveScore,
      livenessPassed,
      selfieR2Key,
      deviceId,
      newDevice,
      flags,
      bestDistance,
      nearestOtherDist,
      nearestOtherEmpId,
      photoRequired ? faceDetScore : null,
      roundedFaceSizePx,
      photoRequired ? brightness : null,
      photoRequired ? blurScore : null,
      roundedLivenessMs,
      phoneModel,
      platformName,
      auditSampled,
      serverTime
    )
  );

  const punchAudit = buildPunchAuditSummary({
    employeeName: session.name,
    type,
    status,
    reason,
    score: effectiveScore,
    threshold: settings.match_threshold,
    distanceM: punchDistanceM,
    locationName,
    accuracy,
    minGpsAccuracyM: settings.min_gps_accuracy_m,
    newDevice,
    sharedOwnerName: sharedOwner?.employee_name ?? null,
    isWfh: isWfhPunch,
    usedWifiFallback,
    gpsDisabled: !gpsRequired,
    photoDisabled: !photoRequired,
    lat,
    lng,
  });

  const [, , , signedSelfieUrl] = await Promise.all([
    c.env.DB.batch(dbWrites),
    writeAuditLog(c.env.DB, {
      tenantId,
      actorType: 'employee',
      actorId: session.sub,
      employeeId: session.sub,
      punchId,
      action: punchAudit.action,
      newValue: {
        type,
        status,
        reason,
        score: effectiveScore,
        threshold: settings.match_threshold,
        distance_m: punchDistanceM !== null ? Math.round(punchDistanceM) : null,
        accuracy: accuracy !== null ? Math.round(accuracy) : null,
        location: isWfhPunch
          ? lat !== null && lng !== null
            ? `WFH (${lat.toFixed(5)}, ${lng.toFixed(5)})`
            : !gpsRequired
              ? 'WFH (GPS Disabled)'
              : 'WFH'
          : !gpsRequired
            ? 'GPS Disabled'
            : usedWifiFallback && locationName
              ? `${locationName} (Office Wi-Fi)`
              : locationName,
        lat: isWfhPunch && lat !== null ? lat : undefined,
        lng: isWfhPunch && lng !== null ? lng : undefined,
        wifi_ip: usedWifiFallback ? clientIp : undefined,
        gps_required: gpsRequired,
        photo_required: photoRequired,
        new_device: newDevice === 1,
        flags,
      },
      reason: punchAudit.summary,
    }),
    selfieR2Key && selfieBuf
      ? c.env.SELFIE_BUCKET.put(selfieR2Key, selfieBuf, {
          httpMetadata: { contentType: selfieFile?.type || 'image/jpeg' },
        })
      : Promise.resolve(),
    selfieR2Key
      ? signFileUrl(selfieR2Key, c.env.FILE_SIGNING_SECRET, 300)
      : Promise.resolve(null),
  ]);

  const savedPunch: Punch & { location_name: string | null; selfie_url: string | null } = {
    id: punchId,
    tenant_id: tenantId,
    employee_id: session.sub,
    type,
    server_time: serverTime,
    effective_time: serverTime,
    status,
    reason,
    source: 'self',
    location_id: locationId,
    location_name: locationName,
    lat,
    lng,
    gps_accuracy_m: accuracy,
    distance_m: geofence.distance_m,
    match_score: effectiveScore,
    liveness_passed: livenessPassed,
    selfie_r2_key: selfieR2Key,
    selfie_url: signedSelfieUrl,
    device_id: deviceId,
    new_device: newDevice,
    flags,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    created_at: serverTime,
    best_distance: bestDistance,
    nearest_other_distance: nearestOtherDist,
    nearest_other_employee_id: nearestOtherEmpId,
    face_det_score: faceDetScore,
    face_size_px: roundedFaceSizePx,
    brightness,
    blur_score: blurScore,
    liveness_ms: roundedLivenessMs,
    phone_model: phoneModel,
    platform: platformName,
    review_outcome: null,
    audit_sampled: auditSampled,
    audit_result: null,
  };

  return c.json({ punch: savedPunch }, 201);
});

export default employeeRoutes;
