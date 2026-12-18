'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowLeftRight,
  CalendarDays,
  ClipboardCheck,
  FileBarChart,
  LayoutDashboard,
  MapPin,
  RefreshCw,
  Settings,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  DEFAULT_SETTINGS,
  formatDateDDMMYYYY,
  formatIsoDateToDDMMYYYY,
  formatTenantAppName,
  type Employee,
  type Location,
  type Shift,
  type TenantSettings,
} from '@attendance/shared';
import { apiRequest, resolveFileUrl, setSuperadminTenantScope } from '@/lib/api';
import { syncTenantPwaHead } from '@/lib/pwa-branding';
import { ConsoleSidebarLayout } from '@/components/ConsoleSidebarLayout';
import { TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';
import { useAuthSession } from '@/components/useAuthSession';
import { DashboardTab } from '@/components/admin/DashboardTab';
import { ReviewPunchesTab } from '@/components/admin/ReviewPunchesTab';
import { EmployeesTab } from '@/components/admin/EmployeesTab';
import { LocationsTab } from '@/components/admin/LocationsTab';
import { ShiftsSettingsTab } from '@/components/admin/ShiftsSettingsTab';
import { ReportsAuditTab } from '@/components/admin/ReportsAuditTab';
import { LeavesTab } from '@/components/admin/LeavesTab';
import { TenantShareBar } from '@/components/admin/TenantShareBar';

type AdminTab =
  | 'dashboard'
  | 'punches'
  | 'leaves'
  | 'employees'
  | 'locations'
  | 'rules'
  | 'reports';
type AdminEmployeeRow = Employee & {
  shift_name?: string | null;
  rereg_flag?: number;
  rereg_reason?: string | null;
};

export default function AdminDashboardPage() {
  const router = useRouter();
  const { user, loading, switchingRole, logout, refresh, switchRole } = useAuthSession('admin');
  const [tab, setTab] = useState<AdminTab>('dashboard');
  const [preselectManualEmpId, setPreselectManualEmpId] = useState<string | null>(null);
  const [employees, setEmployees] = useState<AdminEmployeeRow[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [settings, setSettings] = useState<TenantSettings>({
    tenant_id: '',
    ...DEFAULT_SETTINGS,
    updated_at: '',
  });
  const [dashboardTodayYmd, setDashboardTodayYmd] = useState<string | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardRefreshSeq, setDashboardRefreshSeq] = useState(0);
  const [pendingLeavesCount, setPendingLeavesCount] = useState(0);
  const lastEmployeesFetchRef = useRef(0);

  const loadWorkspace = useCallback(async () => {
    const [eRes, lRes, sRes, setRes] = await Promise.all([
      apiRequest<{ employees: AdminEmployeeRow[] }>('/api/admin/employees'),
      apiRequest<{ locations: Location[] }>('/api/admin/locations'),
      apiRequest<{ shifts: Shift[] }>('/api/admin/shifts'),
      apiRequest<{ settings: TenantSettings }>('/api/admin/settings'),
    ]);
    setEmployees(eRes.employees);
    lastEmployeesFetchRef.current = Date.now();
    setLocations(lRes.locations);
    setShifts(sRes.shifts);
    setSettings(setRes.settings);
    if (setRes.settings.sa_leave_control === 1) {
      apiRequest<{ requests: Array<{ status: string }> }>('/api/admin/leaves/overview')
        .then((res) =>
          setPendingLeavesCount(res.requests.filter((r) => r.status === 'pending').length)
        )
        .catch(() => {});
    } else {
      setPendingLeavesCount(0);
    }
  }, []);

  const reloadEmployees = useCallback(async () => {
    const eRes = await apiRequest<{ employees: AdminEmployeeRow[] }>('/api/admin/employees');
    setEmployees(eRes.employees);
    lastEmployeesFetchRef.current = Date.now();
  }, []);

  const userSub = user?.sub;
  const userTenantId = user?.tenant_id;
  const userTenantSlug = user?.tenant_slug;
  const userTenantName = user?.tenant_name;
  const userTenantShortName = user?.tenant_short_name;
  const userTenantLogoUrl = user?.tenant_logo_url;

  useEffect(() => {
    if (userSub) {
      syncTenantPwaHead({
        slug: userTenantSlug,
        appName: formatTenantAppName(userTenantName, userTenantShortName),
        orgName: userTenantName,
        iconUrl: userTenantLogoUrl ? resolveFileUrl(userTenantLogoUrl) : null,
      });
    }
  }, [userSub, userTenantSlug, userTenantName, userTenantShortName, userTenantLogoUrl]);

  useEffect(() => {
    if (userSub && userTenantId) {
      loadWorkspace().catch(() => {});
    }
  }, [userSub, userTenantId, loadWorkspace]);

  useEffect(() => {
    if (
      userSub &&
      userTenantId &&
      tab === 'employees' &&
      Date.now() - lastEmployeesFetchRef.current > 15_000
    ) {
      reloadEmployees().catch(() => {});
    }
  }, [tab, userSub, userTenantId, reloadEmployees]);

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">
        Loading Admin Console...
      </div>
    );
  }

  const leaveEnabled = settings.sa_leave_control === 1;
  const activeTab: AdminTab = tab === 'leaves' && !leaveEnabled ? 'dashboard' : tab;

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
    { id: 'punches', label: 'Punches & Review', icon: <ClipboardCheck className="h-4 w-4" /> },
    ...(leaveEnabled
      ? [
          {
            id: 'leaves' as AdminTab,
            label: 'Leaves',
            icon: <CalendarDays className="h-4 w-4" />,
            badge: pendingLeavesCount,
          },
        ]
      : []),
    { id: 'employees', label: 'Employees', icon: <Users className="h-4 w-4" /> },
    { id: 'locations', label: 'Locations', icon: <MapPin className="h-4 w-4" /> },
    { id: 'rules', label: 'Shifts & Rules', icon: <Settings className="h-4 w-4" /> },
    { id: 'reports', label: 'Reports & Audit', icon: <FileBarChart className="h-4 w-4" /> },
  ];

  const brandIcon = user.tenant_logo_url ? (
    <img
      src={resolveFileUrl(user.tenant_logo_url)}
      alt={user.tenant_name || 'Organization logo'}
      className="h-8 w-8 rounded-lg bg-white object-contain p-0.5"
    />
  ) : (
    <ShieldCheck className="h-6 w-6 text-blue-400" />
  );

  const canSwitchToEmployee = Boolean(user.can_switch_role && !user.acting_as_superadmin);
  const todayDDMMYYYY = dashboardTodayYmd
    ? formatIsoDateToDDMMYYYY(dashboardTodayYmd)
    : formatDateDDMMYYYY(new Date().toISOString(), user.timezone);

  return (
    <ConsoleSidebarLayout
      brandTitle={`${user.tenant_name} · Admin`}
      brandSubtitle={`${user.name} · ${user.timezone}`}
      brandIcon={brandIcon}
      theme="admin"
      navItems={tabs}
      activeId={activeTab}
      onSelect={(id) => setTab(id as AdminTab)}
      onLogout={logout}
      headerTitle={
        activeTab === 'dashboard' ? (
          <>
            <span className="sm:hidden">Today ({todayDDMMYYYY})</span>
            <span className="hidden sm:inline">
              Today&apos;s Attendance Overview ({todayDDMMYYYY})
            </span>
          </>
        ) : undefined
      }
      headerRight={
        <div className="flex items-center gap-2 sm:gap-2.5">
          {activeTab === 'dashboard' && (
            <button
              type="button"
              onClick={() => setDashboardRefreshSeq((s) => s + 1)}
              disabled={dashboardLoading}
              className="hidden items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 md:inline-flex"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${dashboardLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          {canSwitchToEmployee && (
            <button
              type="button"
              disabled={switchingRole}
              onClick={() => void switchRole()}
              title="Switch to Employee Mode to punch IN/OUT"
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {switchingRole ? 'Switching...' : 'Employee Mode'}
              </span>
              <span className="sm:hidden">{switchingRole ? '...' : 'Punch'}</span>
            </button>
          )}
          <TenantShareBar
            tenantSlug={user.tenant_slug}
            tenantName={user.tenant_name}
            tenantShortName={user.tenant_short_name}
            tenantLogoUrl={user.tenant_logo_url ? resolveFileUrl(user.tenant_logo_url) : null}
          />
          <TrustWorkLogoButton align="right" />
        </div>
      }
      sidebarFooterExtra={
        user.acting_as_superadmin ? (
          <button
            type="button"
            onClick={() => {
              setSuperadminTenantScope(null);
              router.push('/superadmin');
            }}
            className="flex w-full items-center gap-2 rounded-xl bg-indigo-600/90 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-600"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            <span>Back to Super Admin</span>
          </button>
        ) : canSwitchToEmployee ? (
          <button
            type="button"
            disabled={switchingRole}
            onClick={() => void switchRole()}
            className="flex w-full items-center gap-2 rounded-xl bg-blue-600/90 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-600 disabled:opacity-50"
          >
            <UserCheck className="h-4 w-4 shrink-0" />
            <span>{switchingRole ? 'Switching...' : 'Switch to Employee'}</span>
          </button>
        ) : undefined
      }
      banner={
        user.acting_as_superadmin ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs text-indigo-900">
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
        ) : undefined
      }
    >

        {activeTab === 'dashboard' && (
          <DashboardTab
            timezone={user.timezone}
            locations={locations}
            settings={settings}
            refreshSignal={dashboardRefreshSeq}
            onLoadingChange={setDashboardLoading}
            onTodayLoaded={setDashboardTodayYmd}
            onPendingLeavesChange={setPendingLeavesCount}
            onOpenPunches={() => setTab('punches')}
            onOpenEmployees={() => setTab('employees')}
            onOpenLeaves={() => setTab('leaves')}
            onOpenRules={() => setTab('rules')}
            onOpenLocations={() => setTab('locations')}
            onManualPunch={(empId) => {
              setPreselectManualEmpId(empId);
              setTab('punches');
            }}
          />
        )}
        {activeTab === 'punches' && (
          <ReviewPunchesTab
            employees={employees}
            locations={locations}
            timezone={user.timezone}
            preselectManualEmpId={preselectManualEmpId}
            onClearPreselect={() => setPreselectManualEmpId(null)}
          />
        )}
        {activeTab === 'leaves' && leaveEnabled && (
          <LeavesTab
            timezone={user.timezone}
            tenantName={user.tenant_name || 'Organization'}
            tenantAddress={user.tenant_address}
            tenantGst={user.tenant_gst}
            tenantLogoUrl={user.tenant_logo_url}
            onPendingCountChange={setPendingLeavesCount}
          />
        )}
        {activeTab === 'employees' && (
          <EmployeesTab
            employees={employees}
            shifts={shifts}
            locations={locations}
            settings={settings}
            timezone={user.timezone}
            empCodeStart={settings.emp_code_start}
            tenantName={user.tenant_name || 'Organization'}
            tenantAddress={user.tenant_address}
            tenantGst={user.tenant_gst}
            tenantLogoUrl={user.tenant_logo_url}
            onReload={async () => {
              await loadWorkspace();
              await refresh();
            }}
            onManualPunch={(empId) => {
              setPreselectManualEmpId(empId);
              setTab('punches');
            }}
          />
        )}
        {activeTab === 'locations' && (
          <LocationsTab
            locations={locations}
            saWifiIpControl={settings?.sa_wifi_ip_control === 1}
            onReload={loadWorkspace}
          />
        )}
        {activeTab === 'rules' && (
          <ShiftsSettingsTab
            shifts={shifts}
            employees={employees}
            settings={settings}
            tenantName={user.tenant_name || 'Organization'}
            tenantShortName={user.tenant_short_name}
            tenantLogoUrl={user.tenant_logo_url}
            onRefreshUser={refresh}
            onReload={loadWorkspace}
          />
        )}
        {activeTab === 'reports' && (
          <ReportsAuditTab
            employees={employees}
            timezone={user.timezone}
            tenantName={user.tenant_name || 'Organization'}
            tenantAddress={user.tenant_address}
            tenantGst={user.tenant_gst}
            tenantLogoUrl={user.tenant_logo_url}
          />
        )}
    </ConsoleSidebarLayout>
  );
}
