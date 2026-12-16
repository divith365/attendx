'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  MapPin,
  Sliders,
  UserCheck,
  Users,
  UserX,
} from 'lucide-react';
import {
  formatIsoDateToDDMMYYYY,
  formatMonthLabel,
  getLocalParts,
  MONTH_ABBR,
  parseWeeklyOffDays,
  type Location,
  type TenantSettings,
} from '@attendance/shared';
import { apiRequest } from '@/lib/api';

type DailyCellStatus =
  | 'present'
  | 'late'
  | 'pending'
  | 'absent'
  | 'weekly_off'
  | 'weekly_off_work'
  | 'on_leave'
  | 'future';

interface DashboardPayload {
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
  already_in_employees: Array<{
    employee_id: string;
    emp_code: string;
    name: string;
    shift_name: string | null;
    in_time: string;
    out_time: string | null;
    currently_in: boolean;
    late: boolean;
    weekly_off: boolean;
  }>;
  not_in_yet_employees: Array<{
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
  }>;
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

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function DashboardTab({
  timezone,
  locations,
  settings,
  onOpenPunches,
  onOpenLeaves,
  onOpenRules,
  onOpenLocations,
  onManualPunch,
  refreshSignal = 0,
  onLoadingChange,
  onTodayLoaded,
  onPendingLeavesChange,
}: {
  timezone: string;
  locations: Location[];
  settings: TenantSettings;
  onOpenPunches: () => void;
  onOpenLeaves?: () => void;
  onOpenRules: () => void;
  onOpenLocations: () => void;
  onManualPunch: (employeeId: string) => void;
  refreshSignal?: number;
  onLoadingChange?: (loading: boolean) => void;
  onTodayLoaded?: (todayYmd: string) => void;
  onPendingLeavesChange?: (count: number) => void;
}) {
  const [month, setMonth] = useState(() =>
    getLocalParts(new Date().toISOString(), timezone).dateStr.slice(0, 7)
  );
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notPunchedOpen, setNotPunchedOpen] = useState(false);
  const [alreadyPunchedOpen, setAlreadyPunchedOpen] = useState(false);
  const [onLeaveOpen, setOnLeaveOpen] = useState(false);

  const [yearStr, monthNumStr] = month.split('-');
  const currentYear = Number(yearStr) || new Date().getFullYear();
  const years = Array.from({ length: 5 }, (_, i) => currentYear - 2 + i);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<DashboardPayload>(
        `/api/admin/dashboard?month=${encodeURIComponent(month)}`
      );
      setData(res);
      setSelectedDay(null);
      onTodayLoaded?.(res.today);
      onPendingLeavesChange?.(res.summary.pending_leaves_count ?? 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, [month, onTodayLoaded, onPendingLeavesChange]);

  useEffect(() => {
    onLoadingChange?.(loading);
  }, [loading, onLoadingChange]);

  useEffect(() => {
    loadDashboard().catch(() => {});
  }, [loadDashboard, refreshSignal]);

  if (loading && !data) {
    return (
      <div className="rounded-2xl bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
        Loading attendance dashboard...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        {error}
      </div>
    );
  }

  if (!data) return null;

  const { summary, last_5_days, monthly_daily, monthly_employees } = data;
  const max5DayTotal = Math.max(
    1,
    summary.total_employees,
    ...last_5_days.map(
      (d) => d.present_count + d.absent_count + d.weekly_off_count + d.pending_count
    )
  );
  const maxMonthTotal = Math.max(
    1,
    summary.total_employees,
    ...monthly_daily.map(
      (d) => d.present_count + d.absent_count + d.weekly_off_count + d.pending_count
    )
  );

  const inspectedDay =
    selectedDay !== null ? monthly_daily.find((d) => d.day === selectedDay) ?? null : null;

  return (
    <div className="flex flex-col gap-4 md:gap-6">
      {data.is_weekly_off_today && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 md:text-xs">
            Weekly Off Day (OT Eligible)
          </span>
        </div>
      )}

