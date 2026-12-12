# Test data cleanup (owner request 2026-12-12)

Owner request: "there are many test accounts created at claritiy, delete them, real email ids and accounts keep the same"; "there is no real payment so delete those fake or trial payments"; "remove them from Vobiz".

Owner decisions (2026-12-12):
- An owner-only cleanup page in the admin console. Claude does not delete production data itself (CLAUDE.md: the production database is untouchable).
- Test accounts are deleted completely, including their payments and invoices ("delete everything").
- Trial payments can be deleted on their own (no real money has been received yet).
- Carrier sub-accounts are listed for the owner to delete by hand in the Vobiz console.

## Where
Admin console → **Test data cleanup** (`/cleanup`). Only the owner sees it: the permission is `data:test_cleanup`, held by the owner role only. API: `/api/v2/admin/cleanup/*` (`server/src/routes/adminCleanup.ts`, logic in `server/src/admin/testCleanup.ts`).

## Test accounts tab
- **"Looks like a test"** lists accounts that show a test sign:
  - a test email domain (example.com/org/net, mailinator, yopmail, …, `.test`/`.local`);
  - "test", "demo", "e2e", "qa" or "trial" in the email or the name;
  - the customer tag `test`.
- **"All accounts"** lists everyone, so the owner can pick a test account that doesn't look like one.
- **Nothing is ticked for you.** These accounts can never be ticked or deleted:
  - the platform owner account;
  - any account whose email is a staff login for the admin console. Deleting it would also delete that person's console login.
- **Deleting needs** the typed word `DELETE` and a reason, and is limited to 25 accounts per run.
- **For each account, in this order:**
  1. **Phone numbers** are returned to the carrier, which stops the monthly rent. If a number cannot be returned yet (Vobiz has a 15-day cool-off after a number's last call), the whole account is left alone and the page says when to try again.
  2. **The login** is removed in Supabase. While a login exists, signing in would create the account again. If the removal fails, nothing else is deleted.
  3. **KYC files** in the `kyc-documents` storage folder are removed. If that fails, the page names the folder to delete by hand.
  4. **Every database row of the account** is deleted in one transaction. This covers agents, calls, recordings metadata, numbers, sub-account records, team links, payments, invoices, proformas, payment links, custom plans, notes, follow-ups, notifications, support sessions, usage and so on. It includes the tables that store the account id without a database link.
  5. **An audit log entry** (`data:test_account_delete`) records the email, name, payments, numbers returned and carrier sub-account IDs.
- **Carrier sub-accounts:** the page lists the Vobiz (and Plivo) sub-account IDs of the deleted accounts with a "Copy list" button. Our carrier API has no call that deletes a sub-account, so the owner deletes them in the Vobiz console. The IDs also stay in the audit log entry.

## Test payments tab
- Lists every recorded payment with its customer, plan, amount, status, Razorpay payment id and invoice.
- Deleting a payment removes it from revenue and the books: the payment record, its invoice, any proforma it paid (with that proforma's invoice) and its review case on the Payments page.
- **The account keeps its plan and minutes.** Delete the account to remove those too.
- It needs the typed word `DELETE` and a reason, is limited to 100 payments per run, and each payment gets an audit entry (`data:test_payment_delete`).

## Deleted payments never come back
- Every deleted payment's Razorpay payment id and order id go into `voided_payments`.
- These all check that table first and never record a deleted payment again, and never credit its minutes again:
  - plan fulfilment (checkout, webhook, reconcile, plan links);
  - number payment redemption;
  - payment review cases;
  - the 15-minute reconcile.

## Invoice numbers
The next tax invoice number is now the highest number issued this financial year + 1. It used to be a count, which after a deletion would have handed out a number that is still in use. Deleted invoices leave gaps in the series (see COMPLIANCE_NOTES).

## Tests
- `server/scripts/test_test_data_cleanup.js` (T1–T8, in `test:security`).
- `Frontend/e2e-admin/test-cleanup.spec.ts`.
