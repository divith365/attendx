'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Send, Trash2 } from 'lucide-react';
import {
  calculateLeaveDays,
  formatDateTimeDDMMYYYY12Hr,
  formatIsoDateToDDMMYYYY,
  formatLeaveDays,
  getLocalDayOfWeek,
  getLocalParts,
  LEAVE_TYPE_LABELS,
  LEAVE_TYPE_SHORT,
  type EmployeeLeaveBalanceSummary,
  type LeaveHalfDaySession,
  type LeavePolicy,
  type LeaveRequest,
  type LeaveType,
  type MandatoryHoliday,
} from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface EmployeeLeavePayload {
  year: number;
  current_year: number;
  policy: LeavePolicy;
  holidays: MandatoryHoliday[];
  weekly_off_days: number[];
  balance: EmployeeLeaveBalanceSummary;
  requests: LeaveRequest[];
}

export function EmployeeLeaveTab({ timezone }: { timezone: string }) {
  const todayStr = getLocalParts(new Date().toISOString(), timezone).dateStr;
  const currentYear = Number(todayStr.slice(0, 4));
  const [year, setYear] = useState<number>(currentYear);
  const [data, setData] = useState<EmployeeLeavePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
    if (fromDate !== toDate && isHalfDay) {
      setIsHalfDay(false);
    }
  }, [fromDate, toDate, isHalfDay]);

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

  const selectedBalance = data?.balance[leaveType];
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
          leave_type: leaveType,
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
    if (!window.confirm(`Cancel your ${LEAVE_TYPE_SHORT[req.leave_type]} request?`)) return;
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

  const weeklyOffLabels = (data?.weekly_off_days ?? []).map(
    (d) => WEEKDAY_NAMES[d] ?? String(d)
  );
  const menstrualEligible = Boolean(
    data?.policy.menstrual_leave_enabled === 1 && data?.balance.gender === 'female'
  );
  const availableLeaveTypes: LeaveType[] = menstrualEligible
    ? ['el', 'cl', 'ml', 'menstrual']
    : ['el', 'cl', 'ml'];

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          {notice}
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

      {data && (
        <div className={`grid gap-2.5 ${menstrualEligible ? 'grid-cols-2' : 'grid-cols-3'}`}>
          {availableLeaveTypes.map((lt) => {
            const b = data.balance[lt];
            const isMenstrual = lt === 'menstrual';
            const isMonthly = isMenstrual || data.policy[`${lt}_credit_mode`] === 'monthly';
            const rate = isMenstrual
              ? (b.monthly_rate ?? data.policy.menstrual_monthly_credit)
              : (b.monthly_rate ?? data.policy[`${lt}_monthly_credit`]);
            return (
              <div
                key={lt}
                className={`rounded-2xl bg-white p-3 shadow-sm ring-1 ${
                  isMenstrual ? 'ring-rose-200' : 'ring-slate-100'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`text-[11px] font-bold uppercase ${
                      isMenstrual ? 'text-rose-700' : 'text-slate-500'
                    }`}
                  >
                    {LEAVE_TYPE_SHORT[lt]}
                  </span>
                  {isMonthly && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                        isMenstrual
                          ? 'bg-rose-50 text-rose-700'
                          : 'bg-indigo-50 text-indigo-700'
                      }`}
                    >
                      +{rate}/mo
                    </span>
                  )}
                </div>
                <p className="mt-1 text-lg font-extrabold text-slate-900">
                  {formatLeaveDays(b.available)}
                  <span className="text-xs font-normal text-slate-400">
                    /{formatLeaveDays(b.allocated)}
                  </span>
                </p>
                <p className="mt-0.5 text-[10px] text-slate-500">
                  Used {formatLeaveDays(b.used)}
                  {b.pending > 0 ? ` · Pend ${formatLeaveDays(b.pending)}` : ''}
                </p>
              </div>
            );
          })}
        </div>
      )}

      <form onSubmit={handleApply} className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="text-sm font-bold text-slate-900">Apply for Leave</h3>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">Leave Type</label>
          <select
            value={leaveType}
            onChange={(e) => setLeaveType(e.target.value as LeaveType)}
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium"
          >
            {availableLeaveTypes.map((lt) => (
              <option key={lt} value={lt}>
                {LEAVE_TYPE_LABELS[lt]} — Available:{' '}
                {data ? formatLeaveDays(data.balance[lt].available) : '0'}
              </option>
            ))}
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
                    Insufficient {LEAVE_TYPE_SHORT[leaveType]} balance (available:{' '}
                    {formatLeaveDays(selectedBalance?.available ?? 0)}).
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        <label className="block text-xs font-medium text-slate-600">
          Reason / Comment (required)
          <textarea
            rows={2}
            required
            minLength={2}
            placeholder="Enter reason for leave..."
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

      <section className="space-y-2.5 rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="text-sm font-bold text-slate-900">My Leave Requests ({year})</h3>
        <div className="space-y-2.5">
          {(data?.requests ?? []).map((r) => (
            <div
              key={r.id}
              className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                      {LEAVE_TYPE_SHORT[r.leave_type]}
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
                      Half Day ({r.half_day_session === 'second_half' ? 'Second Half' : 'First Half'})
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

              <p className="mt-1.5 text-slate-700">
                <span className="font-semibold text-slate-500">Comment: </span>
                {r.apply_comment}
              </p>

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
                {r.status === 'pending' && (
                  <button
                    type="button"
                    onClick={() => void handleCancel(r)}
                    className="inline-flex items-center gap-1 font-semibold text-red-600 hover:underline"
                  >
                    <Trash2 className="h-3 w-3" /> Cancel
                  </button>
                )}
              </div>
            </div>
          ))}
          {(data?.requests ?? []).length === 0 && (
            <p className="py-4 text-center text-xs text-slate-500">
              No leave requests for {year} yet.
            </p>
          )}
        </div>
      </section>

      <section className="space-y-2.5 rounded-2xl border border-purple-200 bg-purple-50/30 p-4 shadow-sm">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-purple-950">
            <CalendarDays className="h-4 w-4 text-purple-600" />
            Mandatory Holidays &amp; Weekly Off ({year})
          </h3>
          <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-bold text-purple-800 ring-1 ring-purple-200">
            {(data?.holidays ?? []).length} / {data?.policy.mandatory_leave_limit ?? 10}
          </span>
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
