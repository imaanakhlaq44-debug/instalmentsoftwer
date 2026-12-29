import { Router } from 'express';
import { z } from 'zod';

import { repo, indexBy, groupBy } from '../db/repositories/index.js';
import { Customer, InstallmentPlan, Installment } from '../types/index.js';
import { deviceManagementService } from '../services/DeviceManagementService.js';
import { AuditService } from '../services/AuditService.js';
import { DeviceReleaseService } from '../services/DeviceReleaseService.js';
import { deviceCommandSignal } from '../services/DeviceCommandSignal.js';
import { RegistrationClosureService } from '../services/RegistrationClosureService.js';
import { LocationService } from '../services/LocationService.js';
import { OfflineUnlockService } from '../services/OfflineUnlockCode.js';
import { phoneStageDaysView, setPhoneStageDays } from '../services/PhoneStageDays.js';
import { MAX_STAGE_DAYS } from '../services/StagedRestrictions.js';
import {
  requireDealerAdmin,
  requireDealerStaff,
  requireShopTeam,
  getAuthUser,
  resolveDealerScope,
  assertDealerAccess,
  clientIp,
  routeParam,
} from '../middleware/auth.js';
import { validateBody, validateQuery, getQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AppError } from '../utils/AppError.js';
import { sanitizeDevice, sanitizeCustomer, maskImei } from '../utils/mask.js';
import { enumFilter, paginationSchema, pageEnvelope } from '../utils/validators.js';
import { DeviceStatus } from '../generated/prisma/enums.js';

export const devicesRouter = Router();

const listQuerySchema = paginationSchema.extend({
  search: z.string().trim().max(120).optional(),
  status: enumFilter(DeviceStatus, 'SETUP_PENDING'),
  brand: z.string().trim().max(40).optional(),
  customerId: z.string().trim().max(64).optional(),
  dealerId: z.string().trim().max(64).optional(),
  /** 'true' only phones that can be locked, 'false' only those sold without one. */
  lockable: z.enum(['true', 'false']).optional(),
  /** 'true' only phones with active tamper/integrity alerts. */
  tamper: z.enum(['true', 'false']).optional(),
  /** 'refused' shows managed phones whose OS/OEM refused Factory Reset Protection. */
  frp: z.enum(['refused']).optional(),
  /**
   * Phones whose registration was closed (taken back from the customer).
   * Left out by default so a returned phone leaves the shop's list; 'true'
   * shows only those, 'all' shows both. The records themselves are never deleted.
   */
  closed: z.enum(['true', 'false', 'all']).optional(),
  /** 'true' only managed phones that have not checked in for 72 hours (the dashboard's silent count). */
  silent: z.enum(['true']).optional(),
});

/**
 * Device directory.
 *
 * Scoping rules applied here:
 *  - dealer users only ever see their own dealership's devices (JWT-derived);
 *  - a CUSTOMER only ever sees devices linked to their own customer record;
 *  - raw IMEI and serial number are stripped for roles below dealer admin.
 */
devicesRouter.get(
  '/',
  validateQuery(listQuerySchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const scope = resolveDealerScope(req);
    const q = getQuery<z.infer<typeof listQuerySchema>>(req);

    // Filtering, searching (including through the customer relation), sorting
    // and paging all happen in SQL. The previous version loaded every device
    // for the dealer and narrowed the array in JavaScript.
    const page = await repo.devices.list({
      dealerId: scope,
      // A CUSTOMER login only ever sees its own devices.
      customerId: user.role === 'CUSTOMER' ? user.customerId : q.customerId,
      status: q.status,
      brand: q.brand,
      lockable: q.lockable === undefined ? undefined : q.lockable === 'true',
      tamper: q.tamper === undefined ? undefined : q.tamper === 'true',
      frp: q.frp,
      closed: q.closed ?? 'false',
      silent: q.silent === 'true',
      search: q.search,
      page: q.page,
      limit: q.limit,
    });

    // The joins below cover only the rows on this page.
    const customersById = indexBy<Customer>(
      await repo.customers.findByIds([...new Set(page.data.map((d) => d.customerId))]),
      (c) => c.id
    );
    const plans = await repo.installmentPlans.findByDevices(page.data.map((d) => d.id));
    const plansByDevice = indexBy<InstallmentPlan>(plans, (p) => p.deviceId);
    const installmentsByPlan = groupBy<Installment>(
      await repo.installments.findByPlans(plans.map((p) => p.id)),
      (i) => i.planId
    );

    const enriched = page.data.map((d) => {
      const customer = customersById.get(d.customerId);
      const plan = plansByDevice.get(d.id);
      const planInstallments = plan ? installmentsByPlan.get(plan.id) ?? [] : [];
      const nextInstallment = planInstallments
        .filter((i) => i.status !== 'PAID')
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];

      return {
        ...sanitizeDevice(d, user.role),
        customerName: customer?.name ?? 'Unknown',
        customerPhone: customer?.phone ?? 'N/A',
        monthlyAmount: plan?.monthlyInstallment ?? 0,
        remainingBalance: plan?.remainingBalance ?? 0,
        nextDueDate: nextInstallment?.dueDate ?? null,
        installmentStatus: nextInstallment?.status ?? 'PAID',
        overdueCount: planInstallments.filter((i) => i.status === 'OVERDUE').length,
      };
    });

    res.json(pageEnvelope(enriched, page, q.limit));
  })
);

