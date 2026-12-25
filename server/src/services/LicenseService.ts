import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';

import { repo } from '../db/repositories/index.js';
import { runInTransaction, type Tx } from '../db/prisma.js';
import { DeviceLicense, LicensePack } from '../types/index.js';
import { AppError } from '../utils/AppError.js';

/**
 * Licensing.
 *
 * A licence is one lock for one handset. It is bought in a pack, spent at
 * enrolment on exactly one IMEI, and never returned — a device that is paid
 * off, removed or swapped does not give its lock back. That is the commercial
 * model, and everything here exists to make it true even when two people are
 * enrolling phones at the same counter at the same second.
 *
 * The rule is enforced in three places, deliberately overlapping:
 *
 *   1. A unique index on `device_id`, so a device physically cannot hold two.
 *   2. A compare-and-set claim, so two concurrent enrolments cannot both take
 *      the same free lock.
 *   3. This service, which is the only code allowed to spend one.
 */

export interface PackOption {
  size: number;
  /** Rupees per lock. Bigger packs are cheaper per handset. */
  unitPrice: number;
  totalPrice: number;
}

/**
 * What the platform sells today: any number of locks, priced per lock by how
 * many are bought at once. A small shop can start with five. Prices since
 * Nov 2026: 1–29 Rs 800, 30–49 Rs 700, 50–99 Rs 600, 100+ Rs 500.
 *
 * A pack records the price it was actually sold at, so changing these tiers
 * never rewrites what a dealer already paid.
 */
export const PRICE_TIERS: { minSize: number; unitPrice: number }[] = [
  { minSize: 100, unitPrice: 500 },
  { minSize: 50, unitPrice: 600 },
  { minSize: 30, unitPrice: 700 },
  { minSize: 1, unitPrice: 800 },
];

/** The largest single pack. A bigger order is two packs, each on the record. */
export const MAX_PACK_SIZE = 500;

/** The price of a pack of `size` locks, or undefined if that is not a sellable size. */
export function priceForPack(size: number): PackOption | undefined {
  if (!Number.isInteger(size) || size < 1 || size > MAX_PACK_SIZE) return undefined;
  const tier = PRICE_TIERS.find((t) => size >= t.minSize)!;
  return { size, unitPrice: tier.unitPrice, totalPrice: size * tier.unitPrice };
}

export const PACK_SIZE_RULE = `A pack is 1 to ${MAX_PACK_SIZE} locks.`;

/** Ready-made sizes the dashboard offers as one-click buttons. */
export const PACK_OPTIONS: PackOption[] = [10, 30, 50, 100].map((n) => priceForPack(n)!);

/** Kept for callers that still name it. */
export const findPackOption = priceForPack;

/**
 * `ALMAS-L-7F3A-9C2E-B41D`.
 *
 * Random rather than sequential: a licence key is shown to the shop and printed
 * on their invoice, and a guessable one would let a dealer work out how many
 * locks the platform has sold in total.
 */
