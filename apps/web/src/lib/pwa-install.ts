'use client';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type AttWindow = Window & {
  __attDeferredInstallPrompt?: BeforeInstallPromptEvent | null;
  __attAppInstalled?: boolean;
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installedFlag = false;
let initialized = false;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((fn) => fn());
}

function syncFromEarlyGlobals() {
  if (typeof window === 'undefined') return;
  const w = window as AttWindow;
  if (w.__attDeferredInstallPrompt && !deferredPrompt) {
    deferredPrompt = w.__attDeferredInstallPrompt;
  }
  if (w.__attAppInstalled) {
    installedFlag = true;
    deferredPrompt = null;
  }
}

export function initPwaInstallCapture(): () => void {
  if (typeof window === 'undefined') return () => {};
  syncFromEarlyGlobals();
  if (!initialized) {
    initialized = true;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e as BeforeInstallPromptEvent;
      (window as AttWindow).__attDeferredInstallPrompt = deferredPrompt;
      notify();
    });
    window.addEventListener('att:installprompt', () => {
      syncFromEarlyGlobals();
      notify();
    });
    window.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      installedFlag = true;
      (window as AttWindow).__attDeferredInstallPrompt = null;
      (window as AttWindow).__attAppInstalled = true;
      notify();
    });
    window.addEventListener('att:appinstalled', () => {
      syncFromEarlyGlobals();
      notify();
    });
  }
  return () => {};
}

export function subscribeInstallState(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  syncFromEarlyGlobals();
  if (installedFlag) return true;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)')?.matches === true
  );
}

export function getDeferredInstallPrompt(): BeforeInstallPromptEvent | null {
  syncFromEarlyGlobals();
  return deferredPrompt;
}

export function waitForNativeInstallPrompt(timeoutMs = 1600): Promise<boolean> {
  syncFromEarlyGlobals();
  if (deferredPrompt) return Promise.resolve(true);
  if (typeof window === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unsub();
      resolve(ok);
    };
    const unsub = subscribeInstallState(() => {
      if (getDeferredInstallPrompt()) finish(true);
    });
    const timer = window.setTimeout(() => finish(Boolean(getDeferredInstallPrompt())), timeoutMs);
  });
}

export async function triggerNativeInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  syncFromEarlyGlobals();
  if (!deferredPrompt) return 'unavailable';
  const promptEvent = deferredPrompt;
  deferredPrompt = null;
  if (typeof window !== 'undefined') {
    (window as AttWindow).__attDeferredInstallPrompt = null;
  }
  notify();
  await promptEvent.prompt();
  const choice = await promptEvent.userChoice;
  if (choice.outcome === 'accepted') {
    installedFlag = true;
    if (typeof window !== 'undefined') {
      (window as AttWindow).__attAppInstalled = true;
    }
    notify();
  }
  return choice.outcome;
}

export function detectDevicePlatform(): {
  isIos: boolean;
  isAndroid: boolean;
  isMobile: boolean;
  isInAppBrowser: boolean;
} {
  if (typeof navigator === 'undefined') {
    return { isIos: false, isAndroid: false, isMobile: false, isInAppBrowser: false };
  }
  const ua = navigator.userAgent || '';
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isInAppBrowser =
    isAndroid &&
    /(; wv\)|FBAN|FBAV|Instagram|Line\/|MicroMessenger|Snapchat|WhatsApp|MiuiBrowser|VivoBrowser|HeyTapBrowser)/i.test(
      ua
    );
  const isMobile =
    isIos || isAndroid || /webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua) || navigator.maxTouchPoints > 0;
  return { isIos, isAndroid, isMobile, isInAppBrowser };
}

export function buildOpenInChromeIntentUrl(targetUrl?: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const u = new URL(targetUrl || window.location.href);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const scheme = u.protocol.replace(':', '');
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(u.toString())};end`;
  } catch {
    return null;
  }
}
