import { repo } from '../db/repositories/index.js';
import { AppError } from '../utils/AppError.js';
import { Device, DevicePolicy, UserRole } from '../types/index.js';
import { ContractService } from './ContractService.js';
import { AuditService } from './AuditService.js';
import { deviceManagementService } from './DeviceManagementService.js';
import { DEFAULT_POLICY } from './InstallmentMath.js';
import { StageDays } from './contractTerms.js';
import {
  fullLockDue, MAX_STAGE_DAYS, phoneStageDays, policyStageDays, signedSchedule, signedStageDays,
  stageDaysInOrder, wakeHandset,
} from './StagedRestrictions.js';

/**
 * One phone's late-installment days, changed after the sale.
 *
 * The rule, in one line: **more days at any time, never fewer than signed.**
 *
 * The customer signed a contract that names the day each step starts. Giving
 * them longer is a kindness the shop may offer whenever it likes, and it
 * reaches the phone at its next check-in (sooner: the handset is woken). Fewer
 * days would restrict the customer earlier than they agreed to, which needs a
 * new agreement, so it is refused here rather than silently ignored.
 */

export interface PhoneStageDaysView {
  applies: boolean;
  reason: string | null;
  shopEnabled: boolean;
  signed: StageDays | null;
  shop: StageDays;
  phone: StageDays | null;
  effective: StageDays | null;
}

const STEP_NAMES: Record<keyof StageDays, string> = {
  sms: 'SMS off',
  calls: 'outgoing calls off',
  apps: 'apps off',
  lock: 'full lock',
};

const describe = (d: StageDays) => `SMS ${d.sms}, calls ${d.calls}, apps ${d.apps}, lock ${d.lock}`;

async function policyFor(dealerId: string): Promise<DevicePolicy> {
  return ((await repo.devicePolicies.findByDealer(dealerId)) ?? { ...DEFAULT_POLICY, dealerId }) as DevicePolicy;
}

export async function phoneStageDaysView(device: Device): Promise<PhoneStageDaysView> {
  const policy = await policyFor(device.dealerId);
  const contract = await repo.contracts.findByDevice(device.id);
  const signed = contract ? signedStageDays(contract) : null;
  const schedule = contract ? signedSchedule(contract, policy, device) : null;

  let reason: string | null = null;
  if (!contract) {
    reason = 'No signed agreement covers this phone, so no steps apply.';
  } else if (!signed) {
    reason =
      schedule?.mode === 'COUNT'
        ? 'This customer signed the older agreement, which counts missed installments instead of days.'
        : 'Late-installment steps were off when this customer signed, so none apply to this phone.';
  }

  return {
    applies: !!signed,
    reason,
    shopEnabled: !!policy.stagedRestrictionsEnabled && !!policy.autoLockEnabled,
    signed,
    shop: policyStageDays(policy),
    phone: phoneStageDays(device),
    effective: schedule?.mode === 'DAYS' ? schedule.days : null,
  };
}

export async function setPhoneStageDays(params: {
  device: Device;
  days: StageDays | null;
  actor: { userId: string; name: string; role: UserRole; ipAddress?: string };
}): Promise<PhoneStageDaysView> {
  const { device, days, actor } = params;
  const before = await phoneStageDaysView(device);
  if (!before.applies || !before.signed) {
    throw AppError.conflict(before.reason ?? 'No day schedule applies to this phone.');
  }

  if (days) {
    if (!stageDaysInOrder(days) || days.lock > MAX_STAGE_DAYS) {
      throw AppError.unprocessable(
        `Each stage must start later than the one before it, and the lock within ${MAX_STAGE_DAYS} days.`
      );
    }
    const signed = before.signed;
    const tooSoon = (Object.keys(STEP_NAMES) as (keyof StageDays)[]).filter((k) => days[k] < signed[k]);
    if (tooSoon.length > 0) {
      throw AppError.unprocessable(
        'Fewer days than the customer signed for need a new agreement. Signed: ' +
          tooSoon.map((k) => `${STEP_NAMES[k]} at ${signed[k]} days`).join(', ') + '.'
      );
    }
  }

  const updated = await repo.devices.update(device.id, {
    stageSmsDays: days?.sms ?? null,
    stageCallsDays: days?.calls ?? null,
    stageAppsDays: days?.apps ?? null,
    stageLockDays: days?.lock ?? null,
    updatedAt: new Date().toISOString(),
  });
  if (!updated) throw AppError.notFound('Device');

  const after = await phoneStageDaysView(updated);
  const was = before.effective ? describe(before.effective) : 'none';
  const now = after.effective ? describe(after.effective) : 'none';
  await AuditService.log({
    dealerId: device.dealerId,
    userId: actor.userId,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'DEVICE_STAGE_DAYS_CHANGED',
    targetType: 'DEVICE',
    targetId: device.id,
    details: days
      ? `Late-installment days for ${device.brand} ${device.model} changed from ${was} to ${now}.`
      : `Late-installment days for ${device.brand} ${device.model} reset to the shop's settings (${now}).`,
    ipAddress: actor.ipAddress,
  });

  // The handset works its stage out afresh on every check-in; have it check in now.
  await wakeHandset(device.id);
  await liftLockIfNoLongerDue(updated, actor);
  return after;
}

/**
 * More days can take a phone back below the lock step. An automatic lock is
 * then lifted, as a payment would lift it; a lock a person put on stays.
 */
async function liftLockIfNoLongerDue(
  device: Device,
  actor: { userId: string; name: string; role: UserRole; ipAddress?: string }
): Promise<void> {
  const locked = device.status === 'LOCKED' || device.status === 'LOCK_PENDING';
  const automated = !!device.lockReason && /^(Automated enforcement:|Installment #.*overdue)/i.test(device.lockReason);
  if (!locked || !automated) return;

  const policy = await policyFor(device.dealerId);
  if (!policy.stagedRestrictionsEnabled) return;
  const plan = await repo.installmentPlans.findByDevice(device.id);
  if (!plan) return;
  const rows = await repo.installments.findByPlan(plan.id);
  if (await fullLockDue(device, policy, rows)) return;

  const consent = await ContractService.consentForDevice(device.id);
  if (!consent.allowed) return;

  try {
    await deviceManagementService.unlockDevice({
      deviceId: device.id,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      reason: 'Automatic unlock: the shop gave this phone more days before the full lock. Earlier steps still apply.',
      ipAddress: actor.ipAddress,
    });
  } catch (err) {
    console.error(`[stages] Could not lift the lock on ${device.id} after its days changed:`, err);
  }
}
