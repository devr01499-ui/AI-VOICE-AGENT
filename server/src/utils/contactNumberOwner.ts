import { prisma } from '../lib/prisma';

/**
 * One mobile number, one account (owner rule 2026-12-16): a contact number already on one Claritiy
 * account is never accepted for another account, whatever the email. Enforced on the server at every
 * place a number is written: the sign-up check, the first sign-in that creates the account row, the
 * later profile sync from sign-up metadata, and the admin edit. Comparison is on E.164, plus the
 * older stored forms of the same number, so a different spelling of one number is still one number.
 */
export const CONTACT_NUMBER_TAKEN_CODE = 'DUPLICATE_CONTACT_NUMBER';
export const CONTACT_NUMBER_TAKEN_MESSAGE =
  'This mobile number is already linked to another Claritiy account. Each mobile number can be used for one account only. Sign in to that account, or use a different mobile number.';

/** The stored spellings of one E.164 number (rows written before numbers were normalised). */
export function contactNumberVariants(e164: string): string[] {
  const clean = String(e164 || '').trim();
  if (!/^\+\d{6,15}$/.test(clean)) return [];
  const digits = clean.slice(1);
  const forms = new Set<string>([clean, digits]);
  if (digits.startsWith('91') && digits.length === 12) {
    const national = digits.slice(2);
    forms.add(national);
    forms.add(`0${national}`);
    forms.add(`+91 ${national}`);
    forms.add(`+91-${national}`);
  }
  return [...forms];
}

/** True when another account (not `exceptUserId`) already holds this number. */
export async function contactNumberTakenByOther(e164: string | null | undefined, exceptUserId?: string): Promise<boolean> {
  const forms = contactNumberVariants(String(e164 || ''));
  if (forms.length === 0) return false;
  const other = await prisma.user.findFirst({
    where: { contactNumber: { in: forms }, ...(exceptUserId ? { id: { not: exceptUserId } } : {}) },
    select: { id: true },
  });
  return Boolean(other);
}
