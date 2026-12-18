require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Legal pages (CLAUDE.md §8: "Legal pages present and accurate"). Owner request 2026-12-18: the
 * Privacy Policy, Terms of Service and Security page must follow Indian and international law and
 * describe the product as it really is. Each REMOVED pattern below was false or one-sided text in
 * the old pages; each REQUIRED pattern is a section the law or the product needs. Facts behind them:
 * docs/COMPLIANCE_NOTES.md "Legal pages rewrite (2026-12-18)".
 * Run: npm run test:legal-pages   (part of npm run test:security)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const pages = path.join(__dirname, '../../Frontend/src/app/pages');
const read = (f) => fs.readFileSync(path.join(pages, f), 'utf8');

const CHECKS = {
  'Terms.tsx': {
    removed: [
      ['US governing law and courts (Indian business: laws of India)', /State of California|Delaware/i],
      ['jury and class action waivers (US-only, unenforceable against Indian consumers)', /\bjury\b|class action/i],
      ['a card on file / automatic charges / late fees (plans are one-time Razorpay payments)', /card on file|automatically charge|late payment fee/i],
      ['training AI on customer recordings (we never do)', /train, improve, or develop models|used for the training/i],
      ['changes taking effect immediately without notice', /effective immediately upon posting/i],
    ],
    required: [
      ['Indian governing law', /governed by the laws of India/],
      ['Consumer Protection Act rights kept', /Consumer Protection Act, 2019/],
      ['one-time plans, no auto-renewal', /one-time payment[\s\S]{0,80}nothing renews automatically/],
      ['data processing terms (Data Fiduciary / Data Processor)', /Data Fiduciary[\s\S]{0,200}Data Processor/],
      ['breach notification to the customer', /personal data breach affecting Customer Personal Data/],
      ['no training on customer content', /do not use your recordings, transcripts, prompts/],
      ['TRAI rules for Indian numbers (Telecommunications Act, TCCCPR, 140/1600 series, DND)', /Telecommunications Act, 2023[\s\S]*TCCCPR[\s\S]*140 series[\s\S]*1600 series[\s\S]*National Customer Preference Register/],
      ['US TCPA section, AI voice = artificial voice', /AI-generated voices are &quot;artificial or prerecorded voice&quot;/],
      ['EU AI Act Article 50 disclosure', /Article 50 of the EU AI Act/],
      ['notice before material changes', /at least 15 days before they take effect/],
      ['grievance contact', /Grievance Officer/],
    ],
  },
  'Privacy.tsx': {
    removed: [
      ['truncated text left in the page', /TEXT TRUNCATED/i],
      ['a provider we do not use', /Twilio/],
      ['advertising or analytics cookies (the site sets none)', /web beacons|advertising and social media partners|interactions with our advertisements/i],
      ['consent by mere use', /by using (the|our) (Services|website)[^.]{0,40}you consent/i],
    ],
    required: [
      ['DPDP Act roles', /Data Fiduciary/],
      ['GDPR legal bases', /GDPR/],
      ['sub-processors with locations', /Supabase[\s\S]{0,400}United States/],
      ['retention periods', /90 days/],
      ['rights and how to use them', /privacy@claritiy\.com/],
      ['Data Protection Board complaints', /Data Protection Board/],
      ['Grievance Officer', /Grievance Officer/],
      ['children', /under 18/],
      ['no AI training on customer content', /not[^.]{0,60}train/i],
    ],
  },
  'Security.tsx': {
    removed: [
      ['an unproven compliance verification claim', /verified against statutory/i],
      ['an unproven 24-hour response promise', /within 24 hours/i],
      ['a certification we do not hold', /(SOC ?2|ISO ?27001)[^.]{0,20}(certified|compliant|audited)/i],
    ],
    required: [
      ['honest about certification', /do not yet hold an independent security certification/],
      ['encryption at rest and in transit', /AES-256[\s\S]*TLS|TLS[\s\S]*AES-256/],
      ['where data is processed', /Singapore/],
      ['CERT-In incident reporting', /CERT-In/],
      ['DPDP Act', /DPDP/],
      ['vulnerability reporting address', /security@claritiy\.com/],
    ],
  },
};

let failures = 0;
let total = 0;
console.log('\n--- LEGAL PAGES ---');
for (const [file, { removed, required }] of Object.entries(CHECKS)) {
  const src = read(file);
  for (const [label, re] of removed) {
    total++;
    if (!re.test(src)) console.log(`  ✓ ${file}: no ${label}`);
    else { failures++; console.error(`  ✗ FAIL ${file}: still has ${label} ("${src.match(re)[0]}")`); }
  }
  for (const [label, re] of required) {
    total++;
    if (re.test(src)) console.log(`  ✓ ${file}: has ${label}`);
    else { failures++; console.error(`  ✗ FAIL ${file}: missing ${label}`); }
  }
}

// The three pages carry the same "last updated" date as the rewrite.
total++;
{
  const dates = ['Terms.tsx', 'Privacy.tsx', 'Security.tsx'].map((f) => (read(f).match(/Last Updated:\s*([A-Z][a-z]+ \d{1,2}, \d{4})/) || [])[1]);
  if (dates.every(Boolean) && new Set(dates).size === 1) console.log(`  ✓ all three pages show Last Updated: ${dates[0]}`);
  else { failures++; console.error(`  ✗ FAIL: Last Updated dates differ or are missing: ${JSON.stringify(dates)}`); }
}

console.log(`\n${total - failures}/${total} legal page checks passed`);
assert.strictEqual(failures, 0, `${failures} legal page check(s) failed`);
