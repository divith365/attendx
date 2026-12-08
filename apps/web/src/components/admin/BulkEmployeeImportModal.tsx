'use client';

import { useState } from 'react';
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import {
  computeNextEmpCode,
  DEFAULT_EMP_CODE_START,
  deriveDefaultPinFromPhone,
  normalizeTenDigitPhone,
  parseLocationsCell,
  parseShiftCell,
  parseWfhCell,
  previewEmpCodeSequence,
  type BulkLocationMode,
  type Employee,
  type Location,
  type Shift,
} from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';

const BULK_CHUNK_SIZE = 10;

interface ParsedBulkRow {
  row: number;
  emp_code: string;
  isAutoCode: boolean;
  name: string;
  phone: string;
  pin: string;
  isAutoPin: boolean;
  shift_id: string | null;
  shiftLabel: string;
  location_mode: BulkLocationMode;
  location_ids: string[];
  locationLabel: string;
  wfh_allowed: 0 | 1;
  status: 'ready' | 'skip' | 'error';
  message: string;
}

interface ImportResultSummary {
  created: Array<{ row?: number; id: string; emp_code: string; name: string; phone: string }>;
  skipped: Array<{ row?: number; emp_code?: string; name?: string; phone?: string; reason: string }>;
  errors: Array<{ row?: number; emp_code?: string; name?: string; phone?: string; error: string }>;
}

