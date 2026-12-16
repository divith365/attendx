'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CalendarCheck2,
  Check,
  Edit3,
  FileSpreadsheet,
  FileText,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  DEFAULT_LEAVE_POLICY,
  formatDateTimeDDMMYYYY12Hr,
  formatIsoDateToDDMMYYYY,
  formatLeaveDays,
  formatMonthLabel,
  getCommonMandatoryHolidayPresets,
  getLeaveTypeColor,
  getLeaveTypeFullLabel,
  getLeaveTypeShortLabel,
  getLocalDayOfWeek,
  getLocalParts,
  type CustomLeaveType,
  type CustomLeaveTypeColor,
  type EmployeeGender,
  type EmployeeLeaveBalanceSummary,
  type LeaveCreditMode,
  type LeavePolicy,
  type LeaveRequest,
  type MandatoryHoliday,
} from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';
import {
  exportLeaveBalancesExcel,
  exportLeaveBalancesPdf,
  exportLeavePolicyAndHolidaysPdf,
  exportLeaveRequestsExcel,
  exportLeaveRequestsPdf,
} from '@/lib/leave-export';
import { CompactSearchInput, matchesSearchQuery } from '@/components/CompactSearchInput';
import { LEAVE_COLOR_STYLES } from '@/components/employee/EmployeeLeaveTab';

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CUSTOM_COLOR_OPTIONS: CustomLeaveTypeColor[] = [
  'purple',
  'indigo',
  'teal',
  'cyan',
  'blue',
  'amber',
  'emerald',
  'rose',
];

interface LeaveOverviewResponse {
  year: number;
  current_year: number;
  current_ym: string;
  policy: LeavePolicy;
  custom_types?: CustomLeaveType[];
  holidays: MandatoryHoliday[];
  balances: EmployeeLeaveBalanceSummary[];
  requests: LeaveRequest[];
  weekly_off_days: number[];
}

