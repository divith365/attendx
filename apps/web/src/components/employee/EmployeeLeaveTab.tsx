'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Download, Send, Trash2, X } from 'lucide-react';
import {
  calculateLeaveDays,
  formatDateTimeDDMMYYYY12Hr,
  formatIsoDateToDDMMYYYY,
  formatLeaveDays,
  getLeaveTypeColor,
  getLeaveTypeFullLabel,
  getLeaveTypeShortLabel,
  getLocalDayOfWeek,
  getLocalParts,
  isBuiltinLeaveType,
  type CustomLeaveType,
  type CustomLeaveTypeColor,
  type EmployeeLeaveBalanceSummary,
  type LeaveHalfDaySession,
  type LeavePolicy,
  type LeaveRequest,
  type LeaveType,
  type LeaveTypeBalanceSummary,
  type MandatoryHoliday,
} from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';
import { exportLeavePolicyAndHolidaysPdf } from '@/lib/leave-export';

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface EmployeeLeavePayload {
  year: number;
  current_year: number;
  today_date?: string;
  policy: LeavePolicy;
  custom_types?: CustomLeaveType[];
  holidays: MandatoryHoliday[];
  weekly_off_days: number[];
  balance: EmployeeLeaveBalanceSummary;
  requests: LeaveRequest[];
}

export const LEAVE_COLOR_STYLES: Record<
  CustomLeaveTypeColor,
  {
    card: string;
    label: string;
    badge: string;
    value: string;
    total: string;
  }
> = {
  blue: {
    card: 'border-blue-200 bg-gradient-to-br from-blue-50 via-sky-50/70 to-white',
    label: 'text-blue-700',
    badge: 'bg-blue-100 text-blue-700',
    value: 'text-blue-950',
    total: 'text-blue-400',
  },
  amber: {
    card: 'border-amber-200 bg-gradient-to-br from-amber-50 via-orange-50/70 to-white',
    label: 'text-amber-800',
    badge: 'bg-amber-100 text-amber-800',
    value: 'text-amber-950',
    total: 'text-amber-500',
  },
  emerald: {
    card: 'border-emerald-200 bg-gradient-to-br from-emerald-50 via-teal-50/70 to-white',
    label: 'text-emerald-700',
    badge: 'bg-emerald-100 text-emerald-700',
    value: 'text-emerald-950',
    total: 'text-emerald-500',
  },
  rose: {
    card: 'border-rose-200 bg-gradient-to-br from-rose-50 via-pink-50/70 to-white',
    label: 'text-rose-700',
    badge: 'bg-rose-100 text-rose-700',
    value: 'text-rose-950',
    total: 'text-rose-400',
  },
  purple: {
    card: 'border-purple-200 bg-gradient-to-br from-purple-50 via-fuchsia-50/60 to-white',
    label: 'text-purple-700',
    badge: 'bg-purple-100 text-purple-800',
    value: 'text-purple-950',
    total: 'text-purple-400',
  },
  indigo: {
    card: 'border-indigo-200 bg-gradient-to-br from-indigo-50 via-violet-50/70 to-white',
    label: 'text-indigo-700',
    badge: 'bg-indigo-100 text-indigo-700',
    value: 'text-indigo-950',
    total: 'text-indigo-400',
  },
  teal: {
    card: 'border-teal-200 bg-gradient-to-br from-teal-50 via-emerald-50/70 to-white',
    label: 'text-teal-700',
    badge: 'bg-teal-100 text-teal-800',
    value: 'text-teal-950',
    total: 'text-teal-400',
  },
  cyan: {
    card: 'border-cyan-200 bg-gradient-to-br from-cyan-50 via-sky-50/70 to-white',
    label: 'text-cyan-700',
    badge: 'bg-cyan-100 text-cyan-800',
    value: 'text-cyan-950',
    total: 'text-cyan-400',
  },
};

function getBalanceForCode(
  balance: EmployeeLeaveBalanceSummary,
  code: string
): LeaveTypeBalanceSummary | undefined {
  if (isBuiltinLeaveType(code)) return balance[code];
  return balance.custom?.[code];
}

