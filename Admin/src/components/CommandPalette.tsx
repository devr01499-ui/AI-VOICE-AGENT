import React, { useEffect, useState } from 'react';
import { Search, User, Phone, LayoutDashboard, CreditCard, Shield, Settings, Activity, ArrowRight, X } from 'lucide-react';
import { adminFetch } from '../lib/api';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (path: string) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ isOpen, onClose, onNavigate }) => {
  const [query, setQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);

  // Ctrl/Cmd+K (open and close) is handled by AdminLayout, which owns the open state.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!query.trim() || query.length < 2) {
      setCustomerResults([]);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        setSearching(true);
        const res = await adminFetch<{ success: boolean; data: any[] }>(
          `/api/v2/admin/customers?q=${encodeURIComponent(query.trim())}&limit=5`
        ).catch(() => ({ success: false, data: [] }));

        if (res.success && Array.isArray(res.data)) {
          setCustomerResults(res.data);
        }
      } catch {
        // Ignore search errors in palette
      } finally {
        setSearching(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [query]);

  if (!isOpen) return null;

  const quickNav = [
    { title: 'Overview & Daily Metrics', path: '/overview', icon: LayoutDashboard },
    { title: 'Customers Directory', path: '/customers', icon: User },
    { title: 'Telephony & Live Calls', path: '/calls', icon: Phone },
    { title: 'Usage & Provider Telemetry', path: '/usage', icon: Activity },
    { title: 'AI Usage (Gemini tokens & cost)', path: '/ai-usage', icon: Activity },
    { title: 'Sales CRM (board, reminders, invoices)', path: '/crm', icon: User },
    { title: 'Website leads (chatbot)', path: '/leads', icon: User },
    { title: 'Plans & Payment Links', path: '/plans', icon: CreditCard },
    { title: 'Invoices (proforma, tax invoice PDFs)', path: '/invoices', icon: CreditCard },
    { title: 'Staff Governance & Access', path: '/staff', icon: Shield },
    { title: 'System Health & Integrations', path: '/health', icon: Activity },
    { title: 'Platform Settings & Caps', path: '/settings', icon: Settings },
  ].filter((item) => !query.trim() || item.title.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 p-4 bg-black/40 backdrop-blur-md animate-in fade-in duration-150">
      <div className="w-full max-w-2xl bg-zinc-50 border border-zinc-200 rounded-2xl shadow-2xl overflow-hidden flex flex-col">
        {/* Search Input Bar */}
        <div className="flex items-center px-4 py-3.5 border-b border-zinc-200 gap-3 bg-white">
          {searching ? (
            <div className="h-4 w-4 border-2 border-black/20 border-t-black rounded-full animate-spin shrink-0" />
          ) : (
            <Search className="h-5 w-5 text-zinc-600 shrink-0" />
          )}
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search customers by email, name, phone, or jump to page... (ESC to close)"
            autoFocus
            className="w-full bg-transparent text-black placeholder-zinc-500 focus:outline-none text-sm font-sans"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="text-zinc-500 hover:text-black p-1 rounded-md"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <kbd className="hidden sm:inline-block px-2 py-0.5 text-[10px] font-mono text-zinc-600 bg-zinc-100 rounded border border-zinc-200">
            ESC
          </kbd>
        </div>

        {/* Results Body */}
        <div className="max-h-96 overflow-y-auto p-2 divide-y divide-zinc-200/40">
          {/* Customers matches */}
          {customerResults.length > 0 && (
            <div className="p-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-600 mb-2 px-2 font-mono">
                Matching Customers
              </p>
              <div className="space-y-1">
                {customerResults.map((cust) => (
                  <button
                    key={cust.id}
                    onClick={() => {
                      onNavigate(`/customers/${cust.id}`);
                      onClose();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-zinc-100 transition-colors flex items-center justify-between group cursor-pointer"
                  >
                    <div className="flex items-center gap-3">
                      <div className="h-8 w-8 rounded-lg bg-zinc-100 border border-zinc-200 flex items-center justify-center text-black">
                        <User className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-sm font-medium text-black flex items-center gap-2">
                          <span>{cust.fullName || 'Anonymous'}</span>
                          <span
                            className="text-[10px] px-1.5 py-0.2 rounded font-mono uppercase bg-zinc-100 text-zinc-700 border border-zinc-300"
                          >
                            {cust.accountStatus}
                          </span>
                        </div>
                        <div className="text-xs text-zinc-600">{cust.email}</div>
                      </div>
                    </div>
                    <ArrowRight className="h-4 w-4 text-zinc-400 group-hover:text-black transition-colors" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Navigation matches */}
          <div className="p-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-600 mb-2 px-2 font-mono">
              Console Navigation
            </p>
            <div className="space-y-1">
              {quickNav.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.path}
                    onClick={() => {
                      onNavigate(item.path);
                      onClose();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-zinc-100 transition-colors flex items-center justify-between group cursor-pointer"
                  >
                    <div className="flex items-center gap-3">
                      <div className="h-8 w-8 rounded-lg bg-zinc-100 border border-zinc-200 flex items-center justify-center text-zinc-600 group-hover:text-black transition-colors">
                        <Icon className="h-4 w-4" />
                      </div>
                      <span className="text-sm font-medium text-zinc-800 group-hover:text-black transition-colors">
                        {item.title}
                      </span>
                    </div>
                    <ArrowRight className="h-4 w-4 text-zinc-400 group-hover:text-black transition-colors" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer info */}
        <div className="px-4 py-2.5 bg-white border-t border-zinc-200 text-[11px] text-zinc-600 flex items-center justify-between font-mono">
          <span>Claritiy Voice Command Bar</span>
          <span>Press ↑↓ to navigate, Enter to select</span>
        </div>
      </div>
    </div>
  );
};
