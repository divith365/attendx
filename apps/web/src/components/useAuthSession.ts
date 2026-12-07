'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { SessionUser, UserRole } from '@attendance/shared';
import { apiRequest, setSuperadminTenantScope } from '@/lib/api';

interface UseAuthResult {
  user: SessionUser | null;
  loading: boolean;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

export function useAuthSession(requiredRole?: UserRole): UseAuthResult {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const res = await apiRequest<{ user: SessionUser }>('/api/auth/me');
      if (res.user.must_change_pin) {
        router.replace('/change-pin');
        return;
      }
      if (requiredRole && res.user.role !== requiredRole) {
        if (res.user.role === 'superadmin') router.replace('/superadmin');
        else if (res.user.role === 'admin') router.replace('/admin');
        else router.replace('/employee');
        return;
      }
      setUser(res.user);
    } catch {
      router.replace(requiredRole === 'superadmin' ? '/superadmin/login' : '/login');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requiredRole]);

  const logout = async () => {
    setSuperadminTenantScope(null);
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    router.replace(
      user?.role === 'superadmin' || user?.acting_as_superadmin ? '/superadmin/login' : '/login'
    );
  };

  return { user, loading, logout, refresh: load };
}
