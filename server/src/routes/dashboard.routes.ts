import { Router } from 'express';

import { prisma } from '../db/prisma.js';
import { repo, indexBy, dealerScope, SILENT_AFTER_MS, SILENT_STATUSES } from '../db/repositories/index.js';
import { Device, InstallmentPlan, Customer, Installment } from '../types/index.js';
import { getAuthUser, resolveDealerScope, requireShopTeam } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { amountOutstanding, addMonthsPreservingEndOfMonth, toDateOnly, parseDateOnly } from '../services/InstallmentMath.js';

export const dashboardRouter = Router();

/**
 * The rows this request is allowed to see.
 *
 * Dealer scope comes from the verified JWT; a CUSTOMER login is narrowed
 * further to its own records. Every query below starts from this.
 */
/** Installments whose plan is still being collected (not cancelled). */
const LIVE_PLAN_INSTALLMENTS = { plan: { status: { not: 'CANCELLED' as const } } };

function scopeWhere(scope: string | null, customerId?: string): Record<string, unknown> {
  return { ...dealerScope(scope), ...(customerId ? { customerId } : {}) };
}

/** Turns a grouped `_count` result into a plain lookup. */
function tally(rows: unknown[], key: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows as Record<string, unknown>[]) {
    out.set(String(row[key]), (row._count as { _all: number })._all);
  }
  return out;
}

function sumOf(result: unknown, field: string): number {
  return ((result as Record<string, Record<string, number | null>>)._sum?.[field]) ?? 0;
}

