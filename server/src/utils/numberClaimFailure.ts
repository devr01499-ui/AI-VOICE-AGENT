/**
 * What a customer and the owner are told when claiming the number included in a plan fails at the
 * carrier (POST /numbers/claim and /numbers/plivo/claim).
 *
 * The claim is billed to OUR carrier wallet, not to the customer. When that wallet is short the
 * carrier refuses the purchase; the customer must never be told to "add balance" (they cannot,
 * and it is not their account) and the owner must find out at once to top up and finish the claim.
 * (Live case 2026-12-17: the carrier confirmed a negative main wallet blocks number purchases.)
 */

export type ClaimFailureCode =
  | 'KYC_NOT_VERIFIED'
  | 'ASSIGNMENT_FAILED'
  | 'SUBACCOUNT_FAILED'
  | 'NUMBER_UNAVAILABLE'
  | 'INSUFFICIENT_FUNDS'
  | 'PROVIDER_ERROR';

export interface ClaimFailure {
  /** Stable code sent to the frontend (unchanged names, existing screens and tests rely on them). */
  code: ClaimFailureCode;
  /** Plain text for the customer. */
  message: string;
  /** Whether the customer can simply try again. */
  retryable: boolean;
  /** The owner must act (top up the carrier wallet, finish the assignment): raise an admin alert. */
  ownerMustAct: boolean;
  /** Short title for the customer's notification bell. */
  customerTitle: string;
}

export const CARRIER_WALLET_SHORT_MESSAGE =
  'We could not set up your number just now. This is on our side, not a problem with your account: our team has been alerted and will finish it for you within one working day. You do not need to pay anything.';

/** True when the carrier refused because our own wallet is short (balance / funds / credit). */
export function isCarrierWalletShort(rawError: string): boolean {
  return /\b(balance|funds?|credit|insufficient|recharge)\b/i.test(rawError);
}

export function describeClaimFailure(rawError: unknown): ClaimFailure {
  const raw = String(rawError ?? '');
  if (/kyc|aadhaar/i.test(raw)) {
    return {
      code: 'KYC_NOT_VERIFIED',
      message: 'Your KYC verification is required before claiming an Indian phone number. Please complete KYC verification in Settings.',
      retryable: false,
      ownerMustAct: false,
      customerTitle: 'Complete KYC to get your number',
    };
  }
  if (/assignment|\bDID\b|assign/.test(raw)) {
    return {
      code: 'ASSIGNMENT_FAILED',
      message: 'Your number was reserved but could not be connected to your account yet. Our team has been alerted and will finish it for you.',
      retryable: true,
      ownerMustAct: true,
      customerTitle: 'Your number is not set up yet',
    };
  }
  if (/subaccount|sub-account/i.test(raw)) {
    return {
      code: 'SUBACCOUNT_FAILED',
      message: 'We could not prepare your calling account just now. Please try again in a few minutes.',
      retryable: true,
      ownerMustAct: false,
      customerTitle: 'Your number is not set up yet',
    };
  }
  // Checked before "unavailable": a short wallet is often worded "insufficient balance, purchase unavailable".
  if (isCarrierWalletShort(raw)) {
    return {
      code: 'INSUFFICIENT_FUNDS',
      message: CARRIER_WALLET_SHORT_MESSAGE,
      retryable: false,
      ownerMustAct: true,
      customerTitle: 'Your number is being set up by our team',
    };
  }
  if (/not found|inventory|price changed|unavailable/i.test(raw)) {
    return {
      code: 'NUMBER_UNAVAILABLE',
      message: 'This phone number is no longer available. Please select another number.',
      retryable: true,
      ownerMustAct: false,
      customerTitle: 'Please choose another number',
    };
  }
  return {
    code: 'PROVIDER_ERROR',
    message: 'Unable to complete phone number provisioning. Please try again.',
    retryable: true,
    ownerMustAct: false,
    customerTitle: 'Your number is not set up yet',
  };
}

/** Text of the admin-console alert (never shown to a customer). Carrier names are fine here. */
export function ownerClaimAlertText(failure: ClaimFailure, ctx: { userId: string; carrier: string; numberRef: string; rawError: string }): { title: string; message: string } {
  if (failure.code === 'INSUFFICIENT_FUNDS') {
    return {
      title: `Carrier wallet short: number claim refused (${ctx.carrier})`,
      message: `A paid customer (user ${ctx.userId}) could not claim number ${ctx.numberRef}: ${ctx.carrier} refused because the main wallet balance is too low. Top up the ${ctx.carrier} wallet, then ask the customer to claim again (or claim it for them). Carrier said: ${ctx.rawError.slice(0, 300)}`,
    };
  }
  return {
    title: `Number claim needs attention (${failure.code})`,
    message: `Customer user ${ctx.userId}, number ${ctx.numberRef}, ${ctx.carrier}: ${ctx.rawError.slice(0, 300)}`,
  };
}
