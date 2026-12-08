import type { jsPDF } from 'jspdf';
import { TRUSTWORK_BRAND } from '@/components/TrustWorkBrandBar';

export interface PdfLogoImage {
  dataUrl: string;
  width: number;
  height: number;
}

const publicImageCache = new Map<string, string | null>();
const tenantLogoCache = new Map<string, PdfLogoImage | null>();

async function loadPublicImageDataUrl(publicPath: string): Promise<string | null> {
  if (publicImageCache.has(publicPath)) return publicImageCache.get(publicPath) ?? null;
  try {
    const res = await fetch(publicPath);
    if (!res.ok) {
      publicImageCache.set(publicPath, null);
      return null;
    }
    const blob = await res.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error(`Failed to read ${publicPath}`));
      reader.readAsDataURL(blob);
    });
    publicImageCache.set(publicPath, dataUrl);
    return dataUrl;
  } catch {
    publicImageCache.set(publicPath, null);
    return null;
  }
}

/** Loads /trustwork-logo.png once and caches as a base64 PNG data URL for PDF embedding. */
export async function loadTrustWorkLogoDataUrl(): Promise<string | null> {
  return loadPublicImageDataUrl('/trustwork-logo.png');
}

/** Loads /trustwork-upi-qr.png once and caches as a base64 PNG data URL for PDF embedding. */
export async function loadTrustWorkUpiQrDataUrl(): Promise<string | null> {
  return loadPublicImageDataUrl('/trustwork-upi-qr.png');
}

/** Loads any tenant logo URL (PNG/JPEG/WebP), normalizes it as PNG via canvas, and caches aspect dimensions. */
export async function loadTenantLogoForPdf(
  url: string | null | undefined
): Promise<PdfLogoImage | null> {
  if (!url) return null;
  if (tenantLogoCache.has(url)) return tenantLogoCache.get(url) ?? null;

  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) {
      tenantLogoCache.set(url, null);
      return null;
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode tenant logo'));
        el.src = objectUrl;
      });
      const maxDim = 256;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(1, Math.round((img.naturalWidth || 64) * scale));
      const h = Math.max(1, Math.round((img.naturalHeight || 64) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        tenantLogoCache.set(url, null);
        return null;
      }
      ctx.drawImage(img, 0, 0, w, h);
      const result: PdfLogoImage = {
        dataUrl: canvas.toDataURL('image/png'),
        width: w,
        height: h,
      };
      tenantLogoCache.set(url, result);
      return result;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    tenantLogoCache.set(url, null);
    return null;
  }
}

/** Stamps official Company / Tenant Logo + Name + Address + GST header on page 1 and returns table startY. */
export function addCompanyPdfHeader(
  doc: jsPDF,
  opts: {
    companyName: string;
    reportTitle: string;
    metaLine: string;
    address?: string | null;
    gstNumber?: string | null;
    tenantLogo?: PdfLogoImage | null;
  }
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 40;
  let textStartX = marginX;

  if (opts.tenantLogo) {
    const maxH = 38;
    const maxW = 80;
    const ratio = opts.tenantLogo.width / Math.max(1, opts.tenantLogo.height);
    let drawH = maxH;
    let drawW = drawH * ratio;
    if (drawW > maxW) {
      drawW = maxW;
      drawH = drawW / ratio;
    }
    doc.addImage(opts.tenantLogo.dataUrl, 'PNG', marginX, 24, drawW, drawH);
    textStartX = marginX + drawW + 12;
  }

  let cursorY = 36;
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(opts.companyName, textStartX, cursorY);

  const infoParts: string[] = [];
  if (opts.address) infoParts.push(opts.address);
  if (opts.gstNumber) infoParts.push(`GSTIN: ${opts.gstNumber}`);
  if (infoParts.length > 0) {
    cursorY += 13;
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(infoParts.join('  |  '), textStartX, cursorY);
  }

  cursorY += 15;
  doc.setFontSize(11);
  doc.setTextColor(30, 41, 59);
  doc.text(opts.reportTitle, textStartX, cursorY);

  cursorY += 12;
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(opts.metaLine, textStartX, cursorY);

  const lineY = Math.max(cursorY + 10, opts.tenantLogo ? 70 : cursorY + 10);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.75);
  doc.line(marginX, lineY, pageWidth - marginX, lineY);

  return lineY + 14;
}

/** Stamps running company header (pages 2+) and TrustWork Solutions footer on every page of a PDF. */
export function addTrustWorkPdfFooter(
  doc: jsPDF,
  logoDataUrl: string | null,
  companyName?: string
): void {
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 40;

  // Source image is 179x54 px -> 20pt height keeps crisp ~66.3pt width
  const logoHeight = 20;
  const logoWidth = (179 / 54) * logoHeight;

  for (let page = 1; page <= totalPages; page++) {
    doc.setPage(page);

    if (page > 1 && companyName) {
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(companyName, marginX, 22);
    }

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.6);
    doc.line(marginX, pageHeight - 40, pageWidth - marginX, pageHeight - 40);

    let textStartX = marginX;
    if (logoDataUrl) {
      doc.addImage(logoDataUrl, 'PNG', marginX, pageHeight - 35, logoWidth, logoHeight);
      textStartX = marginX + logoWidth + 10;
    }

    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${TRUSTWORK_BRAND.website}  |  ${TRUSTWORK_BRAND.email}  |  ${TRUSTWORK_BRAND.phone}`,
      textStartX,
      pageHeight - 25
    );
    doc.text(
      companyName ? `${companyName}  ·  ${TRUSTWORK_BRAND.confidential}` : TRUSTWORK_BRAND.confidential,
      textStartX,
      pageHeight - 15
    );

    doc.text(`Page ${page} of ${totalPages}`, pageWidth - marginX, pageHeight - 20, {
      align: 'right',
    });
  }
}
