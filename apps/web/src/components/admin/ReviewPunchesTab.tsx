'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Image as ImageIcon,
  Plus,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import {
  addDaysToDateStr,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY12Hr,
  formatIsoDateToDDMMYYYY,
  formatLeaveDays,
  formatTime12Hour,
  getLocalParts,
  localDateTimeToUtcIso,
  pairAttendanceSessions,
  type ApprovedLeaveAttendanceEntry,
  type Employee,
  type Location,
  type PairedAttendanceSession,
  type Punch,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl } from '@/lib/api';
import { CompactSearchInput, matchesSearchQuery } from '@/components/CompactSearchInput';
import {
  nextEmployeeSortDir,
  SortableColumnHeader,
  SortableEmployeeHeader,
  sortByEmployeeName,
  sortByNullableNumber,
  type EmployeeSortDir,
} from '@/components/SortableEmployeeHeader';
import { PunchLocationBadge } from '@/components/PunchLocationBadge';
import {
  DashboardKpiDetailModal,
  type DashboardPayload,
} from '@/components/admin/DashboardKpiDetailModal';

interface AdminPunch extends Punch {
  employee_name: string;
  emp_code: string;
  reference_photo_url?: string | null;
}

type SessionNumericSortKey =
  | 'in_time'
  | 'out_time'
  | 'duration'
  | 'in_dist'
  | 'out_dist'
  | 'in_score'
  | 'out_score';

const SESSION_NUMERIC_ACCESSORS: Record<
  SessionNumericSortKey,
  (s: PairedAttendanceSession<AdminPunch>) => number | null | undefined
> = {
  in_time: (s) => (s.inPunch ? Date.parse(s.inPunch.effective_time) : null),
  out_time: (s) => (s.outPunch ? Date.parse(s.outPunch.effective_time) : null),
  duration: (s) => s.durationMs,
  in_dist: (s) => s.inPunch?.distance_m ?? null,
  out_dist: (s) => s.outPunch?.distance_m ?? null,
  in_score: (s) => s.inPunch?.match_score ?? null,
  out_score: (s) => s.outPunch?.match_score ?? null,
};

