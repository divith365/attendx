import { describe, expect, it } from 'vitest';
import {
  calculateLeaveDays,
  canAdminCancelApprovedLeave,
  canEmployeeCancelPendingLeave,
  checkGeofence,
  classifyDailyAttendance,
  computeFaceQualityScore,
  computeNextEmpCode,
  datesOverlap,
  expandApprovedLeaveWorkingDates,
  getCommonMandatoryHolidayPresets,
  roundLeaveDays,
  deriveDefaultPinFromPhone,
  deriveTenantShortName,
  euclideanDistance,
  evaluatePunchInShift,
  evaluatePunchOutShift,
  findMatchingWifiLocation,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY12Hr,
  formatDobDisplay,
  formatDurationMs,
  formatMonthLabel,
  formatPunchLocationText,
  formatTenantAppName,
  formatTime12Hour,
  getLocalParts,
  haversineDistanceMeters,
  ipMatchesEntry,
  isBirthdayOnDate,
  isValidEmail,
  isValidEmpCodeStart,
  isWeeklyOffDate,
  isWifiIpPunchFlags,
  localDateTimeToUtcIso,
  MIN_REGISTRATION_QUALITY_SCORE,
  normalizeDateInput,
  normalizeDateOfBirthInput,
  normalizeEmailInput,
  normalizeTenDigitPhone,
  pairAttendanceSessions,
  parseLocationsCell,
  parseShiftCell,
  parseStaticIpsInput,
  parseWeeklyOffDays,
  parseWfhCell,
  previewEmpCodeSequence,
  recommendMatchThreshold,
  resolveEmployeePunchRequirements,
  scoreBucketLabel,
  splitStaticIps,
  toCsv,
  type Location,
  type Shift,
} from '../index.js';

describe('geo', () => {
  it('computes haversine distance accurately', () => {
    // ~111m per 0.001 degree latitude
    const d = haversineDistanceMeters(19.076, 72.8777, 19.077, 72.8777);
    expect(d).toBeGreaterThan(105);
    expect(d).toBeLessThan(118);
  });

  it('matches inside nearest active geofence', () => {
    const locations: Location[] = [
      {
        id: '1',
        tenant_id: 't1',
        name: 'HQ',
        lat: 19.076,
        lng: 72.8777,
        radius_m: 150,
        active: 1,
        created_at: '',
      },
      {
        id: '2',
        tenant_id: 't1',
        name: 'Inactive',
        lat: 19.077,
        lng: 72.8777,
        radius_m: 500,
        active: 0,
        created_at: '',
      },
    ];
    const inside = checkGeofence(19.0765, 72.8777, locations);
    expect(inside.inside).toBe(true);
    expect(inside.location?.id).toBe('1');

    const outside = checkGeofence(19.08, 72.8777, locations);
    expect(outside.inside).toBe(false);
    expect(outside.location?.id).toBe('1');
  });
});

