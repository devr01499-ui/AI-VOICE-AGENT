/**
 * One branded layout for every email Claritiy sends to a customer (owner 2026-12-15: the old emails
 * were plain text blocks). Pure function: content in, { html, text } out, so tests run without a
 * database or an email provider.
 *
 * Rules every email follows:
 *  - Every value is HTML-escaped (customer names, reasons and amounts come from user input).
 *  - Buttons only link to https addresses (http only for localhost in development).
 *  - Table layout with inline styles, 600 px wide: renders in Gmail, Outlook and phone mail apps.
 *  - The footer names the sender (legal name, address and GSTIN when set in Admin > Business
 *    details), gives a support contact, the reason the email was sent, a "we never ask for your
 *    password or OTP" safety line, and links to the Privacy Policy and Terms. These are service
 *    emails, not marketing (docs/COMPLIANCE_NOTES.md "Customer emails").
 *  - A plain-text part with the same words goes with every email.
 */

export interface EmailCompany {
  /** Brand shown in the header and the sign-off, e.g. "Claritiy Voice". */
  brand: string;
  /** Registered legal name (Admin > Business details). Empty when not set yet. */
  legalName: string;
  /** One-line registered address. Empty when not set yet. */
  address: string;
  gstin: string | null;
  supportEmail: string;
  /** https://www.claritiy.com, no trailing slash. */
  website: string;
}

export type EmailTone = 'success' | 'warning' | 'info' | 'neutral';

export interface EmailContent {
  /** Short line mail apps show next to the subject (not visible in the email body). */
  preheader: string;
  heading: string;
  tone?: EmailTone;
  /** "Hello Asha," when given; "Hello," otherwise. */
  greetingName?: string | null;
  paragraphs: string[];
  /** Label/value rows shown as a summary box (amount, invoice number, document...). */
  details?: { label: string; value: string }[];
  cta?: { label: string; url: string } | null;
  /** Paragraphs shown after the button. */
  afterCta?: string[];
  /** Small grey note at the end of the body. */
  note?: string | null;
  /** Why the person got this email, shown in the footer. */
  reason: string;
}

const COLORS = {
  page: '#F3F4F6',
  card: '#FFFFFF',
  text: '#111827',
  muted: '#6B7280',
  border: '#E5E7EB',
  brand: '#4F46E5',
  brandAccent: '#0EA5E9',
  detailsBg: '#F9FAFB',
};

