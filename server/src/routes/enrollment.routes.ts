import { Router } from 'express';
import { z } from 'zod';

import { config } from '../config.js';
import { repo, indexBy, dealerScope } from '../db/repositories/index.js';
import { Device, Customer } from '../types/index.js';
import { EnrollmentService } from '../services/EnrollmentService.js';
import { prisma } from '../db/prisma.js';
import { randomUUID } from 'node:crypto';
import {
  requireDealerStaff, getAuthUser, resolveDealerScope, resolveWritableDealerId,
  assertDealerAccess, clientIp,
  routeParam,
} from '../middleware/auth.js';
import { validateBody, validateQuery, getQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AppError } from '../utils/AppError.js';
import { enumFilter, paginationSchema, pageEnvelope } from '../utils/validators.js';
import { sanitizeDevice } from '../utils/mask.js';
import { EnrollmentTokenStatus } from '../generated/prisma/enums.js';

export const enrollmentRouter = Router();

// Enrollment is a counter operation; customers have no business here.
enrollmentRouter.use(requireDealerStaff);

enrollmentRouter.post('/phone-intakes', validateBody(z.object({ dealerId: z.string().max(64).optional() })), asyncHandler(async (req, res) => {
  const dealerId = await resolveWritableDealerId(req, req.body.dealerId);
  const user = getAuthUser(req);
  const token = await EnrollmentService.generateToken({ dealerId, qrType: 'STANDARD', expiresInMinutes: 60,
    actor: { userId: user.userId, userName: user.name, userRole: user.role }, ipAddress: clientIp(req) });
  const qr = await EnrollmentService.buildQrPayload(token);
  if (!qr.provisioningReady) {
    await repo.enrollmentTokens.update(token.id, { status: 'EXPIRED' });
    throw AppError.badRequest('Welcome-screen provisioning is not configured. Contact your administrator.');
  }
  const session = await prisma.phoneIntake.create({ data: { id: randomUUID(), dealerId, tokenId: token.id } });
  res.status(201).json({ id: session.id, tokenId: token.id, expiresAt: token.expiresAt, qrImageDataUrl: qr.imageDataUrl, usb: { token: token.token, serverUrl: config.dpc.serverUrl } });
}));

enrollmentRouter.get('/phone-intakes/:id', asyncHandler(async (req, res) => {
  const session = await prisma.phoneIntake.findUnique({ where: { id: routeParam(req, 'id') }, include: { token: true } });
  if (!session) throw AppError.notFound('Phone scan');
  assertDealerAccess(req, session.dealerId, 'phone scan');
  res.setHeader('Cache-Control', 'no-store');
  const expired = session.token.expiresAt <= new Date() || session.token.status === 'EXPIRED';
  const qr = !expired && !session.deviceId && session.token.status === 'WAITING' ? await EnrollmentService.buildQrPayload({...session.token, expiresAt:session.token.expiresAt.toISOString(),createdAt:session.token.createdAt.toISOString()} as any) : null;
  res.json({ tokenId:session.tokenId,expiresAt:session.token.expiresAt.toISOString(),qrImageDataUrl:qr?.imageDataUrl,usb: qr ? { token: session.token.token, serverUrl: config.dpc.serverUrl } : undefined,id: session.id, status: expired ? 'EXPIRED' : session.deviceId ? 'ATTACHED' : session.report ? 'RECEIVED' : 'WAITING', report: expired ? null : session.report });
}));

const readinessQuerySchema = z.object({
  dealerId: z.string().trim().max(64).optional(),
});

/**
 * Lightweight pre-enrollment check available to counter staff as well as
 * dealer admins, without exposing raw Google Account IDs or shop policy rules.
 */
enrollmentRouter.get(
  '/readiness',
  validateQuery(readinessQuerySchema),
  asyncHandler(async (req, res) => {
    const scope = resolveDealerScope(req);
    const dealerPolicy = scope ? await repo.devicePolicies.findByDealer(scope) : undefined;
    const frpAccountsCount = dealerPolicy?.frpAccountIds?.length ?? 0;
    const dpc = config.dpc;

    res.json({
      frpConfigured: scope ? frpAccountsCount > 0 : null,
      frpAccountsCount,
      provisioningReady: Boolean(dpc.apkUrl && dpc.apkSignatureChecksum && dpc.serverUrl),
    });
  })
);

const listQuerySchema = paginationSchema.extend({
  status: enumFilter(EnrollmentTokenStatus),
  dealerId: z.string().trim().max(64).optional(),
});