describe('time & shift', () => {
  const dayShift: Shift = {
    id: 's1',
    tenant_id: 't1',
    name: 'General',
    start_time: '09:30',
    end_time: '18:30',
    earliest_in_min: 60,
    grace_late_min: 15,
    punch_out_window_min: 120,
    timeout_hours: 12,
    timeout_action: 'flag',
    created_at: '',
  };

  it('converts Asia/Kolkata local time to UTC ISO and back', () => {
    const utc = localDateTimeToUtcIso('2026-12-06', '09:30', 'Asia/Kolkata');
    expect(utc).toBe('2026-12-06T04:00:00.000Z');
    const local = getLocalParts(utc, 'Asia/Kolkata');
    expect(local.dateStr).toBe('2026-12-06');
    expect(local.timeStr).toBe('09:30');
  });

  it('evaluates punch-in early_in, on-time, and late (including overnight)', () => {
    // 08:20 IST -> before 08:30 earliest-in -> allowed with earlyIn flag
    const earlyIn = localDateTimeToUtcIso('2026-12-06', '08:20', 'Asia/Kolkata');
    const earlyInRes = evaluatePunchInShift(earlyIn, dayShift, 'Asia/Kolkata');
    expect(earlyInRes.allowed).toBe(true);
    expect(earlyInRes.earlyIn).toBe(true);
    expect(earlyInRes.late).toBe(false);

    // 09:40 IST -> on time (grace 15m -> 09:45)
    const onTime = localDateTimeToUtcIso('2026-12-06', '09:40', 'Asia/Kolkata');
    const onTimeRes = evaluatePunchInShift(onTime, dayShift, 'Asia/Kolkata');
    expect(onTimeRes.allowed).toBe(true);
    expect(onTimeRes.earlyIn).toBe(false);
    expect(onTimeRes.late).toBe(false);

    // 09:50 IST -> late
    const late = localDateTimeToUtcIso('2026-12-06', '09:50', 'Asia/Kolkata');
    const lateRes = evaluatePunchInShift(late, dayShift, 'Asia/Kolkata');
    expect(lateRes.allowed).toBe(true);
    expect(lateRes.earlyIn).toBe(false);
    expect(lateRes.late).toBe(true);

    // 19:00 IST -> after 18:30 shift end -> still allowed and marked late
    const veryLate = localDateTimeToUtcIso('2026-12-06', '19:00', 'Asia/Kolkata');
    const veryLateRes = evaluatePunchInShift(veryLate, dayShift, 'Asia/Kolkata');
    expect(veryLateRes.allowed).toBe(true);
    expect(veryLateRes.earlyIn).toBe(false);
    expect(veryLateRes.late).toBe(true);

    // 09:00 shift with 10 min grace: 09:10:00..09:10:59 is on time, 09:11:00 onwards is late
    const nineAmShift: Shift = {
      ...dayShift,
      start_time: '09:00',
      end_time: '18:00',
      grace_late_min: 10,
    };
    expect(
      evaluatePunchInShift(
        localDateTimeToUtcIso('2026-12-06', '09:10:00', 'Asia/Kolkata'),
        nineAmShift,
        'Asia/Kolkata'
      ).late
    ).toBe(false);
    expect(
      evaluatePunchInShift(
        localDateTimeToUtcIso('2026-12-06', '09:10:59', 'Asia/Kolkata'),
        nineAmShift,
        'Asia/Kolkata'
      ).late
    ).toBe(false);
    expect(
      evaluatePunchInShift(
        localDateTimeToUtcIso('2026-12-06', '09:11:00', 'Asia/Kolkata'),
        nineAmShift,
        'Asia/Kolkata'
      ).late
    ).toBe(true);

    // Overnight shift (22:00 - 06:00): 20:00 is early_in, 01:00 next day is late
    const nightShift: Shift = {
      ...dayShift,
      start_time: '22:00',
      end_time: '06:00',
    };
    const nightEarly = evaluatePunchInShift(
      localDateTimeToUtcIso('2026-12-06', '20:00', 'Asia/Kolkata'),
      nightShift,
      'Asia/Kolkata'
    );
    expect(nightEarly.allowed).toBe(true);
    expect(nightEarly.earlyIn).toBe(true);
    expect(nightEarly.late).toBe(false);

    const nightLate = evaluatePunchInShift(
      localDateTimeToUtcIso('2026-12-07', '01:00', 'Asia/Kolkata'),
      nightShift,
      'Asia/Kolkata'
    );
    expect(nightLate.allowed).toBe(true);
    expect(nightLate.earlyIn).toBe(false);
    expect(nightLate.late).toBe(true);
  });

  it('evaluates punch-out window with early_out, late_out, and timeout_hours cap', () => {
    const openIn = localDateTimeToUtcIso('2026-12-06', '09:30', 'Asia/Kolkata');
    // 14:00 IST -> before 16:30 punch out start -> allowed with earlyOut flag
    const earlyOut = localDateTimeToUtcIso('2026-12-06', '14:00', 'Asia/Kolkata');
    const earlyOutRes = evaluatePunchOutShift(earlyOut, openIn, dayShift, 'Asia/Kolkata');
    expect(earlyOutRes.allowed).toBe(true);
    expect(earlyOutRes.earlyOut).toBe(true);
    expect(earlyOutRes.lateOut).toBe(false);

    // 18:35 IST -> inside normal window
    const validOut = localDateTimeToUtcIso('2026-12-06', '18:35', 'Asia/Kolkata');
    const validOutRes = evaluatePunchOutShift(validOut, openIn, dayShift, 'Asia/Kolkata');
    expect(validOutRes.allowed).toBe(true);
    expect(validOutRes.earlyOut).toBe(false);
    expect(validOutRes.lateOut).toBe(false);

    // 21:00 IST -> past 20:30 punch out end, within 12h timeout (21:30) -> allowed with lateOut flag
    const lateOut = localDateTimeToUtcIso('2026-12-06', '21:00', 'Asia/Kolkata');
    const lateOutRes = evaluatePunchOutShift(lateOut, openIn, dayShift, 'Asia/Kolkata');
    expect(lateOutRes.allowed).toBe(true);
    expect(lateOutRes.earlyOut).toBe(false);
    expect(lateOutRes.lateOut).toBe(true);

    // 22:00 IST -> past 12h timeout (21:30) -> rejected
    const pastTimeoutOut = localDateTimeToUtcIso('2026-12-06', '22:00', 'Asia/Kolkata');
    const pastTimeoutRes = evaluatePunchOutShift(pastTimeoutOut, openIn, dayShift, 'Asia/Kolkata');
    expect(pastTimeoutRes.allowed).toBe(false);
    expect(pastTimeoutRes.reason).toBe('outside_punch_out_window');

    // Early-in at 07:30 IST anchors to same day's 09:30-18:30 shift (18:00 IST is normal out)
    const earlyIn = localDateTimeToUtcIso('2026-12-06', '07:30', 'Asia/Kolkata');
    const earlyInNormalOut = evaluatePunchOutShift(
      localDateTimeToUtcIso('2026-12-06', '18:00', 'Asia/Kolkata'),
      earlyIn,
      dayShift,
      'Asia/Kolkata'
    );
    expect(earlyInNormalOut.allowed).toBe(true);
    expect(earlyInNormalOut.earlyOut).toBe(false);
    expect(earlyInNormalOut.lateOut).toBe(false);
  });

  it('formats YYYY-MM as MMM-YYYY', () => {
    expect(formatMonthLabel('2026-01')).toBe('JAN-2026');
    expect(formatMonthLabel('2026-12')).toBe('DEC-2026');
  });

  it('formats dates as DD-MM-YYYY and times in 12-hour format', () => {
    const morning = localDateTimeToUtcIso('2026-12-06', '09:30', 'Asia/Kolkata');
    const afternoon = localDateTimeToUtcIso('2026-12-06', '18:45', 'Asia/Kolkata');
    expect(formatDateDDMMYYYY(morning, 'Asia/Kolkata')).toBe('06-12-2026');
    expect(formatTime12Hour(morning, 'Asia/Kolkata')).toBe('09:30 AM');
    expect(formatTime12Hour(afternoon, 'Asia/Kolkata')).toBe('06:45 PM');
    expect(formatDateTimeDDMMYYYY12Hr(afternoon, 'Asia/Kolkata')).toBe('06-12-2026 06:45 PM');
    expect(formatDurationMs((9 * 60 + 15) * 60_000)).toBe('9h 15m');
  });
});

