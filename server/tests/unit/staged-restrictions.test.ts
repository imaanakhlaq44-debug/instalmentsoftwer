import { describe, it, expect } from 'vitest';

import { dayStage, legacyLevel, levelForOverdue, overdueCount, stageDaysInOrder, stageForDays, stagedFullLockDue } from '../../src/services/StagedRestrictions.js';
import { renderClauses, termsDiscloseDayStages, termsDiscloseStagedRestrictions, ContractSnapshot } from '../../src/services/contractTerms.js';

type Inst = { status: string; installmentNumber: number };
const plan = (statuses: string[]): Inst[] => statuses.map((status, i) => ({ status, installmentNumber: i + 1 }));

describe('staged restriction levels', () => {
  it('maps missed installments to a level', () => {
    expect(levelForOverdue(0)).toBe(0);
    expect(levelForOverdue(1)).toBe(1);
    expect(levelForOverdue(2)).toBe(2);
    expect(levelForOverdue(5)).toBe(2);
  });

  it('counts only installments past grace', () => {
    expect(overdueCount(plan(['PAID', 'OVERDUE', 'DUE_TODAY', 'PENDING']) as never)).toBe(1);
  });

  it('locks fully at the third missed installment', () => {
    expect(stagedFullLockDue(plan(['OVERDUE', 'OVERDUE', 'PENDING', 'PENDING', 'PENDING', 'PENDING']) as never)).toBe(false);
    expect(stagedFullLockDue(plan(['OVERDUE', 'OVERDUE', 'OVERDUE', 'PENDING', 'PENDING', 'PENDING']) as never)).toBe(true);
  });

  it('locks fully when the final installment is missed, however short the plan', () => {
    expect(stagedFullLockDue(plan(['PAID', 'OVERDUE']) as never)).toBe(true);
    expect(stagedFullLockDue(plan(['OVERDUE', 'PENDING']) as never)).toBe(false);
  });
});

describe('the contract describes the stages', () => {
  const snapshot = {
    dealer: { name: 'Al Madina Mobiles', code: 'AMM', phone: '0300-1234567', address: 'Blue Area', city: 'Islamabad' },
    customer: { name: 'Buyer', cnic: '35201-1234567-3', phone: '0300-7654321', address: 'Lahore' },
    device: { brand: 'Infinix', model: 'Hot 40', imei: '356938035643809' },
    plan: { totalAmount: 60000, downPayment: 12000, financedAmount: 48000, monthlyInstallment: 8000, totalInstallments: 6, firstDueDate: '2026-12-05', gracePeriodDays: 3 },
    lateFee: { enabled: false, type: 'FIXED', amount: 0, frequency: 'ONE_TIME' },
    offlineLock: { enabled: true, afterDays: 3 },
    stagedRestrictions: { enabled: true },
    schedule: [],
    preparedAt: '2026-11-06',
  } as ContractSnapshot;

  const clause4 = (version: string, s = snapshot) => renderClauses(s, version).find((c) => c.heading.startsWith('4.'))!;

  it('is disclosed from terms v1.2', () => {
    expect(termsDiscloseStagedRestrictions('1.1')).toBe(false);
    expect(termsDiscloseStagedRestrictions('1.2')).toBe(true);
    expect(termsDiscloseStagedRestrictions('2.0')).toBe(true);
  });

  it('prints each stage in both languages under v1.2', () => {
    const c = clause4('1.2');
    expect(c.body).toMatch(/outgoing calls or send SMS/);
    expect(c.body).toMatch(/WhatsApp, Facebook, TikTok and YouTube/);
    expect(c.body).toMatch(/emergency calls keep working/);
    expect(c.bodyUr).toMatch(/مرحلہ وار/);
    // The offline rule from v1.1 is still there.
    expect(c.body).toMatch(/3 days in a row/);
  });

  it('says nothing about stages under v1.1, or when they were off at signing', () => {
    expect(clause4('1.1').body).not.toMatch(/in stages/);
    expect(clause4('1.2', { ...snapshot, stagedRestrictions: { enabled: false } }).body).not.toMatch(/in stages/);
  });
});

