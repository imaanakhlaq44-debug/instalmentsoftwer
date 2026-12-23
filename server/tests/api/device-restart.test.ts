import { describe, it, expect, beforeEach, afterAll } from 'vitest';

import { as, anonymous, reseed, repo, ACCOUNTS } from '../helpers.js';
import { disconnectDatabase } from '../../src/db/prisma.js';

beforeEach(async () => {
  await reseed();
}, 60_000);

afterAll(async () => {
  await disconnectDatabase();
});

/** A restart counts as done only when the phone says it came back. */

async function connectedPhone(dpcVersion = '1.9.3') {
  const [pending] = await repo.devices.findMany({ where: { dealerId: 'dealer-1', status: 'PENDING' }, take: 1 });
  const deviceId = pending!.id;
  const qr = await as(ACCOUNTS.dealerAdmin).post('/api/enrollment/generate').send({ deviceId, qrType: 'STANDARD' });
  const enrolled = await anonymous().post('/api/dpc/enroll').send({ token: qr.body.token.token, dpcVersion });
  expect(enrolled.status).toBe(201);
  const phone = { deviceId, credential: `Device ${enrolled.body.deviceId}.${enrolled.body.deviceToken}` };
  await checkIn(phone.credential, { isDeviceOwner: true, setupComplete: true });
  return phone;
}

async function checkIn(credential: string, body: Record<string, unknown> = {}) {
  const res = await anonymous().post('/api/dpc/check-in').set('Authorization', credential).send(body);
  expect(res.status).toBe(200);
  return res.body;
}

const restart = (deviceId: string, account = ACCOUNTS.dealerAdmin) =>
  as(account).post(`/api/devices/${deviceId}/reboot`).send({});

const confirm = (credential: string, id: string) =>
  anonymous().post('/api/dpc/restart/ack').set('Authorization', credential).send({ id });

const row = (deviceId: string) => repo.deviceActionLogs.findFirst({ deviceId, action: 'REBOOT' });

describe('restarting the phone', () => {
  it('reaches the phone, and is done only when the phone says it is back', async () => {
    const { deviceId, credential } = await connectedPhone();

    expect((await restart(deviceId)).status).toBe(200);
    expect((await row(deviceId))!.deviceAck).toBe(false);

    const asked = (await checkIn(credential)).restart;
    expect(asked).toEqual({ id: (await row(deviceId))!.id });

    expect((await confirm(credential, asked.id)).body).toEqual({ confirmed: true });
    expect((await row(deviceId))!.deviceAck).toBe(true);
    expect((await checkIn(credential)).restart).toBeUndefined();
  });

  it('wakes a phone that is waiting', async () => {
    const { deviceId, credential } = await connectedPhone();
    const wait = (after: string) =>
      anonymous().get('/api/dpc/wait').query({ after }).set('Authorization', credential);
    const before = (await wait('')).body.state as string;

    const waiting = wait(before).then((res) => res.body.state as string);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = Date.now();
    await restart(deviceId);
    expect(await waiting).not.toBe(before);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('is not carried out late, but a late confirmation still counts', async () => {
    const { deviceId, credential } = await connectedPhone();
    await restart(deviceId);
    const { id } = (await row(deviceId))!;
    await repo.deviceActionLogs.update(id, { createdAt: new Date(Date.now() - 11 * 60_000).toISOString() });

    expect((await checkIn(credential)).restart).toBeUndefined();
    expect((await confirm(credential, id)).body).toEqual({ confirmed: true });
  });

  it('refuses a second request while the first is still on its way', async () => {
    const { deviceId } = await connectedPhone();
    await restart(deviceId);
    const again = await restart(deviceId);
    expect(again.status).toBe(409);
    expect(await repo.deviceActionLogs.findMany({ where: { deviceId, action: 'REBOOT' } })).toHaveLength(1);
  });

  it('tells the shop when the app is too old, and records nothing', async () => {
    const { deviceId } = await connectedPhone('1.9.2');
    const res = await restart(deviceId);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/too old/);
    expect(await row(deviceId)).toBeUndefined();
  });

  it('refuses a phone that is offline or was never connected', async () => {
    const never = (await repo.devices.findFirst({ dealerId: 'dealer-1', status: 'PENDING' }))!;
    expect((await restart(never.id)).status).toBe(400);

    const { deviceId } = await connectedPhone();
    await repo.devices.update(deviceId, { isOnline: false });
    expect((await restart(deviceId)).status).toBe(400);
    expect(await row(deviceId)).toBeUndefined();
  });

  it('is for the shop owner, and for their own phones', async () => {
    const { deviceId } = await connectedPhone();
    expect((await restart(deviceId, ACCOUNTS.dealerStaff)).status).toBe(403);

    await restart(deviceId);
    const { id } = (await row(deviceId))!;
    const other = (await repo.devices.findMany({ where: { NOT: { id: deviceId } }, take: 1 }))[0]!;
    const { DeviceRestarts } = await import('../../src/services/DeviceRestarts.js');
    expect(await DeviceRestarts.confirm(other, id)).toBe(false);
    expect((await row(deviceId))!.deviceAck).toBe(false);
  });
});
