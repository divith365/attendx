'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Building2,
  CheckCircle2,
  Download,
  ExternalLink,
  KeyRound,
  Phone,
  Share,
  ShieldCheck,
  Smartphone,
  UserCheck,
} from 'lucide-react';
import {
  normalizeTenDigitPhone,
  PHONE_FORMAT_ERROR,
  sanitizeTenDigitPhoneInput,
  type SessionUser,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl } from '@/lib/api';
import { ensureDeviceId, getDeviceFingerprint, requestPersistentStorage } from '@/lib/device-id';
import { InstallAppBanner } from '@/components/InstallAppBanner';
import { PinInput } from '@/components/PinInput';
import { TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';
import { syncTenantPwaHead } from '@/lib/pwa-branding';
import {
  buildOpenInChromeIntentUrl,
  detectDevicePlatform,
  getDeferredInstallPrompt,
  isStandalonePwa,
  subscribeInstallState,
  triggerNativeInstall,
  waitForNativeInstallPrompt,
} from '@/lib/pwa-install';

interface ResolvedTenant {
  slug?: string;
  name: string;
  short_name?: string;
  app_name?: string;
  status: string;
  logo_version?: string | null;
  logo_url?: string | null;
}

export default function LoginPage() {
  const router = useRouter();
  const [role, setRole] = useState<'employee' | 'admin'>('employee');
  const [tenantSlug, setTenantSlug] = useState('');
  const [hasSlugFromUrl, setHasSlugFromUrl] = useState(false);
  const [resolvingTenant, setResolvingTenant] = useState(false);
  const [resolvedTenant, setResolvedTenant] = useState<ResolvedTenant | null>(null);
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [paramsReady, setParamsReady] = useState(false);
  const [installMode, setInstallMode] = useState(false);
  const [hasNativePrompt, setHasNativePrompt] = useState(false);
  const [installedNotice, setInstalledNotice] = useState(false);
  const [installFallbackHint, setInstallFallbackHint] = useState(false);
  const [installingApp, setInstallingApp] = useState(false);
  const [chromeIntentUrl, setChromeIntentUrl] = useState<string | null>(null);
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
  const submittingRef = useRef(false);
  const pinInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setParamsReady(true);
    const params = new URLSearchParams(window.location.search);
    const qTenant = (params.get('tenant') || '').trim().toLowerCase();
    const qRole = params.get('role');
    const qInstall = params.get('install') === '1';
    if (qRole === 'admin') {
      setRole('admin');
    }
    const saved = (window.localStorage.getItem('att_last_tenant') || '').trim().toLowerCase();
    const initial = qTenant || saved;
    if (qTenant) {
      setHasSlugFromUrl(true);
      setResolvingTenant(true);
    }
    if (initial) {
      setTenantSlug(initial);
      resolveTenant(initial);
      const savedPhone = (
        window.localStorage.getItem(`att_last_phone_${initial}`) ||
        window.localStorage.getItem('att_last_phone') ||
        ''
      )
        .replace(/\D/g, '')
        .slice(0, 10);
      if (savedPhone.length === 10) {
        setPhone(savedPhone);
      }
    }

    const detected = detectDevicePlatform();
    setPlatform(detected);
    if (detected.isAndroid) {
      setChromeIntentUrl(buildOpenInChromeIntentUrl());
    }
    const syncInstall = () => {
      const standalone = isStandalonePwa();
      setHasNativePrompt(Boolean(getDeferredInstallPrompt()));
      if (standalone) {
        setInstallMode(false);
      }
    };
    syncInstall();
    const showInstallLanding = qInstall && !isStandalonePwa();
    if (showInstallLanding) {
      setInstallMode(true);
      setCheckingSession(false);
    } else {
      let active = true;
      apiRequest<{ user: SessionUser }>('/api/auth/me')
        .then(({ user: me }) => {
          if (!active) return;
          const matchesTenant = !qTenant || (me.tenant_slug || '').toLowerCase() === qTenant;
          const matchesRole = qRole !== 'admin' || me.role === 'admin' || me.role === 'superadmin';
          if (matchesTenant && matchesRole) {
            if (me.must_change_pin) {
              router.replace('/change-pin');
            } else if (me.role === 'superadmin') {
              router.replace('/superadmin');
            } else if (me.role === 'admin') {
              router.replace('/admin');
            } else {
              router.replace('/employee');
            }
            return;
          }
          setCheckingSession(false);
        })
        .catch(() => {
          if (active) setCheckingSession(false);
        });
      const unsub = subscribeInstallState(syncInstall);
      return () => {
        active = false;
        unsub();
      };
    }
    return subscribeInstallState(syncInstall);
  }, [router]);

  useEffect(() => {
    if (!paramsReady) return;
    if (resolvingTenant && !resolvedTenant) return;
    syncTenantPwaHead({
      slug: resolvedTenant?.slug || (hasSlugFromUrl ? tenantSlug : null),
      appName: resolvedTenant?.app_name,
      orgName: resolvedTenant?.name,
      iconUrl: resolvedTenant?.logo_url ? resolveFileUrl(resolvedTenant.logo_url) : null,
      logoVersion: resolvedTenant?.logo_version,
    });
  }, [paramsReady, resolvedTenant, resolvingTenant, hasSlugFromUrl, tenantSlug]);

  const resolveTenant = async (slug: string) => {
    const clean = slug.trim().toLowerCase();
    if (clean.length < 2) {
      setResolvedTenant(null);
      setResolvingTenant(false);
      return;
    }
    setResolvingTenant(true);
    try {
      const res = await apiRequest<{ tenant: ResolvedTenant }>(
        `/api/tenants/resolve?slug=${encodeURIComponent(clean)}`
      );
      setResolvedTenant(res.tenant);
    } catch {
      setResolvedTenant(null);
    } finally {
      setResolvingTenant(false);
    }
  };

  const performLogin = async (
    pinValue: string,
    phoneValue = phone,
    slugValue = tenantSlug,
    roleValue = role
  ) => {
    if (submittingRef.current) return;
    const cleanSlug = slugValue.trim().toLowerCase();
    const cleanPhone = normalizeTenDigitPhone(phoneValue);
    const cleanPin = pinValue.replace(/\D/g, '').slice(0, 6);

    if (cleanSlug.length < 2) {
      setError('Organization code is required.');
      return;
    }
    if (!cleanPhone) {
      setError(PHONE_FORMAT_ERROR);
      return;
    }
    if (cleanPin.length !== 6) {
      setError('Enter your 6-digit PIN.');
      return;
    }

    submittingRef.current = true;
    setError(null);
    setSubmitting(true);
    try {
      const devId = await ensureDeviceId().catch(() => '');
      const res = await apiRequest<{ user: SessionUser }>('/api/auth/login', {
        method: 'POST',
        headers: devId ? { 'X-Device-Id': devId } : undefined,
        body: JSON.stringify({
          tenant_slug: cleanSlug,
          phone: cleanPhone,
          pin: cleanPin,
          role: roleValue,
          device_meta: getDeviceFingerprint(),
        }),
      });

      window.localStorage.setItem('att_last_tenant', cleanSlug);
      window.localStorage.setItem(`att_last_phone_${cleanSlug}`, cleanPhone);
      window.localStorage.setItem('att_last_phone', cleanPhone);
      await requestPersistentStorage();

      if (res.user.must_change_pin) {
        router.push('/change-pin');
      } else if (res.user.role === 'admin') {
        router.push('/admin');
      } else {
        router.push('/employee');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in. Check your connection.');
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await performLogin(pin);
  };

  const handleInstallAppClick = async () => {
    setInstallingApp(true);
    try {
      let promptReady = hasNativePrompt;
      if (!promptReady && !platform.isInAppBrowser) {
        promptReady = await waitForNativeInstallPrompt(1600);
      }
      if (!promptReady) {
        setInstallFallbackHint(true);
        return;
      }
      const outcome = await triggerNativeInstall();
      if (outcome === 'accepted') {
        setInstalledNotice(true);
        setInstallMode(false);
      } else if (outcome === 'unavailable') {
        setInstallFallbackHint(true);
      }
    } finally {
      setInstallingApp(false);
    }
  };

  const hideSlugInput = hasSlugFromUrl && (resolvingTenant || Boolean(resolvedTenant));
  const displayOrgTitle = resolvedTenant
    ? resolvedTenant.status === 'active'
      ? resolvedTenant.name
      : `${resolvedTenant.name} (Suspended)`
    : 'AttendX';

  const tenantIconUrl = resolvedTenant?.logo_url
    ? resolveFileUrl(resolvedTenant.logo_url)
    : null;
  const appDisplayName = resolvedTenant?.app_name?.trim() || 'AttendX';
  const isAdminRole = role === 'admin';

  if (checkingSession && !installMode) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Checking session...
      </div>
    );
  }

  if (installMode) {
    return (
      <div className="flex min-h-screen flex-col bg-gradient-to-br from-sky-50 via-blue-50 to-indigo-100">
        <div className="flex flex-1 flex-col items-center justify-center px-4 py-10">
          <div className="w-full max-w-md rounded-2xl border-2 border-blue-200 bg-white p-6 text-center shadow-xl sm:p-8">
            {tenantIconUrl ? (
              <img
                src={tenantIconUrl}
                alt={resolvedTenant?.name || 'Organization logo'}
                className="mx-auto mb-3 h-16 w-16 rounded-2xl border border-slate-200 bg-white object-contain p-1.5 shadow-sm"
              />
            ) : (
              <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm">
                <Smartphone className="h-7 w-7" />
              </div>
            )}

            <h1 className="text-xl font-bold text-slate-900">
              {resolvedTenant ? displayOrgTitle : 'AttendX'}
            </h1>
            <p className="mt-1 text-xs font-semibold text-blue-700">{appDisplayName}</p>
            <p className="mt-3 text-sm text-slate-600">
              Install the attendance app on your phone to login with your mobile number and mark
              daily attendance.
            </p>

            {platform.isIos && !hasNativePrompt ? (
              <div className="mt-5 rounded-xl border border-blue-100 bg-blue-50/70 p-4 text-left text-xs text-slate-700">
                <p className="font-bold text-slate-900">Install on iPhone / iPad (Safari):</p>
                <ol className="mt-2 space-y-1.5">
                  <li className="flex items-center gap-2">
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white">
                      1
                    </span>
                    <span>
                      Tap the <Share className="mx-0.5 inline h-3.5 w-3.5 text-blue-600" />{' '}
                      <strong>Share</strong> icon in Safari
                    </span>
                  </li>
                  <li className="flex items-center gap-2">
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white">
                      2
                    </span>
                    <span>
                      Tap <strong>Add to Home Screen</strong>
                    </span>
                  </li>
                </ol>
              </div>
            ) : (
              <div className="mt-5 space-y-3">
                {platform.isInAppBrowser && chromeIntentUrl && !hasNativePrompt ? (
                  <a
                    href={chromeIntentUrl}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-bold text-white shadow-md transition hover:bg-blue-700"
                  >
                    <ExternalLink className="h-4 w-4" />
                    Open in Chrome to Install
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={handleInstallAppClick}
                    disabled={installingApp}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-bold text-white shadow-md transition hover:bg-blue-700 disabled:opacity-60"
                  >
                    <Download className="h-4 w-4" />
                    {installingApp ? 'Preparing Install...' : `Install ${appDisplayName}`}
                  </button>
                )}
                {installFallbackHint && (
                  <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-left text-xs text-amber-900">
                    <p>
                      If the install popup did not open, open this page in <strong>Chrome</strong>{' '}
                      (not an in-app scanner or WhatsApp preview), then tap{' '}
                      <strong>&vellip;</strong> &rarr; <strong>Install app</strong>. If already
                      installed, open <strong>{appDisplayName}</strong> from your Home Screen or
                      continue below.
                    </p>
                    {platform.isAndroid && chromeIntentUrl && (
                      <a
                        href={chromeIntentUrl}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open in Chrome
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="mt-6 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setInstallMode(false)}
                className="text-xs font-semibold text-slate-600 hover:text-blue-700"
              >
                Continue to Login in Browser &rarr;
              </button>
            </div>
          </div>

          <div className="mt-5">
            <TrustWorkLogoButton align="center" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`flex min-h-screen flex-col transition-colors duration-200 ${
        isAdminRole
          ? 'bg-gradient-to-br from-emerald-950 via-teal-900 to-slate-900'
          : 'bg-gradient-to-br from-sky-50 via-blue-50 to-indigo-100'
      }`}
    >
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-10">
      {installedNotice && (
        <div className="mb-4 flex w-full max-w-md items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-900 shadow-sm">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>App installed! Open it anytime from your Home Screen or sign in below.</span>
        </div>
      )}
      <InstallAppBanner
        className="mb-4 w-full max-w-md"
        appName={resolvedTenant?.app_name}
        iconUrl={tenantIconUrl}
      />
      <div
        className={`w-full max-w-md rounded-2xl border-2 bg-white p-6 shadow-xl sm:p-8 ${
          isAdminRole ? 'border-emerald-400/70' : 'border-blue-200'
        }`}
      >
        <div className="mb-5 text-center">
          {tenantIconUrl ? (
            <img
              src={tenantIconUrl}
              alt={resolvedTenant?.name || 'Organization logo'}
              className="mx-auto mb-3 h-14 w-14 rounded-xl border border-slate-200 bg-white object-contain p-1 shadow-sm"
            />
          ) : (
            <div
              className={`mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl text-white ${
                isAdminRole ? 'bg-emerald-700' : 'bg-blue-600'
              }`}
            >
              {isAdminRole ? (
                <ShieldCheck className="h-7 w-7" />
              ) : (
                <UserCheck className="h-7 w-7" />
              )}
            </div>
          )}
          <h1 className="text-xl font-bold text-slate-900">
            {resolvedTenant ? displayOrgTitle : 'AttendX'}
          </h1>
          {resolvedTenant && (
            <p className="mt-0.5 text-xs font-medium text-slate-400">AttendX</p>
          )}
          <span
            className={`mt-2 inline-flex items-center gap-1 rounded-full px-3 py-0.5 text-xs font-semibold ${
              isAdminRole
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-blue-50 text-blue-700'
            }`}
          >
            {isAdminRole ? (
              <>
                <ShieldCheck className="h-3.5 w-3.5" /> Admin Login
              </>
            ) : (
              <>
                <UserCheck className="h-3.5 w-3.5" /> Employee Login
              </>
            )}
          </span>
        </div>

        {!hideSlugInput && (
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setRole('employee');
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold transition ${
                !isAdminRole
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserCheck className="h-4 w-4" />
              Employee
            </button>
            <button
              type="button"
              onClick={() => {
                setRole('admin');
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold transition ${
                isAdminRole
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ShieldCheck className="h-4 w-4" />
              Admin Login
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {!hideSlugInput && (
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
                Organization Code (Slug)
              </label>
              <div className="relative">
                <Building2 className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  required
                  value={tenantSlug}
                  onChange={(e) => setTenantSlug(e.target.value.toLowerCase())}
                  onBlur={() => resolveTenant(tenantSlug)}
                  placeholder="e.g. acme-corp"
                  className={`w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:ring-2 ${
                    isAdminRole
                      ? 'focus:border-emerald-600 focus:ring-emerald-100'
                      : 'focus:border-blue-500 focus:ring-blue-100'
                  }`}
                />
              </div>
              {resolvedTenant && (
                <p className="mt-1 text-xs font-medium text-emerald-600">
                  Organization: {displayOrgTitle}
                </p>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
              Phone Number
            </label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input
                type="tel"
                inputMode="numeric"
                maxLength={10}
                pattern="[6-9]\d{9}"
                autoComplete="tel-national"
                required
                value={phone}
                onChange={(e) => {
                  const nextPhone = sanitizeTenDigitPhoneInput(e.target.value);
                  setPhone(nextPhone);
                  setError(null);
                  if (normalizeTenDigitPhone(nextPhone)) {
                    pinInputRef.current?.focus();
                  }
                }}
                placeholder="10-digit mobile (starts with 6–9)"
                className={`w-full rounded-xl border border-slate-200 py-2.5 pl-9 pr-3 text-sm outline-none focus:ring-2 ${
                  isAdminRole
                    ? 'focus:border-emerald-600 focus:ring-emerald-100'
                    : 'focus:border-blue-500 focus:ring-blue-100'
                }`}
              />
            </div>
            {phone.length > 0 &&
              (!/^[6-9]/.test(phone) || (phone.length === 10 && !normalizeTenDigitPhone(phone))) && (
                <p className="mt-1 text-xs font-medium text-red-600">{PHONE_FORMAT_ERROR}</p>
              )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
              PIN (6 digits)
            </label>
            <PinInput
              inputRef={pinInputRef}
              value={pin}
              onChange={(nextPin) => {
                setPin(nextPin);
                setError(null);
                if (
                  nextPin.length === 6 &&
                  Boolean(normalizeTenDigitPhone(phone)) &&
                  tenantSlug.trim().length >= 2
                ) {
                  void performLogin(nextPin);
                }
              }}
              placeholder="6-digit PIN"
              leftIcon={<KeyRound className="h-4 w-4" />}
            />
          </div>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className={`w-full rounded-xl py-2.5 text-sm font-semibold text-white transition disabled:opacity-60 ${
              isAdminRole
                ? 'bg-emerald-700 hover:bg-emerald-800'
                : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {submitting
              ? 'Signing in...'
              : isAdminRole
                ? 'Sign In as Admin'
                : 'Sign In as Employee'}
          </button>
        </form>

        <div className="mt-6 border-t border-slate-100 pt-4 text-center">
          {hideSlugInput ? (
            <button
              type="button"
              onClick={() => {
                setRole((prev) => (prev === 'employee' ? 'admin' : 'employee'));
                setError(null);
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                role === 'employee'
                  ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                  : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
              }`}
            >
              {role === 'employee' ? 'Admin Login →' : '← Employee Login'}
            </button>
          ) : (
            <Link
              href="/superadmin/login"
              className="text-xs font-medium text-slate-500 hover:text-purple-700"
            >
              Platform Superadmin Portal &rarr;
            </Link>
          )}
        </div>
      </div>
      <div className="mt-5">
        <TrustWorkLogoButton align="center" />
      </div>
      </div>
    </div>
  );
}