export function LeavesTab({
  timezone,
  tenantName = 'Organization',
  tenantAddress,
  tenantGst,
  tenantLogoUrl,
  onPendingCountChange,
}: {
  timezone: string;
  tenantName?: string;
  tenantAddress?: string | null;
  tenantGst?: string | null;
  tenantLogoUrl?: string | null;
  onPendingCountChange?: (count: number) => void;
}) {
  const defaultYear = getLocalParts(new Date().toISOString(), timezone).year;
  const [year, setYear] = useState<number>(defaultYear);
  const [subTab, setSubTab] = useState<'requests' | 'balances' | 'policy'>('requests');
  const [overview, setOverview] = useState<LeaveOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);

  // Requests filter
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Approve / Reject / Cancel Approved modal
  const [reviewModal, setReviewModal] = useState<{
    request: LeaveRequest;
    action: 'approve' | 'reject' | 'cancel_approved';
  } | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  // Policy form
  const [editingBuiltinLabel, setEditingBuiltinLabel] = useState<
    null | 'el' | 'cl' | 'ml' | 'menstrual'
  >(null);
  const [policyForm, setPolicyForm] = useState<{
    el_credit_mode: LeaveCreditMode;
    el_annual_quota: string;
    el_monthly_credit: string;
    el_label: string;
    el_short: string;
    cl_credit_mode: LeaveCreditMode;
    cl_annual_quota: string;
    cl_monthly_credit: string;
    cl_label: string;
    cl_short: string;
    ml_credit_mode: LeaveCreditMode;
    ml_annual_quota: string;
    ml_monthly_credit: string;
    ml_label: string;
    ml_short: string;
    menstrual_leave_enabled: boolean;
    menstrual_monthly_credit: string;
    menstrual_label: string;
    menstrual_short: string;
    mandatory_leave_limit: string;
    apply_to_existing: boolean;
    credit_current_month: boolean;
  }>({
    el_credit_mode: DEFAULT_LEAVE_POLICY.el_credit_mode,
    el_annual_quota: String(DEFAULT_LEAVE_POLICY.el_annual_quota),
    el_monthly_credit: String(DEFAULT_LEAVE_POLICY.el_monthly_credit),
    el_label: DEFAULT_LEAVE_POLICY.el_label || 'Earned Leave',
    el_short: DEFAULT_LEAVE_POLICY.el_short || 'EL',
    cl_credit_mode: DEFAULT_LEAVE_POLICY.cl_credit_mode,
    cl_annual_quota: String(DEFAULT_LEAVE_POLICY.cl_annual_quota),
    cl_monthly_credit: String(DEFAULT_LEAVE_POLICY.cl_monthly_credit),
    cl_label: DEFAULT_LEAVE_POLICY.cl_label || 'Casual Leave',
    cl_short: DEFAULT_LEAVE_POLICY.cl_short || 'CL',
    ml_credit_mode: DEFAULT_LEAVE_POLICY.ml_credit_mode,
    ml_annual_quota: String(DEFAULT_LEAVE_POLICY.ml_annual_quota),
    ml_monthly_credit: String(DEFAULT_LEAVE_POLICY.ml_monthly_credit),
    ml_label: DEFAULT_LEAVE_POLICY.ml_label || 'Medical Leave',
    ml_short: DEFAULT_LEAVE_POLICY.ml_short || 'ML',
    menstrual_leave_enabled: DEFAULT_LEAVE_POLICY.menstrual_leave_enabled === 1,
    menstrual_monthly_credit: String(DEFAULT_LEAVE_POLICY.menstrual_monthly_credit),
    menstrual_label: DEFAULT_LEAVE_POLICY.menstrual_label || 'Menstrual Leave (Women)',
    menstrual_short: DEFAULT_LEAVE_POLICY.menstrual_short || 'MENS',
    mandatory_leave_limit: String(DEFAULT_LEAVE_POLICY.mandatory_leave_limit),
    apply_to_existing: true,
    credit_current_month: false,
  });
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Custom leave types create/edit modal
  const [customTypeModal, setCustomTypeModal] = useState<{
    mode: 'create' | 'edit';
    existing?: CustomLeaveType;
  } | null>(null);
  const [customTypeForm, setCustomTypeForm] = useState<{
    name: string;
    short_name: string;
    color: CustomLeaveTypeColor;
    credit_mode: LeaveCreditMode;
    annual_quota: string;
    monthly_credit: string;
    apply_to_existing: boolean;
    credit_current_month: boolean;
  }>({
    name: '',
    short_name: '',
    color: 'purple',
    credit_mode: 'annual',
    annual_quota: '5',
    monthly_credit: '0.5',
    apply_to_existing: true,
    credit_current_month: false,
  });
  const [savingCustomType, setSavingCustomType] = useState(false);

  // Mandatory holiday add form
  const [holidayDate, setHolidayDate] = useState(`${defaultYear}-01-26`);
  const [holidayName, setHolidayName] = useState('');
  const [addingHoliday, setAddingHoliday] = useState(false);

  // Per-employee balance modal
  const [editingBalance, setEditingBalance] = useState<EmployeeLeaveBalanceSummary | null>(null);
  const [balanceForm, setBalanceForm] = useState<{
    el_allocated: string;
    cl_allocated: string;
    ml_allocated: string;
    menstrual_allocated: string;
    el_monthly_rate: string;
    cl_monthly_rate: string;
    ml_monthly_rate: string;
    menstrual_monthly_rate: string;
    gender: '' | EmployeeGender;
    custom: Record<string, { allocated: string; monthly_rate: string }>;
  }>({
    el_allocated: '0',
    cl_allocated: '0',
    ml_allocated: '0',
    menstrual_allocated: '0',
    el_monthly_rate: '',
    cl_monthly_rate: '',
    ml_monthly_rate: '',
    menstrual_monthly_rate: '',
    gender: '',
    custom: {},
  });
  const [savingBalance, setSavingBalance] = useState(false);
  const [creditingMonthly, setCreditingMonthly] = useState(false);
  const [selectedRequestIds, setSelectedRequestIds] = useState<string[]>([]);
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  const loadOverview = useCallback(
    async (showLoadingSpinner = true) => {
      if (showLoadingSpinner) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setError(null);
      try {
        const res = await apiRequest<LeaveOverviewResponse>(
          `/api/admin/leaves/overview?year=${year}`
        );
        setOverview(res);
        const deletableSet = new Set(
          res.requests.filter((r) => r.status !== 'pending').map((r) => r.id)
        );
        setSelectedRequestIds((prev) => prev.filter((id) => deletableSet.has(id)));
        onPendingCountChange?.(res.requests.filter((r) => r.status === 'pending').length);
        setPolicyForm({
          el_credit_mode: res.policy.el_credit_mode,
          el_annual_quota: String(res.policy.el_annual_quota),
          el_monthly_credit: String(res.policy.el_monthly_credit),
          el_label: res.policy.el_label || 'Earned Leave',
          el_short: res.policy.el_short || 'EL',
          cl_credit_mode: res.policy.cl_credit_mode,
          cl_annual_quota: String(res.policy.cl_annual_quota),
          cl_monthly_credit: String(res.policy.cl_monthly_credit),
          cl_label: res.policy.cl_label || 'Casual Leave',
          cl_short: res.policy.cl_short || 'CL',
          ml_credit_mode: res.policy.ml_credit_mode,
          ml_annual_quota: String(res.policy.ml_annual_quota),
          ml_monthly_credit: String(res.policy.ml_monthly_credit),
          ml_label: res.policy.ml_label || 'Medical Leave',
          ml_short: res.policy.ml_short || 'ML',
          menstrual_leave_enabled: res.policy.menstrual_leave_enabled === 1,
          menstrual_monthly_credit: String(res.policy.menstrual_monthly_credit ?? 1),
          menstrual_label: res.policy.menstrual_label || 'Menstrual Leave (Women)',
          menstrual_short: res.policy.menstrual_short || 'MENS',
          mandatory_leave_limit: String(res.policy.mandatory_leave_limit),
          apply_to_existing: true,
          credit_current_month: false,
        });
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load leave overview');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [year, onPendingCountChange]
  );

  const handleSwitchSubTab = (next: 'requests' | 'balances' | 'policy') => {
    setSubTab(next);
    void loadOverview(false);
  };

  useEffect(() => {
    void loadOverview(true);
  }, [loadOverview]);

  useEffect(() => {
    setHolidayDate((prev) => `${year}-${prev.slice(5) || '01-26'}`);
  }, [year]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSavingPolicy(true);
    try {
      const res = await apiRequest<{
        policy: LeavePolicy;
        monthly_credit?: { creditedCount: number; currentYm: string } | null;
      }>('/api/admin/leaves/policy', {
        method: 'PUT',
        body: JSON.stringify({
          el_credit_mode: policyForm.el_credit_mode,
          el_annual_quota: Number(policyForm.el_annual_quota) || 0,
          el_monthly_credit: Number(policyForm.el_monthly_credit) || 0,
          el_label: policyForm.el_label.trim() || 'Earned Leave',
          el_short: policyForm.el_short.trim() || 'EL',
          cl_credit_mode: policyForm.cl_credit_mode,
          cl_annual_quota: Number(policyForm.cl_annual_quota) || 0,
          cl_monthly_credit: Number(policyForm.cl_monthly_credit) || 0,
          cl_label: policyForm.cl_label.trim() || 'Casual Leave',
          cl_short: policyForm.cl_short.trim() || 'CL',
          ml_credit_mode: policyForm.ml_credit_mode,
          ml_annual_quota: Number(policyForm.ml_annual_quota) || 0,
          ml_monthly_credit: Number(policyForm.ml_monthly_credit) || 0,
          ml_label: policyForm.ml_label.trim() || 'Medical Leave',
          ml_short: policyForm.ml_short.trim() || 'ML',
          menstrual_leave_enabled: policyForm.menstrual_leave_enabled ? 1 : 0,
          menstrual_monthly_credit: Number(policyForm.menstrual_monthly_credit) || 0,
          menstrual_label: policyForm.menstrual_label.trim() || 'Menstrual Leave (Women)',
          menstrual_short: policyForm.menstrual_short.trim() || 'MENS',
          mandatory_leave_limit: Math.min(
            365,
            Math.max(1, Number(policyForm.mandatory_leave_limit) || 10)
          ),
          apply_to_existing: policyForm.apply_to_existing,
          credit_current_month: policyForm.credit_current_month,
        }),
      });
      const creditNote =
        res.monthly_credit && res.monthly_credit.creditedCount > 0
          ? ` Credited ${res.monthly_credit.creditedCount} employee(s) for ${formatMonthLabel(
              res.monthly_credit.currentYm
            )}.`
          : '';
      setEditingBuiltinLabel(null);
      setNotice(`Leave policy saved.${creditNote}`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save leave policy');
    } finally {
      setSavingPolicy(false);
    }
  };

  const openCreateCustomType = () => {
    setCustomTypeModal({ mode: 'create' });
    setCustomTypeForm({
      name: '',
      short_name: '',
      color: 'purple',
      credit_mode: 'annual',
      annual_quota: '5',
      monthly_credit: '0.5',
      apply_to_existing: true,
      credit_current_month: false,
    });
  };

  const openEditCustomType = (ct: CustomLeaveType) => {
    setCustomTypeModal({ mode: 'edit', existing: ct });
    setCustomTypeForm({
      name: ct.name,
      short_name: ct.short_name,
      color: ct.color,
      credit_mode: ct.credit_mode,
      annual_quota: String(ct.annual_quota),
      monthly_credit: String(ct.monthly_credit),
      apply_to_existing: true,
      credit_current_month: false,
    });
  };

  const handleSaveCustomType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customTypeModal) return;
    setError(null);
    setNotice(null);
    setSavingCustomType(true);
    try {
      const payload = {
        name: customTypeForm.name.trim(),
        short_name: customTypeForm.short_name.trim().toUpperCase(),
        color: customTypeForm.color,
        credit_mode: customTypeForm.credit_mode,
        annual_quota: Number(customTypeForm.annual_quota) || 0,
        monthly_credit: Number(customTypeForm.monthly_credit) || 0,
        apply_to_existing: customTypeForm.apply_to_existing,
        credit_current_month: customTypeForm.credit_current_month,
      };
      if (customTypeModal.mode === 'create') {
        await apiRequest('/api/admin/leaves/types', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice(`Created leave type "${payload.name} (${payload.short_name})".`);
      } else if (customTypeModal.existing) {
        await apiRequest(`/api/admin/leaves/types/${customTypeModal.existing.id}`, {
          method: 'PUT',
          body: JSON.stringify({ ...payload, is_active: 1 }),
        });
        setNotice(`Updated leave type "${payload.name} (${payload.short_name})".`);
      }
      setCustomTypeModal(null);
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save custom leave type');
    } finally {
      setSavingCustomType(false);
    }
  };

  const handleDeleteCustomType = async (ct: CustomLeaveType) => {
    if (!window.confirm(`Remove leave type "${ct.name} (${ct.short_name})"?`)) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ archived?: boolean }>(
        `/api/admin/leaves/types/${ct.id}`,
        { method: 'DELETE' }
      );
      setNotice(
        res.archived
          ? `Archived "${ct.name}" (past requests preserved).`
          : `Removed "${ct.name}".`
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove leave type');
    }
  };

  const handleAddHoliday = async (date: string, name: string) => {
    setError(null);
    setNotice(null);
    setAddingHoliday(true);
    try {
      await apiRequest('/api/admin/leaves/holidays', {
        method: 'POST',
        body: JSON.stringify({ holiday_date: date, name: name.trim() }),
      });
      setHolidayName('');
      setNotice(`Added mandatory holiday: ${name.trim()} (${formatIsoDateToDDMMYYYY(date)})`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add mandatory holiday');
    } finally {
      setAddingHoliday(false);
    }
  };

  const handleDeleteHoliday = async (h: MandatoryHoliday) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/leaves/holidays/${h.id}`, { method: 'DELETE' });
      setNotice(`Removed ${h.name}`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove holiday');
    }
  };

  const openEditBalance = (b: EmployeeLeaveBalanceSummary) => {
    setEditingBalance(b);
    const customMap: Record<string, { allocated: string; monthly_rate: string }> = {};
    for (const ct of activeCustomTypes) {
      const cb = b.custom?.[ct.code];
      customMap[ct.code] = {
        allocated: String(cb?.allocated ?? 0),
        monthly_rate:
          cb?.monthly_rate !== null && cb?.monthly_rate !== undefined ? String(cb.monthly_rate) : '',
      };
    }
    setBalanceForm({
      el_allocated: String(b.el.allocated),
      cl_allocated: String(b.cl.allocated),
      ml_allocated: String(b.ml.allocated),
      menstrual_allocated: String(b.menstrual?.allocated ?? 0),
      el_monthly_rate: b.el.monthly_rate !== null ? String(b.el.monthly_rate) : '',
      cl_monthly_rate: b.cl.monthly_rate !== null ? String(b.cl.monthly_rate) : '',
      ml_monthly_rate: b.ml.monthly_rate !== null ? String(b.ml.monthly_rate) : '',
      menstrual_monthly_rate:
        b.menstrual?.monthly_rate !== null && b.menstrual?.monthly_rate !== undefined
          ? String(b.menstrual.monthly_rate)
          : '',
      gender: b.gender || '',
      custom: customMap,
    });
  };

  const handleToggleFemaleEligibility = async (b: EmployeeLeaveBalanceSummary) => {
    setError(null);
    setNotice(null);
    const nextGender: EmployeeGender | null = b.gender === 'female' ? null : 'female';
    try {
      await apiRequest(`/api/admin/leaves/balances/${b.employee_id}`, {
        method: 'PUT',
        body: JSON.stringify({
          year,
          el_allocated: b.el.allocated,
          cl_allocated: b.cl.allocated,
          ml_allocated: b.ml.allocated,
          menstrual_allocated: b.menstrual?.allocated ?? 0,
          gender: nextGender,
        }),
      });
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update employee eligibility');
    }
  };

  const handleSaveBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBalance) return;
    setError(null);
    setNotice(null);
    setSavingBalance(true);
    try {
      const custom_balances: Record<
        string,
        { allocated: number; monthly_rate: number | null }
      > = {};
      for (const [code, val] of Object.entries(balanceForm.custom)) {
        custom_balances[code] = {
          allocated: Number(val.allocated) || 0,
          monthly_rate: val.monthly_rate.trim() === '' ? null : Number(val.monthly_rate),
        };
      }
      await apiRequest(`/api/admin/leaves/balances/${editingBalance.employee_id}`, {
        method: 'PUT',
        body: JSON.stringify({
          year,
          el_allocated: Number(balanceForm.el_allocated) || 0,
          cl_allocated: Number(balanceForm.cl_allocated) || 0,
          ml_allocated: Number(balanceForm.ml_allocated) || 0,
          menstrual_allocated: Number(balanceForm.menstrual_allocated) || 0,
          el_monthly_rate:
            balanceForm.el_monthly_rate.trim() === ''
              ? null
              : Number(balanceForm.el_monthly_rate),
          cl_monthly_rate:
            balanceForm.cl_monthly_rate.trim() === ''
              ? null
              : Number(balanceForm.cl_monthly_rate),
          ml_monthly_rate:
            balanceForm.ml_monthly_rate.trim() === ''
              ? null
              : Number(balanceForm.ml_monthly_rate),
          menstrual_monthly_rate:
            balanceForm.menstrual_monthly_rate.trim() === ''
              ? null
              : Number(balanceForm.menstrual_monthly_rate),
          gender: balanceForm.gender || null,
          custom_balances,
        }),
      });
      setNotice(`Updated leave quota for ${editingBalance.name || editingBalance.emp_code}`);
      setEditingBalance(null);
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update employee leave quota');
    } finally {
      setSavingBalance(false);
    }
  };

  const handleCreditMonthlyNow = async () => {
    setError(null);
    setNotice(null);
    setCreditingMonthly(true);
    try {
      const res = await apiRequest<{ credited_count: number; current_ym: string }>(
        '/api/admin/leaves/credit-monthly',
        { method: 'POST' }
      );
      if (res.credited_count === 0) {
        setNotice(
          `All active employees are already credited for ${formatMonthLabel(res.current_ym)}.`
        );
      } else {
        setNotice(
          `Credited monthly leave for ${formatMonthLabel(res.current_ym)} to ${res.credited_count} employee(s).`
        );
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to credit monthly leave');
    } finally {
      setCreditingMonthly(false);
    }
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewModal) return;
    setError(null);
    setNotice(null);
    setSubmittingReview(true);
    try {
      const endpointAction =
        reviewModal.action === 'cancel_approved' ? 'cancel' : reviewModal.action;
      const res = await apiRequest<{ credited_back_days?: number }>(
        `/api/admin/leaves/requests/${reviewModal.request.id}/${endpointAction}`,
        {
          method: 'POST',
          body: JSON.stringify({
            review_comment: reviewComment.trim() || undefined,
          }),
        }
      );
      if (reviewModal.action === 'cancel_approved') {
        const credited = formatLeaveDays(res.credited_back_days ?? reviewModal.request.days_count);
        setNotice(
          `Approved leave cancelled for ${reviewModal.request.employee_name} (${credited} day(s) credited back).`
        );
      } else {
        setNotice(
          `Leave request ${reviewModal.action === 'approve' ? 'approved' : 'rejected'} for ${
            reviewModal.request.employee_name
          }.`
        );
      }
      setReviewModal(null);
      setReviewComment('');
      await loadOverview();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to submit leave decision');
    } finally {
      setSubmittingReview(false);
    }
  };

  const requests = overview?.requests ?? [];
  const pendingCount = requests.filter((r) => r.status === 'pending').length;
  const filteredRequests = requests.filter((r) => {
    if (statusFilter !== 'all' && r.status !== statusFilter) return false;
    return matchesSearchQuery(searchQuery, [r.employee_name, r.emp_code, r.apply_comment]);
  });
  const deletableFilteredIds = filteredRequests
    .filter((r) => r.status !== 'pending')
    .map((r) => r.id);
  const allVisibleDeletableSelected =
    deletableFilteredIds.length > 0 &&
    deletableFilteredIds.every((id) => selectedRequestIds.includes(id));

  const toggleSelectRequest = (id: string) => {
    setSelectedRequestIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAllVisible = () => {
    if (deletableFilteredIds.length === 0) return;
    setSelectedRequestIds((prev) => {
      if (allVisibleDeletableSelected) {
        const removeSet = new Set(deletableFilteredIds);
        return prev.filter((id) => !removeSet.has(id));
      }
      const next = new Set(prev);
      for (const id of deletableFilteredIds) next.add(id);
      return Array.from(next);
    });
  };

  const handleConfirmBulkDelete = async () => {
    if (selectedRequestIds.length === 0) return;
    setError(null);
    setNotice(null);
    setBulkDeleting(true);
    try {
      const res = await apiRequest<{ deleted_count: number; skipped_pending_count?: number }>(
        '/api/admin/leaves/requests/bulk-delete',
        {
          method: 'POST',
          body: JSON.stringify({ request_ids: selectedRequestIds }),
        }
      );
      setSelectedRequestIds([]);
      setBulkDeleteConfirmOpen(false);
      setNotice(
        `Deleted ${res.deleted_count} leave request record(s). Leave balances were kept unchanged.`
      );
      await loadOverview(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete selected leave requests');
    } finally {
      setBulkDeleting(false);
    }
  };

  const balances = (overview?.balances ?? []).filter((b) =>
    matchesSearchQuery(searchQuery, [b.name, b.emp_code])
  );

  const policy = overview?.policy;
  const customTypes = overview?.custom_types ?? [];
  const activeCustomTypes = customTypes.filter((ct) => ct.is_active === 1);
  const hasMonthlyMode = Boolean(
    policy &&
      (policy.el_credit_mode === 'monthly' ||
        policy.cl_credit_mode === 'monthly' ||
        policy.ml_credit_mode === 'monthly' ||
        policy.menstrual_leave_enabled === 1 ||
        activeCustomTypes.some((ct) => ct.credit_mode === 'monthly'))
  );
  const currentYm = overview?.current_ym ?? `${defaultYear}-01`;
  const uncreditedCount = (overview?.balances ?? []).filter(
    (b) => !b.last_credited_ym || b.last_credited_ym < currentYm
  ).length;

  const holidays = overview?.holidays ?? [];
  const holidayDatesSet = new Set(holidays.map((h) => h.holiday_date));
  const holidayPresets = getCommonMandatoryHolidayPresets(year);
  const weeklyOffLabels = (overview?.weekly_off_days ?? []).map((d) => WEEKDAY_NAMES[d] ?? String(d));
  const exportBrand = { tenantName, tenantAddress, tenantGst, tenantLogoUrl };

  const runExport = async (mode: 'excel' | 'pdf', fn: () => Promise<void>) => {
    setError(null);
    setExporting(mode);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to export ${mode.toUpperCase()}`);
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="shrink-0 rounded-lg p-1 text-emerald-700 hover:bg-emerald-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-white p-3 shadow-sm sm:gap-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => handleSwitchSubTab('requests')}
            title="Leave Requests"
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition sm:px-3.5 ${
              subTab === 'requests'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <CalendarCheck2 className="h-3.5 w-3.5" />
            <span className="sm:hidden">Requests</span>
            <span className="hidden sm:inline">Leave Requests</span>
            {pendingCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                  subTab === 'requests'
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-amber-500 text-white'
                }`}
              >
                {pendingCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => handleSwitchSubTab('balances')}
            title="Employee Quotas & Credit"
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition sm:px-3.5 ${
              subTab === 'balances'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            <span className="sm:hidden">Quotas</span>
            <span className="hidden sm:inline">Employee Quotas &amp; Credit</span>
          </button>
          <button
            type="button"
            onClick={() => handleSwitchSubTab('policy')}
            title={`Policy & Mandatory Holidays (${holidays.length}/${policy?.mandatory_leave_limit ?? 10})`}
            aria-label="Policy and Mandatory Holidays"
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition sm:px-3.5 ${
              subTab === 'policy'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Settings className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
            <span className="hidden sm:inline">
              Policy &amp; Mandatory Holidays ({holidays.length}/
              {policy?.mandatory_leave_limit ?? 10})
            </span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => void loadOverview(false)}
            disabled={loading || refreshing}
            title="Refresh leave requests & balances"
            aria-label="Refresh leave data"
            className="inline-flex items-center justify-center rounded-xl border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || refreshing ? 'animate-spin' : ''}`} />
          </button>
          <label className="hidden text-xs font-medium text-slate-500 sm:inline">Year:</label>
          <select
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            aria-label="Select Year"
            className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-800 sm:px-3"
          >
            {[defaultYear - 1, defaultYear, defaultYear + 1].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading && !overview ? (
        <div className="rounded-2xl bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
          Loading leave data...
        </div>
      ) : subTab === 'requests' ? (
        <section className="space-y-4 rounded-2xl bg-white p-4 shadow-sm">
          <div className="space-y-2 sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-2 sm:space-y-0">
            <div className="flex w-full items-center gap-1.5 sm:w-auto sm:gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="shrink-0 rounded-xl border border-slate-200 px-2 py-2 text-xs font-medium sm:px-3"
              >
                <option value="all">All Statuses</option>
                <option value="pending">Pending ({pendingCount})</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <CompactSearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Employee or comment..."
                ariaLabel="Search leave requests"
                className="min-w-0 flex-1 sm:w-56 sm:flex-none"
              />
              <button
                type="button"
                disabled={exporting !== null}
                onClick={() =>
                  void runExport('excel', () =>
                    exportLeaveRequestsExcel({
                      year,
                      requests: filteredRequests,
                      policy,
                      customTypes,
                      timezone,
                      tenantName,
                    })
                  )
                }
                title="Export Leave Requests to Excel"
                aria-label="Export Leave Requests to Excel"
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 sm:hidden"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={exporting !== null}
                onClick={() =>
                  void runExport('pdf', () =>
                    exportLeaveRequestsPdf({
                      year,
                      statusFilter,
                      requests: filteredRequests,
                      policy,
                      customTypes,
                      timezone,
                      brand: exportBrand,
                    })
                  )
                }
                title="Export Leave Requests to PDF"
                aria-label="Export Leave Requests to PDF"
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 sm:hidden"
              >
                <FileText className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                {deletableFilteredIds.length > 0 && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100">
                    <input
                      type="checkbox"
                      checked={allVisibleDeletableSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label="Select all completed leave requests"
                      className="h-3.5 w-3.5 rounded border-slate-300 text-red-600 focus:ring-red-500"
                    />
                    <span>Select completed ({deletableFilteredIds.length})</span>
                  </label>
                )}
                <span className="text-[11px] text-slate-500 sm:text-xs">
                  Showing {filteredRequests.length} request(s) for {year}
                </span>
              </div>
              <button
                type="button"
                disabled={exporting !== null}
                onClick={() =>
                  void runExport('excel', () =>
                    exportLeaveRequestsExcel({
                      year,
                      requests: filteredRequests,
                      policy,
                      customTypes,
                      timezone,
                      tenantName,
                    })
                  )
                }
                title="Export Leave Requests to Excel"
                aria-label="Export Leave Requests to Excel"
                className="hidden items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 sm:inline-flex"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>{exporting === 'excel' ? '...' : 'Excel'}</span>
              </button>
              <button
                type="button"
                disabled={exporting !== null}
                onClick={() =>
                  void runExport('pdf', () =>
                    exportLeaveRequestsPdf({
                      year,
                      statusFilter,
                      requests: filteredRequests,
                      policy,
                      customTypes,
                      timezone,
                      brand: exportBrand,
                    })
                  )
                }
                title="Export Leave Requests to PDF"
                aria-label="Export Leave Requests to PDF"
                className="hidden items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 sm:inline-flex"
              >
                <FileText className="h-3.5 w-3.5" />
                <span>{exporting === 'pdf' ? '...' : 'PDF'}</span>
              </button>
            </div>
          </div>

          {selectedRequestIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs">
              <span className="font-semibold text-red-900">
                {selectedRequestIds.length} leave request(s) selected
                <span className="ml-1.5 hidden font-normal text-red-700 sm:inline">
                  (balances will stay unchanged)
                </span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={bulkDeleting}
                  onClick={() => setBulkDeleteConfirmOpen(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {bulkDeleting ? 'Deleting...' : 'Delete Selected'}
                </button>
                <button
                  type="button"
                  disabled={bulkDeleting}
                  onClick={() => setSelectedRequestIds([])}
                  className="rounded-lg border border-red-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          <div className="space-y-3">
            {filteredRequests.map((r) => {
              const isPending = r.status === 'pending';
              const isSelected = !isPending && selectedRequestIds.includes(r.id);
              return (
              <div
                key={r.id}
                className={`rounded-xl border p-4 transition ${
                  isSelected
                    ? 'border-red-300 bg-red-50/30'
                    : isPending
                      ? 'border-amber-200 bg-amber-50/40'
                      : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={isPending}
                      onChange={() => {
                        if (!isPending) toggleSelectRequest(r.id);
                      }}
                      title={
                        isPending
                          ? 'Pending requests cannot be deleted — approve or reject first'
                          : 'Select request for deletion'
                      }
                      aria-label={
                        isPending
                          ? `Pending request for ${r.employee_name} cannot be deleted`
                          : `Select leave request for ${r.employee_name}`
                      }
                      className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-red-600 focus:ring-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                    />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-slate-900">{r.employee_name}</span>
                      <span className="font-mono text-xs text-slate-500">({r.emp_code})</span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          LEAVE_COLOR_STYLES[getLeaveTypeColor(r.leave_type, customTypes)].badge
                        }`}
                      >
                        {getLeaveTypeShortLabel(r.leave_type, policy, customTypes)}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                          r.status === 'pending'
                            ? 'bg-amber-100 text-amber-800'
                            : r.status === 'approved'
                              ? 'bg-emerald-100 text-emerald-800'
                              : r.status === 'rejected'
                                ? 'bg-red-100 text-red-700'
                                : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {r.status}
                      </span>
                    </div>
                    <p className="text-xs font-medium text-slate-700">
                      {r.from_date === r.to_date
                        ? formatIsoDateToDDMMYYYY(r.from_date)
                        : `${formatIsoDateToDDMMYYYY(r.from_date)} → ${formatIsoDateToDDMMYYYY(
                            r.to_date
                          )}`}{' '}
                      &middot;{' '}
                      <strong>
                        {formatLeaveDays(r.days_count)}{' '}
                        {r.days_count === 1 || r.days_count === 0.5 ? 'day' : 'days'}
                      </strong>
                      {r.is_half_day === 1 && (
                        <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                          Half Day (
                          {r.half_day_session === 'second_half' ? 'Second Half' : 'First Half'})
                        </span>
                      )}
                    </p>
                    {r.excluded_days_note && (
                      <p className="text-[11px] text-slate-500">{r.excluded_days_note}</p>
                    )}
                    {r.apply_comment && (
                      <div className="mt-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
                        <span className="font-semibold text-slate-500">Employee comment: </span>
                        {r.apply_comment}
                      </div>
                    )}
                    {r.review_comment && (
                      <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                        <span className="font-semibold text-slate-500">
                          Admin comment{r.reviewed_by_name ? ` (${r.reviewed_by_name})` : ''}:{' '}
                        </span>
                        {r.review_comment}
                      </div>
                    )}
                    <p className="text-[11px] text-slate-400">
                      Applied {formatDateTimeDDMMYYYY12Hr(r.created_at, timezone)}
                      {r.reviewed_at
                        ? ` · Reviewed ${formatDateTimeDDMMYYYY12Hr(r.reviewed_at, timezone)}`
                        : ''}
                    </p>
                  </div>
                  </div>

                  {r.status === 'pending' ? (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setReviewModal({ request: r, action: 'approve' });
                          setReviewComment('');
                        }}
                        className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReviewModal({ request: r, action: 'reject' });
                          setReviewComment('');
                        }}
                        className="inline-flex items-center gap-1 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                      >
                        <X className="h-3.5 w-3.5" /> Reject
                      </button>
                    </div>
                  ) : (
                    r.status === 'approved' && (
                      <div className="flex shrink-0 items-center gap-2">
                        {r.can_admin_cancel ? (
                          <button
                            type="button"
                            onClick={() => {
                              setReviewModal({ request: r, action: 'cancel_approved' });
                              setReviewComment('');
                            }}
                            title={`Cancel approved leave before shift start (${r.shift_start_time || '09:30'})`}
                            className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <X className="h-3.5 w-3.5" /> Cancel Leave
                          </button>
                        ) : (
                          <span
                            title={`Approved leave can only be cancelled before shift start (${r.shift_start_time || '09:30'} on ${formatIsoDateToDDMMYYYY(r.from_date)})`}
                            className="rounded-lg bg-slate-100 px-2.5 py-1 text-[10px] font-medium text-slate-500"
                          >
                            Shift started
                          </span>
                        )}
                      </div>
                    )
                  )}
                </div>
              </div>
              );
            })}
            {filteredRequests.length === 0 && (
              <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-xs text-slate-500">
                No leave requests match the current filters for {year}.
              </div>
            )}
          </div>
        </section>
      ) : subTab === 'balances' ? (
        <section className="space-y-4 rounded-2xl bg-white p-4 shadow-sm">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex w-full items-center gap-1.5 sm:w-auto sm:gap-2">
                <CompactSearchInput
                  value={searchQuery}
                  onChange={setSearchQuery}
                  placeholder="Search employee..."
                  ariaLabel="Search employees in leave quotas"
                  className="min-w-0 flex-1 sm:w-56 sm:flex-none"
                />
                <button
                  type="button"
                  disabled={exporting !== null}
                  onClick={() =>
                    void runExport('excel', () =>
                      exportLeaveBalancesExcel({
                        year,
                        balances,
                        policy,
                        customTypes,
                        menstrualEnabled: policy?.menstrual_leave_enabled === 1,
                        tenantName,
                      })
                    )
                  }
                  title="Export Leave Quotas to Excel"
                  aria-label="Export Leave Quotas to Excel"
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 sm:py-1.5"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {exporting === 'excel' ? '...' : 'Excel'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={exporting !== null}
                  onClick={() =>
                    void runExport('pdf', () =>
                      exportLeaveBalancesPdf({
                        year,
                        balances,
                        policy,
                        customTypes,
                        menstrualEnabled: policy?.menstrual_leave_enabled === 1,
                        brand: exportBrand,
                      })
                    )
                  }
                  title="Export Leave Quotas to PDF"
                  aria-label="Export Leave Quotas to PDF"
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 sm:py-1.5"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {exporting === 'pdf' ? '...' : 'PDF'}
                  </span>
                </button>
              </div>
              {hasMonthlyMode && (
                <button
                  type="button"
                  disabled={creditingMonthly}
                  onClick={handleCreditMonthlyNow}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {creditingMonthly
                    ? 'Crediting...'
                    : uncreditedCount > 0
                      ? `Credit ${formatMonthLabel(currentYm)} Now (${uncreditedCount} due)`
                      : `${formatMonthLabel(currentYm)} Credited`}
                </button>
              )}
            </div>

            {policy && (
              <p className="text-[11px] text-slate-500 sm:text-xs">
                Policy:{' '}
                <strong>
                  {getLeaveTypeShortLabel('el', policy)}{' '}
                  {policy.el_credit_mode === 'monthly'
                    ? `+${policy.el_monthly_credit}/mo`
                    : `${policy.el_annual_quota}/yr`}
                </strong>{' '}
                &middot;{' '}
                <strong>
                  {getLeaveTypeShortLabel('cl', policy)}{' '}
                  {policy.cl_credit_mode === 'monthly'
                    ? `+${policy.cl_monthly_credit}/mo`
                    : `${policy.cl_annual_quota}/yr`}
                </strong>{' '}
                &middot;{' '}
                <strong>
                  {getLeaveTypeShortLabel('ml', policy)}{' '}
                  {policy.ml_credit_mode === 'monthly'
                    ? `+${policy.ml_monthly_credit}/mo`
                    : `${policy.ml_annual_quota}/yr`}
                </strong>
                {policy.menstrual_leave_enabled === 1 && (
                  <>
                    {' '}
                    &middot;{' '}
                    <strong className="text-rose-700">
                      {getLeaveTypeShortLabel('menstrual', policy)} +{policy.menstrual_monthly_credit}/mo
                    </strong>
                  </>
                )}
                {activeCustomTypes.map((ct) => (
                  <span key={ct.id}>
                    {' '}
                    &middot;{' '}
                    <strong>
                      {ct.short_name}{' '}
                      {ct.credit_mode === 'monthly'
                        ? `+${ct.monthly_credit}/mo`
                        : `${ct.annual_quota}/yr`}
                    </strong>
                  </span>
                ))}
              </p>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2.5">Employee</th>
                  <th className="px-3 py-2.5">{getLeaveTypeFullLabel('el', policy)}</th>
                  <th className="px-3 py-2.5">{getLeaveTypeFullLabel('cl', policy)}</th>
                  <th className="px-3 py-2.5">{getLeaveTypeFullLabel('ml', policy)}</th>
                  {policy?.menstrual_leave_enabled === 1 && (
                    <th className="px-3 py-2.5 text-rose-700">
                      {getLeaveTypeFullLabel('menstrual', policy)}
                    </th>
                  )}
                  {activeCustomTypes.map((ct) => (
                    <th key={ct.id} className="px-3 py-2.5">
                      {ct.name} ({ct.short_name})
                    </th>
                  ))}
                  <th className="px-3 py-2.5">Last Monthly Credit</th>
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {balances.map((b) => (
                  <tr key={b.employee_id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-semibold text-slate-900">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>{b.name}</span>
                        {b.gender === 'female' ? (
                          <button
                            type="button"
                            onClick={() => void handleToggleFemaleEligibility(b)}
                            title="Women employee (eligible for Menstrual Leave) — click to clear"
                            className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            Female
                          </button>
                        ) : policy?.menstrual_leave_enabled === 1 ? (
                          <button
                            type="button"
                            onClick={() => void handleToggleFemaleEligibility(b)}
                            title="Click to mark as Women employee for Menstrual Leave"
                            className="rounded-full border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            {b.gender === 'male' ? 'Male' : 'Mark Female'}
                          </button>
                        ) : null}
                      </div>
                      <div className="font-mono text-[11px] font-normal text-slate-500">
                        {b.emp_code}
                      </div>
                    </td>
                    {(['el', 'cl', 'ml'] as const).map((lt) => {
                      const s = b[lt];
                      return (
                        <td key={lt} className="px-3 py-2.5">
                          <div className="font-semibold text-slate-900">
                            {formatLeaveDays(s.remaining)}{' '}
                            <span className="font-normal text-slate-400">
                              / {formatLeaveDays(s.allocated)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Used: {formatLeaveDays(s.used)}
                            {s.pending > 0 ? ` · Pending: ${formatLeaveDays(s.pending)}` : ''}
                            {s.monthly_rate !== null ? ` · +${s.monthly_rate}/mo` : ''}
                          </div>
                        </td>
                      );
                    })}
                    {policy?.menstrual_leave_enabled === 1 && (
                      <td className="px-3 py-2.5">
                        {b.gender === 'female' ? (
                          <>
                            <div className="font-semibold text-rose-800">
                              {formatLeaveDays(b.menstrual?.remaining ?? 0)}{' '}
                              <span className="font-normal text-slate-400">
                                / {formatLeaveDays(b.menstrual?.allocated ?? 0)}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Used: {formatLeaveDays(b.menstrual?.used ?? 0)}
                              {(b.menstrual?.pending ?? 0) > 0
                                ? ` · Pending: ${formatLeaveDays(b.menstrual!.pending)}`
                                : ''}
                              {b.menstrual?.monthly_rate !== null &&
                              b.menstrual?.monthly_rate !== undefined
                                ? ` · +${b.menstrual.monthly_rate}/mo`
                                : ''}
                            </div>
                          </>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    )}
                    {activeCustomTypes.map((ct) => {
                      const cb = b.custom?.[ct.code];
                      return (
                        <td key={ct.id} className="px-3 py-2.5">
                          <div className="font-semibold text-slate-900">
                            {formatLeaveDays(cb?.remaining ?? 0)}{' '}
                            <span className="font-normal text-slate-400">
                              / {formatLeaveDays(cb?.allocated ?? 0)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Used: {formatLeaveDays(cb?.used ?? 0)}
                            {(cb?.pending ?? 0) > 0
                              ? ` · Pending: ${formatLeaveDays(cb!.pending)}`
                              : ''}
                            {cb?.monthly_rate !== null && cb?.monthly_rate !== undefined
                              ? ` · +${cb.monthly_rate}/mo`
                              : ''}
                          </div>
                        </td>
                      );
                    })}
                    <td className="px-3 py-2.5 text-slate-600">
                      {b.last_credited_ym ? formatMonthLabel(b.last_credited_ym) : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => openEditBalance(b)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Edit3 className="h-3 w-3" /> Edit Quota
                      </button>
                    </td>
                  </tr>
                ))}
                {balances.length === 0 && (
                  <tr>
                    <td
                      colSpan={
                        (policy?.menstrual_leave_enabled === 1 ? 7 : 6) + activeCustomTypes.length
                      }
                      className="px-4 py-8 text-center text-slate-500"
                    >
                      No active employees match the search.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-5">
            <form onSubmit={handleSavePolicy} className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Leave Quotas &amp; Credit Schedule
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Configure annual/monthly quotas or click the edit icon to rename any leave tile
                    (e.g. Just Leaves, Sick Leave).
                  </p>
                </div>
                {policy && (
                  <button
                    type="button"
                    disabled={exporting !== null}
                    onClick={() =>
                      void runExport('pdf', () =>
                        exportLeavePolicyAndHolidaysPdf({
                          year,
                          policy,
                          customTypes,
                          holidays,
                          weeklyOffDays: overview?.weekly_off_days ?? [],
                          brand: exportBrand,
                          includeQuotaPolicy: true,
                        })
                      )
                    }
                    title="Export Leave Policy & Mandatory Holidays PDF to print/publish"
                    aria-label="Export Leave Policy & Mandatory Holidays PDF"
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">
                      {exporting === 'pdf' ? '...' : 'Export PDF'}
                    </span>
                  </button>
                )}
              </div>

              {(['el', 'cl', 'ml'] as const).map((lt) => {
                const modeKey = `${lt}_credit_mode` as
                  | 'el_credit_mode'
                  | 'cl_credit_mode'
                  | 'ml_credit_mode';
                const annualKey = `${lt}_annual_quota` as
                  | 'el_annual_quota'
                  | 'cl_annual_quota'
                  | 'ml_annual_quota';
                const monthlyKey = `${lt}_monthly_credit` as
                  | 'el_monthly_credit'
                  | 'cl_monthly_credit'
                  | 'ml_monthly_credit';
                const labelKey = `${lt}_label` as 'el_label' | 'cl_label' | 'ml_label';
                const shortKey = `${lt}_short` as 'el_short' | 'cl_short' | 'ml_short';
                const mode = policyForm[modeKey];
                const isEditingTitle = editingBuiltinLabel === lt;
                const theme =
                  lt === 'el'
                    ? { box: 'border-blue-200 bg-blue-50/50', title: 'text-blue-900' }
                    : lt === 'cl'
                      ? { box: 'border-amber-200 bg-amber-50/50', title: 'text-amber-900' }
                      : { box: 'border-emerald-200 bg-emerald-50/50', title: 'text-emerald-900' };
                return (
                  <div
                    key={lt}
                    className={`space-y-2 rounded-xl border p-3 ${theme.box}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`text-xs font-bold ${theme.title}`}>
                          {policyForm[labelKey]} ({policyForm[shortKey]})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingBuiltinLabel((prev) => (prev === lt ? null : lt))
                          }
                          title="Rename leave title / short code"
                          aria-label={`Rename ${policyForm[labelKey]}`}
                          className="rounded-md p-1 text-slate-500 hover:bg-white/80 hover:text-slate-900"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5 text-[11px] font-semibold">
                        <button
                          type="button"
                          onClick={() => setPolicyForm((f) => ({ ...f, [modeKey]: 'annual' }))}
                          className={`rounded-md px-2.5 py-1 transition ${
                            mode === 'annual'
                              ? 'bg-white text-blue-600 shadow-sm'
                              : 'text-slate-600'
                          }`}
                        >
                          Annual
                        </button>
                        <button
                          type="button"
                          onClick={() => setPolicyForm((f) => ({ ...f, [modeKey]: 'monthly' }))}
                          className={`rounded-md px-2.5 py-1 transition ${
                            mode === 'monthly'
                              ? 'bg-white text-blue-600 shadow-sm'
                              : 'text-slate-600'
                          }`}
                        >
                          Monthly Auto-Credit
                        </button>
                      </div>
                    </div>

                    {isEditingTitle && (
                      <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-white p-2">
                        <label className="col-span-2 text-[11px] font-medium text-slate-600">
                          Display Title
                          <input
                            type="text"
                            maxLength={40}
                            value={policyForm[labelKey]}
                            onChange={(e) =>
                              setPolicyForm((f) => ({ ...f, [labelKey]: e.target.value }))
                            }
                            className="mt-0.5 w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-900"
                          />
                        </label>
                        <label className="text-[11px] font-medium text-slate-600">
                          Short Code
                          <input
                            type="text"
                            maxLength={12}
                            value={policyForm[shortKey]}
                            onChange={(e) =>
                              setPolicyForm((f) => ({ ...f, [shortKey]: e.target.value }))
                            }
                            className="mt-0.5 w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold uppercase text-slate-900"
                          />
                        </label>
                      </div>
                    )}

                    {mode === 'annual' ? (
                      <label className="block text-xs text-slate-600">
                        Annual Quota (days/year)
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          max="365"
                          required
                          value={policyForm[annualKey]}
                          onChange={(e) =>
                            setPolicyForm((f) => ({ ...f, [annualKey]: e.target.value }))
                          }
                          className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-900"
                        />
                      </label>
                    ) : (
                      <label className="block text-xs text-slate-600">
                        Monthly Credit (days added on 1st of every month)
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          max="31"
                          required
                          value={policyForm[monthlyKey]}
                          onChange={(e) =>
                            setPolicyForm((f) => ({ ...f, [monthlyKey]: e.target.value }))
                          }
                          className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-900"
                        />
                      </label>
                    )}
                  </div>
                );
              })}

              <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-rose-900">
                      {policyForm.menstrual_label} ({policyForm.menstrual_short})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setEditingBuiltinLabel((prev) =>
                          prev === 'menstrual' ? null : 'menstrual'
                        )
                      }
                      title="Rename Menstrual Leave title / short code"
                      aria-label="Rename Menstrual Leave"
                      className="rounded-md p-1 text-rose-600 hover:bg-white/80 hover:text-rose-900"
                    >
                      <Edit3 className="h-3 w-3" />
                    </button>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Enable Menstrual Leave"
                    checked={policyForm.menstrual_leave_enabled}
                    onChange={(e) =>
                      setPolicyForm((f) => ({
                        ...f,
                        menstrual_leave_enabled: e.target.checked,
                      }))
                    }
                  />
                </div>
                {editingBuiltinLabel === 'menstrual' && (
                  <div className="grid grid-cols-3 gap-2 rounded-lg border border-rose-200 bg-white p-2">
                    <label className="col-span-2 text-[11px] font-medium text-slate-600">
                      Display Title
                      <input
                        type="text"
                        maxLength={40}
                        value={policyForm.menstrual_label}
                        onChange={(e) =>
                          setPolicyForm((f) => ({ ...f, menstrual_label: e.target.value }))
                        }
                        className="mt-0.5 w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-900"
                      />
                    </label>
                    <label className="text-[11px] font-medium text-slate-600">
                      Short Code
                      <input
                        type="text"
                        maxLength={12}
                        value={policyForm.menstrual_short}
                        onChange={(e) =>
                          setPolicyForm((f) => ({ ...f, menstrual_short: e.target.value }))
                        }
                        className="mt-0.5 w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold uppercase text-slate-900"
                      />
                    </label>
                  </div>
                )}
                <p className="text-[11px] text-rose-800/80">
                  When enabled, employees marked as Female automatically receive extra Monthly Leave
                  on the 1st.
                </p>
                {policyForm.menstrual_leave_enabled && (
                  <label className="block text-xs text-slate-700">
                    Monthly Credit for Women Employees (days/month)
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="31"
                      required
                      value={policyForm.menstrual_monthly_credit}
                      onChange={(e) =>
                        setPolicyForm((f) => ({ ...f, menstrual_monthly_credit: e.target.value }))
                      }
                      className="mt-1 w-full rounded-xl border border-rose-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-900"
                    />
                  </label>
                )}
              </div>

              <label className="block text-xs font-medium text-slate-700">
                Mandatory Leave / Public Holidays Limit per Year{' '}
                <span className="font-normal text-slate-500">(recommended 10)</span>
                <input
                  type="number"
                  min="1"
                  max="365"
                  required
                  value={policyForm.mandatory_leave_limit}
                  onChange={(e) =>
                    setPolicyForm((f) => ({ ...f, mandatory_leave_limit: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>

              <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs text-slate-700">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={policyForm.apply_to_existing}
                    onChange={(e) =>
                      setPolicyForm((f) => ({ ...f, apply_to_existing: e.target.checked }))
                    }
                  />
                  <span>Update annual quotas for all active employees in {defaultYear}</span>
                </label>
                {(policyForm.el_credit_mode === 'monthly' ||
                  policyForm.cl_credit_mode === 'monthly' ||
                  policyForm.ml_credit_mode === 'monthly' ||
                  policyForm.menstrual_leave_enabled) && (
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={policyForm.credit_current_month}
                      onChange={(e) =>
                        setPolicyForm((f) => ({ ...f, credit_current_month: e.target.checked }))
                      }
                    />
                    <span>
                      Also run monthly credit for {formatMonthLabel(currentYm)} immediately on save
                    </span>
                  </label>
                )}
              </div>

              <button
                type="submit"
                disabled={savingPolicy}
                className="w-full rounded-xl bg-blue-600 py-2.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {savingPolicy ? 'Saving Policy...' : 'Save Leave Policy'}
              </button>
            </form>

            <section className="space-y-3 rounded-2xl bg-white p-5 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Custom Leave Types</h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Create additional leave categories (e.g. Just Leaves, Bereavement, Paternity,
                    Comp-Off) and allocate days.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openCreateCustomType}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Type</span>
                </button>
              </div>

              <div className="space-y-2">
                {activeCustomTypes.map((ct) => {
                  const theme = LEAVE_COLOR_STYLES[ct.color] ?? LEAVE_COLOR_STYLES.purple;
                  return (
                    <div
                      key={ct.id}
                      className={`flex items-center justify-between gap-2 rounded-xl border p-3 ${theme.card}`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${theme.badge}`}
                          >
                            {ct.short_name}
                          </span>
                          <span className={`truncate text-xs font-bold ${theme.value}`}>
                            {ct.name}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-600">
                          {ct.credit_mode === 'monthly'
                            ? `Monthly Auto-Credit (+${formatLeaveDays(ct.monthly_credit)}/mo)`
                            : `Annual Quota (${formatLeaveDays(ct.annual_quota)} days/yr)`}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditCustomType(ct)}
                          title="Edit leave type"
                          aria-label={`Edit ${ct.name}`}
                          className="rounded-lg bg-white/80 p-1.5 text-slate-600 hover:bg-white hover:text-slate-900"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCustomType(ct)}
                          title="Remove leave type"
                          aria-label={`Delete ${ct.name}`}
                          className="rounded-lg bg-white/80 p-1.5 text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {activeCustomTypes.length === 0 && (
                  <div className="rounded-xl border border-dashed border-slate-200 px-4 py-5 text-center text-xs text-slate-500">
                    No custom leave types created yet. Click <strong>Add Type</strong> to add one.
                  </div>
                )}
              </div>
            </section>
          </div>

          <section className="space-y-4 rounded-2xl border border-purple-200 bg-purple-50/30 p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-bold text-purple-950">
                  <span className="h-2.5 w-2.5 rounded-full bg-purple-600" />
                  Mandatory Leave / Holidays ({year})
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  Pick up to {policy?.mandatory_leave_limit ?? 10} company-wide mandatory leave
                  days (e.g. Jan 26, May 1, Ganesh Chaturthi, Ayudha Pooja). Weekly off + mandatory
                  holidays are auto-excluded from leave deductions.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="rounded-full bg-purple-100 px-2.5 py-1 text-xs font-bold text-purple-800 ring-1 ring-purple-200">
                  {holidays.length} / {policy?.mandatory_leave_limit ?? 10}
                </span>
                {policy && (
                  <button
                    type="button"
                    disabled={exporting !== null}
                    onClick={() =>
                      void runExport('pdf', () =>
                        exportLeavePolicyAndHolidaysPdf({
                          year,
                          policy,
                          customTypes,
                          holidays,
                          weeklyOffDays: overview?.weekly_off_days ?? [],
                          brand: exportBrand,
                          includeQuotaPolicy: false,
                        })
                      )
                    }
                    title="Export Mandatory Holidays & Weekly Off PDF for print/publish"
                    aria-label="Export Mandatory Holidays PDF"
                    className="inline-flex items-center gap-1 rounded-xl border border-purple-200 bg-white px-2.5 py-1 text-xs font-semibold text-purple-800 hover:bg-purple-100 disabled:opacity-50"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">
                      {exporting === 'pdf' ? '...' : 'Publish PDF'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
              Configured Weekly Off:{' '}
              <strong className="text-slate-800">
                {weeklyOffLabels.length > 0 ? weeklyOffLabels.join(', ') : 'None'}
              </strong>{' '}
              <span className="text-slate-400">(edit in Shifts &amp; Rules)</span>
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">
                  Statutory / Fixed Holidays ({year})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {holidayPresets
                    .filter((p) => p.mandatory)
                    .map((preset) => {
                      const alreadyAdded = holidayDatesSet.has(preset.date);
                      const limitReached = holidays.length >= (policy?.mandatory_leave_limit ?? 10);
                      return (
                        <button
                          key={preset.date}
                          type="button"
                          disabled={alreadyAdded || limitReached || addingHoliday}
                          onClick={() => void handleAddHoliday(preset.date, preset.name)}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                            alreadyAdded
                              ? 'bg-purple-100 text-purple-800 ring-1 ring-purple-300'
                              : 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 disabled:opacity-40'
                          }`}
                        >
                          {alreadyAdded ? (
                            <Check className="h-3 w-3 text-purple-700" />
                          ) : (
                            <Plus className="h-3 w-3 text-amber-700" />
                          )}
                          {formatIsoDateToDDMMYYYY(preset.date).slice(0, 5)} · {preset.name}
                        </button>
                      );
                    })}
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-purple-800">
                  Festivals &amp; Remaining Days ({year})
                </p>
                <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto pr-1">
                  {holidayPresets
                    .filter((p) => !p.mandatory)
                    .map((preset) => {
                      const alreadyAdded = holidayDatesSet.has(preset.date);
                      const limitReached = holidays.length >= (policy?.mandatory_leave_limit ?? 10);
                      return (
                        <button
                          key={preset.date}
                          type="button"
                          disabled={alreadyAdded || limitReached || addingHoliday}
                          onClick={() => void handleAddHoliday(preset.date, preset.name)}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                            alreadyAdded
                              ? 'bg-purple-100 text-purple-800 ring-1 ring-purple-300'
                              : 'border border-purple-200 bg-white text-slate-700 hover:bg-purple-100/70 hover:text-purple-900 disabled:opacity-40'
                          }`}
                        >
                          {alreadyAdded ? (
                            <Check className="h-3 w-3 text-purple-700" />
                          ) : (
                            <Plus className="h-3 w-3 text-purple-600" />
                          )}
                          {formatIsoDateToDDMMYYYY(preset.date).slice(0, 5)} · {preset.name}
                        </button>
                      );
                    })}
                </div>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!holidayDate || !holidayName.trim()) return;
                void handleAddHoliday(holidayDate, holidayName);
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="date"
                required
                value={holidayDate}
                onChange={(e) => setHolidayDate(e.target.value)}
                className="rounded-xl border border-purple-200 bg-white px-3 py-2 text-xs"
              />
              <input
                type="text"
                required
                placeholder="Holiday name (e.g. Diwali, Pongal)"
                value={holidayName}
                onChange={(e) => setHolidayName(e.target.value)}
                className="min-w-[160px] flex-1 rounded-xl border border-purple-200 bg-white px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={
                  addingHoliday || holidays.length >= (policy?.mandatory_leave_limit ?? 10)
                }
                className="inline-flex items-center gap-1 rounded-xl bg-purple-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-purple-800 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </form>

            <div className="divide-y divide-purple-100 rounded-xl border border-purple-200 bg-white">
              {holidays.map((h) => (
                <div
                  key={h.id}
                  className="flex items-center justify-between gap-2 bg-purple-50/40 px-3 py-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-purple-600" />
                    <span className="font-semibold text-purple-950">{h.name}</span>
                    <span className="font-mono text-[11px] text-purple-700">
                      {formatIsoDateToDDMMYYYY(h.holiday_date)} (
                      {WEEKDAY_NAMES[getLocalDayOfWeek(h.holiday_date)]})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteHoliday(h)}
                    className="rounded-lg p-1 text-red-600 hover:bg-red-50"
                    title="Remove holiday"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {holidays.length === 0 && (
                <div className="px-4 py-6 text-center text-xs text-slate-500">
                  No mandatory holidays configured for {year} yet.
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {reviewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleReviewSubmit}
            className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl"
          >
            <h3 className="text-base font-bold text-slate-900">
              {reviewModal.action === 'approve'
                ? 'Approve Leave Request'
                : reviewModal.action === 'reject'
                  ? 'Reject Leave Request'
                  : 'Cancel Approved Leave?'}
            </h3>
            <p className="text-xs text-slate-600">
              <strong>{reviewModal.request.employee_name}</strong> ({reviewModal.request.emp_code})
              &middot;{' '}
              {getLeaveTypeFullLabel(reviewModal.request.leave_type, policy, customTypes)} &middot;{' '}
              {formatIsoDateToDDMMYYYY(reviewModal.request.from_date)}
              {reviewModal.request.to_date !== reviewModal.request.from_date
                ? ` → ${formatIsoDateToDDMMYYYY(reviewModal.request.to_date)}`
                : ''}{' '}
              ({formatLeaveDays(reviewModal.request.days_count)}{' '}
              {reviewModal.request.days_count === 1 || reviewModal.request.days_count === 0.5
                ? 'day'
                : 'days'}
              )
            </p>
            {reviewModal.action === 'cancel_approved' && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                Do you really want to cancel this approved leave?{' '}
                <strong>
                  {formatLeaveDays(reviewModal.request.days_count)}{' '}
                  {reviewModal.request.days_count === 1 || reviewModal.request.days_count === 0.5
                    ? 'day'
                    : 'days'}
                </strong>{' '}
                of{' '}
                <strong>
                  {getLeaveTypeShortLabel(reviewModal.request.leave_type, policy, customTypes)}
                </strong>{' '}
                will be credited back to {reviewModal.request.employee_name}.
                <span className="mt-1 block text-[11px] text-amber-800">
                  Allowed before shift start ({reviewModal.request.shift_start_time || '09:30'} on{' '}
                  {formatIsoDateToDDMMYYYY(reviewModal.request.from_date)}).
                </span>
              </div>
            )}
            {reviewModal.request.apply_comment && (
              <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                <span className="font-semibold text-slate-500">Employee comment: </span>
                {reviewModal.request.apply_comment}
              </div>
            )}
            <label className="block text-xs font-medium text-slate-700">
              {reviewModal.action === 'reject'
                ? 'Rejection Comment (required)'
                : reviewModal.action === 'cancel_approved'
                  ? 'Cancellation Reason (optional)'
                  : 'Approval Comment (optional)'}
              <textarea
                rows={3}
                required={reviewModal.action === 'reject'}
                placeholder={
                  reviewModal.action === 'reject'
                    ? 'Explain why this leave request is rejected...'
                    : reviewModal.action === 'cancel_approved'
                      ? 'Optional note for cancelling this approved leave...'
                      : 'Optional note for the employee...'
                }
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReviewModal(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                {reviewModal.action === 'cancel_approved' ? 'Keep Leave' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={submittingReview}
                className={`rounded-xl px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                  reviewModal.action === 'approve'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {submittingReview
                  ? 'Submitting...'
                  : reviewModal.action === 'approve'
                    ? 'Confirm Approve'
                    : reviewModal.action === 'reject'
                      ? 'Confirm Reject'
                      : 'Yes, Cancel Approved Leave'}
              </button>
            </div>
          </form>
        </div>
      )}

      {editingBalance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveBalance}
            className="max-h-[90vh] w-full max-w-md space-y-3 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl"
          >
            <h3 className="text-base font-bold text-slate-900">
              Edit {year} Leave Quota &middot; {editingBalance.name} ({editingBalance.emp_code})
            </h3>
            <p className="text-xs text-slate-500">
              Customize total allocated days for {year}. Optionally set custom monthly auto-credit
              rates (leave blank to use company default).
            </p>
            <label className="block text-xs font-medium text-slate-700">
              Employee Gender (Women employees receive Menstrual Leave if enabled)
              <select
                value={balanceForm.gender}
                onChange={(e) =>
                  setBalanceForm((f) => ({
                    ...f,
                    gender: e.target.value as '' | EmployeeGender,
                  }))
                }
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="">Not specified</option>
                <option value="female">Female (Women employee)</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs font-medium text-slate-700">
                {getLeaveTypeShortLabel('el', policy)} Allocated ({year})
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="365"
                  required
                  value={balanceForm.el_allocated}
                  onChange={(e) =>
                    setBalanceForm((f) => ({ ...f, el_allocated: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                {getLeaveTypeShortLabel('el', policy)} Monthly (opt.)
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="31"
                  placeholder={`Default (${policy?.el_monthly_credit ?? 1.5})`}
                  value={balanceForm.el_monthly_rate}
                  onChange={(e) =>
                    setBalanceForm((f) => ({ ...f, el_monthly_rate: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                {getLeaveTypeShortLabel('cl', policy)} Allocated ({year})
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="365"
                  required
                  value={balanceForm.cl_allocated}
                  onChange={(e) =>
                    setBalanceForm((f) => ({ ...f, cl_allocated: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                {getLeaveTypeShortLabel('cl', policy)} Monthly (opt.)
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="31"
                  placeholder={`Default (${policy?.cl_monthly_credit ?? 1})`}
                  value={balanceForm.cl_monthly_rate}
                  onChange={(e) =>
                    setBalanceForm((f) => ({ ...f, cl_monthly_rate: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                {getLeaveTypeShortLabel('ml', policy)} Allocated ({year})
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="365"
                  required
                  value={balanceForm.ml_allocated}
                  onChange={(e) =>
                    setBalanceForm((f) => ({ ...f, ml_allocated: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                {getLeaveTypeShortLabel('ml', policy)} Monthly (opt.)
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="31"
                  placeholder={`Default (${policy?.ml_monthly_credit ?? 0.5})`}
                  value={balanceForm.ml_monthly_rate}
                  onChange={(e) =>
                    setBalanceForm((f) => ({ ...f, ml_monthly_rate: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              {(policy?.menstrual_leave_enabled === 1 || balanceForm.gender === 'female') && (
                <>
                  <label className="text-xs font-medium text-rose-800">
                    {getLeaveTypeShortLabel('menstrual', policy)} Allocated ({year})
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="365"
                      value={balanceForm.menstrual_allocated}
                      onChange={(e) =>
                        setBalanceForm((f) => ({ ...f, menstrual_allocated: e.target.value }))
                      }
                      className="mt-1 w-full rounded-xl border border-rose-200 px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="text-xs font-medium text-rose-800">
                    {getLeaveTypeShortLabel('menstrual', policy)} Monthly (opt.)
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="31"
                      placeholder={`Default (${policy?.menstrual_monthly_credit ?? 1})`}
                      value={balanceForm.menstrual_monthly_rate}
                      onChange={(e) =>
                        setBalanceForm((f) => ({ ...f, menstrual_monthly_rate: e.target.value }))
                      }
                      className="mt-1 w-full rounded-xl border border-rose-200 px-3 py-2 text-sm"
                    />
                  </label>
                </>
              )}
              {activeCustomTypes.map((ct) => {
                const entry = balanceForm.custom[ct.code] ?? { allocated: '0', monthly_rate: '' };
                return (
                  <div key={ct.id} className="col-span-2 grid grid-cols-2 gap-3">
                    <label className="text-xs font-medium text-slate-700">
                      {ct.short_name} Allocated ({year})
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        max="365"
                        value={entry.allocated}
                        onChange={(e) =>
                          setBalanceForm((f) => ({
                            ...f,
                            custom: {
                              ...f.custom,
                              [ct.code]: { ...entry, allocated: e.target.value },
                            },
                          }))
                        }
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                      />
                    </label>
                    <label className="text-xs font-medium text-slate-700">
                      {ct.short_name} Monthly (opt.)
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        max="31"
                        placeholder={`Default (${ct.monthly_credit})`}
                        value={entry.monthly_rate}
                        onChange={(e) =>
                          setBalanceForm((f) => ({
                            ...f,
                            custom: {
                              ...f.custom,
                              [ct.code]: { ...entry, monthly_rate: e.target.value },
                            },
                          }))
                        }
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                      />
                    </label>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingBalance(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingBalance}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {savingBalance ? 'Saving...' : 'Save Quota'}
              </button>
            </div>
          </form>
        </div>
      )}

      {customTypeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveCustomType}
            className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {customTypeModal.mode === 'create'
                  ? 'Create Custom Leave Type'
                  : `Edit ${customTypeModal.existing?.name}`}
              </h3>
              <button
                type="button"
                onClick={() => setCustomTypeModal(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <label className="col-span-2 text-xs font-medium text-slate-700">
                Leave Title
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={40}
                  placeholder="e.g. Just Leaves, Bereavement"
                  value={customTypeForm.name}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setCustomTypeForm((f) => ({
                      ...f,
                      name: nextName,
                      short_name:
                        customTypeModal.mode === 'create' && !f.short_name
                          ? nextName
                              .trim()
                              .split(/\s+/)
                              .map((w) => w[0] || '')
                              .join('')
                              .slice(0, 4)
                              .toUpperCase()
                          : f.short_name,
                    }));
                  }}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Short Code
                <input
                  type="text"
                  required
                  minLength={1}
                  maxLength={12}
                  placeholder="e.g. JL"
                  value={customTypeForm.short_name}
                  onChange={(e) =>
                    setCustomTypeForm((f) => ({
                      ...f,
                      short_name: e.target.value.toUpperCase(),
                    }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm uppercase"
                />
              </label>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700">Card Color</span>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {CUSTOM_COLOR_OPTIONS.map((colorKey) => {
                  const style = LEAVE_COLOR_STYLES[colorKey];
                  const selected = customTypeForm.color === colorKey;
                  return (
                    <button
                      key={colorKey}
                      type="button"
                      onClick={() => setCustomTypeForm((f) => ({ ...f, color: colorKey }))}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-bold capitalize transition ${style.badge} ${
                        selected ? 'ring-2 ring-slate-900 ring-offset-1' : 'opacity-75 hover:opacity-100'
                      }`}
                    >
                      {colorKey}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700">Credit Mode</span>
              <div className="mt-1 inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setCustomTypeForm((f) => ({ ...f, credit_mode: 'annual' }))}
                  className={`rounded-md px-3 py-1.5 ${
                    customTypeForm.credit_mode === 'annual'
                      ? 'bg-white text-blue-600 shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  Annual Quota
                </button>
                <button
                  type="button"
                  onClick={() => setCustomTypeForm((f) => ({ ...f, credit_mode: 'monthly' }))}
                  className={`rounded-md px-3 py-1.5 ${
                    customTypeForm.credit_mode === 'monthly'
                      ? 'bg-white text-blue-600 shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  Monthly Auto-Credit
                </button>
              </div>
            </div>

            {customTypeForm.credit_mode === 'annual' ? (
              <label className="block text-xs font-medium text-slate-700">
                Annual Quota (days/year)
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="365"
                  required
                  value={customTypeForm.annual_quota}
                  onChange={(e) =>
                    setCustomTypeForm((f) => ({ ...f, annual_quota: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
            ) : (
              <label className="block text-xs font-medium text-slate-700">
                Monthly Credit (days added on 1st of month)
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="31"
                  required
                  value={customTypeForm.monthly_credit}
                  onChange={(e) =>
                    setCustomTypeForm((f) => ({ ...f, monthly_credit: e.target.value }))
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
            )}

            <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs text-slate-700">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={customTypeForm.apply_to_existing}
                  onChange={(e) =>
                    setCustomTypeForm((f) => ({ ...f, apply_to_existing: e.target.checked }))
                  }
                />
                <span>Allocate to all active employees in {defaultYear}</span>
              </label>
              {customTypeForm.credit_mode === 'monthly' && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={customTypeForm.credit_current_month}
                    onChange={(e) =>
                      setCustomTypeForm((f) => ({ ...f, credit_current_month: e.target.checked }))
                    }
                  />
                  <span>Run {formatMonthLabel(currentYm)} monthly credit immediately</span>
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCustomTypeModal(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingCustomType}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingCustomType
                  ? 'Saving...'
                  : customTypeModal.mode === 'create'
                    ? 'Create Leave Type'
                    : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {bulkDeleteConfirmOpen && selectedRequestIds.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">
              Delete {selectedRequestIds.length} Leave Request Record(s)?
            </h3>
            <p className="text-xs text-slate-600">
              This removes the selected completed request record(s) to save space and clear old
              history.
            </p>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
              Employee leave quotas and used balances will <strong>NOT</strong> be affected (approved
              leave days remain counted as used). Pending requests are never deleted here.
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => setBulkDeleteConfirmOpen(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => void handleConfirmBulkDelete()}
                className="inline-flex items-center gap-1 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {bulkDeleting ? 'Deleting...' : 'Delete Records'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
