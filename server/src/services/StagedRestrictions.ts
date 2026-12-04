import { ContractService } from './ContractService.js';
import {
  ContractSnapshot, StageDays, termsDiscloseDayStages, termsDiscloseStagedRestrictions,
} from './contractTerms.js';
import {
  amountOutstanding, daysBetween, DEFAULT_STAGE_DAYS, policyStageDays, toBusinessDate,
} from './InstallmentMath.js';
import { prisma } from '../db/prisma.js';
import { deviceCommandSignal } from './DeviceCommandSignal.js';
import { Contract, Device, DevicePolicy, Installment } from '../types/index.js';

/**
 * Staged restrictions: a lighter touch before a full lock.
 *
 * There are two schedules, and which one applies depends on the agreement the
 * customer signed — never on the dealer's settings alone:
 *
 * **By days late** (terms v1.5+). Shops found a month per step far too slow,
 * so each step now follows the number of days the oldest unpaid installment is
 * late, counted from its due date:
 *
 *   stage 0  nothing
 *   stage 1  SMS off                        (default: 3 days late)
 *   stage 2  + outgoing calls off           (default: 7 days late)
 *   stage 3  + social and video apps off    (default: 15 days late)
 *   stage 4  full lock                      (default: 20 days late)
 *
 * The day counts are the shop's setting, frozen into each contract at signing.
 * Nothing applies inside the grace period. An installment more than half paid
 * is held one stage back, so a customer making a real effort is not treated
 * like one who paid nothing.
 *
 * **By installments missed** (terms v1.2–v1.4). One installment past grace
 * turned calls and SMS off, two added the apps, three (or the final one)
 * locked the phone. Customers who signed under those terms stay on them.
 *
 * Android gives a device-owner app no way to switch off a single SIM slot, so
 * "SIM band" is done with the restrictions the platform does allow, every one of
 * which leaves emergency calls and incoming calls working.
 *
 * As with every restriction here, the server decides and the phone obeys.
 */

/** Apps suspended at stage 3. Only those actually installed are touched. */
export const RESTRICTED_APPS: readonly string[] = [
  'com.whatsapp',
  'com.whatsapp.w4b',
  'com.facebook.katana',
  'com.facebook.lite',
  'com.facebook.orca',
  'com.instagram.android',
  'com.zhiliaoapp.musically',
  'com.ss.android.ugc.trill',
  'com.google.android.youtube',
  'com.snapchat.android',
  'com.imo.android.imoim',
  'org.telegram.messenger',
];

export type Stage = 0 | 1 | 2 | 3 | 4;

export const STAGE = { NONE: 0, SMS: 1, CALLS: 2, APPS: 3, LOCK: 4 } as const;

export { DEFAULT_STAGE_DAYS, policyStageDays };

/** Longest any single step may be set to. */
export const MAX_STAGE_DAYS = 90;

/** Each step must come strictly after the one before it. */
export function stageDaysInOrder(days: StageDays): boolean {
  return days.sms >= 1 && days.sms < days.calls && days.calls < days.apps && days.apps < days.lock && days.lock <= MAX_STAGE_DAYS;
}

// ---------------------------------------------------------------------------
// By installments missed (terms v1.2–v1.4)
// ---------------------------------------------------------------------------

/** How many installments past grace before the phone is fully locked. */
export const FULL_LOCK_AT = 3;

/** Overdue installments counted the way the engine marks them. */
export function overdueCount(installments: Pick<Installment, 'status'>[]): number {
  return installments.filter((i) => i.status === 'OVERDUE').length;
}

/**
 * Whether the plan has reached a full lock under the count schedule: three
 * installments past grace, or the final installment past grace (a plan of two
 * would otherwise never reach three).
 */
export function stagedFullLockDue(
  installments: Pick<Installment, 'status' | 'installmentNumber'>[]
): boolean {
  const overdue = installments.filter((i) => i.status === 'OVERDUE');
  if (overdue.length >= FULL_LOCK_AT) return true;
  const last = Math.max(0, ...installments.map((i) => i.installmentNumber));
  return overdue.some((i) => i.installmentNumber === last);
}

/** The v1.2 level from the overdue count: 0, 1 (calls and SMS) or 2 (also apps). */
export function levelForOverdue(count: number): 0 | 1 | 2 {
  if (count <= 0) return 0;
  return count === 1 ? 1 : 2;
}

/** The count schedule on the stage scale. Its first step was calls and SMS together. */
function countStage(installments: Pick<Installment, 'status' | 'installmentNumber'>[]): Stage {
  if (stagedFullLockDue(installments)) return STAGE.LOCK;
  const level = levelForOverdue(overdueCount(installments));
  return level === 0 ? STAGE.NONE : level === 1 ? STAGE.CALLS : STAGE.APPS;
}

