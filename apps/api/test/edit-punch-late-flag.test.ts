import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  addDaysToDateStr,
  getLocalDayOfWeek,
  getLocalParts,
  localDateTimeToUtcIso,
  type Shift,
} from '@attendance/shared';
import { recomputeAdjustedPunchFlags } from '../src/lib/punch-helpers.js';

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

describe('recomputeAdjustedPunchFlags', () => {
  const dayShift: Shift = {
    id: 'shift-1',
    tenant_id: 'tenant-1',
    name: 'Day Shift',
    start_time: '09:00',
    end_time: '18:00',
    earliest_in_min: 60,
    grace_late_min: 15,
    punch_out_window_min: 120,
    timeout_hours: 14,
    timeout_action: 'flag',
    created_at: '2026-01-01T00:00:00.000Z',
  };
  const tz = 'Asia/Kolkata';

  it('clears late flag when adjusted within grace period and preserves other flags', () => {
    const onTimeIso = localDateTimeToUtcIso('2026-12-07', '09:10', tz); // Monday, within 09:15 grace
    const flags = recomputeAdjustedPunchFlags({
      existingFlags: 'wfh,late',
      type: 'in',
      status: 'accepted',
      effectiveTimeIso: onTimeIso,
      shift: dayShift,
      weeklyOffDays: '0',
      timeZone: tz,
    });
    expect(flags.split(',')).toEqual(['wfh', 'manual']);
  });

  it('keeps or adds late flag when adjusted time is past grace period', () => {
    const lateIso = localDateTimeToUtcIso('2026-12-07', '09:20', tz);
    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'late',
        type: 'in',
        status: 'accepted',
        effectiveTimeIso: lateIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
      }).split(',')
    ).toEqual(['manual', 'late']);

    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'no_gps',
        type: 'in',
        status: 'accepted',
        effectiveTimeIso: lateIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
      }).split(',')
    ).toEqual(['no_gps', 'manual', 'late']);
  });

  it('replaces late with early_in when adjusted before earliest-in, and clears all with no shift', () => {
    const earlyIso = localDateTimeToUtcIso('2026-12-07', '07:30', tz);
    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'late',
        type: 'in',
        status: 'accepted',
        effectiveTimeIso: earlyIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
      }).split(',')
    ).toEqual(['manual', 'early_in']);

    const lateTimeIso = localDateTimeToUtcIso('2026-12-07', '10:30', tz);
    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'late',
        type: 'in',
        status: 'accepted',
        effectiveTimeIso: lateTimeIso,
        shift: null,
        weeklyOffDays: '0',
        timeZone: tz,
      })
    ).toBe('manual');
  });

  it('recomputes weekly_off and clears late when moved to a weekly off day and vice versa', () => {
    const sundayIso = localDateTimeToUtcIso('2026-12-06', '10:30', tz);
    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'late',
        type: 'in',
        status: 'accepted',
        effectiveTimeIso: sundayIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
      }).split(',')
    ).toEqual(['manual', 'weekly_off']);

    const mondayOnTimeIso = localDateTimeToUtcIso('2026-12-07', '09:05', tz);
    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'weekly_off',
        type: 'in',
        status: 'accepted',
        effectiveTimeIso: mondayOnTimeIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
      })
    ).toBe('manual');
  });

  it('never sets late on out punches or rejected punches', () => {
    const lateTimeIso = localDateTimeToUtcIso('2026-12-07', '10:30', tz);
    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'late',
        type: 'out',
        status: 'accepted',
        effectiveTimeIso: lateTimeIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
      })
    ).toBe('manual');

    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'late,outside_fence',
        type: 'in',
        status: 'rejected',
        effectiveTimeIso: lateTimeIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
      }).split(',')
    ).toEqual(['outside_fence', 'manual']);
  });

  it('recomputes early_out and late_out on out punches when openInEffectiveTime is provided', () => {
    const inIso = localDateTimeToUtcIso('2026-12-07', '09:00', tz);
    const earlyOutIso = localDateTimeToUtcIso('2026-12-07', '15:00', tz);
    const normalOutIso = localDateTimeToUtcIso('2026-12-07', '17:30', tz);
    const lateOutIso = localDateTimeToUtcIso('2026-12-07', '20:30', tz);

    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: null,
        type: 'out',
        status: 'accepted',
        effectiveTimeIso: earlyOutIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
        openInEffectiveTime: inIso,
      }).split(',')
    ).toEqual(['manual', 'early_out']);

    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'early_out',
        type: 'out',
        status: 'accepted',
        effectiveTimeIso: normalOutIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
        openInEffectiveTime: inIso,
      })
    ).toBe('manual');

    expect(
      recomputeAdjustedPunchFlags({
        existingFlags: 'early_out',
        type: 'out',
        status: 'accepted',
        effectiveTimeIso: lateOutIso,
        shift: dayShift,
        weeklyOffDays: '0',
        timeZone: tz,
        openInEffectiveTime: inIso,
      }).split(',')
    ).toEqual(['manual', 'late_out']);
  });
});

