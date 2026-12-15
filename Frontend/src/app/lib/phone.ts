/**
 * Phone number validation for forms. The server repeats the same check
 * (server/src/utils/phoneValidator.ts) and is the source of truth; keep both in sync.
 *
 * Accepted: Indian mobile (10 digits starting 6–9, optional +91 / 91 / 0 prefix),
 * or any international number written with "+" and country code (8–15 digits).
 */

export type PhoneValidationResult =
  | { ok: true; e164: string }
  | { ok: false; error: string };

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

export function normalizePhoneNumber(input: unknown): PhoneValidationResult {
  if (typeof input !== "string" || input.trim() === "") {
    return { ok: false, error: "Contact number is required." };
  }

  const trimmed = input.trim();
  if (trimmed.length > 32 || /[^\d+\s\-().]/.test(trimmed)) {
    return { ok: false, error: "Contact number can contain only digits, spaces and a leading +." };
  }

  const compact = trimmed.replace(/[\s\-().]/g, "");
  const hasPlus = compact.startsWith("+");
  if (compact.indexOf("+", 1) !== -1) {
    return { ok: false, error: "Contact number can contain only digits, spaces and a leading +." };
  }
  const digits = trimmed.replace(/\D/g, "");

  if (hasPlus) {
    if (digits.startsWith("91")) {
      const national = digits.slice(2);
      return INDIAN_MOBILE.test(national)
        ? { ok: true, e164: `+91${national}` }
        : { ok: false, error: "Enter a valid Indian mobile number: 10 digits starting with 6, 7, 8 or 9." };
    }
    if (digits.length >= 8 && digits.length <= 15 && digits[0] !== "0") {
      return { ok: true, e164: `+${digits}` };
    }
    return { ok: false, error: "Enter a valid international number with country code, for example +14155550123." };
  }

  let national = digits;
  if (national.length === 11 && national.startsWith("0")) national = national.slice(1);
  else if (national.length === 12 && national.startsWith("91")) national = national.slice(2);

  if (INDIAN_MOBILE.test(national)) {
    return { ok: true, e164: `+91${national}` };
  }
  return {
    ok: false,
    error: "Enter a valid mobile number: 10 digits starting with 6, 7, 8 or 9, or include the country code (for example +14155550123).",
  };
}

/** Simple, strict-enough email shape check for forms; the server normalises and re-validates. */
export function isValidEmailFormat(input: string): boolean {
  const email = input.trim();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

/** Password policy for sign-up and password reset. Returns an error message, or null when acceptable. */
export function passwordPolicyError(password: string): string | null {
  if (password.length < 8) return "Password must be at least 8 characters.";
  if (password.length > 72) return "Password must be at most 72 characters.";
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return "Password must contain at least one letter and one number.";
  return null;
}

// ── Email typos ("gmial.com" → "gmail.com") ───────────────────────────────────

const POPULAR_EMAIL_DOMAINS = [
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "yahoo.in", "ymail.com", "rediffmail.com",
  "hotmail.com", "outlook.com", "outlook.in", "live.com", "msn.com", "icloud.com", "me.com",
  "protonmail.com", "proton.me", "zoho.com", "zohomail.in", "aol.com",
];

function editDistance(a: string, b: string): number {
  // Damerau-Levenshtein (optimal string alignment): swaps like "gmial" count as one edit.
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** "asha@gmial.com" → "asha@gmail.com"; null when the domain looks fine. Only a hint, never a block. */
export function suggestEmailCorrection(input: string): string | null {
  const email = input.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const domain = email.slice(at + 1);
  if (domain.length < 4 || POPULAR_EMAIL_DOMAINS.includes(domain)) return null;
  const limit = domain.length <= 9 ? 1 : 2;
  let best: { d: string; dist: number } | null = null;
  for (const d of POPULAR_EMAIL_DOMAINS) {
    const dist = editDistance(domain, d);
    if (dist <= limit && (!best || dist < best.dist)) best = { d, dist };
  }
  return best ? `${email.slice(0, at)}@${best.d}` : null;
}
