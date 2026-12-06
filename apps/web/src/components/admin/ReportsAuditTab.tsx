'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, Smartphone } from 'lucide-react';
import { formatDisplayDateTime, type AuditLog } from '@attendance/shared';
import { apiRequest, getApiBase } from '@/lib/api';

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

interface SharedDeviceRow {
  device_id: string;
  employee_count: number;
  employees: string;
}

export function ReportsAuditTab({ timezone }: { timezone: string }) {
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [summary, setSummary] = useState<ReportRow[]>([]);
  const [sharedDevices, setSharedDevices] = useState<SharedDeviceRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<
    Array<AuditLog & { employee_name?: string; emp_code?: string }>
  >([]);

  const loadReports = useCallback(async () => {
    const [repRes, audRes] = await Promise.all([
      apiRequest<{ summary: ReportRow[]; shared_devices: SharedDeviceRow[] }>(
        `/api/admin/reports?month=${encodeURIComponent(month)}`
      ),
      apiRequest<{ logs: Array<AuditLog & { employee_name?: string; emp_code?: string }> }>(
        '/api/admin/audit'
      ),
    ]);
    setSummary(repRes.summary);
    setSharedDevices(repRes.shared_devices);
    setAuditLogs(audRes.logs);
  }, [month]);

  useEffect(() => {
    loadReports().catch(() => {});
  }, [loadReports]);

  const exportCsvUrl = `${getApiBase()}/api/admin/reports?month=${encodeURIComponent(
    month
  )}&format=csv`;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-bold text-slate-900">Monthly Attendance Report</h3>
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
            />
          </div>
          <a
            href={exportCsvUrl}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            <Download className="h-4 w-4" /> Export CSV
          </a>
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
                    No attendance records for this month.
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
        <h3 className="mb-3 text-sm font-bold text-slate-900">Admin &amp; System Audit Log</h3>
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
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
