'use client';

import { useEffect, useRef, useState } from 'react';
import { Globe, Mail, Phone } from 'lucide-react';

export const TRUSTWORK_BRAND = {
  website: 'trustwork.co.in',
  email: 'support@trustwork.co.in',
  phone: '9353010107',
  confidential: 'Confidential | Authorized use only',
} as const;

interface TrustWorkLogoButtonProps {
  align?: 'left' | 'right' | 'center';
}

export function TrustWorkLogoButton({ align = 'right' }: TrustWorkLogoButtonProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const positionClass =
    align === 'left'
      ? 'left-0'
      : align === 'center'
        ? 'left-1/2 -translate-x-1/2'
        : 'right-0';

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="TrustWork Solutions contact details"
        className="flex items-center rounded-lg bg-white px-2 py-1 shadow-sm transition hover:opacity-95 focus:outline-none focus:ring-2 focus:ring-blue-400"
      >
        <img
          src="/trustwork-logo.png"
          alt="TrustWork Solutions"
          className="h-5 w-auto shrink-0"
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="TrustWork contact information"
          className={`absolute ${positionClass} z-50 mt-2 w-60 rounded-xl border border-slate-200 bg-white p-3 text-left text-xs text-slate-700 shadow-lg`}
        >
          <p className="mb-2 font-semibold text-slate-900">TrustWork Solutions</p>
          <div className="space-y-1.5">
            <a
              href={`https://${TRUSTWORK_BRAND.website}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-slate-700 hover:bg-slate-50 hover:text-blue-600"
            >
              <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>{TRUSTWORK_BRAND.website}</span>
            </a>
            <a
              href={`mailto:${TRUSTWORK_BRAND.email}`}
              className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-slate-700 hover:bg-slate-50 hover:text-blue-600"
            >
              <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="truncate">{TRUSTWORK_BRAND.email}</span>
            </a>
            <a
              href={`tel:${TRUSTWORK_BRAND.phone}`}
              className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-slate-700 hover:bg-slate-50 hover:text-blue-600"
            >
              <Phone className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>{TRUSTWORK_BRAND.phone}</span>
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