dashboardRouter.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const scope = resolveDealerScope(req);
    const customerScope = user.role === 'CUSTOMER' ? user.customerId : undefined;
    const where = scopeWhere(scope, customerScope);
    // A cancelled plan (its phone taken back and its registration closed) is no
    // longer money the shop is collecting, so it stays out of the figures below.
    const liveInstallments = { ...where, ...LIVE_PLAN_INSTALLMENTS };

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const today = parseDateOnly(toDateOnly(now));
    const weekEnd = new Date(today.getTime() + 7 * 86_400_000);
    // The counter operates in Pakistan; its day starts five hours before UTC.
    const businessDate = new Date(now.getTime() + 5 * 3_600_000).toISOString().slice(0, 10);
    const businessStart = new Date(`${businessDate}T00:00:00+05:00`);
    const businessEnd = new Date(businessStart.getTime() + 86_400_000);
    const scheduledDate = parseDateOnly(businessDate);

    /**
     * Every figure below is computed by the database. The previous version
     * loaded devices, plans, payments and installments in full and reduced them
     * in JavaScript — affordable against a JSON file, not against a table.
     */
    const [
      deviceStatuses,
      planStatuses,
      distinctPlanCustomers,
      planSums,
      overdueRows,
      dueThisWeekRows,
      settledAllTime,
      settledThisMonth,
      pendingVerification,
      dueToDateSums,
      offlineDevices,
      settledToday,
      scheduledToday,
    ] = await Promise.all([
      // Phones sold without a lock sit in PENDING for good; counting them there
      // would show a QR backlog that can never clear.
      prisma.device.groupBy({ by: ['status'], where: { ...where, noLock: false }, _count: { _all: true } }),
      prisma.installmentPlan.groupBy({ by: ['status'], where, _count: { _all: true } }),
      prisma.installmentPlan.findMany({ where, distinct: ['customerId'], select: { customerId: true } }),
      prisma.installmentPlan.aggregate({ where: { ...where, status: { not: 'CANCELLED' } }, _sum: { remainingBalance: true, outstandingLateFees: true } }),
      repo.installments.findMany({ where: { ...liveInstallments, status: 'OVERDUE' } }),
      repo.installments.findMany({
        where: { ...liveInstallments, status: { not: 'PAID' }, dueDate: { gte: today, lte: weekEnd } },
      }),
      prisma.payment.aggregate({
        where: { ...where, status: 'VERIFIED', reversedAt: null },
        _sum: { amount: true },
      }),
      prisma.payment.aggregate({
        where: { ...where, status: 'VERIFIED', reversedAt: null, createdAt: { gte: monthStart } },
        _sum: { amount: true },
      }),
      prisma.payment.aggregate({ where: { ...where, status: 'PENDING' }, _sum: { amount: true } }),
      prisma.installment.aggregate({
        where: { ...liveInstallments, dueDate: { lte: today } },
        _sum: { amountDue: true, amountPaid: true },
      }),
      prisma.device.count({ where: { ...where, isOnline: false, noLock: false, status: { not: 'REMOVED' } } }),
      prisma.payment.aggregate({ where: { ...where, status: 'VERIFIED', reversedAt: null, createdAt: { gte: businessStart, lt: businessEnd } }, _sum: { amount: true } }),
      prisma.installment.groupBy({ by: ['status'], where: { ...liveInstallments, dueDate: scheduledDate }, _count: { _all: true } }),
    ]);
    const noLockDevices = await prisma.device.count({ where: { ...where, noLock: true, status: { not: 'REMOVED' } } });
    const silentCutoff = new Date(now.getTime() - SILENT_AFTER_MS);
    const [tamperAlertDevices, silentDevices, frpRefusedDevices, dealerPolicy] = await Promise.all([
      prisma.device.count({ where: { ...where, tamperDetectedAt: { not: null }, status: { not: 'REMOVED' } } }),
      prisma.device.count({
        where: {
          ...where,
          noLock: false,
          status: { in: SILENT_STATUSES },
          OR: [
            { lastCheckInAt: { lt: silentCutoff } },
            { lastCheckInAt: null, lastSeen: { lt: silentCutoff } },
          ],
        },
      }),
      prisma.device.count({
        where: {
          ...where,
          noLock: false,
          frpStatus: 'REFUSED',
          status: { notIn: ['REMOVED', 'INACTIVE'] },
        },
      }),
      scope && !customerScope ? repo.devicePolicies.findByDealer(scope) : Promise.resolve(undefined),
    ]);

    const devices = tally(deviceStatuses, 'status');
    const plans = tally(planStatuses, 'status');
    const countOf = (map: Map<string, number>, ...statuses: string[]) =>
      statuses.reduce((s, status) => s + (map.get(status) ?? 0), 0);

    const totalDevices = [...devices.values()].reduce((s, n) => s + n, 0);
    const totalPlans = [...plans.values()].reduce((s, n) => s + n, 0);

    // Collection rate: of everything that has fallen due, how much came in.
    const dueAmount = sumOf(dueToDateSums, 'amountDue');
    const collectedOfDue = sumOf(dueToDateSums, 'amountPaid');

    res.json({
      totalDevices,
      activeDevices: countOf(devices, 'ACTIVE'),
      pendingDevices: countOf(devices, 'PENDING', 'ENROLLED'),
      lockedDevices: countOf(devices, 'LOCKED', 'LOCK_PENDING'),
      overdueDevices: countOf(devices, 'OVERDUE'),
      inactiveDevices: countOf(devices, 'INACTIVE', 'REMOVED'),
      offlineDevices,
      noLockDevices,
      tamperAlertDevices,
      silentDevices,
      frpRefusedDevices,
      frpConfigured: scope && !customerScope ? (dealerPolicy?.frpAccountIds?.length ?? 0) > 0 : null,

      totalCustomers: distinctPlanCustomers.length,
      activePlans: totalPlans - countOf(plans, 'COMPLETED', 'CANCELLED'),
      completedPlans: countOf(plans, 'COMPLETED'),

      outstandingAmount: sumOf(planSums, 'remainingBalance'),
      outstandingLateFees: sumOf(planSums, 'outstandingLateFees'),
      // Outstanding blends principal and late fees per row, so it is summed
      // over the fetched overdue rows rather than as a single SQL expression.
      overdueAmount: overdueRows.reduce((s: number, i: Installment) => s + amountOutstanding(i), 0),
      overdueInstallmentsCount: overdueRows.length,
      dueThisWeekCount: dueThisWeekRows.length,
      dueThisWeekAmount: dueThisWeekRows.reduce((s: number, i: Installment) => s + amountOutstanding(i), 0),

      collectedThisMonth: sumOf(settledThisMonth, 'amount'),
      collectedToday: sumOf(settledToday, 'amount'),
      dueTodayCount: scheduledToday.reduce((sum, row) => sum + row._count._all, 0),
      paidDueTodayCount: scheduledToday.filter(row => row.status === 'PAID').reduce((sum, row) => sum + row._count._all, 0),
      businessDate,
      totalCollectedAllTime: sumOf(settledAllTime, 'amount'),
      pendingVerificationAmount: sumOf(pendingVerification, 'amount'),

      collectionRatePercentage: dueAmount > 0 ? Math.round((collectedOfDue / dueAmount) * 100) : 100,
    });
  })
);

