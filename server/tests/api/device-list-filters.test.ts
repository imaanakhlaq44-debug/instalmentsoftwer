import { describe, it, expect, beforeEach, afterAll } from 'vitest';

import { as, reseed, repo, ACCOUNTS } from '../helpers.js';
import { disconnectDatabase, prisma } from '../../src/db/prisma.js';

/**
 * The home page shows counts ("3 late phones") that open the phones list with
 * a filter. A count and the list it opens must always agree, or the shop sees
 * "3" and finds 2.
 */

beforeEach(async () => {
  await reseed();
}, 60_000);

afterAll(async () => {
  await disconnectDatabase();
});

const stats = async () => (await as(ACCOUNTS.dealerAdmin).get('/api/dashboard/stats').expect(200)).body;
const listTotal = async (query: string) =>
  (await as(ACCOUNTS.dealerAdmin).get(`/api/devices?limit=100&${query}`).expect(200)).body.pagination.total as number;

/** Three managed phones of dealer-1, to put into known states. */
async function threePhones() {
  const rows = await prisma.device.findMany({ where: { dealerId: 'dealer-1', noLock: false }, take: 3, orderBy: { id: 'asc' } });
  expect(rows.length).toBe(3);
  return rows;
}

describe('home page counts match the list they open', () => {
  it('locked: includes a lock still on its way to the phone', async () => {
    const [a, b] = await threePhones();
    await repo.devices.update(a.id, { status: 'LOCKED' });
    await repo.devices.update(b.id, { status: 'LOCK_PENDING' });

    const ids = ((await as(ACCOUNTS.dealerAdmin).get('/api/devices?limit=100&status=LOCKED').expect(200)).body.data as any[]).map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await listTotal('status=LOCKED')).toBe((await stats()).lockedDevices);
  });

  it('late', async () => {
    const [a] = await threePhones();
    await repo.devices.update(a.id, { status: 'OVERDUE' });

    expect(await listTotal('status=OVERDUE')).toBe((await stats()).overdueDevices);
  });

  it('silent for 3 days: same rule on both sides, and a search still works with it', async () => {
    const [a, b, c] = await threePhones();
    const old = new Date(Date.now() - 4 * 86_400_000).toISOString();
    const fresh = new Date().toISOString();
    await repo.devices.update(a.id, { status: 'ACTIVE', lastCheckInAt: old });
    await repo.devices.update(b.id, { status: 'OVERDUE', lastCheckInAt: fresh });
    // Waiting for setup is not "silent": the phone was never connected.
    await repo.devices.update(c.id, { status: 'PENDING', lastCheckInAt: old });

    const ids = ((await as(ACCOUNTS.dealerAdmin).get('/api/devices?limit=100&silent=true').expect(200)).body.data as any[]).map((d) => d.id);
    expect(ids).toContain(a.id);
    expect(ids).not.toContain(b.id);
    expect(ids).not.toContain(c.id);
    expect(await listTotal('silent=true')).toBe((await stats()).silentDevices);

    const searched = ((await as(ACCOUNTS.dealerAdmin).get(`/api/devices?limit=100&silent=true&search=${encodeURIComponent(a.model)}`).expect(200)).body.data as any[]).map((d) => d.id);
    expect(searched).toContain(a.id);
  });

  it('reset protection refused', async () => {
    const [a] = await threePhones();
    await repo.devices.update(a.id, { status: 'ACTIVE', frpStatus: 'REFUSED' } as any);

    expect(await listTotal('frp=refused')).toBe((await stats()).frpRefusedDevices);
  });
});
