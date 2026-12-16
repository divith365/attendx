'use client';

import { useState, type ReactNode } from 'react';
import { LogOut, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';

export interface ConsoleNavItem {
  id: string;
  label: string;
  icon: ReactNode;
  badge?: number;
}

export function ConsoleSidebarLayout({
  brandTitle,
  brandSubtitle,
  brandIcon,
  theme = 'admin',
  navItems,
  activeId,
  onSelect,
  onLogout,
  sidebarFooterExtra,
  headerTitle,
  headerRight,
  banner,
  children,
}: {
  brandTitle: string;
  brandSubtitle?: string;
  brandIcon: ReactNode;
  theme?: 'admin' | 'superadmin';
  navItems: ConsoleNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  onLogout: () => void;
  sidebarFooterExtra?: ReactNode;
  headerTitle?: ReactNode;
  headerRight?: ReactNode;
  banner?: ReactNode;
  children: ReactNode;
}) {
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const activeItem = navItems.find((n) => n.id === activeId);
  const hasAnyBadge = navItems.some((n) => (n.badge ?? 0) > 0);
  const isSuper = theme === 'superadmin';
  const sidebarBg = isSuper ? 'bg-slate-950' : 'bg-emerald-950';
  const sidebarBorder = isSuper ? 'border-slate-800' : 'border-emerald-900';
  const activeClass = isSuper
    ? 'bg-purple-600 text-white shadow-sm'
    : 'bg-emerald-600 text-white shadow-sm';
  const hoverClass = isSuper
    ? 'text-slate-300 hover:bg-slate-800 hover:text-white'
    : 'text-emerald-100/80 hover:bg-emerald-900/70 hover:text-white';

  const handleSelectItem = (id: string) => {
    onSelect(id);
    setMobileOpen(false);
  };

  const renderSidebarContent = (collapsed: boolean, isMobile: boolean) => (
    <div className={`flex h-full flex-col ${sidebarBg} text-white`}>
      <div className={`flex items-center justify-between gap-2 border-b ${sidebarBorder} px-3 py-3.5`}>
        {(!collapsed || isMobile) && (
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="shrink-0">{brandIcon}</div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold leading-tight">{brandTitle}</p>
              {brandSubtitle && (
                <p className="truncate text-[11px] text-slate-400">{brandSubtitle}</p>
              )}
            </div>
          </div>
        )}
        {isMobile ? (
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close menu"
            title="Close menu"
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setDesktopCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar menu' : 'Collapse sidebar menu'}
            title={collapsed ? 'Expand menu' : 'Collapse menu'}
            className={`rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white ${
              collapsed ? 'mx-auto' : 'shrink-0'
            }`}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        )}
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
        {navItems.map((item) => {
          const isActive = item.id === activeId;
          const badgeCount = item.badge ?? 0;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectItem(item.id)}
              title={
                collapsed && !isMobile
                  ? badgeCount > 0
                    ? `${item.label} (${badgeCount} pending)`
                    : item.label
                  : undefined
              }
              className={`relative flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-xs font-semibold transition ${
                isActive ? activeClass : hoverClass
              } ${collapsed && !isMobile ? 'justify-center px-2' : ''}`}
            >
              <span className="relative shrink-0">
                {item.icon}
                {collapsed && !isMobile && badgeCount > 0 && (
                  <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-emerald-950" />
                )}
              </span>
              {(!collapsed || isMobile) && (
                <>
                  <span className="flex-1 truncate">{item.label}</span>
                  {badgeCount > 0 && (
                    <span className="shrink-0 rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold leading-none text-slate-950">
                      {badgeCount}
                    </span>
                  )}
                </>
              )}
            </button>
          );
        })}
      </nav>

      <div className="space-y-1 border-t border-slate-800 p-2">
        {sidebarFooterExtra && (!collapsed || isMobile) && (
          <div className="pb-1">{sidebarFooterExtra}</div>
        )}
        <button
          type="button"
          onClick={() => {
            setMobileOpen(false);
            onLogout();
          }}
          aria-label="Logout"
          title={collapsed || isMobile ? 'Logout' : undefined}
          className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-semibold text-red-300 transition hover:bg-red-950/60 hover:text-red-200 ${
            collapsed || isMobile ? 'justify-center px-2' : ''
          }`}
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!collapsed && !isMobile && <span>Logout</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-100">
      {/* Desktop collapsible sidebar */}
      <aside
        className={`hidden shrink-0 transition-all duration-200 md:sticky md:top-0 md:flex md:h-screen md:flex-col ${
          desktopCollapsed ? 'w-16' : 'w-60'
        }`}
      >
        {renderSidebarContent(desktopCollapsed, false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex h-full w-64 flex-col shadow-xl">
            {renderSidebarContent(false, true)}
          </aside>
        </div>
      )}

      {/* Right full-width main workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5 shadow-xs">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
              className="relative rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-50 md:hidden"
            >
              <Menu className="h-5 w-5" />
              {hasAnyBadge && (
                <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setDesktopCollapsed((c) => !c)}
              aria-label={desktopCollapsed ? 'Open sidebar menu' : 'Collapse sidebar menu'}
              title={desktopCollapsed ? 'Open menu' : 'Collapse menu'}
              className="hidden rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-50 md:inline-flex"
            >
              {desktopCollapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={
                    headerTitle
                      ? 'block truncate text-xs font-bold leading-tight text-slate-900 sm:text-sm'
                      : 'truncate text-sm font-bold text-slate-900'
                  }
                >
                  {headerTitle ?? activeItem?.label ?? brandTitle}
                </span>
                <span className="hidden truncate text-xs text-slate-400 sm:inline">
                  &middot; {brandTitle}
                </span>
              </div>
              {brandSubtitle && (
                <p className="truncate text-[11px] text-slate-500 md:hidden">{brandSubtitle}</p>
              )}
            </div>
          </div>
          {headerRight && <div className="shrink-0">{headerRight}</div>}
        </header>

        <main className="w-full flex-1 space-y-5 p-4 sm:p-6">
          {banner}
          {children}
        </main>
      </div>
    </div>
  );
}