function splitTodayAndOlder<T>(
  items: T[],
  getIso: (item: T) => string,
  todayDateStr: string,
  yesterdayDateStr: string,
  timezone: string
) {
  const today: T[] = [];
  const older: T[] = [];
  let yesterdayCount = 0;
  let olderThanYesterdayCount = 0;

  for (const item of items) {
    const dateStr = getLocalParts(getIso(item), timezone).dateStr;
    if (dateStr === todayDateStr) {
      today.push(item);
    } else {
      older.push(item);
      if (dateStr === yesterdayDateStr) {
        yesterdayCount++;
      } else {
        olderThanYesterdayCount++;
      }
    }
  }

  return { today, older, yesterdayCount, olderThanYesterdayCount };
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
  const [leaveEntries, setLeaveEntries] = useState<ApprovedLeaveAttendanceEntry[]>([]);
  const [dashboardToday, setDashboardToday] = useState<DashboardPayload | null>(null);
  const [showNotPunchedModal, setShowNotPunchedModal] = useState(false);
  const [viewMode, setViewMode] = useState<'sessions' | 'raw'>('sessions');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [newDeviceOnly, setNewDeviceOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [employeeSort, setEmployeeSort] = useState<EmployeeSortDir>(null);
  const [sessionSort, setSessionSort] = useState<{
    key: SessionNumericSortKey;
    dir: Exclude<EmployeeSortDir, null>;
  } | null>(null);
  const [showOlderPunches, setShowOlderPunches] = useState(false);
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
      const res = await apiRequest<{
        punches: AdminPunch[];
        leave_entries?: ApprovedLeaveAttendanceEntry[];
      }>(`/api/admin/punches?${params.toString()}`);
      setPunches(res.punches);
      setLeaveEntries(res.leave_entries ?? []);
      setSelectedPunchIds([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load punches');
    }
  }, [statusFilter, dateFilter, newDeviceOnly]);

  const loadNotPunchedSummary = useCallback(async () => {
    try {
      const res = await apiRequest<DashboardPayload>('/api/admin/dashboard');
      setDashboardToday(res);
    } catch {
      // Non-fatal: keep punch list usable even if summary fetch fails
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadPunches(), loadNotPunchedSummary()]);
  }, [loadPunches, loadNotPunchedSummary]);

  const handleCancelApprovedLeave = async (entry: ApprovedLeaveAttendanceEntry) => {
    if (
      !window.confirm(
        `Do you really want to cancel this approved ${entry.leave_short} leave for ${
          entry.employee_name || entry.emp_code
        } (${entry.date})? Leave balance will be credited back to the employee.`
      )
    ) {
      return;
    }
    setError(null);
    try {
      await apiRequest(`/api/admin/leaves/requests/${entry.leave_request_id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await refreshAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to cancel approved leave');
    }
  };

  useEffect(() => {
    loadPunches();
  }, [loadPunches]);

  useEffect(() => {
    loadNotPunchedSummary();
  }, [loadNotPunchedSummary]);

  const handleReview = async (id: string, action: 'approve' | 'reject') => {
    const note = window.prompt(
      action === 'approve' ? 'Approval note (optional):' : 'Rejection reason (optional):'
    );
    if (note === null) return;
    await apiRequest(`/api/admin/punches/${id}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ note: note || undefined }),
    });
    await refreshAll();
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
      await refreshAll();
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
      await refreshAll();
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
      await refreshAll();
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
      await refreshAll();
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
  const filteredLeaveEntries = leaveEntries.filter((le) =>
    matchesSearchQuery(searchQuery, [
      le.employee_name,
      le.emp_code,
      le.phone,
      employeePhoneMap.get(le.employee_id),
      le.employee_id,
    ])
  );
  const { sessions: pairedSessions, exceptions: pairedExceptions } = pairAttendanceSessions(
    filteredPunches,
    timezone,
    'desc'
  );
  const toggleEmployeeSort = () => {
    setSessionSort(null);
    setEmployeeSort((prev) => nextEmployeeSortDir(prev));
  };
  const toggleSessionSort = (key: SessionNumericSortKey) => {
    setEmployeeSort(null);
    setSessionSort((prev) => {
      const nextDir = nextEmployeeSortDir(prev?.key === key ? prev.dir : null);
      return nextDir ? { key, dir: nextDir } : null;
    });
  };
  const getSessionSortDir = (key: SessionNumericSortKey): EmployeeSortDir =>
    sessionSort?.key === key ? sessionSort.dir : null;

  const sessions = sessionSort
    ? sortByNullableNumber(
        pairedSessions,
        sessionSort.dir,
        SESSION_NUMERIC_ACCESSORS[sessionSort.key]
      )
    : sortByEmployeeName(
        pairedSessions,
        employeeSort,
        (s) => (s.inPunch ?? s.outPunch!).employee_name
      );
  const exceptions = sortByEmployeeName(pairedExceptions, employeeSort, (p) => p.employee_name);
  const sortedRawPunches = sortByEmployeeName(filteredPunches, employeeSort, (p) => p.employee_name);
  const sortedLeaveEntries = sortByEmployeeName(
    filteredLeaveEntries,
    employeeSort,
    (le) => le.employee_name ?? ''
  );

  const todayDateStr = getLocalParts(new Date().toISOString(), timezone).dateStr;
  const yesterdayDateStr = addDaysToDateStr(todayDateStr, -1);
  const todayDisplayStr = formatIsoDateToDDMMYYYY(todayDateStr);

  const {
    today: todaySessions,
    older: olderSessions,
    yesterdayCount: yesterdaySessionsCount,
    olderThanYesterdayCount: olderThanYesterdaySessionsCount,
  } = splitTodayAndOlder(
    sessions,
    (s) => (s.inPunch ?? s.outPunch!).effective_time,
    todayDateStr,
    yesterdayDateStr,
    timezone
  );
  const { today: todayExceptions, older: olderExceptions } = splitTodayAndOlder(
    exceptions,
    (p) => p.effective_time,
    todayDateStr,
    yesterdayDateStr,
    timezone
  );
  const {
    today: todayRawPunches,
    older: olderRawPunches,
    yesterdayCount: yesterdayRawCount,
    olderThanYesterdayCount: olderThanYesterdayRawCount,
  } = splitTodayAndOlder(
    sortedRawPunches,
    (p) => p.effective_time,
    todayDateStr,
    yesterdayDateStr,
    timezone
  );
  const {
    today: todayLeaves,
    older: olderLeaves,
    yesterdayCount: yesterdayLeavesCount,
    olderThanYesterdayCount: olderThanYesterdayLeavesCount,
  } = splitTodayAndOlder(
    sortedLeaveEntries,
    (le) => le.sort_time_iso,
    todayDateStr,
    yesterdayDateStr,
    timezone
  );

  const renderSessionsTable = (
    rows: PairedAttendanceSession<AdminPunch>[],
    emptyMessage: string,
    leaveRows: ApprovedLeaveAttendanceEntry[] = []
  ) => {
    const rowPunchIds = rows.flatMap((s) =>
      [s.inPunch?.id, s.outPunch?.id].filter((id): id is string => Boolean(id))
    );
    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
            <tr>
              <th className="w-8 px-2.5 py-2.5">
                <input
                  type="checkbox"
                  aria-label="Select all session punches"
                  checked={areAllSelected(rowPunchIds)}
                  onChange={() => toggleSelectIds(rowPunchIds)}
                />
              </th>
              <SortableEmployeeHeader sortDir={employeeSort} onToggle={toggleEmployeeSort} />
              <th className="px-2.5 py-2.5">Date</th>
              <SortableColumnHeader
                label="In Time"
                sortDir={getSessionSortDir('in_time')}
                onToggle={() => toggleSessionSort('in_time')}
              />
              <SortableColumnHeader
                label="Out Time"
                sortDir={getSessionSortDir('out_time')}
                onToggle={() => toggleSessionSort('out_time')}
              />
              <SortableColumnHeader
                label="Duration"
                sortDir={getSessionSortDir('duration')}
                onToggle={() => toggleSessionSort('duration')}
              />
              <th className="px-2.5 py-2.5">In / Out Location</th>
              <SortableColumnHeader
                label="In Dist"
                sortDir={getSessionSortDir('in_dist')}
                onToggle={() => toggleSessionSort('in_dist')}
              />
              <SortableColumnHeader
                label="Out Dist"
                sortDir={getSessionSortDir('out_dist')}
                onToggle={() => toggleSessionSort('out_dist')}
              />
              <SortableColumnHeader
                label="In Score"
                sortDir={getSessionSortDir('in_score')}
                onToggle={() => toggleSessionSort('in_score')}
              />
              <SortableColumnHeader
                label="Out Score"
                sortDir={getSessionSortDir('out_score')}
                onToggle={() => toggleSessionSort('out_score')}
              />
              <th className="px-2.5 py-2.5">New Device</th>
              <th className="px-2.5 py-2.5">Flags</th>
              <th className="px-2.5 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((s) => {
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
            {leaveRows.map((le) => {
              const halfLabel = le.is_half_day
                ? `Half Day (${le.half_day_session === 'second_half' ? '2nd Half' : '1st Half'})`
                : 'Full Day';
              return (
                <tr
                  key={`leave-${le.leave_request_id}-${le.date_ymd}`}
                  className="bg-teal-50/40 hover:bg-teal-50/70"
                >
                  <td className="px-2.5 py-2.5">
                    <span className="inline-block rounded bg-teal-100 px-1 py-0.5 text-[9px] font-bold uppercase text-teal-800">
                      LV
                    </span>
                  </td>
                  <td className="px-2.5 py-2.5 font-semibold text-slate-900">
                    {le.employee_name}
                    <div className="font-mono text-[11px] font-normal text-slate-500">
                      {le.emp_code}
                    </div>
                  </td>
                  <td className="px-2.5 py-2.5 whitespace-nowrap font-medium text-slate-700">
                    {le.date}
                  </td>
                  <td className="px-2.5 py-2.5 whitespace-nowrap">
                    <span className="inline-block rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-bold text-teal-800">
                      On Leave ({le.leave_short})
                    </span>
                  </td>
                  <td className="px-2.5 py-2.5 whitespace-nowrap text-xs font-medium text-teal-800">
                    {halfLabel}
                  </td>
                  <td className="px-2.5 py-2.5 whitespace-nowrap font-bold text-teal-900">
                    {formatLeaveDays(le.days_value)}{' '}
                    {le.days_value === 1 || le.days_value === 0.5 ? 'day' : 'days'}
                  </td>
                  <td className="px-2.5 py-2.5 text-slate-600">
                    <div>{le.apply_comment || `Approved ${le.leave_full}`}</div>
                    {le.review_comment && (
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        Note: {le.review_comment}
                      </div>
                    )}
                  </td>
                  <td className="px-2.5 py-2.5 text-slate-400">—</td>
                  <td className="px-2.5 py-2.5 text-slate-400">—</td>
                  <td className="px-2.5 py-2.5 text-slate-400">—</td>
                  <td className="px-2.5 py-2.5 text-slate-400">—</td>
                  <td className="px-2.5 py-2.5 text-slate-400">—</td>
                  <td className="px-2.5 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-semibold text-teal-800">
                        leave
                      </span>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                        approved
                      </span>
                      {le.is_half_day && (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                          half_day
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-2.5 py-2.5 text-right">
                    <div className="flex flex-col items-end gap-1">
                      <span
                        title={
                          le.reviewed_by_name ? `Approved by ${le.reviewed_by_name}` : 'Approved'
                        }
                        className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700"
                      >
                        Approved
                      </span>
                      {le.can_admin_cancel && (
                        <button
                          type="button"
                          onClick={() => void handleCancelApprovedLeave(le)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100"
                        >
                          <X className="h-3 w-3" /> Cancel Leave
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && leaveRows.length === 0 && (
              <tr>
                <td colSpan={14} className="px-4 py-8 text-center text-slate-500">
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  };

  const renderExceptionsTable = (rows: AdminPunch[], heading: string) => {
    const rowExceptionIds = rows.map((ex) => ex.id);
    return (
      <div className="border-t border-slate-100 pt-4">
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-red-700">
          {heading}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 bg-red-50/70 uppercase text-slate-600">
              <tr>
                <th className="w-8 px-2.5 py-2">
                  <input
                    type="checkbox"
                    aria-label="Select all rejected and pending punches"
                    checked={areAllSelected(rowExceptionIds)}
                    onChange={() => toggleSelectIds(rowExceptionIds)}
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
              {rows.map((p) => (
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
    );
  };

  const renderRawPunchesTable = (
    rows: AdminPunch[],
    emptyMessage: string,
    leaveRows: ApprovedLeaveAttendanceEntry[] = []
  ) => {
    const rowRawIds = rows.map((p) => p.id);
    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
            <tr>
              <th className="w-8 px-2.5 py-2.5">
                <input
                  type="checkbox"
                  aria-label="Select all punches"
                  checked={areAllSelected(rowRawIds)}
                  onChange={() => toggleSelectIds(rowRawIds)}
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
            {rows.map((p) => (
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
            {leaveRows.map((le) => (
              <tr
                key={`raw-leave-${le.leave_request_id}-${le.date_ymd}`}
                className="bg-teal-50/40 hover:bg-teal-50/70"
              >
                <td className="px-2.5 py-2.5">
                  <span className="inline-block rounded bg-teal-100 px-1 py-0.5 text-[9px] font-bold uppercase text-teal-800">
                    LV
                  </span>
                </td>
                <td className="px-2.5 py-2.5 font-semibold text-slate-900">
                  {le.employee_name}
                  <div className="font-mono text-[11px] font-normal text-slate-500">
                    {le.emp_code}
                  </div>
                </td>
                <td className="px-2.5 py-2.5 font-bold uppercase text-teal-800">LEAVE</td>
                <td className="px-2.5 py-2.5 whitespace-nowrap">{le.date}</td>
                <td className="px-2.5 py-2.5 whitespace-nowrap text-teal-800">
                  {le.is_half_day ? 'Half Day (0.5d)' : 'Full Day (1d)'}
                </td>
                <td className="px-2.5 py-2.5">
                  <span className="inline-block rounded-full bg-teal-100 px-2 py-0.5 font-semibold text-teal-800">
                    On Leave ({le.leave_short})
                  </span>
                  {le.apply_comment && <div className="mt-0.5 text-slate-500">{le.apply_comment}</div>}
                </td>
                <td className="px-2.5 py-2.5 text-slate-500">Approved {le.leave_full}</td>
                <td className="px-2.5 py-2.5 text-slate-400">—</td>
                <td className="px-2.5 py-2.5 text-slate-400">—</td>
                <td className="px-2.5 py-2.5 text-slate-400">—</td>
                <td className="px-2.5 py-2.5">
                  <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-semibold text-teal-800">
                    leave
                  </span>
                </td>
                <td className="px-2.5 py-2.5 text-right">
                  {le.can_admin_cancel ? (
                    <button
                      type="button"
                      onClick={() => void handleCancelApprovedLeave(le)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      <X className="h-3 w-3" /> Cancel Leave
                    </button>
                  ) : (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                      Approved
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && leaveRows.length === 0 && (
              <tr>
                <td colSpan={12} className="px-4 py-8 text-center text-slate-500">
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  };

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
            <div className="flex items-center gap-1">
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
              {dateFilter && (
                <button
                  type="button"
                  onClick={() => setDateFilter('')}
                  className="rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                  title="Clear date filter"
                >
                  Clear
                </button>
              )}
            </div>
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

        {dateFilter ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-800">
                Punches for {formatIsoDateToDDMMYYYY(dateFilter)}
              </h3>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                {viewMode === 'sessions'
                  ? sessions.length + sortedLeaveEntries.length
                  : sortedRawPunches.length + sortedLeaveEntries.length}
              </span>
            </div>
            {viewMode === 'sessions' ? (
              <div className="space-y-5">
                {renderSessionsTable(
                  sessions,
                  'No paired attendance sessions match the current filters.',
                  sortedLeaveEntries
                )}
                {exceptions.length > 0 &&
                  renderExceptionsTable(
                    exceptions,
                    `Rejected & Pending Attempts (${exceptions.length})`
                  )}
              </div>
            ) : (
              renderRawPunchesTable(
                sortedRawPunches,
                'No punches match the current filters.',
                sortedLeaveEntries
              )
            )}
          </div>
        ) : (() => {
          const todayCount =
            (viewMode === 'sessions' ? todaySessions.length : todayRawPunches.length) +
            todayLeaves.length;
          const olderPrimaryCount =
            (viewMode === 'sessions' ? olderSessions.length : olderRawPunches.length) +
            olderLeaves.length;
          const olderYesterdayCount =
            (viewMode === 'sessions' ? yesterdaySessionsCount : yesterdayRawCount) +
            yesterdayLeavesCount;
          const olderEarlierCount =
            (viewMode === 'sessions'
              ? olderThanYesterdaySessionsCount
              : olderThanYesterdayRawCount) + olderThanYesterdayLeavesCount;
          const olderHasItems =
            viewMode === 'sessions'
              ? olderSessions.length > 0 || olderExceptions.length > 0 || olderLeaves.length > 0
              : olderRawPunches.length > 0 || olderLeaves.length > 0;
          const olderParts: string[] = [];
          if (olderYesterdayCount > 0) olderParts.push(`${olderYesterdayCount} yesterday`);
          if (olderEarlierCount > 0) olderParts.push(`${olderEarlierCount} older`);
          const olderSubtitle = olderParts.join(' · ');

          return (
            <div className="space-y-5">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-slate-800">
                      Today&apos;s Punches
                    </h3>
                    <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                      {todayDisplayStr}
                    </span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                      {todayCount}
                    </span>
                    {dashboardToday && (
                      <button
                        type="button"
                        onClick={() => setShowNotPunchedModal(true)}
                        title="Click to view employees who have not punched today"
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                          dashboardToday.not_in_yet_employees.length === 0
                            ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            : dashboardToday.is_weekly_off_today
                              ? 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                              : 'bg-rose-50 text-rose-700 ring-1 ring-rose-200 hover:bg-rose-100'
                        }`}
                      >
                        Not Punched: {dashboardToday.not_in_yet_employees.length}
                      </button>
                    )}
                  </div>
                </div>

                {viewMode === 'sessions' ? (
                  <div className="space-y-5">
                    {renderSessionsTable(
                      todaySessions,
                      'No paired attendance sessions recorded today.',
                      todayLeaves
                    )}
                    {todayExceptions.length > 0 &&
                      renderExceptionsTable(
                        todayExceptions,
                        `Today's Rejected & Pending Attempts (${todayExceptions.length})`
                      )}
                  </div>
                ) : (
                  renderRawPunchesTable(
                    todayRawPunches,
                    'No punches recorded today.',
                    todayLeaves
                  )
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/60">
                <button
                  type="button"
                  disabled={!olderHasItems}
                  onClick={() => setShowOlderPunches((prev) => !prev)}
                  aria-expanded={olderHasItems ? showOlderPunches : false}
                  className="flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left transition hover:bg-slate-100/70 disabled:cursor-default disabled:hover:bg-transparent"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-slate-700">
                      Yesterday &amp; Older Punches
                    </span>
                    <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                      {olderPrimaryCount}
                    </span>
                    {viewMode === 'sessions' && olderExceptions.length > 0 && (
                      <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                        {olderExceptions.length} rejected/pending
                      </span>
                    )}
                    {olderSubtitle && (
                      <span className="text-[11px] text-slate-500">{olderSubtitle}</span>
                    )}
                  </div>
                  {olderHasItems ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-slate-600">
                      {showOlderPunches ? 'Hide' : 'Click to expand'}
                      {showOlderPunches ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-400">None</span>
                  )}
                </button>

                {showOlderPunches && olderHasItems && (
                  <div className="space-y-5 rounded-b-xl border-t border-slate-200 bg-white p-3.5">
                    {viewMode === 'sessions' ? (
                      <>
                        {(olderSessions.length > 0 || olderLeaves.length > 0) &&
                          renderSessionsTable(
                            olderSessions,
                            'No older paired attendance sessions match the current filters.',
                            olderLeaves
                          )}
                        {olderExceptions.length > 0 &&
                          renderExceptionsTable(
                            olderExceptions,
                            `Yesterday & Older Rejected & Pending Attempts (${olderExceptions.length})`
                          )}
                      </>
                    ) : (
                      renderRawPunchesTable(
                        olderRawPunches,
                        'No older punches match the current filters.',
                        olderLeaves
                      )
                    )}
                  </div>
                )}
              </div>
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
      {dashboardToday && (
        <DashboardKpiDetailModal
          kpi={showNotPunchedModal ? 'not_yet' : null}
          data={dashboardToday}
          timezone={timezone}
          onClose={() => setShowNotPunchedModal(false)}
          onOpenPunches={() => setShowNotPunchedModal(false)}
          onManualPunch={(empId) => {
            setShowNotPunchedModal(false);
            const localNow = getLocalParts(new Date().toISOString(), timezone);
            setManualForm((f) => ({
              ...f,
              employee_id: empId,
              type: 'in',
              date: localNow.dateStr,
              time: localNow.timeStr,
            }));
            setShowManual(true);
          }}
          onRefreshDashboard={loadNotPunchedSummary}
        />
      )}
    </div>
  );
}