describe('sessions', () => {
  it('pairs accepted IN/OUT into sessions with duration and separates rejected/pending', () => {
    const inIso = localDateTimeToUtcIso('2026-12-06', '09:30', 'Asia/Kolkata');
    const rejectedIso = localDateTimeToUtcIso('2026-12-06', '13:00', 'Asia/Kolkata');
    const outIso = localDateTimeToUtcIso('2026-12-06', '18:45', 'Asia/Kolkata');
    const { sessions, exceptions } = pairAttendanceSessions(
      [
        {
          id: 'p1',
          employee_id: 'e1',
          type: 'in',
          effective_time: inIso,
          status: 'accepted',
          source: 'employee',
          flags: 'late',
        },
        {
          id: 'p2',
          employee_id: 'e1',
          type: 'out',
          effective_time: rejectedIso,
          status: 'rejected',
          source: 'employee',
          flags: null,
        },
        {
          id: 'p3',
          employee_id: 'e1',
          type: 'out',
          effective_time: outIso,
          status: 'accepted',
          source: 'employee',
          flags: null,
        },
      ],
      'Asia/Kolkata'
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0].dateStr).toBe('06-12-2026');
    expect(sessions[0].inTimeLabel).toBe('09:30 AM');
    expect(sessions[0].outTimeLabel).toBe('06:45 PM');
    expect(sessions[0].durationLabel).toBe('9h 15m');
    expect(sessions[0].flags).toContain('late');
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0].id).toBe('p2');
  });
});