/** Colour of the thin bar on top of the card: green done, amber action needed, indigo info. */
const TONE_BAR: Record<EmailTone, string> = {
  success: '#059669',
  warning: '#D97706',
  info: '#4F46E5',
  neutral: '#9CA3AF',
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** One line, no control characters, trimmed to a sensible length (names, reasons). */
export function cleanLine(value: unknown, max = 200): string {
  return String(value ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Only https links (http for localhost in development) may become buttons. */
export function safeUrl(url: unknown): string | null {
  try {
    const u = new URL(String(url ?? ''));
    if (u.protocol === 'https:') return u.toString();
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return u.toString();
    return null;
  } catch {
    return null;
  }
}

function paragraph(text: string): string {
  return `<p style="margin:0 0 16px 0;font-family:${FONT};font-size:15px;line-height:24px;color:${COLORS.text}">${escapeHtml(text)}</p>`;
}

function detailsBox(rows: { label: string; value: string }[]): string {
  const body = rows
    .map(
      (r, i) => `<tr>
<td style="padding:10px 16px;${i ? `border-top:1px solid ${COLORS.border};` : ''}font-family:${FONT};font-size:13px;line-height:20px;color:${COLORS.muted};width:40%;vertical-align:top">${escapeHtml(r.label)}</td>
<td style="padding:10px 16px;${i ? `border-top:1px solid ${COLORS.border};` : ''}font-family:${FONT};font-size:14px;line-height:20px;color:${COLORS.text};font-weight:600;vertical-align:top">${escapeHtml(r.value)}</td>
</tr>`
    )
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px 0;border:1px solid ${COLORS.border};border-radius:8px;background:${COLORS.detailsBg};border-collapse:separate">${body}</table>`;
}

function button(label: string, url: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px 0"><tr>
<td style="border-radius:8px;background:${COLORS.brand}" bgcolor="${COLORS.brand}">
<a href="${escapeHtml(url)}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:15px;font-weight:600;line-height:20px;color:#FFFFFF;text-decoration:none;border-radius:8px">${escapeHtml(label)}</a>
</td></tr></table>
<p style="margin:0 0 20px 0;font-family:${FONT};font-size:12px;line-height:18px;color:${COLORS.muted}">If the button does not work, copy this link into your browser:<br><a href="${escapeHtml(url)}" target="_blank" rel="noopener" style="color:${COLORS.brand};word-break:break-all">${escapeHtml(url)}</a></p>`;
}

function footerLines(company: EmailCompany, reason: string): { html: string; text: string[] } {
  const year = new Date().getFullYear();
  const who = company.legalName || company.brand;
  const identity = [`© ${year} ${who}`, company.address, company.gstin ? `GSTIN ${company.gstin}` : ''].filter(Boolean).join(' · ');
  const privacy = `${company.website}/privacy`;
  const terms = `${company.website}/terms`;
  const small = `font-family:${FONT};font-size:12px;line-height:18px;color:${COLORS.muted}`;
  const html = `
<p style="margin:0 0 8px 0;${small}">Need help? Reply to this email or write to <a href="mailto:${escapeHtml(company.supportEmail)}" style="color:${COLORS.brand}">${escapeHtml(company.supportEmail)}</a>.</p>
<p style="margin:0 0 8px 0;${small}">${escapeHtml(company.brand)} will never ask for your password, OTP or card details by email, phone or chat.</p>
<p style="margin:0 0 8px 0;${small}">${escapeHtml(reason)} This is a service email about your account, not marketing.</p>
<p style="margin:0 0 8px 0;${small}">${escapeHtml(identity)}</p>
<p style="margin:0;${small}"><a href="${escapeHtml(privacy)}" style="color:${COLORS.muted};text-decoration:underline">Privacy Policy</a> &nbsp;·&nbsp; <a href="${escapeHtml(terms)}" style="color:${COLORS.muted};text-decoration:underline">Terms of Service</a> &nbsp;·&nbsp; <a href="${escapeHtml(company.website)}" style="color:${COLORS.muted};text-decoration:underline">${escapeHtml(company.website.replace(/^https?:\/\//, ''))}</a></p>`;
  const text = [
    `Need help? Reply to this email or write to ${company.supportEmail}.`,
    `${company.brand} will never ask for your password, OTP or card details by email, phone or chat.`,
    `${reason} This is a service email about your account, not marketing.`,
    identity,
    `Privacy Policy: ${privacy}`,
    `Terms of Service: ${terms}`,
  ];
  return { html, text };
}

export function renderEmail(content: EmailContent, company: EmailCompany): { html: string; text: string } {
  const toneBar = TONE_BAR[content.tone || 'info'];
  const name = cleanLine(content.greetingName || '', 80);
  const greeting = name ? `Hello ${name},` : 'Hello,';
  const cta = content.cta ? (safeUrl(content.cta.url) ? { label: cleanLine(content.cta.label, 60), url: safeUrl(content.cta.url) as string } : null) : null;
  const details = (content.details || []).filter((d) => d && String(d.value ?? '').trim());
  const footer = footerLines(company, content.reason);

  const body = [
    paragraph(greeting),
    ...content.paragraphs.map(paragraph),
    details.length ? detailsBox(details) : '',
    cta ? button(cta.label, cta.url) : '',
    ...(content.afterCta || []).map(paragraph),
    content.note ? `<p style="margin:0 0 16px 0;font-family:${FONT};font-size:13px;line-height:20px;color:${COLORS.muted}">${escapeHtml(content.note)}</p>` : '',
    paragraph('Regards,'),
    `<p style="margin:-12px 0 0 0;font-family:${FONT};font-size:15px;line-height:24px;color:${COLORS.text};font-weight:600">The ${escapeHtml(company.brand)} team</p>`,
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(content.heading)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.page};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(content.preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.page}" bgcolor="${COLORS.page}">
<tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td style="padding:0 4px 16px 4px;font-family:${FONT};font-size:20px;line-height:28px;font-weight:700;letter-spacing:-0.2px">
<a href="${escapeHtml(company.website)}" target="_blank" rel="noopener" style="text-decoration:none"><span style="color:${COLORS.brand}">${escapeHtml(company.brand.split(' ')[0])}</span>${company.brand.includes(' ') ? `<span style="color:${COLORS.brandAccent}"> ${escapeHtml(company.brand.split(' ').slice(1).join(' '))}</span>` : ''}</a>
</td></tr>
<tr><td style="background:${COLORS.card};border:1px solid ${COLORS.border};border-top:4px solid ${toneBar};border-radius:10px;padding:32px 32px 28px 32px" bgcolor="${COLORS.card}">
<h1 style="margin:0 0 20px 0;font-family:${FONT};font-size:22px;line-height:30px;font-weight:700;color:${COLORS.text}">${escapeHtml(content.heading)}</h1>
${body}
</td></tr>
<tr><td style="padding:20px 8px 0 8px">${footer.html}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const text = [
    content.heading,
    '',
    greeting,
    '',
    ...content.paragraphs.flatMap((p) => [p, '']),
    ...(details.length ? [...details.map((d) => `${d.label}: ${d.value}`), ''] : []),
    ...(cta ? [`${cta.label}: ${cta.url}`, ''] : []),
    ...(content.afterCta || []).flatMap((p) => [p, '']),
    ...(content.note ? [content.note, ''] : []),
    'Regards,',
    `The ${company.brand} team`,
    '',
    '---',
    ...footer.text,
  ].join('\n');

  return { html, text };
}
