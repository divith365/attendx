import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  DEFAULT_TIMEZONE,
  deriveTenantShortName,
  formatTenantAppName,
  getLocalParts,
  isBirthdayOnDate,
  normalizeTenDigitPhone,
  PHONE_FORMAT_ERROR,
  type SessionUser,
} from '@attendance/shared';
import type { AppEnv } from '../types.js';
import {
  EMPLOYEE_SESSION_TTL_SECONDS,
  SESSION_TTL_SECONDS,
  hashSecret,
  signFileUrl,
  signSessionJwt,
  verifySecret,
  verifySessionJwt,
} from '../lib/crypto.js';
import {
  deriveLogo192Key,
  extractLogoVersion,
  readPngDimensions,
} from '../lib/tenant-logo.js';
import { checkRateLimit } from '../lib/rate-limit.js';
import { ensureBootstrapSuperadmin } from '../lib/bootstrap.js';
import { writeAuditLog } from '../lib/audit.js';
import { listActiveGreetingsForDate } from '../lib/greetings.js';
import {
  evaluateEmployeeDevice,
  fetchEmployeeAndSharedDevices,
  getTenantSettings,
  parseDeviceMeta,
  prepareUpsertEmployeeDeviceStmt,
} from '../lib/punch-helpers.js';
import { clearSessionCookie, requireAuth, setSessionCookie } from '../middleware/auth.js';

const authRoutes = new Hono<AppEnv>();

const loginSchema = z.object({
  tenant_slug: z.string().trim().min(2).max(64).transform((v) => v.toLowerCase()),
  phone: z
    .string()
    .trim()
    .transform((val, ctx) => {
      const normalized = normalizeTenDigitPhone(val);
      if (!normalized) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: PHONE_FORMAT_ERROR });
        return z.NEVER;
      }
      return normalized;
    }),
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 6 digits'),
  role: z.enum(['employee', 'admin']).optional().default('employee'),
  device_meta: z.unknown().optional(),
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

interface SwitchTargetAccount {
  id: string;
  name: string;
  phone: string;
  must_change_pin: number;
  locked_until: string | null;
  active: number;
}

async function findOppositeRoleAccount(
  db: D1Database,
  tenantId: string,
  currentRole: 'admin' | 'employee',
  currentSub: string
): Promise<SwitchTargetAccount | null> {
  const sourceTable = currentRole === 'admin' ? 'admins' : 'employees';
  const targetTable = currentRole === 'admin' ? 'employees' : 'admins';
  const current = await db
    .prepare(`SELECT phone FROM ${sourceTable} WHERE id = ? AND tenant_id = ?`)
    .bind(currentSub, tenantId)
    .first<{ phone: string }>();
  if (!current?.phone) return null;

  const rawPhone = current.phone.trim();
  const normPhone = normalizeTenDigitPhone(rawPhone) || rawPhone;

  return db
    .prepare(
      `SELECT id, name, phone, must_change_pin, locked_until, active
       FROM ${targetTable}
       WHERE tenant_id = ? AND active = 1 AND (phone = ? OR phone = ?)`
    )
    .bind(tenantId, rawPhone, normPhone)
    .first<SwitchTargetAccount>();
}

authRoutes.get('/tenants/resolve', async (c) => {
  const slug = (c.req.query('slug') || '').trim().toLowerCase();
  if (!slug) {
    return c.json({ error: 'Tenant slug is required' }, 400);
  }
  const tenant = await c.env.DB.prepare(
    'SELECT id, slug, name, short_name, status, timezone, logo_r2_key FROM tenants WHERE slug = ?'
  )
    .bind(slug)
    .first<{
      id: string;
      slug: string;
      name: string;
      short_name: string | null;
      status: string;
      timezone: string;
      logo_r2_key: string | null;
    }>();

  if (!tenant) {
    return c.json({ error: 'Organization not found' }, 404);
  }

  const logoUrl = tenant.logo_r2_key
    ? await signFileUrl(tenant.logo_r2_key, c.env.FILE_SIGNING_SECRET, 3600)
    : null;

  return c.json({
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      short_name: deriveTenantShortName(tenant.name, tenant.short_name),
      app_name: formatTenantAppName(tenant.name, tenant.short_name),
      status: tenant.status,
      timezone: tenant.timezone,
      logo_version: extractLogoVersion(tenant.logo_r2_key),
      logo_url: logoUrl,
    },
  });
});

