import { describe, it, expect, beforeEach, afterAll } from 'vitest';

import { as, anonymous, reseed, repo, ACCOUNTS } from '../helpers.js';
import { disconnectDatabase } from '../../src/db/prisma.js';

beforeEach(async () => {
  await reseed();
}, 60_000);

afterAll(async () => {
  await disconnectDatabase();
});

/** A message counts as delivered only when the phone says it showed it. */

async function connectedPhone(dpcVersion = '1.9.1', skip = 0) {
  const pending = await repo.devices.findMany({ where: { dealerId: 'dealer-1', status: 'PENDING' }, skip, take: 1 });
  const deviceId = pending[0]!.id;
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

const send = (deviceId: string, message = 'Please visit the shop.') =>
  as(ACCOUNTS.dealerAdmin).post(`/api/devices/${deviceId}/message`).send({ title: 'Notice', message });

const confirm = (credential: string, ids: string[]) =>
  anonymous().post('/api/dpc/messages/ack').set('Authorization', credential).send({ ids });

const row = (deviceId: string) => repo.deviceActionLogs.findFirst({ deviceId, action: 'SEND_MESSAGE' });

describe('messages to the phone', () => {
  it('waits for the phone, is confirmed by it, and is not sent again', async () => {
    const { deviceId, credential } = await connectedPhone();

    const sent = await send(deviceId);
    expect(sent.status).toBe(200);
    expect(JSON.stringify(sent.body)).not.toMatch(/delivered/i);
    expect((await row(deviceId))!.deviceAck).toBe(false);

    const { messages } = await checkIn(credential);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ title: 'Notice', message: 'Please visit the shop.' });
    // Not confirmed yet, so it comes again.
    expect((await checkIn(credential)).messages).toHaveLength(1);

    expect((await confirm(credential, [messages[0].id])).body).toEqual({ confirmed: 1 });
    expect((await row(deviceId))!.deviceAck).toBe(true);
    expect((await checkIn(credential)).messages).toBeUndefined();
  });

  it('wakes a phone that is waiting', async () => {
    const { deviceId, credential } = await connectedPhone();
    const wait = (after: string) =>
      anonymous().get('/api/dpc/wait').query({ after }).set('Authorization', credential);
    const before = (await wait('')).body.state as string;

    const waiting = wait(before).then((res) => res.body.state as string);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = Date.now();
    await send(deviceId);
    expect(await waiting).not.toBe(before);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('gives messages oldest first, and drops one that is a week old', async () => {
    const { deviceId, credential } = await connectedPhone();
    await send(deviceId, 'stale');
    await repo.deviceActionLogs.update((await row(deviceId))!.id, {
      createdAt: new Date(Date.now() - 8 * 86_400_000).toISOString(),
    });
    await send(deviceId, 'first');
    await send(deviceId, 'second');
    const { messages } = await checkIn(credential);
    expect(messages.map((m: { message: string }) => m.message)).toEqual(['first', 'second']);
  });

  it('tells the shop when the app is too old, and records nothing', async () => {
    const { deviceId } = await connectedPhone('1.9.0');
    const res = await send(deviceId);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/too old/);
    expect(await row(deviceId)).toBeUndefined();
  });

  it('refuses a phone that was never connected', async () => {
    const device = (await repo.devices.findFirst({ dealerId: 'dealer-1', status: 'PENDING' }))!;
    expect((await send(device.id)).status).toBe(400);
  });

  it('does not let one phone confirm another phone’s message', async () => {
    const { deviceId } = await connectedPhone();
    await send(deviceId);
    const message = (await row(deviceId))!;

    const other = (await repo.devices.findMany({ where: { NOT: { id: deviceId }, dealerId: 'dealer-1' }, take: 1 }))[0]!;
    const { DeviceMessages } = await import('../../src/services/DeviceMessages.js');
    expect(await DeviceMessages.confirm(other, [message.id])).toBe(0);
    expect((await row(deviceId))!.deviceAck).toBe(false);
  });
});
