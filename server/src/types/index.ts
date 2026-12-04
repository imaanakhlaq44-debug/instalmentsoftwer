export type UserRole = 'SUPER_ADMIN' | 'DEALER_ADMIN' | 'DEALER_STAFF' | 'DEALER_VIEWER' | 'CUSTOMER';

export type DeviceStatus = 
  | 'PENDING'
  | 'ENROLLED'
  | 'ACTIVE'
  | 'OVERDUE'
  | 'LOCK_PENDING'
  | 'LOCKED'
  | 'UNLOCK_PENDING'
  | 'INACTIVE'
  | 'REMOVED';

export type InstallmentStatus = 
  | 'PENDING'
  | 'DUE_SOON'
  | 'DUE_TODAY'
  | 'OVERDUE'
  | 'PAID';

export type PlanStatus = 
  | 'CURRENT'
  | 'DUE_SOON'
  | 'DUE_TODAY'
  | 'OVERDUE'
  | 'COMPLETED'
  | 'CANCELLED';

export type PaymentMethod = 
  | 'CASH'
  | 'BANK_TRANSFER'
  | 'JAZZCASH'
  | 'EASYPAISA'
  | 'RAAST'
  | 'ONLINE';

export type PaymentStatus = 
  | 'PENDING'
  | 'VERIFIED'
  | 'FAILED'
  | 'REFUNDED';

export type QRType = 'STANDARD' | 'PRO' | 'LEGACY' | 'QC';

export type FrpStatus = 'ACTIVE' | 'LEGACY' | 'REFUSED' | 'NOT_CONFIGURED';

export type EnrollmentTokenStatus = 
  | 'WAITING'
  | 'SCANNED'
  | 'VERIFYING'
  | 'ENROLLED'
  | 'EXPIRED'
  | 'FAILED';

export interface Dealer {
  deletedAt?: string | null;
  id: string;
  name: string;
  code: string;
  ownerName: string;
  email: string;
  phone: string;
  city: string;
  address: string;
  active: boolean;
  createdAt: string;
  /** Locks asked for at sign-up and not yet paid for; null once a pack is issued. */
  requestedPackSize?: number | null;
}

export interface User {
  id: string;
  dealerId?: string;
  /** Set for CUSTOMER accounts — links the login to the customer record it may view. */
  customerId?: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  phone: string;
  active: boolean;
  lastLoginAt?: string;
  /** Consecutive failed login attempts; reset on success. */
  failedLoginAttempts?: number;
  /** ISO timestamp until which login is blocked after repeated failures. */
  lockedUntil?: string;
  /** Forces a password change on next login (e.g. after an admin reset). */
  mustChangePassword?: boolean;
  passwordChangedAt?: string;
  sessionVersion?: number;
  createdAt: string;
}

/** The authenticated principal decoded from a JWT and attached to every request. */
export interface AuthenticatedUser {
  sessionVersion?: number;
  userId: string;
  dealerId?: string;
  customerId?: string;
  role: UserRole;
  name: string;
  email: string;
}

export interface Customer {
  id: string;
  dealerId: string;
  name: string;
  phone: string;
  cnic: string; // e.g. "35202-*******-1" or full
  address: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  notes?: string;
  active: boolean;
  createdAt: string;
}

export interface Device {
  commandVersion?: number;
  id: string;
  dealerId: string;
  customerId: string;
  brand: string;
  model: string;
  imei: string;
  serialNumber: string;
  /** Set when the shop closed this registration so the IMEI could be sold again. */
  retiredAt?: string | null;
  color: string;
  ramStorage: string;
  purchasePrice: number;
  status: DeviceStatus;
  lastSeen: string;
  batteryLevel: number;
  isOnline: boolean;
  osVersion: string;
  securityPatch: string;
  lockReason?: string;
  lockMessage?: string;
  locationLat?: number;
  locationLng?: number;
  simCarrier?: string;
  wifiSsid?: string;
  /**
   * A lock/unlock command issued while the device was offline. It is applied
   * when the device next checks in, which is what LOCK_PENDING/UNLOCK_PENDING
   * actually mean.
   */
  pendingCommand?: 'LOCK' | 'UNLOCK';
  pendingCommandAt?: string;

