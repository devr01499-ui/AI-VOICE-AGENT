import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Building2, Landmark, Lock, Power, RefreshCw, Save, Trash2, Users, Workflow as WorkflowIcon } from 'lucide-react';
import {
  deleteFollowUps, fetchAgents, getFollowUps, getFollowUpsTemplate, listWorkflowConnections, saveFollowUps, setFollowUpsStatus,
  type WorkflowConnection, type WorkflowDraft, type WorkflowGraph, type WorkflowNode, type WorkflowRules, type WorkflowStepType, type WorkflowView,
} from '../../api';
import { confirmDialog, goTo, showErrorDialog } from '../../lib/systemDialog';
import StepEditor from './StepEditor';
import WorkflowCanvas from './WorkflowCanvas';
import { ActivityPanel, AppsPanel, RulesPanel, primaryBtn, secondaryBtn } from './WorkflowPanels';
import { ADDABLE_STEPS, STEP_INFO, defaultConfig, defaultRules, edgeId, emptyGraph, localIssues, newStepId, stepBranches } from './workflowCatalog';

type Tab = 'build' | 'apps' | 'rules' | 'activity';
type Agent = { id: string; name: string };
export type FollowUpsDraft = { graph: WorkflowGraph; rules: WorkflowRules };
export type FollowUpsSnapshot = FollowUpsDraft & { dirty: boolean };

const TEMPLATES: Array<{ id: 'real_estate' | 'collections' | 'hr'; title: string; text: string; icon: typeof Building2 }> = [
  { id: 'real_estate', title: 'Real estate', text: 'Brochure on WhatsApp after the call, a call back to book the site visit, a message when they did not answer.', icon: Building2 },
  { id: 'collections', title: 'Loan collections', text: 'A personal payment link, reminders, a second call in RBI hours, disputes to your team.', icon: Landmark },
  { id: 'hr', title: 'HR call-backs', text: 'Status from your sheet on WhatsApp after the call; reschedules to a recruiter.', icon: Users },
];

const NO_IDS = new Set<string>();

/**
 * The follow-ups of one agent (the steps that run after its calls), held by the flow builder so the
 * header Save and the AI assistant can reach them while the "After the call" view is closed.
 */
