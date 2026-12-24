import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Building2, Landmark, Lock, Power, Save, Sparkles, Trash2, Users, Workflow as WorkflowIcon } from 'lucide-react';
import {
  deleteWorkflow, fetchAgents, generateWorkflowDraft, getWorkflow, getWorkflowTemplate, listWorkflowConnections, saveWorkflow, setWorkflowStatus,
  type WorkflowConnection, type WorkflowDraft, type WorkflowGraph, type WorkflowNode, type WorkflowRules, type WorkflowStepType, type WorkflowView,
} from '../../api';
import { confirmDialog, goTo, showErrorDialog } from '../../lib/systemDialog';
import StepEditor, { inputCls } from './StepEditor';
import WorkflowCanvas from './WorkflowCanvas';
import { ActivityPanel, AppsPanel, RulesPanel, primaryBtn, secondaryBtn } from './WorkflowPanels';
import { ADDABLE_STEPS, STEP_INFO, defaultConfig, defaultRules, edgeId, emptyGraph, localIssues, newStepId, stepBranches } from './workflowCatalog';

type Tab = 'build' | 'apps' | 'rules' | 'activity';
type Agent = { id: string; name: string };

const TEMPLATES: Array<{ id: 'real_estate' | 'collections' | 'hr'; title: string; text: string; icon: typeof Building2 }> = [
  { id: 'real_estate', title: 'Real estate', text: 'Call enquiries, send property details, follow up, book site visits.', icon: Building2 },
  { id: 'collections', title: 'Loan collections', text: 'Personal payment links, reminders, calls in RBI hours, disputes to your team.', icon: Landmark },
  { id: 'hr', title: 'HR call-backs', text: 'Candidates call in; status from your sheet on WhatsApp; reschedules to a recruiter.', icon: Users },
];

function Upsell() {
  return (
    <div data-testid="workflow-upsell" className="max-w-3xl mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
      <div className="flex items-center gap-3">
        <span className="rounded-xl bg-indigo-100 dark:bg-indigo-950 p-2.5 text-indigo-700 dark:text-indigo-300"><WorkflowIcon className="w-6 h-6" /></span>
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Workflows</h2>
          <p className="text-xs font-semibold text-indigo-600 flex items-center gap-1"><Lock className="w-3 h-3" />Enterprise plan</p>
        </div>
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">A workflow does a whole process for you, start to end, like a team member: it calls people with your agents, sends WhatsApp messages and emails, creates payment links, reads and updates your Google Sheets and talks to your other apps. You describe the process in your own words, the AI builds the flow, and you edit it. It works by itself inside the rules you set: calling hours, daily limits and opt-outs.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {TEMPLATES.map((t) => (
          <div key={t.id} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 min-w-0">
            <t.icon className="w-4 h-4 text-slate-500 mb-1" />
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{t.title}</p>
            <p className="text-xs text-slate-500 break-words">{t.text}</p>
          </div>
        ))}
      </div>
      <button type="button" className={primaryBtn} onClick={() => goTo({ section: 'billing' })}>See the Enterprise plan</button>
    </div>
  );
}

