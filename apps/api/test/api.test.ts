import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { runScheduledMaintenance } from '../src/cron.js';

class CookieJar {
  private cookies = new Map<string, string>();

  capture(res: Response) {
    const raw = res.headers.get('set-cookie');
    if (!raw) return;
    // Split on cookie boundaries cleanly for single session cookie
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

function makeFakeJpeg(): Blob {
  return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])], {
    type: 'image/jpeg',
  });
}

function makeDescriptor(seed = 0.1): number[] {
  return Array.from({ length: 128 }, (_, i) => Number((seed + i * 0.001).toFixed(4)));
}

describe('Multi-tenant SaaS Attendance API', () => {
  it('enforces superadmin, tenant isolation, auth rules, punching, admin review, manual edits, reports, and cron', async () => {
    const saJar = new CookieJar();
    const adminAJar = new CookieJar();
    const adminBJar = new CookieJar();
    const empAJar = new CookieJar();

    // 1. Superadmin login
    const saLogin = await apiFetch('/api/auth/superadmin/login', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'superadmin@attendance.local',
        password: 'ChangeMe123!',
      }),
    });
    expect(saLogin.status).toBe(200);
    const saJson = (await saLogin.json()) as { user: { role: string } };
    expect(saJson.user.role).toBe('superadmin');

    // 2. Superadmin creates Tenant A ("acme") and Tenant B ("beta")
    const tARes = await apiFetch('/api/superadmin/tenants', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Acme Corp',
        slug: 'acme',
        plan: 'pro',
        timezone: 'Asia/Kolkata',
        admin_name: 'Alice Admin',
        admin_phone: '9990001111',
        admin_pin: '123456',
      }),
    });
    expect(tARes.status).toBe(201);
    const tAData = (await tARes.json()) as {
      tenant: { id: string };
      default_shift_id: string;
    };

    const tBRes = await apiFetch('/api/superadmin/tenants', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Beta Ltd',
        slug: 'beta',
        plan: 'standard',
        timezone: 'Asia/Kolkata',
        admin_name: 'Bob Admin',
        admin_phone: '9990002222',
        admin_pin: '654321',
      }),
    });
    expect(tBRes.status).toBe(201);

    // 3. Admin A logs in -> forced PIN change blocks /api/admin/employees with 403
    const aLogin = await apiFetch('/api/auth/login', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_slug: 'acme',
        phone: '9990001111',
        pin: '123456',
        role: 'admin',
      }),
    });
    expect(aLogin.status).toBe(200);
    const aLoginBody = (await aLogin.json()) as { user: { must_change_pin: boolean } };
    expect(aLoginBody.user.must_change_pin).toBe(true);

    const blockedRes = await apiFetch('/api/admin/employees', adminAJar);
    expect(blockedRes.status).toBe(403);

    const aChangePin = await apiFetch('/api/auth/change-pin', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_pin: '123456', new_pin: '234567' }),
    });
    expect(aChangePin.status).toBe(200);

    // Admin B also logs in and changes PIN
    await apiFetch('/api/auth/login', adminBJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_slug: 'beta',
        phone: '9990002222',
        pin: '654321',
        role: 'admin',
      }),
    });
    await apiFetch('/api/auth/change-pin', adminBJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_pin: '654321', new_pin: '765432' }),
    });

    // 4. Admin A updates Tenant A shift to wide window so punch tests run at any hour
    const shiftUpd = await apiFetch(`/api/admin/shifts/${tAData.default_shift_id}`, adminAJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        start_time: '00:00',
        end_time: '23:59',
        earliest_in_min: 0,
        grace_late_min: 1440,
        punch_out_window_min: 1440,
        timeout_hours: 12,
        timeout_action: 'flag',
      }),
    });
    expect(shiftUpd.status).toBe(200);

    // 5. Admin A creates HQ location and Employee E1
    const locRes = await apiFetch('/api/admin/locations', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mumbai HQ',
        lat: 19.076,
        lng: 72.8777,
        radius_m: 150,
      }),
    });
    expect(locRes.status).toBe(201);
    const { id: locId } = (await locRes.json()) as { id: string };

    const empRes = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'EMP001',
        name: 'Riya Sharma',
        phone: '9876543210',
        pin: '111222',
        shift_id: tAData.default_shift_id,
        location_ids: [locId],
      }),
    });
    expect(empRes.status).toBe(201);
    const { id: empId } = (await empRes.json()) as { id: string };

    // Tenant isolation check: Admin B cannot see Tenant A's employee or location
    const bEmps = (await (await apiFetch('/api/admin/employees', adminBJar)).json()) as {
      employees: unknown[];
    };
    expect(bEmps.employees.length).toBe(0);
    const bGetA = await apiFetch(`/api/admin/employees/${empId}`, adminBJar);
    expect(bGetA.status).toBe(404);

    // 6. Face registration: rejects missing consent or <3 photos, accepts 3 photos with consent
    const badFaces = new FormData();
    badFaces.append('consent', 'false');
    badFaces.append('descriptors', JSON.stringify([makeDescriptor(0.1)]));
    badFaces.append('photos', makeFakeJpeg(), 'f1.jpg');
    expect(
      (
        await apiFetch(`/api/admin/employees/${empId}/faces`, adminAJar, {
          method: 'POST',
          body: badFaces,
        })
      ).status
    ).toBe(400);

    const goodFaces = new FormData();
    goodFaces.append('consent', 'true');
    goodFaces.append(
      'descriptors',
      JSON.stringify([makeDescriptor(0.1), makeDescriptor(0.12), makeDescriptor(0.14)])
    );
    goodFaces.append('photos', makeFakeJpeg(), 'f1.jpg');
    goodFaces.append('photos', makeFakeJpeg(), 'f2.jpg');
    goodFaces.append('photos', makeFakeJpeg(), 'f3.jpg');
    const faceReg = await apiFetch(`/api/admin/employees/${empId}/faces`, adminAJar, {
      method: 'POST',
      body: goodFaces,
    });
    expect(faceReg.status).toBe(201);

    // 7. Account lockout after 5 wrong PINs
    for (let i = 0; i < 4; i++) {
      const bad = await apiFetch('/api/auth/login', new CookieJar(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenant_slug: 'acme', phone: '9876543210', pin: '000000' }),
      });
      expect(bad.status).toBe(401);
    }
    const lockRes = await apiFetch('/api/auth/login', new CookieJar(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_slug: 'acme', phone: '9876543210', pin: '000000' }),
    });
    expect(lockRes.status).toBe(423);

    // Even right PIN is locked during 15m window
    const lockedRightPin = await apiFetch('/api/auth/login', new CookieJar(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_slug: 'acme', phone: '9876543210', pin: '111222' }),
    });
    expect(lockedRightPin.status).toBe(423);

    // Admin resets employee PIN -> clears lockout and forces PIN change
    const resetRes = await apiFetch(`/api/admin/employees/${empId}/reset-pin`, adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '333444' }),
    });
    expect(resetRes.status).toBe(200);

    // Employee logs in & changes PIN
    const eLogin = await apiFetch('/api/auth/login', empAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_slug: 'acme', phone: '9876543210', pin: '333444' }),
    });
    expect(eLogin.status).toBe(200);
    expect((await apiFetch('/api/me/status', empAJar)).status).toBe(403);

    await apiFetch('/api/auth/change-pin', empAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_pin: '333444', new_pin: '555666' }),
    });

    const facesRes = await apiFetch('/api/me/faces', empAJar);
    expect(facesRes.status).toBe(200);
    const facesJson = (await facesRes.json()) as { faces: Array<{ photo_url: string }> };
    expect(facesJson.faces.length).toBe(3);

    // Signed photo URL serves image from R2
    const signedPhotoRes = await apiFetch(facesJson.faces[0].photo_url, empAJar);
    expect(signedPhotoRes.status).toBe(200);

    // 8. Punch outside fence -> rejected
    const outsideForm = new FormData();
    outsideForm.append('type', 'in');
    outsideForm.append('lat', '19.1200'); // far away
    outsideForm.append('lng', '72.8777');
    outsideForm.append('accuracy', '15');
    outsideForm.append('score', '0.20');
    outsideForm.append('liveness', 'true');
    outsideForm.append('selfie', makeFakeJpeg(), 'selfie.jpg');
    const outsideRes = await apiFetch('/api/punch', empAJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-1' },
      body: outsideForm,
    });
    expect(outsideRes.status).toBe(201);
    const outsidePunch = (await outsideRes.json()) as {
      punch: { status: string; reason: string; new_device: number };
    };
    expect(outsidePunch.punch.status).toBe('rejected');
    expect(outsidePunch.punch.reason).toBe('outside_fence');
    expect(outsidePunch.punch.new_device).toBe(0); // first device not flagged

    // 9. Punch with failed liveness -> rejected
    const livenessFailForm = new FormData();
    livenessFailForm.append('type', 'in');
    livenessFailForm.append('lat', '19.0761');
    livenessFailForm.append('lng', '72.8777');
    livenessFailForm.append('accuracy', '12');
    livenessFailForm.append('score', '0.20');
    livenessFailForm.append('liveness', 'false');
    livenessFailForm.append('selfie', makeFakeJpeg(), 'selfie.jpg');
    const liveFailRes = await apiFetch('/api/punch', empAJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-1' },
      body: livenessFailForm,
    });
    const liveFailJson = (await liveFailRes.json()) as {
      punch: { status: string; reason: string };
    };
    expect(liveFailJson.punch.status).toBe('rejected');
    expect(liveFailJson.punch.reason).toBe('liveness_failed');

    // 10. Punch with face mismatch from a second device -> pending + new_device = 1
    const mismatchForm = new FormData();
    mismatchForm.append('type', 'in');
    mismatchForm.append('lat', '19.0761');
    mismatchForm.append('lng', '72.8777');
    mismatchForm.append('accuracy', '12');
    mismatchForm.append('score', '0.78'); // > 0.50 threshold
    mismatchForm.append('liveness', 'true');
    mismatchForm.append('selfie', makeFakeJpeg(), 'selfie.jpg');
    const mismatchRes = await apiFetch('/api/punch', empAJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-2' },
      body: mismatchForm,
    });
    const mismatchJson = (await mismatchRes.json()) as {
      punch: { id: string; status: string; reason: string; new_device: number };
    };
    expect(mismatchJson.punch.status).toBe('pending');
    expect(mismatchJson.punch.reason).toBe('face_mismatch');
    expect(mismatchJson.punch.new_device).toBe(1);

    // Admin approves pending punch
    const approveRes = await apiFetch(
      `/api/admin/punches/${mismatchJson.punch.id}/approve`,
      adminAJar,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Verified lighting difference' }),
      }
    );
    expect(approveRes.status).toBe(200);

    // 11. Admin edits punch time -> keeps server_time unchanged, marks manual, writes audit log
    const newEffTime = '2026-12-06T04:05:00.000Z';
    const editRes = await apiFetch(`/api/admin/punches/${mismatchJson.punch.id}`, adminAJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ effective_time: newEffTime, reason: 'Corrected network delay' }),
    });
    expect(editRes.status).toBe(200);

    // Reports & CSV export
    const csvRes = await apiFetch('/api/admin/reports?month=2026-12&format=csv', adminAJar);
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain('EMP001');
    expect(csvText).toContain('Yes'); // manual entry

    // 12. Cron timeout flagging test (simulate 15 hours later)
    const future = new Date(Date.parse(newEffTime) + 15 * 3_600_000);
    const cronRes = await runScheduledMaintenance(env as unknown as Parameters<typeof runScheduledMaintenance>[0], future);
    expect(cronRes.flagged).toBe(1);

    // 12b. Creating employee with no location_ids defaults to all active tenant locations
    const emp2Res = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'EMP002',
        name: 'Default Site User',
        phone: '9876543211',
        pin: '111222',
      }),
    });
    expect(emp2Res.status).toBe(201);
    const { id: emp2Id } = (await emp2Res.json()) as { id: string };
    const emp2Detail = (await (await apiFetch(`/api/admin/employees/${emp2Id}`, adminAJar)).json()) as {
      employee: { location_ids: string[] };
    };
    expect(emp2Detail.employee.location_ids).toContain(locId);

    // 12c. Admin manual punch + delete punch
    const manualRes = await apiFetch('/api/admin/punches', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_id: emp2Id,
        type: 'in',
        effective_time: '2026-12-06T04:00:00.000Z',
        reason: 'Manual test punch',
      }),
    });
    expect(manualRes.status).toBe(201);
    const { id: manualPunchId } = (await manualRes.json()) as { id: string };
    const delPunchRes = await apiFetch(`/api/admin/punches/${manualPunchId}`, adminAJar, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Remove test punch' }),
    });
    expect(delPunchRes.status).toBe(200);

    // 12c2. Admin bulk-deletes multiple punches
    const bulkM1 = await apiFetch('/api/admin/punches', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_id: emp2Id,
        type: 'in',
        effective_time: '2026-12-06T04:10:00.000Z',
        reason: 'Bulk test 1',
      }),
    });
    const bulkM2 = await apiFetch('/api/admin/punches', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_id: emp2Id,
        type: 'out',
        effective_time: '2026-12-06T12:10:00.000Z',
        reason: 'Bulk test 2',
      }),
    });
    const m1 = (await bulkM1.json()) as { id: string };
    const m2 = (await bulkM2.json()) as { id: string };
    const bulkDelRes = await apiFetch('/api/admin/punches/bulk-delete', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ punch_ids: [m1.id, m2.id], reason: 'Cleanup bulk punches' }),
    });
    expect(bulkDelRes.status).toBe(200);
    const bulkDelJson = (await bulkDelRes.json()) as { deleted: number };
    expect(bulkDelJson.deleted).toBe(2);

    // 12c3. Enforce 1 IN/OUT per day by default + allow opt-out via settings
    const todayInIso = new Date(Date.now() - 60_000).toISOString();
    const todayOutIso = new Date(Date.now() - 30_000).toISOString();
    await apiFetch('/api/admin/punches', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_id: empId,
        type: 'in',
        effective_time: todayInIso,
        reason: 'Daily IN',
      }),
    });
    await apiFetch('/api/admin/punches', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_id: empId,
        type: 'out',
        effective_time: todayOutIso,
        reason: 'Daily OUT',
      }),
    });

    const statusCompleted = (await (await apiFetch('/api/me/status', empAJar)).json()) as {
      daily_completed: boolean;
    };
    expect(statusCompleted.daily_completed).toBe(true);

    const repeatInForm = new FormData();
    repeatInForm.append('type', 'in');
    repeatInForm.append('lat', '19.0761');
    repeatInForm.append('lng', '72.8777');
    repeatInForm.append('accuracy', '12');
    repeatInForm.append('score', '0.20');
    repeatInForm.append('liveness', 'true');
    repeatInForm.append('selfie', makeFakeJpeg(), 'selfie.jpg');
    const repeatRes = await apiFetch('/api/punch', empAJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-1' },
      body: repeatInForm,
    });
    expect(repeatRes.status).toBe(409);
    const repeatJson = (await repeatRes.json()) as { code: string };
    expect(repeatJson.code).toBe('DAILY_LIMIT_REACHED');

    const optOutRes = await apiFetch('/api/admin/settings', adminAJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        match_threshold: 0.5,
        min_gps_accuracy_m: 50,
        liveness_required: 1,
        selfie_retention_days: 90,
        one_punch_per_day: 0,
      }),
    });
    expect(optOutRes.status).toBe(200);
    const statusOptOut = (await (await apiFetch('/api/me/status', empAJar)).json()) as {
      daily_completed: boolean;
    };
    expect(statusOptOut.daily_completed).toBe(false);

    // 12d. Bulk deactivate & bulk reactivate employees
    const bulkDeact = await apiFetch('/api/admin/employees/bulk-status', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_ids: [empId, emp2Id], active: 0 }),
    });
    expect(bulkDeact.status).toBe(200);

    const bulkAct = await apiFetch('/api/admin/employees/bulk-status', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_ids: [empId, emp2Id], active: 1 }),
    });
    expect(bulkAct.status).toBe(200);

    // 12e. Admin clears tenant audit log
    const clearAuditRes = await apiFetch('/api/admin/audit', adminAJar, {
      method: 'DELETE',
    });
    expect(clearAuditRes.status).toBe(200);
    const afterClearAudit = (await (await apiFetch('/api/admin/audit', adminAJar)).json()) as {
      logs: unknown[];
    };
    expect(afterClearAudit.logs.length).toBe(0);

    // 12f. Login failure logging (superadmin + admin), superadmin tenant filtering & clearing
    const badSaLogin = await apiFetch('/api/auth/superadmin/login', new CookieJar(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'superadmin@attendance.local',
        password: 'WrongPassword!',
      }),
    });
    expect(badSaLogin.status).toBe(401);

    const badAdminLogin = await apiFetch('/api/auth/login', new CookieJar(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_slug: 'acme',
        phone: '9990001111',
        pin: '999999',
        role: 'admin',
      }),
    });
    expect(badAdminLogin.status).toBe(401);

    const saPlatformAudit = (await (
      await apiFetch('/api/superadmin/audit?tenant_id=platform&action=login_failed', saJar)
    ).json()) as { logs: Array<{ action: string }> };
    expect(saPlatformAudit.logs.some((l) => l.action === 'superadmin_login_failed')).toBe(true);

    const saTenantAAudit = (await (
      await apiFetch(`/api/superadmin/audit?tenant_id=${tAData.tenant.id}&action=login_events`, saJar)
    ).json()) as { logs: Array<{ action: string }> };
    expect(saTenantAAudit.logs.some((l) => l.action === 'admin_login_failed')).toBe(true);
    expect(saTenantAAudit.logs.some((l) => l.action === 'admin_login_success')).toBe(true);

    const clearPlatformAudit = await apiFetch('/api/superadmin/audit?tenant_id=platform', saJar, {
      method: 'DELETE',
    });
    expect(clearPlatformAudit.status).toBe(200);
    const afterPlatformClear = (await (
      await apiFetch('/api/superadmin/audit?tenant_id=platform', saJar)
    ).json()) as { logs: unknown[] };
    expect(afterPlatformClear.logs.length).toBe(0);

    // 13. Superadmin suspends Tenant A -> blocks Admin A requests
    const suspendRes = await apiFetch(`/api/superadmin/tenants/${tAData.tenant.id}`, saJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'suspended' }),
    });
    expect(suspendRes.status).toBe(200);

    const afterSuspend = await apiFetch('/api/admin/employees', adminAJar);
    expect(afterSuspend.status).toBe(403);
  }, 15_000);
});