export async function downloadEmployeeImportTemplate(params: {
  tenantName: string;
  empCodeStart: string;
  shifts: Shift[];
  locations: Location[];
}) {
  const XLSX = await import('xlsx');
  const activeLocations = params.locations.filter((l) => l.active === 1);
  const seq = previewEmpCodeSequence(params.empCodeStart || DEFAULT_EMP_CODE_START, 3);

  const templateSheet = XLSX.utils.aoa_to_sheet([
    ['Emp Code', 'Name', 'Phone', 'Shift', 'Locations', 'WFH Allowed', 'Temp PIN'],
  ]);
  templateSheet['!cols'] = [
    { wch: 16 },
    { wch: 24 },
    { wch: 16 },
    { wch: 20 },
    { wch: 28 },
    { wch: 14 },
    { wch: 14 },
  ];

  const instructionRows: Array<Array<string>> = [
    [`${params.tenantName} — Bulk Employee Import Template Guide`],
    [],
    ['Column', 'Required?', 'How to Fill'],
    [
      'Emp Code',
      'Optional',
      `Leave blank to auto-increment (${seq.join(', ')}, ...), or enter your own unique code.`,
    ],
    ['Name', 'Required', 'Employee full name (at least 2 characters).'],
    [
      'Phone',
      'Required',
      '10-digit mobile number (e.g. 9876543210). Duplicate phone numbers are automatically skipped.',
    ],
    [
      'Shift',
      'Optional',
      'Enter an exact Shift name below, or leave blank / enter <no-shift> for no shift restriction.',
    ],
    [
      'Locations',
      'Optional',
      'Leave blank or enter <all location> (or ALL) to assign all active sites (or auto-assign when sites are added later). Enter NONE for no site, or comma-separated site names.',
    ],
    ['WFH Allowed', 'Optional', 'Yes or No (defaults to No).'],
    [
      'Temp PIN',
      'Optional',
      'Leave blank to auto-set the temporary PIN to the last 6 digits of the phone number, or enter a 6-digit PIN.',
    ],
    [],
    ['Example Rows (for reference only — fill your real data on the "Employees" sheet):'],
    ['Emp Code', 'Name', 'Phone', 'Shift', 'Locations', 'WFH Allowed', 'Temp PIN'],
    [
      '',
      'Aarav Sharma',
      '9876543210',
      '<no-shift>',
      '<all location>',
      'No',
      '',
    ],
    [
      'CUSTOM01',
      'Priya Patel',
      '9876543211',
      params.shifts[0]?.name || '<no-shift>',
      activeLocations.length > 0 ? activeLocations[0].name : 'NONE',
      'Yes',
      '654321',
    ],
    [],
    ['Available Shifts in Organization:'],
    ...(params.shifts.length > 0
      ? params.shifts.map((s) => [s.name, `${s.start_time} - ${s.end_time}`])
      : [['(No shifts configured — use <no-shift> or leave blank)']]),
    [],
    ['Active Locations in Organization:'],
    ...(activeLocations.length > 0
      ? activeLocations.map((l) => [l.name, `Radius ${l.radius_m}m`])
      : [['(No active locations yet — leave blank or enter <all location> to auto-assign when you add one)']]),
  ];

  const instructionsSheet = XLSX.utils.aoa_to_sheet(instructionRows);
  instructionsSheet['!cols'] = [{ wch: 24 }, { wch: 22 }, { wch: 70 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, templateSheet, 'Employees');
  XLSX.utils.book_append_sheet(wb, instructionsSheet, 'Instructions');
  XLSX.writeFile(wb, 'employee_import_template.xlsx');
}

function getCellByHeader(row: Record<string, unknown>, aliases: string[]): unknown {
  const entries = Object.entries(row);
  for (const alias of aliases) {
    const target = alias.toLowerCase();
    for (const [k, v] of entries) {
      if (k.trim().toLowerCase() === target) {
        return v;
      }
    }
  }
  return '';
}

export function BulkEmployeeImportModal({
  open,
  employees,
  shifts,
  locations,
  empCodeStart,
  tenantName,
  onClose,
  onImported,
}: {
  open: boolean;
  employees: Employee[];
  shifts: Shift[];
  locations: Location[];
  empCodeStart: string;
  tenantName: string;
  onClose: () => void;
  onImported: () => Promise<void>;
}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedRows, setParsedRows] = useState<ParsedBulkRow[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<ImportResultSummary | null>(null);

  if (!open) return null;

  const activeLocations = locations.filter((l) => l.active === 1);
  const effectiveStart = empCodeStart || DEFAULT_EMP_CODE_START;

  const resetState = () => {
    setFileName(null);
    setParsedRows([]);
    setParseError(null);
    setImporting(false);
    setProgress(null);
    setSummary(null);
  };

  const handleClose = () => {
    if (importing) return;
    resetState();
    onClose();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setParseError(null);
    setSummary(null);
    setParsedRows([]);
    setFileName(file.name);

    try {
      const XLSX = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const sheetName =
        wb.SheetNames.find((n) => n.trim().toLowerCase() === 'employees') || wb.SheetNames[0];
      if (!sheetName) {
        setParseError('The uploaded workbook contains no sheets.');
        return;
      }

      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], {
        defval: '',
        raw: true,
      });

      const existingPhoneRowMap = new Map<string, string>();
      const existingCodeRowMap = new Map<string, string>();
      const runningCodes: string[] = [];

      for (const emp of employees) {
        existingPhoneRowMap.set(emp.phone, 'already exists');
        const norm = normalizeTenDigitPhone(emp.phone);
        if (norm) existingPhoneRowMap.set(norm, 'already exists');
        existingCodeRowMap.set(emp.emp_code.toLowerCase(), 'already exists');
        runningCodes.push(emp.emp_code);
      }

      const parsed: ParsedBulkRow[] = [];

      for (let i = 0; i < rawRows.length; i++) {
        const raw = rawRows[i];
        const rowNum = i + 2; // 1-indexed spreadsheet row (header is row 1)

        const rawCode = String(
          getCellByHeader(raw, ['Emp Code', 'EmpCode', 'Employee Code', 'ID', 'Code']) ?? ''
        ).trim();
        const name = String(getCellByHeader(raw, ['Name', 'Full Name', 'Employee Name']) ?? '').trim();
        const rawPhone = getCellByHeader(raw, ['Phone', 'Mobile', 'Phone Number', 'Mobile Number']);
        const rawShift = getCellByHeader(raw, ['Shift', 'Shift Name']);
        const rawLoc = getCellByHeader(raw, ['Locations', 'Location', 'Sites', 'Site']);
        const rawWfh = getCellByHeader(raw, ['WFH Allowed', 'WFH', 'Work From Home']);
        const rawPin = getCellByHeader(raw, ['Temp PIN', 'PIN', 'Temp Password', 'Password']);

        // Skip completely empty rows
        if (
          !rawCode &&
          !name &&
          !String(rawPhone ?? '').trim() &&
          !String(rawShift ?? '').trim() &&
          !String(rawLoc ?? '').trim() &&
          !String(rawWfh ?? '').trim() &&
          !String(rawPin ?? '').trim()
        ) {
          continue;
        }

        const phoneStr = String(rawPhone ?? '').trim();
        const phone10 = normalizeTenDigitPhone(rawPhone);
        const shiftParsed = parseShiftCell(rawShift, shifts);
        const locParsed = parseLocationsCell(rawLoc, activeLocations);
        const wfhParsed = parseWfhCell(rawWfh);

        let pinStr =
          typeof rawPin === 'number' && Number.isFinite(rawPin)
            ? String(Math.trunc(rawPin))
            : String(rawPin ?? '').trim();
        const isAutoPin = !pinStr;
        if (isAutoPin && phone10) {
          pinStr = deriveDefaultPinFromPhone(phone10);
        }

        const baseRow: ParsedBulkRow = {
          row: rowNum,
          emp_code: rawCode,
          isAutoCode: !rawCode,
          name,
          phone: phone10 || phoneStr,
          pin: pinStr,
          isAutoPin,
          shift_id: shiftParsed.ok ? shiftParsed.shiftId : null,
          shiftLabel: shiftParsed.ok ? shiftParsed.label : String(rawShift ?? ''),
          location_mode: locParsed.ok ? locParsed.mode : 'all',
          location_ids: locParsed.ok ? locParsed.locationIds : [],
          locationLabel: locParsed.ok ? locParsed.label : String(rawLoc ?? ''),
          wfh_allowed: wfhParsed.ok ? wfhParsed.value : 0,
          status: 'ready',
          message: 'Ready',
        };

        if (name.length < 2) {
          parsed.push({
            ...baseRow,
            status: 'error',
            message: 'Name must be at least 2 characters',
          });
          continue;
        }

        if (!phone10) {
          parsed.push({
            ...baseRow,
            status: 'error',
            message: 'Phone must be a valid 10-digit number (e.g. 9876543210)',
          });
          continue;
        }

        const dupPhoneReason = existingPhoneRowMap.get(phone10);
        if (dupPhoneReason) {
          parsed.push({
            ...baseRow,
            phone: phone10,
            status: 'skip',
            message: `Duplicate phone (${dupPhoneReason})`,
          });
          continue;
        }

        if (!/^\d{6}$/.test(pinStr)) {
          parsed.push({
            ...baseRow,
            status: 'error',
            message: 'Temp PIN must be 6 digits (or leave blank for last 6 digits of phone)',
          });
          continue;
        }

        if (!shiftParsed.ok) {
          parsed.push({
            ...baseRow,
            status: 'error',
            message: shiftParsed.error,
          });
          continue;
        }

        if (!locParsed.ok) {
          parsed.push({
            ...baseRow,
            status: 'error',
            message: locParsed.error,
          });
          continue;
        }

        if (!wfhParsed.ok) {
          parsed.push({
            ...baseRow,
            status: 'error',
            message: wfhParsed.error,
          });
          continue;
        }

        let resolvedCode = rawCode;
        if (resolvedCode) {
          const dupCodeReason = existingCodeRowMap.get(resolvedCode.toLowerCase());
          if (dupCodeReason) {
            parsed.push({
              ...baseRow,
              status: 'skip',
              message: `Duplicate emp code (${dupCodeReason})`,
            });
            continue;
          }
        } else {
          resolvedCode = computeNextEmpCode(effectiveStart, runningCodes);
        }

        existingPhoneRowMap.set(phone10, `row ${rowNum} in sheet`);
        existingCodeRowMap.set(resolvedCode.toLowerCase(), `row ${rowNum} in sheet`);
        runningCodes.push(resolvedCode);

        parsed.push({
          ...baseRow,
          emp_code: resolvedCode,
          isAutoCode: !rawCode,
          phone: phone10,
          status: 'ready',
          message: 'Ready',
        });
      }

      if (parsed.length === 0) {
        setParseError('No employee rows found on the "Employees" sheet.');
        return;
      }

      setParsedRows(parsed);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to read Excel file');
    }
  };

  const readyRows = parsedRows.filter((r) => r.status === 'ready');
  const skippedParseRows = parsedRows.filter((r) => r.status === 'skip');
  const errorParseRows = parsedRows.filter((r) => r.status === 'error');

  const handleImport = async () => {
    if (readyRows.length === 0) return;
    setImporting(true);
    setParseError(null);
    setProgress({ done: 0, total: readyRows.length });

    const combined: ImportResultSummary = {
      created: [],
      skipped: skippedParseRows.map((r) => ({
        row: r.row,
        emp_code: r.emp_code || undefined,
        name: r.name,
        phone: r.phone,
        reason: r.message,
      })),
      errors: errorParseRows.map((r) => ({
        row: r.row,
        emp_code: r.emp_code || undefined,
        name: r.name,
        phone: r.phone,
        error: r.message,
      })),
    };

    try {
      for (let i = 0; i < readyRows.length; i += BULK_CHUNK_SIZE) {
        const chunk = readyRows.slice(i, i + BULK_CHUNK_SIZE);
        const res = await apiRequest<ImportResultSummary>('/api/admin/employees/bulk', {
          method: 'POST',
          body: JSON.stringify({
            employees: chunk.map((r) => ({
              row: r.row,
              emp_code: r.isAutoCode ? '' : r.emp_code,
              name: r.name,
              phone: r.phone,
              pin: r.isAutoPin ? '' : r.pin,
              shift_id: r.shift_id,
              location_mode: r.location_mode,
              location_ids: r.location_ids,
              wfh_allowed: r.wfh_allowed,
            })),
          }),
        });
        combined.created.push(...res.created);
        combined.skipped.push(...res.skipped);
        combined.errors.push(...res.errors);
        setProgress({ done: Math.min(i + chunk.length, readyRows.length), total: readyRows.length });
      }
      setSummary(combined);
      if (combined.created.length > 0) {
        await onImported();
      }
    } catch (err) {
      setParseError(err instanceof ApiError ? err.message : 'Bulk import failed');
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadSummary = async () => {
    if (!summary) return;
    const XLSX = await import('xlsx');
    const rows: Array<Array<string | number>> = [
      ['Row', 'Status', 'Emp Code', 'Name', 'Phone', 'Details'],
      ...summary.created.map((c) => [c.row ?? '', 'Created', c.emp_code, c.name, c.phone, 'Imported']),
      ...summary.skipped.map((s) => [
        s.row ?? '',
        'Skipped',
        s.emp_code ?? '',
        s.name ?? '',
        s.phone ?? '',
        s.reason,
      ]),
      ...summary.errors.map((e) => [
        e.row ?? '',
        'Error',
        e.emp_code ?? '',
        e.name ?? '',
        e.phone ?? '',
        e.error,
      ]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 8 }, { wch: 12 }, { wch: 14 }, { wch: 24 }, { wch: 15 }, { wch: 42 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Import Summary');
    XLSX.writeFile(wb, 'employee_import_summary.xlsx');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">Bulk Import Employees (Excel)</h3>
            <p className="text-xs text-slate-500">
              Blank Emp Codes auto-increment from <span className="font-mono">{effectiveStart}</span>.
              Blank Temp PIN uses the last 6 digits of the phone number.
            </p>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={handleClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {parseError && (
            <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}

          {!summary ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-800">
                    Step 1: Download template, fill employee rows, then upload here
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Duplicate phones (in file or existing employees) are skipped with a summary.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() =>
                      downloadEmployeeImportTemplate({
                        tenantName,
                        empCodeStart: effectiveStart,
                        shifts,
                        locations,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5 text-blue-600" />
                    Download Template
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700">
                    <Upload className="h-3.5 w-3.5" />
                    {fileName ? 'Choose Another File' : 'Upload Excel / CSV'}
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      disabled={importing}
                      onChange={handleFileChange}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {parsedRows.length > 0 && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-700">
                        File: <span className="font-mono">{fileName}</span>
                      </span>
                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-semibold text-emerald-700">
                        {readyRows.length} Ready
                      </span>
                      {skippedParseRows.length > 0 && (
                        <span className="rounded-full bg-amber-50 px-2.5 py-0.5 font-semibold text-amber-700">
                          {skippedParseRows.length} Duplicate (Will Skip)
                        </span>
                      )}
                      {errorParseRows.length > 0 && (
                        <span className="rounded-full bg-red-50 px-2.5 py-0.5 font-semibold text-red-700">
                          {errorParseRows.length} Invalid (Will Skip)
                        </span>
                      )}
                    </div>
                    {progress && (
                      <span className="font-semibold text-blue-700">
                        Importing {progress.done} / {progress.total}...
                      </span>
                    )}
                  </div>

                  <div className="max-h-80 overflow-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">Emp Code</th>
                          <th className="px-3 py-2">Name</th>
                          <th className="px-3 py-2">Phone</th>
                          <th className="px-3 py-2">Shift</th>
                          <th className="px-3 py-2">Locations</th>
                          <th className="px-3 py-2">Temp PIN</th>
                          <th className="px-3 py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {parsedRows.map((r) => (
                          <tr
                            key={`${r.row}-${r.phone}-${r.emp_code}`}
                            className={
                              r.status === 'ready'
                                ? 'bg-white'
                                : r.status === 'skip'
                                  ? 'bg-amber-50/60'
                                  : 'bg-red-50/60'
                            }
                          >
                            <td className="px-3 py-2 font-mono text-slate-500">{r.row}</td>
                            <td className="px-3 py-2 font-mono">
                              {r.emp_code || '—'}
                              {r.isAutoCode && r.status === 'ready' && (
                                <span className="ml-1 rounded bg-blue-50 px-1 py-0.5 text-[10px] font-sans font-semibold text-blue-700">
                                  Auto
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 font-medium text-slate-900">{r.name || '—'}</td>
                            <td className="px-3 py-2 font-mono">{r.phone || '—'}</td>
                            <td className="px-3 py-2">{r.shiftLabel}</td>
                            <td className="px-3 py-2">{r.locationLabel}</td>
                            <td className="px-3 py-2 font-mono">
                              {r.pin ? `${r.pin}${r.isAutoPin ? ' (Last 6)' : ''}` : '—'}
                            </td>
                            <td className="px-3 py-2">
                              {r.status === 'ready' ? (
                                <span className="font-semibold text-emerald-700">Ready</span>
                              ) : r.status === 'skip' ? (
                                <span className="font-semibold text-amber-700">{r.message}</span>
                              ) : (
                                <span className="font-semibold text-red-700">{r.message}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                  <div>
                    <p className="text-sm font-bold text-slate-900">Bulk Import Complete</p>
                    <p className="text-xs text-slate-600">
                      <strong>{summary.created.length}</strong> added &middot;{' '}
                      <strong>{summary.skipped.length}</strong> skipped (duplicates) &middot;{' '}
                      <strong>{summary.errors.length}</strong> invalid
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadSummary}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Download Summary (.xlsx)
                </button>
              </div>

              {(summary.skipped.length > 0 || summary.errors.length > 0) && (
                <div className="max-h-72 overflow-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Row</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Name</th>
                        <th className="px-3 py-2">Phone</th>
                        <th className="px-3 py-2">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {summary.skipped.map((s, idx) => (
                        <tr key={`skip-${idx}`} className="bg-amber-50/50">
                          <td className="px-3 py-2 font-mono">{s.row ?? '—'}</td>
                          <td className="px-3 py-2 font-semibold text-amber-700">Skipped</td>
                          <td className="px-3 py-2">{s.name || '—'}</td>
                          <td className="px-3 py-2 font-mono">{s.phone || '—'}</td>
                          <td className="px-3 py-2 text-amber-800">{s.reason}</td>
                        </tr>
                      ))}
                      {summary.errors.map((e, idx) => (
                        <tr key={`err-${idx}`} className="bg-red-50/50">
                          <td className="px-3 py-2 font-mono">{e.row ?? '—'}</td>
                          <td className="px-3 py-2 font-semibold text-red-700">Error</td>
                          <td className="px-3 py-2">{e.name || '—'}</td>
                          <td className="px-3 py-2 font-mono">{e.phone || '—'}</td>
                          <td className="px-3 py-2 text-red-800">{e.error}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-6 py-4">
          {!summary ? (
            <>
              <button
                type="button"
                disabled={importing}
                onClick={handleClose}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={importing || readyRows.length === 0}
                onClick={handleImport}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {importing
                  ? `Importing ${progress?.done ?? 0}/${progress?.total ?? readyRows.length}...`
                  : `Import ${readyRows.length} Employee${readyRows.length === 1 ? '' : 's'}`}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleClose}
              className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
