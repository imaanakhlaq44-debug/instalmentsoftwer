/**
 * The words the customer actually agrees to.
 *
 * This file is the substance of the feature. Everything else — the table, the
 * hash, the signature pad — exists to record that a specific person read a
 * specific version of this text and accepted it. So it is kept in source, under
 * a version number, and never edited in place: changing an existing version
 * would silently rewrite what people have already signed.
 *
 * **To change the terms, add a new version.** Contracts signed under an older
 * one keep rendering from it, which is the only way an old signature can still
 * mean anything.
 *
 * Both languages are shown side by side on the printed contract. In a Pakistani
 * shop the customer's language is usually Urdu and the system's is English;
 * presenting only one of them would make "the customer agreed" a technicality.
 */

/**
 * v1.1 adds the offline rule to clause 4: a handset that stops reporting in may
 * restrict itself. v1.0 said only that non-payment could lead to a restriction,
 * which does not describe a phone locking itself while it is out of signal, so
 * `termsDiscloseOfflineLock` refuses that version and contracts signed under it
 * keep rendering — and keep meaning — exactly what they said.
 */
export const CURRENT_TERMS_VERSION = '1.5';

/**
 * Whether the version somebody signed under actually tells them about the
 * offline rule. Asked by the DPC route before it will hand a handset a
 * non-zero offline limit.
 */
export function termsDiscloseOfflineLock(termsVersion: string): boolean {
  const [major = 0, minor = 0] = termsVersion.split('.').map((part) => Number(part) || 0);
  return major > 1 || (major === 1 && minor >= 1);
}

/**
 * v1.2 adds staged restrictions to clause 4: calls and SMS first, then social
 * and video apps, and a full lock only at the third missed installment (or the
 * last). Contracts signed under v1.1 or earlier never described the stages, so
 * a handset under one of them is never told to apply them.
 */
export function termsDiscloseStagedRestrictions(termsVersion: string): boolean {
  const [major = 0, minor = 0] = termsVersion.split('.').map((part) => Number(part) || 0);
  return major > 1 || (major === 1 && minor >= 2);
}

/**
 * v1.3 adds location for recovery to clause 4: while the handset is restricted
 * or an installment is overdue, the shop may ask it for its location once at a
 * time, the customer is told when it does, and it stops once the plan is paid.
 * Contracts signed under v1.2 or earlier never said so, and are never asked.
 */
export function termsDiscloseLocation(termsVersion: string): boolean {
  const [major = 0, minor = 0] = termsVersion.split('.').map((part) => Number(part) || 0);
  return major > 1 || (major === 1 && minor >= 3);
}

/**
 * v1.4 adds two things the handset app does that no earlier version told the
 * customer about:
 *
 *  - **Hardware checks.** On every contact the app reports the handset's IMEI
 *    and serial numbers and whether its system software has been modified, and
 *    a handset found tampered with may be restricted even though nothing is
 *    overdue. Earlier versions permit a restriction for non-payment only.
 *  - **Reset protection.** The phone cannot be factory-reset from Settings,
 *    and after a wipe by other means it will not set up again without the
 *    shop's account.
 *
 * It also stops clause 4 saying both "does not track the handset's location"
 * and, two paragraphs later, that the shop may ask for it (v1.3 printed both).
 *
 * Contracts signed under v1.3 or earlier never said any of this, so the server
 * neither keeps those signals, acts on them, nor hands out the shop's accounts
 * for such a handset. See `DisclosurePolicy.ts`.
 */
export function termsDiscloseIntegrityChecks(termsVersion: string): boolean {
  const [major = 0, minor = 0] = termsVersion.split('.').map((part) => Number(part) || 0);
  return major > 1 || (major === 1 && minor >= 4);
}

/**
 * v1.5 replaces the installment-count stages of v1.2 with stages by days late:
 * SMS, then outgoing calls, then social and video apps, then a full lock, each
 * after a stated number of days, all within the first month. The day counts
 * are printed from the snapshot, so each customer signs the exact schedule
 * that applies to them. Contracts signed under v1.2–v1.4 keep the count
 * schedule they agreed to.
 */