authRoutes.get('/tenants/manifest', async (c) => {
  const slug = (c.req.query('slug') || '').trim().toLowerCase();
  const tenant = slug
    ? await c.env.DB.prepare(
        'SELECT slug, name, short_name, logo_r2_key FROM tenants WHERE slug = ?'
      )
        .bind(slug)
        .first<{
          slug: string;
          name: string;
          short_name: string | null;
          logo_r2_key: string | null;
        }>()
    : null;

  const defaultIcons = [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ];

  const manifest = tenant
    ? (() => {
        const appName = formatTenantAppName(tenant.name, tenant.short_name);
        const logoVer = extractLogoVersion(tenant.logo_r2_key);
        const baseSrc = `/api/tenants/icon?slug=${encodeURIComponent(tenant.slug)}&v=${encodeURIComponent(logoVer || '0')}`;
        const icons = logoVer
          ? defaultIcons.map((icon) => ({
              ...icon,
              src: `${baseSrc}&size=${icon.sizes.split('x')[0]}`,
            }))
          : defaultIcons;

        return {
          id: `/login?tenant=${encodeURIComponent(tenant.slug)}`,
          name: appName,
          short_name: appName,
          description: `${tenant.name} Attendance App powered by AttendX`,
          start_url: `/login?tenant=${encodeURIComponent(tenant.slug)}`,
          scope: '/',
          display: 'standalone',
          background_color: '#0f172a',
          theme_color: '#2563eb',
          orientation: 'portrait-primary',
          icons,
        };
      })()
    : {
        id: '/',
        name: 'AttendX',
        short_name: 'AttendX',
        description: 'Multi-tenant Face + Geofence Attendance Progressive Web App',
        start_url: '/login',
        scope: '/',
        display: 'standalone',
        background_color: '#0f172a',
        theme_color: '#2563eb',
        orientation: 'portrait-primary',
        icons: defaultIcons,
      };

  return new Response(JSON.stringify(manifest), {
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
    },
  });
});

authRoutes.get('/tenants/icon', async (c) => {
  const slug = (c.req.query('slug') || '').trim().toLowerCase();
  const size = c.req.query('size') === '512' ? '512' : '192';
  if (slug) {
    const tenant = await c.env.DB.prepare(
      'SELECT logo_r2_key FROM tenants WHERE slug = ?'
    )
      .bind(slug)
      .first<{ logo_r2_key: string | null }>();
    if (tenant?.logo_r2_key) {
      const key = size === '192' ? deriveLogo192Key(tenant.logo_r2_key) : tenant.logo_r2_key;
      const obj = key ? await c.env.SELFIE_BUCKET.get(key) : null;
      if (obj) {
        const bytes = await obj.arrayBuffer();
        const dimensions = readPngDimensions(bytes);
        if (dimensions?.width === Number(size) && dimensions.height === Number(size)) {
          return new Response(bytes, {
            headers: {
              'Content-Type': 'image/png',
              'Cache-Control': c.req.query('v') ? 'public, max-age=86400' : 'no-cache',
            },
          });
        }
      }
    }
  }
  return c.redirect(size === '512' ? '/icon-512.png' : '/icon-192.png', 302);
});

