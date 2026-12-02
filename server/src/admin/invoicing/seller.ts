/**
 * The seller details printed on proforma and tax invoices (docs/INVOICING.md). Stored in
 * admin_settings under "invoice_seller"; only the owner edits them. COMPANY_GSTIN (env) stays as
 * the GSTIN fallback so website invoices keep working before the panel is filled in.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { withAudit } from '../audit';
import type { StaffContext } from '../../middleware/requireStaff';
import { GST_STATES, isValidGstin } from './gst';

export const SELLER_SETTING_KEY = 'invoice_seller';

export interface SellerProfile {
  legalName: string;
  tradeName: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  pincode: string;
  stateCode: string | null;
  gstin: string | null;
  pan: string;
  email: string;
  phone: string;
  website: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankName: string;
  upiId: string;
  defaultSac: string;
  terms: string;
}

const DEFAULTS: SellerProfile = {
  legalName: '', tradeName: 'Claritiy Voice', addressLine1: '', addressLine2: '', city: '', pincode: '', stateCode: null,
  gstin: null, pan: '', email: '', phone: '', website: 'www.claritiy.com', bankAccountName: '', bankAccountNumber: '',
  bankIfsc: '', bankName: '', upiId: '', defaultSac: '998413', terms: '',
};

type Db = Prisma.TransactionClient | typeof prisma;

/** Saved details, with the GSTIN falling back to COMPANY_GSTIN and the state taken from the GSTIN. */
export async function getSellerProfile(db: Db = prisma): Promise<SellerProfile> {
  const row = await db.adminSetting.findUnique({ where: { key: SELLER_SETTING_KEY } });
  const saved = (row?.value && typeof row.value === 'object' ? row.value : {}) as Partial<SellerProfile>;
  const merged: SellerProfile = { ...DEFAULTS, ...saved };
  // Saved details decide, including a GSTIN cleared on purpose ("not registered", owner 2026-12-02);
  // COMPANY_GSTIN is only the fallback while the seller details were never saved with a GSTIN field.
  const envGstin = (process.env.COMPANY_GSTIN || '').trim().toUpperCase();
  const savedHasGstin = Object.prototype.hasOwnProperty.call(saved, 'gstin');
  merged.gstin = ((savedHasGstin ? saved.gstin : envGstin) || '').trim().toUpperCase() || null;
  if (merged.gstin && GST_STATES[merged.gstin.slice(0, 2)]) merged.stateCode = merged.gstin.slice(0, 2);
  return merged;
}

/** Every invoice (with or without GST) names the seller: legal name and address. */
export function hasInvoiceDetails(s: SellerProfile): boolean {
  return Boolean(s.legalName.trim() && s.addressLine1.trim());
}

/**
 * A tax invoice needs the supplier's GSTIN, legal name, address and state (GST rule 46). Without
 * them the document is issued as a payment receipt, never as a tax invoice with missing details.
 */
export function isTaxInvoiceReady(s: SellerProfile): boolean {
  return Boolean(s.gstin && s.legalName.trim() && s.addressLine1.trim() && s.stateCode);
}

export class SellerError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

const LIMITS: Record<keyof SellerProfile, number> = {
  legalName: 200, tradeName: 120, addressLine1: 200, addressLine2: 200, city: 80, pincode: 6, stateCode: 2, gstin: 15,
  pan: 10, email: 200, phone: 20, website: 120, bankAccountName: 120, bankAccountNumber: 20, bankIfsc: 11, bankName: 120,
  upiId: 100, defaultSac: 8, terms: 1000,
};

/** Validates and saves the seller details (owner only; audited with before/after). */
export async function updateSellerProfile(input: any, ctx: { staff: StaffContext; ip?: string; userAgent?: string; requestId?: string }) {
  const out: Partial<SellerProfile> = {};
  for (const key of Object.keys(LIMITS) as (keyof SellerProfile)[]) {
    const raw = input?.[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') throw new SellerError(400, 'INVALID_INPUT', `${key} must be text.`);
    const v = raw.trim();
    if (v.length > LIMITS[key]) throw new SellerError(400, 'INVALID_INPUT', `${key} is too long (max ${LIMITS[key]} characters).`);
    (out as any)[key] = v;
  }
  if (out.gstin) {
    out.gstin = out.gstin.toUpperCase();
    if (!isValidGstin(out.gstin)) throw new SellerError(400, 'INVALID_GSTIN', 'The GSTIN is not valid (format or check digit).');
  }
  if (out.gstin === '') out.gstin = null;
  if (out.stateCode && !GST_STATES[out.stateCode]) throw new SellerError(400, 'INVALID_STATE', 'Unknown GST state code.');
  if (out.stateCode === '') out.stateCode = null;
  if (out.pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(out.pan.toUpperCase())) throw new SellerError(400, 'INVALID_PAN', 'The PAN is not valid.');
  if (out.pan) out.pan = out.pan.toUpperCase();
  if (out.gstin && out.pan && out.gstin.slice(2, 12) !== out.pan) throw new SellerError(400, 'PAN_MISMATCH', 'The PAN does not match the GSTIN.');
  if (out.pincode && !/^[1-9][0-9]{5}$/.test(out.pincode)) throw new SellerError(400, 'INVALID_PINCODE', 'The PIN code must be 6 digits.');
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new SellerError(400, 'INVALID_EMAIL', 'The email address is not valid.');
  if (out.bankIfsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(out.bankIfsc.toUpperCase())) throw new SellerError(400, 'INVALID_IFSC', 'The IFSC is not valid.');
  if (out.bankIfsc) out.bankIfsc = out.bankIfsc.toUpperCase();
  if (out.defaultSac && !/^\d{4,8}$/.test(out.defaultSac)) throw new SellerError(400, 'INVALID_SAC', 'The SAC code must be 4-8 digits.');
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 3) throw new SellerError(400, 'REASON_REQUIRED', 'Say why the details change (3+ characters).');

  const before = await prisma.adminSetting.findUnique({ where: { key: SELLER_SETTING_KEY } });
  const next = { ...((before?.value as object) || {}), ...out };
  await withAudit(
    { staff: ctx.staff, ip: ctx.ip, userAgent: ctx.userAgent, requestId: ctx.requestId, action: 'invoices:seller_update', targetType: 'AdminSetting', targetId: SELLER_SETTING_KEY, reason },
    async (tx) => {
      await tx.adminSetting.upsert({
        where: { key: SELLER_SETTING_KEY },
        create: { key: SELLER_SETTING_KEY, value: next as Prisma.InputJsonValue, updatedBy: ctx.staff.email },
        update: { value: next as Prisma.InputJsonValue, updatedBy: ctx.staff.email },
      });
      return { result: null, before: before?.value ?? null, after: next };
    }
  );
  return getSellerProfile();
}
