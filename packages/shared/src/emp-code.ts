export const DEFAULT_EMP_CODE_START = 'EMP001';

export interface ParsedEmpCodePattern {
  prefix: string;
  startNum: number;
  padWidth: number;
}

/**
 * Validates that a configurable first employee code is non-empty, <= 24 chars,
 * and ends with at least one ASCII digit so subsequent codes can increment.
 */
export function isValidEmpCodeStart(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= 24 && /\d$/.test(trimmed);
}

/**
 * Splits a starting employee code (e.g. "EMP001", "ACME-100", "1001") into its
 * static prefix, starting number, and zero-padding width.
 */
export function parseEmpCodeStart(startCode: string): ParsedEmpCodePattern {
  const trimmed = startCode.trim() || DEFAULT_EMP_CODE_START;
  const match = /^(.*?)(\d+)$/.exec(trimmed);
  if (!match) {
    return {
      prefix: trimmed,
      startNum: 1,
      padWidth: 3,
    };
  }
  const prefix = match[1];
  const digits = match[2];
  const parsed = Number(digits);
  return {
    prefix,
    startNum: Number.isFinite(parsed) ? parsed : 1,
    padWidth: digits.length,
  };
}

export function formatEmpCode(prefix: string, num: number, padWidth: number): string {
  const safeNum = Math.max(0, Math.floor(num));
  return `${prefix}${String(safeNum).padStart(padWidth, '0')}`;
}

/**
 * Computes the next unused employee code for a tenant given the configured
 * starting code and all existing employee codes (active and inactive).
 */
export function computeNextEmpCode(startCode: string, existingCodes: string[]): string {
  const { prefix, startNum, padWidth } = parseEmpCodeStart(startCode);
  const prefixLower = prefix.toLowerCase();
  const existingLower = new Set<string>();
  let maxNum = -1;

  for (const raw of existingCodes) {
    const code = raw.trim();
    if (!code) continue;
    existingLower.add(code.toLowerCase());

    if (prefix.length === 0) {
      if (/^\d+$/.test(code)) {
        const n = Number(code);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
      continue;
    }

    if (code.length > prefix.length && code.slice(0, prefix.length).toLowerCase() === prefixLower) {
      const rest = code.slice(prefix.length);
      if (/^\d+$/.test(rest)) {
        const n = Number(rest);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    }
  }

  let nextNum = Math.max(startNum, maxNum + 1);
  while (existingLower.has(formatEmpCode(prefix, nextNum, padWidth).toLowerCase())) {
    nextNum += 1;
  }

  return formatEmpCode(prefix, nextNum, padWidth);
}

/**
 * Returns the first `count` sequential codes starting from `startCode` for UI previews.
 */
export function previewEmpCodeSequence(startCode: string, count = 3): string[] {
  const { prefix, startNum, padWidth } = parseEmpCodeStart(startCode);
  return Array.from({ length: count }, (_, idx) => formatEmpCode(prefix, startNum + idx, padWidth));
}