describe('face-stats', () => {
  it('computes euclidean distance and score buckets accurately', () => {
    expect(euclideanDistance([0, 0, 0], [0.3, 0.4, 0])).toBe(0.5);
    expect(scoreBucketLabel(0.42)).toBe('0.40-0.45');
    expect(scoreBucketLabel(1.12)).toBe('1.00+');
  });

  it('requires 200 labelled samples and recommends lowest zero-false-accept threshold', () => {
    const small = Array.from({ length: 50 }, () => ({ score: 0.3, label: 'genuine' as const }));
    expect(recommendMatchThreshold(small).status).toBe('not_enough_data');

    const enough = [
      ...Array.from({ length: 180 }, () => ({ score: 0.42, label: 'genuine' as const })),
      ...Array.from({ length: 20 }, () => ({ score: 0.62, label: 'impostor' as const })),
    ];
    const rec = recommendMatchThreshold(enough);
    expect(rec.status).toBe('ok');
    expect(rec.recommendedThreshold).toBe(0.42);
    expect(rec.wrongRejectsRemaining).toBe(0);

    const overlapping = [
      ...Array.from({ length: 150 }, () => ({ score: 0.48, label: 'genuine' as const })),
      ...Array.from({ length: 60 }, () => ({ score: 0.32, label: 'impostor' as const })),
    ];
    expect(recommendMatchThreshold(overlapping).status).toBe('consider_server_matching');
  });

  it('scores crisp well-lit face captures >= 85 and low-quality captures < 85', () => {
    const great = computeFaceQualityScore({
      brightness: 130,
      sharpness: 10,
      faceWidthRatio: 0.3,
      detectionScore: 0.88,
      rollDeg: 2,
      yawRatio: 0.5,
    });
    expect(great).toBeGreaterThanOrEqual(MIN_REGISTRATION_QUALITY_SCORE);
    expect(great).toBeLessThanOrEqual(100);

    const blurryDark = computeFaceQualityScore({
      brightness: 55,
      sharpness: 4.5,
      faceWidthRatio: 0.19,
      detectionScore: 0.66,
      rollDeg: 14,
      yawRatio: 0.5,
    });
    expect(blurryDark).toBeLessThan(MIN_REGISTRATION_QUALITY_SCORE);
  });
});

describe('csv', () => {
  it('escapes commas and quotes', () => {
    const csv = toCsv(['Name', 'Note'], [['Alice, B.', 'Said "hi"']]);
    expect(csv).toBe('Name,Note\r\n"Alice, B.","Said ""hi"""\r\n');
  });
});

describe('weekly-off', () => {
  it('parses weekday digits and detects weekly off dates accurately', () => {
    expect(parseWeeklyOffDays('6,0,0,invalid,2')).toEqual([0, 2, 6]);
    expect(parseWeeklyOffDays('')).toEqual([]);
    // 2026-12-06 is Sunday (0), 2026-12-07 is Monday (1)
    expect(isWeeklyOffDate('2026-12-06', '0')).toBe(true);
    expect(isWeeklyOffDate('2026-12-07', '0')).toBe(false);
    expect(isWeeklyOffDate('2026-12-07', '0,1')).toBe(true);
  });
});

describe('branding', () => {
  it('derives concise short names and formats <ShortName> AttendX labels', () => {
    expect(deriveTenantShortName('KUNCHUR IceCream')).toBe('KUNCHUR');
    expect(deriveTenantShortName('KUNCHUR IceCream', 'Kunchur IC')).toBe('Kunchur IC');
    expect(formatTenantAppName('KUNCHUR IceCream')).toBe('KUNCHUR AttendX');
    expect(formatTenantAppName('KUNCHUR IceCream', 'Kunchur')).toBe('Kunchur AttendX');
    expect(formatTenantAppName(null, null)).toBe('AttendX');
  });
});

describe('emp-code', () => {
  it('validates starting employee codes requiring trailing digits', () => {
    expect(isValidEmpCodeStart('EMP001')).toBe(true);
    expect(isValidEmpCodeStart('ACME-100')).toBe(true);
    expect(isValidEmpCodeStart('101')).toBe(true);
    expect(isValidEmpCodeStart('EMP')).toBe(false);
    expect(isValidEmpCodeStart('')).toBe(false);
  });

  it('auto-increments from configured starting code and respects existing/edited codes', () => {
    expect(computeNextEmpCode('EMP001', [])).toBe('EMP001');
    expect(computeNextEmpCode('EMP001', ['EMP001', 'EMP002'])).toBe('EMP003');
    // Admin edited EMP002 -> EMP005
    expect(computeNextEmpCode('EMP001', ['EMP001', 'EMP005'])).toBe('EMP006');
    // Custom prefix & padding
    expect(computeNextEmpCode('ACME-0010', [])).toBe('ACME-0010');
    expect(computeNextEmpCode('ACME-0010', ['ACME-0010', 'EMP001'])).toBe('ACME-0011');
    // Numeric-only codes ignore prefixed codes
    expect(computeNextEmpCode('101', ['EMP001', '101', '102'])).toBe('103');
    // Bumping start code above existing codes
    expect(computeNextEmpCode('EMP100', ['EMP001', 'EMP002'])).toBe('EMP100');
    // Preview sequence
    expect(previewEmpCodeSequence('STF-09', 3)).toEqual(['STF-09', 'STF-10', 'STF-11']);
  });
});

