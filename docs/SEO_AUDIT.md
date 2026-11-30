# SEO audit and organic sign-up plan — www.claritiy.com (2026-11-30)

Goal: more organic sign-ups. Business type: B2B SaaS (AI voice agents), India-first, self-serve sign-up (free to build, paid minute plans).
Method: live site fetched raw (what crawlers without JavaScript see), rendered in Chromium (claude-seo `render_page.py` + Playwright), lab Core Web Vitals under 4G + 4x CPU, source review of `Frontend/scripts/prerender-seo.js`, `src/app/lib/routes.ts`, `vercel.json`. Google PageSpeed API was over its anonymous daily quota, so performance numbers are our own lab runs, not Google field data (the site has no CrUX field data yet).

## Score (estimate, claude-seo weights)

| Category (weight) | Before (live 2026-11-30) | After this release | Main reason |
|---|---|---|---|
| Technical (22%) | 55 | 80 | Industry URLs and unknown URLs were served the home page's HTML with the home canonical |
| Content (23%) | 40 | 70 | Blog posts, FAQ, use-cases gave crawlers 39–56 words; only 3 posts, nothing for high-intent searches |
| On-page (20%) | 65 | 82 | Generic H1 on industry pages, no landing pages per search intent, no internal links to them |
| Schema (10%) | 70 | 85 | No BreadcrumbList / BlogPosting dates on most pages |
| Performance (10%) | 40 | 80 | CLS 0.93 on every public page (good is < 0.1) |
| AI search readiness (10%) | 55 | 80 | llms.txt and crawler access were good, but the HTML AI crawlers read was a stub |
| Images (5%) | 60 | 80 | No social preview image (og:image) |
| **Total** | **~54** | **~79** | |

## Findings and what was done

