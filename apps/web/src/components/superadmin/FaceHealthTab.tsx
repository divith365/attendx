'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  RefreshCw,
  ShieldAlert,
  Sliders,
  Users,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_SETTINGS,
  type FaceBreakdownRow,
  type FaceStatsDailyRow,
  type ScoreHistBucketRow,
  type TenantSettings,
  type ThresholdRecommendation,
} from '@attendance/shared';
import { apiRequest, resolveFileUrl } from '@/lib/api';

interface TenantFaceHealthSummary {
  tenant_id: string;
  tenant_name: string;
  tenant_slug: string;
  tenant_status: string;
  punches_7d: number;
  pending_rate: number;
  pending_approval_rate: number;
  near_threshold_share: number;
  audit_wrong_person: number;
  lookalike_flags: number;
  rereg_count: number;
  confusable_count: number;
  health: 'green' | 'amber' | 'red';
  hints: string[];
}

interface TenantFaceDetail {
  tenant: { id: string; name: string; slug: string };
  daily: FaceStatsDailyRow[];
  histogram: Array<
    Pick<
      ScoreHistBucketRow,
      'bucket' | 'accepted_n' | 'pending_approved_n' | 'pending_rejected_n' | 'audit_wrong_n'
    >
  >;
  breakdowns: Array<
    Pick<FaceBreakdownRow, 'dimension' | 'key' | 'punches' | 'pending_rate' | 'avg_best_distance'>
  >;
  rereg_employees: Array<{
    employee_id: string;
    employee_name: string;
    emp_code: string;
    avg_best_10: number | null;
    mismatch_10: number;
    reg_spread: number | null;
    rereg_reason: string | null;
  }>;
  confusable_pairs: Array<{
    employee_id: string;
    employee_name: string;
    emp_code: string;
    confusable_with: string | null;
    confusable_with_name: string | null;
    confusable_with_code: string | null;
    confusable_distance: number | null;
  }>;
  settings: TenantSettings;
  recommendation: ThresholdRecommendation;
}

interface AuditSampleItem {
  id: string;
  employee_name: string;
  emp_code: string;
  location_name: string | null;
  type: string;
  effective_time: string;
  status: string;
  best_distance: number | null;
  match_score: number | null;
  nearest_other_distance: number | null;
  brightness: number | null;
  blur_score: number | null;
  face_size_px: number | null;
  audit_result: 'genuine' | 'wrong_person' | null;
  selfie_url: string | null;
  reference_photo_url: string | null;
}

type TuningForm = {
  match_threshold: number;
  lookalike_margin: number;
  min_face_det_score: number;
  min_face_size_px: number;
  min_brightness: number;
  max_blur: number;
  liveness_required: number;
  audit_sample_pct: number;
  rereg_avg_dist_limit: number;
  rereg_pending_count_limit: number;
  rereg_spread_max: number;
  rereg_spread_min: number;
  min_gps_accuracy_m: number;
  selfie_retention_days: number;
  block_shared_device: number;
  require_device_approval: number;
};