export function termsDiscloseDayStages(termsVersion: string): boolean {
  const [major = 0, minor = 0] = termsVersion.split('.').map((part) => Number(part) || 0);
  return major > 1 || (major === 1 && minor >= 5);
}

/** Days late at which each stage begins. Each strictly later than the last. */
export interface StageDays {
  sms: number;
  calls: number;
  apps: number;
  lock: number;
}

/** Factory-reset protection is disclosed by the same version, v1.4. */
export function termsDiscloseResetProtection(termsVersion: string): boolean {
  return termsDiscloseIntegrityChecks(termsVersion);
}

/** The facts the document is rendered from, frozen at signing. */
export interface ContractSnapshot {
  dealer: { name: string; code: string; phone: string; address: string; city: string };
  customer: { name: string; cnic: string; phone: string; address: string };
  device: { brand: string; model: string; imei: string; color?: string; ramStorage?: string };
  plan: {
    totalAmount: number;
    downPayment: number;
    financedAmount: number;
    monthlyInstallment: number;
    totalInstallments: number;
    firstDueDate: string;
    gracePeriodDays: number;
  };
  lateFee: {
    enabled: boolean;
    type: 'FIXED' | 'PERCENTAGE';
    amount: number;
    frequency: 'ONE_TIME' | 'DAILY';
    maxPerInstallment?: number;
  };
  /**
   * The offline rule as it stood when this was signed. Absent on snapshots
   * frozen before terms v1.1, which is why every reader treats it as optional
   * rather than defaulting it to something the customer never saw.
   */
  offlineLock?: { enabled: boolean; afterDays: number };
  /**
   * Staged restrictions as they stood at signing. Absent before terms v1.2.
   * `days` is the schedule by days late, printed from terms v1.5.
   */
  stagedRestrictions?: { enabled: boolean; days?: StageDays };
  /** Location for recovery as it stood at signing. Absent before terms v1.3. */
  locationOnRecovery?: { enabled: boolean };
  schedule: { installmentNumber: number; amountDue: number; dueDate: string }[];
  preparedAt: string;
}

export interface ContractClause {
  heading: string;
  headingUr: string;
  body: string;
  bodyUr: string;
}

const rs = (amount: number) => 'Rs. ' + Math.round(amount).toLocaleString('en-PK');

/**
 * The clauses, rendered against one customer's figures, under the version the
 * contract was signed with.
 *
 * Every number here is the real one from the plan. A contract that said
 * "as per the schedule" while the schedule lived only in a database would be
 * worth nothing to the person signing it.
 *
 * Newer versions are expressed as changes to the v1.0 text rather than as a
 * second copy of it. Two full copies of seven clauses would drift, and the
 * whole point of versioning is that what somebody signed cannot drift.
 */
export function renderClauses(
  snapshot: ContractSnapshot,
  termsVersion: string = CURRENT_TERMS_VERSION
): ContractClause[] {
  let clauses = clausesV1_0(snapshot);
  if (termsDiscloseOfflineLock(termsVersion)) clauses = withOfflineRule(clauses, snapshot);
  if (termsDiscloseDayStages(termsVersion) && snapshot.stagedRestrictions?.days) {
    clauses = withDayStages(clauses, snapshot);
  } else if (termsDiscloseStagedRestrictions(termsVersion)) {
    clauses = withStagedRestrictions(clauses, snapshot);
  }
  if (termsDiscloseLocation(termsVersion)) clauses = withLocationOnRecovery(clauses, snapshot);
  if (termsDiscloseIntegrityChecks(termsVersion)) clauses = withIntegrityAndResetProtection(clauses, snapshot);
  return clauses;
}

/** The v1.0 sentence that v1.3's location paragraph contradicts. */
const NO_LOCATION_EN = "does not track the handset's location";
const NO_LOCATION_UR = 'موبائل کی لوکیشن ٹریک نہیں کرتا';