  // --- DPC credentials -------------------------------------------------------
  /**
   * SHA-256 of the token the Device Policy Controller presents. The token
   * itself is shown once, when enrollment completes, and never stored.
   * Must never be serialised into an API response — see `sanitizeDevice`.
   */
  authTokenHash?: string;
  authTokenIssuedAt?: string;
  /** DPC build running on the handset. */
  dpcVersion?: string;
  /** Last successful DPC check-in, as distinct from any dashboard activity. */
  lastCheckInAt?: string;

  // --- The offline rule ------------------------------------------------------
  /**
   * The handset restricted itself because it could not reach the server for the
   * dealer's configured number of days. Deliberately not folded into `status`:
   * `LOCKED` means a lock this server issued and the phone confirmed, and this
   * means one the phone applied on its own authority while it could not ask.
   */
  offlineLockActive?: boolean;
  offlineLockSince?: string;
  locationRequestedAt?: string;
  locationRequestedBy?: string;
  locationAt?: string;
  locationAccuracy?: number;
  /**
   * Sold without a lock because the handset cannot run the DPC. Stays PENDING
   * for good: no QR, no lock spent, no lock command.
   */
  noLock?: boolean;
  /** This phone's own late-installment days, set after the sale. Null: the shop's. */
  stageSmsDays?: number | null;
  stageCallsDays?: number | null;
  stageAppsDays?: number | null;
  stageLockDays?: number | null;

  // --- Hardware identity & tamper detection ----------------------------------
  /** Primary hardware identifier reported by DPC (raw only for Dealer Admin / Super Admin). */
  reportedImei?: string;
  /** Masked reported hardware identifier computed during sanitization. */
  maskedReportedImei?: string;
  /** Dual-SIM identifiers reported by DPC (raw only for Dealer Admin / Super Admin). */
  reportedImeis?: string[];
  reportedSerial?: string;
  imeiVerifiedAt?: string;
  isDeviceOwner?: boolean;
  tamperFlags?: string[];
  tamperDetectedAt?: string;
  tamperReason?: string;
  integrityCheckedAt?: string;
  /** Serial pinned from the first post-enrollment report (raw only for privileged roles). */
  enrolledSerial?: string;

  // --- Hardware key attestation ----------------------------------------------
  /** Outstanding check-in challenge. Never leaves the server except to its handset. */
  attestationChallenge?: string;
  attestationChallengeAt?: string;
  /** VERIFIED | INVALID | UNTRUSTED_ROOT | REVOKED | CHALLENGE_MISMATCH | SOFTWARE_ONLY | UNAVAILABLE */
  attestationStatus?: string;
  attestationReason?: string;
  attestationCheckedAt?: string;
  /** Last time a VERIFIED attestation was received. */
  attestedAt?: string;
  attestationSecurityLevel?: string;
  /** Factory IMEIs from the secure chip (raw only for privileged roles). */
  attestedImeis?: string[];
  maskedAttestedImeis?: string[];
  attestedSerial?: string;
  attestedBrand?: string;
  attestedModel?: string;
  attestedBootLocked?: boolean;
  attestedBootState?: string;

  // --- Factory Reset Protection verification ---------------------------------
  /** ACTIVE | LEGACY | REFUSED | NOT_CONFIGURED */
  frpStatus?: FrpStatus;
  frpError?: string;
  frpVerifiedAt?: string;

  createdAt: string;
  updatedAt: string;
}

export interface EnrollmentToken {
  id: string;
  dealerId: string;
  deviceId?: string;
  customerId?: string;
  token: string;
  qrType: QRType;
  status: EnrollmentTokenStatus;
  expiresAt: string;
  createdAt: string;
}

export interface InstallmentPlan {
  id: string;
  dealerId: string;
  customerId: string;
  deviceId: string;
  totalAmount: number;
  downPayment: number;
  financedAmount: number;
  monthlyInstallment: number;
  totalInstallments: number;
  paidInstallments: number;
  remainingBalance: number;
  firstDueDate: string;
  gracePeriodDays: number;
  status: PlanStatus;
  /**
   * Money received beyond what was due — an overpayment is held here and
   * applied to the next installment instead of silently disappearing.
   */
  creditBalance?: number;
  /** Late fees charged across this plan that have not been paid yet. */
  outstandingLateFees?: number;
  closedAt?: string;
  closureReason?: string;
  createdAt: string;
}

