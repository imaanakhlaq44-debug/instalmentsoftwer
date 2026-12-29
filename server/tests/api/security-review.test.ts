import { describe, it, expect, beforeEach, afterAll } from 'vitest';

import { as, anonymous, reseed, repo, ACCOUNTS, SEED_PASSWORD } from '../helpers.js';
import { disconnectDatabase, prisma } from '../../src/db/prisma.js';

/**
 * The attacks from the December 2026 security review, each next to the normal
 * use it must not break.
 */

beforeEach(async () => {
  await reseed();
}, 60_000);

afterAll(async () => {
  await disconnectDatabase();
});

const STAFF_EMAIL = 'usman@almadinamobiles.pk';
const WRONG = 'WrongPassword#1';
const FREE_IMEI = '359871080012348';

/** Signs in as if from the given network address (the app trusts one proxy). */
const loginFrom = (ip: string, email: string, password: string) =>
  anonymous().post('/api/auth/login').set('X-Forwarded-For', ip).send({ email, password });

const saleOf = (imei: string, extra: Record<string, unknown> = {}) => ({
  customer: {
    name: 'Review Buyer',
    phone: '0300-7776655',
    cnic: '35202-1112223-5',
    address: 'House 12, Review Street, Johar Town, Lahore',
    emergencyContactName: 'Second Contact',
    emergencyContactPhone: '0300-9998877',
  },
  device: { brand: 'Tecno', model: 'Spark 20', imei, purchasePrice: 30_000 },
  plan: { downPayment: 6_000, totalInstallments: 6, firstDueDate: '2027-02-20', gracePeriodDays: 3 },
  ...extra,
});

describe('who to chase today', () => {
  it('is closed to a customer login', async () => {
    const res = await as(ACCOUNTS.customer).get('/api/dashboard/attention');
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain('customerPhone');
  });

  it('still answers the shop owner', async () => {
    const owner = await as(ACCOUNTS.dealerAdmin).get('/api/dashboard/attention').expect(200);
    expect(owner.body.overdueInstallments.length).toBeGreaterThan(0);
  });
});