/** Device 360 profile. */
devicesRouter.get('/:id', asyncHandler(async (req, res) => {
  const user = getAuthUser(req);
  const device = await repo.devices.findById(routeParam(req, 'id'));
  if (!device) throw AppError.notFound('Device');

  assertDealerAccess(req, device.dealerId, 'device');
  if (user.role === 'CUSTOMER' && device.customerId !== user.customerId) {
    throw AppError.notFound('Device');
  }

  const [customer, plan] = await Promise.all([
    repo.customers.findById(device.customerId),
    repo.installmentPlans.findByDevice(device.id),
  ]);

  const installments = plan ? await repo.installments.findByPlan(plan.id) : [];

  // Customers do not need — and must not receive — the internal enforcement log.
  const actionLogs =
    user.role === 'CUSTOMER' ? [] : await repo.deviceActionLogs.findByDevice(device.id, 100);

  res.json({
    ...sanitizeDevice(device, user.role),
    customer: customer ? sanitizeCustomer(customer, user.role, user.customerId) : null,
    plan: plan ?? null,
    installments,
    actionLogs,
  });
}));

// ---------------------------------------------------------------------------
// Enforcement actions — dealer admin only. Locking someone's phone is not a
// counter-staff decision, and a customer must never be able to call these.
// ---------------------------------------------------------------------------

const lockSchema = z.object({
  reason: z.string().trim().min(5, 'Please give a reason of at least 5 characters.').max(500),
  lockMessage: z.string().trim().max(300).optional(),
});

devicesRouter.post(
  '/:id/lock',
  requireDealerAdmin,
  validateBody(lockSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const body = req.body as z.infer<typeof lockSchema>;

    const result = await deviceManagementService.lockDevice({
      deviceId: device.id,
      userId: user.userId,
      userName: user.name,
      userRole: user.role,
      reason: body.reason,
      lockMessage: body.lockMessage,
      ipAddress: clientIp(req),
    });

    res.json(result);
  })
);

const unlockSchema = z.object({
  reason: z.string().trim().min(5, 'Please give a reason of at least 5 characters.').max(500),
});

devicesRouter.post(
  '/:id/unlock',
  requireDealerAdmin,
  validateBody(unlockSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const result = await deviceManagementService.unlockDevice({
      deviceId: device.id,
      userId: user.userId,
      userName: user.name,
      userRole: user.role,
      reason: (req.body as z.infer<typeof unlockSchema>).reason,
      ipAddress: clientIp(req),
    });

    res.json(result);
  })
);

const offlineUnlockSchema = z.object({
  challenge: z.string().trim().min(8).max(20),
});

/**
 * An unlock code for a phone that is locked and cannot get online. The shop
 * reads the 8-digit phone code off the lock screen; see OfflineUnlockService.
 */
devicesRouter.post(
  '/:id/offline-unlock-code',
  requireDealerAdmin,
  validateBody(offlineUnlockSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const result = await OfflineUnlockService.issue({
      deviceId: device.id,
      challenge: (req.body as z.infer<typeof offlineUnlockSchema>).challenge,
      userId: user.userId,
      userName: user.name,
      userRole: user.role,
      ipAddress: clientIp(req),
    });
    res.json(result);
  })
);

