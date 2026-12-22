import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { getLocalDayOfWeek, getLocalParts, localDateTimeToUtcIso } from '@attendance/shared';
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

    const tBForm = new FormData();
    tBForm.append('name', 'Beta Ltd');
    tBForm.append('slug', 'beta');
    tBForm.append('plan', 'standard');
    tBForm.append('timezone', 'Asia/Kolkata');
    tBForm.append('address', '42 MG Road, Bengaluru');
    tBForm.append('gst_number', '29AABCU9603R1ZM');
    tBForm.append('admin_name', 'Bob Admin');
    tBForm.append('admin_phone', '9990002222');
    tBForm.append('admin_pin', '654321');
    tBForm.append('logo', makeFakeJpeg(), 'beta-logo.jpg');
    const tBRes = await apiFetch('/api/superadmin/tenants', saJar, {
      method: 'POST',
      body: tBForm,
    });
    expect(tBRes.status).toBe(201);
    const tBData = (await tBRes.json()) as {
      tenant: { id: string; address: string | null; gst_number: string | null; logo_url: string | null };
    };
    expect(tBData.tenant.address).toBe('42 MG Road, Bengaluru');
    expect(tBData.tenant.gst_number).toBe('29AABCU9603R1ZM');
    expect(tBData.tenant.logo_url).toBeTruthy();

    // Superadmin edits Tenant B name & address cleanly
    const tBEditForm = new FormData();
    tBEditForm.append('name', 'Beta Technologies Pvt Ltd');
    tBEditForm.append('address', '88 Indiranagar, Bengaluru');
    tBEditForm.append('gst_number', '29AABCU9603R1ZN');
    const tBEditRes = await apiFetch(`/api/superadmin/tenants/${tBData.tenant.id}`, saJar, {
      method: 'PATCH',
      body: tBEditForm,
    });
    expect(tBEditRes.status).toBe(200);
    const tBEditJson = (await tBEditRes.json()) as {
      tenant: { name: string; address: string | null; gst_number: string | null };
    };
    expect(tBEditJson.tenant.name).toBe('Beta Technologies Pvt Ltd');
    expect(tBEditJson.tenant.address).toBe('88 Indiranagar, Bengaluru');
    expect(tBEditJson.tenant.gst_number).toBe('29AABCU9603R1ZN');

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
    expect(eLogin.headers.get('set-cookie')).toContain('Max-Age=2592000');
    expect((await apiFetch('/api/me/status', empAJar)).status).toBe(403);

    const eChangePinRes = await apiFetch('/api/auth/change-pin', empAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_pin: '333444', new_pin: '555666' }),
    });
    expect(eChangePinRes.status).toBe(200);
    expect(eChangePinRes.headers.get('set-cookie')).toContain('Max-Age=2592000');

    const eMeRes = await apiFetch('/api/auth/me', empAJar);
    expect(eMeRes.status).toBe(200);
    expect(eMeRes.headers.get('set-cookie')).toContain('Max-Age=2592000');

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

    // 10. Punch with face mismatch from a second device -> strictly rejected + new_device = 1 + no open shift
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
    expect(mismatchJson.punch.status).toBe('rejected');
    expect(mismatchJson.punch.reason).toBe('face_mismatch');
    expect(mismatchJson.punch.new_device).toBe(1);

    // Rejected face_mismatch must not open a shift or block retrying Punch IN
    const statusAfterMismatch = (await (await apiFetch('/api/me/status', empAJar)).json()) as {
      open_punch: unknown;
    };
    expect(statusAfterMismatch.open_punch).toBeNull();

    // Valid retry Punch IN from unrecognized second device -> held as pending (new_device_approval), then Admin approves & binds device
    const validInForm = new FormData();
    validInForm.append('type', 'in');
    validInForm.append('lat', '19.0761');
    validInForm.append('lng', '72.8777');
    validInForm.append('accuracy', '12');
    validInForm.append('score', '0.20');
    validInForm.append('liveness', 'true');
    validInForm.append('selfie', makeFakeJpeg(), 'selfie.jpg');
    const validInRes = await apiFetch('/api/punch', empAJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-2' },
      body: validInForm,
    });
    expect(validInRes.status).toBe(201);
    const validInJson = (await validInRes.json()) as {
      punch: { id: string; status: string; reason: string | null };
    };
    expect(validInJson.punch.status).toBe('pending');
    expect(validInJson.punch.reason).toBe('new_device_approval');

    const approveNewDevRes = await apiFetch(
      `/api/admin/punches/${validInJson.punch.id}/approve`,
      adminAJar,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
    );
    expect(approveNewDevRes.status).toBe(200);

    const devicesAfterApprove = (await (
      await apiFetch(`/api/admin/employees/${empId}/devices`, adminAJar)
    ).json()) as { devices: Array<{ device_id: string }> };
    expect(devicesAfterApprove.devices.length).toBe(1);
    expect(devicesAfterApprove.devices[0].device_id).toBe('dev-uuid-2');

    // 11. Admin edits punch time -> keeps server_time unchanged, marks manual, writes audit log
    const newEffTime = '2026-12-06T04:05:00.000Z';
    const editRes = await apiFetch(`/api/admin/punches/${validInJson.punch.id}`, adminAJar, {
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
    const todayLocalDate = getLocalParts(new Date().toISOString(), 'Asia/Kolkata').dateStr;
    const todayStartMs = Date.parse(localDateTimeToUtcIso(todayLocalDate, '00:00'));
    const todayInIso = new Date(Math.max(todayStartMs, Date.now() - 60_000)).toISOString();
    const todayOutIso = new Date(Math.max(todayStartMs + 1_000, Date.now() - 30_000)).toISOString();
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
      headers: { 'X-Device-Id': 'dev-uuid-2' },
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

    // 12d. Bulk deactivate & bulk reactivate employees (photos preserved)
    const bulkDeact = await apiFetch('/api/admin/employees/bulk-status', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_ids: [empId, emp2Id], active: 0 }),
    });
    expect(bulkDeact.status).toBe(200);
    expect((await apiFetch('/api/me/status', empAJar)).status).toBe(401);

    const bulkAct = await apiFetch('/api/admin/employees/bulk-status', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_ids: [empId, emp2Id], active: 1 }),
    });
    expect(bulkAct.status).toBe(200);
    const statusAfterReactivate = await apiFetch('/api/me/status', empAJar);
    expect(statusAfterReactivate.status).toBe(200);
    const statusAfterJson = (await statusAfterReactivate.json()) as {
      employee: { face_count: number };
    };
    expect(statusAfterJson.employee.face_count).toBeGreaterThan(0);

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

    // 12g. Face telemetry, look-alike check, rollups, re-registration clear, audit samples & tuning
    const emp2Jar = new CookieJar();
    const emp2Login = await apiFetch('/api/auth/login', emp2Jar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_slug: 'acme', phone: '9876543211', pin: '111222' }),
    });
    expect(emp2Login.status).toBe(200);
    await apiFetch('/api/auth/change-pin', emp2Jar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_pin: '111222', new_pin: '222333' }),
    });

    // Re-register EMP001 faces (prior 12d deactivation wiped biometrics) and register EMP002 very close (0.14 vs 0.15)
    const emp1ReFaces = new FormData();
    emp1ReFaces.append('consent', 'true');
    emp1ReFaces.append(
      'descriptors',
      JSON.stringify([makeDescriptor(0.1), makeDescriptor(0.12), makeDescriptor(0.14)])
    );
    emp1ReFaces.append('photos', makeFakeJpeg(), 'e1f1.jpg');
    emp1ReFaces.append('photos', makeFakeJpeg(), 'e1f2.jpg');
    emp1ReFaces.append('photos', makeFakeJpeg(), 'e1f3.jpg');
    expect(
      (await apiFetch(`/api/admin/employees/${empId}/faces`, adminAJar, { method: 'POST', body: emp1ReFaces }))
        .status
    ).toBe(201);

    const emp2Faces = new FormData();
    emp2Faces.append('consent', 'true');
    emp2Faces.append(
      'descriptors',
      JSON.stringify([makeDescriptor(0.15), makeDescriptor(0.151), makeDescriptor(0.152)])
    );
    emp2Faces.append('photos', makeFakeJpeg(), 'e2f1.jpg');
    emp2Faces.append('photos', makeFakeJpeg(), 'e2f2.jpg');
    emp2Faces.append('photos', makeFakeJpeg(), 'e2f3.jpg');
    expect(
      (await apiFetch(`/api/admin/employees/${emp2Id}/faces`, adminAJar, { method: 'POST', body: emp2Faces }))
        .status
    ).toBe(201);

    // Opt Tenant A into coworker look-alike checks (disabled by default for D1 free-tier savings)
    const enableLookalikeRes = await apiFetch(
      `/api/superadmin/tenants/${tAData.tenant.id}/face-settings`,
      saJar,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          match_threshold: 0.5,
          lookalike_margin: 0.05,
          min_face_det_score: 0.5,
          min_face_size_px: 80,
          min_brightness: 45,
          max_blur: 25,
          liveness_required: 1,
          audit_sample_pct: 5,
          rereg_avg_dist_limit: 0.45,
          rereg_pending_count_limit: 3,
          rereg_spread_max: 0.4,
          rereg_spread_min: 0.1,
        }),
      }
    );
    expect(enableLookalikeRes.status).toBe(200);

    // EMP002 punches with descriptor closer to EMP001 (0.142) -> flagged lookalike_flag & stores telemetry
    const lookalikeForm = new FormData();
    lookalikeForm.append('type', 'in');
    lookalikeForm.append('lat', '19.0761');
    lookalikeForm.append('lng', '72.8777');
    lookalikeForm.append('accuracy', '10');
    lookalikeForm.append('score', '0.10');
    lookalikeForm.append('liveness', 'true');
    lookalikeForm.append('liveness_ms', '1350');
    lookalikeForm.append('descriptor', JSON.stringify(makeDescriptor(0.142)));
    lookalikeForm.append('face_det_score', '0.92');
    lookalikeForm.append('face_size_px', '148');
    lookalikeForm.append('brightness', '125');
    lookalikeForm.append('blur_score', '6.2');
    lookalikeForm.append(
      'device_meta',
      JSON.stringify({ model: 'Pixel 7', platform: 'Android' })
    );
    lookalikeForm.append('selfie', makeFakeJpeg(), 'lookalike.jpg');
    const lookalikeRes = await apiFetch('/api/punch', emp2Jar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'emp2-dev-1' },
      body: lookalikeForm,
    });
    expect(lookalikeRes.status).toBe(201);
    const lookalikeJson = (await lookalikeRes.json()) as {
      punch: {
        status: string;
        id: string;
        reason: string | null;
        flags: string | null;
        best_distance: number | null;
        nearest_other_distance: number | null;
        nearest_other_employee_id: string | null;
        brightness: number | null;
        liveness_ms: number | null;
      };
    };
    expect(lookalikeJson.punch).toMatchObject({
      status: 'pending',
      reason: 'lookalike_flag',
      nearest_other_employee_id: empId,
      brightness: 125,
      liveness_ms: 1350,
    });
    expect(lookalikeJson.punch.flags).toContain('lookalike');

    // Run forced rollup -> flags confusable pairs with rereg_flag = 1
    await runScheduledMaintenance(
      env as unknown as Parameters<typeof runScheduledMaintenance>[0],
      new Date(),
      { forceRollup: true }
    );
    const empsWithHealth = (await (
      await apiFetch('/api/admin/employees', adminAJar)
    ).json()) as { employees: Array<{ id: string; rereg_flag?: number }> };
    const emp2HealthRow = empsWithHealth.employees.find((e) => e.id === emp2Id);
    expect(emp2HealthRow?.rereg_flag).toBe(1);

    // Re-registering distinct faces for EMP002 clears rereg_flag
    const distinctFaces = new FormData();
    distinctFaces.append('consent', 'true');
    distinctFaces.append(
      'descriptors',
      JSON.stringify([makeDescriptor(0.8), makeDescriptor(0.82), makeDescriptor(0.84)])
    );
    distinctFaces.append('photos', makeFakeJpeg(), 'd1.jpg');
    distinctFaces.append('photos', makeFakeJpeg(), 'd2.jpg');
    distinctFaces.append('photos', makeFakeJpeg(), 'd3.jpg');
    expect(
      (
        await apiFetch(`/api/admin/employees/${emp2Id}/faces`, adminAJar, {
          method: 'POST',
          body: distinctFaces,
        })
      ).status
    ).toBe(201);
    const empsAfterRereg = (await (
      await apiFetch('/api/admin/employees', adminAJar)
    ).json()) as { employees: Array<{ id: string; rereg_flag?: number }> };
    expect(empsAfterRereg.employees.find((e) => e.id === emp2Id)?.rereg_flag).toBe(0);

    // Superadmin updates face-settings (audit_sample_pct = 100) and writes audit log
    const tuneRes = await apiFetch(`/api/superadmin/tenants/${tAData.tenant.id}/face-settings`, saJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        match_threshold: 0.5,
        lookalike_margin: 0.05,
        min_face_det_score: 0.5,
        min_face_size_px: 80,
        min_brightness: 45,
        max_blur: 25,
        liveness_required: 1,
        audit_sample_pct: 100,
        rereg_avg_dist_limit: 0.45,
        rereg_pending_count_limit: 3,
        rereg_spread_max: 0.4,
        rereg_spread_min: 0.1,
      }),
    });
    expect(tuneRes.status).toBe(200);

    // Accepted punch by EMP001 gets audit_sampled = 1
    const sampledForm = new FormData();
    sampledForm.append('type', 'in');
    sampledForm.append('lat', '19.0761');
    sampledForm.append('lng', '72.8777');
    sampledForm.append('accuracy', '10');
    sampledForm.append('score', '0.08');
    sampledForm.append('liveness', 'true');
    sampledForm.append('descriptor', JSON.stringify(makeDescriptor(0.1)));
    sampledForm.append('selfie', makeFakeJpeg(), 'sampled.jpg');
    const sampledPunchRes = await apiFetch('/api/punch', empAJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-2' },
      body: sampledForm,
    });
    expect(sampledPunchRes.status).toBe(201);
    const sampledJson = (await sampledPunchRes.json()) as {
      punch: { id: string; status: string; audit_sampled: number };
    };
    expect(sampledJson.punch.status).toBe('accepted');
    expect(sampledJson.punch.audit_sampled).toBe(1);

    // Superadmin reviews audit sample as wrong_person -> recomputes -> Tenant A health becomes red
    const samplesRes = (await (
      await apiFetch(`/api/superadmin/tenants/${tAData.tenant.id}/audit-samples`, saJar)
    ).json()) as { samples: Array<{ id: string }> };
    expect(samplesRes.samples.some((s) => s.id === sampledJson.punch.id)).toBe(true);

    const markWrongRes = await apiFetch(
      `/api/superadmin/tenants/${tAData.tenant.id}/audit-samples/${sampledJson.punch.id}`,
      saJar,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ result: 'wrong_person' }),
      }
    );
    expect(markWrongRes.status).toBe(200);

    const recomputeRes = await apiFetch(
      `/api/superadmin/tenants/${tAData.tenant.id}/face-stats/recompute`,
      saJar,
      { method: 'POST' }
    );
    expect(recomputeRes.status).toBe(200);

    const healthRes = (await (await apiFetch('/api/superadmin/face-health', saJar)).json()) as {
      tenants: Array<{ tenant_id: string; health: string; audit_wrong_person: number }>;
    };
    const tenantAHealth = healthRes.tenants.find((t) => t.tenant_id === tAData.tenant.id);
    expect(tenantAHealth?.health).toBe('red');
    expect(tenantAHealth?.audit_wrong_person).toBeGreaterThanOrEqual(1);

    const detailRes = (await (
      await apiFetch(`/api/superadmin/tenants/${tAData.tenant.id}/face-stats?days=14`, saJar)
    ).json()) as {
      daily: unknown[];
      histogram: unknown[];
      breakdowns: unknown[];
      recommendation: { status: string };
    };
    expect(detailRes.daily.length).toBeGreaterThanOrEqual(1);
    expect(detailRes.histogram.length).toBeGreaterThanOrEqual(1);
    expect(detailRes.breakdowns.length).toBeGreaterThanOrEqual(1);
    expect(detailRes.recommendation.status).toBe('not_enough_data');

    // 12h. Tenant Admin Dashboard overview & weekly off non-absent + OT behavior
    const emp3Create = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'EMP003',
        name: 'Absent Employee',
        phone: '9876543212',
        pin: '111222',
      }),
    });
    expect(emp3Create.status).toBe(201);
    const { id: emp3Id } = (await emp3Create.json()) as { id: string };

    // First verify working day behavior (no weekly off days configured)
    expect(
      (
        await apiFetch('/api/admin/settings', adminAJar, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            match_threshold: 0.5,
            min_gps_accuracy_m: 50,
            liveness_required: 1,
            selfie_retention_days: 90,
            one_punch_per_day: 0,
            weekly_off_days: '',
          }),
        })
      ).status
    ).toBe(200);

    const dashRes = await apiFetch('/api/admin/dashboard', adminAJar);
    expect(dashRes.status).toBe(200);
    const dashJson = (await dashRes.json()) as {
      today: string;
      is_weekly_off_today: boolean;
      summary: {
        total_employees: number;
        punched_in_today: number;
        not_punched_in_today: number;
        absent_today_count: number;
        weekly_off_today_count: number;
        pending_today_count: number;
      };
      already_in_employees: Array<{ employee_id: string; weekly_off: boolean }>;
      not_in_yet_employees: Array<{ employee_id: string; status_today: string }>;
      last_5_days: Array<{ date: string; present_count: number; absent_count: number }>;
      monthly_daily: Array<{ day: number }>;
      monthly_employees: Array<{ employee_id: string; present_days: number; absent_days: number }>;
    };
    expect(dashJson.is_weekly_off_today).toBe(false);
    expect(dashJson.summary.total_employees).toBe(3);
    expect(dashJson.summary.punched_in_today).toBe(1);
    expect(dashJson.summary.not_punched_in_today).toBe(2);
    expect(dashJson.summary.absent_today_count).toBe(1);
    expect(dashJson.summary.pending_today_count).toBe(1);
    expect(dashJson.already_in_employees.some((e) => e.employee_id === empId)).toBe(true);
    expect(
      dashJson.not_in_yet_employees.find((e) => e.employee_id === emp3Id)?.status_today
    ).toBe('absent');
    expect(
      dashJson.not_in_yet_employees.find((e) => e.employee_id === emp2Id)?.status_today
    ).toBe('pending_review');
    expect(dashJson.last_5_days.length).toBe(5);
    expect(dashJson.monthly_daily.length).toBeGreaterThanOrEqual(28);
    expect(dashJson.monthly_employees.length).toBe(3);

    // Admin approves pending lookalike punch after dashboard pending_review check
    const approveLookalikeRes = await apiFetch(
      `/api/admin/punches/${lookalikeJson.punch.id}/approve`,
      adminAJar,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Verified employee identity' }),
      }
    );
    expect(approveLookalikeRes.status).toBe(200);

    // Fast Punch (liveness_required = 0) with face_mismatch still strictly rejects
    expect(
      (
        await apiFetch('/api/admin/settings', adminAJar, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            match_threshold: 0.5,
            min_gps_accuracy_m: 50,
            liveness_required: 0,
            selfie_retention_days: 90,
            one_punch_per_day: 0,
            weekly_off_days: '',
          }),
        })
      ).status
    ).toBe(200);
    const fastMismatchForm = new FormData();
    fastMismatchForm.append('type', 'out');
    fastMismatchForm.append('lat', '19.0761');
    fastMismatchForm.append('lng', '72.8777');
    fastMismatchForm.append('accuracy', '10');
    fastMismatchForm.append('liveness', 'true');
    fastMismatchForm.append('descriptor', JSON.stringify(makeDescriptor(0.1))); // EMP002 is at 0.8
    fastMismatchForm.append('selfie', makeFakeJpeg(), 'fast-mismatch.jpg');
    const fastMismatchRes = await apiFetch('/api/punch', emp2Jar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'emp2-dev-1' },
      body: fastMismatchForm,
    });
    expect(fastMismatchRes.status).toBe(201);
    const fastMismatchJson = (await fastMismatchRes.json()) as {
      punch: { status: string; reason: string | null };
    };
    expect(fastMismatchJson.punch.status).toBe('rejected');
    expect(fastMismatchJson.punch.reason).toBe('face_mismatch');

    // Configure today's weekday as Weekly Off -> EMP003 is NOT marked absent; OT punch is tagged weekly_off
    const todayWeekday = String(getLocalDayOfWeek(dashJson.today));
    expect(
      (
        await apiFetch('/api/admin/settings', adminAJar, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            match_threshold: 0.5,
            min_gps_accuracy_m: 50,
            liveness_required: 1,
            selfie_retention_days: 90,
            one_punch_per_day: 0,
            weekly_off_days: todayWeekday,
          }),
        })
      ).status
    ).toBe(200);

    const empStatusWeeklyOff = (await (await apiFetch('/api/me/status', empAJar)).json()) as {
      is_weekly_off_today: boolean;
    };
    expect(empStatusWeeklyOff.is_weekly_off_today).toBe(true);

    // EMP001 punches OUT then punches IN on weekly off day -> flagged weekly_off for OT
    const outWeeklyForm = new FormData();
    outWeeklyForm.append('type', 'out');
    outWeeklyForm.append('lat', '19.0761');
    outWeeklyForm.append('lng', '72.8777');
    outWeeklyForm.append('accuracy', '10');
    outWeeklyForm.append('score', '0.08');
    outWeeklyForm.append('liveness', 'true');
    outWeeklyForm.append('descriptor', JSON.stringify(makeDescriptor(0.1)));
    outWeeklyForm.append('selfie', makeFakeJpeg(), 'out-wo.jpg');
    expect(
      (
        await apiFetch('/api/punch', empAJar, {
          method: 'POST',
          headers: { 'X-Device-Id': 'dev-uuid-2' },
          body: outWeeklyForm,
        })
      ).status
    ).toBe(201);

    const inWeeklyForm = new FormData();
    inWeeklyForm.append('type', 'in');
    inWeeklyForm.append('lat', '19.0761');
    inWeeklyForm.append('lng', '72.8777');
    inWeeklyForm.append('accuracy', '10');
    inWeeklyForm.append('score', '0.08');
    inWeeklyForm.append('liveness', 'true');
    inWeeklyForm.append('descriptor', JSON.stringify(makeDescriptor(0.1)));
    inWeeklyForm.append('selfie', makeFakeJpeg(), 'in-wo.jpg');
    const inWeeklyRes = await apiFetch('/api/punch', empAJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-2' },
      body: inWeeklyForm,
    });
    expect(inWeeklyRes.status).toBe(201);
    const inWeeklyJson = (await inWeeklyRes.json()) as { punch: { flags: string | null } };
    expect(inWeeklyJson.punch.flags).toContain('weekly_off');

    const dashOffJson = (await (await apiFetch('/api/admin/dashboard', adminAJar)).json()) as {
      is_weekly_off_today: boolean;
      summary: { absent_today_count: number; weekly_off_today_count: number };
      already_in_employees: Array<{ employee_id: string; weekly_off: boolean }>;
      not_in_yet_employees: Array<{ employee_id: string; status_today: string }>;
    };
    expect(dashOffJson.is_weekly_off_today).toBe(true);
    expect(dashOffJson.summary.absent_today_count).toBe(0);
    expect(dashOffJson.summary.weekly_off_today_count).toBe(1);
    expect(
      dashOffJson.not_in_yet_employees.find((e) => e.employee_id === emp3Id)?.status_today
    ).toBe('weekly_off');
    expect(
      dashOffJson.already_in_employees.find((e) => e.employee_id === empId)?.weekly_off
    ).toBe(true);

    // 12i. Automated DB cleanup: rejected punches (>90d), history (>90d / 3 months), audit logs (>90d), stale rate limits
    const typedEnv = env as unknown as Parameters<typeof runScheduledMaintenance>[0] & {
      DB: D1Database;
    };
    const oldRejId = crypto.randomUUID();
    const oldHistId = crypto.randomUUID();
    const oldAuditId = crypto.randomUUID();
    const daysAgoIso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    await typedEnv.DB.batch([
      typedEnv.DB.prepare(
        `INSERT INTO punches (id, tenant_id, employee_id, type, server_time, effective_time, status, source, created_at)
         VALUES (?, ?, ?, 'in', ?, ?, 'rejected', 'self', ?)`
      ).bind(oldRejId, tAData.tenant.id, empId, daysAgoIso(120), daysAgoIso(120), daysAgoIso(120)),
      typedEnv.DB.prepare(
        `INSERT INTO punches (id, tenant_id, employee_id, type, server_time, effective_time, status, source, created_at)
         VALUES (?, ?, ?, 'in', ?, ?, 'accepted', 'self', ?)`
      ).bind(oldHistId, tAData.tenant.id, empId, daysAgoIso(100), daysAgoIso(100), daysAgoIso(100)),
      typedEnv.DB.prepare(
        `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, created_at)
         VALUES (?, ?, 'system', 'test', 'old_event', ?)`
      ).bind(oldAuditId, tAData.tenant.id, daysAgoIso(100)),
      typedEnv.DB.prepare(
        `INSERT INTO rate_limits (key, count, window_start) VALUES ('stale:ip', 3, ?)`
      ).bind(Math.floor(Date.now() / 1000) - 90_000),
    ]);

    const cleanupRes = await runScheduledMaintenance(typedEnv, new Date(), { forceCleanup: true });
    expect(cleanupRes.punchesPurged).toBeGreaterThanOrEqual(2);
    expect(cleanupRes.auditLogsPurged).toBeGreaterThanOrEqual(1);
    expect(cleanupRes.rateLimitsPurged).toBeGreaterThanOrEqual(1);
    expect(cleanupRes.rollupTenants).toBe(0);

    // 12j. Superadmin can open scoped Tenant Admin console via X-Tenant-Id, while non-superadmins cannot spoof it
    const saMeRes = await apiFetch('/api/auth/me', saJar, {
      headers: { 'X-Tenant-Id': tAData.tenant.id },
    });
    expect(saMeRes.status).toBe(200);
    const saMeJson = (await saMeRes.json()) as {
      user: { role: string; acting_as_superadmin?: boolean; tenant_id: string | null };
    };
    expect(saMeJson.user.role).toBe('admin');
    expect(saMeJson.user.acting_as_superadmin).toBe(true);
    expect(saMeJson.user.tenant_id).toBe(tAData.tenant.id);

    const saGetSet = await apiFetch('/api/admin/settings', saJar, {
      headers: { 'X-Tenant-Id': tAData.tenant.id },
    });
    expect(saGetSet.status).toBe(200);
    const saSetBody = (await saGetSet.json()) as {
      settings: {
        match_threshold: number;
        min_gps_accuracy_m: number;
        liveness_required: number;
        selfie_retention_days: number;
      };
    };

    const saPutSet = await apiFetch('/api/admin/settings', saJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-Id': tAData.tenant.id },
      body: JSON.stringify({
        match_threshold: saSetBody.settings.match_threshold,
        min_gps_accuracy_m: 75,
        liveness_required: saSetBody.settings.liveness_required,
        selfie_retention_days: saSetBody.settings.selfie_retention_days,
      }),
    });
    expect(saPutSet.status).toBe(200);
    const saAuditRow = await typedEnv.DB.prepare(
      `SELECT actor_type FROM audit_log WHERE tenant_id = ? AND action = 'update_settings' ORDER BY created_at DESC LIMIT 1`
    )
      .bind(tAData.tenant.id)
      .first<{ actor_type: string }>();
    expect(saAuditRow?.actor_type).toBe('superadmin');

    // Admin B cannot spoof X-Tenant-Id to view Tenant A's employees
    const spoofAdminRes = await apiFetch('/api/admin/employees', adminBJar, {
      headers: { 'X-Tenant-Id': tAData.tenant.id },
    });
    expect(spoofAdminRes.status).toBe(200);
    const spoofAdminJson = (await spoofAdminRes.json()) as {
      employees: Array<{ id: string }>;
    };
    expect(spoofAdminJson.employees.some((e) => e.id === empId)).toBe(false);

    // Superadmin cannot access employee-only routes even with X-Tenant-Id
    const saEmpBlocked = await apiFetch('/api/me/status', saJar, {
      headers: { 'X-Tenant-Id': tAData.tenant.id },
    });
    expect(saEmpBlocked.status).toBe(403);

    // Public tenant resolve includes logo_url property
    const resolveRes = await apiFetch('/api/tenants/resolve?slug=acme', new CookieJar());
    expect(resolveRes.status).toBe(200);
    const resolveJson = (await resolveRes.json()) as {
      tenant: { name: string; slug: string; logo_url: string | null };
    };
    expect(resolveJson.tenant.name).toBe('Acme Corp');
    expect(resolveJson.tenant.slug).toBe('acme');
    expect(resolveJson.tenant).toHaveProperty('logo_url');

    // 12k. Employee login/logout & punch attempt audit logs + employee_id & category filtering
    const logoutAuditTestJar = new CookieJar();
    const logoutTestLogin = await apiFetch('/api/auth/login', logoutAuditTestJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_slug: 'acme',
        phone: '9876543210',
        pin: '555666',
        role: 'employee',
      }),
    });
    expect(logoutTestLogin.status).toBe(200);
    await apiFetch('/api/auth/logout', logoutAuditTestJar, { method: 'POST' });

    const empAuditRes = await apiFetch(
      `/api/admin/audit?employee_id=${empId}&limit=50`,
      adminAJar
    );
    expect(empAuditRes.status).toBe(200);
    const empAuditJson = (await empAuditRes.json()) as {
      logs: Array<{ action: string; employee_id: string | null; reason: string | null }>;
    };
    expect(empAuditJson.logs.every((l) => l.employee_id === empId)).toBe(true);
    expect(empAuditJson.logs.some((l) => l.action === 'employee_login_success')).toBe(true);
    expect(empAuditJson.logs.some((l) => l.action === 'employee_logout')).toBe(true);
    expect(empAuditJson.logs.some((l) => l.action === 'punch_accepted')).toBe(true);

    const alertAuditRes = await apiFetch(
      `/api/admin/audit?employee_id=${emp2Id}&category=alerts`,
      adminAJar
    );
    expect(alertAuditRes.status).toBe(200);
    const alertAuditJson = (await alertAuditRes.json()) as {
      logs: Array<{ action: string; reason: string | null }>;
    };
    expect(alertAuditJson.logs.some((l) => l.action === 'punch_pending')).toBe(true);

    // 12g. Remote employee face self-registration, quality >= 85 gate, approval, and re-registration
    const emp4Create = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'EMP004',
        name: 'Self Reg Employee',
        phone: '9876543299',
        pin: '123456',
      }),
    });
    expect(emp4Create.status).toBe(201);
    const { id: emp4Id } = (await emp4Create.json()) as { id: string };

    const emp4Jar = new CookieJar();
    const emp4Login = await apiFetch('/api/auth/login', emp4Jar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_slug: 'acme',
        phone: '9876543299',
        pin: '123456',
      }),
    });
    expect(emp4Login.status).toBe(200);
    expect(
      (
        await apiFetch('/api/auth/change-pin', emp4Jar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '123456', new_pin: '246810' }),
        })
      ).status
    ).toBe(200);

    const buildSelfRegForm = (opts: {
      liveness: string;
      qualityScores?: number[];
      seed?: number;
    }) => {
      const s = opts.seed ?? 0.25;
      const fd = new FormData();
      fd.append('liveness', opts.liveness);
      fd.append('consent', 'true');
      fd.append(
        'descriptors',
        JSON.stringify([makeDescriptor(s), makeDescriptor(s + 0.02), makeDescriptor(s + 0.04)])
      );
      if (opts.qualityScores) {
        fd.append('quality_scores', JSON.stringify(opts.qualityScores));
      }
      fd.append('photos', makeFakeJpeg(), 's1.jpg');
      fd.append('photos', makeFakeJpeg(), 's2.jpg');
      fd.append('photos', makeFakeJpeg(), 's3.jpg');
      return fd;
    };

    // Blocked when allow_self_face_reg is disabled (default 0)
    expect(
      (
        await apiFetch('/api/me/faces', emp4Jar, {
          method: 'POST',
          body: buildSelfRegForm({ liveness: 'true', qualityScores: [90, 88, 85] }),
        })
      ).status
    ).toBe(403);

    // Enable allow_self_face_reg = 1
    expect(
      (
        await apiFetch('/api/admin/settings', adminAJar, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            match_threshold: 0.5,
            min_gps_accuracy_m: 75,
            liveness_required: 1,
            allow_self_face_reg: 1,
            selfie_retention_days: 90,
            one_punch_per_day: 0,
            weekly_off_days: '',
          }),
        })
      ).status
    ).toBe(200);

    // Rejects missing liveness and low quality score (< 85)
    expect(
      (
        await apiFetch('/api/me/faces', emp4Jar, {
          method: 'POST',
          body: buildSelfRegForm({ liveness: 'false', qualityScores: [90, 88, 85] }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await apiFetch('/api/me/faces', emp4Jar, {
          method: 'POST',
          body: buildSelfRegForm({ liveness: 'true', qualityScores: [92, 82, 88] }),
        })
      ).status
    ).toBe(400);

    // Accepts valid self-registration as pending
    const selfRegOk = await apiFetch('/api/me/faces', emp4Jar, {
      method: 'POST',
      body: buildSelfRegForm({ liveness: 'true', qualityScores: [92, 86, 87], seed: 0.25 }),
    });
    expect(selfRegOk.status).toBe(201);
    const selfRegJson = (await selfRegOk.json()) as { status: string; count: number };
    expect(selfRegJson.status).toBe('pending');
    expect(selfRegJson.count).toBe(3);

    // Status shows 0 approved, 3 pending; /me/faces returns 0 approved
    const emp4StatusPending = (await (await apiFetch('/api/me/status', emp4Jar)).json()) as {
      employee: { face_count: number; pending_face_count: number; rereg_requested: number };
      settings: { allow_self_face_reg: number };
    };
    expect(emp4StatusPending.employee.face_count).toBe(0);
    expect(emp4StatusPending.employee.pending_face_count).toBe(3);
    expect(emp4StatusPending.settings.allow_self_face_reg).toBe(1);

    const emp4FacesBeforeApprove = (await (await apiFetch('/api/me/faces', emp4Jar)).json()) as {
      faces: unknown[];
    };
    expect(emp4FacesBeforeApprove.faces.length).toBe(0);

    // Punching before admin approval cannot succeed (pending no_registered_faces)
    const buildEmp4Punch = (type: 'in' | 'out', seed = 0.25) => {
      const fd = new FormData();
      fd.append('type', type);
      fd.append('lat', '19.0761');
      fd.append('lng', '72.8777');
      fd.append('accuracy', '12');
      fd.append('liveness', 'true');
      fd.append('descriptor', JSON.stringify(makeDescriptor(seed)));
      fd.append('selfie', makeFakeJpeg(), 'p.jpg');
      return fd;
    };
    const punchBeforeApprove = await apiFetch('/api/punch', emp4Jar, {
      method: 'POST',
      body: buildEmp4Punch('in'),
    });
    expect(punchBeforeApprove.status).toBe(201);
    const punchBeforeJson = (await punchBeforeApprove.json()) as {
      punch: { id: string; status: string; reason: string | null };
    };
    expect(punchBeforeJson.punch.status).toBe('pending');
    expect(punchBeforeJson.punch.reason).toBe('no_registered_faces');

    // Clean up pre-approval pending punch so EMP004 can punch IN freshly after approval
    expect(
      (
        await apiFetch(`/api/admin/punches/${punchBeforeJson.punch.id}`, adminAJar, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'Pre-approval test punch cleanup' }),
        })
      ).status
    ).toBe(200);

    // Admin approves pending faces -> unlocks punch
    const approveSelfRegRes = await apiFetch(
      `/api/admin/employees/${emp4Id}/faces/approve`,
      adminAJar,
      { method: 'POST' }
    );
    expect(approveSelfRegRes.status).toBe(200);

    const punchAfterApprove = await apiFetch('/api/punch', emp4Jar, {
      method: 'POST',
      body: buildEmp4Punch('in'),
    });
    expect(punchAfterApprove.status).toBe(201);
    expect(
      ((await punchAfterApprove.json()) as { punch: { status: string } }).punch.status
    ).toBe('accepted');

    // Admin requests re-registration -> existing approved photos stay active while new pending batch is uploaded/rejected
    const reqReregRes = await apiFetch(`/api/admin/employees/${emp4Id}/request-rereg`, adminAJar, {
      method: 'POST',
    });
    expect(reqReregRes.status).toBe(200);

    expect(
      (
        await apiFetch('/api/me/faces', emp4Jar, {
          method: 'POST',
          body: buildSelfRegForm({ liveness: 'true', qualityScores: [85, 88, 91], seed: 0.35 }),
        })
      ).status
    ).toBe(201);

    // Punch OUT still works against existing approved face while new photos are pending
    const punchOutDuringRereg = await apiFetch('/api/punch', emp4Jar, {
      method: 'POST',
      body: buildEmp4Punch('out', 0.25),
    });
    expect(punchOutDuringRereg.status).toBe(201);
    expect(
      ((await punchOutDuringRereg.json()) as { punch: { status: string } }).punch.status
    ).toBe('accepted');

    // Rejecting pending batch keeps original 3 approved faces intact
    expect(
      (
        await apiFetch(`/api/admin/employees/${emp4Id}/faces/reject`, adminAJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'Blurry background' }),
        })
      ).status
    ).toBe(200);
    const emp4StatusAfterReject = (await (await apiFetch('/api/me/status', emp4Jar)).json()) as {
      employee: { face_count: number; pending_face_count: number };
    };
    expect(emp4StatusAfterReject.employee.face_count).toBe(3);
    expect(emp4StatusAfterReject.employee.pending_face_count).toBe(0);

    // 12h. Tenant Admin logo upload + short_name + dynamic manifest/icon branding
    const resolveDefault = (await (
      await apiFetch('/api/tenants/resolve?slug=acme', new CookieJar())
    ).json()) as {
      tenant: { short_name: string; app_name: string; logo_version: string | null };
    };
    expect(resolveDefault.tenant.short_name).toBe('Acme');
    expect(resolveDefault.tenant.app_name).toBe('Acme AttendX');
    expect(resolveDefault.tenant.logo_version).toBeNull();
    const defaultManifest = await (
      await apiFetch('/api/tenants/manifest?slug=acme', new CookieJar())
    ).json() as { icons: Array<{src: string; sizes: string}> };
    expect(defaultManifest.icons).toEqual(expect.arrayContaining([
      expect.objectContaining({ src: '/icon-192.png', sizes: '192x192' }),
      expect.objectContaining({ src: '/icon-512.png', sizes: '512x512' }),
    ]));

    const brandForm = new FormData();
    brandForm.append('short_name', 'AcmeCorp');
    brandForm.append(
      'logo',
      new Blob([Uint8Array.from(atob(
        'iVBORw0KGgoAAAANSUhEUgAAAgAAAAIAAQAAAADcA+lXAAAANklEQVR42u3BAQEAAACCIP+vbkhAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB8G4IAAAFjdVCkAAAAAElFTkSuQmCC'
      ), char => char.charCodeAt(0))], { type: 'image/png' }),
      'logo.png'
    );
    const brandRes = await apiFetch('/api/admin/branding', adminAJar, {
      method: 'POST',
      body: brandForm,
    });
    expect(brandRes.status).toBe(200);
    const brandJson = (await brandRes.json()) as {
      short_name: string;
      app_name: string;
      logo_url: string | null;
    };
    expect(brandJson.short_name).toBe('AcmeCorp');
    expect(brandJson.app_name).toBe('AcmeCorp AttendX');
    expect(brandJson.logo_url).toBeTruthy();

    const manifestRes = await apiFetch('/api/tenants/manifest?slug=acme', new CookieJar());
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json');
    const manifestJson = (await manifestRes.json()) as {
      name: string;
      short_name: string;
      start_url: string;
      icons: Array<{ src: string; type: string }>;
    };
    expect(manifestJson.name).toBe('AcmeCorp AttendX');
    expect(manifestJson.short_name).toBe('AcmeCorp AttendX');
    expect(manifestJson.start_url).toBe('/login?tenant=acme');
    expect(manifestJson.icons[0].src.startsWith('/api/tenants/icon?slug=acme&v=')).toBe(true);
    expect(manifestJson.icons[0].type).toBe('image/png');

    const icon192 = await apiFetch(manifestJson.icons[0].src, new CookieJar(), { redirect: 'manual' });
    expect(icon192.status).toBe(302);
    expect(icon192.headers.get('location')).toBe('/icon-192.png');

    expect(manifestJson.icons[1].src).toContain('&size=512');
    expect(manifestJson.icons[2].src.startsWith('/api/tenants/icon?slug=acme&v=')).toBe(true);
    expect(manifestJson.icons[2].src).toContain('&size=512');
    const icon512 = await apiFetch(manifestJson.icons[1].src, new CookieJar());
    expect(icon512.status).toBe(200);
    expect(icon512.headers.get('content-type')).toBe('image/png');

    const meBranding = (await (await apiFetch('/api/auth/me', emp4Jar)).json()) as {
      user: { tenant_short_name?: string | null; tenant_logo_url?: string | null };
    };
    expect(meBranding.user.tenant_short_name).toBe('AcmeCorp');
    expect(meBranding.user.tenant_logo_url).toBeTruthy();

    // Removing logo & clearing short_name reverts to default fallback icon redirect
    const clearBrandForm = new FormData();
    clearBrandForm.append('short_name', '');
    clearBrandForm.append('remove_logo', 'true');
    expect(
      (await apiFetch('/api/admin/branding', adminAJar, { method: 'POST', body: clearBrandForm }))
        .status
    ).toBe(200);
    const fallbackIconRes = await apiFetch('/api/tenants/icon?slug=acme', new CookieJar(), {
      redirect: 'manual',
    });
    expect(fallbackIconRes.status).toBe(302);

    // 12h-2. Work From Home (WFH) single toggle, bulk WFH, & remote punch GPS capture
    const remotePunchBlocked = await apiFetch('/api/punch', emp4Jar, {
      method: 'POST',
      body: (() => {
        const fd = new FormData();
        fd.append('type', 'in');
        fd.append('lat', '28.6139');
        fd.append('lng', '77.2090');
        fd.append('accuracy', '15');
        fd.append('liveness', 'true');
        fd.append('descriptor', JSON.stringify(makeDescriptor(0.25)));
        fd.append('selfie', makeFakeJpeg(), 'remote.jpg');
        return fd;
      })(),
    });
    expect(remotePunchBlocked.status).toBe(201);
    const blockedJson = (await remotePunchBlocked.json()) as {
      punch: { status: string; reason: string | null };
    };
    expect(blockedJson.punch.status).toBe('rejected');
    expect(blockedJson.punch.reason).toBe('outside_fence');

    // Enable WFH for EMP004 (simulating single Home icon toggle)
    expect(
      (
        await apiFetch(`/api/admin/employees/${emp4Id}`, adminAJar, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ wfh_allowed: 1 }),
        })
      ).status
    ).toBe(200);

    const wfhStatus = (await (await apiFetch('/api/me/status', emp4Jar)).json()) as {
      employee: { wfh_allowed: number };
    };
    expect(wfhStatus.employee.wfh_allowed).toBe(1);

    // WFH punch skips fence & accuracy check and still captures exact remote GPS + 'wfh' flag
    const remotePunchOk = await apiFetch('/api/punch', emp4Jar, {
      method: 'POST',
      body: (() => {
        const fd = new FormData();
        fd.append('type', 'in');
        fd.append('lat', '28.6139');
        fd.append('lng', '77.2090');
        fd.append('accuracy', '850');
        fd.append('liveness', 'true');
        fd.append('descriptor', JSON.stringify(makeDescriptor(0.25)));
        fd.append('selfie', makeFakeJpeg(), 'remote-wfh.jpg');
        return fd;
      })(),
    });
    expect(remotePunchOk.status).toBe(201);
    const remoteOkJson = (await remotePunchOk.json()) as {
      punch: {
        status: string;
        location_id: string | null;
        lat: number;
        lng: number;
        flags: string | null;
      };
    };
    expect(remoteOkJson.punch.status).toBe('accepted');
    expect(remoteOkJson.punch.location_id).toBeNull();
    expect(remoteOkJson.punch.lat).toBeCloseTo(28.6139, 4);
    expect(remoteOkJson.punch.lng).toBeCloseTo(77.209, 4);
    expect((remoteOkJson.punch.flags ?? '').split(',')).toContain('wfh');

    // Admin report includes WFH coordinates
    const todayDate = getLocalParts(new Date().toISOString(), 'Asia/Kolkata').dateStr;
    const wfhReportRes = await apiFetch(
      `/api/admin/reports?date=${todayDate}`,
      adminAJar
    );
    expect(wfhReportRes.status).toBe(200);
    const wfhReportJson = (await wfhReportRes.json()) as {
      sessions: Array<{ in_location: string; flags: string }>;
    };
    expect(
      wfhReportJson.sessions.some(
        (s) => s.in_location.includes('WFH (28.61390, 77.20900)') && s.flags.includes('wfh')
      )
    ).toBe(true);

    // Bulk WFH enable/disable endpoint
    expect(
      (
        await apiFetch('/api/admin/employees/bulk-wfh', adminAJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ employee_ids: [emp4Id], wfh_allowed: 0 }),
        })
      ).status
    ).toBe(200);
    const afterBulkDisable = (await (await apiFetch('/api/me/status', emp4Jar)).json()) as {
      employee: { wfh_allowed: number };
    };
    expect(afterBulkDisable.employee.wfh_allowed).toBe(0);

    // 12i. Single & bulk permanent delete of employees
    const tempDel1 = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'DEL001',
        name: 'Temp Delete One',
        phone: '9876543901',
        pin: '123456',
      }),
    });
    const tempDel2 = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'DEL002',
        name: 'Temp Delete Two',
        phone: '9876543902',
        pin: '123456',
      }),
    });
    const del1Id = ((await tempDel1.json()) as { id: string }).id;
    const del2Id = ((await tempDel2.json()) as { id: string }).id;

    expect(
      (await apiFetch(`/api/admin/employees/${del1Id}/permanent`, adminAJar, { method: 'DELETE' }))
        .status
    ).toBe(200);
    expect((await apiFetch(`/api/admin/employees/${del1Id}`, adminAJar)).status).toBe(404);

    const empBulkDelRes = await apiFetch('/api/admin/employees/bulk-delete', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_ids: [del2Id, emp4Id] }),
    });
    expect(empBulkDelRes.status).toBe(200);
    expect(((await empBulkDelRes.json()) as { count: number }).count).toBe(2);
    expect((await apiFetch(`/api/admin/employees/${emp4Id}`, adminAJar)).status).toBe(404);

    // 12j. Auto-incremented employee codes: admin designs starting code, creates auto codes, and edits codes
    expect(
      (
        await apiFetch('/api/admin/settings/emp-code-start', adminAJar, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ emp_code_start: 'NO_DIGITS' }),
        })
      ).status
    ).toBe(400);

    const setStartRes = await apiFetch('/api/admin/settings/emp-code-start', adminAJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emp_code_start: 'ACME-010' }),
    });
    expect(setStartRes.status).toBe(200);
    const setStartJson = (await setStartRes.json()) as { settings: { emp_code_start: string } };
    expect(setStartJson.settings.emp_code_start).toBe('ACME-010');

    const autoEmp1Res = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Auto One',
        phone: '9876543910',
        pin: '123456',
      }),
    });
    expect(autoEmp1Res.status).toBe(201);
    const autoEmp1 = (await autoEmp1Res.json()) as { id: string; emp_code: string };
    expect(autoEmp1.emp_code).toBe('ACME-010');

    const autoEmp2Res = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: '',
        name: 'Auto Two',
        phone: '9876543911',
        pin: '123456',
      }),
    });
    expect(autoEmp2Res.status).toBe(201);
    const autoEmp2 = (await autoEmp2Res.json()) as { id: string; emp_code: string };
    expect(autoEmp2.emp_code).toBe('ACME-011');

    // Admin edits auto-incremented employee code to ACME-015; next auto code jumps to ACME-016
    expect(
      (
        await apiFetch(`/api/admin/employees/${autoEmp2.id}`, adminAJar, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ emp_code: 'ACME-010' }),
        })
      ).status
    ).toBe(409);

    expect(
      (
        await apiFetch(`/api/admin/employees/${autoEmp2.id}`, adminAJar, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ emp_code: 'ACME-015' }),
        })
      ).status
    ).toBe(200);

    const autoEmp3Res = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Auto Three',
        phone: '9876543912',
        pin: '123456',
      }),
    });
    expect(autoEmp3Res.status).toBe(201);
    expect(((await autoEmp3Res.json()) as { emp_code: string }).emp_code).toBe('ACME-016');

    // 12k. Bulk employee import: auto-increment emp_code, last-6-digit temp PIN, duplicate phone skip, and location assignment
    const bulkRes = await apiFetch('/api/admin/employees/bulk', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employees: [
          {
            row: 2,
            emp_code: '',
            name: 'Bulk One',
            phone: '+91 98765-00101',
            pin: '',
            shift_id: null,
            location_mode: 'all',
            wfh_allowed: 0,
          },
          {
            row: 3,
            emp_code: '',
            name: 'Bulk Dup Phone In Batch',
            phone: '9876500101',
            pin: '',
            location_mode: 'all',
          },
          {
            row: 4,
            emp_code: '',
            name: 'Bulk Bad Phone',
            phone: '12345',
            pin: '',
            location_mode: 'all',
          },
          {
            row: 5,
            emp_code: '',
            name: 'Bulk No Site',
            phone: '9876500102',
            pin: '',
            shift_id: null,
            location_mode: 'none',
            wfh_allowed: 1,
          },
        ],
      }),
    });
    expect(bulkRes.status).toBe(200);
    const bulkJson = (await bulkRes.json()) as {
      created: Array<{ row?: number; id: string; emp_code: string; phone: string }>;
      skipped: Array<{ row?: number; phone?: string; reason: string }>;
      errors: Array<{ row?: number; phone?: string; error: string }>;
    };
    expect(bulkJson.created).toHaveLength(2);
    expect(bulkJson.created[0].emp_code).toBe('ACME-017');
    expect(bulkJson.created[0].phone).toBe('9876500101');
    expect(bulkJson.created[1].emp_code).toBe('ACME-018');
    expect(bulkJson.skipped).toHaveLength(1);
    expect(bulkJson.skipped[0].reason).toBe('Duplicate phone number');
    expect(bulkJson.errors).toHaveLength(1);

    // Bulk One can log in using normalized 10-digit phone and last 6 digits (500101) as temp PIN
    const bulkLoginJar = new CookieJar();
    const bulkLoginRes = await apiFetch('/api/auth/login', bulkLoginJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_slug: 'acme',
        role: 'employee',
        phone: '9876500101',
        pin: '500101',
      }),
    });
    expect(bulkLoginRes.status).toBe(200);
    const bulkLoginJson = (await bulkLoginRes.json()) as { user: { must_change_pin: boolean } };
    expect(bulkLoginJson.user.must_change_pin).toBe(true);

    // Bulk No Site has 0 assigned locations even though Tenant A has active locations
    const bulkNoSiteDetail = (await (
      await apiFetch(`/api/admin/employees/${bulkJson.created[1].id}`, adminAJar)
    ).json()) as { employee: { location_ids: string[] } };
    expect(bulkNoSiteDetail.employee.location_ids).toEqual([]);

    // Tenant B has no locations yet: bulk import with location_mode: 'all', then add a location -> auto-assigned
    const bBulkRes = await apiFetch('/api/admin/employees/bulk', adminBJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employees: [
          {
            row: 2,
            name: 'Beta Bulk User',
            phone: '9876500201',
            location_mode: 'all',
          },
        ],
      }),
    });
    expect(bBulkRes.status).toBe(200);
    const bBulkJson = (await bBulkRes.json()) as {
      created: Array<{ id: string; emp_code: string }>;
    };
    expect(bBulkJson.created).toHaveLength(1);
    expect(bBulkJson.created[0].emp_code).toBe('EMP001');

    const bLocRes = await apiFetch('/api/admin/locations', adminBJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Beta HQ',
        lat: 19.076,
        lng: 72.8777,
        radius_m: 150,
      }),
    });
    expect(bLocRes.status).toBe(201);
    const bLocId = ((await bLocRes.json()) as { id: string }).id;
    const bEmpDetail = (await (
      await apiFetch(`/api/admin/employees/${bBulkJson.created[0].id}`, adminBJar)
    ).json()) as { employee: { location_ids: string[] } };
    expect(bEmpDetail.employee.location_ids).toContain(bLocId);

    // 12l. Strict 10-digit mobile format & uniqueness checks on employee add/edit and login
    expect(
      (
        await apiFetch('/api/auth/login', new CookieJar(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'acme',
            role: 'employee',
            phone: '1234567890',
            pin: '123456',
          }),
        })
      ).status
    ).toBe(400);

    expect(
      (
        await apiFetch('/api/admin/employees', adminAJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Invalid Start Digit',
            phone: '5123456789',
            pin: '123456',
          }),
        })
      ).status
    ).toBe(400);

    expect(
      (
        await apiFetch('/api/admin/employees', adminAJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Repeated Dummy Digit',
            phone: '9999999999',
            pin: '123456',
          }),
        })
      ).status
    ).toBe(400);

    expect(
      (
        await apiFetch('/api/admin/employees', adminAJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Duplicate Normalized Phone',
            phone: '+91 98765-00101',
            pin: '123456',
          }),
        })
      ).status
    ).toBe(409);

    // 12m. Dual-role switching: Admin <-> Employee when same phone exists in both tables
    // Single-role employee (empAJar) cannot switch to admin
    const singleEmpMe = (await (await apiFetch('/api/auth/me', empAJar)).json()) as {
      user: { can_switch_role?: boolean };
    };
    expect(singleEmpMe.user.can_switch_role).toBe(false);
    expect((await apiFetch('/api/auth/switch-role', empAJar, { method: 'POST' })).status).toBe(403);

    // Register Admin A (9990001111) as an employee in Tenant A, change temp PIN, then switch Admin <-> Employee
    const dualEmpRes = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alice Admin Emp',
        phone: '9990001111',
        pin: '123456',
      }),
    });
    expect(dualEmpRes.status).toBe(201);

    const adminMeAfter = (await (await apiFetch('/api/auth/me', adminAJar)).json()) as {
      user: { role: string; can_switch_role?: boolean };
    };
    expect(adminMeAfter.user.role).toBe('admin');
    expect(adminMeAfter.user.can_switch_role).toBe(true);

    // Switch Admin -> Employee (must change temp PIN on employee side first)
    const switchToEmpRes = await apiFetch('/api/auth/switch-role', adminAJar, { method: 'POST' });
    expect(switchToEmpRes.status).toBe(200);
    const switchToEmpJson = (await switchToEmpRes.json()) as {
      user: { role: string; must_change_pin: boolean; can_switch_role?: boolean };
    };
    expect(switchToEmpJson.user.role).toBe('employee');
    expect(switchToEmpJson.user.must_change_pin).toBe(true);
    expect(switchToEmpJson.user.can_switch_role).toBe(true);

    // Change employee PIN, then confirm employee status works and switch back Employee -> Admin
    expect(
      (
        await apiFetch('/api/auth/change-pin', adminAJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '123456', new_pin: '456789' }),
        })
      ).status
    ).toBe(200);
    expect((await apiFetch('/api/me/status', adminAJar)).status).toBe(200);

    const switchBackAdminRes = await apiFetch('/api/auth/switch-role', adminAJar, {
      method: 'POST',
    });
    expect(switchBackAdminRes.status).toBe(200);
    const switchBackAdminJson = (await switchBackAdminRes.json()) as {
      user: { role: string; can_switch_role?: boolean };
    };
    expect(switchBackAdminJson.user.role).toBe('admin');
    expect(switchBackAdminJson.user.can_switch_role).toBe(true);
    expect((await apiFetch('/api/admin/employees', adminAJar)).status).toBe(200);

    // 12m. Anti-proxy shared device block (e2 cannot login or punch with e1's active dev-uuid-2) + switch-back re-approval + Admin unbind
    const sharedLoginBlocked = await apiFetch('/api/auth/login', new CookieJar(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'dev-uuid-2' },
      body: JSON.stringify({
        tenant_slug: 'acme',
        phone: '9876543211',
        pin: '222333',
        role: 'employee',
      }),
    });
    expect(sharedLoginBlocked.status).toBe(403);

    const sharedPunchForm = new FormData();
    sharedPunchForm.append('type', 'out');
    sharedPunchForm.append('lat', '19.0761');
    sharedPunchForm.append('lng', '72.8777');
    sharedPunchForm.append('accuracy', '12');
    sharedPunchForm.append('score', '0.20');
    sharedPunchForm.append('liveness', 'true');
    sharedPunchForm.append('selfie', makeFakeJpeg(), 'selfie.jpg');
    const sharedPunchRes = await apiFetch('/api/punch', emp2Jar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-2' },
      body: sharedPunchForm,
    });
    expect(sharedPunchRes.status).toBe(201);
    const sharedPunchJson = (await sharedPunchRes.json()) as {
      punch: { status: string; reason: string | null };
    };
    expect(sharedPunchJson.punch.status).toBe('rejected');
    expect(sharedPunchJson.punch.reason).toBe('shared_device');

    // Switching back to previously replaced dev-uuid-1 requires approval again and replaces dev-uuid-2
    const switchBackForm = new FormData();
    switchBackForm.append('type', 'out');
    switchBackForm.append('lat', '19.0761');
    switchBackForm.append('lng', '72.8777');
    switchBackForm.append('accuracy', '12');
    switchBackForm.append('score', '0.08');
    switchBackForm.append('liveness', 'true');
    switchBackForm.append('descriptor', JSON.stringify(makeDescriptor(0.1)));
    switchBackForm.append('selfie', makeFakeJpeg(), 'switch-back.jpg');
    const switchBackPunchRes = await apiFetch('/api/punch', empAJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-uuid-1' },
      body: switchBackForm,
    });
    expect(switchBackPunchRes.status).toBe(201);
    const switchBackPunchJson = (await switchBackPunchRes.json()) as {
      punch: { id: string; status: string; reason: string | null };
    };
    expect(switchBackPunchJson.punch.status).toBe('pending');
    expect(switchBackPunchJson.punch.reason).toBe('new_device_approval');

    const approveSwitchBackRes = await apiFetch(
      `/api/admin/punches/${switchBackPunchJson.punch.id}/approve`,
      adminAJar,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
    );
    expect(approveSwitchBackRes.status).toBe(200);

    const empADevicesRes = await apiFetch(`/api/admin/employees/${empId}/devices`, adminAJar);
    const empADevicesJson = (await empADevicesRes.json()) as {
      devices: Array<{ id: string; device_id: string }>;
    };
    expect(empADevicesJson.devices.length).toBe(1);
    const dev1Row = empADevicesJson.devices.find((d) => d.device_id === 'dev-uuid-1');
    expect(dev1Row).toBeTruthy();
    const unbindRes = await apiFetch(
      `/api/admin/employees/${empId}/devices/${dev1Row!.id}`,
      adminAJar,
      { method: 'DELETE' }
    );
    expect(unbindRes.status).toBe(200);

    // 12n. 3-tier GPS & Photo verification controls (Superadmin -> Admin -> Employee + bulk-settings)
    // 12n-1: Admin cannot disable GPS/Photo or enable per-employee overrides while Superadmin gate is locked
    const lockedAdminRes = await apiFetch('/api/admin/settings', adminAJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        match_threshold: 0.5,
        min_gps_accuracy_m: 50,
        liveness_required: 1,
        selfie_retention_days: 90,
        gps_required: 0,
      }),
    });
    expect(lockedAdminRes.status).toBe(403);

    const lockedEmpOverrideRes = await apiFetch(`/api/admin/employees/${empId}`, adminAJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gps_required: 0 }),
    });
    expect(lockedEmpOverrideRes.status).toBe(403);

    // 12n-2: Superadmin unlocks GPS & Photo controls for Tenant A
    const saUnlockRes = await apiFetch(
      `/api/superadmin/tenants/${tAData.tenant.id}/punch-controls`,
      saJar,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sa_gps_control: 1, sa_photo_control: 1 }),
      }
    );
    expect(saUnlockRes.status).toBe(200);

    // 12n-3: Admin enables per-employee GPS & Photo overrides (keeping global defaults ON)
    const adminEnableOverridesRes = await apiFetch('/api/admin/settings', adminAJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        match_threshold: 0.5,
        min_gps_accuracy_m: 50,
        liveness_required: 1,
        selfie_retention_days: 90,
        one_punch_per_day: 0,
        gps_required: 1,
        photo_required: 1,
        emp_gps_override: 1,
        emp_photo_override: 1,
      }),
    });
    expect(adminEnableOverridesRes.status).toBe(200);

    // 12n-4: Create an employee with 0 registered faces, enable WFH + disable GPS & Photo via bulk-settings
    const empFlexCreate = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'FLEX01',
        name: 'Flex Worker',
        phone: '9876543299',
        pin: '112233',
      }),
    });
    expect(empFlexCreate.status).toBe(201);
    const { id: empFlexId } = (await empFlexCreate.json()) as { id: string };

    const bulkSettingsRes = await apiFetch('/api/admin/employees/bulk-settings', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_ids: [empFlexId],
        wfh_allowed: 1,
        gps_required: 0,
        photo_required: 0,
      }),
    });
    expect(bulkSettingsRes.status).toBe(200);

    const empFlexJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', empFlexJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'acme',
            phone: '9876543299',
            pin: '112233',
            role: 'employee',
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await apiFetch('/api/auth/change-pin', empFlexJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '112233', new_pin: '445566' }),
        })
      ).status
    ).toBe(200);

    const flexStatusJson = (await (await apiFetch('/api/me/status', empFlexJar)).json()) as {
      effective_requirements: {
        gps_required: boolean;
        photo_required: boolean;
        wifi_fallback_available: boolean;
        wifi_matched_location: { id: string; name: string } | null;
      };
    };
    expect(flexStatusJson.effective_requirements).toEqual({
      gps_required: false,
      photo_required: false,
      wifi_fallback_available: false,
      wifi_matched_location: null,
    });

    // 12n-5: Punch IN with NO GPS coords and NO selfie/face photos succeeds cleanly as accepted
    const flexPunchForm = new FormData();
    flexPunchForm.append('type', 'in');
    const flexPunchRes = await apiFetch('/api/punch', empFlexJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-flex-1' },
      body: flexPunchForm,
    });
    expect(flexPunchRes.status).toBe(201);
    const flexPunchJson = (await flexPunchRes.json()) as {
      punch: {
        status: string;
        flags: string | null;
        lat: number | null;
        lng: number | null;
        selfie_r2_key: string | null;
      };
    };
    expect(flexPunchJson.punch.status).toBe('accepted');
    expect(flexPunchJson.punch.lat).toBeNull();
    expect(flexPunchJson.punch.lng).toBeNull();
    expect(flexPunchJson.punch.selfie_r2_key).toBeNull();
    expect(flexPunchJson.punch.flags).toContain('no_gps');
    expect(flexPunchJson.punch.flags).toContain('no_photo');
    expect(flexPunchJson.punch.flags).toContain('wfh');

    // 12o. Office Wi-Fi Static IP Fallback (Superadmin gated, IPv4 + IPv6 CIDR, auto-detect, punch fallback)
    // 12o-1: Locked by default -> Admin cannot set static_ips on a location
    const lockedWifiLocRes = await apiFetch('/api/admin/locations', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Locked Wi-Fi Site',
        lat: 19.08,
        lng: 72.88,
        radius_m: 150,
        static_ips: '203.0.113.50',
      }),
    });
    expect(lockedWifiLocRes.status).toBe(403);

    // 12o-2: Superadmin unlocks sa_wifi_ip_control for Tenant A
    const saUnlockWifiRes = await apiFetch(
      `/api/superadmin/tenants/${tAData.tenant.id}/punch-controls`,
      saJar,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sa_gps_control: 1,
          sa_photo_control: 1,
          sa_wifi_ip_control: 1,
        }),
      }
    );
    expect(saUnlockWifiRes.status).toBe(200);

    // 12o-3: Admin auto-detects IP via GET /api/admin/my-ip
    const myIpRes = await apiFetch('/api/admin/my-ip', adminAJar, {
      headers: { 'CF-Connecting-IP': '203.0.113.50' },
    });
    expect(myIpRes.status).toBe(200);
    const myIpJson = (await myIpRes.json()) as { ip: string | null };
    expect(myIpJson.ip).toBe('203.0.113.50');

    // 12o-4: Invalid IP rejected (400), valid IPv4 + IPv6 CIDR accepted (201)
    const badWifiLocRes = await apiFetch('/api/admin/locations', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Invalid IP Site',
        lat: 19.08,
        lng: 72.88,
        radius_m: 150,
        static_ips: 'not-an-ip',
      }),
    });
    expect(badWifiLocRes.status).toBe(400);

    const wifiLocRes = await apiFetch('/api/admin/locations', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Wi-Fi Office',
        lat: 19.08,
        lng: 72.88,
        radius_m: 150,
        static_ips: '203.0.113.50, 2001:db8:55::/64',
      }),
    });
    expect(wifiLocRes.status).toBe(201);
    const { id: wifiLocId } = (await wifiLocRes.json()) as { id: string };

    const listLocsRes = await apiFetch('/api/admin/locations', adminAJar);
    expect(listLocsRes.status).toBe(200);
    const listLocsJson = (await listLocsRes.json()) as {
      locations: Array<{ id: string; static_ips: string | null }>;
    };
    expect(listLocsJson.locations.find((l) => l.id === wifiLocId)?.static_ips).toBe(
      '203.0.113.50, 2001:db8:55::/64'
    );

    const patchLocRes = await apiFetch(`/api/admin/locations/${wifiLocId}`, adminAJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ static_ips: '203.0.113.50, 2001:db8:55::/64' }),
    });
    expect(patchLocRes.status).toBe(200);

    // 12o-5: Create employee assigned to Wi-Fi Office (GPS ON, Photo OFF for test isolation)
    const empWifiCreate = await apiFetch('/api/admin/employees', adminAJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'WIFI01',
        name: 'WiFi Tester',
        phone: '9876543288',
        pin: '112233',
        location_ids: [wifiLocId],
      }),
    });
    expect(empWifiCreate.status).toBe(201);
    const { id: empWifiId } = (await empWifiCreate.json()) as { id: string };

    expect(
      (
        await apiFetch('/api/admin/employees/bulk-settings', adminAJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            employee_ids: [empWifiId],
            gps_required: 1,
            photo_required: 0,
          }),
        })
      ).status
    ).toBe(200);

    const empWifiJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', empWifiJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'acme',
            phone: '9876543288',
            pin: '112233',
            role: 'employee',
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await apiFetch('/api/auth/change-pin', empWifiJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '112233', new_pin: '445566' }),
        })
      ).status
    ).toBe(200);

    // Matching Office Wi-Fi IP -> surfaced in /me/status
    const wifiStatusOk = (await (
      await apiFetch('/api/me/status', empWifiJar, {
        headers: { 'CF-Connecting-IP': '203.0.113.50' },
      })
    ).json()) as {
      effective_requirements: {
        wifi_fallback_available: boolean;
        wifi_matched_location: { id: string; name: string } | null;
      };
    };
    expect(wifiStatusOk.effective_requirements.wifi_fallback_available).toBe(true);
    expect(wifiStatusOk.effective_requirements.wifi_matched_location).toEqual({
      id: wifiLocId,
      name: 'Wi-Fi Office',
    });

    // Non-matching IP -> no matched location & missing-GPS punch rejected (400)
    const wifiStatusMiss = (await (
      await apiFetch('/api/me/status', empWifiJar, {
        headers: { 'CF-Connecting-IP': '198.51.100.99' },
      })
    ).json()) as {
      effective_requirements: {
        wifi_fallback_available: boolean;
        wifi_matched_location: { id: string; name: string } | null;
      };
    };
    expect(wifiStatusMiss.effective_requirements.wifi_fallback_available).toBe(true);
    expect(wifiStatusMiss.effective_requirements.wifi_matched_location).toBeNull();

    const missPunchForm = new FormData();
    missPunchForm.append('type', 'in');
    const missPunchRes = await apiFetch('/api/punch', empWifiJar, {
      method: 'POST',
      headers: {
        'X-Device-Id': 'dev-wifi-1',
        'CF-Connecting-IP': '198.51.100.99',
      },
      body: missPunchForm,
    });
    expect(missPunchRes.status).toBe(400);

    // Matching IPv6 /64 Office Wi-Fi IP without GPS -> punch accepted with wifi_ip flag
    const okWifiForm = new FormData();
    okWifiForm.append('type', 'in');
    const okWifiRes = await apiFetch('/api/punch', empWifiJar, {
      method: 'POST',
      headers: {
        'X-Device-Id': 'dev-wifi-1',
        'CF-Connecting-IP': '2001:db8:55::77',
      },
      body: okWifiForm,
    });
    expect(okWifiRes.status).toBe(201);
    const okWifiJson = (await okWifiRes.json()) as {
      punch: {
        status: string;
        location_id: string | null;
        flags: string | null;
        lat: number | null;
        lng: number | null;
      };
    };
    expect(okWifiJson.punch.status).toBe('accepted');
    expect(okWifiJson.punch.location_id).toBe(wifiLocId);
    expect(okWifiJson.punch.lat).toBeNull();
    expect(okWifiJson.punch.lng).toBeNull();
    expect(okWifiJson.punch.flags).toContain('wifi_ip');

    // 12p. Reports custom range, per-employee search/export, average hours, and Audit search
    const invalidRangeRes = await apiFetch(
      '/api/admin/reports?from=2026-12-10&to=2026-12-01',
      adminAJar
    );
    expect(invalidRangeRes.status).toBe(400);

    const todayStr = new Date().toISOString().slice(0, 10);
    const empReportRes = await apiFetch(
      `/api/admin/reports?from=${todayStr.slice(0, 7)}-01&to=${todayStr}&employee_id=${empWifiId}`,
      adminAJar
    );
    expect(empReportRes.status).toBe(200);
    const empReportJson = (await empReportRes.json()) as {
      period_meta: { elapsed_calendar_days: number; elapsed_working_days: number };
      summary: Array<{
        employee_id: string;
        emp_code: string;
        avg_duration_worked: string;
        avg_duration_period: string;
      }>;
    };
    expect(empReportJson.summary).toHaveLength(1);
    expect(empReportJson.summary[0].emp_code).toBe('WIFI01');
    expect(typeof empReportJson.summary[0].avg_duration_worked).toBe('string');
    expect(typeof empReportJson.summary[0].avg_duration_period).toBe('string');
    expect(empReportJson.period_meta.elapsed_calendar_days).toBeGreaterThanOrEqual(1);

    const empCsvRes = await apiFetch(
      `/api/admin/reports?from=${todayStr.slice(0, 7)}-01&to=${todayStr}&q=WIFI01&format=csv`,
      adminAJar
    );
    expect(empCsvRes.status).toBe(200);
    expect(empCsvRes.headers.get('content-disposition')).toContain('WIFI01-');

    const auditSearchRes = await apiFetch('/api/admin/audit?q=wifi', adminAJar);
    expect(auditSearchRes.status).toBe(200);
    const auditSearchJson = (await auditSearchRes.json()) as {
      logs: Array<{ id: string; reason: string | null }>;
    };
    expect(auditSearchJson.logs.length).toBeGreaterThan(0);

    // 12q. Half-Day / Full-Day attendance classification rules & payable days calculation
    const badHalfDayRes = await apiFetch('/api/admin/settings', adminAJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        match_threshold: 0.5,
        min_gps_accuracy_m: 50,
        liveness_required: 1,
        selfie_retention_days: 90,
        half_day_enabled: 1,
        half_day_hours: 8,
        full_day_hours: 6,
      }),
    });
    expect(badHalfDayRes.status).toBe(400);

    const enableHalfDayRes = await apiFetch('/api/admin/settings', adminAJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        match_threshold: 0.5,
        min_gps_accuracy_m: 50,
        liveness_required: 1,
        selfie_retention_days: 90,
        half_day_enabled: 1,
        half_day_hours: 4,
        full_day_hours: 8,
      }),
    });
    expect(enableHalfDayRes.status).toBe(200);

    // Add manual punches in 2025-05: 9h (Full), 5h (Half), and 2h (Short)
    const manualPairs: Array<{ inIso: string; outIso: string }> = [
      { inIso: '2025-05-05T03:30:00.000Z', outIso: '2025-05-05T12:30:00.000Z' }, // 9h
      { inIso: '2025-05-06T03:30:00.000Z', outIso: '2025-05-06T08:30:00.000Z' }, // 5h
      { inIso: '2025-05-07T03:30:00.000Z', outIso: '2025-05-07T05:30:00.000Z' }, // 2h
    ];
    for (const pair of manualPairs) {
      expect(
        (
          await apiFetch('/api/admin/punches', adminAJar, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              employee_id: empWifiId,
              type: 'in',
              effective_time: pair.inIso,
              location_id: wifiLocId,
              reason: 'Test half/full day classification IN',
            }),
          })
        ).status
      ).toBe(201);
      expect(
        (
          await apiFetch('/api/admin/punches', adminAJar, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              employee_id: empWifiId,
              type: 'out',
              effective_time: pair.outIso,
              location_id: wifiLocId,
              reason: 'Test half/full day classification OUT',
            }),
          })
        ).status
      ).toBe(201);
    }

    const halfReportRes = await apiFetch(
      `/api/admin/reports?month=2025-05&employee_id=${empWifiId}`,
      adminAJar
    );
    expect(halfReportRes.status).toBe(200);
    const halfReportJson = (await halfReportRes.json()) as {
      half_day_rules: { enabled: boolean; half_day_hours: number; full_day_hours: number };
      summary: Array<{
        full_days: number;
        half_days: number;
        short_days: number;
        payable_days: number;
      }>;
      sessions: Array<{ day_type: string }>;
    };
    expect(halfReportJson.half_day_rules).toEqual({
      enabled: true,
      half_day_hours: 4,
      full_day_hours: 8,
    });
    expect(halfReportJson.summary[0].full_days).toBe(1);
    expect(halfReportJson.summary[0].half_days).toBe(1);
    expect(halfReportJson.summary[0].short_days).toBe(1);
    expect(halfReportJson.summary[0].payable_days).toBe(1.5);
    expect(halfReportJson.sessions.map((s) => s.day_type)).toEqual([
      'Full Day',
      'Half Day',
      'Short',
    ]);

    const halfCsvRes = await apiFetch(
      `/api/admin/reports?month=2025-05&employee_id=${empWifiId}&format=csv`,
      adminAJar
    );
    expect(halfCsvRes.status).toBe(200);
    const halfCsvText = await halfCsvRes.text();
    expect(halfCsvText).toContain('Day Type');
    expect(halfCsvText).toContain('Half Day');

    // 12b. Superadmin cannot delete the last admin, can add 2nd admin and delete 1st, then cannot delete remaining last admin
    const adminsBeforeRes = await apiFetch(`/api/superadmin/tenants/${tAData.tenant.id}/admins`, saJar);
    expect(adminsBeforeRes.status).toBe(200);
    const adminsBefore = (await adminsBeforeRes.json()) as {
      admins: Array<{ id: string; phone: string }>;
    };
    expect(adminsBefore.admins.length).toBe(1);
    const firstAdminId = adminsBefore.admins[0].id;

    const delLastBlocked = await apiFetch(
      `/api/superadmin/tenants/${tAData.tenant.id}/admins/${firstAdminId}`,
      saJar,
      { method: 'DELETE' }
    );
    expect(delLastBlocked.status).toBe(400);

    const addSecondAdminRes = await apiFetch(`/api/superadmin/tenants/${tAData.tenant.id}/admins`, saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Second Admin', phone: '9888877777', pin: '654321' }),
    });
    expect(addSecondAdminRes.status).toBe(201);
    const secondAdminJson = (await addSecondAdminRes.json()) as { admin: { id: string } };

    const delSecondOk = await apiFetch(
      `/api/superadmin/tenants/${tAData.tenant.id}/admins/${secondAdminJson.admin.id}`,
      saJar,
      { method: 'DELETE' }
    );
    expect(delSecondOk.status).toBe(200);

    const delLastAgainBlocked = await apiFetch(
      `/api/superadmin/tenants/${tAData.tenant.id}/admins/${firstAdminId}`,
      saJar,
      { method: 'DELETE' }
    );
    expect(delLastAgainBlocked.status).toBe(400);

    // 13. Superadmin suspends Tenant A -> blocks Admin A requests
    const suspendRes = await apiFetch(`/api/superadmin/tenants/${tAData.tenant.id}`, saJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'suspended' }),
    });
    expect(suspendRes.status).toBe(200);

    const afterSuspend = await apiFetch('/api/admin/employees', adminAJar);
    expect(afterSuspend.status).toBe(403);

    // 14. Superadmin permanently deletes Tenant A
    const delTenantRes = await apiFetch(`/api/superadmin/tenants/${tAData.tenant.id}`, saJar, {
      method: 'DELETE',
    });
    expect(delTenantRes.status).toBe(200);
    expect(
      (await apiFetch('/api/tenants/resolve?slug=acme', new CookieJar())).status
    ).toBe(404);
  }, 25_000);
});