enrollmentRouter.get(
  '/tokens',
  validateQuery(listQuerySchema),
  asyncHandler(async (req, res) => {
    const scope = resolveDealerScope(req);
    const q = getQuery<z.infer<typeof listQuerySchema>>(req);
    const now = new Date();

    const where: Record<string, unknown> = { ...dealerScope(scope) };
    if (q.status && q.status !== 'ALL') where.status = q.status;

    const page = await repo.enrollmentTokens.paginate({
      where,
      orderBy: { createdAt: 'desc' },
      page: q.page,
      limit: q.limit,
    });

    const deviceIds = [...new Set(page.data.map((t) => t.deviceId).filter(Boolean))] as string[];
    const customerIds = [...new Set(page.data.map((t) => t.customerId).filter(Boolean))] as string[];

    const [deviceRows, customerRows] = await Promise.all([
      repo.devices.findByIds(deviceIds),
      repo.customers.findByIds(customerIds),
    ]);
    const devicesById = indexBy<Device>(deviceRows, (d) => d.id);
    const customersById = indexBy<Customer>(customerRows, (c) => c.id);

    const enriched = page.data.map((t) => {
      const device = t.deviceId ? devicesById.get(t.deviceId) : undefined;
      const customer = t.customerId ? customersById.get(t.customerId) : undefined;
      const expired = t.status !== 'VERIFYING' && new Date(t.expiresAt) < now;

      return {
        ...t,
        // The token string is the credential. Once it has been used or has
        // expired there is no reason to keep echoing it back to the browser.
        token: t.status === 'WAITING' && !expired ? t.token : undefined,
        deviceInfo: device ? `${device.brand} ${device.model}` : 'Unassigned',
        deviceStatus: device?.status ?? 'N/A',
        customerName: customer?.name ?? 'Unassigned',
        isExpired: expired,
        minutesRemaining: expired ? 0 : Math.max(0, Math.round((new Date(t.expiresAt).getTime() - now.getTime()) / 60000)),
      };
    });

    res.json(pageEnvelope(enriched, page, q.limit));
  })
);

const generateSchema = z.object({
  dealerId: z.string().trim().max(64).optional(),
  deviceId: z.string().trim().max(64).optional(),
  customerId: z.string().trim().max(64).optional(),
  qrType: z.enum(['STANDARD', 'PRO', 'LEGACY', 'QC']).default('STANDARD'),
  expiresInMinutes: z.number().int().min(5).max(1440).default(60),
});

enrollmentRouter.post(
  '/generate',
  validateBody(generateSchema),
  asyncHandler(async (req, res) => {
    const user = getAuthUser(req);
    const body = req.body as z.infer<typeof generateSchema>;
    const dealerId = await resolveWritableDealerId(req, body.dealerId);

    if (body.deviceId) {
      const device = await repo.devices.findById(body.deviceId);
      if (!device) throw AppError.notFound('Device');
      assertDealerAccess(req, device.dealerId, 'device');
    }
    if (body.customerId) {
      // The code list shows the customer's name, so the customer must be this shop's.
      const customer = await repo.customers.findById(body.customerId);
      if (!customer || customer.dealerId !== dealerId) throw AppError.notFound('Customer');
    }

    const token = await EnrollmentService.generateToken({
      dealerId,
      deviceId: body.deviceId,
      customerId: body.customerId,
      qrType: body.qrType,
      expiresInMinutes: body.expiresInMinutes,
      actor: { userId: user.userId, userName: user.name, userRole: user.role },
      ipAddress: clientIp(req),
    });

    const qr = await EnrollmentService.buildQrPayload(token);

    res.status(201).json({
      success: true,
      token,
      qrPayloadString: qr.payload,
      qrImageDataUrl: qr.imageDataUrl,
      // Whether this QR can actually provision a factory-reset handset, and
      // what is missing if it cannot. Printing a QR that does nothing at setup
      // is a failure a shop would only discover with a customer in front of it.
      qrProvisioningReady: qr.provisioningReady,
      qrWarning: qr.warning,
      // The same code, for setting the phone up over a USB cable.
      usb: { token: token.token, serverUrl: config.dpc.serverUrl },
    });
  })
);

const verifySchema = z.object({
  token: z.string().trim().min(8, 'Enrollment code is required.').max(120),
  deviceId: z.string().trim().max(64).optional(),
});

enrollmentRouter.post(
  '/verify',
  validateBody(verifySchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof verifySchema>;
    const result = await EnrollmentService.verifyAndEnroll({
      token: body.token,
      deviceId: body.deviceId,
      ipAddress: clientIp(req),
    });
    // The credential belongs to the phone, which redeems its code at /api/dpc/enroll.
    res.json({
      success: result.success,
      message: result.message,
      device: sanitizeDevice(result.device, getAuthUser(req).role),
    });
  })
);

/** Invalidate a printed QR that should no longer work. */
enrollmentRouter.post(
  '/tokens/:id/revoke',
  asyncHandler(async (req, res) => {
    const token = await repo.enrollmentTokens.findById(routeParam(req, 'id'));
    if (!token) throw AppError.notFound('Enrollment token');
    assertDealerAccess(req, token.dealerId, 'enrollment token');

    if (token.status === 'ENROLLED') {
      throw AppError.badRequest('This token has already been used and cannot be revoked.');
    }

    await repo.enrollmentTokens.update(token.id, { status: 'EXPIRED' });
    res.json({ success: true, message: 'Enrollment code revoked.' });
  })
);
