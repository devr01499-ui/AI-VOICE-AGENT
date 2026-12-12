# Invoicing: proforma → payment → GST tax invoice

Owner request (2026-12-02): an invoice PDF generator in the admin console. It makes proforma and tax invoices, adds a Razorpay payment link, and tracks whether each one has been paid.

Owner decisions (2026-12-02):
- **Contents:** plans and custom lines.
- **Recipients:** customers and CRM leads.
- **Tax invoice timing:** issued automatically on a Razorpay payment, and also when an admin records an offline payment.
- **Delivery:** email plus download.

## Documents

| Document | Number series | Table | Legal status |
|---|---|---|---|
| Proforma invoice | `PI-FY26-27-0001` (its own series, per Indian financial year) | `proforma_invoices` | A quotation or payment request. It is **not** a tax invoice, and the PDF says so. |
| Tax invoice | `CLR-FY26-27-0001`. This is the **same** series as the website plan purchases, so one consecutive sequence (GST rule 46) covers every sale. | `invoices` | GST tax invoice when the seller has a GSTIN. Without one it is titled "Invoice" and carries no GST (see "Not GST-registered" below). |

A tax invoice is never edited after issue. A refund needs a credit note: that is not built yet, and is listed under Open items.

## Lifecycle

```
draft ──send──► sent ──(Razorpay payment_link.paid, signed, amount = total)──► paid
  │               │  ──(admin records an offline payment: method + reference)──► paid
  │               ├──(link expiry passes)──► expired   (can be re-sent with a new link)
  └──cancel───────┴──cancel──► cancelled  (the Razorpay link is cancelled too)

paid ──► tax invoice issued in the same database transaction as the payment record
     ──► plan line: minutes credited, plan tier and validity set, through the existing
         fulfilment path (idempotent per payment id)
         (a lead without an account: fulfilment "pending_account" until an admin attaches
          the proforma to the customer's account; minutes are then credited once)
     ──► tax invoice PDF emailed to the buyer (best effort, retried by the reconcile job)
```

## Money rules
## Not GST-registered (owner 2026-12-02: "currently we don't have GST but keep this option available")
- **Without a GSTIN the business must not charge GST** (CGST Act s.32). It then gets:
  - a plain proforma and invoice, with no CGST/SGST/IGST lines, no place of supply and no reverse-charge rows;
  - the price is the total, with the footer "The supplier is not registered under GST, so no GST is charged";
  - the buyer's state is optional.
- **Website purchases** in that period are also stored with gstRate 0 and the whole amount as the price.
- **Switching GST on:** the owner enters the GSTIN in Seller details. From then on new proformas add 18 % GST (CGST+SGST or IGST) and paid ones get a GST tax invoice. No code change is needed.
- **A draft made before the change** cannot be sent until it is edited and saved again, which recalculates the taxes. An expired one is cancelled and made again.
- **Payment arrives after the change:** the document is invoiced as the proforma said, and an [ADMIN_ALERT] asks the owner to check it with the CA.

## Money rules
- **Amounts include GST**, the same as the website plan prices. Each line is "amount incl. 18 % GST". The document shows the taxable value and the tax worked back from the total.
- **All maths is in integer paise.** Taxable value = round(total × 100 / 118). The tax is the total minus the taxable value. CGST = floor(tax / 2) and SGST = the rest; otherwise all of it is IGST.
- **CGST + SGST** applies when the buyer's state (place of supply) is the seller's state, otherwise IGST. The buyer's state comes from their GSTIN (first 2 digits) when one is given, otherwise from the state chosen on the form.
- **Plan lines** take the server price. A discount is allowed only within the staff member's discount cap (the same rule as payment links). Each document has at most one plan line, because one purchase sets one validity window.
- **Custom lines** carry a description, SAC code, quantity and unit amount. Limits: total ₹1 to ₹1 crore; at most 20 lines.
- **Payment checks:**
  - The Razorpay link is created for exactly the total.
  - The webhook pays the proforma only when the currency is INR and the amount equals the total; any mismatch is logged as a security alert and nothing is paid.
  - One Razorpay payment id can pay only one document (a unique constraint).

