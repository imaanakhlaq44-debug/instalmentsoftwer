import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';

import { as, anonymous, reseed, repo, ACCOUNTS } from '../helpers.js';
import { disconnectDatabase } from '../../src/db/prisma.js';
import { OverdueEngine } from '../../src/services/OverdueEngine.js';
import { RESTRICTED_APPS } from '../../src/services/StagedRestrictions.js';
import { toBusinessDate } from '../../src/services/InstallmentMath.js';

beforeEach(async () => {
  await reseed();
}, 60_000);

afterAll(async () => {
  await disconnectDatabase();
});

const SIGNATURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function setPolicy(updates: Record<string, unknown>) {
  const res = await as(ACCOUNTS.dealerAdmin).put('/api/settings/policy').send(updates);
  expect(res.status).toBe(200);
}

let counter = 0;
function imeiFrom(base14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    let digit = Number(base14[i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return base14 + String((10 - (sum % 10)) % 10);
}

/** A sale, its contract signed under the terms now in force, and an enrolled handset. */
async function signedEnrolledSale(firstDueDate = '2026-09-05') {
  const unique = String((Number(Date.now().toString().slice(-7)) + counter++) % 10_000_000).padStart(7, '0');
  const sale = await as(ACCOUNTS.dealerAdmin)
    .post('/api/customers')
    .send({
      customer: {
        name: 'Test Buyer',
        phone: `0300${unique}`,
        cnic: `35201-${unique}-3`,
        address: '12 Ferozepur Road, Lahore',
        emergencyContactName: 'Next of Kin',
        emergencyContactPhone: `0301${unique}`,
      },
      device: { brand: 'Infinix', model: 'Hot 40', imei: imeiFrom(`35${unique}90123`.slice(0, 14)), purchasePrice: 60000 },
      plan: { downPayment: 12000, totalInstallments: 6, firstDueDate, gracePeriodDays: 3 },
    });
  expect(sale.status).toBe(201);
  const deviceId = sale.body.device.id as string;

  const contract = (await repo.contracts.findByDevice(deviceId))!;
  const signed = await as(ACCOUNTS.dealerAdmin)
    .post(`/api/contracts/${contract.id}/sign`)
    .send({ signerName: 'Test Buyer', signatureImage: SIGNATURE, declarationAccepted: true });
  expect(signed.status).toBe(200);

  const qr = await as(ACCOUNTS.dealerAdmin).post('/api/enrollment/generate').send({ deviceId, qrType: 'STANDARD' });
  const enrolled = await anonymous().post('/api/dpc/enroll').send({ token: qr.body.token.token, dpcVersion: '2.5.0' });
  expect(enrolled.status).toBe(201);
  await anonymous().post('/api/dpc/check-in').set('Authorization', `Device ${enrolled.body.deviceId}.${enrolled.body.deviceToken}`).send({isDeviceOwner:true,setupComplete:true}).expect(200);

  return { deviceId, contractId: contract.id, credential: `Device ${enrolled.body.deviceId}.${enrolled.body.deviceToken}` };
}

function shift(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * A signed, enrolled sale whose first installment fell due `days` ago. The
 * schedule itself is never rewritten afterwards: a plan that no longer matches
 * its signed agreement may not be restricted at all.
 */
async function lateSale(days: number) {
  const today = toBusinessDate(new Date());
  const sale = await signedEnrolledSale(shift(today, -days));
  const plan = (await repo.installmentPlans.findByDevice(sale.deviceId))!;
  const first = (await repo.installments.findByPlan(plan.id)).sort((a, b) => a.installmentNumber - b.installmentNumber)[0];
  await repo.installments.update(first.id, { status: first.graceDate < today ? 'OVERDUE' : 'DUE_TODAY' });
  return { ...sale, first };
}

/** Changes what the shop may change without touching the signed schedule. */
async function setFirst(id: string, fields: { amountPaid?: number; graceDate?: string }) {
  const today = toBusinessDate(new Date());
  const status = fields.graceDate !== undefined && fields.graceDate >= today ? 'DUE_TODAY' : 'OVERDUE';
  await repo.installments.update(id, { ...fields, status });
}

async function markOverdue(deviceId: string, howMany: number) {
  const plan = (await repo.installmentPlans.findByDevice(deviceId))!;
  const installments = (await repo.installments.findByPlan(plan.id)).sort((a, b) => a.installmentNumber - b.installmentNumber);
  for (const inst of installments.slice(0, howMany)) {
    await repo.installments.update(inst.id, { status: 'OVERDUE' });
  }
}

/** A customer who genuinely signed under an older version, hash and all. */
async function signedUnder(contractId: string, version: string) {
  const contract = (await repo.contracts.findById(contractId))!;
  const documentHash = crypto.createHash('sha256').update(`${version}\n${contract.snapshot}`).digest('hex');
  await repo.contracts.update(contractId, { termsVersion: version, documentHash });
}

async function policyFor(credential: string) {
  const res = await anonymous().post('/api/dpc/check-in').set('Authorization', credential).send({});
  expect(res.status).toBe(200);
  return res.body.policy;
}

describe('stages by days late (terms v1.5)', () => {
  const stageAt = async (days: number) => policyFor((await lateSale(days)).credential);

  it('turns SMS, then calls, then apps off as the days pass', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });

    // Inside the grace period: nothing, even at the SMS day count.
    expect((await stageAt(3)).restrictionStage).toBe(0);
    expect(await stageAt(4)).toMatchObject({ restrictionStage: 1, restrictionLevel: 0, restrictedApps: [] });
    expect(await stageAt(7)).toMatchObject({ restrictionStage: 2, restrictionLevel: 1, restrictedApps: [] });

    const apps = await stageAt(15);
    expect(apps).toMatchObject({ restrictionStage: 3, restrictionLevel: 2, locked: false });
    expect(apps.restrictedApps).toEqual([...RESTRICTED_APPS]);
  });

  it('holds a customer who paid at least half one stage back', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { credential, first } = await lateSale(8);
    expect((await policyFor(credential)).restrictionStage).toBe(2);

    await setFirst(first.id, { amountPaid: Math.floor(first.amountDue / 4) });
    expect((await policyFor(credential)).restrictionStage).toBe(2);

    await setFirst(first.id, { amountPaid: Math.ceil(first.amountDue / 2) });
    expect((await policyFor(credential)).restrictionStage).toBe(1);
  });

  it('starts again from the first stage after the shop extends the grace', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const today = toBusinessDate(new Date());
    const { credential, first } = await lateSale(25);
    expect((await policyFor(credential)).restrictionStage).toBe(3);

    // While the extension runs, nothing at all.
    await setFirst(first.id, { graceDate: shift(today, 2) });
    expect((await policyFor(credential)).restrictionStage).toBe(0);

    // Once it has run out, the first stage, not straight to the apps.
    await setFirst(first.id, { graceDate: shift(today, -1) });
    expect((await policyFor(credential)).restrictionStage).toBe(1);
  });

  it('lifts every stage once the installment is paid', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { credential, first } = await lateSale(16);
    expect((await policyFor(credential)).restrictionStage).toBe(3);

    await repo.installments.update(first.id, { amountPaid: first.amountDue, status: 'PAID' });
    expect(await policyFor(credential)).toMatchObject({ restrictionStage: 0, restrictionLevel: 0, restrictedApps: [] });
  });

  it('wakes the handset the moment a payment is recorded', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId, first } = await lateSale(8);
    const before = (await repo.devices.findById(deviceId))!.commandVersion ?? 0;
    const device = (await repo.devices.findById(deviceId))!;

    const res = await as(ACCOUNTS.dealerAdmin).post('/api/payments').send({
      customerId: device.customerId, amount: first.amountDue, paymentMethod: 'CASH',
    });
    expect([200, 201]).toContain(res.status);
    expect((await repo.devices.findById(deviceId))!.commandVersion ?? 0).toBeGreaterThan(before);
  });

  it('lifts an automatic lock once a payment brings the plan back below the lock stage', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    // The first installment is 40 days late (lock), the second about 10 (calls).
    const { deviceId, credential, first } = await lateSale(40);
    await OverdueEngine.runEvaluation(toBusinessDate(new Date()));
    expect(['LOCKED', 'LOCK_PENDING']).toContain((await repo.devices.findById(deviceId))!.status);

    const device = (await repo.devices.findById(deviceId))!;
    const res = await as(ACCOUNTS.dealerAdmin).post('/api/payments').send({
      customerId: device.customerId, amount: first.amountDue, paymentMethod: 'CASH',
    });
    expect([200, 201]).toContain(res.status);

    const after = (await repo.devices.findById(deviceId))!;
    expect(['LOCKED', 'LOCK_PENDING']).not.toContain(after.status);
    // The second installment is still late, so its stage applies on the phone.
    expect((await policyFor(credential)).restrictionStage).toBeGreaterThanOrEqual(1);
  });

  it('never applies a schedule stricter than the one the customer signed', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { credential } = await lateSale(5);
    await setPolicy({ stageSmsDays: 1, stageCallsDays: 2, stageAppsDays: 3, stageLockDays: 4 });
    expect((await policyFor(credential)).restrictionStage).toBe(1);
  });

  it('uses a more lenient schedule the shop sets after signing', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { credential } = await lateSale(8);
    await setPolicy({ stageSmsDays: 10, stageCallsDays: 20, stageAppsDays: 30, stageLockDays: 40 });
    expect((await policyFor(credential)).restrictionStage).toBe(0);
  });

  it('prints the shop\'s day counts in the contract', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true, stageSmsDays: 4, stageCallsDays: 8, stageAppsDays: 16, stageLockDays: 25 });
    const { contractId } = await signedEnrolledSale();
    const contract = (await repo.contracts.findById(contractId))!;
    expect(JSON.parse(contract.snapshot).stagedRestrictions).toEqual({
      enabled: true,
      days: { sms: 4, calls: 8, apps: 16, lock: 25 },
    });
  });
});

