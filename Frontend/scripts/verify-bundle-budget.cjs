#!/usr/bin/env node
/**
 * Page-speed budget (perf/page-speed, 2026-12-01). Runs after every build; fails the build when a change
 * would bring back what made the site slow:
 *  - third-party checkout code loaded on every page (Razorpay belongs to the pricing page only);
 *  - too much JavaScript before the first page can show (entry script + preloaded chunks, gzipped);
 *  - the old "vendor" bundle that put every library into the first download;
 *  - heavy images used for small logos/avatars.
 * Usage: node scripts/verify-bundle-budget.cjs [distDir]   (default: dist)
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const dist = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
const publicDir = path.join(__dirname, '..', 'public');
const FIRST_LOAD_JS_GZIP_KB = 300; // measured 269 KB after the split (was 540 KB)
const errors = [];

const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
if (/checkout\.razorpay\.com/.test(html)) errors.push('index.html loads Razorpay on every page (load it on demand: src/app/lib/razorpay.ts)');

const firstLoad = [
  ...html.matchAll(/<script[^>]+type="module"[^>]+src="\/assets\/([^"]+\.js)"/g),
  ...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="\/assets\/([^"]+\.js)"/g),
].map((m) => m[1]);
if (!firstLoad.length) errors.push('could not find the entry script in index.html');
if (firstLoad.some((f) => /^vendor-/.test(f))) errors.push('a catch-all "vendor" chunk is back in the first download (vite.config.ts manualChunks)');
let gz = 0;
for (const f of new Set(firstLoad)) gz += zlib.gzipSync(fs.readFileSync(path.join(dist, 'assets', f))).length;
const gzKb = Math.round(gz / 1024);
if (gzKb > FIRST_LOAD_JS_GZIP_KB) errors.push(`first-load JavaScript is ${gzKb} KB gzipped (budget ${FIRST_LOAD_JS_GZIP_KB} KB): load more of it on demand`);

const sizeKb = (p) => Math.round(fs.statSync(p).size / 1024);
const limits = [
  ['logo.png', 150],
  ['logo-sm.webp', 10],
  ['favicon-48.png', 10],
];
for (const [file, max] of limits) {
  const p = path.join(publicDir, file);
  if (!fs.existsSync(p)) errors.push(`public/${file} is missing`);
  else if (sizeKb(p) > max) errors.push(`public/${file} is ${sizeKb(p)} KB (max ${max} KB)`);
}
for (const f of fs.readdirSync(path.join(publicDir, 'avatars')).filter((x) => x.endsWith('.webp'))) {
  if (sizeKb(path.join(publicDir, 'avatars', f)) > 20) errors.push(`public/avatars/${f} is over 20 KB (shown at 48 px)`);
}
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'components', 'layout', 'Navbar.tsx'), 'utf8');
if (/src="\/logo\.png"/.test(src)) errors.push('Navbar uses the large /logo.png; use /logo-sm.webp');

if (errors.length) {
  console.error('❌ verify-bundle-budget: FAIL');
  for (const e of errors) console.error(`   - ${e}`);
  process.exit(1);
}
console.log(`✅ verify-bundle-budget: PASS — first-load JS ${gzKb} KB gzipped (budget ${FIRST_LOAD_JS_GZIP_KB} KB), no checkout code on every page, small logo and avatars`);
