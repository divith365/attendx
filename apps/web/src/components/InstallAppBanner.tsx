'use client';

import { useEffect, useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import {
  detectDevicePlatform,
  getDeferredInstallPrompt,
  isStandalonePwa,
  subscribeInstallState,
  triggerNativeInstall,
} from '@/lib/pwa-install';

const DISMISS_KEY = 'attendx_install_dismissed';

export function InstallAppBanner({
  className = '',
  appName,
  iconUrl,
}: {
  className?: string;
  appName?: string | null;
  iconUrl?: string | null;
}) {
  const displayAppName = appName?.trim() || 'AttendX';
  const displayIcon = iconUrl || '/icon-192.png';
  const [ready, setReady] = useState(false);
  const [standalone, setStandalone] = useState(false);
  const [hasNativePrompt, setHasNativePrompt] = useState(false);
  const [platform, setPlatform] = useState<{ isIos: boolean; isMobile: boolean }>({
    isIos: false,
    isMobile: false,
  });
  const [dismissed, setDismissed] = useState(false);
  const [showSteps, setShowSteps] = useState(false);

  useEffect(() => {
    const sync = () => {
      setStandalone(isStandalonePwa());
      setHasNativePrompt(Boolean(getDeferredInstallPrompt()));
    };
    setPlatform(detectDevicePlatform());
    try {
      setDismissed(window.sessionStorage.getItem(DISMISS_KEY) === '1');
    } catch {
      setDismissed(false);
    }
    sync();
    setReady(true);
    return subscribeInstallState(sync);
  }, []);

  if (!ready || standalone || dismissed) return null;
  if (!hasNativePrompt && !platform.isMobile) return null;

  const handleInstallClick = async () => {
    if (hasNativePrompt) {
      await triggerNativeInstall();
      return;
    }
    setShowSteps((v) => !v);
  };

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // ignore
    }
  };

  return (
    <div
      className={`rounded-2xl border border-blue-200 bg-blue-50/90 px-3.5 py-2.5 text-xs text-slate-800 shadow-sm ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <img
            src={displayIcon}
            alt={displayAppName}
            className="h-8 w-8 shrink-0 rounded-lg border border-blue-200 bg-white object-contain p-0.5"
          />
          <div className="min-w-0">
            <p className="truncate font-bold text-slate-900">Install {displayAppName}</p>
            <p className="truncate text-[11px] text-slate-600">
              Quick punch access from your home screen
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleInstallClick}
            className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
          >
            {platform.isIos && !hasNativePrompt ? (
              <Share className="h-3.5 w-3.5" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Install
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss install banner"
            className="rounded-lg p-1 text-slate-400 hover:bg-blue-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {showSteps && !hasNativePrompt && (
        <div className="mt-2 rounded-xl bg-white px-3 py-2 text-[11px] text-slate-700">
          {platform.isIos ? (
            <p>
              In <strong>Safari</strong>, tap the <strong>Share</strong> icon (square with arrow) and
              choose <strong>Add to Home Screen</strong>.
            </p>
          ) : (
            <p>
              Open this link in <strong>Chrome</strong>, tap the <strong>⋮</strong> browser menu, and
              select <strong>Install app</strong> (or <strong>Add to Home screen</strong>).
            </p>
          )}
        </div>
      )}
    </div>
  );
}
