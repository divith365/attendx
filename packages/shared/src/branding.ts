/**
 * Derives a concise company short name (<= 16 chars) for PWA app icon labels.
 * Uses the custom short_name if set, otherwise extracts the leading word(s) of the company name.
 */
export function deriveTenantShortName(
  companyName: string,
  customShortName?: string | null
): string {
  const custom = (customShortName || '').trim();
  if (custom.length > 0) {
    return custom.slice(0, 16);
  }
  const clean = (companyName || '').trim();
  if (!clean) return 'AttendX';

  const words = clean.split(/\s+/).filter(Boolean);
  const first = (words[0] || '').replace(/^[,.\-&/]+|[,.\-&/]+$/g, '');
  if (first.length >= 2) {
    return first.slice(0, 16);
  }
  if (words.length >= 2) {
    return `${words[0]} ${words[1]}`.slice(0, 16);
  }
  return clean.slice(0, 16);
}

/**
 * Formats the display/home-screen PWA app name as "<Company ShortName> AttendX".
 */
export function formatTenantAppName(
  companyName?: string | null,
  customShortName?: string | null
): string {
  if (!companyName?.trim() && !customShortName?.trim()) {
    return 'AttendX';
  }
  const short = deriveTenantShortName(companyName || '', customShortName);
  if (short.toLowerCase().includes('attendx')) {
    return short;
  }
  return `${short} AttendX`;
}