describe('bulk-employee', () => {
  it('normalizes 10-digit phones and derives last-6-digit temp PIN', () => {
    expect(normalizeTenDigitPhone('9876543210')).toBe('9876543210');
    expect(normalizeTenDigitPhone(9876543210)).toBe('9876543210');
    expect(normalizeTenDigitPhone('+91 98765-43210')).toBe('9876543210');
    expect(normalizeTenDigitPhone('09876543210')).toBe('9876543210');
    expect(normalizeTenDigitPhone('6123456789')).toBe('6123456789');
    expect(normalizeTenDigitPhone('1234567890')).toBeNull();
    expect(normalizeTenDigitPhone('5432109876')).toBeNull();
    expect(normalizeTenDigitPhone('0123456789')).toBeNull();
    expect(normalizeTenDigitPhone('9999999999')).toBeNull();
    expect(normalizeTenDigitPhone('12345')).toBeNull();
    expect(normalizeTenDigitPhone('9876543210123')).toBeNull();
    expect(deriveDefaultPinFromPhone('9876543210')).toBe('543210');
  });

  it('parses shift, location, and WFH cells cleanly', () => {
    const shifts = [{ id: 's1', name: 'General Shift' }];
    expect(parseShiftCell('', shifts)).toEqual({ ok: true, shiftId: null, label: 'No shift' });
    expect(parseShiftCell('<no-shift>', shifts)).toEqual({ ok: true, shiftId: null, label: 'No shift' });
    expect(parseShiftCell('general shift', shifts)).toEqual({
      ok: true,
      shiftId: 's1',
      label: 'General Shift',
    });
    expect(parseShiftCell('Night', shifts).ok).toBe(false);

    const locs = [
      { id: 'l1', name: 'Mumbai HQ' },
      { id: 'l2', name: 'Pune Hub' },
    ];
    expect(parseLocationsCell('<all location>', locs)).toMatchObject({
      ok: true,
      mode: 'all',
      locationIds: ['l1', 'l2'],
    });
    expect(parseLocationsCell('NONE', locs)).toMatchObject({
      ok: true,
      mode: 'none',
      locationIds: [],
    });
    expect(parseLocationsCell('mumbai hq, pune hub', locs)).toMatchObject({
      ok: true,
      mode: 'selected',
      locationIds: ['l1', 'l2'],
    });
    expect(parseLocationsCell('Delhi', locs).ok).toBe(false);

    expect(parseWfhCell('')).toEqual({ ok: true, value: 0 });
    expect(parseWfhCell('Yes')).toEqual({ ok: true, value: 1 });
    expect(parseWfhCell('maybe').ok).toBe(false);
  });
});

describe('punch verification controls & location formatting', () => {
  it('resolves 3-tier Superadmin -> Tenant Admin -> Employee GPS/Photo rules', () => {
    // Locked by Superadmin (defaults to always enabled even if stale flags exist)
    expect(
      resolveEmployeePunchRequirements(
        { sa_gps_control: 0, sa_photo_control: 0, gps_required: 0, photo_required: 0, emp_gps_override: 1 },
        { gps_required: 0, photo_required: 0 }
      )
    ).toEqual({
      gpsRequired: true,
      photoRequired: true,
      canAdminControlGps: false,
      canAdminControlPhoto: false,
      canPerEmployeeGps: false,
      canPerEmployeePhoto: false,
    });

    // Unlocked by Superadmin, global off, per-employee override off -> follows tenant
    expect(
      resolveEmployeePunchRequirements(
        { sa_gps_control: 1, sa_photo_control: 1, gps_required: 0, photo_required: 1, emp_gps_override: 0, emp_photo_override: 0 },
        { gps_required: 1, photo_required: 0 }
      )
    ).toMatchObject({ gpsRequired: false, photoRequired: true });

    // Unlocked by Superadmin + per-employee override on -> respects employee override or inherits tenant
    expect(
      resolveEmployeePunchRequirements(
        { sa_gps_control: 1, sa_photo_control: 1, gps_required: 1, photo_required: 1, emp_gps_override: 1, emp_photo_override: 1 },
        { gps_required: 0, photo_required: null }
      )
    ).toMatchObject({ gpsRequired: false, photoRequired: true });

    expect(
      resolveEmployeePunchRequirements(
        { sa_gps_control: 1, sa_photo_control: 1, gps_required: 0, photo_required: 0, emp_gps_override: 1, emp_photo_override: 1 },
        { gps_required: 1, photo_required: 0 }
      )
    ).toMatchObject({ gpsRequired: true, photoRequired: false });
  });

  it('formats no_gps and WFH punches cleanly', () => {
    expect(formatPunchLocationText({ flags: 'no_gps' })).toBe('GPS Disabled');
    expect(formatPunchLocationText({ flags: 'wfh,no_gps' })).toBe('WFH (GPS Disabled)');
    expect(formatPunchLocationText({ flags: 'wfh', lat: 19.076, lng: 72.8777 })).toBe(
      'WFH (19.07600, 72.87770)'
    );
  });
});

