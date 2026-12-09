'use client';

import { Search, X } from 'lucide-react';

/**
 * Case-insensitive substring match against one or more searchable fields.
 */
export function matchesSearchQuery(
  query: string,
  fields: Array<string | number | null | undefined>
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => (f != null ? String(f).toLowerCase().includes(q) : false));
}

/**
 * Compact inline search input designed to sit inside existing toolbars without wrapping onto extra lines.
 */
export function CompactSearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  className = 'w-40 sm:w-44',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div className={`relative inline-flex items-center ${className}`}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400"
      />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-7 pr-6 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={`Clear ${ariaLabel.toLowerCase()}`}
          className="absolute right-1.5 rounded p-0.5 text-slate-400 hover:text-slate-600"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}