const messageSchema = z.object({
  title: z.string().trim().min(2).max(80),
  message: z.string().trim().min(2).max(400),
});

devicesRouter.post(
  '/:id/message',
  requireDealerStaff,
  validateBody(messageSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const body = req.body as z.infer<typeof messageSchema>;
    const result = await deviceManagementService.sendNotification({
      deviceId: device.id,
      title: body.title,
      message: body.message,
      userId: user.userId,
      userName: user.name,
      ipAddress: clientIp(req),
    });

    res.json(result);
  })
);

devicesRouter.post(
  '/:id/reboot',
  requireDealerAdmin,
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const result = await deviceManagementService.rebootDevice({
      deviceId: device.id,
      userId: user.userId,
      userName: user.name,
      ipAddress: clientIp(req),
    });

    res.json(result);
  })
);

/** Correct a mistyped device record. Previously there was no way to fix one. */
const updateDeviceSchema = z.object({
  brand: z.string().trim().min(1).max(40).optional(),
  model: z.string().trim().min(1).max(60).optional(),
  color: z.string().trim().min(1).max(30).optional(),
  ramStorage: z.string().trim().min(1).max(40).optional(),
  serialNumber: z.string().trim().min(1).max(64).optional(),
  simCarrier: z.string().trim().max(40).optional(),
});

devicesRouter.patch(
  '/:id',
  requireDealerAdmin,
  validateBody(updateDeviceSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const updates = req.body as z.infer<typeof updateDeviceSchema>;
    if (Object.keys(updates).length === 0) {
      throw AppError.badRequest('No changes were supplied.');
    }

    const updated = await repo.devices.update(device.id, {
      ...updates,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) throw AppError.notFound('Device');

    await deviceManagementService.recordAction({
      deviceId: device.id,
      dealerId: device.dealerId,
      userId: user.userId,
      userName: user.name,
      action: 'STATUS_CHANGE',
      reason: `Device record edited (${Object.keys(updates).join(', ')}) by ${user.name}.`,
      ipAddress: clientIp(req),
    });

    await AuditService.log({
      dealerId: device.dealerId,
      userId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'DEVICE_UPDATED',
      targetType: 'DEVICE',
      targetId: device.id,
      details: `${user.name} updated ${device.brand} ${device.model}: ${Object.keys(updates).join(', ')}.`,
      ipAddress: clientIp(req),
    });

    res.json(sanitizeDevice(updated, user.role));
  })
);

/**
 * IMEI is the device's identity — changing it silently would break every future
 * command, so it gets its own endpoint with an explicit reason and a hard audit
 * entry.
 *
 * Once the record holds a lock, a shop may only move it to an IMEI the
 * connected handset itself reports: a typing mistake, or the other SIM slot.
 * Any other IMEI is a different phone, and re-enrolling that one would reuse a
 * lock that was sold for a single handset. Only a super admin can do that.
 */
const correctImeiSchema = z.object({
  imei: z.string().trim().regex(/^\d{15}$/, 'IMEI must be exactly 15 digits.'),
  reason: z.string().trim().min(10, 'Please explain why the IMEI is being corrected.').max(500),
});

