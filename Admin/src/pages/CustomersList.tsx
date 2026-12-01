import React, { useEffect, useState } from 'react';
import { adminFetch } from '../lib/api';
import { fmtDate } from '../lib/format';
import { CustomerSummary } from '../types/admin';
import {
  Search,
  User,
  Filter,
  AlertTriangle,
  ShieldAlert,
  ChevronLeft,
  ChevronRight,
  Phone,
  Eye,
  ArrowUpDown,
} from 'lucide-react';

interface CustomersListProps {
  onSelectCustomer: (id: string) => void;
}

export const CustomersList: React.FC<CustomersListProps> = ({ onSelectCustomer }) => {
  const [customers, setCustomers] = useState<CustomerSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [riskFilter, setRiskFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'minutes' | 'calls'>('newest');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const fetchCustomers = async () => {
    try {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({
        page: page.toString(),
        limit: '20',
        status: statusFilter,
        risk: riskFilter,
        sort: sortBy,
      });
      if (search.trim()) params.set('q', search.trim());

      const res = await adminFetch<{
        success: boolean;
        data: CustomerSummary[];
        pagination: { page: number; limit: number; total: number; totalPages: number };
      }>(`/api/v2/admin/customers?${params.toString()}`);

      if (res.success) {
        // Sorted by the server across all pages.
        setCustomers(res.data);
        setTotalPages(res.pagination.totalPages || 1);
        setTotalCount(res.pagination.total || 0);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load customers list');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCustomers();
  }, [page, statusFilter, riskFilter, sortBy]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchCustomers();
  };

  const getPlanBadge = (type: string) => {
    const t = (type || 'free').toLowerCase();
    switch (t) {
      case 'enterprise':
        return 'bg-purple-100/40 text-purple-700 border-purple-300/50';
      case 'professional':
        return 'bg-indigo-100/40 text-indigo-700 border-indigo-300/50';
      case 'developer':
        return 'bg-blue-100/40 text-blue-700 border-blue-300/50';
      case 'admin':
        return 'bg-amber-100/40 text-amber-700 border-amber-300/50';
      default:
        return 'bg-zinc-200 text-zinc-600 border-zinc-300';
    }
  };

  return (
    <div className="space-y-6 font-sans">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-black flex items-center gap-2">
            <User className="h-5 w-5 text-black" />
            <span>Customers Directory</span>
          </h1>
          <p className="text-xs text-zinc-600 mt-1">
            Browse, search, inspect balances, track campaigns, and manage all customer accounts ({totalCount} total)
          </p>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-zinc-50 border border-zinc-200 rounded-2xl p-4 flex flex-col lg:flex-row items-center gap-3">
        <form onSubmit={handleSearchSubmit} className="flex-1 w-full relative">
          <Search className="h-4 w-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by customer email, name, phone, or ID..."
            className="w-full pl-10 pr-4 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-black placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
          />
        </form>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          {/* Status Filter */}
          <div className="flex items-center gap-1.5 px-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-zinc-700 shrink-0">
            <Filter className="h-3.5 w-3.5 text-zinc-500" />
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="bg-transparent focus:outline-none text-xs cursor-pointer text-zinc-700"
            >
              <option value="all" className="bg-zinc-50">All Statuses</option>
              <option value="active" className="bg-zinc-50">Active Only</option>
              <option value="restricted" className="bg-zinc-50">Restricted</option>
              <option value="suspended" className="bg-zinc-50">Suspended</option>
            </select>
          </div>

          {/* Risk Filter */}
          <div className="flex items-center gap-1.5 px-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-zinc-700 shrink-0">
            <AlertTriangle className="h-3.5 w-3.5 text-zinc-500" />
            <select
              value={riskFilter}
              onChange={(e) => {
                setRiskFilter(e.target.value);
                setPage(1);
              }}
              className="bg-transparent focus:outline-none text-xs cursor-pointer text-zinc-700"
            >
              <option value="all" className="bg-zinc-50">All Risk Levels</option>
              <option value="none" className="bg-zinc-50">Normal (None)</option>
              <option value="watch" className="bg-zinc-50">Watch</option>
              <option value="high" className="bg-zinc-50">High Risk</option>
            </select>
          </div>

          {/* Sort By */}
          <div className="flex items-center gap-1.5 px-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs text-zinc-700 shrink-0">
            <ArrowUpDown className="h-3.5 w-3.5 text-zinc-500" />
            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as any);
              }}
              className="bg-transparent focus:outline-none text-xs cursor-pointer text-zinc-700"
            >
              <option value="newest" className="bg-zinc-50">Newest First</option>
              <option value="oldest" className="bg-zinc-50">Oldest First</option>
              <option value="minutes" className="bg-zinc-50">Highest Minutes</option>
              <option value="calls" className="bg-zinc-50">Most Calls</option>
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-zinc-100 border border-zinc-300 text-black text-xs flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-black" />
          <span>{error}</span>
        </div>
      )}

      {/* Customers Table */}
      <div className="bg-zinc-50 border border-zinc-200 rounded-2xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-zinc-700">
            <thead className="bg-white text-[11px] uppercase tracking-wider text-zinc-600 font-mono border-b border-zinc-200">
              <tr>
                <th className="px-5 py-3.5 font-semibold">Customer</th>
                <th className="px-3 py-3.5 font-semibold">Plan</th>
                <th className="px-3 py-3.5 font-semibold">Status</th>
                <th className="px-3 py-3.5 font-semibold">Risk</th>
                <th className="px-4 py-3.5 font-semibold">Minutes Balance</th>
                <th className="px-4 py-3.5 font-semibold">Legacy Credits</th>
                <th className="px-4 py-3.5 font-semibold">Usage & Campaigns</th>
                <th className="px-3 py-3.5 font-semibold">Last Seen</th>
                <th className="px-3 py-3.5 font-semibold">Joined</th>
                <th className="px-4 py-3.5 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/60">
              {loading ? (
                <tr>
                  <td colSpan={10} className="text-center py-12 text-zinc-500">
                    <div className="h-5 w-5 border-2 border-black/20 border-t-black rounded-full animate-spin mx-auto mb-2" />
                    <span>Loading customers directory...</span>
                  </td>
                </tr>
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="text-center py-12 text-zinc-500">
                    No customers found matching the query.
                  </td>
                </tr>
              ) : (
                customers.map((c) => {
                  const minutesLeft = Math.round((c.minutesRemainingSeconds || 0) / 60);
                  const statusColors: Record<string, string> = {
                    active: 'bg-emerald-50/60 text-emerald-600 border-emerald-200/60',
                    restricted: 'bg-amber-50/60 text-amber-600 border-amber-200/60',
                    suspended: 'bg-red-50/80 text-red-700 border-red-200 font-bold',
                  };

                  const riskColors: Record<string, string> = {
                    none: 'bg-zinc-100 text-zinc-600 border-zinc-200',
                    watch: 'bg-amber-50/50 text-amber-700 border-amber-200/60',
                    high: 'bg-red-50/80 text-red-700 border-red-200 font-bold',
                  };

                  const risk = c.adminProfile?.riskLevel || 'none';

                  return (
                    <tr
                      key={c.id}
                      onClick={() => onSelectCustomer(c.id)}
                      className="hover:bg-zinc-100/50 transition-colors cursor-pointer group"
                    >
                      <td className="px-5 py-3.5">
                        <div className="font-semibold text-black group-hover:underline transition-colors flex items-center gap-1.5">
                          {c.fullName || 'Anonymous User'}
                        </div>
                        <div className="text-[11px] text-zinc-600 font-mono mt-0.5">{c.email}</div>
                        {c.contactNumber && (
                          <div className="text-[10px] text-zinc-500 flex items-center gap-1 mt-0.5">
                            <Phone className="h-2.5 w-2.5" />
                            <span>{c.contactNumber}</span>
                          </div>
                        )}
                      </td>

                      {/* Plan Column */}
                      <td className="px-3 py-3.5">
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold border ${getPlanBadge(
                            c.accountType
                          )}`}
                        >
                          {c.accountType || 'free'}
                        </span>
                      </td>

                      {/* Status Column */}
                      <td className="px-3 py-3.5">
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-semibold border ${
                            statusColors[c.accountStatus] || 'bg-zinc-100 text-zinc-600 border-zinc-200'
                          }`}
                        >
                          {c.accountStatus}
                        </span>
                      </td>

                      {/* Risk Column */}
                      <td className="px-3 py-3.5">
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-mono uppercase font-medium border ${
                            riskColors[risk] || riskColors.none
                          }`}
                        >
                          {risk}
                        </span>
                      </td>

                      {/* Minutes Balance */}
                      <td className="px-4 py-3.5">
                        <div className="font-mono text-black font-semibold flex items-baseline gap-1">
                          <span className={minutesLeft > 0 ? 'text-emerald-600' : 'text-zinc-600'}>
                            {minutesLeft}
                          </span>
                          <span className="text-[10px] text-zinc-500 font-normal">min remaining</span>
                        </div>
                        <div className="text-[10px] text-zinc-500 font-mono mt-0.5">
                          {c.callingBalanceMinutes.toFixed(1)} cached
                        </div>
                      </td>

                      {/* Legacy Credits */}
                      <td className="px-4 py-3.5">
                        <div className="font-mono text-zinc-800">
                          ₹{c.billingBalance.toFixed(2)}
                        </div>
                        <div className="text-[9px] text-zinc-500 font-mono uppercase">LEGACY CREDITS</div>
                      </td>

                      {/* Usage & Campaigns */}
                      <td className="px-4 py-3.5">
                        <div className="text-zinc-800 flex items-center gap-1 font-mono text-[11px]">
                          <span>{c.callsCount || 0} calls</span>
                        </div>
                        <div className="text-[10px] text-zinc-500 font-mono flex items-center gap-2 mt-0.5">
                          <span>{c.agentsCount || 0} agents</span>
                          <span>•</span>
                          <span>{c.campaignsCount || 0} campaigns</span>
                        </div>
                      </td>

                      {/* Last Seen */}
                      <td className="px-3 py-3.5 font-mono text-[10px] text-zinc-600">
                        {c.lastSeenAt ? (
                          <span>{fmtDate(c.lastSeenAt)}</span>
                        ) : (
                          <span className="text-zinc-400">Never</span>
                        )}
                      </td>

                      {/* Joined */}
                      <td className="px-3 py-3.5 font-mono text-[11px] text-zinc-600">
                        {fmtDate(c.createdAt)}
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3.5 text-right">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectCustomer(c.id);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-black text-white hover:bg-zinc-800 text-[11px] font-semibold transition-colors inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="h-3 w-3" />
                          <span>Customer 360</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="px-5 py-3.5 bg-white border-t border-zinc-200 flex items-center justify-between text-xs text-zinc-600">
          <span>
            Page <strong className="text-black">{page}</strong> of <strong className="text-black">{totalPages}</strong> ({totalCount} total)
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="p-1.5 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-black disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer border border-zinc-200"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages}
              className="p-1.5 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-black disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer border border-zinc-200"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