function mintKey(): string {
  const raw = crypto.randomBytes(6).toString('hex').toUpperCase();
  return `ALMAS-L-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export interface IssuePackParams {
  dealerId: string;
  size: number;
  /** The shop's own payment reference — bank slip, JazzCash TID, receipt no. */
  reference?: string;
  actor: { id?: string; name: string };
  /**
   * The price already agreed for this pack, when there is one. A lock order
   * fixes its price the moment the shop places it; approving it days later must
   * issue the pack at that price, not at whatever the tiers say by then.
   */
  price?: { unitPrice: number; totalPrice: number };
  /**
   * Joins a transaction already in progress, which dealer sign-up needs: the
   * shop, its owner login and its first pack have to land together. Prisma has
   * no nested interactive transactions, so a caller that is already inside one
   * must pass it rather than let this open a second.
   */
  tx?: Tx;
}

export class LicenseService {
  /**
   * Records a purchase and mints its locks.
   *
   * The pack and every one of its licences land in one transaction: a pack that
   * exists with fewer locks than the dealer paid for is worse than no pack.
   */
  public static async issuePack(
    params: IssuePackParams
  ): Promise<{ pack: LicensePack; licenses: number }> {
    const option = findPackOption(params.size);
    if (!option) {
      throw AppError.badRequest(
        PACK_SIZE_RULE
      );
    }

    const dealer = await repo.dealers.findById(params.dealerId, params.tx);
    if (!dealer) throw AppError.notFound('Dealer');
    if (!dealer.active || dealer.deletedAt) throw AppError.forbidden('This shop is no longer active.');

    const nowIso = new Date().toISOString();
    const packId = `pack-${uuidv4().substring(0, 8)}`;

    const mint = async (tx: Tx) => {
      await tx.$queryRaw`SELECT id FROM dealers WHERE id = ${params.dealerId} FOR UPDATE`;
      const shop = await tx.dealer.findUnique({ where: { id: params.dealerId } });
      if (!shop?.active || shop.deletedAt) throw AppError.forbidden('This shop is no longer active.');
      const pack = await repo.licensePacks.create(
        {
          id: packId,
          dealerId: params.dealerId,
          size: option.size,
          unitPrice: params.price?.unitPrice ?? option.unitPrice,
          totalPrice: params.price?.totalPrice ?? option.totalPrice,
          reference: params.reference?.trim() || null,
          issuedById: params.actor.id ?? null,
          issuedByName: params.actor.name,
          createdAt: nowIso,
        },
        tx
      );

      const licenses: DeviceLicense[] = Array.from({ length: option.size }, () => ({
        id: `lic-${uuidv4().substring(0, 12)}`,
        dealerId: params.dealerId,
        packId,
        licenseKey: mintKey(),
        status: 'AVAILABLE' as const,
        deviceId: null,
        imei: null,
        consumedAt: null,
        createdAt: nowIso,
      }));

      await repo.deviceLicenses.createMany(licenses, tx);

      // The shop has now been sold locks; it is no longer waiting to pay.
      await repo.dealers.update(params.dealerId, { requestedPackSize: null }, tx);

      return { pack, licenses: licenses.length };
    };

    return params.tx ? mint(params.tx) : runInTransaction(mint);
  }

  /** How many locks this dealer can still spend. */
  public static countAvailable(dealerId: string, tx?: Tx): Promise<number> {
    return repo.deviceLicenses.countAvailable(dealerId, tx);
  }

  /**
   * Spends one lock on a handset.
   *
   * Returns the licence the device already holds when it has one, which is what
   * makes re-enrolment free: a factory reset, a replaced DPC or a repeated QR
   * scan puts the same phone through here again, and the shop is not charged
   * twice for the same handset.
   *
   * Throws when the dealer has none left. It throws rather than enrolling on
   * credit, because an enrolled device with no licence behind it is exactly the
   * state this model exists to prevent.
   */
  public static async claimForDevice(params: {
    dealerId: string;
    deviceId: string;
    imei: string;
    tx?: Tx;
  }): Promise<{ license: DeviceLicense; alreadyHeld: boolean }> {
    const existing = await repo.deviceLicenses.findByDevice(params.deviceId, params.tx);
    if (existing) {
      return { license: existing, alreadyHeld: true };
    }

    /**
     * Claim by compare-and-set.
     *
     * `updateMany` filtered on the row still being AVAILABLE is atomic, so of
     * two enrolments racing for the last lock exactly one wins and the other
     * comes back here for the next candidate. Reading a free licence and then
     * writing to it would let both take the same one.
     */
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = await repo.deviceLicenses.findFirstAvailable(params.dealerId, params.tx);
      if (!candidate) break;

      const claimed = await repo.deviceLicenses.claim(
        candidate.id,
        {
          status: 'CONSUMED',
          deviceId: params.deviceId,
          imei: params.imei,
          consumedAt: new Date().toISOString(),
        },
        params.tx
      );

      if (claimed) {
        return { license: claimed, alreadyHeld: false };
      }
    }

    throw AppError.badRequest(
      'You have no device locks left. Each handset needs its own lock, and locks are not returned when a plan is paid off. The shop owner needs to add locks before more phones are enrolled.'
    );
  }

  /** The licence position of one dealership, as the settings and licence pages show it. */
  public static async summaryFor(dealerId: string): Promise<{
    available: number;
    consumed: number;
    void: number;
    total: number;
    packs: LicensePack[];
    spent: number;
  }> {
    const [available, consumed, voided, packs] = await Promise.all([
      repo.deviceLicenses.countAvailable(dealerId),
      repo.deviceLicenses.countByStatus(dealerId, 'CONSUMED'),
      repo.deviceLicenses.countByStatus(dealerId, 'VOID'),
      repo.licensePacks.findByDealer(dealerId),
    ]);

    return {
      available,
      consumed,
      void: voided,
      total: available + consumed + voided,
      packs,
      spent: packs.reduce((sum, p) => sum + p.totalPrice, 0),
    };
  }
}