export interface Installment {
  id: string;
  planId: string;
  dealerId: string;
  customerId: string;
  installmentNumber: number;
  amountDue: number;
  amountPaid: number;
  dueDate: string;
  graceDate: string;
  status: InstallmentStatus;
  paidAt?: string;
  /** Penalty accrued on this installment for being past its grace date. */
  lateFee?: number;
  lateFeePaid?: number;
  /** Set when a dealer forgives the penalty; keeps the reason for the audit trail. */
  lateFeeWaivedAt?: string;
  lateFeeWaivedBy?: string;
  lateFeeWaiverReason?: string;
  /** Last date the late-fee accrual job processed this row (prevents double charging). */
  lateFeeAccruedThrough?: string;
  createdAt: string;
}

export interface Payment {
  allocationJson?: string;
  id: string;
  dealerId: string;
  customerId: string;
  installmentId?: string;
  planId?: string;
  amount: number;
  paymentMethod: PaymentMethod;
  referenceNumber: string;
  notes?: string;
  status: PaymentStatus;
  verifiedBy?: string;
  verifiedAt?: string;
  /** Populated when a payment is reversed (bounced cheque, wrong entry, refund). */
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
  /** Set on the correcting entry, pointing back at the payment it reverses. */
  reversalOfPaymentId?: string;
  /** Portion of this payment that settled late fees rather than principal. */
  lateFeePortion?: number;
  receiptNumber?: string;
  recordedBy?: string;
  /**
   * Who put this payment into the system. A CUSTOMER payment is a claim until
   * somebody at the shop verifies it; a COUNTER one was seen by staff.
   */
  source?: 'COUNTER' | 'CUSTOMER' | 'GATEWAY';
  /** The customer's screenshot of the transfer, as a data URL. */
  proofImage?: string;
  createdAt: string;
}

export interface Transaction {
  id: string;
  dealerId: string;
  customerId: string;
  paymentId?: string;
  planId?: string;
  type:
    | 'DOWN_PAYMENT'
    | 'MONTHLY_INSTALLMENT'
    | 'LATE_FEE'
    | 'LATE_FEE_WAIVER'
    | 'REFUND'
    | 'REVERSAL'
    | 'ADVANCE_CREDIT'
    | 'EARLY_SETTLEMENT';
  amount: number;
  status: 'COMPLETED' | 'PENDING' | 'FAILED' | 'REVERSED';
  date: string;
  notes?: string;
}

export interface DeviceActionLog {
  id: string;
  deviceId: string;
  dealerId: string;
  userId: string;
  userName: string;
  action: 'LOCK' | 'UNLOCK' | 'REGISTER' | 'ENROLL' | 'REBOOT' | 'SEND_MESSAGE' | 'STATUS_CHANGE';
  oldStatus?: DeviceStatus;
  newStatus?: DeviceStatus;
  reason?: string;
  commandPayload?: string;
  deviceAck: boolean;
  ipAddress: string;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  dealerId?: string;
  userId: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  targetType: string;
  targetId: string;
  details: string;
  ipAddress: string;
  createdAt: string;
}

export type DeviceLicenseStatus = 'AVAILABLE' | 'CONSUMED' | 'VOID';

/** One purchase of locks. */
export interface LicensePack {
  id: string;
  dealerId: string;
  size: number;
  /** Rupees per lock at the moment of sale, not today's rate. */
  unitPrice: number;
  totalPrice: number;
  reference?: string | null;
  issuedById?: string | null;
  issuedByName: string;
  createdAt: string;
}

export type LockOrderStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

/** How a shop may pay the platform for locks. Cash is not on the list. */
export type LockOrderPaymentMethod = 'JAZZCASH' | 'EASYPAISA' | 'BANK_TRANSFER' | 'RAAST';

/** A shop's order for a pack of locks — see the model comment in schema.prisma. */
export interface LockOrder {
  id: string;
  dealerId: string;
  size: number;
  unitPrice: number;
  totalPrice: number;
  status: LockOrderStatus;
  paymentMethod: LockOrderPaymentMethod;
  transactionId: string;
  amountPaid: number;
  proofImage?: string | null;
  note?: string | null;
  submittedById: string;
  submittedByName: string;
  reviewedById?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  rejectionReason?: string | null;
  packId?: string | null;
  createdAt: string;
}

