'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ClipboardCheck,
  FileBarChart,
  LayoutDashboard,
  LogOut,
  MapPin,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react';
import {
  DEFAULT_SETTINGS,
  formatTenantAppName,
  type Employee,
  type Location,
  type Shift,
  type TenantSettings,
} from '@attendance/shared';
import { apiRequest, resolveFileUrl, setSuperadminTenantScope } from '@/lib/api';
import { syncTenantPwaHead } from '@/lib/pwa-branding';
import { TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';
import { useAuthSession } from '@/components/useAuthSession';
import { DashboardTab } from '@/components/admin/DashboardTab';
import { ReviewPunchesTab } from '@/components/admin/ReviewPunchesTab';
import { EmployeesTab } from '@/components/admin/EmployeesTab';
import { LocationsTab } from '@/components/admin/LocationsTab';
import { ShiftsSettingsTab } from '@/components/admin/ShiftsSettingsTab';
import { ReportsAuditTab } from '@/components/admin/ReportsAuditTab';

type AdminTab = 'dashboard' | 'punches' | 'employees' | 'locations' | 'rules' | 'reports';

export default function AdminDashboardPage() {
  const router = useRouter();
  const { user, loading, logout, refresh } = useAuthSession('admin');
  const [tab, setTab] = useState<AdminTab>('dashboard');
  const [preselectManualEmpId, setPreselectManualEmpId] = useState<string | null>(null);
  const [employees, setEmployees] = useState<
    Array<Employee & { shift_name?: string | null; rereg_flag?: number; rereg_reason?: string | null }>
  >([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [settings, setSettings] = useState<TenantSettings>({
    tenant_id: '',
    ...DEFAULT_SETTINGS,
    updated_at: '',
  });

  const loadWorkspace = useCallback(async () => {
    const [eRes, lRes, sRes, setRes] = await Promise.all([
      apiRequest<{
        employees: Array<
          Employee & { shift_name?: string | null; rereg_flag?: number; rereg_reason?: string | null }
        >;
      }>('/api/admin/employees'),
      apiRequest<{ locations: Location[] }>('/api/admin/locations'),
      apiRequest<{ shifts: Shift[] }>('/api/admin/shifts'),
      apiRequest<{ settings: TenantSettings }>('/api/admin/settings'),
    ]);
    setEmployees(eRes.employees);
    setLocations(lRes.locations);
    setShifts(sRes.shifts);
    setSettings(setRes.settings);
  }, []);

  useEffect(() => {
    if (user) {
      syncTenantPwaHead({
        slug: user.tenant_slug,
        appName: formatTenantAppName(user.tenant_name, user.tenant_short_name),
        orgName: user.tenant_name,
        iconUrl: user.tenant_logo_url ? resolveFileUrl(user.tenant_logo_url) : null,
      });
      loadWorkspace().catch(() => {});
    }
  }, [user, loadWorkspace]);

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">
        Loading Tenant Admin Console...
      </div>
    );
  }

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
    { id: 'punches', label: 'Punches & Review', icon: <ClipboardCheck className="h-4 w-4" /> },
    { id: 'employees', label: 'Employees', icon: <Users className="h-4 w-4" /> },
    { id: 'locations', label: 'Locations', icon: <MapPin className="h-4 w-4" /> },
    { id: 'rules', label: 'Shifts & Rules', icon: <Settings className="h-4 w-4" /> },
    { id: 'reports', label: 'Reports & Audit', icon: <FileBarChart className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="bg-slate-900 text-white shadow">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-3">
            {user.tenant_logo_url ? (
              <img
                src={resolveFileUrl(user.tenant_logo_url)}
                alt={user.tenant_name || 'Organization logo'}
                className="h-8 w-8 rounded-lg bg-white object-contain p-0.5"
              />
            ) : (
              <ShieldCheck className="h-6 w-6 text-blue-400" />
            )}
            <div>
              <h1 className="text-base font-bold">
                {user.tenant_name} &middot; Admin Console
              </h1>
              <p className="text-xs text-slate-400">
                {user.name} &middot; {user.timezone}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <TrustWorkLogoButton align="right" />
            <button
              onClick={logout}
              className="flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium hover:bg-slate-700"
            >
              <LogOut className="h-4 w-4" /> Logout
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-4 py-5">
        {user.acting_as_superadmin && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs text-indigo-900">
            <span>
              Super Admin Mode &mdash; Managing <strong>{user.tenant_name}</strong> (
              <span className="font-mono">{user.tenant_slug}</span>)
            </span>
            <button
              type="button"
              onClick={() => {
                setSuperadminTenantScope(null);
                router.push('/superadmin');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back to Super Admin
            </button>
          </div>
        )}
        <nav className="mb-5 flex flex-wrap gap-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
                tab === t.id
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </nav>

        {tab === 'dashboard' && (
          <DashboardTab
            timezone={user.timezone}
            locations={locations}
            settings={settings}
            onOpenPunches={() => setTab('punches')}
            onOpenRules={() => setTab('rules')}
            onOpenLocations={() => setTab('locations')}
            onManualPunch={(empId) => {
              setPreselectManualEmpId(empId);
              setTab('punches');
            }}
          />
        )}
        {tab === 'punches' && (
          <ReviewPunchesTab
            employees={employees}
            locations={locations}
            timezone={user.timezone}
            preselectManualEmpId={preselectManualEmpId}
            onClearPreselect={() => setPreselectManualEmpId(null)}
          />
        )}
        {tab === 'employees' && (
          <EmployeesTab
            employees={employees}
            shifts={shifts}
            locations={locations}
            timezone={user.timezone}
            tenantName={user.tenant_name || 'Organization'}
            tenantAddress={user.tenant_address}
            tenantGst={user.tenant_gst}
            tenantLogoUrl={user.tenant_logo_url}
            onReload={loadWorkspace}
            onManualPunch={(empId) => {
              setPreselectManualEmpId(empId);
              setTab('punches');
            }}
          />
        )}
        {tab === 'locations' && (
          <LocationsTab locations={locations} onReload={loadWorkspace} />
        )}
        {tab === 'rules' && (
          <ShiftsSettingsTab
            shifts={shifts}
            settings={settings}
            tenantName={user.tenant_name || 'Organization'}
            tenantShortName={user.tenant_short_name}
            tenantLogoUrl={user.tenant_logo_url}
            onRefreshUser={refresh}
            onReload={loadWorkspace}
          />
        )}
        {tab === 'reports' && (
          <ReportsAuditTab
            employees={employees}
            timezone={user.timezone}
            tenantName={user.tenant_name || 'Organization'}
            tenantAddress={user.tenant_address}
            tenantGst={user.tenant_gst}
            tenantLogoUrl={user.tenant_logo_url}
          />
        )}
      </div>
    </div>
  );
}
