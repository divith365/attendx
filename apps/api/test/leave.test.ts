import { env, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { Bindings } from '../src/types.js';
import { runScheduledMaintenance } from '../src/cron.js';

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

describe('Leave Module (Superadmin toggle, Admin config & approval, Employee apply)', () => {
  it('enforces superadmin gating, monthly/annual credit, mandatory holidays, comments, and approvals', async () => {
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

    const createRes = await apiFetch('/api/superadmin/tenants', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'leave-co',
        name: 'Leave Co',
        admin_name: 'Leave Admin',
        admin_phone: '9811111111',
        admin_pin: '123456',
      }),
    });
    expect(createRes.status).toBe(201);
    const { tenant } = (await createRes.json()) as { tenant: { id: string } };

    // Admin login & change PIN
    const adminJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', adminJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'leave-co',
            phone: '9811111111',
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

    // Create a female employee and a male employee
    const empCreateRes = await apiFetch('/api/admin/employees', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Asha Leave',
        phone: '9822222222',
        gender: 'female',
        pin: '222222',
      }),
    });
    expect(empCreateRes.status).toBe(201);
    const { id: empId } = (await empCreateRes.json()) as { id: string };

    const maleCreateRes = await apiFetch('/api/admin/employees', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ravi Leave',
        phone: '9833333333',
        gender: 'male',
        pin: '333333',
      }),
    });
    expect(maleCreateRes.status).toBe(201);
    const { id: maleId } = (await maleCreateRes.json()) as { id: string };

    // Employee login & change PIN (default last 6 digits: 222222)
    const empJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', empJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'leave-co',
            phone: '9822222222',
            pin: '222222',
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
          body: JSON.stringify({ current_pin: '222222', new_pin: '345678' }),
        })
      ).status
    ).toBe(200);

    const maleJar = new CookieJar();
    expect(
      (
        await apiFetch('/api/auth/login', maleJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_slug: 'leave-co',
            phone: '9833333333',
            pin: '333333',
            role: 'employee',
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await apiFetch('/api/auth/change-pin', maleJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_pin: '333333', new_pin: '456789' }),
        })
      ).status
    ).toBe(200);

    // 1. Disabled by default: both Admin & Employee leave endpoints return 403
    expect((await apiFetch('/api/admin/leaves/overview', adminJar)).status).toBe(403);
    expect((await apiFetch('/api/me/leaves', empJar)).status).toBe(403);
    const statusDisabled = (await (await apiFetch('/api/me/status', empJar)).json()) as {
      leave_enabled: boolean;
    };
    expect(statusDisabled.leave_enabled).toBe(false);

    // 2. Superadmin enables Leave module
    const enableRes = await apiFetch(`/api/superadmin/tenants/${tenant.id}/punch-controls`, saJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sa_gps_control: 0,
        sa_photo_control: 0,
        sa_wifi_ip_control: 0,
        sa_leave_control: 1,
      }),
    });
    expect(enableRes.status).toBe(200);

    const statusEnabled = (await (await apiFetch('/api/me/status', empJar)).json()) as {
      leave_enabled: boolean;
    };
    expect(statusEnabled.leave_enabled).toBe(true);

    // 3. Admin configures EL monthly (+1.5/mo), CL=12, ML=7 annual, and Menstrual Leave (+1/mo for women)
    const policyRes = await apiFetch('/api/admin/leaves/policy', adminJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        el_credit_mode: 'monthly',
        el_annual_quota: 18,
        el_monthly_credit: 1.5,
        cl_credit_mode: 'annual',
        cl_annual_quota: 12,
        cl_monthly_credit: 1,
        ml_credit_mode: 'annual',
        ml_annual_quota: 7,
        ml_monthly_credit: 0.5,
        menstrual_leave_enabled: 1,
        menstrual_monthly_credit: 1,
        mandatory_leave_limit: 10,
        apply_to_existing: true,
        credit_current_month: true,
      }),
    });
    expect(policyRes.status).toBe(200);
    const policyJson = (await policyRes.json()) as {
      monthly_credit: { creditedCount: number; currentYm: string };
    };
    expect(policyJson.monthly_credit.creditedCount).toBe(2);

    // Second manual credit in same month should be idempotent (0 additional credits)
    const secondCreditRes = await apiFetch('/api/admin/leaves/credit-monthly', adminJar, {
      method: 'POST',
    });
    expect(secondCreditRes.status).toBe(200);
    const secondCreditJson = (await secondCreditRes.json()) as { credited_count: number };
    expect(secondCreditJson.credited_count).toBe(0);

    // Check Asha (female) got 1.5 EL, 12 CL, 7 ML, 1 Menstrual; Ravi (male) got 0 Menstrual
    const overviewAfterCredit = (await (
      await apiFetch('/api/admin/leaves/overview?year=2026', adminJar)
    ).json()) as {
      balances: Array<{
        employee_id: string;
        el: { allocated: number };
        cl: { allocated: number };
        ml: { allocated: number };
        menstrual: { allocated: number };
      }>;
    };
    const ashaBal = overviewAfterCredit.balances.find((b) => b.employee_id === empId)!;
    const raviBal = overviewAfterCredit.balances.find((b) => b.employee_id === maleId)!;
    expect(ashaBal.el.allocated).toBe(1.5);
    expect(ashaBal.cl.allocated).toBe(12);
    expect(ashaBal.ml.allocated).toBe(7);
    expect(ashaBal.menstrual.allocated).toBe(1);
    expect(raviBal.menstrual.allocated).toBe(0);

    // 4. Admin customizes employee's EL to 5 and custom monthly rate to 2.0
    const customBalRes = await apiFetch(`/api/admin/leaves/balances/${empId}`, adminJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        year: 2026,
        el_allocated: 5,
        cl_allocated: 10,
        ml_allocated: 6,
        el_monthly_rate: 2,
      }),
    });
    expect(customBalRes.status).toBe(200);

    // Simulate next month's cron run (40 days into future -> Jan 2027 from Dec 2026)
    const futureDate = new Date(Date.now() + 40 * 86_400_000);
    const futureYear = futureDate.getUTCFullYear();
    const cronRes1 = await runScheduledMaintenance(env as unknown as Bindings, futureDate);
    expect(cronRes1.leavesCredited).toBeGreaterThanOrEqual(1);
    // Re-running cron in the same month must NOT double-credit
    const cronRes2 = await runScheduledMaintenance(env as unknown as Bindings, futureDate);
    expect(cronRes2.leavesCredited).toBe(0);

    const afterCron = (await (
      await apiFetch(`/api/me/leaves?year=${futureYear}`, empJar)
    ).json()) as {
      balance: { el: { allocated: number } };
    };
    expect(afterCron.balance.el.allocated).toBe(futureYear === 2026 ? 7 : 2);

    // 5. Admin adds 10 mandatory holidays for 2026 (including Jan 26 & May 1), 11th rejected
    const sampleHolidays = [
      ['2026-01-01', "New Year's Day"],
      ['2026-01-26', 'Republic Day'],
      ['2026-03-04', 'Holi'],
      ['2026-04-03', 'Good Friday'],
      ['2026-05-01', 'May Day / Labour Day'],
      ['2026-08-15', 'Independence Day'],
      ['2026-09-14', 'Ganesh Chaturthi'],
      ['2026-10-02', 'Gandhi Jayanti'],
      ['2026-10-20', 'Dussehra'],
      ['2026-12-25', 'Christmas Day'],
    ];
    for (const [holiday_date, name] of sampleHolidays) {
      const hRes = await apiFetch('/api/admin/leaves/holidays', adminJar, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ holiday_date, name }),
      });
      expect(hRes.status).toBe(201);
    }
    const eleventhHoliday = await apiFetch('/api/admin/leaves/holidays', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ holiday_date: '2026-11-08', name: 'Extra Holiday' }),
    });
    expect(eleventhHoliday.status).toBe(400);

    // Admin can configure limit > 10 (e.g. 12) and add an 11th holiday
    const raiseLimitRes = await apiFetch('/api/admin/leaves/policy', adminJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        el_credit_mode: 'monthly',
        el_annual_quota: 18,
        el_monthly_credit: 1.5,
        cl_credit_mode: 'annual',
        cl_annual_quota: 12,
        cl_monthly_credit: 1,
        ml_credit_mode: 'annual',
        ml_annual_quota: 7,
        ml_monthly_credit: 0.5,
        menstrual_leave_enabled: 1,
        menstrual_monthly_credit: 1,
        mandatory_leave_limit: 12,
        apply_to_existing: false,
        credit_current_month: false,
      }),
    });
    expect(raiseLimitRes.status).toBe(200);
    const eleventhOk = await apiFetch('/api/admin/leaves/holidays', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ holiday_date: '2026-11-01', name: 'Kannada Rajyotsava' }),
    });
    expect(eleventhOk.status).toBe(201);
    const { holiday: eleventhCreated } = (await eleventhOk.json()) as { holiday: { id: string } };
    expect(
      (
        await apiFetch(`/api/admin/leaves/holidays/${eleventhCreated.id}`, adminJar, {
          method: 'DELETE',
        })
      ).status
    ).toBe(200);

    // 6. Employee applies across May 1 (Mandatory Holiday) & Sunday May 3 (Weekly Off)
    // 2026-04-30 to 2026-05-04 => 5 calendar days - May 1 - Sun May 3 = 3 days
    const applyRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'el',
        from_date: '2026-04-30',
        to_date: '2026-05-04',
        apply_comment: 'Family trip over May Day weekend',
      }),
    });
    expect(applyRes.status).toBe(201);
    const { request: elReq } = (await applyRes.json()) as {
      request: { id: string; days_count: number; status: string; apply_comment: string };
    };
    expect(elReq.days_count).toBe(3);
    expect(elReq.status).toBe('pending');
    expect(elReq.apply_comment).toBe('Family trip over May Day weekend');

    // Overlapping request must be rejected (409)
    const overlapRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'cl',
        from_date: '2026-05-04',
        to_date: '2026-05-04',
        apply_comment: 'Overlap test',
      }),
    });
    expect(overlapRes.status).toBe(409);

    // 7. Admin rejects without comment -> 400; rejects with comment -> 200 and restores balance
    const rejectNoComment = await apiFetch(
      `/api/admin/leaves/requests/${elReq.id}/reject`,
      adminJar,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ review_comment: '' }),
      }
    );
    expect(rejectNoComment.status).toBe(400);

    const rejectOk = await apiFetch(`/api/admin/leaves/requests/${elReq.id}/reject`, adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ review_comment: 'Critical release week, please reschedule' }),
    });
    expect(rejectOk.status).toBe(200);
    const rejectedJson = (await rejectOk.json()) as {
      request: { status: string; review_comment: string };
    };
    expect(rejectedJson.request.status).toBe('rejected');
    expect(rejectedJson.request.review_comment).toBe('Critical release week, please reschedule');

    // 8. Employee applies for Half-Day CL (0.5 day) and Admin approves with comment
    const halfApplyRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'cl',
        from_date: '2026-05-04',
        to_date: '2026-05-04',
        is_half_day: true,
        half_day_session: 'first_half',
        apply_comment: 'Morning dentist appointment',
      }),
    });
    expect(halfApplyRes.status).toBe(201);
    const { request: halfReq } = (await halfApplyRes.json()) as {
      request: { id: string; days_count: number };
    };
    expect(halfReq.days_count).toBe(0.5);

    const approveOk = await apiFetch(`/api/admin/leaves/requests/${halfReq.id}/approve`, adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ review_comment: 'Approved, take care' }),
    });
    expect(approveOk.status).toBe(200);
    const approvedJson = (await approveOk.json()) as {
      request: { status: string; review_comment: string };
    };
    expect(approvedJson.request.status).toBe('approved');
    expect(approvedJson.request.review_comment).toBe('Approved, take care');

    // Verify CL used = 0.5, remaining = 9.5
    const finalEmpLeaves = (await (await apiFetch('/api/me/leaves?year=2026', empJar)).json()) as {
      balance: { cl: { allocated: number; used: number; remaining: number } };
    };
    expect(finalEmpLeaves.balance.cl).toMatchObject({
      allocated: 10,
      used: 0.5,
      remaining: 9.5,
    });

    // 9. Employee applies ML for past date (cannot cancel after day started -> 400),
    // then applies for a future working date and cancels while pending (200)
    const mlPastRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'ml',
        from_date: '2026-06-10',
        to_date: '2026-06-10',
        apply_comment: 'Past routine checkup',
      }),
    });
    expect(mlPastRes.status).toBe(201);
    const { request: mlPastReq } = (await mlPastRes.json()) as { request: { id: string } };
    expect(
      (await apiFetch(`/api/me/leaves/${mlPastReq.id}/cancel`, empJar, { method: 'POST' })).status
    ).toBe(400);

    const mlFutureYear = new Date().getUTCFullYear() + 1;
    const mlFutureDate = `${mlFutureYear}-03-10`; // future working date
    const mlApplyRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'ml',
        from_date: mlFutureDate,
        to_date: mlFutureDate,
        apply_comment: 'Upcoming routine checkup',
      }),
    });
    expect(mlApplyRes.status).toBe(201);
    const { request: mlReq } = (await mlApplyRes.json()) as { request: { id: string } };
    expect((await apiFetch(`/api/me/leaves/${mlReq.id}/cancel`, empJar, { method: 'POST' })).status).toBe(
      200
    );

    // 10. Menstrual Leave: female employee applies (201), male employee rejected (403)
    const maleMenstrualRes = await apiFetch('/api/me/leaves', maleJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'menstrual',
        from_date: '2026-07-07',
        to_date: '2026-07-07',
        apply_comment: 'Should fail for male employee',
      }),
    });
    expect(maleMenstrualRes.status).toBe(403);

    const femaleMenstrualRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'menstrual',
        from_date: '2026-07-07',
        to_date: '2026-07-07',
        apply_comment: 'Monthly menstrual leave',
      }),
    });
    expect(femaleMenstrualRes.status).toBe(201);

    // 11. Employee applies for leave without comment (optional reason/comment)
    const noCommentRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'cl',
        from_date: '2026-07-15',
        to_date: '2026-07-15',
      }),
    });
    expect(noCommentRes.status).toBe(201);
    const { request: noCommentReq } = (await noCommentRes.json()) as {
      request: { id: string; apply_comment: string };
    };
    expect(noCommentReq.apply_comment).toBe('');

    // 12. Admin renames EL -> Just Leaves (JL), ML -> Sick Leave (SL), and creates custom Bereavement Leave (BL)
    const renameRes = await apiFetch('/api/admin/leaves/policy', adminJar, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        el_credit_mode: 'monthly',
        el_annual_quota: 18,
        el_monthly_credit: 1.5,
        el_label: 'Just Leaves',
        el_short: 'JL',
        cl_credit_mode: 'annual',
        cl_annual_quota: 6,
        cl_monthly_credit: 1,
        ml_credit_mode: 'annual',
        ml_annual_quota: 10,
        ml_monthly_credit: 0.5,
        ml_label: 'Sick Leave',
        ml_short: 'SL',
        mandatory_leave_limit: 10,
        apply_to_existing: false,
      }),
    });
    expect(renameRes.status).toBe(200);
    const { policy: renamedPolicy } = (await renameRes.json()) as {
      policy: { el_label?: string; el_short?: string; ml_label?: string; ml_short?: string };
    };
    expect(renamedPolicy.el_label).toBe('Just Leaves');
    expect(renamedPolicy.el_short).toBe('JL');
    expect(renamedPolicy.ml_label).toBe('Sick Leave');
    expect(renamedPolicy.ml_short).toBe('SL');

    const createCustomRes = await apiFetch('/api/admin/leaves/types', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bereavement Leave',
        short_name: 'BL',
        color: 'teal',
        credit_mode: 'annual',
        annual_quota: 4,
        monthly_credit: 0,
        apply_to_existing: true,
      }),
    });
    expect(createCustomRes.status).toBe(201);
    const { leave_type: customType } = (await createCustomRes.json()) as {
      leave_type: { id: string; code: string; name: string; short_name: string };
    };
    expect(customType.short_name).toBe('BL');

    // Employee sees custom leave type with 4 days allocated
    const empWithCustomRes = await apiFetch('/api/me/leaves?year=2026', empJar);
    expect(empWithCustomRes.status).toBe(200);
    const empWithCustom = (await empWithCustomRes.json()) as {
      policy: { el_label?: string };
      custom_types: Array<{ code: string }>;
      balance: { custom?: Record<string, { allocated: number; available: number }> };
    };
    expect(empWithCustom.policy.el_label).toBe('Just Leaves');
    expect(empWithCustom.custom_types.some((t) => t.code === customType.code)).toBe(true);
    expect(empWithCustom.balance.custom?.[customType.code]?.allocated).toBe(4);

    // Employee applies using custom leave type and Admin approves it
    const customApplyRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: customType.code,
        from_date: '2026-08-03',
        to_date: '2026-08-04',
      }),
    });
    expect(customApplyRes.status).toBe(201);
    const { request: customReq } = (await customApplyRes.json()) as {
      request: { id: string; days_count: number };
    };
    expect(customReq.days_count).toBe(2);

    const approveCustomRes = await apiFetch(
      `/api/admin/leaves/requests/${customReq.id}/approve`,
      adminJar,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }
    );
    expect(approveCustomRes.status).toBe(200);

    // Deleting a custom leave type with requests archives it rather than breaking history
    const delUsedRes = await apiFetch(`/api/admin/leaves/types/${customType.id}`, adminJar, {
      method: 'DELETE',
    });
    expect(delUsedRes.status).toBe(200);
    expect(((await delUsedRes.json()) as { archived?: boolean }).archived).toBe(true);

    // 13. Approved leave immediately appears in Punches & Review, Reports, and Dashboard
    const punchesOnMay4 = (await (
      await apiFetch('/api/admin/punches?date=2026-05-04', adminJar)
    ).json()) as {
      leave_entries: Array<{ leave_request_id: string; days_value: number; can_admin_cancel?: boolean }>;
    };
    expect(punchesOnMay4.leave_entries.some((e) => e.leave_request_id === halfReq.id && e.days_value === 0.5)).toBe(true);

    const reportMay = (await (
      await apiFetch('/api/admin/reports?from=2026-05-01&to=2026-05-05', adminJar)
    ).json()) as {
      summary: Array<{ employee_id: string; leave_days: number }>;
      sessions: Array<{ session_id: string; status: string }>;
    };
    expect(reportMay.summary.find((s) => s.employee_id === empId)?.leave_days).toBe(0.5);
    expect(reportMay.sessions.some((s) => s.status === 'leave' && s.session_id.includes(halfReq.id))).toBe(true);

    const dashMay = (await (
      await apiFetch('/api/admin/dashboard?month=2026-05', adminJar)
    ).json()) as {
      monthly_employees: Array<{ employee_id: string; by_day: Record<string, string> }>;
    };
    expect(dashMay.monthly_employees.find((m) => m.employee_id === empId)?.by_day['4']).toBe('on_leave');

    // Admin cannot cancel an already-started past approved leave -> 400
    expect(
      (
        await apiFetch(`/api/admin/leaves/requests/${halfReq.id}/cancel`, adminJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ review_comment: 'Too late' }),
        })
      ).status
    ).toBe(400);

    // Employee applies for a future working day -> Admin approves -> appears in punches ->
    // Employee cannot cancel approved leave -> Admin cancels before shift start & credits back balance
    const futureLeaveDate = `${mlFutureYear}-04-06`;
    const futureApplyRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'cl',
        from_date: futureLeaveDate,
        to_date: futureLeaveDate,
        apply_comment: 'Future personal day',
      }),
    });
    expect(futureApplyRes.status).toBe(201);
    const { request: futureReq } = (await futureApplyRes.json()) as { request: { id: string } };

    expect(
      (
        await apiFetch(`/api/admin/leaves/requests/${futureReq.id}/approve`, adminJar, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ review_comment: 'Approved ahead of time' }),
        })
      ).status
    ).toBe(200);

    // Verify Employee cannot cancel an already-approved leave
    expect(
      (await apiFetch(`/api/me/leaves/${futureReq.id}/cancel`, empJar, { method: 'POST' })).status
    ).toBe(400);

    // Verify Admin sees it with can_admin_cancel = true in Punches & Overview
    const futurePunches = (await (
      await apiFetch(`/api/admin/punches?date=${futureLeaveDate}`, adminJar)
    ).json()) as {
      leave_entries: Array<{ leave_request_id: string; can_admin_cancel?: boolean }>;
    };
    expect(
      futurePunches.leave_entries.some(
        (e) => e.leave_request_id === futureReq.id && e.can_admin_cancel === true
      )
    ).toBe(true);

    // Admin cancels the approved future leave before shift start
    const adminCancelRes = await apiFetch(
      `/api/admin/leaves/requests/${futureReq.id}/cancel`,
      adminJar,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ review_comment: 'Project meeting moved' }),
      }
    );
    expect(adminCancelRes.status).toBe(200);
    const cancelJson = (await adminCancelRes.json()) as {
      request: { status: string };
      credited_back_days: number;
      balance: { cl: { allocated: number; used: number; remaining: number } };
    };
    expect(cancelJson.request.status).toBe('cancelled');
    expect(cancelJson.credited_back_days).toBe(1);
    expect(cancelJson.balance.cl.used).toBe(0);
    expect(cancelJson.balance.cl.remaining).toBe(cancelJson.balance.cl.allocated);

    // Verify it is removed from Punches & logged in Audit Log under category=leaves
    const futurePunchesAfter = (await (
      await apiFetch(`/api/admin/punches?date=${futureLeaveDate}`, adminJar)
    ).json()) as { leave_entries: Array<{ leave_request_id: string }> };
    expect(futurePunchesAfter.leave_entries.some((e) => e.leave_request_id === futureReq.id)).toBe(false);

    const auditLeaves = (await (
      await apiFetch('/api/admin/audit?category=leaves&limit=50', adminJar)
    ).json()) as { logs: Array<{ action: string }> };
    expect(auditLeaves.logs.some((l) => l.action === 'leave_approved_cancelled')).toBe(true);
    expect(auditLeaves.logs.some((l) => l.action === 'leave_approved')).toBe(true);
    expect(auditLeaves.logs.some((l) => l.action === 'leave_cancelled')).toBe(true);

    // 14. Admin bulk-deletes completed leave requests to save space without changing leave balances,
    // while pending requests are protected from deletion
    const pendingKeepRes = await apiFetch('/api/me/leaves', empJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_type: 'el',
        from_date: '2026-05-11',
        to_date: '2026-05-11',
        apply_comment: 'Pending leave should stay safe',
      }),
    });
    expect(pendingKeepRes.status).toBe(201);
    const { request: pendingKeepReq } = (await pendingKeepRes.json()) as {
      request: { id: string };
    };

    const overviewBeforeBulkRes = await apiFetch('/api/admin/leaves/overview?year=2026', adminJar);
    expect(overviewBeforeBulkRes.status).toBe(200);
    const overviewBeforeBulk = (await overviewBeforeBulkRes.json()) as {
      balances: Array<{
        employee_id: string;
        el: { used: number; remaining: number };
        ml: { used: number; remaining: number };
        custom?: Record<string, { used: number; remaining: number }>;
      }>;
    };
    const empBalBefore = overviewBeforeBulk.balances.find((b) => b.employee_id === empId)!;

    // Only pending selected -> 400
    const onlyPendingDelRes = await apiFetch('/api/admin/leaves/requests/bulk-delete', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_ids: [pendingKeepReq.id] }),
    });
    expect(onlyPendingDelRes.status).toBe(400);

    // Mix of pending, approved built-in (halfReq), approved custom (customReq), and cancelled (futureReq)
    const bulkDelRes = await apiFetch('/api/admin/leaves/requests/bulk-delete', adminJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_ids: [pendingKeepReq.id, halfReq.id, customReq.id, futureReq.id],
      }),
    });
    expect(bulkDelRes.status).toBe(200);
    const bulkDelJson = (await bulkDelRes.json()) as {
      ok: boolean;
      deleted_count: number;
      skipped_pending_count: number;
      approved_count: number;
      cancelled_count: number;
    };
    expect(bulkDelJson.ok).toBe(true);
    expect(bulkDelJson.deleted_count).toBe(3);
    expect(bulkDelJson.skipped_pending_count).toBe(1);
    expect(bulkDelJson.approved_count).toBe(2);
    expect(bulkDelJson.cancelled_count).toBe(1);

    // Verify deleted rows are gone, pending request remains, and used/remaining balances are unchanged
    const overviewAfterBulkRes = await apiFetch('/api/admin/leaves/overview?year=2026', adminJar);
    expect(overviewAfterBulkRes.status).toBe(200);
    const overviewAfterBulk = (await overviewAfterBulkRes.json()) as {
      requests: Array<{ id: string; status: string }>;
      balances: Array<{
        employee_id: string;
        el: { used: number; remaining: number };
        ml: { used: number; remaining: number };
        custom?: Record<string, { used: number; remaining: number }>;
      }>;
    };
    expect(overviewAfterBulk.requests.some((r) => r.id === halfReq.id)).toBe(false);
    expect(overviewAfterBulk.requests.some((r) => r.id === customReq.id)).toBe(false);
    expect(overviewAfterBulk.requests.some((r) => r.id === pendingKeepReq.id && r.status === 'pending')).toBe(
      true
    );

    const empBalAfter = overviewAfterBulk.balances.find((b) => b.employee_id === empId)!;
    expect(empBalAfter.el.used).toBe(empBalBefore.el.used);
    expect(empBalAfter.el.remaining).toBe(empBalBefore.el.remaining);
    expect(empBalAfter.ml.used).toBe(empBalBefore.ml.used);
    expect(empBalAfter.ml.remaining).toBe(empBalBefore.ml.remaining);
    expect(empBalAfter.custom?.[customType.code]?.used).toBe(
      empBalBefore.custom?.[customType.code]?.used
    );
    expect(empBalAfter.custom?.[customType.code]?.remaining).toBe(
      empBalBefore.custom?.[customType.code]?.remaining
    );

    // Employee view also shows identical preserved used/remaining balance
    const meLeavesAfterRes = await apiFetch('/api/me/leaves?year=2026', empJar);
    expect(meLeavesAfterRes.status).toBe(200);
    const meLeavesAfter = (await meLeavesAfterRes.json()) as {
      balance: {
        el: { used: number; remaining: number };
        ml: { used: number; remaining: number };
        custom?: Record<string, { used: number; remaining: number }>;
      };
    };
    expect(meLeavesAfter.balance.el.used).toBe(empBalBefore.el.used);
    expect(meLeavesAfter.balance.el.remaining).toBe(empBalBefore.el.remaining);
    expect(meLeavesAfter.balance.custom?.[customType.code]?.used).toBe(
      empBalBefore.custom?.[customType.code]?.used
    );

    const auditAfterBulk = (await (
      await apiFetch('/api/admin/audit?category=leaves&limit=50', adminJar)
    ).json()) as { logs: Array<{ action: string }> };
    expect(auditAfterBulk.logs.some((l) => l.action === 'leave_requests_bulk_deleted')).toBe(true);
  }, 30_000);
});
