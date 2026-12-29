/**
 * The repository layer — the only place the application talks to PostgreSQL.
 *
 * Every aggregate gets the shared CRUD from `makeRepository`, plus the query
 * methods its own screens need. The rule that matters: **filtering, sorting and
 * pagination happen in SQL**. The JSON store loaded every row into memory and
 * filtered with a JavaScript predicate; doing that against a database would be
 * strictly worse, so no method here fetches a table to narrow it afterwards.
 */
import { prisma, Tx } from '../prisma.js';
import { makeRepository, delegate, toSkipTake, Page, PageArgs } from './base.js';
import { toDomainList } from '../mappers.js';
import { PaymentMethod } from '../../generated/prisma/enums.js';
import {
  Dealer, User, Customer, Device, EnrollmentToken, InstallmentPlan, Installment,
  Payment, Transaction, DeviceActionLog, AuditLog, DevicePolicy,
  LicensePack, DeviceLicense, DeviceLicenseStatus, LockOrder, PlatformSetting,
  Notification, NotificationTemplate, SmsRelay, Contract, HandsetTest, GatewayCheckout,
} from '../../types/index.js';

export type { Page, PageArgs };

// ---------------------------------------------------------------------------
// Shared query fragments
// ---------------------------------------------------------------------------

/**
 * Restricts a query to one dealer, or to every dealer for a super admin.
 *
 * `resolveDealerScope` returns `null` to mean "no dealer filter", and that is
 * reachable only by SUPER_ADMIN. Spreading this into a `where` keeps the
 * decision in one place instead of at every call site.
 */
export function dealerScope(dealerId: string | null): { dealerId?: string } {
  return dealerId === null ? {} : { dealerId };
}

/**
 * The filters each list screen sends.
 *
 * Declared as named types rather than inferred from the method that consumes
 * them: a repository referring to its own method's parameter type from inside
 * its object literal makes the inferred type circular.
 */
export interface TransactionFilters {
  dealerId: string | null;
  customerId?: string;
  type?: string;
  status?: string;
  from?: string;
  to?: string;
}

export interface AuditLogFilters {
  dealerId: string | null;
  action?: string;
  targetType?: string;
  userId?: string;
  search?: string;
  from?: string;
  to?: string;
}

export interface NotificationFilters {
  dealerId: string | null;
  customerId?: string;
  status?: string;
  type?: string;
}

export interface PaymentFilters {
  dealerId: string | null;
  customerId?: string;
  planId?: string;
  status?: string;
  method?: string;
  search?: string;
  from?: string;
  to?: string;
}

/** Case-insensitive `LIKE %needle%`, executed by the database. */
function contains(needle: string) {
  return { contains: needle, mode: 'insensitive' as const };
}

/** Payment methods whose name holds the searched text. An enum column cannot be searched as text. */
function matchingMethods(needle: string): { paymentMethod: { in: PaymentMethod[] } }[] {
  const wanted = needle.trim().toUpperCase().replace(/[\s-]+/g, '_');
  const found = Object.values(PaymentMethod).filter((m) => m.includes(wanted));
  return wanted && found.length > 0 ? [{ paymentMethod: { in: found } }] : [];
}

// ---------------------------------------------------------------------------
// Dealers, users, policies, licences
// ---------------------------------------------------------------------------

export const dealers = {
  ...makeRepository<Dealer>('dealer'),

  findByIds(ids: string[], tx?: Tx): Promise<Dealer[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.findMany({ where: { id: { in: ids } } }, tx);
  },

  findByCode(code: string, tx?: Tx): Promise<Dealer | undefined> {
    return this.findFirst({ code }, tx);
  },
};

export const users = {
  ...makeRepository<User>('user'),

  /** Email is matched case-insensitively; the login form does not enforce case. */
  async findByEmail(email: string, tx?: Tx): Promise<User | undefined> {
    const trimmed = email.trim();
    if (!trimmed) return undefined;
    return this.findFirst({ email: { equals: trimmed, mode: 'insensitive' } }, tx);
  },

  listForDealer(
    args: { dealerId: string | null; search?: string; role?: string } & PageArgs,
    tx?: Tx
  ): Promise<Page<User>> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.role && args.role !== 'ALL') where.role = args.role;
    if (args.search) {
      where.OR = [{ name: contains(args.search) }, { email: contains(args.search) }];
    }

    return this.paginate({ where, orderBy: { createdAt: 'desc' }, ...args }, tx);
  },
};

export const devicePolicies = {
  ...makeRepository<DevicePolicy>('devicePolicy'),

  findByDealer(dealerId: string, tx?: Tx): Promise<DevicePolicy | undefined> {
    return this.findFirst({ dealerId }, tx);
  },

  findByDealers(dealerIds: string[], tx?: Tx): Promise<DevicePolicy[]> {
    if (dealerIds.length === 0) return Promise.resolve([]);
    return this.findMany({ where: { dealerId: { in: dealerIds } } }, tx);
  },

  /** The shops that have chosen to send through the aggregator, with or without a phone behind it. */
  findUsingAggregator(tx?: Tx): Promise<DevicePolicy[]> {
    return this.findMany({ where: { smsChannel: { in: ['AGGREGATOR', 'AGGREGATOR_THEN_PHONE'] } } }, tx);
  },
};

