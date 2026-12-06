'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import type { SessionUser } from '@attendance/shared';
import { apiRequest } from '@/lib/api';

export default function HomePage() {
  const router = useRouter();

  useEffect(() => {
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
        router.replace('/login');
      });
  }, [router]);

  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="text-sm text-slate-500">Loading FaceFence Attendance...</div>
    </div>
  );
}
