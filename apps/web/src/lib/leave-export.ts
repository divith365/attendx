import type {
  EmployeeLeaveBalanceSummary,
  LeavePolicy,
  LeaveRequest,
  MandatoryHoliday,
} from '@attendance/shared';
import {
  formatDateTimeDDMMYYYY12Hr,
  formatIsoDateToDDMMYYYY,
  formatLeaveDays,
  formatMonthLabel,
  getLocalDayOfWeek,
  LEAVE_TYPE_LABELS,
  LEAVE_TYPE_SHORT,
} from '@attendance/shared';
import { resolveFileUrl } from './api';
import { autoFitSheetColumns } from './excel';
import {
  addCompanyPdfHeader,
  addTrustWorkPdfFooter,
  loadTenantLogoForPdf,
  loadTrustWorkLogoDataUrl,
} from './pdf-branding';

const WEEKDAY_FULL = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export interface LeaveExportBrand {
  tenantName: string;
  tenantAddress?: string | null;
  tenantGst?: string | null;
  tenantLogoUrl?: string | null;
}

function formatCreditRule(
  mode: 'annual' | 'monthly',
  annualQuota: number,
  monthlyCredit: number
): string {
  return mode === 'monthly'
    ? `Monthly Auto-Credit (+${formatLeaveDays(monthlyCredit)} day(s) on 1st of month)`
    : `Annual Quota (${formatLeaveDays(annualQuota)} day(s) / year)`;
}

function toSafeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'company';
}