| # | Severity | Finding (evidence) | Status |
|---|---|---|---|
| 1 | Critical | `/use-cases/healthcare` (and the other 7 industries, linked from the home page) returned the home page HTML with `<title>` of the home page and `canonical=/`: Google treats them as duplicates of the home page. | FIXED: each industry is pre-rendered with its own title, description, H1, canonical, BreadcrumbList and full text (useCases.json shared with the page). In sitemap. |
| 2 | Critical | Any unknown URL returned 200 with the home page HTML and home canonical (soft 404). | FIXED: the SPA rewrite now serves `app.html`, an empty noindex shell without canonical; the app still shows the right page or "Page not found". |
| 3 | High | Crawlers that do not run JavaScript (Bing's first pass, which feeds ChatGPT search and Copilot; GPTBot, ClaudeBot, PerplexityBot) saw 39–56 words on /faq, /blog, /use-cases and the blog posts. | FIXED: full text in the HTML: /faq 44→1,284 words, COD post 56→668, /use-cases 45→456, industry pages ~620–700, landing pages 715–867. The build fails if a page drops under its word floor. |
| 4 | High | CLS 0.906–0.93 on every public page, mobile and desktop: while a page's code loaded, the footer sat in the first screen and then jumped down. | FIXED: one class (`min-h-screen` on the page container). CLS now 0–0.024. E2E test fails at 0.906 without the fix. |
| 5 | High | No pages for the searches that bring sign-ups (AI receptionist, AI telecaller, Hindi voice agent, IVR alternative, AI calling cost). | FIXED: 5 new pages (below), every claim taken from the existing FAQ / plans file, with honest limits (one call at a time, DND/DLT stay with the customer). |
| 6 | Medium | No og:image: links shared on WhatsApp / LinkedIn showed no picture. | FIXED: 1200×630 `/og/claritiy-voice.png` on every page (+ twitter:image). |
| 7 | Medium | Industry tabs were `<button>`s: not followable links. | FIXED: real `<a href>` links that still switch in place. |
| 8 | Medium | Blog posts had no call to action. | FIXED: every post and landing page ends with "Build your first agent free" → /signup. |
| 9 | Medium | `claritiy.com` → `www` uses a 307 (temporary) redirect. | OWNER: Vercel → Domains → claritiy.com → redirect to www with **308 Permanent**. |
| 10 | Medium | No analytics or conversion tracking anywhere on the site: organic sign-ups cannot be measured. | OWNER decision (below). |
| 11 | Medium | 90 `/voice-ai-index/*` pages share one template ("scaled content" risk). | OWNER decision, PROGRESS step 28: recommendation noindex the 90 topic pages, keep the hub. |
| 12 | Low | Main bundle 819 kB + vendor 1.24 MB (555 kB JS transferred on the home page). LCP is fine in lab (1.1–1.5 s) but INP on slow phones may suffer. | Backlog: split dashboard-only libraries out of the marketing pages. |
| 13 | Low | No people/author pages, no customer stories (E-E-A-T). | OWNER: real case studies with written permission (COMPLIANCE_NOTES "Website content pass" decision 4). |

## New pages (each targets one search intent; no two compete)

| URL | Target searches | Converts via |
|---|---|---|
| /ai-receptionist | ai receptionist india, virtual receptionist for business, answer business calls 24x7 | Comparison table vs IVR/voicemail, sign-up CTA |
| /ai-telecaller | ai telecaller, telecalling software, automated outbound calls india | Campaign steps, TRAI rules, honest limits |
| /hindi-ai-voice-agent | hindi ai voice agent, hindi voice bot, hinglish ai calling | Hinglish sample call, voices link |
| /conversational-ivr | conversational ivr, ivr alternative, replace ivr with ai | IVR vs AI table, migration steps |
| /blog/ai-voice-agent-cost-india | ai voice agent cost india, ai calling price per minute | Plan table from lib/plans.ts, minute estimator examples |
| /use-cases/{healthcare, finance, ecommerce, realestate, insurance, logistics, bpo, saas} | ai receptionist for clinics, emi reminder calls, cod confirmation calls, real estate lead calling, … | Industry walkthrough + sample dialogues |

All are linked from every page (footer + crawler nav), listed in sitemap.xml (122 URLs) and llms.txt.

## Owner actions, in order of impact
1. **Google Search Console** (Domain property via DNS) and **Bing Webmaster Tools** (can import from GSC): submit `https://www.claritiy.com/sitemap.xml`; URL Inspection → Request indexing for /ai-receptionist, /ai-telecaller, /hindi-ai-voice-agent, /conversational-ivr, /blog/ai-voice-agent-cost-india, /use-cases/healthcare, /use-cases/ecommerce, /use-cases/finance. Bing matters: ChatGPT search and Copilot use its index.
2. **Vercel**: make the apex redirect 308 (finding 9).
3. **Measurement** (decide): Google Analytics 4, or a cookieless tool (Plausible / Cloudflare Web Analytics) that needs no cookie banner. Either way the sign-up should fire one "sign_up" event so organic sign-ups can be counted. Privacy policy must name the tool (lawyer, DPDP). Tell Claude which one; it is a small change.
4. **Step 28**: say yes/no to noindexing the 90 Voice AI Index topic pages.
5. **Off-site (only you can do these)**: list Claritiy Voice on SaaS directories used in India (G2, Capterra, SaaSworthy, Techjockey, Product Hunt); post each new page on the LinkedIn company page; ask the first happy customers for a short written case study with permission. Links and brand mentions are what AI assistants and Google use to trust a new domain.
6. **Next content** (Claude can write; each needs only product facts already in the FAQ): "AI voice agent vs human telecaller: cost per call", "TRAI, DLT and NCPR rules for AI calling" (lawyer review first), "How to write instructions for a voice agent", "AI calling for coaching institutes", "AI calling for hotels and travel". One page per week beats many at once.

## Verified vs not verifiable here
- Verified: build gates (first paint 123 files, SEO output 32 pages incl. word floors, canonicals, breadcrumbs, sitemap, og:image, app shell), browser proof at 1440 and 390 (titles, H1s, robots, in-app links, Back, footer, blog index, /dashboard and /signup still work), CLS before/after, typecheck 0, test:security green, new e2e spec 15/15.
- Not verifiable here: Google/Bing indexing and rankings (weeks, needs Search Console), real-user Core Web Vitals (no field data yet), sign-up conversion (no analytics), the Vercel redirect setting.
