'use client';

import { useEffect, useState } from 'react';
import { Download, ExternalLink, Share, X } from 'lucide-react';
import {
  buildOpenInChromeIntentUrl,
  detectDevicePlatform,
  getDeferredInstallPrompt,
  isStandalonePwa,
  subscribeInstallState,
  triggerNativeInstall,
  waitForNativeInstallPrompt,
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
  const [platform, setPlatform] = useState<{
    isIos: boolean;
    isAndroid: boolean;
    isMobile: boolean;
    isInAppBrowser: boolean;
  }>({
    isIos: false,
    isAndroid: false,
    isMobile: false,
    isInAppBrowser: false,
  });
  const [dismissed, setDismissed] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [chromeIntentUrl, setChromeIntentUrl] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => {
      setStandalone(isStandalonePwa());
      setHasNativePrompt(Boolean(getDeferredInstallPrompt()));
    };
    const detected = detectDevicePlatform();
    setPlatform(detected);
    if (detected.isAndroid) {
      setChromeIntentUrl(buildOpenInChromeIntentUrl());
    }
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
    if (platform.isIos || platform.isInAppBrowser) {
      setShowSteps((v) => !v);
      return;
    }
    setInstalling(true);
    try {
      const available = await waitForNativeInstallPrompt(1600);
      if (available) {
        const outcome = await triggerNativeInstall();
        if (outcome !== 'unavailable') return;
      }
      setShowSteps(true);
    } finally {
      setInstalling(false);
    }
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
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {platform.isInAppBrowser && chromeIntentUrl && !hasNativePrompt ? (
            <a
              href={chromeIntentUrl}
              className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open in Chrome
            </a>
          ) : (
            <button
              type="button"
              onClick={handleInstallClick}
              disabled={installing}
              className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {platform.isIos && !hasNativePrompt ? (
                <Share className="h-3.5 w-3.5" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {installing ? 'Preparing…' : 'Install'}
            </button>
          )}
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
        <div className="mt-2 space-y-2 rounded-xl bg-white px-3 py-2 text-[11px] text-slate-700">
          {platform.isIos ? (
            <p>
              In <strong>Safari</strong>, tap the <strong>Share</strong> icon (square with arrow) and
              choose <strong>Add to Home Screen</strong>.
            </p>
          ) : (
            <>
              <p>
                If opened inside WhatsApp or a QR scanner, open this page in <strong>Chrome</strong>,
                then tap <strong>⋮</strong> &rarr; <strong>Install app</strong> (or{' '}
                <strong>Add to Home screen</strong>). If already installed, open{' '}
                <strong>{displayAppName}</strong> from your Home Screen.
              </p>
              {platform.isAndroid && chromeIntentUrl && (
                <a
                  href={chromeIntentUrl}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-2.5 py-1.5 font-semibold text-white hover:bg-blue-700"
                >
                  <ExternalLink className="h-3 w-3" />
                  Open in Chrome
                </a>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
