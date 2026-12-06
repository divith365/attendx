'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { KeyRound } from 'lucide-react';
import type { SessionUser } from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';
import { PinInput } from '@/components/PinInput';
import { TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';

export default function ChangePinPage() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiRequest<{ user: SessionUser }>('/api/auth/me')
      .then((res) => setUser(res.user))
      .catch(() => router.replace('/login'));
  }, [router]);

  const isSuperadmin = user?.role === 'superadmin';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPin !== confirmPin) {
      setError('New PIN and confirmation do not match.');
      return;
    }
    if (!isSuperadmin && !/^\d{6}$/.test(newPin)) {
      setError('PIN must be exactly 6 digits.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/api/auth/change-pin', {
        method: 'POST',
        body: JSON.stringify({
          current_pin: currentPin.trim(),
          new_pin: newPin.trim(),
        }),
      });
      if (res.user.role === 'admin') router.replace('/admin');
      else if (res.user.role === 'superadmin') router.replace('/superadmin');
      else router.replace('/employee');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update PIN');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-900">
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl sm:p-8">
        <div className="mb-5 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-amber-500 text-white">
            <KeyRound className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Change Your PIN</h1>
          <p className="mt-1 text-sm text-slate-500">
            {user?.must_change_pin
              ? 'You must set a 6-digit personal PIN before using the app.'
              : 'Update your 6-digit account PIN.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-semibold uppercase text-slate-600">
              Current / Temporary PIN
            </label>
            <PinInput
              value={currentPin}
              onChange={setCurrentPin}
              allowNonNumeric={isSuperadmin}
              placeholder={isSuperadmin ? 'Current password' : '6-digit current PIN'}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase text-slate-600">
              New PIN (6 digits)
            </label>
            <PinInput
              value={newPin}
              onChange={setNewPin}
              allowNonNumeric={isSuperadmin}
              placeholder={isSuperadmin ? 'New password (min 8 chars)' : 'Enter 6-digit PIN'}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase text-slate-600">
              Confirm New PIN
            </label>
            <PinInput
              value={confirmPin}
              onChange={setConfirmPin}
              allowNonNumeric={isSuperadmin}
              placeholder={isSuperadmin ? 'Confirm password' : 'Re-enter 6-digit PIN'}
            />
          </div>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {saving ? 'Updating...' : 'Save New PIN'}
          </button>
        </form>
      </div>
      <div className="mt-5">
        <TrustWorkLogoButton align="center" />
      </div>
      </div>
    </div>
  );
}