/** Exports Leave Policy and/or Mandatory Holidays & Weekly Off as a print-ready branded PDF. */
export async function exportLeavePolicyAndHolidaysPdf(opts: {
  year: number;
  policy: LeavePolicy;
  holidays: MandatoryHoliday[];
  weeklyOffDays: number[];
  brand: LeaveExportBrand;
  includeQuotaPolicy: boolean;
  filePrefix?: string;
}): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTableModule = await import('jspdf-autotable');
  const autoTable = autoTableModule.default;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const [logoDataUrl, tenantLogo] = await Promise.all([
    loadTrustWorkLogoDataUrl(),
    loadTenantLogoForPdf(opts.brand.tenantLogoUrl ? resolveFileUrl(opts.brand.tenantLogoUrl) : null),
  ]);

  const weeklyOffLabel =
    opts.weeklyOffDays.length > 0
      ? opts.weeklyOffDays.map((d) => WEEKDAY_FULL[d] ?? String(d)).join(', ')
      : 'None';

  const startY = addCompanyPdfHeader(doc, {
    companyName: opts.brand.tenantName || 'Organization',
    reportTitle: opts.includeQuotaPolicy
      ? `Leave Policy & Mandatory Holidays (${opts.year})`
      : `Mandatory Holidays & Weekly Off (${opts.year})`,
    metaLine: `Weekly Off: ${weeklyOffLabel}  |  Mandatory Holidays: ${opts.holidays.length} / ${opts.policy.mandatory_leave_limit}`,
    address: opts.brand.tenantAddress,
    gstNumber: opts.brand.tenantGst,
    tenantLogo,
  });

  let cursorY = startY;
  const getFinalY = (): number =>
    (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? cursorY;

  if (opts.includeQuotaPolicy) {
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Leave Policy & Credit Rules', 40, cursorY);

    const policyRows: string[][] = [
      [
        LEAVE_TYPE_LABELS.el,
        formatCreditRule(
          opts.policy.el_credit_mode,
          opts.policy.el_annual_quota,
          opts.policy.el_monthly_credit
        ),
      ],
      [
        LEAVE_TYPE_LABELS.cl,
        formatCreditRule(
          opts.policy.cl_credit_mode,
          opts.policy.cl_annual_quota,
          opts.policy.cl_monthly_credit
        ),
      ],
      [
        LEAVE_TYPE_LABELS.ml,
        formatCreditRule(
          opts.policy.ml_credit_mode,
          opts.policy.ml_annual_quota,
          opts.policy.ml_monthly_credit
        ),
      ],
    ];

    if (opts.policy.menstrual_leave_enabled === 1) {
      policyRows.push([
        LEAVE_TYPE_LABELS.menstrual,
        `Women Employees — Monthly Auto-Credit (+${formatLeaveDays(opts.policy.menstrual_monthly_credit)} day(s) on 1st of month)`,
      ]);
    }

    policyRows.push(['Weekly Off Days', weeklyOffLabel]);
    policyRows.push([
      'Mandatory Holiday Limit',
      `Up to ${opts.policy.mandatory_leave_limit} company-wide paid holidays per year (${opts.holidays.length} configured for ${opts.year})`,
    ]);

    autoTable(doc, {
      startY: cursorY + 8,
      margin: { left: 40, right: 40, top: 36, bottom: 52 },
      head: [['Leave / Rule Type', 'Entitlement & Schedule']],
      body: policyRows,
      styles: { fontSize: 9, cellPadding: 6 },
      headStyles: { fillColor: [30, 64, 175] },
      columnStyles: {
        0: { cellWidth: 165, fontStyle: 'bold' },
      },
    });

    cursorY = getFinalY() + 22;
  }

  doc.setFontSize(10.5);
  doc.setTextColor(88, 28, 135);
  doc.text(`Mandatory Holidays (${opts.year})`, 40, cursorY);

  const sortedHolidays = [...opts.holidays].sort((a, b) =>
    a.holiday_date.localeCompare(b.holiday_date)
  );

  autoTable(doc, {
    startY: cursorY + 8,
    margin: { left: 40, right: 40, top: 36, bottom: 52 },
    head: [['#', 'Date', 'Day', 'Holiday / Festival Name']],
    body:
      sortedHolidays.length > 0
        ? sortedHolidays.map((h, idx) => [
            String(idx + 1),
            formatIsoDateToDDMMYYYY(h.holiday_date),
            WEEKDAY_FULL[getLocalDayOfWeek(h.holiday_date)] ?? '',
            h.name,
          ])
        : [['—', '—', '—', `No mandatory holidays configured for ${opts.year}`]],
    styles: { fontSize: 9.5, cellPadding: 6 },
    headStyles: { fillColor: [107, 33, 168] },
    alternateRowStyles: { fillColor: [250, 245, 255] },
    columnStyles: {
      0: { cellWidth: 32, halign: 'center' },
      1: { cellWidth: 92 },
      2: { cellWidth: 92 },
    },
  });

  const noteY = Math.min(getFinalY() + 18, doc.internal.pageSize.getHeight() - 56);
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    'Note: Configured weekly off days and listed mandatory holidays are automatically excluded from leave deductions.',
    40,
    noteY
  );

  addTrustWorkPdfFooter(doc, logoDataUrl, opts.brand.tenantName);
  const slug = toSafeSlug(opts.brand.tenantName);
  const prefix = opts.filePrefix || (opts.includeQuotaPolicy ? 'leave-policy-holidays' : 'mandatory-holidays');
  doc.save(`${slug}-${prefix}-${opts.year}.pdf`);
}