      {/* KPI Tiles */}
      <div className="grid grid-cols-2 gap-2 md:gap-4 lg:grid-cols-4">
        <div className="flex items-center justify-between gap-2 rounded-2xl bg-white px-3 py-2.5 shadow-sm md:block md:p-4">
          <div className="flex min-w-0 items-center gap-1.5 md:justify-between">
            <Users className="h-3.5 w-3.5 shrink-0 text-slate-400 md:order-2 md:h-4 md:w-4" />
            <p className="truncate text-xs font-semibold text-slate-600 md:order-1 md:text-slate-500">
              <span className="md:hidden">Active</span>
              <span className="hidden md:inline">Total Active Employees</span>
            </p>
          </div>
          <p className="shrink-0 text-base font-bold tabular-nums text-slate-900 md:mt-2 md:text-2xl">
            <span className="md:hidden">{String(summary.total_employees).padStart(2, '0')}</span>
            <span className="hidden md:inline">{summary.total_employees}</span>
          </p>
          <p className="mt-1 hidden text-[11px] text-slate-500 md:block">
            Workforce registered active
          </p>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-2xl bg-white px-3 py-2.5 shadow-sm md:block md:p-4">
          <div className="flex min-w-0 items-center gap-1.5 md:justify-between">
            <UserCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 md:order-2 md:h-4 md:w-4" />
            <p className="truncate text-xs font-semibold text-slate-600 md:order-1 md:text-slate-500">
              <span className="md:hidden">Punched In</span>
              <span className="hidden md:inline">Already Punched In</span>
            </p>
          </div>
          <p className="shrink-0 text-base font-bold tabular-nums text-emerald-600 md:mt-2 md:text-2xl">
            <span className="md:hidden">{String(summary.punched_in_today).padStart(2, '0')}</span>
            <span className="hidden md:inline">{summary.punched_in_today}</span>
          </p>
          <p className="mt-1 hidden text-[11px] text-slate-500 md:block">
            {summary.currently_in} working now &middot; {summary.punched_out_today} punched out
            {data.is_weekly_off_today && summary.punched_in_today > 0
              ? ' · Weekly Off / OT'
              : summary.late_today > 0
                ? ` · ${summary.late_today} late`
                : ''}
          </p>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-2xl bg-white px-3 py-2.5 shadow-sm md:block md:p-4">
          <div className="flex min-w-0 items-center gap-1.5 md:justify-between">
            <UserX
              className={`h-3.5 w-3.5 shrink-0 md:order-2 md:h-4 md:w-4 ${
                data.is_weekly_off_today ? 'text-indigo-600' : 'text-rose-600'
              }`}
            />
            <p className="truncate text-xs font-semibold text-slate-600 md:order-1 md:text-slate-500">
              <span className="md:hidden">
                {data.is_weekly_off_today ? 'W-Off' : 'Not Punched'}
              </span>
              <span className="hidden md:inline">
                {data.is_weekly_off_today ? 'Weekly Off (Not Punched)' : 'Not In Yet / Absent Today'}
              </span>
            </p>
          </div>
          <p
            className={`shrink-0 text-base font-bold tabular-nums md:mt-2 md:text-2xl ${
              data.is_weekly_off_today ? 'text-indigo-600' : 'text-rose-600'
            }`}
          >
            <span className="md:hidden">
              {String(
                data.is_weekly_off_today
                  ? summary.weekly_off_today_count
                  : summary.not_punched_in_today
              ).padStart(2, '0')}
            </span>
            <span className="hidden md:inline">
              {data.is_weekly_off_today
                ? summary.weekly_off_today_count
                : summary.not_punched_in_today}
            </span>
          </p>
          <p className="mt-1 hidden text-[11px] text-slate-500 md:block">
            {data.is_weekly_off_today
              ? `${summary.absent_today_count} absent (non-working day)`
              : `${summary.absent_today_count} not punched`}
            {summary.pending_today_count > 0 ? ` · ${summary.pending_today_count} pending` : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenPunches}
          className="flex items-center justify-between gap-2 rounded-2xl bg-white px-3 py-2.5 text-left shadow-sm transition hover:ring-2 hover:ring-amber-300 md:block md:p-4"
        >
          <div className="flex min-w-0 items-center gap-1.5 md:justify-between">
            <ClipboardCheck className="h-3.5 w-3.5 shrink-0 text-amber-600 md:order-2 md:h-4 md:w-4" />
            <p className="truncate text-xs font-semibold text-slate-600 md:order-1 md:text-slate-500">
              <span className="md:hidden">Pending</span>
              <span className="hidden md:inline">Pending Review</span>
            </p>
          </div>
          <p className="shrink-0 text-base font-bold tabular-nums text-amber-600 md:mt-2 md:text-2xl">
            <span className="md:hidden">
              {String(summary.pending_review_total).padStart(2, '0')}
            </span>
            <span className="hidden md:inline">{summary.pending_review_total}</span>
          </p>
          <p className="mt-1 hidden text-[11px] font-medium text-blue-600 md:block">
            Open Review Queue &rarr;
          </p>
        </button>
      </div>

