import type { Location } from './types.js';

const EARTH_RADIUS_M = 6_371_000;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Computes great-circle distance in metres using the Haversine formula.
 */
export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_M * c * 100) / 100;
}

export interface GeofenceMatch {
  inside: boolean;
  location: Location | null;
  distance_m: number | null;
}

/**
 * Evaluates all active allowed locations and returns the nearest match.
 */
export function checkGeofence(
  lat: number,
  lng: number,
  locations: Location[]
): GeofenceMatch {
  const active = locations.filter((l) => l.active === 1);
  if (active.length === 0) {
    return { inside: false, location: null, distance_m: null };
  }

  let bestInside: { location: Location; distance_m: number } | null = null;
  let nearestOverall: { location: Location; distance_m: number } | null = null;

  for (const loc of active) {
    const dist = haversineDistanceMeters(lat, lng, loc.lat, loc.lng);
    if (!nearestOverall || dist < nearestOverall.distance_m) {
      nearestOverall = { location: loc, distance_m: dist };
    }
    if (dist <= loc.radius_m) {
      if (!bestInside || dist < bestInside.distance_m) {
        bestInside = { location: loc, distance_m: dist };
      }
    }
  }

  if (bestInside) {
    return {
      inside: true,
      location: bestInside.location,
      distance_m: bestInside.distance_m,
    };
  }

  return {
    inside: false,
    location: nearestOverall?.location ?? null,
    distance_m: nearestOverall?.distance_m ?? null,
  };
}

export function hasPunchFlag(flags: string | null | undefined, flag: string): boolean {
  return (flags ?? '')
    .split(',')
    .map((f) => f.trim())
    .includes(flag);
}

export function isWfhPunchFlags(flags?: string | null): boolean {
  return hasPunchFlag(flags, 'wfh');
}

export function isNoGpsPunchFlags(flags?: string | null): boolean {
  return hasPunchFlag(flags, 'no_gps');
}

export function isNoPhotoPunchFlags(flags?: string | null): boolean {
  return hasPunchFlag(flags, 'no_photo');
}

export function isWifiIpPunchFlags(flags?: string | null): boolean {
  return hasPunchFlag(flags, 'wifi_ip');
}

export function formatPunchLocationText(punch?: {
  location_name?: string | null;
  flags?: string | null;
  lat?: number | null;
  lng?: number | null;
} | null): string {
  if (!punch) return '—';
  const isWfh = isWfhPunchFlags(punch.flags);
  const noGps = isNoGpsPunchFlags(punch.flags);
  const isWifiIp = isWifiIpPunchFlags(punch.flags);
  if (punch.location_name) {
    if (isWfh) return `${punch.location_name} (WFH)`;
    if (isWifiIp) return `${punch.location_name} (Office Wi-Fi)`;
    return punch.location_name;
  }
  if (isWfh) {
    if (
      typeof punch.lat === 'number' &&
      typeof punch.lng === 'number' &&
      Number.isFinite(punch.lat) &&
      Number.isFinite(punch.lng)
    ) {
      return `WFH (${punch.lat.toFixed(5)}, ${punch.lng.toFixed(5)})`;
    }
    return noGps ? 'WFH (GPS Disabled)' : 'WFH';
  }
  if (noGps) {
    return 'GPS Disabled';
  }
  return '—';
}

export interface EffectivePunchRequirements {
  gpsRequired: boolean;
  photoRequired: boolean;
  canAdminControlGps: boolean;
  canAdminControlPhoto: boolean;
  canPerEmployeeGps: boolean;
  canPerEmployeePhoto: boolean;
}

/**
 * Resolves effective GPS and Photo enforcement from the 3-tier hierarchy:
 * Superadmin tenant unlock -> Tenant Admin global & override settings -> Employee override.
 */
export function resolveEmployeePunchRequirements(
  settings: {
    sa_gps_control?: number | null;
    sa_photo_control?: number | null;
    gps_required?: number | null;
    photo_required?: number | null;
    emp_gps_override?: number | null;
    emp_photo_override?: number | null;
  },
  employee?: {
    gps_required?: number | null;
    photo_required?: number | null;
  } | null
): EffectivePunchRequirements {
  const canAdminControlGps = settings.sa_gps_control === 1;
  const canAdminControlPhoto = settings.sa_photo_control === 1;
  const canPerEmployeeGps = canAdminControlGps && settings.emp_gps_override === 1;
  const canPerEmployeePhoto = canAdminControlPhoto && settings.emp_photo_override === 1;

  let gpsRequired = true;
  if (canAdminControlGps) {
    if (
      canPerEmployeeGps &&
      employee &&
      (employee.gps_required === 0 || employee.gps_required === 1)
    ) {
      gpsRequired = employee.gps_required === 1;
    } else {
      gpsRequired = settings.gps_required !== 0;
    }
  }

  let photoRequired = true;
  if (canAdminControlPhoto) {
    if (
      canPerEmployeePhoto &&
      employee &&
      (employee.photo_required === 0 || employee.photo_required === 1)
    ) {
      photoRequired = employee.photo_required === 1;
    } else {
      photoRequired = settings.photo_required !== 0;
    }
  }

  return {
    gpsRequired,
    photoRequired,
    canAdminControlGps,
    canAdminControlPhoto,
    canPerEmployeeGps,
    canPerEmployeePhoto,
  };
}


