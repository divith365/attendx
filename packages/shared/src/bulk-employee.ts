export type BulkLocationMode = 'all' | 'none' | 'selected';

export const PHONE_FORMAT_ERROR =
  'Enter a valid 10-digit mobile number starting with 6, 7, 8, or 9.';

/**
 * Cleans live user input (or pasted "+91 98765-43210" / "09876543210") into up to 10 digits.
 */
export function sanitizeTenDigitPhoneInput(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits.slice(0, 10);
}

/**
 * Normalizes a phone string into a strict 10-digit mobile number (e.g. "9876543210").
 * Requires first digit 6–9 and rejects repeated single-digit dummy numbers (e.g. "9999999999").
 * Strips spaces, dashes, parentheses, dots, a leading "+91"/"91" (when 12 digits),
 * or a leading "0" (when 11 digits). Returns null if invalid.
 */
export function normalizeTenDigitPhone(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  let str: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    str = String(Math.trunc(raw));
  } else {
    str = String(raw);
  }

  let digits = str.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  if (!/^[6-9]\d{9}$/.test(digits)) {
    return null;
  }
  if (/^(\d)\1{9}$/.test(digits)) {
    return null;
  }
  return digits;
}

/**
 * Derives the default 6-digit temporary PIN from the last 6 digits of a phone number.
 */
export function deriveDefaultPinFromPhone(phone10: string): string {
  const digits = phone10.replace(/\D/g, '');
  return digits.slice(-6);
}

/**
 * Resolves a Shift cell from bulk import.
 * Blank, "no shift", "<no-shift>", "none", or "-" maps to null (no shift restriction).
 */
export function parseShiftCell(
  raw: unknown,
  shifts: Array<{ id: string; name: string }>
): { ok: true; shiftId: string | null; label: string } | { ok: false; error: string } {
  const text = String(raw ?? '').trim();
  const lower = text.toLowerCase();
  if (!text || lower === 'no shift' || lower === '<no-shift>' || lower === 'no-shift' || lower === 'none' || lower === '-') {
    return { ok: true, shiftId: null, label: 'No shift' };
  }

  const found = shifts.find((s) => s.name.trim().toLowerCase() === lower);
  if (!found) {
    return { ok: false, error: `Unknown shift "${text}"` };
  }
  return { ok: true, shiftId: found.id, label: found.name };
}

/**
 * Resolves a Locations cell from bulk import.
 * - Blank, "all", "<all location>", "<all locations>", "all locations" -> mode: 'all'
 * - "none", "<none>", "no location", "no locations" -> mode: 'none'
 * - Comma/semicolon-separated site names -> mode: 'selected'
 */
export function parseLocationsCell(
  raw: unknown,
  activeLocations: Array<{ id: string; name: string }>
):
  | { ok: true; mode: BulkLocationMode; locationIds: string[]; label: string }
  | { ok: false; error: string } {
  const text = String(raw ?? '').trim();
  const lower = text.toLowerCase();

  if (
    !text ||
    lower === 'all' ||
    lower === '<all location>' ||
    lower === '<all locations>' ||
    lower === 'all location' ||
    lower === 'all locations'
  ) {
    return {
      ok: true,
      mode: 'all',
      locationIds: activeLocations.map((l) => l.id),
      label:
        activeLocations.length > 0
          ? `All (${activeLocations.length})`
          : 'All (auto-assigned when added)',
    };
  }

  if (
    lower === 'none' ||
    lower === '<none>' ||
    lower === 'no location' ||
    lower === 'no locations'
  ) {
    return {
      ok: true,
      mode: 'none',
      locationIds: [],
      label: 'None',
    };
  }

  const tokens = text
    .split(/[,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    return { ok: false, error: 'Invalid location value' };
  }

  const matchedIds: string[] = [];
  const matchedNames: string[] = [];
  const missing: string[] = [];

  for (const token of tokens) {
    const loc = activeLocations.find((l) => l.name.trim().toLowerCase() === token.toLowerCase());
    if (!loc) {
      missing.push(token);
    } else if (!matchedIds.includes(loc.id)) {
      matchedIds.push(loc.id);
      matchedNames.push(loc.name);
    }
  }

  if (missing.length > 0) {
    return { ok: false, error: `Unknown location(s): ${missing.join(', ')}` };
  }

  return {
    ok: true,
    mode: 'selected',
    locationIds: matchedIds,
    label: matchedNames.join(', '),
  };
}

/**
 * Resolves a WFH Allowed cell from bulk import.
 */
export function parseWfhCell(
  raw: unknown
): { ok: true; value: 0 | 1 } | { ok: false; error: string } {
  const lower = String(raw ?? '').trim().toLowerCase();
  if (!lower || lower === 'no' || lower === 'n' || lower === 'false' || lower === '0') {
    return { ok: true, value: 0 };
  }
  if (lower === 'yes' || lower === 'y' || lower === 'true' || lower === '1') {
    return { ok: true, value: 1 };
  }
  return { ok: false, error: `Invalid WFH value "${String(raw ?? '').trim()}" (use Yes or No)` };
}
