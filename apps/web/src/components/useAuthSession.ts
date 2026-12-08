'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { SessionUser, UserRole } from '@attendance/shared';
import { apiRequest, setSuperadminTenantScope } from '@/lib/api';

interface UseAuthResult {
  user: SessionUser | null;
  loading: boolean;
  switchingRole: boolean;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  switchRole: () => Promise<void>;
}

export function useAuthSession(requiredRole?: UserRole): UseAuthResult {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [switchingRole, setSwitchingRole] = useState(false);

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
      if (requiredRole === 'superadmin') {
        router.replace('/superadmin/login');
      } else {
        const lastSlug =
          typeof window !== 'undefined'
            ? (window.localStorage.getItem('att_last_tenant') || '').trim().toLowerCase()
            : '';
        router.replace(
          lastSlug
            ? `/login?tenant=${encodeURIComponent(lastSlug)}${requiredRole === 'admin' ? '&role=admin' : ''}`
            : '/login'
        );
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requiredRole]);

  const logout = async () => {
    const slug = user?.tenant_slug;
    const isSuper = user?.role === 'superadmin' || user?.acting_as_superadmin;
    const isAdmin = user?.role === 'admin';
    setSuperadminTenantScope(null);
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    if (isSuper) {
      router.replace('/superadmin/login');
    } else if (slug) {
      router.replace(
        `/login?tenant=${encodeURIComponent(slug)}${isAdmin ? '&role=admin' : ''}`
      );
    } else {
      router.replace('/login');
    }
  };

  const switchRole = async () => {
    if (switchingRole) return;
    setSwitchingRole(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/api/auth/switch-role', {
        method: 'POST',
      });
      if (res.user.must_change_pin) {
        router.push('/change-pin');
      } else if (res.user.role === 'admin') {
        router.push('/admin');
      } else {
        router.push('/employee');
      }
    } finally {
      setSwitchingRole(false);
    }
  };

  return { user, loading, switchingRole, logout, refresh: load, switchRole };
}