export const licensePacks = {
  ...makeRepository<LicensePack>('licensePack'),

  findByDealer(dealerId: string, tx?: Tx): Promise<LicensePack[]> {
    return this.findMany({ where: { dealerId }, orderBy: { createdAt: 'desc' } }, tx);
  },
};

/** The parts of a lock order the platform decides on. */
export type LockOrderTerms = Pick<LockOrder, 'size' | 'totalPrice' | 'amountPaid' | 'paymentMethod' | 'transactionId'>;

export const lockOrders = {
  ...makeRepository<LockOrder>('lockOrder'),

  /**
   * Compare-and-set: moves an order out of PENDING only if it is still there.
   *
   * Returns false when somebody else decided it first. Two approvals racing for
   * the same order therefore cannot both go on to mint a pack — the second one
   * blocks on the row, then finds it no longer PENDING.
   *
   * `asSeen` narrows it further, to an order that still says what the caller
   * read: an approval must not land on an order edited in between.
   */
  async decide(id: string, updates: Partial<LockOrder>, tx?: Tx, asSeen?: LockOrderTerms): Promise<boolean> {
    return (await this.updateMany({ ...asSeen, id, status: 'PENDING' }, updates, tx)) === 1;
  },
};

export const platformSettings = makeRepository<PlatformSetting>('platformSetting');

export const deviceLicenses = {
  ...makeRepository<DeviceLicense>('deviceLicense'),

  /** The question the counter asks constantly: have we got a lock left? */
  countAvailable(dealerId: string, tx?: Tx): Promise<number> {
    return this.count({ dealerId, status: 'AVAILABLE' }, tx);
  },

  countByStatus(dealerId: string, status: DeviceLicenseStatus, tx?: Tx): Promise<number> {
    return this.count({ dealerId, status }, tx);
  },

  findByDevice(deviceId: string, tx?: Tx): Promise<DeviceLicense | undefined> {
    return this.findFirst({ deviceId }, tx);
  },

  /** Oldest first, so a dealer spends the locks they paid for first. */
  findFirstAvailable(dealerId: string, tx?: Tx): Promise<DeviceLicense | undefined> {
    return this.findMany(
      { where: { dealerId, status: 'AVAILABLE' }, orderBy: { createdAt: 'asc' }, take: 1 },
      tx
    ).then((rows) => rows[0]);
  },

  /**
   * Compare-and-set: spends a licence only if it is still unspent.
   *
   * Returns undefined when somebody else got there first, which is the signal
   * for the caller to try the next free lock rather than to fail — see
   * LicenseService.claimForDevice.
   */
  async claim(
    id: string,
    updates: Partial<DeviceLicense>,
    tx?: Tx
  ): Promise<DeviceLicense | undefined> {
    const won = await this.updateMany({ id, status: 'AVAILABLE' }, updates, tx);
    return won === 0 ? undefined : this.findById(id, tx);
  },

  /** Every lock in a pack, for the pack's detail view. */
  findByPack(packId: string, tx?: Tx): Promise<DeviceLicense[]> {
    return this.findMany({ where: { packId }, orderBy: { createdAt: 'asc' } }, tx);
  },
};

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

export const customers = {
  ...makeRepository<Customer>('customer'),

  findByIds(ids: string[], tx?: Tx): Promise<Customer[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.findMany({ where: { id: { in: ids } } }, tx);
  },

  /**
   * The duplicate guard at the counter: the same person entered twice is the
   * commonest data-quality problem in these shops. A unique index on
   * (dealer, cnic) backs this up for the concurrent case.
   */
  findDuplicate(
    args: { dealerId: string; cnic: string; phone: string; excludeId?: string },
    tx?: Tx
  ): Promise<Customer | undefined> {
    return this.findFirst(
      {
        dealerId: args.dealerId,
        active: true,
        OR: [{ cnic: args.cnic }, { phone: args.phone }],
        ...(args.excludeId ? { id: { not: args.excludeId } } : {}),
      },
      tx
    );
  },

  list(
    args: {
      dealerId: string | null;
      customerId?: string;
      search?: string;
      /** Derived from the customer's plans, not stored on the row. */
      paymentStatus?: 'ALL' | 'CURRENT' | 'OVERDUE' | 'COMPLETED';
      orderBy?: unknown;
    } & PageArgs,
    tx?: Tx
  ): Promise<Page<Customer>> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };

    // A CUSTOMER login only ever sees itself.
    if (args.customerId) where.id = args.customerId;

    if (args.search) {
      where.OR = [
        { name: contains(args.search) },
        { phone: contains(args.search) },
        { cnic: contains(args.search) },
      ];
    }

    /**
     * Payment status is a property of the customer's plans, so it becomes a
     * relation filter rather than a post-filter over fetched rows — otherwise
     * the page size and the total would both be computed from the wrong set.
     */
    if (args.paymentStatus === 'OVERDUE') {
      where.installmentPlans = { some: { status: 'OVERDUE' } };
    } else if (args.paymentStatus === 'COMPLETED') {
      where.installmentPlans = { some: {}, every: { status: 'COMPLETED' } };
    } else if (args.paymentStatus === 'CURRENT') {
      where.installmentPlans = { none: { status: 'OVERDUE' } };
      where.NOT = { installmentPlans: { some: {}, every: { status: 'COMPLETED' } } };
    }

    return this.paginate({ where, orderBy: args.orderBy ?? { createdAt: 'desc' }, ...args }, tx);
  },
};

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