describe('office Wi-Fi static IP matching & formatting', () => {
  it('matches IPv4 exact, CIDR ranges, and IPv4-mapped IPv6 addresses', () => {
    expect(ipMatchesEntry('203.0.113.10', '203.0.113.10')).toBe(true);
    expect(ipMatchesEntry('::ffff:203.0.113.10', '203.0.113.10')).toBe(true);
    expect(ipMatchesEntry('203.0.113.12', '203.0.113.8/29')).toBe(true);
    expect(ipMatchesEntry('203.0.113.20', '203.0.113.8/29')).toBe(false);
    expect(ipMatchesEntry('203.0.113.10', '2001:db8::/64')).toBe(false);
  });

  it('matches IPv6 exact compressed/uncompressed and /64 CIDR prefixes', () => {
    expect(ipMatchesEntry('2001:0db8:0000:0000:0000:0000:0000:0001', '2001:db8::1')).toBe(true);
    expect(ipMatchesEntry('2001:db8:abcd:1234::99', '2001:db8:abcd:1234::/64')).toBe(true);
    expect(ipMatchesEntry('2001:db8:abcd:1235::1', '2001:db8:abcd:1234::/64')).toBe(false);
  });

  it('validates and normalizes static IP lists', () => {
    expect(splitStaticIps('203.0.113.10, 2001:db8::/64\n198.51.100.5')).toEqual([
      '203.0.113.10',
      '2001:db8::/64',
      '198.51.100.5',
    ]);
    expect(parseStaticIpsInput('  ')).toEqual({ ok: true, normalized: null, entries: [] });
    expect(parseStaticIpsInput('203.0.113.10, 2001:db8::/64, 203.0.113.10')).toEqual({
      ok: true,
      normalized: '203.0.113.10, 2001:db8::/64',
      entries: ['203.0.113.10', '2001:db8::/64'],
    });
    expect(parseStaticIpsInput('203.0.113.999, 2001:db8::/129')).toMatchObject({ ok: false });
  });

  it('finds matching active location by client IP and formats wifi_ip flag', () => {
    const locs: Location[] = [
      {
        id: 'loc-1',
        tenant_id: 't1',
        name: 'Inactive Office',
        lat: 19,
        lng: 72,
        radius_m: 100,
        active: 0,
        static_ips: '203.0.113.10',
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'loc-2',
        tenant_id: 't1',
        name: 'Bengaluru HQ',
        lat: 12.97,
        lng: 77.59,
        radius_m: 150,
        active: 1,
        static_ips: '198.51.100.1, 2001:db8:1::/64',
        created_at: '2026-01-01T00:00:00Z',
      },
    ];
    expect(findMatchingWifiLocation('203.0.113.10', locs)).toBeNull();
    expect(findMatchingWifiLocation('2001:db8:1::42', locs)?.id).toBe('loc-2');
    expect(isWifiIpPunchFlags('wifi_ip,late')).toBe(true);
    expect(formatPunchLocationText({ location_name: 'Bengaluru HQ', flags: 'wifi_ip' })).toBe(
      'Bengaluru HQ (Office Wi-Fi)'
    );
  });
});