## Payment tracking
- **Only two paths mark a document paid:**
  - the signed Razorpay webhook (`payment_link.paid`), which is fail-closed and uses a timing-safe signature check;
  - an offline payment recorded by owner, admin or finance staff. That needs a method, a reference, a date and the exact amount, and it is written to the admin audit log.
- **A reconcile job** asks Razorpay about every sent proforma that has a link. It catches a missed webhook and also finishes any paid document whose tax invoice or email did not complete.
- **CRM:** "Request invoice → approve" creates a proforma. The four-eyes rule, the server price and the discount cap are unchanged. The deal still moves to Won when the payment-link row turns paid.

## Website payments: invoice emailed and shown in the console (owner 2026-12-12)
Owner request: "even when client makes the payment directly through billing section, once the payment is confirmed, the decided features and credits get added to client's account, send them tax invoice as well on their email, and record the same thing on admin console".
- **Every confirmed website payment has an invoice.** A plan bought in Billing (checkout confirm, webhook, or the 15-minute reconcile, whichever comes first) runs the one fulfilment path: payment record, minutes, plan tier and validity, and the invoice in one transaction. A phone-number payment now also gets an invoice (line "Phone number", no minutes), written in the same transaction as its payment record. Before this change number payments had no invoice.
- **The invoice stores** the seller details as printed (`seller_snapshot`), the payment method (`razorpay`) and the Razorpay payment id as the payment reference.
- **Emailing:**
  - After the payment commits, the invoice PDF is emailed to the account email, in the background so the payment answer (and the Razorpay webhook's 5 s limit) never waits for it. `InvoiceEmailService` is the one email path; paid proformas use it too.
  - A send first claims the invoice in the database, so the same invoice is never emailed twice at once, even from several servers.
  - Each result is written on the invoice: `email_status` (pending, sending, sent, failed, not_sent), `emailed_at`, `email_error`, `email_attempts`.
  - **Retries:** the 15-minute reconcile job retries unsent invoices from the last 7 days, at most 5 tries each, and only while email is configured (`RESEND_API_KEY`).
  - Invoices issued before this change are marked `not_sent` by the migration and are never emailed automatically.
- **Admin console** (Invoices, Issued invoices):
  - Every invoice shows what it was for ("Website · Starter plan", "Website · phone number" or "From PI-…").
  - An **Emailed** column shows Emailed (with the time), Sending, Not sent (with the reason) or Not emailed.
  - **Email / Resend** (owner, admin and finance, `invoices:create`) emails it to the buyer after a confirmation. `POST /api/v2/admin/invoicing/tax-invoices/:id/email` also accepts another address in `{ email }`. It is audited (`invoices:tax_invoice_email`), and a failed send is shown, not hidden.
- **Tests:** `server/scripts/test_invoice_email.js` (E1–E8) and `Frontend/e2e-admin/invoices.spec.ts`.

## Seller details
These are stored in `admin_settings` under the key `invoice_seller`: legal name, address, state, GSTIN, PAN, email, phone, bank details for offline payments, default SAC and payment terms. Only the owner can edit them. `COMPANY_GSTIN` (env) stays as the fallback GSTIN.

## Access
| Action | Roles |
|---|---|
| View invoices and download PDFs | owner, admin, finance, sales |
| Create, edit drafts, send, cancel | owner, admin, finance (`invoices:create`). Sales use the CRM "Request invoice", which someone else approves (four-eyes). |
| Record an offline payment; attach to an account | owner, admin, finance (`invoices:record_payment`) |
| Seller details | owner |

Every mutating route sits behind the per-staff rate limiter. Every write is audited.

## Open items
- Credit notes for refunds of proforma-based tax invoices.
- Customer dashboard download of the PDF (customers currently get it by email).
