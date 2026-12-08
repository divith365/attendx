export function deriveLogo192Key(logoR2Key: string | null | undefined): string | null {
  if (!logoR2Key || !logoR2Key.toLowerCase().endsWith('.png')) return null;
  return logoR2Key.replace(/\.png$/i, '_192.png');
}

export function readPngDimensions(
  buf: ArrayBuffer | Uint8Array
): { width: number; height: number } | null {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.byteLength < 24) return null;
  // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

export async function storeTenantLogo(
  bucket: R2Bucket,
  tenantId: string,
  file: { arrayBuffer: () => Promise<ArrayBuffer>; type?: string },
  file192?: { arrayBuffer: () => Promise<ArrayBuffer>; type?: string } | null
): Promise<{ key?: string; error?: string }> {
  const buf = await file.arrayBuffer();
  if (buf.byteLength === 0) return {};
  if (buf.byteLength > 1024 * 1024) {
    return { error: 'Tenant logo exceeds 1 MB limit' };
  }
  const mime = (file.type || 'image/png').toLowerCase();
  const ext =
    mime.includes('jpeg') || mime.includes('jpg')
      ? 'jpg'
      : mime.includes('webp')
        ? 'webp'
        : 'png';
  const r2Key = `tenants/${tenantId}/logo/${crypto.randomUUID()}.${ext}`;
  await bucket.put(r2Key, buf, {
    httpMetadata: { contentType: mime.startsWith('image/') ? mime : 'image/png' },
  });

  if (file192 && ext === 'png') {
    const buf192 = await file192.arrayBuffer();
    if (buf192.byteLength > 0 && buf192.byteLength <= 512 * 1024) {
      const key192 = deriveLogo192Key(r2Key);
      if (key192) {
        await bucket.put(key192, buf192, {
          httpMetadata: { contentType: 'image/png' },
        });
      }
    }
  }
  return { key: r2Key };
}

export async function deleteTenantLogo(bucket: R2Bucket, logoR2Key: string | null | undefined): Promise<void> {
  if (!logoR2Key) return;
  await bucket.delete(logoR2Key).catch(() => {});
  const key192 = deriveLogo192Key(logoR2Key);
  if (key192) {
    await bucket.delete(key192).catch(() => {});
  }
}

export function extractLogoVersion(logoR2Key: string | null | undefined): string | null {
  if (!logoR2Key) return null;
  const filename = logoR2Key.split('/').pop() || '';
  const stem = filename.split('.')[0];
  return stem || '1';
}

export function inferImageMimeType(key: string | null | undefined, fallback = 'image/png'): string {
  if (!key) return fallback;
  const lower = key.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  return fallback;
}