/**
 * Clause 4, extended for terms v1.4: what the app reads about the handset
 * itself, the one restriction that does not depend on a missed payment, and
 * what stops the phone being reset out of the agreement.
 *
 * Unlike the offline rule, stages and location, none of this is a setting a
 * shop switches on per sale — the app does it on every managed handset — so
 * the paragraphs are printed on every v1.4 contract.
 */
function withIntegrityAndResetProtection(clauses: ContractClause[], snapshot: ContractSnapshot): ContractClause[] {
  const dealer = snapshot.dealer.name;
  const locationOn = snapshot.locationOnRecovery?.enabled === true;

  return clauses.map((clause) => {
    if (!clause.heading.startsWith('4.')) return clause;

    // Where location for recovery is part of this agreement, the flat denial
    // inherited from v1.0 is qualified rather than left to contradict it.
    const body = locationOn
      ? clause.body.replace(NO_LOCATION_EN, `${NO_LOCATION_EN} except as stated below in this clause`)
      : clause.body;
    const bodyUr = locationOn
      ? clause.bodyUr.replace(NO_LOCATION_UR, `${NO_LOCATION_UR} سوائے اس صورت کے جو اسی شق میں نیچے بیان ہے`)
      : clause.bodyUr;

    return {
      ...clause,
      body:
        `${body}\n\n` +
        `So that the handset securing this agreement cannot be swapped or altered, the software reads the ` +
        `handset's IMEI and serial numbers and checks whether its system software has been modified (for ` +
        `example rooted, or its bootloader unlocked). It reports this to ${dealer}'s system each time it makes ` +
        `contact, together with the battery level, Android version and mobile network name. If the handset is ` +
        `found to have been tampered with, or its IMEI or serial number no longer matches this agreement, it ` +
        `may be restricted even when the installments are up to date, until ${dealer} has inspected it.\n\n` +
        `While any amount is owed, the handset cannot be factory-reset from its settings, the management ` +
        `software cannot be removed, and USB debugging and installing apps from outside the app store are ` +
        `switched off. If the handset is erased by any other means, it may refuse to be set up again until ` +
        `${dealer} signs in to it with the shop's own account. These protections are removed once the final ` +
        `installment is paid.`,
      bodyUr:
        `${bodyUr}\n\n` +
        `اس لیے کہ اس معاہدے کی ضمانت والا موبائل بدلا یا تبدیل نہ کیا جا سکے، یہ سافٹ ویئر موبائل کا آئی ایم ای آئی اور ` +
        `سیریل نمبر پڑھتا ہے اور یہ جانچتا ہے کہ اس کے سسٹم سافٹ ویئر میں کوئی چھیڑ چھاڑ تو نہیں ہوئی (مثلاً روٹ کرنا یا ` +
        `بوٹ لوڈر کھولنا)۔ ہر رابطے پر یہ معلومات، بیٹری کی سطح، اینڈرائیڈ ورژن اور موبائل نیٹ ورک کے نام کے ساتھ، ` +
        `${dealer} کے سسٹم کو بھیجی جاتی ہیں۔ اگر موبائل میں چھیڑ چھاڑ پائی جائے، یا اس کا آئی ایم ای آئی یا سیریل نمبر ` +
        `اس معاہدے سے نہ ملے، تو اقساط وقت پر ادا ہونے کے باوجود موبائل محدود کیا جا سکتا ہے، جب تک ${dealer} اس کا ` +
        `معائنہ نہ کر لے۔\n\n` +
        `جب تک کوئی رقم واجب الادا ہے، موبائل کو سیٹنگز سے فیکٹری ری سیٹ نہیں کیا جا سکتا، مینجمنٹ سافٹ ویئر ہٹایا نہیں ` +
        `جا سکتا، اور یو ایس بی ڈی بگنگ اور ایپ اسٹور کے باہر سے ایپس انسٹال کرنا بند رہتا ہے۔ اگر موبائل کسی اور طریقے ` +
        `سے مٹا دیا جائے تو ممکن ہے وہ دوبارہ سیٹ اپ نہ ہو جب تک ${dealer} دکان کے اپنے اکاؤنٹ سے اس میں سائن اِن نہ ` +
        `کرے۔ آخری قسط کی ادائیگی کے بعد یہ تمام حفاظتی پابندیاں ختم کر دی جاتی ہیں۔`,
    };
  });
}