/** One platform-wide setting, edited by the super admin. */
export interface PlatformSetting {
  id: string;
  value: string;
  updatedById?: string | null;
  updatedByName?: string | null;
  updatedAt: string;
}

/**
 * One lock for one handset. Spent at enrolment onto a single IMEI, and never
 * returned — see the model comment in schema.prisma.
 */
export interface DeviceLicense {
  id: string;
  dealerId: string;
  packId: string;
  licenseKey: string;
  status: DeviceLicenseStatus;
  deviceId?: string | null;
  imei?: string | null;
  consumedAt?: string | null;
  createdAt: string;
}

export interface DevicePolicy {
  id: string;
  dealerId: string;
  gracePeriodDays: number;
  autoLockEnabled: boolean;
  /** SMS, calls, apps, then a full lock: by days late (terms v1.5+), or by installments missed. */
  stagedRestrictionsEnabled?: boolean;
  /** Days late at which each stage begins (terms v1.5+). Defaults 3, 7, 15, 20. */
  stageSmsDays?: number;
  stageCallsDays?: number;
  stageAppsDays?: number;
  stageLockDays?: number;
  locationOnRecoveryEnabled?: boolean;
  autoUnlockEnabled: boolean;
  lockWarningDays: number;
  /**
   * How many days a handset may go without reaching the server before it
   * restricts itself. 0 turns the rule off. Enforced on the phone, because a
   * phone that is off the network is exactly what the server cannot act on.
   */
  offlineLockAfterDays?: number;
  /**
   * Google account ids (numeric, not emails) that may re-activate a handset
   * after a recovery-mode factory reset. Pushed to phones as Factory Reset
   * Protection while money is still owed on them.
   */
  frpAccountIds?: string[];
  customerReminderEnabled: boolean;
  /** Which way this shop's SMS go out. Absent means the paired phone. */
  smsChannel?: SmsChannel;
  /** Language of the click-to-WhatsApp messages this shop sends. */
  whatsappLanguage?: 'UR' | 'ROMAN_UR' | 'EN';
  /** Where automatic reminders are queued. */
  reminderChannel?: 'SMS' | 'WHATSAPP';
  emergencyCallsAllowed: boolean;
  paymentMethodsOnLock: string[];

  // --- Late fee policy -----------------------------------------------------
  lateFeeEnabled?: boolean;
  /** 'FIXED' = flat rupee amount, 'PERCENTAGE' = share of the installment. */
  lateFeeType?: 'FIXED' | 'PERCENTAGE';
  lateFeeAmount?: number;
  /** 'ONE_TIME' charges once; 'DAILY' accrues per day past the grace date. */
  lateFeeFrequency?: 'ONE_TIME' | 'DAILY';
  /** Upper bound so a long-overdue account cannot accrue an unpayable penalty. */
  lateFeeMaxPerInstallment?: number;

  createdAt: string;
  updatedAt: string;
}

/**
 * How a dealership's SMS leave: its own paired phone, the platform's
 * aggregator account, or the aggregator with the phone as a fallback.
 */
export type SmsChannel = 'PHONE' | 'AGGREGATOR' | 'AGGREGATOR_THEN_PHONE';

export interface Notification {
  id: string;
  dealerId: string;
  customerId?: string;
  deviceId?: string;
  type: 'PAYMENT_DUE' | 'PAYMENT_OVERDUE' | 'DEVICE_LOCKED' | 'DEVICE_UNLOCKED' | 'DEVICE_OFFLINE' | 'ENROLLMENT_SUCCESS' | 'SECURITY_ALERT';
  channel: 'IN_APP' | 'SMS' | 'EMAIL' | 'PUSH' | 'WHATSAPP';
  title: string;
  message: string;
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED';
  sentAt?: string;
  createdAt: string;
  /** Held by the relay currently trying to send this message. */
  leaseUntil?: string;
  attempts?: number;
  failureReason?: string;
  /** What actually sent it: the paired phone or the aggregator. Set only on SENT. */
  sentVia?: 'PHONE' | 'AGGREGATOR';
  /** The gateway's own reference for an accepted message, when it gives one. */
  providerMessageId?: string;
  /** Tries made through the aggregator; `attempts` counts the phone's. */
  aggregatorAttempts?: number;
  /** Backoff: the aggregator leaves the message alone until this time. */
  nextAttemptAt?: string;
  /** Set when the aggregator gave the message up to the paired phone. */
  phoneFallbackAt?: string;
}

