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
  const Icon = sortDir === 'asc' ? ArrowUp : sortDir === 'desc' ? ArrowDown : ArrowUpDown;
  const sortLabel =
    sortDir === 'asc'
      ? 'Sorted A to Z (click for Z to A)'
      : sortDir === 'desc'
        ? 'Sorted Z to A (click to reset)'
        : `Sort by ${label.toLowerCase()}`;

  return (
    <th className={className}>
      <button
        type="button"
        onClick={onToggle}
        title={sortLabel}
        aria-label={sortLabel}
        className={`inline-flex items-center gap-1 uppercase transition hover:text-slate-900 ${
          sortDir ? 'text-blue-600' : ''
        }`}
      >
        <span>{label}</span>
        <Icon className="h-3 w-3 shrink-0" />
      </button>
    </th>
  );
}