/** A managed phone counts as silent after this long without reaching the server (dashboard and list agree). */
export const SILENT_AFTER_MS = 72 * 3_600_000;
/** Statuses in which a silent phone is worth a look: managed, and not waiting for setup or released. */
export const SILENT_STATUSES: Array<'ACTIVE' | 'OVERDUE' | 'LOCK_PENDING' | 'LOCKED' | 'UNLOCK_PENDING'> = [
  'ACTIVE',
  'OVERDUE',
  'LOCK_PENDING',
  'LOCKED',
  'UNLOCK_PENDING',
];

export const devices = {
  ...makeRepository<Device>('device'),

  /**
   * The live registration holding this IMEI. Closed (retired) ones do not count.
   *
   * With a shop named: that shop's own registration, else another shop's phone
   * with a lock. Another shop's sale WITHOUT a lock costs nothing to make, so it
   * must not keep the shop that has the phone from registering it.
   */
  async findByImei(imei: string, dealerId?: string | null, tx?: Tx): Promise<Device | undefined> {
    const rows = await this.findMany(
      {
        where: { imei, retiredAt: null, ...(dealerId ? { OR: [{ noLock: false }, { dealerId }] } : {}) },
        orderBy: { noLock: 'asc' },
      },
      tx
    );
    return rows.find((d) => d.dealerId === dealerId) ?? rows[0];
  },

  findByCustomer(customerId: string, tx?: Tx): Promise<Device[]> {
    return this.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' } }, tx);
  },

  findByIds(ids: string[], tx?: Tx): Promise<Device[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.findMany({ where: { id: { in: ids } } }, tx);
  },

  /** Devices counting against a dealer's licensed limit. */
  countActiveForDealer(dealerId: string, tx?: Tx): Promise<number> {
    return this.count({ dealerId, status: { not: 'REMOVED' } }, tx);
  },

  list(
    args: {
      dealerId: string | null;
      customerId?: string;
      status?: string;
      brand?: string;
      lockable?: boolean;
      tamper?: boolean;
      frp?: 'refused';
      /** Closed registrations (phones taken back): 'false' leaves them out, 'true' only them, 'all' both. Default 'all'. */
      closed?: 'true' | 'false' | 'all';
      /** Only managed phones that have not checked in for 72 hours. */
      silent?: boolean;
      search?: string;
    } & PageArgs,
    tx?: Tx
  ): Promise<Page<Device>> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };

    if (args.closed === 'false') where.retiredAt = null;
    if (args.closed === 'true') where.retiredAt = { not: null };
    if (args.customerId) where.customerId = args.customerId;
    if (args.status && args.status !== 'ALL') {
      // LOCKED includes a lock still on its way to the phone, as the dashboard's locked count does.
      where.status =
        args.status === 'SETUP_PENDING'
          ? { in: ['PENDING', 'ENROLLED'] }
          : args.status === 'LOCKED'
          ? { in: ['LOCKED', 'LOCK_PENDING'] }
          : args.status;
    }
    if (args.brand && args.brand !== 'ALL') where.brand = { equals: args.brand, mode: 'insensitive' };
    if (args.lockable !== undefined) where.noLock = !args.lockable;
    if (args.tamper !== undefined) {
      where.tamperDetectedAt = args.tamper ? { not: null } : null;
    }
    if (args.frp === 'refused') {
      where.noLock = false;
      where.frpStatus = 'REFUSED';
      if (!args.status || args.status === 'ALL') {
        where.status = { notIn: ['REMOVED', 'INACTIVE'] };
      }
    }
    if (args.silent) {
      // The same rule as the dashboard's silentDevices count: a managed phone
      // that has not reached the server for 72 hours. Kept under AND so it does
      // not collide with the search's OR.
      const cutoff = new Date(Date.now() - SILENT_AFTER_MS);
      where.noLock = false;
      where.AND = [
        { status: { in: SILENT_STATUSES } },
        { OR: [{ lastCheckInAt: { lt: cutoff } }, { lastCheckInAt: null, lastSeen: { lt: cutoff } }] },
      ];
    }

    if (args.search) {
      // Searching the customer's name and phone as well is why this reaches
      // through the relation rather than filtering two result sets in JS.
      where.OR = [
        { brand: contains(args.search) },
        { model: contains(args.search) },
        { imei: { contains: args.search } },
        { customer: { is: { name: contains(args.search) } } },
        { customer: { is: { phone: { contains: args.search } } } },
      ];
    }

    return this.paginate({ where, orderBy: { updatedAt: 'desc' }, ...args }, tx);
  },

  /** Status tallies for the dashboard, counted by the database in one pass. */
  async countByStatus(dealerId: string | null, tx?: Tx): Promise<Record<string, number>> {
    const rows = await delegate('device', tx).groupBy({
      by: ['status'],
      where: dealerScope(dealerId),
      _count: { _all: true },
    });

    const out: Record<string, number> = {};
    for (const row of rows as { status: string; _count: { _all: number } }[]) {
      out[row.status] = row._count._all;
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// Plans and installments
// ---------------------------------------------------------------------------

export const installmentPlans = {
  ...makeRepository<InstallmentPlan>('installmentPlan'),

  findByDevice(deviceId: string, tx?: Tx): Promise<InstallmentPlan | undefined> {
    return this.findFirst({ deviceId }, tx);
  },

  findByDevices(deviceIds: string[], tx?: Tx): Promise<InstallmentPlan[]> {
    if (deviceIds.length === 0) return Promise.resolve([]);
    return this.findMany({ where: { deviceId: { in: deviceIds } } }, tx);
  },

  findByCustomer(customerId: string, tx?: Tx): Promise<InstallmentPlan[]> {
    return this.findMany({ where: { customerId } }, tx);
  },

  /** Plans a payment could be applied to — neither finished nor cancelled. */
  findOpenForCustomer(customerId: string, tx?: Tx): Promise<InstallmentPlan[]> {
    return this.findMany(
      { where: { customerId, status: { notIn: ['COMPLETED', 'CANCELLED'] } } },
      tx
    );
  },

  list(
    args: { dealerId: string | null; customerId?: string; status?: string; search?: string } & PageArgs,
    tx?: Tx
  ): Promise<Page<InstallmentPlan>> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.customerId) where.customerId = args.customerId;
    if (args.status && args.status !== 'ALL') where.status = args.status;

    if (args.search) {
      // Reaches through the customer and device relations so the search box
      // matches a buyer's name or a handset model, not just the plan id.
      where.OR = [
        { id: contains(args.search) },
        { customer: { is: { name: contains(args.search) } } },
        { device: { is: { model: contains(args.search) } } },
        { device: { is: { brand: contains(args.search) } } },
      ];
    }

    return this.paginate({ where, orderBy: { createdAt: 'desc' }, ...args }, tx);
  },

  /** Outstanding balance across a scope, summed by the database. */
  async totals(dealerId: string | null, tx?: Tx): Promise<{ financed: number; remaining: number }> {
    const result = (await delegate('installmentPlan', tx).aggregate({
      where: dealerScope(dealerId),
      _sum: { financedAmount: true, remainingBalance: true },
    })) as { _sum: { financedAmount: number | null; remainingBalance: number | null } };

    return {
      financed: result._sum.financedAmount ?? 0,
      remaining: result._sum.remainingBalance ?? 0,
    };
  },
};