describe('customers who signed before v1.5 keep their schedule', () => {
  it('blocks calls and SMS at one missed installment, adds apps at two', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId, contractId, credential } = await signedEnrolledSale();
    await signedUnder(contractId, '1.4');

    expect((await policyFor(credential)).restrictionStage).toBe(0);

    await markOverdue(deviceId, 1);
    let policy = await policyFor(credential);
    expect(policy).toMatchObject({ restrictionStage: 2, restrictionLevel: 1, restrictedApps: [] });

    await markOverdue(deviceId, 2);
    policy = await policyFor(credential);
    expect(policy).toMatchObject({ restrictionStage: 3, restrictionLevel: 2, locked: false });
    expect(policy.restrictedApps).toEqual([...RESTRICTED_APPS]);
  });


  it('applies nothing while the dealer has staged restrictions off', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: false });
    const { credential } = await lateSale(16);
    expect((await policyFor(credential)).restrictionStage).toBe(0);
  });

  it('applies nothing when the contract was signed with the stages off', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: false });
    const { credential } = await lateSale(16);
    // Turned on afterwards: this customer never agreed to it.
    await setPolicy({ stagedRestrictionsEnabled: true });
    expect((await policyFor(credential)).restrictionStage).toBe(0);
  });
});

describe('the nightly engine under staged restrictions', () => {
  it('does not lock at the first stages', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await signedEnrolledSale();

    // The first installment fell due on 2026-09-05: 19 days late.
    await OverdueEngine.runEvaluation('2026-09-24');

    const device = (await repo.devices.findById(deviceId))!;
    expect(device.status).not.toBe('LOCKED');
    expect(device.status).not.toBe('LOCK_PENDING');
  });

  it('locks at 20 days late', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await signedEnrolledSale();

    await OverdueEngine.runEvaluation('2026-09-25');

    const device = (await repo.devices.findById(deviceId))!;
    expect(['LOCKED', 'LOCK_PENDING']).toContain(device.status);
  });

  it('keeps a pre-v1.5 customer unlocked until the third missed installment', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId, contractId } = await signedEnrolledSale();
    await signedUnder(contractId, '1.4');

    await OverdueEngine.runEvaluation('2026-09-25');
    expect(['LOCKED', 'LOCK_PENDING']).not.toContain((await repo.devices.findById(deviceId))!.status);

    await OverdueEngine.runEvaluation('2026-11-10');
    expect(['LOCKED', 'LOCK_PENDING']).toContain((await repo.devices.findById(deviceId))!.status);
  });

  it('warns the customer the day before a stage begins', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await signedEnrolledSale();
    const device = (await repo.devices.findById(deviceId))!;

    // Last day of grace; SMS goes off tomorrow.
    await OverdueEngine.runEvaluation('2026-09-08');

    const warning = await repo.notifications.findFirst({ customerId: device.customerId!, title: 'Restriction Tomorrow' });
    expect(warning?.message).toMatch(/Tomorrow sending SMS will be turned off/);
    expect(warning?.message).toMatch(/emergency calls keep working/);
  });
});

