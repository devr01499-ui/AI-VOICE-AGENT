import { useState } from "react";
import {
  Check, Copy, Terminal, Code2, Webhook,
  ExternalLink, Zap, Radio, Lock,
  Workflow, BookOpen} from "lucide-react";
import { API_BASE } from "../api";

type PlatformKey = "n8n" | "make" | "zapier" | "custom_rest" | "webhook_receiver" | "mcp";
type RestLang = "curl" | "node" | "python" | "go";

/**
 * Developer docs. Every example here must match the server exactly (owner request 2026-12-15):
 * URL = the live API (API_BASE, same as the app uses), body fields from routes/calls.ts
 * (agentId, phoneNumber, userData, maxDuration), webhook headers/events from utils/WebhookDispatcher.ts.
 * test:marketing-claims checks the key facts.
 */
export default function Docs() {
  const [activePlatform, setActivePlatform] = useState<PlatformKey>("n8n");
  const [activeRestLang, setActiveRestLang] = useState<RestLang>("curl");
  const [copiedSnippet, setCopiedSnippet] = useState<string | null>(null);

  const handleCopy = (code: string, id: string) => {
    navigator.clipboard.writeText(code);
    setCopiedSnippet(id);
    setTimeout(() => setCopiedSnippet(null), 2000);
  };

  const OUTBOUND_URL = `${API_BASE}/api/v2/calls/outbound`;

  // ── Code snippets (start a call) ────────────────────────────────────────────
  const n8nWorkflowJson = `{
  "nodes": [
    {
      "parameters": {
        "method": "POST",
        "url": "${OUTBOUND_URL}",
        "sendHeaders": true,
        "headerParameters": {
          "parameters": [
            {
              "name": "Authorization",
              "value": "=Bearer {{ $env.CLARITIY_API_KEY }}"
            }
          ]
        },
        "sendBody": true,
        "specifyBody": "json",
        "jsonBody": "={\\n  \\"agentId\\": \\"YOUR_AGENT_ID\\",\\n  \\"phoneNumber\\": \\"{{ $json.phoneNumber }}\\",\\n  \\"userData\\": {\\n    \\"customerName\\": \\"{{ $json.name }}\\",\\n    \\"orderId\\": \\"{{ $json.orderId }}\\"\\n  }\\n}",
        "options": {}
      },
      "name": "Claritiy Voice: start call",
      "type": "n8n-nodes-base.httpRequest",
      "typeVersion": 4.2,
      "position": [460, 300]
    }
  ],
  "connections": {}
}`;

  const makeConfigSnippet = `// Make: HTTP > "Make a request"
URL: ${OUTBOUND_URL}
Method: POST

Headers:
  Authorization: Bearer YOUR_CLARITIY_API_KEY

Body type: Raw
Content type: JSON (application/json)
Request content:
{
  "agentId": "YOUR_AGENT_ID",
  "phoneNumber": "{{1.customer_phone}}",
  "userData": {
    "customerName": "{{1.customer_name}}",
    "orderId": "{{1.order_id}}"
  }
}

Parse response: Yes`;

  const zapierConfigSnippet = `// Zapier action: Webhooks by Zapier > POST
URL: ${OUTBOUND_URL}
Payload Type: json

Data:
  agentId      YOUR_AGENT_ID
  phoneNumber  (map the phone field from your trigger)
  userData__customerName  (map the name field)
  userData__orderId       (map the order field)
  (Zapier turns "userData__customerName" into userData.customerName)

Headers:
  Authorization  Bearer YOUR_CLARITIY_API_KEY`;

  const restSnippets: Record<RestLang, string> = {
    curl: `curl -X POST ${OUTBOUND_URL} \\
  -H "Authorization: Bearer $CLARITIY_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "agentId": "YOUR_AGENT_ID",
    "phoneNumber": "+919876543210",
    "userData": {
      "customerName": "Rahul Sharma",
      "orderId": "ORD-9912"
    }
  }'`,
    node: `const response = await fetch('${OUTBOUND_URL}', {
  method: 'POST',
  headers: {
    'Authorization': \`Bearer \${process.env.CLARITIY_API_KEY}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    agentId: 'YOUR_AGENT_ID',
    phoneNumber: '+919876543210',
    userData: { customerName: 'Rahul Sharma', orderId: 'ORD-9912' },
  }),
});
const result = await response.json();
if (!response.ok) throw new Error(result.error || result.message);
console.log('Call started:', result.callId);`,
    python: `import os
import requests

resp = requests.post(
    "${OUTBOUND_URL}",
    json={
        "agentId": "YOUR_AGENT_ID",
        "phoneNumber": "+919876543210",
        "userData": {"customerName": "Rahul Sharma", "orderId": "ORD-9912"},
    },
    headers={"Authorization": f"Bearer {os.environ['CLARITIY_API_KEY']}"},
    timeout=30,
)
resp.raise_for_status()
print("Call started:", resp.json()["callId"])`,
    go: `package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
)

func main() {
	body, _ := json.Marshal(map[string]any{
		"agentId":     "YOUR_AGENT_ID",
		"phoneNumber": "+919876543210",
		"userData":    map[string]any{"customerName": "Rahul Sharma", "orderId": "ORD-9912"},
	})
	req, _ := http.NewRequest("POST", "${OUTBOUND_URL}", bytes.NewBuffer(body))
	req.Header.Set("Authorization", "Bearer "+os.Getenv("CLARITIY_API_KEY"))
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		panic(err)
	}
	defer resp.Body.Close()
	fmt.Println("HTTP status:", resp.Status)
}`
  };

  // ── Webhook receiver: matches utils/WebhookDispatcher.ts exactly ────────────
  const webhookReceiverSnippet = `// Node.js (Express): verify a Claritiy Voice webhook
import express from 'express';
import crypto from 'crypto';

const app = express();
// The secret you saved in the agent's Webhook Settings.
const SECRET = process.env.CLARITIY_WEBHOOK_SECRET;

// Keep the raw body: the signature is computed over the exact bytes sent.
app.post('/claritiy-webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const timestamp = req.get('X-Claritiy-Timestamp') || '';
  const signature = req.get('X-Claritiy-Signature-V2') || '';
  const expected = crypto
    .createHmac('sha256', SECRET)
    .update(\`\${timestamp}.\${req.body}\`)
    .digest('hex');

  const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300; // reject replays > 5 min old
  const valid = signature.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  if (!fresh || !valid) return res.sendStatus(401);

  const { event, data } = JSON.parse(req.body.toString('utf8'));
  switch (event) {
    case 'call_started':       // data.callId, data.agentId, data.phoneNumber, data.startedAt
      break;
    case 'call_ended':         // data.callId, data.status, data.durationSeconds, data.endReason
      break;
    case 'call_analyzed':      // data.callId, data.summary, data.sentiment, data.extractedFields, data.transcript
      break;
    case 'transcript_updated': // data.callId, data.speaker, data.text (one per turn)
      break;
  }
  res.sendStatus(200); // answer within 8 seconds
});

app.listen(4000);`;

  const webhookBodyJson = `{
  "event": "call_ended",
  "timestamp": "2026-12-15T10:30:00.000Z",
  "data": {
    "callId": "8f1c2e4a-...",
    "agentId": "3b9d7c10-...",
    "status": "completed",
    "endReason": "...",
    "durationSeconds": 74,
    "endedAt": "2026-12-15T10:30:00.000Z"
  }
}`;

  const responseJson = `{
  "success": true,
  "callId": "8f1c2e4a-...",
  "id": "8f1c2e4a-...",
  "data": {
    "id": "8f1c2e4a-...",
    "callId": "8f1c2e4a-...",
    "status": "queued",
    "phoneNumber": "+919876543210",
    "agentId": "YOUR_AGENT_ID",
    "createdAt": "2026-12-15T10:28:46.000Z"
  }
}`;

  return (
    <div className="pb-32 pt-28 text-[color:var(--pa-ink,#121212)] max-w-6xl mx-auto px-6 bg-[color:var(--pa-page,#E5E3DC)] min-h-screen font-sans">
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <section className="text-center space-y-4 mb-16">
        <span className="inline-flex items-center gap-2 px-3 py-1 rounded-[var(--pa-r-chip,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] text-[color:var(--pa-ink,#121212)] text-xs font-mono font-bold tracking-wider uppercase">
          <Terminal className="w-3.5 h-3.5 text-[color:var(--pa-ink,#121212)]" />
          DEVELOPER INTEGRATION HUB & REFERENCE
        </span>
        <h1 className="text-4xl md:text-5xl font-extrabold text-[color:var(--pa-ink,#121212)] tracking-tight">
          Connect Claritiy Voice To Any Platform
        </h1>
        <p className="text-[color:var(--pa-body,#262523)] text-base md:text-lg max-w-2xl mx-auto leading-relaxed">
          Start calls from n8n, Make, Zapier or your own code, send call results to any URL with webhooks, and give your agent live tools over MCP.
        </p>
        <div data-testid="docs-paid-plan-note" className="max-w-2xl mx-auto mt-4 flex items-start gap-2 text-left p-3 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] text-xs text-[color:var(--pa-body,#262523)]">
          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-[color:var(--pa-ink,#121212)]" />
          <span>
            API keys, webhooks and MCP connections work on <strong>paid plans only</strong>. They pause if your plan ends and start again when you buy a plan.
            Create a key in Dashboard &gt; Settings &gt; API Keys. Base URL: <code data-testid="docs-api-base">{API_BASE}</code>
          </span>
        </div>
      </section>

      {/* ── Platform Selection Tabs ───────────────────────────────────────── */}
      <div className="flex items-center gap-2 p-1.5 bg-[color:var(--pa-card2,#DFDCD4)] rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] mb-8 overflow-x-auto">
        {[
          { id: "n8n", label: "n8n Workflow Node", icon: Workflow },
          { id: "make", label: "Make (Integromat)", icon: Zap },
          { id: "zapier", label: "Zapier Webhooks", icon: ExternalLink },
          { id: "custom_rest", label: "Custom REST APIs", icon: Code2 },
          { id: "webhook_receiver", label: "Webhooks (call events)", icon: Webhook },
          { id: "mcp", label: "MCP tools", icon: Radio }
        ].map((tab) => {
          const TabIcon = tab.icon;
          const isActive = activePlatform === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActivePlatform(tab.id as PlatformKey)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-[var(--pa-r-btn,2px)] text-xs font-mono font-bold transition-colors whitespace-nowrap ${
                isActive 
                  ? "bg-[color:var(--pa-solid,#121212)] text-[color:var(--pa-on-solid,#fff)] shadow-none" 
                  : "text-[color:var(--pa-body,#262523)] hover:text-[color:var(--pa-ink,#121212)] hover:bg-[color:var(--pa-card3,#D5D2C9)]"
              }`}
            >
              <TabIcon className="w-4 h-4 text-current" />
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="space-y-12">
        {/* ── PLATFORM 1: n8n Integration ──────────────────────────────────── */}
        {activePlatform === "n8n" && (
          <div className="bg-[color:var(--pa-card,#EBE9E2)] rounded-[var(--pa-r-card,2px)] p-8 border border-[color:var(--pa-line,#CBC8BE)] space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-5">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="px-2.5 py-1 rounded-[var(--pa-r-chip,2px)] bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)] border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs font-bold">
                    n8n HTTP Node
                  </span>
                  <span className="font-mono text-sm font-bold text-[color:var(--pa-ink,#121212)]">
                    POST /api/v2/calls/outbound
                  </span>
                </div>
                <p className="text-xs text-[color:var(--pa-mute,#5E5D57)] mt-1 font-mono">
                  Copy this and paste it into your n8n canvas (Ctrl+V). It creates an HTTP Request node that starts a call.
                </p>
              </div>

              <button
                onClick={() => handleCopy(n8nWorkflowJson, "n8n")}
                className="px-3.5 py-2 rounded-[var(--pa-r-btn,2px)] bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] text-xs font-mono uppercase tracking-wider flex items-center gap-1.5 transition-colors self-start sm:self-auto"
              >
                {copiedSnippet === "n8n" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSnippet === "n8n" ? "Copied n8n Node" : "Copy n8n Node JSON"}</span>
              </button>
            </div>

            {/* Step-by-Step Instructions */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">STEP 1: METHOD & URL</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  Set Method to <strong>POST</strong> and URL to <code>{OUTBOUND_URL}</code>.
                </p>
              </div>
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">STEP 2: AUTHENTICATION</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  Add Header <code>Authorization</code> with value <code>Bearer</code> followed by your key (better: an n8n credential, or <code>{"{{ $env.CLARITIY_API_KEY }}"}</code> on self-hosted n8n).
                </p>
              </div>
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">STEP 3: BODY MAPPING</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  Put your agent's ID in <code>agentId</code>, map the number into <code>phoneNumber</code> and anything the agent should know into <code>userData</code>.
                </p>
              </div>
            </div>

            {/* Code Box */}
            <div className="bg-[color:var(--pa-panel,#121212)] rounded-[var(--pa-r-card,2px)] p-5 border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs text-[#DFDCD4] overflow-x-auto">
              <pre className="leading-relaxed">{n8nWorkflowJson}</pre>
            </div>
          </div>
        )}

        {/* ── PLATFORM 2: Make (Integromat) ────────────────────────────────── */}
        {activePlatform === "make" && (
          <div className="bg-[color:var(--pa-card,#EBE9E2)] rounded-[var(--pa-r-card,2px)] p-8 border border-[color:var(--pa-line,#CBC8BE)] space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-5">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="px-2.5 py-1 rounded-[var(--pa-r-chip,2px)] bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)] border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs font-bold">
                    Make (Integromat)
                  </span>
                  <span className="font-mono text-sm font-bold text-[color:var(--pa-ink,#121212)]">
                    HTTP Module Setup
                  </span>
                </div>
                <p className="text-xs text-[color:var(--pa-mute,#5E5D57)] mt-1 font-mono">
                  Add the HTTP "Make a request" module to your scenario with these fields.
                </p>
              </div>

              <button
                onClick={() => handleCopy(makeConfigSnippet, "make")}
                className="px-3.5 py-2 rounded-[var(--pa-r-btn,2px)] bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] text-xs font-mono uppercase tracking-wider flex items-center gap-1.5 transition-colors self-start sm:self-auto"
              >
                {copiedSnippet === "make" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSnippet === "make" ? "Copied Make Config" : "Copy Configuration"}</span>
              </button>
            </div>

            {/* Code Box */}
            <div className="bg-[color:var(--pa-panel,#121212)] rounded-[var(--pa-r-card,2px)] p-5 border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs text-[#DFDCD4] overflow-x-auto">
              <pre className="leading-relaxed">{makeConfigSnippet}</pre>
            </div>
          </div>
        )}

        {/* ── PLATFORM 3: Zapier Webhooks ─────────────────────────────────── */}
        {activePlatform === "zapier" && (
          <div className="bg-[color:var(--pa-card,#EBE9E2)] rounded-[var(--pa-r-card,2px)] p-8 border border-[color:var(--pa-line,#CBC8BE)] space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-5">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="px-2.5 py-1 rounded-[var(--pa-r-chip,2px)] bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)] border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs font-bold">
                    Zapier Action
                  </span>
                  <span className="font-mono text-sm font-bold text-[color:var(--pa-ink,#121212)]">
                    Webhooks by Zapier (POST)
                  </span>
                </div>
                <p className="text-xs text-[color:var(--pa-mute,#5E5D57)] mt-1 font-mono">
                  Add a "Webhooks by Zapier" action with the POST event and these fields.
                </p>
              </div>

              <button
                onClick={() => handleCopy(zapierConfigSnippet, "zapier")}
                className="px-3.5 py-2 rounded-[var(--pa-r-btn,2px)] bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] text-xs font-mono uppercase tracking-wider flex items-center gap-1.5 transition-colors self-start sm:self-auto"
              >
                {copiedSnippet === "zapier" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSnippet === "zapier" ? "Copied Zapier Config" : "Copy Configuration"}</span>
              </button>
            </div>

            {/* Code Box */}
            <div className="bg-[color:var(--pa-panel,#121212)] rounded-[var(--pa-r-card,2px)] p-5 border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs text-[#DFDCD4] overflow-x-auto">
              <pre className="leading-relaxed">{zapierConfigSnippet}</pre>
            </div>
          </div>
        )}

        {/* ── PLATFORM 4: Custom REST API (cURL / Node / Python / Go) ─────── */}
        {activePlatform === "custom_rest" && (
          <div className="bg-[color:var(--pa-card,#EBE9E2)] rounded-[var(--pa-r-card,2px)] p-8 border border-[color:var(--pa-line,#CBC8BE)] space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-5">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="px-2.5 py-1 rounded-[var(--pa-r-chip,2px)] bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)] border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs font-bold">
                    POST
                  </span>
                  <span className="font-mono text-sm font-bold text-[color:var(--pa-ink,#121212)]">
                    /api/v2/calls/outbound
                  </span>
                </div>
                <p className="text-xs text-[color:var(--pa-mute,#5E5D57)] mt-1 font-mono">
                  Start an outbound call. Required: <code>agentId</code> and <code>phoneNumber</code> (Indian mobile, e.g. +919876543210). Optional: <code>userData</code> (details the agent can use on the call) and <code>maxDuration</code> (seconds, 30 to 7200). Uses your plan's minutes.
                </p>
              </div>

              {/* Language Selector */}
              <div className="flex items-center gap-1 bg-[color:var(--pa-card2,#DFDCD4)] p-1 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)]">
                {(["curl", "node", "python", "go"] as const).map((lang) => (
                  <button
                    key={lang}
                    onClick={() => setActiveRestLang(lang)}
                    className={`px-3 py-1 rounded-[var(--pa-r-btn,2px)] text-xs font-mono font-bold transition-colors ${
                      activeRestLang === lang
                        ? "bg-[color:var(--pa-solid,#121212)] text-[color:var(--pa-on-solid,#fff)] shadow-none"
                        : "text-[color:var(--pa-mute,#5E5D57)] hover:text-[color:var(--pa-ink,#121212)]"
                    }`}
                  >
                    {lang === "curl" ? "cURL" : lang === "node" ? "Node.js" : lang === "python" ? "Python" : "Go"}
                  </button>
                ))}
              </div>
            </div>

            {/* Code Box with Copy Button */}
            <div className="relative bg-[color:var(--pa-panel,#121212)] rounded-[var(--pa-r-card,2px)] p-5 border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs text-[#DFDCD4] overflow-x-auto">
              <button
                onClick={() => handleCopy(restSnippets[activeRestLang], "rest")}
                className="absolute right-4 top-4 px-3 py-1.5 rounded-[var(--pa-r-btn,2px)] bg-[#262523] hover:bg-black text-[#DFDCD4] text-xs font-mono transition-colors flex items-center gap-1.5 border border-[color:var(--pa-line2,#5E5D57)]"
              >
                {copiedSnippet === "rest" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSnippet === "rest" ? "Copied" : "Copy"}</span>
              </button>
              <pre className="leading-relaxed">{restSnippets[activeRestLang]}</pre>
            </div>

            {/* Success Response */}
            <div className="space-y-2">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">
                SUCCESS RESPONSE (201 CREATED)
              </span>
              <div className="bg-[color:var(--pa-panel,#121212)] rounded-[var(--pa-r-card,2px)] p-4 border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs text-[#DFDCD4] overflow-x-auto">
                <pre className="leading-relaxed">{responseJson}</pre>
              </div>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">
                Follow the call with <code>GET /api/v2/calls/{"{callId}"}</code> (same key), or get its result pushed to you with a webhook.
              </p>
            </div>
          </div>
        )}

        {/* ── PLATFORM 5: Webhook Signature Verification Receiver ─────────── */}
        {activePlatform === "webhook_receiver" && (
          <div className="bg-[color:var(--pa-card,#EBE9E2)] rounded-[var(--pa-r-card,2px)] p-8 border border-[color:var(--pa-line,#CBC8BE)] space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[color:var(--pa-line,#CBC8BE)] pb-5">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="px-2.5 py-1 rounded-[var(--pa-r-chip,2px)] bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)] border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs font-bold">
                    WEBHOOK RECEIVER
                  </span>
                  <span className="font-mono text-sm font-bold text-[color:var(--pa-ink,#121212)]">
                    Call events to n8n, Zapier, Make or your server
                  </span>
                </div>
                <p className="text-xs text-[color:var(--pa-mute,#5E5D57)] mt-1 font-mono">
                  Events: <code>call_started</code>, <code>call_ended</code>, <code>call_analyzed</code> (summary and extracted data), <code>transcript_updated</code>.
                </p>
              </div>

              <button
                onClick={() => handleCopy(webhookReceiverSnippet, "wh")}
                className="px-3.5 py-2 rounded-[var(--pa-r-btn,2px)] bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] text-xs font-mono uppercase tracking-wider flex items-center gap-1.5 transition-colors self-start sm:self-auto"
              >
                {copiedSnippet === "wh" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSnippet === "wh" ? "Copied Server Code" : "Copy Express Server"}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">STEP 1: GET A URL</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  n8n: a <strong>Webhook</strong> node (POST, production URL). Zapier: <strong>Webhooks by Zapier &gt; Catch Hook</strong>. Make: <strong>Webhooks &gt; Custom webhook</strong>. Or your own HTTPS endpoint.
                </p>
              </div>
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">STEP 2: ADD IT TO THE AGENT</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  Dashboard &gt; Agents &gt; open the agent &gt; <strong>Webhook Settings</strong>: paste the URL, pick the events, optionally set a secret. Save.
                </p>
              </div>
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">STEP 3: CHECK THE SIGNATURE</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  With a secret set, each request carries <code>X-Claritiy-Timestamp</code> and <code>X-Claritiy-Signature-V2</code> = HMAC-SHA256(secret, timestamp + "." + body), hex. Answer 2xx within 8 s; on a timeout, network error, 5xx or 429 we try again (3 attempts in total).
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">EXAMPLE BODY (POST, JSON)</span>
              <div className="bg-[color:var(--pa-panel,#121212)] rounded-[var(--pa-r-card,2px)] p-4 border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs text-[#DFDCD4] overflow-x-auto">
                <pre className="leading-relaxed">{webhookBodyJson}</pre>
              </div>
            </div>

            {/* Code Box */}
            <div className="bg-[color:var(--pa-panel,#121212)] rounded-[var(--pa-r-card,2px)] p-5 border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs text-[#DFDCD4] overflow-x-auto">
              <pre className="leading-relaxed">{webhookReceiverSnippet}</pre>
            </div>
          </div>
        )}

        {/* ── PLATFORM 6: MCP tools ───────────────────────────────────────── */}
        {activePlatform === "mcp" && (
          <div data-testid="docs-mcp" className="bg-[color:var(--pa-card,#EBE9E2)] rounded-[var(--pa-r-card,2px)] p-8 border border-[color:var(--pa-line,#CBC8BE)] space-y-6">
            <div className="border-b border-[color:var(--pa-line,#CBC8BE)] pb-5">
              <div className="flex items-center gap-2.5">
                <span className="px-2.5 py-1 rounded-[var(--pa-r-chip,2px)] bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)] border border-[color:var(--pa-line,#CBC8BE)] font-mono text-xs font-bold">
                  MCP
                </span>
                <span className="font-mono text-sm font-bold text-[color:var(--pa-ink,#121212)]">
                  Give your agent live tools during a call
                </span>
              </div>
              <p className="text-xs text-[color:var(--pa-mute,#5E5D57)] mt-1 font-mono">
                Your agent can call tools on any Model Context Protocol server (Streamable HTTP or SSE) while it talks, for example to look up an order or book a slot.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">n8n</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  Add an <strong>MCP Server Trigger</strong> node, connect your tools to it, activate the workflow and copy its production URL. If you set Bearer authentication, copy that token too.
                </p>
              </div>
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">ZAPIER</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  Create a server in <strong>Zapier MCP</strong>, add the actions the agent may use, and copy the server URL it gives you, plus the token if Zapier shows one. Keep both secret.
                </p>
              </div>
              <div className="bg-[color:var(--pa-card2,#DFDCD4)] p-4 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider block">ADD TO THE AGENT</span>
                <p className="text-xs text-[color:var(--pa-body,#262523)]">
                  Agents &gt; open the agent &gt; <strong>MCPs</strong> &gt; Add MCP Server Endpoint: paste the URL, pick <strong>HTTP</strong> (or <strong>SSE</strong> for an address ending in /sse), add the token if any, save. Up to 5 servers per agent. Try it in a browser test call.
                </p>
              </div>
            </div>
            <p className="text-xs text-[color:var(--pa-body,#262523)]">
              Addresses must be public HTTPS; private and internal network addresses are refused. Keep tools quick: a tool call has 10 seconds, and the caller waits while it runs.
            </p>
          </div>
        )}

        {/* ── Status Codes Matrix ────────────────────────────────────────── */}
        <div className="bg-[color:var(--pa-card,#EBE9E2)] rounded-[var(--pa-r-card,2px)] p-8 border border-[color:var(--pa-line,#CBC8BE)] space-y-4">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-[color:var(--pa-ink,#121212)]" />
            <h3 className="text-base font-bold text-[color:var(--pa-ink,#121212)] font-mono uppercase tracking-wider">
              HTTP STATUS CODE & ERROR SPECIFICATION
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
            <div className="p-4 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] block">201 CREATED</span>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">The call was accepted and is being placed. Use callId to follow it.</p>
            </div>
            <div className="p-4 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] block">400 BAD REQUEST</span>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">phoneNumber or agentId is missing or not valid.</p>
            </div>
            <div className="p-4 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] block">401 UNAUTHORIZED</span>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">Missing, wrong or revoked API key in the Authorization: Bearer header.</p>
            </div>
            <div className="p-4 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] block">402 PAYMENT REQUIRED</span>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">No call minutes left. Buy a plan to continue.</p>
            </div>
            <div className="p-4 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] block">403 FORBIDDEN</span>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">No active paid plan (code PAID_PLAN_REQUIRED), or the account is restricted or suspended.</p>
            </div>
            <div className="p-4 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] block">404 NOT FOUND</span>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">No agent with that ID in your workspace.</p>
            </div>
            <div className="p-4 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] block">429 TOO MANY REQUESTS</span>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">Rate limit: 30 new calls per 15 minutes per account, 300 API requests per 15 minutes.</p>
            </div>
            <div className="p-4 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] space-y-1">
              <span className="text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] block">5XX</span>
              <p className="text-xs text-[color:var(--pa-body,#262523)]">Temporary problem on our side. Wait a few seconds and retry once.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