/**
 * Clause 4, extended for terms v1.1.
 *
 * The customer is told the two things the rule actually means for them: the
 * phone has to reach the shop from time to time, and keeping it off the network
 * is not a way around a restriction. Stated in the same clause as the lock
 * itself, because it is the same power.
 */
function withOfflineRule(clauses: ContractClause[], snapshot: ContractSnapshot): ContractClause[] {
  const offline = snapshot.offlineLock;
  if (!offline?.enabled || offline.afterDays <= 0) return clauses;

  const days = offline.afterDays;

  return clauses.map((clause) =>
    !clause.heading.startsWith('4.')
      ? clause
      : {
          ...clause,
          body:
            `${clause.body}\n\n` +
            `This handset contacts ${snapshot.dealer.name}'s system automatically from time to time. If it is ` +
            `unable to do so for ${days} days in a row while an installment is overdue, it will restrict itself ` +
            `until it can. Turning off mobile data, removing the SIM or keeping the phone offline therefore does ` +
            `not prevent a restriction. It lifts as soon as the handset reaches the system again and the ` +
            `installment has been paid.`,
          bodyUr:
            `${clause.bodyUr}\n\n` +
            `یہ موبائل وقتاً فوقتاً خود بخود ${snapshot.dealer.name} کے سسٹم سے رابطہ کرتا ہے۔ اگر قسط بقایا ہونے کی حالت میں ` +
            `مسلسل ${days} دن تک یہ رابطہ نہ ہو سکے، تو موبائل خود کو محدود کر دے گا جب تک رابطہ بحال نہ ہو۔ اس لیے موبائل ڈیٹا بند ` +
            `کرنے، سم نکالنے یا فون کو آف لائن رکھنے سے پابندی سے بچا نہیں جا سکتا۔ رابطہ بحال ہوتے ہی اور قسط ادا ہو جانے پر ` +
            `پابندی ختم ہو جائے گی۔`,
        }
  );
}

/**
 * Clause 4, extended for terms v1.3: location for recovery. It says exactly
 * when the shop may ask, that the customer is told each time, who sees it, and
 * when it stops, so that agreeing to it is agreeing to something specific.
 */
function withLocationOnRecovery(clauses: ContractClause[], snapshot: ContractSnapshot): ContractClause[] {
  if (!snapshot.locationOnRecovery?.enabled) return clauses;

  return clauses.map((clause) =>
    !clause.heading.startsWith('4.')
      ? clause
      : {
          ...clause,
          body:
            `${clause.body}

` +
            `Only while this handset is restricted, or an installment is unpaid after its grace period, ` +
            `${snapshot.dealer.name} may ask the handset for its current location in order to recover it. ` +
            `It is taken once for each request, never continuously, the handset shows a notice each time it is ` +
            `shared, and only the shop's owner can see it. Every request and every view is recorded. Location is ` +
            `never asked for while the installments are up to date, and stops for good once the plan is paid in full.`,
          bodyUr:
            `${clause.bodyUr}

` +
            `صرف اس وقت جب یہ موبائل بند ہو، یا کوئی قسط مہلت کے بعد بھی ادا نہ ہوئی ہو، ${snapshot.dealer.name} موبائل واپس ` +
            `حاصل کرنے کے لیے اس کی موجودہ لوکیشن منگوا سکتا ہے۔ ہر درخواست پر صرف ایک بار لوکیشن لی جائے گی، مسلسل نہیں، ` +
            `ہر بار موبائل پر اطلاع دکھائی جائے گی، اور اسے صرف دکان کا مالک دیکھ سکے گا۔ ہر درخواست اور ہر بار دیکھنا ریکارڈ ہوگا۔ ` +
            `اقساط وقت پر ادا ہوں تو لوکیشن کبھی نہیں منگوائی جائے گی، اور پوری رقم ادا ہونے پر یہ ہمیشہ کے لیے بند ہو جائے گی۔`,
        }
  );
}