dashboardRouter.get(
  '/charts',
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const scope = resolveDealerScope(req);
    const customerScope = user.role === 'CUSTOMER' ? user.customerId : undefined;
    const where = scopeWhere(scope, customerScope);
    // `as const` so the status narrows to the enum literal Prisma expects
    // rather than widening to `string`.
    const settledWhere = { ...where, status: 'VERIFIED' as const, reversedAt: null };

    // -------------------------------------------------------------------------
    // Monthly trend — computed from real records. The previous version returned a
    // hardcoded array, so the chart showed the same five months to every dealer
    // regardless of their actual business.
    // -------------------------------------------------------------------------
    const now = new Date();
    const firstOfThisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const months = Array.from({ length: 6 }, (_, i) => {
      const monthDate = addMonthsPreservingEndOfMonth(firstOfThisMonth, -(5 - i));
      return { monthDate, start: monthDate, end: addMonthsPreservingEndOfMonth(monthDate, 1) };
    });

    const monthlyTrends = await Promise.all(
      months.map(async ({ monthDate, start, end }) => {
        const monthInstallmentWhere = { ...where, ...LIVE_PLAN_INSTALLMENTS, dueDate: { gte: start, lt: end } };

        const [collection, scheduled, overdueRows] = await Promise.all([
          prisma.payment.aggregate({
            where: { ...settledWhere, createdAt: { gte: start, lt: end } },
            _sum: { amount: true },
            _count: { _all: true },
          }),
          prisma.installment.aggregate({ where: monthInstallmentWhere, _sum: { amountDue: true } }),
          repo.installments.findMany({ where: { ...monthInstallmentWhere, status: 'OVERDUE' } }),
        ]);

        return {
          month: monthDate.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
          collection: sumOf(collection, 'amount'),
          // "Target" is what was scheduled to be collected that month — a real
          // benchmark rather than an invented number.
          target: sumOf(scheduled, 'amountDue'),
          overdue: overdueRows.reduce((s: number, i: Installment) => s + amountOutstanding(i), 0),
          paymentCount: (collection as { _count: { _all: number } })._count._all,
        };
      })
    );

    const [brands, methods, statuses] = await Promise.all([
      prisma.device.groupBy({ by: ['brand'], where, _count: { _all: true } }),
      prisma.payment.groupBy({
        by: ['paymentMethod'],
        where: settledWhere,
        _sum: { amount: true },
        _count: { _all: true },
      }),
      prisma.device.groupBy({ by: ['status'], where, _count: { _all: true } }),
    ]);

    res.json({
      monthlyTrends,
      brandDistribution: [...tally(brands, 'brand').entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
      paymentMethodDistribution: (methods as {
        paymentMethod: string;
        _sum: { amount: number | null };
        _count: { _all: number };
      }[])
        .map((m) => ({ name: m.paymentMethod, amount: m._sum.amount ?? 0, count: m._count._all }))
        .sort((a, b) => b.amount - a.amount),
      deviceStatusDistribution: [...tally(statuses, 'status').entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
    });
  })
);

/** Actionable list for the dashboard: who to chase today. Shop team only: it names every late customer. */
dashboardRouter.get(
  '/attention',
  requireShopTeam,
  asyncHandler(async (req, res) => {
    const scope = resolveDealerScope(req);

    // 25 rows, ordered and limited by the database.
    const overdueRows = await repo.installments.findMany({
      where: { ...dealerScope(scope), ...LIVE_PLAN_INSTALLMENTS, status: 'OVERDUE' },
      orderBy: { dueDate: 'asc' },
      take: 25,
    });

    if (overdueRows.length === 0) {
      res.json({ overdueInstallments: [] });
      return;
    }

    const [plans, customers] = await Promise.all([
      repo.installmentPlans.findMany({ where: { id: { in: overdueRows.map((i) => i.planId) } } }),
      repo.customers.findByIds([...new Set(overdueRows.map((i) => i.customerId))]),
    ]);
    const plansById = indexBy<InstallmentPlan>(plans, (p) => p.id);
    const customersById = indexBy<Customer>(customers, (c) => c.id);
    const devicesById = indexBy<Device>(
      await repo.devices.findByIds([...new Set(plans.map((p) => p.deviceId))]),
      (d) => d.id
    );

    const overdue = overdueRows.map((i) => {
      const plan = plansById.get(i.planId);
      const device = plan ? devicesById.get(plan.deviceId) : undefined;
      const customer = customersById.get(i.customerId);
      return {
        installmentId: i.id,
        planId: i.planId,
        customerId: i.customerId,
        customerName: customer?.name ?? 'Unknown',
        customerPhone: customer?.phone ?? 'N/A',
        deviceId: device?.id,
        deviceName: device ? `${device.brand} ${device.model}` : 'N/A',
        deviceStatus: device?.status ?? 'UNKNOWN',
        installmentNumber: i.installmentNumber,
        dueDate: i.dueDate,
        amountOutstanding: amountOutstanding(i),
        daysOverdue: Math.max(
          0,
          Math.floor((Date.now() - new Date(i.graceDate).getTime()) / 86_400_000)
        ),
      };
    });

    res.json({ overdueInstallments: overdue });
  })
);

