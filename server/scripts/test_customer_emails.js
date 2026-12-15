require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Customer emails use one professional, legally complete layout (owner 2026-12-15: "the emails are
 * too basic"). Production code against the local TEST database; only the email transport is
 * replaced (its own test seam).
 *
 *  C1  Layout: escapes every value, drops non-https buttons, has a plain-text part, preheader,
 *      support contact, "never ask for your password/OTP", reason, privacy + terms links
 *  C2  Footer names the business from Admin > Business details (legal name, address, GSTIN);
 *      falls back to the brand when they are empty
 *  C3  KYC document emails (verified and needs-action): layout, no emoji subject, escaped name,
 *      reason shown, link to Settings > KYC; sent once; a failed send can be retried
 *  C4  Business verification approved / needs-action emails
 *  C5  Refund email: amount, refund reference, billing link, layout
 *  C6  Invoice and proforma emails use the layout; dashboard links become absolute https links
 *  C7  Source guard: no customer email is sent outside the shared module
 *  C8  Owner "Send sample emails": 7 samples from the real templates, [Sample] subjects, SAMPLE
 *      PDFs, 2-minute limit, bad address refused, not-configured reported, owner-only route
 *
 * Run: npm run test:customer-emails   (part of npm run test:security)
 */
delete process.env.RESEND_API_KEY;

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { prisma } = require('../dist/lib/prisma');
const email = require('../dist/services/email');
const layout = require('../dist/services/email/layout');
const kyc = require('../dist/routes/kyc');
const { notifyCustomerOfRefund } = require('../dist/services/PaymentIssueService');
const invoiceEmail = require('../dist/admin/invoicing/email');
const samples = require('../dist/services/email/samples');
const { PERMISSION_ROLE_MAP } = require('../dist/admin/permissions');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}

const sent = [];
let failNext = false;
const transportFn = async (msg) => {
  if (failNext) { failNext = false; throw new Error('provider down'); }
  sent.push(msg);
  return { id: `em_${crypto.randomBytes(4).toString('hex')}` };
};
email.setEmailTransportForTests(transportFn);
const invoiceSent = [];
invoiceEmail.setInvoiceEmailTransportForTests(async (msg) => { invoiceSent.push(msg); });

const COMPANY = { brand: 'Claritiy Voice', legalName: '', address: '', gstin: null, supportEmail: 'support@claritiy.com', website: 'https://www.claritiy.com' };
const EVIL = '<img src=x onerror=alert(1)>';

function assertLayout(msg, { reasonPart } = {}) {
  assert.ok(msg.html.startsWith('<!DOCTYPE html>'), 'full HTML document');
  assert.ok(msg.html.includes('https://www.claritiy.com/privacy') && msg.html.includes('https://www.claritiy.com/terms'), 'privacy and terms links');
  assert.ok(/never ask for your password, OTP or card details/.test(msg.html), 'safety line');
  assert.ok(/not marketing/.test(msg.html), 'service email statement');
  assert.ok(msg.text && msg.text.includes('Privacy Policy: https://www.claritiy.com/privacy'), 'plain-text part with footer');
  assert.ok(msg.replyTo, 'replies go somewhere real');
  if (reasonPart) assert.ok(msg.html.includes(reasonPart), `reason shown: ${reasonPart}`);
  assert.ok(!msg.html.includes(EVIL), 'no raw HTML from user input');
}