describe('one transfer pays for one lock order', () => {
  const order = (transactionId: string) => ({ size: 5, paymentMethod: 'JAZZCASH', transactionId, amountPaid: 4_000 });

  it('accepts one of many orders sent at the same moment with the same ID', async () => {
    const shops = [ACCOUNTS.dealerAdmin, ACCOUNTS.otherDealerAdmin];
    const all = await Promise.all(
      Array.from({ length: 6 }, (_, i) => as(shops[i % 2]).post('/api/lock-orders').send(order('RACE-1001')))
    );
    expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
  });

  it('keeps the limit of three waiting orders when they arrive together', async () => {
    const all = await Promise.all(
      Array.from({ length: 6 }, (_, i) => as(ACCOUNTS.dealerAdmin).post('/api/lock-orders').send(order(`LIMIT-${i}00`)))
    );
    expect(all.filter((r) => r.status === 201)).toHaveLength(3);
  });

  it('cannot be reached by changing two waiting orders to the same ID together', async () => {
    const ids: string[] = [];
    for (const [account, tx] of [[ACCOUNTS.dealerAdmin, 'AMEND-1'], [ACCOUNTS.otherDealerAdmin, 'AMEND-2']] as const) {
      ids.push((await as(account).post('/api/lock-orders').send(order(`${tx}00`)).expect(201)).body.order.id);
    }
    const [a, b] = await Promise.all([
      as(ACCOUNTS.dealerAdmin).patch(`/api/lock-orders/${ids[0]}`).send({ transactionId: 'AMEND-SAME' }),
      as(ACCOUNTS.otherDealerAdmin).patch(`/api/lock-orders/${ids[1]}`).send({ transactionId: 'AMEND-SAME' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
});

describe('a sale without a lock does not hold the IMEI against other shops', () => {
  it('lets the shop that really sells the phone register it', async () => {
    await as(ACCOUNTS.otherDealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI, { noLock: true })).expect(201);

    const seen = await as(ACCOUNTS.dealerAdmin).get(`/api/devices/imei-status/${FREE_IMEI}`).expect(200);
    expect(seen.body.registered).toBe(false);
    await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI)).expect(201);

    // Each shop still finds its own record, and only its own.
    const own = await as(ACCOUNTS.otherDealerAdmin).get(`/api/devices/imei-status/${FREE_IMEI}`).expect(200);
    expect(own.body.sameShop).toBe(true);
  });

  it('still refuses a phone another shop holds with a lock, and a second sale in the same shop', async () => {
    await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI)).expect(201);
    await as(ACCOUNTS.otherDealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI)).expect(409);
    await as(ACCOUNTS.otherDealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI, { noLock: true })).expect(409);
    await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI, { noLock: true })).expect(409);
  });

  it('is enforced by the database when two sales race', async () => {
    const both = await Promise.all([
      as(ACCOUNTS.dealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI)),
      as(ACCOUNTS.otherDealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI)),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('sign-in', () => {
  it('a stranger guessing passwords does not lock the owner out', async () => {
    for (let i = 0; i < 6; i++) await loginFrom('203.0.113.9', STAFF_EMAIL, WRONG);
    await loginFrom('203.0.113.9', STAFF_EMAIL, SEED_PASSWORD).expect(429);
    await loginFrom('198.51.100.7', STAFF_EMAIL, SEED_PASSWORD).expect(200);
  });

  it('counts guesses that arrive together', async () => {
    const all = await Promise.all(Array.from({ length: 20 }, () => loginFrom('203.0.113.9', STAFF_EMAIL, WRONG)));
    expect(all.filter((r) => r.status === 401)).toHaveLength(5);
    expect(all.filter((r) => r.status === 429)).toHaveLength(15);
  });

  it('treats one IPv6 network as one address', async () => {
    for (let i = 1; i <= 5; i++) await loginFrom(`2001:db8:1:1::${i}`, STAFF_EMAIL, WRONG).expect(401);
    await loginFrom('2001:db8:1:1::99', STAFF_EMAIL, WRONG).expect(429);
  });

  it('stops guessing spread over many addresses', async () => {
    for (let i = 0; i < 50; i++) await loginFrom(`203.0.113.${i + 1}`, STAFF_EMAIL, WRONG).expect(401);
    await loginFrom('203.0.113.200', STAFF_EMAIL, WRONG).expect(429);
  });

  it('answers alike for a real, a closed and an unknown account', async () => {
    await repo.users.update(ACCOUNTS.dealerStaff, { active: false });
    const answers = async (email: string) => {
      const out: unknown[] = [];
      for (let i = 0; i < 6; i++) {
        const r = await loginFrom('203.0.113.9', email, WRONG);
        out.push([r.status, r.body.error]);
      }
      return out;
    };
    const unknown = await answers('nobody@nowhere.pk');
    expect(await answers(STAFF_EMAIL)).toEqual(unknown);
    expect(await answers('tariq@almadinamobiles.pk')).toEqual(unknown);
  });

  it('limits guesses at the current password on the change-password form', async () => {
    const guess = () =>
      as(ACCOUNTS.dealerStaff)
        .post('/api/auth/change-password')
        .send({ currentPassword: WRONG, newPassword: 'BrandNew#2026x' });
    for (let i = 0; i < 5; i++) await guess().expect(401);
    await guess().expect(429);
  });

  it('does not bring an old session back when a disabled account is enabled again', async () => {
    const staff = as(ACCOUNTS.dealerStaff);
    await staff.get('/api/auth/me').expect(200);
    await as(ACCOUNTS.dealerAdmin).delete(`/api/users/${ACCOUNTS.dealerStaff}`).expect(200);
    await repo.users.update(ACCOUNTS.dealerStaff, { active: true });
    await staff.get('/api/auth/me').expect(401);
  });
});

describe('enrolment codes', () => {
  it('cannot be tied to another shop\'s customer', async () => {
    const res = await as(ACCOUNTS.otherDealerAdmin).post('/api/enrollment/generate').send({ customerId: 'cust-1' });
    expect(res.status).toBe(404);
    expect(await prisma.enrollmentToken.count({ where: { dealerId: 'dealer-2', customerId: 'cust-1' } })).toBe(0);
  });

  it('can still be tied to the shop\'s own customer', async () => {
    await as(ACCOUNTS.dealerAdmin).post('/api/enrollment/generate').send({ customerId: 'cust-1' }).expect(201);
  });

  it('do not hand the phone\'s credential to the dashboard', async () => {
    const sale = await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(saleOf(FREE_IMEI)).expect(201);
    const code = await as(ACCOUNTS.dealerAdmin)
      .post('/api/enrollment/generate')
      .send({ deviceId: sale.body.device.id })
      .expect(201);
    const res = await as(ACCOUNTS.dealerAdmin).post('/api/enrollment/verify').send({ token: code.body.token.token }).expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.device.id).toBe(sale.body.device.id);
    expect(res.body).not.toHaveProperty('deviceToken');
    expect(res.body.device).not.toHaveProperty('authTokenHash');
  });
});

describe('the shop\'s private notes', () => {
  it('are not shown to the customer they are about', async () => {
    await repo.customers.update('cust-1', { notes: 'Pays late, call the brother' });
    const own = await as(ACCOUNTS.customer).get('/api/customers/cust-1').expect(200);
    expect(JSON.stringify(own.body)).not.toContain('Pays late');
    const owner = await as(ACCOUNTS.dealerAdmin).get('/api/customers/cust-1').expect(200);
    expect(JSON.stringify(owner.body)).toContain('Pays late');
  });
});

describe('bad input is refused, not a server fault', () => {
  const urls = [
    '/api/installments?dueBefore=garbage',
    '/api/installments?status=BAD',
    '/api/installments/plans?status=BAD',
    '/api/devices?status=BAD',
    '/api/enrollment/tokens?status=BAD',
    '/api/audit-logs?from=garbage',
    '/api/audit-logs?to=garbage',
    '/api/audit-logs/device-actions?action=BAD',
    '/api/payments?from=garbage',
    '/api/payments?to=2026-13-45',
    '/api/payments?method=BAD',
    '/api/transactions?type=BAD',
    '/api/transactions?status=BAD',
    '/api/transactions?from=garbage',
    '/api/notifications?type=BAD',
    '/api/notifications?status=BAD',
    '/api/customers?search=%00',
    '/api/customers/%00',
    '/api/customers/%zz',
  ];
  it.each(urls)('GET %s', async (url) => {
    const res = await as(ACCOUNTS.dealerAdmin).get(url);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('a body that is not JSON, or holds a NUL character', async () => {
    const broken = await anonymous().post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(broken.status).toBe(400);
    const nul = await as(ACCOUNTS.dealerAdmin)
      .post('/api/customers')
      .send(saleOf(FREE_IMEI, { customer: { ...saleOf(FREE_IMEI).customer, name: 'Ali\u0000Khan' } }));
    expect(nul.status).toBe(400);
  });

  it('a page on a site that is not ours', async () => {
    const res = await anonymous().get('/api/health').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  const fine = [
    '/api/installments?status=ALL&dueBefore=2026-12-31',
    '/api/installments?status=OVERDUE',
    '/api/installments/plans?status=CURRENT',
    '/api/devices?status=SETUP_PENDING',
    '/api/devices?status=LOCKED&search=Samsung',
    '/api/enrollment/tokens?status=WAITING',
    '/api/audit-logs?from=2026-01-01&to=2026-12-31',
    '/api/audit-logs/device-actions?action=LOCK',
    '/api/payments?from=2026-01-01&to=2026-12-31&method=CASH',
    '/api/payments?search=ali',
    '/api/transactions?type=DOWN_PAYMENT&status=COMPLETED&from=2026-01-01',
    '/api/notifications?type=PAYMENT_DUE&status=ALL',
    '/api/devices?status=&search=',
  ];
  it.each(fine)('normal lists still work: GET %s', async (url) => {
    await as(ACCOUNTS.dealerAdmin).get(url).expect(200);
  });
});
