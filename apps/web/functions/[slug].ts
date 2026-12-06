const RESERVED_PATHS = new Set([
  'login',
  'employee',
  'admin',
  'superadmin',
  'change-pin',
  'api',
  '_next',
  'models',
]);

const TENANT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,48}$/;

export const onRequest = async (context: {
  request: Request;
  params: { slug?: string | string[] };
  next: () => Promise<Response>;
}): Promise<Response> => {
  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') {
    return context.next();
  }
  const raw = Array.isArray(context.params.slug)
    ? context.params.slug[0] || ''
    : context.params.slug || '';
  const slug = raw.trim().toLowerCase();

  // Let real static files, Next.js routes, and reserved paths pass through untouched
  if (!slug || slug.includes('.') || RESERVED_PATHS.has(slug)) {
    return context.next();
  }

  const assetRes = await context.next();
  if (assetRes.status !== 404) {
    return assetRes;
  }

  if (TENANT_SLUG_RE.test(slug)) {
    const url = new URL(context.request.url);
    url.pathname = '/login';
    url.search = `?tenant=${encodeURIComponent(slug)}`;
    return Response.redirect(url.toString(), 302);
  }

  return assetRes;
};
