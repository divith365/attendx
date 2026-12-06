import { Hono } from 'hono';
import { z } from 'zod';
import { DEFAULT_TIMEZONE, type SessionUser } from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { hashSecret, signSessionJwt, verifySecret } from '../lib/crypto.js';
import { checkRateLimit } from '../lib/rate-limit.js';
import { ensureBootstrapSuperadmin } from '../lib/bootstrap.js';
import { writeAuditLog } from '../lib/audit.js';
import { clearSessionCookie, requireAuth, setSessionCookie } from '../middleware/auth.js';

const authRoutes = new Hono<AppEnv>();

const loginSchema = z.object({
  tenant_slug: z.string().trim().min(2).max(64).transform((v) => v.toLowerCase()),
  phone: z.string().trim().min(6).max(20),
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 6 digits'),
  role: z.enum(['employee', 'admin']).optional().default('employee'),
});

const superadminLoginSchema = z.object({
  email: z.string().trim().email().transform((v) => v.toLowerCase()),
  password: z.string().min(6).max(128),
});

const changePinSchema = z.object({
  current_pin: z.string().min(4).max(128),
  new_pin: z.string().min(4).max(128),
});

function getClientIp(req: Request): string {
  return (
    req.headers.get('CF-Connecting-IP') ||
    req.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

authRoutes.get('/tenants/resolve', async (c) => {
  const slug = (c.req.query('slug') || '').trim().toLowerCase();
  if (!slug) {
    return c.json({ error: 'Tenant slug is required' }, 400);
  }
  const tenant = await c.env.DB.prepare(
    'SELECT id, slug, name, status, timezone FROM tenants WHERE slug = ?'
  )
    .bind(slug)
    .first<{ id: string; slug: string; name: string; status: string; timezone: string }>();

  if (!tenant) {
    return c.json({ error: 'Organization not found' }, 404);
  }
  return c.json({ tenant });
});

authRoutes.post('/auth/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid login payload', details: parsed.error.flatten() }, 400);
  }

  const { tenant_slug, phone, pin, role } = parsed.data;
  const ip = getClientIp(c.req.raw);

  // Rate limit by IP and by tenant+phone
  const ipLimit = await checkRateLimit(c.env.DB, `login:ip:${ip}`, 30, 15 * 60);
  if (!ipLimit.allowed) {
    return c.json(
      { error: 'Too many login attempts from this IP. Try again later.' },
      429
    );
  }
  const phoneLimit = await checkRateLimit(
    c.env.DB,
    `login:phone:${tenant_slug}:${role}:${phone}`,
    15,
    15 * 60
  );
  if (!phoneLimit.allowed) {
    return c.json(
      { error: 'Too many login attempts for this phone number. Try again later.' },
      429
    );
  }

  const tenant = await c.env.DB.prepare(
    'SELECT id, slug, name, status, timezone FROM tenants WHERE slug = ?'
  )
    .bind(tenant_slug)
    .first<{ id: string; slug: string; name: string; status: string; timezone: string }>();

  if (!tenant) {
    return c.json({ error: 'Invalid organization, phone, or PIN' }, 401);
  }
  if (tenant.status !== 'active') {
    return c.json({ error: 'Organization account is suspended. Contact platform support.' }, 403);
  }

  const table = role === 'admin' ? 'admins' : 'employees';
  const account = await c.env.DB.prepare(
    `SELECT id, name, phone, pin_hash, pin_salt, must_change_pin, failed_pin_count, locked_until, active
     FROM ${table}
     WHERE tenant_id = ? AND phone = ?`
  )
    .bind(tenant.id, phone)
    .first<{
      id: string;
      name: string;
      phone: string;
      pin_hash: string;
      pin_salt: string;
      must_change_pin: number;
      failed_pin_count: number;
      locked_until: string | null;
      active: number;
    }>();

  if (!account || account.active !== 1) {
    return c.json({ error: 'Invalid organization, phone, or PIN' }, 401);
  }

  const now = new Date();
  if (account.locked_until && Date.parse(account.locked_until) > now.getTime()) {
    return c.json(
      {
        error: 'Account locked due to 5 failed PIN attempts. Try again later.',
        locked_until: account.locked_until,
      },
      423
    );
  }

  const valid = await verifySecret(pin, account.pin_hash, account.pin_salt);
  if (!valid) {
    const nextCount = (account.failed_pin_count || 0) + 1;
    const lockUntil =
      nextCount >= 5 ? new Date(now.getTime() + 15 * 60 * 1000).toISOString() : null;

    await c.env.DB.prepare(
      `UPDATE ${table} SET failed_pin_count = ?, locked_until = ? WHERE id = ?`
    )
      .bind(nextCount, lockUntil, account.id)
      .run();

    if (lockUntil) {
      return c.json(
        {
          error: 'Account locked for 15 minutes after 5 failed PIN attempts.',
          locked_until: lockUntil,
        },
        423
      );
    }

    return c.json(
      {
        error: 'Invalid organization, phone, or PIN',
        attempts_remaining: Math.max(0, 5 - nextCount),
      },
      401
    );
  }

  // Successful login -> reset lockouts
  await c.env.DB.prepare(
    `UPDATE ${table} SET failed_pin_count = 0, locked_until = NULL WHERE id = ?`
  )
    .bind(account.id)
    .run();

  const user: SessionUser = {
    sub: account.id,
    role,
    tenant_id: tenant.id,
    tenant_slug: tenant.slug,
    tenant_name: tenant.name,
    timezone: tenant.timezone || DEFAULT_TIMEZONE,
    name: account.name,
    must_change_pin: account.must_change_pin === 1,
  };

  const token = await signSessionJwt(user, c.env.JWT_SECRET);
  setSessionCookie(c, c.env.COOKIE_NAME, token, c.req.url, c.env.ENVIRONMENT);

  return c.json({ user });
});

