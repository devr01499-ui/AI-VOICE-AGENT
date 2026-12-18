import { useState, useEffect } from "react";
import {
  Building2, Landmark, ShoppingBag, Home as HomeIcon, ShieldCheck,
  Truck, Headphones, Code, ArrowRight, CheckCircle2, Play, Pause,
  Terminal, Code2, Copy, Check,
  Workflow, GitBranch, MessageSquare, 
  Zap} from "lucide-react";
import USE_CASES_FILE from "../data/useCases.json";
import SEO_PAGES_FILE from "../data/seoPages.json";

// Each industry URL has its own H1, the same one the crawler HTML carries (data/seoPages.json).
const INDUSTRY_SEO = SEO_PAGES_FILE.pages as Record<string, { h1: string } | undefined>;

type Page = any;

interface UseCasesProps {
  setPage: (p: Page, extraId?: string) => void;
  initialIndustryId?: string | null;
}

interface WiremapNode {
  id: string;
  stage: string;
  label: string;
  desc: string;
  latency: string;
  protocol: string;
  accent: string;
}

interface SubTopic {
  id: string;
  title: string;
  badge: string;
  problem: string;
  solution: string;
  metrics: string;
  templateId: string;
  templateName: string;
  templateCategory: string;
  dialogue: { speaker: string; text: string; time: string }[];
}

interface IndustryTopic {
  id: string;
  label: string;
  icon: any;
  visual: string;
  badge: string;
  accent: string;
  bgLight: string;
  headline: string;
  subhead: string;
  heroStat: { value: string; label: string };
  stats: { value: string; label: string }[];
  wiremap: WiremapNode[];
  subTopics: SubTopic[];
  jsonPayload: string;
}

// Industry walkthroughs. Every statement describes what the product does today; there are no outcome
// figures because none have been measured (docs/COMPLIANCE_NOTES.md, "Marketing claims"). The text lives in
// data/useCases.json so the crawler HTML (scripts/prerender-seo.js) carries exactly the same words.
const ICONS: Record<string, any> = { Building2, Landmark, ShoppingBag, HomeIcon, ShieldCheck, Truck, Headphones, Code };
const USE_CASE_TOPICS: IndustryTopic[] = USE_CASES_FILE.topics.map((t) => ({ ...t, icon: ICONS[t.icon] }));