describe('the shop\'s stage settings', () => {
  it('refuses stages out of order', async () => {
    const res = await as(ACCOUNTS.dealerAdmin)
      .put('/api/settings/policy')
      .send({ stageSmsDays: 7, stageCallsDays: 3 });
    expect(res.status).toBe(400);
  });

  it('saves a valid schedule', async () => {
    await setPolicy({ stageSmsDays: 2, stageCallsDays: 5, stageAppsDays: 10, stageLockDays: 15 });
    const res = await as(ACCOUNTS.dealerAdmin).get('/api/settings');
    expect(res.body.policy ?? res.body).toMatchObject({ stageSmsDays: 2, stageCallsDays: 5, stageAppsDays: 10, stageLockDays: 15 });
  });
});

describe('a new shop starts with enforcement on', () => {
  it('signs up with staged restrictions, the 3/7/15/20 schedule and a 3-day offline rule', async () => {
    const res = await anonymous().post('/api/auth/register-dealer').send({
      name: 'Bismillah Mobiles',
      ownerName: 'Kashif Ali',
      email: 'kashif@bismillahmobiles.pk',
      phone: '03001234567',
      city: 'Faisalabad',
      address: 'Shop 12, Rail Bazaar, Faisalabad',
      password: 'Bismillah#2026',
      packSize: 5,
    });
    expect(res.status).toBe(201);

    const policy = (await repo.devicePolicies.findByDealer(res.body.dealer.id))!;
    expect(policy).toMatchObject({
      autoLockEnabled: true, stagedRestrictionsEnabled: true, offlineLockAfterDays: 3,
      stageSmsDays: 3, stageCallsDays: 7, stageAppsDays: 15, stageLockDays: 20,
    });
  });
});

