'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, FileSpreadsheet, FileText, RefreshCw, Smartphone, Trash2 } from 'lucide-react';
import {
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY12Hr,
  formatDurationMs,
  formatMonthLabel,
  getLocalParts,
  MONTH_ABBR,
  type AuditLog,
  type Employee,
} from '@attendance/shared';
import { ApiError, apiRequest, getApiBase, resolveFileUrl } from '@/lib/api';
import { CompactSearchInput, matchesSearchQuery } from '@/components/CompactSearchInput';
import { autoFitSheetColumns } from '@/lib/excel';
import {
  addCompanyPdfHeader,
  addTrustWorkPdfFooter,
  loadTenantLogoForPdf,
  loadTrustWorkLogoDataUrl,
} from '@/lib/pdf-branding';

interface ReportRow {
  employee_id: string;
  emp_code: string;
  name: string;
  present_days: number;
  leave_days?: number;
  completed_days: number;
  full_days?: number;
  half_days?: number;
  short_days?: number;
  payable_days?: number;
  in_count: number;
  out_count: number;
  total_duration_ms: number;
  total_duration: string;
  avg_duration_worked: string;
  avg_duration_period: string;
  late_count: number;
  missed_out_count: number;
  pending_count: number;
  rejected_count: number;
  manual_count: number;
}

interface HalfDayRules {
  enabled: boolean;
  half_day_hours: number;
  full_day_hours: number;
}

interface PeriodMeta {
  start_date: string;
  end_date: string;
  effective_end_date: string;
  is_partial_period: boolean;
  elapsed_calendar_days: number;
  elapsed_working_days: number;
  total_calendar_days: number;
  total_working_days: number;
}

interface ReportSessionRow {
  session_id: string;
  emp_code: string;
  employee_name: string;
  date: string;
  in_time: string;
  out_time: string;
  duration: string;
  duration_minutes: number | null;
  day_type?: string;
  status: string;
  in_location: string;
  out_location: string;
  in_distance_m: number | null;
  out_distance_m: number | null;
  in_match_score: number | null;
  out_match_score: number | null;
  in_new_device: string;
  out_new_device: string;
  manual_entry: string;
  flags: string;
}

interface ReportExceptionRow {
  id: string;
  emp_code: string;
  employee_name: string;
  date: string;
  time: string;
  type: string;
  status: string;
  reason: string;
  location_name: string;
  distance_m: number | null;
  match_score: number | null;
  new_device: string;
  manual_entry: string;
  flags: string;
}

interface SharedDeviceRow {
  device_id: string;
  employee_count: number;
  employees: string;
}

interface TenantAuditRow extends AuditLog {
  employee_name?: string | null;
  emp_code?: string | null;
  actor_name?: string | null;
}

function parseAuditMeta(log: TenantAuditRow): string[] {
  const tags: string[] = [];
  if (!log.new_value) return tags;
  try {
    const val = JSON.parse(log.new_value) as Record<string, unknown>;
    if (typeof val.score === 'number') {
      tags.push(`Score ${val.score.toFixed(2)}`);
    }
    if (typeof val.distance_m === 'number') {
      tags.push(`${val.distance_m}m`);
    }
    if (val.new_device === true) {
      tags.push('New device');
    }
    if (typeof val.ip === 'string' && val.ip !== 'unknown') {
      tags.push(`IP ${val.ip}`);
    }
  } catch {
    // ignore non-JSON metadata
  }
  return tags;
}

function auditBadgeClass(action: string): string {
  if (
    action === 'punch_rejected' ||
    action === 'employee_login_failed' ||
    action === 'leave_rejected' ||
    action === 'leave_approved_cancelled' ||
    action === 'leave_requests_bulk_deleted'
  ) {
    return 'bg-red-100 text-red-700';
  }
  if (action === 'punch_pending' || action === 'leave_applied' || action === 'leave_cancelled') {
    return 'bg-amber-100 text-amber-800';
  }
  if (
    action === 'punch_accepted' ||
    action === 'employee_login_success' ||
    action === 'leave_approved' ||
    action === 'leave_monthly_credit'
  ) {
    return 'bg-emerald-100 text-emerald-700';
  }
  if (action.startsWith('leave_') || action.startsWith('mandatory_holiday_') || action.startsWith('custom_leave_')) {
    return 'bg-teal-100 text-teal-800';
  }
  if (action === 'employee_logout' || action === 'change_pin') {
    return 'bg-blue-50 text-blue-700';
  }
  return 'bg-slate-100 text-slate-700';
}