function getMonthlyLeaveInfo(
  code: string,
  policy: LeavePolicy,
  bal: LeaveTypeBalanceSummary,
  customTypes: CustomLeaveType[]
): { isMonthly: boolean; rate: number } {
  if (code === 'menstrual') {
    return { isMonthly: true, rate: bal.monthly_rate ?? policy.menstrual_monthly_credit };
  }
  if (code === 'el') {
    return {
      isMonthly: policy.el_credit_mode === 'monthly',
      rate: bal.monthly_rate ?? policy.el_monthly_credit,
    };
  }
  if (code === 'cl') {
    return {
      isMonthly: policy.cl_credit_mode === 'monthly',
      rate: bal.monthly_rate ?? policy.cl_monthly_credit,
    };
  }
  if (code === 'ml') {
    return {
      isMonthly: policy.ml_credit_mode === 'monthly',
      rate: bal.monthly_rate ?? policy.ml_monthly_credit,
    };
  }
  const custom = customTypes.find((ct) => ct.code === code);
  return {
    isMonthly: custom?.credit_mode === 'monthly',
    rate: bal.monthly_rate ?? custom?.monthly_credit ?? 0,
  };
}

export function EmployeeLeaveTab({
  timezone,
  tenantName = 'Organization',
  tenantAddress,
  tenantGst,
  tenantLogoUrl,
}: {
  timezone: string;
  tenantName?: string;
  tenantAddress?: string | null;
  tenantGst?: string | null;
  tenantLogoUrl?: string | null;
}) {
  const todayStr = getLocalParts(new Date().toISOString(), timezone).dateStr;
  const currentYear = Number(todayStr.slice(0, 4));
  const [year, setYear] = useState<number>(currentYear);
  const [data, setData] = useState<EmployeeLeavePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);

  // Apply form
  const [leaveType, setLeaveType] = useState<LeaveType>('el');
  const [fromDate, setFromDate] = useState(todayStr);
  const [toDate, setToDate] = useState(todayStr);
  const [isHalfDay, setIsHalfDay] = useState(false);
  const [halfDaySession, setHalfDaySession] = useState<LeaveHalfDaySession>('first_half');
  const [applyComment, setApplyComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadLeaves = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<EmployeeLeavePayload>(`/api/me/leaves?year=${year}`);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load leave details');
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    void loadLeaves();
  }, [loadLeaves]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (fromDate !== toDate && isHalfDay) {
      setIsHalfDay(false);
    }
  }, [fromDate, toDate, isHalfDay]);

  const weeklyOffLabels = (data?.weekly_off_days ?? []).map(
    (d) => WEEKDAY_NAMES[d] ?? String(d)
  );
  const customTypes = data?.custom_types ?? [];
  const activeCustomTypes = customTypes.filter((ct) => ct.is_active === 1);
  const menstrualEligible = Boolean(
    data?.policy.menstrual_leave_enabled === 1 && data?.balance.gender === 'female'
  );

  const candidateCodes: LeaveType[] = [
    ...(menstrualEligible ? (['el', 'cl', 'ml', 'menstrual'] as LeaveType[]) : (['el', 'cl', 'ml'] as LeaveType[])),
    ...activeCustomTypes.map((ct) => ct.code),
  ];

  const availableLeaveTypes: LeaveType[] = data
    ? candidateCodes.filter((code) => {
        const b = getBalanceForCode(data.balance, code);
        if (!b) return false;
        if (b.allocated > 0 || b.used > 0 || b.pending > 0) return true;
        const { isMonthly, rate } = getMonthlyLeaveInfo(
          code,
          data.policy,
          b,
          activeCustomTypes
        );
        return isMonthly && rate > 0;
      })
    : candidateCodes;

  const activeLeaveType: LeaveType = availableLeaveTypes.includes(leaveType)
    ? leaveType
    : (availableLeaveTypes[0] ?? 'el');

  useEffect(() => {
    if (availableLeaveTypes.length > 0 && !availableLeaveTypes.includes(leaveType)) {
      setLeaveType(availableLeaveTypes[0]);
    }
  }, [availableLeaveTypes, leaveType]);

  const weeklyOffCsv = (data?.weekly_off_days ?? []).join(',');
  const preview = data
    ? calculateLeaveDays({
        fromDate,
        toDate,
        weeklyOffCsv,
        mandatoryHolidays: data.holidays,
        isHalfDay: fromDate === toDate && isHalfDay,
      })
    : null;

  const selectedBalance = data ? getBalanceForCode(data.balance, activeLeaveType) : undefined;
  const insufficientBalance = Boolean(
    preview?.ok && selectedBalance && preview.daysCount > selectedBalance.available
  );

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/me/leaves', {
        method: 'POST',
        body: JSON.stringify({
          leave_type: activeLeaveType,
          from_date: fromDate,
          to_date: toDate,
          is_half_day: fromDate === toDate && isHalfDay,
          half_day_session: fromDate === toDate && isHalfDay ? halfDaySession : null,
          apply_comment: applyComment.trim(),
        }),
      });
      setApplyComment('');
      setIsHalfDay(false);
      setNotice('Leave request submitted for Admin approval.');
      await loadLeaves();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to apply for leave');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (req: LeaveRequest) => {
    const shortName = getLeaveTypeShortLabel(req.leave_type, data?.policy, customTypes);
    if (!window.confirm(`Cancel your ${shortName} request?`)) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/me/leaves/${req.id}/cancel`, { method: 'POST' });
      setNotice('Leave request cancelled.');
      await loadLeaves();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to cancel leave request');
    }
  };

  if (loading && !data) {
    return (
      <div className="rounded-2xl bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
        Loading leave balances...
      </div>
    );
  }

  const cardGridCols =
    availableLeaveTypes.length === 1
      ? 'grid-cols-1'
      : availableLeaveTypes.length === 2
        ? 'grid-cols-2'
        : availableLeaveTypes.length === 3
          ? 'grid-cols-3'
          : 'grid-cols-2 sm:grid-cols-4';

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="shrink-0 rounded-lg p-1 text-emerald-700 hover:bg-emerald-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-slate-800">My Leave Balance ({year})</h2>
        <select
          value={year}
          onChange={(e) => setYear(Number(e.target.value))}
          className="rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700"
        >
          {[currentYear - 1, currentYear, currentYear + 1].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>

      {data && availableLeaveTypes.length > 0 && (
        <div className={`grid gap-2 ${cardGridCols}`}>
          {availableLeaveTypes.map((code) => {
            const b = getBalanceForCode(data.balance, code)!;
            const colorKey = getLeaveTypeColor(code, customTypes);
            const style = LEAVE_COLOR_STYLES[colorKey];
            const { isMonthly, rate } = getMonthlyLeaveInfo(
              code,
              data.policy,
              b,
              activeCustomTypes
            );
            const shortLabel = getLeaveTypeShortLabel(code, data.policy, customTypes);
            const fullLabel = getLeaveTypeFullLabel(code, data.policy, customTypes);

            return (
              <div
                key={code}
                title={fullLabel}
                className={`rounded-xl border px-2.5 py-2 shadow-sm ${style.card}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className={`truncate text-[10px] font-bold uppercase ${style.label}`}>
                    {shortLabel}
                  </span>
                  {isMonthly && rate > 0 && (
                    <span
                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${style.badge}`}
                    >
                      +{rate}/mo
                    </span>
                  )}
                </div>
                <p className={`mt-0.5 text-base font-extrabold leading-tight ${style.value}`}>
                  {formatLeaveDays(b.available)}
                  <span className={`text-[11px] font-medium ${style.total}`}>
                    /{formatLeaveDays(b.allocated)}
                  </span>
                </p>
              </div>
            );
          })}
        </div>
      )}

      {data && availableLeaveTypes.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 text-center text-xs text-slate-500 shadow-sm">
          No leave quotas are configured for {year}. Please contact your admin.
        </div>
      ) : (
        <form onSubmit={handleApply} className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
          <h3 className="text-sm font-bold text-slate-900">Apply for Leave</h3>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Leave Type</label>
            <select
              value={activeLeaveType}
              onChange={(e) => setLeaveType(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-900"
            >
              {availableLeaveTypes.map((code) => {
                const bal = data ? getBalanceForCode(data.balance, code) : undefined;
                return (
                  <option key={code} value={code} className="text-xs">
                    {getLeaveTypeFullLabel(code, data?.policy, customTypes)} — Available:{' '}
                    {bal ? formatLeaveDays(bal.available) : '0'}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="text-xs font-medium text-slate-600">
              From Date
              <input
                type="date"
                required
                value={fromDate}
                onChange={(e) => {
                  const next = e.target.value;
                  setFromDate(next);
                  if (toDate < next) setToDate(next);
                }}
                className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-900"
              />
            </label>
            <label className="text-xs font-medium text-slate-600">
              To Date
              <input
                type="date"
                required
                min={fromDate}
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-900"
              />
            </label>
          </div>

          {fromDate === toDate && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
              <label className="flex items-center gap-2 font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={isHalfDay}
                  onChange={(e) => setIsHalfDay(e.target.checked)}
                />
                <span>Half Day (0.5 day)</span>
              </label>
              {isHalfDay && (
                <select
                  value={halfDaySession}
                  onChange={(e) => setHalfDaySession(e.target.value as LeaveHalfDaySession)}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
                >
                  <option value="first_half">First Half</option>
                  <option value="second_half">Second Half</option>
                </select>
              )}
            </div>
          )}

          {preview && (
            <div
              className={`rounded-xl px-3 py-2 text-xs ${
                !preview.ok || insufficientBalance
                  ? 'border border-amber-200 bg-amber-50 text-amber-900'
                  : 'border border-blue-100 bg-blue-50 text-blue-900'
              }`}
            >
              {!preview.ok ? (
                <span>{preview.error}</span>
              ) : (
                <div>
                  <span className="font-semibold">
                    Leave Days: {formatLeaveDays(preview.daysCount)}{' '}
                    {preview.daysCount === 1 || preview.daysCount === 0.5 ? 'day' : 'days'}
                  </span>
                  {preview.excludedNote && (
                    <span className="block text-[11px] opacity-80">{preview.excludedNote}</span>
                  )}
                  {insufficientBalance && (
                    <span className="mt-1 block font-semibold text-red-700">
                      Insufficient {getLeaveTypeShortLabel(activeLeaveType, data?.policy, customTypes)}{' '}
                      balance (available: {formatLeaveDays(selectedBalance?.available ?? 0)}).
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <label className="block text-xs font-medium text-slate-600">
            Reason / Comment (optional)
            <textarea
              rows={2}
              placeholder="Optional reason for leave..."
              value={applyComment}
              onChange={(e) => setApplyComment(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </label>

          <button
            type="submit"
            disabled={submitting || !preview?.ok || insufficientBalance}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            {submitting ? 'Submitting...' : 'Submit Leave Request'}
          </button>
        </form>
      )}

      <section className="space-y-2.5 rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="text-sm font-bold text-slate-900">My Leave Requests ({year})</h3>
        <div className="space-y-2.5">
          {(data?.requests ?? []).map((r) => {
            const badgeStyle =
              LEAVE_COLOR_STYLES[getLeaveTypeColor(r.leave_type, customTypes)].badge;
            const badgeShort = getLeaveTypeShortLabel(r.leave_type, data?.policy, customTypes);
            return (
              <div
                key={r.id}
                className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${badgeStyle}`}>
                        {badgeShort}
                      </span>
                      <span className="font-semibold text-slate-900">
                        {r.from_date === r.to_date
                          ? formatIsoDateToDDMMYYYY(r.from_date)
                          : `${formatIsoDateToDDMMYYYY(r.from_date)} → ${formatIsoDateToDDMMYYYY(
                              r.to_date
                            )}`}
                      </span>
                      <span className="text-slate-500">
                        ({formatLeaveDays(r.days_count)}{' '}
                        {r.days_count === 1 || r.days_count === 0.5 ? 'day' : 'days'})
                      </span>
                    </div>
                    {r.is_half_day === 1 && (
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Half Day (
                        {r.half_day_session === 'second_half' ? 'Second Half' : 'First Half'})
                      </p>
                    )}
                    {r.excluded_days_note && (
                      <p className="mt-0.5 text-[11px] text-slate-500">{r.excluded_days_note}</p>
                    )}
                  </div>

                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                      r.status === 'pending'
                        ? 'bg-amber-100 text-amber-800'
                        : r.status === 'approved'
                          ? 'bg-emerald-100 text-emerald-800'
                          : r.status === 'rejected'
                            ? 'bg-red-100 text-red-700'
                            : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>

                {r.apply_comment && (
                  <p className="mt-1.5 text-slate-700">
                    <span className="font-semibold text-slate-500">Comment: </span>
                    {r.apply_comment}
                  </p>
                )}

                {r.review_comment && (
                  <p className="mt-1 rounded-lg bg-white px-2.5 py-1.5 text-slate-700 ring-1 ring-slate-200">
                    <span className="font-semibold text-slate-500">
                      Admin{r.reviewed_by_name ? ` (${r.reviewed_by_name})` : ''}:{' '}
                    </span>
                    {r.review_comment}
                  </p>
                )}

                <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400">
                  <span>Applied {formatDateTimeDDMMYYYY12Hr(r.created_at, timezone)}</span>
                  {r.status === 'pending' &&
                    ((data?.today_date || getLocalParts(new Date().toISOString(), timezone).dateStr) <
                    r.from_date ? (
                      <button
                        type="button"
                        onClick={() => void handleCancel(r)}
                        className="inline-flex items-center gap-1 font-semibold text-red-600 hover:underline"
                      >
                        <Trash2 className="h-3 w-3" /> Cancel
                      </button>
                    ) : (
                      <span className="font-medium text-slate-400">Day started</span>
                    ))}
                </div>
              </div>
            );
          })}
          {(data?.requests ?? []).length === 0 && (
            <p className="py-4 text-center text-xs text-slate-500">
              No leave requests for {year} yet.
            </p>
          )}
        </div>
      </section>

      <section className="space-y-2.5 rounded-2xl border border-purple-200 bg-purple-50/30 p-4 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-purple-950">
            <CalendarDays className="h-4 w-4 text-purple-600" />
            Mandatory Holidays &amp; Weekly Off ({year})
          </h3>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-bold text-purple-800 ring-1 ring-purple-200">
              {(data?.holidays ?? []).length} / {data?.policy.mandatory_leave_limit ?? 10}
            </span>
            {data && (
              <button
                type="button"
                disabled={exportingPdf}
                onClick={async () => {
                  setExportingPdf(true);
                  try {
                    await exportLeavePolicyAndHolidaysPdf({
                      year,
                      policy: data.policy,
                      customTypes,
                      holidays: data.holidays,
                      weeklyOffDays: data.weekly_off_days,
                      brand: { tenantName, tenantAddress, tenantGst, tenantLogoUrl },
                      includeQuotaPolicy: false,
                    });
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Failed to export holidays PDF');
                  } finally {
                    setExportingPdf(false);
                  }
                }}
                title="Download Mandatory Holidays & Weekly Off PDF"
                aria-label="Download Mandatory Holidays & Weekly Off PDF"
                className="inline-flex items-center gap-1 rounded-lg border border-purple-200 bg-white px-2 py-1 text-[11px] font-semibold text-purple-700 hover:bg-purple-100 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{exportingPdf ? '...' : 'PDF'}</span>
              </button>
            )}
          </div>
        </div>
        <p className="text-xs text-slate-600">
          Weekly Off:{' '}
          <strong className="text-indigo-700">
            {weeklyOffLabels.length > 0 ? weeklyOffLabels.join(', ') : 'None'}
          </strong>
        </p>
        <div className="divide-y divide-purple-100 rounded-xl border border-purple-200 bg-white">
          {(data?.holidays ?? []).map((h) => (
            <div
              key={h.id}
              className="flex items-center justify-between gap-2 bg-purple-50/40 px-3 py-2 text-xs"
            >
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 shrink-0 rounded-full bg-purple-600" />
                <span className="font-semibold text-purple-950">{h.name}</span>
              </div>
              <span className="font-mono text-[11px] font-medium text-purple-700">
                {formatIsoDateToDDMMYYYY(h.holiday_date)} (
                {WEEKDAY_NAMES[getLocalDayOfWeek(h.holiday_date)]})
              </span>
            </div>
          ))}
          {(data?.holidays ?? []).length === 0 && (
            <div className="px-3 py-4 text-center text-xs text-slate-500">
              No mandatory holidays listed for {year}.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