export function useFollowUps(agentId: string | undefined, enabled: boolean) {
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [view, setView] = useState<WorkflowView | null>(null);
  const [allowed, setAllowed] = useState(false);
  const [activeElsewhere, setActiveElsewhere] = useState(0);
  const [maxActive, setMaxActive] = useState(5);
  const [graph, setGraph] = useState<WorkflowGraph>(emptyGraph());
  const [rules, setRules] = useState<WorkflowRules>(defaultRules());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Bumped when the whole graph is replaced (load, template, assistant), so the canvas fits it again.
  const [canvasKey, setCanvasKey] = useState(0);
  const [changedIds, setChangedIds] = useState<Set<string>>(NO_IDS);

  const applyView = useCallback((w: WorkflowView, refit = false) => {
    setView(w);
    setGraph(w.graph?.nodes?.length ? w.graph : emptyGraph());
    setRules(w.rules || defaultRules());
    setDirty(false);
    if (refit) setCanvasKey((k) => k + 1);
  }, []);

  const load = useCallback(async () => {
    if (!agentId) return;
    setStatus('loading');
    try {
      const r = await getFollowUps(agentId);
      setAllowed(r.allowed);
      setActiveElsewhere(r.activeElsewhere);
      setMaxActive(r.maxActive);
      applyView(r.followUps, true);
      setChangedIds(NO_IDS);
      setStatus('ready');
    } catch { setStatus('error'); }
  }, [agentId, applyView]);

  useEffect(() => {
    if (enabled && agentId) void load();
    else { setStatus('idle'); setView(null); }
  }, [enabled, agentId, load]);

  /** Counts and status after runs moved, without touching unsaved steps. */
  const refresh = useCallback(async () => {
    if (!agentId) return;
    try {
      const r = await getFollowUps(agentId);
      setActiveElsewhere(r.activeElsewhere);
      setView((v) => (v ? { ...v, counts: r.followUps.counts, hookTokenLast4: r.followUps.hookTokenLast4, status: r.followUps.status } : r.followUps));
    } catch { /* keep what is shown */ }
  }, [agentId]);

  const changeGraph = useCallback((g: WorkflowGraph) => { setGraph(g); setDirty(true); }, []);
  const changeRules = useCallback((r: WorkflowRules) => { setRules(r); setDirty(true); }, []);

  /** Saves the steps and rules. Throws the server's message when they cannot be saved. */
  const save = useCallback(async () => {
    if (!agentId || !view) throw new Error('Save the agent first.');
    setBusy('save');
    try {
      applyView(await saveFollowUps(agentId, { name: view.name, description: view.description, graph, rules }));
      setChangedIds(NO_IDS);
    } finally { setBusy(null); }
  }, [agentId, view, graph, rules, applyView]);

  const toggle = useCallback(async () => {
    if (!agentId) return;
    try {
      if (dirty) await save();
      setBusy('status');
      applyView(await setFollowUpsStatus(agentId, view?.status === 'active' ? 'paused' : 'active'));
    } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  }, [agentId, dirty, save, view?.status, applyView]);

  const remove = useCallback(async () => {
    if (!agentId) return;
    if (!(await confirmDialog({ title: 'Delete the follow-ups?', message: 'Their steps, everyone in them and their activity log are deleted. Your app connections and the call flow stay.', confirmLabel: 'Delete', danger: true }))) return;
    setBusy('delete');
    try { await deleteFollowUps(agentId); await load(); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  }, [agentId, load]);

  /** What is on screen now, or null while it has not loaded (the assistant waits for it). */
  const snapshot = useCallback((): FollowUpsSnapshot | null => (status === 'ready' ? { graph, rules, dirty } : null), [status, graph, rules, dirty]);

  /** Puts a proposal (assistant or template) on the canvas, unsaved. */
  const applyDraft = useCallback((d: FollowUpsDraft, highlight: boolean) => {
    const before = new Map(graph.nodes.map((n) => [n.id, JSON.stringify({ t: n.type, l: n.label, c: n.config })]));
    setGraph(d.graph);
    setRules(d.rules);
    setDirty(true);
    setCanvasKey((k) => k + 1);
    setChangedIds(highlight ? new Set(d.graph.nodes.filter((n) => before.get(n.id) !== JSON.stringify({ t: n.type, l: n.label, c: n.config })).map((n) => n.id)) : NO_IDS);
  }, [graph.nodes]);

  /**
   * Undo of an assistant change. Always counts as unsaved: the follow-ups may have been saved since,
   * so what comes back can differ from what is stored, and Save must store it.
   */
  const restore = useCallback((s: FollowUpsDraft) => {
    setGraph(s.graph); setRules(s.rules); setDirty(true); setCanvasKey((k) => k + 1); setChangedIds(NO_IDS);
  }, []);

  return {
    agentId, status, view, allowed, activeElsewhere, maxActive, graph, rules, dirty, busy, canvasKey, changedIds,
    load, refresh, changeGraph, changeRules, save, toggle, remove, snapshot, applyDraft, restore, setChangedIds,
  };
}

export type FollowUpsHandle = ReturnType<typeof useFollowUps>;

function Upsell() {
  return (
    <div data-testid="followups-upsell" className="max-w-3xl mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
      <div className="flex items-center gap-3">
        <span className="rounded-xl bg-indigo-100 dark:bg-indigo-950 p-2.5 text-indigo-700 dark:text-indigo-300"><WorkflowIcon className="w-6 h-6" /></span>
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Follow-ups after the call</h2>
          <p className="text-xs font-semibold text-indigo-600 flex items-center gap-1"><Lock className="w-3 h-3" />Growth plan and above</p>
        </div>
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">After every call of this agent, follow-ups carry on by themselves: a WhatsApp message or email with what was agreed, a payment link, a row in your Google Sheet, a call back in two days, or a note to your team when the caller wants a person. They keep to your calling hours, daily limits and opt-outs.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {TEMPLATES.map((t) => (
          <div key={t.id} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 min-w-0">
            <t.icon className="w-4 h-4 text-slate-500 mb-1" />
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{t.title}</p>
            <p className="text-xs text-slate-500 break-words">{t.text}</p>
          </div>
        ))}
      </div>
      <button type="button" className={primaryBtn} onClick={() => goTo({ href: '/dashboard/billing', newTab: true })}>See the plans</button>
    </div>
  );
}