describe('stages by days late', () => {
  const days = { sms: 3, calls: 7, apps: 15, lock: 20 };
  const inst = (dueDate: string, extra: Record<string, unknown> = {}) => ({
    status: 'OVERDUE', dueDate, graceDate: shift(dueDate, 3), amountDue: 8000, amountPaid: 0, lateFee: 0, lateFeePaid: 0, ...extra,
  });
  function shift(date: string, by: number) {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + by);
    return d.toISOString().slice(0, 10);
  }

  it('maps days late to each stage', () => {
    expect(stageForDays(2, days)).toBe(0);
    expect(stageForDays(3, days)).toBe(1);
    expect(stageForDays(7, days)).toBe(2);
    expect(stageForDays(15, days)).toBe(3);
    expect(stageForDays(20, days)).toBe(4);
    expect(stageForDays(400, days)).toBe(4);
  });

  it('takes the worst installment, and ignores paid ones', () => {
    const rows = [inst('2026-11-01', { status: 'PAID', amountPaid: 8000 }), inst('2026-11-20'), inst('2026-11-28')];
    expect(dayStage(rows as never, '2026-12-04', days, 3)).toBe(2);
  });

  it('does nothing inside the grace period', () => {
    expect(dayStage([inst('2026-12-01', { status: 'DUE_TODAY' })] as never, '2026-12-04', days, 3)).toBe(0);
  });

  it('holds a mostly paid installment one stage back', () => {
    expect(dayStage([inst('2026-11-26', { amountPaid: 4000 })] as never, '2026-12-04', days, 3)).toBe(1);
    expect(dayStage([inst('2026-11-26', { amountPaid: 3999 })] as never, '2026-12-04', days, 3)).toBe(2);
  });

  it('gives old handsets a level that is never stricter', () => {
    expect([0, 1, 2, 3, 4].map(legacyLevel)).toEqual([0, 0, 1, 2, 2]);
  });

  it('requires each step after the last', () => {
    expect(stageDaysInOrder(days)).toBe(true);
    expect(stageDaysInOrder({ sms: 7, calls: 7, apps: 15, lock: 20 })).toBe(false);
    expect(stageDaysInOrder({ sms: 3, calls: 7, apps: 15, lock: 91 })).toBe(false);
    expect(stageDaysInOrder({ sms: 0, calls: 7, apps: 15, lock: 20 })).toBe(false);
  });
});

describe('the v1.5 contract prints the day schedule', () => {
  const base = {
    dealer: { name: 'Al Madina Mobiles', code: 'AMM', phone: '0300-1234567', address: 'Blue Area', city: 'Islamabad' },
    customer: { name: 'Buyer', cnic: '35201-1234567-3', phone: '0300-7654321', address: 'Lahore' },
    device: { brand: 'Infinix', model: 'Hot 40', imei: '356938035643809' },
    plan: { totalAmount: 60000, downPayment: 12000, financedAmount: 48000, monthlyInstallment: 8000, totalInstallments: 6, firstDueDate: '2026-12-05', gracePeriodDays: 3 },
    lateFee: { enabled: false, type: 'FIXED', amount: 0, frequency: 'ONE_TIME' },
    stagedRestrictions: { enabled: true, days: { sms: 3, calls: 7, apps: 15, lock: 20 } },
    schedule: [],
    preparedAt: '2026-12-04',
  } as ContractSnapshot;
  const clause4 = (version: string, s = base) => renderClauses(s, version).find((c) => c.heading.startsWith('4.'))!;

  it('states every day count in both languages', () => {
    const c = clause4('1.5');
    expect(termsDiscloseDayStages('1.5')).toBe(true);
    expect(termsDiscloseDayStages('1.4')).toBe(false);
    expect(c.body).toMatch(/3 days late, the handset cannot send SMS/);
    expect(c.body).toMatch(/7 days late, it also cannot make outgoing calls/);
    expect(c.body).toMatch(/15 days late/);
    expect(c.body).toMatch(/20 days late, the handset is restricted/);
    expect(c.body).toMatch(/day before each stage/);
    expect(c.body).not.toMatch(/With two/);
    expect(c.bodyUr).toMatch(/مرحلہ وار/);
  });

  it('keeps the installment-count wording for v1.4', () => {
    expect(clause4('1.4').body).toMatch(/With two/);
    expect(clause4('1.4').body).not.toMatch(/days late/);
  });
});
