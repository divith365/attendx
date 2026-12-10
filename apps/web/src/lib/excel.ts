import type { WorkSheet } from 'xlsx';

function colRefToIndex(cellRef: string): number {
  const letters = cellRef.replace(/[^A-Z]/gi, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function rowRefToIndex(cellRef: string): number {
  const num = Number(cellRef.replace(/[^0-9]/g, ''));
  return Number.isFinite(num) && num > 0 ? num - 1 : 0;
}

function indexToColRef(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Sets column widths (`!cols`) on a SheetJS worksheet based on header and cell content lengths.
 */
export function autoFitSheetColumns(
  ws: WorkSheet,
  options?: { minWidth?: number; maxWidth?: number; padding?: number }
): void {
  const ref = ws['!ref'];
  if (!ref) return;

  const minWidth = options?.minWidth ?? 10;
  const maxWidth = options?.maxWidth ?? 48;
  const padding = options?.padding ?? 3;

  const [startRef, endRef] = ref.split(':');
  const sCol = colRefToIndex(startRef);
  const eCol = colRefToIndex(endRef || startRef);
  const sRow = rowRefToIndex(startRef);
  const eRow = rowRefToIndex(endRef || startRef);

  const widths: number[] = [];
  for (let c = sCol; c <= eCol; c++) {
    let maxLen = minWidth - padding;
    const colLetter = indexToColRef(c);
    for (let r = sRow; r <= eRow; r++) {
      const cell = ws[`${colLetter}${r + 1}`] as { w?: string; v?: unknown } | undefined;
      if (!cell || cell.v === undefined || cell.v === null) continue;
      const str = typeof cell.w === 'string' && cell.w.length > 0 ? cell.w : String(cell.v);
      for (const line of str.split(/\r?\n/)) {
        if (line.length > maxLen) {
          maxLen = line.length;
        }
      }
    }
    widths.push(Math.min(maxWidth, Math.max(minWidth, maxLen + padding)));
  }

  ws['!cols'] = widths.map((wch) => ({ wch }));
}
