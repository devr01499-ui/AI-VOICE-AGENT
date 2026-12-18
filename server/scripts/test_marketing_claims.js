require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Marketing accuracy (CLAUDE.md §8 launch gate). The public site, SEO pages and llms.txt must not
 * advertise capabilities or prices the product does not have. Each pattern below was a claim the
 * code proved false and was corrected; this test keeps it from coming back.
 *  - Phase 14: transport, retention, DND, HIPAA, SIP/BYO carrier, fictional endpoints…
 *  - Audit #133 #137 #138 (batch 11): no free sandbox (live calls need a plan), no zero-lag/zero-latency,
 *    no SIP claims, no bi-directional CRM sync, no internal model ids, no certification-sounding
 *    Voice AI Index titles; the index article and page titles come from shared JSON files.
 *  - Audit #111-#113, #115, #119: prices are the Billing-page plans only (lib/plans.ts must equal the
 *    server's PLAN_CONFIG); no per-minute/pay-as-you-go/overage/monthly pricing; 7 languages, not 70+.
 * Not checked here (owner / lawyer decisions, see docs/COMPLIANCE_NOTES.md): business-outcome
 * percentages, customer counts, MSME/DPDP statements, and the legal pages (Terms, Privacy).
 * Run: npm run test:marketing-claims   (part of npm run test:security)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../../Frontend');
const EXCLUDED = new Set(['Terms.tsx', 'Privacy.tsx', 'voiceAiTopics.ts']); // legal text; educational topic titles
const files = [path.join(root, 'scripts/prerender-seo.js'), path.join(root, 'index.html'), path.join(root, 'public/llms.txt')];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !EXCLUDED.has(e.name)) files.push(p);
  }
})(path.join(root, 'src'));