function formatYmdForUi(ymd: string, tz: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  const [y, m, d] = ymd.split('-').map(Number);
  return formatDateDDMMYYYY(new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).toISOString(), tz);
}

export function ReportsAuditTab({
  employees = [],
  timezone,
  tenantName,
  tenantAddress,
  tenantGst,
  tenantLogoUrl,
}: {
  employees?: Employee[];
  timezone: string;
  tenantName: string;
  tenantAddress?: string | null;
  tenantGst?: string | null;
  tenantLogoUrl?: string | null;
}) {
  const [todayLocal] = useState(
    () => getLocalParts(new Date().toISOString(), timezone).dateStr
  );
  const [rangeMode, setRangeMode] = useState<'month' | 'custom'>('month');
  const [month, setMonth] = useState(() => todayLocal.slice(0, 7));
  const [fromDate, setFromDate] = useState(() => `${todayLocal.slice(0, 7)}-01`);
  const [toDate, setToDate] = useState(() => todayLocal);

  const [reportEmpFilter, setReportEmpFilter] = useState<string>('all');
  const [reportSearch, setReportSearch] = useState('');
  const [reportPeriodLabel, setReportPeriodLabel] = useState(() => formatMonthLabel(month));
  const [periodMeta, setPeriodMeta] = useState<PeriodMeta | null>(null);
  const [halfDayRules, setHalfDayRules] = useState<HalfDayRules>({
    enabled: false,
    half_day_hours: 4,
    full_day_hours: 8,
  });
  const [reportError, setReportError] = useState<string | null>(null);

  const [summary, setSummary] = useState<ReportRow[]>([]);
  const [sessions, setSessions] = useState<ReportSessionRow[]>([]);
  const [exceptions, setExceptions] = useState<ReportExceptionRow[]>([]);
  const [sharedDevices, setSharedDevices] = useState<SharedDeviceRow[]>([]);

  const [auditLogs, setAuditLogs] = useState<TenantAuditRow[]>([]);
  const [auditEmpFilter, setAuditEmpFilter] = useState<string>('all');
  const [auditCategoryFilter, setAuditCategoryFilter] = useState<string>('all');
  const [auditSearch, setAuditSearch] = useState('');
  const [debouncedAuditSearch, setDebouncedAuditSearch] = useState('');
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [clearingAudit, setClearingAudit] = useState(false);

  const [yearStr, monthNumStr] = month.split('-');
  const currentYear = Number(yearStr) || new Date().getFullYear();
  const years = Array.from({ length: 7 }, (_, i) => currentYear - 3 + i);
  const periodLabel =
    rangeMode === 'custom'
      ? reportPeriodLabel || `${fromDate} to ${toDate}`
      : reportPeriodLabel || formatMonthLabel(month);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedAuditSearch(auditSearch.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [auditSearch]);

  const loadReports = useCallback(async () => {
    if (rangeMode === 'custom' && (!fromDate || !toDate || fromDate > toDate)) {
      setReportError('Select a valid custom date range (From Date must be on or before To Date).');
      return;
    }
    setReportError(null);
    const params = new URLSearchParams();
    if (rangeMode === 'custom') {
      params.set('from', fromDate);
      params.set('to', toDate);
    } else {
      params.set('month', month);
    }
    try {
      const repRes = await apiRequest<{
        period_label: string;
        period_meta?: PeriodMeta;
        half_day_rules?: HalfDayRules;
        summary: ReportRow[];
        sessions: ReportSessionRow[];
        exceptions: ReportExceptionRow[];
        shared_devices: SharedDeviceRow[];
      }>(`/api/admin/reports?${params.toString()}`);
      setReportPeriodLabel(repRes.period_label);
      setPeriodMeta(repRes.period_meta ?? null);
      setHalfDayRules(
        repRes.half_day_rules ?? { enabled: false, half_day_hours: 4, full_day_hours: 8 }
      );
      setSummary(repRes.summary);
      setSessions(repRes.sessions || []);
      setExceptions(repRes.exceptions || []);
      setSharedDevices(repRes.shared_devices);
    } catch (err) {
      setReportError(err instanceof ApiError ? err.message : 'Failed to load attendance report');
    }
  }, [rangeMode, month, fromDate, toDate]);

  const loadAuditLogs = useCallback(async () => {
    const params = new URLSearchParams();
    if (auditEmpFilter !== 'all') params.set('employee_id', auditEmpFilter);
    if (auditCategoryFilter !== 'all') params.set('category', auditCategoryFilter);
    if (debouncedAuditSearch) params.set('q', debouncedAuditSearch);
    const qs = params.toString();
    const audRes = await apiRequest<{ logs: TenantAuditRow[] }>(
      `/api/admin/audit${qs ? `?${qs}` : ''}`
    );
    setAuditLogs(audRes.logs);
  }, [auditEmpFilter, auditCategoryFilter, debouncedAuditSearch]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  useEffect(() => {
    loadAuditLogs().catch(() => {});
  }, [loadAuditLogs]);

  const filteredSummary = summary.filter((r) => {
    if (reportEmpFilter !== 'all' && r.employee_id !== reportEmpFilter) return false;
    return matchesSearchQuery(reportSearch, [r.name, r.emp_code]);
  });
  const matchedEmpCodes = new Set(filteredSummary.map((r) => r.emp_code));
  const filteredSessions = sessions.filter((s) => matchedEmpCodes.has(s.emp_code));
  const filteredExceptions = exceptions.filter((ex) => matchedEmpCodes.has(ex.emp_code));

  const totalFilteredMs = filteredSummary.reduce((sum, r) => sum + (r.total_duration_ms || 0), 0);
  const totalCompletedDays = filteredSummary.reduce((sum, r) => sum + (r.completed_days || 0), 0);
  const workingDaysInDuration = periodMeta
    ? periodMeta.elapsed_working_days > 0
      ? periodMeta.elapsed_working_days
      : periodMeta.elapsed_calendar_days
    : 0;
  const teamAvgWorkedDay =
    totalCompletedDays > 0
      ? formatDurationMs(Math.round(totalFilteredMs / totalCompletedDays))
      : '0h 00m';
  const teamAvgPeriodDay =
    filteredSummary.length > 0 && workingDaysInDuration > 0
      ? formatDurationMs(Math.round(totalFilteredMs / (filteredSummary.length * workingDaysInDuration)))
      : '0h 00m';

  const hasEmployeeFilter = reportEmpFilter !== 'all' || Boolean(reportSearch.trim());
  const exportEmpPrefix =
    hasEmployeeFilter && filteredSummary.length === 1 ? `${filteredSummary[0].emp_code}-` : '';
  const filePeriodSlug =
    rangeMode === 'custom' ? `${fromDate}_to_${toDate}` : formatMonthLabel(month);

  const handleClearAudit = async () => {
    if (
      !window.confirm(
        'Clear all Admin & Security Audit Log entries for your organization? This cannot be undone.'
      )
    ) {
      return;
    }
    setClearingAudit(true);
    try {
      await apiRequest('/api/admin/audit', { method: 'DELETE' });
      setAuditLogs([]);
    } finally {
      setClearingAudit(false);
    }
  };

  const handleExportExcel = async () => {
    setExporting('excel');
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.utils.book_new();
      const hasLeaveSummary = filteredSummary.some((r) => (r.leave_days ?? 0) > 0);

      const summarySheetData = filteredSummary.map((r) => ({
        'Emp Code': r.emp_code,
        'Employee Name': r.name,
        Period: periodLabel,
        'Present Days': r.present_days,
        ...(hasLeaveSummary ? { 'Leave Days': r.leave_days ?? 0 } : {}),
        ...(halfDayRules.enabled
          ? {
              'Full Days': r.full_days ?? 0,
              'Half Days': r.half_days ?? 0,
              Short: r.short_days ?? 0,
              'Payable Days': r.payable_days ?? 0,
            }
          : {}),
        'Total Duration': r.total_duration,
        'Avg / Worked Day': r.avg_duration_worked,
        'Avg / Working Day': r.avg_duration_period,
        'In Count': r.in_count,
        'Out Count': r.out_count,
        Late: r.late_count,
        'Missed Out': r.missed_out_count,
        Pending: r.pending_count,
        Rejected: r.rejected_count,
        Manual: r.manual_count,
      }));
      const wsSummary = XLSX.utils.json_to_sheet(
        summarySheetData.length > 0
          ? summarySheetData
          : [{ Info: `No summary records for ${periodLabel}` }]
      );
      autoFitSheetColumns(wsSummary);
      XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

      const sessionSheetData = filteredSessions.map((s) => ({
        'Emp Code': s.emp_code,
        'Employee Name': s.employee_name,
        Date: s.date,
        'In Time': s.in_time,
        'Out Time': s.out_time,
        Duration: s.duration,
        ...(halfDayRules.enabled ? { 'Day Type': s.day_type ?? 'Short' } : {}),
        Status: s.status,
        'In Location': s.in_location,
        'Out Location': s.out_location,
        'In Dist (m)': s.in_distance_m ?? '',
        'Out Dist (m)': s.out_distance_m ?? '',
        'In Match Score': s.in_match_score ?? '',
        'Out Match Score': s.out_match_score ?? '',
        'In New Device': s.in_new_device,
        'Out New Device': s.out_new_device,
        'Manual Entry': s.manual_entry,
        Flags: s.flags,
      }));
      const wsSessions = XLSX.utils.json_to_sheet(
        sessionSheetData.length > 0
          ? sessionSheetData
          : [{ Info: `No punch sessions recorded for ${periodLabel}` }]
      );
      autoFitSheetColumns(wsSessions);
      XLSX.utils.book_append_sheet(wb, wsSessions, 'Punch Sessions');

      const exceptionSheetData = filteredExceptions.map((ex) => ({
        'Emp Code': ex.emp_code,
        'Employee Name': ex.employee_name,
        Date: ex.date,
        Time: ex.time,
        Type: ex.type.toUpperCase(),
        Status: ex.status,
        Reason: ex.reason,
        Location: ex.location_name,
        'Distance (m)': ex.distance_m ?? '',
        'Match Score': ex.match_score ?? '',
        'New Device': ex.new_device,
        'Manual Entry': ex.manual_entry,
        Flags: ex.flags,
      }));
      const wsExceptions = XLSX.utils.json_to_sheet(
        exceptionSheetData.length > 0
          ? exceptionSheetData
          : [{ Info: `No pending or rejected punches for ${periodLabel}` }]
      );
      autoFitSheetColumns(wsExceptions);
      XLSX.utils.book_append_sheet(wb, wsExceptions, 'Rejected & Pending');

      XLSX.writeFile(wb, `attendance-${exportEmpPrefix}${filePeriodSlug}.xlsx`);
    } finally {
      setExporting(null);
    }
  };

  const handleExportPdf = async () => {
    setExporting('pdf');
    try {
      const { jsPDF } = await import('jspdf');
      const autoTableModule = await import('jspdf-autotable');
      const autoTable = autoTableModule.default;
      const hasLeaveSummary = filteredSummary.some((r) => (r.leave_days ?? 0) > 0);

      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const [logoDataUrl, tenantLogo] = await Promise.all([
        loadTrustWorkLogoDataUrl(),
        loadTenantLogoForPdf(tenantLogoUrl ? resolveFileUrl(tenantLogoUrl) : null),
      ]);
      const filterTitleSuffix =
        hasEmployeeFilter && filteredSummary.length === 1
          ? ` — ${filteredSummary[0].name} (${filteredSummary[0].emp_code})`
          : '';
      const durationInfo = periodMeta
        ? ` | Till ${formatYmdForUi(periodMeta.effective_end_date, timezone)} (${workingDaysInDuration} working / ${periodMeta.elapsed_calendar_days} days)`
        : '';
      const halfDayNote = halfDayRules.enabled
        ? ` | Half ≥ ${halfDayRules.half_day_hours}h, Full ≥ ${halfDayRules.full_day_hours}h`
        : '';
      const startY = addCompanyPdfHeader(doc, {
        companyName: tenantName,
        reportTitle: `Attendance Report (${periodLabel})${filterTitleSuffix}`,
        metaLine: `Timezone: ${timezone}${durationInfo}${halfDayNote} | Generated: ${formatDateTimeDDMMYYYY12Hr(
          new Date().toISOString(),
          timezone
        )}`,
        address: tenantAddress,
        gstNumber: tenantGst,
        tenantLogo,
      });

      autoTable(doc, {
        startY,
        margin: { top: 36, bottom: 52 },
        head: [[
          'Code',
          'Employee',
          'Days',
          ...(hasLeaveSummary ? ['Leave'] : []),
          ...(halfDayRules.enabled ? ['Full', 'Half', 'Short', 'Payable'] : []),
          'Total',
          'Avg / Work',
          'Avg / Day',
          'In / Out',
          'Late',
          'Missed Out',
          'Pending',
          'Rejected',
          'Manual',
        ]],
        body: filteredSummary.map((r) => [
          r.emp_code,
          r.name,
          String(r.present_days),
          ...(hasLeaveSummary ? [String(r.leave_days ?? 0)] : []),
          ...(halfDayRules.enabled
            ? [
                String(r.full_days ?? 0),
                String(r.half_days ?? 0),
                String(r.short_days ?? 0),
                String(r.payable_days ?? 0),
              ]
            : []),
          r.total_duration,
          r.avg_duration_worked,
          r.avg_duration_period,
          `${r.in_count} / ${r.out_count}`,
          String(r.late_count),
          String(r.missed_out_count),
          String(r.pending_count),
          String(r.rejected_count),
          String(r.manual_count),
        ]),
        styles: { fontSize: 7 },
        headStyles: { fillColor: [37, 99, 235] },
      });

      const getFinalY = () =>
        (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 140;

      if (filteredSessions.length > 0) {
        const y = getFinalY();
        doc.setFontSize(11);
        doc.text(`Punch Sessions (${periodLabel})`, 40, y + 24);
        autoTable(doc, {
          startY: y + 32,
          margin: { top: 36, bottom: 52 },
          head: [[
            'Code',
            'Employee',
            'Date',
            'In Time',
            'Out Time',
            'Duration',
            ...(halfDayRules.enabled ? ['Day Type'] : []),
            'In Loc / Out Loc',
            'Dist (In/Out)',
            'Score (In/Out)',
            'New Dev',
            'Flags',
          ]],
          body: filteredSessions.map((s) => [
            s.emp_code,
            s.employee_name,
            s.date,
            s.in_time,
            s.out_time,
            s.duration,
            ...(halfDayRules.enabled ? [s.day_type ?? 'Short'] : []),
            `${s.in_location} / ${s.out_location}`,
            `${s.in_distance_m !== null ? `${s.in_distance_m}m` : '—'} / ${
              s.out_distance_m !== null ? `${s.out_distance_m}m` : '—'
            }`,
            `${s.in_match_score ?? '—'} / ${s.out_match_score ?? '—'}`,
            `${s.in_new_device} / ${s.out_new_device}`,
            s.flags || '—',
          ]),
          styles: { fontSize: 7 },
          headStyles: { fillColor: [15, 23, 42] },
        });
      }

      if (filteredExceptions.length > 0) {
        const y = getFinalY();
        doc.setFontSize(11);
        doc.text(`Rejected & Pending Punches (${periodLabel})`, 40, y + 24);
        autoTable(doc, {
          startY: y + 32,
          margin: { top: 36, bottom: 52 },
          head: [[
            'Code',
            'Employee',
            'Date',
            'Time',
            'Type',
            'Status',
            'Location',
            'Dist (m)',
            'Score',
            'New Dev',
            'Reason / Flags',
          ]],
          body: filteredExceptions.map((ex) => [
            ex.emp_code,
            ex.employee_name,
            ex.date,
            ex.time,
            ex.type.toUpperCase(),
            ex.status,
            ex.location_name || '—',
            ex.distance_m !== null ? `${ex.distance_m}m` : '—',
            ex.match_score !== null ? String(ex.match_score) : '—',
            ex.new_device,
            [ex.reason, ex.flags].filter(Boolean).join(' · ') || '—',
          ]),
          styles: { fontSize: 7 },
          headStyles: { fillColor: [185, 28, 28] },
        });
      }

      addTrustWorkPdfFooter(doc, logoDataUrl, tenantName);
      doc.save(`attendance-${exportEmpPrefix}${filePeriodSlug}.pdf`);
    } finally {
      setExporting(null);
    }
  };

  const csvParams = new URLSearchParams();
  if (rangeMode === 'custom') {
    csvParams.set('from', fromDate);
    csvParams.set('to', toDate);
  } else {
    csvParams.set('month', month);
  }
  if (reportEmpFilter !== 'all') csvParams.set('employee_id', reportEmpFilter);
  if (reportSearch.trim()) csvParams.set('q', reportSearch.trim());
  csvParams.set('format', 'csv');
  const exportCsvUrl = `${getApiBase()}/api/admin/reports?${csvParams.toString()}`;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm font-bold text-slate-900">
              Attendance Report &middot;{' '}
              <span className="rounded-lg bg-blue-50 px-2 py-0.5 font-mono text-xs text-blue-700">
                {periodLabel}
              </span>
            </h3>

            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setRangeMode('month')}
                className={`rounded-lg px-2.5 py-1 transition ${
                  rangeMode === 'month'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Monthly
              </button>
              <button
                type="button"
                onClick={() => setRangeMode('custom')}
                className={`rounded-lg px-2.5 py-1 transition ${
                  rangeMode === 'custom'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Custom Range
              </button>
            </div>

            {rangeMode === 'month' ? (
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Month"
                  value={monthNumStr}
                  onChange={(e) => setMonth(`${yearStr}-${e.target.value}`)}
                  className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700"
                >
                  {MONTH_ABBR.map((abbr, idx) => {
                    const val = String(idx + 1).padStart(2, '0');
                    return (
                      <option key={abbr} value={val}>
                        {abbr}
                      </option>
                    );
                  })}
                </select>
                <select
                  aria-label="Year"
                  value={yearStr}
                  onChange={(e) => setMonth(`${e.target.value}-${monthNumStr}`)}
                  className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700"
                >
                  {years.map((y) => (
                    <option key={y} value={String(y)}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <input
                  type="date"
                  aria-label="From date"
                  value={fromDate}
                  max={todayLocal}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="date"
                  aria-label="To date"
                  value={toDate}
                  min={fromDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700"
                />
              </div>
            )}
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <CompactSearchInput
                value={reportSearch}
                onChange={setReportSearch}
                placeholder="Search name / code..."
                ariaLabel="Search attendance report employees"
                className="min-w-0 flex-1 sm:w-44 sm:flex-none"
              />
              <select
                aria-label="Filter report by employee"
                value={reportEmpFilter}
                onChange={(e) => setReportEmpFilter(e.target.value)}
                className="min-w-0 flex-1 truncate rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 sm:w-44 sm:flex-none"
              >
                <option value="all">All Employees</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name} ({emp.emp_code})
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={exporting !== null || Boolean(reportError)}
              onClick={handleExportExcel}
              title="Export Excel"
              aria-label="Export Excel"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 sm:px-3"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span className="hidden sm:inline">
                {exporting === 'excel' ? 'Exporting...' : 'Export Excel'}
              </span>
            </button>
            <button
              type="button"
              disabled={exporting !== null || Boolean(reportError)}
              onClick={handleExportPdf}
              title="Export PDF"
              aria-label="Export PDF"
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60 sm:px-3"
            >
              <FileText className="h-4 w-4" />
              <span className="hidden sm:inline">
                {exporting === 'pdf' ? 'Exporting...' : 'Export PDF'}
              </span>
            </button>
            <a
              href={exportCsvUrl}
              title="Download CSV"
              aria-label="Download CSV"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:px-3"
            >
              <Download className="h-4 w-4" />
              <span className="hidden sm:inline">CSV</span>
            </a>
          </div>
        </div>

        {reportError && (
          <div className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {reportError}
          </div>
        )}

        {periodMeta && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2 text-xs text-slate-600">
            <div>
              <span className="font-semibold text-slate-800">Duration:</span>{' '}
              {formatYmdForUi(periodMeta.start_date, timezone)} –{' '}
              {formatYmdForUi(periodMeta.effective_end_date, timezone)}
              {periodMeta.is_partial_period && (
                <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                  Till Today
                </span>
              )}{' '}
              <span className="text-slate-500">
                ({workingDaysInDuration} working days / {periodMeta.elapsed_calendar_days} days
                elapsed)
              </span>
              {halfDayRules.enabled && (
                <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                  Half &ge; {halfDayRules.half_day_hours}h &middot; Full &ge;{' '}
                  {halfDayRules.full_day_hours}h
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Employees: <strong className="text-slate-900">{filteredSummary.length}</strong>
              </span>
              <span>
                Total Worked:{' '}
                <strong className="text-slate-900">
                  {totalFilteredMs > 0 ? formatDurationMs(totalFilteredMs) : '0h 00m'}
                </strong>
              </span>
              <span>
                Avg / Worked Day: <strong className="text-blue-700">{teamAvgWorkedDay}</strong>
              </span>
              <span>
                Avg / Working Day: <strong className="text-emerald-700">{teamAvgPeriodDay}</strong>
              </span>
            </div>
          </div>
        )}

        {(() => {
          const hasLeaveSummary = filteredSummary.some((r) => (r.leave_days ?? 0) > 0);
          return (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Employee</th>
                    <th className="px-3 py-2.5">Present Days</th>
                    {hasLeaveSummary && <th className="px-3 py-2.5 text-teal-700">Leave Days</th>}
                    {halfDayRules.enabled && (
                      <>
                        <th className="px-3 py-2.5">Full</th>
                        <th className="px-3 py-2.5">Half</th>
                        <th className="px-3 py-2.5">Short</th>
                        <th
                          className="px-3 py-2.5"
                          title="Full Days (1.0) + Half Days (0.5)"
                        >
                          Payable Days
                        </th>
                      </>
                    )}
                    <th className="px-3 py-2.5">Total Duration</th>
                    <th className="px-3 py-2.5" title="Total duration divided by days worked">
                      Avg / Worked Day
                    </th>
                    <th
                      className="px-3 py-2.5"
                      title="Total duration divided by working days elapsed in the selected duration"
                    >
                      Avg / Working Day
                    </th>
                    <th className="px-3 py-2.5">In / Out</th>
                    <th className="px-3 py-2.5">Late</th>
                    <th className="px-3 py-2.5">Missed Out</th>
                    <th className="px-3 py-2.5">Pending</th>
                    <th className="px-3 py-2.5">Rejected</th>
                    <th className="px-3 py-2.5">Manual</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSummary.map((r) => (
                    <tr key={r.employee_id}>
                      <td className="px-3 py-2.5 font-semibold">
                        {r.name}{' '}
                        <span className="font-mono text-[11px] font-normal text-slate-500">
                          ({r.emp_code})
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-bold">{r.present_days}</td>
                      {hasLeaveSummary && (
                        <td className="px-3 py-2.5 font-semibold text-teal-700">
                          {r.leave_days ?? 0}
                        </td>
                      )}
                      {halfDayRules.enabled && (
                        <>
                          <td className="px-3 py-2.5 font-semibold text-emerald-700">
                            {r.full_days ?? 0}
                          </td>
                          <td className="px-3 py-2.5 font-semibold text-amber-700">
                            {r.half_days ?? 0}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600">{r.short_days ?? 0}</td>
                          <td className="px-3 py-2.5 font-bold text-indigo-700">
                            {r.payable_days ?? 0}
                          </td>
                        </>
                      )}
                      <td className="px-3 py-2.5 font-semibold text-slate-800">{r.total_duration}</td>
                      <td className="px-3 py-2.5 font-semibold text-blue-700">
                        {r.avg_duration_worked}
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-emerald-700">
                        {r.avg_duration_period}
                      </td>
                      <td className="px-3 py-2.5">
                        {r.in_count} / {r.out_count}
                      </td>
                      <td className="px-3 py-2.5 text-amber-700">{r.late_count}</td>
                      <td className="px-3 py-2.5 text-red-700">{r.missed_out_count}</td>
                      <td className="px-3 py-2.5">{r.pending_count}</td>
                      <td className="px-3 py-2.5 text-red-600">{r.rejected_count}</td>
                      <td className="px-3 py-2.5 text-blue-700">{r.manual_count}</td>
                    </tr>
                  ))}
                  {filteredSummary.length === 0 && (
                    <tr>
                      <td
                        colSpan={(halfDayRules.enabled ? 15 : 11) + (hasLeaveSummary ? 1 : 0)}
                        className="px-3 py-6 text-center text-slate-500"
                      >
                        No attendance records match for {periodLabel}.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          );
        })()}
      </section>

      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
          <Smartphone className="h-4 w-4 text-purple-600" />
          Shared Device IDs (Multiple Employees on Same Device ID)
        </h3>
        {sharedDevices.length > 0 ? (
          <div className="space-y-2">
            {sharedDevices.map((sd) => (
              <div
                key={sd.device_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-purple-100 bg-purple-50/50 px-3 py-2 text-xs"
              >
                <span className="font-mono font-semibold text-purple-900">{sd.device_id}</span>
                <span className="text-slate-700">
                  {sd.employee_count} employees: {sd.employees}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            No device IDs shared across multiple employees.
          </p>
        )}
      </section>

      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Activity &amp; Security Audit Log
            </h3>
            <p className="text-xs text-slate-500">
              Employee logins, logouts, punch attempts, fence/face alerts, leave actions, and admin changes
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <CompactSearchInput
                value={auditSearch}
                onChange={setAuditSearch}
                placeholder="Search audit log..."
                ariaLabel="Search audit logs"
                className="min-w-0 flex-1 sm:w-44 sm:flex-none"
              />
              <select
                aria-label="Filter audit logs by employee"
                value={auditEmpFilter}
                onChange={(e) => setAuditEmpFilter(e.target.value)}
                className="min-w-0 flex-1 truncate rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 sm:w-44 sm:flex-none"
              >
                <option value="all">All Employees</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name} ({emp.emp_code})
                  </option>
                ))}
              </select>
            </div>
            <select
              aria-label="Filter audit logs by event type"
              value={auditCategoryFilter}
              onChange={(e) => setAuditCategoryFilter(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="all">All Events</option>
              <option value="alerts">Alerts &amp; Failed Attempts</option>
              <option value="punches">Punch Activity</option>
              <option value="leaves">Leave Actions</option>
              <option value="auth">Login / Logout / PIN</option>
              <option value="admin">Admin Changes</option>
            </select>
            <button
              type="button"
              onClick={() => loadAuditLogs()}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
            <button
              type="button"
              disabled={auditLogs.length === 0 || clearingAudit}
              onClick={handleClearAudit}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
              title="Clear all audit logs"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {clearingAudit ? 'Clearing...' : 'Clear All'}
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Time</th>
                <th className="px-3 py-2">Employee / Actor</th>
                <th className="px-3 py-2">Event</th>
                <th className="px-3 py-2">Details &amp; Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.map((log) => {
                const metaTags = parseAuditMeta(log);
                return (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                      {formatDateTimeDDMMYYYY12Hr(log.created_at, timezone)}
                    </td>
                    <td className="px-3 py-2">
                      {log.employee_name ? (
                        <div>
                          <span className="font-semibold text-slate-900">{log.employee_name}</span>{' '}
                          <span className="font-mono text-[11px] text-slate-500">
                            ({log.emp_code})
                          </span>
                        </div>
                      ) : (
                        <span className="font-medium text-slate-700">
                          {log.actor_name || log.actor_type}
                        </span>
                      )}
                      <div className="text-[10px] capitalize text-slate-400">{log.actor_type}</div>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold ${auditBadgeClass(log.action)}`}
                      >
                        {log.action}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      <div>{log.reason || '—'}</div>
                      {metaTags.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {metaTags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {auditLogs.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center text-slate-500">
                    No audit log entries match the current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
