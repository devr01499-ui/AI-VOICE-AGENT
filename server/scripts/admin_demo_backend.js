require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Local backend for browser checks of the ADMIN CONSOLE against the REAL admin API (not stubs):
 * the production admin router on the TEST database, with fictional seed data (customers,
 * payments, invoices, calls, staff, website leads). Nothing here reaches a live service.
 *
 * Sign-in, two ways:
 *  - Owner: start the console with VITE_ADMIN_ACCESS_KEY equal to ADMIN_ACCESS_KEY below.
 *  - Any seeded staff member: a bearer token whose JWT payload carries { email, aal: 'aal2' };
 *    only the Supabase token check is replaced (the token's email is the staff member).
 *
 * Usage:
 *   TEST_DATABASE_URL=... ADMIN_ACCESS_KEY=<32+ chars> node scripts/admin_demo_backend.js [port] [consoleOrigin]
 */
process.env.ENABLE_STRICT_AUTH = 'true';
const express = require('express');
const cors = require('cors');
const path = require('path');
const { prisma } = require('../dist/lib/prisma');
const { installAuthStub } = require('./lib/demoApp.cjs');

const d = (p) => require(path.join(__dirname, '../dist', p));
const port = Number(process.argv[2] || 54410);
/** One console origin, or several separated by commas (e.g. an owner-key console and a staff one). */
const origin = (process.argv[3] || 'http://localhost:5185').split(',').map((o) => o.trim()).filter(Boolean);

/** Fictional staff (example.test addresses never deliver mail). */
const STAFF = [
  { email: 'neha.sales@example.test', name: 'Neha (Sales)', role: 'sales' },
  { email: 'farhan.finance@example.test', name: 'Farhan (Finance)', role: 'finance' },
  { email: 'sam.support@example.test', name: 'Sam (Support)', role: 'support' },
];

/** Fictional customers; ids are fixed so a re-run replaces the previous seed. */
const CUSTOMERS = [
  ['Kesar Naturals', 'ops@kesar.example.test', 'startup', 9],
  ['Lotus Dental Pune', 'desk@lotusdental.example.test', 'growth', 40],
  ['Shree Logistics', 'it@shreelogistics.example.test', 'enterprise', 120],
  ['Asha Realty', 'asha@asharealty.example.test', 'starter', 2],
  ['Metro EMI Services', 'admin@metroemi.example.test', 'startup', 75],
  ['Ganga Clinics', 'hello@gangaclinic.example.test', 'free', 1],
  ['Vista Coaching', 'team@vistacoaching.example.test', 'free', 0],
  ['Orbit Insurance Brokers', 'cx@orbitins.example.test', 'growth', 160],
];
const idOf = (i) => `00000000-0000-4000-9000-${String(i + 1).padStart(12, '0')}`;
/** Plan key -> [account type, price in INR] as in src/config/plans.ts. */
const PLANS = { starter: ['starter', 800], startup: ['developer', 3799], growth: ['professional', 10799], enterprise: ['enterprise', 30799] };
const PRICES = Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, v[1]]));

const paidPlanType = (plan) => (PLANS[plan] ? PLANS[plan][0] : 'free');

function emailOfToken(token) {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')).email || null; } catch { return null; }
}

