'use client';

import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';

export type EmployeeSortDir = 'asc' | 'desc' | null;

export function nextEmployeeSortDir(current: EmployeeSortDir): EmployeeSortDir {
  if (current === null) return 'asc';
  if (current === 'asc') return 'desc';
  return null;
}

/**
 * Sorts items by employee name while preserving relative order when sortDir is null or names match.
 */
export function sortByEmployeeName<T>(
  items: T[],
  sortDir: EmployeeSortDir,
  getName: (item: T) => string
): T[] {
  if (!sortDir) return items;
  const dir = sortDir === 'asc' ? 1 : -1;
  return [...items].sort(
    (a, b) => getName(a).localeCompare(getName(b), undefined, { sensitivity: 'base' }) * dir
  );
}

/**
 * Sorts items by a nullable number, keeping missing/non-finite values at the bottom
 * regardless of sort direction.
 */
export function sortByNullableNumber<T>(
  items: T[],
  sortDir: EmployeeSortDir,
  getValue: (item: T) => number | null | undefined
): T[] {
  if (!sortDir) return items;
  const dir = sortDir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    const va = getValue(a);
    const vb = getValue(b);
    const aValid = typeof va === 'number' && Number.isFinite(va);
    const bValid = typeof vb === 'number' && Number.isFinite(vb);
    if (!aValid && !bValid) return 0;
    if (!aValid) return 1;
    if (!bValid) return -1;
    return (va - vb) * dir;
  });
}

/**
 * Clickable table header cell button for sorting any column.
 */
export function SortableColumnHeader({
  label,
  sortDir,
  onToggle,
  className = 'px-2.5 py-2.5',
  ascLabel,
  descLabel,
}: {
  label: string;
  sortDir: EmployeeSortDir;
  onToggle: () => void;
  className?: string;
  ascLabel?: string;
  descLabel?: string;
}) {
  const Icon = sortDir === 'asc' ? ArrowUp : sortDir === 'desc' ? ArrowDown : ArrowUpDown;
  const sortLabel =
    sortDir === 'asc'
      ? (ascLabel ?? `Sorted by ${label} ascending (click for descending)`)
      : sortDir === 'desc'
        ? (descLabel ?? `Sorted by ${label} descending (click to reset)`)
        : `Sort by ${label.toLowerCase()}`;

  return (
    <th className={className}>
      <button
        type="button"
        onClick={onToggle}
        title={sortLabel}
        aria-label={sortLabel}
        className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap uppercase transition hover:text-slate-900 ${
          sortDir ? 'text-blue-600' : ''
        }`}
      >
        <span>{label}</span>
        <Icon className="h-3 w-3 shrink-0" />
      </button>
    </th>
  );
}

/**
 * Clickable table header cell button for sorting by Employee name.
 */
export function SortableEmployeeHeader({
  label = 'Employee',
  sortDir,
  onToggle,
  className = 'px-2.5 py-2.5',
}: {
  label?: string;
  sortDir: EmployeeSortDir;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <SortableColumnHeader
      label={label}
      sortDir={sortDir}
      onToggle={onToggle}
      className={className}
      ascLabel="Sorted A to Z (click for Z to A)"
      descLabel="Sorted Z to A (click to reset)"
    />
  );
}
