'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Users,
  CheckCircle2,
  Ban,
} from 'lucide-react';
import {
  formatDateTimeDDMMYYYY12Hr,
  type AuditLog,
  type Tenant,
  type TenantAdmin,
} from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';
import { PinInput } from '@/components/PinInput';
import { TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';
import { FaceHealthTab } from '@/components/superadmin/FaceHealthTab';
import { useAuthSession } from '@/components/useAuthSession';

interface TenantRow extends Tenant {
  admin_count: number;
  employee_count: number;
  punch_count: number;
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
  const { user, loading, logout } = useAuthSession('superadmin');
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<SuperadminAuditRow[]>([]);
  const [tab, setTab] = useState<'tenants' | 'audit' | 'face'>('tenants');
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
    admin_name: '',
    admin_phone: '',
    admin_pin: '123456',
  });

  // Manage tenant admins modal
  const [selectedTenant, setSelectedTenant] = useState<TenantRow | null>(null);
  const [tenantAdmins, setTenantAdmins] = useState<TenantAdmin[]>([]);
  const [newAdmin, setNewAdmin] = useState({ name: '', phone: '', pin: '123456' });
  const [resetPinAdmin, setResetPinAdmin] = useState<TenantAdmin | null>(null);
  const [resetPinValue, setResetPinValue] = useState('123456');
  const [resettingPin, setResettingPin] = useState(false);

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
      await apiRequest('/api/superadmin/tenants', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setShowCreate(false);
      setForm({
        name: '',
        slug: '',
        plan: 'standard',
        timezone: 'Asia/Kolkata',
        admin_name: '',
        admin_phone: '',
        admin_pin: '123456',
      });
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create tenant');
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

  const openAdminsModal = async (t: TenantRow) => {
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

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        Loading Superadmin Console...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="bg-slate-950 text-white shadow">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-3">
            <Shield className="h-6 w-6 text-indigo-400" />
            <div>
              <h1 className="text-base font-bold">AttendX SaaS Control Plane</h1>
              <p className="text-xs text-slate-400">{user.name}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <TrustWorkLogoButton align="right" />
            <button
              onClick={logout}
              className="flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <LogOut className="h-4 w-4" /> Logout
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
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

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2">
            <button
              onClick={() => setTab('tenants')}
              className={`rounded-xl px-4 py-2 text-sm font-semibold ${
                tab === 'tenants'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Tenants
            </button>
            <button
              onClick={() => setTab('audit')}
              className={`rounded-xl px-4 py-2 text-sm font-semibold ${
                tab === 'audit'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Platform Audit Log
            </button>
            <button
              onClick={() => setTab('face')}
              className={`rounded-xl px-4 py-2 text-sm font-semibold ${
                tab === 'face'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Face Quality &amp; Tuning
            </button>
          </div>

          <button
            onClick={() => setShowCreate((v) => !v)}
            className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" /> Create Tenant
          </button>
        </div>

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
                  required
                  value={form.admin_phone}
                  onChange={(e) => setForm({ ...form, admin_phone: e.target.value })}
                  placeholder="9876543210"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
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
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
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

        {tab === 'tenants' ? (
          <div className="overflow-hidden rounded-2xl bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-100 bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Organization</th>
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
                  {tenants.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-semibold text-slate-900">
                        <div className="flex items-center gap-2">
                          <Building2 className="h-4 w-4 text-slate-400" />
                          {t.name}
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
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex gap-2">
                          <button
                            onClick={() => openAdminsModal(t)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Users className="h-3.5 w-3.5" /> Admins
                          </button>
                          <button
                            onClick={() => toggleTenantStatus(t)}
                            className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                              t.status === 'active'
                                ? 'bg-red-50 text-red-700 hover:bg-red-100'
                                : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            }`}
                          >
                            {t.status === 'active' ? 'Suspend' : 'Activate'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {tenants.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No tenants provisioned yet. Click &ldquo;Create Tenant&rdquo; to start.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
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

        {tab === 'face' && <FaceHealthTab />}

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
                  onClick={() => setSelectedTenant(null)}
                  className="text-sm font-medium text-slate-500 hover:text-slate-900"
                >
                  Close
                </button>
              </div>

              <div className="mb-4 space-y-2">
                {tenantAdmins.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-sm"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">{a.name}</p>
                      <p className="text-xs text-slate-500">
                        {a.phone} {a.must_change_pin ? '· Temp PIN pending' : ''}
                      </p>
                    </div>
                    <button
                      onClick={() => handleResetAdminPin(a)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <KeyRound className="h-3.5 w-3.5" /> Reset PIN
                    </button>
                  </div>
                ))}
              </div>

              <form onSubmit={handleAddAdmin} className="space-y-3 border-t border-slate-100 pt-4">
                <p className="text-xs font-semibold uppercase text-slate-600">
                  Add Tenant Admin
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
                    required
                    placeholder="Phone"
                    value={newAdmin.phone}
                    onChange={(e) => setNewAdmin({ ...newAdmin, phone: e.target.value })}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm"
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
      </main>
    </div>
  );
}
