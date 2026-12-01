/**
 * Website chatbot leads (owner decision 2026-11-30: collect visitor details, with consent).
 *
 * DPDP Act 2023: a lead is stored only after the visitor ticks the consent box; the exact consent text
 * and its version are stored with the lead (the text comes from the server, never from the browser).
 * The purpose is limited to answering the enquiry. Leads are deleted 12 months after the last update,
 * or at once when the person asks (admin console → Website leads → Delete, audited without the data).
 */
import { Resend } from 'resend';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { normalizePhoneNumber } from '../../utils/phoneValidator';
import { withAudit } from '../../admin/audit';
import type { StaffContext } from '../../middleware/requireStaff';
import { ADMIN_EMAIL } from '../../config/constants';
import { countLead } from './SiteChatQuota';

export const LEAD_CONSENT_VERSION = 'lead-v1';
export const LEAD_CONSENT_TEXT =
  'I agree that Claritiy Voice may contact me about this enquiry by phone, WhatsApp or email, and may keep these details for that purpose for up to 12 months, as described in the Privacy Policy. I can ask for them to be deleted at any time.';
export const LEAD_RETENTION_DAYS = 365;
export const LEAD_STATUSES = ['new', 'contacted', 'closed'] as const;

const LeadSchema = z.object({
  name: z.string().trim().min(2, 'Please enter your name.').max(120, 'Name is too long.'),
  phone: z.string().trim().max(32).optional().or(z.literal('')),
  email: z.string().trim().max(254).email('Please enter a valid email address.').optional().or(z.literal('')),
  company: z.string().trim().max(160).optional().or(z.literal('')),
  message: z.string().trim().max(1000, 'Message is too long (1,000 characters max).').optional().or(z.literal('')),
  preferredTime: z.string().trim().max(120, 'Please keep the preferred time short.').optional().or(z.literal('')),
  consent: z.literal(true, { message: 'Please tick the consent box so we may contact you.' }),
  consentVersion: z.string().max(40),
  channel: z.enum(['chat', 'voice']).optional(),
  conversationId: z.string().max(64).regex(/^[A-Za-z0-9-]*$/).optional(),
});

export type LeadResult = { ok: true; id: string; duplicate: boolean } | { ok: false; status: number; message: string };

/** One line, no control characters (for the email subject and body). */
const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim();

export async function createLead(input: unknown, ctx: { visitor: string; now?: Date }): Promise<LeadResult> {
  const parsed = LeadSchema.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, message: parsed.error.issues[0].message };
  const d = parsed.data;
  if (d.consentVersion !== LEAD_CONSENT_VERSION) {
    return { ok: false, status: 409, message: 'The consent text has changed. Please reload the page and try again.' };
  }
  let phone: string | null = null;
  if (d.phone) {
    const n = normalizePhoneNumber(d.phone);
    if (!n.ok) return { ok: false, status: 400, message: n.error };
    phone = n.e164;
  }
  const email = d.email ? d.email.toLowerCase() : null;
  if (!phone && !email) return { ok: false, status: 400, message: 'Please give a phone number or an email address so we can reach you.' };

  const now = ctx.now ?? new Date();
  const data = {
    name: oneLine(d.name),
    phone,
    email,
    company: d.company ? oneLine(d.company) : null,
    message: d.message || null,
    preferredTime: d.preferredTime ? oneLine(d.preferredTime) : null,
    channel: d.channel ?? 'chat',
    conversationId: d.conversationId || null,
    consentText: LEAD_CONSENT_TEXT,
    consentVersion: LEAD_CONSENT_VERSION,
    consentAt: now,
    ipHash: ctx.visitor,
  };

  // The same person sending the form again within a day updates their open lead instead of adding one.
  const since = new Date(now.getTime() - 86_400_000);
  const existing = await prisma.siteChatLead.findFirst({
    where: { status: 'new', createdAt: { gte: since }, OR: [...(phone ? [{ phone }] : []), ...(email ? [{ email }] : [])] },
    orderBy: { createdAt: 'desc' },
  });
  if (existing) {
    await prisma.siteChatLead.update({
      where: { id: existing.id },
      data: {
        ...data,
        phone: phone ?? existing.phone,
        email: email ?? existing.email,
        company: data.company ?? existing.company,
        preferredTime: data.preferredTime ?? existing.preferredTime,
        message: [existing.message, data.message].filter(Boolean).join('\n---\n').slice(0, 3000) || null,
      },
    });
    return { ok: true, id: existing.id, duplicate: true };
  }

  const lead = await prisma.siteChatLead.create({ data });
  await countLead(now).catch(() => {});
  void notifyOwner(lead.id).catch(() => {});
  return { ok: true, id: lead.id, duplicate: false };
}

