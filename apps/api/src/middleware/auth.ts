import type { MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { SessionUser, UserRole } from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { verifySessionJwt } from '../lib/crypto.js';

export function setSessionCookie(
  c: Parameters<typeof setCookie>[0],
  cookieName: string,
  token: string,
  requestUrl: string,
  environment: string,
  maxAgeSeconds = 12 * 60 * 60
): void {
  const isHttps = requestUrl.startsWith('https://') || environment === 'production';
  setCookie(c, cookieName, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Strict',
    path: '/',
    maxAge: maxAgeSeconds,
  });
}

export function clearSessionCookie(
  c: Parameters<typeof deleteCookie>[0],
  cookieName: string,
  requestUrl: string,
  environment: string
): void {
  const isHttps = requestUrl.startsWith('https://') || environment === 'production';
  deleteCookie(c, cookieName, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Strict',
    path: '/',
  });
}

export interface AuthMiddlewareOptions {
  allowMustChangePin?: boolean;
  roles?: UserRole[];
  allowSuperadminTenantScope?: boolean;
}

export function requireAuth(options: AuthMiddlewareOptions = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = getCookie(c, c.env.COOKIE_NAME);
    if (!token) {
      return c.json({ error: 'Authentication required' }, 401);
    }

    const payload = await verifySessionJwt(token, c.env.JWT_SECRET);
    if (!payload) {
      return c.json({ error: 'Invalid or expired session' }, 401);
    }

    let liveSession: SessionUser | null = null;

    if (payload.role === 'superadmin') {
      const sa = await c.env.DB.prepare(
        'SELECT id, name, active FROM superadmins WHERE id = ?'
      )
        .bind(payload.sub)
        .first<{ id: string; name: string; active: number }>();
      if (!sa || sa.active !== 1) {
        return c.json({ error: 'Account inactive or not found' }, 401);
      }

      const actTenantId = options.allowSuperadminTenantScope
        ? c.req.header('X-Tenant-Id')?.trim() || ''
        : '';

      if (actTenantId) {
        const tenant = await c.env.DB.prepare(
          'SELECT id, slug, name, timezone FROM tenants WHERE id = ?'
        )
          .bind(actTenantId)
          .first<{ id: string; slug: string; name: string; timezone: string }>();
        if (!tenant) {
          return c.json({ error: 'Tenant not found' }, 404);
        }
        liveSession = {
          sub: sa.id,
          role: 'admin',
          acting_as_superadmin: true,
          tenant_id: tenant.id,
          tenant_slug: tenant.slug,
          tenant_name: tenant.name,
          timezone: tenant.timezone,
          name: `${sa.name} (Super Admin)`,
          must_change_pin: false,
        };
      } else {
        liveSession = {
          sub: sa.id,
          role: 'superadmin',
          tenant_id: null,
          tenant_slug: null,
          tenant_name: null,
          timezone: payload.timezone || 'Asia/Kolkata',
          name: sa.name,
          must_change_pin: false,
        };
      }
    } else if (payload.tenant_id) {
      const tenant = await c.env.DB.prepare(
        'SELECT id, slug, name, status, timezone FROM tenants WHERE id = ?'
      )
        .bind(payload.tenant_id)
        .first<{ id: string; slug: string; name: string; status: string; timezone: string }>();

      if (!tenant) {
        return c.json({ error: 'Tenant not found' }, 401);
      }
      if (tenant.status !== 'active') {
        return c.json({ error: 'Tenant account is suspended' }, 403);
      }

      if (payload.role === 'admin') {
        const admin = await c.env.DB.prepare(
          'SELECT id, name, must_change_pin, active FROM admins WHERE id = ? AND tenant_id = ?'
        )
          .bind(payload.sub, tenant.id)
          .first<{ id: string; name: string; must_change_pin: number; active: number }>();

        if (!admin || admin.active !== 1) {
          return c.json({ error: 'Admin account inactive or not found' }, 401);
        }
        liveSession = {
          sub: admin.id,
          role: 'admin',
          tenant_id: tenant.id,
          tenant_slug: tenant.slug,
          tenant_name: tenant.name,
          timezone: tenant.timezone,
          name: admin.name,
          must_change_pin: admin.must_change_pin === 1,
        };
      } else if (payload.role === 'employee') {
        const emp = await c.env.DB.prepare(
          'SELECT id, name, must_change_pin, active FROM employees WHERE id = ? AND tenant_id = ?'
        )
          .bind(payload.sub, tenant.id)
          .first<{ id: string; name: string; must_change_pin: number; active: number }>();

        if (!emp || emp.active !== 1) {
          return c.json({ error: 'Employee account inactive or not found' }, 401);
        }
        liveSession = {
          sub: emp.id,
          role: 'employee',
          tenant_id: tenant.id,
          tenant_slug: tenant.slug,
          tenant_name: tenant.name,
          timezone: tenant.timezone,
          name: emp.name,
          must_change_pin: emp.must_change_pin === 1,
        };
      }
    }

    if (!liveSession) {
      return c.json({ error: 'Invalid session context' }, 401);
    }

    if (options.roles && !options.roles.includes(liveSession.role)) {
      return c.json({ error: 'Forbidden for your role' }, 403);
    }

    if (liveSession.must_change_pin && !options.allowMustChangePin) {
      return c.json(
        { error: 'PIN change required before accessing this resource', code: 'MUST_CHANGE_PIN' },
        403
      );
    }

    c.set('session', liveSession);
    await next();
  };
}