/**
 * Clause 4, extended for terms v1.2: what happens at each missed installment.
 * Written so a customer can tell from the contract alone what will stop working
 * and when, and that calls in and emergency calls always keep working.
 */
function withStagedRestrictions(clauses: ContractClause[], snapshot: ContractSnapshot): ContractClause[] {
  if (!snapshot.stagedRestrictions?.enabled) return clauses;

  return clauses.map((clause) =>
    !clause.heading.startsWith('4.')
      ? clause
      : {
          ...clause,
          body:
            `${clause.body}

` +
            `Restrictions are applied in stages. With one installment unpaid after its grace period, the handset ` +
            `cannot make outgoing calls or send SMS. With two, social media, messaging and video apps (such as ` +
            `WhatsApp, Facebook, TikTok and YouTube) are also paused. With three, or if the final installment is ` +
            `unpaid after its grace period, the handset is restricted as described above. At every stage incoming ` +
            `calls and emergency calls keep working, and each stage is lifted as soon as the overdue payment is ` +
            `recorded.`,
          bodyUr:
            `${clause.bodyUr}

` +
            `پابندیاں مرحلہ وار لگیں گی۔ ایک قسط مہلت کے بعد بھی بقایا ہو تو موبائل سے باہر کال اور SMS نہیں ہو سکیں گے۔ ` +
            `دو اقساط بقایا ہوں تو سوشل میڈیا، میسجنگ اور ویڈیو ایپس (جیسے واٹس ایپ، فیس بک، ٹک ٹاک، یوٹیوب) بھی بند ہو جائیں گی۔ ` +
            `تین اقساط بقایا ہوں، یا آخری قسط مہلت کے بعد ادا نہ ہو، تو موبائل اوپر بیان کردہ طریقے سے بند ہو جائے گا۔ ` +
            `ہر مرحلے میں آنے والی کالیں اور ایمرجنسی کال چلتی رہیں گی، اور بقایا ادائیگی درج ہوتے ہی پابندی ختم ہو جائے گی۔`,
        }
  );
}

/**
 * Clause 4, extended for terms v1.5: the stages by days late. Every day count
 * is this customer's own, and the paragraph says what keeps working, that a
 * warning comes the day before each step, and that payment lifts it at once.
 */
function withDayStages(clauses: ContractClause[], snapshot: ContractSnapshot): ContractClause[] {
  const staged = snapshot.stagedRestrictions;
  if (!staged?.enabled || !staged.days) return clauses;
  const { sms, calls, apps, lock } = staged.days;

  return clauses.map((clause) =>
    !clause.heading.startsWith('4.')
      ? clause
      : {
          ...clause,
          body:
            `${clause.body}\n\n` +
            `Restrictions are applied in stages, counted from the due date of the oldest unpaid installment, and ` +
            `never within the grace period. ${sms} days late, the handset cannot send SMS. ${calls} days late, it ` +
            `also cannot make outgoing calls. ${apps} days late, social media, messaging and video apps (such as ` +
            `WhatsApp, Facebook, TikTok and YouTube) are also paused. ${lock} days late, the handset is restricted as ` +
            `described above. A message is sent the day before each stage begins. If at least half of the late ` +
            `installment has been paid, the handset stays one stage behind. At every stage incoming calls and ` +
            `emergency calls keep working, and every stage is lifted as soon as the overdue payment is recorded.`,
          bodyUr:
            `${clause.bodyUr}\n\n` +
            `پابندیاں مرحلہ وار لگیں گی، جو سب سے پرانی بقایا قسط کی تاریخ سے گنی جائیں گی، اور مہلت کے دوران کبھی نہیں لگیں گی۔ ` +
            `${sms} دن تاخیر پر موبائل سے SMS نہیں بھیجے جا سکیں گے۔ ${calls} دن تاخیر پر باہر کال بھی نہیں ہو سکے گی۔ ` +
            `${apps} دن تاخیر پر سوشل میڈیا، میسجنگ اور ویڈیو ایپس (جیسے واٹس ایپ، فیس بک، ٹک ٹاک، یوٹیوب) بھی بند ہو جائیں گی۔ ` +
            `${lock} دن تاخیر پر موبائل اوپر بیان کردہ طریقے سے بند ہو جائے گا۔ ہر مرحلے سے ایک دن پہلے پیغام بھیجا جائے گا۔ ` +
            `اگر تاخیر والی قسط کا کم از کم آدھا حصہ ادا ہو چکا ہو تو موبائل ایک مرحلہ پیچھے رہے گا۔ ` +
            `ہر مرحلے میں آنے والی کالیں اور ایمرجنسی کال چلتی رہیں گی، اور بقایا ادائیگی درج ہوتے ہی ہر پابندی ختم ہو جائے گی۔`,
        }
  );
}

