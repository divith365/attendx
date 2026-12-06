import type { jsPDF } from 'jspdf';
import { TRUSTWORK_BRAND } from '@/components/TrustWorkBrandBar';

let cachedLogoDataUrl: string | null | undefined;

/** Loads /trustwork-logo.png once and caches as a base64 PNG data URL for PDF embedding. */
export async function loadTrustWorkLogoDataUrl(): Promise<string | null> {
  if (cachedLogoDataUrl !== undefined) return cachedLogoDataUrl;
  try {
    const res = await fetch('/trustwork-logo.png');
    if (!res.ok) {
      cachedLogoDataUrl = null;
      return null;
    }
    const blob = await res.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Failed to read logo'));
      reader.readAsDataURL(blob);
    });
    cachedLogoDataUrl = dataUrl;
    return dataUrl;
  } catch {
    cachedLogoDataUrl = null;
    return null;
  }
}

/** Stamps the TrustWork Solutions logo and confidentiality footer on every page of a PDF. */
export function addTrustWorkPdfFooter(doc: jsPDF, logoDataUrl: string | null): void {
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 40;

  // Source image is 179x54 px -> 20pt height keeps crisp ~66.3pt width
  const logoHeight = 20;
  const logoWidth = (179 / 54) * logoHeight;

  for (let page = 1; page <= totalPages; page++) {
    doc.setPage(page);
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
    doc.text(TRUSTWORK_BRAND.confidential, textStartX, pageHeight - 15);

    doc.text(`Page ${page} of ${totalPages}`, pageWidth - marginX, pageHeight - 20, {
      align: 'right',
    });
  }
}
