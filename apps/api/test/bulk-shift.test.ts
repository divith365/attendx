import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

class CookieJar {
  private cookies = new Map<string, string>();

  capture(res: Response) {
    const raw = res.headers.get('set-cookie');
    if (!raw) return;
    const firstPair = raw.split(';')[0];
    const eq = firstPair.indexOf('=');
    if (eq > 0) {
      const name = firstPair.slice(0, eq).trim();
      const val = firstPair.slice(eq + 1).trim();
      if (!val || raw.includes('Max-Age=0')) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  header(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
}

async function apiFetch(
  path: string,
  jar: CookieJar,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  const cookieHeader = jar.header();
  if (cookieHeader) {
    headers.set('Cookie', cookieHeader);
  }
  const res = await SELF.fetch(`https://example.com${path}`, {
    ...init,
    headers,
  });
  jar.capture(res);
  return res;
}

describe('Admin bulk employee shift update', () => {
  it('assigns, unassigns, and rejects cross-tenant shift_id via bulk-settings', async () => {
    const saJar = new CookieJar();
    const saLogin = await apiFetch('/api/auth/superadmin/login', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'superadmin@attendance.local',
        password: 'ChangeMe123!',
      }),
    });
    expect(saLogin.status).toBe(200);

    const createTenant = async (slug: string, name: string, phone: string) => {
      const res = await apiFetch('/api/superadmin/tenants', saJar, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug,
          name,
          admin_name: `${name} Admin`,
          admin_phone: phone,
          admin_pin: '123456',
        }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as {
        tenant: { id: string };
        default_shift_id: string;
      };
    };

    const tenantA = await createTenant('bulkshift-a', 'Bulk Shift A', '9800000001');
    const tenantB = await createTenant('bulkshift-b', 'Bulk Shift B', '9800000002');

    const adminAJar = new CookieJar();
    const loginA = await apiFetch('/api/auth/login', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_slug: 'bulkshift-a',
        phone: '9800000001',
        pin: '123456',
        role: 'admin',
      }),
    });
    expect(loginA.status).toBe(200);

    const changePinRes = await apiFetch('/api/auth/change-pin', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_pin: '123456', new_pin: '234567' }),
    });
    expect(changePinRes.status).toBe(200);

    // Create a second shift in Tenant A
    const createShiftRes = await apiFetch('/api/admin/shifts', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Evening Shift',
        start_time: '14:00',
        end_time: '22:00',
      }),
    });
    expect(createShiftRes.status).toBe(201);
    const { id: eveningShiftId } = (await createShiftRes.json()) as { id: string };

    // Create two employees without a shift initially
    const empIds: string[] = [];
    for (const [idx, phone] of ['9800000011', '9800000012'].entries()) {
      const res = await apiFetch('/api/admin/employees', adminAJar, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          emp_code: `BS0${idx + 1}`,
          name: `Worker ${idx + 1}`,
          phone,
          pin: '112233',
          shift_id: null,
        }),
      });
      expect(res.status).toBe(201);
      empIds.push(((await res.json()) as { id: string }).id);
    }

    // 1. Bulk assign Evening Shift
    const assignRes = await apiFetch('/api/admin/employees/bulk-settings', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_ids: empIds,
        shift_id: eveningShiftId,
      }),
    });
    expect(assignRes.status).toBe(200);
    expect(await assignRes.json()).toEqual({ ok: true, count: 2 });

    const listRes1 = await apiFetch('/api/admin/employees', adminAJar);
    expect(listRes1.status).toBe(200);
    const list1 = (await listRes1.json()) as {
      employees: Array<{ id: string; shift_id: string | null }>;
    };
    for (const id of empIds) {
      expect(list1.employees.find((e) => e.id === id)?.shift_id).toBe(eveningShiftId);
    }

    // 2. Reject cross-tenant shift_id from Tenant B
    const crossTenantRes = await apiFetch('/api/admin/employees/bulk-settings', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_ids: empIds,
        shift_id: tenantB.default_shift_id,
      }),
    });
    expect(crossTenantRes.status).toBe(400);

    // 3. Bulk unassign shift_id (null)
    const unassignRes = await apiFetch('/api/admin/employees/bulk-settings', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_ids: empIds,
        shift_id: null,
      }),
    });
    expect(unassignRes.status).toBe(200);

    const listRes2 = await apiFetch('/api/admin/employees', adminAJar);
    const list2 = (await listRes2.json()) as {
      employees: Array<{ id: string; shift_id: string | null }>;
    };
    for (const id of empIds) {
      expect(list2.employees.find((e) => e.id === id)?.shift_id).toBeNull();
    }

    // Clean up test tenants
    await apiFetch(`/api/superadmin/tenants/${tenantA.tenant.id}`, saJar, { method: 'DELETE' });
    await apiFetch(`/api/superadmin/tenants/${tenantB.tenant.id}`, saJar, { method: 'DELETE' });
  });
});