devicesRouter.post(
  '/:id/correct-imei',
  requireDealerAdmin,
  validateBody(correctImeiSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');
    if (device.retiredAt) throw AppError.badRequest('This registration was closed and can no longer be changed.');

    const body = req.body as z.infer<typeof correctImeiSchema>;

    const clash = await repo.devices.findByImei(body.imei, device.dealerId);
    if (clash && clash.id !== device.id) {
      throw AppError.conflict('Another device is already registered with this IMEI.');
    }

    if (user.role !== 'SUPER_ADMIN' && (await repo.deviceLicenses.findByDevice(device.id))) {
      // Re-enrolling clears the credentials, so what a phone reported counts
      // only while they stand: a second phone that tried to enrol does not.
      const sameHandset =
        Boolean(device.authTokenHash) && device.status !== 'PENDING' && (device.reportedImeis ?? []).includes(body.imei);
      if (!sameHandset) {
        throw AppError.forbidden(
          'This phone already uses a lock, so its IMEI cannot be changed to another phone. Register the other phone as a new sale. If this is a mistake, contact Almas SDM.'
        );
      }
    }

    const previous = device.imei;
    const updated = await repo.devices.update(device.id, {
      imei: body.imei,
      // Re-verify hardware telemetry against the corrected IMEI at next check-in.
      reportedImei: undefined,
      reportedImeis: [],
      reportedSerial: undefined,
      imeiVerifiedAt: undefined,
      tamperFlags: [],
      tamperDetectedAt: undefined,
      tamperReason: undefined,
      enrolledSerial: undefined,
      attestationChallenge: undefined,
      attestationChallengeAt: undefined,
      attestationStatus: undefined,
      attestationReason: undefined,
      attestationCheckedAt: undefined,
      attestedAt: undefined,
      attestationSecurityLevel: undefined,
      attestedImeis: [],
      attestedSerial: undefined,
      attestedBrand: undefined,
      attestedModel: undefined,
      attestedBootLocked: undefined,
      attestedBootState: undefined,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) throw AppError.notFound('Device');

    await deviceManagementService.recordAction({
      deviceId: device.id,
      dealerId: device.dealerId,
      userId: user.userId,
      userName: user.name,
      action: 'STATUS_CHANGE',
      reason: `IMEI corrected from ${maskImei(previous)} to ${maskImei(body.imei)}. Reason: ${body.reason}`,
      ipAddress: clientIp(req),
    });

    // Changing a device's identity is a dealership-level event, not just a
    // device-timeline note — it belongs in the global audit trail too.
    await AuditService.log({
      dealerId: device.dealerId,
      userId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'DEVICE_IMEI_CORRECTED',
      targetType: 'DEVICE',
      targetId: device.id,
      details:
        `IMEI for ${device.brand} ${device.model} corrected from ${maskImei(previous)} ` +
        `to ${maskImei(body.imei)}. Reason: ${body.reason}`,
      ipAddress: clientIp(req),
    });

    res.json(sanitizeDevice(updated, user.role));
  })
);

/**
 * Re-enrol a phone that was wiped.
 *
 * A recovery-mode reset erases the lock app, and with Factory Reset
 * Protection the phone then comes back to the shop. The server never hears
 * about the wipe, so the record still says ACTIVE (or LOCKED), and an enrolled
 * device is refused a new QR. This puts the record back to PENDING so the shop
 * can show a fresh QR. Re-enrolment reuses the lock the phone already holds.
 *
 * The old installation's credentials are dropped: that copy of the app is gone,
 * and nothing else should be able to check in as this phone.
 */
const reEnrollSchema = z.object({
  reason: z.string().trim().min(5, 'Please give a reason of at least 5 characters.').max(500),
});

const RE_ENROLLABLE = ['ENROLLED', 'ACTIVE', 'OVERDUE', 'LOCK_PENDING', 'LOCKED', 'UNLOCK_PENDING'];

devicesRouter.post(
  '/:id/re-enroll',
  requireDealerAdmin,
  validateBody(reEnrollSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    if (device.retiredAt) {
      throw AppError.badRequest('This registration was closed. Register the phone as a new sale.');
    }
    if (device.noLock) {
      throw AppError.badRequest('This phone was sold without a lock, so it cannot be connected.');
    }
    if (device.status === 'PENDING') {
      throw AppError.badRequest('This phone is already waiting for setup. Open the Connect phone page.');
    }
    if (!RE_ENROLLABLE.includes(device.status)) {
      throw AppError.badRequest(`A ${device.status.toLowerCase()} device cannot be re-enrolled.`);
    }

    const reason = (req.body as z.infer<typeof reEnrollSchema>).reason;
    const nowIso = new Date().toISOString();

    const updated = await repo.devices.update(device.id, {
      status: 'PENDING',
      isOnline: false,
      // A key set to undefined is cleared (see toUpdate).
      pendingCommand: undefined,
      pendingCommandAt: undefined,
      offlineLockActive: false,
      offlineLockSince: undefined,
      authTokenHash: undefined,
      authTokenIssuedAt: undefined,
      reportedImei: undefined,
      reportedImeis: [],
      reportedSerial: undefined,
      imeiVerifiedAt: undefined,
      isDeviceOwner: undefined,
      tamperFlags: [],
      tamperDetectedAt: undefined,
      tamperReason: undefined,
      integrityCheckedAt: undefined,
      frpStatus: undefined,
      frpError: undefined,
      frpVerifiedAt: undefined,
      enrolledSerial: undefined,
      attestationChallenge: undefined,
      attestationChallengeAt: undefined,
      attestationStatus: undefined,
      attestationReason: undefined,
      attestationCheckedAt: undefined,
      attestedAt: undefined,
      attestationSecurityLevel: undefined,
      attestedImeis: [],
      attestedSerial: undefined,
      attestedBrand: undefined,
      attestedModel: undefined,
      attestedBootLocked: undefined,
      attestedBootState: undefined,
      updatedAt: nowIso,
    });
    if (!updated) throw AppError.notFound('Device');

    await deviceManagementService.recordAction({
      deviceId: device.id,
      dealerId: device.dealerId,
      userId: user.userId,
      userName: user.name,
      action: 'STATUS_CHANGE',
      reason: `Set for re-enrolment (was ${device.status}) by ${user.name}. Reason: ${reason}`,
      ipAddress: clientIp(req),
    });

    await AuditService.log({
      dealerId: device.dealerId,
      userId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'DEVICE_RE_ENROLL',
      targetType: 'DEVICE',
      targetId: device.id,
      details: `${device.brand} ${device.model} was set back to PENDING for a new QR (was ${device.status}). Reason: ${reason}`,
      ipAddress: clientIp(req),
    });

    res.json(sanitizeDevice(updated, user.role));
  })
);

