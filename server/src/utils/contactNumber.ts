/**
 * Contact number check for sign-up (server-side source of truth).
 * The sign-up form runs the same rules (Frontend/src/app/lib/phone.ts, validateContactNumber);
 * keep both in sync.
 *
 * Every country is accepted. The number is checked against that country's numbering plan
 * (libphonenumber metadata: number length and valid ranges), so "+44 12" or a
 * 9-digit US number is refused. India keeps its stricter rule: a 10-digit mobile starting 6-9.
 *
 * Input: the number in international form (+<code><number>), or a national number plus an
 * ISO country code ("GB", "US", ...). Older clients that send only "98765 43210" are
 * still read as Indian numbers, as before.
 *
 * This is used for the sign-up contact number only. Numbers we dial (calls, batches,
 * WhatsApp) keep using utils/phoneValidator.ts.
 */
import { parsePhoneNumberFromString, isSupportedCountry, type CountryCode } from 'libphonenumber-js';

export type ContactNumberResult =
  | { ok: true; e164: string; country: string | null }
  | { ok: false; error: string };

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code;
  } catch {
    return code;
  }
}

export function validateContactNumber(input: unknown, country?: unknown): ContactNumberResult {
  if (typeof input !== 'string' || input.trim() === '') {
    return { ok: false, error: 'Contact number is required.' };
  }
  const trimmed = input.trim();
  if (trimmed.length > 32 || /[^\d+\s\-().]/.test(trimmed)) {
    return { ok: false, error: 'Contact number can contain only digits, spaces and a leading +.' };
  }
  const compact = trimmed.replace(/[\s\-().]/g, '');
  if (compact.indexOf('+', 1) !== -1) {
    return { ok: false, error: 'Contact number can contain only digits, spaces and a leading +.' };
  }

  const selected = typeof country === 'string' && isSupportedCountry(country.toUpperCase())
    ? (country.toUpperCase() as CountryCode)
    : undefined;
  if (typeof country === 'string' && country !== '' && !selected) {
    return { ok: false, error: 'Please choose your country code from the list.' };
  }
  // No "+" and no country: the old form only took Indian numbers, so read it as Indian.
  const defaultCountry: CountryCode = selected || 'IN';
  const parsed = parsePhoneNumberFromString(compact, defaultCountry);
  if (!parsed) {
    return { ok: false, error: 'Enter a valid phone number for the country you chose.' };
  }

  if (parsed.countryCallingCode === '91') {
    return INDIAN_MOBILE.test(parsed.nationalNumber)
      ? { ok: true, e164: `+91${parsed.nationalNumber}`, country: 'IN' }
      : { ok: false, error: 'Enter a valid Indian mobile number: 10 digits starting with 6, 7, 8 or 9.' };
  }
  if (!parsed.isValid()) {
    const where = parsed.country || selected;
    return {
      ok: false,
      error: where
        ? `This doesn't look like a valid ${countryName(where)} number. Check the number of digits.`
        : 'This doesn\'t look like a valid phone number. Check the country code and the number of digits.',
    };
  }
  return { ok: true, e164: parsed.number, country: parsed.country || selected || null };
}