export const installments = {
  ...makeRepository<Installment>('installment'),

  findByPlan(planId: string, tx?: Tx): Promise<Installment[]> {
    return this.findMany({ where: { planId }, orderBy: { installmentNumber: 'asc' } }, tx);
  },

  findByPlans(planIds: string[], tx?: Tx): Promise<Installment[]> {
    if (planIds.length === 0) return Promise.resolve([]);
    return this.findMany(
      { where: { planId: { in: planIds } }, orderBy: { installmentNumber: 'asc' } },
      tx
    );
  },

  /**
   * Everything the nightly overdue job has to look at: unpaid, past its grace
   * date. The `(status, grace_date)` index turns this into a range scan rather
   * than a scan of every installment ever written.
   */
  findOverdueAsOf(asOfDate: Date, dealerId: string | null, tx?: Tx): Promise<Installment[]> {
    return this.findMany(
      {
        where: {
          ...dealerScope(dealerId),
          status: { not: 'PAID' },
          graceDate: { lt: asOfDate },
        },
        orderBy: { graceDate: 'asc' },
      },
      tx
    );
  },

  /** Installments falling due within the next `days`, for reminders. */
  findDueBetween(from: Date, to: Date, dealerId: string | null, tx?: Tx): Promise<Installment[]> {
    return this.findMany(
      {
        where: {
          ...dealerScope(dealerId),
          status: { not: 'PAID' },
          dueDate: { gte: from, lte: to },
        },
        orderBy: { dueDate: 'asc' },
      },
      tx
    );
  },

  list(
    args: { dealerId: string | null; customerId?: string; planId?: string; status?: string } & PageArgs,
    tx?: Tx
  ): Promise<Page<Installment>> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.customerId) where.customerId = args.customerId;
    if (args.planId) where.planId = args.planId;
    if (args.status && args.status !== 'ALL') where.status = args.status;

    return this.paginate({ where, orderBy: [{ dueDate: 'asc' }, { installmentNumber: 'asc' }], ...args }, tx);
  },
};

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

