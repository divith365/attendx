'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, FileSpreadsheet, FileText, RefreshCw, Smartphone, Trash2 } from 'lucide-react';
import {
  formatDateTimeDDMMYYYY12Hr,
  formatMonthLabel,
  getLocalParts,
  MONTH_ABBR,
  type AuditLog,
  type Employee,
} from '@attendance/shared';
import { apiRequest, getApiBase, resolveFileUrl } from '@/lib/api';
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
  in_count: number;
  out_count: number;
  total_duration: string;
  late_count: number;
  missed_out_count: number;
  pending_count: number;
  rejected_count: number;
  manual_count: number;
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
  if (action === 'punch_rejected' || action === 'employee_login_failed') {
    return 'bg-red-100 text-red-700';
  }
  if (action === 'punch_pending') {
    return 'bg-amber-100 text-amber-800';
  }
  if (action === 'punch_accepted' || action === 'employee_login_success') {
    return 'bg-emerald-100 text-emerald-700';
  }
  if (action === 'employee_logout' || action === 'change_pin') {
    return 'bg-blue-50 text-blue-700';
  }
  return 'bg-slate-100 text-slate-700';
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
  const [month, setMonth] = useState(() =>
    getLocalParts(new Date().toISOString(), timezone).dateStr.slice(0, 7)
  );
  const [summary, setSummary] = useState<ReportRow[]>([]);
  const [sessions, setSessions] = useState<ReportSessionRow[]>([]);
  const [exceptions, setExceptions] = useState<ReportExceptionRow[]>([]);
  const [sharedDevices, setSharedDevices] = useState<SharedDeviceRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<TenantAuditRow[]>([]);
  const [auditEmpFilter, setAuditEmpFilter] = useState<string>('all');
  const [auditCategoryFilter, setAuditCategoryFilter] = useState<string>('all');
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [clearingAudit, setClearingAudit] = useState(false);

  const [yearStr, monthNumStr] = month.split('-');
  const currentYear = Number(yearStr) || new Date().getFullYear();
  const years = Array.from({ length: 7 }, (_, i) => currentYear - 3 + i);
  const periodLabel = formatMonthLabel(month);

  const loadReports = useCallback(async () => {
    const repRes = await apiRequest<{
      summary: ReportRow[];
      sessions: ReportSessionRow[];
      exceptions: ReportExceptionRow[];
      shared_devices: SharedDeviceRow[];
    }>(`/api/admin/reports?month=${encodeURIComponent(month)}`);
    setSummary(repRes.summary);
    setSessions(repRes.sessions || []);
    setExceptions(repRes.exceptions || []);
    setSharedDevices(repRes.shared_devices);
  }, [month]);

  const loadAuditLogs = useCallback(async () => {
    const params = new URLSearchParams();
    if (auditEmpFilter !== 'all') params.set('employee_id', auditEmpFilter);
    if (auditCategoryFilter !== 'all') params.set('category', auditCategoryFilter);
    const qs = params.toString();
    const audRes = await apiRequest<{ logs: TenantAuditRow[] }>(
      `/api/admin/audit${qs ? `?${qs}` : ''}`
    );
    setAuditLogs(audRes.logs);
  }, [auditEmpFilter, auditCategoryFilter]);

  useEffect(() => {
    loadReports().catch(() => {});
  }, [loadReports]);

  useEffect(() => {
    loadAuditLogs().catch(() => {});
  }, [loadAuditLogs]);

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

      const summarySheetData = summary.map((r) => ({
        'Emp Code': r.emp_code,
        'Employee Name': r.name,
        Period: periodLabel,
        'Present Days': r.present_days,
        'Total Duration': r.total_duration,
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
      XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

      const sessionSheetData = sessions.map((s) => ({
        'Emp Code': s.emp_code,
        'Employee Name': s.employee_name,
        Date: s.date,
        'In Time': s.in_time,
        'Out Time': s.out_time,
        Duration: s.duration,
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
      XLSX.utils.book_append_sheet(wb, wsSessions, 'Punch Sessions');

      const exceptionSheetData = exceptions.map((ex) => ({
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
      XLSX.utils.book_append_sheet(wb, wsExceptions, 'Rejected & Pending');

      XLSX.writeFile(wb, `attendance-${periodLabel}.xlsx`);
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

      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const [logoDataUrl, tenantLogo] = await Promise.all([
        loadTrustWorkLogoDataUrl(),
        loadTenantLogoForPdf(tenantLogoUrl ? resolveFileUrl(tenantLogoUrl) : null),
      ]);
      const startY = addCompanyPdfHeader(doc, {
        companyName: tenantName,
        reportTitle: `Attendance Report (${periodLabel})`,
        metaLine: `Timezone: ${timezone} | Generated: ${formatDateTimeDDMMYYYY12Hr(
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
          'Total Duration',
          'In / Out',
          'Late',
          'Missed Out',
          'Pending',
          'Rejected',
          'Manual',
        ]],
        body: summary.map((r) => [
          r.emp_code,
          r.name,
          String(r.present_days),
          r.total_duration,
          `${r.in_count} / ${r.out_count}`,
          String(r.late_count),
          String(r.missed_out_count),
          String(r.pending_count),
          String(r.rejected_count),
          String(r.manual_count),
        ]),
        styles: { fontSize: 8 },
        headStyles: { fillColor: [37, 99, 235] },
      });

      const getFinalY = () =>
        (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 140;

      if (sessions.length > 0) {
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
            'In Loc / Out Loc',
            'Dist (In/Out)',
            'Score (In/Out)',
            'New Dev',
            'Flags',
          ]],
          body: sessions.map((s) => [
            s.emp_code,
            s.employee_name,
            s.date,
            s.in_time,
            s.out_time,
            s.duration,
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

      if (exceptions.length > 0) {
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
          body: exceptions.map((ex) => [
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
      doc.save(`attendance-${periodLabel}.pdf`);
    } finally {
      setExporting(null);
    }
  };

  const exportCsvUrl = `${getApiBase()}/api/admin/reports?month=${encodeURIComponent(
    month
  )}&format=csv`;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm font-bold text-slate-900">
              Monthly Attendance Report &middot;{' '}
              <span className="rounded-lg bg-blue-50 px-2 py-0.5 font-mono text-xs text-blue-700">
                {periodLabel}
              </span>
            </h3>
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
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting !== null}
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              <FileSpreadsheet className="h-4 w-4" />
              {exporting === 'excel' ? 'Exporting...' : 'Export Excel'}
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={handleExportPdf}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
            >
              <FileText className="h-4 w-4" />
              {exporting === 'pdf' ? 'Exporting...' : 'Export PDF'}
            </button>
            <a
              href={exportCsvUrl}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" /> CSV
            </a>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2.5">Employee</th>
                <th className="px-3 py-2.5">Present Days</th>
                <th className="px-3 py-2.5">Total Duration</th>
                <th className="px-3 py-2.5">In / Out</th>
                <th className="px-3 py-2.5">Late</th>
                <th className="px-3 py-2.5">Missed Out</th>
                <th className="px-3 py-2.5">Pending</th>
                <th className="px-3 py-2.5">Rejected</th>
                <th className="px-3 py-2.5">Manual</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {summary.map((r) => (
                <tr key={r.employee_id}>
                  <td className="px-3 py-2.5 font-semibold">
                    {r.name}{' '}
                    <span className="font-mono text-[11px] font-normal text-slate-500">
                      ({r.emp_code})
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-bold">{r.present_days}</td>
                  <td className="px-3 py-2.5 font-semibold text-slate-800">{r.total_duration}</td>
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
              {summary.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-6 text-center text-slate-500">
                    No attendance records for {periodLabel}.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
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
              Employee logins, logouts, punch attempts, fence/face alerts, and admin changes
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter audit logs by employee"
              value={auditEmpFilter}
              onChange={(e) => setAuditEmpFilter(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="all">All Employees</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.name} ({emp.emp_code})
                </option>
              ))}
            </select>
            <select
              aria-label="Filter audit logs by event type"
              value={auditCategoryFilter}
              onChange={(e) => setAuditCategoryFilter(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="all">All Events</option>
              <option value="alerts">Alerts &amp; Failed Attempts</option>
              <option value="punches">Punch Activity</option>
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