describe('PATCH /api/admin/punches/:id late flag re-evaluation', () => {
  it('clears or re-applies late flag based on employee shift settings when time is adjusted', async () => {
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

    const createTenantRes = await apiFetch('/api/superadmin/tenants', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'late-adjust-co',
        name: 'Late Adjust Co',
        admin_name: 'Adjust Admin',
        admin_phone: '9811110001',
        admin_pin: '123456',
      }),
    });
    expect(createTenantRes.status).toBe(201);
    const { tenant } = (await createTenantRes.json()) as { tenant: { id: string } };

    // Allow GPS/photo relaxation so the employee can punch IN without a real selfie/GPS
    const permsRes = await apiFetch(`/api/superadmin/tenants/${tenant.id}/punch-controls`, saJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sa_gps_control: 1,
        sa_photo_control: 1,
        sa_wifi_ip_control: 0,
        sa_leave_control: 0,
      }),
    });
    expect(permsRes.status).toBe(200);

    const adminJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', adminJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'late-adjust-co',
            phone: '9811110001',
            pin: '123456',
            role: 'admin',
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await apiFetch('/api/auth/change-pin', adminJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '123456', new_pin: '234567' }),
        })
      ).status
    ).toBe(200);

    const tz = 'Asia/Kolkata';
    const nowMs = Date.now();
    const todayLocal = getLocalParts(new Date(nowMs), tz);
    const todayDow = getLocalDayOfWeek(todayLocal.dateStr);
    const nonTodayDow = String((todayDow + 1) % 7);

    // Ensure today is NOT a weekly off day and relax GPS/photo for this test tenant
    const settingsRes = await apiFetch('/api/admin/settings', adminJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        weekly_off_days: nonTodayDow,
        gps_required: 0,
        photo_required: 0,
        require_device_approval: 0,
      }),
    });
    expect(settingsRes.status).toBe(200);

    // Create a shift whose start_time was 30 minutes ago, with 10-minute grace period
    const shiftStartMs = nowMs - 30 * 60_000;
    const shiftEndMs = nowMs + 7 * 3_600_000;
    const shiftStartParts = getLocalParts(new Date(shiftStartMs), tz);
    const shiftEndParts = getLocalParts(new Date(shiftEndMs), tz);

    const createShiftRes = await apiFetch('/api/admin/shifts', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Strict Grace Shift',
        start_time: shiftStartParts.timeStr,
        end_time: shiftEndParts.timeStr,
        earliest_in_min: 60,
        grace_late_min: 10,
        punch_out_window_min: 120,
      }),
    });
    expect(createShiftRes.status).toBe(201);
    const { id: shiftId } = (await createShiftRes.json()) as { id: string };

    const empCreateRes = await apiFetch('/api/admin/employees', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'LA001',
        name: 'Late Employee',
        phone: '9811110002',
        pin: '112233',
        shift_id: shiftId,
      }),
    });
    expect(empCreateRes.status).toBe(201);
    const { id: empId } = (await empCreateRes.json()) as { id: string };

    const empJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', empJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'late-adjust-co',
            phone: '9811110002',
            pin: '112233',
            role: 'employee',
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await apiFetch('/api/auth/change-pin', empJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '112233', new_pin: '445566' }),
        })
      ).status
    ).toBe(200);

    // Employee punches IN ~30 minutes after shift start (> 10m grace) -> flagged as late
    const form = new FormData();
    form.append('type', 'in');
    const punchRes = await apiFetch('/api/punch', empJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-late-1' },
      body: form,
    });
    expect(punchRes.status).toBe(201);
    const punchJson = (await punchRes.json()) as {
      punch: { id: string; status: string; flags: string | null };
    };
    expect(punchJson.punch.status).toBe('accepted');
    const initialFlags = (punchJson.punch.flags ?? '').split(',');
    expect(initialFlags).toContain('late');

    const anchorShiftStartIso = localDateTimeToUtcIso(
      shiftStartParts.dateStr,
      shiftStartParts.timeStr,
      tz
    );
    const anchorStartMs = Date.parse(anchorShiftStartIso);

    // 1. Adjust time to 20 minutes after shift start (still > 10m grace) -> late flag MUST stay
    const stillLateIso = new Date(anchorStartMs + 20 * 60_000).toISOString();
    const editStillLateRes = await apiFetch(`/api/admin/punches/${punchJson.punch.id}`, adminJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        effective_time: stillLateIso,
        reason: 'Adjusted to 20m past shift start',
      }),
    });
    expect(editStillLateRes.status).toBe(200);

    const listAfterLateEdit = (await (
      await apiFetch(`/api/admin/punches?employee_id=${empId}`, adminJar)
    ).json()) as { punches: Array<{ id: string; flags: string | null }> };
    const editedLateFlags = (
      listAfterLateEdit.punches.find((p) => p.id === punchJson.punch.id)?.flags ?? ''
    ).split(',');
    expect(editedLateFlags).toContain('late');
    expect(editedLateFlags).toContain('manual');

    // 2. Adjust time to 5 minutes after shift start (within 10m grace) -> late flag MUST be cleared
    const onTimeIso = new Date(anchorStartMs + 5 * 60_000).toISOString();
    const editOnTimeRes = await apiFetch(`/api/admin/punches/${punchJson.punch.id}`, adminJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        effective_time: onTimeIso,
        reason: 'Corrected punch-in within grace period',
      }),
    });
    expect(editOnTimeRes.status).toBe(200);

    const listAfterOnTimeEdit = (await (
      await apiFetch(`/api/admin/punches?employee_id=${empId}`, adminJar)
    ).json()) as { punches: Array<{ id: string; flags: string | null }> };
    const editedOnTimeFlags = (
      listAfterOnTimeEdit.punches.find((p) => p.id === punchJson.punch.id)?.flags ?? ''
    ).split(',');
    expect(editedOnTimeFlags).not.toContain('late');
    expect(editedOnTimeFlags).toContain('manual');
    expect(editedOnTimeFlags).toContain('no_gps');
    expect(editedOnTimeFlags).toContain('no_photo');

    // Verify monthly report reflects late_count = 0
    const monthStr = shiftStartParts.dateStr.slice(0, 7);
    const reportAfterClear = (await (
      await apiFetch(`/api/admin/reports?month=${monthStr}&employee_id=${empId}`, adminJar)
    ).json()) as { summary: Array<{ late_count: number }> };
    expect(reportAfterClear.summary[0]?.late_count).toBe(0);

    // 3. Adjust back to late (25 min after shift start) -> late flag MUST be re-applied
    const reLateIso = new Date(anchorStartMs + 25 * 60_000).toISOString();
    const editReLateRes = await apiFetch(`/api/admin/punches/${punchJson.punch.id}`, adminJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        effective_time: reLateIso,
        reason: 'Re-adjusted to late arrival time',
      }),
    });
    expect(editReLateRes.status).toBe(200);

    const reportAfterReLate = (await (
      await apiFetch(`/api/admin/reports?month=${monthStr}&employee_id=${empId}`, adminJar)
    ).json()) as { summary: Array<{ late_count: number }> };
    expect(reportAfterReLate.summary[0]?.late_count).toBe(1);

    // 4. Adjust onto the configured weekly off day -> late flag cleared, weekly_off added
    const nextDayIso = localDateTimeToUtcIso(
      addDaysToDateStr(shiftStartParts.dateStr, 1),
      shiftStartParts.timeStr,
      tz
    );
    const nextDayLateIso = new Date(Date.parse(nextDayIso) + 25 * 60_000).toISOString();
    const editWeeklyOffRes = await apiFetch(`/api/admin/punches/${punchJson.punch.id}`, adminJar, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        effective_time: nextDayLateIso,
        reason: 'Moved to weekly off date',
      }),
    });
    expect(editWeeklyOffRes.status).toBe(200);

    const listAfterWeeklyOff = (await (
      await apiFetch(`/api/admin/punches?employee_id=${empId}`, adminJar)
    ).json()) as { punches: Array<{ id: string; flags: string | null }> };
    const weeklyOffFlags = (
      listAfterWeeklyOff.punches.find((p) => p.id === punchJson.punch.id)?.flags ?? ''
    ).split(',');
    expect(weeklyOffFlags).not.toContain('late');
    expect(weeklyOffFlags).toContain('weekly_off');
    expect(weeklyOffFlags).toContain('manual');
  });

  it('accepts early_out via POST /api/punch and recomputes out flags on admin time edit', async () => {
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

    const createTenantRes = await apiFetch('/api/superadmin/tenants', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'out-timing-co',
        name: 'Out Timing Co',
        admin_name: 'Out Admin',
        admin_phone: '9822220001',
        admin_pin: '123456',
      }),
    });
    expect(createTenantRes.status).toBe(201);
    const { tenant } = (await createTenantRes.json()) as { tenant: { id: string } };

    expect(
      (
        await apiFetch(`/api/superadmin/tenants/${tenant.id}/punch-controls`, saJar, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sa_gps_control: 1,
            sa_photo_control: 1,
            sa_wifi_ip_control: 0,
            sa_leave_control: 0,
          }),
        })
      ).status
    ).toBe(200);

    const adminJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', adminJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'out-timing-co',
            phone: '9822220001',
            pin: '123456',
            role: 'admin',
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await apiFetch('/api/auth/change-pin', adminJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '123456', new_pin: '234567' }),
        })
      ).status
    ).toBe(200);

    const tz = 'Asia/Kolkata';
    const nowMs = Date.now();
    const todayLocal = getLocalParts(new Date(nowMs), tz);
    const nonTodayDow = String((getLocalDayOfWeek(todayLocal.dateStr) + 1) % 7);

    expect(
      (
        await apiFetch('/api/admin/settings', adminJar, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            weekly_off_days: nonTodayDow,
            gps_required: 0,
            photo_required: 0,
            require_device_approval: 0,
          }),
        })
      ).status
    ).toBe(200);

    const shiftStartMs = nowMs - 1 * 3_600_000;
    const shiftEndMs = nowMs + 8 * 3_600_000;
    const shiftStartParts = getLocalParts(new Date(shiftStartMs), tz);
    const shiftEndParts = getLocalParts(new Date(shiftEndMs), tz);

    const createShiftRes = await apiFetch('/api/admin/shifts', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Flexible Out Shift',
        start_time: shiftStartParts.timeStr,
        end_time: shiftEndParts.timeStr,
        earliest_in_min: 60,
        grace_late_min: 10,
        punch_out_window_min: 120,
        timeout_hours: 12,
      }),
    });
    expect(createShiftRes.status).toBe(201);
    const { id: shiftId } = (await createShiftRes.json()) as { id: string };

    const empCreateRes = await apiFetch('/api/admin/employees', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emp_code: 'OT001',
        name: 'Out Employee',
        phone: '9822220002',
        pin: '112233',
        shift_id: shiftId,
      }),
    });
    expect(empCreateRes.status).toBe(201);
    const { id: empId } = (await empCreateRes.json()) as { id: string };

    const empJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', empJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'out-timing-co',
            phone: '9822220002',
            pin: '112233',
            role: 'employee',
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await apiFetch('/api/auth/change-pin', empJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '112233', new_pin: '445566' }),
        })
      ).status
    ).toBe(200);

    // Punch IN (late, accepted)
    const inForm = new FormData();
    inForm.append('type', 'in');
    const inRes = await apiFetch('/api/punch', empJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-out-1' },
      body: inForm,
    });
    expect(inRes.status).toBe(201);
    const inJson = (await inRes.json()) as { punch: { status: string; effective_time: string } };
    expect(inJson.punch.status).toBe('accepted');

    // Immediately punch OUT (~8h before shift end, outside ±120m window) -> accepted with early_out
    const outForm = new FormData();
    outForm.append('type', 'out');
    const outRes = await apiFetch('/api/punch', empJar, {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev-out-1' },
      body: outForm,
    });
    expect(outRes.status).toBe(201);
    const outJson = (await outRes.json()) as {
      punch: { id: string; status: string; flags: string | null };
    };
    expect(outJson.punch.status).toBe('accepted');
    expect((outJson.punch.flags ?? '').split(',')).toContain('early_out');

    // Admin adjusts OUT into normal out window (at shift end) -> early_out cleared, manual added
    const anchorShiftEndIso = new Date(
      Date.parse(localDateTimeToUtcIso(shiftStartParts.dateStr, shiftStartParts.timeStr, tz)) +
        9 * 3_600_000
    ).toISOString();
    expect(
      (
        await apiFetch(`/api/admin/punches/${outJson.punch.id}`, adminJar, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            effective_time: anchorShiftEndIso,
            reason: 'Corrected out time to shift end',
          }),
        })
      ).status
    ).toBe(200);

    const listAfterNormal = (await (
      await apiFetch(`/api/admin/punches?employee_id=${empId}`, adminJar)
    ).json()) as { punches: Array<{ id: string; flags: string | null }> };
    const normalOutFlags = (
      listAfterNormal.punches.find((p) => p.id === outJson.punch.id)?.flags ?? ''
    ).split(',');
    expect(normalOutFlags).not.toContain('early_out');
    expect(normalOutFlags).not.toContain('late_out');
    expect(normalOutFlags).toContain('manual');

    // Admin adjusts OUT to 3h after shift end (> 120m window, within 12h timeout) -> late_out applied
    const lateOutIso = new Date(Date.parse(anchorShiftEndIso) + 3 * 3_600_000).toISOString();
    expect(
      (
        await apiFetch(`/api/admin/punches/${outJson.punch.id}`, adminJar, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            effective_time: lateOutIso,
            reason: 'Overtime departure 3h past shift end',
          }),
        })
      ).status
    ).toBe(200);

    const listAfterLateOut = (await (
      await apiFetch(`/api/admin/punches?employee_id=${empId}`, adminJar)
    ).json()) as { punches: Array<{ id: string; flags: string | null }> };
    const lateOutFlags = (
      listAfterLateOut.punches.find((p) => p.id === outJson.punch.id)?.flags ?? ''
    ).split(',');
    expect(lateOutFlags).not.toContain('early_out');
    expect(lateOutFlags).toContain('late_out');
    expect(lateOutFlags).toContain('manual');
  });
});
