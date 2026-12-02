/**
 * PDF documents for admin invoicing (docs/INVOICING.md): proforma invoice, GST tax invoice and
 * payment receipt, drawn with pdfkit (pure JavaScript, no browser on the server). Noto Sans (SIL
 * OFL, server/assets/fonts) is embedded so the rupee sign prints.
 */
import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { GST_STATES, InvoiceLine, amountInWords, formatPaise, lineTaxables } from './gst';
import type { SellerProfile } from './seller';

export interface PdfParty {
  name: string;
  company?: string | null;
  email?: string | null;
  phone?: string | null;
  gstin?: string | null;
  address?: string | null;
  stateCode?: string | null;
}

export interface PdfModel {
  /** invoice: issued by a seller without a GSTIN (no GST charged). */
  kind: 'proforma' | 'tax_invoice' | 'invoice';
  number: string;
  date: Date;
  dueDate?: Date | null;
  /** UNPAID / PAID / CANCELLED / EXPIRED / REFUNDED */
  status: string;
  seller: SellerProfile;
  buyer: PdfParty;
  lines: InvoiceLine[];
  gstRate: number;
  /** none: the seller is not GST-registered, so no tax lines at all. */
  gstMode: 'intra' | 'inter' | 'unknown' | 'none';
  listPaise: number;
  discountPaise: number;
  totalPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  payUrl?: string | null;
  linkExpiresAt?: Date | null;
  payment?: { method: string; reference?: string | null; paidAt?: Date | null } | null;
  proformaNumber?: string | null;
  notes?: string | null;
}

function fontDir(): string {
  const candidates = [
    path.resolve(__dirname, '../../../assets/fonts'),
    path.resolve(process.cwd(), 'assets/fonts'),
    path.resolve(process.cwd(), 'server/assets/fonts'),
  ];
  const found = candidates.find((d) => fs.existsSync(path.join(d, 'NotoSans-Regular.ttf')));
  if (!found) throw new Error('PDF fonts not found (server/assets/fonts/NotoSans-Regular.ttf)');
  return found;
}

const IST_DATE = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
export const istDate = (d: Date) => IST_DATE.format(d);
const METHOD_LABEL: Record<string, string> = { razorpay: 'Razorpay (online)', bank_transfer: 'Bank transfer', upi: 'UPI', cheque: 'Cheque', cash: 'Cash' };
export const methodLabel = (m: string) => METHOD_LABEL[m] || m;

const INK = '#121212';
const MUTED = '#5E5A52';
const LINE = '#CBC8BE';
const SOFT = '#F4F3EF';

