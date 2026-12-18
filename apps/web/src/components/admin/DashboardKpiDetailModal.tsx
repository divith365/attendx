'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  Check,
  ClipboardCheck,
  Clock,
  RefreshCw,
  Smartphone,
  UserCheck,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { formatDateTimeDDMMYYYY12Hr, type Punch } from '@attendance/shared';
import { apiRequest, resolveFileUrl } from '@/lib/api';
import { CompactSearchInput, matchesSearchQuery } from '@/components/CompactSearchInput';
import { PunchLocationBadge } from '@/components/PunchLocationBadge';

export type DashboardKpiKind = 'total' | 'punched_in' | 'not_yet' | 'pending_review';

export type DailyCellStatus =
  | 'present'
  | 'late'
  | 'pending'
  | 'absent'
  | 'weekly_off'
  | 'weekly_off_work'
  | 'on_leave'
  | 'future';

export interface DashboardAlreadyInEmployee {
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
}

export interface DashboardNotInYetEmployee {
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
}

export interface DashboardPayload {
  today: string;
  month: string;
  timezone: string;
  leave_enabled?: boolean;
  is_weekly_off_today: boolean;
  is_mandatory_holiday_today?: boolean;
  mandatory_holiday_name_today?: string | null;
  weekly_off_days: number[];
  summary: {
    total_employees: number;
    punched_in_today: number;
    currently_in: number;
    punched_out_today: number;
    not_punched_in_today: number;
    absent_today_count: number;
    weekly_off_today_count: number;
    on_leave_today_count?: number;
    pending_leaves_count?: number;
    pending_today_count: number;
    pending_review_total: number;
    late_today: number;
  };
  already_in_employees: DashboardAlreadyInEmployee[];
  not_in_yet_employees: DashboardNotInYetEmployee[];
  on_leave_employees?: Array<{
    employee_id: string;
    emp_code: string;
    name: string;
    phone: string;
    shift_name: string | null;
    shift_start: string | null;
    leave_type: string;
    leave_full: string;
    is_half_day: boolean;
    half_day_session: string | null;
    apply_comment: string;
    punched_in_today: boolean;
  }>;
  last_5_days: Array<{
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
  }>;
  monthly_daily: Array<{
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
  }>;
  monthly_employees: Array<{
    employee_id: string;
    emp_code: string;
    name: string;
    present_days: number;
    absent_days: number;
    late_days: number;
    weekly_off_worked_days: number;
    attendance_pct: number;
    by_day: Record<string, DailyCellStatus>;
  }>;
}

interface PendingPunchRow extends Punch {
  employee_name: string;
  emp_code: string;
  employee_phone?: string;
  reference_photo_url?: string | null;
}

const PENDING_REASON_LABELS: Record<string, string> = {
  new_device_approval: 'New Device Approval',
  lookalike_flag: 'Lookalike Review',
  no_registered_faces: 'No Registered Face',
};

function formatShiftLabel(shiftName: string | null, shiftStart: string | null): string {
  if (!shiftName) return 'Default Shift';
  return shiftStart ? `${shiftName} (${shiftStart})` : shiftName;
}

export function NotInStatusBadge({
  statusToday,
  leaveType,
  lastAttemptReason,
}: {
  statusToday: DashboardNotInYetEmployee['status_today'];
  leaveType?: string | null;
  lastAttemptReason: string | null;
}) {
  if (statusToday === 'on_leave') {
    return (
      <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[11px] font-semibold text-teal-800">
        On Leave ({leaveType || ''})
      </span>
    );
  }
  if (statusToday === 'mandatory_holiday') {
    return (
      <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-semibold text-purple-800">
        Mandatory Holiday
      </span>
    );
  }
  if (statusToday === 'weekly_off') {
    return (
      <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
        Weekly Off
      </span>
    );
  }
  if (statusToday === 'pending_review') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
        <Clock className="h-3 w-3" /> Pending Review
      </span>
    );
  }
  if (statusToday === 'rejected_attempt') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
        <AlertCircle className="h-3 w-3" /> Rejected ({lastAttemptReason})
      </span>
    );
  }
  return (
    <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
      Absent / Not In
    </span>
  );
}