describe('half-day / full-day attendance classification', () => {
  it('classifies Full Day, Half Day, Short, Open, and Missed Out accurately', () => {
    expect(
      classifyDailyAttendance({
        totalDurationMs: 8 * 3_600_000,
        hasOpenShift: false,
        isMissedOutOrPast: false,
        halfDayHours: 4,
        fullDayHours: 8,
      })
    ).toMatchObject({ classification: 'Full Day', credit: 1 });

    expect(
      classifyDailyAttendance({
        totalDurationMs: 5.5 * 3_600_000,
        hasOpenShift: false,
        isMissedOutOrPast: false,
        halfDayHours: 4,
        fullDayHours: 8,
      })
    ).toMatchObject({ classification: 'Half Day', credit: 0.5 });

    expect(
      classifyDailyAttendance({
        totalDurationMs: 2 * 3_600_000,
        hasOpenShift: false,
        isMissedOutOrPast: false,
        halfDayHours: 4,
        fullDayHours: 8,
      })
    ).toMatchObject({ classification: 'Short', credit: 0 });

    expect(
      classifyDailyAttendance({
        totalDurationMs: 0,
        hasOpenShift: true,
        isMissedOutOrPast: false,
        halfDayHours: 4,
        fullDayHours: 8,
      })
    ).toMatchObject({ classification: 'Open', credit: 0 });

    expect(
      classifyDailyAttendance({
        totalDurationMs: 0,
        hasOpenShift: true,
        isMissedOutOrPast: true,
        halfDayHours: 4,
        fullDayHours: 8,
      })
    ).toMatchObject({ classification: 'Missed Out', credit: 0 });
  });
});

describe('leave helpers', () => {
  it('excludes weekly off and mandatory holidays when calculating leave days', () => {
    // 2026-04-30 (Thu) to 2026-05-04 (Mon):
    // May 1 (Fri) = May Day mandatory holiday, May 3 (Sun) = weekly off ('0')
    // => 5 calendar days - 1 holiday - 1 weekly off = 3 chargeable leave days
    const res = calculateLeaveDays({
      fromDate: '2026-04-30',
      toDate: '2026-05-04',
      weeklyOffCsv: '0',
      mandatoryHolidays: [{ holiday_date: '2026-05-01', name: 'May Day / Labour Day' }],
    });
    expect(res).toEqual({
      ok: true,
      daysCount: 3,
      calendarDays: 5,
      weeklyOffExcluded: 1,
      holidayExcludedNames: ['May Day / Labour Day'],
      excludedNote: 'Excludes 1 weekly off, 1 mandatory holiday (May Day / Labour Day)',
    });
  });

  it('supports half-day leave on a single working day and rejects holidays-only ranges', () => {
    const half = calculateLeaveDays({
      fromDate: '2026-05-04',
      toDate: '2026-05-04',
      weeklyOffCsv: '0',
      mandatoryHolidays: [{ holiday_date: '2026-05-01', name: 'May Day / Labour Day' }],
      isHalfDay: true,
    });
    expect(half).toMatchObject({ ok: true, daysCount: 0.5, calendarDays: 1 });

    const onlyHoliday = calculateLeaveDays({
      fromDate: '2026-01-26',
      toDate: '2026-01-26',
      weeklyOffCsv: '0',
      mandatoryHolidays: [{ holiday_date: '2026-01-26', name: 'Republic Day' }],
    });
    expect(onlyHoliday.ok).toBe(false);
  });

  it('provides common mandatory holiday presets and checks date overlaps', () => {
    const presets = getCommonMandatoryHolidayPresets(2026);
    expect(presets.some((p) => p.date === '2026-01-26' && p.name.includes('Republic Day'))).toBe(
      true
    );
    expect(presets.some((p) => p.date === '2026-05-01' && p.name.includes('May Day'))).toBe(true);
    expect(presets.some((p) => p.date === '2026-09-14' && p.name.includes('Ganesh'))).toBe(true);
    expect(presets.some((p) => p.date === '2026-10-19' && p.name.includes('Ayudha Pooja'))).toBe(
      true
    );
    expect(presets.some((p) => p.date === '2026-11-08' && p.name.includes('Diwali'))).toBe(true);
    expect(datesOverlap('2026-05-01', '2026-05-03', '2026-05-03', '2026-05-05')).toBe(true);
    expect(datesOverlap('2026-05-01', '2026-05-02', '2026-05-03', '2026-05-05')).toBe(false);
    expect(roundLeaveDays(1.5 + 1.5 + 0.1 + 0.2)).toBe(3.3);
    expect(presets.find((p) => p.date === '2026-05-01')?.mandatory).toBe(true);
  });

  it('enforces before-day-start employee cancel, before-shift-start admin cancel, and expands working dates', () => {
    // Employee can cancel pending leave strictly before from_date begins in tenant tz (Asia/Kolkata +05:30)
    expect(
      canEmployeeCancelPendingLeave({
        fromDate: '2026-12-20',
        timeZone: 'Asia/Kolkata',
        nowIso: '2026-12-19T18:29:00.000Z', // 2026-12-19 23:59 IST
      })
    ).toBe(true);
    expect(
      canEmployeeCancelPendingLeave({
        fromDate: '2026-12-20',
        timeZone: 'Asia/Kolkata',
        nowIso: '2026-12-19T18:30:00.000Z', // 2026-12-20 00:00 IST
      })
    ).toBe(false);

    // Admin can cancel approved leave strictly before employee's shift start time
    expect(
      canAdminCancelApprovedLeave({
        fromDate: '2026-12-20',
        shiftStartTime: '09:30',
        timeZone: 'Asia/Kolkata',
        nowIso: '2026-12-20T03:59:00.000Z', // 09:29 IST
      }).canCancel
    ).toBe(true);
    expect(
      canAdminCancelApprovedLeave({
        fromDate: '2026-12-20',
        shiftStartTime: '09:30',
        timeZone: 'Asia/Kolkata',
        nowIso: '2026-12-20T04:00:00.000Z', // 09:30 IST
      }).canCancel
    ).toBe(false);

    expect(
      expandApprovedLeaveWorkingDates({
        fromDate: '2026-04-30',
        toDate: '2026-05-04',
        weeklyOffCsv: '0',
        holidayDates: new Set(['2026-05-01']),
      })
    ).toEqual(['2026-04-30', '2026-05-02', '2026-05-04']);
  });
});