async function seed() {
  for (const s of STAFF) {
    await prisma.staffUser.upsert({ where: { email: s.email }, create: { ...s, status: 'active', createdBy: 'demo_seed' }, update: { role: s.role, status: 'active' } });
  }
  const ids = CUSTOMERS.map((_, i) => idOf(i));
  await prisma.paymentTransaction.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });

  let n = 0;
  for (const [i, [name, email, plan, ageDays]] of CUSTOMERS.entries()) {
    const id = idOf(i);
    const paid = plan !== 'free';
    await prisma.user.create({ data: {
      id, email, fullName: name, passwordHash: 'x', accountType: paidPlanType(plan), contactNumber: `+9190000${String(100 + i).padStart(5, '0')}`,
      callingBalanceMinutes: paid ? 500 : 30, minutesRemainingSeconds: (paid ? 500 : 30) * 60, hasConsentedTerms: true,
      planExpiresAt: paid ? new Date(Date.now() + (20 - (i % 5)) * 86400000) : null,
      createdAt: new Date(Date.now() - ageDays * 86400000), lastSeenAt: new Date(Date.now() - (i % 4) * 86400000),
    } });
    if (!paid) continue;
    // Monthly renewals since sign-up (max 6), plus one refunded payment for one customer.
    const months = Math.min(6, Math.max(1, Math.floor(ageDays / 30) + 1));
    for (let m = 0; m < months; m++) {
      n++;
      const createdAt = new Date(Date.now() - (m * 30 + (i % 7)) * 86400000);
      const refunded = i === 4 && m === 1;
      const tx = await prisma.paymentTransaction.create({ data: {
        userId: id, orderId: `order_demo_${n}`, paymentId: `pay_demo_${n}`, planName: plan, amount: PRICES[plan],
        status: refunded ? 'refunded' : 'completed', refundedAmount: refunded ? PRICES[plan] : 0,
        source: m === 0 && i === 2 ? 'admin' : 'self_serve', createdAt,
      } });
      const subtotal = Math.round((PRICES[plan] / 1.18) * 100) / 100;
      await prisma.invoice.create({ data: {
        invoiceNumber: `CV-DEMO-${String(n).padStart(4, '0')}`, userId: id, paymentTransactionId: tx.id, amountInr: PRICES[plan],
        subtotalInr: subtotal, gstAmountInr: Math.round((PRICES[plan] - subtotal) * 100) / 100, buyerName: name, buyerEmail: email,
        planKey: plan, planName: plan, minutesCredited: 500, status: refunded ? 'refunded' : 'paid', createdAt,
      } });
    }
    // One number purchase for two customers.
    if (i === 1 || i === 2) {
      n++;
      await prisma.paymentTransaction.create({ data: { userId: id, orderId: `order_demo_${n}`, paymentId: `pay_demo_${n}`, planName: 'phone_number', amount: 499, status: 'completed', createdAt: new Date(Date.now() - (i * 3) * 86400000) } });
    }
    const agent = await prisma.agent.create({ data: { userId: id, name: `${name} Assistant`, status: 'active', agentType: 'prompt', systemPrompt: 'Demo agent.', agentConfig: '{}', direction: 'inbound' } });
    for (let c = 0; c < 4; c++) {
      await prisma.call.create({ data: { agentId: agent.id, userId: id, recipientPhoneNumber: `+9190000${String(500 + c).padStart(5, '0')}`, status: c === 3 ? 'failed' : 'completed', durationSeconds: c === 3 ? 0 : 60 + c * 30, callDirection: 'inbound', createdAt: new Date(Date.now() - c * 86400000) } });
    }
  }

  // Website leads (fictional; consent recorded as the real widget does).
  // Sales CRM cards made from the previous run's leads (account cards go with the accounts above).
  await prisma.crmDeal.deleteMany({ where: { email: { endsWith: '@lead.example.test' } } });
  await prisma.siteChatLead.deleteMany({ where: { email: { endsWith: '@lead.example.test' } } });
  const leads = [['Ravi Kulkarni', 'ravi@lead.example.test', 'Kulkarni Motors'], ['Priya Nair', 'priya@lead.example.test', 'Nair Hospitals']];
  for (const [i, [name, email, company]] of leads.entries()) {
    await prisma.siteChatLead.create({ data: { name, email, company, phone: `+9190000${String(900 + i).padStart(5, '0')}`, message: 'Wants a demo of inbound calling.', preferredTime: '10 am to 1 pm', consentText: 'I agree to be contacted.', consentVersion: 'demo', consentAt: new Date() } });
  }

  // CRM workspace deals (fictional prospects across stages, with tasks for the owner and Neha).
  await prisma.crmDeal.deleteMany({ where: { email: { endsWith: '@deal.example.test' } } });
  const { ADMIN_EMAIL } = d('config/constants');
  const owner = await prisma.staffUser.upsert({ where: { email: ADMIN_EMAIL.toLowerCase() }, create: { email: ADMIN_EMAIL.toLowerCase(), name: 'Owner', role: 'owner', status: 'active', createdBy: 'access_key' }, update: {} });
  const neha = await prisma.staffUser.findUnique({ where: { email: 'neha.sales@example.test' } });
  const DAY = 86400000;
  const at = (ms) => new Date(Date.now() + ms);
  const deals = [
    { title: 'Sunrise Clinics', contactName: 'Dr. Meera Iyer', stage: 'demo', valueInr: 30799, close: 10, rating: 'hot', leadSource: 'referral', industry: 'Healthcare', owner: neha, task: ['demo', DAY + 3600000, neha], touched: -DAY },
    { title: 'Patel Realty', contactName: 'Kunal Patel', stage: 'follow_up', valueInr: 10799, close: 5, rating: 'warm', leadSource: 'event', industry: 'Real estate', owner, task: ['call', -3 * 3600000, owner], touched: -2 * DAY },
    { title: 'Orbit Insurance Brokers', contactName: 'Anita Rao', stage: 'invoice', valueInr: 30799, close: 3, rating: 'hot', leadSource: 'partner', industry: 'Finance & insurance', owner, task: ['follow_up', 5 * 60000, owner], touched: -3600000 },
    { title: 'Green Valley School', contactName: 'Mr. Joseph', stage: 'lead', valueInr: 3799, close: null, rating: 'cold', leadSource: 'cold_call', industry: 'Education', owner: null, task: null, touched: -12 * DAY },
    { title: 'Metro Cabs', contactName: 'Imran Shaikh', stage: 'lead', valueInr: 10799, close: -5, rating: 'warm', leadSource: 'social', industry: 'Logistics', owner, task: ['call', 3 * DAY, owner], touched: -DAY },
    { title: 'Bharat Couriers', contactName: 'Suresh Yadav', stage: 'demo', valueInr: 10799, close: 20, rating: null, leadSource: 'website', industry: 'Logistics', owner: neha, task: null, touched: -4 * DAY },
    { title: 'Zen Spa Bandra', contactName: 'Ritu Malhotra', stage: 'lost', valueInr: 3799, close: null, rating: null, leadSource: 'ads', industry: 'Hospitality', owner: neha, task: null, touched: -6 * DAY, lostReason: 'Price too high' },
  ];
  for (const [i, x] of deals.entries()) {
    const deal = await prisma.crmDeal.create({ data: {
      title: x.title, contactName: x.contactName, company: x.title, email: `contact${i}@deal.example.test`, phone: `+9190001${String(i).padStart(5, '0')}`,
      stage: x.stage, valueInr: x.valueInr, rating: x.rating, leadSource: x.leadSource, industry: x.industry, source: 'manual',
      ownerStaffId: x.owner ? x.owner.id : null, createdByStaffId: owner.id, lostReason: x.lostReason || null,
      expectedCloseAt: x.close == null ? null : at(x.close * DAY), lastActivityAt: at(x.touched), createdAt: at(-14 * DAY), stageChangedAt: at(-3 * DAY),
      nextStep: x.stage === 'demo' ? 'Show the Hindi inbound demo' : null,
    } });
    await prisma.crmActivity.create({ data: { dealId: deal.id, type: 'created', body: 'Card added.', toStage: 'lead', staffId: owner.id, staffEmail: 'owner', createdAt: at(-14 * DAY) } });
    await prisma.crmActivity.create({ data: { dealId: deal.id, type: 'call', body: 'Connected. Interested in Hindi and Marathi inbound calls; wants pricing for 3 branches.', staffId: owner.id, staffEmail: 'owner', createdAt: at(x.touched) } });
    if (x.task && x.task[2]) await prisma.crmAppointment.create({ data: { dealId: deal.id, staffId: x.task[2].id, createdByStaffId: owner.id, kind: x.task[0], dueAt: at(x.task[1]), note: 'Confirm the number of branches and languages.' } });
  }
}