export const payments = {
  ...makeRepository<Payment>('payment'),

  /**
   * The double-submit guard. A unique index on (dealer, reference) enforces the
   * same rule for two requests racing each other; this returns the existing
   * payment so the counter clerk gets a useful message instead of a 500.
   */
  findByReference(dealerId: string, referenceNumber: string, tx?: Tx): Promise<Payment | undefined> {
    return this.findFirst(
      { dealerId, referenceNumber, status: { not: 'FAILED' }, reversedAt: null },
      tx
    );
  },

  findByPlan(planId: string, tx?: Tx): Promise<Payment[]> {
    return this.findMany({ where: { planId }, orderBy: { createdAt: 'desc' } }, tx);
  },

  /**
   * The next receipt number for a dealer this year.
   *
   * Counting rows was fine in a single-process JSON store; against a database
   * it would hand two concurrent payments the same number. Taking the maximum
   * already issued and adding one is still not race-proof on its own — the
   * caller runs it inside the payment's transaction, where the row lock makes
   * it so.
   */
  async nextReceiptNumber(dealerId: string, year: number, tx?: Tx): Promise<string> {
    const prefix = `RCP-${year}-`;

    const rows = await delegate('payment', tx).findMany({
      where: { dealerId, receiptNumber: { startsWith: prefix } },
      orderBy: { receiptNumber: 'desc' },
      take: 1,
      select: { receiptNumber: true },
    });

    const last = (rows[0] as { receiptNumber?: string } | undefined)?.receiptNumber;
    const lastSequence = last ? Number(last.slice(prefix.length)) : 0;
    const next = Number.isFinite(lastSequence) ? lastSequence + 1 : 1;

    return `${prefix}${String(next).padStart(6, '0')}`;
  },

  buildWhere(args: PaymentFilters): Record<string, unknown> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.customerId) where.customerId = args.customerId;
    if (args.planId) where.planId = args.planId;
    if (args.status && args.status !== 'ALL') where.status = args.status;
    if (args.method && args.method !== 'ALL') where.paymentMethod = args.method;
    if (args.search) {
      where.OR = [
        { referenceNumber: contains(args.search) },
        { receiptNumber: contains(args.search) },
        ...matchingMethods(args.search),
        { customer: { is: { name: contains(args.search) } } },
      ];
    }

    if (args.from || args.to) {
      const range: Record<string, Date> = {};
      if (args.from) range.gte = new Date(args.from);
      if (args.to) range.lte = new Date(`${args.to}T23:59:59.999Z`);
      where.createdAt = range;
    }

    return where;
  },

  list(args: PaymentFilters & PageArgs, tx?: Tx): Promise<Page<Payment>> {
    return this.paginate({ where: this.buildWhere(args), orderBy: { createdAt: 'desc' }, ...args }, tx);
  },

  /**
   * Collection totals for a filtered set, summed in SQL.
   *
   * The list screen shows totals for the whole filter, not the visible page, so
   * these must not be computed from `list()`'s rows.
   */
  async totals(
    where: Record<string, unknown>,
    tx?: Tx
  ): Promise<{
    count: number;
    verifiedCount: number;
    verifiedAmount: number;
    pendingAmount: number;
    reversedAmount: number;
  }> {
    const d = delegate('payment', tx);
    const settled = { ...where, status: 'VERIFIED', reversedAt: null };

    const [count, verifiedCount, verified, pending, reversed] = await Promise.all([
      d.count({ where }),
      d.count({ where: settled }),
      d.aggregate({ where: settled, _sum: { amount: true } }),
      d.aggregate({ where: { ...where, status: 'PENDING' }, _sum: { amount: true } }),
      d.aggregate({ where: { ...where, reversedAt: { not: null } }, _sum: { amount: true } }),
    ]);

    const sum = (r: unknown) => ((r as { _sum: { amount: number | null } })._sum.amount ?? 0);

    return {
      count,
      verifiedCount,
      verifiedAmount: sum(verified),
      pendingAmount: sum(pending),
      reversedAmount: sum(reversed),
    };
  },

  /** Total collected in a period, for the dashboard. */
  async collectedBetween(dealerId: string | null, from: Date, to: Date, tx?: Tx): Promise<number> {
    const result = (await delegate('payment', tx).aggregate({
      where: {
        ...dealerScope(dealerId),
        status: 'VERIFIED',
        reversedAt: null,
        createdAt: { gte: from, lte: to },
      },
      _sum: { amount: true },
    })) as { _sum: { amount: number | null } };

    return result._sum.amount ?? 0;
  },
};

export const transactions = {
  ...makeRepository<Transaction>('transaction'),

  findByPayment(paymentId: string, tx?: Tx): Promise<Transaction | undefined> {
    return this.findFirst({ paymentId }, tx);
  },

  /** The `where` a list request implies, shared by `list` and `totals`. */
  buildWhere(args: TransactionFilters): Record<string, unknown> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.customerId) where.customerId = args.customerId;
    if (args.type && args.type !== 'ALL') where.type = args.type;
    if (args.status && args.status !== 'ALL') where.status = args.status;

    if (args.from || args.to) {
      const range: Record<string, Date> = {};
      if (args.from) range.gte = new Date(args.from);
      // An inclusive end date means the whole of that day.
      if (args.to) range.lte = new Date(`${args.to}T23:59:59.999Z`);
      where.date = range;
    }

    return where;
  },

  list(args: TransactionFilters & PageArgs, tx?: Tx): Promise<Page<Transaction>> {
    return this.paginate({ where: this.buildWhere(args), orderBy: { date: 'desc' }, ...args }, tx);
  },

  /**
   * Money in versus money out for a filtered set, so the ledger footer balances.
   * Both sums come from the database and cover the whole filter, not one page.
   */
  async totals(
    where: Record<string, unknown>,
    tx?: Tx
  ): Promise<{ count: number; inflow: number; outflow: number; net: number }> {
    const d = delegate('transaction', tx);
    const completed = { AND: [where, {
      OR: [
        { status: { in: ['COMPLETED', 'REVERSED'] }, type: { in: ['DOWN_PAYMENT', 'MONTHLY_INSTALLMENT'] } },
        { status: 'COMPLETED', type: 'REVERSAL' },
      ],
    }] };

    const [count, credits, debits] = await Promise.all([
      d.count({ where }),
      d.aggregate({ where: { ...completed, amount: { gt: 0 } }, _sum: { amount: true } }),
      d.aggregate({ where: { ...completed, amount: { lt: 0 } }, _sum: { amount: true } }),
    ]);

    const sum = (r: unknown) => ((r as { _sum: { amount: number | null } })._sum.amount ?? 0);
    const inflow = sum(credits);
    const outflow = Math.abs(sum(debits));

    return { count, inflow, outflow, net: inflow - outflow };
  },
};

