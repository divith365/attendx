export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getApiBase(): string {
  return process.env.NEXT_PUBLIC_API_URL || '';
}

export function resolveFileUrl(pathOrUrl: string | null | undefined): string {
  if (!pathOrUrl) return '';
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
    return pathOrUrl;
  }
  return `${getApiBase()}${pathOrUrl}`;
}

const SA_TENANT_STORAGE_KEY = 'sa_admin_tenant_id';

export function setSuperadminTenantScope(tenantId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (tenantId) {
      window.sessionStorage.setItem(SA_TENANT_STORAGE_KEY, tenantId);
    } else {
      window.sessionStorage.removeItem(SA_TENANT_STORAGE_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

export function getSuperadminAdminTenantId(): string | null {
  if (typeof window === 'undefined') return null;
  if (!window.location.pathname.startsWith('/admin')) return null;
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('tenant')?.trim();
    if (fromQuery) {
      window.sessionStorage.setItem(SA_TENANT_STORAGE_KEY, fromQuery);
      return fromQuery;
    }
    return window.sessionStorage.getItem(SA_TENANT_STORAGE_KEY);
  } catch {
    return null;
  }
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Tenant-Id')) {
    const saTenantId = getSuperadminAdminTenantId();
    if (saTenantId) {
      headers.set('X-Tenant-Id', saTenantId);
    }
  }
  if (
    init.body &&
    typeof init.body === 'string' &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    try {
      const data = (await res.json()) as { error?: string; code?: string };
      if (data.error) message = data.error;
      if (data.code) code = data.code;
    } catch {
      // ignore non-JSON error
    }
    throw new ApiError(res.status, message, code);
  }

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}
