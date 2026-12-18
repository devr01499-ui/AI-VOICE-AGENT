/**
 * Two short-lived notes kept across the round trip to Google (owner request 2026-12-18):
 *
 * 1. One-click Google sign-up. The sign-in card says, right under "Continue with Google", that
 *    continuing means agreeing to the Terms of Service and Privacy Policy. Pressing the button is that
 *    agreement, so it is noted here before the redirect and recorded with the server on return
 *    (GlobalConsentModal). A new Google user then lands straight in the dashboard instead of on a
 *    second consent box. Without the note (other tab, storage blocked, an email sign-in) the consent
 *    box still shows, so no account is ever left without a consent record.
 * 2. Return to the Product Guide. The guide is for account holders only; a visitor who signs in from
 *    /guide comes back to it. Google always returns to /dashboard (the address registered with the
 *    login provider), so the wish to go back to the guide is noted here.
 *
 * Each note is read once (reading removes it) and expires after 30 minutes, so an old leftover can
 * never act on a later visit.
 */
const GOOGLE_CONSENT_KEY = 'cv_google_continue_consent';
const GUIDE_RETURN_KEY = 'cv_return_to_guide';
export const SIGN_IN_INTENT_TTL_MS = 30 * 60 * 1000;
/** Stored as the consent record's version, so a record made this way can be told apart. */
export const GOOGLE_CONTINUE_CONSENT_VERSION = 'v1.0-google-continue';

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function remember(key: string): void {
  try {
    storage()?.setItem(key, String(Date.now()));
  } catch {
    // storage blocked: the visitor sees the consent box / lands on the dashboard instead
  }
}

function take(key: string, now: number): boolean {
  const s = storage();
  if (!s) return false;
  let raw: string | null = null;
  try {
    raw = s.getItem(key);
    s.removeItem(key);
  } catch {
    return false;
  }
  const at = Number(raw);
  return raw !== null && Number.isFinite(at) && now - at >= 0 && now - at <= SIGN_IN_INTENT_TTL_MS;
}

export const rememberGoogleContinueConsent = (): void => remember(GOOGLE_CONSENT_KEY);
export const takeGoogleContinueConsent = (now: number = Date.now()): boolean => take(GOOGLE_CONSENT_KEY, now);
export const rememberGuideReturn = (): void => remember(GUIDE_RETURN_KEY);
export const takeGuideReturn = (now: number = Date.now()): boolean => take(GUIDE_RETURN_KEY, now);
