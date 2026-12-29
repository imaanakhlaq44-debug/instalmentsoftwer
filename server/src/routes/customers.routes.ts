import { Router, Request } from 'express';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';

import { config } from '../config.js';
import { repo, groupBy } from '../db/repositories/index.js';
import { runInShopTransaction, Tx } from '../db/prisma.js';
import {
  Contract, Customer, Device, InstallmentPlan, Installment, Payment,
} from '../types/index.js';
import { EnrollmentService } from '../services/EnrollmentService.js';
import { PhoneIntakeService } from '../services/PhoneIntakeService.js';
import { ContractService } from '../services/ContractService.js';
import { CURRENT_TERMS_VERSION } from '../services/contractTerms.js';
import { LicenseService } from '../services/LicenseService.js';
import { AuditService } from '../services/AuditService.js';
import { CustomerPhotoService, customerPhotoSchema } from '../services/CustomerPhotoService.js';
import { buildInstallmentSchedule } from '../services/InstallmentMath.js';
import {
  requireDealerStaff, requireDealerAdmin, requireShopTeam, getAuthUser, resolveDealerScope,
  resolveWritableDealerId, assertDealerAccess, clientIp,
  routeParam,
} from '../middleware/auth.js';
import { validateBody, validateQuery, getQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AppError } from '../utils/AppError.js';
import { maskCnic, sanitizeCustomer, sanitizeDevice } from '../utils/mask.js';
import {
  cnicSchema, pakistaniPhoneSchema, imeiSchema, isoDateSchema, moneySchema,
  normalizePhone, paginationSchema, pageEnvelope,
} from '../utils/validators.js';

export const customersRouter = Router();

// ---------------------------------------------------------------------------
// LIST
// ---------------------------------------------------------------------------

const listQuerySchema = paginationSchema.extend({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['ALL', 'CURRENT', 'OVERDUE', 'COMPLETED']).default('ALL'),
  dealerId: z.string().trim().max(64).optional(),
});

