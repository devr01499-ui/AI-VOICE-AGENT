/**
 * GST helpers for admin invoicing (docs/INVOICING.md). Pure functions, all money in integer paise.
 * A GST-registered seller: amounts include GST (as the website plan prices do); taxable value and
 * tax are worked back from the total. A seller without a GSTIN must not charge GST (CGST Act s.32):
 * mode "none", no tax lines, the total is the price.
 */

/** GST state / union territory codes (first two digits of a GSTIN = place of supply). */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Format and check digit of a GSTIN (so a typo is caught before it is printed on a tax invoice). */
export function isValidGstin(value: string): boolean {
  const g = String(value || '').trim().toUpperCase();
  if (!GSTIN_RE.test(g) || !GST_STATES[g.slice(0, 2)]) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === g[14];
}

export const GST_RATE = 18;
export const MAX_TOTAL_PAISE = 1_00_00_000 * 100; // ₹1 crore
export const MIN_TOTAL_PAISE = 100; // ₹1 (Razorpay minimum)
export const MAX_LINES = 20;

export interface InvoiceLine {
  kind: 'plan' | 'custom';
  description: string;
  sac: string;
  quantity: number;
  /** Price of one unit, GST included, in paise. */
  unitPaise: number;
  discountPercent: number;
  /** quantity × unit after discount, GST included, in paise. */
  amountPaise: number;
  planKey?: string;
  minutes?: number;
}

export type GstMode = 'intra' | 'inter' | 'none';

export interface Totals {
  gstMode: GstMode;
  listPaise: number;
  discountPaise: number;
  totalPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export function lineAmountPaise(unitPaise: number, quantity: number, discountPercent: number): number {
  return Math.round((unitPaise * quantity * (100 - discountPercent)) / 100);
}

/**
 * Totals of GST-inclusive lines; CGST+SGST when supplier and place of supply are the same state.
 * Not GST-registered: no tax at all, the taxable value is the total.
 */
export function computeTotals(lines: InvoiceLine[], sellerStateCode: string | null, buyerStateCode: string, gstRegistered = true): Totals {
  const listPaise = lines.reduce((s, l) => s + l.unitPaise * l.quantity, 0);
  const totalPaise = lines.reduce((s, l) => s + l.amountPaise, 0);
  if (!gstRegistered) {
    return { gstMode: 'none', listPaise, discountPaise: listPaise - totalPaise, totalPaise, taxablePaise: totalPaise, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  }
  const taxablePaise = Math.round((totalPaise * 100) / (100 + GST_RATE));
  const tax = totalPaise - taxablePaise;
  const intra = Boolean(sellerStateCode) && sellerStateCode === buyerStateCode;
  const cgst = intra ? Math.floor(tax / 2) : 0;
  return {
    gstMode: intra ? 'intra' : 'inter',
    listPaise,
    discountPaise: listPaise - totalPaise,
    totalPaise,
    taxablePaise,
    cgstPaise: cgst,
    sgstPaise: intra ? tax - cgst : 0,
    igstPaise: intra ? 0 : tax,
  };
}

/** Taxable value per line, adjusted so the lines add up to the document's taxable value exactly. */
export function lineTaxables(lines: InvoiceLine[], taxablePaise: number): number[] {
  const out = lines.map((l) => Math.round((l.amountPaise * 100) / (100 + GST_RATE)));
  const diff = taxablePaise - out.reduce((s, v) => s + v, 0);
  if (out.length) out[out.length - 1] += diff;
  return out;
}

/** "3,799.00" in the Indian digit grouping. */
export function formatPaise(paise: number): string {
  return (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function belowHundred(n: number): string {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
}
function belowThousand(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? belowHundred(r) : ''].filter(Boolean).join(' ');
}

/** Amount in words, Indian system: "Rupees Three Thousand Seven Hundred Ninety-Nine and Fifty Paise Only". */
export function amountInWords(paise: number): string {
  const rupees = Math.floor(paise / 100);
  const p = paise % 100;
  const parts: string[] = [];
  let n = rupees;
  const crore = Math.floor(n / 1_00_00_000); n %= 1_00_00_000;
  const lakh = Math.floor(n / 1_00_000); n %= 1_00_000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) parts.push(`${belowThousand(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (n) parts.push(belowThousand(n));
  const words = parts.join(' ') || 'Zero';
  return `Rupees ${words}${p ? ` and ${belowHundred(p)} Paise` : ''} Only`;
}