/**
 * The shop app's home: who owes money today.
 *
 * One card per plan with an unpaid installment due today or earlier. A plan
 * three months behind is one conversation and one "Qist jama", so its unpaid
 * rows are summed onto one card dated by the oldest. Installments due today
 * come first (that is the day's work); late plans follow, longest late first.
 *
 * Shop team only: a customer login has no business seeing other customers.
 */
dashboardRouter.get(
  '/today',
  requireShopTeam,
  asyncHandler(async (req, res) => {
    const scope = resolveDealerScope(req);
    const limit = Math.min(20, Math.max(1, Number.parseInt(String(req.query.limit ?? '3'), 10) || 3));

    // Same Pakistan business day as /stats.
    const businessDate = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
    const scheduledDate = parseDateOnly(businessDate);

    const unpaid = await repo.installments.findMany({
      where: {
        ...dealerScope(scope),
        ...LIVE_PLAN_INSTALLMENTS,
        status: { not: 'PAID' },
        dueDate: { lte: scheduledDate },
      },
      orderBy: { dueDate: 'asc' },
    });

    const byPlan = new Map<string, Installment[]>();
    for (const row of unpaid) {
      if (amountOutstanding(row) <= 0) continue;
      const list = byPlan.get(row.planId) ?? [];
      list.push(row);
      byPlan.set(row.planId, list);
    }

    const dayMs = 86_400_000;
    const ranked = [...byPlan.entries()]
      .map(([planId, rows]) => {
        const oldest = rows[0];
        const daysLate = Math.max(0, Math.round((scheduledDate.getTime() - parseDateOnly(String(oldest.dueDate).slice(0, 10)).getTime()) / dayMs));
        return { planId, rows, oldest, daysLate, amount: rows.reduce((s, i) => s + amountOutstanding(i), 0) };
      })
      .sort((a, b) => {
        const aToday = a.daysLate === 0 ? 0 : 1;
        const bToday = b.daysLate === 0 ? 0 : 1;
        return aToday - bToday || b.daysLate - a.daysLate || b.amount - a.amount;
      });

    const page = ranked.slice(0, limit);
    const [plans, customers] = await Promise.all([
      repo.installmentPlans.findMany({ where: { id: { in: page.map((p) => p.planId) } } }),
      repo.customers.findByIds([...new Set(page.map((p) => p.oldest.customerId))]),
    ]);
    const plansById = indexBy<InstallmentPlan>(plans, (p) => p.id);
    const customersById = indexBy<Customer>(customers, (c) => c.id);
    const devicesById = indexBy<Device>(
      await repo.devices.findByIds([...new Set(plans.map((p) => p.deviceId))]),
      (d) => d.id
    );

    res.json({
      businessDate,
      total: ranked.length,
      dueTodayCount: ranked.filter((p) => p.daysLate === 0).length,
      lateCount: ranked.filter((p) => p.daysLate > 0).length,
      customers: page.map(({ planId, rows, oldest, daysLate, amount }) => {
        const plan = plansById.get(planId);
        const device = plan ? devicesById.get(plan.deviceId) : undefined;
        const customer = customersById.get(oldest.customerId);
        return {
          planId,
          installmentId: oldest.id,
          customerId: oldest.customerId,
          customerName: customer?.name ?? 'Unknown',
          customerPhone: customer?.phone ?? '',
          deviceId: device?.id,
          deviceName: device ? `${device.brand} ${device.model}` : '',
          deviceStatus: device?.status ?? 'UNKNOWN',
          totalInstallments: plan?.totalInstallments ?? 0,
          paidInstallments: plan?.paidInstallments ?? 0,
          installmentsDue: rows.length,
          amountDue: amount,
          dueDate: String(oldest.dueDate).slice(0, 10),
          daysLate,
        };
      }),
    });
  })
);