customersRouter.get('/', validateQuery(listQuerySchema), asyncHandler(async (req, res) => {
  const user = getAuthUser(req);
  const scope = resolveDealerScope(req);
  const q = getQuery<z.infer<typeof listQuerySchema>>(req);

  // Search and the payment-status filter are both applied by the database, so
  // the page and the total describe the same set. The old code filtered after
  // paginating, which made the page counter disagree with the rows shown.
  const page = await repo.customers.list({
    dealerId: scope,
    customerId: user.role === 'CUSTOMER' ? user.customerId : undefined,
    search: q.search,
    paymentStatus: q.status,
    orderBy: { name: 'asc' },
    page: q.page,
    limit: q.limit,
  });

  // The joins below cover only the customers on this page.
  const ids = page.data.map((c) => c.id);
  const [deviceRows, planRows, paymentRows] = await Promise.all([
    repo.devices.findMany({ where: { customerId: { in: ids } } }),
    repo.installmentPlans.findMany({ where: { customerId: { in: ids } } }),
    repo.payments.findMany({
      where: { customerId: { in: ids }, status: 'VERIFIED' },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  const devicesByCustomer = groupBy<Device>(deviceRows, (d) => d.customerId);
  const plansByCustomer = groupBy<InstallmentPlan>(planRows, (p) => p.customerId);
  const paymentsByCustomer = groupBy<Payment>(paymentRows, (p) => p.customerId);

  const withStats = page.data.map((c) => {
    const custDevices = devicesByCustomer.get(c.id) ?? [];
    const custPlans = plansByCustomer.get(c.id) ?? [];
    const verifiedPayments = paymentsByCustomer.get(c.id) ?? [];

    const outstandingBalance = custPlans.reduce((sum, p) => sum + (p.remainingBalance || 0), 0);
    const outstandingLateFees = custPlans.reduce((sum, p) => sum + (p.outstandingLateFees || 0), 0);
    const creditBalance = custPlans.reduce((sum, p) => sum + (p.creditBalance || 0), 0);
    // Already ordered newest-first by the query.
    const lastPayment = verifiedPayments[0];

    const hasOverdue = custPlans.some((p) => p.status === 'OVERDUE');
    const allComplete = custPlans.length > 0 && custPlans.every((p) => p.status === 'COMPLETED');

    return {
      ...sanitizeCustomer(c, user.role, user.customerId),
      totalDevices: custDevices.length,
      lockedDevices: custDevices.filter((d) => d.status === 'LOCKED' || d.status === 'LOCK_PENDING').length,
      outstandingBalance,
      outstandingLateFees,
      creditBalance,
      paymentStatus: hasOverdue ? 'OVERDUE' : allComplete ? 'COMPLETED' : 'CURRENT',
      lastPaymentDate: lastPayment?.createdAt ?? null,
      lastPaymentAmount: lastPayment?.amount ?? 0,
    };
  });

  res.json(pageEnvelope(withStats, page, q.limit));
}));

// ---------------------------------------------------------------------------
// DETAIL
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// SALE HELPER — what the counter's sale form can fill in by itself
// ---------------------------------------------------------------------------

const saleHelperQuerySchema = z.object({
  cnic: z.string().trim().max(20).optional(),
  phone: z.string().trim().max(20).optional(),
  dealerId: z.string().trim().max(64).optional(),
});

/** An earlier record, as the counter sees it before accepting or rejecting a repeated CNIC or number. */
async function recordOnFile(customer: Customer) {
  const [devices, plans] = await Promise.all([
    repo.devices.findByCustomer(customer.id),
    repo.installmentPlans.findByCustomer(customer.id),
  ]);
  const installments = plans.length ? await repo.installments.findByPlans(plans.map((p) => p.id)) : [];
  return {
    name: customer.name,
    cnicMasked: maskCnic(customer.cnic),
    phones: devices.map((d) => `${d.brand} ${d.model}`),
    phonesOnFile: devices.length,
    overdueInstallments: installments.filter((i) => i.status === 'OVERDUE').length,
    outstandingBalance: plans.reduce((sum, p) => sum + (p.remainingBalance || 0), 0),
  };
}

/**
 * One call when the sale form opens, and again once a full CNIC is typed:
 *
 *  - whether that CNIC, or that mobile number, is already a customer here:
 *    name, masked CNIC, phones bought and what is owed — enough to accept or
 *    reject the match, and nothing a counter-staff login may not see;
 *  - the models this shop sold most recently, with the last price, so a
 *    repeat model is one tap;
 *  - the shop's grace period, so the plan starts from the shop's own rule.
 */
customersRouter.get(
  '/sale-helper',
  requireDealerStaff,
  validateQuery(saleHelperQuerySchema),
  asyncHandler(async (req, res) => {
    const q = getQuery<z.infer<typeof saleHelperQuerySchema>>(req);
    const dealerId = await resolveWritableDealerId(req, q.dealerId);

    let customer: Awaited<ReturnType<typeof recordOnFile>> | null = null;
    const digits = (q.cnic ?? '').replace(/\D/g, '');
    if (digits.length === 13) {
      const found = await repo.customers.findFirst({ dealerId, cnic: { in: cnicForms(digits) } });
      if (found) customer = await recordOnFile(found);
    }

    // A number may belong to more than one customer once a shop has accepted that.
    const phoneOwners = q.phone && pakistaniPhoneSchema.safeParse(q.phone).success
      ? await Promise.all(
          (await repo.customers.findMany({ where: { dealerId, active: true, phone: normalizePhone(q.phone) }, take: 5 })).map(recordOnFile)
        )
      : [];

    const recent = await repo.devices.findMany({
      where: { dealerId },
      orderBy: { createdAt: 'desc' },
      take: 60,
    });
    const seen = new Set<string>();
    const recentModels: { brand: string; model: string; ramStorage: string; price: number }[] = [];
    for (const d of recent) {
      const key = `${d.brand}|${d.model}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      recentModels.push({ brand: d.brand, model: d.model, ramStorage: d.ramStorage, price: d.purchasePrice });
      if (recentModels.length === 6) break;
    }

    const policy = await repo.devicePolicies.findByDealer(dealerId);
    res.json({ customer, phoneOwners, recentModels, gracePeriodDays: policy?.gracePeriodDays ?? 3 });
  })
);

customersRouter.get('/:id', asyncHandler(async (req, res) => {
  const user = getAuthUser(req);
  const customer = await repo.customers.findById(routeParam(req, 'id'));
  if (!customer) throw AppError.notFound('Customer');

  assertDealerAccess(req, customer.dealerId, 'customer');
  if (user.role === 'CUSTOMER' && customer.id !== user.customerId) {
    throw AppError.notFound('Customer');
  }

  const [devices, plans, installments, payments, notifications, whatsappOpens, hasPhoto] = await Promise.all([
    repo.devices.findByCustomer(customer.id),
    repo.installmentPlans.findByCustomer(customer.id),
    repo.installments.findMany({
      where: { customerId: customer.id },
      orderBy: [{ dueDate: 'asc' }, { installmentNumber: 'asc' }],
    }),
    repo.payments.findMany({ where: { customerId: customer.id }, orderBy: { createdAt: 'desc' } }),
    repo.notifications.findMany({
      where: { customerId: customer.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    // Who at the shop opened WhatsApp to this customer, and when. Staff only:
    // it names employees, which a customer login has no business seeing.
    user.role === 'CUSTOMER'
      ? Promise.resolve([])
      : repo.auditLogs.findMany({
          where: { action: 'WHATSAPP_OPENED', targetType: 'CUSTOMER', targetId: customer.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
    // Whether there is a photo, not the photo: the image comes from /:id/photo.
    user.role === 'CUSTOMER' ? Promise.resolve(false) : CustomerPhotoService.has(customer.id),
  ]);

  res.json({
    customer: { ...sanitizeCustomer(customer, user.role, user.customerId), hasPhoto },
    devices: devices.map((d) => sanitizeDevice(d, user.role)),
    plans,
    installments,
    payments,
    notifications,
    whatsappOpens: whatsappOpens.map((log) => ({
      id: log.id,
      actorName: log.actorName,
      details: log.details,
      createdAt: log.createdAt,
    })),
    summary: {
      totalFinanced: plans.reduce((s, p) => s + p.financedAmount, 0),
      outstandingBalance: plans.reduce((s, p) => s + (p.remainingBalance || 0), 0),
      outstandingLateFees: plans.reduce((s, p) => s + (p.outstandingLateFees || 0), 0),
      creditBalance: plans.reduce((s, p) => s + (p.creditBalance || 0), 0),
      // Money actually kept: a reversed payment stays VERIFIED on the row but its
      // amount was clawed back, so it must not count (same rule as the ledger).
      totalPaid: payments
        .filter((p) => p.status === 'VERIFIED' && !p.reversedAt && !p.reversalOfPaymentId)
        .reduce((s, p) => s + p.amount, 0),
      overdueInstallments: installments.filter((i) => i.status === 'OVERDUE').length,
    },
  });
}));

/** The contact boxes a brand-new customer must fill, as 422 details. */
function newCustomerGaps(c: {
  phone?: string;
  address?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
}): { field: string; message: string }[] {
  const gaps: { field: string; message: string }[] = [];
  if (!c.phone) gaps.push({ field: 'customer.phone', message: 'Enter a Pakistani mobile number, e.g. 0300-1234567.' });
  if (!c.address) gaps.push({ field: 'customer.address', message: 'Please enter a complete address.' });
  if (!c.emergencyContactName) {
    gaps.push({ field: 'customer.emergencyContactName', message: 'Emergency contact name is required.' });
  }
  if (!c.emergencyContactPhone) {
    gaps.push({ field: 'customer.emergencyContactPhone', message: 'Enter a Pakistani mobile number, e.g. 0300-1234567.' });
  }
  return gaps;
}

// ---------------------------------------------------------------------------
// CREATE (customer + optional device + financing plan)
// ---------------------------------------------------------------------------

/** Both spellings a CNIC may be stored under: 35202-1234567-1 and 3520212345671. */
function cnicForms(cnic: string): string[] {
  const digits = cnic.replace(/\D/g, '');
  if (digits.length !== 13) return [cnic.trim()];
  return [`${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`, digits];
}

/** Names compared without case, extra spaces or dots: "M. Aslam" ≠ "Muhammad Aslam", but "muhammad  ASLAM" = "Muhammad Aslam". */
function comparableName(name: string): string {
  return name.toLowerCase().replace(/[.]/g, ' ').replace(/\s+/g, ' ').trim();
}

const createSchema = z.object({
  agreement: z.object({
    signerName: z.string().trim().min(3).max(120),
    signatureImage: z.string().trim().startsWith('data:image/png;base64,').max(400_000),
    declarationAccepted: z.literal(true),
    termsVersion: z.string().max(16),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  }).optional(),
  draftId: z.string().uuid().optional(),
  phoneIntakeId: z.string().uuid().optional(),
  dealerId: z.string().trim().max(64).optional(),
  customer: z.object({
    name: z.string().trim().min(3, 'Customer name must be at least 3 characters.').max(120),
    cnic: cnicSchema,
    /**
     * Required for a new customer. For a CNIC already on file the record on
     * file is used and these are ignored, so the counter does not retype a
     * returning customer's address — and staff, who never see it, need not.
     */
    phone: pakistaniPhoneSchema.optional(),
    address: z.string().trim().min(5, 'Please enter a complete address.').max(300).optional(),
    emergencyContactName: z.string().trim().min(3, 'Emergency contact name is required.').max(120).optional(),
    emergencyContactPhone: pakistaniPhoneSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
    /**
     * The customer's photo, taken at the counter. Optional. For a returning
     * customer a new photo replaces the one on file.
     */
    photo: customerPhotoSchema.optional(),
  }),
  device: z
    .object({
      brand: z.string().trim().min(1).max(40),
      model: z.string().trim().min(1).max(60),
      imei: imeiSchema,
      serialNumber: z.string().trim().max(64).optional(),
      color: z.string().trim().max(30).default('Black'),
      ramStorage: z.string().trim().max(40).default('8GB / 128GB'),
      purchasePrice: moneySchema.refine((v) => v > 0, 'Purchase price must be greater than zero.'),
      osVersion: z.string().trim().max(40).default('Android 14'),
    })
    .optional(),
  plan: z
    .object({
      downPayment: moneySchema,
      totalInstallments: z.number().int().min(1, 'At least 1 installment is required.').max(60, 'Maximum 60 installments.'),
      firstDueDate: isoDateSchema,
      gracePeriodDays: z.number().int().min(0).max(30).default(3),
    })
    .optional(),
  qrType: z.enum(['STANDARD', 'PRO', 'LEGACY', 'QC']).default('STANDARD'),
  /**
   * The phone cannot be locked (newer Huawei, iPhone, very old Android). The
   * plan, contract and ledger are kept as for any sale, but no lock is needed
   * or spent and no QR is issued.
   */
  noLock: z.boolean().default(false),
  /** The counter saw whose number this already is and accepted it for this customer too. */
  sharedPhoneAccepted: z.boolean().default(false),
});

customersRouter.post('/agreement-preview', requireDealerStaff, validateBody(createSchema.omit({ agreement: true })), asyncHandler(async (req, res) => {
  const body = req.body as z.infer<typeof createSchema>;
  const dealerId = await resolveWritableDealerId(req, body.dealerId);
  if (!body.device || !body.plan) throw AppError.badRequest('Enter the phone and installment details first.');
  const existing = await repo.customers.findFirst({ dealerId, cnic: { in: cnicForms(body.customer.cnic) } });
  if (existing && comparableName(existing.name) !== comparableName(body.customer.name)) throw AppError.conflict('The customer name does not match the CNIC on file.');
  if (!existing) {
    const missing = newCustomerGaps(body.customer);
    if (missing.length) throw AppError.unprocessable('Validation failed', missing);
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(await ContractService.previewSale({ dealerId, device: body.device, plan: body.plan,
    customer: existing ?? { name: body.customer.name, cnic: body.customer.cnic, phone: normalizePhone(body.customer.phone!), address: body.customer.address! },
  }));
}));

customersRouter.post('/', requireDealerStaff, validateBody(createSchema), asyncHandler(async (req, res) => {
  const user = getAuthUser(req);
  const body = req.body as z.infer<typeof createSchema>;
  const dealerId = await resolveWritableDealerId(req, body.dealerId);
  if (body.agreement && (!body.device || !body.plan)) throw AppError.badRequest('A signed sale requires a phone and installment plan.');

  if (body.phoneIntakeId && (!body.device || body.noLock)) {
    throw AppError.badRequest('A scanned phone must be registered as a managed device.');
  }

  // A device may not be financed without a plan, and vice versa.
  if (body.device && !body.plan) {
    throw AppError.badRequest('A financing plan is required when registering a device.');
  }
  if (body.plan && !body.device) {
    throw AppError.badRequest('A device is required when creating a financing plan.');
  }


  /**
   * One person, many phones.
   *
   * A CNIC already on file is the same customer coming back for a second or
   * third handset. The sale is added to that record rather than refused, so
   * their plans, payments and history stay together. Entering the same person
   * twice with no phone to sell is still a duplicate, and so is a CNIC typed
   * under somebody else's name — that is far more often a wrong CNIC than a
   * returning customer.
   */
  const sameCnic = await repo.customers.findFirst({ dealerId, cnic: { in: cnicForms(body.customer.cnic) } });
  let returningCustomer: Customer | undefined;
  let sharedPhoneWith: string | undefined;
  if (sameCnic) {
    if (!body.device) {
      throw AppError.conflict(`A customer with this CNIC already exists: ${sameCnic.name}.`);
    }
    if (comparableName(sameCnic.name) !== comparableName(body.customer.name)) {
      throw AppError.conflict(
        `This CNIC is already on file for ${sameCnic.name}. To sell them another phone, enter the name exactly as on file. ` +
          'If this is a different person, check the CNIC.'
      );
    }
    returningCustomer = sameCnic;
  } else {
    // A new customer: every contact box is needed, named the way the
    // schema would name it so the counter's form marks the right one.
    const missing = newCustomerGaps(body.customer);
    if (missing.length > 0) throw AppError.unprocessable('Validation failed', missing);

    // A number already used under a different CNIC is often a family sharing one
    // SIM, and sometimes a mistake: the counter decides after seeing the record.
    const duplicate = await repo.customers.findDuplicate({
      dealerId,
      cnic: body.customer.cnic,
      phone: normalizePhone(body.customer.phone!),
    });
    if (duplicate && !body.sharedPhoneAccepted) {
      throw new AppError(`A customer with this phone number already exists: ${duplicate.name}.`, 409, { code: 'PHONE_ON_FILE' });
    }
    if (duplicate) sharedPhoneWith = duplicate.name;
  }

  if (body.device) {
    if (await repo.devices.findByImei(body.device.imei, dealerId)) {
      throw new AppError('This IMEI is already registered. If the phone was taken back, the shop owner can close the old registration first.', 409, { code: 'IMEI_REGISTERED' });
    }

    /**
     * A phone that cannot be locked is not a financed sale, so the counter is
     * stopped here rather than at enrolment — sending the customer home with a
     * handset and discovering the shop is out of locks when the QR is scanned
     * is the worst possible moment to find out.
     *
     * The lock is not spent yet. It is claimed when the handset actually
     * enrols, so a sale that falls through costs the dealer nothing.
     */
    const locksLeft = body.noLock ? 1 : await LicenseService.countAvailable(dealerId);
    if (locksLeft <= 0) {
      throw AppError.forbidden(
        'You have no device locks left. Each handset needs its own lock, and a lock is not returned when a plan is paid off. The shop owner needs to add locks before another financed sale is registered.'
      );
    }
  }

  // Customer, device, plan, every installment and the down-payment entry are
  // one unit. Under the JSON store a failure part-way left a customer with a
  // device and no schedule — a financed phone nobody was billed for.
  const result = await runInShopTransaction(dealerId, async (tx: Tx) => {
    const nowIso = new Date().toISOString();
    if (body.draftId) {
      const draft = await tx.saleDraft.findUnique({where:{id:body.draftId}});
      if (!draft || draft.dealerId !== dealerId || user.role === 'DEALER_STAFF' && draft.userId !== user.userId) throw AppError.notFound('Pending sale');
      if (draft.completedAt) throw AppError.conflict('This pending sale has already been completed.');
    }

    const customer = returningCustomer
      ? returningCustomer.active
        ? returningCustomer
        : ((await repo.customers.update(returningCustomer.id, { active: true }, tx)) ?? returningCustomer)
      : await repo.customers.create({
      id: `cust-${uuidv4().substring(0, 8)}`,
      dealerId,
      name: body.customer.name,
      phone: normalizePhone(body.customer.phone!),
      cnic: body.customer.cnic,
      address: body.customer.address!,
      emergencyContactName: body.customer.emergencyContactName!,
      emergencyContactPhone: normalizePhone(body.customer.emergencyContactPhone!),
      notes: body.customer.notes,
      active: true,
      createdAt: nowIso,
    }, tx);

    if (body.customer.photo) {
      await CustomerPhotoService.save({ customerId: customer.id, dealerId, image: body.customer.photo }, tx);
    }

    let device: Device | undefined;
    let plan: InstallmentPlan | undefined;
    let installments: Installment[] = [];
    let contract: Contract | undefined;

    if (body.device && body.plan) {
      const price = body.device.purchasePrice;

      if (body.plan.downPayment >= price) {
        throw AppError.badRequest('The down payment cannot be equal to or greater than the device price.');
      }

      device = await repo.devices.create({
        id: `dev-${uuidv4().substring(0, 8)}`,
        dealerId,
        customerId: customer.id,
        brand: body.device.brand,
        model: body.device.model,
        imei: body.device.imei,
        serialNumber:
          body.device.serialNumber ||
          `SN${body.device.brand.substring(0, 3).toUpperCase()}${Date.now().toString().slice(-6)}`,
        color: body.device.color,
        ramStorage: body.device.ramStorage,
        purchasePrice: price,
        status: 'PENDING',
        noLock: body.noLock,
        lastSeen: nowIso,
        batteryLevel: 100,
        isOnline: false,
        osVersion: body.device.osVersion,
        securityPatch: nowIso.split('T')[0],
        createdAt: nowIso,
        updatedAt: nowIso,
      }, tx);

      const planId = `plan-${uuidv4().substring(0, 8)}`;

      // Schedule generation lives in one place so the rounding is provably exact.
      const schedule = buildInstallmentSchedule({
        financedAmount: price - body.plan.downPayment,
        totalInstallments: body.plan.totalInstallments,
        firstDueDate: body.plan.firstDueDate,
        gracePeriodDays: body.plan.gracePeriodDays,
      });

      plan = await repo.installmentPlans.create({
        id: planId,
        dealerId,
        customerId: customer.id,
        deviceId: device.id,
        totalAmount: price,
        downPayment: body.plan.downPayment,
        financedAmount: price - body.plan.downPayment,
        monthlyInstallment: schedule.baseInstallment,
        totalInstallments: body.plan.totalInstallments,
        paidInstallments: 0,
        remainingBalance: price - body.plan.downPayment,
        firstDueDate: body.plan.firstDueDate,
        gracePeriodDays: body.plan.gracePeriodDays,
        status: 'CURRENT',
        creditBalance: 0,
        outstandingLateFees: 0,
        createdAt: nowIso,
      }, tx);

      installments = [];
      for (const row of schedule.rows) {
        installments.push(await repo.installments.create({
          id: `inst-${planId}-${row.installmentNumber}`,
          planId,
          dealerId,
          customerId: customer.id,
          installmentNumber: row.installmentNumber,
          amountDue: row.amountDue,
          amountPaid: 0,
          dueDate: row.dueDate,
          graceDate: row.graceDate,
          status: row.installmentNumber === 1 ? 'DUE_SOON' : 'PENDING',
          lateFee: 0,
          lateFeePaid: 0,
          createdAt: nowIso,
        }, tx));
      }

      /**
       * The contract is drafted with the sale, not after it.
       *
       * A financed device that exists with nothing for the customer to sign is
       * exactly the gap this closes — and drafting it inside the transaction
       * means there is never a handset in the system whose consent document was
       * never created.
       */
      contract = await ContractService.createDraft(
        { dealerId, customerId: customer.id, deviceId: device.id, plan, installments },
        tx
      );
      if (body.agreement) {
        const agreement = body.agreement;
        if (agreement.termsVersion !== CURRENT_TERMS_VERSION || agreement.fingerprint !== ContractService.fingerprint(JSON.parse(contract.snapshot), contract.termsVersion)) {
          throw AppError.conflict('The agreement details changed. Review the updated agreement and sign again.');
        }
        contract = await ContractService.sign({ contractId: contract.id, signerName: agreement.signerName,
          signatureImage: agreement.signatureImage, actor: { userId: user.userId, userName: user.name, userRole: user.role }, ipAddress: clientIp(req) }, tx);
      }

      // The down payment is real money that changed hands — it belongs in the
      // ledger. The original code dropped it entirely.
      if (body.plan.downPayment > 0) {
        await repo.transactions.create({
          id: `tx-${uuidv4().substring(0, 8)}`,
          dealerId,
          customerId: customer.id,
          planId,
          type: 'DOWN_PAYMENT' as const,
          amount: body.plan.downPayment,
          status: 'COMPLETED' as const,
          date: nowIso,
          notes: `Down payment collected at the time of sale for ${device.brand} ${device.model}.`,
        }, tx);
      }
    }

    await AuditService.log({
      dealerId,
      userId: user.userId,
      actorName: user.name,
      actorRole: user.role,
      action: returningCustomer ? 'CUSTOMER_SALE_ADDED' : 'CUSTOMER_CREATED',
      targetType: 'CUSTOMER',
      targetId: customer.id,
      details: (returningCustomer && device
        ? `Added another financed device for returning customer ${customer.name}: ${device.brand} ${device.model} (Rs. ${device.purchasePrice.toLocaleString()})${device.noLock ? ', sold without a lock' : ''}.`
        : device
        ? `Registered ${customer.name} with financed device ${device.brand} ${device.model} (Rs. ${device.purchasePrice.toLocaleString()})${device.noLock ? ', sold without a lock' : ''}.`
        : `Registered customer ${customer.name} with no device.`)
        + (sharedPhoneWith ? ` The mobile number is shared with ${sharedPhoneWith}, accepted at the counter.` : ''),
      ipAddress: clientIp(req),
    }, tx);

    const intakeToken = body.phoneIntakeId && device
      ? await PhoneIntakeService.attach(tx, body.phoneIntakeId, dealerId, device)
      : undefined;
    if (body.draftId) await tx.saleDraft.update({where:{id:body.draftId},data:{completedAt:new Date(),deviceId:device?.id??null}});
    return { customer, device, plan, installments, contractId: contract?.id, contractStatus: contract?.status, intakeToken };
  });

  /**
   * The enrollment QR is issued after the registration commits.
   *
   * It opens a transaction of its own to retire any earlier token, and Prisma
   * has no nested interactive transactions. Issuing it second is also the right
   * order: a QR must never exist for a device the registration failed to write.
   */
  const enrollmentToken = result.intakeToken ?? (result.device && !result.device.noLock
    ? await EnrollmentService.generateToken({
        dealerId,
        deviceId: result.device.id,
        customerId: result.customer.id,
        qrType: body.qrType,
        actor: { userId: user.userId, userName: user.name, userRole: user.role },
      })
    : undefined);

  // The real QR, so the sale screen can show it straight away. It used to show
  // a QR-shaped icon there, which a phone's scanner reads as nothing at all.
  const qr = enrollmentToken ? await EnrollmentService.buildQrPayload(enrollmentToken) : undefined;

  res.status(201).json({
    success: true,
    qrImageDataUrl: qr?.imageDataUrl,
    qrProvisioningReady: qr?.provisioningReady,
    usb: enrollmentToken ? { token: enrollmentToken.token, serverUrl: config.dpc.serverUrl } : undefined,
    customer: sanitizeCustomer(result.customer, user.role, user.customerId),
    device: result.device ? sanitizeDevice(result.device, user.role) : undefined,
    plan: result.plan,
    installments: result.installments,
    // So the sale screen can take the signature there and then.
    contractId: result.contractId,
    contractStatus: result.contractStatus,
    enrollmentToken,
  });
}));

// ---------------------------------------------------------------------------
// PHOTO — taken at the counter; shown on the customer's page
// ---------------------------------------------------------------------------

/** The customer, after checking the caller is shop staff allowed to see them. */
async function customerForStaff(req: Request): Promise<Customer> {
  const customer = await repo.customers.findById(routeParam(req, 'id'));
  if (!customer) throw AppError.notFound('Customer');
  assertDealerAccess(req, customer.dealerId, 'customer');
  return customer;
}

customersRouter.get('/:id/photo', requireShopTeam, asyncHandler(async (req, res) => {
  const customer = await customerForStaff(req);
  const photo = await CustomerPhotoService.find(customer.id);
  if (!photo) throw AppError.notFound('Customer photo');
  // A photograph of a person: never kept by a shared cache.
  res.set('Cache-Control', 'private, no-store');
  res.json({ photo: photo.image, updatedAt: photo.updatedAt });
}));

const photoBodySchema = z.object({ photo: customerPhotoSchema });

customersRouter.put('/:id/photo', requireDealerStaff, validateBody(photoBodySchema), asyncHandler(async (req, res) => {
  const user = getAuthUser(req);
  const customer = await customerForStaff(req);
  const { photo } = req.body as z.infer<typeof photoBodySchema>;
  const replacing = await CustomerPhotoService.has(customer.id);

  await CustomerPhotoService.save({ customerId: customer.id, dealerId: customer.dealerId, image: photo });

  await AuditService.log({
    dealerId: customer.dealerId,
    userId: user.userId,
    actorName: user.name,
    actorRole: user.role,
    action: 'CUSTOMER_PHOTO_UPDATED',
    targetType: 'CUSTOMER',
    targetId: customer.id,
    details: `${user.name} ${replacing ? 'replaced' : 'added'} the photo of ${customer.name}.`,
    ipAddress: clientIp(req),
  });

  res.json({ success: true });
}));

customersRouter.delete('/:id/photo', requireDealerStaff, asyncHandler(async (req, res) => {
  const user = getAuthUser(req);
  const customer = await customerForStaff(req);
  if (!(await CustomerPhotoService.remove(customer.id))) throw AppError.notFound('Customer photo');

  await AuditService.log({
    dealerId: customer.dealerId,
    userId: user.userId,
    actorName: user.name,
    actorRole: user.role,
    action: 'CUSTOMER_PHOTO_REMOVED',
    targetType: 'CUSTOMER',
    targetId: customer.id,
    details: `${user.name} removed the photo of ${customer.name}.`,
    ipAddress: clientIp(req),
  });

  res.json({ success: true });
}));

// ---------------------------------------------------------------------------
// UPDATE / DEACTIVATE — neither existed before, so a typo was permanent
// ---------------------------------------------------------------------------

const updateSchema = z.object({
  name: z.string().trim().min(3).max(120).optional(),
  phone: pakistaniPhoneSchema.optional(),
  cnic: cnicSchema.optional(),
  address: z.string().trim().min(5).max(300).optional(),
  emergencyContactName: z.string().trim().min(3).max(120).optional(),
  emergencyContactPhone: pakistaniPhoneSchema.optional(),
  notes: z.string().trim().max(1000).optional(),
});

customersRouter.patch('/:id', requireDealerStaff, validateBody(updateSchema), asyncHandler(async (req, res) => {
  const user = getAuthUser(req);
  const customer = await repo.customers.findById(routeParam(req, 'id'));
  if (!customer) throw AppError.notFound('Customer');
  assertDealerAccess(req, customer.dealerId, 'customer');

  const body = req.body as z.infer<typeof updateSchema>;
  if (Object.keys(body).length === 0) throw AppError.badRequest('No changes were supplied.');

  // Changing CNIC or phone must not create a duplicate of another customer. What
  // is unchanged is not checked: a number shared on purpose must not block an edit.
  const newPhone = body.phone ? normalizePhone(body.phone) : customer.phone;
  const cnicChanged = !!body.cnic && !cnicForms(customer.cnic).includes(body.cnic);
  const phoneChanged = newPhone !== customer.phone;
  if (cnicChanged || phoneChanged) {
    const clash = await repo.customers.findDuplicate({
      dealerId: customer.dealerId,
      cnic: cnicChanged ? body.cnic! : '',
      phone: phoneChanged ? newPhone : '',
      excludeId: customer.id,
    });
    if (clash) {
      throw AppError.conflict(`Another customer (${clash.name}) already uses this CNIC or phone number.`);
    }
  }

  const updates: Partial<Customer> = { ...body };
  if (body.phone) updates.phone = normalizePhone(body.phone);
  if (body.emergencyContactPhone) updates.emergencyContactPhone = normalizePhone(body.emergencyContactPhone);

  const updated = await repo.customers.update(customer.id, updates);
  if (!updated) throw AppError.notFound('Customer');

  await AuditService.log({
    dealerId: customer.dealerId,
    userId: user.userId,
    actorName: user.name,
    actorRole: user.role,
    action: 'CUSTOMER_UPDATED',
    targetType: 'CUSTOMER',
    targetId: customer.id,
    details: `${user.name} updated ${customer.name}: ${Object.keys(body).join(', ')}.`,
    ipAddress: clientIp(req),
  });

  res.json(sanitizeCustomer(updated, user.role, user.customerId));
}));

/**
 * Deactivation, never deletion — payments, installments and audit entries all
 * reference the customer id. Blocked while money is still owed.
 */
customersRouter.delete('/:id', requireDealerAdmin, asyncHandler(async (req, res) => {
  const user = getAuthUser(req);
  const customer = await repo.customers.findById(routeParam(req, 'id'));
  if (!customer) throw AppError.notFound('Customer');
  assertDealerAccess(req, customer.dealerId, 'customer');

  const openPlans = await repo.installmentPlans.findOpenForCustomer(customer.id);
  if (openPlans.length > 0) {
    const owed = openPlans.reduce((s, p) => s + (p.remainingBalance || 0), 0);
    throw AppError.badRequest(
      `This customer still has ${openPlans.length} active financing plan(s) with Rs. ${owed.toLocaleString()} outstanding. ` +
        'Close or settle the plans before deactivating the customer.'
    );
  }

  await repo.customers.update(customer.id, { active: false });

  await AuditService.log({
    dealerId: customer.dealerId,
    userId: user.userId,
    actorName: user.name,
    actorRole: user.role,
    action: 'CUSTOMER_DEACTIVATED',
    targetType: 'CUSTOMER',
    targetId: customer.id,
    details: `${user.name} deactivated customer ${customer.name}.`,
    ipAddress: clientIp(req),
  });

  res.json({ success: true, message: `${customer.name} has been deactivated.` });
}));
