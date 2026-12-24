import React, { useCallback, useMemo } from 'react';
import { ReactFlow, Background, Controls, Handle, Position, MarkerType, type Connection, type Edge, type EdgeChange, type Node, type NodeChange, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { WorkflowGraph, WorkflowNode } from '../../api';
import { STEP_INFO, branchLabel, edgeId, stepBranches } from './workflowCatalog';

type StepData = { node: WorkflowNode; issue: boolean; changed: boolean; branches: string[] };

function summary(n: WorkflowNode, agentName: (id: string) => string): string {
  const c = n.config || {};
  switch (n.type) {
    case 'start': return c.event?.enabled ? 'Every call · your systems' : 'Every call of this agent';
    case 'call': return c.agentId ? agentName(c.agentId) : 'Choose an agent';
    case 'whatsapp': return c.templateName || 'Template name needed';
    case 'email': return c.subject || 'Subject needed';
    case 'payment_link': return c.amount ? `₹ ${c.amount}` : 'Amount needed';
    case 'sheets': return ({ lookup: 'Find a row', append: 'Add a row', update: 'Update a row' } as Record<string, string>)[c.action] || 'Sheet';
    case 'http': return `${c.method || 'POST'} ${String(c.url || '').replace(/^https?:\/\//, '').slice(0, 28)}`;
    case 'wait': return c.mode === 'until' ? (c.event === 'whatsapp_reply' ? 'Until they reply' : 'Until paid') : humanMinutes(c.minutes || 0);
    case 'decide': return c.mode === 'ai' ? (c.question || 'Question needed') : `${c.variable || '?'} ${c.op || 'eq'} ${c.value ?? ''}`;
    case 'notify': return String(c.message || '').slice(0, 40);
    case 'end': return c.outcome || 'done';
  }
}

export function humanMinutes(m: number): string {
  if (m && m % 1440 === 0) return `${m / 1440} day${m === 1440 ? '' : 's'}`;
  if (m && m % 60 === 0) return `${m / 60} hour${m === 60 ? '' : 's'}`;
  return `${m} min`;
}

function StepNode({ data, selected }: NodeProps<Node<StepData & { summary: string }>>) {
  const { node, issue, changed } = data;
  const info = STEP_INFO[node.type];
  const Icon = info.icon;
  const branches = data.branches;
  const native = stepBranches(node);
  return (
    <div data-testid={`workflow-node-${node.type}`} data-changed={changed ? 'true' : undefined} className={`w-[220px] rounded-xl border bg-white dark:bg-slate-900 shadow-sm transition-shadow ${selected ? 'border-indigo-500 ring-2 ring-indigo-500/30' : changed ? 'border-emerald-500 ring-2 ring-emerald-400/40' : issue ? 'border-amber-400' : 'border-slate-200 dark:border-slate-700'}`}>
      {node.type !== 'start' && <Handle type="target" position={Position.Left} className="!w-3 !h-3 !bg-slate-400" />}
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <span className={`shrink-0 rounded-md p-1 ${info.tone}`}><Icon className="w-3.5 h-3.5" /></span>
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{info.title}</p>
          <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{node.label}</p>
        </div>
      </div>
      <p className="px-3 pb-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">{data.summary}</p>
      {branches.length > 0 && (
        <div className="border-t border-slate-100 dark:border-slate-800">
          {branches.map((b) => (
            <div key={b} className="relative flex items-center justify-end px-3 py-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
              {b === 'next' && !native.includes('next') ? 'Otherwise' : branchLabel(node, b)}
              <Handle id={b} type="source" position={Position.Right} className="!w-3 !h-3 !bg-indigo-500" style={{ top: '50%' }} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const nodeTypes = { step: StepNode };

const NO_IDS = new Set<string>();

/** The follow-ups on a canvas: drag steps, connect an outcome (right dot) to the next step (left dot). */
export default function WorkflowCanvas({ graph, onChange, selectedId, onSelect, issueIds, agentName, changedIds = NO_IDS }: {
  graph: WorkflowGraph; onChange: (g: WorkflowGraph) => void; selectedId: string | null; onSelect: (id: string | null) => void;
  issueIds: Set<string>; agentName: (id: string) => string;
  /** Steps the AI assistant just added or changed (shown with a green outline). */
  changedIds?: Set<string>;
}) {
  const nodes: Node<StepData & { summary: string }>[] = useMemo(() => graph.nodes.map((n) => ({
    id: n.id, type: 'step', position: n.position || { x: 0, y: 0 }, selected: n.id === selectedId, deletable: n.type !== 'start',
    // A plain "next" link from a step with named outcomes (allowed: "whatever the outcome") gets
    // its own "Otherwise" point, so every saved link is drawn.
    data: {
      node: n, issue: issueIds.has(n.id), changed: changedIds.has(n.id), summary: summary(n, agentName),
      branches: [...new Set([...stepBranches(n), ...graph.edges.filter((e) => e.from === n.id).map((e) => e.branch)])],
    },
  })), [graph.nodes, graph.edges, selectedId, issueIds, agentName, changedIds]);

  const edges: Edge[] = useMemo(() => graph.edges.map((e) => {
    const from = graph.nodes.find((n) => n.id === e.from);
    return {
      id: e.id, source: e.from, target: e.to, sourceHandle: e.branch,
      label: e.branch === 'next' ? (from && !stepBranches(from).includes('next') ? 'Otherwise' : undefined) : branchLabel(from, e.branch),
      markerEnd: { type: MarkerType.ArrowClosed }, style: { strokeWidth: 1.5 }, labelStyle: { fontSize: 10, fontWeight: 600 },
    };
  }), [graph.edges, graph.nodes]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    let next = graph;
    for (const ch of changes) {
      if (ch.type === 'position' && ch.position) {
        next = { ...next, nodes: next.nodes.map((n) => (n.id === ch.id ? { ...n, position: { x: Math.round(ch.position!.x), y: Math.round(ch.position!.y) } } : n)) };
      } else if (ch.type === 'remove') {
        const target = next.nodes.find((n) => n.id === ch.id);
        if (!target || target.type === 'start') continue;
        next = { nodes: next.nodes.filter((n) => n.id !== ch.id), edges: next.edges.filter((e) => e.from !== ch.id && e.to !== ch.id) };
        if (selectedId === ch.id) onSelect(null);
      } else if (ch.type === 'select' && ch.selected) {
        onSelect(ch.id);
      }
    }
    if (next !== graph) onChange(next);
  }, [graph, onChange, onSelect, selectedId]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const removed = new Set(changes.filter((c) => c.type === 'remove').map((c) => c.id));
    if (removed.size) onChange({ ...graph, edges: graph.edges.filter((e) => !removed.has(e.id)) });
  }, [graph, onChange]);

  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target || c.source === c.target) return;
    const to = graph.nodes.find((n) => n.id === c.target);
    const from = graph.nodes.find((n) => n.id === c.source);
    if (!to || !from || to.type === 'start' || from.type === 'end') return;
    const branch = c.sourceHandle || 'next';
    const e = { from: c.source, to: c.target, branch };
    if (graph.edges.some((x) => x.from === e.from && x.to === e.to && x.branch === e.branch)) return;
    onChange({ ...graph, edges: [...graph.edges, { ...e, id: edgeId(e) }] });
  }, [graph, onChange]);

  return (
    <div data-testid="workflow-canvas" className="h-full w-full min-h-[360px]">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onPaneClick={() => onSelect(null)}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
        minZoom={0.2}
        deleteKeyCode={['Backspace', 'Delete']}
      >
        <Background color="#cbd5e1" gap={20} size={1} />
        <Controls position="bottom-left" showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
