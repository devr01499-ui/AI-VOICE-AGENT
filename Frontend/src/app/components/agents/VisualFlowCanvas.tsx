import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { MicStream, PcmPlayer, whenPlaybackDone } from '../../lib/voiceAudio';
import {
  ReactFlow,
  MiniMap,
  Controls,
  Background,
  useNodesState,
  useEdgesState,
  addEdge,
  Handle,
  Position,
  Connection,
  Edge,
  Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  MessageSquare,
  HelpCircle,
  GitBranch,
  PhoneForwarded,
  PhoneOff,
  Calendar,
  Wrench,
  Trash2,
  Code,
  AlertTriangle,
  AlertCircle,
  FileText,
  ArrowLeft,
  Play,
  Bot,
  Hash,
  UserCheck,
  MessageCircle,
  Binary,
  Globe,
  StickyNote,
  ChevronRight,
  ChevronDown,
  BookOpen,
  Mic,
  X,
  Check,
  Sparkles,
} from 'lucide-react';
import { FlowGraph, FlowNodeType, compileFlowToSystemPrompt, extractFlowGlobalPrompt } from './flowCompiler';
import { HelpMark } from '../common/HelpMark';
import { flowNodeHelpTopic } from '../../lib/helpTopics';
import { TransferCallFields, AgentTransferFields, WhatsAppFields, transferNumberProblem } from './RoutingFunctionFields';

/**
 * SMS never worked and is replaced by WhatsApp: an old SMS step opens as a WhatsApp step (its text is
 * kept as the "when to offer" note) and an old example transfer number is left as the customer set it.
 */
export function upgradeLegacyNode<T extends { type?: string; data: any }>(node: T): T {
  if (node.type !== 'inCallSms') return node;
  const d = node.data || {};
  return {
    ...node,
    type: 'whatsapp',
    data: { ...d, label: String(d.label || 'Send on WhatsApp').replace(/\bSMS\b/g, 'WhatsApp'), instructions: d.instructions || d.smsMessage || '', templateName: d.templateName || '' },
  };
}
import {
  GEMINI_VOICES,
  LANGUAGE_OPTIONS,
  HANDBOOK_PRESETS,
  compilePromptWithHandbook,
} from './SinglePromptStudio';
import {
  fetchKBList, assignKBAgent, unassignKBAgent, ApiKnowledgeBase, getSandboxTestWsUrl, getValidAuthToken,
  askFlowAssistant, getBuilderAccess, type BuilderAccess, type CallFlowGraph, type FlowAssistantMessage, type FlowAssistantResult,
} from '../../api';
import { sandboxErrorText, sandboxCloseText } from '../../lib/sandboxMessages';
import { confirmDialog } from '../../lib/systemDialog';
import FollowUpsPanel, { useFollowUps, type FollowUpsSnapshot } from '../workflows/FollowUpsPanel';
import FlowAssistantPanel from './FlowAssistantPanel';

/** Outline of the steps the AI assistant just added or changed (never saved: only id, type, position and data are). */
const AI_CHANGED_CLASS = 'cv-ai-changed rounded-xl ring-2 ring-emerald-400 ring-offset-2';

/** The same value always gives the same text, whatever the order of its keys. */
function stableKey(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableKey).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${stableKey((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

interface VisualFlowCanvasProps {
  initialGraph?: FlowGraph | string | null;
  legacySystemPrompt?: string;
  /** The saved agent (id, direction, languageMode, voiceName, agentConfig) so every setting reloads. */
  initialAgent?: Record<string, any> | null;
  agentName?: string;
  onSave: (compiledPrompt: string, flowGraph: FlowGraph, extraConfig?: Record<string, any>) => void;
  onEnsureSaved?: (compiledPrompt: string, flowGraph: FlowGraph, extraConfig?: Record<string, any>) => Promise<string>;
  onBack?: () => void;
}


// ── Custom Node Components for @xyflow/react ────────────────────────────

const RetellNodeCard: React.FC<{
  title: string;
  icon: React.ReactNode;
  colorClass: string;
  selected?: boolean;
  children?: React.ReactNode;
}> = ({ title, icon, colorClass, selected, children }) => (
  <div
    className={`p-3 min-w-[220px] max-w-[260px] rounded-xl bg-white dark:bg-slate-900 border transition-all shadow-md ${
      selected ? 'ring-2 ring-indigo-500 border-indigo-500 shadow-indigo-100' : 'border-slate-200 dark:border-slate-800'
    }`}
    style={{ fontFamily: "'Inter', sans-serif" }}
  >
    <Handle type="target" position={Position.Top} className="w-2.5 h-2.5 !bg-indigo-500 border-2 border-white" />
    <div className="flex items-center gap-2 mb-1.5 pb-1.5 border-b border-slate-100 dark:border-slate-800">
      <div className={`w-6 h-6 rounded-lg flex items-center justify-center ${colorClass}`}>
        {icon}
      </div>
      <p className="font-semibold text-xs text-slate-800 dark:text-slate-200 truncate">{title}</p>
    </div>
    <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-1">{children}</div>
    <Handle type="source" position={Position.Bottom} className="w-2.5 h-2.5 !bg-indigo-500 border-2 border-white" />
  </div>
);

const nodeTypes = {
  start: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Start Greeting'} icon={<MessageSquare className="w-3.5 h-3.5 text-blue-500" />} colorClass="bg-blue-50" selected={selected}>
      <p className="line-clamp-2 italic">"{data.text || data.message || 'Call start greeting...'}"</p>
    </RetellNodeCard>
  ),
  conversation: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Conversation'} icon={<MessageSquare className="w-3.5 h-3.5 text-blue-500" />} colorClass="bg-blue-50" selected={selected}>
      <p className="line-clamp-2 italic">"{data.text || data.message || 'Welcome message speech payload...'}"</p>
    </RetellNodeCard>
  ),
  sayMessage: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Say Message'} icon={<MessageSquare className="w-3.5 h-3.5 text-blue-500" />} colorClass="bg-blue-50" selected={selected}>
      <p className="line-clamp-2 italic">"{data.text || 'No message set'}"</p>
    </RetellNodeCard>
  ),
  askQuestion: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Ask Question'} icon={<HelpCircle className="w-3.5 h-3.5 text-amber-500" />} colorClass="bg-amber-50" selected={selected}>
      <p className="line-clamp-2 italic">"{data.question || data.text || 'No question set'}"</p>
    </RetellNodeCard>
  ),
  subagent: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Subagent'} icon={<Bot className="w-3.5 h-3.5 text-indigo-500" />} colorClass="bg-indigo-50" selected={selected}>
      <p className="font-medium text-[10px]">Target: {data.subagentName || 'Support Bot'}</p>
    </RetellNodeCard>
  ),
  function: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Function Call'} icon={<Wrench className="w-3.5 h-3.5 text-purple-500" />} colorClass="bg-purple-50" selected={selected}>
      <p className="font-mono text-[10px] text-purple-600">{data.toolName || 'api_webhook'}</p>
    </RetellNodeCard>
  ),
  callTool: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Call Tool'} icon={<Wrench className="w-3.5 h-3.5 text-purple-500" />} colorClass="bg-purple-50" selected={selected}>
      <p className="font-mono text-[10px] text-purple-600">{data.toolName || 'api_webhook'}</p>
    </RetellNodeCard>
  ),
  transferCall: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Call Transfer'} icon={<PhoneForwarded className="w-3.5 h-3.5 text-green-500" />} colorClass="bg-green-50" selected={selected}>
      <p className={`font-mono text-[10px] ${data.targetNumber ? 'text-green-600' : 'text-amber-600'}`}>{data.targetNumber || 'Add your team’s number'}</p>
    </RetellNodeCard>
  ),
  pressDigit: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Press Digit'} icon={<Hash className="w-3.5 h-3.5 text-cyan-500" />} colorClass="bg-cyan-50" selected={selected}>
      <p className="font-mono text-[10px]">Keypad Digit: {data.digits || '1'}</p>
    </RetellNodeCard>
  ),
  logicSplit: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Logic Split'} icon={<GitBranch className="w-3.5 h-3.5 text-orange-500" />} colorClass="bg-orange-50" selected={selected}>
      <p className="text-[10px]">Variable: {data.variable || 'user_intent'}</p>
    </RetellNodeCard>
  ),
  conditionBranch: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Condition Branch'} icon={<GitBranch className="w-3.5 h-3.5 text-orange-500" />} colorClass="bg-orange-50" selected={selected}>
      <p className="text-[10px]">Variable: {data.variable || 'user_intent'}</p>
    </RetellNodeCard>
  ),
  agentTransfer: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Agent Transfer'} icon={<UserCheck className="w-3.5 h-3.5 text-emerald-500" />} colorClass="bg-emerald-50" selected={selected}>
      <p className="text-[10px]">Agent: {data.subagentName || 'Escalation'}</p>
    </RetellNodeCard>
  ),
  whatsapp: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Send on WhatsApp'} icon={<MessageCircle className="w-3.5 h-3.5 text-emerald-600" />} colorClass="bg-emerald-50" selected={selected}>
      <p className={`line-clamp-1 font-mono text-[10px] ${data.templateName ? 'text-emerald-700' : 'text-amber-600'}`}>{data.templateName || 'Choose an approved template'}</p>
    </RetellNodeCard>
  ),
  // Old SMS step (opened before it was upgraded): shown, never executed.
  inCallSms: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Share details'} icon={<MessageCircle className="w-3.5 h-3.5 text-teal-500" />} colorClass="bg-teal-50" selected={selected}>
      <p className="line-clamp-1 italic">Replaced by WhatsApp</p>
    </RetellNodeCard>
  ),
  extractVariable: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Extract Variable'} icon={<Binary className="w-3.5 h-3.5 text-pink-500" />} colorClass="bg-pink-50" selected={selected}>
      <p className="font-mono text-[10px]">Var: {data.variable || 'slot_time'}</p>
    </RetellNodeCard>
  ),
  code: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Code'} icon={<Code className="w-3.5 h-3.5 text-slate-600" />} colorClass="bg-slate-100" selected={selected}>
      <p className="font-mono text-[10px]">Inline Code Exec</p>
    </RetellNodeCard>
  ),
  mcp: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'MCP'} icon={<Globe className="w-3.5 h-3.5 text-sky-500" />} colorClass="bg-sky-50" selected={selected}>
      <p className="font-mono text-[10px]">{data.mcpServer || 'mcp_server_01'}</p>
    </RetellNodeCard>
  ),
  ending: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Ending'} icon={<PhoneOff className="w-3.5 h-3.5 text-rose-500" />} colorClass="bg-rose-50" selected={selected}>
      <p className="line-clamp-1 italic">"{data.text || 'Goodbye!'}"</p>
    </RetellNodeCard>
  ),
  endCall: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'End Call'} icon={<PhoneOff className="w-3.5 h-3.5 text-rose-500" />} colorClass="bg-rose-50" selected={selected}>
      <p className="line-clamp-1 italic">"{data.text || 'Goodbye!'}"</p>
    </RetellNodeCard>
  ),
  note: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Note'} icon={<StickyNote className="w-3.5 h-3.5 text-amber-500" />} colorClass="bg-amber-100" selected={selected}>
      <p className="text-[10px] italic">{data.noteText || 'Design annotation'}</p>
    </RetellNodeCard>
  ),
  checkCalendar: ({ data, selected }: any) => (
    <RetellNodeCard title={data.label || 'Check Calendar'} icon={<Calendar className="w-3.5 h-3.5 text-teal-500" />} colorClass="bg-teal-50" selected={selected}>
      <p className="text-[10px]">Calendar Slot Check</p>
    </RetellNodeCard>
  ),
};

