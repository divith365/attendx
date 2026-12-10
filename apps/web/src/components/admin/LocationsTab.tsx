'use client';

import { useEffect, useState } from 'react';
import { Crosshair, MapPin, Pencil, Plus, RefreshCw, Trash2, Wifi, X } from 'lucide-react';
import { splitStaticIps, type Location } from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';

interface LocationFormState {
  name: string;
  lat: string;
  lng: string;
  radius_m: string;
  static_ips: string;
}

function appendIpToInput(current: string, ip: string): string {
  const existing = splitStaticIps(current);
  if (existing.includes(ip)) return current;
  return [...existing, ip].join(', ');
}

export function LocationsTab({
  locations,
  saWifiIpControl = false,
  onReload,
}: {
  locations: Location[];
  saWifiIpControl?: boolean;
  onReload: () => Promise<void>;
}) {
  const [form, setForm] = useState<LocationFormState>({
    name: '',
    lat: '',
    lng: '',
    radius_m: '150',
    static_ips: '',
  });
  const [editingLoc, setEditingLoc] = useState<Location | null>(null);
  const [editForm, setEditForm] = useState<LocationFormState>({
    name: '',
    lat: '',
    lng: '',
    radius_m: '150',
    static_ips: '',
  });
  const [detectedIp, setDetectedIp] = useState<string | null>(null);
  const [detectingIp, setDetectingIp] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchCurrentIp = async () => {
    setDetectingIp(true);
    try {
      const res = await apiRequest<{ ip: string | null }>('/api/admin/my-ip');
      setDetectedIp(res.ip ?? null);
    } catch {
      setDetectedIp(null);
    } finally {
      setDetectingIp(false);
    }
  };

  useEffect(() => {
    if (saWifiIpControl) {
      void fetchCurrentIp();
    } else {
      setDetectedIp(null);
    }
  }, [saWifiIpControl]);

  const useCurrentPosition = (target: 'create' | 'edit') => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: pos.coords.latitude.toFixed(6),
          lng: pos.coords.longitude.toFixed(6),
        };
        if (target === 'edit') {
          setEditForm((f) => ({ ...f, ...coords }));
        } else {
          setForm((f) => ({ ...f, ...coords }));
        }
      },
      (err) => setError(err.message),
      { enableHighAccuracy: true }
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/locations', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name,
          lat: Number(form.lat),
          lng: Number(form.lng),
          radius_m: Number(form.radius_m),
          ...(saWifiIpControl ? { static_ips: form.static_ips.trim() || null } : {}),
        }),
      });
      setForm({ name: '', lat: '', lng: '', radius_m: '150', static_ips: '' });
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save location');
    }
  };

  const openEditModal = (loc: Location) => {
    setError(null);
    setEditingLoc(loc);
    setEditForm({
      name: loc.name,
      lat: String(loc.lat),
      lng: String(loc.lng),
      radius_m: String(loc.radius_m),
      static_ips: loc.static_ips ?? '',
    });
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLoc) return;
    setError(null);
    setSavingEdit(true);
    try {
      await apiRequest(`/api/admin/locations/${editingLoc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editForm.name,
          lat: Number(editForm.lat),
          lng: Number(editForm.lng),
          radius_m: Number(editForm.radius_m),
          ...(saWifiIpControl ? { static_ips: editForm.static_ips.trim() || null } : {}),
        }),
      });
      setEditingLoc(null);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update location');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Delete this geofence location?')) return;
    await apiRequest(`/api/admin/locations/${id}`, { method: 'DELETE' });
    await onReload();
  };

  const renderWifiIpField = (
    value: string,
    onChange: (next: string) => void
  ) => {
    if (!saWifiIpControl) return null;
    return (
      <div className="rounded-xl border border-teal-100 bg-teal-50/50 p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-900">
            <Wifi className="h-3.5 w-3.5 text-teal-600" />
            <span>Office Wi-Fi Static IP(s) — Optional Fallback</span>
          </div>
          <div className="flex items-center gap-1.5">
            {detectedIp ? (
              <button
                type="button"
                onClick={() => onChange(appendIpToInput(value, detectedIp))}
                className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700"
              >
                Use Current IP ({detectedIp})
              </button>
            ) : (
              <span className="text-[11px] text-slate-500">
                {detectingIp ? 'Detecting IP…' : 'IP auto-detect unavailable'}
              </span>
            )}
            <button
              type="button"
              onClick={() => void fetchCurrentIp()}
              disabled={detectingIp}
              title="Refresh detected IP"
              className="rounded-lg border border-teal-200 bg-white p-1 text-teal-700 hover:bg-teal-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${detectingIp ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
        <input
          placeholder="e.g. 203.0.113.10 or 2001:db8::/64 (comma-separated IPv4, IPv6, or CIDR)"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs"
        />
        <p className="text-[11px] text-slate-600">
          When employees punch indoors without GPS lock, connecting to this office Wi-Fi public IP
          accepts the punch for this site. Supports both IPv4 &amp; IPv6 (or CIDR ranges like{' '}
          <code>/64</code>).
        </p>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <form onSubmit={handleCreate} className="space-y-3 rounded-2xl bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">Add Geofence Site</h3>
          <button
            type="button"
            onClick={() => useCurrentPosition('create')}
            className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Crosshair className="h-3.5 w-3.5 text-blue-600" /> Use Current GPS Position
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <input
            required
            placeholder="Site Name (e.g. Mumbai HQ)"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
          />
          <input
            required
            type="number"
            step="any"
            placeholder="Latitude"
            value={form.lat}
            onChange={(e) => setForm({ ...form, lat: e.target.value })}
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
          />
          <input
            required
            type="number"
            step="any"
            placeholder="Longitude"
            value={form.lng}
            onChange={(e) => setForm({ ...form, lng: e.target.value })}
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
          />
          <input
            required
            type="number"
            placeholder="Radius (metres)"
            value={form.radius_m}
            onChange={(e) => setForm({ ...form, radius_m: e.target.value })}
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
          />
        </div>

        {renderWifiIpField(form.static_ips, (next) =>
          setForm({ ...form, static_ips: next })
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Plus className="h-4 w-4" /> Add Location
          </button>
        </div>
      </form>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {locations.map((loc) => {
          const wifiIps = splitStaticIps(loc.static_ips);
          return (
            <div
              key={loc.id}
              className="flex items-start justify-between rounded-2xl bg-white p-4 shadow-sm"
            >
              <div className="min-w-0 flex-1 pr-2">
                <div className="flex items-center gap-1.5 font-bold text-slate-900">
                  <MapPin className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span className="truncate">{loc.name}</span>
                </div>
                <p className="mt-1 font-mono text-xs text-slate-500">
                  {loc.lat.toFixed(6)}, {loc.lng.toFixed(6)}
                </p>
                <p className="mt-1 text-xs font-semibold text-blue-600">
                  Radius: {loc.radius_m} m
                </p>
                {wifiIps.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-700">
                      <Wifi className="h-2.5 w-2.5" />
                      Wi-Fi IP ({wifiIps.length})
                    </span>
                    <span className="truncate font-mono text-[10px] text-slate-500">
                      {wifiIps.join(', ')}
                    </span>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => openEditModal(loc)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-600"
                  title="Edit Location"
                >
                  <Pencil className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(loc.id)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                  title="Delete"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {editingLoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleUpdate}
            className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-5 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Edit Location — {editingLoc.name}
              </h3>
              <button
                type="button"
                onClick={() => setEditingLoc(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">Site Name</label>
                <input
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Latitude</label>
                <input
                  required
                  type="number"
                  step="any"
                  value={editForm.lat}
                  onChange={(e) => setEditForm({ ...editForm, lat: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Longitude</label>
                <input
                  required
                  type="number"
                  step="any"
                  value={editForm.lng}
                  onChange={(e) => setEditForm({ ...editForm, lng: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Radius (metres)
                </label>
                <input
                  required
                  type="number"
                  value={editForm.radius_m}
                  onChange={(e) => setEditForm({ ...editForm, radius_m: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => useCurrentPosition('edit')}
                  className="flex w-full items-center justify-center gap-1 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Crosshair className="h-3.5 w-3.5 text-blue-600" /> Use Current GPS
                </button>
              </div>
            </div>

            {renderWifiIpField(editForm.static_ips, (next) =>
              setEditForm({ ...editForm, static_ips: next })
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingLoc(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {savingEdit ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
