import React, { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { ACCESS_KEY_MODE, adminFetch } from '../../lib/api';
import { CommandPalette } from '../CommandPalette';
import {
  LayoutDashboard,
  Users,
  PhoneCall,
  Hash,
  CreditCard,
  ShieldCheck,
  Activity,
  Settings,
  FileText,
  LogOut,
  Search,
  Menu,
  X,
  ExternalLink,
  ChevronRight,
  BarChart3,
  Sparkles,
  Inbox,
  SlidersHorizontal,
  BadgeCheck,
  Receipt,
  ReceiptText,
  SquareKanban,
  PanelLeftClose,
  PanelLeftOpen,
  Trash2,
} from 'lucide-react';
import { ReminderPopups } from '../crm/ReminderPopups';

const SIDEBAR_KEY = 'claritiy_admin_sidebar';

interface AdminLayoutProps {
  currentPath: string;
  onNavigate: (path: string) => void;
  children: React.ReactNode;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({ currentPath, onNavigate, children }) => {
  const { staff, signOut, hasPermission } = useAuth();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // Sales CRM: my reminders that are due today or overdue, shown on the menu item everywhere.
  const [crmDue, setCrmDue] = useState(0);
  const canCrm = hasPermission('crm:view');
  // Sidebar: icons only on the CRM by default (the board needs the width); the person's own
  // choice, once made, is remembered on this browser.
  const [sidebarPref, setSidebarPref] = useState<string | null>(() => {
    try { return localStorage.getItem(SIDEBAR_KEY); } catch { return null; }
  });
  const collapsed = sidebarPref ? sidebarPref === 'collapsed' : currentPath.startsWith('/crm');
  const toggleSidebar = () => {
    const next = collapsed ? 'expanded' : 'collapsed';
    setSidebarPref(next);
    try { localStorage.setItem(SIDEBAR_KEY, next); } catch { /* private mode: not remembered */ }
  };
  useEffect(() => {
    if (!canCrm) return;
    let stop = false;
    const check = () => adminFetch<{ data: { myAppointmentsToday: number; myAppointmentsOverdue: number } }>('/api/v2/admin/crm/stats')
      .then((r) => { if (!stop) setCrmDue((r.data?.myAppointmentsToday || 0) + (r.data?.myAppointmentsOverdue || 0)); })
      .catch(() => { /* the badge is a hint; the CRM page shows errors */ });
    check();
    const t = setInterval(check, 120_000);
    return () => { stop = true; clearInterval(t); };
  }, [canCrm]);

  // Ctrl+K / Cmd+K toggles the search palette (the hint next to the search box promises it).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(open => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const navItems = [
    { label: 'Overview', path: '/overview', icon: LayoutDashboard },
    { label: 'Control Panel', path: '/control', icon: SlidersHorizontal, perm: 'settings:manage' },
    { label: 'Customers', path: '/customers', icon: Users, perm: 'customers:view' },
    // Hidden while Claritiy KYC has no outcome: customers on their own carrier account did KYC with
    // that carrier. It comes back when the managed-number switch is on or such a number is in service.
    ...(staff?.kycInUse === false ? [] : [{ label: 'KYC', path: '/kyc', icon: BadgeCheck, perm: 'customers:view' }]),
    { label: 'Calls & Telephony', path: '/calls', icon: PhoneCall },
    { label: 'Usage & Telemetry', path: '/usage', icon: BarChart3, perm: 'metrics:view' },
    { label: 'AI Usage', path: '/ai-usage', icon: Sparkles, perm: 'metrics:view' },
    { label: 'Sales CRM', path: '/crm', icon: SquareKanban, perm: 'crm:view' },
    { label: 'Website leads', path: '/leads', icon: Inbox, perm: 'customers:view' },
    { label: 'Phone Numbers', path: '/numbers', icon: Hash, perm: 'numbers:activate' },
    { label: 'Payments & GST', path: '/payments', icon: Receipt, perm: 'payments:view' },
    { label: 'Invoices', path: '/invoices', icon: ReceiptText, perm: 'invoices:view' },
    { label: 'Plans & Links', path: '/plans', icon: CreditCard, perm: 'plans:manage' },
    { label: 'Staff Governance', path: '/staff', icon: ShieldCheck, perm: 'staff:manage' },
    { label: 'System Health', path: '/health', icon: Activity, perm: 'metrics:view' },
    { label: 'Audit Logs', path: '/audit-logs', icon: FileText, perm: 'audit:view' },
    { label: 'Test data cleanup', path: '/cleanup', icon: Trash2, perm: 'data:test_cleanup' },
    { label: 'Settings', path: '/settings', icon: Settings, perm: 'settings:manage' },
  ].filter((item) => !item.perm || hasPermission(item.perm as any));

  return (
    <div className="min-h-screen bg-white text-black flex flex-col md:flex-row antialiased font-sans">
      {/* Sidebar for Desktop (collapsible to icons) */}
      <aside aria-label="Console menu" className={`hidden md:flex flex-col ${collapsed ? 'w-16' : 'w-60'} bg-white border-r border-zinc-200/90 shrink-0 h-screen sticky top-0 z-30 transition-[width] duration-150`}>
        {/* Brand Header */}
        <div className={`${collapsed ? 'p-3 justify-center' : 'px-4 py-3.5 justify-between'} border-b border-zinc-200/80 flex items-center`}>
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-black text-white flex items-center justify-center font-extrabold text-base shadow-sm shrink-0">
              C
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <div className="font-bold text-black text-sm tracking-tight truncate">Claritiy Voice</div>
                <div className="text-[10px] text-zinc-600 font-mono tracking-wider uppercase">ADMIN CONSOLE</div>
              </div>
            )}
          </div>
          {!collapsed && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-zinc-100 text-zinc-700 border border-zinc-300 font-medium">LIVE</span>
          )}
        </div>

        {/* Quick Search Button */}
        <div className={collapsed ? 'px-2 py-2' : 'px-3 py-2.5'}>
          <button
            onClick={() => setPaletteOpen(true)}
            title="Search console (Ctrl+K)"
            aria-label={collapsed ? 'Search console (Ctrl+K)' : undefined}
            className={`w-full flex items-center ${collapsed ? 'justify-center p-2' : 'justify-between px-3 py-2'} rounded-xl bg-zinc-50 border border-zinc-200 text-zinc-600 hover:text-black hover:border-zinc-300 text-xs transition-colors cursor-pointer`}
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5 text-zinc-500" />
              {!collapsed && <span>Search console...</span>}
            </span>
            {!collapsed && (
              <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600 border border-zinc-200">Ctrl+K</kbd>
            )}
          </button>
        </div>

        {/* Navigation Links */}
        <nav className={`flex-1 ${collapsed ? 'px-2' : 'px-3'} py-1 space-y-0.5 overflow-y-auto`}>
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = currentPath.startsWith(item.path);
            return (
              <button
                key={item.path}
                onClick={() => onNavigate(item.path)}
                title={collapsed ? item.label : undefined}
                aria-label={collapsed ? `${item.label}${item.path === '/crm' && crmDue > 0 ? ` (${crmDue} reminders due)` : ''}` : undefined}
                className={`relative w-full flex items-center ${collapsed ? 'justify-center p-2.5' : 'justify-between px-3 py-2'} rounded-xl text-xs font-medium transition-all cursor-pointer ${
                  isActive
                    ? 'bg-black text-white font-semibold shadow-sm'
                    : 'text-zinc-600 hover:text-black hover:bg-zinc-100/80'
                }`}
              >
                <div className="flex items-center gap-3">
                  <Icon className={`h-4 w-4 ${isActive ? 'text-white' : 'text-zinc-500'}`} />
                  {!collapsed && <span>{item.label}</span>}
                  {!collapsed && item.path === '/crm' && crmDue > 0 && (
                    <span aria-label={`${crmDue} reminders due`} className="ml-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">{crmDue}</span>
                  )}
                </div>
                {collapsed && item.path === '/crm' && crmDue > 0 && (
                  <span aria-hidden className="absolute top-1 right-1 min-w-[16px] h-[16px] px-0.5 rounded-full bg-red-600 text-white text-[9px] font-bold flex items-center justify-center">{crmDue}</span>
                )}
                {!collapsed && isActive && <ChevronRight className="h-3.5 w-3.5 text-white" />}
              </button>
            );
          })}
        </nav>

        <div className={`${collapsed ? 'px-2' : 'px-3'} py-2 border-t border-zinc-200/80`}>
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={collapsed ? 'Expand the menu' : 'Collapse the menu'}
            title={collapsed ? 'Expand the menu' : 'Collapse the menu'}
            className={`w-full flex items-center ${collapsed ? 'justify-center' : 'gap-2 px-3'} py-2 rounded-xl text-xs text-zinc-600 hover:text-black hover:bg-zinc-100 cursor-pointer`}
          >
            {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <><PanelLeftClose className="h-4 w-4" /><span>Collapse menu</span></>}
          </button>
        </div>

        {/* Staff Profile Footer */}
        {collapsed ? (
          <div className="p-2 border-t border-zinc-200/80 bg-zinc-50 flex flex-col items-center gap-2">
            <span title={`${staff?.name || 'Staff'} · ${staff?.role || ''}`} className="h-8 w-8 rounded-full bg-zinc-800 text-white text-[11px] font-bold flex items-center justify-center">
              {(staff?.name || staff?.email || '?').slice(0, 1).toUpperCase()}
            </span>
            {!ACCESS_KEY_MODE && (
              <button onClick={() => signOut()} aria-label="Sign out" title="Sign out" className="p-2 rounded-lg text-zinc-600 hover:text-black hover:bg-zinc-100 cursor-pointer">
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ) : (
          <div className="p-3 border-t border-zinc-200/80 bg-zinc-50">
            <div className="flex items-center justify-between mb-2">
              <div className="min-w-0 pr-2">
                <p className="text-xs font-semibold text-black truncate">{staff?.name || 'Staff'}</p>
                <p className="text-[11px] text-zinc-600 truncate">{staff?.email}</p>
              </div>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-zinc-100 text-zinc-700 border border-zinc-300 shrink-0">
                {staff?.role}
              </span>
            </div>

            {!ACCESS_KEY_MODE && (
            <button
              onClick={() => signOut()}
              className="w-full flex items-center justify-center gap-2 py-1.5 px-3 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-zinc-600 hover:text-black border border-zinc-200 text-xs transition-colors cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
            )}
          </div>
        )}
      </aside>

      {/* Mobile Header */}
      <div className="md:hidden flex items-center justify-between p-4 bg-white border-b border-zinc-200">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-black text-white flex items-center justify-center font-bold text-sm">
            C
          </div>
          <span className="font-bold text-sm text-black">Claritiy Voice Admin</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setPaletteOpen(true)}
            className="p-2 rounded-lg bg-zinc-100 text-zinc-700 border border-zinc-200"
          >
            <Search className="h-4 w-4" />
          </button>
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="p-2 rounded-lg bg-zinc-100 text-zinc-700 border border-zinc-200"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden bg-zinc-50 border-b border-zinc-200 p-4 space-y-2 animate-in slide-in-from-top duration-150">
          {navItems.map((item) => {
            const isActive = currentPath.startsWith(item.path);
            return (
              <button
                key={item.path}
                onClick={() => {
                  onNavigate(item.path);
                  setMobileMenuOpen(false);
                }}
                className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                  isActive ? 'bg-black text-white font-semibold' : 'text-zinc-700 hover:bg-zinc-100'
                }`}
              >
                {item.label}{item.path === '/crm' && crmDue > 0 ? ` (${crmDue} due)` : ''}
              </button>
            );
          })}
          <div className={`pt-2 border-t border-zinc-200 ${ACCESS_KEY_MODE ? 'hidden' : ''}`}>
            <button
              onClick={() => signOut()}
              className="w-full text-left px-3 py-2 rounded-lg text-sm text-zinc-600 hover:text-black"
            >
              Sign Out
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-y-auto bg-white">
        {/* Top Navbar */}
        <header className="hidden md:flex items-center justify-between h-14 px-4 border-b border-zinc-200/80 bg-white/80 backdrop-blur-md sticky top-0 z-20">
          <div className="flex items-center gap-2 text-xs font-mono text-zinc-600">
            <span>CONSOLE</span>
            <span className="text-zinc-400">/</span>
            <span className="text-black">{navItems.find((i) => currentPath === i.path || currentPath.startsWith(`${i.path}/`))?.label || 'Overview'}{currentPath.startsWith('/customers/') ? ' / Customer' : ''}</span>
          </div>

          <div className="flex items-center gap-3">
            <a
              href="https://www.claritiy.com"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-zinc-600 hover:text-black flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-zinc-100 border border-transparent hover:border-zinc-200 transition-colors"
            >
              <span>Customer Portal</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </header>

        {/* Page Content Body */}
        {/* Full width: no max-width cap, so wide screens are used (owner request 2026-12-02). */}
        <div className="flex-1 p-4 w-full min-w-0">
          {children}
        </div>
      </main>

      {/* Due-now reminders, on every page */}
      <ReminderPopups enabled={canCrm} canEdit={hasPermission('crm:edit')} onOpenDeal={(id) => onNavigate(`/crm/deals/${id}`)} />

      {/* Global Command Palette */}
      <CommandPalette
        isOpen={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={onNavigate}
      />
    </div>
  );
};
