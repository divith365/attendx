import { describe, expect, it } from 'vitest';
import {
  checkGeofence,
  computeFaceQualityScore,
  computeNextEmpCode,
  deriveDefaultPinFromPhone,
  deriveTenantShortName,
  euclideanDistance,
  evaluatePunchInShift,
  evaluatePunchOutShift,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY12Hr,
  formatDurationMs,
  formatMonthLabel,
  formatPunchLocationText,
  formatTenantAppName,
  formatTime12Hour,
  getLocalParts,
  haversineDistanceMeters,
  isValidEmpCodeStart,
  isWeeklyOffDate,
  localDateTimeToUtcIso,
  MIN_REGISTRATION_QUALITY_SCORE,
  normalizeTenDigitPhone,
  pairAttendanceSessions,
  parseLocationsCell,
  parseShiftCell,
  parseWeeklyOffDays,
  parseWfhCell,
  previewEmpCodeSequence,
  recommendMatchThreshold,
  resolveEmployeePunchRequirements,
  scoreBucketLabel,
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

  it('evaluates punch-in earliest, on-time, and late', () => {
    // 08:20 IST -> too early
    const tooEarly = localDateTimeToUtcIso('2026-12-06', '08:20', 'Asia/Kolkata');
    expect(evaluatePunchInShift(tooEarly, dayShift, 'Asia/Kolkata').allowed).toBe(false);

    // 09:40 IST -> on time (grace 15m -> 09:45)
    const onTime = localDateTimeToUtcIso('2026-12-06', '09:40', 'Asia/Kolkata');
    const onTimeRes = evaluatePunchInShift(onTime, dayShift, 'Asia/Kolkata');
    expect(onTimeRes.allowed).toBe(true);
    expect(onTimeRes.late).toBe(false);

    // 09:50 IST -> late
    const late = localDateTimeToUtcIso('2026-12-06', '09:50', 'Asia/Kolkata');
    const lateRes = evaluatePunchInShift(late, dayShift, 'Asia/Kolkata');
    expect(lateRes.allowed).toBe(true);
    expect(lateRes.late).toBe(true);
  });

  it('evaluates punch-out window', () => {
    const openIn = localDateTimeToUtcIso('2026-12-06', '09:30', 'Asia/Kolkata');
    // 14:00 IST -> before 16:30 punch out start
    const earlyOut = localDateTimeToUtcIso('2026-12-06', '14:00', 'Asia/Kolkata');
    expect(evaluatePunchOutShift(earlyOut, openIn, dayShift, 'Asia/Kolkata').allowed).toBe(false);

    // 18:35 IST -> inside window
    const validOut = localDateTimeToUtcIso('2026-12-06', '18:35', 'Asia/Kolkata');
    expect(evaluatePunchOutShift(validOut, openIn, dayShift, 'Asia/Kolkata').allowed).toBe(true);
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
