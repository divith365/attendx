'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Clock, Image as ImageIcon, Plus, Smartphone, Trash2, X } from 'lucide-react';
import {
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY12Hr,
  formatTime12Hour,
  getLocalParts,
  localDateTimeToUtcIso,
  pairAttendanceSessions,
  type Employee,
  type Location,
  type Punch,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl } from '@/lib/api';
import { CompactSearchInput, matchesSearchQuery } from '@/components/CompactSearchInput';
import {
  nextEmployeeSortDir,
  SortableEmployeeHeader,
  sortByEmployeeName,
  type EmployeeSortDir,
} from '@/components/SortableEmployeeHeader';
import { PunchLocationBadge } from '@/components/PunchLocationBadge';

interface AdminPunch extends Punch {
  employee_name: string;
  emp_code: string;
  reference_photo_url?: string | null;
}

export function ReviewPunchesTab({
  employees,
  locations,
  timezone,
  preselectManualEmpId,
  onClearPreselect,
}: {
  employees: Employee[];
  locations: Location[];
  timezone: string;
  preselectManualEmpId?: string | null;
  onClearPreselect?: () => void;
}) {
  const [punches, setPunches] = useState<AdminPunch[]>([]);
  const [viewMode, setViewMode] = useState<'sessions' | 'raw'>('sessions');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [newDeviceOnly, setNewDeviceOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [employeeSort, setEmployeeSort] = useState<EmployeeSortDir>(null);
  const [selectedPunchIds, setSelectedPunchIds] = useState<string[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Manual punch modal
  const nowParts = getLocalParts(new Date().toISOString(), timezone);
  const [showManual, setShowManual] = useState(false);
  const [manualForm, setManualForm] = useState({
    employee_id: '',
    type: 'in' as 'in' | 'out',
    date: nowParts.dateStr,
    time: nowParts.timeStr,
    location_id: '',
    reason: '',
  });

  // Edit effective time modal
  const [editingPunch, setEditingPunch] = useState<AdminPunch | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('');
  const [editReason, setEditReason] = useState('');

  // Punch selfie comparison modal
  const [viewingPhotoPunch, setViewingPhotoPunch] = useState<AdminPunch | null>(null);

  useEffect(() => {
    if (preselectManualEmpId) {
      const localNow = getLocalParts(new Date().toISOString(), timezone);
      setManualForm((f) => ({
        ...f,
        employee_id: preselectManualEmpId,
        date: localNow.dateStr,
        time: localNow.timeStr,
      }));
      setShowManual(true);
      onClearPreselect?.();
    }
  }, [preselectManualEmpId, timezone, onClearPreselect]);

  const loadPunches = useCallback(async () => {
    const params = new URLSearchParams();
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (dateFilter) params.set('date', dateFilter);
    if (newDeviceOnly) params.set('new_device', '1');

    try {
      const res = await apiRequest<{ punches: AdminPunch[] }>(
        `/api/admin/punches?${params.toString()}`
      );
      setPunches(res.punches);
      setSelectedPunchIds([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load punches');
    }
  }, [statusFilter, dateFilter, newDeviceOnly]);

  useEffect(() => {
    loadPunches();
  }, [loadPunches]);

  const handleReview = async (id: string, action: 'approve' | 'reject') => {
    const note = window.prompt(
      action === 'approve' ? 'Approval note (optional):' : 'Rejection reason (optional):'
    );
    if (note === null) return;
    await apiRequest(`/api/admin/punches/${id}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ note: note || undefined }),
    });
    await loadPunches();
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const effectiveIso = localDateTimeToUtcIso(manualForm.date, manualForm.time, timezone);
      await apiRequest('/api/admin/punches', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: manualForm.employee_id,
          type: manualForm.type,
          effective_time: effectiveIso,
          location_id: manualForm.location_id || null,
          reason: manualForm.reason,
        }),
      });
      setShowManual(false);
      setManualForm({ ...manualForm, reason: '' });
      await loadPunches();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add manual punch');
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPunch) return;
    setError(null);
    try {
      const effectiveIso = localDateTimeToUtcIso(editDate, editTime, timezone);
      await apiRequest(`/api/admin/punches/${editingPunch.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          effective_time: effectiveIso,
          reason: editReason,
        }),
      });
      setEditingPunch(null);
      setEditReason('');
      await loadPunches();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to edit punch time');
    }
  };

  const handleDeletePunch = async (punch: AdminPunch) => {
    const reason = window.prompt(
      `Delete ${punch.type.toUpperCase()} punch for ${punch.employee_name} (${formatDateTimeDDMMYYYY12Hr(
        punch.effective_time,
        timezone
      )})?\nEnter reason (optional):`,
      'Deleted test/duplicate punch'
    );
    if (reason === null) return;
    setError(null);
    try {
      await apiRequest(`/api/admin/punches/${punch.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ reason: reason.trim() || 'Admin deleted punch' }),
      });
      await loadPunches();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete punch');
    }
  };

  const toggleSelectIds = (ids: string[]) => {
    if (ids.length === 0) return;
    setSelectedPunchIds((prev) => {
      const allSelected = ids.every((id) => prev.includes(id));
      if (allSelected) {
        return prev.filter((id) => !ids.includes(id));
      }
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return Array.from(next);
    });
  };

  const areAllSelected = (ids: string[]) =>
    ids.length > 0 && ids.every((id) => selectedPunchIds.includes(id));

  const handleBulkDelete = async () => {
    if (selectedPunchIds.length === 0) return;
    const reason = window.prompt(
      `Permanently delete ${selectedPunchIds.length} selected punch record(s) and their selfies?\nEnter reason (optional):`,
      'Bulk deleted selected punches'
    );
    if (reason === null) return;
    setError(null);
    setBulkDeleting(true);
    try {
      await apiRequest('/api/admin/punches/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({
          punch_ids: selectedPunchIds,
          reason: reason.trim() || `Admin bulk-deleted ${selectedPunchIds.length} punch(es)`,
        }),
      });
      await loadPunches();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete selected punches');
    } finally {
      setBulkDeleting(false);
    }
  };

  const openEditModal = (punch: AdminPunch) => {
    const parts = getLocalParts(punch.effective_time, timezone);
    setEditingPunch(punch);
    setEditDate(parts.dateStr);
    setEditTime(parts.timeStr);
    setEditReason('');
  };

  const renderPunchActions = (p: AdminPunch, labelPrefix = '') => (
    <div className="inline-flex items-center gap-1">
      {p.selfie_url && (
        <button
          onClick={() => setViewingPhotoPunch(p)}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-200"
          title={`View ${labelPrefix}selfie vs registered photo`}
        >
          <ImageIcon className="h-3 w-3" /> {labelPrefix ? `${labelPrefix}Selfie` : 'Selfie'}
        </button>
      )}
      <button
        onClick={() => openEditModal(p)}
        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100"
        title={`Edit ${labelPrefix}time`}
      >
        <Clock className="h-3 w-3" /> {labelPrefix ? `${labelPrefix}Edit` : 'Edit Time'}
      </button>
      <button
        onClick={() => handleDeletePunch(p)}
        className="inline-flex items-center gap-1 rounded-lg bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-700 hover:bg-red-100"
        title={`Delete ${labelPrefix}punch`}
      >
        <Trash2 className="h-3 w-3" /> {labelPrefix ? `${labelPrefix}Del` : 'Delete'}
      </button>
    </div>
  );

  const pendingQueue = punches.filter((p) => p.status === 'pending');
  const employeePhoneMap = new Map(employees.map((e) => [e.id, e.phone]));
  const filteredPunches = punches.filter((p) =>
    matchesSearchQuery(searchQuery, [
      p.employee_name,
      p.emp_code,
      employeePhoneMap.get(p.employee_id),
      p.employee_id,
    ])
  );
  const { sessions: pairedSessions, exceptions: pairedExceptions } = pairAttendanceSessions(
    filteredPunches,
    timezone,
    'desc'
  );
  const toggleEmployeeSort = () => setEmployeeSort((prev) => nextEmployeeSortDir(prev));
  const sessions = sortByEmployeeName(
    pairedSessions,
    employeeSort,
    (s) => (s.inPunch ?? s.outPunch!).employee_name
  );
  const exceptions = sortByEmployeeName(pairedExceptions, employeeSort, (p) => p.employee_name);
  const sortedRawPunches = sortByEmployeeName(filteredPunches, employeeSort, (p) => p.employee_name);

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {pendingQueue.length > 0 && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
          <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-amber-900">
            Review Queue ({pendingQueue.length} Pending)
          </h2>
          <div className="grid gap-4 md:grid-cols-2">
            {pendingQueue.map((p) => (
              <div
                key={p.id}
                className="flex flex-col justify-between gap-3 rounded-xl bg-white p-4 shadow-sm"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-bold text-slate-900">
                      {p.employee_name}{' '}
                      <span className="font-mono text-xs text-slate-500">({p.emp_code})</span>
                    </p>
                    <p className="text-xs text-slate-500">
                      {p.type.toUpperCase()} &middot; {formatDateTimeDDMMYYYY12Hr(p.effective_time, timezone)}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-slate-600">
                      <span>
                        Score: <strong>{p.match_score ?? '—'}</strong> &middot; Dist:{' '}
                        <strong>{p.distance_m ?? '—'}m</strong> &middot;
                      </span>
                      <PunchLocationBadge punch={p} />
                    </p>
                    {p.new_device === 1 && (
                      <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-semibold text-purple-700">
                        <Smartphone className="h-3 w-3" /> New device
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleReview(p.id, 'approve')}
                      className="rounded-lg bg-emerald-600 p-2 text-white hover:bg-emerald-700"
                      title="Approve"
                    >
                      <Check className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => handleReview(p.id, 'reject')}
                      className="rounded-lg bg-red-600 p-2 text-white hover:bg-red-700"
                      title="Reject"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <p className="mb-1 text-[11px] font-semibold text-slate-500">Punch Selfie</p>
                    {p.selfie_url ? (
                      <img
                        src={resolveFileUrl(p.selfie_url)}
                        alt="Punch selfie"
                        className="h-32 w-full rounded-lg object-cover"
                      />
                    ) : (
                      <div className="flex h-32 items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-400">
                        No selfie
                      </div>
                    )}
                  </div>
                  <div>
                    <p className="mb-1 text-[11px] font-semibold text-slate-500">Registered Face</p>
                    {p.reference_photo_url ? (
                      <img
                        src={resolveFileUrl(p.reference_photo_url)}
                        alt="Registered reference"
                        className="h-32 w-full rounded-lg object-cover"
                      />
                    ) : (
                      <div className="flex h-32 items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-400">
                        Not registered
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-4 rounded-2xl bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setViewMode('sessions')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  viewMode === 'sessions'
                    ? 'bg-white text-blue-600 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sessions View
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  viewMode === 'raw'
                    ? 'bg-white text-blue-600 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All Raw Punches
              </button>
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium"
            >
              <option value="all">All Statuses</option>
              <option value="accepted">Accepted</option>
              <option value="pending">Pending</option>
              <option value="rejected">Rejected</option>
            </select>
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs"
            />
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={newDeviceOnly}
                onChange={(e) => setNewDeviceOnly(e.target.checked)}
              />
              New device only
            </label>
            <CompactSearchInput
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Name, phone, ID..."
              ariaLabel="Search punches by name, phone, or ID"
              className="w-36 sm:w-44"
            />
          </div>

          <button
            onClick={() => {
              setManualForm((f) => ({
                ...f,
                employee_id: f.employee_id || employees[0]?.id || '',
              }));
              setShowManual(true);
            }}
            className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Plus className="h-4 w-4" /> Admin Manual Punch
          </button>
        </div>

        {selectedPunchIds.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs">
            <span className="font-semibold text-red-900">
              {selectedPunchIds.length} punch record(s) selected
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={handleBulkDelete}
                className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {bulkDeleting ? 'Deleting...' : 'Delete Selected'}
              </button>
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => setSelectedPunchIds([])}
                className="rounded-lg border border-red-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {viewMode === 'sessions' ? (() => {
          const allSessionPunchIds = sessions.flatMap((s) =>
            [s.inPunch?.id, s.outPunch?.id].filter((id): id is string => Boolean(id))
          );
          const allExceptionIds = exceptions.map((ex) => ex.id);
          return (
          <div className="space-y-5">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
                  <tr>
                    <th className="w-8 px-2.5 py-2.5">
                      <input
                        type="checkbox"
                        aria-label="Select all session punches"
                        checked={areAllSelected(allSessionPunchIds)}
                        onChange={() => toggleSelectIds(allSessionPunchIds)}
                      />
                    </th>
                    <SortableEmployeeHeader sortDir={employeeSort} onToggle={toggleEmployeeSort} />
                    <th className="px-2.5 py-2.5">Date</th>
                    <th className="px-2.5 py-2.5">In Time</th>
                    <th className="px-2.5 py-2.5">Out Time</th>
                    <th className="px-2.5 py-2.5">Duration</th>
                    <th className="px-2.5 py-2.5">In / Out Location</th>
                    <th className="px-2.5 py-2.5">In Dist</th>
                    <th className="px-2.5 py-2.5">Out Dist</th>
                    <th className="px-2.5 py-2.5">In Score</th>
                    <th className="px-2.5 py-2.5">Out Score</th>
                    <th className="px-2.5 py-2.5">New Device</th>
                    <th className="px-2.5 py-2.5">Flags</th>
                    <th className="px-2.5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sessions.map((s) => {
                    const anchor = s.inPunch ?? s.outPunch!;
                    const sessionPunchIds = [s.inPunch?.id, s.outPunch?.id].filter(
                      (id): id is string => Boolean(id)
                    );
                    const inNew = s.inPunch ? (s.inPunch.new_device === 1 ? 'Yes' : 'No') : '—';
                    const outNew = s.outPunch ? (s.outPunch.new_device === 1 ? 'Yes' : 'No') : '—';
                    return (
                      <tr key={s.sessionId} className="hover:bg-slate-50">
                        <td className="px-2.5 py-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Select session for ${anchor.employee_name}`}
                            checked={areAllSelected(sessionPunchIds)}
                            onChange={() => toggleSelectIds(sessionPunchIds)}
                          />
                        </td>
                        <td className="px-2.5 py-2.5 font-semibold text-slate-900">
                          {anchor.employee_name}
                          <div className="font-mono text-[11px] font-normal text-slate-500">
                            {anchor.emp_code}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap font-medium text-slate-700">
                          {s.dateStr}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap font-semibold text-emerald-700">
                          {s.inTimeLabel}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap font-semibold text-blue-700">
                          {s.outTimeLabel}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap font-bold text-slate-900">
                          {s.durationLabel}
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-600">
                          <div>
                            <PunchLocationBadge punch={s.inPunch} prefix="In: " compact />
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            <PunchLocationBadge punch={s.outPunch} prefix="Out: " compact />
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap text-slate-600">
                          {s.inPunch?.distance_m !== null && s.inPunch?.distance_m !== undefined
                            ? `${s.inPunch.distance_m}m`
                            : '—'}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap text-slate-600">
                          {s.outPunch?.distance_m !== null && s.outPunch?.distance_m !== undefined
                            ? `${s.outPunch.distance_m}m`
                            : '—'}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap text-slate-600">
                          {s.inPunch?.match_score ?? '—'}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap text-slate-600">
                          {s.outPunch?.match_score ?? '—'}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              inNew === 'Yes' || outNew === 'Yes'
                                ? 'bg-purple-100 text-purple-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {inNew} / {outNew}
                          </span>
                        </td>
                        <td className="px-2.5 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {s.flags.map((f) => (
                              <span
                                key={f}
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  f === 'admin'
                                    ? 'bg-blue-100 text-blue-700'
                                    : f === 'late'
                                      ? 'bg-amber-100 text-amber-800'
                                      : f === 'missed_out'
                                        ? 'bg-red-100 text-red-700'
                                        : f === 'wfh'
                                          ? 'bg-indigo-100 text-indigo-700'
                                          : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {f}
                              </span>
                            ))}
                            {s.flags.length === 0 && <span className="text-slate-400">—</span>}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 text-right">
                          <div className="flex flex-col items-end gap-1">
                            {s.inPunch && renderPunchActions(s.inPunch, 'IN ')}
                            {s.outPunch && renderPunchActions(s.outPunch, 'OUT ')}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {sessions.length === 0 && (
                    <tr>
                      <td colSpan={14} className="px-4 py-8 text-center text-slate-500">
                        No paired attendance sessions match the current filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {exceptions.length > 0 && (
              <div className="border-t border-slate-100 pt-4">
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-red-700">
                  Rejected &amp; Pending Attempts ({exceptions.length})
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 bg-red-50/70 uppercase text-slate-600">
                      <tr>
                        <th className="w-8 px-2.5 py-2">
                          <input
                            type="checkbox"
                            aria-label="Select all rejected and pending punches"
                            checked={areAllSelected(allExceptionIds)}
                            onChange={() => toggleSelectIds(allExceptionIds)}
                          />
                        </th>
                        <SortableEmployeeHeader
                          sortDir={employeeSort}
                          onToggle={toggleEmployeeSort}
                          className="px-2.5 py-2"
                        />
                        <th className="px-2.5 py-2">Date</th>
                        <th className="px-2.5 py-2">Time</th>
                        <th className="px-2.5 py-2">Type</th>
                        <th className="px-2.5 py-2">Status / Reason</th>
                        <th className="px-2.5 py-2">Location</th>
                        <th className="px-2.5 py-2">Dist</th>
                        <th className="px-2.5 py-2">Score</th>
                        <th className="px-2.5 py-2">New Device</th>
                        <th className="px-2.5 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {exceptions.map((p) => (
                        <tr key={p.id} className="hover:bg-slate-50">
                          <td className="px-2.5 py-2">
                            <input
                              type="checkbox"
                              aria-label={`Select punch ${p.id}`}
                              checked={selectedPunchIds.includes(p.id)}
                              onChange={() => toggleSelectIds([p.id])}
                            />
                          </td>
                          <td className="px-2.5 py-2 font-semibold text-slate-900">
                            {p.employee_name}{' '}
                            <span className="font-mono text-[11px] font-normal text-slate-500">
                              ({p.emp_code})
                            </span>
                          </td>
                          <td className="px-2.5 py-2 whitespace-nowrap">
                            {formatDateDDMMYYYY(p.effective_time, timezone)}
                          </td>
                          <td className="px-2.5 py-2 whitespace-nowrap font-medium">
                            {formatTime12Hour(p.effective_time, timezone)}
                          </td>
                          <td className="px-2.5 py-2 font-bold uppercase">{p.type}</td>
                          <td className="px-2.5 py-2">
                            <span
                              className={`inline-block rounded-full px-2 py-0.5 font-semibold capitalize ${
                                p.status === 'pending'
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-red-50 text-red-700'
                              }`}
                            >
                              {p.status}
                            </span>
                            {p.reason && <div className="mt-0.5 text-slate-500">{p.reason}</div>}
                          </td>
                          <td className="px-2.5 py-2 text-slate-600">
                            <PunchLocationBadge punch={p} compact />
                          </td>
                          <td className="px-2.5 py-2 whitespace-nowrap text-slate-600">
                            {p.distance_m !== null ? `${p.distance_m}m` : '—'}
                          </td>
                          <td className="px-2.5 py-2 whitespace-nowrap text-slate-600">
                            {p.match_score ?? '—'}
                          </td>
                          <td className="px-2.5 py-2 whitespace-nowrap">
                            {p.new_device === 1 ? (
                              <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-700">
                                Yes
                              </span>
                            ) : (
                              'No'
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-right">{renderPunchActions(p)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
          );
        })() : (() => {
          const allRawIds = sortedRawPunches.map((p) => p.id);
          return (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
                <tr>
                  <th className="w-8 px-2.5 py-2.5">
                    <input
                      type="checkbox"
                      aria-label="Select all punches"
                      checked={areAllSelected(allRawIds)}
                      onChange={() => toggleSelectIds(allRawIds)}
                    />
                  </th>
                  <SortableEmployeeHeader sortDir={employeeSort} onToggle={toggleEmployeeSort} />
                  <th className="px-2.5 py-2.5">Type</th>
                  <th className="px-2.5 py-2.5">Date</th>
                  <th className="px-2.5 py-2.5">Time</th>
                  <th className="px-2.5 py-2.5">Status / Reason</th>
                  <th className="px-2.5 py-2.5">Location</th>
                  <th className="px-2.5 py-2.5">Dist</th>
                  <th className="px-2.5 py-2.5">Score</th>
                  <th className="px-2.5 py-2.5">New Device</th>
                  <th className="px-2.5 py-2.5">Flags</th>
                  <th className="px-2.5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedRawPunches.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-2.5 py-2.5">
                      <input
                        type="checkbox"
                        aria-label={`Select punch ${p.id}`}
                        checked={selectedPunchIds.includes(p.id)}
                        onChange={() => toggleSelectIds([p.id])}
                      />
                    </td>
                    <td className="px-2.5 py-2.5 font-semibold text-slate-900">
                      {p.employee_name}
                      <div className="font-mono text-[11px] font-normal text-slate-500">
                        {p.emp_code}
                      </div>
                    </td>
                    <td className="px-2.5 py-2.5 font-bold uppercase">{p.type}</td>
                    <td className="px-2.5 py-2.5 whitespace-nowrap">
                      {formatDateDDMMYYYY(p.effective_time, timezone)}
                    </td>
                    <td className="px-2.5 py-2.5 whitespace-nowrap">
                      <div>{formatTime12Hour(p.effective_time, timezone)}</div>
                      {p.effective_time !== p.server_time && (
                        <div className="text-[11px] text-slate-400">
                          Server: {formatDateTimeDDMMYYYY12Hr(p.server_time, timezone)}
                        </div>
                      )}
                    </td>
                    <td className="px-2.5 py-2.5">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 font-semibold capitalize ${
                          p.status === 'accepted'
                            ? 'bg-emerald-50 text-emerald-700'
                            : p.status === 'pending'
                              ? 'bg-amber-50 text-amber-700'
                              : 'bg-red-50 text-red-700'
                        }`}
                      >
                        {p.status}
                      </span>
                      {p.reason && <div className="mt-0.5 text-slate-500">{p.reason}</div>}
                    </td>
                    <td className="px-2.5 py-2.5 text-slate-600">
                      <PunchLocationBadge punch={p} compact />
                    </td>
                    <td className="px-2.5 py-2.5 whitespace-nowrap text-slate-600">
                      {p.distance_m !== null ? `${p.distance_m}m` : '—'}
                    </td>
                    <td className="px-2.5 py-2.5 whitespace-nowrap text-slate-600">
                      {p.match_score ?? '—'}
                    </td>
                    <td className="px-2.5 py-2.5 whitespace-nowrap">
                      {p.new_device === 1 ? (
                        <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-700">
                          Yes
                        </span>
                      ) : (
                        'No'
                      )}
                    </td>
                    <td className="px-2.5 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {p.source === 'admin' && (
                          <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                            Admin
                          </span>
                        )}
                        {p.flags &&
                          p.flags.split(',').map((f) => (
                            <span
                              key={f}
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                f.trim() === 'wfh'
                                  ? 'bg-indigo-100 text-indigo-700'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {f}
                            </span>
                          ))}
                      </div>
                    </td>
                    <td className="px-2.5 py-2.5 text-right">{renderPunchActions(p)}</td>
                  </tr>
                ))}
                {filteredPunches.length === 0 && (
                  <tr>
                    <td colSpan={12} className="px-4 py-8 text-center text-slate-500">
                      No punches match the current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          );
        })()}
      </section>

      {showManual && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleManualSubmit}
            className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl"
          >
            <h3 className="text-base font-bold">Record Manual Admin Punch</h3>
            <select
              required
              value={manualForm.employee_id}
              onChange={(e) => setManualForm({ ...manualForm, employee_id: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="">Select Employee</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.name} ({emp.emp_code})
                </option>
              ))}
            </select>
            <div className="grid grid-cols-3 gap-2">
              <select
                value={manualForm.type}
                onChange={(e) =>
                  setManualForm({ ...manualForm, type: e.target.value as 'in' | 'out' })
                }
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="in">IN</option>
                <option value="out">OUT</option>
              </select>
              <input
                type="date"
                required
                value={manualForm.date}
                onChange={(e) => setManualForm({ ...manualForm, date: e.target.value })}
                className="rounded-xl border border-slate-200 px-2 py-2 text-sm"
              />
              <input
                type="time"
                required
                value={manualForm.time}
                onChange={(e) => setManualForm({ ...manualForm, time: e.target.value })}
                className="rounded-xl border border-slate-200 px-2 py-2 text-sm"
              />
            </div>
            <select
              value={manualForm.location_id}
              onChange={(e) => setManualForm({ ...manualForm, location_id: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="">Optional Location</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
            <input
              required
              placeholder="Reason (required for audit log)"
              value={manualForm.reason}
              onChange={(e) => setManualForm({ ...manualForm, reason: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowManual(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white"
              >
                Save Punch
              </button>
            </div>
          </form>
        </div>
      )}

      {editingPunch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleEditSubmit}
            className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl"
          >
            <h3 className="text-base font-bold">
              Edit Effective Time &middot; {editingPunch.employee_name}
            </h3>
            <p className="text-xs text-slate-500">
              Original server time ({formatDateTimeDDMMYYYY12Hr(editingPunch.server_time, timezone)}) is
              preserved in audit history.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                required
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
              <input
                type="time"
                required
                value={editTime}
                onChange={(e) => setEditTime(e.target.value)}
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
            <input
              required
              placeholder="Reason for time change (required)"
              value={editReason}
              onChange={(e) => setEditReason(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingPunch(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white"
              >
                Update Time
              </button>
            </div>
          </form>
        </div>
      )}

      {viewingPhotoPunch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Punch Photo &middot; {viewingPhotoPunch.employee_name} ({viewingPhotoPunch.emp_code})
                </h3>
                <p className="text-xs text-slate-500">
                  {viewingPhotoPunch.type.toUpperCase()} &middot;{' '}
                  {formatDateTimeDDMMYYYY12Hr(viewingPhotoPunch.effective_time, timezone)} &middot;{' '}
                  {viewingPhotoPunch.location_name || '—'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingPhotoPunch(null)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900"
              >
                Close
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="mb-1 text-xs font-semibold text-slate-600">Punch Selfie</p>
                {viewingPhotoPunch.selfie_url ? (
                  <img
                    src={resolveFileUrl(viewingPhotoPunch.selfie_url)}
                    alt="Punch selfie"
                    className="h-56 w-full rounded-xl object-cover"
                  />
                ) : (
                  <div className="flex h-56 items-center justify-center rounded-xl bg-slate-100 text-xs text-slate-400">
                    No selfie stored (or expired)
                  </div>
                )}
              </div>
              <div>
                <p className="mb-1 text-xs font-semibold text-slate-600">Registered Face</p>
                {viewingPhotoPunch.reference_photo_url ? (
                  <img
                    src={resolveFileUrl(viewingPhotoPunch.reference_photo_url)}
                    alt="Registered face"
                    className="h-56 w-full rounded-xl object-cover"
                  />
                ) : (
                  <div className="flex h-56 items-center justify-center rounded-xl bg-slate-100 text-xs text-slate-400">
                    Not registered
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <span>
                Status: <strong className="capitalize">{viewingPhotoPunch.status}</strong>
                {viewingPhotoPunch.reason ? ` (${viewingPhotoPunch.reason})` : ''}
              </span>
              <span>
                Dist: <strong>{viewingPhotoPunch.distance_m ?? '—'}m</strong> &middot; Score:{' '}
                <strong>{viewingPhotoPunch.match_score ?? '—'}</strong>
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