      {data.leave_enabled &&
        (data.is_mandatory_holiday_today || (summary.pending_leaves_count ?? 0) > 0) && (
          <div
            className={`flex items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-xs ${
              data.is_mandatory_holiday_today
                ? 'border-purple-200 bg-purple-50/80'
                : 'border-amber-200 bg-amber-50/80'
            }`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {data.is_mandatory_holiday_today && (
                <span className="inline-flex items-center gap-1.5 font-semibold text-purple-900">
                  <span className="h-2 w-2 rounded-full bg-purple-600" />
                  <span className="sm:hidden">Holiday:</span>
                  <span className="hidden sm:inline">Mandatory Holiday Today:</span>{' '}
                  {data.mandatory_holiday_name_today}
                </span>
              )}
              {(summary.pending_leaves_count ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1.5 font-semibold text-amber-900">
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  <span>
                    <span className="sm:hidden">Pending Leave:</span>
                    <span className="hidden sm:inline">Pending Leave Approvals:</span>{' '}
                    <span className="rounded-full bg-amber-200/80 px-1.5 py-0.5 text-[11px] font-bold text-amber-950">
                      {summary.pending_leaves_count}
                    </span>
                  </span>
                </span>
              )}
            </div>
            {onOpenLeaves && (summary.pending_leaves_count ?? 0) > 0 && (
              <button
                type="button"
                onClick={onOpenLeaves}
                className="shrink-0 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
              >
                <span className="sm:hidden">Approve &rarr;</span>
                <span className="hidden sm:inline">Review Leaves &rarr;</span>
              </button>
            )}
          </div>
        )}

      {/* Not Punched In / Weekly Off / Absent Today (collapsible on mobile & desktop) */}
      <div className="rounded-2xl bg-white p-4 shadow-sm md:p-5">
        <button
          type="button"
          onClick={() => setNotPunchedOpen((prev) => !prev)}
          aria-expanded={notPunchedOpen}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <div className="flex min-w-0 items-center gap-2">
            <UserX
              className={`h-4 w-4 shrink-0 ${
                data.is_mandatory_holiday_today
                  ? 'text-purple-600'
                  : data.is_weekly_off_today
                    ? 'text-indigo-600'
                    : 'text-rose-600'
              }`}
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-slate-900">
                  <span className="md:hidden">
                    {data.is_mandatory_holiday_today
                      ? 'Not Punched (Holiday)'
                      : data.is_weekly_off_today
                        ? 'Not Punched (W-Off)'
                        : 'Not Punched'}
                  </span>
                  <span className="hidden md:inline">
                    {data.is_mandatory_holiday_today
                      ? `Not Punched Today — ${data.mandatory_holiday_name_today}`
                      : data.is_weekly_off_today
                        ? 'Not Punched Today — Weekly Off'
                        : 'Not Punched In / Absent Today'}
                  </span>
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                    data.not_in_yet_employees.length === 0
                      ? 'bg-emerald-100 text-emerald-700'
                      : data.is_mandatory_holiday_today
                        ? 'bg-purple-100 text-purple-700'
                        : data.is_weekly_off_today
                          ? 'bg-indigo-100 text-indigo-700'
                          : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  {data.not_in_yet_employees.length}
                </span>
              </div>
              <p className="hidden text-xs text-slate-500 md:block">
                {data.is_mandatory_holiday_today
                  ? 'Mandatory holiday employees are not marked absent'
                  : data.is_weekly_off_today
                    ? 'Weekly off employees are not marked absent'
                    : 'Active employees with no accepted punch-in today'}
              </p>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800">
            {notPunchedOpen ? 'Hide' : 'View'}
            {notPunchedOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </span>
        </button>

        {notPunchedOpen && (
          <div className="mt-3 max-h-64 overflow-y-auto md:max-h-72">
            {data.not_in_yet_employees.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs font-medium text-emerald-700 md:py-8">
                <CheckCircle2 className="h-4 w-4" />
                Everyone has punched in today!
              </div>
            ) : (
              <>
                <div className="space-y-2 md:hidden">
                  {data.not_in_yet_employees.map((emp) => (
                    <div
                      key={emp.employee_id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">
                          {emp.name}{' '}
                          <span className="font-normal text-slate-500">({emp.emp_code})</span>
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {emp.status_today === 'on_leave' ? (
                            <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-semibold text-teal-800">
                              On Leave ({emp.leave_type || ''})
                            </span>
                          ) : emp.status_today === 'mandatory_holiday' ? (
                            <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-800">
                              Holiday
                            </span>
                          ) : emp.status_today === 'weekly_off' ? (
                            <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                              Weekly Off
                            </span>
                          ) : emp.status_today === 'pending_review' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                              <Clock className="h-2.5 w-2.5" /> Pending
                            </span>
                          ) : emp.status_today === 'rejected_attempt' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-700">
                              <AlertCircle className="h-2.5 w-2.5" /> Rejected
                            </span>
                          ) : (
                            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                              Not In
                            </span>
                          )}
                          <span className="truncate text-[11px] text-slate-500">
                            {emp.shift_name ? `${emp.shift_name} (${emp.shift_start})` : 'Default'}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onManualPunch(emp.employee_id)}
                        className="shrink-0 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 ring-1 ring-slate-200 hover:bg-blue-50"
                      >
                        Manual IN
                      </button>
                    </div>
                  ))}
                </div>

                <table className="hidden w-full text-left text-xs md:table">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Employee</th>
                      <th className="px-3 py-2 font-semibold">Shift</th>
                      <th className="px-3 py-2 font-semibold">Status</th>
                      <th className="px-3 py-2 text-right font-semibold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.not_in_yet_employees.map((emp) => (
                      <tr key={emp.employee_id}>
                        <td className="px-3 py-2">
                          <div className="font-semibold text-slate-900">{emp.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {emp.emp_code} &middot; {emp.phone}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {emp.shift_name ? `${emp.shift_name} (${emp.shift_start})` : 'Default'}
                        </td>
                        <td className="px-3 py-2">
                          {emp.status_today === 'on_leave' ? (
                            <span className="rounded-full bg-teal-100 px-2 py-0.5 font-semibold text-teal-800">
                              On Leave ({emp.leave_type || ''})
                            </span>
                          ) : emp.status_today === 'mandatory_holiday' ? (
                            <span className="rounded-full bg-purple-100 px-2 py-0.5 font-semibold text-purple-800">
                              Mandatory Holiday
                            </span>
                          ) : emp.status_today === 'weekly_off' ? (
                            <span className="rounded-full bg-indigo-100 px-2 py-0.5 font-semibold text-indigo-700">
                              Weekly Off
                            </span>
                          ) : emp.status_today === 'pending_review' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                              <Clock className="h-3 w-3" /> Pending Review
                            </span>
                          ) : emp.status_today === 'rejected_attempt' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-700">
                              <AlertCircle className="h-3 w-3" /> Rejected ({emp.last_attempt_reason})
                            </span>
                          ) : (
                            <span className="rounded-full bg-rose-100 px-2 py-0.5 font-semibold text-rose-700">
                              Absent / Not In
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => onManualPunch(emp.employee_id)}
                            className="rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                          >
                            Manual IN
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        )}
      </div>

      {/* Already In Today (collapsible on mobile & desktop) */}
      <div className="rounded-2xl bg-white p-4 shadow-sm md:p-5">
        <button
          type="button"
          onClick={() => setAlreadyPunchedOpen((prev) => !prev)}
          aria-expanded={alreadyPunchedOpen}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <div className="flex min-w-0 items-center gap-2">
            <UserCheck className="h-4 w-4 shrink-0 text-emerald-600" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-slate-900">
                  <span className="md:hidden">Already Punched</span>
                  <span className="hidden md:inline">Already Punched In Today</span>
                </span>
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-700">
                  {data.already_in_employees.length}
                </span>
              </div>
              <p className="hidden text-xs text-slate-500 md:block">
                {summary.currently_in} working now &middot; {summary.punched_out_today} punched out
                {summary.late_today > 0 ? ` · ${summary.late_today} late` : ''}
              </p>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800">
            {alreadyPunchedOpen ? 'Hide' : 'View'}
            {alreadyPunchedOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </span>
        </button>

        {alreadyPunchedOpen && (
          <div className="mt-3 max-h-72 overflow-y-auto md:max-h-96">
            {data.already_in_employees.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-500">
                No accepted employee punch-ins recorded today yet.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {data.already_in_employees.map((emp) => (
                  <div
                    key={emp.employee_id}
                    className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">
                        {emp.name}{' '}
                        <span className="font-normal text-slate-500">({emp.emp_code})</span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        IN: {emp.in_time}
                        {emp.out_time ? ` · OUT: ${emp.out_time}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          emp.currently_in
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {emp.currently_in ? 'In Now' : 'Completed'}
                      </span>
                      {emp.weekly_off ? (
                        <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                          Weekly Off / OT
                        </span>
                      ) : (
                        emp.late && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            Late
                          </span>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Employees On Leave Today (collapsible on mobile & desktop) */}
      {data.leave_enabled && (() => {
        const onLeaveList = data.on_leave_employees ?? [];
        return (
          <div className="rounded-2xl bg-white p-4 shadow-sm md:p-5">
            <button
              type="button"
              onClick={() => setOnLeaveOpen((prev) => !prev)}
              aria-expanded={onLeaveOpen}
              className="flex w-full items-center justify-between gap-2 text-left"
            >
              <div className="flex min-w-0 items-center gap-2">
                <CalendarDays className="h-4 w-4 shrink-0 text-teal-600" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-900">
                      <span className="md:hidden">On Leave</span>
                      <span className="hidden md:inline">Employees On Leave Today</span>
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                        onLeaveList.length > 0
                          ? 'bg-teal-100 text-teal-800'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {onLeaveList.length}
                    </span>
                  </div>
                  <p className="hidden text-xs text-slate-500 md:block">
                    {onLeaveList.length > 0
                      ? 'Employees with approved leave covering today'
                      : 'No employees on approved leave today'}
                  </p>
                </div>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800">
                {onLeaveOpen ? 'Hide' : 'View'}
                {onLeaveOpen ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </span>
            </button>

            {onLeaveOpen && (
              <div className="mt-3 max-h-64 overflow-y-auto md:max-h-80">
                {onLeaveList.length === 0 ? (
                  <p className="py-4 text-center text-xs text-slate-500">
                    No employees on approved leave today.
                  </p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {onLeaveList.map((emp) => (
                      <div
                        key={emp.employee_id}
                        className="flex items-start justify-between gap-2 rounded-xl border border-teal-100 bg-teal-50/40 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900">
                            {emp.name}{' '}
                            <span className="font-normal text-slate-500">({emp.emp_code})</span>
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-600">
                            {emp.leave_full}
                            {emp.is_half_day
                              ? ` · Half Day (${emp.half_day_session === 'second_half' ? '2nd' : '1st'} Half)`
                              : ''}
                          </p>
                          {emp.apply_comment && (
                            <p className="mt-0.5 truncate text-[10px] text-slate-500">
                              {emp.apply_comment}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-bold text-teal-800">
                            {emp.leave_type}
                          </span>
                          {emp.punched_in_today && (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                              Punched In
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Last 5 Days Attendance + Active Rules & Geofences */}
      <div className="grid gap-4 md:gap-6 lg:grid-cols-12">
        <div className="rounded-2xl bg-white p-4 shadow-sm md:p-5 lg:col-span-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Last 5 Days Attendance</h3>
              <p className="text-xs text-slate-500">Punched-in vs absent vs weekly off</p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Present
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" /> Pending
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-indigo-200" /> W-Off
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-rose-200" /> Absent
              </span>
            </div>
          </div>

          <div className="flex h-48 items-end justify-between gap-3 border-b border-slate-100 px-2 pb-2 pt-4">
            {last_5_days.map((d) => {
              const presentPct = Math.round((d.present_count / max5DayTotal) * 100);
              const pendingPct = Math.round((d.pending_count / max5DayTotal) * 100);
              const offOrAbsentPct = Math.max(0, 100 - presentPct - pendingPct);
              return (
                <div key={d.date} className="flex flex-1 flex-col items-center gap-1.5">
                  <span className="text-[11px] font-bold text-slate-800">
                    {d.present_count}
                    <span className="font-normal text-slate-400">/{summary.total_employees}</span>
                  </span>
                  <div
                    className="flex h-32 w-full max-w-[44px] flex-col-reverse overflow-hidden rounded-lg bg-slate-100"
                    title={
                      d.is_weekly_off
                        ? `${d.label} (Weekly Off): ${d.present_count} worked OT, ${d.weekly_off_count} off`
                        : `${d.label}: ${d.present_count} present (${d.late_count} late), ${d.pending_count} pending, ${d.absent_count} absent`
                    }
                  >
                    {presentPct > 0 && (
                      <div
                        style={{ height: `${presentPct}%` }}
                        className={`w-full transition-all ${
                          d.is_weekly_off ? 'bg-indigo-500' : 'bg-emerald-500'
                        }`}
                      />
                    )}
                    {pendingPct > 0 && (
                      <div
                        style={{ height: `${pendingPct}%` }}
                        className="w-full bg-amber-400 transition-all"
                      />
                    )}
                    {offOrAbsentPct > 0 && (
                      <div
                        style={{ height: `${offOrAbsentPct}%` }}
                        className={`w-full transition-all ${
                          d.is_weekly_off ? 'bg-indigo-100' : 'bg-rose-200'
                        }`}
                      />
                    )}
                  </div>
                  <div className="text-center">
                    <p className="text-[11px] font-semibold text-slate-700">{d.label}</p>
                    {!d.is_weekly_off && d.late_count > 0 && (
                      <p className="text-[10px] text-amber-600">{d.late_count} late</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {(() => {
          const weeklyOffList = parseWeeklyOffDays(settings.weekly_off_days).map(
            (idx) => WEEKDAY_NAMES[idx] ?? String(idx)
          );
          const activeSites = locations.filter((l) => l.active === 1);
          return (
            <div className="rounded-2xl bg-white p-4 shadow-sm md:p-5 lg:col-span-7">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sliders className="h-4 w-4 text-blue-600" />
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Active Rules &amp; Geofences
                  </h3>
                </div>
                <div className="flex items-center gap-3 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={onOpenLocations}
                    className="inline-flex items-center gap-1 text-slate-600 hover:text-blue-600"
                  >
                    <MapPin className="h-3.5 w-3.5" /> Sites ({activeSites.length})
                  </button>
                  <button
                    type="button"
                    onClick={onOpenRules}
                    className="text-blue-600 hover:underline"
                  >
                    Configure Rules &rarr;
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                <div className="rounded-xl bg-slate-50 px-3 py-2">
                  <p className="text-[11px] font-medium text-slate-500">Liveness Mode</p>
                  <p className="mt-0.5 font-semibold text-slate-900">
                    {settings.liveness_required === 1 ? 'Full Liveness' : 'Fast Punch'}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 px-3 py-2">
                  <p className="text-[11px] font-medium text-slate-500">Weekly Off</p>
                  <p className="mt-0.5 font-semibold text-indigo-700">
                    {weeklyOffList.length > 0 ? weeklyOffList.join(', ') : 'None'}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 px-3 py-2">
                  <p className="text-[11px] font-medium text-slate-500">Geofence Radius</p>
                  <p
                    className="mt-0.5 truncate font-semibold text-slate-900"
                    title={activeSites.map((l) => `${l.name} (${l.radius_m}m)`).join(', ')}
                  >
                    {activeSites.length > 0
                      ? activeSites.map((l) => `${l.name} (${l.radius_m}m)`).join(', ')
                      : 'No active site'}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 px-3 py-2">
                  <p className="text-[11px] font-medium text-slate-500">Max GPS Accuracy</p>
                  <p className="mt-0.5 font-semibold text-slate-900">
                    &le; {settings.min_gps_accuracy_m}m
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 px-3 py-2">
                  <p className="text-[11px] font-medium text-slate-500">Face Score Limit</p>
                  <p className="mt-0.5 font-semibold text-slate-900">
                    &le; {settings.match_threshold}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 px-3 py-2">
                  <p className="text-[11px] font-medium text-slate-500">Selfie Retention</p>
                  <p className="mt-0.5 font-semibold text-slate-900">
                    {settings.selfie_retention_days} days
                  </p>
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Monthly Punch-In Graph + Employee Monthly View */}
      <div className="space-y-4 rounded-2xl bg-white p-4 shadow-sm md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-blue-600" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Monthly Punch-In View &mdash; {formatMonthLabel(month)}
              </h3>
              <p className="text-xs text-slate-500">
                Click any day bar to inspect counts; weekly off days are highlighted without absent penalty
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Dashboard month"
              value={monthNumStr}
              onChange={(e) => setMonth(`${yearStr}-${e.target.value}`)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
            >
              {MONTH_ABBR.map((abbr, idx) => {
                const mVal = String(idx + 1).padStart(2, '0');
                return (
                  <option key={mVal} value={mVal}>
                    {abbr}
                  </option>
                );
              })}
            </select>
            <select
              aria-label="Dashboard year"
              value={yearStr}
              onChange={(e) => setMonth(`${e.target.value}-${monthNumStr}`)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
            >
              {years.map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Monthly Daily Bar Graph */}
        <div className="overflow-x-auto pb-2">
          <div className="flex h-36 min-w-[620px] items-end gap-1 border-b border-slate-100 pt-4">
            {monthly_daily.map((d) => {
              const presentPct = d.is_future
                ? 0
                : Math.round((d.present_count / maxMonthTotal) * 100);
              const pendingPct = d.is_future
                ? 0
                : Math.round((d.pending_count / maxMonthTotal) * 100);
              const isToday = d.date === data.today;
              return (
                <button
                  key={d.day}
                  type="button"
                  onClick={() => setSelectedDay(d.day)}
                  title={
                    d.is_future
                      ? `${formatIsoDateToDDMMYYYY(d.date)}${d.is_weekly_off ? ' (Weekly Off)' : ''} (Upcoming)`
                      : d.is_weekly_off
                        ? `${formatIsoDateToDDMMYYYY(d.date)} (Weekly Off): ${d.present_count} OT worked, ${d.weekly_off_count} off`
                        : `${formatIsoDateToDDMMYYYY(d.date)}: ${d.present_count} present (${d.late_count} late), ${d.pending_count} pending, ${d.absent_count} absent`
                  }
                  className={`group flex flex-1 flex-col items-center gap-1 focus:outline-none ${
                    selectedDay === d.day ? 'opacity-100' : 'opacity-90 hover:opacity-100'
                  }`}
                >
                  <div
                    className={`flex h-24 w-full flex-col-reverse overflow-hidden rounded-t ${
                      d.is_future
                        ? d.is_weekly_off
                          ? 'bg-indigo-50/70'
                          : 'bg-slate-50'
                        : d.is_weekly_off
                          ? 'bg-indigo-100/70'
                          : 'bg-rose-100/70'
                    } ${selectedDay === d.day ? 'ring-2 ring-blue-500' : ''}`}
                  >
                    {presentPct > 0 && (
                      <div
                        style={{ height: `${presentPct}%` }}
                        className={`w-full ${
                          d.is_weekly_off
                            ? 'bg-indigo-500 group-hover:bg-indigo-600'
                            : 'bg-emerald-500 group-hover:bg-emerald-600'
                        }`}
                      />
                    )}
                    {pendingPct > 0 && (
                      <div
                        style={{ height: `${pendingPct}%` }}
                        className="w-full bg-amber-400"
                      />
                    )}
                  </div>
                  <span
                    className={`text-[10px] font-medium ${
                      isToday
                        ? 'rounded bg-blue-600 px-1 font-bold text-white'
                        : d.is_weekly_off
                          ? 'font-semibold text-indigo-600'
                          : 'text-slate-500'
                    }`}
                  >
                    {d.day}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {inspectedDay && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">
            <span className="font-semibold">
              Selected Date: {formatIsoDateToDDMMYYYY(inspectedDay.date)}
              {inspectedDay.is_holiday
                ? ' (Mandatory Holiday)'
                : inspectedDay.is_weekly_off
                  ? ' (Weekly Off)'
                  : ''}
            </span>
            {inspectedDay.is_future ? (
              <span className="text-slate-500">Upcoming date</span>
            ) : inspectedDay.is_weekly_off || inspectedDay.is_holiday ? (
              <span>
                Worked (OT):{' '}
                <strong className="text-indigo-700">{inspectedDay.present_count}</strong> &middot;
                Off / Holiday:{' '}
                <strong className="text-slate-700">{inspectedDay.weekly_off_count}</strong> &middot;
                Pending: <strong>{inspectedDay.pending_count}</strong>
              </span>
            ) : (
              <span>
                Present: <strong className="text-emerald-700">{inspectedDay.present_count}</strong>{' '}
                &middot; Late:{' '}
                <strong className="text-amber-700">{inspectedDay.late_count}</strong>
                {(inspectedDay.on_leave_count ?? 0) > 0 && (
                  <>
                    {' '}
                    &middot; On Leave:{' '}
                    <strong className="text-teal-700">{inspectedDay.on_leave_count}</strong>
                  </>
                )}{' '}
                &middot; Pending: <strong>{inspectedDay.pending_count}</strong> &middot; Absent:{' '}
                <strong className="text-rose-700">{inspectedDay.absent_count}</strong>
              </span>
            )}
          </div>
        )}

        {/* Per-Employee Monthly Matrix */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="sticky left-0 bg-slate-50 px-3 py-2 font-semibold">Employee</th>
                <th className="px-2 py-2 text-center font-semibold">Present</th>
                <th className="px-2 py-2 text-center font-semibold">Absent</th>
                <th className="px-2 py-2 text-center font-semibold">Late</th>
                <th className="px-2 py-2 text-center font-semibold">WO OT</th>
                <th className="px-2 py-2 text-center font-semibold">Rate</th>
                <th className="px-3 py-2 font-semibold">Daily Strip (1&ndash;{monthly_daily.length})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {monthly_employees.map((emp) => (
                <tr key={emp.employee_id}>
                  <td className="sticky left-0 bg-white px-3 py-2">
                    <div className="font-semibold text-slate-900">{emp.name}</div>
                    <div className="text-[10px] text-slate-500">{emp.emp_code}</div>
                  </td>
                  <td className="px-2 py-2 text-center font-semibold text-emerald-700">
                    {emp.present_days}
                  </td>
                  <td className="px-2 py-2 text-center font-semibold text-rose-700">
                    {emp.absent_days}
                  </td>
                  <td className="px-2 py-2 text-center font-medium text-amber-700">
                    {emp.late_days}
                  </td>
                  <td className="px-2 py-2 text-center font-semibold text-indigo-700">
                    {emp.weekly_off_worked_days}
                  </td>
                  <td className="px-2 py-2 text-center font-semibold text-slate-800">
                    {emp.attendance_pct}%
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex min-w-[340px] items-center gap-0.5">
                      {monthly_daily.map((d) => {
                        const st = emp.by_day[String(d.day)] || 'future';
                        const cls =
                          st === 'present'
                            ? 'bg-emerald-500'
                            : st === 'late'
                              ? 'bg-amber-400'
                              : st === 'pending'
                                ? 'bg-blue-400'
                                : st === 'on_leave'
                                  ? 'bg-teal-500'
                                  : st === 'weekly_off_work'
                                    ? 'bg-indigo-600'
                                    : st === 'weekly_off'
                                      ? 'bg-indigo-100'
                                      : st === 'absent'
                                        ? 'bg-rose-300'
                                        : 'bg-slate-100';
                        return (
                          <span
                            key={d.day}
                            title={`${formatIsoDateToDDMMYYYY(d.date)}: ${st.replace(/_/g, ' ')}`}
                            className={`h-3.5 flex-1 rounded-[2px] ${cls}`}
                          />
                        );
                      })}
                    </div>
                  </td>
                </tr>
              ))}
              {monthly_employees.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                    No active employees found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> On Time
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" /> Late
          </span>
          {data.leave_enabled && (
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-teal-500" /> On Leave
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-blue-400" /> Pending Review
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-indigo-600" /> Weekly Off Worked (OT)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-indigo-100 border border-indigo-200" />{' '}
            Weekly Off / Holiday
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-300" /> Absent / Not Punched
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-slate-100 border border-slate-200" /> Upcoming
          </span>
        </div>
      </div>
    </div>
  );
}