async function main() {
  if (String(process.env.ADMIN_ACCESS_KEY || '').trim().length < 32) {
    console.error('Set ADMIN_ACCESS_KEY (32+ characters) for this local run.');
    process.exit(1);
  }
  installAuthStub(async (token) => {
    const email = emailOfToken(token);
    return email ? { id: `staff-${email}`, email } : null;
  });
  await seed();

  // The carrier balance card must never reach the real carrier (server/.env is loaded by config/env):
  // point it at a fictional carrier served below. DEMO_CARRIER_BALANCE sets the amount shown.
  const { env } = d('config/env');
  env.VOBIZ_AUTH_ID = 'MA_DEMO0001';
  env.VOBIZ_AUTH_TOKEN = 'demo-token-not-real';
  env.VOBIZ_API_URL = `http://127.0.0.1:${port}/fake-carrier`;

  const app = express();
  app.get('/fake-carrier/api/v1/Account/:authId/balance/INR', (req, res) => {
    if (req.get('X-Auth-Token') !== 'demo-token-not-real') return res.status(401).json({ error: 'unauthorized' });
    const amount = Number(process.env.DEMO_CARRIER_BALANCE || 432.1);
    res.json({ account_id: req.params.authId, balance: amount + 50, available_balance: amount, reserved_funds: 50, currency: 'INR', status: 'active' });
  });
  app.use(cors({ origin, credentials: true, allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'idempotency-key', 'x-admin-access-key', 'x-request-id'], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }));
  app.use(express.json({ limit: '1mb' }));
  app.use(d('middleware/requestId').requestIdMiddleware);
  app.use('/api/v2/admin', d('routes/adminRoutes').adminRouter);
  app.use((_req, res) => res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Endpoint not found' } }));
  app.use(d('utils/errorHandler').errorHandler);
  app.listen(port, '127.0.0.1', () => console.log(`[admin-demo] admin API on http://127.0.0.1:${port} for ${origin}`));
}

main().catch((err) => { console.error(err); process.exit(1); });
