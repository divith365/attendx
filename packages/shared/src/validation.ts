const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const EMAIL_LABEL_RE = /^[a-z0-9-]+$/;
const EMAIL_TLD_RE = /^[a-z]{2,}$/;

/**
 * Normalizes and strictly validates an email address.
 * Returns lowercased trimmed email if valid, or null if invalid.
 */
export function normalizeEmailInput(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  if (!v || v.length > 120 || /\s/.test(v)) return null;

  const atIdx = v.indexOf('@');
  if (atIdx <= 0 || atIdx !== v.lastIndexOf('@')) return null;

  const local = v.slice(0, atIdx);
  const domain = v.slice(atIdx + 1);

  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return null;
  }
  if (!EMAIL_LOCAL_RE.test(local)) return null;

  if (
    domain.length < 4 ||
    domain.length > 253 ||
    !domain.includes('.') ||
    domain.startsWith('.') ||
    domain.endsWith('.') ||
    domain.includes('..')
  ) {
    return null;
  }

  const labels = domain.split('.');
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (
      !label ||
      label.length > 63 ||
      label.startsWith('-') ||
      label.endsWith('-') ||
      !EMAIL_LABEL_RE.test(label)
    ) {
      return null;
    }
  }

  const tld = labels[labels.length - 1];
  if (!EMAIL_TLD_RE.test(tld)) return null;

  return v;
}

/**
 * Returns true if the given email address is valid.
 */
export function isValidEmail(email: string): boolean {
  return normalizeEmailInput(email) !== null;
}