/** Exports filtered leave requests to Excel (.xlsx). */
export async function exportLeaveRequestsExcel(opts: {
  year: number;
  requests: LeaveRequest[];
  timezone: string;
  tenantName: string;
}): Promise<void> {
  const XLSX = await import('xlsx');
  const rows = opts.requests.map((r) => ({
    'Emp Code': r.emp_code || '',
    Employee: r.employee_name || '',
    'Leave Type': LEAVE_TYPE_SHORT[r.leave_type],
    'From Date': formatIsoDateToDDMMYYYY(r.from_date),
    'To Date': formatIsoDateToDDMMYYYY(r.to_date),
    Days: r.days_count,
    'Half Day':
      r.is_half_day === 1
        ? r.half_day_session === 'second_half'
          ? 'Second Half'
          : 'First Half'
        : 'No',
    Status: r.status.toUpperCase(),
    'Employee Comment': r.apply_comment || '',
    'Admin Comment': r.review_comment || '',
    'Reviewed By': r.reviewed_by_name || '',
    'Applied On': formatDateTimeDDMMYYYY12Hr(r.created_at, opts.timezone),
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(
    rows.length > 0 ? rows : [{ Info: `No leave requests found for ${opts.year}` }]
  );
  autoFitSheetColumns(ws);
  XLSX.utils.book_append_sheet(wb, ws, `Leave Requests ${opts.year}`);
  XLSX.writeFile(wb, `${toSafeSlug(opts.tenantName)}-leave-requests-${opts.year}.xlsx`);
}

/** Exports filtered leave requests to branded landscape PDF. */
export async function exportLeaveRequestsPdf(opts: {
  year: number;
  statusFilter: string;
  requests: LeaveRequest[];
  timezone: string;
  brand: LeaveExportBrand;
}): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTableModule = await import('jspdf-autotable');
  const autoTable = autoTableModule.default;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const [logoDataUrl, tenantLogo] = await Promise.all([
    loadTrustWorkLogoDataUrl(),
    loadTenantLogoForPdf(opts.brand.tenantLogoUrl ? resolveFileUrl(opts.brand.tenantLogoUrl) : null),
  ]);

  const statusText = opts.statusFilter === 'all' ? 'All Statuses' : opts.statusFilter.toUpperCase();
  const startY = addCompanyPdfHeader(doc, {
    companyName: opts.brand.tenantName || 'Organization',
    reportTitle: `Leave Requests Report (${opts.year})`,
    metaLine: `Filter: ${statusText}  |  Total Requests: ${opts.requests.length}`,
    address: opts.brand.tenantAddress,
    gstNumber: opts.brand.tenantGst,
    tenantLogo,
  });

  autoTable(doc, {
    startY,
    margin: { top: 36, bottom: 52 },
    head: [
      [
        'Code',
        'Employee',
        'Type',
        'From',
        'To',
        'Days',
        'Status',
        'Employee Comment',
        'Admin Comment',
        'Applied On',
      ],
    ],
    body:
      opts.requests.length > 0
        ? opts.requests.map((r) => [
            r.emp_code || '—',
            r.employee_name || '—',
            LEAVE_TYPE_SHORT[r.leave_type],
            formatIsoDateToDDMMYYYY(r.from_date),
            formatIsoDateToDDMMYYYY(r.to_date),
            r.is_half_day === 1
              ? `${formatLeaveDays(r.days_count)} (${r.half_day_session === 'second_half' ? '2nd' : '1st'})`
              : formatLeaveDays(r.days_count),
            r.status.toUpperCase(),
            r.apply_comment || '—',
            r.review_comment || '—',
            formatDateTimeDDMMYYYY12Hr(r.created_at, opts.timezone),
          ])
        : [['—', `No leave requests for ${opts.year}`, '', '', '', '', '', '', '', '']],
    styles: { fontSize: 7.5 },
    headStyles: { fillColor: [15, 23, 42] },
  });

  addTrustWorkPdfFooter(doc, logoDataUrl, opts.brand.tenantName);
  doc.save(`${toSafeSlug(opts.brand.tenantName)}-leave-requests-${opts.year}.pdf`);
}

/** Exports employee leave quotas & balances to Excel (.xlsx). */
export async function exportLeaveBalancesExcel(opts: {
  year: number;
  balances: EmployeeLeaveBalanceSummary[];
  menstrualEnabled: boolean;
  tenantName: string;
}): Promise<void> {
  const XLSX = await import('xlsx');
  const rows = opts.balances.map((b) => ({
    'Emp Code': b.emp_code ?? '',
    Employee: b.name ?? '',
    ...(opts.menstrualEnabled
      ? { Eligibility: b.gender === 'female' ? 'Female (Menstrual Eligible)' : b.gender || 'Standard' }
      : {}),
    'EL Allocated': b.el.allocated,
    'EL Used': b.el.used,
    'EL Pending': b.el.pending,
    'EL Available': b.el.available,
    'CL Allocated': b.cl.allocated,
    'CL Used': b.cl.used,
    'CL Pending': b.cl.pending,
    'CL Available': b.cl.available,
    'ML Allocated': b.ml.allocated,
    'ML Used': b.ml.used,
    'ML Pending': b.ml.pending,
    'ML Available': b.ml.available,
    ...(opts.menstrualEnabled
      ? {
          'Menstrual Allocated': b.gender === 'female' ? (b.menstrual?.allocated ?? 0) : '',
          'Menstrual Used': b.gender === 'female' ? (b.menstrual?.used ?? 0) : '',
          'Menstrual Available': b.gender === 'female' ? (b.menstrual?.available ?? 0) : '',
        }
      : {}),
    'Last Monthly Credit': b.last_credited_ym ? formatMonthLabel(b.last_credited_ym) : '',
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(
    rows.length > 0 ? rows : [{ Info: `No employee leave quotas for ${opts.year}` }]
  );
  autoFitSheetColumns(ws);
  XLSX.utils.book_append_sheet(wb, ws, `Leave Quotas ${opts.year}`);
  XLSX.writeFile(wb, `${toSafeSlug(opts.tenantName)}-leave-quotas-${opts.year}.xlsx`);
}

/** Exports employee leave quotas & balances to branded landscape PDF. */
export async function exportLeaveBalancesPdf(opts: {
  year: number;
  balances: EmployeeLeaveBalanceSummary[];
  menstrualEnabled: boolean;
  brand: LeaveExportBrand;
}): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTableModule = await import('jspdf-autotable');
  const autoTable = autoTableModule.default;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const [logoDataUrl, tenantLogo] = await Promise.all([
    loadTrustWorkLogoDataUrl(),
    loadTenantLogoForPdf(opts.brand.tenantLogoUrl ? resolveFileUrl(opts.brand.tenantLogoUrl) : null),
  ]);

  const startY = addCompanyPdfHeader(doc, {
    companyName: opts.brand.tenantName || 'Organization',
    reportTitle: `Employee Leave Quotas & Balances (${opts.year})`,
    metaLine: `Total Employees: ${opts.balances.length}`,
    address: opts.brand.tenantAddress,
    gstNumber: opts.brand.tenantGst,
    tenantLogo,
  });

  const formatCell = (s: EmployeeLeaveBalanceSummary['el']): string =>
    `${formatLeaveDays(s.available)} / ${formatLeaveDays(s.allocated)} (Used ${formatLeaveDays(s.used)}${
      s.pending > 0 ? `, Pend ${formatLeaveDays(s.pending)}` : ''
    })`;

  autoTable(doc, {
    startY,
    margin: { top: 36, bottom: 52 },
    head: [
      [
        'Code',
        'Employee',
        'Earned Leave (EL)',
        'Casual Leave (CL)',
        'Medical Leave (ML)',
        ...(opts.menstrualEnabled ? ['Menstrual (Women)'] : []),
        'Last Credit',
      ],
    ],
    body: opts.balances.map((b) => [
      b.emp_code ?? '—',
      b.name ?? '—',
      formatCell(b.el),
      formatCell(b.cl),
      formatCell(b.ml),
      ...(opts.menstrualEnabled
        ? [
            b.gender === 'female' && b.menstrual
              ? formatCell(b.menstrual)
              : '—',
          ]
        : []),
      b.last_credited_ym ? formatMonthLabel(b.last_credited_ym) : '—',
    ]),
    styles: { fontSize: 8 },
    headStyles: { fillColor: [15, 23, 42] },
  });

  addTrustWorkPdfFooter(doc, logoDataUrl, opts.brand.tenantName);
  doc.save(`${toSafeSlug(opts.brand.tenantName)}-leave-quotas-${opts.year}.pdf`);
}