authRoutes.post('/auth/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: parsed.error.issues[0]?.message || 'Invalid login payload',
        details: parsed.error.flatten(),
      },
      400
    );
  }

  const { tenant_slug, phone, pin, role } = parsed.data;
  const ip = getClientIp(c.req.raw);

  // Rate limit by IP and by tenant+phone
  const ipLimit = await checkRateLimit(c.env.DB, `login:ip:${ip}`, 30, 15 * 60);
  if (!ipLimit.allowed) {
    if (role === 'admin') {
      await writeAuditLog(c.env.DB, {
        tenantId: null,
        actorType: 'admin',
        actorId: phone,
        action: 'admin_login_failed',
        newValue: { tenant_slug, phone, ip },
        reason: 'Too many login attempts from this IP',
      });
    }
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
    if (role === 'admin') {
      await writeAuditLog(c.env.DB, {
        tenantId: null,
        actorType: 'admin',
        actorId: phone,
        action: 'admin_login_failed',
        newValue: { tenant_slug, phone, ip },
        reason: 'Too many login attempts for phone number',
      });
    }
    return c.json(
      { error: 'Too many login attempts for this phone number. Try again later.' },
      429
    );
  }

  const tenant = await c.env.DB.prepare(
    'SELECT id, slug, name, short_name, status, timezone, logo_r2_key FROM tenants WHERE slug = ?'
  )
    .bind(tenant_slug)
    .first<{
      id: string;
      slug: string;
      name: string;
      short_name: string | null;
      status: string;
      timezone: string;
      logo_r2_key: string | null;
    }>();

  if (!tenant) {
    if (role === 'admin') {
      await writeAuditLog(c.env.DB, {
        tenantId: null,
        actorType: 'admin',
        actorId: phone,
        action: 'admin_login_failed',
        newValue: { tenant_slug, phone, ip },
        reason: 'Organization not found',
      });
    }
    return c.json({ error: 'Invalid organization, phone, or PIN' }, 401);
  }
  if (tenant.status !== 'active') {
    if (role === 'admin') {
      await writeAuditLog(c.env.DB, {
        tenantId: tenant.id,
        actorType: 'admin',
        actorId: phone,
        action: 'admin_login_failed',
        newValue: { tenant_slug, phone, ip },
        reason: 'Organization account suspended',
      });
    }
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
    if (role === 'admin') {
      await writeAuditLog(c.env.DB, {
        tenantId: tenant.id,
        actorType: 'admin',
        actorId: account?.id ?? phone,
        action: 'admin_login_failed',
        newValue: { phone, ip },
        reason: account ? 'Admin account inactive' : 'Unknown admin phone',
      });
    }
    return c.json({ error: 'Invalid organization, phone, or PIN' }, 401);
  }

  const now = new Date();
  if (account.locked_until && Date.parse(account.locked_until) > now.getTime()) {
    await writeAuditLog(c.env.DB, {
      tenantId: tenant.id,
      actorType: role,
      actorId: account.id,
      employeeId: role === 'employee' ? account.id : null,
      action: role === 'admin' ? 'admin_login_failed' : 'employee_login_failed',
      newValue: { phone, ip, locked_until: account.locked_until },
      reason: 'Login attempt while account locked',
    });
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

    await writeAuditLog(c.env.DB, {
      tenantId: tenant.id,
      actorType: role,
      actorId: account.id,
      employeeId: role === 'employee' ? account.id : null,
      action: role === 'admin' ? 'admin_login_failed' : 'employee_login_failed',
      newValue: { phone, ip, failed_pin_count: nextCount, locked_until: lockUntil },
      reason: lockUntil
        ? 'Account locked for 15 minutes after 5 failed PIN attempts'
        : `Invalid PIN (${nextCount}/5 failed attempts)`,
    });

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

  const deviceId = (c.req.header('X-Device-Id') || '').trim() || null;
  if (role === 'employee' && deviceId) {
    const [settings, deviceRows] = await Promise.all([
      getTenantSettings(c.env.DB, tenant.id),
      fetchEmployeeAndSharedDevices(c.env.DB, tenant.id, account.id, deviceId),
    ]);
    const { existingDevice, ownCount, sharedOwner } = evaluateEmployeeDevice(
      deviceRows,
      account.id,
      deviceId
    );
    if (sharedOwner && settings.block_shared_device !== 0) {
      await writeAuditLog(c.env.DB, {
        tenantId: tenant.id,
        actorType: 'employee',
        actorId: account.id,
        employeeId: account.id,
        action: 'employee_login_blocked',
        newValue: {
          phone,
          name: account.name,
          ip,
          device_id: deviceId,
          registered_to: sharedOwner.employee_name,
        },
        reason: `${account.name} login blocked: phone already linked to ${sharedOwner.employee_name}`,
      });
      return c.json(
        {
          error: `This phone is already linked to another employee (${sharedOwner.employee_name}). Use your own phone or ask your Admin to unbind the device.`,
          code: 'SHARED_DEVICE',
        },
        403
      );
    }

    if (ownCount === 0 || existingDevice) {
      await prepareUpsertEmployeeDeviceStmt(c.env.DB, {
        existingDeviceId: existingDevice?.id ?? null,
        tenantId: tenant.id,
        employeeId: account.id,
        deviceId,
        now: now.toISOString(),
        meta: parseDeviceMeta(parsed.data.device_meta),
      }).run();
    }
  }

  // Successful login -> reset lockouts
  await c.env.DB.prepare(
    `UPDATE ${table} SET failed_pin_count = 0, locked_until = NULL WHERE id = ?`
  )
    .bind(account.id)
    .run();

  if (role === 'admin') {
    await writeAuditLog(c.env.DB, {
      tenantId: tenant.id,
      actorType: 'admin',
      actorId: account.id,
      action: 'admin_login_success',
      newValue: { phone, name: account.name, ip },
      reason: 'Admin logged in',
    });
  } else {
    await writeAuditLog(c.env.DB, {
      tenantId: tenant.id,
      actorType: 'employee',
      actorId: account.id,
      employeeId: account.id,
      action: 'employee_login_success',
      newValue: { phone, name: account.name, ip, device_id: deviceId ?? undefined },
      reason: `${account.name} logged in`,
    });
  }

  const oppositeMatch = await findOppositeRoleAccount(c.env.DB, tenant.id, role, account.id);

  const user: SessionUser = {
    sub: account.id,
    role,
    tenant_id: tenant.id,
    tenant_slug: tenant.slug,
    tenant_name: tenant.name,
    tenant_short_name: deriveTenantShortName(tenant.name, tenant.short_name),
    tenant_logo_url: tenant.logo_r2_key
      ? await signFileUrl(tenant.logo_r2_key, c.env.FILE_SIGNING_SECRET, 3600)
      : null,
    timezone: tenant.timezone || DEFAULT_TIMEZONE,
    name: account.name,
    must_change_pin: account.must_change_pin === 1,
    can_switch_role: Boolean(oppositeMatch),
  };

  const ttlSeconds = role === 'employee' ? EMPLOYEE_SESSION_TTL_SECONDS : SESSION_TTL_SECONDS;
  const token = await signSessionJwt(user, c.env.JWT_SECRET, ttlSeconds);
  setSessionCookie(c, c.env.COOKIE_NAME, token, c.req.url, c.env.ENVIRONMENT, ttlSeconds);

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
    await writeAuditLog(c.env.DB, {
      tenantId: null,
      actorType: 'superadmin',
      actorId: email,
      action: 'superadmin_login_failed',
      newValue: { email, ip },
      reason: 'Rate limit exceeded',
    });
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
    await writeAuditLog(c.env.DB, {
      tenantId: null,
      actorType: 'superadmin',
      actorId: sa?.id ?? email,
      action: 'superadmin_login_failed',
      newValue: { email, ip },
      reason: sa ? 'Superadmin account inactive' : 'Unknown Superadmin email',
    });
    return c.json({ error: 'Invalid email or password' }, 401);
  }

  const now = new Date();
  if (sa.locked_until && Date.parse(sa.locked_until) > now.getTime()) {
    await writeAuditLog(c.env.DB, {
      tenantId: null,
      actorType: 'superadmin',
      actorId: sa.id,
      action: 'superadmin_login_failed',
      newValue: { email, ip, locked_until: sa.locked_until },
      reason: 'Login attempt while Superadmin account locked',
    });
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
    await writeAuditLog(c.env.DB, {
      tenantId: null,
      actorType: 'superadmin',
      actorId: sa.id,
      action: 'superadmin_login_failed',
      newValue: { email, ip, failed_login_count: nextCount, locked_until: lockUntil },
      reason: lockUntil
        ? 'Superadmin locked for 15 minutes after 5 failed attempts'
        : `Invalid password (${nextCount}/5 failed attempts)`,
    });
    return c.json({ error: 'Invalid email or password' }, 401);
  }

  await c.env.DB.prepare(
    'UPDATE superadmins SET failed_login_count = 0, locked_until = NULL WHERE id = ?'
  )
    .bind(sa.id)
    .run();

  await writeAuditLog(c.env.DB, {
    tenantId: null,
    actorType: 'superadmin',
    actorId: sa.id,
    action: 'superadmin_login_success',
    newValue: { email, ip },
    reason: 'Superadmin logged in',
  });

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
      await writeAuditLog(c.env.DB, {
        tenantId: null,
        actorType: 'superadmin',
        actorId: session.sub,
        action: 'superadmin_change_password_failed',
        reason: 'Incorrect current password',
      });
      return c.json({ error: 'Current password is incorrect' }, 400);
    }
    const { hash, salt } = await hashSecret(new_pin);
    await c.env.DB.prepare(
      'UPDATE superadmins SET password_hash = ?, password_salt = ? WHERE id = ?'
    )
      .bind(hash, salt, session.sub)
      .run();
    await writeAuditLog(c.env.DB, {
      tenantId: null,
      actorType: 'superadmin',
      actorId: session.sub,
      action: 'superadmin_change_password',
      reason: 'Superadmin updated password',
    });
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
  const ttlSeconds =
    session.role === 'employee' ? EMPLOYEE_SESSION_TTL_SECONDS : SESSION_TTL_SECONDS;
  const token = await signSessionJwt(updatedUser, c.env.JWT_SECRET, ttlSeconds);
  setSessionCookie(c, c.env.COOKIE_NAME, token, c.req.url, c.env.ENVIRONMENT, ttlSeconds);

  return c.json({ ok: true, user: updatedUser });
});

