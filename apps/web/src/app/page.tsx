'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Building2, Mail, Phone, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { SessionUser } from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';
import { TRUSTWORK_BRAND, TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';

export default function HomePage() {
  const router = useRouter();
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [slug, setSlug] = useState('');
  const [checkingSlug, setCheckingSlug] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFoundSlug, setNotFoundSlug] = useState<string | null>(null);

  useEffect(() => {
    const saved = (window.localStorage.getItem('att_last_tenant') || '').trim().toLowerCase();
    if (saved) setSlug(saved);

    apiRequest<{ user: SessionUser }>('/api/auth/me')
      .then(({ user }) => {
        if (user.must_change_pin) {
          router.replace('/change-pin');
        } else if (user.role === 'superadmin') {
          router.replace('/superadmin');
        } else if (user.role === 'admin') {
          router.replace('/admin');
        } else {
          router.replace('/employee');
        }
      })
      .catch(() => {
        setCheckingAuth(false);
      });
  }, [router]);

  const handleContinue = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = slug.trim().toLowerCase().replace(/^\/+/, '');
    if (clean.length < 2) {
      setError('Enter your company code (at least 2 characters).');
      return;
    }

    setError(null);
    setNotFoundSlug(null);
    setCheckingSlug(true);
    try {
      const res = await apiRequest<{ tenant: { slug: string; name: string; status: string } }>(
        `/api/tenants/resolve?slug=${encodeURIComponent(clean)}`
      );
      window.localStorage.setItem('att_last_tenant', res.tenant.slug);
      router.push(`/login?tenant=${encodeURIComponent(res.tenant.slug)}`);
    } catch (err) {
      setNotFoundSlug(clean);
      setError(
        err instanceof ApiError && err.status === 404
          ? `Company "${clean}" was not found.`
          : err instanceof ApiError
            ? err.message
            : 'Unable to verify company code right now.'
      );
    } finally {
      setCheckingSlug(false);
    }
  };

  if (checkingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="text-sm text-slate-500">Loading AttendX...</div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-gradient-to-br from-slate-100 via-blue-50 to-indigo-100">
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-10">
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-xl sm:p-8">
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
              <ShieldCheck className="h-7 w-7" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">AttendX</h1>
            <p className="mt-1 text-xs text-slate-500">
              Enter your company code to continue to your organization login
            </p>
          </div>

          <form onSubmit={handleContinue} className="space-y-3.5">
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
                Company Code (Slug)
              </label>
              <div className="relative">
                <Building2 className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  required
                  autoFocus
                  value={slug}
                  onChange={(e) => {
                    setSlug(e.target.value.toLowerCase());
                    setError(null);
                    setNotFoundSlug(null);
                  }}
                  placeholder="e.g. kunchur"
                  className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                />
              </div>
            </div>

            {error && (
              <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-semibold">{error}</p>
                <p>
                  {notFoundSlug
                    ? 'Double-check your company code with your Admin, or contact TrustWork Solutions to register your organization:'
                    : 'Need help? Contact TrustWork Solutions:'}
                </p>
                <div className="flex flex-wrap gap-3 pt-0.5 font-medium text-blue-700">
                  <a
                    href={`mailto:${TRUSTWORK_BRAND.email}`}
                    className="inline-flex items-center gap-1 hover:underline"
                  >
                    <Mail className="h-3.5 w-3.5" /> {TRUSTWORK_BRAND.email}
                  </a>
                  <a
                    href={`tel:${TRUSTWORK_BRAND.phone}`}
                    className="inline-flex items-center gap-1 hover:underline"
                  >
                    <Phone className="h-3.5 w-3.5" /> {TRUSTWORK_BRAND.phone}
                  </a>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={checkingSlug}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60"
            >
              {checkingSlug ? 'Checking company...' : 'Continue to Company Login'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="rounded-xl border border-slate-100 bg-slate-50 px-3.5 py-2.5 text-center text-[11px] text-slate-600">
            Don&apos;t have a company code? Contact{' '}
            <a
              href={`https://${TRUSTWORK_BRAND.website}`}
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-blue-600 hover:underline"
            >
              TrustWork Solutions
            </a>{' '}
            ({TRUSTWORK_BRAND.phone} &middot; {TRUSTWORK_BRAND.email})
          </div>

          <div className="border-t border-slate-100 pt-4">
            <Link
              href="/superadmin/login"
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-purple-200 bg-purple-50 py-2.5 text-xs font-semibold text-purple-800 transition hover:bg-purple-100"
            >
              <ShieldAlert className="h-4 w-4 text-purple-700" />
              Platform Superadmin Login
            </Link>
          </div>
        </div>

        <div className="mt-5">
          <TrustWorkLogoButton align="center" />
        </div>
      </div>
    </div>
  );
}