authRoutes.post('/auth/superadmin/login', async (c) => {
  await ensureBootstrapSuperadmin(c.env);

  const body = await c.req.json().catch(() => null);
  const parsed = superadminLoginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid credentials payload' }, 400);
  }

  const { email, password } = parsed.data;
  const ip = getClientIp(c.req.raw);

  const ipLimit = await checkRateLimit(c.env.DB, `sa:ip:${ip}`, 20, 15 * 60);
  if (!ipLimit.allowed) {
    return c.json({ error: 'Too many login attempts. Try again later.' }, 429);
  }

  const sa = await c.env.DB.prepare(
    `SELECT id, name, email, password_hash, password_salt, failed_login_count, locked_until, active
     FROM superadmins WHERE email = ?`
  )
    .bind(email)
    .first<{
      id: string;
      name: string;
      email: string;
      password_hash: string;
      password_salt: string;
      failed_login_count: number;
      locked_until: string | null;
      active: number;
    }>();

  if (!sa || sa.active !== 1) {
    return c.json({ error: 'Invalid email or password' }, 401);
  }

  const now = new Date();
  if (sa.locked_until && Date.parse(sa.locked_until) > now.getTime()) {
    return c.json(
      { error: 'Account locked due to failed attempts. Try again later.', locked_until: sa.locked_until },
      423
    );
  }

  const valid = await verifySecret(password, sa.password_hash, sa.password_salt);
  if (!valid) {
    const nextCount = (sa.failed_login_count || 0) + 1;
    const lockUntil =
      nextCount >= 5 ? new Date(now.getTime() + 15 * 60 * 1000).toISOString() : null;
    await c.env.DB.prepare(
      'UPDATE superadmins SET failed_login_count = ?, locked_until = ? WHERE id = ?'
    )
      .bind(nextCount, lockUntil, sa.id)
      .run();
    return c.json({ error: 'Invalid email or password' }, 401);
  }

  await c.env.DB.prepare(
    'UPDATE superadmins SET failed_login_count = 0, locked_until = NULL WHERE id = ?'
  )
    .bind(sa.id)
    .run();

  const user: SessionUser = {
    sub: sa.id,
    role: 'superadmin',
    tenant_id: null,
    tenant_slug: null,
    tenant_name: null,
    timezone: DEFAULT_TIMEZONE,
    name: sa.name,
    must_change_pin: false,
  };

  const token = await signSessionJwt(user, c.env.JWT_SECRET);
  setSessionCookie(c, c.env.COOKIE_NAME, token, c.req.url, c.env.ENVIRONMENT);
  return c.json({ user });
});

