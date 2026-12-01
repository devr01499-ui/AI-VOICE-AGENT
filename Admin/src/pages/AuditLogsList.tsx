import React, { useEffect, useState } from 'react';
import { adminFetch } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { ErrorNote } from '../components/Dialog';
import { FileText, ChevronLeft, ChevronRight } from 'lucide-react';

export const AuditLogsList: React.FC = () => {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const fetchLogs = async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const res = await adminFetch<{
        success: boolean;
        data: any[];
        pagination: { page: number; limit: number; total: number; totalPages: number };
      }>(`/api/v2/admin/audit-logs?page=${page}&limit=30`);

      if (res.success) {
        setLogs(res.data);
        setTotalPages(res.pagination.totalPages || 1);
        setTotalCount(res.pagination.total || 0);
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load audit logs');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchLogs();
  }, [page]);

  return (
    <div className="space-y-6">
      <ErrorNote message={loadError} />
      <div>
        <h1 className="text-xl font-bold text-black flex items-center gap-2">
          <FileText className="h-5 w-5 text-black" />
          <span>Administrative Audit Logs</span>
        </h1>
        <p className="text-xs text-slate-600 mt-1">
          Immutable, transactional records of all mutating administrative operations ({totalCount} total)
        </p>
      </div>

      <div className="bg-slate-100/60 border border-slate-200 rounded-2xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-700">
            <thead className="bg-slate-50/80 text-[11px] uppercase tracking-wider text-slate-600 font-mono border-b border-slate-200">
              <tr>
                <th className="px-5 py-3.5 font-semibold">Timestamp</th>
                <th className="px-4 py-3.5 font-semibold">Staff Actor</th>
                <th className="px-4 py-3.5 font-semibold">Action</th>
                <th className="px-4 py-3.5 font-semibold">Target</th>
                <th className="px-4 py-3.5 font-semibold">Mandatory Reason</th>
                <th className="px-4 py-3.5 font-semibold">Client IP & Request</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60">
              {loading ? (
                <tr>
                  <td colSpan={6} className="text-center py-12 text-slate-500">
                    <div className="h-5 w-5 border-2 border-black/20 border-t-black rounded-full animate-spin mx-auto mb-2" />
                    <span>Loading audit records...</span>
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center py-12 text-slate-500">
                    No audit records logged yet.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-200/40 transition-colors">
                    <td className="px-5 py-3.5 font-mono text-[11px] text-slate-600">
                      {fmtDateTime(log.createdAt)}
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-semibold text-black">{log.staffEmail}</div>
                      <div className="text-[10px] text-slate-500 uppercase font-mono">{log.staffRole}</div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="text-[10px] px-2 py-0.5 rounded font-mono uppercase font-bold bg-zinc-100 text-black border border-zinc-300">
                        {log.action}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-[11px] text-slate-700 truncate max-w-xs">
                      {log.targetType}: {log.targetId}
                    </td>
                    <td className="px-4 py-3.5 text-slate-800 max-w-sm">
                      <p className="truncate" title={log.reason}>{log.reason}</p>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-[10px] text-slate-500">
                      <div>IP: {log.ip || 'internal'}</div>
                      <div className="truncate max-w-xs" title={log.requestId}>Req: {log.requestId || 'N/A'}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="px-5 py-3.5 bg-slate-50/80 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
          <span>
            Page <strong className="text-black">{page}</strong> of <strong className="text-black">{totalPages}</strong> ({totalCount} logs)
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="p-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-black disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages}
              className="p-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-black disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