export function DashboardKpiDetailModal({
  kpi,
  data,
  timezone,
  onClose,
  onOpenEmployees,
  onOpenPunches,
  onManualPunch,
  onRefreshDashboard,
}: {
  kpi: DashboardKpiKind | null;
  data: DashboardPayload;
  timezone: string;
  onClose: () => void;
  onOpenEmployees?: () => void;
  onOpenPunches: () => void;
  onManualPunch: (employeeId: string) => void;
  onRefreshDashboard: () => Promise<void>;
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [totalFilter, setTotalFilter] = useState<'all' | 'punched_in' | 'not_in' | 'on_leave'>('all');
  const [punchedInFilter, setPunchedInFilter] = useState<'all' | 'working' | 'out' | 'late'>('all');
  const [notYetFilter, setNotYetFilter] = useState<'all' | 'absent' | 'pending' | 'on_leave'>('all');

  const [pendingPunches, setPendingPunches] = useState<PendingPunchRow[]>([]);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  const loadPendingPunches = useCallback(async () => {
    setPendingLoading(true);
    setPendingError(null);
    try {
      const res = await apiRequest<{ punches: PendingPunchRow[] }>('/api/admin/punches?status=pending');
      setPendingPunches(res.punches);
    } catch (err) {
      setPendingError(err instanceof Error ? err.message : 'Failed to load pending punches');
    } finally {
      setPendingLoading(false);
    }
  }, []);

  useEffect(() => {
    setSearchQuery('');
    setTotalFilter('all');
    setPunchedInFilter('all');
    setNotYetFilter('all');
    if (kpi === 'pending_review') {
      loadPendingPunches().catch(() => {});
    }
  }, [kpi, loadPendingPunches]);

  useEffect(() => {
    if (!kpi) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [kpi, onClose]);

  const allEmployees = useMemo(() => {
    const merged = [
      ...data.already_in_employees.map((e) => ({ kind: 'in' as const, ...e })),
      ...data.not_in_yet_employees.map((e) => ({ kind: 'not_in' as const, ...e })),
    ];
    return merged.sort((a, b) => a.emp_code.localeCompare(b.emp_code));
  }, [data.already_in_employees, data.not_in_yet_employees]);

  const filteredTotal = useMemo(() => {
    return allEmployees.filter((emp) => {
      if (totalFilter === 'punched_in' && emp.kind !== 'in') return false;
      if (totalFilter === 'not_in' && emp.kind !== 'not_in') return false;
      if (totalFilter === 'on_leave' && !(emp.kind === 'not_in' && emp.status_today === 'on_leave')) {
        return false;
      }
      return matchesSearchQuery(searchQuery, [emp.name, emp.emp_code, emp.phone, emp.shift_name]);
    });
  }, [allEmployees, totalFilter, searchQuery]);

  const filteredPunchedIn = useMemo(() => {
    return data.already_in_employees.filter((emp) => {
      if (punchedInFilter === 'working' && !emp.currently_in) return false;
      if (punchedInFilter === 'out' && emp.currently_in) return false;
      if (punchedInFilter === 'late' && !emp.late) return false;
      return matchesSearchQuery(searchQuery, [emp.name, emp.emp_code, emp.phone, emp.shift_name]);
    });
  }, [data.already_in_employees, punchedInFilter, searchQuery]);

  const filteredNotYet = useMemo(() => {
    return data.not_in_yet_employees.filter((emp) => {
      if (
        notYetFilter === 'absent' &&
        emp.status_today !== 'absent' &&
        emp.status_today !== 'rejected_attempt'
      ) {
        return false;
      }
      if (notYetFilter === 'pending' && emp.status_today !== 'pending_review') return false;
      if (notYetFilter === 'on_leave' && emp.status_today !== 'on_leave') return false;
      return matchesSearchQuery(searchQuery, [
        emp.name,
        emp.emp_code,
        emp.phone,
        emp.shift_name,
        emp.last_attempt_reason,
      ]);
    });
  }, [data.not_in_yet_employees, notYetFilter, searchQuery]);

  const filteredPending = useMemo(() => {
    return pendingPunches.filter((p) =>
      matchesSearchQuery(searchQuery, [
        p.employee_name,
        p.emp_code,
        p.employee_phone,
        p.reason,
        p.location_name,
        p.flags,
      ])
    );
  }, [pendingPunches, searchQuery]);

  if (!kpi) return null;

  const { summary } = data;

  const handleReviewPending = async (id: string, action: 'approve' | 'reject') => {
    const note = window.prompt(
      action === 'approve' ? 'Approval note (optional):' : 'Rejection reason (optional):'
    );
    if (note === null) return;
    setReviewingId(id);
    setPendingError(null);
    try {
      await apiRequest(`/api/admin/punches/${id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ note: note || undefined }),
      });
      await Promise.all([loadPendingPunches(), onRefreshDashboard()]);
    } catch (err) {
      setPendingError(err instanceof Error ? err.message : `Failed to ${action} punch`);
    } finally {
      setReviewingId(null);
    }
  };

  const titleConfig: Record<
    DashboardKpiKind,
    { title: string; subtitle: string; icon: React.ReactNode }
  > = {
    total: {
      title: `Total Active Employees (${summary.total_employees})`,
      subtitle: `${summary.punched_in_today} punched in today · ${summary.not_punched_in_today} not yet punched`,
      icon: <Users className="h-5 w-5 text-slate-600" />,
    },
    punched_in: {
      title: `Already Punched In Today (${summary.punched_in_today})`,
      subtitle: `${summary.currently_in} working now · ${summary.punched_out_today} punched out${
        data.is_weekly_off_today && summary.punched_in_today > 0
          ? ' · Weekly Off / OT'
          : summary.late_today > 0
            ? ` · ${summary.late_today} late`
            : ''
      }`,
      icon: <UserCheck className="h-5 w-5 text-emerald-600" />,
    },
    not_yet: {
      title: data.is_weekly_off_today
        ? `Weekly Off — Not Punched (${summary.weekly_off_today_count})`
        : `Not In Yet / Absent Today (${summary.not_punched_in_today})`,
      subtitle: data.is_mandatory_holiday_today
        ? `Mandatory holiday: ${data.mandatory_holiday_name_today}`
        : data.is_weekly_off_today
          ? `${summary.absent_today_count} absent (non-working day)`
          : `${summary.absent_today_count} absent / not punched${
              summary.pending_today_count > 0 ? ` · ${summary.pending_today_count} pending` : ''
            }`,
      icon: (
        <UserX
          className={`h-5 w-5 ${data.is_weekly_off_today ? 'text-indigo-600' : 'text-rose-600'}`}
        />
      ),
    },
    pending_review: {
      title: `Pending Review (${pendingLoading ? summary.pending_review_total : pendingPunches.length})`,
      subtitle: 'Punches awaiting admin approval or rejection',
      icon: <ClipboardCheck className="h-5 w-5 text-amber-600" />,
    },
  };

  const hdr = titleConfig[kpi];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={hdr.title}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="mt-0.5 shrink-0">{hdr.icon}</div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 sm:text-base">{hdr.title}</h3>
              <p className="mt-0.5 text-xs text-slate-500">{hdr.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close details"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Filter + Search Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5 sm:px-5">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {kpi === 'total' && (
              <>
                {(
                  [
                    { id: 'all', label: `All (${summary.total_employees})` },
                    { id: 'punched_in', label: `Punched In (${summary.punched_in_today})` },
                    { id: 'not_in', label: `Not In (${summary.not_punched_in_today})` },
                    ...(data.leave_enabled && (summary.on_leave_today_count ?? 0) > 0
                      ? [
                          {
                            id: 'on_leave' as const,
                            label: `On Leave (${summary.on_leave_today_count})`,
                          },
                        ]
                      : []),
                  ] satisfies Array<{ id: typeof totalFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setTotalFilter(f.id)}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      totalFilter === f.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </>
            )}

            {kpi === 'punched_in' && (
              <>
                {(
                  [
                    { id: 'all', label: `All (${summary.punched_in_today})` },
                    { id: 'working', label: `In Now (${summary.currently_in})` },
                    { id: 'out', label: `Completed (${summary.punched_out_today})` },
                    ...(summary.late_today > 0
                      ? [{ id: 'late' as const, label: `Late (${summary.late_today})` }]
                      : []),
                  ] satisfies Array<{ id: typeof punchedInFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setPunchedInFilter(f.id)}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      punchedInFilter === f.id
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </>
            )}

            {kpi === 'not_yet' && (
              <>
                {(
                  [
                    { id: 'all', label: `All (${data.not_in_yet_employees.length})` },
                    { id: 'absent', label: `Absent (${summary.absent_today_count})` },
                    ...(summary.pending_today_count > 0
                      ? [
                          {
                            id: 'pending' as const,
                            label: `Pending (${summary.pending_today_count})`,
                          },
                        ]
                      : []),
                    ...(data.leave_enabled && (summary.on_leave_today_count ?? 0) > 0
                      ? [
                          {
                            id: 'on_leave' as const,
                            label: `On Leave (${summary.on_leave_today_count})`,
                          },
                        ]
                      : []),
                  ] satisfies Array<{ id: typeof notYetFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setNotYetFilter(f.id)}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      notYetFilter === f.id
                        ? 'bg-rose-600 text-white'
                        : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </>
            )}

            {kpi === 'pending_review' && (
              <button
                type="button"
                onClick={() => void loadPendingPunches()}
                disabled={pendingLoading}
                className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${pendingLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
          </div>

          <CompactSearchInput
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Name, code, phone..."
            ariaLabel="Filter dashboard details"
            className="w-full sm:w-52"
          />
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3 sm:px-5 sm:py-4">
          {kpi === 'total' && (
            <div className="space-y-2">
              {filteredTotal.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  No employees match the current filter.
                </p>
              ) : (
                filteredTotal.map((emp) => (
                  <div
                    key={emp.employee_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">
                        {emp.name}{' '}
                        <span className="font-normal text-slate-500">({emp.emp_code})</span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {emp.phone} &middot; {formatShiftLabel(emp.shift_name, emp.shift_start)}
                        {emp.kind === 'in'
                          ? ` · IN: ${emp.in_time}${emp.out_time ? ` · OUT: ${emp.out_time}` : ''}`
                          : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {emp.kind === 'in' ? (
                        <>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              emp.currently_in
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {emp.currently_in ? 'In Now' : 'Completed'}
                          </span>
                          {emp.weekly_off ? (
                            <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                              Weekly Off / OT
                            </span>
                          ) : (
                            emp.late && (
                              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                                Late
                              </span>
                            )
                          )}
                        </>
                      ) : (
                        <>
                          <NotInStatusBadge
                            statusToday={emp.status_today}
                            leaveType={emp.leave_type}
                            lastAttemptReason={emp.last_attempt_reason}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onManualPunch(emp.employee_id);
                            }}
                            className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 ring-1 ring-slate-200 hover:bg-blue-50"
                          >
                            Manual IN
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {kpi === 'punched_in' && (
            <div className="space-y-2">
              {filteredPunchedIn.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  {data.already_in_employees.length === 0
                    ? 'No accepted employee punch-ins recorded today yet.'
                    : 'No punched-in employees match the current filter.'}
                </p>
              ) : (
                filteredPunchedIn.map((emp) => (
                  <div
                    key={emp.employee_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">
                        {emp.name}{' '}
                        <span className="font-normal text-slate-500">({emp.emp_code})</span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        IN: <strong className="text-slate-700">{emp.in_time}</strong>
                        {emp.out_time ? (
                          <>
                            {' '}
                            &middot; OUT: <strong className="text-slate-700">{emp.out_time}</strong>
                          </>
                        ) : null}{' '}
                        &middot; {formatShiftLabel(emp.shift_name, emp.shift_start)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          emp.currently_in
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {emp.currently_in ? 'In Now' : 'Completed'}
                      </span>
                      {emp.weekly_off ? (
                        <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                          Weekly Off / OT
                        </span>
                      ) : (
                        emp.late && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                            Late
                          </span>
                        )
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {kpi === 'not_yet' && (
            <div className="space-y-2">
              {filteredNotYet.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  {data.not_in_yet_employees.length === 0
                    ? 'Everyone has punched in today!'
                    : 'No employees match the current filter.'}
                </p>
              ) : (
                filteredNotYet.map((emp) => (
                  <div
                    key={emp.employee_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">
                        {emp.name}{' '}
                        <span className="font-normal text-slate-500">({emp.emp_code})</span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {emp.phone} &middot; {formatShiftLabel(emp.shift_name, emp.shift_start)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <NotInStatusBadge
                        statusToday={emp.status_today}
                        leaveType={emp.leave_type}
                        lastAttemptReason={emp.last_attempt_reason}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onManualPunch(emp.employee_id);
                        }}
                        className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 ring-1 ring-slate-200 hover:bg-blue-50"
                      >
                        Manual IN
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {kpi === 'pending_review' && (
            <div className="space-y-3">
              {pendingError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {pendingError}
                </div>
              )}
              {pendingLoading ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  Loading pending punches...
                </div>
              ) : filteredPending.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  {pendingPunches.length === 0
                    ? 'No punches are waiting for review right now.'
                    : 'No pending punches match the search filter.'}
                </div>
              ) : (
                filteredPending.map((p) => (
                  <div
                    key={p.id}
                    className="space-y-2.5 rounded-xl border border-amber-200 bg-amber-50/40 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900">
                          {p.employee_name}{' '}
                          <span className="font-normal text-slate-500">({p.emp_code})</span>
                          {p.employee_phone ? (
                            <span className="font-normal text-slate-500"> &middot; {p.employee_phone}</span>
                          ) : null}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-600">
                          <span className="font-semibold uppercase">{p.type}</span> &middot;{' '}
                          {formatDateTimeDDMMYYYY12Hr(p.effective_time, timezone)}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                          {p.reason && (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                              {PENDING_REASON_LABELS[p.reason] || p.reason}
                            </span>
                          )}
                          {p.new_device === 1 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2 py-0.5 font-semibold text-purple-700">
                              <Smartphone className="h-3 w-3" /> New device
                            </span>
                          )}
                          <span>
                            Score: <strong>{p.match_score ?? '—'}</strong> &middot; Dist:{' '}
                            <strong>{p.distance_m ?? '—'}m</strong>
                          </span>
                          <PunchLocationBadge punch={p} compact />
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={reviewingId === p.id}
                          onClick={() => void handleReviewPending(p.id, 'approve')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          title="Approve punch"
                        >
                          <Check className="h-3.5 w-3.5" /> Approve
                        </button>
                        <button
                          type="button"
                          disabled={reviewingId === p.id}
                          onClick={() => void handleReviewPending(p.id, 'reject')}
                          className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                          title="Reject punch"
                        >
                          <X className="h-3.5 w-3.5" /> Reject
                        </button>
                      </div>
                    </div>

                    {(p.selfie_url || p.reference_photo_url) && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <p className="mb-1 text-[10px] font-semibold text-slate-500">Punch Selfie</p>
                          {p.selfie_url ? (
                            <img
                              src={resolveFileUrl(p.selfie_url)}
                              alt="Punch selfie"
                              className="h-28 w-full rounded-lg object-cover"
                            />
                          ) : (
                            <div className="flex h-28 items-center justify-center rounded-lg bg-slate-100 text-[11px] text-slate-400">
                              No selfie
                            </div>
                          )}
                        </div>
                        <div>
                          <p className="mb-1 text-[10px] font-semibold text-slate-500">Registered Face</p>
                          {p.reference_photo_url ? (
                            <img
                              src={resolveFileUrl(p.reference_photo_url)}
                              alt="Registered reference"
                              className="h-28 w-full rounded-lg object-cover"
                            />
                          ) : (
                            <div className="flex h-28 items-center justify-center rounded-lg bg-slate-100 text-[11px] text-slate-400">
                              Not registered
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-3 sm:px-5">
          <div>
            {kpi === 'total' && onOpenEmployees && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenEmployees();
                }}
                className="inline-flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-blue-600 ring-1 ring-slate-200 hover:bg-blue-50"
              >
                <Users className="h-3.5 w-3.5" /> Manage Employees &rarr;
              </button>
            )}
            {(kpi === 'punched_in' || kpi === 'pending_review') && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPunches();
                }}
                className="inline-flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-blue-600 ring-1 ring-slate-200 hover:bg-blue-50"
              >
                <CalendarDays className="h-3.5 w-3.5" /> Open Review Queue &rarr;
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