authRoutes.post('/auth/change-pin', requireAuth({ allowMustChangePin: true }), async (c) => {
  const session = c.get('session');
  const body = await c.req.json().catch(() => null);
  const parsed = changePinSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid PIN format' }, 400);
  }

  const { current_pin, new_pin } = parsed.data;

  if (session.role === 'superadmin') {
    if (new_pin.length < 8) {
      return c.json({ error: 'Superadmin password must be at least 8 characters' }, 400);
    }
    const sa = await c.env.DB.prepare(
      'SELECT password_hash, password_salt FROM superadmins WHERE id = ?'
    )
      .bind(session.sub)
      .first<{ password_hash: string; password_salt: string }>();
    if (!sa || !(await verifySecret(current_pin, sa.password_hash, sa.password_salt))) {
      return c.json({ error: 'Current password is incorrect' }, 400);
    }
    const { hash, salt } = await hashSecret(new_pin);
    await c.env.DB.prepare(
      'UPDATE superadmins SET password_hash = ?, password_salt = ? WHERE id = ?'
    )
      .bind(hash, salt, session.sub)
      .run();
    return c.json({ ok: true, user: session });
  }

  if (!/^\d{6}$/.test(new_pin)) {
    return c.json({ error: 'New PIN must be exactly 6 digits' }, 400);
  }
  if (current_pin === new_pin) {
    return c.json({ error: 'New PIN must be different from your current PIN' }, 400);
  }

  const table = session.role === 'admin' ? 'admins' : 'employees';
  const row = await c.env.DB.prepare(
    `SELECT pin_hash, pin_salt FROM ${table} WHERE id = ? AND tenant_id = ?`
  )
    .bind(session.sub, session.tenant_id)
    .first<{ pin_hash: string; pin_salt: string }>();

  if (!row || !(await verifySecret(current_pin, row.pin_hash, row.pin_salt))) {
    return c.json({ error: 'Current PIN is incorrect' }, 400);
  }

  const { hash, salt } = await hashSecret(new_pin);
  await c.env.DB.prepare(
    `UPDATE ${table} SET pin_hash = ?, pin_salt = ?, must_change_pin = 0 WHERE id = ? AND tenant_id = ?`
  )
    .bind(hash, salt, session.sub, session.tenant_id)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId: session.tenant_id,
    actorType: session.role,
    actorId: session.sub,
    action: 'change_pin',
    employeeId: session.role === 'employee' ? session.sub : null,
    reason: 'User changed PIN',
  });

  const updatedUser: SessionUser = {
    ...session,
    must_change_pin: false,
  };
  const token = await signSessionJwt(updatedUser, c.env.JWT_SECRET);
  setSessionCookie(c, c.env.COOKIE_NAME, token, c.req.url, c.env.ENVIRONMENT);

  return c.json({ ok: true, user: updatedUser });
});

authRoutes.post('/auth/logout', (c) => {
  clearSessionCookie(c, c.env.COOKIE_NAME, c.req.url, c.env.ENVIRONMENT);
  return c.json({ ok: true });
});

authRoutes.get('/auth/me', requireAuth({ allowMustChangePin: true }), (c) => {
  return c.json({ user: c.get('session') });
});

export default authRoutes;