describe('one phone\'s days, changed after the sale', () => {
  const daysUrl = (id: string) => `/api/devices/${id}/restriction-days`;

  it('shows what was signed and what the phone follows', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await signedEnrolledSale();

    const res = await as(ACCOUNTS.dealerAdmin).get(daysUrl(deviceId));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      applies: true,
      shopEnabled: true,
      signed: { sms: 3, calls: 7, apps: 15, lock: 20 },
      phone: null,
      effective: { sms: 3, calls: 7, apps: 15, lock: 20 },
    });
  });

  it('gives one customer more days, and the phone follows at once', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId, credential } = await lateSale(8);
    expect((await policyFor(credential)).restrictionStage).toBe(2);
    const before = (await repo.devices.findById(deviceId))!.commandVersion ?? 0;

    const res = await as(ACCOUNTS.dealerAdmin).put(daysUrl(deviceId)).send({ sms: 5, calls: 10, apps: 20, lock: 30 });
    expect(res.status).toBe(200);
    expect(res.body.effective).toEqual({ sms: 5, calls: 10, apps: 20, lock: 30 });

    expect((await policyFor(credential)).restrictionStage).toBe(1);
    expect((await repo.devices.findById(deviceId))!.commandVersion ?? 0).toBeGreaterThan(before);

    // Another customer of the same shop is untouched.
    const other = await lateSale(8);
    expect((await policyFor(other.credential)).restrictionStage).toBe(2);
  });

  it('refuses fewer days than the customer signed for', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await signedEnrolledSale();

    const res = await as(ACCOUNTS.dealerAdmin).put(daysUrl(deviceId)).send({ sms: 2, calls: 7, apps: 15, lock: 18 });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/need a new agreement/);
    expect((await repo.devices.findById(deviceId))!.stageSmsDays ?? null).toBeNull();
  });

  it('refuses days out of order', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await signedEnrolledSale();

    const res = await as(ACCOUNTS.dealerAdmin).put(daysUrl(deviceId)).send({ sms: 10, calls: 8, apps: 15, lock: 20 });
    expect(res.status).toBe(422);
  });

  it('goes back to the shop settings on reset', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await signedEnrolledSale();
    await as(ACCOUNTS.dealerAdmin).put(daysUrl(deviceId)).send({ sms: 5, calls: 10, apps: 20, lock: 30 }).expect(200);

    const res = await as(ACCOUNTS.dealerAdmin).put(daysUrl(deviceId)).send({ reset: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ phone: null, effective: { sms: 3, calls: 7, apps: 15, lock: 20 } });
  });

  it('lifts an automatic lock when the new days put the phone back below the lock', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await lateSale(25);
    await OverdueEngine.runEvaluation(toBusinessDate(new Date()));
    expect(['LOCKED', 'LOCK_PENDING']).toContain((await repo.devices.findById(deviceId))!.status);

    await as(ACCOUNTS.dealerAdmin).put(daysUrl(deviceId)).send({ sms: 3, calls: 7, apps: 15, lock: 40 }).expect(200);
    expect(['LOCKED', 'LOCK_PENDING']).not.toContain((await repo.devices.findById(deviceId))!.status);
  });

  it('says why when the customer signed the older agreement', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId, contractId } = await signedEnrolledSale();
    await signedUnder(contractId, '1.4');

    const view = await as(ACCOUNTS.dealerAdmin).get(daysUrl(deviceId));
    expect(view.body).toMatchObject({ applies: false, reason: expect.stringMatching(/older agreement/) });
    const res = await as(ACCOUNTS.dealerAdmin).put(daysUrl(deviceId)).send({ sms: 5, calls: 10, apps: 20, lock: 30 });
    expect(res.status).toBe(409);
  });

  it('is for the shop owner only', async () => {
    await setPolicy({ autoLockEnabled: true, stagedRestrictionsEnabled: true });
    const { deviceId } = await signedEnrolledSale();
    const staff = await as(ACCOUNTS.dealerStaff).put(daysUrl(deviceId)).send({ sms: 5, calls: 10, apps: 20, lock: 30 });
    expect(staff.status).toBe(403);
    const otherShop = await as(ACCOUNTS.otherDealerAdmin).get(daysUrl(deviceId));
    expect([403, 404]).toContain(otherShop.status);
  });
});
