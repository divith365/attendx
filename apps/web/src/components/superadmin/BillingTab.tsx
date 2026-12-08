'use client';

import { useEffect, useMemo, useState } from 'react';
import { Download, ExternalLink, FileText, MessageCircle, RefreshCw, Users } from 'lucide-react';
import type { jsPDF } from 'jspdf';
import {
  deriveTenantShortName,
  formatDateTimeDDMMYYYY12Hr,
  formatMonthLabel,
  normalizeTenDigitPhone,
  type Tenant,
  type TenantAdmin,
} from '@attendance/shared';
import { apiRequest, resolveFileUrl } from '@/lib/api';
import { TRUSTWORK_BRAND } from '@/components/TrustWorkBrandBar';
import {
  addTrustWorkPdfFooter,
  loadTenantLogoForPdf,
  loadTrustWorkLogoDataUrl,
  loadTrustWorkUpiQrDataUrl,
} from '@/lib/pdf-branding';

export interface BillingTenantOption extends Tenant {
  employee_count?: number;
}

const TRUSTWORK_COMPANY_NAME = 'TrustWork Solutions';
const TRUSTWORK_UPI_ID = '9448610107@ybl';
const TRUSTWORK_UPI_PAYEE = 'Arun Kumar';
const TRUSTWORK_UPI_NOTE = 'Scan the QR code and enter the total due in your UPI app.';

function buildDefaultBillNumber(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const seq = String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
  return `TW-ATT-${y}${m}${day}-${seq}`;
}

function getCurrentMonthLabel(): string {
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return formatMonthLabel(ym);
}

function sanitizeFileSegment(val: string, fallback: string): string {
  const cleaned = val
    .trim()
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || fallback;
}

