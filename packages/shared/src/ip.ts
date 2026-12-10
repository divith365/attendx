import type { Location } from './types.js';

type ParsedIp =
  | { version: 4; value: bigint }
  | { version: 6; value: bigint };

function stripZoneAndBrackets(raw: string): string {
  let s = raw.trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
  }
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) {
    s = s.slice(0, zoneIdx);
  }
  return s;
}

export function parseIpv4ToBigInt(ip: string): bigint | null {
  const s = stripZoneAndBrackets(ip);
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let result = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    result = (result << 8n) | BigInt(n);
  }
  return result;
}

export function parseIpv6ToBigInt(ip: string): bigint | null {
  const s = stripZoneAndBrackets(ip).toLowerCase();
  if (!s || !s.includes(':')) return null;

  const doubleColonParts = s.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string, allowEmbeddedIpv4: boolean): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (!allowEmbeddedIpv4 || i !== tokens.length - 1) return null;
        const v4 = parseIpv4ToBigInt(tok);
        if (v4 === null) return null;
        groups.push(Number((v4 >> 16n) & 0xffffn));
        groups.push(Number(v4 & 0xffffn));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        groups.push(parseInt(tok, 16));
      }
    }
    return groups;
  };

  let allGroups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseSide(doubleColonParts[0], false);
    const right = parseSide(doubleColonParts[1], true);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    allGroups = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const groups = parseSide(s, true);
    if (!groups || groups.length !== 8) return null;
    allGroups = groups;
  }

  let result = 0n;
  for (const g of allGroups) {
    result = (result << 16n) | BigInt(g);
  }
  return result;
}

export function parseIpAddress(raw: string): ParsedIp | null {
  const v4 = parseIpv4ToBigInt(raw);
  if (v4 !== null) return { version: 4, value: v4 };
  const v6 = parseIpv6ToBigInt(raw);
  if (v6 !== null) {
    // Normalize IPv4-mapped IPv6 (::ffff:a.b.c.d) to IPv4 for matching
    const mappedPrefix = 0xffffn << 32n;
    if ((v6 >> 32n) === 0xffffn && (v6 & 0xffffffffn) === (v6 ^ mappedPrefix)) {
      return { version: 4, value: v6 & 0xffffffffn };
    }
    return { version: 6, value: v6 };
  }
  return null;
}

interface ParsedCidr {
  version: 4 | 6;
  network: bigint;
  mask: bigint;
}

export function parseIpOrCidr(rawEntry: string): ParsedCidr | null {
  const trimmed = rawEntry.trim();
  if (!trimmed) return null;
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx === -1) {
    const parsed = parseIpAddress(trimmed);
    if (!parsed) return null;
    const bits = parsed.version === 4 ? 32 : 128;
    const mask = (1n << BigInt(bits)) - 1n;
    return { version: parsed.version, network: parsed.value, mask };
  }

  const ipPart = trimmed.slice(0, slashIdx);
  const prefixPart = trimmed.slice(slashIdx + 1);
  if (!/^\d{1,3}$/.test(prefixPart)) return null;
  const parsed = parseIpAddress(ipPart);
  if (!parsed) return null;

  const totalBits = parsed.version === 4 ? 32 : 128;
  const prefixLen = Number(prefixPart);
  if (prefixLen < 0 || prefixLen > totalBits) return null;

  const hostBits = BigInt(totalBits - prefixLen);
  const allOnes = (1n << BigInt(totalBits)) - 1n;
  const mask = prefixLen === 0 ? 0n : (allOnes << hostBits) & allOnes;
  return {
    version: parsed.version,
    network: parsed.value & mask,
    mask,
  };
}

export function isValidIpOrCidr(entry: string): boolean {
  return parseIpOrCidr(entry) !== null;
}

export function splitStaticIps(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[,\s;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseStaticIpsInput(
  raw: string | null | undefined
):
  | { ok: true; normalized: string | null; entries: string[] }
  | { ok: false; error: string } {
  const entries = Array.from(new Set(splitStaticIps(raw)));
  if (entries.length === 0) {
    return { ok: true, normalized: null, entries: [] };
  }
  if (entries.length > 20) {
    return { ok: false, error: 'Maximum 20 static IP/CIDR entries allowed per location' };
  }
  for (const entry of entries) {
    if (!isValidIpOrCidr(entry)) {
      return {
        ok: false,
        error: `Invalid IPv4/IPv6 or CIDR entry: "${entry}"`,
      };
    }
  }
  return {
    ok: true,
    normalized: entries.join(', '),
    entries,
  };
}

export function ipMatchesEntry(clientIp: string, entry: string): boolean {
  const client = parseIpAddress(clientIp);
  const cidr = parseIpOrCidr(entry);
  if (!client || !cidr || client.version !== cidr.version) {
    return false;
  }
  return (client.value & cidr.mask) === cidr.network;
}

export function findMatchingWifiLocation(
  clientIp: string | null | undefined,
  locations: Location[]
): Location | null {
  if (!clientIp) return null;
  const parsedClient = parseIpAddress(clientIp);
  if (!parsedClient) return null;

  for (const loc of locations) {
    if (loc.active !== 1 || !loc.static_ips) continue;
    const entries = splitStaticIps(loc.static_ips);
    for (const entry of entries) {
      if (ipMatchesEntry(clientIp, entry)) {
        return loc;
      }
    }
  }
  return null;
}
