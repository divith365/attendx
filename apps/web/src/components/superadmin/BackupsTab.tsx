'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  DatabaseBackup,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { formatDateTimeDDMMYYYY12Hr } from '@attendance/shared';
import { apiRequest, resolveFileUrl } from '@/lib/api';

interface WorkflowStep {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
  started_at: string | null;
  completed_at: string | null;
}

interface WorkflowJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  html_url: string | null;
  steps: WorkflowStep[];
}

interface WorkflowRun {
  id: number;
  workflow_file: string;
  name: string;
  run_number: number;
  status: string;
  conclusion: string | null;
  event: string;
  created_at: string;
  updated_at: string;
  run_started_at: string | null;
  html_url: string;
  actor_login: string | null;
  head_branch: string | null;
  jobs?: WorkflowJob[];
}

interface BackupSnapshot {
  key: string;
  tier: 'daily' | 'monthly' | 'pre-restore' | 'other';
  filename: string;
  size: number;
  uploaded: string;
}

interface BackupStatusResponse {
  configured: boolean;
  repo: string;
  ref: string;
  backup_runs: WorkflowRun[];
  restore_runs: WorkflowRun[];
  snapshots: BackupSnapshot[];
  github_error: string | null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatDuration(startIso: string | null, endIso: string | null, isCompleted: boolean): string {
  if (!startIso) return '—';
  const startMs = Date.parse(startIso);
  const endMs = isCompleted && endIso ? Date.parse(endIso) : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return '—';
  const sec = Math.floor((endMs - startMs) / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

function RunStatusBadge({ status, conclusion }: { status: string; conclusion: string | null }) {
  if (status !== 'completed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700 ring-1 ring-amber-200">
        <Loader2 className="h-3 w-3 animate-spin" />
        {status === 'in_progress' ? 'Running' : status === 'queued' ? 'Queued' : status}
      </span>
    );
  }
  if (conclusion === 'success') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
        <CheckCircle2 className="h-3 w-3" />
        Success
      </span>
    );
  }
  if (conclusion === 'cancelled' || conclusion === 'skipped') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600 ring-1 ring-slate-200">
        <Clock className="h-3 w-3" />
        {conclusion}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700 ring-1 ring-red-200">
      <XCircle className="h-3 w-3" />
      {conclusion || 'Failed'}
    </span>
  );
}