/**
 * The customer's recorded consent to the terms and to the device restriction.
 *
 * `snapshot` is JSON — the facts the document was rendered from, frozen at
 * signing — and `documentHash` covers it together with `termsVersion`.
 */
export interface Contract {
  id: string;
  dealerId: string;
  customerId: string;
  deviceId: string;
  planId: string;
  termsVersion: string;
  snapshot: string;
  status: 'DRAFT' | 'SIGNED' | 'VOID';
  signedAt?: string;
  signerName?: string;
  signatureImage?: string;
  signedIp?: string;
  documentHash?: string;
  voidedAt?: string;
  voidReason?: string;
  createdAt: string;
}

/**
 * A phone paired to a dealership to send its SMS.
 *
 * The token is shown once, at pairing, and only its hash is stored — the same
 * arrangement the DPC uses, for the same reason.
 */
export interface SmsRelay {
  id: string;
  dealerId: string;
  name: string;
  tokenHash: string;
  lastSeenAt?: string;
  sentCount: number;
  failedCount: number;
  revokedAt?: string;
  createdAt: string;
}

export interface NotificationTemplate {
  id: string;
  name: string;
  triggerEvent: string;
  channel: string;
  subjectTemplate: string;
  bodyTemplate: string;
}

// ---------------------------------------------------------------------------
// Handset compatibility tests
// ---------------------------------------------------------------------------

/** The checklist, in the order a tester walks it at the counter. */
export const HANDSET_TEST_STEPS = [
  'QR_PROVISIONING',
  'ENROL',
  'LOCK',
  'UNLOCK',
  'LOCK_AFTER_REBOOT',
  'STAGED_RESTRICTIONS',
  'OFFLINE_SELF_LOCK',
  'FACTORY_RESET_PROTECTION',
  'RE_ENROL',
] as const;

export type HandsetTestStepKey = (typeof HANDSET_TEST_STEPS)[number];
export type HandsetTestStepResult = 'PASS' | 'FAIL' | 'NOT_TESTED';
export type HandsetTestOverall = 'PASS' | 'FAIL' | 'PARTIAL' | 'NOT_TESTED';

export interface HandsetTestStep {
  result: HandsetTestStepResult;
  notes?: string;
}

export type HandsetTestSteps = Record<HandsetTestStepKey, HandsetTestStep>;

/** One real phone put through the lock app's checklist. */
export interface HandsetTest {
  id: string;
  /** Absent for a test the platform ran itself. */
  dealerId?: string;
  brand: string;
  model: string;
  androidVersion: string;
  oemBuild?: string;
  dpcVersion: string;
  steps: HandsetTestSteps;
  overallResult: HandsetTestOverall;
  notes?: string;
  testedById?: string;
  testedByName: string;
  testedAt: string;
  published: boolean;
  publishedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where a hosted-checkout attempt stands.
 *
 * Only PAID is final. FAILED means the gateway said "not paid" the last time it
 * spoke; REVIEW means the gateway confirmed money but it could not be applied
 * safely, and a person has to look.
 */
export type GatewayCheckoutStatus = 'CREATED' | 'FAILED' | 'PAID' | 'REVIEW';

/** One "Pay now" attempt at a payment gateway. Holds no secrets. */
export interface GatewayCheckout {
  id: string;
  dealerId: string;
  customerId: string;
  planId: string;
  /** The gateway, e.g. `JAZZCASH`. */
  provider: string;
  /** Our reference, sent to the gateway and echoed back in its callback. */
  reference: string;
  /** The public merchant identifier the checkout was signed for. */
  merchantId: string;
  /** Whole rupees. */
  amount: number;
  status: GatewayCheckoutStatus;
  paymentId?: string;
  providerTxnId?: string;
  responseCode?: string;
  responseMessage?: string;
  createdAt: string;
  expiresAt: string;
  completedAt?: string;
}
