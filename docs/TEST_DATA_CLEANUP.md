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

## Paste a list of emails (owner list 2026-12-12)
- Test accounts → **Paste emails**. Paste plain emails, or rows copied straight from the Customers page; every email address in the text is picked up (at most 500).
- **Find these accounts** shows exactly those accounts (exact email match, nothing else) in a **Pasted list** view. The ones that can be deleted are ticked, so check the list and untick any to keep. Protected accounts show why, and emails with no account are listed as "No account".
- Delete as usual (reason + DELETE). More than 25 accounts are sent 25 at a time; keep the page open until it says how many were deleted.
- API: `POST /api/v2/admin/cleanup/accounts/match` `{ text }` (read-only).

## Which accounts can never be deleted
- The platform owner account (the owner email) and any email that is a staff login.
- An account with plan type "admin" that holds a phone number or a carrier sub-account: it may be the company's own. Old test scripts marked throwaway accounts as "admin" (`admin_tester_*`, `zero_admin_*`); those can be deleted once they hold no number. Before 2026-12-12 every admin-type account was refused.

## Delete user on a customer's page
Owner request (2026-12-12): "in admin console give me delete user button in customers, once admin clicks on delete user, the data will be deleted completely".
- Customers → open a customer → **Delete user** (red outline button in the header). Owner and admin roles only (permission `customers:delete`); finance, sales and support do not see it.
- The dialog shows what goes: agents, calls (with recordings and transcripts), numbers, contacts, campaigns, knowledge base, KYC documents, minutes, payments and invoices.
- To enable the button you must give a reason (5–300 characters) and type the customer's email. If the account has payments, you must also tick that its payments and invoices are deleted too; the dialog warns that real invoices must be kept for 8 years.
- The deletion is exactly the one the cleanup page does (numbers released first, login removed, KYC files removed, every row in one transaction, payments remembered so they never come back). The audit action is `customers:delete`, with the reason and a snapshot.
- The platform owner account and staff logins are refused. A number in its 15-day cool-off refuses the whole delete and shows the date. Nothing is deleted in either case.
- After deleting, the carrier sub-account ID is listed so you can delete it by hand in the Vobiz console. "Back to customers" closes the dialog.
- API: `GET /api/v2/admin/customers/:id/delete-preview`, `POST /api/v2/admin/customers/:id/delete` `{ confirmEmail, reason, deletePayments }` (`server/src/routes/adminCleanup.ts`, `adminCustomerDeleteRouter`).

## Tests
- `server/scripts/test_test_data_cleanup.js` (T1–T11, in `test:security`). T9–T10 cover Delete user; T11 the pasted list and the admin-type rule.
- `Frontend/e2e-admin/test-cleanup.spec.ts`, `Frontend/e2e-admin/customer-delete.spec.ts`.
