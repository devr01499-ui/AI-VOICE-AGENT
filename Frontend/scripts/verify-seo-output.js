/**
 * Build gate for the crawler HTML written by prerender-seo.js (audit #120 #122 #134 #137 #138).
 *  - Every public page's <title> and description equal src/app/data/seoPages.json — the same file the
 *    app uses at runtime, so crawlers and users see the same metadata.
 *  - /faq carries a valid FAQPage (with its questions, from pages/FAQ.tsx).
 *  - The Voice AI Index hub is its own canonical page; topic pages use the shared article text and
 *    carry no internal model ids or the old unverified claims.
 * If any check fails, the build fails.
 *
 * Run: node scripts/verify-seo-output.js   (also runs automatically in "postbuild")
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(here, '../dist');
const SEO = JSON.parse(fs.readFileSync(path.resolve(here, '../src/app/data/seoPages.json'), 'utf-8')).pages;
const ARTICLE = JSON.parse(fs.readFileSync(path.resolve(here, '../src/app/data/voiceAiArticle.json'), 'utf-8'));

const problems = [];
const read = (rel) => {
  const f = path.join(distDir, rel, 'index.html');
  if (!fs.existsSync(f)) { problems.push(`missing ${rel || '/'}`); return ''; }
  return fs.readFileSync(f, 'utf-8');
};
const attr = (s) => s.replace(/"/g, '&quot;');
// Every schema.org node on the page, including the ones inside an @graph.
const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  .map((m) => { try { return JSON.parse(m[1]); } catch { problems.push('invalid JSON-LD'); return null; } })
  .filter(Boolean)
  .flatMap((j) => (Array.isArray(j['@graph']) ? j['@graph'] : [j]));
const GUIDE = JSON.parse(fs.readFileSync(path.resolve(here, '../src/app/data/guideContent.json'), 'utf-8'));
const publicDir = path.resolve(here, '../public');

// 1. Titles and descriptions match the shared source
for (const [rel, page] of Object.entries(SEO)) {
  const html = read(rel);
  if (!html) continue;
  const title = (html.match(/<title>([\s\S]*?)<\/title>/) || [])[1];
  if (title !== page.title) problems.push(`/${rel}: title "${title}" != seoPages "${page.title}"`);
  if (!html.includes(`<meta name="description" content="${attr(page.description)}"`)) problems.push(`/${rel}: description differs from seoPages`);
  if (!html.includes(page.h1.replace(/&/g, '&amp;')) && !html.includes(page.h1)) problems.push(`/${rel}: H1 "${page.h1}" not in the pre-rendered HTML`);
}

// 2. /faq has a valid FAQPage
const faq = jsonLd(read('faq')).find((j) => j['@type'] === 'FAQPage');
if (!faq || !Array.isArray(faq.mainEntity) || faq.mainEntity.length === 0) problems.push('/faq: FAQPage without questions (mainEntity)');
else if (faq.mainEntity.some((q) => !q.name || !q.acceptedAnswer || !q.acceptedAnswer.text)) problems.push('/faq: a FAQ entry has no question or answer');

// 2b. /guide: the whole guide is in the crawler HTML, with HowTo + FAQPage, and every screenshot exists
const guideHtml = read('guide');
const guideLd = jsonLd(guideHtml);
const howTo = guideLd.find((j) => j['@type'] === 'HowTo');
if (!howTo || !Array.isArray(howTo.step) || howTo.step.length !== GUIDE.quickStart.steps.length) problems.push('/guide: HowTo missing or without every quick-start step');
const guideFaq = guideLd.find((j) => j['@type'] === 'FAQPage');
if (!guideFaq || guideFaq.mainEntity.length !== GUIDE.faqs.length) problems.push('/guide: FAQPage missing or incomplete');
for (const [id, s] of Object.entries(GUIDE.sections)) {
  if (!guideHtml.includes(`id="${id}"`)) problems.push(`/guide: section #${id} not in the pre-rendered HTML`);
  for (const img of s.images) {
    if (!fs.existsSync(path.join(publicDir, img.src))) problems.push(`/guide: screenshot ${img.src} is missing from public/`);
    if (!guideHtml.includes(`src="${img.src}"`)) problems.push(`/guide: screenshot ${img.src} not in the pre-rendered HTML`);
  }
}
if (/\{(plans|lowestPlan|kbDocs|validity|grace)\}/.test(guideHtml)) problems.push('/guide: an unfilled {placeholder} reached the HTML');
// Crawlers and AI assistants read this HTML: it must carry the real content, not a stub.
// (Most AI crawlers and Bing's first pass do not run JavaScript.)
const CONTENT = JSON.parse(fs.readFileSync(path.resolve(here, '../src/app/data/contentPages.json'), 'utf-8')).pages;
const USE_CASES = JSON.parse(fs.readFileSync(path.resolve(here, '../src/app/data/useCases.json'), 'utf-8')).topics;
const wordsOf = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').split(' ').length;
const MIN_WORDS = { guide: 2500, faq: 1000 };
for (const rel of ['', 'pricing', 'guide', 'ai-voice-agent-software', 'compare', 'faq', 'use-cases', 'blog', ...Object.keys(CONTENT), ...USE_CASES.map((t) => `use-cases/${t.id}`)]) {
  const words = wordsOf(read(rel));
  if (words < (MIN_WORDS[rel] ?? 300)) problems.push(`/${rel}: only ${words} words of crawlable text`);
}

// 2c. Industry, blog and landing pages: own canonical, social image, breadcrumbs; listed in the sitemap.
const sitemap = fs.readFileSync(path.join(publicDir, 'sitemap.xml'), 'utf-8');
for (const rel of [...Object.keys(CONTENT), ...USE_CASES.map((t) => `use-cases/${t.id}`)]) {
  const html = read(rel);
  if (!html.includes(`<link rel="canonical" href="https://www.claritiy.com/${rel}" />`)) problems.push(`/${rel}: canonical is not the page itself`);
  if (!jsonLd(html).some((j) => j['@type'] === 'BreadcrumbList')) problems.push(`/${rel}: no BreadcrumbList`);
  if (!sitemap.includes(`<loc>https://www.claritiy.com/${rel}</loc>`)) problems.push(`/${rel}: missing from sitemap.xml`);
  if (/\{(plans|lowestPlan|validity|grace|perMinuteRange)\}/.test(html)) problems.push(`/${rel}: an unfilled {placeholder} reached the HTML`);
}
for (const [slug, c] of Object.entries(CONTENT)) {
  for (const href of [...JSON.stringify(c.blocks).matchAll(/\]\((\/[^)]*)\)/g)].map((m) => m[1]).concat((c.related || []).map(([h]) => h))) {
    const target = href.replace(/^\//, '');
    if (target !== 'signup' && !fs.existsSync(path.join(distDir, target, 'index.html'))) problems.push(`/${slug}: links to ${href}, which has no page`);
  }
}
// The app's route list (lib/routes.ts CONTENT_PAGE_IDS) must match the content file.
const routesTs = fs.readFileSync(path.resolve(here, '../src/app/lib/routes.ts'), 'utf-8');
const routeIds = [...(routesTs.match(/CONTENT_PAGE_IDS = \[([\s\S]*?)\]/) || ['', ''])[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
const appOwned = ['blog/how-to-reduce-cod-rto', 'blog/healthcare-ai-calling', 'blog/fintech-collections-ai'];
const expected = Object.keys(CONTENT).filter((s) => !appOwned.includes(s));
if (routeIds.sort().join() !== expected.sort().join()) problems.push(`lib/routes.ts CONTENT_PAGE_IDS (${routeIds.join(', ')}) differs from contentPages.json (${expected.join(', ')})`);

// 2d. Every page has a social preview image that exists.
if (!fs.existsSync(path.join(publicDir, 'og', 'claritiy-voice.png'))) problems.push('public/og/claritiy-voice.png is missing');
for (const rel of ['', 'pricing', 'ai-receptionist', 'use-cases/healthcare']) {
  if (!read(rel).includes('<meta property="og:image" content="https://www.claritiy.com/og/claritiy-voice.png" />')) problems.push(`/${rel}: no og:image`);
}

// 2e. The app shell (unknown URLs and app routes) is noindex and never claims the home page as canonical.
const shellPath = path.join(distDir, 'app.html');
const shell = fs.existsSync(shellPath) ? fs.readFileSync(shellPath, 'utf-8') : '';
if (!shell) problems.push('dist/app.html missing (vercel.json rewrites unknown URLs there)');
else {
  if (!shell.includes('<meta name="robots" content="noindex, follow" />')) problems.push('app.html is not noindex');
  if (/rel="canonical"/.test(shell)) problems.push('app.html carries a canonical');
  if (shell.includes('class="cv-prerender"')) problems.push('app.html carries page content');
  if (!shell.includes('cv-splash')) problems.push('app.html lost the first-paint splash');
}
// Both vercel.json files must send unknown URLs to the app shell. Checked locally and in GitHub CI only:
// inside Vercel's own build (VERCEL=1) the project's vercel.json is not readable as committed, and this
// check failed three production deployments on 2026-11-30 although the files were correct.
if (!process.env.VERCEL) {
  for (const cfg of ['../vercel.json', '../../vercel.json']) {
    const f = path.resolve(here, cfg);
    if (fs.existsSync(f) && !/"destination": "\/app\.html"/.test(fs.readFileSync(f, 'utf-8'))) problems.push(`${path.relative(path.resolve(here, '../..'), f)}: SPA rewrite does not point at /app.html`);
    // A redirect runs before any page: one whose source is a page we build hides that page
    // (2026-12-15: an old "/compare -> /solutions" redirect hid the new /compare page in production).
    if (fs.existsSync(f)) {
      for (const r of JSON.parse(fs.readFileSync(f, 'utf-8')).redirects || []) {
        const src = String(r.source || '').replace(/^\//, '');
        if (src && !/[:(*]/.test(src) && fs.existsSync(path.join(distDir, src, 'index.html'))) problems.push(`${path.relative(path.resolve(here, '../..'), f)}: redirect "${r.source}" hides the page /${src}`);
      }
    }
  }
}

// 3. Voice AI Index hub and topics
const hub = read('voice-ai-index');
if (!hub.includes('<link rel="canonical" href="https://www.claritiy.com/voice-ai-index" />')) problems.push('/voice-ai-index: canonical is not the hub itself');
const topicDir = path.join(distDir, 'voice-ai-index');
const topics = fs.existsSync(topicDir) ? fs.readdirSync(topicDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
if (topics.length < 50) problems.push(`expected the Voice AI Index topic pages, found ${topics.length}`);
const BANNED = [/gemini[_-]\d/i, /89% lower/i, /scale [^.]{0,60}infinitely/i, /sub-second latency/i, /\b(Compliant|Audited|Certified) (PCI|HIPAA|SOC ?2|GDPR|ISO ?27001)\b/i, /PII protection engine scrubs/i];
const firstSubtitle = ARTICLE.sections[0].subtitle;
for (const t of topics) {
  const html = read(`voice-ai-index/${t}`);
  for (const re of BANNED) if (re.test(html)) problems.push(`/voice-ai-index/${t}: contains ${re}`);
  if (!html.includes(firstSubtitle)) problems.push(`/voice-ai-index/${t}: does not use the shared article text`);
}

// 4. Title and description lengths search engines show in full (audit #139)
(function walkLengths(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walkLengths(p); continue; }
    if (!e.name.endsWith('.html')) continue;
    const html = fs.readFileSync(p, 'utf-8');
    const title = (html.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
    const desc = ((html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '').replace(/&quot;/g, '"');
    if (title.length > 65) problems.push(`${path.relative(distDir, p)}: title is ${title.length} characters (max 65)`);
    if (desc.length > 160) problems.push(`${path.relative(distDir, p)}: description is ${desc.length} characters (max 160)`);
  }
})(distDir);

// 5. No internal model ids anywhere in crawler HTML
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.html') && /gemini_\d|gemini-\d\.\d-(flash|live)/i.test(fs.readFileSync(p, 'utf-8'))) problems.push(`${path.relative(distDir, p)}: internal model id in crawlable HTML`);
  }
})(distDir);

if (problems.length) {
  console.error(`❌ SEO output check failed (${problems.length}):\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log(`✅ SEO output: ${Object.keys(SEO).length} pages match seoPages.json, /faq FAQPage has ${faq.mainEntity.length} questions, /guide has ${Object.keys(GUIDE.sections).length} sections with HowTo + FAQPage, ${topics.length} index topics use the shared article.`);