/**
 * Release a phone by hand: paid off another way, returned, or the deal ended.
 * A plan paid in full releases its phone automatically (PaymentService).
 */
const releaseSchema = z.object({
  reason: z.string().trim().min(5, 'Please give a reason of at least 5 characters.').max(500),
});

devicesRouter.post(
  '/:id/release',
  requireDealerAdmin,
  validateBody(releaseSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    if (device.status === 'INACTIVE') {
      throw AppError.badRequest('This phone has already been released.');
    }

    const released = await DeviceReleaseService.release(device, {
      actor: { userId: user.userId, userName: user.name, userRole: user.role, ipAddress: clientIp(req) },
      reason: `Reason: ${(req.body as z.infer<typeof releaseSchema>).reason}`,
      automatic: false,
    });
    // Wake the phone now; otherwise it hears of this only when its 25-second wait ends.
    deviceCommandSignal.notify(device.id);

    res.json(sanitizeDevice(released, user.role));
  })
);

/**
 * Is this IMEI already registered? Asked by the sale form as soon as an IMEI
 * is typed or scanned, so the counter learns about an old registration before
 * filling in the whole sale — and the owner can close it there and then.
 */
devicesRouter.get(
  '/imei-status/:imei',
  requireShopTeam,
  asyncHandler(async (req, res) => {
    const imei = routeParam(req, 'imei').replace(/\D/g, '');
    if (!/^\d{15}$/.test(imei)) throw AppError.badRequest('An IMEI has 15 digits.');
    const user = getAuthUser(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      await RegistrationClosureService.imeiStatus(imei, {
        userId: user.userId, userName: user.name, userRole: user.role, dealerId: user.dealerId ?? null,
      })
    );
  })
);

/**
 * Close a registration so the same phone can be registered again — a phone
 * the shop took back and is selling to someone else. Owner only; every rule is
 * in RegistrationClosureService.
 */
const closeRegistrationSchema = z.object({
  reason: z.string().trim().min(5, 'Please give a reason of at least 5 characters.').max(500),
  confirmImeiLast4: z.string().trim().regex(/^\d{4}$/, 'Type the last 4 digits of the IMEI.'),
});

devicesRouter.post(
  '/:id/close-registration',
  requireDealerAdmin,
  validateBody(closeRegistrationSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const body = req.body as z.infer<typeof closeRegistrationSchema>;
    const result = await RegistrationClosureService.close(routeParam(req, 'id'), {
      actor: { userId: user.userId, userName: user.name, userRole: user.role, dealerId: user.dealerId ?? null, ipAddress: clientIp(req) },
      reason: body.reason,
      confirmImeiLast4: body.confirmImeiLast4,
    });
    res.json({ device: sanitizeDevice(result.device, user.role), outstandingAtClose: result.outstanding });
  })
);

/**
 * Location for recovery. Owner-only both ways: asking for it, and looking at
 * it. Every rule about when it is allowed lives in LocationService.
 */
