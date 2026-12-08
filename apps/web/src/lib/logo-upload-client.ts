'use client';

/**
 * Normalizes any uploaded company logo image into a crisp square 512x512 PNG
 * (centered with gentle padding so wide/tall logos work cleanly as PWA app icons).
 */
export async function normalizeLogoToPng(
  file: File,
  size = 512
): Promise<{ blob: Blob; previewUrl: string }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid or unsupported image file'));
      el.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas unavailable');
    }

    // Fill crisp white canvas behind non-PNG photos or center transparently for PNGs
    if (!file.type.toLowerCase().includes('png')) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
    }

    const pad = Math.round(size * 0.08);
    const maxDim = size - pad * 2;
    const scale = Math.min(maxDim / Math.max(1, img.width), maxDim / Math.max(1, img.height));
    const drawW = Math.round(img.width * scale);
    const drawH = Math.round(img.height * scale);
    const dx = Math.round((size - drawW) / 2);
    const dy = Math.round((size - drawH) / 2);
    ctx.drawImage(img, dx, dy, drawW, drawH);

    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode logo PNG'))),
        'image/png'
      )
    );
    const previewUrl = URL.createObjectURL(blob);
    return { blob, previewUrl };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function normalizeLogoPair(file: File): Promise<{
  blob512: Blob;
  blob192: Blob;
  previewUrl: string;
}> {
  const [res512, res192] = await Promise.all([
    normalizeLogoToPng(file, 512),
    normalizeLogoToPng(file, 192),
  ]);
  URL.revokeObjectURL(res192.previewUrl);
  return {
    blob512: res512.blob,
    blob192: res192.blob,
    previewUrl: res512.previewUrl,
  };
}