const FALSE_CLAIMS = [
  ['SRTP / zero-copy audio transport (audio runs over a TLS WebSocket)', /\bSRTP\b|zero-copy/i],
  ['zero audio retention (calls can be recorded and are kept until the retention period ends)', /zero[- ]audio[- ]retention|zero-retention|zero-persistence/i],
  ['national DND/NCPR registry checks (not implemented; customers must scrub lists)', /(DNC|NDNC|Do Not Call)\)?\s+regist(er|ry) filters|against National Do Not Call|honors National Do Not Call/i],
  ['10,000+ concurrent calls (plan and platform caps apply)', /10,000\+\s+concurrent/i],
  ['HIPAA compliance (no HIPAA programme or BAA)', /HIPAA[- ](compliant|aligned)/i],
  ['FHIR / HNSW (not implemented)', /\bFHIR\b|\bHNSW\b/],
  ['bring-your-own SIP trunk / Twilio / Exotel (not supported)', /bring your (existing )?(SIP|Twilio)|route your existing SIP|connect existing enterprise SIP/i],
  ['TLS 1.3 everywhere (TLS version depends on each hop; PSTN leg is not ours)', /TLS 1\.3/],
  ['fictional API endpoints on the Solutions page', /\/api\/v2\/(crm|edu|finance|insurance|integrations\/shopify)\//],
  ['unmeasured timings in API samples', /"(execution_ms|latency_ms)"\s*:/],
  ['native bi-directional CRM sync (webhooks and custom tools only)', /Bi-directional sync with Salesforce/i],
  // Pricing: only one-time minute plans are sold.
  ['a ₹3.99/min (or any flat per-minute) price', /₹\s?3\.99|Flat Rate Pricing|Pay-As-You-Go from|rate_per_minute/i],
  ['plan prices that never existed (₹1,799 / 2,999 / 9,999 / 29,999)', /₹\s?(1,799|2,999|9,999|29,999)\b/],
  ['overage rates (no overage billing exists)', /min overage|\/min after\)/i],
  ['plans sold per month (they are one-time packs)', /₹(3,799|10,799|30,799)\s*\/\s*mo|> \/ month<\/span>/],
  // Languages: the editor offers 7 languages + automatic detection.
  ['70+ / 60+ languages or dialects', /\b[67]0\+\s*(regional |Indian |global )?(languages|dialects)/i],
  ['unmeasured latency', /Sub-?180\s?ms/i],
  // Audit batch 11
  ['a free sandbox / free live test calls (the sandbox needs a plan, minutes or the customer\'s own AI key)', /free (interactive )?sandbox|Start Free in Sandbox|Launch Free Sandbox/i],
  ['zero lag / zero latency (not measured, not true)', /zero[- ](human |conversational )?lag|zero-latency/i],
  ['SIP signalling / SIP streaming / SIP schemas (audio runs over a carrier media stream, no SIP)', /encrypted SIP|SIP streaming|SIP telephony schemas/i],
  ['bi-directional CRM integration (webhooks and custom tools only)', /bi-directional CRM/i],
  ['internal model ids on public pages', /gemini_\d|"llm":\s*"gemini/i],
  // SEO / content pass (2026-11-22): claims the code or the owner cannot back up.
  ['invented customer testimonials', /Commodities are hot|RTO dropped from 28%|Replaced 6 manual calling agents|Up 20k since Yesterday/i],
  ['invented author bylines', /Elena Rostova/],
  // Live transfer is built (2026-11-22) as a direct hand-off: the person is not briefed first, so no "warm" transfer.
  ['warm transfer (live transfer is a direct hand-off; the person is not briefed first)', /warm (call |SIP |human )?(transfer|escalation)|initiates senior human transfer/i],
  ['10,000+ / unlimited simultaneous calls (plans allow 5 or 15)', /10,000\+ simultaneous|10K\+|∞/],
  ['unmeasured millisecond figures', /\b\d{1,3} ?ms (Barge|barge|VAD|Speech Interception|first-token)|latency=\d+ms|barge-in latency under|sub-20ms|Sub-3-?s(econd)?\b/i],
  ['unverified outcome percentages and multipliers', /\d{1,3}(\.\d)?% (RTO|No-Show|no-show|Recovery Lift|recovery lift|contact rate|Contact rate|first-call booking|completed verification|promise to pay|first-attempt|Hold Time|On-Time Payment|Win-Back|Renewal Rate|Lift in)|\d(\.\d)?× (Debt|faster|Pipeline|Site Visits|More Site|Trial|FNOL)/],
  ['MSME registration (unverified: re-add only with the Udyam number, owner decision)', /MSME (registered|certified|certification)|Ministry Registered/i],
  ['zero logs / no logs (the service keeps server and call logs; PII is masked, not absent)', /zero (raw )?logs|no[- ]logs? (policy|kept)/i],
  ['human-parity / accuracy percentages', /99\.[89]%|Human (Voice )?Parity|Fact-Checked RAG|[Zz]ero [Hh]allucination|100% (accurate|fact|PCI|RBI)/],
  ['RBI-compliant claims (the product supports good practice; compliance is the lender\'s)', /RBI[- ]compliant|RBI Compliant|RBI Audit Compliance/],
  ['native Shopify / Shiprocket / WooCommerce order updates (webhooks only)', /(Shopify|WooCommerce|Shiprocket)[^.\n]{0,30}(tag updates|status automatically|order status|Sync\b)/i],
  // WhatsApp is built (approved templates, consent first, the customer's own number); SMS is not.
  ['the agent sending SMS (not a platform feature; WhatsApp replaced it)', /(sent|send|texted|dispatch(es)?)[^."\n]{0,40}(via|on|to your) SMS|Tracking SMS bhej|I have texted/i],
  ['bulk / broadcast WhatsApp (only one approved message to a caller who agreed)', /(bulk|broadcast|mass|blast)[^.\n]{0,20}WhatsApp|WhatsApp[^.\n]{0,20}(blast|broadcast|campaigns? to (all|your list))/i],
  ['white-label offering', /White-Label API|white-label ready/i],
  ['old voice count', /26\+ (HD )?Voice/],
];

/** Every plan figure shown on the site must equal what the server charges and credits. */
function planFactProblems() {
  const { PLAN_CONFIG } = require('../dist/config/plans');
  const libSrc = fs.readFileSync(path.join(root, 'src/app/lib/plans.ts'), 'utf8');
  const re = /key: '(\w+)', name: '(\w+)', price: (\d+), minutes: (\d+), maxConcurrentCalls: (\d+),\s*kbDocuments: (\d+), calendars: (\d+), bookingsPerMonth: (\d+)/g;
  const rows = [...libSrc.matchAll(re)];
  const problems = [];
  if (rows.length !== 3) problems.push(`expected 3 public plans in lib/plans.ts, found ${rows.length}`);
  for (const m of rows) {
    const [, key, name, price, minutes, conc, kb, cals, bookings] = m;
    const sv = PLAN_CONFIG[key];
    if (!sv) { problems.push(`${key}: not a server plan`); continue; }
    const want = { name: sv.name, price: sv.price, minutes: sv.minutes, conc: sv.maxConcurrentCalls, kb: sv.kbLimits.maxDocuments, cals: sv.calendarLimits.maxCalendarsPerWorkspace, bookings: sv.calendarLimits.maxBookingsPerMonth };
    const got = { name, price: +price, minutes: +minutes, conc: +conc, kb: +kb, cals: +cals, bookings: +bookings };
    if (JSON.stringify(want) !== JSON.stringify(got)) problems.push(`${key}: site ${JSON.stringify(got)} vs server ${JSON.stringify(want)}`);
  }
  const llms = fs.readFileSync(path.join(root, 'public/llms.txt'), 'utf8');
  const seo = fs.readFileSync(path.join(root, 'scripts/prerender-seo.js'), 'utf8');
  for (const k of ['startup', 'growth', 'enterprise']) {
    const p = PLAN_CONFIG[k];
    const fact = `${p.name} ₹${p.price.toLocaleString('en-IN')} for ${p.minutes.toLocaleString('en-IN')} minutes`;
    if (!llms.includes(fact)) problems.push(`llms.txt is missing "${fact}"`);
  }
  // The crawler HTML takes its plan figures from lib/plans.ts (checked above) instead of typing them,
  // and refuses to build if it cannot read them; any rupee figure still typed there must be a real price.
  if (!seo.includes("'../src/app/lib/plans.ts'")) problems.push('prerender-seo.js must read the plan facts from lib/plans.ts');
  // Calls at the same time: no page may promise more than the highest plan allows (owner decision
  // 2026-11-26: one call at a time on every plan; the copy follows lib/plans.ts concurrencyText).
  const maxConc = Math.max(...Object.values(PLAN_CONFIG).map((p) => p.maxConcurrentCalls));
  const concClaim = /(?:up to|upto)\s+(\d+)\s+(?:calls?\s+)?(?:at once|at the same time|simultaneous|concurrent|per plan|on (?:Startup|Growth|Enterprise))|(\d+)\s+or\s+(\d+)\s+(?:at once|calls)/gi;
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(concClaim)) {
      const n = Math.max(...[m[1], m[2], m[3]].filter(Boolean).map(Number));
      if (n > maxConc) problems.push(`${path.relative(root, f)} promises ${n} calls at once ("${m[0]}"), plans allow ${maxConc}`);
    }
  }
  const prices = new Set(['startup', 'growth', 'enterprise'].map((k) => `₹${PLAN_CONFIG[k].price.toLocaleString('en-IN')}`));
  for (const m of seo.matchAll(/₹\s?[\d,]{3,}/g)) if (!prices.has(m[0].replace(/\s/g, ''))) problems.push(`prerender-seo.js types a price that is not a plan: ${m[0]}`);
  return problems;
}