(async () => {
  const RUN = crypto.randomBytes(3).toString('hex');
  const userIds = [];
  const savedSeller = await prisma.adminSetting.findUnique({ where: { key: 'invoice_seller' } });
  const savedEnvGstin = process.env.COMPANY_GSTIN;
  delete process.env.COMPANY_GSTIN;
  const mkUser = async (fullName) => {
    const id = crypto.randomUUID();
    userIds.push(id);
    await prisma.user.create({ data: { id, email: `ce-${RUN}-${id.slice(0, 6)}@claritiy-test.co.in`, fullName, passwordHash: 'x', accountType: 'starter', callingBalanceMinutes: 0, minutesRemainingSeconds: 0 } });
    return prisma.user.findUnique({ where: { id } });
  };
  const setSeller = async (value) => {
    await prisma.adminSetting.upsert({ where: { key: 'invoice_seller' }, update: { value }, create: { key: 'invoice_seller', value } });
    email.clearEmailCompanyCacheForTests();
  };

  try {
    console.log('\nC1 Layout');
    await test('escapes values, keeps only https buttons, has text part and preheader', async () => {
      const r = layout.renderEmail({
        preheader: 'Pre <b>header</b>', heading: `Head ${EVIL}`, greetingName: EVIL, paragraphs: [`Para ${EVIL}`],
        details: [{ label: 'Reason', value: EVIL }, { label: 'Empty', value: '' }],
        cta: { label: 'Click', url: 'javascript:alert(1)' }, reason: 'Because.',
      }, COMPANY);
      assert.ok(!r.html.includes(EVIL) && r.html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'escaped');
      assert.ok(!/javascript:/i.test(r.html), 'javascript: link dropped');
      assert.ok(!r.html.includes('>Empty<'), 'empty detail rows hidden');
      assert.ok(r.html.includes('Pre &lt;b&gt;header&lt;/b&gt;'), 'preheader escaped and present');
      const ok = layout.renderEmail({ preheader: 'p', heading: 'h', paragraphs: ['x'], cta: { label: 'Go', url: 'https://www.claritiy.com/dashboard' }, reason: 'r' }, COMPANY);
      assert.ok(ok.html.includes('href="https://www.claritiy.com/dashboard"') && ok.text.includes('Go: https://www.claritiy.com/dashboard'), 'https button kept, also in text');
      assert.ok(ok.text.startsWith('h\n\nHello,'), 'text part starts with heading and greeting');
      assertLayout({ ...ok, replyTo: 'x' });
    });
    await test('http links only for localhost; newline in names cannot break lines', async () => {
      assert.strictEqual(layout.safeUrl('http://evil.example/x'), null);
      assert.ok(layout.safeUrl('http://localhost:5173/x'));
      assert.strictEqual(layout.cleanLine('a\r\nBcc: x@y.z'), 'a Bcc: x@y.z');
    });

    console.log('\nC2 Footer identity');
    await test('legal name, address and GSTIN from Business details', async () => {
      await setSeller({ legalName: 'Insight Claritiy Solutions Pvt Ltd', tradeName: 'Claritiy Voice', addressLine1: '12 MG Road', city: 'Bengaluru', pincode: '560001', gstin: '29ABCDE1234F1Z5', email: 'help@claritiy.com', website: 'www.claritiy.com' });
      const c = await email.getEmailCompany();
      assert.strictEqual(c.legalName, 'Insight Claritiy Solutions Pvt Ltd');
      assert.ok(c.address.includes('12 MG Road') && c.address.includes('Karnataka') && c.address.includes('560001'), c.address);
      assert.strictEqual(c.gstin, '29ABCDE1234F1Z5');
      assert.strictEqual(c.supportEmail, 'help@claritiy.com');
      assert.strictEqual(c.website, 'https://www.claritiy.com');
      const r = layout.renderEmail({ preheader: 'p', heading: 'h', paragraphs: [], reason: 'r' }, c);
      assert.ok(r.html.includes('Insight Claritiy Solutions Pvt Ltd') && r.html.includes('GSTIN 29ABCDE1234F1Z5'), 'identity in footer');
    });
    await test('empty Business details: brand-only footer, default support address', async () => {
      await setSeller({});
      const c = await email.getEmailCompany();
      assert.strictEqual(c.legalName, '');
      assert.strictEqual(c.supportEmail, 'support@claritiy.com');
      const r = layout.renderEmail({ preheader: 'p', heading: 'h', paragraphs: [], reason: 'r' }, c);
      assert.ok(/© \d{4} Claritiy Voice/.test(r.html) && !r.html.includes('GSTIN'), 'brand only');
    });

    console.log('\nC3 KYC document emails');
    await test('verified document: layout, plain subject, escaped name, KYC link, sent once', async () => {
      const u = await mkUser(EVIL);
      sent.length = 0;
      await kyc.notifyUserDocumentStatus(u.id, 'pan', 'verified');
      await kyc.notifyUserDocumentStatus(u.id, 'pan', 'verified');
      assert.strictEqual(sent.length, 1, 'one email');
      const m = sent[0];
      assert.strictEqual(m.to, u.email);
      assert.strictEqual(m.subject, 'Your PAN Card is verified');
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(m.subject), 'no emoji in subject');
      assertLayout(m, { reasonPart: 'submitted a document for verification' });
      assert.ok(m.html.includes('https://www.claritiy.com/dashboard/settings?tab=kyc'), 'KYC link');
      const log = await prisma.kycEmailLog.findFirst({ where: { userId: u.id, eventType: 'document_approved' } });
      assert.ok(log && log.resendId && log.resendId.startsWith('em_'), 'provider id stored');
    });
    await test('document needs action: reason shown escaped; a failed send can be retried', async () => {
      const u = await mkUser('Asha Rao');
      sent.length = 0;
      failNext = true;
      await kyc.notifyUserDocumentStatus(u.id, 'gst', 'failed', `Name mismatch ${EVIL}`);
      assert.strictEqual(sent.length, 0, 'provider failed');
      assert.strictEqual(await prisma.kycEmailLog.count({ where: { userId: u.id } }), 0, 'log removed so the email can go out later');
      await kyc.notifyUserDocumentStatus(u.id, 'gst', 'failed', `Name mismatch ${EVIL}`);
      assert.strictEqual(sent.length, 1, 'retried');
      const m = sent[0];
      assert.strictEqual(m.subject, 'Action needed: we could not verify your GST Certificate');
      assert.ok(m.html.includes('Hello Asha Rao,') && m.html.includes('Name mismatch &lt;img'), 'name and escaped reason');
      assertLayout(m);
    });

    console.log('\nC4 Business verification emails');
    await test('approved and needs-action emails', async () => {
      const u = await mkUser('Ravi');
      sent.length = 0;
      await kyc.notifyUserKycStatus(u.id, 'verified');
      await kyc.notifyUserKycStatus(u.id, 'verified');
      await kyc.notifyUserKycStatus(u.id, 'failed', 'GSTIN inactive');
      assert.strictEqual(sent.length, 2, 'approved once + needs action once');
      assert.strictEqual(sent[0].subject, 'Your business verification is approved');
      assert.ok(sent[0].html.includes('https://www.claritiy.com/dashboard"'), 'dashboard link');
      assert.strictEqual(sent[1].subject, 'Action needed: complete your business verification');
      assert.ok(sent[1].html.includes('GSTIN inactive'), 'reason');
      sent.forEach((m) => assertLayout(m));
    });

    console.log('\nC5 Refund email');
    await test('amount, refund reference and billing link in the layout', async () => {
      const u = await mkUser('Meera');
      sent.length = 0;
      await notifyCustomerOfRefund({ userId: u.id, amountInr: 2999, refundId: 'rfnd_TEST123', planName: 'Starter' });
      assert.strictEqual(sent.length, 1);
      const m = sent[0];
      assert.strictEqual(m.subject, 'Your refund of Rs 2,999 has been issued');
      assert.ok(m.html.includes('rfnd_TEST123') && m.html.includes('https://www.claritiy.com/dashboard/billing'), 'reference and link');
      assert.ok(/5-7 working days/.test(m.text), 'timeline');
      assertLayout(m, { reasonPart: 'was refunded' });
    });

    console.log('\nC6 Invoice and proforma emails');
    await test('invoice email: layout, details, relative link made absolute, PDF note', async () => {
      invoiceSent.length = 0;
      const r = await invoiceEmail.sendInvoiceEmail({
        to: 'buyer@claritiy-test.co.in', subject: 'Invoice CLR-1: payment received', heading: 'Payment received. Thank you!', preheader: 'p',
        greetingName: `Buyer ${EVIL}`, paragraphs: ['Thanks.'], details: [{ label: 'Invoice', value: 'CLR-1' }],
        link: { label: 'View billing', url: '/dashboard/billing' }, replyTo: null,
        attachment: { filename: 'CLR-1.pdf', content: Buffer.from('%PDF-1.4') },
      });
      assert.ok(r.sent);
      const m = invoiceSent[0];
      assertLayout(m);
      assert.ok(m.html.includes('href="https://www.claritiy.com/dashboard/billing"'), 'absolute link');
      assert.ok(m.html.includes('CLR-1.pdf') && m.attachments[0].filename === 'CLR-1.pdf', 'attachment');
    });

    console.log('\nC8 Owner sample emails');
    await test('sends 7 samples built by the real templates; 2-minute limit; bad address refused', async () => {
      samples.clearSampleCooldownForTests();
      sent.length = 0;
      const r = await samples.sendSampleEmails('Owner.Inbox@Example.test', 'staff-1');
      assert.strictEqual(r.sent, 7, JSON.stringify(r.failed));
      assert.strictEqual(r.to, 'owner.inbox@example.test');
      assert.ok(sent.every((m) => m.to === 'owner.inbox@example.test' && m.subject.startsWith('[Sample] ')), 'all to the address, all marked [Sample]');
      const subjects = sent.map((m) => m.subject);
      for (const s of ['[Sample] Your PAN Card is verified', '[Sample] Action needed: we could not verify your GST Certificate', '[Sample] Your business verification is approved', '[Sample] Action needed: complete your business verification', '[Sample] Your refund of Rs 2,999 has been issued']) {
        assert.ok(subjects.includes(s), `has: ${s}`);
      }
      assert.ok(subjects.some((s) => /^\[Sample\] (Tax invoice|Invoice) CLR-SAMPLE-0001: payment received$/.test(s)), 'invoice');
      assert.ok(subjects.some((s) => /^\[Sample\] Proforma invoice PF-SAMPLE-0001 from /.test(s)), 'proforma');
      const withPdf = sent.filter((m) => m.attachments && m.attachments.length);
      assert.strictEqual(withPdf.length, 2, 'invoice and proforma carry a PDF');
      assert.ok(withPdf.every((m) => m.attachments[0].content.slice(0, 4).toString() === '%PDF'), 'real PDF files');
      sent.forEach((m) => assertLayout(m));
      await assert.rejects(samples.sendSampleEmails('owner.inbox@example.test', 'staff-1'), (e) => e.status === 429);
      await assert.rejects(samples.sendSampleEmails('not-an-email', 'staff-2'), (e) => e.status === 400);
    });
    await test('email not configured: every sample reported as not sent, and the limit is lifted', async () => {
      samples.clearSampleCooldownForTests();
      email.setEmailTransportForTests(null);
      try {
        const r = await samples.sendSampleEmails('owner@example.test', 'staff-3');
        assert.strictEqual(r.sent, 0);
        assert.strictEqual(r.failed.length, 7);
        assert.ok(/RESEND_API_KEY is not set on Render/.test(r.failed[0].error));
        const again = await samples.sendSampleEmails('owner@example.test', 'staff-3');
        assert.strictEqual(again.failed.length, 7, 'can retry at once after fixing the setup');
      } finally {
        email.setEmailTransportForTests(transportFn);
      }
    });
    await test('owner only: permission and route', async () => {
      assert.deepStrictEqual([...PERMISSION_ROLE_MAP['email:samples']], ['owner']);
      const routes = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'adminRoutes.ts'), 'utf8');
      assert.ok(/adminRouter\.post\('\/email\/samples', requireStaff\('email:samples'\)/.test(routes), 'route gated by email:samples');
    });

    console.log('\nC7 Source guard');
    await test('customer emails are only sent through the shared module', async () => {
      const src = (p) => fs.readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');
      for (const f of ['routes/kyc.ts', 'services/PaymentIssueService.ts']) {
        const s = src(f);
        assert.ok(!/from 'resend'/.test(s) && !/new Resend\(/.test(s), `${f} does not call Resend directly`);
        assert.ok(/sendCustomerEmail\(/.test(s), `${f} uses sendCustomerEmail`);
      }
      assert.ok(/renderEmail\(/.test(src('admin/invoicing/email.ts')), 'invoice email uses the layout');
      assert.ok(!/Enterprise Voice AI/.test(src('routes/kyc.ts')), 'old footer text gone');
    });
  } finally {
    await prisma.kycEmailLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await prisma.systemAlert.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch((e) => console.error('cleanup', e.message));
    if (savedSeller) await prisma.adminSetting.update({ where: { key: 'invoice_seller' }, data: { value: savedSeller.value } }).catch(() => undefined);
    else await prisma.adminSetting.deleteMany({ where: { key: 'invoice_seller' } }).catch(() => undefined);
    if (savedEnvGstin !== undefined) process.env.COMPANY_GSTIN = savedEnvGstin;
    await prisma.$disconnect();
  }
  console.log(`\n${passed}/${total} customer email tests passed`);
  process.exit(passed === total ? 0 : 1);
})();
