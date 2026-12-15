/**
 * Builds the sign-up, password-reset, magic-link and email-change emails that Supabase sends, in the
 * same layout as every other Claritiy customer email (services/email/layout.ts). Supabase sends
 * these itself, so they are pasted into Supabase > Authentication > Emails > Templates by the owner
 * (docs/email-templates/supabase/README.md).
 *
 * Run after `npm run build`:  npm run email:supabase-templates
 * Optional footer details:     EMAIL_LEGAL_NAME, EMAIL_ADDRESS, EMAIL_GSTIN, EMAIL_SUPPORT, EMAIL_BRAND
 */
const fs = require('fs');
const path = require('path');
const { renderEmail } = require('../dist/services/email/layout');

const company = {
  brand: process.env.EMAIL_BRAND || 'Claritiy Voice',
  legalName: process.env.EMAIL_LEGAL_NAME || '',
  address: process.env.EMAIL_ADDRESS || '',
  gstin: process.env.EMAIL_GSTIN || null,
  supportEmail: process.env.EMAIL_SUPPORT || 'support@claritiy.com',
  website: 'https://www.claritiy.com',
};

// The layout only accepts https links, so a placeholder link is rendered and then swapped for
// Supabase's own variable.
const LINK = 'https://link.placeholder.invalid/confirm';
const VAR = '{{ .ConfirmationURL }}';

const templates = [
  {
    file: 'confirm-signup.html',
    supabase: 'Confirm signup',
    subject: `Confirm your email for ${company.brand}`,
    content: {
      preheader: 'One click to confirm your email and finish creating your account.',
      heading: 'Confirm your email address',
      tone: 'info',
      paragraphs: [
        `Thanks for signing up for ${company.brand}. Please confirm that {{ .Email }} is your email address to finish creating your account.`,
      ],
      cta: { label: 'Confirm email address', url: LINK },
      afterCta: ['This link can be used once and expires after a short time. If it has expired, sign in again and ask for a new one.'],
      reason: `You are receiving this email because this address was used to sign up for ${company.brand}. If that was not you, ignore this email: the account stays inactive unless the address is confirmed.`,
    },
  },
  {
    file: 'reset-password.html',
    supabase: 'Reset password',
    subject: `Reset your ${company.brand} password`,
    content: {
      preheader: 'Use this link to choose a new password.',
      heading: 'Reset your password',
      tone: 'info',
      paragraphs: [`We received a request to reset the password for the ${company.brand} account {{ .Email }}.`],
      cta: { label: 'Choose a new password', url: LINK },
      afterCta: ['This link can be used once and expires after a short time.'],
      note: 'If you did not ask for this, you can ignore this email. Your password stays the same, and nobody can change it without this link.',
      reason: 'You are receiving this email because a password reset was requested for your account.',
    },
  },
  {
    file: 'magic-link.html',
    supabase: 'Magic link',
    subject: `Your ${company.brand} sign-in link`,
    content: {
      preheader: 'Your one-time sign-in link.',
      heading: 'Sign in to your account',
      tone: 'info',
      paragraphs: [`Click the button below to sign in to ${company.brand} as {{ .Email }}.`],
      cta: { label: 'Sign in', url: LINK },
      afterCta: ['This link can be used once and expires after a short time.'],
      note: 'If you did not try to sign in, you can ignore this email. Do not forward it: anyone with the link can sign in once.',
      reason: 'You are receiving this email because a sign-in link was requested for your account.',
    },
  },
  {
    file: 'change-email.html',
    supabase: 'Change email address',
    subject: `Confirm your new email address for ${company.brand}`,
    content: {
      preheader: 'Confirm the change of your account email address.',
      heading: 'Confirm your new email address',
      tone: 'info',
      paragraphs: [`We received a request to change your ${company.brand} account email from {{ .Email }} to {{ .NewEmail }}.`],
      cta: { label: 'Confirm new email address', url: LINK },
      note: `If you did not ask for this change, do not click the link, and write to ${company.supportEmail} straight away.`,
      reason: 'You are receiving this email because a change of the account email address was requested.',
    },
  },
];

const outDir = path.join(__dirname, '..', '..', 'docs', 'email-templates', 'supabase');
fs.mkdirSync(outDir, { recursive: true });
for (const t of templates) {
  const { html } = renderEmail(t.content, company);
  if (!html.includes(LINK)) throw new Error(`${t.file}: link missing`);
  fs.writeFileSync(path.join(outDir, t.file), html.split(LINK).join(VAR).replace(/\r?\n/g, '\n'));
  console.log(`wrote ${t.file}  (Supabase template "${t.supabase}", subject: ${t.subject})`);
}
fs.writeFileSync(
  path.join(outDir, 'subjects.json'),
  `${JSON.stringify(Object.fromEntries(templates.map((t) => [t.supabase, { file: t.file, subject: t.subject }])), null, 2)}\n`
);