function formatMoneyDisplay(val: number): string {
  return `₹${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatMoneyPdf(val: number): string {
  return `Rs. ${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fitPdfSingleLine(doc: jsPDF, text: string, maxWidth: number): string {
  if (doc.getTextWidth(text) <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && doc.getTextWidth(`${trimmed}...`) > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}...`;
}

function measurePdfEmployeeBadgeWidth(doc: jsPDF, countText: string): number {
  doc.setFontSize(8.5);
  return 16 + doc.getTextWidth(countText) + 6;
}

function drawPdfEmployeeBadge(doc: jsPDF, x: number, baselineY: number, countText: string): void {
  doc.setFontSize(8.5);
  const pillW = measurePdfEmployeeBadgeWidth(doc, countText);
  const pillH = 14;
  const pillY = baselineY - 10.5;

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.6);
  doc.roundedRect(x, pillY, pillW, pillH, 7, 7, 'FD');

  // Minimal vector employee icon (head + shoulders) because Helvetica lacks Unicode emoji
  doc.setFillColor(79, 70, 229);
  doc.circle(x + 9, pillY + 4.7, 1.65, 'F');
  doc.roundedRect(x + 6.2, pillY + 7.1, 5.6, 3.9, 1.8, 1.8, 'F');

  doc.setTextColor(51, 65, 85);
  doc.text(countText, x + 16, pillY + 9.8);
}

export function BillingTab({ tenants }: { tenants: BillingTenantOption[] }) {
  const [selectedTenantId, setSelectedTenantId] = useState<string>('');
  const [tenantAdmins, setTenantAdmins] = useState<TenantAdmin[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(false);
  const [adminPhoneInput, setAdminPhoneInput] = useState<string>('');

  const [trustworkGstInput, setTrustworkGstInput] = useState<string>('');
  const [tenantGstInput, setTenantGstInput] = useState<string>('');
  const [tenantEmailInput, setTenantEmailInput] = useState<string>('');

  const [billNumber, setBillNumber] = useState<string>(() => buildDefaultBillNumber());
  const [billTimestamp, setBillTimestamp] = useState<string>(() => new Date().toISOString());

  const [includeOnboarding, setIncludeOnboarding] = useState<boolean>(false);
  const [onboardingAmount, setOnboardingAmount] = useState<string>('5000');
  const [onboardingNote, setOnboardingNote] = useState<string>(
    'One-time Onboarding, Setup & Tenant Provisioning Charges'
  );

  const [includeMonthly, setIncludeMonthly] = useState<boolean>(true);
  const [monthlyAmount, setMonthlyAmount] = useState<string>('1500');
  const [billingMonth, setBillingMonth] = useState<string>(() => getCurrentMonthLabel());

  const [includeGst, setIncludeGst] = useState<boolean>(false);
  const [gstRateInput, setGstRateInput] = useState<string>('18');
  const [includeUpiQr, setIncludeUpiQr] = useState<boolean>(true);

  const [thankYouMessage, setThankYouMessage] = useState<string>(
    'Thank you for using our AttendX server and attendance services! We truly appreciate your business.'
  );
  const [error, setError] = useState<string | null>(null);
  const [whatsappTip, setWhatsappTip] = useState<string | null>(null);
  const [generating, setGenerating] = useState<'pdf' | 'whatsapp' | null>(null);

  useEffect(() => {
    try {
      const savedTwGst = window.localStorage.getItem('tw_billing_gstin');
      if (savedTwGst) setTrustworkGstInput(savedTwGst);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleTrustworkGstChange = (value: string) => {
    const upper = value.toUpperCase();
    setTrustworkGstInput(upper);
    try {
      if (upper.trim()) {
        window.localStorage.setItem('tw_billing_gstin', upper.trim());
      } else {
        window.localStorage.removeItem('tw_billing_gstin');
      }
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    if (!selectedTenantId && tenants.length > 0) {
      setSelectedTenantId(tenants[0].id);
    } else if (
      selectedTenantId &&
      tenants.length > 0 &&
      !tenants.some((t) => t.id === selectedTenantId)
    ) {
      setSelectedTenantId(tenants[0].id);
    }
  }, [tenants, selectedTenantId]);

  useEffect(() => {
    if (!selectedTenantId) {
      setTenantAdmins([]);
      setAdminPhoneInput('');
      return;
    }
    let active = true;
    setLoadingAdmins(true);
    setWhatsappTip(null);
    apiRequest<{ admins: TenantAdmin[] }>(`/api/superadmin/tenants/${selectedTenantId}/admins`)
      .then((res) => {
        if (!active) return;
        const activeAdmins = res.admins.filter((a) => a.active === 1);
        const list = activeAdmins.length > 0 ? activeAdmins : res.admins;
        setTenantAdmins(list);
        setAdminPhoneInput(list[0]?.phone || '');
      })
      .catch(() => {
        if (!active) return;
        setTenantAdmins([]);
        setAdminPhoneInput('');
      })
      .finally(() => {
        if (active) setLoadingAdmins(false);
      });
    return () => {
      active = false;
    };
  }, [selectedTenantId]);

  const selectedTenant = useMemo(
    () => tenants.find((t) => t.id === selectedTenantId) ?? null,
    [tenants, selectedTenantId]
  );
  const employeeCount = selectedTenant?.employee_count ?? 0;

  useEffect(() => {
    setTenantGstInput(selectedTenant?.gst_number || '');
    setTenantEmailInput(selectedTenant?.email || '');
  }, [selectedTenant?.id, selectedTenant?.gst_number, selectedTenant?.email]);

  const lineItems = useMemo(() => {
    const items: Array<{ label: string; period: string; amount: number }> = [];
    if (includeOnboarding) {
      const amt = Number(onboardingAmount);
      items.push({
        label: onboardingNote.trim() || 'One-time Onboarding Charges',
        period: 'One-time',
        amount: Number.isFinite(amt) && amt > 0 ? amt : 0,
      });
    }
    if (includeMonthly) {
      const amt = Number(monthlyAmount);
      items.push({
        label: 'Monthly AttendX Server & Service Charges',
        period: billingMonth.trim() || getCurrentMonthLabel(),
        amount: Number.isFinite(amt) && amt > 0 ? amt : 0,
      });
    }
    return items;
  }, [
    includeOnboarding,
    onboardingAmount,
    onboardingNote,
    includeMonthly,
    monthlyAmount,
    billingMonth,
  ]);

  const subtotalAmount = useMemo(
    () => lineItems.reduce((sum, item) => sum + item.amount, 0),
    [lineItems]
  );
  const parsedGstRate = Number(gstRateInput);
  const effectiveGstRate =
    includeGst && Number.isFinite(parsedGstRate) && parsedGstRate > 0 ? parsedGstRate : 0;
  const gstAmount = effectiveGstRate > 0 ? Math.round(subtotalAmount * effectiveGstRate) / 100 : 0;
  const totalAmount = subtotalAmount + gstAmount;

  const tz = selectedTenant?.timezone || 'Asia/Kolkata';
  const formattedBillDateTime = formatDateTimeDDMMYYYY12Hr(billTimestamp, tz);
  const tenantLogoSrc = selectedTenant?.logo_url ? resolveFileUrl(selectedTenant.logo_url) : null;
  const effectiveTrustworkGst = trustworkGstInput.trim().toUpperCase();
  const effectiveTenantGst = tenantGstInput.trim().toUpperCase();
  const effectiveTenantEmail = tenantEmailInput.trim();

  const pdfFileName = useMemo(() => {
    const monthPart = sanitizeFileSegment(
      includeMonthly && billingMonth.trim() ? billingMonth.trim() : getCurrentMonthLabel(),
      getCurrentMonthLabel()
    );
    const shortRaw = selectedTenant
      ? deriveTenantShortName(selectedTenant.name, selectedTenant.short_name)
      : 'tenant';
    const shortPart = sanitizeFileSegment(shortRaw.toLowerCase(), 'tenant');
    return `${monthPart}-trustwork-${shortPart}-attendx.pdf`;
  }, [selectedTenant, includeMonthly, billingMonth]);

  const normalizedAdminPhone = normalizeTenDigitPhone(adminPhoneInput);
  const whatsappText = useMemo(() => {
    if (!selectedTenant) return '';
    const lines = [
      `Hello, please find your ${TRUSTWORK_COMPANY_NAME} AttendX Service Bill for *${selectedTenant.name}* (Employees: ${employeeCount}):`,
      `Bill No: ${billNumber.trim() || buildDefaultBillNumber()}`,
      `Date: ${formattedBillDateTime}`,
      ...lineItems.map((it) => `• ${it.label} (${it.period}): ${formatMoneyPdf(it.amount)}`),
    ];
    if (effectiveGstRate > 0) {
      lines.push(`Subtotal: ${formatMoneyPdf(subtotalAmount)}`);
      lines.push(`GST (${effectiveGstRate}%): ${formatMoneyPdf(gstAmount)}`);
    }
    lines.push(`*Total Amount: ${formatMoneyPdf(totalAmount)}*`);
    if (thankYouMessage.trim()) {
      lines.push('', thankYouMessage.trim());
    }
    return lines.join('\n');
  }, [
    selectedTenant,
    employeeCount,
    billNumber,
    formattedBillDateTime,
    lineItems,
    effectiveGstRate,
    subtotalAmount,
    gstAmount,
    totalAmount,
    thankYouMessage,
  ]);

  const whatsappUrl = normalizedAdminPhone
    ? `https://wa.me/91${normalizedAdminPhone}?text=${encodeURIComponent(whatsappText)}`
    : '';

  const handleRefreshTimestamp = () => {
    setBillTimestamp(new Date().toISOString());
    setBillNumber(buildDefaultBillNumber());
  };

  const buildPdfDocument = async () => {
    if (!selectedTenant) {
      throw new Error('Please select a tenant to generate the bill.');
    }
    if (lineItems.length === 0) {
      throw new Error('Select at least one charge (One-time Onboarding or Monthly Charges).');
    }
    if (lineItems.some((item) => item.amount <= 0)) {
      throw new Error('Enter a valid amount greater than 0 for all selected charges.');
    }

    const { jsPDF } = await import('jspdf');
    const autoTableModule = await import('jspdf-autotable');
    const autoTable = autoTableModule.default;

    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const marginX = 40;

    const [trustWorkLogoDataUrl, tenantLogo, upiQrDataUrl] = await Promise.all([
      loadTrustWorkLogoDataUrl(),
      loadTenantLogoForPdf(tenantLogoSrc),
      includeUpiQr ? loadTrustWorkUpiQrDataUrl() : Promise.resolve(null),
    ]);

    const hasTwGst = Boolean(effectiveTrustworkGst);
    const headerBottomY = hasTwGst ? 104 : 92;
    if (trustWorkLogoDataUrl) {
      const logoH = 30;
      const logoW = (179 / 54) * logoH;
      doc.addImage(trustWorkLogoDataUrl, 'PNG', marginX, 28, logoW, logoH);
    }

    doc.setFontSize(10);
    doc.setTextColor(71, 85, 105);
    doc.text(TRUSTWORK_COMPANY_NAME, marginX, trustWorkLogoDataUrl ? 72 : 42);
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    const contactY = trustWorkLogoDataUrl ? 84 : 54;
    doc.text(
      `${TRUSTWORK_BRAND.website}  |  ${TRUSTWORK_BRAND.email}  |  ${TRUSTWORK_BRAND.phone}`,
      marginX,
      contactY
    );
    if (hasTwGst) {
      doc.text(`GSTIN: ${effectiveTrustworkGst}`, marginX, contactY + 11);
    }

    doc.setFontSize(18);
    doc.setTextColor(15, 23, 42);
    doc.text('SERVICE BILL', pageWidth - marginX, 42, { align: 'right' });
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text(`Bill No: ${billNumber.trim() || buildDefaultBillNumber()}`, pageWidth - marginX, 58, {
      align: 'right',
    });
    doc.text(`Date & Time: ${formattedBillDateTime}`, pageWidth - marginX, 72, {
      align: 'right',
    });

    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.75);
    doc.line(marginX, headerBottomY, pageWidth - marginX, headerBottomY);

    const billBoxY = headerBottomY + 14;
    let tenantTextX = marginX + 12;
    const billBoxH = 76;

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(marginX, billBoxY, pageWidth - marginX * 2, billBoxH, 6, 6, 'FD');

    if (tenantLogo) {
      const maxH = 44;
      const maxW = 70;
      const ratio = tenantLogo.width / Math.max(1, tenantLogo.height);
      let drawH = maxH;
      let drawW = drawH * ratio;
      if (drawW > maxW) {
        drawW = maxW;
        drawH = drawW / ratio;
      }
      doc.addImage(
        tenantLogo.dataUrl,
        'PNG',
        marginX + 12,
        billBoxY + (billBoxH - drawH) / 2,
        drawW,
        drawH
      );
      tenantTextX = marginX + 12 + drawW + 14;
    }

    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('BILLED TO', tenantTextX, billBoxY + 16);

    const empCountStr = String(employeeCount);
    const badgeW = measurePdfEmployeeBadgeWidth(doc, empCountStr);
    const maxNameWidth = Math.max(80, pageWidth - marginX - tenantTextX - 10 - badgeW - 8);
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    const displayCompanyName = fitPdfSingleLine(doc, selectedTenant.name, maxNameWidth);
    doc.text(displayCompanyName, tenantTextX, billBoxY + 32);
    const badgeX = tenantTextX + doc.getTextWidth(displayCompanyName) + 8;
    drawPdfEmployeeBadge(doc, badgeX, billBoxY + 32, empCountStr);

    const tenantSubParts: string[] = [`Code: ${selectedTenant.slug}`];
    if (effectiveTenantGst) tenantSubParts.push(`GSTIN: ${effectiveTenantGst}`);
    if (effectiveTenantEmail) tenantSubParts.push(`Email: ${effectiveTenantEmail}`);
    if (selectedTenant.address) tenantSubParts.push(selectedTenant.address);
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(tenantSubParts.join('  |  '), tenantTextX, billBoxY + 48, {
      maxWidth: pageWidth - marginX - tenantTextX - 10,
    });

    const tableStartY = billBoxY + billBoxH + 20;

    const footRows: string[][] =
      effectiveGstRate > 0
        ? [
            ['', '', 'Subtotal', formatMoneyPdf(subtotalAmount)],
            ['', '', `GST (${effectiveGstRate}%)`, formatMoneyPdf(gstAmount)],
            ['', '', 'Total Amount', formatMoneyPdf(totalAmount)],
          ]
        : [['', '', 'Total Amount', formatMoneyPdf(totalAmount)]];

    autoTable(doc, {
      startY: tableStartY,
      margin: { left: marginX, right: marginX, bottom: 60 },
      head: [['#', 'Description', 'Billing Type / Period', 'Amount']],
      body: lineItems.map((item, idx) => [
        String(idx + 1),
        item.label,
        item.period,
        formatMoneyPdf(item.amount),
      ]),
      foot: footRows,
      theme: 'grid',
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 9,
      },
      bodyStyles: {
        fontSize: 9.5,
        textColor: [15, 23, 42],
        cellPadding: 8,
      },
      footStyles: {
        fillColor: [239, 246, 255],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 10.5,
        cellPadding: 9,
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: 32 },
        2: { cellWidth: 120 },
        3: { halign: 'right', cellWidth: 115 },
      },
    });

    const finalY =
      (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ??
      tableStartY + 120;

    let cursorY = finalY + 20;
    const pageHeight = doc.internal.pageSize.getHeight();
    const thankText = thankYouMessage.trim();
    if (thankText) {
      if (cursorY + 54 > pageHeight - 52) {
        doc.addPage();
        cursorY = 44;
      }
      doc.setFillColor(236, 253, 245);
      doc.setDrawColor(167, 243, 208);
      doc.roundedRect(marginX, cursorY, pageWidth - marginX * 2, 50, 6, 6, 'FD');
      doc.setFontSize(9.5);
      doc.setTextColor(6, 95, 70);
      doc.text(thankText, pageWidth / 2, cursorY + 22, {
        align: 'center',
        maxWidth: pageWidth - marginX * 2 - 28,
      });
      cursorY += 66;
    }

    if (includeUpiQr) {
      const upiBoxH = 92;
      if (cursorY + upiBoxH > pageHeight - 52) {
        doc.addPage();
        cursorY = 44;
      }
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(marginX, cursorY, pageWidth - marginX * 2, upiBoxH, 6, 6, 'FD');

      let upiTextX = marginX + 14;
      if (upiQrDataUrl) {
        const qrSize = 72;
        const qrX = marginX + 12;
        const qrY = cursorY + (upiBoxH - qrSize) / 2;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(qrX - 2, qrY - 2, qrSize + 4, qrSize + 4, 4, 4, 'FD');
        doc.addImage(upiQrDataUrl, 'PNG', qrX, qrY, qrSize, qrSize);
        upiTextX = qrX + qrSize + 18;
      }

      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text('PAY VIA UPI', upiTextX, cursorY + 22);

      doc.setFontSize(10.5);
      doc.setTextColor(15, 23, 42);
      doc.text(`UPI ID: ${TRUSTWORK_UPI_ID}`, upiTextX, cursorY + 38);

      doc.setFontSize(9.5);
      doc.setTextColor(51, 65, 85);
      doc.text(`Payee: ${TRUSTWORK_UPI_PAYEE}`, upiTextX, cursorY + 54);

      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      doc.text(TRUSTWORK_UPI_NOTE, upiTextX, cursorY + 72, {
        maxWidth: pageWidth - marginX - upiTextX - 12,
      });
    }

    addTrustWorkPdfFooter(doc, trustWorkLogoDataUrl, selectedTenant.name);
    return doc;
  };

  const handleDownloadPdf = async () => {
    setError(null);
    setWhatsappTip(null);
    setGenerating('pdf');
    try {
      const doc = await buildPdfDocument();
      doc.save(pdfFileName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate PDF bill');
    } finally {
      setGenerating(null);
    }
  };

  const handleSendViaWhatsApp = async () => {
    setError(null);
    setWhatsappTip(null);
    if (!normalizedAdminPhone) {
      setError('Enter a valid 10-digit Admin WhatsApp number first.');
      return;
    }
    setGenerating('whatsapp');
    try {
      const doc = await buildPdfDocument();
      const blob = doc.output('blob');
      const file = new File([blob], pdfFileName, { type: 'application/pdf' });

      // On mobile browsers supporting file share, share the actual PDF directly (choose WhatsApp)
      const nav = navigator as Navigator & {
        canShare?: (data: { files?: File[] }) => boolean;
        share?: (data: { title?: string; text?: string; files?: File[] }) => Promise<void>;
      };
      if (nav.canShare && nav.share && nav.canShare({ files: [file] })) {
        try {
          await nav.share({
            title: `${selectedTenant?.name || 'Tenant'} Service Bill`,
            text: whatsappText,
            files: [file],
          });
          return;
        } catch (shareErr) {
          if (shareErr instanceof Error && shareErr.name === 'AbortError') {
            return;
          }
          // Fall through to download + WhatsApp Web
        }
      }

      // Desktop / browsers without file share: download PDF and open WhatsApp Web chat to admin number
      doc.save(pdfFileName);
      window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
      setWhatsappTip(
        `Downloaded "${pdfFileName}" and opened WhatsApp Web for +91 ${normalizedAdminPhone}. Attach the downloaded PDF in that chat to send.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to prepare WhatsApp bill');
    } finally {
      setGenerating(null);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <div className="space-y-4 rounded-2xl bg-white p-5 shadow-sm lg:col-span-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">Generate Tenant Bill (PDF)</h2>
            <p className="text-xs text-slate-500">
              Select a tenant, choose onboarding and/or monthly charges, download PDF, and send to
              the tenant Admin on WhatsApp.
            </p>
          </div>
          <FileText className="h-5 w-5 shrink-0 text-indigo-600" />
        </div>

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {error}
          </div>
        )}

        {whatsappTip && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            {whatsappTip}
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-700">Select Tenant</label>
          <select
            value={selectedTenantId}
            onChange={(e) => setSelectedTenantId(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
          >
            {tenants.length === 0 && <option value="">No tenants available</option>}
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.slug}) — {t.employee_count ?? 0} emp
              </option>
            ))}
          </select>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <label className="block text-xs font-semibold text-slate-700">
              Admin WhatsApp Number
            </label>
            {loadingAdmins && <span className="text-[11px] text-slate-400">Loading admins…</span>}
          </div>
          {tenantAdmins.length > 1 && (
            <select
              value={adminPhoneInput}
              onChange={(e) => setAdminPhoneInput(e.target.value)}
              className="mb-2 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700"
            >
              {tenantAdmins.map((a) => (
                <option key={a.id} value={a.phone}>
                  {a.name} (+91 {a.phone})
                </option>
              ))}
            </select>
          )}
          <div className="flex items-center gap-2">
            <span className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold text-slate-600">
              +91
            </span>
            <input
              type="tel"
              maxLength={10}
              value={adminPhoneInput}
              onChange={(e) => setAdminPhoneInput(e.target.value.replace(/\D/g, '').slice(0, 10))}
              placeholder="10-digit admin mobile"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm"
            />
          </div>
          {tenantAdmins[0] && (
            <p className="mt-1 text-[11px] text-slate-500">
              Admin: {tenantAdmins.find((a) => a.phone === adminPhoneInput)?.name || tenantAdmins[0].name}
            </p>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Tenant GSTIN (Optional)
            </label>
            <input
              type="text"
              value={tenantGstInput}
              onChange={(e) => setTenantGstInput(e.target.value.toUpperCase())}
              placeholder="Auto-fetched if saved"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs uppercase"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Tenant Email (Optional)
            </label>
            <input
              type="email"
              value={tenantEmailInput}
              onChange={(e) => setTenantEmailInput(e.target.value)}
              placeholder="Auto-fetched if saved"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-700">
            TrustWork GSTIN (Optional)
          </label>
          <input
            type="text"
            value={trustworkGstInput}
            onChange={(e) => handleTrustworkGstChange(e.target.value)}
            placeholder="Optional — printed in TrustWork bill header"
            className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs uppercase"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Bill Number</label>
            <input
              type="text"
              value={billNumber}
              onChange={(e) => setBillNumber(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Date &amp; Time</label>
            <div className="flex items-center gap-1.5">
              <div className="flex-1 truncate rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700">
                {formattedBillDateTime}
              </div>
              <button
                type="button"
                onClick={handleRefreshTimestamp}
                title="Refresh current date/time and bill number"
                className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-100"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-600">
            Select Charges (Choose One or Both)
          </p>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={includeOnboarding}
                onChange={(e) => setIncludeOnboarding(e.target.checked)}
              />
              <span>One-time Onboarding Charges</span>
            </label>
            {includeOnboarding && (
              <div className="grid gap-2 pt-1 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-500">
                    Amount (INR)
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    value={onboardingAmount}
                    onChange={(e) => setOnboardingAmount(e.target.value)}
                    placeholder="5000"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-500">
                    Description
                  </label>
                  <input
                    type="text"
                    value={onboardingNote}
                    onChange={(e) => setOnboardingNote(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={includeMonthly}
                onChange={(e) => setIncludeMonthly(e.target.checked)}
              />
              <span>Monthly Charges</span>
            </label>
            {includeMonthly && (
              <div className="grid gap-2 pt-1 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-500">
                    Amount (INR)
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    value={monthlyAmount}
                    onChange={(e) => setMonthlyAmount(e.target.value)}
                    placeholder="1500"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-500">
                    Billing Month / Period
                  </label>
                  <input
                    type="text"
                    value={billingMonth}
                    onChange={(e) => setBillingMonth(e.target.value)}
                    placeholder="Dec-2026"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={includeGst}
                onChange={(e) => setIncludeGst(e.target.checked)}
              />
              <span>Add GST (%)</span>
            </label>
            {includeGst && (
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  value={gstRateInput}
                  onChange={(e) => setGstRateInput(e.target.value)}
                  className="w-16 rounded-lg border border-slate-200 px-2 py-1 text-right text-xs font-semibold"
                />
                <span className="text-xs text-slate-500">%</span>
              </div>
            )}
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-700">
            Thank You Message
          </label>
          <textarea
            rows={2}
            value={thankYouMessage}
            onChange={(e) => setThankYouMessage(e.target.value)}
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
          />
        </div>

        <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">
          <input
            type="checkbox"
            checked={includeUpiQr}
            onChange={(e) => setIncludeUpiQr(e.target.checked)}
          />
          <span>Include UPI QR Payment ({TRUSTWORK_UPI_ID})</span>
        </label>

        <div className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
          PDF file name: <span className="font-mono font-semibold text-slate-800">{pdfFileName}</span>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => void handleDownloadPdf()}
            disabled={generating !== null || !selectedTenant}
            className="flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {generating === 'pdf' ? 'Generating…' : 'Generate Bill PDF'}
          </button>

          <button
            type="button"
            onClick={() => void handleSendViaWhatsApp()}
            disabled={generating !== null || !selectedTenant || !normalizedAdminPhone}
            className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
          >
            <MessageCircle className="h-4 w-4" />
            {generating === 'whatsapp' ? 'Preparing…' : 'PDF + WhatsApp'}
          </button>
        </div>

        {whatsappUrl && (
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-700 hover:underline"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open WhatsApp Web chat (+91 {normalizedAdminPhone})
          </a>
        )}
      </div>

      {/* Live Preview */}
      <div className="rounded-2xl bg-white p-6 shadow-sm lg:col-span-7">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wide text-slate-400">
            Bill Preview
          </span>
          <span className="font-mono text-xs text-slate-500">{billNumber}</span>
        </div>

        <div className="space-y-5 rounded-2xl border border-slate-200 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <img
                src="/trustwork-logo.png"
                alt={TRUSTWORK_COMPANY_NAME}
                className="h-8 w-auto object-contain"
              />
              <p className="mt-1.5 text-xs font-semibold text-slate-800">
                {TRUSTWORK_COMPANY_NAME}
              </p>
              <p className="text-[11px] text-slate-500">
                {TRUSTWORK_BRAND.website} &middot; {TRUSTWORK_BRAND.email} &middot;{' '}
                {TRUSTWORK_BRAND.phone}
              </p>
              {effectiveTrustworkGst && (
                <p className="mt-0.5 font-mono text-[11px] font-medium text-slate-600">
                  GSTIN: {effectiveTrustworkGst}
                </p>
              )}
            </div>
            <div className="text-right">
              <p className="text-base font-extrabold tracking-tight text-slate-900">SERVICE BILL</p>
              <p className="mt-0.5 font-mono text-xs text-slate-600">{billNumber}</p>
              <p className="text-xs text-slate-500">{formattedBillDateTime}</p>
            </div>
          </div>

          {selectedTenant ? (
            <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              {tenantLogoSrc ? (
                <img
                  src={tenantLogoSrc}
                  alt={selectedTenant.name}
                  className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1"
                />
              ) : (
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-sm font-bold text-slate-600">
                  {selectedTenant.name.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Billed To
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="truncate text-sm font-bold text-slate-900">{selectedTenant.name}</p>
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                    title="Active Employees"
                  >
                    <Users className="h-3 w-3 text-indigo-600" />
                    {employeeCount}
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  {[
                    `Code: ${selectedTenant.slug}`,
                    effectiveTenantGst ? `GSTIN: ${effectiveTenantGst}` : '',
                    effectiveTenantEmail ? `Email: ${effectiveTenantEmail}` : '',
                    selectedTenant.address || '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
              Select a tenant to preview bill details
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900 text-white">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Description</th>
                  <th className="px-3 py-2">Type / Period</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lineItems.map((item, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2.5 text-slate-500">{idx + 1}</td>
                    <td className="px-3 py-2.5 font-medium text-slate-800">{item.label}</td>
                    <td className="px-3 py-2.5 text-slate-600">{item.period}</td>
                    <td className="px-3 py-2.5 text-right font-semibold text-slate-900">
                      {formatMoneyDisplay(item.amount)}
                    </td>
                  </tr>
                ))}
                {lineItems.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-3 py-6 text-center text-slate-400">
                      No charges selected
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                {effectiveGstRate > 0 && (
                  <>
                    <tr className="border-t border-slate-200 bg-slate-50 text-slate-700">
                      <td colSpan={3} className="px-3 py-2 text-right font-medium">
                        Subtotal
                      </td>
                      <td className="px-3 py-2 text-right font-semibold">
                        {formatMoneyDisplay(subtotalAmount)}
                      </td>
                    </tr>
                    <tr className="bg-slate-50 text-slate-700">
                      <td colSpan={3} className="px-3 py-2 text-right font-medium">
                        GST ({effectiveGstRate}%)
                      </td>
                      <td className="px-3 py-2 text-right font-semibold">
                        {formatMoneyDisplay(gstAmount)}
                      </td>
                    </tr>
                  </>
                )}
                <tr className="bg-blue-50 font-bold text-slate-900">
                  <td colSpan={3} className="px-3 py-2.5 text-right">
                    Total Amount
                  </td>
                  <td className="px-3 py-2.5 text-right text-sm">
                    {formatMoneyDisplay(totalAmount)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {thankYouMessage.trim() && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-center text-xs font-medium text-emerald-800">
              {thankYouMessage.trim()}
            </div>
          )}

          {includeUpiQr && (
            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <img
                src="/trustwork-upi-qr.png"
                alt={`UPI QR for ${TRUSTWORK_UPI_ID}`}
                className="h-24 w-24 shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1"
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Pay via UPI
                </p>
                <p className="font-mono text-xs font-bold text-slate-900">
                  UPI ID: {TRUSTWORK_UPI_ID}
                </p>
                <p className="text-xs font-semibold text-slate-700">
                  Payee: {TRUSTWORK_UPI_PAYEE}
                </p>
                <p className="text-[11px] text-slate-500">{TRUSTWORK_UPI_NOTE}</p>
              </div>
            </div>
          )}

          <div className="border-t border-slate-100 pt-2.5 text-center text-[10px] text-slate-400">
            Confidential and authorized use only
          </div>
        </div>
      </div>
    </div>
  );
}
