/**
 * Phone numbers for every country (libphonenumber metadata). Loaded on demand: only the
 * sign-up form needs it, so it stays out of the first page load.
 */
import { getCountries, getCountryCallingCode, isSupportedCountry, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";

// ── Sign-up contact number: every country ─────────────────────────────────────
// Same rules as the server (server/src/utils/contactNumber.ts); keep both in sync.
// The number is checked against the chosen country's numbering plan (libphonenumber metadata);
// India keeps its stricter rule: a 10-digit mobile starting with 6, 7, 8 or 9.

export interface CountryOption {
  code: CountryCode;
  name: string;
  dial: string;
}

let countryCache: CountryOption[] | null = null;

/** Every country with a phone code, India first, then A to Z by English name. */
export function countryOptions(): CountryOption[] {
  if (countryCache) return countryCache;
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    names = null;
  }
  const all = getCountries().map((code) => ({
    code,
    name: names?.of(code) || code,
    dial: `+${getCountryCallingCode(code)}`,
  }));
  all.sort((a, b) => a.name.localeCompare(b.name, "en"));
  const india = all.find((c) => c.code === "IN");
  countryCache = india ? [india, ...all.filter((c) => c.code !== "IN")] : all;
  return countryCache;
}

export type ContactNumberResult =
  | { ok: true; e164: string; country: CountryCode }
  | { ok: false; error: string };

/** Validates a national number for the chosen country. Returns E.164 on success. */
export function validateContactNumber(national: string, country: string): ContactNumberResult {
  const trimmed = (national || "").trim();
  if (!trimmed) return { ok: false, error: "Contact number is required." };
  if (trimmed.length > 32 || /[^\d+\s\-().]/.test(trimmed)) {
    return { ok: false, error: "Contact number can contain only digits, spaces and a leading +." };
  }
  const compact = trimmed.replace(/[\s\-().]/g, "");
  if (compact.indexOf("+", 1) !== -1) {
    return { ok: false, error: "Contact number can contain only digits, spaces and a leading +." };
  }
  if (!isSupportedCountry(country)) return { ok: false, error: "Please choose your country code from the list." };
  const parsed = parsePhoneNumberFromString(compact, country);
  if (!parsed) return { ok: false, error: "Enter a valid phone number for the country you chose." };
  if (parsed.countryCallingCode === "91") {
    return /^[6-9]\d{9}$/.test(parsed.nationalNumber)
      ? { ok: true, e164: `+91${parsed.nationalNumber}`, country: "IN" }
      : { ok: false, error: "Enter a valid Indian mobile number: 10 digits starting with 6, 7, 8 or 9." };
  }
  if (!parsed.isValid()) {
    const name = countryOptions().find((c) => c.code === (parsed.country || country))?.name || "phone";
    return { ok: false, error: `This doesn't look like a valid ${name} number. Check the number of digits.` };
  }
  return { ok: true, e164: parsed.number, country: (parsed.country || country) as CountryCode };
}

/** Pretty national form for display next to the country code ("98765 43210", "7911 123456"). */
export function formatNationalNumber(national: string, country: string): string {
  if (!isSupportedCountry(country)) return national;
  const parsed = parsePhoneNumberFromString(national.replace(/[\s\-().]/g, ""), country);
  if (!parsed || (!parsed.isValid() && parsed.countryCallingCode !== "91")) return national;
  return parsed.formatInternational().replace(/^\+\d+\s*/, "");
}

/** A pasted "+44 7911 123456" picks the country for the customer. */
export function splitInternationalNumber(input: string): { country: CountryCode; national: string } | null {
  const compact = input.trim().replace(/[\s\-().]/g, "");
  if (!compact.startsWith("+")) return null;
  const parsed = parsePhoneNumberFromString(compact);
  if (!parsed?.country) return null;
  return { country: parsed.country, national: parsed.nationalNumber };
}
