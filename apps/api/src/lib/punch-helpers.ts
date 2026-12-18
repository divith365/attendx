import type { Punch, Shift, TenantSettings } from '@attendance/shared';
import {
  DEFAULT_SETTINGS,
  evaluatePunchInShift,
  evaluatePunchOutShift,
  getLocalParts,
  isWeeklyOffDate,
} from '@attendance/shared';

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

function parseFlagList(existingFlags: string | null): string[] {
  return (existingFlags ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function appendFlag(existingFlags: string | null, flag: string): string {
  const parts = parseFlagList(existingFlags);
  if (!parts.includes(flag)) {
    parts.push(flag);
  }
  return parts.join(',');
}

export function removeFlag(existingFlags: string | null, flag: string): string {
  return parseFlagList(existingFlags)
    .filter((f) => f !== flag)
    .join(',');
}

const SHIFT_TIME_FLAGS = new Set(['late', 'early_in', 'early_out', 'late_out', 'weekly_off']);

/**
 * Evaluates weekly-off and shift timing flags (`early_in`, `late`, `early_out`, `late_out`)
 * for a punch timestamp.
 */
export function applyShiftTimingFlags(params: {
  flags: string | null;
  type: Punch['type'];
  effectiveTimeIso: string;
  shift: Shift | null;
  weeklyOffDays: string;
  timeZone: string;
  openInEffectiveTime?: string | null;
}): { allowed: boolean; reason: string | null; flags: string | null } {
  let flags = params.flags;
  // For OUT punches, evaluate weekly-off against the shift session's IN date so overnight/OT punch-outs don't flip status at midnight.
  const weeklyOffAnchorIso =
    params.type === 'out' && params.openInEffectiveTime
      ? params.openInEffectiveTime
      : params.effectiveTimeIso;
  const punchLocalDate = getLocalParts(weeklyOffAnchorIso, params.timeZone).dateStr;
  if (isWeeklyOffDate(punchLocalDate, params.weeklyOffDays)) {
    return { allowed: true, reason: null, flags: appendFlag(flags, 'weekly_off') };
  }

  if (params.type === 'in') {
    const shiftEval = evaluatePunchInShift(params.effectiveTimeIso, params.shift, params.timeZone);
    if (!shiftEval.allowed) {
      return { allowed: false, reason: shiftEval.reason, flags };
    }
    if (shiftEval.earlyIn) flags = appendFlag(flags, 'early_in');
    if (shiftEval.late) flags = appendFlag(flags, 'late');
    return { allowed: true, reason: null, flags };
  }

  if (params.type === 'out' && params.openInEffectiveTime) {
    const shiftEval = evaluatePunchOutShift(
      params.effectiveTimeIso,
      params.openInEffectiveTime,
      params.shift,
      params.timeZone
    );
    if (!shiftEval.allowed) {
      return { allowed: false, reason: shiftEval.reason, flags };
    }
    if (shiftEval.earlyOut) flags = appendFlag(flags, 'early_out');
    if (shiftEval.lateOut) flags = appendFlag(flags, 'late_out');
  }

  return { allowed: true, reason: null, flags };
}

/**
 * Recomputes time-dependent flags (`early_in`, `late`, `early_out`, `late_out`, `weekly_off`)
 * when an admin adjusts a punch's effective_time, preserving other flags and marking `manual`.
 */
export function recomputeAdjustedPunchFlags(params: {
  existingFlags: string | null;
  type: Punch['type'];
  status: Punch['status'];
  effectiveTimeIso: string;
  shift: Shift | null;
  weeklyOffDays: string;
  timeZone: string;
  openInEffectiveTime?: string | null;
}): string {
  const preserved = parseFlagList(params.existingFlags).filter((f) => !SHIFT_TIME_FLAGS.has(f));
  const baseFlags = appendFlag(preserved.join(','), 'manual');

  if (params.status === 'rejected') {
    return baseFlags;
  }

  return (
    applyShiftTimingFlags({
      flags: baseFlags,
      type: params.type,
      effectiveTimeIso: params.effectiveTimeIso,
      shift: params.shift,
      weeklyOffDays: params.weeklyOffDays,
      timeZone: params.timeZone,
      openInEffectiveTime: params.openInEffectiveTime,
    }).flags ?? baseFlags
  );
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

export function computeDescriptorSpread(descriptors: number[][]): {
  regSpread: number | null;
  regMinGap: number | null;
} {
  if (descriptors.length < 2) {
    return { regSpread: null, regMinGap: null };
  }
  let maxD = 0;
  let minD = Infinity;
  for (let i = 0; i < descriptors.length; i++) {
    for (let j = i + 1; j < descriptors.length; j++) {
      let sum = 0;
      for (let k = 0; k < 128; k++) {
        const diff = descriptors[i][k] - descriptors[j][k];
        sum += diff * diff;
      }
      const dist = Math.round(Math.sqrt(sum) * 10000) / 10000;
      if (dist > maxD) maxD = dist;
      if (dist < minD) minD = dist;
    }
  }
  return {
    regSpread: Math.round(maxD * 10000) / 10000,
    regMinGap: Number.isFinite(minD) ? Math.round(minD * 10000) / 10000 : null,
  };
}

export interface ParsedFaceUpload {
  descriptors: number[][];
  photos: Array<{ arrayBuffer: () => Promise<ArrayBuffer>; type?: string }>;
  qualityScores: Array<number | null>;
}

export function parseFaceRegistrationFormData(
  form: FormData,
  minQualityScore?: number
): { ok: true; data: ParsedFaceUpload } | { ok: false; error: string } {
  const consent = String(form.get('consent') || '');
  if (consent !== 'true' && consent !== '1') {
    return {
      ok: false,
      error: 'Employee biometric consent is required before saving face data',
    };
  }

  const descriptorsRaw = form.get('descriptors');
  if (typeof descriptorsRaw !== 'string') {
    return { ok: false, error: 'Face descriptors JSON array is required' };
  }

  let descriptors: number[][];
  try {
    descriptors = JSON.parse(descriptorsRaw);
  } catch {
    return { ok: false, error: 'Invalid descriptors JSON' };
  }

  const photos = (form.getAll('photos') as unknown[]).filter(
    (f): f is { arrayBuffer: () => Promise<ArrayBuffer>; type?: string } =>
      typeof f === 'object' && f !== null && 'arrayBuffer' in f
  );
  if (
    !Array.isArray(descriptors) ||
    descriptors.length < 3 ||
    descriptors.length > 5 ||
    photos.length !== descriptors.length
  ) {
    return {
      ok: false,
      error: 'Please capture 3 to 5 valid face photos with matching descriptors',
    };
  }

  for (const desc of descriptors) {
    if (!Array.isArray(desc) || desc.length !== 128 || desc.some((n) => !Number.isFinite(n))) {
      return { ok: false, error: 'Each face descriptor must contain 128 finite numbers' };
    }
  }

  let qualityScores: Array<number | null> = descriptors.map(() => null);
  const scoresRaw = form.get('quality_scores');
  if (typeof scoresRaw === 'string' && scoresRaw.trim()) {
    let parsedScores: unknown;
    try {
      parsedScores = JSON.parse(scoresRaw);
    } catch {
      return { ok: false, error: 'Invalid quality_scores JSON' };
    }
    if (!Array.isArray(parsedScores) || parsedScores.length !== descriptors.length) {
      return { ok: false, error: 'quality_scores must match descriptors count' };
    }
    qualityScores = parsedScores.map((s) =>
      typeof s === 'number' && Number.isFinite(s) ? Math.max(0, Math.min(100, Math.round(s))) : null
    );
    if (
      typeof minQualityScore === 'number' &&
      qualityScores.some((q) => q !== null && q < minQualityScore)
    ) {
      return {
        ok: false,
        error: `All captured face photos must score at least ${minQualityScore}/100. Retake low-quality photos.`,
      };
    }
  }

  return { ok: true, data: { descriptors, photos, qualityScores } };
}

export interface DeviceMetaInput {
  ua?: string;
  platform?: string;
  screen?: string;
  tz?: string;
  language?: string;
  dpr?: number;
}

export function parseDeviceMeta(raw: unknown): DeviceMetaInput {
  if (!raw) return {};
  if (typeof raw === 'string') {
    if (!raw.trim()) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as DeviceMetaInput) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? (raw as DeviceMetaInput) : {};
}

export interface DeviceBindingRow {
  id: string;
  employee_id: string;
  device_id: string;
  employee_name: string;
  employee_active: number;
}

export async function fetchEmployeeAndSharedDevices(
  db: D1Database,
  tenantId: string,
  employeeId: string,
  deviceId: string | null
): Promise<DeviceBindingRow[]> {
  const query = deviceId
    ? `SELECT d.id, d.employee_id, d.device_id, e.name as employee_name, e.active as employee_active
       FROM devices d
       INNER JOIN employees e ON e.id = d.employee_id AND e.tenant_id = d.tenant_id
       WHERE d.tenant_id = ? AND (d.employee_id = ? OR d.device_id = ?)`
    : `SELECT d.id, d.employee_id, d.device_id, e.name as employee_name, e.active as employee_active
       FROM devices d
       INNER JOIN employees e ON e.id = d.employee_id AND e.tenant_id = d.tenant_id
       WHERE d.tenant_id = ? AND d.employee_id = ?`;

  const res = deviceId
    ? await db.prepare(query).bind(tenantId, employeeId, deviceId).all<DeviceBindingRow>()
    : await db.prepare(query).bind(tenantId, employeeId).all<DeviceBindingRow>();

  return res.results;
}

export function evaluateEmployeeDevice(
  rows: DeviceBindingRow[],
  employeeId: string,
  deviceId: string | null
): {
  existingDevice: DeviceBindingRow | null;
  ownCount: number;
  sharedOwner: DeviceBindingRow | null;
  newDevice: number;
} {
  const ownRows = rows.filter((r) => r.employee_id === employeeId);
  const existingDevice = deviceId
    ? ownRows.find((r) => r.device_id === deviceId) ?? null
    : null;
  const sharedOwner = deviceId
    ? rows.find(
        (r) =>
          r.device_id === deviceId &&
          r.employee_id !== employeeId &&
          r.employee_active === 1
      ) ?? null
    : null;
  const newDevice = deviceId && !existingDevice ? (ownRows.length > 0 ? 1 : 0) : 0;
  return { existingDevice, ownCount: ownRows.length, sharedOwner, newDevice };
}

export function prepareUpsertEmployeeDeviceStmt(
  db: D1Database,
  params: {
    existingDeviceId: string | null;
    tenantId: string;
    employeeId: string;
    deviceId: string;
    now: string;
    meta: DeviceMetaInput;
  }
): D1PreparedStatement {
  if (params.existingDeviceId) {
    return db
      .prepare(
        `UPDATE devices
         SET last_seen_at = ?,
             ua = COALESCE(?, ua),
             platform = COALESCE(?, platform),
             screen = COALESCE(?, screen),
             tz = COALESCE(?, tz),
             language = COALESCE(?, language),
             dpr = COALESCE(?, dpr)
         WHERE id = ?`
      )
      .bind(
        params.now,
        params.meta.ua ?? null,
        params.meta.platform ?? null,
        params.meta.screen ?? null,
        params.meta.tz ?? null,
        params.meta.language ?? null,
        typeof params.meta.dpr === 'number' ? params.meta.dpr : null,
        params.existingDeviceId
      );
  }
  return db
    .prepare(
      `INSERT INTO devices (id, tenant_id, employee_id, device_id, first_seen_at, last_seen_at, ua, platform, screen, tz, language, dpr)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      crypto.randomUUID(),
      params.tenantId,
      params.employeeId,
      params.deviceId,
      params.now,
      params.now,
      params.meta.ua ?? null,
      params.meta.platform ?? null,
      params.meta.screen ?? null,
      params.meta.tz ?? null,
      params.meta.language ?? null,
      typeof params.meta.dpr === 'number' ? params.meta.dpr : null
    );
}

/**
 * Extracts the client IP address from Cloudflare / proxy headers.
 */
export function getClientIp(req: Request): string | null {
  const cfIp = (req.headers.get('CF-Connecting-IP') || '').trim();
  if (cfIp) return cfIp;

  const xff = (req.headers.get('X-Forwarded-For') || '').trim();
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }

  const realIp = (req.headers.get('X-Real-IP') || '').trim();
  if (realIp) return realIp;

  return null;
}


