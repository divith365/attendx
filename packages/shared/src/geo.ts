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

export function isWfhPunchFlags(flags?: string | null): boolean {
  return (flags ?? '')
    .split(',')
    .map((f) => f.trim())
    .includes('wfh');
}

export function formatPunchLocationText(punch?: {
  location_name?: string | null;
  flags?: string | null;
  lat?: number | null;
  lng?: number | null;
} | null): string {
  if (!punch) return '—';
  const isWfh = isWfhPunchFlags(punch.flags);
  if (punch.location_name) {
    return isWfh ? `${punch.location_name} (WFH)` : punch.location_name;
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
    return 'WFH';
  }
  return '—';
}