export default function UseCases({ setPage, initialIndustryId }: UseCasesProps) {
  const [selectedIndustryId, setSelectedIndustryId] = useState<string>(() => {
    return initialIndustryId || "healthcare";
  });

  const [activeNodeIndex, setActiveNodeIndex] = useState<number>(0);
  const [copiedPayload, setCopiedPayload] = useState(false);
  const [playingDialogueSubTopic, setPlayingDialogueSubTopic] = useState<string | null>(null);

  const currentTopic = USE_CASE_TOPICS.find(t => t.id === selectedIndustryId) || USE_CASE_TOPICS[0];

  useEffect(() => {
    if (initialIndustryId) {
      setSelectedIndustryId(initialIndustryId);
    }
  }, [initialIndustryId]);

  const handleCopyJson = () => {
    navigator.clipboard.writeText(currentTopic.jsonPayload);
    setCopiedPayload(true);
    setTimeout(() => setCopiedPayload(false), 2000);
  };

  const handleLaunchDashboardTemplate = (templateId: string) => {
    // Navigate directly into dashboard
    setPage("dashboard");
  };

  return (
    <div className="pb-36 pt-28 bg-[color:var(--pa-page,#E5E3DC)] min-h-screen text-[color:var(--pa-ink,#121212)] relative font-sans">
      
      {/* ── Top Vertical Navigation Bar ──────────────────────────────────── */}
      <section className="px-6 max-w-7xl mx-auto relative z-10 mb-12">
        <div className="hatched-strip h-10 w-full mb-8" />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-6">
          <div>
            <span className="text-[11px] font-mono font-bold uppercase tracking-widest text-[color:var(--pa-ink,#121212)] flex items-center gap-1.5 mb-1">
              <Workflow className="w-3.5 h-3.5 text-[color:var(--pa-ink,#121212)]" />
              AI CALLING BY INDUSTRY
            </span>
            <h1 className="text-3xl md:text-5xl font-normal md:font-medium text-[color:var(--pa-ink,#121212)] tracking-tight font-sans">
              {(initialIndustryId && INDUSTRY_SEO[`use-cases/${currentTopic.id}`]?.h1) || "Production Use Case Blueprints"}
            </h1>
          </div>

          <button
            onClick={() => setPage("solutions")}
            className="self-start md:self-auto text-xs font-mono text-[color:var(--pa-body,#262523)] hover:text-[color:var(--pa-ink,#121212)] flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span>← Back to All Solutions</span>
          </button>
        </div>

        {/* Industry Selector Tabs */}
        <div className="flex items-center gap-2 pt-6 overflow-x-auto pb-2">
          {USE_CASE_TOPICS.map((topic) => {
            const isSelected = topic.id === currentTopic.id;
            return (
              // A real link so search engines can follow it; a click stays inside the app.
              <a
                key={topic.id}
                href={`/use-cases/${topic.id}`}
                aria-current={isSelected ? "page" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  setSelectedIndustryId(topic.id);
                  setActiveNodeIndex(0);
                  setPlayingDialogueSubTopic(null);
                  // A real navigation: the URL and canonical follow the industry shown (audit #131).
                  setPage("use-cases", topic.id);
                }}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-[var(--pa-r-btn,2px)] text-xs font-mono uppercase tracking-wider transition-all whitespace-nowrap cursor-pointer ${
                  isSelected
                    ? "bg-[color:var(--pa-solid,#121212)] text-[color:var(--pa-on-solid,#fff)] border border-[color:var(--pa-inkline,#121212)]"
                    : "bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] text-[color:var(--pa-ink,#121212)] hover:bg-[color:var(--pa-card2,#DFDCD4)]"
                }`}
              >
                <span>{topic.visual}</span>
                <span>{topic.label}</span>
              </a>
            );
          })}
        </div>
      </section>

      {/* ── Topic Hero Section ───────────────────────────────────────────── */}
      <section className="px-6 max-w-7xl mx-auto relative z-10 mb-16">
        <div className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-8 md:p-12 relative overflow-hidden">
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-8 items-center">
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 rounded-[1px] text-xs font-mono uppercase tracking-wider border inline-flex items-center gap-1.5 bg-[color:var(--pa-card2,#DFDCD4)] border-[color:var(--pa-line,#CBC8BE)] text-[color:var(--pa-ink,#121212)]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {currentTopic.badge}
                </span>
                <span className="text-xs font-mono text-[color:var(--pa-body,#262523)]">
                  TOPIC SPECIFICATION
                </span>
              </div>

              <h2 className="text-2xl md:text-4xl font-medium text-[color:var(--pa-ink,#121212)] leading-tight font-sans tracking-tight">
                {currentTopic.headline}
              </h2>

              <p className="text-[color:var(--pa-body,#262523)] text-sm md:text-base leading-relaxed max-w-3xl font-sans">
                {currentTopic.subhead}
              </p>
            </div>

            {/* Quick Metrics Card */}
            <div className="bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-6 space-y-4">
              <span className="text-[10px] font-mono text-[color:var(--pa-body,#262523)] uppercase tracking-widest block">
                AT A GLANCE
              </span>
              <div className="space-y-1">
                <span className="text-4xl font-bold font-mono text-[color:var(--pa-ink,#121212)]">
                  {currentTopic.heroStat.value}
                </span>
                <p className="text-xs font-mono text-[color:var(--pa-body,#262523)]">
                  {currentTopic.heroStat.label}
                </p>
              </div>

              <div className="pt-3 border-t border-[color:var(--pa-line,#CBC8BE)] space-y-2">
                {currentTopic.stats.map((st, i) => (
                  <div key={i} className="flex items-center justify-between text-xs">
                    <span className="text-[color:var(--pa-body,#262523)] font-mono">{st.label}</span>
                    <span className="font-mono font-bold text-[color:var(--pa-ink,#121212)]">{st.value}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Interactive Architecture Wiremap ─────────────────────────────── */}
      <section className="px-6 max-w-7xl mx-auto relative z-10 mb-16 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-4">
          <div className="space-y-1">
            <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-wider flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5" />
              SYSTEM WIREMAP & FLOWGRAPH
            </span>
            <h2 className="text-2xl md:text-3xl font-medium text-[color:var(--pa-ink,#121212)] font-sans tracking-tight">
              How the Call Flows, Stage by Stage
            </h2>
            <p className="text-xs text-[color:var(--pa-body,#262523)] font-sans max-w-2xl">
              Inspect each stage of the audio pipeline from network ingress to conversational reasoning and enterprise database mutation.
            </p>
          </div>

          <div className="flex items-center gap-2 text-xs font-mono text-[color:var(--pa-ink,#121212)] bg-[color:var(--pa-card2,#DFDCD4)] px-3.5 py-1.5 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)]">
            <span className="w-2 h-2 rounded-full bg-[color:var(--pa-panel,#121212)] animate-pulse" />
            <span>Real-time replies</span>
          </div>
        </div>

        {/* Visual Wiremap Flowchart */}
        <div className="bg-[color:var(--pa-card,#EBE9E2)] text-[color:var(--pa-ink,#121212)] rounded-[var(--pa-r-card,2px)] p-6 md:p-8 border border-[color:var(--pa-line,#CBC8BE)] space-y-6 relative overflow-hidden">
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3 relative">
            {currentTopic.wiremap.map((node, idx) => {
              const isSelected = activeNodeIndex === idx;
              return (
                <div
                  key={node.id}
                  onClick={() => setActiveNodeIndex(idx)}
                  className={`p-4 rounded-[var(--pa-r-card,2px)] border transition-all cursor-pointer relative flex flex-col justify-between ${
                    isSelected 
                      ? "bg-[color:var(--pa-card2,#DFDCD4)] border-2 border-[color:var(--pa-inkline,#121212)] shadow-sm" 
                      : "bg-[color:var(--pa-card2,#DFDCD4)] border-[color:var(--pa-line,#CBC8BE)] hover:border-[color:var(--pa-line2,#9C998F)]"
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono uppercase text-[color:var(--pa-body,#262523)]">
                        {node.stage}
                      </span>
                      <span className="text-[10px] font-mono text-[color:var(--pa-ink,#121212)] bg-[color:var(--pa-card,#EBE9E2)] px-1.5 py-0.5 rounded-[1px] border border-[color:var(--pa-line,#CBC8BE)]">
                        {node.latency}
                      </span>
                    </div>

                    <h4 className="text-xs md:text-sm font-medium text-[color:var(--pa-ink,#121212)] leading-tight font-sans">
                      {node.label}
                    </h4>

                    <p className="text-[11px] text-[color:var(--pa-body,#262523)] leading-relaxed font-sans">
                      {node.desc}
                    </p>
                  </div>

                  <div className="pt-3 mt-3 border-t border-[color:var(--pa-line,#CBC8BE)]">
                    <span className="text-[10px] font-mono text-[color:var(--pa-body,#262523)] block truncate">
                      {node.protocol}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Active Node Telemetry Inspector */}
          {currentTopic.wiremap[activeNodeIndex] && (
            <div className="bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-4 md:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-[color:var(--pa-ink,#121212)]" />
                  <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase">
                    STAGE: {currentTopic.wiremap[activeNodeIndex].label}
                  </span>
                </div>
                <p className="text-xs text-[color:var(--pa-body,#262523)] font-sans">
                  {currentTopic.wiremap[activeNodeIndex].desc} Connects through: <code>{currentTopic.wiremap[activeNodeIndex].protocol}</code>.
                </p>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] bg-[color:var(--pa-card,#EBE9E2)] px-3 py-1.5 rounded-[var(--pa-r-chip,2px)] border border-[color:var(--pa-line,#CBC8BE)]">
                  When: {currentTopic.wiremap[activeNodeIndex].latency}
                </span>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ── 4 Dedicated Sub-Topic Cards with Dashboard Template Connectors ── */}
      <section className="px-6 max-w-7xl mx-auto relative z-10 mb-16 space-y-8">
        <div className="space-y-2">
          <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-wider">
            | DEEP-DIVE IMPLEMENTATION MODULES
          </span>
          <h2 className="text-2xl md:text-3xl font-medium text-[color:var(--pa-ink,#121212)] font-sans tracking-tight">
            Specific Topic Modules & Connected Dashboard Templates
          </h2>
          <p className="text-xs md:text-sm text-[color:var(--pa-body,#262523)] font-sans max-w-3xl">
            Each sub-topic is paired with a pre-configured production template from the Claritiy Agent Studio. Click to deploy directly into your account.
          </p>
        </div>

        <div className="space-y-6">
          {currentTopic.subTopics.map((sub, index) => {
            const isPlaying = playingDialogueSubTopic === sub.id;

            return (
              <div 
                key={sub.id}
                className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-6 md:p-8 space-y-6 hover:border-[color:var(--pa-line2,#9C998F)] transition-colors"
              >
                {/* Header & Sub-Topic Title */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-5">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-[1px] bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)] border border-[color:var(--pa-line,#CBC8BE)] uppercase">
                        {sub.badge}
                      </span>
                      <span className="text-xs font-mono text-[color:var(--pa-body,#262523)]">
                        MODULE 0{index + 1}
                      </span>
                    </div>

                    <h3 className="text-xl md:text-2xl font-medium text-[color:var(--pa-ink,#121212)] font-sans tracking-tight">
                      {sub.title}
                    </h3>
                  </div>

                  {/* Connected Dashboard Template Pill with 1-Click Action */}
                  <div className="bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-3 sm:p-4 flex items-center justify-between gap-4 self-start lg:self-auto">
                    <div>
                      <span className="text-[10px] font-mono text-[color:var(--pa-body,#262523)] uppercase block">
                        CONNECTED AGENT TEMPLATE
                      </span>
                      <span className="text-xs font-medium text-[color:var(--pa-ink,#121212)] block font-mono">
                        {sub.templateId}: {sub.templateName}
                      </span>
                    </div>

                    <button
                      onClick={() => handleLaunchDashboardTemplate(sub.templateId)}
                      className="px-3.5 py-2 rounded-[var(--pa-r-btn,2px)] bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] font-mono text-xs uppercase tracking-wider transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer font-medium"
                      title="Open and deploy this agent template inside the studio"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>Launch In Studio</span>
                    </button>
                  </div>
                </div>

                {/* Problem vs Claritiy AI Solution Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-5 space-y-2">
                    <span className="text-[10px] font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block font-medium">
                      LEGACY OPERATIONAL BOTTLENECK
                    </span>
                    <p className="text-xs md:text-sm text-[color:var(--pa-body,#262523)] leading-relaxed font-sans">
                      {sub.problem}
                    </p>
                  </div>

                  <div className="bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-5 space-y-2">
                    <span className="text-[10px] font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block font-medium">
                      HOW CLARITIY VOICE HANDLES IT
                    </span>
                    <p className="text-xs md:text-sm text-[color:var(--pa-body,#262523)] leading-relaxed font-sans">
                      {sub.solution}
                    </p>
                  </div>
                </div>

                {/* Impact Metric Bar */}
                <div className="bg-[color:var(--pa-card2,#DFDCD4)] rounded-[var(--pa-r-card,2px)] p-3.5 border border-[color:var(--pa-line,#CBC8BE)] flex items-center gap-2 text-xs font-mono text-[color:var(--pa-ink,#121212)]">
                  <CheckCircle2 className="w-4 h-4 text-[color:var(--pa-ink,#121212)] flex-shrink-0" />
                  <span>{sub.metrics}</span>
                </div>

                {/* Verbatim Production Call Dialogue Simulation */}
                <div className="space-y-3 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase flex items-center gap-1.5 font-medium">
                      <MessageSquare className="w-3.5 h-3.5 text-[color:var(--pa-ink,#121212)]" />
                      EXAMPLE CONVERSATION ({sub.dialogue.length} TURNS)
                    </span>

                    <button
                      onClick={() => setPlayingDialogueSubTopic(isPlaying ? null : sub.id)}
                      className="px-3 py-1.5 rounded-[var(--pa-r-btn,2px)] text-xs font-mono uppercase tracking-wider flex items-center gap-1.5 transition-colors cursor-pointer bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] text-[color:var(--pa-ink,#121212)] hover:bg-[color:var(--pa-card3,#D5D1C7)]"
                    >
                      {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      <span>{isPlaying ? "Pause Simulation" : "Play Dialogue"}</span>
                    </button>
                  </div>

                  <div className="bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-4 md:p-5 space-y-2.5">
                    {sub.dialogue.map((turn, tIdx) => {
                      const isAi = turn.speaker.includes("AI") || turn.speaker.includes("Claritiy");
                      return (
                        <div 
                          key={tIdx}
                          className={`p-3 rounded-[var(--pa-r-card,2px)] border flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
                            isAi 
                              ? "bg-[color:var(--pa-card,#EBE9E2)] border-[color:var(--pa-line,#CBC8BE)] text-[color:var(--pa-ink,#121212)]" 
                              : "bg-[color:var(--pa-page,#E5E3DC)] border-[color:var(--pa-line,#CBC8BE)] text-[color:var(--pa-ink,#121212)]"
                          }`}
                        >
                          <div className="space-y-1">
                            <span className="text-[10px] font-mono font-bold uppercase tracking-wider block text-[color:var(--pa-ink,#121212)]">
                              {turn.speaker}
                            </span>
                            <p className="text-xs md:text-sm font-sans leading-relaxed">
                              "{turn.text}"
                            </p>
                          </div>
                          <span className="text-[10px] font-mono text-[color:var(--pa-body,#262523)] self-end sm:self-auto flex-shrink-0">
                            {turn.time}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* ── Enterprise JSON Schema Specification ─────────────────────────── */}
      <section className="px-6 max-w-7xl mx-auto relative z-10 mb-16 space-y-4">
        <div className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-6 md:p-8 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-4">
            <div>
              <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase flex items-center gap-1.5 font-medium">
                <Code2 className="w-3.5 h-3.5 text-[color:var(--pa-ink,#121212)]" />
                ENTERPRISE WEBHOOK PAYLOAD SPECIFICATION
              </span>
              <h3 className="text-lg md:text-xl font-medium text-[color:var(--pa-ink,#121212)] mt-1 font-sans tracking-tight">
                Production JSON Output Schema ({currentTopic.label})
              </h3>
            </div>

            <button
              onClick={handleCopyJson}
              className="px-3.5 py-2 rounded-[var(--pa-r-btn,2px)] bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] font-mono text-xs uppercase tracking-wider transition-colors flex items-center gap-1.5 self-start sm:self-auto cursor-pointer font-medium"
            >
              {copiedPayload ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedPayload ? "Copied Schema" : "Copy JSON Payload"}</span>
            </button>
          </div>

          <div className="bg-[color:var(--pa-card2,#DFDCD4)] rounded-[var(--pa-r-card,2px)] p-4 border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs text-[color:var(--pa-ink,#121212)] overflow-x-auto">
            <pre className="leading-relaxed">{currentTopic.jsonPayload}</pre>
          </div>
        </div>
      </section>

      {/* ── Bottom Call To Action ────────────────────────────────────────── */}
      <section className="px-6 max-w-7xl mx-auto relative z-10">
        <div className="bg-[color:var(--pa-card,#EBE9E2)] text-[color:var(--pa-ink,#121212)] rounded-[var(--pa-r-card,2px)] p-8 md:p-12 border border-[color:var(--pa-line,#CBC8BE)] flex flex-col md:flex-row md:items-center justify-between gap-8">
          <div className="space-y-3 max-w-2xl">
            <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-widest block font-medium">
              | READY TO LAUNCH YOUR VOICE AGENT?
            </span>
            <h2 className="text-2xl md:text-4xl font-normal md:font-medium text-[color:var(--pa-ink,#121212)] leading-tight font-sans tracking-tight">
              Deploy {currentTopic.label} Templates in Under 5 Minutes
            </h2>
            <p className="text-[color:var(--pa-body,#262523)] text-xs md:text-sm font-sans leading-relaxed">
              Connect your telephony numbers, adjust the conversational prompt guardrails, and begin placing live pilot calls today.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-3">
            <button
              onClick={() => setPage("dashboard")}
              className="w-full sm:w-auto px-6 py-3.5 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] font-mono text-xs uppercase tracking-wider transition-colors flex items-center justify-center gap-2 cursor-pointer font-medium"
            >
              <span>Open Agent Studio</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              onClick={() => setPage("contact")}
              className="w-full sm:w-auto px-6 py-3.5 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] hover:bg-[color:var(--pa-card3,#D5D1C7)] text-[color:var(--pa-ink,#121212)] font-mono text-xs uppercase tracking-wider transition-colors flex items-center justify-center gap-2 border border-[color:var(--pa-line,#CBC8BE)] cursor-pointer font-medium"
            >
              <span>Talk to Solution Architect</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
