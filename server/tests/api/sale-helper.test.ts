import { describe, it, expect, beforeEach, afterAll } from 'vitest';

import { as, reseed, repo, ACCOUNTS } from '../helpers.js';
import { maskCnic } from '../../src/utils/mask.js';
import { disconnectDatabase } from '../../src/db/prisma.js';

/**
 * The one-page sale form at the counter: what the server fills in for it, and
 * a returning customer sold another phone without retyping their details.
 */

beforeEach(async () => {
  await reseed();
}, 60_000);

afterAll(async () => {
  await disconnectDatabase();
});

const registration = {
  customer: {
    name: 'Counter Test Customer',
    phone: '0300-1112233',
    cnic: '35202-1234567-1',
    address: 'House 1, Test Street, Model Town, Lahore',
    emergencyContactName: 'Counter Contact',
    emergencyContactPhone: '0300-4445566',
  },
  device: { brand: 'Tecno', model: 'Spark 20', imei: '359871080012348', purchasePrice: 38_000, ramStorage: '8GB / 128GB' },
  plan: { downPayment: 8_000, totalInstallments: 6, firstDueDate: '2026-12-20', gracePeriodDays: 3 },
};

const helper = (cnic?: string, account: string = ACCOUNTS.dealerAdmin) =>
  as(account).get(`/api/customers/sale-helper${cnic ? `?cnic=${encodeURIComponent(cnic)}` : ''}`);

describe('GET /api/customers/sale-helper', () => {
  it('finds a returning customer by CNIC, with or without dashes, without contact details', async () => {
    await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(registration).expect(201);

    for (const cnic of ['35202-1234567-1', '3520212345671']) {
      const res = await helper(cnic).expect(200);
      expect(res.body.customer).toEqual({
        name: 'Counter Test Customer',
        cnicMasked: maskCnic('35202-1234567-1'),
        phones: ['Tecno Spark 20'],
        phonesOnFile: 1,
        overdueInstallments: 0,
        outstandingBalance: 30_000,
      });
    }
    // Nothing a counter login is not allowed to see.
    const body = JSON.stringify((await helper('35202-1234567-1')).body);
    expect(body).not.toContain('Model Town');
    expect(body).not.toContain('0300-1112233');
  });

  it('answers null for an unknown or incomplete CNIC', async () => {
    expect((await helper('35202-9999999-9').expect(200)).body.customer).toBeNull();
    expect((await helper('35202').expect(200)).body.customer).toBeNull();
  });

  it("does not find another shop's customer", async () => {
    await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(registration).expect(201);
    expect((await helper('35202-1234567-1', ACCOUNTS.otherDealerAdmin).expect(200)).body.customer).toBeNull();
  });

  it("lists the shop's recent models once each, newest first, with the last price", async () => {
    await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(registration).expect(201);

    const res = await helper().expect(200);
    expect(res.body.recentModels[0]).toEqual({ brand: 'Tecno', model: 'Spark 20', ramStorage: '8GB / 128GB', price: 38_000 });
    const keys = res.body.recentModels.map((m: { brand: string; model: string }) => `${m.brand} ${m.model}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(res.body.recentModels.length).toBeLessThanOrEqual(6);
  });

  it("returns the shop's own grace period", async () => {
    const policy = (await repo.devicePolicies.findByDealer('dealer-1'))!;
    await repo.devicePolicies.update(policy.id, { gracePeriodDays: 5 });
    expect((await helper().expect(200)).body.gracePeriodDays).toBe(5);
  });

  it('is for shop logins only', async () => {
    await helper(undefined, ACCOUNTS.customer).expect(403);
  });
});

describe('a mobile number already on file', () => {
  const second = {
    ...registration,
    customer: { ...registration.customer, name: 'Second Buyer', cnic: '35202-7654321-9' },
    device: { ...registration.device, imei: '490154203237518' },
  };
  const owners = async (phone: string, account: string = ACCOUNTS.dealerAdmin) =>
    (await as(account).get(`/api/customers/sale-helper?phone=${encodeURIComponent(phone)}`).expect(200)).body.phoneOwners;

  it('shows whose it is, however the number is written', async () => {
    await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(registration).expect(201);

    for (const phone of ['0300-1112233', '03001112233', '+923001112233']) {
      expect(await owners(phone)).toMatchObject([{ name: 'Counter Test Customer', phonesOnFile: 1, outstandingBalance: 30_000 }]);
    }
    expect(JSON.stringify(await owners('03001112233'))).not.toContain('1234567');
    expect(await owners('0300')).toEqual([]);
    expect(await owners('0345-9998877')).toEqual([]);
    expect(await owners('0300-1112233', ACCOUNTS.otherDealerAdmin)).toEqual([]);
  });

  it('is refused until the counter accepts it, then saved for both customers', async () => {
    const first = await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(registration).expect(201);

    const refused = await as(ACCOUNTS.dealerStaff).post('/api/customers').send(second).expect(409);
    expect(refused.body.code).toBe('PHONE_ON_FILE');

    const res = await as(ACCOUNTS.dealerStaff).post('/api/customers').send({ ...second, sharedPhoneAccepted: true }).expect(201);
    expect(res.body.customer.id).not.toBe(first.body.customer.id);
    expect((await repo.customers.findById(res.body.customer.id))!.phone).toBe('0300-1112233');
    expect(await owners('0300-1112233')).toHaveLength(2);

    const [entry] = await repo.auditLogs.findMany({ where: { targetId: res.body.customer.id, action: 'CUSTOMER_CREATED' } });
    expect(entry!.details).toContain('shared with Counter Test Customer');

    // Sharing a number does not block later edits, but taking someone's number still is.
    const url = `/api/customers/${res.body.customer.id}`;
    await as(ACCOUNTS.dealerAdmin).patch(url).send({ phone: '0300-1112233', address: 'House 2, Test Street, Lahore' }).expect(200);
    const other = await as(ACCOUNTS.dealerAdmin).patch(url).send({ cnic: '35202-1234567-1' });
    expect(other.status).toBe(409);
  });
});

describe('selling a returning customer another phone without their details', () => {
  it('needs only the CNIC and the name on file', async () => {
    const first = await as(ACCOUNTS.dealerAdmin).post('/api/customers').send(registration).expect(201);

    const res = await as(ACCOUNTS.dealerAdmin)
      .post('/api/customers')
      .send({
        customer: { name: 'Counter Test Customer', cnic: '3520212345671' },
        device: { ...registration.device, imei: '490154203237518' },
        plan: registration.plan,
      })
      .expect(201);

    expect(res.body.customer.id).toBe(first.body.customer.id);
    // The record on file is kept as it was.
    const onFile = (await repo.customers.findById(first.body.customer.id))!;
    expect(onFile.address).toBe(registration.customer.address);
    expect(onFile.phone).toBe('0300-1112233');
  });

  it('still asks a new customer for every contact box, naming each one', async () => {
    const res = await as(ACCOUNTS.dealerAdmin)
      .post('/api/customers')
      .send({ customer: { name: 'Brand New Buyer', cnic: '35202-7654321-9' }, device: registration.device, plan: registration.plan })
      .expect(422);

    expect(res.body.details.map((d: { field: string }) => d.field)).toEqual([
      'customer.phone',
      'customer.address',
      'customer.emergencyContactName',
      'customer.emergencyContactPhone',
    ]);
    expect(await repo.devices.findByImei(registration.device.imei)).toBeUndefined();
  });
});