describe('profile date helpers (DOB DD-MM / DD-MM-YYYY and DOJ)', () => {
  it('normalizes DD-MM, DD-MM-YYYY, and YYYY-MM-DD dates of birth and rejects invalid dates', () => {
    expect(normalizeDateOfBirthInput('14-05')).toBe('--05-14');
    expect(normalizeDateOfBirthInput('14/05')).toBe('--05-14');
    expect(normalizeDateOfBirthInput('29-02')).toBe('--02-29');
    expect(normalizeDateOfBirthInput('14-05-1995')).toBe('1995-05-14');
    expect(normalizeDateOfBirthInput('1995-05-14')).toBe('1995-05-14');
    expect(normalizeDateOfBirthInput('31-02')).toBeNull();
    expect(normalizeDateOfBirthInput('31-04-1995')).toBeNull();
    expect(normalizeDateOfBirthInput('not-a-date')).toBeNull();
  });

  it('formats stored DOB and matches birthdays for both full and yearless dates', () => {
    expect(formatDobDisplay('1995-05-14')).toBe('14-05-1995');
    expect(formatDobDisplay('--05-14')).toBe('14-05');

    expect(isBirthdayOnDate('--05-14', '2026-05-14')).toBe(true);
    expect(isBirthdayOnDate('--05-14', '2026-05-15')).toBe(false);
    expect(isBirthdayOnDate('1995-05-14', '2026-05-14')).toBe(true);
    expect(isBirthdayOnDate('--02-29', '2026-02-28')).toBe(true);
    expect(isBirthdayOnDate('--02-29', '2024-02-29')).toBe(true);
  });

  it('normalizes DOJ inputs cleanly', () => {
    expect(normalizeDateInput('01-04-2024')).toBe('2024-04-01');
    expect(normalizeDateInput('2024-04-01')).toBe('2024-04-01');
    expect(normalizeDateInput('31-02-2024')).toBeNull();
  });

  it('strictly validates and normalizes email addresses', () => {
    expect(normalizeEmailInput('  User.Name+tag@Example.COM ')).toBe('user.name+tag@example.com');
    expect(isValidEmail('alice@company.co.in')).toBe(true);
    expect(isValidEmail('alice@localhost')).toBe(false);
    expect(isValidEmail('alice@domain.c')).toBe(false);
    expect(isValidEmail('alice@domain.123')).toBe(false);
    expect(isValidEmail('alice..bob@gmail.com')).toBe(false);
    expect(isValidEmail('.alice@gmail.com')).toBe(false);
    expect(isValidEmail('alice@-gmail.com')).toBe(false);
    expect(isValidEmail('alice bob@gmail.com')).toBe(false);
    expect(isValidEmail('not-an-email')).toBe(false);
  });
});
