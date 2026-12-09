import type { Metadata, Viewport } from 'next';
import './globals.css';
import { PwaRegistrar } from '@/components/PwaRegistrar';

export const metadata: Metadata = {
  title: 'AttendX',
  description: 'Multi-tenant Face + Geofence Attendance PWA',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'AttendX',
  },
};

export const viewport: Viewport = {
  themeColor: '#2563eb',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
};

const EARLY_PWA_SCRIPT = `(function(){if(typeof window==='undefined')return;window.__attDeferredInstallPrompt=null;window.__attAppInstalled=false;window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__attDeferredInstallPrompt=e;window.dispatchEvent(new Event('att:installprompt'));});window.addEventListener('appinstalled',function(){window.__attDeferredInstallPrompt=null;window.__attAppInstalled=true;window.dispatchEvent(new Event('att:appinstalled'));});if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js').catch(function(){});}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: EARLY_PWA_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        <PwaRegistrar />
        {children}
      </body>
    </html>
  );
}
