import { formatDateTime, formatDate } from '../../lib/dateFormat';
import { useState, useEffect } from 'react';
import { Copy, RefreshCw, Trash2, Plus } from 'lucide-react';
import { apiClient } from '../../api';
import { PaidPlanNotice } from '../common/PaidPlanNotice';
import { showErrorDialog, confirmDialog, notify } from '../../lib/systemDialog';

interface ApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  isActive: boolean;
  createdAt: string;
}

/** hasPaidPlan comes from the server (profile.hasPaidPlan); undefined while the profile loads. */
export function ApiKeyManagement({ hasPaidPlan }: { hasPaidPlan?: boolean } = {}) {
  const locked = hasPaidPlan === false;
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [newKeyData, setNewKeyData] = useState<{ name: string; key: string } | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');

  useEffect(() => {
    fetchKeys();
  }, []);

  const fetchKeys = async () => {
    try {
      const res = await apiClient.get('/api/v2/apikeys');
      if (res.data?.success) {
        setKeys(res.data.data);
      }
    } catch (err) {
      console.error('Failed to fetch API keys', err);
    } finally {
      setLoading(false);
    }
  };

  const handleGenerate = async () => {
    setIsGenerating(true);
    try {
      const res = await apiClient.post('/api/v2/apikeys', { name: newKeyName || 'Default API Key' });
      if (res.data?.success) {
        setNewKeyData(res.data.data);
        setNewKeyName('');
        await fetchKeys();
      } else {
        showErrorDialog(new Error((res.data as any)?.error || ''), 'create the API key');
      }
    } catch (err: any) {
      showErrorDialog(err, 'create the API key');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    if (!(await confirmDialog({ title: 'Revoke this API key?', message: 'Any integration using this key stops working immediately. This cannot be undone.', confirmLabel: 'Revoke key', danger: true }))) return;
    
    try {
      const res = await apiClient.delete(`/api/v2/apikeys/${id}`);
      if (res.data?.success) {
        setKeys(keys.filter(k => k.id !== id));
        notify('API key revoked.');
      } else {
        showErrorDialog(new Error((res.data as any)?.error || ''), 'revoke the API key');
      }

    } catch (err: any) {
      showErrorDialog(err, 'revoke the API key');
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text)
      .then(() => notify('Copied to clipboard.'))
      .catch(() => notify('Could not copy. Please select the text and copy it by hand.', 'warning'));
  };

  if (loading) {
    return <div className="p-6 text-sm">Loading API keys...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="nm-card p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-base font-bold text-[var(--nm-text)]" style={{fontFamily:"'Figtree',sans-serif"}}>Active API Keys</p>
          <div className="flex flex-wrap gap-2 items-center">
            <input 
              type="text" 
              placeholder="Key Name (optional)" 
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              className="nm-input px-3 py-1.5 text-sm"
              style={{fontFamily:"'Figtree',sans-serif"}}
            />
            <button 
              onClick={handleGenerate} 
              disabled={isGenerating || locked}
              data-testid="api-key-generate"
              className="flex items-center gap-2 px-3 py-1.5 nm-raised hover:nm-pressed rounded-lg text-sm font-bold transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isGenerating ? <RefreshCw className="w-4 h-4 animate-spin"/> : <Plus className="w-4 h-4"/>}
              Generate New Key
            </button>
          </div>
        </div>

        {locked && <PaidPlanNotice feature="API keys" testId="api-keys-paid-plan-notice" />}

        {newKeyData && (
          <div className="p-4 bg-[var(--nm-success)]/10 border border-[var(--nm-success)] rounded-xl space-y-3">
            <p className="text-sm font-bold text-[var(--nm-success)]">Successfully generated new API Key!</p>
            <p className="text-xs text-[var(--nm-text)]">Please copy this key and store it securely. You will not be able to see it again.</p>
            <div className="flex items-center gap-3">
              <div className="flex-1 nm-pressed bg-white/50 rounded-xl px-4 py-3 text-sm font-bold text-[var(--nm-text)] overflow-x-auto" style={{fontFamily:"'DM Mono',monospace"}}>
                {newKeyData.key}
              </div>
              <button onClick={() => copyToClipboard(newKeyData.key)} className="p-3 nm-raised rounded-xl hover:nm-pressed transition-all">
                <Copy className="w-5 h-5"/>
              </button>
            </div>
            <button onClick={() => setNewKeyData(null)} className="text-xs underline text-gray-500 mt-2 block">I have stored it securely</button>
          </div>
        )}

        {keys.length === 0 && !newKeyData && (
          <p className="text-sm text-gray-500 italic">No active API keys found. Generate one to integrate with external tools.</p>
        )}

        {keys.map(k => (
          <div key={k.id} className="space-y-3 p-4 border border-gray-100 rounded-xl">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-sm font-bold text-[var(--nm-text)]">{k.name}</span>
                <p className="text-xs text-gray-400 mt-1">Created: {formatDate(k.createdAt)}</p>
                {k.lastUsedAt && <p className="text-xs text-gray-400">Last Used: {formatDateTime(k.lastUsedAt)}</p>}
              </div>
              {locked ? (
                <span className="text-[10px] font-bold px-2 py-1 bg-amber-500/20 text-amber-700 rounded uppercase" title="Works again when you buy a plan">Paused</span>
              ) : (
                <span className="text-[10px] font-bold px-2 py-1 bg-[var(--nm-success)]/20 text-[var(--nm-success)] rounded uppercase">Active</span>
              )}
            </div>
            <div className="flex items-center gap-3 mt-2">
              <div className="flex-1 nm-pressed rounded-xl px-4 py-3 text-sm font-bold text-gray-400 overflow-hidden" style={{fontFamily:"'DM Mono',monospace"}}>
                {k.keyPrefix}••••••••••••••••••••••••••••
              </div>
              <button onClick={() => handleRevoke(k.id)} className="p-3 nm-raised rounded-xl hover:nm-pressed text-red-500 transition-all group" title="Revoke Key">
                <Trash2 className="w-5 h-5 group-hover:scale-110 transition-transform"/>
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
