'use client';

export interface TenantPwaHeadConfig {
  slug?: string | null;
  appName?: string | null;
  orgName?: string | null;
  iconUrl?: string | null;
  logoVersion?: string | null;
}

/**
 * Dynamically keeps `<link rel="manifest">`, Apple/favicon icons, and document title
 * aligned with the active tenant workspace so browser Install & Home Screen prompts
 * use `<Company ShortName> AttendX` and the uploaded company logo.
 */
export function syncTenantPwaHead(config: TenantPwaHeadConfig): void {
  if (typeof document === 'undefined') return;

  const slug = (config.slug || '').trim().toLowerCase();
  const appName = (config.appName || '').trim() || 'AttendX';
  const ver = (config.logoVersion || '').trim();

  if (config.orgName) {
    document.title = `${appName} — ${config.orgName}`;
  } else {
    document.title = appName;
  }

  const manifestHref = slug
    ? `/api/tenants/manifest?slug=${encodeURIComponent(slug)}${ver ? `&v=${encodeURIComponent(ver)}` : ''}`
    : '/manifest.json';

  const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (manifestLink && manifestLink.getAttribute('href') !== manifestHref) {
    manifestLink.setAttribute('href', manifestHref);
  }

  const appleTitleMeta = document.querySelector<HTMLMetaElement>(
    'meta[name="apple-mobile-web-app-title"]'
  );
  if (appleTitleMeta) {
    appleTitleMeta.setAttribute('content', appName);
  }

  const resolvedIconHref =
    config.iconUrl ||
    (slug && ver
      ? `/api/tenants/icon?slug=${encodeURIComponent(slug)}&size=192&v=${encodeURIComponent(ver)}`
      : '/icon-192.png');

  document
    .querySelectorAll<HTMLLinkElement>('link[rel="apple-touch-icon"], link[rel="icon"]')
    .forEach((link) => {
      link.setAttribute('href', resolvedIconHref);
    });
}
