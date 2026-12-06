'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Smartphone, Trash2 } from 'lucide-react';
import {
  formatDateTimeDDMMYYYY12Hr,
  formatMonthLabel,
  getLocalParts,
  MONTH_ABBR,
  type AuditLog,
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

export function ReportsAuditTab({
  timezone,
  tenantName,
  tenantAddress,
  tenantGst,
  tenantLogoUrl,
}: {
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
  const [auditLogs, setAuditLogs] = useState<
    Array<AuditLog & { employee_name?: string; emp_code?: string }>
  >([]);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [clearingAudit, setClearingAudit] = useState(false);

  const [yearStr, monthNumStr] = month.split('-');
  const currentYear = Number(yearStr) || new Date().getFullYear();
  const years = Array.from({ length: 7 }, (_, i) => currentYear - 3 + i);
  const periodLabel = formatMonthLabel(month);

  const loadReports = useCallback(async () => {
    const [repRes, audRes] = await Promise.all([
      apiRequest<{
        summary: ReportRow[];
        sessions: ReportSessionRow[];
        exceptions: ReportExceptionRow[];
        shared_devices: SharedDeviceRow[];
      }>(`/api/admin/reports?month=${encodeURIComponent(month)}`),
      apiRequest<{ logs: Array<AuditLog & { employee_name?: string; emp_code?: string }> }>(
        '/api/admin/audit'
      ),
    ]);
    setSummary(repRes.summary);
    setSessions(repRes.sessions || []);
    setExceptions(repRes.exceptions || []);
    setSharedDevices(repRes.shared_devices);
    setAuditLogs(audRes.logs);
  }, [month]);

  useEffect(() => {
    loadReports().catch(() => {});
  }, [loadReports]);

  const handleClearAudit = async () => {
    if (
      !window.confirm(
        'Clear all Admin & System Audit Log entries for your organization? This cannot be undone.'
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
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">Admin &amp; System Audit Log</h3>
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
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Time</th>
                <th className="px-3 py-2">Actor</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2">Employee</th>
                <th className="px-3 py-2">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                    {formatDateTimeDDMMYYYY12Hr(log.created_at, timezone)}
                  </td>
                  <td className="px-3 py-2">{log.actor_type}</td>
                  <td className="px-3 py-2 font-mono">{log.action}</td>
                  <td className="px-3 py-2">
                    {log.employee_name ? `${log.employee_name} (${log.emp_code})` : '—'}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{log.reason || '—'}</td>
                </tr>
              ))}
              {auditLogs.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                    No audit log entries.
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
