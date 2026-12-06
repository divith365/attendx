'use client';

import { useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { parseWeeklyOffDays, type Shift, type TenantSettings } from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';

const WEEKDAY_OPTIONS = [
  { value: 0, label: 'Sun' },
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
];

export function ShiftsSettingsTab({
  shifts,
  settings,
  onReload,
}: {
  shifts: Shift[];
  settings: TenantSettings;
  onReload: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const [rules, setRules] = useState({
    match_threshold: String(settings.match_threshold),
    min_gps_accuracy_m: String(settings.min_gps_accuracy_m),
    liveness_required: settings.liveness_required === 1,
    selfie_retention_days: String(settings.selfie_retention_days),
    one_punch_per_day: settings.one_punch_per_day !== 0,
    weekly_off_days: parseWeeklyOffDays(settings.weekly_off_days),
  });

  const [shiftForm, setShiftForm] = useState({
    name: '',
    start_time: '09:30',
    end_time: '18:30',
    earliest_in_min: '60',
    grace_late_min: '15',
    punch_out_window_min: '120',
    timeout_hours: '12',
    timeout_action: 'flag' as 'flag' | 'auto_close',
  });

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMsg(null);
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          match_threshold: Number(rules.match_threshold),
          min_gps_accuracy_m: Number(rules.min_gps_accuracy_m),
          liveness_required: rules.liveness_required ? 1 : 0,
          selfie_retention_days: Number(rules.selfie_retention_days),
          one_punch_per_day: rules.one_punch_per_day ? 1 : 0,
          weekly_off_days: rules.weekly_off_days.join(','),
        }),
      });
      setSavedMsg('Attendance rules updated.');
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save rules');
    }
  };

  const handleCreateShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/shifts', {
        method: 'POST',
        body: JSON.stringify({
          name: shiftForm.name,
          start_time: shiftForm.start_time,
          end_time: shiftForm.end_time,
          earliest_in_min: Number(shiftForm.earliest_in_min),
          grace_late_min: Number(shiftForm.grace_late_min),
          punch_out_window_min: Number(shiftForm.punch_out_window_min),
          timeout_hours: Number(shiftForm.timeout_hours),
          timeout_action: shiftForm.timeout_action,
        }),
      });
      setShiftForm({
        name: '',
        start_time: '09:30',
        end_time: '18:30',
        earliest_in_min: '60',
        grace_late_min: '15',
        punch_out_window_min: '120',
        timeout_hours: '12',
        timeout_action: 'flag',
      });
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create shift');
    }
  };

  const handleDeleteShift = async (id: string) => {
    if (!window.confirm('Delete this shift?')) return;
    await apiRequest(`/api/admin/shifts/${id}`, { method: 'DELETE' });
    await onReload();
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {savedMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          {savedMsg}
        </div>
      )}

      <form onSubmit={handleSaveRules} className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
        <h3 className="text-sm font-bold text-slate-900">Tenant Verification Rules</h3>
        <div className="grid gap-4 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              Face Match Threshold (distance &le;)
            </label>
            <input
              type="number"
              step="0.01"
              min="0.1"
              max="1.2"
              value={rules.match_threshold}
              onChange={(e) => setRules({ ...rules, match_threshold: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              Min GPS Accuracy (m)
            </label>
            <input
              type="number"
              min="5"
              max="5000"
              value={rules.min_gps_accuracy_m}
              onChange={(e) => setRules({ ...rules, min_gps_accuracy_m: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              Selfie Retention (days)
            </label>
            <input
              type="number"
              min="1"
              max="3650"
              value={rules.selfie_retention_days}
              onChange={(e) => setRules({ ...rules, selfie_retention_days: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              Liveness Check Mode
            </label>
            <select
              value={rules.liveness_required ? 'full' : 'fast'}
              onChange={(e) =>
                setRules({ ...rules, liveness_required: e.target.value === 'full' })
              }
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
            >
              <option value="full">Full Liveness (Blink / Head Turn)</option>
              <option value="fast">Fast Punch (Skip Liveness &mdash; Faster IN/OUT)</option>
            </select>
            <p className="mt-1 text-[11px] text-slate-500">
              Fast Punch skips the blink/head-turn check for quickest clock-in/out while keeping
              GPS, selfie &amp; face match active.
            </p>
          </div>
          <div className="flex flex-col justify-end gap-2 pb-1">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                checked={rules.one_punch_per_day}
                onChange={(e) => setRules({ ...rules, one_punch_per_day: e.target.checked })}
              />
              Allow only 1 IN/OUT per day
            </label>
          </div>
        </div>

        <div className="border-t border-slate-100 pt-3">
          <label className="mb-1.5 block text-xs font-semibold text-slate-600">
            Weekly Off Days (Non-Working Days)
          </label>
          <div className="flex flex-wrap gap-2">
            {WEEKDAY_OPTIONS.map((d) => {
              const active = rules.weekly_off_days.includes(d.value);
              return (
                <button
                  key={d.value}
                  type="button"
                  onClick={() =>
                    setRules((prev) => ({
                      ...prev,
                      weekly_off_days: active
                        ? prev.weekly_off_days.filter((v) => v !== d.value)
                        : [...prev.weekly_off_days, d.value].sort((a, b) => a - b),
                    }))
                  }
                  className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {d.label}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            Employees who don&apos;t punch on weekly off days are not counted as absent. Punches
            made on weekly off days are allowed and tagged <strong>weekly_off</strong> for OT review.
          </p>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Save className="h-4 w-4" /> Save Rules
          </button>
        </div>
      </form>

      <form onSubmit={handleCreateShift} className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
        <h3 className="text-sm font-bold text-slate-900">Create Shift</h3>
        <div className="grid gap-3 sm:grid-cols-4">
          <input
            required
            placeholder="Shift Name (e.g. Day Shift)"
            value={shiftForm.name}
            onChange={(e) => setShiftForm({ ...shiftForm, name: e.target.value })}
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
          />
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">
              Start Time (Local)
            </label>
            <input
              type="time"
              required
              value={shiftForm.start_time}
              onChange={(e) => setShiftForm({ ...shiftForm, start_time: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">
              End Time (Local)
            </label>
            <input
              type="time"
              required
              value={shiftForm.end_time}
              onChange={(e) => setShiftForm({ ...shiftForm, end_time: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">
              Timeout Action
            </label>
            <select
              value={shiftForm.timeout_action}
              onChange={(e) =>
                setShiftForm({
                  ...shiftForm,
                  timeout_action: e.target.value as 'flag' | 'auto_close',
                })
              }
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="flag">Flag missed_out (default)</option>
              <option value="auto_close">Auto-close at shift end</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">
              Earliest In (min before start)
            </label>
            <input
              type="number"
              value={shiftForm.earliest_in_min}
              onChange={(e) => setShiftForm({ ...shiftForm, earliest_in_min: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">
              Grace Late (min)
            </label>
            <input
              type="number"
              value={shiftForm.grace_late_min}
              onChange={(e) => setShiftForm({ ...shiftForm, grace_late_min: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">
              Punch Out Window (&plusmn; min around end)
            </label>
            <input
              type="number"
              value={shiftForm.punch_out_window_min}
              onChange={(e) =>
                setShiftForm({ ...shiftForm, punch_out_window_min: e.target.value })
              }
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">
              Timeout Hours
            </label>
            <input
              type="number"
              step="0.5"
              value={shiftForm.timeout_hours}
              onChange={(e) => setShiftForm({ ...shiftForm, timeout_hours: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Plus className="h-4 w-4" /> Add Shift
          </button>
        </div>
      </form>

      <div className="grid gap-3 sm:grid-cols-2">
        {shifts.map((s) => (
          <div
            key={s.id}
            className="flex items-start justify-between rounded-2xl bg-white p-4 shadow-sm"
          >
            <div className="text-xs">
              <p className="text-sm font-bold text-slate-900">{s.name}</p>
              <p className="mt-1 text-slate-600">
                Hours: <strong>{s.start_time}</strong> to <strong>{s.end_time}</strong>
              </p>
              <p className="text-slate-500">
                Earliest in: -{s.earliest_in_min}m &middot; Grace: +{s.grace_late_min}m &middot;
                Out window: &plusmn;{s.punch_out_window_min}m
              </p>
              <p className="text-slate-500">
                Timeout: {s.timeout_hours}h ({s.timeout_action})
              </p>
            </div>
            <button
              onClick={() => handleDeleteShift(s.id)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
