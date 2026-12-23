import { Hono } from 'hono';
import { z } from 'zod';
import { normalizeDateInput, normalizeDateOfBirthInput, normalizeEmailInput, normalizeTenDigitPhone } from '@attendance/shared';
import type { AppEnv } from '../types.js';
import { hashSecret } from '../lib/crypto.js';
import { requireAuth } from '../middleware/auth.js';
import { readPayrollAttendance } from '../lib/payroll-attendance.js';

const routes = new Hono<AppEnv>();
const encoder = new TextEncoder();
const codePattern = /^[a-f0-9]{48}$/;
const employmentDate = z.string().date().nullable();
const payload = z.object({
  action: z.enum(['status', 'preview', 'connect', 'disconnect', 'sync', 'attendance']),
  month: z.string().regex(/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/).optional(),
  employeeIds: z.array(z.string().uuid()).min(1).max(25).optional(),
  employment: z.array(z.object({
    id: z.string().uuid(),
    joined: employmentDate,
    left: employmentDate,
  })).min(1).max(25).optional(),
  companyId: z.string().uuid(),
  code: z.string().regex(codePattern).optional(),
  tenantId: z.string().uuid().optional(),
  employees: z.array(z.object({
    id: z.string().uuid(),
    code: z.string().trim().min(1).max(32),
    name: z.string().trim().min(2).max(100),
    phone: z.string(),
    date_of_joining: z.string().nullable().optional(),
    date_of_birth: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
    emergency_contact: z.string().nullable().optional(),
    gender: z.string().nullable().optional(),
  })).min(1).max(25).optional(),
});

const connectionSelect = `
 SELECT t.id, t.slug, t.name, t.timezone
 FROM attendx_payroll_connections c JOIN tenants t ON t.id=c.tenant_id
 WHERE t.status='active' AND
`;