/** Emails the new lead to the team. A failure never loses the lead (it is already stored). */
export async function notifyOwner(leadId: string): Promise<boolean> {
  const lead = await prisma.siteChatLead.findUnique({ where: { id: leadId } });
  if (!lead) return false;
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    if (process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') {
      logger.error('[ADMIN_ALERT][SITE_CHAT] RESEND_API_KEY is not set: a new website lead was saved but not emailed (see admin console → Website leads)');
    }
    return false;
  }
  try {
    const result = await new Resend(key).emails.send({
      from: process.env.RESEND_FROM_EMAIL || 'Claritiy Voice <notifications@claritiy.com>',
      to: process.env.CONTACT_TO_EMAIL || ADMIN_EMAIL,
      ...(lead.email ? { replyTo: lead.email } : {}),
      subject: `New website lead: ${oneLine(lead.name).slice(0, 80)}`,
      text: [
        `Name: ${lead.name}`,
        `Phone: ${lead.phone || '-'}`,
        `Email: ${lead.email || '-'}`,
        `Company: ${lead.company || '-'}`,
        `Best time to call: ${lead.preferredTime || '-'}`,
        `From: website assistant (${lead.channel})`,
        '',
        'Message:',
        lead.message || '-',
        '',
        `Consent (${lead.consentVersion}) given ${lead.consentAt.toISOString()}: ${lead.consentText}`,
        '',
        'Manage this lead in the admin console → Website leads.',
      ].join('\n'),
    });
    if (result.error) {
      logger.error('[SITE_CHAT] lead email refused by the email provider', { error: String(result.error.message || result.error).slice(0, 160) });
      return false;
    }
    await prisma.siteChatLead.update({ where: { id: leadId }, data: { notifiedAt: new Date() } });
    return true;
  } catch (err: any) {
    logger.error('[SITE_CHAT] lead email failed', { error: String(err?.message || err).slice(0, 160) });
    return false;
  }
}

// ─── Admin console ──────────────────────────────────────────────────────────

export async function listLeads(opts: { status?: string; q?: string; page: number; pageSize: number }) {
  const where: any = {};
  if (opts.status && (LEAD_STATUSES as readonly string[]).includes(opts.status)) where.status = opts.status;
  const q = opts.q?.trim();
  if (q) {
    where.OR = [
      { name: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      { phone: { contains: q.replace(/[^\d+]/g, '') || q } },
      { company: { contains: q, mode: 'insensitive' } },
    ];
  }
  const [total, leads, counts] = await Promise.all([
    prisma.siteChatLead.count({ where }),
    prisma.siteChatLead.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (opts.page - 1) * opts.pageSize,
      take: opts.pageSize,
      select: { id: true, name: true, phone: true, email: true, company: true, message: true, preferredTime: true, channel: true, status: true, consentVersion: true, consentAt: true, notifiedAt: true, createdAt: true, updatedAt: true },
    }),
    prisma.siteChatLead.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);
  return {
    total,
    page: opts.page,
    pageSize: opts.pageSize,
    leads,
    counts: Object.fromEntries(LEAD_STATUSES.map((s) => [s, counts.find((c) => c.status === s)?._count._all ?? 0])),
  };
}

type Ctx = { staff: StaffContext; reason: string; ip?: string; userAgent?: string; requestId?: string };

export async function setLeadStatus(id: string, status: string, ctx: Ctx): Promise<boolean> {
  if (!(LEAD_STATUSES as readonly string[]).includes(status)) return false;
  return withAudit({ ...ctx, action: 'site_chat:lead_status', targetType: 'SiteChatLead', targetId: id }, async (tx) => {
    const lead = await tx.siteChatLead.findUnique({ where: { id }, select: { status: true } });
    if (!lead) return { result: false };
    await tx.siteChatLead.update({ where: { id }, data: { status } });
    return { result: true, before: { status: lead.status }, after: { status } };
  });
}

/** Erasure: the audit entry records that a lead was deleted, never what it contained. */
export async function deleteLead(id: string, ctx: Ctx): Promise<boolean> {
  return withAudit({ ...ctx, action: 'site_chat:lead_delete', targetType: 'SiteChatLead', targetId: id }, async (tx) => {
    const lead = await tx.siteChatLead.findUnique({ where: { id }, select: { createdAt: true, status: true } });
    if (!lead) return { result: false };
    // The sales CRM card made from this lead holds the same personal data: a prospect card is
    // erased with it; a card that now belongs to a customer account only loses the link.
    await tx.crmDeal.deleteMany({ where: { siteLeadId: id, userId: null } });
    await tx.crmDeal.updateMany({ where: { siteLeadId: id }, data: { siteLeadId: null } });
    await tx.siteChatLead.delete({ where: { id } });
    return { result: true, before: { createdAt: lead.createdAt, status: lead.status }, after: { deleted: true } };
  });
}

/** Retention: deletes leads not updated for LEAD_RETENTION_DAYS. Run hourly by DataRetentionJob. */
export async function purgeExpiredLeads(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - LEAD_RETENTION_DAYS * 86_400_000);
  const r = await prisma.siteChatLead.deleteMany({ where: { updatedAt: { lt: cutoff } } });
  if (r.count) logger.info('[SITE_CHAT] expired website leads deleted (12-month retention)', { count: r.count });
  return r.count;
}