/** The "After the call" view of the flow builder. */
export default function FollowUpsPanel({ fu, planAllowed, onSaveAgentFirst }: {
  fu: FollowUpsHandle;
  /** From the account's plan (Growth and above). */
  planAllowed: boolean;
  /** Saves a new agent so it gets an id; follow-ups belong to a saved agent. */
  onSaveAgentFirst: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('build');
  const [agents, setAgents] = useState<Agent[]>([]);
  const [connections, setConnections] = useState<WorkflowConnection[]>([]);
  const [templateInfo, setTemplateInfo] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ready = fu.status === 'ready';

  const loadConnections = useCallback(() => listWorkflowConnections().then(setConnections).catch(() => {}), []);
  useEffect(() => {
    if (!ready || !fu.allowed) return;
    let alive = true;
    void loadConnections();
    fetchAgents().then((a: any[]) => { if (alive) setAgents(a.filter((x) => x.status !== 'archived').map((x) => ({ id: x.id, name: x.name }))); }).catch(() => {});
    return () => { alive = false; };
  }, [ready, fu.allowed, loadConnections]);

  const { graph, changeGraph } = fu;
  const agentName = useCallback((id: string) => agents.find((a) => a.id === id)?.name || 'Agent not found', [agents]);
  const issues = useMemo(() => localIssues(graph), [graph]);
  const issueIds = useMemo(() => new Set(issues.map((i) => i.nodeId).filter(Boolean) as string[]), [issues]);
  const selected = graph.nodes.find((n) => n.id === selectedId) || null;

  if (!planAllowed || (ready && !fu.allowed)) return <div className="p-4 sm:p-6"><Upsell /></div>;
  if (!fu.agentId) {
    return (
      <div className="p-6">
        <div data-testid="followups-save-first" className="max-w-xl mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Save the agent first</p>
          <p className="text-sm text-slate-600 dark:text-slate-300">Follow-ups belong to a saved agent. Saving keeps everything you built in the call flow.</p>
          <button type="button" className={primaryBtn} disabled={busy === 'save-agent'} onClick={async () => { setBusy('save-agent'); try { await onSaveAgentFirst(); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); } }}>
            <Save className="w-3.5 h-3.5" />{busy === 'save-agent' ? 'Saving…' : 'Save the agent'}
          </button>
        </div>
      </div>
    );
  }
  if (fu.status === 'error') {
    return (
      <div className="p-6 text-sm text-slate-600 dark:text-slate-300 space-y-3" data-testid="followups-error">
        <p>The follow-ups could not be loaded.</p>
        <button type="button" className={secondaryBtn} onClick={() => void fu.load()}><RefreshCw className="w-3.5 h-3.5" />Try again</button>
      </div>
    );
  }
  if (!ready || !fu.view) return <div className="p-8 text-sm text-slate-500" data-testid="followups-loading">Loading follow-ups…</div>;

  const view = fu.view;
  const status = view.status;
  const limitReached = status !== 'active' && fu.activeElsewhere >= fu.maxActive;

  const fromTemplate = async (id: 'real_estate' | 'collections' | 'hr') => {
    if (graph.nodes.length > 1 && !(await confirmDialog({ title: 'Replace the current follow-ups?', message: 'The template replaces the steps on the canvas. Nothing is saved until you press Save.', confirmLabel: 'Replace' }))) return;
    setBusy(id);
    try {
      const d: WorkflowDraft = await getFollowUpsTemplate(fu.agentId!, id);
      fu.applyDraft({ graph: d.graph, rules: d.rules }, false);
      setTemplateInfo(d.notes);
      setSelectedId(null);
    } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const saveNow = async () => { try { await fu.save(); setTemplateInfo(null); } catch (err) { void showErrorDialog(err); } };

  const addStep = (type: WorkflowStepType) => {
    const id = newStepId(type);
    const anchor = selected || graph.nodes.reduce((a, b) => ((b.position?.x || 0) > (a.position?.x || 0) ? b : a), graph.nodes[0]);
    const node: WorkflowNode = { id, type, label: STEP_INFO[type].title, config: defaultConfig(type), position: { x: (anchor?.position?.x || 0) + 300, y: anchor?.position?.y || 0 } };
    if (type === 'call') node.config.agentId = fu.agentId;
    const edges = [...graph.edges];
    if (anchor && anchor.type !== 'end') {
      const free = stepBranches(anchor).find((b) => !graph.edges.some((e) => e.from === anchor.id && e.branch === b));
      if (free) edges.push({ id: edgeId({ from: anchor.id, to: id, branch: free }), from: anchor.id, to: id, branch: free });
    }
    changeGraph({ nodes: [...graph.nodes, node], edges });
    setSelectedId(id);
  };
  // A step whose outcomes changed (AI answers renamed, sheet action or wait type switched) loses the
  // links from outcomes it no longer has, so the canvas never shows a link the server would refuse.
  const updateNode = (n: WorkflowNode) => {
    const branches = new Set(stepBranches(n));
    changeGraph({
      nodes: graph.nodes.map((x) => (x.id === n.id ? n : x)),
      edges: graph.edges.filter((e) => e.from !== n.id || e.branch === 'next' || branches.has(e.branch)),
    });
  };
  const deleteNode = (id: string) => { changeGraph({ nodes: graph.nodes.filter((n) => n.id !== id), edges: graph.edges.filter((e) => e.from !== id && e.to !== id) }); setSelectedId(null); };

  const tabs: Array<[Tab, string]> = [['build', 'Steps'], ['apps', `Apps${connections.length ? ` (${connections.length})` : ''}`], ['rules', 'Rules'], ['activity', `Activity${view.counts.active ? ` (${view.counts.active})` : ''}`]];

  return (
    <div data-testid="followups-panel" className="p-3 sm:p-4 space-y-4 min-w-0">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-bold text-slate-900 dark:text-white">Follow-ups after the call</p>
          <p className="text-xs text-slate-500">
            <span data-testid="followups-status" className={`font-semibold ${status === 'active' ? 'text-emerald-600' : status === 'paused' ? 'text-amber-600' : 'text-slate-500'}`}>{status === 'active' ? 'On' : status === 'paused' ? 'Off' : 'Draft'}</span>
            {view.id && ` · ${view.counts.active} in progress · ${view.counts.done} finished`}
            {fu.dirty && ' · unsaved changes'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="followups-save" className={secondaryBtn} disabled={!fu.dirty || fu.busy === 'save'} onClick={() => void saveNow()}><Save className="w-3.5 h-3.5" />{fu.busy === 'save' ? 'Saving…' : 'Save follow-ups'}</button>
          <button type="button" data-testid="followups-toggle" className={status === 'active' ? secondaryBtn : primaryBtn} disabled={fu.busy === 'status' || limitReached || (!view.id && !fu.dirty)} onClick={() => void fu.toggle()}><Power className="w-3.5 h-3.5" />{status === 'active' ? 'Switch off' : 'Save and switch on'}</button>
        </div>
      </div>
      {limitReached && (
        <p data-testid="followups-limit" className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-2.5 text-xs text-amber-900 dark:text-amber-200">
          {fu.maxActive} agents already have follow-ups switched on. Switch one of them off to switch these on.
        </p>
      )}

      <div className="flex gap-1 border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`shrink-0 px-3 py-2 text-sm font-semibold border-b-2 -mb-px ${tab === id ? 'border-indigo-600 text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}>{label}</button>
        ))}
      </div>

      {tab === 'build' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500">Start from a template:</span>
            {TEMPLATES.map((t) => (
              <button key={t.id} type="button" data-testid={`followups-template-${t.id}`} className={secondaryBtn} disabled={busy === t.id} title={t.text} onClick={() => void fromTemplate(t.id)}><t.icon className="w-3.5 h-3.5" />{t.title}</button>
            ))}
          </div>

          {templateInfo && templateInfo.length > 0 && (
            <div data-testid="followups-template-notes" className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/30 p-3 text-xs text-slate-700 dark:text-slate-200 space-y-1 min-w-0">
              <p className="font-bold">Template ready. Check each step, then press Save.</p>
              {templateInfo.map((n, i) => <p key={i} className="break-words">• {n}</p>)}
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950 h-[55vh] lg:h-[calc(100vh-280px)] min-h-[380px] overflow-hidden">
              <WorkflowCanvas key={fu.canvasKey} graph={graph} onChange={changeGraph} selectedId={selectedId} onSelect={setSelectedId} issueIds={issueIds} agentName={agentName} changedIds={fu.changedIds} />
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4 min-w-0 lg:max-h-[calc(100vh-280px)] lg:overflow-y-auto">
              {selected ? (
                <StepEditor node={selected} agents={agents} connections={connections} onChange={updateNode} onDelete={() => deleteNode(selected.id)} />
              ) : (
                <p className="text-xs text-slate-500">Click a step to edit it. Drag from an outcome's dot on the right of a step to the next step. Select a link and press Delete to remove it.</p>
              )}
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Add a step{selected ? ` after “${selected.label}”` : ''}</p>
                <div className="grid grid-cols-2 gap-2" data-testid="followups-palette">
                  {ADDABLE_STEPS.map((t) => {
                    const Icon = STEP_INFO[t].icon;
                    return (
                      <button key={t} type="button" data-testid={`followups-add-${t}`} onClick={() => addStep(t)} className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1.5 text-left text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-400 min-w-0">
                        <span className={`shrink-0 rounded p-1 ${STEP_INFO[t].tone}`}><Icon className="w-3 h-3" /></span><span className="truncate">{STEP_INFO[t].title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              {issues.length > 0 && (
                <div data-testid="followups-issues" className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-1">
                  <p className="flex items-center gap-1 text-xs font-bold text-amber-800 dark:text-amber-300"><AlertTriangle className="w-3.5 h-3.5" />Before it can run</p>
                  {issues.slice(0, 12).map((i, k) => (
                    <button key={k} type="button" className="block w-full text-left text-xs text-amber-900 dark:text-amber-200 break-words hover:underline" onClick={() => i.nodeId && setSelectedId(i.nodeId)}>{i.text}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'apps' && <AppsPanel connections={connections} onChanged={() => void loadConnections()} />}
      {tab === 'rules' && (
        <div className="space-y-6">
          <RulesPanel rules={fu.rules} onChange={fu.changeRules} />
          {view.id && <button type="button" className={secondaryBtn} disabled={fu.busy === 'delete'} onClick={() => void fu.remove()}><Trash2 className="w-3.5 h-3.5" />Delete follow-ups</button>}
        </div>
      )}
      {tab === 'activity' && (view.id
        ? <ActivityPanel workflow={view} nodeLabel={(id) => graph.nodes.find((n) => n.id === id)?.label || (id ? 'Removed step' : 'After the call')} onChanged={() => void fu.refresh()} />
        : <p className="text-sm text-slate-500">Save the follow-ups first.</p>)}
    </div>
  );
}