const locationRequestSchema = z.object({
  reason: z.string().trim().min(5, 'Please give a reason of at least 5 characters.').max(500),
});

devicesRouter.post(
  '/:id/location-request',
  requireDealerAdmin,
  validateBody(locationRequestSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const actor = { userId: user.userId, userName: user.name, userRole: user.role, ipAddress: clientIp(req) };
    const updated = await LocationService.request(device, actor, (req.body as z.infer<typeof locationRequestSchema>).reason);
    res.json(await LocationService.view(updated, actor));
  })
);

devicesRouter.get(
  '/:id/location',
  requireDealerAdmin,
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    res.json(
      await LocationService.view(device, {
        userId: user.userId,
        userName: user.name,
        userRole: user.role,
        ipAddress: clientIp(req),
      })
    );
  })
);

/**
 * This phone's late-installment days: SMS off, calls off, apps off, full lock.
 * The owner may give the customer more days than they signed for, never fewer.
 */
devicesRouter.get('/:id/restriction-days', requireDealerAdmin, asyncHandler(async (req, res) => {
  const device = await repo.devices.findById(routeParam(req, 'id'));
  if (!device) throw AppError.notFound('Device');
  assertDealerAccess(req, device.dealerId, 'device');

  res.json(await phoneStageDaysView(device));
}));

const stageDay = z.number().int().min(1).max(MAX_STAGE_DAYS);
const restrictionDaysSchema = z.union([
  z.object({ reset: z.literal(true) }).strict(),
  z.object({ sms: stageDay, calls: stageDay, apps: stageDay, lock: stageDay }).strict(),
]);

devicesRouter.put(
  '/:id/restriction-days',
  requireDealerAdmin,
  validateBody(restrictionDaysSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const body = req.body as z.infer<typeof restrictionDaysSchema>;
    const view = await setPhoneStageDays({
      device,
      days: 'reset' in body ? null : body,
      actor: { userId: user.userId, name: user.name, role: user.role, ipAddress: clientIp(req) },
    });
    res.json(view);
  })
);

devicesRouter.get('/:id/actions', requireShopTeam, asyncHandler(async (req, res) => {
  const device = await repo.devices.findById(routeParam(req, 'id'));
  if (!device) throw AppError.notFound('Device');
  assertDealerAccess(req, device.dealerId, 'device');

  res.json(await repo.deviceActionLogs.findByDevice(device.id, 200));
}));

/**
 * Acknowledge / resolve a security tamper alert on a device once the shop has
 * inspected the handset in person. Preserves existing enforcement status.
 */
const clearTamperSchema = z.object({
  reason: z.string().trim().min(5, 'Please give a reason of at least 5 characters.').max(500),
});

devicesRouter.post(
  '/:id/clear-tamper',
  requireDealerAdmin,
  validateBody(clearTamperSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const device = await repo.devices.findById(routeParam(req, 'id'));
    if (!device) throw AppError.notFound('Device');
    assertDealerAccess(req, device.dealerId, 'device');

    const reason = (req.body as z.infer<typeof clearTamperSchema>).reason;
    const previousFlags = device.tamperFlags ?? [];

    const updated = await repo.devices.update(device.id, {
      tamperFlags: [],
      tamperDetectedAt: undefined,
      tamperReason: undefined,
      // The shop has looked at the phone in person: whatever serial it reports
      // next becomes the pin, so a repaired board is not flagged again.
      enrolledSerial: undefined,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) throw AppError.notFound('Device');

    await deviceManagementService.recordAction({
      deviceId: device.id,
      dealerId: device.dealerId,
      userId: user.userId,
      userName: user.name,
      action: 'STATUS_CHANGE',
      reason: `Security alert resolved (${previousFlags.join(', ') || 'none'}) by ${user.name}. Reason: ${reason}`,
      ipAddress: clientIp(req),
    });

    await AuditService.log({
      dealerId: device.dealerId,
      userId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: 'SECURITY_ALERT_RESOLVED',
      targetType: 'DEVICE',
      targetId: device.id,
      details: `${user.name} cleared security tamper flag(s) [${previousFlags.join(', ') || 'none'}] on ${device.brand} ${device.model}. Reason: ${reason}`,
      ipAddress: clientIp(req),
    });

    res.json(sanitizeDevice(updated, user.role));
  })
);
