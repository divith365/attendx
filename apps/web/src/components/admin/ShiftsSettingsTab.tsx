'use client';

import { useState } from 'react';
import { ImagePlus, Plus, Save, Trash2, Users } from 'lucide-react';
import {
  DEFAULT_EMP_CODE_START,
  deriveTenantShortName,
  formatTenantAppName,
  isValidEmpCodeStart,
  parseWeeklyOffDays,
  previewEmpCodeSequence,
  type Employee,
  type Shift,
  type TenantSettings,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl } from '@/lib/api';
import { CompactSearchInput, matchesSearchQuery } from '@/components/CompactSearchInput';
import { normalizeLogoPair } from '@/lib/logo-upload-client';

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
  employees = [],
  settings,
  tenantName = 'Organization',
  tenantShortName,
  tenantLogoUrl,
  onRefreshUser,
  onReload,
}: {
  shifts: Shift[];
  employees?: Employee[];
  settings: TenantSettings;
  tenantName?: string;
  tenantShortName?: string | null;
  tenantLogoUrl?: string | null;
  onRefreshUser?: () => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const [shortNameInput, setShortNameInput] = useState(tenantShortName || '');
  const [pendingLogoBlob, setPendingLogoBlob] = useState<Blob | null>(null);
  const [pendingLogoBlob192, setPendingLogoBlob192] = useState<Blob | null>(null);
  const [pendingLogoPreview, setPendingLogoPreview] = useState<string | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [savingBranding, setSavingBranding] = useState(false);

  const [rules, setRules] = useState({
    match_threshold: String(settings.match_threshold),
    min_gps_accuracy_m: String(settings.min_gps_accuracy_m),
    liveness_required: settings.liveness_required === 1,
    allow_self_face_reg: settings.allow_self_face_reg === 1,
    selfie_retention_days: String(settings.selfie_retention_days),
    one_punch_per_day: settings.one_punch_per_day !== 0,
    weekly_off_days: parseWeeklyOffDays(settings.weekly_off_days),
    emp_code_start: settings.emp_code_start || DEFAULT_EMP_CODE_START,
    block_shared_device: settings.block_shared_device !== 0,
    require_device_approval: settings.require_device_approval !== 0,
    gps_mode: (settings.emp_gps_override === 1
      ? 'per_employee'
      : settings.gps_required === 0
        ? 'all_off'
        : 'all_on') as 'all_on' | 'all_off' | 'per_employee',
    photo_mode: (settings.emp_photo_override === 1
      ? 'per_employee'
      : settings.photo_required === 0
        ? 'all_off'
        : 'all_on') as 'all_on' | 'all_off' | 'per_employee',
    half_day_enabled: settings.half_day_enabled === 1,
    half_day_hours: String(settings.half_day_hours ?? 4),
    full_day_hours: String(settings.full_day_hours ?? 8),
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

  const [bulkShiftFilter, setBulkShiftFilter] = useState<string>('all');
  const [bulkShiftSearch, setBulkShiftSearch] = useState('');
  const [bulkShiftTargetId, setBulkShiftTargetId] = useState<string>(shifts[0]?.id || '');
  const [bulkShiftSelectedIds, setBulkShiftSelectedIds] = useState<string[]>([]);
  const [applyingBulkShift, setApplyingBulkShift] = useState(false);

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const { blob512, blob192, previewUrl } = await normalizeLogoPair(file);
      if (pendingLogoPreview) {
        URL.revokeObjectURL(pendingLogoPreview);
      }
      setPendingLogoBlob(blob512);
      setPendingLogoBlob192(blob192);
      setPendingLogoPreview(previewUrl);
      setRemoveLogo(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process selected logo image');
    }
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMsg(null);
    setSavingBranding(true);
    try {
      const fd = new FormData();
      fd.append('short_name', shortNameInput.trim());
      if (pendingLogoBlob) {
        fd.append('logo', pendingLogoBlob, 'logo.png');
        if (pendingLogoBlob192) {
          fd.append('logo_192', pendingLogoBlob192, 'logo-192.png');
        }
      } else if (removeLogo) {
        fd.append('remove_logo', 'true');
      }
      await apiRequest('/api/admin/branding', {
        method: 'POST',
        body: fd,
      });
      if (pendingLogoPreview) {
        URL.revokeObjectURL(pendingLogoPreview);
      }
      setPendingLogoBlob(null);
      setPendingLogoBlob192(null);
      setPendingLogoPreview(null);
      setRemoveLogo(false);
      if (onRefreshUser) {
        await onRefreshUser();
      }
      await onReload();
      setSavedMsg('Company logo and app icon branding updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update branding');
    } finally {
      setSavingBranding(false);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMsg(null);
    const trimmedEmpStart = rules.emp_code_start.trim();
    if (!isValidEmpCodeStart(trimmedEmpStart)) {
      setError(
        'First employee code must be 1–24 characters and end with a number (e.g. EMP001 or ACME-101).'
      );
      return;
    }
    const halfDayHrs = Number(rules.half_day_hours);
    const fullDayHrs = Number(rules.full_day_hours);
    if (
      rules.half_day_enabled &&
      (!Number.isFinite(halfDayHrs) ||
        !Number.isFinite(fullDayHrs) ||
        halfDayHrs < 0.5 ||
        fullDayHrs <= halfDayHrs)
    ) {
      setError(
        'Half-Day hours must be at least 0.5 and Full-Day hours must be greater than Half-Day hours.'
      );
      return;
    }
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          match_threshold: Number(rules.match_threshold),
          min_gps_accuracy_m: Number(rules.min_gps_accuracy_m),
          liveness_required: rules.liveness_required ? 1 : 0,
          allow_self_face_reg: rules.allow_self_face_reg ? 1 : 0,
          selfie_retention_days: Number(rules.selfie_retention_days),
          one_punch_per_day: rules.one_punch_per_day ? 1 : 0,
          weekly_off_days: rules.weekly_off_days.join(','),
          emp_code_start: trimmedEmpStart,
          block_shared_device: rules.block_shared_device ? 1 : 0,
          require_device_approval: rules.require_device_approval ? 1 : 0,
          half_day_enabled: rules.half_day_enabled ? 1 : 0,
          ...(Number.isFinite(halfDayHrs) && halfDayHrs >= 0.5
            ? { half_day_hours: halfDayHrs }
            : {}),
          ...(Number.isFinite(fullDayHrs) && fullDayHrs >= 1 && fullDayHrs > halfDayHrs
            ? { full_day_hours: fullDayHrs }
            : {}),
          ...(settings.sa_gps_control === 1
            ? {
                gps_required: rules.gps_mode === 'all_off' ? 0 : 1,
                emp_gps_override: rules.gps_mode === 'per_employee' ? 1 : 0,
              }
            : {}),
          ...(settings.sa_photo_control === 1
            ? {
                photo_required: rules.photo_mode === 'all_off' ? 0 : 1,
                emp_photo_override: rules.photo_mode === 'per_employee' ? 1 : 0,
              }
            : {}),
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

  const resolvedBulkTargetShiftId =
    bulkShiftTargetId === '__none__'
      ? ''
      : shifts.some((s) => s.id === bulkShiftTargetId)
        ? bulkShiftTargetId
        : shifts[0]?.id || '';

  const filteredBulkShiftEmployees = employees.filter((emp) => {
    if (bulkShiftFilter === 'unassigned') {
      if (emp.shift_id) return false;
    } else if (bulkShiftFilter !== 'all') {
      if (emp.shift_id !== bulkShiftFilter) return false;
    }
    return matchesSearchQuery(bulkShiftSearch, [emp.name, emp.emp_code, emp.phone]);
  });

  const handleBulkAssignShift = async () => {
    if (bulkShiftSelectedIds.length === 0) return;
    const targetShift = shifts.find((s) => s.id === resolvedBulkTargetShiftId);
    const targetLabel = targetShift
      ? `${targetShift.name} (${targetShift.start_time} - ${targetShift.end_time})`
      : 'No Shift (Unassigned)';
    if (
      !window.confirm(
        `Change shift to "${targetLabel}" for ${bulkShiftSelectedIds.length} selected employee(s)?`
      )
    ) {
      return;
    }
    setError(null);
    setSavedMsg(null);
    setApplyingBulkShift(true);
    try {
      await apiRequest('/api/admin/employees/bulk-settings', {
        method: 'POST',
        body: JSON.stringify({
          employee_ids: bulkShiftSelectedIds,
          shift_id: resolvedBulkTargetShiftId || null,
        }),
      });
      setSavedMsg(
        `Updated shift to "${targetLabel}" for ${bulkShiftSelectedIds.length} employee(s).`
      );
      setBulkShiftSelectedIds([]);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update employee shifts');
    } finally {
      setApplyingBulkShift(false);
    }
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

      <form onSubmit={handleSaveBranding} className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Company Logo &amp; Install App Branding
            </h3>
            <p className="text-xs text-slate-500">
              Shown on your slug login page, PDF reports, and mobile home-screen app icon.
            </p>
          </div>
          <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <img
              src={
                pendingLogoPreview ||
                (!removeLogo && tenantLogoUrl ? resolveFileUrl(tenantLogoUrl) : '/icon-192.png')
              }
              alt="App icon preview"
              className="h-9 w-9 rounded-lg border border-slate-200 bg-white object-contain p-0.5 shadow-sm"
            />
            <div className="text-left">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                App Preview
              </p>
              <p className="text-xs font-bold text-slate-800">
                {formatTenantAppName(tenantName, shortNameInput || null)}
              </p>
            </div>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              App Short Name (optional)
            </label>
            <input
              type="text"
              maxLength={20}
              value={shortNameInput}
              onChange={(e) => setShortNameInput(e.target.value)}
              placeholder={deriveTenantShortName(tenantName)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Leave blank to use <strong>{deriveTenantShortName(tenantName)}</strong>. Home screen
              label: <strong>{formatTenantAppName(tenantName, shortNameInput || null)}</strong>.
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              Company Logo (auto-sized to 512&times;512 PNG app icon)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                <ImagePlus className="h-4 w-4 text-blue-600" />
                {pendingLogoPreview || (!removeLogo && tenantLogoUrl) ? 'Change Logo' : 'Upload Logo'}
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleLogoFileChange}
                  className="hidden"
                />
              </label>
              {(pendingLogoPreview || (!removeLogo && tenantLogoUrl)) && (
                <button
                  type="button"
                  onClick={() => {
                    if (pendingLogoPreview) URL.revokeObjectURL(pendingLogoPreview);
                    setPendingLogoBlob(null);
                    setPendingLogoPreview(null);
                    setRemoveLogo(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingBranding}
            className="flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Save className="h-4 w-4" /> {savingBranding ? 'Saving...' : 'Save Branding'}
          </button>
        </div>
      </form>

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
          </div>
        </div>

        <div className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2">
          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={rules.one_punch_per_day}
              onChange={(e) => setRules({ ...rules, one_punch_per_day: e.target.checked })}
            />
            <span>Allow only 1 IN/OUT per day</span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={rules.allow_self_face_reg}
              onChange={(e) => setRules({ ...rules, allow_self_face_reg: e.target.checked })}
            />
            <span>
              Allow employee remote face self-registration (requires liveness + admin approval)
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={rules.block_shared_device}
              onChange={(e) => setRules({ ...rules, block_shared_device: e.target.checked })}
            />
            <span>
              Block shared phones (1 phone = 1 employee; prevents proxy login &amp; punch)
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={rules.require_device_approval}
              onChange={(e) => setRules({ ...rules, require_device_approval: e.target.checked })}
            />
            <span>
              Require Admin approval when an employee punches from a new/unrecognized phone
            </span>
          </label>
        </div>

        <div className="space-y-3 border-t border-slate-100 pt-3">
          <div>
            <p className="text-xs font-bold text-slate-800">
              GPS &amp; Photo Verification Controls
            </p>
            <p className="text-[11px] text-slate-500">
              Visible only when unlocked by Superadmin. Choose &ldquo;Custom per Employee&rdquo; to
              enable/disable per employee inside Employees &rarr; Settings.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {settings.sa_gps_control === 1 ? (
              <div className="space-y-1.5 rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-xs">
                <label className="block font-semibold text-slate-800">
                  GPS Verification Mode
                </label>
                <select
                  aria-label="GPS Verification Mode"
                  value={rules.gps_mode}
                  onChange={(e) =>
                    setRules({
                      ...rules,
                      gps_mode: e.target.value as 'all_on' | 'all_off' | 'per_employee',
                    })
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
                >
                  <option value="all_on">Enabled for All (Default)</option>
                  <option value="all_off">Disabled for All</option>
                  <option value="per_employee">
                    Custom per Employee (Default: Enabled)
                  </option>
                </select>
                <p className="text-[11px] text-slate-600">
                  {rules.gps_mode === 'per_employee'
                    ? 'Employees default to GPS On; configure exceptions in Employees → Settings.'
                    : rules.gps_mode === 'all_off'
                      ? 'GPS & geofence checks are turned off for all employees.'
                      : 'All employees must verify GPS & geofence.'}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                <p className="font-semibold text-slate-800">GPS Verification: Always Enabled</p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Locked by platform Superadmin. Contact Superadmin to unlock GPS customization.
                </p>
              </div>
            )}

            {settings.sa_photo_control === 1 ? (
              <div className="space-y-1.5 rounded-xl border border-purple-200 bg-purple-50/50 p-3 text-xs">
                <label className="block font-semibold text-slate-800">
                  Photo &amp; Face Verification Mode
                </label>
                <select
                  aria-label="Photo Verification Mode"
                  value={rules.photo_mode}
                  onChange={(e) =>
                    setRules({
                      ...rules,
                      photo_mode: e.target.value as 'all_on' | 'all_off' | 'per_employee',
                    })
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
                >
                  <option value="all_on">Enabled for All (Default)</option>
                  <option value="all_off">Disabled for All</option>
                  <option value="per_employee">
                    Custom per Employee (Default: Enabled)
                  </option>
                </select>
                <p className="text-[11px] text-slate-600">
                  {rules.photo_mode === 'per_employee'
                    ? 'Employees default to Photo On; configure exceptions in Employees → Settings.'
                    : rules.photo_mode === 'all_off'
                      ? 'Camera, liveness & face checks are turned off for all employees.'
                      : 'All employees must verify selfie & face match.'}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                <p className="font-semibold text-slate-800">
                  Photo &amp; Face Verification: Always Enabled
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Locked by platform Superadmin. Contact Superadmin to unlock Photo customization.
                </p>
              </div>
            )}
          </div>
        </div>

        <div className="space-y-3 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-slate-800">
                Half-Day / Full-Day Attendance Rules
              </p>
              <p className="text-[11px] text-slate-500">
                Classify daily worked hours into Full Day (1.0), Half Day (0.5), and Short (0.0) in
                Attendance Reports.
              </p>
            </div>
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={rules.half_day_enabled}
                onChange={(e) =>
                  setRules({ ...rules, half_day_enabled: e.target.checked })
                }
              />
              <span>Enable Half-Day / Full-Day Calculation</span>
            </label>
          </div>

          {rules.half_day_enabled && (
            <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Half-Day Minimum Hours (0.5 day)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    max="12"
                    value={rules.half_day_hours}
                    onChange={(e) =>
                      setRules({ ...rules, half_day_hours: e.target.value })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Full-Day Minimum Hours (1.0 day)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    max="24"
                    value={rules.full_day_hours}
                    onChange={(e) =>
                      setRules({ ...rules, full_day_hours: e.target.value })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-600">
                Rule: &lt; {rules.half_day_hours || '4'}h = Short (0.0) &middot;{' '}
                {rules.half_day_hours || '4'}h to &lt; {rules.full_day_hours || '8'}h = Half Day
                (0.5) &middot; &ge; {rules.full_day_hours || '8'}h = Full Day (1.0).
              </p>
            </div>
          )}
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

        <div className="border-t border-slate-100 pt-3">
          <label className="mb-1 block text-xs font-semibold text-slate-600">
            First Employee Code (Auto-Increment)
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              maxLength={24}
              value={rules.emp_code_start}
              onChange={(e) => setRules({ ...rules, emp_code_start: e.target.value })}
              placeholder="EMP001"
              className="w-52 rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm"
            />
            {isValidEmpCodeStart(rules.emp_code_start) ? (
              <span className="text-xs text-slate-600">
                Sequence:{' '}
                <strong className="font-mono text-slate-900">
                  {previewEmpCodeSequence(rules.emp_code_start, 3).join(' → ')}
                </strong>
              </span>
            ) : (
              <span className="text-xs text-amber-700">
                End with a number (e.g. EMP001, ACME-101, or 1001)
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Used to auto-fill the next employee code when registering new employees. Admins can still
            edit any code before or after saving.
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
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">
              Shift Name
            </label>
            <input
              required
              minLength={2}
              maxLength={50}
              placeholder="e.g. Day Shift"
              value={shiftForm.name}
              onChange={(e) => setShiftForm({ ...shiftForm, name: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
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
        {shifts.map((s) => {
          const assignedCount = employees.filter((e) => e.shift_id === s.id).length;
          return (
            <div
              key={s.id}
              className="flex items-start justify-between rounded-2xl bg-white p-4 shadow-sm"
            >
              <div className="text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-bold text-slate-900">{s.name}</p>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                    {assignedCount} {assignedCount === 1 ? 'employee' : 'employees'}
                  </span>
                </div>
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
          );
        })}
      </div>

      {employees.length > 0 && (
        <div className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Users className="h-4 w-4 text-blue-600" />
                Bulk Change Employee Shifts
              </h3>
              <p className="text-xs text-slate-500">
                Filter and select employees below to assign or move them to a shift at once.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Target Shift"
                value={bulkShiftTargetId === '__none__' ? '__none__' : resolvedBulkTargetShiftId}
                onChange={(e) => setBulkShiftTargetId(e.target.value)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
              >
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.start_time} - {s.end_time})
                  </option>
                ))}
                <option value="__none__">No Shift (Unassigned)</option>
              </select>
              <button
                type="button"
                disabled={bulkShiftSelectedIds.length === 0 || applyingBulkShift}
                onClick={() => void handleBulkAssignShift()}
                className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                <Save className="h-3.5 w-3.5" />
                {applyingBulkShift
                  ? 'Updating...'
                  : `Apply to ${bulkShiftSelectedIds.length} Selected`}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter employees by current shift"
                value={bulkShiftFilter}
                onChange={(e) => setBulkShiftFilter(e.target.value)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
              >
                <option value="all">All Shifts ({employees.length})</option>
                <option value="unassigned">
                  Unassigned ({employees.filter((e) => !e.shift_id).length})
                </option>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({employees.filter((e) => e.shift_id === s.id).length})
                  </option>
                ))}
              </select>
              <CompactSearchInput
                value={bulkShiftSearch}
                onChange={setBulkShiftSearch}
                placeholder="Name, code, phone..."
                ariaLabel="Search employees for bulk shift change"
                className="w-44"
              />
            </div>
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                disabled={filteredBulkShiftEmployees.length === 0}
                onClick={() => {
                  const visibleIds = filteredBulkShiftEmployees.map((e) => e.id);
                  setBulkShiftSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Select All ({filteredBulkShiftEmployees.length})
              </button>
              {bulkShiftSelectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setBulkShiftSelectedIds([])}
                  className="px-1.5 font-medium text-slate-500 hover:text-slate-900"
                >
                  Clear ({bulkShiftSelectedIds.length})
                </button>
              )}
            </div>
          </div>

          <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
            {filteredBulkShiftEmployees.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-slate-500">
                No employees match the current filter.
              </p>
            ) : (
              filteredBulkShiftEmployees.map((emp) => {
                const checked = bulkShiftSelectedIds.includes(emp.id);
                const currentShift = shifts.find((s) => s.id === emp.shift_id);
                return (
                  <label
                    key={emp.id}
                    className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-slate-50 ${
                      checked ? 'bg-blue-50/60' : ''
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setBulkShiftSelectedIds((prev) =>
                              prev.includes(emp.id) ? prev : [...prev, emp.id]
                            );
                          } else {
                            setBulkShiftSelectedIds((prev) => prev.filter((id) => id !== emp.id));
                          }
                        }}
                      />
                      <span className="font-semibold text-slate-900">{emp.name}</span>
                      <span className="font-mono text-[11px] text-slate-500">{emp.emp_code}</span>
                      {emp.active === 0 && (
                        <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          Inactive
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                      {currentShift
                        ? `${currentShift.name} (${currentShift.start_time}-${currentShift.end_time})`
                        : 'Unassigned'}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
