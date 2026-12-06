import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV !== 'production';

const nextConfig: NextConfig = {
  // Static export for Cloudflare Pages in production; dev proxy in local development
  ...(isDev ? {} : { output: 'export' }),
  images: {
    unoptimized: true,
  },
  ...(isDev
    ? {
        async rewrites() {
          return [
            {
              source: '/api/:path*',
              destination: `${process.env.NEXT_PUBLIC_API_ORIGIN || 'http://127.0.0.1:8787'}/api/:path*`,
            },
          ];
        },
      }
    : {}),
};

export default nextConfig;