function TierBadge({ tier }: { tier: BackupSnapshot['tier'] }) {
  const styles: Record<BackupSnapshot['tier'], string> = {
    daily: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
    monthly: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    'pre-restore': 'bg-amber-50 text-amber-700 ring-amber-200',
    other: 'bg-slate-100 text-slate-700 ring-slate-200',
  };
  const labels: Record<BackupSnapshot['tier'], string> = {
    daily: 'Daily',
    monthly: 'Monthly',
    'pre-restore': 'Pre-Restore',
    other: 'Other',
  };
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${styles[tier]}`}>
      {labels[tier]}
    </span>
  );
}

export function BackupsTab() {
  const [data, setData] = useState<BackupStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const [runFilter, setRunFilter] = useState<'all' | 'backup' | 'restore'>('all');
  const [tierFilter, setTierFilter] = useState<'all' | 'daily' | 'monthly' | 'pre-restore'>('all');

  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);
  const [runJobsCache, setRunJobsCache] = useState<Record<number, WorkflowJob[]>>({});
  const [loadingJobsId, setLoadingJobsId] = useState<number | null>(null);

  // Trigger Backup Modal
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [backupScope, setBackupScope] = useState<'both' | 'db_only' | 'photos_only'>('both');
  const [retentionDays, setRetentionDays] = useState('30');
  const [includeDailySelfies, setIncludeDailySelfies] = useState(false);
  const [submittingBackup, setSubmittingBackup] = useState(false);

  // Trigger Restore Modal
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [restoreScope, setRestoreScope] = useState<'db_only' | 'photos_only' | 'both'>('db_only');
  const [restoreKeyMode, setRestoreKeyMode] = useState<'latest' | 'snapshot' | 'custom'>('latest');
  const [selectedSnapshotKey, setSelectedSnapshotKey] = useState('');
  const [customBackupKey, setCustomBackupKey] = useState('');
  const [targetDb, setTargetDb] = useState('attendance-db');
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [submittingRestore, setSubmittingRestore] = useState(false);

  // Delete Snapshot Modal
  const [deleteTarget, setDeleteTarget] = useState<BackupSnapshot | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deletingSnapshot, setDeletingSnapshot] = useState(false);

  // Fast-poll window right after a workflow is dispatched so newly queued runs appear quickly
  const fastPollUntilRef = useRef<number>(0);

  const loadStatus = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    try {
      const res = await apiRequest<BackupStatusResponse>('/api/superadmin/backups/status');
      setData(res);
      setError(null);
      setRunJobsCache((prev) => {
        const next = { ...prev };
        for (const r of [...res.backup_runs, ...res.restore_runs]) {
          if (r.jobs && r.jobs.length > 0) {
            next[r.id] = r.jobs;
          }
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load backup status');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const hasActiveRun = useMemo(() => {
    if (!data) return false;
    return [...data.backup_runs, ...data.restore_runs].some((r) => r.status !== 'completed');
  }, [data]);

  useEffect(() => {
    const shouldPoll = hasActiveRun || Date.now() < fastPollUntilRef.current;
    if (!shouldPoll) return;

    const timer = window.setInterval(() => {
      if (hasActiveRun || Date.now() < fastPollUntilRef.current) {
        void loadStatus(true);
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [hasActiveRun, loadStatus]);

  const allRuns = useMemo(() => {
    if (!data) return [];
    const list = [
      ...data.backup_runs.map((r) => ({ ...r, kind: 'backup' as const })),
      ...data.restore_runs.map((r) => ({ ...r, kind: 'restore' as const })),
    ];
    list.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    if (runFilter === 'all') return list;
    return list.filter((r) => r.kind === runFilter);
  }, [data, runFilter]);

  const filteredSnapshots = useMemo(() => {
    if (!data) return [];
    if (tierFilter === 'all') return data.snapshots;
    return data.snapshots.filter((s) => s.tier === tierFilter);
  }, [data, tierFilter]);

  async function toggleRunSteps(run: WorkflowRun) {
    if (expandedRunId === run.id) {
      setExpandedRunId(null);
      return;
    }
    setExpandedRunId(run.id);
    if (run.jobs && run.jobs.length > 0) {
      setRunJobsCache((prev) => ({ ...prev, [run.id]: run.jobs! }));
      return;
    }
    if (runJobsCache[run.id]) return;

    setLoadingJobsId(run.id);
    try {
      const res = await apiRequest<{ jobs: WorkflowJob[] }>(
        `/api/superadmin/backups/runs/${run.id}/jobs`
      );
      setRunJobsCache((prev) => ({ ...prev, [run.id]: res.jobs }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workflow steps');
    } finally {
      setLoadingJobsId(null);
    }
  }

  async function handleTriggerBackup(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingBackup(true);
    setError(null);
    setBannerMsg(null);
    try {
      await apiRequest('/api/superadmin/backups/trigger', {
        method: 'POST',
        body: JSON.stringify({
          scope: backupScope,
          retention_days: Number(retentionDays) || 30,
          include_daily_selfies: includeDailySelfies,
        }),
      });
      setShowBackupModal(false);
      setBannerMsg('Backup workflow dispatched to GitHub Actions. Waiting for runner to pick it up...');
      fastPollUntilRef.current = Date.now() + 45_000;
      window.setTimeout(() => void loadStatus(true), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch backup');
    } finally {
      setSubmittingBackup(false);
    }
  }

  function openRestoreWithKey(key?: string) {
    setRestoreConfirm('');
    if (key) {
      setRestoreScope('db_only');
      setRestoreKeyMode('snapshot');
      setSelectedSnapshotKey(key);
    } else {
      setRestoreKeyMode('latest');
      setSelectedSnapshotKey(data?.snapshots[0]?.key || '');
    }
    setShowRestoreModal(true);
  }

  async function handleTriggerRestore(e: React.FormEvent) {
    e.preventDefault();
    const dbKey =
      restoreKeyMode === 'latest'
        ? 'latest'
        : restoreKeyMode === 'snapshot'
          ? selectedSnapshotKey
          : customBackupKey.trim();

    if (!dbKey) {
      setError('Select or enter a valid backup key');
      return;
    }

    setSubmittingRestore(true);
    setError(null);
    setBannerMsg(null);
    try {
      await apiRequest('/api/superadmin/backups/restore', {
        method: 'POST',
        body: JSON.stringify({
          confirm: restoreConfirm.trim().toUpperCase(),
          scope: restoreScope,
          db_backup_key: dbKey,
          target_db: targetDb.trim() || 'attendance-db',
        }),
      });
      setShowRestoreModal(false);
      setRestoreConfirm('');
      setBannerMsg(
        `Restore workflow dispatched (${restoreScope}, key: ${dbKey}). Waiting for runner to start...`
      );
      fastPollUntilRef.current = Date.now() + 45_000;
      window.setTimeout(() => void loadStatus(true), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch restore');
    } finally {
      setSubmittingRestore(false);
    }
  }

  async function handleDeleteSnapshot(e: React.FormEvent) {
    e.preventDefault();
    if (!deleteTarget) return;
    setDeletingSnapshot(true);
    setError(null);
    setBannerMsg(null);
    try {
      await apiRequest(`/api/superadmin/backups/snapshots?key=${encodeURIComponent(deleteTarget.key)}`, {
        method: 'DELETE',
      });
      setBannerMsg(`Deleted snapshot ${deleteTarget.filename}`);
      setDeleteTarget(null);
      setDeleteConfirm('');
      await loadStatus(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete snapshot');
    } finally {
      setDeletingSnapshot(false);
    }
  }

  const latestBackupRun = data?.backup_runs[0] ?? null;
  const latestRestoreRun = data?.restore_runs[0] ?? null;
  const totalSnapshotBytes = useMemo(
    () => (data?.snapshots || []).reduce((acc, s) => acc + s.size, 0),
    [data]
  );

  if (loading) {
    return (
      <div className="rounded-2xl bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
        Loading backup status and R2 snapshots...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {bannerMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {bannerMsg}
        </div>
      )}

      {data && !data.configured && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="space-y-1.5">
              <p className="font-semibold">
                GitHub Actions dispatch is not connected yet (<code>GITHUB_DISPATCH_TOKEN</code> missing)
              </p>
              <p className="text-xs text-amber-800">
                To trigger &amp; monitor backups/restores for <code>{data.repo}</code> from this console,
                create a GitHub Fine-Grained PAT scoped to <code>{data.repo}</code> with{' '}
                <strong>Actions: Read and write</strong>, then store it on the Worker:
              </p>
              <pre className="overflow-x-auto rounded-lg bg-amber-950/90 px-3 py-2 font-mono text-xs text-amber-100">
                npx wrangler secret put GITHUB_DISPATCH_TOKEN --name attendance-api
              </pre>
            </div>
          </div>
        </div>
      )}

      {data?.github_error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          GitHub API error: {data.github_error}
        </div>
      )}

      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-5 shadow-sm">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900">
            <DatabaseBackup className="h-5 w-5 text-indigo-600" />
            Backups &amp; Disaster Recovery
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Scheduled daily at <strong>02:00 AM IST</strong> (20:30 UTC) via GitHub Actions (
            <code>{data?.repo || 'divith365/attendx'}</code>) into R2 <code>attendance-backups</code>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadStatus()}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowBackupModal(true)}
            disabled={!data?.configured}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            Run Backup Now
          </button>
          <button
            type="button"
            onClick={() => openRestoreWithKey()}
            disabled={!data?.configured}
            className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Restore...
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Latest Backup Run</p>
            {latestBackupRun && (
              <RunStatusBadge
                status={latestBackupRun.status}
                conclusion={latestBackupRun.conclusion}
              />
            )}
          </div>
          <p className="mt-2 text-sm font-semibold text-slate-900">
            {latestBackupRun
              ? formatDateTimeDDMMYYYY12Hr(latestBackupRun.created_at)
              : 'No runs found'}
          </p>
          {latestBackupRun && (
            <p className="mt-1 text-xs text-slate-500">
              #{latestBackupRun.run_number} &middot; {latestBackupRun.event} &middot;{' '}
              {formatDuration(
                latestBackupRun.run_started_at || latestBackupRun.created_at,
                latestBackupRun.updated_at,
                latestBackupRun.status === 'completed'
              )}
            </p>
          )}
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Latest Restore Run</p>
            {latestRestoreRun && (
              <RunStatusBadge
                status={latestRestoreRun.status}
                conclusion={latestRestoreRun.conclusion}
              />
            )}
          </div>
          <p className="mt-2 text-sm font-semibold text-slate-900">
            {latestRestoreRun
              ? formatDateTimeDDMMYYYY12Hr(latestRestoreRun.created_at)
              : 'No restores triggered'}
          </p>
          {latestRestoreRun && (
            <p className="mt-1 text-xs text-slate-500">
              #{latestRestoreRun.run_number} &middot; by {latestRestoreRun.actor_login || 'manual'}
            </p>
          )}
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">R2 DB Snapshots</p>
            <HardDrive className="h-4 w-4 text-slate-400" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {data?.snapshots.length ?? 0}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Total compressed size: {formatBytes(totalSnapshotBytes)}
          </p>
        </div>
      </div>

      {/* Workflow Run Monitor */}
      <div className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">Workflow Run Monitor</h3>
            <p className="text-xs text-slate-500">
              {hasActiveRun
                ? 'Auto-refreshing every 5 seconds while a job is active...'
                : 'Recent GitHub Actions backup and restore runs.'}
            </p>
          </div>
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-semibold">
            {(['all', 'backup', 'restore'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setRunFilter(f)}
                className={`rounded-lg px-3 py-1 capitalize transition ${
                  runFilter === f
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        {allRuns.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
            {data?.configured
              ? 'No workflow runs recorded yet.'
              : 'Configure GITHUB_DISPATCH_TOKEN to view live GitHub Actions workflow runs.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {allRuns.map((run) => {
              const isExpanded = expandedRunId === run.id;
              const jobs = runJobsCache[run.id] || run.jobs || [];
              return (
                <div key={run.id} className="p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => void toggleRunSteps(run)}
                        className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                        title="Show step progress"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronRight className="h-4 w-4" />
                        )}
                      </button>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                          run.kind === 'backup'
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {run.kind}
                      </span>
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          Run #{run.run_number}{' '}
                          <span className="font-normal text-slate-500">({run.event})</span>
                        </p>
                        <p className="text-xs text-slate-500">
                          {formatDateTimeDDMMYYYY12Hr(run.created_at)} &middot; Duration:{' '}
                          {formatDuration(
                            run.run_started_at || run.created_at,
                            run.updated_at,
                            run.status === 'completed'
                          )}
                          {run.actor_login ? ` · by ${run.actor_login}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <RunStatusBadge status={run.status} conclusion={run.conclusion} />
                      <a
                        href={run.html_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        GitHub Log
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-3 ml-8 rounded-xl bg-slate-50 p-3 text-xs">
                      {loadingJobsId === run.id ? (
                        <p className="text-slate-500">Loading job steps...</p>
                      ) : jobs.length === 0 ? (
                        <p className="text-slate-500">No job details reported yet.</p>
                      ) : (
                        <div className="space-y-3">
                          {jobs.map((job) => (
                            <div key={job.id} className="space-y-1.5">
                              <div className="flex items-center justify-between font-semibold text-slate-800">
                                <span>{job.name}</span>
                                <RunStatusBadge status={job.status} conclusion={job.conclusion} />
                              </div>
                              <ul className="space-y-1 pl-2">
                                {job.steps.map((step) => (
                                  <li
                                    key={`${job.id}-${step.number}`}
                                    className="flex items-center justify-between text-slate-600"
                                  >
                                    <span>
                                      {step.number}. {step.name}
                                    </span>
                                    <span className="font-mono text-[11px]">
                                      {step.status === 'completed'
                                        ? step.conclusion || 'done'
                                        : step.status}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* R2 DB Snapshots Table */}
      <div className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">Stored D1 Backup Snapshots</h3>
            <p className="text-xs text-slate-500">
              Gzipped SQL dumps stored in R2 <code>attendance-backups/db/</code>. Daily snapshots
              auto-prune after retention; monthly &amp; pre-restore snapshots are retained.
            </p>
          </div>
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-semibold">
            {(['all', 'daily', 'monthly', 'pre-restore'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTierFilter(t)}
                className={`rounded-lg px-3 py-1 capitalize transition ${
                  tierFilter === t
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {filteredSnapshots.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
            No D1 backup snapshots found in R2 yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Snapshot</th>
                  <th className="px-4 py-2.5">Tier</th>
                  <th className="px-4 py-2.5">Size</th>
                  <th className="px-4 py-2.5">Uploaded</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredSnapshots.map((snap) => (
                  <tr key={snap.key} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <p className="font-mono font-medium text-slate-900">{snap.filename}</p>
                      <p className="font-mono text-[11px] text-slate-400">{snap.key}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      <TierBadge tier={snap.tier} />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-700">
                      {formatBytes(snap.size)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {formatDateTimeDDMMYYYY12Hr(snap.uploaded)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1.5">
                        <a
                          href={resolveFileUrl(
                            `/api/superadmin/backups/snapshots/download?key=${encodeURIComponent(
                              snap.key
                            )}`
                          )}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          title="Download .sql.gz"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download
                        </a>
                        <button
                          type="button"
                          onClick={() => openRestoreWithKey(snap.key)}
                          disabled={!data?.configured}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                          title="Restore this snapshot"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Restore
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteTarget(snap);
                            setDeleteConfirm('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                          title="Delete snapshot from R2"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Trigger Backup Modal */}
      {showBackupModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleTriggerBackup}
            className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">Run Manual Backup</h3>
              <p className="mt-1 text-xs text-slate-500">
                Dispatches <code>backup.yml</code> on branch <code>{data?.ref || 'main'}</code>.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Backup Scope</label>
              <select
                value={backupScope}
                onChange={(e) => setBackupScope(e.target.value as 'both' | 'db_only' | 'photos_only')}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="both">Both (D1 Database + R2 Photos)</option>
                <option value="db_only">D1 Database Only</option>
                <option value="photos_only">R2 Photos Only</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Daily D1 Retention (days)
              </label>
              <input
                type="number"
                min={1}
                max={365}
                value={retentionDays}
                onChange={(e) => setRetentionDays(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <p className="mt-1 text-[11px] text-slate-400">
                Monthly archives &amp; registered face photos are always retained.
              </p>
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={includeDailySelfies}
                onChange={(e) => setIncludeDailySelfies(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>
                Also back up daily punch selfies (registered face photos &amp; tenant logos are
                always included)
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowBackupModal(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingBackup}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {submittingBackup ? 'Dispatching...' : 'Start Backup'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Trigger Restore Modal */}
      {showRestoreModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleTriggerRestore}
            className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-xl"
          >
            <div>
              <h3 className="text-base font-bold text-red-700">Trigger Backup Restore</h3>
              <p className="mt-1 text-xs text-slate-600">
                Dispatches <code>restore.yml</code>. When restoring the database, the workflow first
                saves a <code>db/pre-restore/</code> safety snapshot of the live database before
                dropping &amp; re-importing tables.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Restore Scope
                </label>
                <select
                  value={restoreScope}
                  onChange={(e) =>
                    setRestoreScope(e.target.value as 'db_only' | 'photos_only' | 'both')
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="db_only">D1 Database Only</option>
                  <option value="photos_only">R2 Photos Only</option>
                  <option value="both">Both (D1 + R2 Photos)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Target D1 Database
                </label>
                <input
                  required
                  value={targetDb}
                  onChange={(e) => setTargetDb(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>

            {restoreScope !== 'photos_only' && (
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  D1 Backup Source
                </label>
                <div className="flex gap-2 text-xs">
                  {(
                    [
                      ['latest', 'Latest Snapshot'],
                      ['snapshot', 'Pick from R2'],
                      ['custom', 'Custom Key'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setRestoreKeyMode(mode)}
                      className={`rounded-lg border px-3 py-1.5 font-medium ${
                        restoreKeyMode === mode
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {restoreKeyMode === 'snapshot' && (
                  <select
                    value={selectedSnapshotKey}
                    onChange={(e) => setSelectedSnapshotKey(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs"
                  >
                    <option value="">-- Select a D1 snapshot --</option>
                    {(data?.snapshots || []).map((s) => (
                      <option key={s.key} value={s.key}>
                        [{s.tier}] {s.filename} ({formatBytes(s.size)})
                      </option>
                    ))}
                  </select>
                )}

                {restoreKeyMode === 'custom' && (
                  <input
                    required
                    value={customBackupKey}
                    onChange={(e) => setCustomBackupKey(e.target.value)}
                    placeholder="db/daily/attendance-db-2026-12-18_203000.sql.gz"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                )}
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Type <span className="font-mono font-bold text-red-700">RESTORE</span> to confirm
              </label>
              <input
                required
                value={restoreConfirm}
                onChange={(e) => setRestoreConfirm(e.target.value.toUpperCase())}
                placeholder="RESTORE"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm uppercase"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowRestoreModal(false);
                  setRestoreConfirm('');
                }}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingRestore || restoreConfirm.trim().toUpperCase() !== 'RESTORE'}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {submittingRestore ? 'Dispatching...' : 'Start Restore'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Snapshot Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleDeleteSnapshot}
            className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl"
          >
            <div>
              <h3 className="text-base font-bold text-red-700">Delete Backup Snapshot</h3>
              <p className="mt-1 text-xs text-slate-600">
                This permanently deletes <code className="font-mono">{deleteTarget.key}</code> (
                {formatBytes(deleteTarget.size)}) from R2 <code>attendance-backups</code>.
                {deleteTarget.tier === 'monthly' || deleteTarget.tier === 'pre-restore'
                  ? ' Note: This is an archival snapshot that is normally never auto-pruned.'
                  : ''}
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Type <span className="font-mono font-bold text-red-700">DELETE</span> to confirm
              </label>
              <input
                required
                autoFocus
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value.toUpperCase())}
                placeholder="DELETE"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm uppercase"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteConfirm('');
                }}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deletingSnapshot || deleteConfirm.trim().toUpperCase() !== 'DELETE'}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {deletingSnapshot ? 'Deleting...' : 'Delete Snapshot'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