export default function VisualFlowCanvas({
  initialGraph: initialGraphProp,
  legacySystemPrompt,
  initialAgent,
  agentName: initialAgentName = 'Conversation Flow Agent',
  onSave,
  onEnsureSaved,
  onBack,
}: VisualFlowCanvasProps) {
  // Some callers pass the graph as stored (a JSON string); the canvas needs the object.
  const initialGraph = useMemo<FlowGraph | null>(() => {
    if (!initialGraphProp) return null;
    if (typeof initialGraphProp !== 'string') return initialGraphProp;
    try { return JSON.parse(initialGraphProp) as FlowGraph; } catch { return null; }
  }, [initialGraphProp]);
  const [agentName, setAgentName] = useState(initialAgentName);
  const [activePaletteTab, setActivePaletteTab] = useState<'node' | 'subflows'>('node');
  const [activeInspectorTab, setActiveInspectorTab] = useState<'global' | 'node'>('global');
  
  // Saved settings (they used to be reset to defaults every time the builder opened).
  const initialCfg = useMemo<Record<string, any>>(() => {
    const raw = initialAgent?.agentConfig;
    if (!raw) return {};
    if (typeof raw === 'object') return raw as Record<string, any>;
    try { return JSON.parse(raw) || {}; } catch { return {}; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const savedFlow: Record<string, any> = (initialCfg.flowSettings && typeof initialCfg.flowSettings === 'object') ? initialCfg.flowSettings : {};
  const savedSpeech: Record<string, any> = initialCfg.speechSettings || {};
  const savedTranscription: Record<string, any> = initialCfg.transcriptionSettings || {};
  const savedDirection = initialAgent?.direction;

  // Global Settings state
  const [language, setLanguage] = useState<string>(initialAgent?.languageMode || 'auto');
  const [voice, setVoice] = useState<string>(initialAgent?.voiceName || initialAgent?.systemVoice || 'Puck');
  const [model] = useState('gemini-3.8-live');
  const [direction, setDirection] = useState<'outbound' | 'inbound' | 'both'>(
    savedDirection === 'inbound' || savedDirection === 'both' || savedDirection === 'outbound' ? savedDirection : 'outbound'
  );
  // Only the user's own text: the saved systemPrompt also holds the compiled flow, which must not
  // be fed back in as the global prompt (that nested a new copy on every save).
  const [globalPrompt, setGlobalPrompt] = useState<string>(
    typeof savedFlow.globalPrompt === 'string' ? savedFlow.globalPrompt : extractFlowGlobalPrompt(legacySystemPrompt)
  );
  const [flexibilityMode, setFlexibilityMode] = useState<'flex' | 'rigid'>(
    (savedFlow.flexibilityMode || initialCfg.flexibilityMode) === 'flex' ? 'flex' : 'rigid'
  );
  const [handbookPresets, setHandbookPresets] = useState<string[]>(
    Array.isArray(savedFlow.handbookPresets) ? savedFlow.handbookPresets
      : Array.isArray(initialCfg.handbookPresets) ? initialCfg.handbookPresets
      : ['ai_disclosure']
  );
  const [showHandbookPopover, setShowHandbookPopover] = useState(false);

  const toggleHandbookPreset = (id: string) => {
    setHandbookPresets((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  // Collapsible accordion states
  const [kbAccordionOpen, setKbAccordionOpen] = useState(false);
  const [speechAccordionOpen, setSpeechAccordionOpen] = useState(false);
  const [transcriptionAccordionOpen, setTranscriptionAccordionOpen] = useState(false);

  // KB state: assignments live on the server (same as the prompt editor); the list loads on open
  // so the count is right before the section is expanded.
  const [kbList, setKbList] = useState<ApiKnowledgeBase[]>([]);
  const [isLoadingKb, setIsLoadingKb] = useState(false);
  const [currentAgentId, setCurrentAgentId] = useState<string | undefined>(initialAgent?.id || undefined);
  const [kbBusyId, setKbBusyId] = useState<string | null>(null);
  const isKbAssigned = (kb: ApiKnowledgeBase, agentId?: string) =>
    Boolean(agentId && ((kb.agentIds && kb.agentIds.includes(agentId)) || kb.agentId === agentId));
  const assignedKbIds = kbList.filter((kb) => isKbAssigned(kb, currentAgentId)).map((kb) => kb.id);

  useEffect(() => {
    let cancelled = false;
    async function loadKBs() {
      try {
        setIsLoadingKb(true);
        const fetched = await fetchKBList();
        if (!cancelled) setKbList(Array.isArray(fetched) ? fetched : []);
      } catch (err) {
        console.error('Failed to load KB list in flow canvas:', err);
      } finally {
        if (!cancelled) setIsLoadingKb(false);
      }
    }
    if (kbAccordionOpen || kbList.length === 0) {
      loadKBs();
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kbAccordionOpen]);

  // Speech settings state
  const [speechSpeed, setSpeechSpeed] = useState<number>(typeof savedSpeech.speed === 'number' ? savedSpeech.speed : 1.0);
  const [responsivenessMs, setResponsivenessMs] = useState<number>(Math.max(400, Math.min(1500, typeof savedSpeech.responsivenessMs === 'number' ? savedSpeech.responsivenessMs : 500)));
  const [interruptionSensitivity, setInterruptionSensitivity] = useState<'HIGH' | 'LOW'>(savedSpeech.interruptionSensitivity === 'HIGH' ? 'HIGH' : 'LOW');
  const [backchannelingEnabled, setBackchannelingEnabled] = useState<boolean>(savedSpeech.backchanneling === true);
  const [speechVolume, setSpeechVolume] = useState<number>(typeof savedSpeech.volume === 'number' ? savedSpeech.volume : 1.0);

  // Realtime Transcription settings state
  const [boostedKeywords, setBoostedKeywords] = useState<string>(
    Array.isArray(savedTranscription.boostedKeywords) ? savedTranscription.boostedKeywords.join(', ')
      : typeof savedTranscription.boostedKeywords === 'string' ? savedTranscription.boostedKeywords : ''
  );

  // Default Node Seeding
  const defaultNodes: Node[] = [
    {
      id: 'node-1',
      type: 'conversation',
      position: { x: 300, y: 120 },
      data: { label: 'Welcome Node', text: 'Hello! Thank you for calling. How can I help you today?' },
    },
    {
      id: 'node-2',
      type: 'askQuestion',
      position: { x: 300, y: 260 },
      data: { label: 'Inquire Request', question: 'Are you looking to book an appointment or do you have a support question?' },
    },
    {
      id: 'node-3',
      type: 'logicSplit',
      position: { x: 300, y: 400 },
      data: { label: 'Logic Split', variable: 'user_intent' },
    },
    {
      id: 'node-4',
      type: 'ending',
      position: { x: 300, y: 550 },
      data: { label: 'Ending', text: 'Thank you for calling. Have a wonderful day!' },
    },
  ];

  const defaultEdges: Edge[] = [
    { id: 'e1-2', source: 'node-1', target: 'node-2', animated: true },
    { id: 'e2-3', source: 'node-2', target: 'node-3', animated: true },
    { id: 'e3-4', source: 'node-3', target: 'node-4', animated: true },
  ];

  const initialNodesState = useMemo(() => {
    if (initialGraph && initialGraph.nodes && initialGraph.nodes.length > 0) {
      return initialGraph.nodes.map((n) => upgradeLegacyNode({
        id: n.id,
        type: n.type,
        position: n.position || { x: 300, y: 150 },
        data: n.data || { label: 'Node' },
      }));
    }
    return defaultNodes;
  }, [initialGraph]);

  const initialEdgesState = useMemo(() => {
    if (initialGraph && initialGraph.edges) {
      return initialGraph.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        animated: true,
        ...(e.label ? { label: e.label } : {}),
      }));
    }
    return defaultEdges;
  }, [initialGraph]);

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodesState);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdgesState);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const onConnect = useCallback(
    (params: Connection) => setEdges((eds) => addEdge({ ...params, animated: true }, eds)),
    [setEdges]
  );

  const selectedNode = useMemo(() => {
    return nodes.find((n) => n.id === selectedNodeId) || null;
  }, [nodes, selectedNodeId]);

  const currentFlowGraph: FlowGraph = useMemo(
    () => ({
      schemaVersion: 1,
      nodes: nodes.map((n) => ({
        id: n.id,
        type: n.type as any,
        position: n.position,
        data: n.data as any,
      })),
      edges: edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        ...(typeof e.label === 'string' && e.label.trim() ? { label: e.label.trim() } : {}),
      })),
    }),
    [nodes, edges]
  );

  const compiledPrompt = useMemo(() => {
    const base = compileFlowToSystemPrompt(currentFlowGraph, agentName, direction, flexibilityMode);
    const userPrompt = globalPrompt.trim();
    const fullBase = userPrompt ? `${userPrompt}\n\n${base}` : base;
    return compilePromptWithHandbook(fullBase, handbookPresets, direction);
  }, [currentFlowGraph, agentName, globalPrompt, handbookPresets, direction, flexibilityMode]);

  const handleAddNode = (type: FlowNodeType, label: string) => {
    const paletteItem = nodePaletteList.find((p) => p.type === type);
    if ((paletteItem as any)?.comingSoon) {
      setPublishError(`"${label}" feature is coming soon and cannot be added to active conversational flows yet.`);
      return;
    }

    const newId = `node-${Date.now()}`;
    const newNode: Node = {
      id: newId,
      type,
      position: { x: 300 + Math.random() * 60, y: 180 + nodes.length * 70 },
      data: {
        label,
        text: type === 'conversation' || type === 'sayMessage' ? 'Speech message payload' : undefined,
        question: type === 'askQuestion' ? 'How can I assist you?' : undefined,
        // No example number: a placeholder that is a real-format number could ring a stranger.
        targetNumber: type === 'transferCall' ? '' : undefined,
        toolName: type === 'function' || type === 'callTool' ? 'webhook_action' : undefined,
      },
    };
    setNodes((nds) => [...nds, newNode]);
    setSelectedNodeId(newId);
    setActiveInspectorTab('node');
  };

  const updateSelectedNodeData = (fields: Record<string, any>) => {
    if (!selectedNodeId) return;
    setNodes((nds) =>
      nds.map((node) => {
        if (node.id === selectedNodeId) {
          return {
            ...node,
            data: {
              ...node.data,
              ...fields,
            },
          };
        }
        return node;
      })
    );
  };

  const handleDeleteSelectedNode = () => {
    if (!selectedNodeId) return;
    setNodes((nds) => nds.filter((n) => n.id !== selectedNodeId));
    setEdges((eds) => eds.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId));
    setSelectedNodeId(null);
    setActiveInspectorTab('global');
  };

  const [isSaving, setIsSaving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [showSavedToast, setShowSavedToast] = useState(false);

  // ── Test Call Panel State ────────────────────────────────────────────────
  type TestStatus = 'idle' | 'connecting' | 'connected' | 'error';
  type TranscriptTurn = { speaker: 'user' | 'agent'; text: string; finalized: boolean };
  const [isTestPanelOpen, setIsTestPanelOpen] = useState(false);
  const [testStatus, setTestStatus] = useState<TestStatus>('idle');
  const [testError, setTestError] = useState<string | null>(null);
  const [transcriptTurns, setTranscriptTurns] = useState<TranscriptTurn[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  // Same tested mic and player as the prompt editor and the website voice chat (2026-12-06 report).
  const micRef = useRef<MicStream | null>(null);
  const playerRef = useRef<PcmPlayer | null>(null);

  function stopTestCall() {
    micRef.current?.stop();
    micRef.current = null;
    playerRef.current?.close();
    playerRef.current = null;
    if (wsRef.current) { wsRef.current.close(); wsRef.current = null; }
    setTestStatus('idle');
  }

  async function startTestCall() {
    // Created in the click that starts the test, so the browser lets it play right away.
    playerRef.current?.close();
    playerRef.current = new PcmPlayer();
    playerRef.current.unlock();
    setTestError(null);
    setTranscriptTurns([]);
    setTestStatus('connecting');
    setIsTestPanelOpen(true);
    try {
      // Save current canvas silently (no alert) and get the agent UUID
      let agentId: string | undefined;
      if (onEnsureSaved) {
        const extra = getCanvasPayloadExtra();
        agentId = await onEnsureSaved(compiledPrompt, currentFlowGraph, extra);
      }
      if (!agentId) throw new Error('Could not save the canvas — please try saving manually first.');

      const rawToken = (await getValidAuthToken()) || '';
      const wsUrl = getSandboxTestWsUrl(agentId, rawToken);
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = async () => {
        setTestStatus('connected');
        try {
          const mic = new MicStream((base64Audio) => {
            if (wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ event: 'audio', data: base64Audio }));
            }
          }, 640);
          micRef.current = mic;
          await mic.start();
        } catch (micErr: any) {
          // A call that already ended is not a microphone problem: keep the real reason on screen.
          if (wsRef.current !== ws) return;
          setTestError('Microphone permission denied or audio device failure.');
          stopTestCall();
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if ((msg.event === 'audio' && msg.data) || (msg.event === 'media' && msg.media?.payload)) {
            if (!playerRef.current) playerRef.current = new PcmPlayer();
            playerRef.current.play(msg.data || msg.media?.payload);
          } else if (msg.event === 'interrupted') {
            // The caller started talking: stop the agent's queued audio at once.
            playerRef.current?.flush();
            setTranscriptTurns(prev => {
              const last = prev[prev.length - 1];
              if (!last || last.speaker !== 'agent' || last.finalized) return prev;
              const updated = [...prev];
              updated[updated.length - 1] = { ...last, text: last.text + ' [interrupted]', finalized: true };
              return updated;
            });
          } else if (msg.event === 'transcript') {
            const deltaText = msg.text || '';
            if (deltaText) {
              const speaker: 'user' | 'agent' = msg.isUser ? 'user' : 'agent';
              const isFinal = Boolean(msg.isFinal);
              setTranscriptTurns(prev => {
                if (prev.length === 0) return [{ speaker, text: deltaText, finalized: isFinal }];
                const last = prev[prev.length - 1];
                if (last.speaker === speaker && !last.finalized) {
                  const updated = [...prev];
                  updated[updated.length - 1] = { ...last, text: last.text + deltaText, finalized: isFinal };
                  return updated;
                }
                return [...prev, { speaker, text: deltaText, finalized: isFinal }];
              });
            }
          } else if (msg.event === 'call_ended') {
            // The agent ended the call: stop listening now, hang up once its goodbye has played.
            micRef.current?.stop();
            micRef.current = null;
            void whenPlaybackDone(playerRef.current).then(() => { if (wsRef.current === ws) stopTestCall(); });
          } else if (msg.event === 'error' && (msg.message || msg.error)) {
            // The entitlement refusal arrives as `error`, the other failures as `message`.
            setTestError(sandboxErrorText(String(msg.message || msg.error)));
            setTestStatus('error');
          }
        } catch { /* ignore parse errors */ }
      };

      ws.onerror = () => { setTestStatus('error'); setTestError('WebSocket connection error.'); };
      ws.onclose = (ev: CloseEvent) => {
        // A refusal that arrives only as the close code still tells the user why.
        const closeText = sandboxCloseText(ev?.code);
        if (closeText) setTestError((prev) => prev || closeText);
        // Closed by the server too: never leave the microphone open; let queued audio finish.
        if (wsRef.current === ws) {
          micRef.current?.stop();
          micRef.current = null;
          const player = playerRef.current;
          void whenPlaybackDone(player).then(() => { player?.close(); if (playerRef.current === player) playerRef.current = null; });
          wsRef.current = null;
        }
        setTestStatus('idle');
      };
    } catch (err: any) {
      setTestStatus('error');
      setTestError(err?.message || 'Failed to start test call.');
    }
  }

  const validateFlowGraph = (): void => {
    const comingSoonTypes = new Set(['pressDigit', 'subagent', 'code', 'mcp']);
    for (const node of nodes) {
      if (node.type && comingSoonTypes.has(node.type)) {
        throw new Error(`Node "${node.data?.label || node.type}" uses a Coming Soon feature that is not yet supported for live call execution.`);
      }
      // Live transfers: an empty number is allowed (the step is skipped and the agent takes a
      // callback); a wrong one must be fixed before publishing.
      if (node.type === 'transferCall' && String(node.data?.targetNumber || '').trim()) {
        const problem = transferNumberProblem(String(node.data?.targetNumber));
        if (problem) throw new Error(`"${node.data?.label || 'Call Transfer'}": ${problem}`);
      }
      if (node.type === 'agentTransfer' && !String(node.data?.targetAgentId || '').trim() && !String(node.data?.subagentName || '').trim()) {
        throw new Error(`Choose the agent that "${node.data?.label || 'Agent Transfer'}" hands the call to.`);
      }
      if (node.type === 'askQuestion' && !node.data?.question && !node.data?.prompt && !node.data?.text) {
        throw new Error(`Node "${node.data?.label || 'Ask Question'}" requires a question prompt.`);
      }
      if (node.type === 'logicSplit' || node.type === 'conditionBranch') {
        const out = edges.filter((e) => e.source === node.id);
        if (out.length > 1 && out.some((e) => !(typeof e.label === 'string' && e.label.trim()))) {
          throw new Error(`Name every branch of "${node.data?.label || 'Logic Split'}" (select it and fill in each "when the caller…" box) so the agent knows which way to go.`);
        }
      }
    }
  };

  const getCanvasPayloadExtra = () => ({
    direction,
    language,
    languageMode: language,
    systemVoice: voice,
    voiceName: voice,
    model,
    flexibilityMode,
    handbookPresets,
    knowledgeBaseIds: assignedKbIds,
    // Saved as agentConfig.flowSettings so the builder reopens exactly as it was left.
    flowSettings: { globalPrompt: globalPrompt.trim(), flexibilityMode, handbookPresets },
    speechSettings: {
      speed: speechSpeed,
      responsivenessMs,
      interruptionSensitivity,
      backchanneling: backchannelingEnabled,
      volume: speechVolume,
    },
    transcriptionSettings: {
      boostedKeywords: boostedKeywords ? boostedKeywords.split(',').map((s) => s.trim()).filter(Boolean) : [],
    },
  });

  // Attaching a knowledge base needs a saved agent; a brand-new flow is saved first.
  const toggleKbAssignment = async (kbId: string) => {
    if (kbBusyId) return;
    const kb = kbList.find((k) => k.id === kbId);
    if (!kb) return;
    setPublishError(null);
    setKbBusyId(kbId);
    const before = kbList;
    try {
      let agentId = currentAgentId;
      if (!agentId) {
        if (!onEnsureSaved) throw new Error('Save the agent before attaching a knowledge base.');
        validateFlowGraph();
        agentId = await onEnsureSaved(compiledPrompt, currentFlowGraph, getCanvasPayloadExtra());
        setCurrentAgentId(agentId);
      }
      const wasAssigned = isKbAssigned(kb, agentId);
      setKbList((list) => list.map((k) => {
        if (k.id !== kbId) return k;
        const ids = (k.agentIds || (k.agentId ? [k.agentId] : [])).filter((id) => id !== agentId);
        return { ...k, agentIds: wasAssigned ? ids : [...ids, agentId as string] };
      }));
      if (wasAssigned) await unassignKBAgent(kbId, agentId);
      else await assignKBAgent(kbId, agentId);
    } catch (err: any) {
      setKbList(before);
      setPublishError(err?.message || 'Could not update the knowledge base for this agent.');
    } finally {
      setKbBusyId(null);
    }
  };

  const handleSave = async () => {
    try {
      setIsSaving(true);
      setPublishError(null);
      validateFlowGraph();
      const extra = getCanvasPayloadExtra();
      if (onEnsureSaved) {
        const savedId = await onEnsureSaved(compiledPrompt, currentFlowGraph, extra);
        if (savedId) setCurrentAgentId(savedId);
      } else {
        await onSave(compiledPrompt, currentFlowGraph, extra);
      }
      clearAssistantOutline();
      if (followUps.dirty) {
        try {
          await followUps.save();
        } catch (err: any) {
          setPublishError(`The call flow is saved, but the follow-ups are not: ${err?.message || 'they could not be saved.'}`);
          return;
        }
      }
      setShowSavedToast(true);
      setTimeout(() => setShowSavedToast(false), 2000);
    } catch (err: any) {
      console.error('Failed to save canvas flow agent:', err);
      setPublishError(err?.message || 'Failed to save conversational flow agent.');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePublish = async () => {
    try {
      setIsPublishing(true);
      setPublishError(null);
      validateFlowGraph();
      // Publishing closes the builder, so unsaved follow-ups are saved first (or publishing stops).
      if (followUps.dirty) {
        try {
          await followUps.save();
        } catch (err: any) {
          throw new Error(`The follow-ups could not be saved: ${err?.message || 'unknown error.'} Fix them in "After the call" (or undo the change), then publish again.`);
        }
      }
      await onSave(compiledPrompt, currentFlowGraph, getCanvasPayloadExtra());
    } catch (err: any) {
      console.error('Failed to publish canvas flow agent:', err);
      setPublishError(err?.message || 'Failed to publish conversational flow agent.');
    } finally {
      setIsPublishing(false);
    }
  };

  // ── After the call (follow-ups, Growth and above) and the AI assistant (Enterprise) ──────────
  const [builderView, setBuilderView] = useState<'during' | 'after'>('during');
  const [access, setAccess] = useState<BuilderAccess | null>(null);
  const [accessFailed, setAccessFailed] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const loadAccess = useCallback(() => {
    setAccessFailed(false);
    getBuilderAccess().then(setAccess).catch(() => setAccessFailed(true));
  }, []);
  useEffect(() => { loadAccess(); }, [loadAccess]);
  const followUps = useFollowUps(currentAgentId, Boolean(access?.followUps));
  const followUpsInPlay = Boolean(currentAgentId && access?.followUps);

  // The latest canvas and follow-ups, for the assistant's answer that arrives after a wait.
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const followUpsRef = useRef(followUps);
  nodesRef.current = nodes;
  edgesRef.current = edges;
  followUpsRef.current = followUps;
  // Each entry holds only the part that assistant change replaced, so undoing it never throws away
  // edits made by hand to the other part afterwards.
  const [undoStack, setUndoStack] = useState<Array<{ flow: { nodes: Node[]; edges: Edge[] } | null; followUps: FollowUpsSnapshot | null }>>([]);

  const clearAssistantOutline = () => setNodes((nds) => (nds.some((n) => n.className) ? nds.map((n) => (n.className === AI_CHANGED_CLASS ? { ...n, className: undefined } : n)) : nds));

  // What the assistant's answer depends on (positions left out: moving a step changes nothing it wrote).
  const flowContentKey = (nds: Node[], eds: Edge[]) => stableKey({
    n: nds.map((n) => ({ id: n.id, t: n.type, d: n.data })),
    e: eds.map((e) => ({ s: e.source, t: e.target, l: typeof e.label === 'string' ? e.label : '' })),
  });
  const followUpsContentKey = (s: FollowUpsSnapshot | null) => (s ? stableKey({
    n: s.graph.nodes.map((n) => ({ ...n, position: null })), e: s.graph.edges, r: s.rules,
  }) : '');

  const applyAssistantFlow = (flow: CallFlowGraph) => {
    const before = new Map(nodesRef.current.map((n) => [n.id, stableKey({ t: n.type, d: n.data })]));
    // A step moved by hand while the assistant was answering stays where it was put.
    const placedNow = new Map(nodesRef.current.map((n) => [n.id, n.position]));
    setNodes(flow.nodes.map((n) => {
      const changed = before.get(n.id) !== stableKey({ t: n.type, d: n.data });
      return upgradeLegacyNode({ id: n.id, type: n.type, position: placedNow.get(n.id) || n.position, data: n.data, ...(changed ? { className: AI_CHANGED_CLASS } : {}) } as Node);
    }));
    setEdges(flow.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, animated: true, ...(e.label ? { label: e.label } : {}) })));
    setSelectedNodeId(null);
    setActiveInspectorTab('global');
  };

  const askAssistant = async (message: string, history: FlowAssistantMessage[]) => {
    const sent = followUpsInPlay ? followUps.snapshot() : null;
    const sentFlowKey = flowContentKey(nodesRef.current, edgesRef.current);
    const sentFollowUpsKey = followUpsContentKey(sent);
    const answer = await askFlowAssistant({
      agentId: currentAgentId, message, history, callFlow: currentFlowGraph as unknown as CallFlowGraph,
      followUps: sent ? { graph: sent.graph, rules: sent.rules } : null,
    });
    const fuNow = followUpsRef.current;
    // The answer was made from the flow as it was when the message was sent. If it was edited by hand
    // while the assistant was working, the answer is not applied (it would overwrite those edits).
    const flowEdited = Boolean(answer.callFlow) && flowContentKey(nodesRef.current, edgesRef.current) !== sentFlowKey;
    const followUpsEdited = Boolean(answer.followUps) && followUpsContentKey(fuNow.snapshot()) !== sentFollowUpsKey;
    const r: FlowAssistantResult = flowEdited || followUpsEdited
      ? { ...answer, callFlow: null, followUps: null, changes: [], notes: [...answer.notes, 'You changed the flow while I was working, so I did not apply my change. Send the message again to apply it to the flow as it is now.'] }
      : answer;
    const applyFollowUps = Boolean(r.followUps && followUpsInPlay && fuNow.status === 'ready');
    if (r.callFlow || applyFollowUps) {
      setUndoStack((st) => [...st.slice(-19), {
        flow: r.callFlow ? { nodes: nodesRef.current, edges: edgesRef.current } : null,
        followUps: applyFollowUps ? fuNow.snapshot() : null,
      }]);
    }
    if (r.callFlow) applyAssistantFlow(r.callFlow);
    if (applyFollowUps && r.followUps) fuNow.applyDraft({ graph: r.followUps.graph, rules: r.followUps.rules }, true);
    if (r.callFlow && !applyFollowUps) setBuilderView('during');
    else if (applyFollowUps && !r.callFlow) setBuilderView('after');
    return r;
  };

  const undoAssistant = () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((st) => st.slice(0, -1));
    if (last.flow) {
      setNodes(last.flow.nodes);
      setEdges(last.flow.edges);
      setSelectedNodeId(null);
      setBuilderView('during');
    }
    if (last.followUps) {
      followUps.restore(last.followUps);
      if (!last.flow) setBuilderView('after');
    }
  };

  const assistantBlocked = !followUpsInPlay || followUps.status === 'ready'
    ? null
    : followUps.status === 'error'
      ? 'The follow-ups could not be loaded. Open "After the call" and try again.'
      : 'Loading the follow-ups…';

  const saveAgentFirst = async () => {
    if (!onEnsureSaved) throw new Error('Save the agent first, with the Save button.');
    validateFlowGraph();
    const savedId = await onEnsureSaved(compiledPrompt, currentFlowGraph, getCanvasPayloadExtra());
    setCurrentAgentId(savedId);
  };

  const handleBack = async () => {
    if (followUps.dirty && !(await confirmDialog({ title: 'Leave without saving the follow-ups?', message: 'Your changes to the follow-ups after the call are not saved.', confirmLabel: 'Leave', danger: true }))) return;
    onBack?.();
  };

  // 15 Node Building Blocks for Retell Left Palette
  const nodePaletteList = [
    { type: 'conversation' as FlowNodeType, label: 'Conversation', desc: 'Agent speech or response', icon: <MessageSquare className="w-4 h-4 text-blue-500" /> },
    { type: 'askQuestion' as FlowNodeType, label: 'Collect Input', desc: 'Ask caller & store variable', icon: <HelpCircle className="w-4 h-4 text-violet-500" /> },
    { type: 'checkCalendar' as FlowNodeType, label: 'Check Calendar Availability', desc: 'Query open calendar slots', icon: <Calendar className="w-4 h-4 text-emerald-500" /> },
    { type: 'subagent' as FlowNodeType, label: 'Subagent', desc: 'Delegate flow to subagent', icon: <Bot className="w-4 h-4 text-indigo-500" /> , comingSoon: true },
    { type: 'function' as FlowNodeType, label: 'Function', desc: 'Call external tool/webhook', icon: <Wrench className="w-4 h-4 text-purple-500" /> },
    { type: 'transferCall' as FlowNodeType, label: 'Call Transfer', desc: 'Connect the caller to your team', icon: <PhoneForwarded className="w-4 h-4 text-green-500" /> },
    { type: 'pressDigit' as FlowNodeType, label: 'Press Digit', desc: 'IVR DTMF key press', icon: <Hash className="w-4 h-4 text-cyan-500" />, comingSoon: true },
    { type: 'logicSplit' as FlowNodeType, label: 'Logic Split', desc: 'Conditional intent branch', icon: <GitBranch className="w-4 h-4 text-orange-500" /> },
    { type: 'agentTransfer' as FlowNodeType, label: 'Agent Transfer', desc: 'Hand over to another agent', icon: <UserCheck className="w-4 h-4 text-emerald-500" /> },
    { type: 'whatsapp' as FlowNodeType, label: 'WhatsApp Message', desc: 'Send an approved template', icon: <MessageCircle className="w-4 h-4 text-emerald-600" /> },
    { type: 'extractVariable' as FlowNodeType, label: 'Extract Variable', desc: 'Capture response slots', icon: <Binary className="w-4 h-4 text-pink-500" /> },
    { type: 'code' as FlowNodeType, label: 'Code', desc: 'Execute inline code logic', icon: <Code className="w-4 h-4 text-slate-600" /> , comingSoon: true },
    { type: 'mcp' as FlowNodeType, label: 'MCP', desc: 'Model Context Protocol', icon: <Globe className="w-4 h-4 text-sky-500" /> , comingSoon: true },
    { type: 'ending' as FlowNodeType, label: 'Ending', desc: 'Terminate call session', icon: <PhoneOff className="w-4 h-4 text-rose-500" /> },
    { type: 'note' as FlowNodeType, label: 'Note', desc: 'Add visual canvas note', icon: <StickyNote className="w-4 h-4 text-amber-500" /> },
  ];


  return (
    <div className="fixed inset-0 z-[9999] bg-white dark:bg-slate-950 flex flex-col overflow-hidden font-sans text-slate-900 dark:text-slate-100">
      {/* Mobile Screen Guidance Banner (< 768px) */}
      <div className="md:hidden bg-amber-500/10 border-b border-amber-500/20 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 font-semibold flex items-center gap-2 z-30 flex-shrink-0">
        <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
        <span>Flow canvas works best on desktop screens. Simplified view mode below.</span>
      </div>

      {/* ── 1. RETELL TOP NAVIGATION HEADER BAR ──────────────────────────── */}
      <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 md:px-4 flex items-center justify-between gap-2 md:gap-4 z-20 flex-shrink-0">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={() => void handleBack()}
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 transition-colors"
              title="Back to agents"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}

          <input
            type="text"
            value={agentName}
            onChange={(e) => setAgentName(e.target.value)}
            aria-label="Agent name"
            className="font-bold text-sm bg-transparent border-b border-transparent hover:border-slate-300 focus:border-indigo-500 focus:outline-none px-1 py-0.5"
          />

          <HelpMark topic="flow.overview" />
        </div>

        {/* Right Top Header Actions */}
        <div className="flex items-center gap-2">
          {/* Call Direction Selector */}
          <div className="flex items-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 gap-1">
            <select
              value={direction}
              onChange={(e) => setDirection(e.target.value as 'outbound' | 'inbound' | 'both')}
              className="bg-transparent text-xs font-semibold focus:outline-none"
              title="Call Direction"
            >
              <option value="outbound">Outbound Call</option>
              <option value="inbound">Inbound Call</option>
              <option value="both">Both Directions</option>
            </select>
            <HelpMark topic="flow.direction" />
          </div>

          <button
            onClick={() => startTestCall()}
            className="px-3 py-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 rounded-lg flex items-center gap-1.5 hover:bg-indigo-100 transition-all"
            title="Test current flow (auto-saves)"
            id="flow-test-call-btn"
          >
            <Play className="w-3.5 h-3.5" /> Test
          </button>
          <HelpMark topic="flow.test" className="hidden md:inline-flex" />

          {showSavedToast && (
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 rounded-md transition-all animate-pulse">
              Saved ✓
            </span>
          )}
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg shadow-sm transition-all disabled:opacity-50"
          >
            {isSaving ? 'Saving...' : 'Save'}
          </button>

          <button
            onClick={handlePublish}
            disabled={isPublishing || isSaving}
            className="px-4 py-1.5 text-xs font-bold text-white bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] rounded-lg shadow-sm transition-all flex items-center gap-1.5 disabled:opacity-50"
          >
            {isPublishing ? 'Publishing...' : 'Publish'}
          </button>
          <HelpMark topic="flow.save" />
        </div>
      </header>

      {publishError && (
        <div className="bg-rose-500/10 border-b border-rose-500/20 px-4 py-2.5 flex items-center justify-between text-xs text-rose-600 dark:text-rose-400 z-30 flex-shrink-0">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-rose-500 flex-shrink-0" />
            <span className="font-semibold">Save/Publish Error:</span>
            <span>{publishError}</span>
          </div>
          <button
            onClick={() => setPublishError(null)}
            className="p-1 hover:bg-rose-500/20 rounded text-rose-500 transition-colors flex items-center gap-1 text-[11px] font-medium"
            title="Dismiss error"
          >
            <X className="w-3.5 h-3.5" /> Dismiss
          </button>
        </div>
      )}

      {/* During the call (the call flow) | After the call (follow-ups), and the AI assistant */}
      <div className="h-11 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 md:px-4 flex items-center justify-between gap-2 z-20 flex-shrink-0">
        <div role="tablist" aria-label="Builder view" className="flex items-center rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 min-w-0">
          {([['during', 'During the call'], ['after', 'After the call']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={builderView === id}
              data-testid={`flow-view-${id}`}
              onClick={() => setBuilderView(id)}
              className={`px-2.5 sm:px-3 py-1 text-xs font-semibold rounded-md whitespace-nowrap transition-colors ${builderView === id ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
            >
              {label}{id === 'after' && followUps.dirty ? ' •' : ''}
            </button>
          ))}
        </div>
        <button
          type="button"
          data-testid="flow-assistant-open"
          onClick={() => setAssistantOpen((o) => !o)}
          className={`shrink-0 px-3 py-1.5 text-xs font-semibold rounded-lg flex items-center gap-1.5 border transition-colors ${assistantOpen ? 'bg-indigo-600 text-white border-indigo-600' : 'text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100'}`}
        >
          <Sparkles className="w-3.5 h-3.5" /> AI assistant
        </button>
      </div>

      {/* ── 2. MAIN RETELL CANVAS BODY STUDIO ──────────────────────────── */}
      <div className="flex-1 flex overflow-hidden relative">
        <FlowAssistantPanel
          open={assistantOpen}
          onClose={() => setAssistantOpen(false)}
          allowed={Boolean(access?.assistant)}
          blockedReason={assistantBlocked}
          onAsk={askAssistant}
          undoCount={undoStack.length}
          onUndo={undoAssistant}
          usage={access?.assistantUsage ?? null}
          estimate={access?.assistantEstimate ?? null}
          steps={nodes.length + (followUpsInPlay && followUps.status === 'ready' ? followUps.graph.nodes.length : 0)}
        />
        {builderView === 'after' ? (
          <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950" data-testid="flow-after-view">
            {access ? (
              <FollowUpsPanel fu={followUps} planAllowed={access.followUps} onSaveAgentFirst={saveAgentFirst} />
            ) : accessFailed ? (
              <div className="p-6 text-sm text-slate-600 dark:text-slate-300 space-y-3">
                <p>This could not be loaded.</p>
                <button type="button" onClick={loadAccess} className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700">Try again</button>
              </div>
            ) : (
              <p className="p-8 text-sm text-slate-500">Loading…</p>
            )}
          </div>
        ) : (<>
        {/* ── LEFT PALETTE TOOLBAR ──────────────────────────── */}
        <aside className="w-64 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col z-10 flex-shrink-0">
          {/* Tab Switcher: Node vs Subflows */}
          <div className="p-2 border-b border-slate-200 dark:border-slate-800 flex gap-1">
            <button
              onClick={() => setActivePaletteTab('node')}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all ${
                activePaletteTab === 'node'
                  ? 'bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 font-bold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Node
            </button>
            <button
              onClick={() => setActivePaletteTab('subflows')}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all ${
                activePaletteTab === 'subflows'
                  ? 'bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 font-bold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Subflows
            </button>
            <HelpMark topic="flow.palette" className="self-center" />
          </div>

          {/* Palette List */}
          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {activePaletteTab === 'node' ? (
              nodePaletteList.map((item) => (
                <button
                  key={item.type}
                  disabled={(item as any).comingSoon}
                  onClick={() => handleAddNode(item.type, item.label)}
                  className={`w-full text-left p-2 rounded-lg border transition-all flex items-center gap-2.5 group ${
                    (item as any).comingSoon
                      ? 'border-slate-100 dark:border-slate-800 opacity-60 cursor-not-allowed'
                      : 'border-slate-100 dark:border-slate-800/80 hover:border-indigo-200 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="w-7 h-7 rounded-md bg-slate-100 dark:bg-slate-800 flex items-center justify-center group-hover:scale-105 transition-transform flex-shrink-0">
                    {item.icon}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <p className="font-semibold text-xs text-slate-800 dark:text-slate-200 truncate">{item.label}</p>
                      {(item as any).comingSoon && (
                        <span className="bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-300 text-[9px] font-bold px-1.5 py-0.5 rounded uppercase flex-shrink-0" style={{ fontFamily: "'Outfit', sans-serif" }}>
                          Soon
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-slate-400 truncate">{item.desc}</p>
                  </div>
                </button>
              ))
            ) : (
              <div className="p-4 text-center text-xs text-slate-400">
                No custom subflows created. Subflows allow reusable multi-node modules.
              </div>
            )}
          </div>


        </aside>

        {/* ── CENTER VIEWPORT CANVAS ──────────────────────────── */}
        <main className="flex-1 relative flex bg-slate-100/40 dark:bg-slate-950">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            nodeTypes={nodeTypes}
            onNodeClick={(_, node) => {
              setSelectedNodeId(node.id);
              setActiveInspectorTab('node');
            }}
            fitView
            className="bg-transparent"
          >
            <Controls position="bottom-center" />
            <MiniMap position="bottom-right" className="!bg-white !dark:bg-slate-900 !border-slate-200" />
            <Background color="#cbd5e1" gap={20} size={1} />
          </ReactFlow>
        </main>

        {/* ── RIGHT INSPECTOR PANEL (GLOBAL / NODE SETTINGS) ──────────────────────────── */}
        <aside className="w-80 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col z-10 flex-shrink-0">
          {/* Tab Selector: Global Settings vs Node Settings */}
          <div className="p-2 border-b border-slate-200 dark:border-slate-800 flex gap-1">
            <button
              onClick={() => setActiveInspectorTab('global')}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all ${
                activeInspectorTab === 'global'
                  ? 'bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 font-bold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Global Settings
            </button>
            <button
              onClick={() => setActiveInspectorTab('node')}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all ${
                activeInspectorTab === 'node'
                  ? 'bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 font-bold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Node Settings
            </button>
          </div>

          {/* Inspector Content */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
            {activeInspectorTab === 'global' ? (
              /* Global Settings Inspector */
              <div className="space-y-4">
                {/* Language Selector */}
                <div>
                  <div className="flex items-center gap-1 mb-1">
                    <label className="font-semibold text-slate-600 dark:text-slate-400">Language</label>
                    <HelpMark topic="flow.voiceLanguage" />
                  </div>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  >
                    {LANGUAGE_OPTIONS.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Voice Selector */}
                <div>
                  <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Voice</label>
                  <select
                    value={voice}
                    onChange={(e) => setVoice(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  >
                    {GEMINI_VOICES.map((v) => (
                      <option key={v.name} value={v.name}>
                        {v.desc}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Agent Handbook */}
                <div className="relative">
                  <div
                    onClick={() => setShowHandbookPopover(!showHandbookPopover)}
                    className="flex items-center justify-between p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-100 transition-all"
                  >
                    <div className="flex items-center gap-2">
                      <BookOpen className="w-4 h-4 text-indigo-500" />
                      <span className="font-semibold text-slate-700 dark:text-slate-300">Agent Handbook</span>
                      <HelpMark topic="flow.handbook" />
                    </div>
                    <span className="px-1.5 py-0.5 bg-indigo-100 dark:bg-indigo-900 text-indigo-700 dark:text-indigo-300 rounded-full text-[10px] font-bold">
                      {handbookPresets.length} Active
                    </span>
                  </div>

                  {showHandbookPopover && (
                    <div className="mt-2 p-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl space-y-2">
                      <div className="flex justify-between items-center pb-1 border-b border-slate-100 dark:border-slate-800">
                        <span className="font-bold text-xs">Handbook Presets</span>
                        <button onClick={() => setShowHandbookPopover(false)} className="p-0.5 text-slate-400 hover:text-slate-600">
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                        {HANDBOOK_PRESETS.map((preset) => {
                          const active = handbookPresets.includes(preset.id);
                          return (
                            <div
                              key={preset.id}
                              onClick={() => toggleHandbookPreset(preset.id)}
                              className={`p-2 rounded-md border text-[11px] cursor-pointer transition-all ${
                                active
                                  ? 'bg-indigo-50/60 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800'
                                  : 'bg-slate-50/50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800'
                              }`}
                            >
                              <div className="flex items-center justify-between font-medium">
                                <span>{preset.label}</span>
                                <div className={`w-3.5 h-3.5 rounded flex items-center justify-center border ${active ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300'}`}>
                                  {active && <Check className="w-2.5 h-2.5" />}
                                </div>
                              </div>
                              <p className="text-[10px] text-slate-500 mt-0.5 leading-snug">{preset.instruction}</p>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Global Prompt */}
                <div>
                  <div className="flex items-center gap-1 mb-1">
                    <label className="font-semibold text-slate-600 dark:text-slate-400">Global Prompt</label>
                    <HelpMark topic="flow.globalPrompt" />
                  </div>
                  <textarea
                    rows={5}
                    value={globalPrompt}
                    onChange={(e) => setGlobalPrompt(e.target.value)}
                    placeholder="Enter your global prompt here. Type {{ to add dynamic variables."
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono resize-none"
                  />
                </div>

                {/* Transition Flexibility */}
                <div>
                  <div className="flex items-center gap-1 mb-2">
                    <label className="font-semibold text-slate-600 dark:text-slate-400">Transition Flexibility</label>
                    <HelpMark topic="flow.flexibility" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setFlexibilityMode('flex')}
                      className={`p-2.5 rounded-lg border text-left flex flex-col justify-between transition-all ${
                        flexibilityMode === 'flex'
                          ? 'border-emerald-500 bg-emerald-50/30 text-emerald-700 font-bold'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600'
                      }`}
                    >
                      <span className="font-bold">Flex Mode</span>
                      <span className="text-[10px] opacity-75">Adaptive responses</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setFlexibilityMode('rigid')}
                      className={`p-2.5 rounded-lg border text-left flex flex-col justify-between transition-all ${
                        flexibilityMode === 'rigid'
                          ? 'border-indigo-500 bg-indigo-50/30 text-indigo-700 font-bold'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600'
                      }`}
                    >
                      <span className="font-bold">Rigid Mode</span>
                      <span className="text-[10px] opacity-75">Strict graph traversal</span>
                    </button>
                  </div>
                </div>

                {/* Accordions: Knowledge Base, Speech, Realtime Transcription */}
                <div className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-3">
                  {/* KB Accordion */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setKbAccordionOpen(!kbAccordionOpen)}
                      className="flex-1 min-w-0 flex items-center justify-between p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold"
                    >
                      <span className="flex items-center gap-2">
                        <BookOpen className="w-4 h-4 text-teal-500" /> Knowledge Base ({assignedKbIds.length})
                      </span>
                      {kbAccordionOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>
                    <HelpMark topic="flow.knowledge" />
                  </div>

                  {kbAccordionOpen && (
                    <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg text-slate-500 text-[11px] space-y-2">
                      <p>Attach documents or scraped URLs to augment LLM reasoning during calls.</p>
                      {isLoadingKb ? (
                        <p className="text-slate-400 italic">Loading knowledge bases...</p>
                      ) : kbList.length === 0 ? (
                        <p className="text-slate-400 italic">No Knowledge Bases created yet.</p>
                      ) : (
                        <div className="space-y-1 max-h-36 overflow-y-auto">
                          {kbList.map((kb) => {
                            const isAssigned = assignedKbIds.includes(kb.id);
                            return (
                              <div
                                key={kb.id}
                                onClick={() => toggleKbAssignment(kb.id)}
                                aria-busy={kbBusyId === kb.id}
                                data-testid={`flow-kb-${kb.id}`}
                                className={`flex items-center justify-between p-2 rounded border cursor-pointer transition-colors ${kbBusyId === kb.id ? 'opacity-60 ' : ''}${
                                  isAssigned
                                    ? 'bg-teal-50/60 dark:bg-teal-950/30 border-teal-200 dark:border-teal-800 text-teal-900 dark:text-teal-200 font-medium'
                                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600'
                                }`}
                              >
                                <span className="truncate">{kb.name}</span>
                                <div className={`w-3.5 h-3.5 rounded flex items-center justify-center border ${isAssigned ? 'bg-teal-600 border-teal-600 text-white' : 'border-slate-300'}`}>
                                  {isAssigned && <Check className="w-2.5 h-2.5" />}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Speech Settings Accordion */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSpeechAccordionOpen(!speechAccordionOpen)}
                      className="flex-1 min-w-0 flex items-center justify-between p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold"
                    >
                      <span className="flex items-center gap-2">
                        <Mic className="w-4 h-4 text-purple-500" /> Speech Settings
                      </span>
                      {speechAccordionOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>
                    <HelpMark topic="flow.speech" />
                  </div>

                  {speechAccordionOpen && (
                    <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg text-slate-500 text-[11px] space-y-3">
                      <div>
                        <div className="flex justify-between mb-1">
                          <span className="font-semibold text-slate-600 dark:text-slate-400">Speech Rate (Speed)</span>
                          <span className="font-mono">{speechSpeed.toFixed(1)}x</span>
                        </div>
                        <input
                          type="range"
                          min="0.8"
                          max="1.4"
                          step="0.1"
                          value={speechSpeed}
                          onChange={(e) => setSpeechSpeed(parseFloat(e.target.value))}
                          className="w-full"
                        />
                        <p className="text-[10px] text-slate-400 mt-1">Tells the AI voice to speak slower or faster (guidance, not an exact rate).</p>
                      </div>

                      <div>
                        <div className="flex justify-between mb-1">
                          <span className="font-semibold text-slate-600 dark:text-slate-400">Responsiveness (Pause Window)</span>
                          <span className="font-mono">{responsivenessMs}ms</span>
                        </div>
                        <input
                          type="range"
                          min="400"
                          max="1500"
                          step="50"
                          value={responsivenessMs}
                          onChange={(e) => setResponsivenessMs(parseInt(e.target.value, 10))}
                          className="w-full"
                        />
                      </div>

                      <div className="flex items-center justify-between pt-1 border-t border-slate-200 dark:border-slate-700">
                        <span className="font-semibold text-slate-600 dark:text-slate-400">Backchanneling ('mhm', 'uh-huh')</span>
                        <input
                          type="checkbox"
                          checked={backchannelingEnabled}
                          onChange={(e) => setBackchannelingEnabled(e.target.checked)}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                      </div>
                    </div>
                  )}

                  {/* Realtime Transcription Settings Accordion */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setTranscriptionAccordionOpen(!transcriptionAccordionOpen)}
                      className="flex-1 min-w-0 flex items-center justify-between p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold"
                    >
                      <span className="flex items-center gap-2">
                        <FileText className="w-4 h-4 text-blue-500" /> Realtime Transcription Settings
                      </span>
                      {transcriptionAccordionOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>
                    <HelpMark topic="flow.transcription" />
                  </div>

                  {transcriptionAccordionOpen && (
                    <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg text-slate-500 text-[11px] space-y-2">
                      <div>
                        <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Boosted Custom Keywords</label>
                        <input
                          type="text"
                          value={boostedKeywords}
                          onChange={(e) => setBoostedKeywords(e.target.value)}
                          placeholder="Claritiy, product_sku, jargon (comma-separated)"
                          className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500"
                        />
                        <p className="text-[10px] text-slate-400 mt-1">The AI is told to listen for and pronounce these carefully (guidance, not a hard speech-recognition setting).</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* Node Settings Inspector */
              <div className="space-y-4">
                {selectedNode ? (() => {
                  const nodeData = (selectedNode.data || {}) as Record<string, any>;
                  return (
                    <>
                      <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-slate-800">
                        <p className="font-bold text-xs text-slate-800 dark:text-slate-200 flex items-center gap-1">
                          Edit Node Properties
                          <HelpMark topic={flowNodeHelpTopic(selectedNode.type)} />
                        </p>
                        <button
                          onClick={handleDeleteSelectedNode}
                          className="p-1 text-slate-400 hover:text-rose-500 transition-colors"
                          title="Delete Node"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="space-y-3">
                        <div>
                          <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Step Label</label>
                          <input
                            type="text"
                            value={nodeData.label || ''}
                            onChange={(e) => updateSelectedNodeData({ label: e.target.value })}
                            className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500"
                          />
                        </div>

                        {(selectedNode.type === 'start' || selectedNode.type === 'conversation' || selectedNode.type === 'sayMessage' || selectedNode.type === 'ending' || selectedNode.type === 'endCall') && (
                          <div>
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Speech Text Payload</label>
                            <textarea
                              rows={4}
                              value={nodeData.text || nodeData.message || ''}
                              onChange={(e) => updateSelectedNodeData({ text: e.target.value, message: e.target.value })}
                              placeholder="Type what the agent should speak..."
                              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none font-mono"
                            />
                          </div>
                        )}

                        {/* Ask Question / Collect Input */}
                        {(selectedNode.type === 'askQuestion' || (selectedNode.type as string) === 'collectInput') && (
                          <div className="space-y-3">
                            <div>
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Question / Input Prompt</label>
                              <textarea
                                rows={3}
                                value={nodeData.question || nodeData.prompt || nodeData.text || ''}
                                onChange={(e) => updateSelectedNodeData({ question: e.target.value, prompt: e.target.value, text: e.target.value })}
                                placeholder="What should the agent ask the caller?"
                                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none font-mono"
                              />
                            </div>
                            <div>
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Target Variable Name</label>
                              <input
                                type="text"
                                value={nodeData.variable || nodeData.variableName || ''}
                                onChange={(e) => updateSelectedNodeData({ variable: e.target.value, variableName: e.target.value })}
                                placeholder="e.g. accountNumber"
                                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                              />
                            </div>
                          </div>
                        )}

                        {/* Check Calendar Availability */}
                        {selectedNode.type === 'checkCalendar' && (
                          <div className="space-y-3">
                            <div>
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Calendar Check Instructions</label>
                              <textarea
                                rows={3}
                                value={nodeData.text || nodeData.instructions || ''}
                                onChange={(e) => updateSelectedNodeData({ text: e.target.value, instructions: e.target.value })}
                                placeholder="Query open calendar slots before offering times to caller..."
                                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none font-mono"
                              />
                            </div>
                          </div>
                        )}

                        {/* Subagent */}
                        {selectedNode.type === 'subagent' && (
                          <div>
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Delegate Subagent Name</label>
                            <input
                              type="text"
                              value={nodeData.subagentName || ''}
                              onChange={(e) => updateSelectedNodeData({ subagentName: e.target.value })}
                              placeholder="e.g. Appointment Booking Subagent"
                              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                            />
                          </div>
                        )}

                        {/* Function / Call Tool */}
                        {(selectedNode.type === 'function' || selectedNode.type === 'callTool') && (
                          <div className="space-y-3">
                            <div>
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Tool / Function Name</label>
                              <input
                                type="text"
                                value={nodeData.toolName || ''}
                                onChange={(e) => updateSelectedNodeData({ toolName: e.target.value })}
                                placeholder="e.g. check_calendar_availability"
                                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                              />
                            </div>
                            <div>
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Webhook Endpoint URL</label>
                              <input
                                type="text"
                                value={nodeData.url || ''}
                                onChange={(e) => updateSelectedNodeData({ url: e.target.value })}
                                placeholder="https://api.yourdomain.com/webhook"
                                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                              />
                            </div>
                          </div>
                        )}

                        {/* Call Transfer */}
                        {selectedNode.type === 'transferCall' && (
                          <div className="space-y-3">
                            <TransferCallFields
                              targetNumber={String(nodeData.targetNumber || '')}
                              setTargetNumber={(v) => updateSelectedNodeData({ targetNumber: v })}
                              fallbackMessage={String(nodeData.fallbackMessage || '')}
                              setFallbackMessage={(v) => updateSelectedNodeData({ fallbackMessage: v })}
                            />
                            <div>
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">When to transfer</label>
                              <textarea rows={2} value={String(nodeData.instructions || '')} onChange={(e) => updateSelectedNodeData({ instructions: e.target.value })} placeholder="e.g. The caller asks for a person, or wants to discuss a refund." className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                            </div>
                            {!String(nodeData.targetNumber || '').trim() && <p className="text-[11px] text-amber-700 dark:text-amber-300">Without a number this step is skipped on calls and the agent takes a callback request instead.</p>}
                          </div>
                        )}

                        {/* Press Digit */}
                        {selectedNode.type === 'pressDigit' && (
                          <div className="space-y-3">
                            <div className="flex items-start gap-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl p-4">
                              <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                              <div>
                                <p className="text-sm font-bold text-amber-800 dark:text-amber-300" style={{ fontFamily: "'Outfit', sans-serif" }}>
                                  Press Digit / DTMF is Coming Soon
                                </p>
                                <p className="text-xs font-medium text-amber-700 dark:text-amber-400 mt-1" style={{ fontFamily: "'Outfit', sans-serif" }}>
                                  This node type is currently disabled while our telephony network DTMF tone transmission integration is being finalized.
                                </p>
                              </div>
                            </div>
                            <div className="opacity-50 pointer-events-none space-y-2">
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">DTMF Key Digit (0-9, *, #)</label>
                              <input
                                disabled
                                type="text"
                                value={nodeData.digit || ''}
                                placeholder="e.g. 1"
                                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-mono cursor-not-allowed"
                              />
                            </div>
                          </div>
                        )}

                        {/* Logic Split */}
                        {(selectedNode.type === 'logicSplit' || selectedNode.type === 'conditionBranch') && (
                          <div className="space-y-2">
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block">Branching Variable</label>
                            <input
                              type="text"
                              value={nodeData.variable || ''}
                              onChange={(e) => updateSelectedNodeData({ variable: e.target.value })}
                              placeholder="e.g. user_intent or booking_requested"
                              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                            />
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block pt-2">Branches</label>
                            {edges.filter((e) => e.source === selectedNode.id).length === 0 ? (
                              <p className="text-[11px] text-slate-500">Connect this node to the next steps, then describe here when each one applies.</p>
                            ) : (
                              edges.filter((e) => e.source === selectedNode.id).map((e) => {
                                const target = nodes.find((n) => n.id === e.target);
                                return (
                                  <div key={e.id} className="min-w-0">
                                    <span className="block text-[11px] text-slate-500 mb-1 break-words">
                                      Go to “{String((target?.data as any)?.label || e.target)}” when the caller…
                                    </span>
                                    <input
                                      type="text"
                                      data-testid={`branch-label-${e.id}`}
                                      value={typeof e.label === 'string' ? e.label : ''}
                                      onChange={(ev) => {
                                        const value = ev.target.value;
                                        setEdges((eds) => eds.map((x) => (x.id === e.id ? { ...x, label: value } : x)));
                                      }}
                                      placeholder="e.g. wants to book an appointment"
                                      maxLength={200}
                                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                    />
                                  </div>
                                );
                              })
                            )}
                          </div>
                        )}

                        {/* Agent Transfer */}
                        {selectedNode.type === 'agentTransfer' && (
                          <div className="space-y-3">
                            <AgentTransferFields
                              targetAgentId={String(nodeData.targetAgentId || '')}
                              setTargetAgentId={(v) => updateSelectedNodeData({ targetAgentId: v })}
                              currentAgentId={initialAgent?.id}
                            />
                            <div>
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">When to hand over</label>
                              <textarea rows={2} value={String(nodeData.instructions || '')} onChange={(e) => updateSelectedNodeData({ instructions: e.target.value })} placeholder="e.g. The caller has a billing or payment question." className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                            </div>
                          </div>
                        )}

                        {/* WhatsApp message */}
                        {selectedNode.type === 'whatsapp' && (
                          <div className="space-y-3">
                            <WhatsAppFields
                              template={String(nodeData.templateName || '')}
                              setTemplate={(v) => updateSelectedNodeData({ templateName: v })}
                              language={String(nodeData.language || '')}
                              setLanguage={(v) => updateSelectedNodeData({ language: v })}
                              variables={Array.isArray(nodeData.variables) ? nodeData.variables : []}
                              setVariables={(v) => updateSelectedNodeData({ variables: v })}
                              legacyText={nodeData.smsMessage && !nodeData.templateName ? String(nodeData.smsMessage) : undefined}
                            />
                            <div>
                              <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">When to offer it</label>
                              <textarea rows={2} value={String(nodeData.instructions || '')} onChange={(e) => updateSelectedNodeData({ instructions: e.target.value })} placeholder="e.g. After the appointment is booked, offer the confirmation on WhatsApp." className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500" />
                            </div>
                          </div>
                        )}

                        {/* Extract Variable */}
                        {selectedNode.type === 'extractVariable' && (
                          <div>
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Slot Variable Key</label>
                            <input
                              type="text"
                              value={nodeData.variableKey || ''}
                              onChange={(e) => updateSelectedNodeData({ variableKey: e.target.value })}
                              placeholder="e.g. customer_date_of_birth"
                              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                            />
                          </div>
                        )}

                        {/* Code */}
                        {selectedNode.type === 'code' && (
                          <div>
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Inline Code Block</label>
                            <textarea
                              rows={4}
                              value={nodeData.codeSnippet || ''}
                              onChange={(e) => updateSelectedNodeData({ codeSnippet: e.target.value })}
                              placeholder="// return { next_node: 'node-3' }"
                              className="w-full px-3 py-2 bg-slate-900 text-green-400 border border-slate-800 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none font-mono"
                            />
                          </div>
                        )}

                        {/* MCP */}
                        {selectedNode.type === 'mcp' && (
                          <div>
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">MCP Server Endpoint</label>
                            <input
                              type="text"
                              value={nodeData.mcpServer || ''}
                              onChange={(e) => updateSelectedNodeData({ mcpServer: e.target.value })}
                              placeholder="mcp://server.yourdomain.com"
                              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                            />
                          </div>
                        )}

                        {/* Ending / EndCall */}
                        {(selectedNode.type === 'ending' || selectedNode.type === 'endCall') && (
                          <div>
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Goodbye Phrase</label>
                            <input
                              type="text"
                              value={nodeData.text || ''}
                              onChange={(e) => updateSelectedNodeData({ text: e.target.value })}
                              placeholder="Thank you for calling. Have a great day!"
                              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                            />
                          </div>
                        )}

                        {/* Note */}
                        {selectedNode.type === 'note' && (
                          <div>
                            <label className="font-semibold text-slate-600 dark:text-slate-400 block mb-1">Note Annotation Text</label>
                            <textarea
                              rows={3}
                              value={nodeData.noteText || ''}
                              onChange={(e) => updateSelectedNodeData({ noteText: e.target.value })}
                              placeholder="Annotation note for developers..."
                              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none font-mono"
                            />
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()
 : (
                  <div className="p-8 text-center text-slate-400">
                    Click any node on the canvas to inspect and edit its properties.
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
        </>)}
      </div>

      {/* ── Test Call Panel Overlay ─────────────────────────────────────── */}
      {isTestPanelOpen && (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md flex flex-col overflow-hidden border border-slate-200 dark:border-slate-700" style={{ maxHeight: '85vh' }}>
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <Mic className="w-4 h-4 text-indigo-500" />
                <span className="font-semibold text-sm text-slate-800 dark:text-slate-100">Test Call</span>
                <span className={`ml-1 text-[11px] font-bold px-2 py-0.5 rounded-full ${
                  testStatus === 'connecting' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400' :
                  testStatus === 'connected' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400' :
                  testStatus === 'error' ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-400' :
                  'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                }`}>
                  {testStatus === 'connecting' ? 'Connecting...' :
                   testStatus === 'connected' ? '● Live' :
                   testStatus === 'error' ? 'Error' : 'Ended'}
                </span>
              </div>
              <button
                onClick={() => { stopTestCall(); setIsTestPanelOpen(false); }}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 transition-colors"
                title="Close test panel"
                id="flow-test-close-btn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Error banner */}
            {testError && (
              <div className="mx-4 mt-3 px-3 py-2.5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-lg flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-500 flex-shrink-0 mt-0.5" />
                <span className="text-xs text-rose-700 dark:text-rose-400 font-medium">{testError}</span>
              </div>
            )}

            {/* Connecting spinner */}
            {testStatus === 'connecting' && (
              <div className="flex flex-col items-center justify-center py-10 gap-3">
                <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
                <p className="text-sm text-slate-500 dark:text-slate-400">Saving canvas and connecting to agent…</p>
              </div>
            )}

            {/* Transcript area */}
            {(testStatus === 'connected' || transcriptTurns.length > 0) && (
              <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 min-h-[200px]">
                {transcriptTurns.length === 0 && (
                  <p className="text-xs text-slate-400 dark:text-slate-500 text-center mt-6">
                    Speak now — the agent will greet you shortly…
                  </p>
                )}
                {transcriptTurns.map((turn, idx) => (
                  <div key={idx} className={`flex ${turn.speaker === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[80%] rounded-xl px-3.5 py-2.5 text-sm ${
                      turn.speaker === 'user'
                        ? 'bg-indigo-600 text-white rounded-br-sm'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-bl-sm'
                    }`}>
                      <p className="text-[11px] font-semibold mb-0.5 opacity-70">{turn.speaker === 'user' ? 'You' : 'Agent'}</p>
                      <p className="leading-relaxed">{turn.text}{!turn.finalized && <span className="opacity-50 ml-1">…</span>}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Footer controls */}
            <div className="px-4 py-4 border-t border-slate-200 dark:border-slate-800 flex justify-center">
              {testStatus === 'connected' ? (
                <button
                  onClick={() => { stopTestCall(); setIsTestPanelOpen(false); }}
                  className="px-5 py-2 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl transition-colors flex items-center gap-2"
                  id="flow-test-end-btn"
                >
                  <X className="w-4 h-4" /> End Test Call
                </button>
              ) : (
                <button
                  onClick={() => { stopTestCall(); setIsTestPanelOpen(false); }}
                  className="px-5 py-2 text-sm font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl transition-colors"
                >
                  Close
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

