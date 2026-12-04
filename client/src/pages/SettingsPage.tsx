import { SMS_CHANNEL_OPTIONS, SmsChannel } from '../utils/smsDelivery.js';
import React, { useEffect, useState } from 'react';
import { ApiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.js';
import { GoogleIdGuideModal } from '../components/modals/GoogleIdGuideModal.js';
import {
  Settings,
  Building2,
  ShieldAlert,
  Save,
  Users,
  Bell,
  Lock,
  Unlock,
  CheckCircle2,
  Key,
  HelpCircle,
} from 'lucide-react';

/** Splits the FRP textarea into distinct account ids (whitespace or comma separated). */
function parseFrpAccountIds(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))];
}

export const SettingsPage: React.FC = () => {
  const { selectedDealerId, showToast, user } = useAuth();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showGoogleIdGuide, setShowGoogleIdGuide] = useState(false);

  // Profile Form
  const [dealerProfile, setDealerProfile] = useState({
    name: 'Al-Madina Mobile Hub',
    ownerName: 'Tariq Mehmood',
    phone: '0300-8451299',
    city: 'Lahore',
    address: 'Shop 42, Ground Floor, Hafeez Centre, Gulberg III, Lahore',
  });

  // Financing & Enforcement Policy Form
  const [policy, setPolicy] = useState({
    gracePeriodDays: 3,
    autoLockEnabled: false,
    stagedRestrictionsEnabled: false,
    stageSmsDays: 3,
    stageCallsDays: 7,
    stageAppsDays: 15,
    stageLockDays: 20,
    locationOnRecoveryEnabled: false,
    autoUnlockEnabled: true,
    lockWarningDays: 2,
    offlineLockAfterDays: 0,
    customerReminderEnabled: true,
    smsChannel: 'PHONE' as SmsChannel,
    emergencyCallsAllowed: true,
    whatsappLanguage: 'ROMAN_UR',
    reminderChannel: 'SMS',
  });
  /** Whether the server holds WhatsApp Business API credentials. */
  const [whatsappCloudEnabled, setWhatsappCloudEnabled] = useState(false);

  // Whether this server has an SMS gateway account; without one only the phone can be chosen.
  const [smsGateway, setSmsGateway] = useState<{ configured: boolean; senderMask?: string }>({ configured: false });

  // Factory Reset Protection accounts, one Google account id per line.
  const [frpAccountsText, setFrpAccountsText] = useState('');
  const frpInvalid = frpAccountsText
    .split(/[\s,]+/)
    .filter(Boolean)
    .filter((id) => !/^\d{6,30}$/.test(id));

  const loadSettings = async () => {
    try {
      setLoading(true);
      const data = await ApiService.getSettings(selectedDealerId);
      if (data.dealer) {
        setDealerProfile({
          name: data.dealer.name,
          ownerName: data.dealer.ownerName,
          phone: data.dealer.phone,
          city: data.dealer.city,
          address: data.dealer.address,
        });
      }
      if (data.policy) {
        setPolicy({
          gracePeriodDays: data.policy.gracePeriodDays,
          autoLockEnabled: data.policy.autoLockEnabled,
          stagedRestrictionsEnabled: data.policy.stagedRestrictionsEnabled ?? false,
          stageSmsDays: data.policy.stageSmsDays ?? 3,
          stageCallsDays: data.policy.stageCallsDays ?? 7,
          stageAppsDays: data.policy.stageAppsDays ?? 15,
          stageLockDays: data.policy.stageLockDays ?? 20,
          locationOnRecoveryEnabled: data.policy.locationOnRecoveryEnabled ?? false,
          autoUnlockEnabled: data.policy.autoUnlockEnabled,
          lockWarningDays: data.policy.lockWarningDays,
          offlineLockAfterDays: data.policy.offlineLockAfterDays ?? 0,
          customerReminderEnabled: data.policy.customerReminderEnabled,
          smsChannel: (data.policy.smsChannel ?? 'PHONE') as SmsChannel,
          emergencyCallsAllowed: data.policy.emergencyCallsAllowed,
          whatsappLanguage: data.policy.whatsappLanguage ?? 'ROMAN_UR',
          reminderChannel: data.policy.reminderChannel ?? 'SMS',
        });
        setWhatsappCloudEnabled(!!data.whatsappCloudEnabled);
        setFrpAccountsText((data.policy.frpAccountIds ?? []).join('\n'));
      }
      setSmsGateway(data.smsAggregator ?? { configured: false });
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, [selectedDealerId]);

  // Each stage must start after the one before it; the server refuses otherwise.
  const stagesInOrder =
    policy.stageSmsDays >= 1 &&
    policy.stageSmsDays < policy.stageCallsDays &&
    policy.stageCallsDays < policy.stageAppsDays &&
    policy.stageAppsDays < policy.stageLockDays &&
    policy.stageLockDays <= 90;
  // Nothing applies inside the grace period, so the first stage can start no
  // earlier than the day after it ends.
  const firstStageDay = Math.max(policy.stageSmsDays, policy.gracePeriodDays + 1);

  const handleSavePolicy = async () => {
    if (!stagesInOrder) {
      showToast('Each restriction stage must start later than the one before it (for example 3, 7, 15, 20).', 'error');
      return;
    }
    try {
      setSaving(true);
      await ApiService.updatePolicy({
        dealerId: selectedDealerId,
        policyData: {
          ...policy,
          // The server refuses WHATSAPP while no Business API is connected.
          reminderChannel: whatsappCloudEnabled ? policy.reminderChannel : undefined,
          frpAccountIds: parseFrpAccountIds(frpAccountsText),
        },
      });
      showToast('Financing & lock enforcement policies updated!', 'success');
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProfile = async () => {
    try {
      setSaving(true);
      await ApiService.updateProfile({
        dealerId: selectedDealerId,
        profileData: dealerProfile,
      });
      showToast('Business profile updated successfully!', 'success');
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <p className="eyebrow">Settings</p>
        <h1 className="mt-1 text-display text-ink-900">Shop settings</h1>
        <p className="mt-1 max-w-2xl text-body text-ink-500">Your shop details, when late phones get locked, and reset protection.</p>
      </div>

      {/* Policy Settings Card */}
      <div className="bg-white p-6 sm:p-8 rounded-3xl border-2 border-ink-900 shadow-card space-y-6">
        <div className="flex items-center gap-2.5 pb-4 border-b border-slate-100">
          <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Device Lock & Installment Enforcement Policy</h2>
            <p className="text-xs text-slate-500">Configure parameters governing automated and manual lock actions.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-xs">
          {/* Grace Period Slider */}
          <div className="p-4 bg-slate-50 border rounded-2xl space-y-2">
            <div className="flex justify-between items-center">
              <span className="font-bold text-slate-800">Grace Period Threshold</span>
              <span className="font-extrabold text-blue-600 text-sm">{policy.gracePeriodDays} Days</span>
            </div>
            <p className="text-xs text-slate-500">
              Days past installment due date before device becomes eligible for restriction.
            </p>
            <input
              type="range"
              min="0"
              max="15"
              value={policy.gracePeriodDays}
              onChange={(e) => setPolicy({ ...policy, gracePeriodDays: Number(e.target.value) })}
              className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-600 mt-2"
            />
          </div>

          {/* Warning Days */}
          <div className="p-4 bg-slate-50 border rounded-2xl space-y-2">
            <div className="flex justify-between items-center">
              <span className="font-bold text-slate-800">Pre-Due Warning Notice</span>
              <span className="font-extrabold text-blue-600 text-sm">{policy.lockWarningDays} Days Prior</span>
            </div>
            <p className="text-xs text-slate-500">
              Dispatch upcoming installment reminder SMS prior to the payment due date.
            </p>
            <input
              type="range"
              min="1"
              max="7"
              value={policy.lockWarningDays}
              onChange={(e) => setPolicy({ ...policy, lockWarningDays: Number(e.target.value) })}
              className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-600 mt-2"
            />
          </div>
        </div>

        {/* Enforcement Toggles */}
        <div className="space-y-3 pt-2">
          {/* Auto Lock Toggle */}
          <div className="p-4 bg-slate-50 border rounded-2xl flex items-center justify-between">
            <div>
              <span className="font-bold text-slate-800 text-xs block">Automated Remote Device Locking</span>
              <span className="text-xs text-slate-500">
                When enabled, devices with unpaid installments exceeding grace period are automatically restricted.
              </span>
            </div>
            <input
              type="checkbox"
              checked={policy.autoLockEnabled}
              onChange={(e) => setPolicy({ ...policy, autoLockEnabled: e.target.checked })}
              className="w-5 h-5 text-blue-600 rounded-lg focus:ring-blue-500 cursor-pointer"
            />
          </div>

          {/* Staged restrictions — SMS, calls, apps, then the full lock, by days late */}
          <div className="p-4 bg-slate-50 border rounded-2xl space-y-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <span className="font-bold text-slate-800 text-xs block">Late installment: what turns off after how many days</span>
                <span className="text-xs text-slate-500">
                  Counted from the due date of the oldest unpaid installment. The customer gets a message the day before
                  each step, and paying lifts every step straight away. If half the late installment is paid, the
                  phone stays one step behind. Incoming and emergency calls always work. Switched off, the first late
                  installment locks the whole phone. Applies to agreements signed while it is on.
                </span>
                {!policy.autoLockEnabled && policy.stagedRestrictionsEnabled && (
                  <span className="mt-1 block text-xs font-bold text-amber-700">
                    Automated locking is off, so no handset will act on this.
                  </span>
                )}
              </div>
              <input
                type="checkbox"
                aria-label="Staged restrictions"
                checked={policy.stagedRestrictionsEnabled}
                onChange={(e) => setPolicy({ ...policy, stagedRestrictionsEnabled: e.target.checked })}
                className="w-5 h-5 shrink-0 text-blue-600 rounded-lg focus:ring-blue-500 cursor-pointer"
              />
            </div>

            {!policy.stagedRestrictionsEnabled && (
              <p className="text-xs font-bold text-amber-700">
                Switch this on for the days below to apply.
              </p>
            )}
            <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {(
                    [
                      ['stageSmsDays', 'SMS off'],
                      ['stageCallsDays', 'Outgoing calls off'],
                      ['stageAppsDays', 'Social & video apps off'],
                      ['stageLockDays', 'Full lock'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="block rounded-xl border bg-white p-3">
                      <span className="block text-xs font-bold text-slate-700">{label}</span>
                      <span className="mt-1 flex items-center gap-1.5">
                        <input
                          type="number"
                          min={1}
                          max={90}
                          aria-label={`${label} after days late`}
                          value={policy[key]}
                          onChange={(e) => setPolicy({ ...policy, [key]: Math.max(1, Math.min(90, Number(e.target.value) || 1)) })}
                          className="w-16 rounded-lg border px-2 py-1 text-sm font-bold text-slate-900"
                        />
                        <span className="text-xs text-slate-500">days late</span>
                      </span>
                    </label>
                  ))}
                </div>
                {!stagesInOrder ? (
                  <p className="text-xs font-bold text-red-600">
                    Each stage must start later than the one before it, and the lock within 90 days.
                  </p>
                ) : firstStageDay > policy.stageSmsDays ? (
                  <p className="text-xs text-amber-700">
                    {/* One string, so the translator sees one line it can match. */}
                    {`With a ${policy.gracePeriodDays}-day grace period, SMS will actually go off on day ${firstStageDay}: nothing is restricted during the grace period.`}
                  </p>
                ) : null}
                <p className="text-xs text-slate-500">
                  Customers who signed before this schedule existed stay on the old one (by installments missed), and a
                  change here never makes an existing customer's schedule stricter than what they signed.
                </p>
            </>
          </div>

          {/* Location for recovery — consent-gated, owner-only, logged */}
          <div className="p-4 bg-slate-50 border rounded-2xl flex items-center justify-between gap-4">
            <div>
              <span className="font-bold text-slate-800 text-xs block">Location for Phone Recovery</span>
              <span className="text-xs text-slate-500">
                Lets the shop owner ask a locked or overdue phone for its location, to recover it. Never for a customer
                who is up to date. The customer's agreement says so, the phone shows them a notice each time, and every
                request and view is recorded. Applies only to agreements signed while it is on, and needs phone app 1.3
                or newer.
              </span>
            </div>
            <input
              type="checkbox"
              aria-label="Location for phone recovery"
              checked={policy.locationOnRecoveryEnabled}
              onChange={(e) => setPolicy({ ...policy, locationOnRecoveryEnabled: e.target.checked })}
              className="w-5 h-5 shrink-0 text-blue-600 rounded-lg focus:ring-blue-500 cursor-pointer"
            />
          </div>

          {/* Offline rule — enforced on the handset, so it is described as such */}
          <div className="p-4 bg-slate-50 border rounded-2xl space-y-2">
            <div className="flex justify-between items-center">
              <span className="font-bold text-slate-800 text-xs">Restrict a Handset That Stops Reporting</span>
              <span className="font-extrabold text-amber-600 text-sm">
                {policy.offlineLockAfterDays === 0 ? 'Off' : `${policy.offlineLockAfterDays} Days`}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              A phone kept offline cannot receive a lock command. With this on, the phone restricts itself
              after this many days without reaching the server — but only while an installment is actually
              past its grace period, and only for customers whose signed agreement says so. Requires
              automated locking to be on. 0 turns it off; the minimum otherwise is 3 days.
            </p>
            <input
              type="range"
              min="0"
              max="30"
              step="1"
              value={policy.offlineLockAfterDays}
              onChange={(e) => {
                // The server refuses 1 and 2 — a weekend with no signal is not
                // evidence of anything. The slider skips them rather than
                // letting somebody pick a value that will be rejected on save.
                const raw = Number(e.target.value);
                setPolicy({ ...policy, offlineLockAfterDays: raw > 0 && raw < 3 ? 3 : raw });
              }}
              disabled={!policy.autoLockEnabled}
              className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-amber-600 mt-2 disabled:opacity-40 disabled:cursor-not-allowed"
            />
            {!policy.autoLockEnabled && policy.offlineLockAfterDays > 0 && (
              <p className="text-xs font-bold text-amber-700">
                Automated locking is off, so no handset will act on this.
              </p>
            )}
          </div>

          {/* Factory Reset Protection — what survives a recovery-mode wipe */}
          <div className="p-4 bg-slate-50 border rounded-2xl space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-800 text-xs">Factory Reset Protection</span>
                <button
                  type="button"
                  onClick={() => setShowGoogleIdGuide(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 hover:bg-blue-100 transition-colors"
                >
                  <HelpCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>How to get Google Account ID</span>
                </button>
              </div>
              <span className="font-extrabold text-amber-600 text-sm">
                {parseFrpAccountIds(frpAccountsText).length === 0 ? 'Off' : 'On'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Settings-menu resets are already blocked, but a reset from the phone&apos;s recovery menu (power +
              volume buttons) wipes the app. With this on, a phone wiped that way cannot be set up again until
              one of these Google accounts signs in — so bring it to the shop and re-enrol it. Applied only
              while money is owed; it is removed automatically once the plan is paid off. Enter the numeric
              Google account ID (not the email), one per line, up to 5.
            </p>
            {parseFrpAccountIds(frpAccountsText).length === 0 && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs space-y-2">
                <p className="font-bold">Factory Reset Protection is currently OFF</p>
                <p>
                  Without at least one Google Account ID here, someone who wipes a financed phone from the recovery
                  menu (power + volume buttons) can set it up again as a fresh phone without returning to the shop.
                  Add your shop&apos;s numeric Google Account ID below and save policy settings.
                </p>
                <button
                  type="button"
                  onClick={() => setShowGoogleIdGuide(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-extrabold text-amber-950 hover:bg-amber-100 transition-colors"
                >
                  <Key className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
                  <span>Open Step-by-Step Guide (English + Roman Urdu)</span>
                </button>
              </div>
            )}
            <textarea
              value={frpAccountsText}
              onChange={(e) => setFrpAccountsText(e.target.value)}
              rows={2}
              placeholder="e.g. 118223344556677889900"
              className="w-full px-3 py-2 text-xs font-mono bg-white border rounded-xl focus:ring-2 focus:ring-blue-500 outline-none"
            />
            {frpInvalid.length > 0 && (
              <p className="text-xs font-bold text-rose-600">
                Not a Google account ID: {frpInvalid.join(', ')}. Use the long number, not an email address.
              </p>
            )}
          </div>

          {/* How SMS are sent — the shop's paired phone, the gateway, or both in turn */}
          <div className="p-4 bg-slate-50 border rounded-2xl space-y-2">
            <label htmlFor="sms-channel" className="font-bold text-slate-800 text-xs block">
              How SMS are sent
            </label>
            <p className="text-xs text-slate-500">
              Paired phone: reminders go from your own SIM, from a mobile number. SMS gateway: they go from the
              company SMS account under your brand name, and can handle many messages. Gateway, then phone: the
              gateway is tried first, and your paired phone sends only what the gateway could not.
            </p>
            <select
              id="sms-channel"
              value={policy.smsChannel}
              onChange={(e) => setPolicy({ ...policy, smsChannel: e.target.value as SmsChannel })}
              className="w-full px-3 py-2 text-xs bg-white border rounded-xl focus:ring-2 focus:ring-blue-500 outline-none"
            >
              {SMS_CHANNEL_OPTIONS.map((option) => (
                <option
                  key={option.value}
                  value={option.value}
                  disabled={option.needsGateway && !smsGateway.configured && policy.smsChannel !== option.value}
                >
                  {option.label}
                </option>
              ))}
            </select>
            {smsGateway.configured ? (
              smsGateway.senderMask && (
                <p className="text-xs text-slate-600">
                  <span>Customers see the sender as:</span>{' '}
                  <span className="font-bold" data-i18n-skip>{smsGateway.senderMask}</span>
                </p>
              )
            ) : (
              <p className="text-xs font-bold text-amber-700">
                No SMS gateway account is set up on this server yet, so only the paired phone can be used.
              </p>
            )}
          </div>

          {/* Auto Unlock Toggle */}
          <div className="p-4 bg-slate-50 border rounded-2xl flex items-center justify-between">
            <div>
              <span className="font-bold text-slate-800 text-xs block">Automated Unlock on Verified Payment</span>
              <span className="text-xs text-slate-500">
                Instantly transmit unlock signal to phone as soon as overdue installment is verified in full.
              </span>
            </div>
            <input
              type="checkbox"
              checked={policy.autoUnlockEnabled}
              onChange={(e) => setPolicy({ ...policy, autoUnlockEnabled: e.target.checked })}
              className="w-5 h-5 text-emerald-600 rounded-lg focus:ring-emerald-500 cursor-pointer"
            />
          </div>

          {/* WhatsApp messages */}
          <div className="p-4 bg-slate-50 border rounded-2xl space-y-3">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div>
                <span className="font-bold text-slate-800 text-xs block">WhatsApp message language</span>
                <span className="text-xs text-slate-500">
                  The language of the reminder that opens in your WhatsApp when you press the WhatsApp button.
                </span>
              </div>
              <select
                aria-label="WhatsApp message language"
                value={policy.whatsappLanguage}
                onChange={(e) => setPolicy({ ...policy, whatsappLanguage: e.target.value })}
                className="px-3 py-2 text-xs bg-white border rounded-xl focus:ring-2 focus:ring-blue-500 outline-none"
              >
                <option value="ROMAN_UR">Roman Urdu</option>
                <option value="UR">اردو (Urdu)</option>
                <option value="EN">English</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div>
                <span className="font-bold text-slate-800 text-xs block">Send automatic reminders by</span>
                <span className="text-xs text-slate-500">
                  {whatsappCloudEnabled
                    ? 'SMS goes out from your paired phone. WhatsApp goes out through the WhatsApp Business API.'
                    : 'Automatic WhatsApp is not connected, so automatic reminders stay on SMS. The WhatsApp button still works.'}
                </span>
              </div>
              <select
                aria-label="Send automatic reminders by"
                value={whatsappCloudEnabled ? policy.reminderChannel : 'SMS'}
                disabled={!whatsappCloudEnabled}
                onChange={(e) => setPolicy({ ...policy, reminderChannel: e.target.value })}
                className="px-3 py-2 text-xs bg-white border rounded-xl focus:ring-2 focus:ring-blue-500 outline-none disabled:opacity-60"
              >
                <option value="SMS">SMS</option>
                <option value="WHATSAPP">WhatsApp</option>
              </select>
            </div>
          </div>

          {/* Emergency Calls */}
          <div className="p-4 bg-slate-50 border rounded-2xl flex items-center justify-between">
            <div>
              <span className="font-bold text-slate-800 text-xs block">Emergency Dialing Access (1122 / 15)</span>
              <span className="text-xs text-slate-500">
                Always allow emergency outgoing phone calls even in restricted lock mode (Mandatory Regulatory Policy).
              </span>
            </div>
            <input
              type="checkbox"
              checked={policy.emergencyCallsAllowed}
              disabled
              className="w-5 h-5 text-emerald-600 rounded-lg focus:ring-emerald-500 opacity-80"
            />
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            onClick={handleSavePolicy}
            disabled={saving}
            className="flex items-center gap-2 px-6 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold shadow-md transition-all"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving...' : 'Save Policy Settings'}</span>
          </button>
        </div>
      </div>

      {/* Business Profile Card */}
      <div className="bg-white p-6 sm:p-8 rounded-3xl border-2 border-ink-900 shadow-card space-y-6">
        <div className="flex items-center gap-2.5 pb-4 border-b border-slate-100">
          <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center">
            <Building2 className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Dealer Business Profile</h2>
            <p className="text-xs text-slate-500">Information displayed to customers on lock screens and receipts.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Dealership / Shop Name</label>
            <input
              type="text"
              value={dealerProfile.name}
              onChange={(e) => setDealerProfile({ ...dealerProfile, name: e.target.value })}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Owner / Primary Contact Name</label>
            <input
              type="text"
              value={dealerProfile.ownerName}
              onChange={(e) => setDealerProfile({ ...dealerProfile, ownerName: e.target.value })}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Official Support Phone</label>
            <input
              type="text"
              value={dealerProfile.phone}
              onChange={(e) => setDealerProfile({ ...dealerProfile, phone: e.target.value })}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">City</label>
            <input
              type="text"
              value={dealerProfile.city}
              onChange={(e) => setDealerProfile({ ...dealerProfile, city: e.target.value })}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block font-semibold text-slate-700 mb-1">Shop Address</label>
            <input
              type="text"
              value={dealerProfile.address}
              onChange={(e) => setDealerProfile({ ...dealerProfile, address: e.target.value })}
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200"
            />
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            onClick={handleSaveProfile}
            disabled={saving}
            className="flex items-center gap-2 px-6 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition-all"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving...' : 'Update Profile'}</span>
          </button>
        </div>
      </div>

      <GoogleIdGuideModal
        isOpen={showGoogleIdGuide}
        onClose={() => setShowGoogleIdGuide(false)}
      />
    </div>
  );
};