function settingsToTuning(s?: Partial<TenantSettings>): TuningForm {
  return {
    match_threshold: s?.match_threshold ?? DEFAULT_SETTINGS.match_threshold,
    lookalike_margin: s?.lookalike_margin ?? DEFAULT_SETTINGS.lookalike_margin,
    min_face_det_score: s?.min_face_det_score ?? DEFAULT_SETTINGS.min_face_det_score,
    min_face_size_px: s?.min_face_size_px ?? DEFAULT_SETTINGS.min_face_size_px,
    min_brightness: s?.min_brightness ?? DEFAULT_SETTINGS.min_brightness,
    max_blur: s?.max_blur ?? DEFAULT_SETTINGS.max_blur,
    liveness_required: s?.liveness_required ?? DEFAULT_SETTINGS.liveness_required,
    audit_sample_pct: s?.audit_sample_pct ?? DEFAULT_SETTINGS.audit_sample_pct,
    rereg_avg_dist_limit: s?.rereg_avg_dist_limit ?? DEFAULT_SETTINGS.rereg_avg_dist_limit,
    rereg_pending_count_limit:
      s?.rereg_pending_count_limit ?? DEFAULT_SETTINGS.rereg_pending_count_limit,
    rereg_spread_max: s?.rereg_spread_max ?? DEFAULT_SETTINGS.rereg_spread_max,
    rereg_spread_min: s?.rereg_spread_min ?? DEFAULT_SETTINGS.rereg_spread_min,
    min_gps_accuracy_m: s?.min_gps_accuracy_m ?? DEFAULT_SETTINGS.min_gps_accuracy_m,
    selfie_retention_days: s?.selfie_retention_days ?? DEFAULT_SETTINGS.selfie_retention_days,
    block_shared_device: s?.block_shared_device ?? DEFAULT_SETTINGS.block_shared_device,
    require_device_approval:
      s?.require_device_approval ?? DEFAULT_SETTINGS.require_device_approval,
  };
}