// ---------------------------------------------------------------------------
// Enrollment, logs, notifications
// ---------------------------------------------------------------------------

export const enrollmentTokens = {
  ...makeRepository<EnrollmentToken>('enrollmentToken'),

  findByToken(token: string, tx?: Tx): Promise<EnrollmentToken | undefined> {
    return this.findFirst({ token }, tx);
  },

  findByDevice(deviceId: string, tx?: Tx): Promise<EnrollmentToken[]> {
    return this.findMany({ where: { deviceId }, orderBy: { createdAt: 'desc' } }, tx);
  },

  /** The hourly cleanup: expire anything still waiting past its expiry. */
  expireStale(now: Date, tx?: Tx): Promise<number> {
    return this.updateMany(
      { status: { in: ['WAITING', 'SCANNED', 'VERIFYING'] }, expiresAt: { lt: now } },
      { status: 'EXPIRED' },
      tx
    );
  },
};

export const deviceActionLogs = {
  ...makeRepository<DeviceActionLog>('deviceActionLog'),

  findByDevice(deviceId: string, limit = 50, tx?: Tx): Promise<DeviceActionLog[]> {
    return this.findMany({ where: { deviceId }, orderBy: { createdAt: 'desc' }, take: limit }, tx);
  },
};

export const auditLogs = {
  ...makeRepository<AuditLog>('auditLog'),

  buildWhere(args: AuditLogFilters): Record<string, unknown> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.action && args.action !== 'ALL') where.action = args.action;
    if (args.targetType && args.targetType !== 'ALL') where.targetType = args.targetType;
    if (args.userId) where.userId = args.userId;
    if (args.search) {
      where.OR = [
        { actorName: contains(args.search) },
        { action: contains(args.search) },
        { details: contains(args.search) },
      ];
    }

    if (args.from || args.to) {
      const range: Record<string, Date> = {};
      if (args.from) range.gte = new Date(args.from);
      if (args.to) range.lte = new Date(`${args.to}T23:59:59.999Z`);
      where.createdAt = range;
    }

    return where;
  },

  list(args: AuditLogFilters & PageArgs, tx?: Tx): Promise<Page<AuditLog>> {
    return this.paginate({ where: this.buildWhere(args), orderBy: { createdAt: 'desc' }, ...args }, tx);
  },

  /**
   * The distinct values behind the filter dropdowns.
   *
   * Two grouped queries over the filtered set, rather than loading every log
   * row into memory to collect its distinct actions.
   */
  async facets(
    where: Record<string, unknown>,
    tx?: Tx
  ): Promise<{ actions: string[]; targetTypes: string[] }> {
    const d = delegate('auditLog', tx);

    const [actions, targetTypes] = await Promise.all([
      d.groupBy({ by: ['action'], where }),
      d.groupBy({ by: ['targetType'], where }),
    ]);

    return {
      actions: (actions as { action: string }[]).map((r) => r.action).sort(),
      targetTypes: (targetTypes as { targetType: string }[]).map((r) => r.targetType).sort(),
    };
  },
};

