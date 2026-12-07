export async function storeTenantLogo(
  bucket: R2Bucket,
  tenantId: string,
  file: { arrayBuffer: () => Promise<ArrayBuffer>; type?: string }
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
  return { key: r2Key };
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
