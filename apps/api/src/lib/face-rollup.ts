import {
  DEFAULT_TIMEZONE,
  euclideanDistance,
  getLocalParts,
  scoreBucketLabel,
  type Punch,
  type Tenant,
} from '@attendance/shared';
import { getTenantSettings } from './punch-helpers.js';

function getWeekKey(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Math.round(sorted[idx] * 10000) / 10000;
}

export async function runTenantFaceRollup(
  db: D1Database,
  tenantId: string,
  now: Date = new Date()
): Promise<{ dailyRows: number; healthRows: number }> {
  const nowIso = now.toISOString();
  const since90Iso = new Date(now.getTime() - 90 * 86_400_000).toISOString();
  const since30Iso = new Date(now.getTime() - 30 * 86_400_000).toISOString();

  const [tenantRow, settings, employeesRes, facesRes, punchesRes] = await Promise.all([
    db.prepare('SELECT timezone FROM tenants WHERE id = ?').bind(tenantId).first<Pick<Tenant, 'timezone'>>(),
    getTenantSettings(db, tenantId),
    db
      .prepare('SELECT id, emp_code, name FROM employees WHERE tenant_id = ? AND active = 1')
      .bind(tenantId)
      .all<{ id: string; emp_code: string; name: string }>(),
    db
      .prepare(
        'SELECT id, employee_id, descriptor_json, best_match_count FROM employee_faces WHERE tenant_id = ?'
      )
      .bind(tenantId)
      .all<{ id: string; employee_id: string; descriptor_json: string; best_match_count: number }>(),
    db
      .prepare(
        `SELECT p.*, l.name as location_name
         FROM punches p
         LEFT JOIN locations l ON l.id = p.location_id AND l.tenant_id = p.tenant_id
         WHERE p.tenant_id = ? AND p.effective_time >= ?
         ORDER BY p.effective_time DESC`
      )
      .bind(tenantId, since90Iso)
      .all<Punch & { location_name: string | null }>(),
  ]);

  const tz = tenantRow?.timezone || DEFAULT_TIMEZONE;
  const threshold = settings.match_threshold;

  // 1. Daily stats + Weekly score histogram + Breakdowns
  const dailyMap = new Map<
    string,
    {
      punches: number;
      accepted: number;
      pending: number;
      rejected: number;
      pending_approved: number;
      pending_rejected: number;
      near_threshold: number;
      distances: number[];
      audit_sampled: number;
      audit_wrong_person: number;
      lookalike_flags: number;
    }
  >();

  const histMap = new Map<
    string,
    {
      week: string;
      bucket: string;
      accepted_n: number;
      pending_approved_n: number;
      pending_rejected_n: number;
      audit_wrong_n: number;
    }
  >();

  const breakdownMap = new Map<
    string,
    {
      week: string;
      dimension: 'hour' | 'location' | 'phone_model';
      key: string;
      punches: number;
      pendingCount: number;
      distances: number[];
    }
  >();

  const punchesByEmp = new Map<string, Array<Punch & { location_name: string | null }>>();

  for (const p of punchesRes.results) {
    const empList = punchesByEmp.get(p.employee_id) ?? [];
    empList.push(p);
    punchesByEmp.set(p.employee_id, empList);

    const local = getLocalParts(p.effective_time, tz);
    const day = local.dateStr;
    const week = getWeekKey(day);
    const dist =
      p.best_distance !== null && p.best_distance !== undefined && p.best_distance < 9
        ? p.best_distance
        : p.match_score !== null && p.match_score < 9
          ? p.match_score
          : null;

    if (p.effective_time >= since30Iso) {
      const d = dailyMap.get(day) ?? {
        punches: 0,
        accepted: 0,
        pending: 0,
        rejected: 0,
        pending_approved: 0,
        pending_rejected: 0,
        near_threshold: 0,
        distances: [],
        audit_sampled: 0,
        audit_wrong_person: 0,
        lookalike_flags: 0,
      };
      d.punches++;
      if (p.status === 'accepted') d.accepted++;
      else if (p.status === 'pending') d.pending++;
      else if (p.status === 'rejected') d.rejected++;

      if (p.review_outcome === 'approved') d.pending_approved++;
      else if (p.review_outcome === 'rejected') d.pending_rejected++;

      if (dist !== null) {
        d.distances.push(dist);
        if (p.status === 'accepted' && dist >= threshold - 0.05 && dist <= threshold) {
          d.near_threshold++;
        }
      }
      if (p.audit_sampled === 1) d.audit_sampled++;
      if (p.audit_result === 'wrong_person') d.audit_wrong_person++;
      if ((p.flags ?? '').split(',').map((s) => s.trim()).includes('lookalike')) {
        d.lookalike_flags++;
      }
      dailyMap.set(day, d);
    }

    if (dist !== null) {
      const bucket = scoreBucketLabel(dist);
      const hKey = `${week}::${bucket}`;
      const h = histMap.get(hKey) ?? {
        week,
        bucket,
        accepted_n: 0,
        pending_approved_n: 0,
        pending_rejected_n: 0,
        audit_wrong_n: 0,
      };
      if (p.audit_result === 'wrong_person') h.audit_wrong_n++;
      else if (p.review_outcome === 'approved') h.pending_approved_n++;
      else if (p.review_outcome === 'rejected') h.pending_rejected_n++;
      else if (p.status === 'accepted') h.accepted_n++;
      histMap.set(hKey, h);
    }

    const hourKey = `${String(local.hour).padStart(2, '0')}:00`;
    const locKey = p.location_name || 'Unassigned';
    const phoneKey = p.phone_model || p.platform || 'Unknown';
    const dims: Array<['hour' | 'location' | 'phone_model', string]> = [
      ['hour', hourKey],
      ['location', locKey],
      ['phone_model', phoneKey],
    ];
    for (const [dim, key] of dims) {
      const bKey = `${week}::${dim}::${key}`;
      const b = breakdownMap.get(bKey) ?? {
        week,
        dimension: dim,
        key,
        punches: 0,
        pendingCount: 0,
        distances: [],
      };
      b.punches++;
      if (p.status === 'pending' || p.review_outcome === 'approved' || p.review_outcome === 'rejected') {
        b.pendingCount++;
      }
      if (dist !== null) b.distances.push(dist);
      breakdownMap.set(bKey, b);
    }
  }

  // 2. Registered face descriptors & pairwise confusable check
  const facesByEmp = new Map<
    string,
    Array<{ id: string; descriptor: number[]; best_match_count: number }>
  >();
  for (const f of facesRes.results) {
    try {
      const desc = JSON.parse(f.descriptor_json) as number[];
      if (!Array.isArray(desc) || desc.length !== 128) continue;
      const list = facesByEmp.get(f.employee_id) ?? [];
      list.push({ id: f.id, descriptor: desc, best_match_count: f.best_match_count || 0 });
      facesByEmp.set(f.employee_id, list);
    } catch {
      // ignore invalid descriptor JSON
    }
  }

  const stmts: D1PreparedStatement[] = [
    db.prepare('DELETE FROM face_stats_daily WHERE tenant_id = ? AND day >= ?').bind(
      tenantId,
      getLocalParts(since30Iso, tz).dateStr
    ),
    db.prepare('DELETE FROM score_hist_weekly WHERE tenant_id = ?').bind(tenantId),
    db.prepare('DELETE FROM face_stats_breakdown WHERE tenant_id = ?').bind(tenantId),
    db.prepare('DELETE FROM employee_face_health WHERE tenant_id = ?').bind(tenantId),
  ];

  for (const [day, d] of dailyMap.entries()) {
    const sorted = [...d.distances].sort((a, b) => a - b);
    const avg =
      sorted.length > 0
        ? Math.round((sorted.reduce((a, b) => a + b, 0) / sorted.length) * 10000) / 10000
        : null;
    stmts.push(
      db
        .prepare(
          `INSERT INTO face_stats_daily (
             tenant_id, day, punches, accepted, pending, rejected,
             pending_approved, pending_rejected, near_threshold,
             avg_best_distance, p50, p90, audit_sampled, audit_wrong_person, lookalike_flags
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          tenantId,
          day,
          d.punches,
          d.accepted,
          d.pending,
          d.rejected,
          d.pending_approved,
          d.pending_rejected,
          d.near_threshold,
          avg,
          percentile(sorted, 0.5),
          percentile(sorted, 0.9),
          d.audit_sampled,
          d.audit_wrong_person,
          d.lookalike_flags
        )
    );
  }

  for (const h of histMap.values()) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO score_hist_weekly (
             tenant_id, week, bucket, accepted_n, pending_approved_n, pending_rejected_n, audit_wrong_n
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          tenantId,
          h.week,
          h.bucket,
          h.accepted_n,
          h.pending_approved_n,
          h.pending_rejected_n,
          h.audit_wrong_n
        )
    );
  }

  for (const b of breakdownMap.values()) {
    const avg =
      b.distances.length > 0
        ? Math.round((b.distances.reduce((x, y) => x + y, 0) / b.distances.length) * 10000) / 10000
        : null;
    const pendingRate = b.punches > 0 ? Math.round((b.pendingCount / b.punches) * 1000) / 10 : 0;
    stmts.push(
      db
        .prepare(
          `INSERT INTO face_stats_breakdown (
             tenant_id, week, dimension, key, punches, pending_rate, avg_best_distance
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(tenantId, b.week, b.dimension, b.key, b.punches, pendingRate, avg)
    );
  }

  // 3. Employee face health + confusable pairs
  let healthRows = 0;
  for (const emp of employeesRes.results) {
    const empPunches = punchesByEmp.get(emp.id) ?? [];
    const last10 = empPunches.slice(0, 10);
    const last10Dist: number[] = [];
    let mismatch10 = 0;
    for (const p of last10) {
      if (p.review_outcome === 'approved') mismatch10++;
      const d =
        p.best_distance !== null && p.best_distance !== undefined && p.best_distance < 9
          ? p.best_distance
          : p.match_score !== null && p.match_score < 9
            ? p.match_score
            : null;
      if (d !== null && p.status !== 'rejected') last10Dist.push(d);
    }

    const avgBest10 =
      last10Dist.length > 0
        ? Math.round((last10Dist.reduce((a, b) => a + b, 0) / last10Dist.length) * 10000) / 10000
        : null;

    // 90-day drift: recent 30d avg minus prior 60d avg
    const recent30Dists: number[] = [];
    const older60Dists: number[] = [];
    for (const p of empPunches) {
      if (p.status === 'rejected') continue;
      const d =
        p.best_distance !== null && p.best_distance !== undefined && p.best_distance < 9
          ? p.best_distance
          : p.match_score !== null && p.match_score < 9
            ? p.match_score
            : null;
      if (d === null) continue;
      if (p.effective_time >= since30Iso) recent30Dists.push(d);
      else older60Dists.push(d);
    }
    const trend90d =
      recent30Dists.length >= 3 && older60Dists.length >= 3
        ? Math.round(
            (recent30Dists.reduce((a, b) => a + b, 0) / recent30Dists.length -
              older60Dists.reduce((a, b) => a + b, 0) / older60Dists.length) *
              10000
          ) / 10000
        : null;

    const myFaces = facesByEmp.get(emp.id) ?? [];
    let regSpread: number | null = null;
    let regMinGap: number | null = null;
    if (myFaces.length >= 2) {
      let maxD = 0;
      let minD = Infinity;
      for (let i = 0; i < myFaces.length; i++) {
        for (let j = i + 1; j < myFaces.length; j++) {
          const dist = euclideanDistance(myFaces[i].descriptor, myFaces[j].descriptor);
          if (dist > maxD) maxD = dist;
          if (dist < minD) minD = dist;
        }
      }
      regSpread = Math.round(maxD * 10000) / 10000;
      regMinGap = Number.isFinite(minD) ? Math.round(minD * 10000) / 10000 : null;
    }

    // Closest other active employee in tenant
    let confusableWith: string | null = null;
    let confusableDist: number | null = null;
    if (myFaces.length > 0) {
      for (const other of employeesRes.results) {
        if (other.id === emp.id) continue;
        const otherFaces = facesByEmp.get(other.id) ?? [];
        for (const mf of myFaces) {
          for (const oface of otherFaces) {
            const dist = euclideanDistance(mf.descriptor, oface.descriptor);
            if (confusableDist === null || dist < confusableDist) {
              confusableDist = dist;
              confusableWith = other.id;
            }
          }
        }
      }
      if (confusableDist !== null && confusableDist > threshold + 0.05) {
        confusableWith = null;
      }
    }

    const acceptedCount = empPunches.filter((p) => p.status === 'accepted').length;
    const hasDeadWeight =
      myFaces.length >= 2 &&
      acceptedCount >= 10 &&
      myFaces.some((f) => f.best_match_count === 0);

    const reasons: string[] = [];
    if (mismatch10 >= settings.rereg_pending_count_limit) {
      reasons.push(`${mismatch10} of last 10 punches needed review`);
    }
    if (avgBest10 !== null && avgBest10 > settings.rereg_avg_dist_limit) {
      reasons.push(`Avg match distance ${avgBest10.toFixed(2)} > ${settings.rereg_avg_dist_limit}`);
    }
    if (trend90d !== null && trend90d > 0.08) {
      reasons.push(`Match distance crept up (+${trend90d.toFixed(2)} over 90d)`);
    }
    if (regSpread !== null && regSpread > settings.rereg_spread_max) {
      reasons.push(`Registration photos inconsistent (spread ${regSpread.toFixed(2)})`);
    }
    if (regMinGap !== null && regMinGap < settings.rereg_spread_min) {
      reasons.push(`Registration photos too similar (gap ${regMinGap.toFixed(2)})`);
    }
    if (hasDeadWeight) {
      reasons.push('A registered photo never matches best — recapture varied angles');
    }

    stmts.push(
      db
        .prepare(
          `INSERT INTO employee_face_health (
             tenant_id, employee_id, avg_best_10, mismatch_10, trend_90d,
             reg_spread, reg_min_gap, confusable_with, confusable_distance,
             rereg_flag, rereg_reason, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          tenantId,
          emp.id,
          avgBest10,
          mismatch10,
          trend90d,
          regSpread,
          regMinGap,
          confusableWith,
          confusableDist,
          reasons.length > 0 ? 1 : 0,
          reasons.length > 0 ? reasons.join('; ') : null,
          nowIso
        )
    );
    healthRows++;
  }

  for (let i = 0; i < stmts.length; i += 80) {
    await db.batch(stmts.slice(i, i + 80));
  }

  return { dailyRows: dailyMap.size, healthRows };
}

export async function runAllTenantsFaceRollup(
  db: D1Database,
  now: Date = new Date()
): Promise<{ tenantsProcessed: number; healthRows: number }> {
  const tenants = await db
    .prepare("SELECT id FROM tenants WHERE status = 'active'")
    .all<{ id: string }>();
  let healthRows = 0;
  for (const t of tenants.results) {
    const res = await runTenantFaceRollup(db, t.id, now);
    healthRows += res.healthRows;
  }
  return { tenantsProcessed: tenants.results.length, healthRows };
}
