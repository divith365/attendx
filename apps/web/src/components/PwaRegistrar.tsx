'use client';

import { useEffect } from 'react';
import { ensureDeviceId } from '@/lib/device-id';
import { initPwaInstallCapture } from '@/lib/pwa-install';

export function PwaRegistrar() {
  useEffect(() => {
    ensureDeviceId().catch(() => {});
    initPwaInstallCapture();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  return null;
}