// ---------------------------------------------------------------------------
// By days late (terms v1.5+)
// ---------------------------------------------------------------------------

type StageInstallment = Pick<
  Installment,
  'status' | 'dueDate' | 'graceDate' | 'amountDue' | 'amountPaid' | 'lateFee' | 'lateFeePaid'
>;

/** The stage a number of days late reaches, before any allowance for part payment. */
export function stageForDays(daysLate: number, days: StageDays): Stage {
  if (daysLate >= days.lock) return STAGE.LOCK;
  if (daysLate >= days.apps) return STAGE.APPS;
  if (daysLate >= days.calls) return STAGE.CALLS;
  if (daysLate >= days.sms) return STAGE.SMS;
  return STAGE.NONE;
}

/**
 * How late one installment is for the purpose of the stages, or null when it
 * does not count at all (paid, or still inside its grace period).
 *
 * Counted from the due date. When the shop has pushed the grace date out by
 * hand, the count starts again from the new date less the usual grace, so an
 * extension is followed by the first stage rather than straight by a lock.
 */
export function daysLateForStages(inst: StageInstallment, asOf: string, gracePeriodDays: number): number | null {
  if (inst.status === 'PAID') return null;
  if (amountOutstanding(inst as Installment) <= 0) return null;
  const pastGrace = inst.status === 'OVERDUE' || inst.graceDate < asOf;
  if (!pastGrace) return null;

  const shifted = shiftDate(inst.graceDate, -Math.max(0, gracePeriodDays));
  const anchor = shifted > inst.dueDate ? shifted : inst.dueDate;
  return Math.max(0, daysBetween(anchor, asOf));
}

/** More than half of the installment itself paid: held one stage back. */
export function mostlyPaid(inst: Pick<Installment, 'amountDue' | 'amountPaid'>): boolean {
  return inst.amountDue > 0 && inst.amountPaid * 2 >= inst.amountDue;
}

/** The stage a plan has reached on `asOf`: the worst of its installments. */
export function dayStage(
  installments: StageInstallment[],
  asOf: string,
  days: StageDays,
  gracePeriodDays: number
): Stage {
  let worst: Stage = STAGE.NONE;
  for (const inst of installments) {
    const late = daysLateForStages(inst, asOf, gracePeriodDays);
    if (late === null) continue;
    let stage = stageForDays(late, days);
    if (stage > STAGE.NONE && mostlyPaid(inst)) stage = (stage - 1) as Stage;
    if (stage > worst) worst = stage;
  }
  return worst;
}

function shiftDate(date: string, byDays: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + byDays);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Which schedule a handset is on
// ---------------------------------------------------------------------------

export type StageSchedule =
  | { mode: 'DAYS'; days: StageDays }
  | { mode: 'COUNT' };

/**
 * The schedule this customer agreed to, or null when their agreement does not
 * describe staged restrictions (or had them off at signing).
 *
 * For the day schedule, each step is the later of what was signed and what
 * the shop has set now — this phone's own days when the shop set some after
 * the sale, otherwise the shop's setting. A shop may become more lenient after
 * signing, never stricter than the customer agreed.
 */
export function signedSchedule(
  contract: Contract,
  policy: Partial<DevicePolicy>,
  device?: Partial<Device>
): StageSchedule | null {
  if (!termsDiscloseStagedRestrictions(contract.termsVersion)) return null;
  const signed = signedStages(contract);
  if (!signed?.enabled) return null;
  if (!termsDiscloseDayStages(contract.termsVersion) || !signed.days) return { mode: 'COUNT' };

  const live = (device && phoneStageDays(device)) ?? policyStageDays(policy);
  const days: StageDays = {
    sms: Math.max(signed.days.sms, live.sms),
    calls: Math.max(signed.days.calls, live.calls),
    apps: Math.max(signed.days.apps, live.apps),
    lock: Math.max(signed.days.lock, live.lock),
  };
  return { mode: 'DAYS', days };
}

/** This phone's own days, set after the sale, or null when it follows the shop. */
export function phoneStageDays(device: Partial<Device>): StageDays | null {
  const { stageSmsDays: sms, stageCallsDays: calls, stageAppsDays: apps, stageLockDays: lock } = device;
  if (sms == null || calls == null || apps == null || lock == null) return null;
  return { sms, calls, apps, lock };
}

/** The day counts the customer signed, when their agreement has them. */
export function signedStageDays(contract: Contract): StageDays | null {
  if (!termsDiscloseDayStages(contract.termsVersion)) return null;
  const signed = signedStages(contract);
  return signed?.enabled && signed.days ? signed.days : null;
}

function signedStages(contract: Contract): ContractSnapshot['stagedRestrictions'] {
  try {
    return (JSON.parse(contract.snapshot) as ContractSnapshot).stagedRestrictions;
  } catch {
    return undefined;
  }
}

