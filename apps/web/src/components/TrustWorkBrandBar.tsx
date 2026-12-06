'use client';

export const TRUSTWORK_BRAND = {
  website: 'trustwork.co.in',
  email: 'support@trustwork.co.in',
  phone: '9353010107',
  confidential: 'Confidential | Authorized use only',
} as const;

export function TrustWorkBrandBar({ compact = false }: { compact?: boolean }) {
  return (
    <div className="w-full border-b border-slate-200 bg-white text-slate-600">
      <div
        className={`mx-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 ${
          compact ? 'max-w-lg py-1.5' : 'max-w-6xl px-4 py-1.5'
        }`}
      >
        <img
          src="/trustwork-logo.png"
          alt="TrustWork Solutions"
          className={compact ? 'h-5 w-auto shrink-0' : 'h-6 w-auto shrink-0'}
        />
        <div
          className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-500 ${
            compact ? 'text-[10px]' : 'text-[11px]'
          }`}
        >
          <span className="font-medium text-slate-700">{TRUSTWORK_BRAND.website}</span>
          <span aria-hidden="true">&middot;</span>
          <span>{TRUSTWORK_BRAND.email}</span>
          <span aria-hidden="true">&middot;</span>
          <span>{TRUSTWORK_BRAND.phone}</span>
          <span aria-hidden="true">&middot;</span>
          <span className="font-semibold text-slate-600">{TRUSTWORK_BRAND.confidential}</span>
        </div>
      </div>
    </div>
  );
}