authRoutes.post('/auth/logout', async (c) => {
  const token = getCookie(c, c.env.COOKIE_NAME);
  if (token) {
    const payload = await verifySessionJwt(token, c.env.JWT_SECRET);
    if (payload && payload.tenant_id && (payload.role === 'employee' || payload.role === 'admin')) {
      const ip = getClientIp(c.req.raw);
      await writeAuditLog(c.env.DB, {
        tenantId: payload.tenant_id,
        actorType: payload.role,
        actorId: payload.sub,
        employeeId: payload.role === 'employee' ? payload.sub : null,
        action: payload.role === 'employee' ? 'employee_logout' : 'admin_logout',
        newValue: { name: payload.name, ip },
        reason: `${payload.name} logged out`,
      });
    }
  }
  clearSessionCookie(c, c.env.COOKIE_NAME, c.req.url, c.env.ENVIRONMENT);
  return c.json({ ok: true });
});

authRoutes.get(
  '/auth/me',
  requireAuth({ allowMustChangePin: true, allowSuperadminTenantScope: true }),
  async (c) => {
  const session = c.get('session');
  if (!session.tenant_id) {
    return c.json({ user: session });
  }
  const tenant = await c.env.DB.prepare(
    'SELECT name, short_name, slug, timezone, address, gst_number, logo_r2_key FROM tenants WHERE id = ?'
  )
    .bind(session.tenant_id)
    .first<{
      name: string;
      short_name: string | null;
      slug: string;
      timezone: string;
      address: string | null;
      gst_number: string | null;
      logo_r2_key: string | null;
    }>();

  const canSwitch =
    !session.acting_as_superadmin &&
    (session.role === 'admin' || session.role === 'employee')
      ? Boolean(
          await findOppositeRoleAccount(c.env.DB, session.tenant_id, session.role, session.sub)
        )
      : false;

  const empRow =
    session.role === 'employee'
      ? await c.env.DB.prepare(
          'SELECT date_of_birth, date_of_joining, email, emergency_contact, profile_photo_r2_key FROM employees WHERE id = ? AND tenant_id = ?'
        )
          .bind(session.sub, session.tenant_id)
          .first<{
            date_of_birth: string | null;
            date_of_joining: string | null;
            email: string | null;
            emergency_contact: string | null;
            profile_photo_r2_key: string | null;
          }>()
      : null;
  const dateOfBirth = empRow?.date_of_birth ?? null;
  const profilePhotoUrl = empRow?.profile_photo_r2_key
    ? await signFileUrl(empRow.profile_photo_r2_key, c.env.FILE_SIGNING_SECRET, 3600)
    : null;
  const tz = tenant?.timezone || DEFAULT_TIMEZONE;
  const todayLocal = getLocalParts(new Date().toISOString(), tz).dateStr;
  const isBirthdayToday = isBirthdayOnDate(dateOfBirth, todayLocal);
  const activeGreetings =
    session.role === 'employee'
      ? await listActiveGreetingsForDate(c.env.DB, session.tenant_id, todayLocal)
      : [];

  const enriched: SessionUser = tenant
    ? {
        ...session,
        tenant_name: tenant.name,
        tenant_short_name: deriveTenantShortName(tenant.name, tenant.short_name),
        tenant_slug: tenant.slug,
        tenant_address: tenant.address,
        tenant_gst: tenant.gst_number,
        timezone: tenant.timezone,
        tenant_logo_url: tenant.logo_r2_key
          ? await signFileUrl(tenant.logo_r2_key, c.env.FILE_SIGNING_SECRET, 3600)
          : null,
        can_switch_role: canSwitch,
        ...(session.role === 'employee'
          ? {
              date_of_birth: dateOfBirth,
              date_of_joining: empRow?.date_of_joining ?? null,
              email: empRow?.email ?? null,
              emergency_contact: empRow?.emergency_contact ?? null,
              profile_photo_url: profilePhotoUrl,
              is_birthday_today: isBirthdayToday,
              active_greetings: activeGreetings,
            }
          : {}),
      }
    : { ...session, can_switch_role: canSwitch };

  if (session.role === 'employee' && !session.must_change_pin) {
    const refreshedToken = await signSessionJwt(
      session,
      c.env.JWT_SECRET,
      EMPLOYEE_SESSION_TTL_SECONDS
    );
    setSessionCookie(
      c,
      c.env.COOKIE_NAME,
      refreshedToken,
      c.req.url,
      c.env.ENVIRONMENT,
      EMPLOYEE_SESSION_TTL_SECONDS
    );
  }

  return c.json({ user: enriched });
});

