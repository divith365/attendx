'use client';

import { Home, MapPin, MapPinOff, Wifi } from 'lucide-react';
import {
  formatPunchLocationText,
  isNoGpsPunchFlags,
  isWfhPunchFlags,
  isWifiIpPunchFlags,
} from '@attendance/shared';

interface PunchLocationInfo {
  location_name?: string | null;
  flags?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export function PunchLocationBadge({
  punch,
  prefix,
  compact = false,
}: {
  punch?: PunchLocationInfo | null;
  prefix?: string;
  compact?: boolean;
}) {
  if (!punch) {
    return <span className="text-slate-400">{prefix ? `${prefix}—` : '—'}</span>;
  }

  const isWfh = isWfhPunchFlags(punch.flags);
  const noGps = isNoGpsPunchFlags(punch.flags);
  const isWifiIp = isWifiIpPunchFlags(punch.flags);
  const hasCoords =
    typeof punch.lat === 'number' &&
    typeof punch.lng === 'number' &&
    Number.isFinite(punch.lat) &&
    Number.isFinite(punch.lng);
  const label = formatPunchLocationText(punch);

  if (!isWfh) {
    if (noGps && !punch.location_name) {
      return (
        <span className="inline-flex items-center gap-1">
          {prefix && <span className="text-slate-500">{prefix}</span>}
          <span className="inline-flex items-center gap-0.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
            <MapPinOff className="h-2.5 w-2.5" />
            GPS Disabled
          </span>
        </span>
      );
    }
    if (isWifiIp && punch.location_name) {
      return (
        <span className="inline-flex flex-wrap items-center gap-1">
          {prefix && <span className="text-slate-500">{prefix}</span>}
          <span>{punch.location_name}</span>
          <span className="inline-flex items-center gap-0.5 rounded-full bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-700">
            <Wifi className="h-2.5 w-2.5" />
            Office Wi-Fi
          </span>
        </span>
      );
    }
    return (
      <span>
        {prefix}
        {label}
      </span>
    );
  }

  const mapsHref = hasCoords
    ? `https://maps.google.com/?q=${punch.lat},${punch.lng}`
    : null;

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {prefix && <span className="text-slate-500">{prefix}</span>}
      <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
        <Home className="h-2.5 w-2.5" />
        WFH
      </span>
      {mapsHref ? (
        <a
          href={mapsHref}
          target="_blank"
          rel="noreferrer"
          title="Open captured remote GPS location on Google Maps"
          className="inline-flex items-center gap-0.5 text-[11px] font-medium text-blue-600 hover:underline"
        >
          <MapPin className="h-2.5 w-2.5" />
          {compact
            ? `${punch.lat!.toFixed(4)}, ${punch.lng!.toFixed(4)}`
            : `${punch.lat!.toFixed(5)}, ${punch.lng!.toFixed(5)}`}
        </a>
      ) : (
        <span className="text-[11px] text-slate-600">{label}</span>
      )}
    </span>
  );
}