export const notifications = {
  ...makeRepository<Notification>('notification'),

  buildWhere(args: NotificationFilters): Record<string, unknown> {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.customerId) where.customerId = args.customerId;
    if (args.status && args.status !== 'ALL') where.status = args.status;
    if (args.type && args.type !== 'ALL') where.type = args.type;
    return where;
  },

  list(args: NotificationFilters & PageArgs, tx?: Tx): Promise<Page<Notification>> {
    return this.paginate({ where: this.buildWhere(args), orderBy: { createdAt: 'desc' }, ...args }, tx);
  },

  /** Delivery-state tallies over the whole filter, counted by the database. */
  async statusCounts(
    where: Record<string, unknown>,
    tx?: Tx
  ): Promise<{ queued: number; sent: number; failed: number }> {
    const rows = (await delegate('notification', tx).groupBy({
      by: ['status'],
      where,
      _count: { _all: true },
    })) as { status: string; _count: { _all: number } }[];

    const by = (status: string) => rows.find((r) => r.status === status)?._count._all ?? 0;
    return { queued: by('QUEUED'), sent: by('SENT'), failed: by('FAILED') };
  },

  /**
   * Claims queued SMS for one relay to send.
   *
   * The claim is an `updateMany` whose filter names the state it expects, which
   * makes it a compare-and-set: of two relays polling at the same instant, only
   * one can move a given row, and the other is handed nothing rather than the
   * same message. A read-then-write here would text a customer twice about the
   * same overdue payment.
   *
   * The ids are chosen first so the lease can be applied to exactly that set —
   * `updateMany` cannot express "the oldest twenty" on its own.
   */
  claimForRelay(
    dealerId: string,
    limit: number,
    leaseUntil: Date,
    tx?: Tx,
    /**
     * For a shop on "aggregator, then phone": the phone may only collect what
     * the aggregator has explicitly handed over. Everything else on the queue
     * is the aggregator's to send, and handing it out here as well would text
     * the customer twice.
     */
    options: { handedOverOnly?: boolean } = {}
  ): Promise<Notification[]> {
    return this.claimQueued(
      { channel: 'SMS', dealerId, limit, leaseUntil, handedOverOnly: options.handedOverOnly },
      tx
    );
  },

  /**
   * The same compare-and-set claim for any channel. With no `dealerId` it
   * claims across every dealership, which is what a platform-wide sender (the
   * WhatsApp Cloud API) needs and a shop's own paired phone must never get.
   */
  async claimQueued(
    args: {
      channel: Notification['channel'];
      dealerId?: string;
      limit: number;
      leaseUntil: Date;
      handedOverOnly?: boolean;
    },
    tx?: Tx
  ): Promise<Notification[]> {
    const { channel, dealerId, limit, leaseUntil } = args;
    const now = new Date();
    const handedOver = args.handedOverOnly ? { phoneFallbackAt: { not: null } } : {};

    const candidates = (await delegate('notification', tx).findMany({
      where: {
        ...(dealerId ? { dealerId } : {}),
        channel,
        status: 'QUEUED',
        ...handedOver,
        // Free, or held by a relay that stopped answering.
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    })) as Record<string, unknown>[];

    const ids = candidates.map((row) => row.id as string);
    if (ids.length === 0) return [];

    await delegate('notification', tx).updateMany({
      where: {
        id: { in: ids },
        status: 'QUEUED',
        ...handedOver,
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      data: { leaseUntil, attempts: { increment: 1 } },
    });

    // Re-read so the caller sees the rows it actually won, not the ones it
    // hoped to: a concurrent poll may have taken some of them in between.
    const claimed = (await delegate('notification', tx).findMany({
      where: { id: { in: ids }, leaseUntil },
      orderBy: { createdAt: 'asc' },
    })) as Record<string, unknown>[];

    return toDomainList<Notification>(claimed);
  },

  /**
   * Claims queued SMS for the aggregator worker, across the given dealerships.
   *
   * It takes the same lease a paired phone takes, on the same column, so the
   * two senders exclude each other: a row a phone is holding is not free, and
   * a row claimed here is not free to a phone. It never touches a message that
   * has been handed over to the phone, nor one still waiting out its backoff.
   *
   * One statement, so the rows returned are exactly the rows won: the inner
   * SELECT locks its candidates and skips any a concurrent claim already
   * holds, which is what keeps two server processes from both sending a text.
   */
  async claimForAggregator(
    dealerIds: string[],
    limit: number,
    leaseUntil: Date,
    maxAttempts: number
  ): Promise<Notification[]> {
    if (dealerIds.length === 0) return [];

    const won = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE "notifications"
         SET "lease_until" = ${leaseUntil},
             "aggregator_attempts" = "aggregator_attempts" + 1
       WHERE "id" IN (
               SELECT "id"
                 FROM "notifications"
                WHERE "dealer_id" = ANY(${dealerIds}::text[])
                  AND "channel" = 'SMS'
                  AND "status" = 'QUEUED'
                  AND "phone_fallback_at" IS NULL
                  AND "aggregator_attempts" < ${maxAttempts}
                  AND ("lease_until" IS NULL OR "lease_until" < NOW())
                  AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= NOW())
                ORDER BY "created_at" ASC
                LIMIT ${limit}
                  FOR UPDATE SKIP LOCKED
             )
      RETURNING "id"`;

    if (won.length === 0) return [];
    return this.findMany({ where: { id: { in: won.map((r) => r.id) } }, orderBy: { createdAt: 'asc' } });
  },

  /**
   * Gives a shop's waiting SMS a clean start on a newly chosen channel.
   *
   * Without this a message the aggregator had handed to the phone would be
   * stranded when the shop switches to "aggregator only" — queued for ever,
   * with nobody allowed to collect it.
   */
  resetRoutingForDealer(dealerId: string, tx?: Tx): Promise<{ count: number }> {
    return delegate('notification', tx).updateMany({
      where: { dealerId, channel: 'SMS', status: 'QUEUED' },
      data: { aggregatorAttempts: 0, nextAttemptAt: null, phoneFallbackAt: null },
    });
  },
};

/** Signed financing agreements. One per device, which is what makes these lookups unique. */
export const contracts = {
  ...makeRepository<Contract>('contract'),

  findByDevice(deviceId: string, tx?: Tx): Promise<Contract | undefined> {
    return this.findFirst({ deviceId }, tx);
  },

  findByPlan(planId: string, tx?: Tx): Promise<Contract | undefined> {
    return this.findFirst({ planId }, tx);
  },

  list(args: { dealerId: string | null; status?: string; customerId?: string } & PageArgs, tx?: Tx) {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.customerId) where.customerId = args.customerId;
    if (args.status && args.status !== 'ALL') where.status = args.status;

    return this.paginate({ where, orderBy: { createdAt: 'desc' }, ...args }, tx);
  },
};

/**
 * Phones paired to send a dealership's SMS.
 *
 * The lookup is by token hash, exactly as the DPC's is — the relay presents its
 * id alongside, so this is an indexed read rather than a scan.
 */
export const smsRelays = {
  ...makeRepository<SmsRelay>('smsRelay'),

  findActiveByDealer(dealerId: string, tx?: Tx): Promise<SmsRelay[]> {
    return this.findMany({ where: { dealerId, revokedAt: null }, orderBy: { createdAt: 'desc' } }, tx);
  },
};

export interface HandsetTestFilters {
  dealerId: string | null;
  brand?: string;
  androidVersion?: string;
  published?: boolean;
}

/** Handset compatibility tests: the lock app proven, or not, on a real phone. */
export const handsetTests = {
  ...makeRepository<HandsetTest>('handsetTest'),

  list(args: HandsetTestFilters & PageArgs, tx?: Tx) {
    const where: Record<string, unknown> = { ...dealerScope(args.dealerId) };
    if (args.brand) where.brand = { equals: args.brand, mode: 'insensitive' };
    if (args.androidVersion) where.androidVersion = args.androidVersion;
    if (args.published !== undefined) where.published = args.published;

    return this.paginate({ where, orderBy: [{ testedAt: 'desc' }, { id: 'asc' }], ...args }, tx);
  },

  /** The values the filter dropdowns offer — only ones this caller can see. */
  async facets(dealerId: string | null, tx?: Tx): Promise<{ brands: string[]; androidVersions: string[] }> {
    const where = dealerScope(dealerId);
    const d = delegate('handsetTest', tx);
    const [brands, versions] = await Promise.all([
      d.findMany({ where, distinct: ['brand'], select: { brand: true }, orderBy: { brand: 'asc' } }),
      d.findMany({ where, distinct: ['androidVersion'], select: { androidVersion: true } }),
    ]);
    return {
      brands: brands.map((r) => String(r.brand)),
      androidVersions: versions
        .map((r) => String(r.androidVersion))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    };
  },

  /** What the public site may show. Selects four columns, so nothing else can leak. */
  async findPublished(tx?: Tx): Promise<Pick<HandsetTest, 'brand' | 'model' | 'androidVersion' | 'overallResult'>[]> {
    const rows = await delegate('handsetTest', tx).findMany({
      where: { published: true },
      select: { brand: true, model: true, androidVersion: true, overallResult: true },
      orderBy: [{ brand: 'asc' }, { model: 'asc' }, { androidVersion: 'asc' }],
    });
    return rows as unknown as Pick<HandsetTest, 'brand' | 'model' | 'androidVersion' | 'overallResult'>[];
  },
};

export const notificationTemplates = makeRepository<NotificationTemplate>('notificationTemplate');

/** Hosted-checkout attempts at a payment gateway — see `services/gateway`. */
export const gatewayCheckouts = {
  ...makeRepository<GatewayCheckout>('gatewayCheckout'),

  findByReference(reference: string, tx?: Tx): Promise<GatewayCheckout | undefined> {
    return this.findFirst({ reference }, tx);
  },
};

// ---------------------------------------------------------------------------

/** Every repository, for call sites that would otherwise import a dozen names. */
export const repo = {
  dealers,
  users,
  customers,
  devices,
  enrollmentTokens,
  installmentPlans,
  installments,
  payments,
  transactions,
  deviceActionLogs,
  auditLogs,
  licensePacks,
  deviceLicenses,
  lockOrders,
  platformSettings,
  devicePolicies,
  notifications,
  notificationTemplates,
  smsRelays,
  contracts,
  handsetTests,
  gatewayCheckouts,
};

/**
 * Builds a `Map` keyed by one field from a list already fetched.
 *
 * This is the replacement for the old store's `indexBy`: the rows come from one
 * `WHERE id IN (...)` query rather than a lookup per row, and this only turns
 * that result into a map for the join.
 */
export function indexBy<T>(rows: T[], key: (row: T) => string | undefined): Map<string, T> {
  const map = new Map<string, T>();
  for (const row of rows) {
    const k = key(row);
    if (k !== undefined) map.set(k, row);
  }
  return map;
}

/** `indexBy` for a one-to-many join. */
export function groupBy<T>(rows: T[], key: (row: T) => string | undefined): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (k === undefined) continue;
    const bucket = map.get(k);
    if (bucket) bucket.push(row);
    else map.set(k, [row]);
  }
  return map;
}

export { toSkipTake, toDomainList };
