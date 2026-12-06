'use client';

import { useState } from 'react';
import { Crosshair, MapPin, Plus, Trash2 } from 'lucide-react';
import type { Location } from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';

export function LocationsTab({
  locations,
  onReload,
}: {
  locations: Location[];
  onReload: () => Promise<void>;
}) {
  const [form, setForm] = useState({ name: '', lat: '', lng: '', radius_m: '150' });
  const [error, setError] = useState<string | null>(null);

  const useCurrentPosition = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setForm((f) => ({
          ...f,
          lat: pos.coords.latitude.toFixed(6),
          lng: pos.coords.longitude.toFixed(6),
        }));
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
        }),
      });
      setForm({ name: '', lat: '', lng: '', radius_m: '150' });
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save location');
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Delete this geofence location?')) return;
    await apiRequest(`/api/admin/locations/${id}`, { method: 'DELETE' });
    await onReload();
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
            onClick={useCurrentPosition}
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
        {locations.map((loc) => (
          <div
            key={loc.id}
            className="flex items-start justify-between rounded-2xl bg-white p-4 shadow-sm"
          >
            <div>
              <div className="flex items-center gap-1.5 font-bold text-slate-900">
                <MapPin className="h-4 w-4 text-emerald-600" />
                {loc.name}
              </div>
              <p className="mt-1 font-mono text-xs text-slate-500">
                {loc.lat.toFixed(6)}, {loc.lng.toFixed(6)}
              </p>
              <p className="mt-1 text-xs font-semibold text-blue-600">
                Radius: {loc.radius_m} m
              </p>
            </div>
            <button
              onClick={() => handleDelete(loc.id)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
              title="Delete"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