export default function WorkflowsPage() {
  const [loading, setLoading] = useState(true);
  const [allowed, setAllowed] = useState(false);
  const [view, setView] = useState<WorkflowView | null>(null);
  const [name, setName] = useState('My workflow');
  const [description, setDescription] = useState('');
  const [graph, setGraph] = useState<WorkflowGraph>(emptyGraph());
  const [rules, setRules] = useState<WorkflowRules>(defaultRules());
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('build');
  const [agents, setAgents] = useState<Agent[]>([]);
  const [connections, setConnections] = useState<WorkflowConnection[]>([]);
  const [draftInfo, setDraftInfo] = useState<{ issues: string[]; notes: string[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [describeOpen, setDescribeOpen] = useState(false);
  // Bumped when the whole graph is replaced (load, draft, template), so the canvas fits it again.
  const [canvasKey, setCanvasKey] = useState(0);

  const applyView = useCallback((w: WorkflowView, refit = false) => {
    setView(w);
    setName(w.name);
    setDescription(w.description);
    setGraph(w.graph?.nodes?.length ? w.graph : emptyGraph());
    setRules(w.rules || defaultRules());
    setDirty(false);
    if (refit) setCanvasKey((k) => k + 1);
  }, []);

  const loadConnections = useCallback(() => listWorkflowConnections().then(setConnections).catch(() => {}), []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await getWorkflow();
        if (!alive) return;
        setAllowed(r.allowed);
        applyView(r.workflow, true);
        setDescribeOpen(!r.workflow.id);
        if (r.allowed) {
          const [a] = await Promise.all([fetchAgents().catch(() => []), loadConnections()]);
          if (alive) setAgents((a as any[]).filter((x) => x.status !== 'archived').map((x) => ({ id: x.id, name: x.name })));
        }
      } catch (err) { void showErrorDialog(err); } finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, [applyView, loadConnections]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const refreshView = useCallback(async () => {
    try { const r = await getWorkflow(); setView((v) => (v ? { ...v, counts: r.workflow.counts, hookTokenLast4: r.workflow.hookTokenLast4, status: r.workflow.status } : r.workflow)); } catch { /* keep */ }
  }, []);

  const changeGraph = useCallback((g: WorkflowGraph) => { setGraph(g); setDirty(true); }, []);
  const agentName = useCallback((id: string) => agents.find((a) => a.id === id)?.name || 'Agent not found', [agents]);
  const issues = useMemo(() => localIssues(graph), [graph]);
  const issueIds = useMemo(() => new Set(issues.map((i) => i.nodeId).filter(Boolean) as string[]), [issues]);
  const selected = graph.nodes.find((n) => n.id === selectedId) || null;

  const applyDraft = (d: WorkflowDraft) => {
    setName(d.name); setDescription(d.description || description); setGraph(d.graph); setRules(d.rules);
    setDraftInfo({ issues: d.issues, notes: d.notes }); setDirty(true); setSelectedId(null); setDescribeOpen(false); setCanvasKey((k) => k + 1);
  };
  const replaceOk = async () => graph.nodes.length <= 1 || confirmDialog({ title: 'Replace the current steps?', message: 'The new draft replaces the steps on the canvas. Nothing is saved until you press Save.', confirmLabel: 'Replace' });

  const generate = async () => {
    if (!(await replaceOk())) return;
    setBusy('generate');
    try { applyDraft(await generateWorkflowDraft(description)); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const fromTemplate = async (id: 'real_estate' | 'collections' | 'hr') => {
    if (!(await replaceOk())) return;
    setBusy(id);
    try { applyDraft(await getWorkflowTemplate(id)); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };

  const save = async (): Promise<boolean> => {
    setBusy('save');
    try {
      applyView(await saveWorkflow({ name: name.trim() || 'My workflow', description, graph, rules }));
      setDraftInfo(null);
      return true;
    } catch (err) { void showErrorDialog(err); return false; } finally { setBusy(null); }
  };
  const toggle = async () => {
    if (dirty && !(await save())) return;
    setBusy('status');
    try { applyView(await setWorkflowStatus(view?.status === 'active' ? 'paused' : 'active')); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Delete the workflow?', message: 'Its steps, everyone in it and its activity log are deleted. Your app connections stay.', confirmLabel: 'Delete', danger: true }))) return;
    setBusy('delete');
    try { await deleteWorkflow(); const r = await getWorkflow(); applyView(r.workflow, true); setDescribeOpen(true); setTab('build'); } catch (err) { void showErrorDialog(err); } finally { setBusy(null); }
  };

  const addStep = (type: WorkflowStepType) => {
    const id = newStepId(type);
    const anchor = selected || graph.nodes.reduce((a, b) => ((b.position?.x || 0) > (a.position?.x || 0) ? b : a), graph.nodes[0]);
    const node: WorkflowNode = { id, type, label: STEP_INFO[type].title, config: defaultConfig(type), position: { x: (anchor?.position?.x || 0) + 300, y: anchor?.position?.y || 0 } };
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

  if (loading) return <div className="p-8 text-sm text-slate-500" data-testid="workflow-loading">Loading workflow…</div>;
  if (!allowed) return <Upsell />;

  const status = view?.status || 'draft';
  const tabs: Array<[Tab, string]> = [['build', 'Build'], ['apps', `Apps${connections.length ? ` (${connections.length})` : ''}`], ['rules', 'Rules'], ['activity', `Activity${view?.counts.active ? ` (${view.counts.active})` : ''}`]];

  return (
    <div data-testid="workflows-page" className="space-y-4 min-w-0">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 items-center gap-3 min-w-0">
          <span className="shrink-0 rounded-xl bg-indigo-100 dark:bg-indigo-950 p-2 text-indigo-700 dark:text-indigo-300"><WorkflowIcon className="w-5 h-5" /></span>
          <div className="min-w-0 flex-1">
            <input aria-label="Workflow name" className="w-full min-w-0 bg-transparent text-lg font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30 rounded px-1" value={name} maxLength={80} onChange={(e) => { setName(e.target.value); setDirty(true); }} />
            <p className="px-1 text-xs text-slate-500">
              <span data-testid="workflow-status" className={`font-semibold ${status === 'active' ? 'text-emerald-600' : status === 'paused' ? 'text-amber-600' : 'text-slate-500'}`}>{status === 'active' ? 'On' : status === 'paused' ? 'Off' : 'Draft'}</span>
              {view?.id && ` · ${view.counts.active} in progress · ${view.counts.done} finished`}
              {dirty && ' · unsaved changes'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="workflow-save" className={secondaryBtn} disabled={!dirty || busy === 'save'} onClick={() => void save()}><Save className="w-3.5 h-3.5" />{busy === 'save' ? 'Saving…' : 'Save'}</button>
          <button type="button" data-testid="workflow-toggle" className={status === 'active' ? secondaryBtn : primaryBtn} disabled={busy === 'status' || (!view?.id && !dirty)} onClick={() => void toggle()}><Power className="w-3.5 h-3.5" />{status === 'active' ? 'Switch off' : 'Save and switch on'}</button>
        </div>
      </div>

      <div className="flex gap-1 border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`shrink-0 px-3 py-2 text-sm font-semibold border-b-2 -mb-px ${tab === id ? 'border-indigo-600 text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}>{label}</button>
        ))}
      </div>

      {tab === 'build' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 min-w-0">
            <button type="button" className="flex w-full items-center justify-between gap-2 text-left" onClick={() => setDescribeOpen(!describeOpen)}>
              <span className="flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100"><Sparkles className="w-4 h-4 text-indigo-600" />Describe your process and let AI build it</span>
              <span className="text-xs text-slate-500">{describeOpen ? 'Hide' : 'Show'}</span>
            </button>
            {describeOpen && (
              <>
                <textarea data-testid="workflow-description" className={`${inputCls} min-h-[120px]`} maxLength={8000} value={description} onChange={(e) => { setDescription(e.target.value); setDirty(true); }}
                  placeholder={'Write it step by step, as you would explain it to a new team member. For example:\n1. When a new lead comes in, call them and ask about budget and location.\n2. If interested, send the brochure and map link on WhatsApp.\n3. After 2 days, call again to book a site visit.\n4. If they do not answer, send a WhatsApp and try once more the next day.'} />
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" data-testid="workflow-generate" className={primaryBtn} disabled={busy === 'generate' || description.trim().length < 20} onClick={() => void generate()}><Sparkles className="w-3.5 h-3.5" />{busy === 'generate' ? 'Building…' : 'Build with AI'}</button>
                  <span className="text-xs text-slate-500">or start from a template:</span>
                  {TEMPLATES.map((t) => (
                    <button key={t.id} type="button" data-testid={`workflow-template-${t.id}`} className={secondaryBtn} disabled={busy === t.id} title={t.text} onClick={() => void fromTemplate(t.id)}><t.icon className="w-3.5 h-3.5" />{t.title}</button>
                  ))}
                </div>
              </>
            )}
          </div>

          {draftInfo && (draftInfo.notes.length > 0 || draftInfo.issues.length > 0) && (
            <div data-testid="workflow-draft-notes" className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/30 p-3 text-xs text-slate-700 dark:text-slate-200 space-y-1 min-w-0">
              <p className="font-bold">Draft ready. Check each step, then press Save.</p>
              {draftInfo.notes.map((n, i) => <p key={`n${i}`} className="break-words">• {n}</p>)}
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950 h-[55vh] lg:h-[calc(100vh-300px)] min-h-[380px] overflow-hidden">
              <WorkflowCanvas key={canvasKey} graph={graph} onChange={changeGraph} selectedId={selectedId} onSelect={setSelectedId} issueIds={issueIds} agentName={agentName} />
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4 min-w-0 lg:max-h-[calc(100vh-300px)] lg:overflow-y-auto">
              {selected ? (
                <StepEditor node={selected} agents={agents} connections={connections} onChange={updateNode} onDelete={() => deleteNode(selected.id)} />
              ) : (
                <p className="text-xs text-slate-500">Click a step to edit it. Drag from an outcome's dot on the right of a step to the next step. Select a link and press Delete to remove it.</p>
              )}
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Add a step{selected ? ` after “${selected.label}”` : ''}</p>
                <div className="grid grid-cols-2 gap-2" data-testid="workflow-palette">
                  {ADDABLE_STEPS.map((t) => {
                    const Icon = STEP_INFO[t].icon;
                    return (
                      <button key={t} type="button" data-testid={`workflow-add-${t}`} onClick={() => addStep(t)} className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1.5 text-left text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-indigo-400 min-w-0">
                        <span className={`shrink-0 rounded p-1 ${STEP_INFO[t].tone}`}><Icon className="w-3 h-3" /></span><span className="truncate">{STEP_INFO[t].title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              {issues.length > 0 && (
                <div data-testid="workflow-issues" className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-1">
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
          <RulesPanel rules={rules} onChange={(r) => { setRules(r); setDirty(true); }} />
          {view?.id && <button type="button" className={secondaryBtn} disabled={busy === 'delete'} onClick={() => void remove()}><Trash2 className="w-3.5 h-3.5" />Delete workflow</button>}
        </div>
      )}
      {tab === 'activity' && (view?.id
        ? <ActivityPanel workflow={view} nodeLabel={(id) => graph.nodes.find((n) => n.id === id)?.label || (id ? 'Removed step' : 'Start')} onChanged={() => void refreshView()} />
        : <p className="text-sm text-slate-500">Save the workflow first.</p>)}
    </div>
  );
}
