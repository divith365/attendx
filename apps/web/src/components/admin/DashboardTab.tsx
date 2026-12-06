'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  MapPin,
  RefreshCw,
  Sliders,
  UserCheck,
  Users,
  UserX,
} from 'lucide-react';
import {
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
  | 'future';

interface DashboardPayload {
  today: string;
  month: string;
  timezone: string;
  is_weekly_off_today: boolean;
  weekly_off_days: number[];
  summary: {
    total_employees: number;
    punched_in_today: number;
    currently_in: number;
    punched_out_today: number;
    not_punched_in_today: number;
    absent_today_count: number;
    weekly_off_today_count: number;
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
    status_today: 'absent' | 'weekly_off' | 'pending_review' | 'rejected_attempt';
    last_attempt_reason: string | null;
  }>;
  last_5_days: Array<{
    date: string;
    label: string;
    is_weekly_off: boolean;
    present_count: number;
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
    present_count: number;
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
  onOpenRules,
  onOpenLocations,
  onManualPunch,
}: {
  timezone: string;
  locations: Location[];
  settings: TenantSettings;
  onOpenPunches: () => void;
  onOpenRules: () => void;
  onOpenLocations: () => void;
  onManualPunch: (employeeId: string) => void;
}) {
  const [month, setMonth] = useState(() =>
    getLocalParts(new Date().toISOString(), timezone).dateStr.slice(0, 7)
  );
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    loadDashboard().catch(() => {});
  }, [loadDashboard]);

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
    <div className="space-y-6">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">
              Today&apos;s Attendance Overview ({data.today})
            </h2>
            {data.is_weekly_off_today && (
              <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
                Weekly Off Day (OT Eligible)
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            Live headcount status, 5-day trend, and monthly punch-in view
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadDashboard()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* KPI Tiles */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-500">Total Active Employees</p>
            <Users className="h-4 w-4 text-slate-400" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">{summary.total_employees}</p>
          <p className="mt-1 text-[11px] text-slate-500">Workforce registered active</p>
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-500">Already Punched In</p>
            <UserCheck className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-600">{summary.punched_in_today}</p>
          <p className="mt-1 text-[11px] text-slate-500">
            {summary.currently_in} working now &middot; {summary.punched_out_today} punched out
            {data.is_weekly_off_today && summary.punched_in_today > 0
              ? ' · Weekly Off / OT'
              : summary.late_today > 0
                ? ` · ${summary.late_today} late`
                : ''}
          </p>
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-500">
              {data.is_weekly_off_today ? 'Weekly Off (Not Punched)' : 'Not In Yet / Absent Today'}
            </p>
            <UserX
              className={`h-4 w-4 ${data.is_weekly_off_today ? 'text-indigo-600' : 'text-rose-600'}`}
            />
          </div>
          <p
            className={`mt-2 text-2xl font-bold ${
              data.is_weekly_off_today ? 'text-indigo-600' : 'text-rose-600'
            }`}
          >
            {data.is_weekly_off_today
              ? summary.weekly_off_today_count
              : summary.not_punched_in_today}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {data.is_weekly_off_today
              ? `${summary.absent_today_count} absent (non-working day)`
              : `${summary.absent_today_count} not punched`}
            {summary.pending_today_count > 0 ? ` · ${summary.pending_today_count} pending` : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenPunches}
          className="rounded-2xl bg-white p-4 text-left shadow-sm transition hover:ring-2 hover:ring-amber-300"
        >
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-500">Pending Review</p>
            <ClipboardCheck className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-amber-600">{summary.pending_review_total}</p>
          <p className="mt-1 text-[11px] font-medium text-blue-600">
            Open Review Queue &rarr;
          </p>
        </button>
      </div>

      {/* Active Policy & Sites Overview */}
      {(() => {
        const weeklyOffList = parseWeeklyOffDays(settings.weekly_off_days).map(
          (idx) => WEEKDAY_NAMES[idx] ?? String(idx)
        );
        const activeSites = locations.filter((l) => l.active === 1);
        return (
          <div className="rounded-2xl bg-white p-4 shadow-sm">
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

            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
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

      {/* Last 5 Days Punch-In Graph + Today Lists */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Last 5 Days Chart */}
        <div className="rounded-2xl bg-white p-5 shadow-sm lg:col-span-5">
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
                    {d.is_weekly_off ? (
                      <p className="text-[10px] font-medium text-indigo-600">W-Off</p>
                    ) : (
                      d.late_count > 0 && (
                        <p className="text-[10px] text-amber-600">{d.late_count} late</p>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Not Punched In / Weekly Off / Absent Today */}
        <div className="rounded-2xl bg-white p-5 shadow-sm lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {data.is_weekly_off_today
                  ? `Not Punched Today — Weekly Off (${data.not_in_yet_employees.length})`
                  : `Not Punched In / Absent Today (${data.not_in_yet_employees.length})`}
              </h3>
              <p className="text-xs text-slate-500">
                {data.is_weekly_off_today
                  ? 'Weekly off employees are not marked absent'
                  : 'Active employees with no accepted punch-in today'}
              </p>
            </div>
          </div>

          <div className="max-h-56 overflow-y-auto">
            {data.not_in_yet_employees.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                Everyone has punched in today!
              </div>
            ) : (
              <table className="w-full text-left text-xs">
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
                        {emp.status_today === 'weekly_off' ? (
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
            )}
          </div>
        </div>
      </div>

      {/* Already In Today */}
      <div className="rounded-2xl bg-white p-5 shadow-sm">
        <h3 className="mb-3 text-sm font-bold text-slate-900">
          Already Punched In Today ({data.already_in_employees.length})
        </h3>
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

      {/* Monthly Punch-In Graph + Employee Monthly View */}
      <div className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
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
                      ? `${d.date}${d.is_weekly_off ? ' (Weekly Off)' : ''} (Upcoming)`
                      : d.is_weekly_off
                        ? `${d.date} (Weekly Off): ${d.present_count} OT worked, ${d.weekly_off_count} off`
                        : `${d.date}: ${d.present_count} present (${d.late_count} late), ${d.pending_count} pending, ${d.absent_count} absent`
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
              Selected Date: {inspectedDay.date}
              {inspectedDay.is_weekly_off ? ' (Weekly Off)' : ''}
            </span>
            {inspectedDay.is_future ? (
              <span className="text-slate-500">Upcoming date</span>
            ) : inspectedDay.is_weekly_off ? (
              <span>
                Weekly Off Worked (OT):{' '}
                <strong className="text-indigo-700">{inspectedDay.present_count}</strong> &middot;
                Weekly Off:{' '}
                <strong className="text-slate-700">{inspectedDay.weekly_off_count}</strong> &middot;
                Pending: <strong>{inspectedDay.pending_count}</strong>
              </span>
            ) : (
              <span>
                Present: <strong className="text-emerald-700">{inspectedDay.present_count}</strong>{' '}
                &middot; Late:{' '}
                <strong className="text-amber-700">{inspectedDay.late_count}</strong> &middot;
                Pending: <strong>{inspectedDay.pending_count}</strong> &middot; Absent:{' '}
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
                            title={`${d.date}: ${st.replace('_', ' ')}`}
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
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-blue-400" /> Pending Review
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-indigo-600" /> Weekly Off Worked (OT)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-indigo-100 border border-indigo-200" />{' '}
            Weekly Off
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