let failures = 0;
let total = 0;
console.log('\n--- MARKETING CLAIMS ---');
// Voice AI Index topic titles may name a standard, never imply that we hold it (audit #138).
total++;
{
  const topicsSrc = fs.readFileSync(path.join(root, 'src/app/data/voiceAiTopics.ts'), 'utf8');
  const titles = [...topicsSrc.matchAll(/title: "([^"]+)"/g)].map((m) => m[1]);
  const bad = titles.filter((t) => /\b(compliant|certified|audited)\b/i.test(t) && /\b(PCI|HIPAA|SOC ?2|GDPR|ISO ?27001|privacy)\b/i.test(t));
  if (bad.length === 0 && titles.length > 50) console.log('  ✓ Voice AI Index titles do not imply certifications');
  else { failures++; console.error(`  ✗ FAIL: certification-sounding Voice AI Index titles\n    ${bad.join('\n    ')}`); }
}

// Users and crawlers read the same words: the index article and page titles each come from one file.
total++;
{
  const vai = fs.readFileSync(path.join(root, 'src/app/pages/VoiceAIIndex.tsx'), 'utf8');
  const pre = fs.readFileSync(path.join(root, 'scripts/prerender-seo.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'src/app/App.tsx'), 'utf8');
  const ok = vai.includes('voiceAiArticle.json') && pre.includes('voiceAiArticle.json') && pre.includes('seoPages.json') && app.includes('seoPages.json');
  if (ok) console.log('  ✓ Voice AI Index article and page titles come from shared files (app + pre-render)');
  else { failures++; console.error('  ✗ FAIL: app and pre-render no longer share voiceAiArticle.json / seoPages.json'); }
}

// /compare (owner request 2026-12-15): every competitor figure must come from that company's own
// site. Each competitor needs every fact filled in and at least one https source on its own domain,
// and the page and the crawler HTML must both read the shared file.
total++;
{
  const data = JSON.parse(fs.readFileSync(path.join(root, 'src/app/data/competitors.json'), 'utf8'));
  const bad = [];
  const keys = data.rows.map((r) => r.key);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.checkedOn) || !data.checkedOnText) bad.push('checkedOn / checkedOnText missing');
  if (data.competitors.length !== 10) bad.push(`expected 10 competitors, found ${data.competitors.length}`);
  const hostOf = (u) => new URL(u).hostname.replace(/^www\./, '');
  for (const c of data.competitors) {
    for (const k of keys) if (typeof c.facts[k] !== 'string' || !c.facts[k].trim()) bad.push(`${c.id}: fact "${k}" is empty`);
    if (!c.sources.length) bad.push(`${c.id}: no source`);
    for (const s of c.sources) {
      if (!/^https:\/\//.test(s.url)) bad.push(`${c.id}: source is not https: ${s.url}`);
      else if (hostOf(s.url) !== hostOf(c.site)) bad.push(`${c.id}: source ${s.url} is not on the company's own site ${c.site}`);
    }
    // Competitor wording must not slip in our own banned phrasing about calls at once.
    if (/(?:up to|upto)\s+\d+\s+(?:calls?\s+)?(?:at once|at the same time|simultaneous|concurrent)/i.test(JSON.stringify(c.facts))) bad.push(`${c.id}: rephrase "up to N calls" (reads as our promise)`);
  }
  const page = fs.readFileSync(path.join(root, 'src/app/pages/Compare.tsx'), 'utf8');
  const pre = fs.readFileSync(path.join(root, 'scripts/prerender-seo.js'), 'utf8');
  if (!page.includes('competitors.json') || !pre.includes('competitors.json')) bad.push('Compare.tsx and prerender-seo.js must both read data/competitors.json');
  if (!page.includes('usePublicPlans')) bad.push('Compare.tsx must take our own prices from the live plans (usePublicPlans)');
  if (bad.length === 0) console.log('  ✓ /compare: 10 competitors, every fact filled, every source on the company\'s own site');
  else { failures++; console.error(`  ✗ FAIL: /compare competitor data\n    ${bad.join('\n    ')}`); }
}

// Developer docs (owner request 2026-12-15): examples must work when copied. api.claritiy.com does not
// exist (DNS NXDOMAIN), the API reads `userData` (not `variables`), and webhooks are verified with
// X-Claritiy-Signature-V2 over `${timestamp}.${body}` (utils/WebhookDispatcher.ts).
total++;
{
  const bad = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const f of walk(path.join(root, 'src')).filter((f) => /\.(tsx?|json)$/.test(f))) {
    if (fs.readFileSync(f, 'utf8').includes('api.claritiy.com')) bad.push(`${path.relative(root, f)} uses api.claritiy.com (that host does not exist; use API_BASE)`);
  }
  const docs = fs.readFileSync(path.join(root, 'src/app/pages/Docs.tsx'), 'utf8');
  if (!docs.includes("import { API_BASE } from \"../api\"")) bad.push('Docs.tsx must build URLs from API_BASE');
  if (/"variables"|\bvariables:\s*\{|Variables\s+map/.test(docs)) bad.push('Docs.tsx sends "variables"; the API reads userData');
  if (!docs.includes('X-Claritiy-Signature-V2') || !docs.includes('timingSafeEqual')) bad.push('Docs.tsx webhook receiver must verify X-Claritiy-Signature-V2 with a timing-safe compare');
  const dispatcher = fs.readFileSync(path.join(__dirname, '../src/utils/WebhookDispatcher.ts'), 'utf8');
  if (!dispatcher.includes("'X-Claritiy-Signature-V2'") || !dispatcher.includes('`${unixTs}.${body}`')) bad.push('WebhookDispatcher signature changed: update the docs receiver');
  for (const ev of ['call_started', 'call_ended', 'call_analyzed', 'transcript_updated']) if (!docs.includes(`'${ev}'`)) bad.push(`Docs.tsx receiver misses the ${ev} event`);
  if (bad.length === 0) console.log('  ✓ developer docs: live API address, real request fields, real webhook signature and events');
  else { failures++; console.error(`  ✗ FAIL: developer docs accuracy\n    ${bad.join('\n    ')}`); }
}

for (const [label, re] of FALSE_CLAIMS) {
  total++;
  const offenders = files.filter((f) => fs.existsSync(f) && re.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
  try {
    assert.deepStrictEqual(offenders, []);
    console.log(`  ✓ no claim: ${label}`);
  } catch {
    failures++;
    console.error(`  ✗ FAIL: ${label}\n    found in: ${offenders.join(', ')}`);
  }
}
total++;
const problems = planFactProblems();
if (problems.length === 0) console.log('  ✓ site plan facts (lib/plans.ts, llms.txt, SEO pricing) equal the server PLAN_CONFIG');
else { failures++; console.error(`  ✗ FAIL: site plan facts differ from the server\n    ${problems.join('\n    ')}`); }

console.log(`\nMARKETING CLAIMS: ${failures === 0 ? 'PASS' : 'FAIL'} — ${total - failures}/${total} tests passed\n`);
process.exit(failures === 0 ? 0 : 1);
