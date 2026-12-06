'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Smartphone, Trash2 } from 'lucide-react';
import {
  formatDisplayDateTime,
  formatMonthLabel,
  getLocalParts,
  MONTH_ABBR,
  type AuditLog,
} from '@attendance/shared';
import { apiRequest, getApiBase } from '@/lib/api';
import { addTrustWorkPdfFooter, loadTrustWorkLogoDataUrl } from '@/lib/pdf-branding';

interface ReportRow {
  employee_id: string;
  emp_code: string;
  name: string;
  present_days: number;
  in_count: number;
  out_count: number;
  late_count: number;
  missed_out_count: number;
  pending_count: number;
  rejected_count: number;
  manual_count: number;
}

interface ReportPunchRow {
  id: string;
  emp_code: string;
  employee_name: string;
  type: string;
  effective_local: string;
  server_time: string;
  status: string;
  source: string;
  manual_entry: string;
  flags: string;
  location_name: string;
  distance_m: number | null;
  match_score: number | null;
  new_device: string;
  reason: string;
}

interface SharedDeviceRow {
  device_id: string;
  employee_count: number;
  employees: string;
}

export function ReportsAuditTab({
  timezone,
  tenantName,
}: {
  timezone: string;
  tenantName: string;
}) {
  const [month, setMonth] = useState(() =>
    getLocalParts(new Date().toISOString(), timezone).dateStr.slice(0, 7)
  );
  const [summary, setSummary] = useState<ReportRow[]>([]);
  const [punches, setPunches] = useState<ReportPunchRow[]>([]);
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
        punches: ReportPunchRow[];
        shared_devices: SharedDeviceRow[];
      }>(`/api/admin/reports?month=${encodeURIComponent(month)}`),
      apiRequest<{ logs: Array<AuditLog & { employee_name?: string; emp_code?: string }> }>(
        '/api/admin/audit'
      ),
    ]);
    setSummary(repRes.summary);
    setPunches(repRes.punches || []);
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

      const punchSheetData = punches.map((p) => ({
        'Emp Code': p.emp_code,
        'Employee Name': p.employee_name,
        Type: p.type.toUpperCase(),
        'Effective Time': p.effective_local,
        Status: p.status,
        Source: p.source,
        'Manual Entry': p.manual_entry,
        Flags: p.flags,
        Location: p.location_name,
        'Distance (m)': p.distance_m ?? '',
        'Match Score': p.match_score ?? '',
        'New Device': p.new_device,
        Reason: p.reason,
      }));
      const wsPunches = XLSX.utils.json_to_sheet(
        punchSheetData.length > 0
          ? punchSheetData
          : [{ Info: `No punches recorded for ${periodLabel}` }]
      );
      XLSX.utils.book_append_sheet(wb, wsPunches, 'Punch Details');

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
      const logoDataUrl = await loadTrustWorkLogoDataUrl();
      doc.setFontSize(14);
      doc.text(`${tenantName} — Attendance Report (${periodLabel})`, 40, 40);
      doc.setFontSize(9);
      doc.text(`Timezone: ${timezone} | Generated: ${formatDisplayDateTime(new Date().toISOString(), timezone)}`, 40, 56);

      autoTable(doc, {
        startY: 70,
        margin: { bottom: 52 },
        head: [[
          'Code',
          'Employee',
          'Present Days',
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

      const finalY =
        (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 140;

      if (punches.length > 0) {
        doc.setFontSize(11);
        doc.text(`Detailed Punches (${periodLabel})`, 40, finalY + 24);
        autoTable(doc, {
          startY: finalY + 32,
          margin: { bottom: 52 },
          head: [[
            'Code',
            'Employee',
            'Type',
            'Time',
            'Status',
            'Location',
            'Manual',
            'Flags / Reason',
          ]],
          body: punches.map((p) => [
            p.emp_code,
            p.employee_name,
            p.type.toUpperCase(),
            p.effective_local,
            p.status,
            p.location_name || '—',
            p.manual_entry,
            [p.flags, p.reason].filter(Boolean).join(' · ') || '—',
          ]),
          styles: { fontSize: 7.5 },
          headStyles: { fillColor: [15, 23, 42] },
        });
      }

      addTrustWorkPdfFooter(doc, logoDataUrl);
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
                <th className="px-3 py-2.5">In / Out</th>
                <th className="px-3 py-2.5">Late</th>
                <th className="px-3 py-2.5">Missed Out</th>
                <th className="px-3 py-2.5">Pending</th>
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
                  <td className="px-3 py-2.5">
                    {r.in_count} / {r.out_count}
                  </td>
                  <td className="px-3 py-2.5 text-amber-700">{r.late_count}</td>
                  <td className="px-3 py-2.5 text-red-700">{r.missed_out_count}</td>
                  <td className="px-3 py-2.5">{r.pending_count}</td>
                  <td className="px-3 py-2.5 text-blue-700">{r.manual_count}</td>
                </tr>
              ))}
              {summary.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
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
                    {formatDisplayDateTime(log.created_at, timezone)}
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
