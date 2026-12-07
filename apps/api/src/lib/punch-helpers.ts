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