export interface StageEvaluation {
  stage: Stage;
  /** The stage tomorrow, so the customer can be warned the day before. */
  tomorrow: Stage;
  schedule: StageSchedule | null;
}

/**
 * Where this handset stands today and tomorrow. Stage 0 unless the dealer has
 * staged restrictions and automatic enforcement on and the customer signed an
 * agreement that describes them.
 */
export async function evaluateStage(
  device: Device,
  policy: DevicePolicy,
  installments: (StageInstallment & Pick<Installment, 'installmentNumber'>)[],
  today: string = toBusinessDate(new Date())
): Promise<StageEvaluation> {
  const none: StageEvaluation = { stage: STAGE.NONE, tomorrow: STAGE.NONE, schedule: null };
  if (!policy.stagedRestrictionsEnabled || !policy.autoLockEnabled) return none;

  const consent = await ContractService.consentForDevice(device.id);
  if (!consent.allowed || !consent.contract) return none;
  const schedule = signedSchedule(consent.contract, policy, device);
  if (!schedule) return none;

  if (schedule.mode === 'COUNT') {
    const stage = countStage(installments);
    return { stage, tomorrow: stage, schedule };
  }

  const grace = policy.gracePeriodDays ?? 0;
  return {
    stage: dayStage(installments, today, schedule.days, grace),
    tomorrow: dayStage(installments, shiftDate(today, 1), schedule.days, grace),
    schedule,
  };
}

/**
 * What the handset itself applies: stages 1–3. A full lock is the separate
 * lock mechanism, so stage 4 here means "everything short of the lock" while
 * the lock command is on its way.
 */
export async function restrictionStageFor(
  device: Device,
  policy: DevicePolicy,
  installments: (StageInstallment & Pick<Installment, 'installmentNumber'>)[]
): Promise<0 | 1 | 2 | 3> {
  const { stage } = await evaluateStage(device, policy, installments);
  return Math.min(stage, STAGE.APPS) as 0 | 1 | 2 | 3;
}

/**
 * The v1.2 `restrictionLevel` for handsets running an older app, which knows
 * only 0, 1 (calls and SMS together) and 2 (also apps). SMS alone has no
 * equivalent there, so such a phone is left unrestricted until calls go too:
 * an old phone may be a little lenient, never stricter than the schedule.
 */
export function legacyLevel(stage: number): 0 | 1 | 2 {
  if (stage >= STAGE.APPS) return 2;
  if (stage >= STAGE.CALLS) return 1;
  return 0;
}

/**
 * Whether the engine should fully lock this handset now.
 *
 * Staged restrictions off: the first installment past grace, as always.
 * Day schedule: the lock step. Anything else (count schedule, or an agreement
 * that never described stages): three missed, or the final one, as before.
 */
export async function fullLockDue(
  device: Device,
  policy: DevicePolicy,
  installments: (StageInstallment & Pick<Installment, 'installmentNumber'>)[],
  today: string = toBusinessDate(new Date())
): Promise<boolean> {
  if (!policy.stagedRestrictionsEnabled) return installments.some((i) => i.status === 'OVERDUE');

  const consent = await ContractService.consentForDevice(device.id);
  const schedule = consent.allowed && consent.contract ? signedSchedule(consent.contract, policy, device) : null;
  if (schedule?.mode === 'DAYS') {
    return dayStage(installments, today, schedule.days, policy.gracePeriodDays ?? 0) >= STAGE.LOCK;
  }
  return stagedFullLockDue(installments);
}

/**
 * Has the handset check in again straight away, so a payment lifts its
 * restrictions in seconds rather than at its next scheduled check-in.
 */
export async function wakeHandset(deviceId: string): Promise<void> {
  try {
    await prisma.device.update({ where: { id: deviceId }, data: { commandVersion: { increment: 1 } } });
  } catch (err) {
    console.error(`[stages] Could not wake device ${deviceId}:`, err);
    return;
  }
  deviceCommandSignal.notify(deviceId);
}

/** Customer-facing wording for the warning sent the day before a stage begins. */
export function stageWarning(stage: Stage, amount: number, dealerPhone?: string): string | null {
  const what: Record<number, string> = {
    [STAGE.SMS]: 'sending SMS will be turned off on your phone',
    [STAGE.CALLS]: 'outgoing calls will be turned off on your phone',
    [STAGE.APPS]: 'WhatsApp, Facebook, TikTok, YouTube and similar apps will be paused on your phone',
    [STAGE.LOCK]: 'your phone will be locked',
  };
  if (!what[stage]) return null;
  return (
    `Tomorrow ${what[stage]} because your installment of Rs. ${Math.round(amount).toLocaleString()} is unpaid. ` +
    `Pay today to avoid this` +
    (dealerPhone ? `, or call the shop on ${dealerPhone}.` : '.') +
    ` Incoming and emergency calls keep working.`
  );
}