/** The original terms, frozen. Nothing in here may be edited — add a version. */
function clausesV1_0(snapshot: ContractSnapshot): ContractClause[] {
  const { plan, lateFee, device, dealer } = snapshot;

  const lateFeeDescription = !lateFee.enabled
    ? 'No late fee is charged on this agreement.'
    : lateFee.type === 'FIXED'
      ? `A late fee of ${rs(lateFee.amount)} applies ${lateFee.frequency === 'DAILY' ? 'for each day' : 'once'} an installment remains unpaid after the grace period` +
        (lateFee.maxPerInstallment ? `, capped at ${rs(lateFee.maxPerInstallment)} per installment.` : '.')
      : `A late fee of ${lateFee.amount}% of the overdue installment applies ${lateFee.frequency === 'DAILY' ? 'for each day' : 'once'} it remains unpaid after the grace period` +
        (lateFee.maxPerInstallment ? `, capped at ${rs(lateFee.maxPerInstallment)} per installment.` : '.');

  const lateFeeDescriptionUr = !lateFee.enabled
    ? 'اس معاہدے پر کوئی جرمانہ عائد نہیں ہوتا۔'
    : lateFee.type === 'FIXED'
      ? `مہلت کے بعد قسط ادا نہ ہونے پر ${rs(lateFee.amount)} جرمانہ ${lateFee.frequency === 'DAILY' ? 'روزانہ' : 'ایک بار'} عائد ہوگا` +
        (lateFee.maxPerInstallment ? `، فی قسط زیادہ سے زیادہ ${rs(lateFee.maxPerInstallment)}۔` : '۔')
      : `مہلت کے بعد قسط ادا نہ ہونے پر بقایا رقم کا ${lateFee.amount}% جرمانہ ${lateFee.frequency === 'DAILY' ? 'روزانہ' : 'ایک بار'} عائد ہوگا` +
        (lateFee.maxPerInstallment ? `، فی قسط زیادہ سے زیادہ ${rs(lateFee.maxPerInstallment)}۔` : '۔');

  return [
    {
      heading: '1. What is being financed',
      headingUr: '۱۔ کس چیز کی مالی معاونت ہو رہی ہے',
      body:
        `${dealer.name} is selling a ${device.brand} ${device.model} (IMEI ${device.imei}) at a total price of ` +
        `${rs(plan.totalAmount)}. A down payment of ${rs(plan.downPayment)} has been received, leaving ` +
        `${rs(plan.financedAmount)} to be paid in installments.`,
      bodyUr:
        `${dealer.name} ${device.brand} ${device.model} (آئی ایم ای آئی ${device.imei}) کل ${rs(plan.totalAmount)} میں فروخت کر رہا ہے۔ ` +
        `${rs(plan.downPayment)} ایڈوانس وصول ہو چکا ہے، باقی ${rs(plan.financedAmount)} اقساط میں ادا کرنا ہے۔`,
    },
    {
      heading: '2. The repayment schedule',
      headingUr: '۲۔ اقساط کا شیڈول',
      body:
        `${plan.totalInstallments} monthly installments of approximately ${rs(plan.monthlyInstallment)}, ` +
        `the first falling due on ${plan.firstDueDate}. The exact amount of each installment is listed in the ` +
        `schedule attached to this agreement; the final installment may differ slightly so that the total matches ` +
        `${rs(plan.financedAmount)} exactly. A grace period of ${plan.gracePeriodDays} day(s) applies after each due date.`,
      bodyUr:
        `${plan.totalInstallments} ماہانہ اقساط، تقریباً ${rs(plan.monthlyInstallment)} فی قسط، پہلی قسط ${plan.firstDueDate} کو واجب الادا ہے۔ ` +
        `ہر قسط کی درست رقم اس معاہدے کے ساتھ منسلک شیڈول میں درج ہے؛ آخری قسط تھوڑی مختلف ہو سکتی ہے تاکہ کل رقم ` +
        `${rs(plan.financedAmount)} کے برابر رہے۔ ہر تاریخ کے بعد ${plan.gracePeriodDays} دن کی مہلت دی جائے گی۔`,
    },
    {
      heading: '3. Late payment',
      headingUr: '۳۔ تاخیر سے ادائیگی',
      body: lateFeeDescription,
      bodyUr: lateFeeDescriptionUr,
    },
    {
      /**
       * The clause the whole feature exists for. It is written plainly and it
       * states the limits as clearly as the power, because a consent that
       * conceals what it permits is not consent.
       */
      heading: '4. Consent to restriction of the device',
      headingUr: '۴۔ موبائل بند کرنے کی اجازت',
      body:
        `The customer consents to management software being installed on this handset by ${dealer.name}. ` +
        `If an installment remains unpaid after its grace period, the software may restrict the handset so that it ` +
        `cannot be used for ordinary purposes until the overdue amount is paid.\n\n` +
        `While restricted, the handset will continue to allow emergency calls, and will display the amount owed and ` +
        `the shop's contact number. The restriction is lifted as soon as the overdue payment is recorded.\n\n` +
        `The software does not read the customer's messages, calls, photographs or contacts, does not track the ` +
        `handset's location, and cannot erase any data on it. Once the final installment is paid, management is ` +
        `removed and the handset is the customer's without restriction.`,
      bodyUr:
        `گاہک اس بات کی اجازت دیتا ہے کہ ${dealer.name} اس موبائل پر مینجمنٹ سافٹ ویئر انسٹال کرے۔ ` +
        `اگر کوئی قسط مہلت گزرنے کے بعد بھی ادا نہ ہو، تو یہ سافٹ ویئر موبائل کو محدود کر سکتا ہے، یعنی بقایا رقم کی ادائیگی تک ` +
        `موبائل عام استعمال کے لیے نہیں کھلے گا۔\n\n` +
        `بند ہونے کی حالت میں بھی موبائل سے ایمرجنسی کال کی جا سکے گی، اور اسکرین پر بقایا رقم اور دکان کا نمبر دکھایا جائے گا۔ ` +
        `ادائیگی درج ہوتے ہی پابندی ختم ہو جائے گی۔\n\n` +
        `یہ سافٹ ویئر گاہک کے پیغامات، کالیں، تصاویر یا رابطے نہیں پڑھتا، موبائل کی لوکیشن ٹریک نہیں کرتا، اور اس کا کوئی ڈیٹا ` +
        `مٹا نہیں سکتا۔ آخری قسط کی ادائیگی کے بعد مینجمنٹ ہٹا دی جائے گی اور موبائل مکمل طور پر گاہک کا ہو جائے گا۔`,
    },
    {
      heading: '5. Ownership',
      headingUr: '۵۔ ملکیت',
      body:
        `The handset is handed over to the customer today. ${dealer.name} retains a security interest in it until the ` +
        `financed amount of ${rs(plan.financedAmount)} is paid in full. The customer may not sell, pawn or transfer ` +
        `the handset before then.`,
      bodyUr:
        `موبائل آج گاہک کے حوالے کیا جا رہا ہے۔ ${rs(plan.financedAmount)} کی مکمل ادائیگی تک ${dealer.name} کا اس پر ` +
        `حقِ ضمانت برقرار رہے گا۔ اس سے پہلے گاہک موبائل فروخت، گروی یا منتقل نہیں کر سکتا۔`,
    },
    {
      heading: '6. Early settlement, and if circumstances change',
      headingUr: '۶۔ قبل از وقت ادائیگی، اور حالات بدلنے کی صورت میں',
      body:
        `The customer may settle the remaining balance at any time and have the restriction software removed. ` +
        `If the customer is unable to pay on time, they should contact ${dealer.name} on ${dealer.phone} before the ` +
        `due date; the schedule can be restructured by agreement.`,
      bodyUr:
        `گاہک کسی بھی وقت باقی رقم ادا کر کے پابندی والا سافٹ ویئر ہٹوا سکتا ہے۔ ` +
        `اگر گاہک وقت پر ادائیگی نہ کر سکے تو تاریخ سے پہلے ${dealer.name} سے ${dealer.phone} پر رابطہ کرے؛ ` +
        `باہمی رضامندی سے شیڈول دوبارہ ترتیب دیا جا سکتا ہے۔`,
    },
    {
      heading: '7. Records',
      headingUr: '۷۔ ریکارڈ',
      body:
        `A copy of this agreement, with the signature below, is held by ${dealer.name} and is available to the ` +
        `customer on request. Every payment is receipted.`,
      bodyUr:
        `اس معاہدے کی نقل، نیچے دیے گئے دستخط سمیت، ${dealer.name} کے پاس محفوظ ہے اور گاہک کے مطالبے پر فراہم کی جائے گی۔ ` +
        `ہر ادائیگی کی رسید دی جاتی ہے۔`,
    },
  ];
}

