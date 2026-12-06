'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Building2, KeyRound, Phone, ShieldCheck, UserCheck } from 'lucide-react';
import type { SessionUser } from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';
import { ensureDeviceId, requestPersistentStorage } from '@/lib/device-id';

export default function LoginPage() {
  const router = useRouter();
  const [role, setRole] = useState<'employee' | 'admin'>('employee');
  const [tenantSlug, setTenantSlug] = useState('');
  const [tenantName, setTenantName] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const qTenant = params.get('tenant');
    const saved = window.localStorage.getItem('att_last_tenant') || '';
    const initial = (qTenant || saved).trim().toLowerCase();
    if (initial) {
      setTenantSlug(initial);
      resolveTenant(initial);
    }
  }, []);

  const resolveTenant = async (slug: string) => {
    const clean = slug.trim().toLowerCase();
    if (clean.length < 2) {
      setTenantName(null);
      return;
    }
    try {
      const res = await apiRequest<{ tenant: { name: string; status: string } }>(
        `/api/tenants/resolve?slug=${encodeURIComponent(clean)}`
      );
      setTenantName(
        res.tenant.status === 'active'
          ? res.tenant.name
          : `${res.tenant.name} (Suspended)`
      );
    } catch {
      setTenantName(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const cleanSlug = tenantSlug.trim().toLowerCase();
      const res = await apiRequest<{ user: SessionUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          tenant_slug: cleanSlug,
          phone: phone.trim(),
          pin: pin.trim(),
          role,
        }),
      });

      window.localStorage.setItem('att_last_tenant', cleanSlug);
      await ensureDeviceId();
      await requestPersistentStorage();

      if (res.user.must_change_pin) {
        router.push('/change-pin');
      } else if (res.user.role === 'admin') {
        router.push('/admin');
      } else {
        router.push('/employee');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in. Check your connection.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-900 px-4 py-10">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl sm:p-8">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-600 text-white">
            <ShieldCheck className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">FaceFence Attendance</h1>
          <p className="mt-1 text-sm text-slate-500">
            Sign in to your organization workspace
          </p>
        </div>

        <div className="mb-5 grid grid-cols-2 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setRole('employee')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-medium transition ${
              role === 'employee'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <UserCheck className="h-4 w-4" />
            Employee
          </button>
          <button
            type="button"
            onClick={() => setRole('admin')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-medium transition ${
              role === 'admin'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="h-4 w-4" />
            Tenant Admin
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
              Organization Code (Slug)
            </label>
            <div className="relative">
              <Building2 className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input
                type="text"
                required
                value={tenantSlug}
                onChange={(e) => setTenantSlug(e.target.value.toLowerCase())}
                onBlur={() => resolveTenant(tenantSlug)}
                placeholder="e.g. acme-corp"
                className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </div>
            {tenantName && (
              <p className="mt-1 text-xs font-medium text-emerald-600">
                Organization: {tenantName}
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
              Phone Number
            </label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="10-digit mobile number"
                className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
              PIN
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input
                type="password"
                inputMode="numeric"
                required
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="6-digit PIN"
                className="w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60"
          >
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <div className="mt-6 border-t border-slate-100 pt-4 text-center">
          <Link
            href="/superadmin/login"
            className="text-xs font-medium text-slate-500 hover:text-blue-600"
          >
            Platform Superadmin Portal &rarr;
          </Link>
        </div>
      </div>
    </div>
  );
}