authRoutes.post(
  '/auth/switch-role',
  requireAuth({ roles: ['admin', 'employee'] }),
  async (c) => {
    const session = c.get('session');
    if (session.acting_as_superadmin || !session.tenant_id) {
      return c.json({ error: 'Role switching is not available in this session' }, 403);
    }

    const currentRole = session.role as 'admin' | 'employee';
    const targetRole: 'admin' | 'employee' = currentRole === 'admin' ? 'employee' : 'admin';

    const target = await findOppositeRoleAccount(
      c.env.DB,
      session.tenant_id,
      currentRole,
      session.sub
    );
    if (!target) {
      return c.json(
        {
          error:
            targetRole === 'employee'
              ? 'No active employee account found with your phone number.'
              : 'No active admin account found with your phone number.',
        },
        403
      );
    }

    if (target.locked_until && Date.parse(target.locked_until) > Date.now()) {
      return c.json(
        {
          error: `Your ${targetRole} account is temporarily locked. Try again later.`,
          locked_until: target.locked_until,
        },
        423
      );
    }

    const tenant = await c.env.DB.prepare(
      'SELECT id, slug, name, short_name, timezone, address, gst_number, logo_r2_key FROM tenants WHERE id = ?'
    )
      .bind(session.tenant_id)
      .first<{
        id: string;
        slug: string;
        name: string;
        short_name: string | null;
        timezone: string;
        address: string | null;
        gst_number: string | null;
        logo_r2_key: string | null;
      }>();

    if (!tenant) {
      return c.json({ error: 'Tenant not found' }, 404);
    }

    const user: SessionUser = {
      sub: target.id,
      role: targetRole,
      tenant_id: tenant.id,
      tenant_slug: tenant.slug,
      tenant_name: tenant.name,
      tenant_short_name: deriveTenantShortName(tenant.name, tenant.short_name),
      tenant_address: tenant.address,
      tenant_gst: tenant.gst_number,
      tenant_logo_url: tenant.logo_r2_key
        ? await signFileUrl(tenant.logo_r2_key, c.env.FILE_SIGNING_SECRET, 3600)
        : null,
      timezone: tenant.timezone || DEFAULT_TIMEZONE,
      name: target.name,
      must_change_pin: target.must_change_pin === 1,
      can_switch_role: true,
    };

    const ttlSeconds =
      targetRole === 'employee' ? EMPLOYEE_SESSION_TTL_SECONDS : SESSION_TTL_SECONDS;
    const token = await signSessionJwt(user, c.env.JWT_SECRET, ttlSeconds);
    setSessionCookie(c, c.env.COOKIE_NAME, token, c.req.url, c.env.ENVIRONMENT, ttlSeconds);

    await writeAuditLog(c.env.DB, {
      tenantId: tenant.id,
      actorType: currentRole,
      actorId: session.sub,
      employeeId: targetRole === 'employee' ? target.id : session.sub,
      action: 'role_switched',
      newValue: {
        from_role: currentRole,
        to_role: targetRole,
        target_id: target.id,
      },
      reason: `${session.name} switched role from ${currentRole} to ${targetRole}`,
    });

    return c.json({ user });
  }
);

export default authRoutes;