/**
 * Shown immediately above the signature, in both languages. This is the
 * wording every contract up to terms v1.3 carries; like the clauses, it is
 * never edited. Use `declarationFor` to get the one a contract was signed with.
 */
export const DECLARATION = {
  en:
    'I have read and understood the terms above, including clause 4, which permits this handset to be ' +
    'restricted if my installments fall overdue. I accept them.',
  ur:
    'میں نے اوپر دی گئی تمام شرائط پڑھ اور سمجھ لی ہیں، بشمول شق نمبر ۴، جس کے تحت اقساط بقایا ہونے کی صورت میں ' +
    'یہ موبائل بند کیا جا سکتا ہے۔ مجھے یہ شرائط منظور ہیں۔',
};

/**
 * From v1.4 a handset may also be restricted for tampering, so a declaration
 * that names only overdue installments would understate what is being accepted.
 */
const DECLARATION_V1_4 = {
  en:
    'I have read and understood the terms above, including clause 4, which permits this handset to be ' +
    'restricted if my installments fall overdue or if the handset is tampered with, and which describes ' +
    'what the software reads from the handset. I accept them.',
  ur:
    'میں نے اوپر دی گئی تمام شرائط پڑھ اور سمجھ لی ہیں، بشمول شق نمبر ۴، جس کے تحت اقساط بقایا ہونے یا موبائل میں ' +
    'چھیڑ چھاڑ کی صورت میں یہ موبائل بند کیا جا سکتا ہے، اور جس میں بتایا گیا ہے کہ سافٹ ویئر موبائل سے کیا معلومات ' +
    'پڑھتا ہے۔ مجھے یہ شرائط منظور ہیں۔',
};

/** The declaration as it stood under the version a contract was signed with. */
export function declarationFor(termsVersion: string = CURRENT_TERMS_VERSION): typeof DECLARATION {
  return termsDiscloseIntegrityChecks(termsVersion) ? DECLARATION_V1_4 : DECLARATION;
}