async function digest(value: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function codeHash(code: string) {
  return Array.from(await digest(code), byte => byte.toString(16).padStart(2, '0')).join('');
}

routes.post('/tenant/:id/code', requireAuth({ roles: ['superadmin'] }), async c => {
  const secret = c.env.PAYROLL_INTEGRATION_SECRET;
  if (!secret || secret.length < 32) return c.json({ error: 'Payroll integration is not configured.' }, 503);
  const tenantId = c.req.param('id');
  const code = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
  const expiresAt = Date.now() + 15 * 60 * 1000;
  const saved = await c.env.DB.prepare(`
    INSERT INTO attendx_payroll_connections(tenant_id,pairing_hash,pairing_expires_at)
    SELECT id,?,? FROM tenants WHERE id=? AND status='active'
    ON CONFLICT(tenant_id) DO UPDATE SET pairing_hash=excluded.pairing_hash,pairing_expires_at=excluded.pairing_expires_at
    WHERE attendx_payroll_connections.payroll_company_id IS NULL
    RETURNING tenant_id
  `).bind(await codeHash(code), expiresAt, tenantId).first();
  if (!saved) return c.json({ error: 'The tenant is already connected or unavailable.' }, 409);
  c.header('Cache-Control', 'no-store');
  return c.json({ code, expiresAt });
});

routes.post('/', async c => {
  c.header('Cache-Control', 'no-store');
  const secret = c.env.PAYROLL_INTEGRATION_SECRET;
  if (!secret || secret.length < 32) return c.json({ error: 'Payroll integration is not configured.' }, 503);
  const provided = c.req.header('Authorization');
  if (!provided?.startsWith('Bearer ') || provided.length > 512) return c.json({ error: 'Access denied.' }, 401);
  const [expected, given] = await Promise.all([digest(secret), digest(provided.slice(7))]);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ given[i];
  if (difference) return c.json({ error: 'Access denied.' }, 401);

  const parsed = payload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid Payroll integration request.' }, 400);
  const { action, companyId, code, employees, tenantId } = parsed.data;
  const db = c.env.DB;
  const connected = () => db.prepare(connectionSelect + ' c.payroll_company_id=?')
    .bind(companyId).first<{id:string;slug:string;name:string;timezone:string}>();
  if (action === 'status') return c.json({ tenant: await connected() });

  if (action === 'preview' || action === 'connect') {
    if (!code) return c.json({ error: 'Enter an AttendX connection code.' }, 400);
    const hash = await codeHash(code);
    const tenant = await db.prepare(connectionSelect + ' c.pairing_hash=? AND c.pairing_expires_at>? AND c.payroll_company_id IS NULL')
      .bind(hash, Date.now()).first<{id:string;slug:string;name:string;timezone:string}>();
    if (!tenant) return c.json({ error: 'Connection code expired or already used.' }, 409);
    if (action === 'preview') return c.json({ tenant });
    if (tenant.id !== tenantId) return c.json({ error: 'The previewed tenant has changed. Preview the tenant again.' }, 409);
    try {
      const linked = await db.prepare(`
        UPDATE attendx_payroll_connections
        SET payroll_company_id=?,pairing_hash=NULL,pairing_expires_at=NULL
        WHERE tenant_id=? AND pairing_hash=? AND pairing_expires_at>?
        AND payroll_company_id IS NULL
        AND EXISTS(SELECT 1 FROM tenants WHERE id=? AND status='active')
        RETURNING tenant_id
      `).bind(companyId, tenant.id, hash, Date.now(), tenant.id).first();
      if (!linked) return c.json({ error: 'The connection changed. Request a fresh code.' }, 409);
    } catch (error) {
      if (!String(error).includes('UNIQUE constraint failed')) throw error;
      return c.json({ error: 'This Payroll company already has an AttendX connection.' }, 409);
    }
    return c.json({ tenant });
  }

  const tenant = await connected();
  if (!tenant) return c.json({ error: 'Connect an active AttendX tenant first.' }, 409);
  if (action === 'disconnect') {
    await db.prepare('UPDATE attendx_payroll_connections SET payroll_company_id=NULL,pairing_hash=NULL,pairing_expires_at=NULL WHERE tenant_id=? AND payroll_company_id=?')
      .bind(tenant.id, companyId).run();
    return c.json({ tenant: null });
  }
  if (action === 'attendance') {
    const { month, employeeIds, employment } = parsed.data;
    if (!month || !employeeIds || new Set(employeeIds).size !== employeeIds.length) {
      return c.json({ error: 'Choose a month and distinct Payroll employees.' }, 400);
    }
    if (employment && (employment.length !== employeeIds.length ||
        new Set(employment.map(row => row.id)).size !== employeeIds.length ||
        employment.some(row => !employeeIds.includes(row.id) || (row.joined && row.left && row.joined > row.left)))) {
      return c.json({ error: 'Invalid Payroll employment dates.' }, 400);
    }
    const rows = await readPayrollAttendance(db, tenant, companyId, month, employeeIds, employment);
    return c.json({ rows });
  }
  if (!employees) return c.json({ error: 'No employees were supplied.' }, 400);

  const results: Array<{id:string; status:'created'|'linked'|'already linked'|'needs attention'; reason?:string}> = [];
  for (const employee of employees) {
    const phone = normalizeTenDigitPhone(employee.phone);
    if (!phone) {
      results.push({ id: employee.id, status: 'needs attention', reason: 'Invalid mobile number.' });
      continue;
    }
    const joined = normalizeDateInput(employee.date_of_joining ?? '');
    const born = normalizeDateOfBirthInput(employee.date_of_birth ?? '');
    const email = normalizeEmailInput(employee.email ?? '');
    const emergencyContact = normalizeTenDigitPhone(employee.emergency_contact ?? '');
    const payrollGender = employee.gender?.trim().toLowerCase();
    const gender = payrollGender === 'transgender' ? 'other'
      : payrollGender === 'male' || payrollGender === 'female' || payrollGender === 'other' ? payrollGender : null;
    const profile = [joined, born, email, emergencyContact, gender];
    const hasProfile = profile.some(Boolean);
    const fillMissingProfile = (id: string, matchedPhone: string) => db.prepare(`
      UPDATE employees
      SET date_of_joining=CASE WHEN nullif(trim(date_of_joining),'') IS NULL THEN coalesce(?1,date_of_joining) ELSE date_of_joining END,
          date_of_birth=CASE WHEN nullif(trim(date_of_birth),'') IS NULL THEN coalesce(?2,date_of_birth) ELSE date_of_birth END,
          email=CASE WHEN nullif(trim(email),'') IS NULL THEN coalesce(?3,email) ELSE email END,
          emergency_contact=CASE WHEN nullif(trim(emergency_contact),'') IS NULL THEN coalesce(?4,emergency_contact) ELSE emergency_contact END,
          gender=CASE WHEN nullif(trim(gender),'') IS NULL THEN coalesce(?5,gender) ELSE gender END
      WHERE id=?6 AND tenant_id=?7 AND active=1 AND lower(emp_code)=lower(?8) AND phone=?9
        AND ((?1 IS NOT NULL AND nullif(trim(date_of_joining),'') IS NULL)
          OR (?2 IS NOT NULL AND nullif(trim(date_of_birth),'') IS NULL)
          OR (?3 IS NOT NULL AND nullif(trim(email),'') IS NULL)
          OR (?4 IS NOT NULL AND nullif(trim(emergency_contact),'') IS NULL)
          OR (?5 IS NOT NULL AND nullif(trim(gender),'') IS NULL))
        AND EXISTS (
          SELECT 1 FROM attendx_payroll_employees m
          JOIN attendx_payroll_connections c ON c.tenant_id=m.tenant_id AND c.payroll_company_id=m.payroll_company_id
          JOIN tenants t ON t.id=m.tenant_id AND t.status='active'
          WHERE m.tenant_id=?7 AND m.payroll_company_id=?10 AND m.payroll_employee_id=?11 AND m.employee_id=?6
        )
    `).bind(...profile, id, tenant.id, employee.code, matchedPhone, companyId, employee.id);

    const existingLink = await db.prepare(`
      SELECT e.id,e.emp_code,e.phone,e.active FROM attendx_payroll_employees m
      JOIN employees e ON e.id=m.employee_id AND e.tenant_id=m.tenant_id
      WHERE m.tenant_id=? AND m.payroll_company_id=? AND m.payroll_employee_id=?
    `).bind(tenant.id, companyId, employee.id).first<{id:string;emp_code:string;phone:string;active:number}>();
    if (existingLink) {
      const matches = existingLink.emp_code.toLowerCase() === employee.code.toLowerCase() && normalizeTenDigitPhone(existingLink.phone) === phone;
      if (matches && existingLink.active && hasProfile) {
        await fillMissingProfile(existingLink.id, existingLink.phone).run();
      }
      results.push(matches && existingLink.active ? { id: employee.id, status: 'already linked' }
        : { id: employee.id, status: 'needs attention', reason: 'The linked AttendX employee is inactive or their code or mobile has changed.' });
      continue;
    }
    const { results: matches } = await db.prepare(`
      SELECT id,emp_code,phone,active FROM employees WHERE tenant_id=? AND (lower(emp_code)=lower(?) OR phone=?)
    `).bind(tenant.id, employee.code, phone).all<{id:string;emp_code:string;phone:string;active:number}>();
    const match = matches[0];
    if (match && (matches.length !== 1 || match.phone !== phone || match.emp_code.toLowerCase() !== employee.code.toLowerCase() || !match.active)) {
      results.push({ id: employee.id, status: 'needs attention', reason: 'Employee code or mobile conflicts with an existing AttendX record.' });
      continue;
    }
    const id = match?.id || crypto.randomUUID();
    const link = db.prepare(`
      INSERT INTO attendx_payroll_employees(tenant_id,payroll_company_id,payroll_employee_id,employee_id)
      SELECT l.tenant_id,l.payroll_company_id,?,e.id
      FROM attendx_payroll_connections l JOIN tenants t ON t.id=l.tenant_id
      JOIN employees e ON e.id=? AND e.tenant_id=t.id
      WHERE l.tenant_id=? AND l.payroll_company_id=? AND t.status='active'
        AND e.active=1 AND lower(e.emp_code)=lower(?) AND e.phone=?
    `).bind(employee.id,id,tenant.id,companyId,employee.code,phone);
    try {
      let statements = hasProfile && match ? [link, fillMissingProfile(id, match.phone)] : [link];
      if (!match) {
        const temporaryPin = phone.slice(-6);
        const { hash, salt } = await hashSecret(temporaryPin);
        const create = db.prepare(`
          INSERT INTO employees(id,tenant_id,emp_code,name,phone,pin_hash,pin_salt,must_change_pin,active,created_at,date_of_joining,date_of_birth,email,emergency_contact,gender)
          SELECT ?,t.id,?,?,?,?,?,1,1,?,?,?,?,?,? FROM attendx_payroll_connections l JOIN tenants t ON t.id=l.tenant_id
          WHERE t.id=? AND l.payroll_company_id=? AND t.status='active'
            AND NOT EXISTS(SELECT 1 FROM employees WHERE tenant_id=t.id AND (lower(emp_code)=lower(?) OR phone=?))
        `).bind(id,employee.code,employee.name,phone,hash,salt,new Date().toISOString(),...profile,tenant.id,companyId,employee.code,phone);
        const assignSites = db.prepare(`
          INSERT INTO employee_locations (tenant_id, employee_id, location_id)
          SELECT e.tenant_id, e.id, s.id
          FROM employees e JOIN locations s ON s.tenant_id = e.tenant_id
          WHERE e.id = ? AND e.tenant_id = ? AND s.active = 1
        `).bind(id, tenant.id);
        statements = [create, assignSites, link];
      }
      const written = await db.batch(statements);
      if (!written[statements.indexOf(link)]?.meta.changes) {
        results.push({ id: employee.id, status: 'needs attention', reason: 'The AttendX connection or employee changed. Retry the sync.' });
        continue;
      }
      results.push({ id: employee.id, status: match ? 'linked' : 'created' });
    } catch (error) {
      if (!String(error).includes('UNIQUE constraint failed')) throw error;
      results.push({ id: employee.id, status: 'needs attention', reason: 'The employee is already linked or changed during sync. Retry to check their status.' });
    }
  }
  return c.json({ results });
});

export default routes;
