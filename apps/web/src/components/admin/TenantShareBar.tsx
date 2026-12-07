'use client';

import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, Printer, QrCode, X } from 'lucide-react';
import { formatTenantAppName } from '@attendance/shared';

interface TenantShareBarProps {
  tenantSlug?: string | null;
  tenantName?: string | null;
  tenantShortName?: string | null;
  tenantLogoUrl?: string | null;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function getInitials(name?: string | null, slug?: string): string {
  const words = (name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (words.length === 1 && words[0].length >= 2) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return (slug || 'AT').slice(0, 2).toUpperCase();
}

export function TenantShareBar({
  tenantSlug,
  tenantName,
  tenantShortName,
  tenantLogoUrl,
}: TenantShareBarProps) {
  const [origin, setOrigin] = useState('https://attendx.trustwork.co.in');
  const [copied, setCopied] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [qrPngUrl, setQrPngUrl] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const cleanSlug = (tenantSlug ?? '').trim().toLowerCase();
  const companyUrl = cleanSlug ? `${origin}/${cleanSlug}` : '';
  const qrInstallUrl = companyUrl ? `${companyUrl}?install=1` : '';
  const appLabel = formatTenantAppName(tenantName, tenantShortName);

  const whatsappMessage = companyUrl
    ? `Hi, please login to ${tenantName ? `${tenantName} ` : ''}Attendance using your mobile number and register your photo for attendance:\n${companyUrl}\n\nPlease install the app on your phone when prompted for quick daily attendance.`
    : '';
  const whatsappHref = whatsappMessage
    ? `https://wa.me/?text=${encodeURIComponent(whatsappMessage)}`
    : '';

  const handleCopy = async () => {
    if (!companyUrl) return;
    try {
      await navigator.clipboard.writeText(companyUrl);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = companyUrl;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => {
    if (!qrOpen || !qrInstallUrl || !canvasRef.current) return;
    let cancelled = false;
    const canvas = canvasRef.current;
    const size = 320;

    const renderQrWithCenterBadge = async () => {
      await QRCode.toCanvas(canvas, qrInstallUrl, {
        width: size,
        margin: 2,
        errorCorrectionLevel: 'H',
        color: {
          dark: '#065f46',
          light: '#ffffff',
        },
      });
      if (cancelled) return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const boxSize = Math.round(size * 0.23);
      const boxX = Math.round((size - boxSize) / 2);
      const boxY = Math.round((size - boxSize) / 2);

      // White padded rounded badge with subtle emerald border for clean contrast
      ctx.save();
      drawRoundedRect(ctx, boxX, boxY, boxSize, boxSize, 12);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#059669';
      ctx.stroke();
      ctx.restore();

      const drawInitialsFallback = () => {
        const innerPad = 6;
        const innerSize = boxSize - innerPad * 2;
        ctx.save();
        drawRoundedRect(ctx, boxX + innerPad, boxY + innerPad, innerSize, innerSize, 8);
        ctx.fillStyle = '#065f46';
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(getInitials(tenantName, cleanSlug), size / 2, size / 2 + 1);
        ctx.restore();
      };

      if (tenantLogoUrl) {
        await new Promise<void>((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            if (!cancelled) {
              const pad = 7;
              const maxW = boxSize - pad * 2;
              const maxH = boxSize - pad * 2;
              const ratio = Math.min(maxW / (img.width || 1), maxH / (img.height || 1));
              const drawW = Math.round((img.width || maxW) * ratio);
              const drawH = Math.round((img.height || maxH) * ratio);
              const drawX = Math.round((size - drawW) / 2);
              const drawY = Math.round((size - drawH) / 2);
              ctx.drawImage(img, drawX, drawY, drawW, drawH);
            }
            resolve();
          };
          img.onerror = () => {
            if (!cancelled) drawInitialsFallback();
            resolve();
          };
          img.src = tenantLogoUrl;
        });
      } else {
        drawInitialsFallback();
      }

      if (!cancelled) {
        try {
          setQrPngUrl(canvas.toDataURL('image/png'));
        } catch {
          setQrPngUrl(null);
        }
      }
    };

    renderQrWithCenterBadge().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [qrOpen, qrInstallUrl, tenantLogoUrl, tenantName, cleanSlug]);

  const handlePrintPoster = () => {
    if (!qrPngUrl) return;
    const win = window.open('', '_blank', 'width=520,height=680');
    if (!win) return;
    const safeOrg = (tenantName || 'Company Attendance')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const safeApp = appLabel
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const safeUrl = companyUrl
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    win.document.write(`<!doctype html>
<html>
<head>
  <title>${safeOrg} — QR Code</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 32px; display: flex; justify-content: center; background: #fff; color: #0f172a; }
    .card { border: 2px solid #059669; border-radius: 20px; padding: 28px; max-width: 380px; text-align: center; }
    h1 { margin: 0 0 4px; font-size: 20px; color: #065f46; }
    .sub { margin: 0 0 18px; font-size: 13px; color: #475569; font-weight: 600; }
    img { width: 260px; height: 260px; border-radius: 12px; border: 1px solid #e2e8f0; }
    .url { margin: 14px 0 8px; font-family: monospace; font-size: 12px; color: #065f46; word-break: break-all; font-weight: 600; }
    .hint { margin: 0; font-size: 12px; color: #475569; line-height: 1.45; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${safeOrg}</h1>
    <p class="sub">${safeApp}</p>
    <img src="${qrPngUrl}" alt="Company QR Code" />
    <p class="url">${safeUrl}</p>
    <p class="hint">Scan with your phone camera to install the ${safeApp} app, then login with your mobile number &amp; register your face photo.</p>
  </div>
  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`);
    win.document.close();
  };

  if (!companyUrl) return null;

  return (
    <>
      <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-1.5 py-1">
        <a
          href={companyUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={companyUrl}
          className="hidden max-w-[200px] truncate px-1.5 font-mono text-[11px] font-semibold text-emerald-800 hover:underline md:inline lg:max-w-[290px]"
        >
          {companyUrl}
        </a>

        <button
          type="button"
          onClick={handleCopy}
          title={copied ? 'Copied!' : `Copy ${companyUrl}`}
          aria-label="Copy company login link"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 transition hover:bg-white hover:text-slate-900"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-600" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setQrOpen(true)}
          title="Company QR code"
          aria-label="Open company QR code"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-emerald-700 transition hover:bg-white hover:text-emerald-900"
        >
          <QrCode className="h-3.5 w-3.5" />
        </button>

        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          title="Share on WhatsApp"
          aria-label="Share on WhatsApp"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#25D366] text-white transition hover:bg-[#1ebe5d]"
        >
          <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            className="h-3.5 w-3.5"
            aria-hidden="true"
          >
            <path d="M12.03 2C6.51 2 2.02 6.49 2.02 12.01c0 1.76.46 3.48 1.34 5L2 22l5.12-1.34a9.97 9.97 0 0 0 4.91 1.29h.01c5.52 0 10.01-4.49 10.01-10.01C22.05 6.49 17.55 2 12.03 2Zm5.83 14.23c-.25.7-1.44 1.33-2 1.42-.51.08-1.17.11-1.88-.12-.43-.14-.99-.32-1.71-.63-3.01-1.3-4.97-4.33-5.12-4.53-.15-.2-1.22-1.62-1.22-3.09 0-1.47.77-2.2 1.04-2.5.27-.3.6-.37.8-.37.2 0 .4 0 .57.01.18.01.43-.07.67.51.25.6.85 2.07.92 2.22.08.15.13.32.02.52-.1.2-.15.32-.3.5-.15.17-.32.39-.45.52-.15.15-.31.31-.13.62.18.3.78 1.29 1.68 2.09 1.15 1.03 2.13 1.35 2.43 1.5.3.15.48.12.66-.08.18-.2.75-.88.95-1.18.2-.3.4-.25.67-.15.27.1 1.74.82 2.04.97.3.15.5.22.57.35.08.12.08.72-.17 1.42Z" />
          </svg>
        </a>
      </div>

      {qrOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setQrOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white p-5 text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-2 text-left">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {tenantName || 'Company'} QR Code
                </h3>
                <p className="text-[11px] font-medium text-emerald-700">{appLabel}</p>
              </div>
              <button
                type="button"
                onClick={() => setQrOpen(false)}
                aria-label="Close QR modal"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mx-auto inline-flex rounded-2xl border-2 border-emerald-600/30 bg-emerald-50/40 p-3">
              <canvas
                ref={canvasRef}
                width={320}
                height={320}
                className="h-[240px] w-[240px] rounded-xl bg-white shadow-xs"
              />
            </div>

            <p className="mt-3 break-all font-mono text-xs font-semibold text-emerald-800">
              {companyUrl}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Scan with phone camera to open login, register face photo &amp; install the app.
            </p>

            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {qrPngUrl && (
                <a
                  href={qrPngUrl}
                  download={`${cleanSlug}-attendance-qr.png`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download PNG
                </a>
              )}
              {qrPngUrl && (
                <button
                  type="button"
                  onClick={handlePrintPoster}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
