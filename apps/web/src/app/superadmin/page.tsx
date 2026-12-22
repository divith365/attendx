'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Building2,
  FileSearch,
  KeyRound,
  LayoutDashboard,
  Pencil,
  Plus,
  Receipt,
  RefreshCw,
  ScanFace,
  Shield,
  Trash2,
  Users,
  CheckCircle2,
  Ban,
  DatabaseBackup,
} from 'lucide-react';
import {
  formatDateTimeDDMMYYYY12Hr,
  sanitizeTenDigitPhoneInput,
  type AuditLog,
  type Tenant,
  type TenantAdmin,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl, setSuperadminTenantScope } from '@/lib/api';
import { normalizeLogoPair } from '@/lib/logo-upload-client';
import { CompactSearchInput, matchesSearchQuery } from '@/components/CompactSearchInput';
import {
  nextEmployeeSortDir,
  SortableEmployeeHeader,
  sortByEmployeeName,
  type EmployeeSortDir,
} from '@/components/SortableEmployeeHeader';
import { ConsoleSidebarLayout } from '@/components/ConsoleSidebarLayout';
import { PinInput } from '@/components/PinInput';
import { TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';
import { BackupsTab } from '@/components/superadmin/BackupsTab';
import { BillingTab } from '@/components/superadmin/BillingTab';
import { GreetingsManagerCard } from '@/components/GreetingsManagerCard';
import { FaceHealthTab } from '@/components/superadmin/FaceHealthTab';
import { useAuthSession } from '@/components/useAuthSession';

interface TenantRow extends Tenant {
  admin_count: number;
  employee_count: number;
  punch_count: number;
  sa_gps_control?: number;
  sa_photo_control?: number;
  sa_wifi_ip_control?: number;
  sa_leave_control?: number;
  gps_required?: number;
  photo_required?: number;
  emp_gps_override?: number;
  emp_photo_override?: number;
}

interface SuperadminAuditRow extends AuditLog {
  tenant_name?: string | null;
  tenant_slug?: string | null;
  actor_name?: string | null;
  employee_name?: string | null;
  emp_code?: string | null;
}

function summarizeAuditDetails(log: SuperadminAuditRow): string {
  const parts: string[] = [];
  if (log.employee_name) {
    parts.push(`${log.employee_name}${log.emp_code ? ` (${log.emp_code})` : ''}`);
  }
  if (log.new_value) {
    try {
      const parsed = JSON.parse(log.new_value) as Record<string, unknown>;
      const highlights: string[] = [];
      for (const key of ['email', 'phone', 'tenant_slug', 'ip', 'failed_login_count', 'failed_pin_count']) {
        if (parsed[key] !== undefined && parsed[key] !== null && parsed[key] !== '') {
          highlights.push(`${key}: ${String(parsed[key])}`);
        }
      }
      if (highlights.length > 0) parts.push(highlights.join(' · '));
    } catch {
      // Ignore non-JSON details
    }
  }
  return parts.join(' — ');
}

export default function SuperadminDashboard() {
  const router = useRouter();
  const { user, loading, logout } = useAuthSession('superadmin');
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [tenantSearch, setTenantSearch] = useState('');
  const [orgSort, setOrgSort] = useState<EmployeeSortDir>(null);
  const [auditLogs, setAuditLogs] = useState<SuperadminAuditRow[]>([]);
  const [tab, setTab] = useState<'tenants' | 'billing' | 'audit' | 'face' | 'backups'>('tenants');
  const [auditTenantFilter, setAuditTenantFilter] = useState<string>('all');
  const [auditActorFilter, setAuditActorFilter] = useState<string>('all');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('all');
  const [clearingAudit, setClearingAudit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Create tenant form
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    name: '',
    slug: '',
    plan: 'standard',
    timezone: 'Asia/Kolkata',
    address: '',
    gst_number: '',
    email: '',
    admin_name: '',
    admin_phone: '',
    admin_pin: '123456',
  });
  const [createLogoFile, setCreateLogoFile] = useState<File | null>(null);

  // Edit tenant modal
  const [editTenant, setEditTenant] = useState<TenantRow | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    slug: '',
    plan: 'standard',
    timezone: 'Asia/Kolkata',
    address: '',
    gst_number: '',
    email: '',
    sa_gps_control: false,
    sa_photo_control: false,
    sa_wifi_ip_control: false,
    sa_leave_control: false,
  });
  const [editLogoFile, setEditLogoFile] = useState<File | null>(null);
  const [removeEditLogo, setRemoveEditLogo] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete tenant confirmation modal
  const [deleteTenantTarget, setDeleteTenantTarget] = useState<TenantRow | null>(null);
  const [deleteSlugConfirm, setDeleteSlugConfirm] = useState('');
  const [deletingTenant, setDeletingTenant] = useState(false);

  // Manage tenant admins modal
  const [selectedTenant, setSelectedTenant] = useState<TenantRow | null>(null);
  const [payrollCode, setPayrollCode] = useState<{tenant: string; code: string} | null>(null);
  const [pairingTenant, setPairingTenant] = useState<string | null>(null);

  async function createPayrollCode(tenant: TenantRow) {
    setPairingTenant(tenant.id);
    try {
      const result = await apiRequest<{code: string}>(
        `/api/payroll-integration/tenant/${tenant.id}/code`, {method: 'POST'}
      );
      setPayrollCode({tenant: tenant.name, code: result.code});
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Could not generate a Payroll connection code.');
    } finally {
      setPairingTenant(null);
    }
  }

  const [tenantAdmins, setTenantAdmins] = useState<TenantAdmin[]>([]);
  const [newAdmin, setNewAdmin] = useState({ name: '', phone: '', pin: '123456' });
  const [resetPinAdmin, setResetPinAdmin] = useState<TenantAdmin | null>(null);
  const [resetPinValue, setResetPinValue] = useState('123456');
  const [resettingPin, setResettingPin] = useState(false);
  const [confirmDeleteAdmin, setConfirmDeleteAdmin] = useState<TenantAdmin | null>(null);
  const [deletingAdmin, setDeletingAdmin] = useState(false);

  const buildAuditQuery = useCallback(() => {
    const params = new URLSearchParams();
    if (auditTenantFilter !== 'all') params.set('tenant_id', auditTenantFilter);
    if (auditActorFilter !== 'all') params.set('actor_type', auditActorFilter);
    if (auditActionFilter !== 'all') params.set('action', auditActionFilter);
    return params.toString();
  }, [auditTenantFilter, auditActorFilter, auditActionFilter]);

  const loadAuditLogs = useCallback(async () => {
    const qs = buildAuditQuery();
    const aRes = await apiRequest<{ logs: SuperadminAuditRow[] }>(
      `/api/superadmin/audit${qs ? `?${qs}` : ''}`
    );
    setAuditLogs(aRes.logs);
  }, [buildAuditQuery]);

  const loadData = useCallback(async () => {
    try {
      const [tRes] = await Promise.all([
        apiRequest<{ tenants: TenantRow[] }>('/api/superadmin/tenants'),
        loadAuditLogs(),
      ]);
      setTenants(tRes.tenants);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load data');
    }
  }, [loadAuditLogs]);

  useEffect(() => {
    if (user) loadData();
  }, [user, loadData]);

  const handleClearAudit = async () => {
    const scopeLabel =
      auditTenantFilter === 'all' && auditActorFilter === 'all' && auditActionFilter === 'all'
        ? 'ALL platform and tenant audit logs'
        : 'all audit logs matching the current filters';
    if (!window.confirm(`Clear ${scopeLabel}? This cannot be undone.`)) return;
    setError(null);
    setClearingAudit(true);
    try {
      const qs = buildAuditQuery();
      await apiRequest(`/api/superadmin/audit${qs ? `?${qs}` : ''}`, { method: 'DELETE' });
      await loadAuditLogs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to clear audit logs');
    } finally {
      setClearingAudit(false);
    }
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const fd = new FormData();
      fd.append('name', form.name);
      fd.append('slug', form.slug);
      fd.append('plan', form.plan);
      fd.append('timezone', form.timezone);
      if (form.address.trim()) fd.append('address', form.address.trim());
      if (form.gst_number.trim()) fd.append('gst_number', form.gst_number.trim());
      if (form.email.trim()) fd.append('email', form.email.trim());
      fd.append('admin_name', form.admin_name);
      fd.append('admin_phone', form.admin_phone);
      fd.append('admin_pin', form.admin_pin);
      if (createLogoFile) {
        const { blob512, blob192, previewUrl } = await normalizeLogoPair(createLogoFile);
        URL.revokeObjectURL(previewUrl);
        fd.append('logo', blob512, 'logo.png');
        fd.append('logo_192', blob192, 'logo-192.png');
      }

      await apiRequest('/api/superadmin/tenants', {
        method: 'POST',
        body: fd,
      });
      setShowCreate(false);
      setForm({
        name: '',
        slug: '',
        plan: 'standard',
        timezone: 'Asia/Kolkata',
        address: '',
        gst_number: '',
        email: '',
        admin_name: '',
        admin_phone: '',
        admin_pin: '123456',
      });
      setCreateLogoFile(null);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create tenant');
    }
  };

  const openEditTenantModal = (t: TenantRow) => {
    setError(null);
    setEditTenant(t);
    setEditForm({
      name: t.name,
      slug: t.slug,
      plan: t.plan || 'standard',
      timezone: t.timezone || 'Asia/Kolkata',
      address: t.address || '',
      gst_number: t.gst_number || '',
      email: t.email || '',
      sa_gps_control: t.sa_gps_control === 1,
      sa_photo_control: t.sa_photo_control === 1,
      sa_wifi_ip_control: t.sa_wifi_ip_control === 1,
      sa_leave_control: t.sa_leave_control === 1,
    });
    setEditLogoFile(null);
    setRemoveEditLogo(false);
  };

  const handleUpdateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTenant) return;
    setError(null);
    setSavingEdit(true);
    try {
      const fd = new FormData();
      fd.append('name', editForm.name);
      fd.append('slug', editForm.slug);
      fd.append('plan', editForm.plan);
      fd.append('timezone', editForm.timezone);
      fd.append('address', editForm.address.trim());
      fd.append('gst_number', editForm.gst_number.trim());
      fd.append('email', editForm.email.trim());
      if (editLogoFile) {
        const { blob512, blob192, previewUrl } = await normalizeLogoPair(editLogoFile);
        URL.revokeObjectURL(previewUrl);
        fd.append('logo', blob512, 'logo.png');
        fd.append('logo_192', blob192, 'logo-192.png');
      } else if (removeEditLogo) {
        fd.append('remove_logo', 'true');
      }
      const nextSaGps = editForm.sa_gps_control ? 1 : 0;
      const nextSaPhoto = editForm.sa_photo_control ? 1 : 0;
      const nextSaWifiIp = editForm.sa_wifi_ip_control ? 1 : 0;
      const nextSaLeave = editForm.sa_leave_control ? 1 : 0;
      const controlsChanged =
        nextSaGps !== (editTenant.sa_gps_control === 1 ? 1 : 0) ||
        nextSaPhoto !== (editTenant.sa_photo_control === 1 ? 1 : 0) ||
        nextSaWifiIp !== (editTenant.sa_wifi_ip_control === 1 ? 1 : 0) ||
        nextSaLeave !== (editTenant.sa_leave_control === 1 ? 1 : 0);

      await Promise.all([
        apiRequest(`/api/superadmin/tenants/${editTenant.id}`, {
          method: 'PATCH',
          body: fd,
        }),
        controlsChanged
          ? apiRequest(`/api/superadmin/tenants/${editTenant.id}/punch-controls`, {
              method: 'PUT',
              body: JSON.stringify({
                sa_gps_control: nextSaGps,
                sa_photo_control: nextSaPhoto,
                sa_wifi_ip_control: nextSaWifiIp,
                sa_leave_control: nextSaLeave,
              }),
            })
          : Promise.resolve(),
      ]);
      setEditTenant(null);
      setEditLogoFile(null);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update tenant');
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleTenantStatus = async (t: TenantRow) => {
    const nextStatus = t.status === 'active' ? 'suspended' : 'active';
    await apiRequest(`/api/superadmin/tenants/${t.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    await loadData();
  };

  const handleConfirmDeleteTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTenantTarget) return;
    if (deleteSlugConfirm.trim().toUpperCase() !== 'DELETE') {
      setError('Type DELETE to confirm permanent deletion.');
      return;
    }
    setError(null);
    setDeletingTenant(true);
    try {
      await apiRequest(`/api/superadmin/tenants/${deleteTenantTarget.id}`, {
        method: 'DELETE',
      });
      setDeleteTenantTarget(null);
      setDeleteSlugConfirm('');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete tenant');
    } finally {
      setDeletingTenant(false);
    }
  };

  const openAdminsModal = async (t: TenantRow) => {
    setConfirmDeleteAdmin(null);
    setSelectedTenant(t);
    const res = await apiRequest<{ admins: TenantAdmin[] }>(
      `/api/superadmin/tenants/${t.id}/admins`
    );
    setTenantAdmins(res.admins);
  };

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenant) return;
    setError(null);
    try {
      await apiRequest(`/api/superadmin/tenants/${selectedTenant.id}/admins`, {
        method: 'POST',
        body: JSON.stringify(newAdmin),
      });
      setNewAdmin({ name: '', phone: '', pin: '123456' });
      await openAdminsModal(selectedTenant);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add tenant admin');
    }
  };

  const handleResetAdminPin = (admin: TenantAdmin) => {
    setError(null);
    setConfirmDeleteAdmin(null);
    setResetPinValue('123456');
    setResetPinAdmin(admin);
  };

  const submitResetAdminPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenant || !resetPinAdmin) return;
    if (!/^\d{6}$/.test(resetPinValue)) {
      setError('Temporary PIN must be 6 digits');
      return;
    }
    setError(null);
    setResettingPin(true);
    try {
      await apiRequest(
        `/api/superadmin/tenants/${selectedTenant.id}/admins/${resetPinAdmin.id}/reset-pin`,
        {
          method: 'POST',
          body: JSON.stringify({ pin: resetPinValue }),
        }
      );
      setResetPinAdmin(null);
      await openAdminsModal(selectedTenant);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset admin PIN');
    } finally {
      setResettingPin(false);
    }
  };

  const isLastAdminRow = (admin: TenantAdmin): boolean => {
    if (tenantAdmins.length <= 1) return true;
    if (admin.active === 1) {
      const otherActive = tenantAdmins.filter((a) => a.active === 1 && a.id !== admin.id).length;
      if (otherActive === 0) return true;
    }
    return false;
  };

  const confirmAndDeleteAdmin = async () => {
    if (!selectedTenant || !confirmDeleteAdmin) return;
    if (isLastAdminRow(confirmDeleteAdmin)) {
      setError('Cannot delete the last admin for this tenant. Add another admin first.');
      setConfirmDeleteAdmin(null);
      return;
    }
    setError(null);
    setDeletingAdmin(true);
    try {
      await apiRequest(
        `/api/superadmin/tenants/${selectedTenant.id}/admins/${confirmDeleteAdmin.id}`,
        { method: 'DELETE' }
      );
      setConfirmDeleteAdmin(null);
      await openAdminsModal(selectedTenant);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete tenant admin');
    } finally {
      setDeletingAdmin(false);
    }
  };

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        Loading Superadmin Console...
      </div>
    );
  }

  const saNavItems = [
    { id: 'tenants', label: 'Tenants', icon: <Building2 className="h-4 w-4" /> },
    { id: 'audit', label: 'Platform Audit Log', icon: <FileSearch className="h-4 w-4" /> },
    { id: 'face', label: 'Face Quality & Tuning', icon: <ScanFace className="h-4 w-4" /> },
    { id: 'billing', label: 'Payment & Billing', icon: <Receipt className="h-4 w-4" /> },
    { id: 'backups', label: 'Backups & Restore', icon: <DatabaseBackup className="h-4 w-4" /> },
  ];

  const filteredTenants = sortByEmployeeName(
    tenants.filter((t) => matchesSearchQuery(tenantSearch, [t.name, t.slug])),
    orgSort,
    (t) => t.name
  );

  return (
    <ConsoleSidebarLayout
      brandTitle="AttendX SaaS"
      brandSubtitle={user.name}
      brandIcon={<Shield className="h-6 w-6 text-indigo-400" />}
      theme="superadmin"
      navItems={saNavItems}
      activeId={tab}
      onSelect={(id) => setTab(id as 'tenants' | 'billing' | 'audit' | 'face' | 'backups')}
      onLogout={logout}
      headerRight={<TrustWorkLogoButton align="right" />}
    >
      <div className="space-y-6">
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Total Tenants</p>
            <p className="mt-1 text-2xl font-bold">{tenants.length}</p>
          </div>
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Active Tenants</p>
            <p className="mt-1 text-2xl font-bold text-emerald-600">
              {tenants.filter((t) => t.status === 'active').length}
            </p>
          </div>
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Total Employees</p>
            <p className="mt-1 text-2xl font-bold">
              {tenants.reduce((acc, t) => acc + (t.employee_count || 0), 0)}
            </p>
          </div>
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <p className="text-xs font-medium text-slate-500">Total Punches</p>
            <p className="mt-1 text-2xl font-bold">
              {tenants.reduce((acc, t) => acc + (t.punch_count || 0), 0)}
            </p>
          </div>
        </div>

        {tab === 'tenants' && (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="shrink-0 whitespace-nowrap text-sm font-bold text-slate-800">
                Tenants ({tenants.length})
              </h2>
              <CompactSearchInput
                value={tenantSearch}
                onChange={setTenantSearch}
                placeholder="Search tenant..."
                ariaLabel="Search tenants by name"
                className="w-32 sm:w-44"
              />
            </div>
            <button
              onClick={() => setShowCreate((v) => !v)}
              title="Create Tenant"
              aria-label="Create Tenant"
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" /> Create Tenant
            </button>
          </div>
        )}

        {showCreate && (
          <form
            onSubmit={handleCreateTenant}
            className="rounded-2xl border border-indigo-100 bg-white p-5 shadow-sm"
          >
            <h2 className="mb-4 text-base font-bold text-slate-900">
              Provision New Tenant &amp; Initial Admin
            </h2>
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Organization Name
                </label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Acme Logistics Pvt Ltd"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Tenant Slug (for login)
                </label>
                <input
                  required
                  value={form.slug}
                  onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase() })}
                  placeholder="acme-logistics"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Timezone
                </label>
                <input
                  required
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Initial Admin Name
                </label>
                <input
                  required
                  value={form.admin_name}
                  onChange={(e) => setForm({ ...form, admin_name: e.target.value })}
                  placeholder="Priya Nair"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Admin Phone
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  pattern="[6-9]\d{9}"
                  required
                  value={form.admin_phone}
                  onChange={(e) =>
                    setForm({ ...form, admin_phone: sanitizeTenDigitPhoneInput(e.target.value) })
                  }
                  placeholder="10-digit mobile (6–9...)"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Temp Admin PIN
                </label>
                <PinInput
                  required
                  placeholder="123456"
                  value={form.admin_pin}
                  onChange={(admin_pin) => setForm({ ...form, admin_pin })}
                  inputClassName="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  ariaLabel="Temporary Admin PIN"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Address (Optional)
                </label>
                <input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  placeholder="Registered office / site address"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  GST Number (Optional)
                </label>
                <input
                  value={form.gst_number}
                  onChange={(e) => setForm({ ...form, gst_number: e.target.value.toUpperCase() })}
                  placeholder="e.g. 27AABCU9603R1ZM"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm uppercase"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Tenant Email (Optional)
                </label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="accounts@company.com"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Tenant Logo (Optional PNG/JPG, max 1 MB)
                </label>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => setCreateLogoFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:font-semibold file:text-indigo-700 hover:file:bg-indigo-100"
                />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowCreate(false);
                  setCreateLogoFile(null);
                }}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Create Tenant
              </button>
            </div>
          </form>
        )}

        {tab === 'tenants' && (
          <div className="overflow-hidden rounded-2xl bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-100 bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <SortableEmployeeHeader
                      label="Organization"
                      sortDir={orgSort}
                      onToggle={() => setOrgSort((prev) => nextEmployeeSortDir(prev))}
                      className="px-4 py-3"
                    />
                    <th className="px-4 py-3">Slug</th>
                    <th className="px-4 py-3">Plan / TZ</th>
                    <th className="px-4 py-3">Admins</th>
                    <th className="px-4 py-3">Employees</th>
                    <th className="px-4 py-3">Punches</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTenants.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          {t.logo_url ? (
                            <img
                              src={resolveFileUrl(t.logo_url)}
                              alt={t.name}
                              className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-0.5"
                            />
                          ) : (
                            <Building2 className="h-5 w-5 shrink-0 text-slate-400" />
                          )}
                          <div>
                            <div className="font-semibold text-slate-900">{t.name}</div>
                            {(t.gst_number || t.email || t.address) && (
                              <div className="max-w-xs truncate text-[11px] text-slate-500">
                                {[
                                  t.gst_number ? `GST: ${t.gst_number}` : '',
                                  t.email || '',
                                  t.address || '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">{t.slug}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {t.plan} &middot; {t.timezone}
                      </td>
                      <td className="px-4 py-3">{t.admin_count}</td>
                      <td className="px-4 py-3">{t.employee_count}</td>
                      <td className="px-4 py-3">{t.punch_count}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                              t.status === 'active'
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-red-50 text-red-700'
                            }`}
                          >
                            {t.status === 'active' ? (
                              <CheckCircle2 className="h-3 w-3" />
                            ) : (
                              <Ban className="h-3 w-3" />
                            )}
                            {t.status}
                          </span>
                          {t.sa_gps_control === 1 && (
                            <span
                              title="Admin can configure/disable GPS"
                              className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700"
                            >
                              GPS Flex
                            </span>
                          )}
                          {t.sa_photo_control === 1 && (
                            <span
                              title="Admin can configure/disable Photo & Face"
                              className="rounded-full bg-purple-50 px-2 py-0.5 text-[10px] font-semibold text-purple-700"
                            >
                              Photo Flex
                            </span>
                          )}
                          {t.sa_wifi_ip_control === 1 && (
                            <span
                              title="Admin can configure Office Wi-Fi Static IP fallback"
                              className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-700"
                            >
                              Wi-Fi IP
                            </span>
                          )}
                          {t.sa_leave_control === 1 && (
                            <span
                              title="Leave Management Module enabled"
                              className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700"
                            >
                              Leave
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex gap-2">
                          <button
                            onClick={() => {
                              setSuperadminTenantScope(t.id);
                              router.push(`/admin?tenant=${encodeURIComponent(t.id)}`);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                          >
                            <LayoutDashboard className="h-3.5 w-3.5" /> Open Admin
                          </button>
                          <button
                            onClick={() => openEditTenantModal(t)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Pencil className="h-3.5 w-3.5" /> Edit
                          </button>
                          <button
                            onClick={() => openAdminsModal(t)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Users className="h-3.5 w-3.5" /> Admins
                          </button>
                          <button
                            type="button"
                            disabled={pairingTenant !== null || t.status !== 'active'}
                            onClick={() => createPayrollCode(t)}
                            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            {pairingTenant === t.id ? 'Generating…' : 'Payroll connection code'}
                          </button>
                          <button
                            onClick={() => toggleTenantStatus(t)}
                            className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                              t.status === 'active'
                                ? 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                                : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            }`}
                          >
                            {t.status === 'active' ? 'Suspend' : 'Activate'}
                          </button>
                          <button
                            onClick={() => {
                              setError(null);
                              setDeleteSlugConfirm('');
                              setDeleteTenantTarget(t);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
                            title="Permanently delete tenant and all its data"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredTenants.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        {tenants.length === 0
                          ? 'No tenants provisioned yet. Click “Create Tenant” to start.'
                          : 'No tenants match your search.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'audit' && (
          <div className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter by tenant"
                  value={auditTenantFilter}
                  onChange={(e) => setAuditTenantFilter(e.target.value)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="all">All Tenants &amp; Platform</option>
                  <option value="platform">Platform Only (Superadmin / Unscoped)</option>
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.slug})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by actor"
                  value={auditActorFilter}
                  onChange={(e) => setAuditActorFilter(e.target.value)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="all">All Actors</option>
                  <option value="superadmin">Superadmin</option>
                  <option value="admin">Admin</option>
                  <option value="employee">Employee</option>
                  <option value="system">System</option>
                </select>
                <select
                  aria-label="Filter by event type"
                  value={auditActionFilter}
                  onChange={(e) => setAuditActionFilter(e.target.value)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="all">All Events</option>
                  <option value="login_failed">Login Failures &amp; Lockouts</option>
                  <option value="login_events">All Login Events</option>
                  <option value="admin_changes">Admin Changes (Employees, Settings, Punches)</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadAuditLogs()}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh
                </button>
                <button
                  type="button"
                  disabled={auditLogs.length === 0 || clearingAudit}
                  onClick={handleClearAudit}
                  className="inline-flex items-center gap-1 rounded-xl bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {clearingAudit ? 'Clearing...' : 'Clear Logs'}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Time (IST)</th>
                    <th className="px-3 py-2.5">Tenant</th>
                    <th className="px-3 py-2.5">Actor</th>
                    <th className="px-3 py-2.5">Action</th>
                    <th className="px-3 py-2.5">Reason &amp; Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLogs.map((log) => {
                    const details = summarizeAuditDetails(log);
                    const isFail = log.action.includes('failed');
                    const isLoginOk = log.action.includes('login_success');
                    return (
                      <tr key={log.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 whitespace-nowrap text-slate-600">
                          {formatDateTimeDDMMYYYY12Hr(log.created_at, 'Asia/Kolkata')}
                        </td>
                        <td className="px-3 py-2.5 font-medium">
                          {log.tenant_name ? (
                            <span>
                              {log.tenant_name}{' '}
                              <span className="font-mono text-[11px] text-slate-400">
                                ({log.tenant_slug})
                              </span>
                            </span>
                          ) : (
                            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                              Platform
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                              log.actor_type === 'superadmin'
                                ? 'bg-indigo-100 text-indigo-700'
                                : log.actor_type === 'admin'
                                  ? 'bg-blue-100 text-blue-700'
                                  : log.actor_type === 'system'
                                    ? 'bg-slate-200 text-slate-700'
                                    : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {log.actor_type}
                          </span>
                          {log.actor_name && (
                            <div className="mt-0.5 text-[11px] text-slate-600">{log.actor_name}</div>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-block rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold ${
                              isFail
                                ? 'bg-red-100 text-red-700'
                                : isLoginOk
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-slate-100 text-slate-800'
                            }`}
                          >
                            {log.action}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-slate-700">
                          <div>{log.reason || '—'}</div>
                          {details && (
                            <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                              {details}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {auditLogs.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        No audit log entries match the current filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {payrollCode && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/50 p-4">
            <section role="dialog" aria-modal="true" aria-labelledby="payroll-code-title" className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl">
              <h2 id="payroll-code-title" className="text-sm font-semibold">Payroll connection code</h2>
              <p className="mt-2 text-sm text-slate-600">Use this code for {payrollCode.tenant} in Payroll within 15 minutes.</p>
              <input aria-label="Connection code" readOnly value={payrollCode.code} onFocus={event => event.target.select()}
                className="my-3 w-full rounded-lg border p-2 font-mono text-sm" />
              <button type="button" onClick={() => setPayrollCode(null)} className="rounded-lg border px-3 py-1.5 text-sm">Close</button>
            </section>
          </div>
        )}
        {tab === 'tenants' && <GreetingsManagerCard mode="superadmin" tenants={tenants} />}
        {tab === 'billing' && <BillingTab tenants={tenants} />}

        {tab === 'face' && <FaceHealthTab />}

        {tab === 'backups' && <BackupsTab />}

        {selectedTenant && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Admins &middot; {selectedTenant.name}
                  </h3>
                  <p className="text-xs text-slate-500">Slug: {selectedTenant.slug}</p>
                </div>
                <button
                  onClick={() => {
                    setConfirmDeleteAdmin(null);
                    setSelectedTenant(null);
                  }}
                  className="text-sm font-medium text-slate-500 hover:text-slate-900"
                >
                  Close
                </button>
              </div>

              <div className="mb-4 space-y-2">
                {tenantAdmins.map((a) => {
                  const lastAdmin = isLastAdminRow(a);
                  return (
                    <div
                      key={a.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">{a.name}</p>
                        <p className="text-xs text-slate-500">
                          {a.phone} {a.must_change_pin ? '· Temp PIN pending' : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleResetAdminPin(a)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <KeyRound className="h-3.5 w-3.5" /> Reset PIN
                        </button>
                        <button
                          type="button"
                          disabled={lastAdmin || deletingAdmin}
                          onClick={() => setConfirmDeleteAdmin(a)}
                          aria-label={`Delete admin ${a.name}`}
                          title={
                            lastAdmin
                              ? 'Cannot delete the last admin for this tenant'
                              : `Delete ${a.name}`
                          }
                          className="inline-flex items-center justify-center rounded-lg border border-red-200 bg-white p-1.5 text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {confirmDeleteAdmin && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900">
                  <span>
                    Delete admin <strong>{confirmDeleteAdmin.name}</strong> (
                    <span className="font-mono">{confirmDeleteAdmin.phone}</span>)?
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={deletingAdmin}
                      onClick={() => void confirmAndDeleteAdmin()}
                      className="rounded-lg bg-red-600 px-3 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      {deletingAdmin ? 'Deleting...' : 'Yes'}
                    </button>
                    <button
                      type="button"
                      disabled={deletingAdmin}
                      onClick={() => setConfirmDeleteAdmin(null)}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      No
                    </button>
                  </div>
                </div>
              )}

              <form onSubmit={handleAddAdmin} className="space-y-3 border-t border-slate-100 pt-4">
                <p className="text-xs font-semibold uppercase text-slate-600">
                  Add Admin
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    required
                    placeholder="Name"
                    value={newAdmin.name}
                    onChange={(e) => setNewAdmin({ ...newAdmin, name: e.target.value })}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm"
                  />
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[6-9]\d{9}"
                    required
                    placeholder="10-digit mobile (6–9...)"
                    value={newAdmin.phone}
                    onChange={(e) =>
                      setNewAdmin({ ...newAdmin, phone: sanitizeTenDigitPhoneInput(e.target.value) })
                    }
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-sm"
                  />
                  <PinInput
                    required
                    placeholder="Temp PIN"
                    value={newAdmin.pin}
                    onChange={(pin) => setNewAdmin({ ...newAdmin, pin })}
                    inputClassName="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm"
                    ariaLabel="New Admin Temporary PIN"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full rounded-xl bg-indigo-600 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  Add Admin
                </button>
              </form>
            </div>
          </div>
        )}

        {resetPinAdmin && selectedTenant && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <form
              onSubmit={submitResetAdminPin}
              className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900">
                  Reset PIN &middot; {resetPinAdmin.name}
                </h3>
                <button
                  type="button"
                  onClick={() => setResetPinAdmin(null)}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-900"
                >
                  Close
                </button>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Temporary 6-digit PIN
                </label>
                <PinInput
                  required
                  placeholder="123456"
                  value={resetPinValue}
                  onChange={setResetPinValue}
                  leftIcon={<KeyRound className="h-4 w-4 text-slate-400" />}
                  ariaLabel="Temporary 6-digit Admin PIN"
                />
                <p className="mt-1 text-xs text-slate-500">
                  Admin will be prompted to set a new 6-digit PIN on next login.
                </p>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetPinAdmin(null)}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resettingPin || resetPinValue.length !== 6}
                  className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {resettingPin ? 'Saving...' : 'Reset PIN'}
                </button>
              </div>
            </form>
          </div>
        )}

        {editTenant && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <form
              onSubmit={handleUpdateTenant}
              className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900">
                  Edit Tenant &middot; {editTenant.name}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditTenant(null)}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-900"
                >
                  Close
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Organization Name
                  </label>
                  <input
                    required
                    value={editForm.name}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Tenant Slug
                  </label>
                  <input
                    required
                    value={editForm.slug}
                    onChange={(e) =>
                      setEditForm({ ...editForm, slug: e.target.value.toLowerCase() })
                    }
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">Plan</label>
                  <input
                    required
                    value={editForm.plan}
                    onChange={(e) => setEditForm({ ...editForm, plan: e.target.value })}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Timezone
                  </label>
                  <input
                    required
                    value={editForm.timezone}
                    onChange={(e) => setEditForm({ ...editForm, timezone: e.target.value })}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Address (Optional)
                  </label>
                  <input
                    value={editForm.address}
                    onChange={(e) => setEditForm({ ...editForm, address: e.target.value })}
                    placeholder="Registered office / site address"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    GST Number (Optional)
                  </label>
                  <input
                    value={editForm.gst_number}
                    onChange={(e) =>
                      setEditForm({ ...editForm, gst_number: e.target.value.toUpperCase() })
                    }
                    placeholder="e.g. 27AABCU9603R1ZM"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm uppercase"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Tenant Email (Optional)
                  </label>
                  <input
                    type="email"
                    value={editForm.email}
                    onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                    placeholder="accounts@company.com"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Tenant Logo (Optional)
                  </label>
                  {editTenant.logo_url && !removeEditLogo && !editLogoFile && (
                    <div className="mb-2 flex items-center gap-3">
                      <img
                        src={resolveFileUrl(editTenant.logo_url)}
                        alt={editTenant.name}
                        className="h-10 w-10 rounded-lg border border-slate-200 bg-white object-contain p-0.5"
                      />
                      <button
                        type="button"
                        onClick={() => setRemoveEditLogo(true)}
                        className="text-xs font-medium text-red-600 hover:underline"
                      >
                        Remove existing logo
                      </button>
                    </div>
                  )}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      setEditLogoFile(e.target.files?.[0] ?? null);
                      setRemoveEditLogo(false);
                    }}
                    className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:font-semibold file:text-indigo-700 hover:file:bg-indigo-100"
                  />
                </div>
                <div className="sm:col-span-2 space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                  <p className="text-xs font-bold text-slate-800">
                    Punch Verification Feature Permissions
                  </p>
                  <p className="text-[11px] text-slate-500">
                    By default, GPS and Photo verification are strictly enforced. Enable below to
                    allow this tenant&apos;s Admin to turn them off globally or per employee.
                  </p>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={editForm.sa_gps_control}
                      onChange={(e) =>
                        setEditForm({ ...editForm, sa_gps_control: e.target.checked })
                      }
                    />
                    <span>Allow Tenant Admin to disable / configure GPS verification</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={editForm.sa_photo_control}
                      onChange={(e) =>
                        setEditForm({ ...editForm, sa_photo_control: e.target.checked })
                      }
                    />
                    <span>Allow Tenant Admin to disable / configure Photo &amp; Face verification</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={editForm.sa_wifi_ip_control}
                      onChange={(e) =>
                        setEditForm({ ...editForm, sa_wifi_ip_control: e.target.checked })
                      }
                    />
                    <span>Allow Tenant Admin to configure Office Wi-Fi Static IP fallback</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium text-emerald-800">
                    <input
                      type="checkbox"
                      checked={editForm.sa_leave_control}
                      onChange={(e) =>
                        setEditForm({ ...editForm, sa_leave_control: e.target.checked })
                      }
                    />
                    <span>
                      Enable Leave Management Module (EL, Casual, Medical, Mandatory Holidays &amp;
                      Approvals)
                    </span>
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditTenant(null)}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        )}

        {deleteTenantTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <form
              onSubmit={handleConfirmDeleteTenant}
              className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl"
            >
              <div>
                <h3 className="text-base font-bold text-red-700">
                  Delete Tenant &middot; {deleteTenantTarget.name}
                </h3>
                <p className="mt-1 text-xs text-slate-600">
                  This permanently deletes all admins, employees, face photos, punch history,
                  selfies, locations, and audit logs for{' '}
                  <strong className="font-mono">{deleteTenantTarget.slug}</strong>. This action
                  cannot be undone.
                </p>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Type <span className="font-mono font-bold text-red-700">DELETE</span> to confirm
                </label>
                <input
                  required
                  autoFocus
                  value={deleteSlugConfirm}
                  onChange={(e) => setDeleteSlugConfirm(e.target.value.toUpperCase())}
                  placeholder="DELETE"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm uppercase"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setDeleteTenantTarget(null);
                    setDeleteSlugConfirm('');
                  }}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    deletingTenant || deleteSlugConfirm.trim().toUpperCase() !== 'DELETE'
                  }
                  className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {deletingTenant ? 'Deleting...' : 'Delete Permanently'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </ConsoleSidebarLayout>
  );
}