/** Renders the document to a PDF buffer. */
export function renderInvoicePdf(m: PdfModel): Promise<Buffer> {
  const fonts = fontDir();
  const noGst = m.gstMode === 'none';
  const title = m.kind === 'proforma' ? 'PROFORMA INVOICE' : m.kind === 'tax_invoice' ? 'TAX INVOICE' : 'INVOICE';
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `${title} ${m.number}`, Author: m.seller.legalName || m.seller.tradeName || 'Claritiy Voice' } });
  doc.registerFont('R', path.join(fonts, 'NotoSans-Regular.ttf'));
  doc.registerFont('B', path.join(fonts, 'NotoSans-Bold.ttf'));
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const L = 40;
  const W = 515;
  const R = L + W;
  const bottom = 842 - 40;
  const s = m.seller;

  // ── Header: seller (left), document (right) ──
  doc.font('B').fontSize(16).fillColor(INK).text(s.tradeName || s.legalName || 'Claritiy Voice', L, 40, { width: 300 });
  doc.font('R').fontSize(8.5).fillColor(MUTED);
  const sellerLines = [
    s.legalName && s.legalName !== s.tradeName ? s.legalName : '',
    s.addressLine1, s.addressLine2,
    [s.city, s.pincode].filter(Boolean).join(' '),
    s.stateCode ? `${GST_STATES[s.stateCode] || ''} (State code ${s.stateCode})` : '',
    [s.gstin ? `GSTIN: ${s.gstin}` : '', s.pan ? `PAN: ${s.pan}` : ''].filter(Boolean).join('   '),
    [s.email, s.phone, s.website].filter(Boolean).join('  ·  '),
  ].filter((x) => x && x.trim());
  doc.text(sellerLines.join('\n'), L, doc.y + 2, { width: 300, lineGap: 1 });
  const leftEnd = doc.y;

  doc.font('B').fontSize(15).fillColor(INK).text(title, R - 220, 40, { width: 220, align: 'right' });
  doc.font('R').fontSize(9).fillColor(INK);
  const meta = [`No. ${m.number}`, `Date: ${istDate(m.date)}`];
  if (m.kind === 'proforma' && m.dueDate) meta.push(`Due: ${istDate(m.dueDate)}`);
  if (m.proformaNumber) meta.push(`Against proforma ${m.proformaNumber}`);
  doc.text(meta.join('\n'), R - 220, doc.y + 2, { width: 220, align: 'right', lineGap: 1 });
  const pill = m.status.toUpperCase();
  const pillColor = pill === 'PAID' ? '#047857' : pill === 'UNPAID' ? '#B45309' : MUTED;
  doc.font('B').fontSize(8);
  const pillW = doc.widthOfString(pill) + 14;
  const pillY = doc.y + 6;
  doc.roundedRect(R - pillW, pillY, pillW, 16, 3).fill(pillColor);
  doc.fillColor('#FFFFFF').text(pill, R - pillW, pillY + 4, { width: pillW, align: 'center' });
  let y = Math.max(leftEnd, pillY + 16) + 14;
  doc.moveTo(L, y).lineTo(R, y).lineWidth(1).strokeColor(INK).stroke();
  y += 12;

  // ── Bill to (left), supply details (right) ──
  const b = m.buyer;
  doc.font('B').fontSize(8).fillColor(MUTED).text('BILL TO', L, y);
  doc.font('B').fontSize(10.5).fillColor(INK).text(b.company || b.name, L, doc.y + 2, { width: 300 });
  doc.font('R').fontSize(8.5).fillColor(INK);
  const buyerLines = [
    b.company ? b.name : '',
    b.address || '',
    b.gstin ? `GSTIN: ${b.gstin}` : noGst ? '' : 'GSTIN: Unregistered',
    [b.email, b.phone].filter(Boolean).join('  ·  '),
  ].filter((x) => x && x.trim());
  doc.text(buyerLines.join('\n'), L, doc.y + 1, { width: 300, lineGap: 1 });
  const billEnd = doc.y;

  const pos = b.stateCode ? `${GST_STATES[b.stateCode] || b.stateCode} (${b.stateCode})` : '-';
  // Place of supply and reverse charge are GST fields; without GST they are left out.
  const right: [string, string][] = noGst ? [] : [['Place of supply', pos], ['Reverse charge', 'No']];
  if (m.payment && m.kind !== 'proforma') {
    right.push(['Paid', `${m.payment.paidAt ? istDate(m.payment.paidAt) : ''} · ${methodLabel(m.payment.method)}`]);
    if (m.payment.reference) right.push(['Reference', m.payment.reference]);
  }
  let ry = y;
  for (const [k, v] of right) {
    doc.font('B').fontSize(8).fillColor(MUTED).text(k.toUpperCase(), R - 220, ry, { width: 90 });
    doc.font('R').fontSize(8.5).fillColor(INK).text(v, R - 130, ry, { width: 130, align: 'right' });
    ry = Math.max(doc.y, ry + 12) + 2;
  }
  y = Math.max(billEnd, ry) + 14;

  // ── Line items ──
  const cols = [
    { k: '#', w: 22, a: 'left' as const },
    { k: 'Description', w: 205, a: 'left' as const },
    { k: 'SAC', w: 48, a: 'left' as const },
    { k: 'Qty', w: 34, a: 'right' as const },
    { k: noGst ? 'Rate' : 'Rate (incl. GST)', w: 76, a: 'right' as const },
    { k: 'Disc.', w: 40, a: 'right' as const },
    { k: 'Amount', w: 90, a: 'right' as const },
  ];
  const drawHeader = () => {
    doc.rect(L, y, W, 18).fill(INK);
    let x = L;
    doc.font('B').fontSize(7.5).fillColor('#FFFFFF');
    for (const c of cols) { doc.text(c.k, x + 4, y + 5, { width: c.w - 8, align: c.a }); x += c.w; }
    y += 18;
  };
  drawHeader();
  m.lines.forEach((ln, i) => {
    const cells = [
      String(i + 1),
      ln.description + (ln.kind === 'plan' && ln.minutes ? `\n${ln.minutes.toLocaleString('en-IN')} calling minutes` : ''),
      ln.sac,
      String(ln.quantity),
      formatPaise(ln.unitPaise),
      ln.discountPercent ? `${ln.discountPercent}%` : '-',
      formatPaise(ln.amountPaise),
    ];
    doc.font('R').fontSize(8.5);
    const h = Math.max(...cells.map((t, k) => doc.heightOfString(t, { width: cols[k].w - 8 }))) + 10;
    if (y + h > bottom - 160) { doc.addPage(); y = 40; drawHeader(); }
    if (i % 2 === 1) doc.rect(L, y, W, h).fill(SOFT);
    let x = L;
    doc.fillColor(INK);
    cells.forEach((t, k) => { doc.font(k === 1 ? 'B' : 'R').fontSize(8.5).fillColor(INK).text(t, x + 4, y + 5, { width: cols[k].w - 8, align: cols[k].a }); x += cols[k].w; });
    y += h;
    doc.moveTo(L, y).lineTo(R, y).lineWidth(0.5).strokeColor(LINE).stroke();
  });

  // ── Totals ──
  y += 10;
  if (y > bottom - 170) { doc.addPage(); y = 40; }
  const half = m.gstRate / 2;
  const rows: [string, string][] = [['Total before discount', `₹ ${formatPaise(m.listPaise)}`]];
  if (m.discountPaise > 0) rows.push(['Discount', `- ₹ ${formatPaise(m.discountPaise)}`]);
  if (!noGst) rows.push(['Taxable value', `₹ ${formatPaise(m.taxablePaise)}`]);
  if (noGst) rows.push(['GST', 'Not charged']);
  else if (m.gstMode === 'intra') { rows.push([`CGST @ ${half}%`, `₹ ${formatPaise(m.cgstPaise)}`]); rows.push([`SGST @ ${half}%`, `₹ ${formatPaise(m.sgstPaise)}`]); }
  else if (m.gstMode === 'inter') rows.push([`IGST @ ${m.gstRate}%`, `₹ ${formatPaise(m.igstPaise)}`]);
  else rows.push([`GST @ ${m.gstRate}%`, `₹ ${formatPaise(m.totalPaise - m.taxablePaise)}`]);
  const tx = R - 250;
  const totalsTop = y;
  for (const [k, v] of rows) {
    doc.font('R').fontSize(8.5).fillColor(MUTED).text(k, tx, y, { width: 150 });
    doc.fillColor(INK).text(v, tx + 150, y, { width: 100, align: 'right' });
    y += 14;
  }
  doc.rect(tx, y, 250, 24).fill(INK);
  doc.font('B').fontSize(10.5).fillColor('#FFFFFF').text(m.kind === 'proforma' ? 'Amount payable' : noGst ? 'Total' : 'Total (incl. GST)', tx + 8, y + 6, { width: 140 });
  doc.text(`₹ ${formatPaise(m.totalPaise)}`, tx + 140, y + 6, { width: 102, align: 'right' });
  y += 32;
  doc.font('B').fontSize(8).fillColor(MUTED).text('AMOUNT IN WORDS', L, totalsTop, { width: 230 });
  doc.font('R').fontSize(8.5).fillColor(INK).text(amountInWords(m.totalPaise), L, doc.y + 2, { width: 230 });
  const taxBreak = lineTaxables(m.lines, m.taxablePaise);
  if (m.lines.length > 1 && !noGst) {
    doc.font('R').fontSize(7.5).fillColor(MUTED).text(`Taxable value per line: ${taxBreak.map((t, i) => `#${i + 1} ₹ ${formatPaise(t)}`).join(', ')}`, L, doc.y + 6, { width: 230 });
  }
  y = Math.max(y, doc.y + 10);

  // ── How to pay (proforma) ──
  if (m.kind === 'proforma' && m.status.toUpperCase() !== 'PAID' && m.status.toUpperCase() !== 'CANCELLED') {
    if (y > bottom - 120) { doc.addPage(); y = 40; }
    const boxTop = y;
    doc.font('B').fontSize(9).fillColor(INK).text('How to pay', L + 10, y + 8);
    y = doc.y + 3;
    if (m.payUrl) {
      doc.font('R').fontSize(8.5).fillColor(INK).text('Pay online (UPI, cards, net banking): ', L + 10, y, { continued: true });
      doc.fillColor('#1D4ED8').text(m.payUrl, { link: m.payUrl, underline: true });
      if (m.linkExpiresAt) doc.fillColor(MUTED).text(`Link valid until ${istDate(m.linkExpiresAt)}.`, L + 10, doc.y + 1);
    }
    const bank = [
      s.bankAccountName ? `Account name: ${s.bankAccountName}` : '',
      s.bankAccountNumber ? `Account no.: ${s.bankAccountNumber}` : '',
      s.bankIfsc ? `IFSC: ${s.bankIfsc}` : '',
      s.bankName ? `Bank: ${s.bankName}` : '',
      s.upiId ? `UPI: ${s.upiId}` : '',
    ].filter(Boolean);
    if (bank.length) {
      doc.font('B').fontSize(8.5).fillColor(INK).text('Bank transfer', L + 10, doc.y + 4, { width: W - 20 });
      doc.font('R').fontSize(8.5).fillColor(INK).text(bank.join('\n'), L + 10, doc.y + 1, { width: W - 20, lineGap: 1 });
      doc.fillColor(MUTED).text(`Please quote ${m.number} as the payment reference.`, L + 10, doc.y + 1, { width: W - 20 });
    }
    if (!m.payUrl && !bank.length) doc.font('R').fontSize(8.5).fillColor(MUTED).text('Payment details will be shared with you separately.', L + 10, doc.y + 2);
    y = doc.y + 8;
    doc.rect(L, boxTop, W, y - boxTop).lineWidth(0.75).strokeColor(LINE).stroke();
    y += 10;
  }

  // ── Notes and terms ──
  // Payment terms belong on the payment request only; a paid tax invoice shows its notes.
  const terms = [m.notes || '', m.kind === 'proforma' ? s.terms || '' : ''].filter((t) => t.trim()).join('\n');
  if (terms) {
    if (y > bottom - 80) { doc.addPage(); y = 40; }
    doc.font('B').fontSize(8).fillColor(MUTED).text('NOTES AND TERMS', L, y);
    doc.font('R').fontSize(8).fillColor(INK).text(terms, L, doc.y + 2, { width: W });
    y = doc.y + 10;
  }

  // ── Footer ──
  const foot = m.kind === 'proforma'
    ? (noGst
      ? 'This is a proforma invoice (a request for payment). The supplier is not registered under GST, so no GST is charged.'
      : 'This is a proforma invoice, not a tax invoice. A GST tax invoice is issued when the payment is received.')
    : m.kind === 'tax_invoice'
      ? 'This is a computer-generated tax invoice.'
      : 'The supplier is not registered under GST, so no GST is charged on this invoice.';
  const pages = doc.bufferedPageRange();
  for (let p = pages.start; p < pages.start + pages.count; p++) {
    doc.switchToPage(p);
    // Written inside the bottom margin: lift the margin so pdfkit does not start a new page.
    const keep = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font('R').fontSize(7.5).fillColor(MUTED).text(foot, L, 842 - 28, { width: W - 70, lineBreak: false });
    doc.text(`Page ${p - pages.start + 1} of ${pages.count}`, R - 60, 842 - 28, { width: 60, align: 'right', lineBreak: false });
    doc.page.margins.bottom = keep;
  }
  doc.end();
  return done;
}
