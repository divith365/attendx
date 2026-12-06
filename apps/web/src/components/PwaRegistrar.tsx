'use client';

import { useEffect } from 'react';
import { ensureDeviceId } from '@/lib/device-id';

export function PwaRegistrar() {
  useEffect(() => {
    ensureDeviceId().catch(() => {});

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  return null;
}
