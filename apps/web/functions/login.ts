interface Env {
  API?: {
    fetch: (request: Request) => Promise<Response>;
  };
}

interface RewriterElement {
  setAttribute: (name: string, value: string) => void;
  setInnerContent: (content: string) => void;
}

declare class HTMLRewriter {
  on(selector: string, handlers: { element: (el: RewriterElement) => void }): HTMLRewriter;
  transform(response: Response): Response;
}

interface ResolveTenantResponse {
  tenant?: {
    slug: string;
    name: string;
    app_name?: string;
    logo_version?: string | null;
  };
}

export const onRequest = async (context: {
  request: Request;
  env: Env;
  next: () => Promise<Response>;
}): Promise<Response> => {
  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') {
    return context.next();
  }

  const url = new URL(context.request.url);
  const slug = (url.searchParams.get('tenant') || '').trim().toLowerCase();
  if (!slug || !context.env.API) {
    return context.next();
  }

  const [assetRes, tenantRes] = await Promise.all([
    context.next(),
    context.env.API.fetch(
      new Request(
        new URL(`/api/tenants/resolve?slug=${encodeURIComponent(slug)}`, context.request.url)
      )
    ).catch(() => null),
  ]);

  if (!assetRes.ok || !tenantRes || !tenantRes.ok || typeof HTMLRewriter === 'undefined') {
    return assetRes;
  }

  const ct = assetRes.headers.get('content-type') || '';
  if (!ct.includes('text/html')) {
    return assetRes;
  }

  let data: ResolveTenantResponse | null = null;
  try {
    data = (await tenantRes.json()) as ResolveTenantResponse;
  } catch {
    return assetRes;
  }
  const tenant = data?.tenant;
  if (!tenant) return assetRes;

  const appName = tenant.app_name || 'AttendX';
  const ver = tenant.logo_version || '0';
  const manifestHref = `/api/tenants/manifest?slug=${encodeURIComponent(tenant.slug)}&v=${encodeURIComponent(ver)}`;
  const iconHref = tenant.logo_version
    ? `/api/tenants/icon?slug=${encodeURIComponent(tenant.slug)}&size=192&v=${encodeURIComponent(ver)}`
    : null;

  let rewriter = new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(`${appName} — ${tenant.name}`);
      },
    })
    .on('link[rel="manifest"]', {
      element(el) {
        el.setAttribute('href', manifestHref);
      },
    })
    .on('meta[name="apple-mobile-web-app-title"]', {
      element(el) {
        el.setAttribute('content', appName);
      },
    });

  if (iconHref) {
    rewriter = rewriter
      .on('link[rel="apple-touch-icon"]', {
        element(el) {
          el.setAttribute('href', iconHref);
        },
      })
      .on('link[rel="icon"]', {
        element(el) {
          el.setAttribute('href', iconHref);
        },
      });
  }

  return rewriter.transform(assetRes);
};