export function FaceHealthTab() {
  const [summaries, setSummaries] = useState<TenantFaceHealthSummary[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState<string>('');
  const [detail, setDetail] = useState<TenantFaceDetail | null>(null);
  const [samples, setSamples] = useState<AuditSampleItem[]>([]);
  const [breakdownDim, setBreakdownDim] = useState<'hour' | 'location' | 'phone_model'>('hour');
  const [tuning, setTuning] = useState<TuningForm>(settingsToTuning());
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [recomputing, setRecomputing] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoadingHealth(true);
    setError(null);
    try {
      const data = await apiRequest<{ tenants: TenantFaceHealthSummary[] }>(
        '/api/superadmin/face-health'
      );
      setSummaries(data.tenants);
      setSelectedTenantId((prev) => {
        if (prev && data.tenants.some((t) => t.tenant_id === prev)) return prev;
        const flagged = data.tenants.find((t) => t.health !== 'green');
        return flagged?.tenant_id ?? data.tenants[0]?.tenant_id ?? '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tenant face health');
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  const loadTenantDetail = useCallback(async (tenantId: string) => {
    if (!tenantId) {
      setDetail(null);
      setSamples([]);
      return;
    }
    setLoadingDetail(true);
    setError(null);
    try {
      const [statsRes, samplesRes] = await Promise.all([
        apiRequest<TenantFaceDetail>(`/api/superadmin/tenants/${tenantId}/face-stats?days=14`),
        apiRequest<{ samples: AuditSampleItem[] }>(
          `/api/superadmin/tenants/${tenantId}/audit-samples`
        ),
      ]);
      setDetail(statsRes);
      setTuning(settingsToTuning(statsRes.settings));
      setSamples(samplesRes.samples);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tenant face metrics');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    loadHealth().catch(() => {});
  }, [loadHealth]);

  useEffect(() => {
    if (selectedTenantId) {
      loadTenantDetail(selectedTenantId).catch(() => {});
    }
  }, [selectedTenantId, loadTenantDetail]);

  async function handleRecompute() {
    if (!selectedTenantId) return;
    setRecomputing(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean; dailyRows: number; healthRows: number }>(
        `/api/superadmin/tenants/${selectedTenantId}/face-stats/recompute`,
        { method: 'POST' }
      );
      setMessage(
        `Recomputed face rollups (${res.dailyRows} daily rows, ${res.healthRows} employee health rows).`
      );
      await Promise.all([loadHealth(), loadTenantDetail(selectedTenantId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to recompute stats');
    } finally {
      setRecomputing(false);
    }
  }

  async function handleAuditDecision(punchId: string, result: 'genuine' | 'wrong_person') {
    if (!selectedTenantId) return;
    setError(null);
    try {
      await apiRequest(`/api/superadmin/tenants/${selectedTenantId}/audit-samples/${punchId}`, {
        method: 'POST',
        body: JSON.stringify({ result }),
      });
      setSamples((prev) =>
        prev.map((s) => (s.id === punchId ? { ...s, audit_result: result } : s))
      );
      await loadHealth();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record audit decision');
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTenantId) return;
    setSavingSettings(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ settings: TenantSettings }>(
        `/api/superadmin/tenants/${selectedTenantId}/face-settings`,
        {
          method: 'PUT',
          body: JSON.stringify(tuning),
        }
      );
      setTuning(settingsToTuning(res.settings));
      setMessage('Updated tenant face quality & threshold settings.');
      await loadTenantDetail(selectedTenantId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update face settings');
    } finally {
      setSavingSettings(false);
    }
  }

  const dailyTotals = (detail?.daily ?? []).reduce(
    (acc, d) => {
      acc.punches += d.punches;
      acc.accepted += d.accepted;
      acc.pending += d.pending;
      acc.rejected += d.rejected;
      acc.pendingApproved += d.pending_approved;
      acc.pendingRejected += d.pending_rejected;
      acc.auditSampled += d.audit_sampled;
      acc.auditWrong += d.audit_wrong_person;
      acc.lookalikes += d.lookalike_flags;
      return acc;
    },
    {
      punches: 0,
      accepted: 0,
      pending: 0,
      rejected: 0,
      pendingApproved: 0,
      pendingRejected: 0,
      auditSampled: 0,
      auditWrong: 0,
      lookalikes: 0,
    }
  );
  const latestDaily = detail?.daily[detail.daily.length - 1];
  const pendingRate =
    dailyTotals.punches > 0
      ? Math.round((dailyTotals.pending / dailyTotals.punches) * 1000) / 10
      : 0;
  const decidedPending = dailyTotals.pendingApproved + dailyTotals.pendingRejected;
  const pendingApprovalRate =
    decidedPending > 0 ? Math.round((dailyTotals.pendingApproved / decidedPending) * 1000) / 10 : 0;

  const filteredBreakdowns = (detail?.breakdowns ?? []).filter((b) => b.dimension === breakdownDim);
  const maxHistCount = Math.max(
    1,
    ...(detail?.histogram ?? []).map(
      (h) => h.accepted_n + h.pending_approved_n + h.pending_rejected_n + h.audit_wrong_n
    )
  );

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {message && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          {message}
        </div>
      )}

      {/* Tenant Health Summary */}
      <div className="overflow-hidden rounded-2xl bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">Tenant Face Health Overview (7d)</h2>
            <p className="text-xs text-slate-500">
              Monitor match false-rejects, false-accept audit findings, look-alikes, and
              re-registrations across tenants.
            </p>
            <p className="mt-1 text-[11px] font-medium text-slate-600">
              Quick guide: <strong>Green</strong> = healthy &middot;{' '}
              <strong>Pending % &lt; 10%</strong> is good &middot;{' '}
              <strong>Wrong Person = 0</strong> &middot; Click <strong>Inspect</strong> when amber/red.
            </p>
          </div>
          <button
            type="button"
            onClick={() => loadHealth()}
            disabled={loadingHealth}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-3 font-semibold">Tenant</th>
                <th className="px-4 py-3 font-semibold">Health</th>
                <th className="px-4 py-3 font-semibold">7d Punches</th>
                <th className="px-4 py-3 font-semibold">Pending %</th>
                <th className="px-4 py-3 font-semibold">Pending Approved %</th>
                <th className="px-4 py-3 font-semibold">Wrong Person</th>
                <th className="px-4 py-3 font-semibold">Re-reg / Pairs</th>
                <th className="px-4 py-3 font-semibold">Signals</th>
                <th className="px-4 py-3 text-right font-semibold">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {summaries.map((t) => {
                const badgeCls =
                  t.health === 'red'
                    ? 'bg-red-100 text-red-700'
                    : t.health === 'amber'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-700';
                return (
                  <tr
                    key={t.tenant_id}
                    className={
                      selectedTenantId === t.tenant_id ? 'bg-indigo-50/50' : 'hover:bg-slate-50/60'
                    }
                  >
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{t.tenant_name}</div>
                      <div className="font-mono text-[11px] text-slate-500">{t.tenant_slug}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold uppercase ${badgeCls}`}
                      >
                        {t.health === 'red' && <XCircle className="h-3 w-3" />}
                        {t.health === 'amber' && <AlertTriangle className="h-3 w-3" />}
                        {t.health === 'green' && <CheckCircle2 className="h-3 w-3" />}
                        {t.health}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-800">{t.punches_7d}</td>
                    <td className="px-4 py-3">{t.pending_rate}%</td>
                    <td className="px-4 py-3">{t.pending_approval_rate}%</td>
                    <td className="px-4 py-3 font-semibold text-red-600">
                      {t.audit_wrong_person}
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {t.rereg_count} / {t.confusable_count}
                    </td>
                    <td className="px-4 py-3 text-[11px] text-slate-600">
                      {t.hints.length > 0 ? t.hints.join('; ') : 'Healthy'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedTenantId(t.tenant_id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-700 hover:bg-indigo-100"
                      >
                        <Eye className="h-3.5 w-3.5" /> Inspect
                      </button>
                    </td>
                  </tr>
                );
              })}
              {summaries.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                    No tenants found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected Tenant Detail */}
      {selectedTenantId && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-5 shadow-sm">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {detail?.tenant?.name ?? 'Tenant'} &mdash; Face Quality &amp; Tuning
              </h3>
              <p className="text-xs text-slate-500">
                {loadingDetail ? 'Loading tenant telemetry...' : '14-day telemetry & rollup metrics'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleRecompute}
              disabled={recomputing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${recomputing ? 'animate-spin' : ''}`} />
              {recomputing ? 'Recomputing...' : 'Recompute Stats'}
            </button>
          </div>

          {/* KPI Tiles */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">14d Punches</p>
              <p className="mt-1 text-xl font-bold text-slate-900">{dailyTotals.punches}</p>
              <p className="mt-1 text-[11px] text-slate-500">Last 14 days total</p>
            </div>
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">Pending Rate</p>
              <p className="mt-1 text-xl font-bold text-amber-600">{pendingRate}%</p>
              <p className="mt-1 text-[11px] text-slate-500">Good: &lt; 10% (review rate)</p>
            </div>
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">Pending Approved</p>
              <p className="mt-1 text-xl font-bold text-indigo-600">{pendingApprovalRate}%</p>
              <p className="mt-1 text-[11px] text-slate-500">Good: &lt; 30% (high = strict)</p>
            </div>
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">Typical / Hardest (p50/p90)</p>
              <p className="mt-1 text-xl font-bold text-slate-900">
                {latestDaily?.p50 !== null && latestDaily?.p50 !== undefined
                  ? `${latestDaily.p50.toFixed(2)} / ${(latestDaily.p90 ?? 0).toFixed(2)}`
                  : '—'}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {latestDaily?.p90 !== null && latestDaily?.p90 !== undefined ? (
                  <span
                    className={`font-semibold ${
                      latestDaily.p90 <= tuning.match_threshold * 0.8
                        ? 'text-emerald-700'
                        : latestDaily.p90 <= tuning.match_threshold
                          ? 'text-amber-700'
                          : 'text-red-600'
                    }`}
                  >
                    {latestDaily.p90 <= tuning.match_threshold * 0.8
                      ? `Strong (Good: < ${(tuning.match_threshold * 0.8).toFixed(2)})`
                      : latestDaily.p90 <= tuning.match_threshold
                        ? 'Near threshold limit'
                        : 'High (> threshold)'}
                  </span>
                ) : (
                  'Lower = better (Good: < 0.40)'
                )}
              </p>
            </div>
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">Look-alike Flags</p>
              <p className="mt-1 text-xl font-bold text-slate-900">{dailyTotals.lookalikes}</p>
              <p className="mt-1 text-[11px] text-slate-500">Good: 0 (similar coworkers)</p>
            </div>
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-slate-500">Audit Wrong Person</p>
              <p className="mt-1 text-xl font-bold text-red-600">{dailyTotals.auditWrong}</p>
              <p className="mt-1 text-[11px] text-slate-500">Good: 0 (false accepts)</p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Score Histogram */}
            <div className="rounded-2xl bg-white p-5 shadow-sm">
              <div className="mb-3 flex items-center justify-between">
                <h4 className="text-sm font-bold text-slate-900">
                  Match Distance Histogram (0.05 buckets)
                </h4>
                <div className="flex flex-wrap gap-2 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" /> Accepted
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-indigo-500" /> Pending Approved
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-amber-500" /> Pending Rejected
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-red-600" /> Audit Wrong
                  </span>
                </div>
              </div>
              <div className="space-y-2">
                {(detail?.histogram ?? []).map((h) => {
                  const total =
                    h.accepted_n + h.pending_approved_n + h.pending_rejected_n + h.audit_wrong_n;
                  const pct = Math.max(2, Math.round((total / maxHistCount) * 100));
                  return (
                    <div key={h.bucket} className="flex items-center gap-3 text-xs">
                      <span className="w-20 shrink-0 font-mono text-[11px] text-slate-600">
                        {h.bucket}
                      </span>
                      <div className="flex h-4 flex-1 overflow-hidden rounded bg-slate-100">
                        {h.accepted_n > 0 && (
                          <div
                            style={{ width: `${Math.round((h.accepted_n / total) * pct)}%` }}
                            className="bg-emerald-500"
                            title={`Accepted: ${h.accepted_n}`}
                          />
                        )}
                        {h.pending_approved_n > 0 && (
                          <div
                            style={{
                              width: `${Math.round((h.pending_approved_n / total) * pct)}%`,
                            }}
                            className="bg-indigo-500"
                            title={`Pending Approved: ${h.pending_approved_n}`}
                          />
                        )}
                        {h.pending_rejected_n > 0 && (
                          <div
                            style={{
                              width: `${Math.round((h.pending_rejected_n / total) * pct)}%`,
                            }}
                            className="bg-amber-500"
                            title={`Pending Rejected: ${h.pending_rejected_n}`}
                          />
                        )}
                        {h.audit_wrong_n > 0 && (
                          <div
                            style={{ width: `${Math.round((h.audit_wrong_n / total) * pct)}%` }}
                            className="bg-red-600"
                            title={`Audit Wrong Person: ${h.audit_wrong_n}`}
                          />
                        )}
                      </div>
                      <span className="w-28 shrink-0 text-right font-mono text-[11px] text-slate-700">
                        {total} ({h.accepted_n}/{h.pending_approved_n}/{h.pending_rejected_n}/
                        {h.audit_wrong_n})
                      </span>
                    </div>
                  );
                })}
                {(detail?.histogram ?? []).length === 0 && (
                  <p className="py-4 text-center text-xs text-slate-500">
                    No histogram buckets computed yet. Click Recompute Stats after punches exist.
                  </p>
                )}
              </div>
            </div>

            {/* Breakdown Tables */}
            <div className="rounded-2xl bg-white p-5 shadow-sm">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-bold text-slate-900">Segmented Breakdown</h4>
                <div className="flex gap-1.5">
                  {(['hour', 'location', 'phone_model'] as const).map((dim) => (
                    <button
                      key={dim}
                      type="button"
                      onClick={() => setBreakdownDim(dim)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                        breakdownDim === dim
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {dim === 'hour' ? 'By Hour' : dim === 'location' ? 'By Location' : 'By Phone'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Segment</th>
                      <th className="px-3 py-2 font-semibold">Punches</th>
                      <th className="px-3 py-2 font-semibold">Pending %</th>
                      <th className="px-3 py-2 font-semibold">Avg Distance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredBreakdowns.map((b) => (
                      <tr key={`${b.dimension}-${b.key}`}>
                        <td className="px-3 py-2 font-medium text-slate-800">{b.key}</td>
                        <td className="px-3 py-2">{b.punches}</td>
                        <td className="px-3 py-2">{b.pending_rate}%</td>
                        <td className="px-3 py-2 font-mono">
                          {b.avg_best_distance !== null ? b.avg_best_distance.toFixed(3) : '—'}
                        </td>
                      </tr>
                    ))}
                    {filteredBreakdowns.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-3 py-6 text-center text-slate-500">
                          No breakdown data for this dimension yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Confusable Pairs */}
            <div className="rounded-2xl bg-white p-5 shadow-sm">
              <div className="mb-3 flex items-center gap-2">
                <Users className="h-4 w-4 text-amber-600" />
                <h4 className="text-sm font-bold text-slate-900">Confusable Registered Pairs</h4>
              </div>
              <div className="space-y-2 text-xs">
                {(detail?.confusable_pairs ?? []).map((p) => (
                  <div
                    key={p.employee_id}
                    className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">
                        {p.employee_name} ({p.emp_code})
                      </span>{' '}
                      &harr;{' '}
                      <span className="font-semibold text-slate-900">
                        {p.confusable_with_name ?? p.confusable_with}{' '}
                        {p.confusable_with_code ? `(${p.confusable_with_code})` : ''}
                      </span>
                    </div>
                    <span className="rounded-full bg-amber-200 px-2 py-0.5 font-mono font-semibold text-amber-900">
                      dist{' '}
                      {p.confusable_distance !== null ? p.confusable_distance.toFixed(3) : '—'}
                    </span>
                  </div>
                ))}
                {(detail?.confusable_pairs ?? []).length === 0 && (
                  <p className="py-4 text-center text-slate-500">
                    No confusable employee pairs detected.
                  </p>
                )}
              </div>
            </div>

            {/* Re-registration List */}
            <div className="rounded-2xl bg-white p-5 shadow-sm">
              <div className="mb-3 flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-red-600" />
                <h4 className="text-sm font-bold text-slate-900">
                  Flagged for Re-registration
                </h4>
              </div>
              <div className="space-y-2 text-xs">
                {(detail?.rereg_employees ?? []).map((emp) => (
                  <div
                    key={emp.employee_id}
                    className="rounded-xl border border-red-200 bg-red-50/70 px-3 py-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900">
                        {emp.employee_name} ({emp.emp_code})
                      </span>
                      <span className="font-mono text-[11px] text-red-700">
                        avg {emp.avg_best_10?.toFixed(2) ?? '—'} &middot; pending{' '}
                        {emp.mismatch_10}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-red-700">
                      {emp.rereg_reason || 'Face template quality alert'}
                    </p>
                  </div>
                ))}
                {(detail?.rereg_employees ?? []).length === 0 && (
                  <p className="py-4 text-center text-slate-500">
                    No employees flagged for re-registration.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Audit Sample Queue */}
          <div className="rounded-2xl bg-white p-5 shadow-sm">
            <div className="mb-3">
              <h4 className="text-sm font-bold text-slate-900">
                Audit Sample Queue (Accepted Punch Spot Checks)
              </h4>
              <p className="text-xs text-slate-500">
                Compare punch selfies against the registered employee face photo to detect wrong-person
                false accepts.
              </p>
            </div>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {samples.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 p-3 text-xs"
                >
                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <div>
                        <p className="font-semibold text-slate-900">
                          {s.employee_name} ({s.emp_code})
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {s.type} &middot; {new Date(s.effective_time).toLocaleString()}
                        </p>
                      </div>
                      {s.audit_result && (
                        <span
                          className={`rounded-full px-2 py-0.5 font-semibold ${
                            s.audit_result === 'genuine'
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-red-100 text-red-700'
                          }`}
                        >
                          {s.audit_result === 'genuine' ? 'Genuine' : 'Wrong Person'}
                        </span>
                      )}
                    </div>

                    <div className="mb-2 grid grid-cols-2 gap-2">
                      <div>
                        <p className="mb-1 text-[10px] font-semibold uppercase text-slate-500">
                          Punch Selfie
                        </p>
                        {s.selfie_url ? (
                          <img
                            src={resolveFileUrl(s.selfie_url)}
                            alt="Punch selfie"
                            className="h-28 w-full rounded-lg object-cover"
                          />
                        ) : (
                          <div className="flex h-28 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                            No selfie
                          </div>
                        )}
                      </div>
                      <div>
                        <p className="mb-1 text-[10px] font-semibold uppercase text-slate-500">
                          Registered Ref
                        </p>
                        {s.reference_photo_url ? (
                          <img
                            src={resolveFileUrl(s.reference_photo_url)}
                            alt="Reference face"
                            className="h-28 w-full rounded-lg object-cover"
                          />
                        ) : (
                          <div className="flex h-28 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                            No ref photo
                          </div>
                        )}
                      </div>
                    </div>

                    <p className="mb-3 font-mono text-[11px] text-slate-600">
                      dist:{' '}
                      {(s.best_distance ?? s.match_score) !== null
                        ? (s.best_distance ?? s.match_score)!.toFixed(3)
                        : '—'}{' '}
                      &middot; other:{' '}
                      {s.nearest_other_distance !== null
                        ? s.nearest_other_distance.toFixed(3)
                        : '—'}{' '}
                      &middot; px: {s.face_size_px ?? '—'}
                    </p>
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleAuditDecision(s.id, 'genuine')}
                      className={`flex-1 rounded-lg px-2.5 py-1.5 font-semibold ${
                        s.audit_result === 'genuine'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      }`}
                    >
                      Genuine
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAuditDecision(s.id, 'wrong_person')}
                      className={`flex-1 rounded-lg px-2.5 py-1.5 font-semibold ${
                        s.audit_result === 'wrong_person'
                          ? 'bg-red-600 text-white'
                          : 'bg-red-50 text-red-700 hover:bg-red-100'
                      }`}
                    >
                      Wrong Person
                    </button>
                  </div>
                </div>
              ))}
              {samples.length === 0 && (
                <p className="col-span-full py-6 text-center text-xs text-slate-500">
                  No audit-sampled punches for this tenant yet.
                </p>
              )}
            </div>
          </div>

          {/* Per-Tenant Tuning Panel */}
          <form onSubmit={handleSaveSettings} className="rounded-2xl bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Sliders className="h-4 w-4 text-indigo-600" />
                <h4 className="text-sm font-bold text-slate-900">
                  Per-Tenant Face Quality &amp; Threshold Tuning
                </h4>
              </div>
              {detail?.recommendation && (
                <div
                  className={`flex flex-wrap items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium ${
                    detail.recommendation.status === 'consider_server_matching'
                      ? 'bg-red-50 text-red-700'
                      : detail.recommendation.status === 'ok'
                        ? 'bg-emerald-50 text-emerald-800'
                        : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  <span>{detail.recommendation.message}</span>
                  {detail.recommendation.recommendedThreshold !== null && (
                    <button
                      type="button"
                      onClick={() =>
                        setTuning((prev) => ({
                          ...prev,
                          match_threshold:
                            detail.recommendation.recommendedThreshold ?? prev.match_threshold,
                        }))
                      }
                      className="rounded-lg bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 shadow-sm hover:bg-indigo-50"
                    >
                      Use {detail.recommendation.recommendedThreshold.toFixed(2)}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3 lg:grid-cols-4">
              <label className="block">
                <span className="font-semibold text-slate-700">Match Threshold</span>
                <input
                  type="number"
                  step="0.01"
                  min="0.1"
                  max="1.2"
                  value={tuning.match_threshold}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, match_threshold: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 0.45–0.55 (lower = stricter)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Look-alike Margin</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="0.5"
                  value={tuning.lookalike_margin}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, lookalike_margin: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 0 (off) or 0.06–0.10 (flag twins)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Min Detection Score</span>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  max="1"
                  value={tuning.min_face_det_score}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, min_face_det_score: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 0.50–0.65 (face clarity 0–1)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Min Face Size (px)</span>
                <input
                  type="number"
                  step="5"
                  min="20"
                  max="1000"
                  value={tuning.min_face_size_px}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, min_face_size_px: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 80–120 px (blocks far faces)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Min Brightness (0-255)</span>
                <input
                  type="number"
                  step="1"
                  min="0"
                  max="255"
                  value={tuning.min_brightness}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, min_brightness: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 45–70 (blocks dark selfies)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Max Blur Score</span>
                <input
                  type="number"
                  step="1"
                  min="1"
                  max="200"
                  value={tuning.max_blur}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, max_blur: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 20–30 (lower = sharper)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Audit Sample %</span>
                <input
                  type="number"
                  step="1"
                  min="0"
                  max="100"
                  value={tuning.audit_sample_pct}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, audit_sample_pct: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 5%–10% (random spot checks)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Liveness Required</span>
                <select
                  value={tuning.liveness_required}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, liveness_required: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                >
                  <option value={1}>Enabled (1)</option>
                  <option value={0}>Disabled (0)</option>
                </select>
                <span className="mt-1 block text-[11px] text-slate-500">
                  Recommended: Enabled (anti-photo)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Rereg Avg Dist Limit</span>
                <input
                  type="number"
                  step="0.01"
                  min="0.1"
                  max="1.2"
                  value={tuning.rereg_avg_dist_limit}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, rereg_avg_dist_limit: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 0.42–0.48 (flags weak match)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Rereg Pending Count Limit</span>
                <input
                  type="number"
                  step="1"
                  min="1"
                  max="10"
                  value={tuning.rereg_pending_count_limit}
                  onChange={(e) =>
                    setTuning((p) => ({
                      ...p,
                      rereg_pending_count_limit: Number(e.target.value),
                    }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 3 (flags after N mismatches)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Rereg Spread Max</span>
                <input
                  type="number"
                  step="0.01"
                  min="0.05"
                  max="1.5"
                  value={tuning.rereg_spread_max}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, rereg_spread_max: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 0.40 (flags mixed faces)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Rereg Spread Min</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="0.5"
                  value={tuning.rereg_spread_min}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, rereg_spread_min: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Good: 0.10 (flags identical photos)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Min GPS Accuracy (m)</span>
                <input
                  type="number"
                  step="5"
                  min="5"
                  max="5000"
                  value={tuning.min_gps_accuracy_m}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, min_gps_accuracy_m: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Default: 50m (higher allows weaker GPS)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Selfie Retention (days)</span>
                <input
                  type="number"
                  step="1"
                  min="1"
                  max="3650"
                  value={tuning.selfie_retention_days}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, selfie_retention_days: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Default: 90 days (R2 storage cleanup)
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">Block Shared Phones</span>
                <select
                  value={tuning.block_shared_device}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, block_shared_device: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2"
                >
                  <option value={1}>Enabled (1 phone = 1 employee)</option>
                  <option value={0}>Disabled (allow shared phone)</option>
                </select>
                <span className="mt-1 block text-[11px] text-slate-500">
                  Prevents proxy login &amp; punch
                </span>
              </label>
              <label className="block">
                <span className="font-semibold text-slate-700">New Phone Approval</span>
                <select
                  value={tuning.require_device_approval}
                  onChange={(e) =>
                    setTuning((p) => ({ ...p, require_device_approval: Number(e.target.value) }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2"
                >
                  <option value={1}>Require Admin Approval</option>
                  <option value={0}>Auto-allow New Phone</option>
                </select>
                <span className="mt-1 block text-[11px] text-slate-500">
                  Flags punches from unrecognized phones
                </span>
              </label>
            </div>

            <div className="mt-4 flex justify-end">
              <button
                type="submit"
                disabled={savingSettings}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingSettings ? 'Saving...' : 'Apply Settings'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
