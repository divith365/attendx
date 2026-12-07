'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Lock, Mail, ShieldAlert } from 'lucide-react';
import { ApiError, apiRequest } from '@/lib/api';
import { PinInput } from '@/components/PinInput';
import { TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';

export default function SuperadminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/auth/superadmin/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      router.push('/superadmin');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-gradient-to-br from-slate-950 via-indigo-950 to-purple-950">
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border-2 border-purple-500/40 bg-slate-900/95 p-6 text-slate-100 shadow-2xl sm:p-8">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-purple-600 text-white shadow-md">
            <ShieldAlert className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-bold">AttendX Superadmin</h1>
          <span className="mt-1.5 inline-block rounded-full border border-purple-400/30 bg-purple-500/20 px-3 py-0.5 text-[11px] font-semibold text-purple-200">
            Platform Superadmin Portal
          </span>
          <p className="mt-1.5 text-sm text-slate-400">
            Manage SaaS tenants, admins, and platform status
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-semibold uppercase text-slate-400">
              Email
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-500" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="support@trustwork.co.in"
                className="w-full rounded-xl border border-slate-700 bg-slate-800 py-2.5 pl-9 pr-3 text-sm text-white outline-none focus:border-purple-500"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase text-slate-400">
              Password
            </label>
            <PinInput
              value={password}
              onChange={setPassword}
              allowNonNumeric
              placeholder="Password"
              leftIcon={<Lock className="h-4 w-4 text-slate-500" />}
              inputClassName="w-full rounded-xl border border-slate-700 bg-slate-800 py-2.5 px-3 text-sm text-white outline-none focus:border-purple-500"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-red-800 bg-red-950/60 px-3 py-2 text-sm text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-purple-600 py-2.5 text-sm font-semibold text-white hover:bg-purple-500 disabled:opacity-60"
          >
            {submitting ? 'Signing in...' : 'Sign In as Superadmin'}
          </button>
        </form>

        <div className="mt-6 border-t border-slate-800 pt-4 text-center">
          <Link href="/login" className="text-xs text-slate-400 hover:text-white">
            &larr; Back to Tenant Login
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
