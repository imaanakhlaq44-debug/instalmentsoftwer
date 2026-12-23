import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ApiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.js';
import { EditDeviceModal } from '../components/modals/EditDeviceModal.js';
import { GoogleIdGuideModal } from '../components/modals/GoogleIdGuideModal.js';
import { FindPhoneCard } from '../components/devices/FindPhoneCard.js';
import { RestrictionDaysCard } from '../components/devices/RestrictionDaysCard.js';
import { DeviceStatusBadge } from '../components/devices/DeviceStatusBadge.js';
import { RecordPaymentSheet } from '../components/payments/RecordPaymentSheet.js';
import { RestructurePlanModal, WaiveLateFeeModal, ExtendGraceModal } from '../components/installments/PlanAdjustments.js';
import { money, relativeTime, shortDate } from '../utils/format.js';
import {
  Smartphone,
  User,
  ShieldAlert,
  Lock,
  Unlock,
  MessageSquare,
  CreditCard,
  History,
  Wifi,
  WifiOff,
  Battery,
  AlertTriangle,
  ArrowLeft,
  RefreshCw,
  Clock,
  ShieldCheck,
  Send,
  RotateCw,
  Pencil,
  FileText,
  HelpCircle,
  Wallet,
  CalendarPlus,
  QrCode,
  Receipt,
  Trash2,
} from 'lucide-react';

const TAMPER_FLAG_LABELS: Record<string, string> = {
  IMEI_MISMATCH: 'IMEI mismatch',
  BOOTLOADER_UNLOCKED: 'Bootloader unlocked',
  ROOTED: 'Rooted handset',
  CUSTOM_ROM_TEST_KEYS: 'Custom OS (test-keys)',
  DEVICE_OWNER_LOST: 'Device Owner lost',
  SERIAL_MISMATCH: 'Serial number changed',
  ATTESTED_IMEI_MISMATCH: 'Chip IMEI mismatch',
  ATTESTATION_INVALID: 'Forged hardware proof',
  ATTESTATION_REVOKED: 'Revoked hardware key',
};

/** What the secure-chip check last said, for the Security Status card. */
const ATTESTATION_STATUS_LABELS: Record<string, string> = {
  VERIFIED: 'Hardware verified',
  INVALID: 'Hardware proof failed',
  UNTRUSTED_ROOT: 'Hardware proof not from Google',
  REVOKED: 'Hardware key revoked',
  CHALLENGE_MISMATCH: 'Hardware check pending',
  SOFTWARE_ONLY: 'No hardware proof (software only)',
  UNAVAILABLE: 'Phone cannot give hardware proof',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Cash',
  JAZZCASH: 'JazzCash',
  EASYPAISA: 'Easypaisa',
  BANK_TRANSFER: 'Bank',
  RAAST: 'Raast',
  ONLINE: 'Online',
};

/** Today in the shop's own time zone, as the server's YYYY-MM-DD dates are. */
const todayInPakistan = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });

/** What is still owed on one installment, late fee included. */
const owedOn = (i: any) =>
  Math.max(
    0,
    Number(i.amountDue || 0) + Number(i.lateFee || 0) - Number(i.amountPaid || 0) - Number(i.lateFeePaid || 0)
  );

/**
 * One thing the shop can do to this phone: a big labelled button and, under
 * it, one line saying what pressing it does. Every phone's page shows these in
 * the same place and the same order.
 */
const ActionCard: React.FC<{
  icon: React.ElementType;
  label: string;
  help: string;
  onClick: () => void;
  tone?: 'primary' | 'danger' | 'safe' | 'plain';
  disabled?: boolean;
  title?: string;
}> = ({ icon: Icon, label, help, onClick, tone = 'plain', disabled, title }) => {
  const toneClass =
    tone === 'primary'
      ? 'bg-ink-900 text-white border-ink-900'
      : tone === 'danger'
      ? 'bg-rose-600 text-white border-rose-700'
      : tone === 'safe'
      ? 'bg-emerald-600 text-white border-emerald-700'
      : 'bg-white text-ink-900 border-ink-900';
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={title}
        className={`flex items-center justify-center gap-2 w-full min-h-[48px] px-4 py-2.5 rounded-md border-2 text-sm font-extrabold shadow-[3px_3px_0_#0F1419] transition active:translate-x-0.5 active:translate-y-0.5 active:shadow-none disabled:opacity-40 disabled:pointer-events-none ${toneClass}`}
      >
        <Icon className="w-5 h-5 shrink-0" aria-hidden="true" />
        {label}
      </button>
      <p className="text-xs text-ink-500 leading-snug px-0.5">{help}</p>
    </div>
  );
};

/** A label and its value, in one row of a details card. */
const Row: React.FC<{ label: string; children: React.ReactNode; skip?: boolean }> = ({ label, children, skip }) => (
  <div className="flex justify-between gap-3 border-b border-paper-300 last:border-0 py-1.5 text-xs">
    <span className="text-ink-500 shrink-0">{label}</span>
    <span className="font-bold text-ink-900 text-end min-w-0 break-words" data-i18n-skip={skip || undefined}>
      {children}
    </span>
  </div>
);

export const DeviceDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { showToast, isStaff, isDealerAdmin } = useAuth();

  const [device, setDevice] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  /** Payments on this phone's plan, newest first. Null until they arrive or if they could not be read. */
  const [payments, setPayments] = useState<any[] | null>(null);

  // Modal States
  const [showPayment, setShowPayment] = useState(false);
  const [showRestructure, setShowRestructure] = useState(false);
  const [graceFor, setGraceFor] = useState<any>(null);
  const [waiveFor, setWaiveFor] = useState<any>(null);
  const [showLockModal, setShowLockModal] = useState(false);
  const [lockReason, setLockReason] = useState('Installment overdue per financing policy');
  const [showUnlockModal, setShowUnlockModal] = useState(false);
  const [unlockReason, setUnlockReason] = useState('Payment verified in full');
  const [showMessageModal, setShowMessageModal] = useState(false);
  const [messageTitle, setMessageTitle] = useState('Important Account Notice');
  const [messageContent, setMessageContent] = useState('Please visit the shop or transfer installment via JazzCash.');
  const [actionProcessing, setActionProcessing] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showReEnrollModal, setShowReEnrollModal] = useState(false);
  const [reEnrollReason, setReEnrollReason] = useState('Phone was factory reset from recovery mode');
  const [showRestartModal, setShowRestartModal] = useState(false);
  const [showReleaseModal, setShowReleaseModal] = useState(false);
  const [releaseReason, setReleaseReason] = useState('');
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [returnLast4, setReturnLast4] = useState('');
  const [showClearTamperModal, setShowClearTamperModal] = useState(false);
  const [clearTamperReason, setClearTamperReason] = useState('Handset inspected in shop; confirmed authentic');
  const [showGoogleIdGuide, setShowGoogleIdGuide] = useState(false);
  const [phoneCode, setPhoneCode] = useState('');
  const [offlineCode, setOfflineCode] = useState<string | null>(null);
  /** The signed consent this device's lock rests on, if it has one. */
  const [contract, setContract] = useState<any>(null);

  const loadDeviceDetail = async () => {
    if (!id) return;
    try {
      setLoading(true);
      const data = await ApiService.getDevice(id);
      setDevice(data);

      // A device registered before contracts existed has none, and a customer
      // with no financing plan never had one. Neither is an error worth a toast.
      try {
        const doc = await ApiService.getContractForDevice(id);
        setContract({
          ...doc.contract,
          hashMatches: doc.hashMatches,
          planMatches: doc.planMatches,
          planChanges: doc.planChanges ?? [],
        });
      } catch {
        setContract(null);
      }

      // The payments taken on this phone's plan. The rest of the page does not
      // depend on them, so a failure here leaves the section saying so.
      if (data?.plan?.id) {
        try {
          const list = await ApiService.getPayments({ planId: data.plan.id, limit: 10 });
          setPayments(list.data ?? []);
        } catch {
          setPayments(null);
        }
      } else {
        setPayments([]);
      }
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDeviceDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const handleLock = async () => {
    try {
      setActionProcessing(true);
      const res = await ApiService.lockDevice(device.id, {
        reason: lockReason,
      });
      showToast(res.message || 'Lock command executed', 'success');
      setShowLockModal(false);
      loadDeviceDetail();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  const handleUnlock = async () => {
    try {
      setActionProcessing(true);
      const res = await ApiService.unlockDevice(device.id, {
        reason: unlockReason,
      });
      showToast(res.message || 'Device unlocked', 'success');
      setShowUnlockModal(false);
      loadDeviceDetail();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  const handleOfflineUnlockCode = async () => {
    try {
      setActionProcessing(true);
      setOfflineCode(null);
      const res = await ApiService.offlineUnlockCode(device.id, { challenge: phoneCode });
      setOfflineCode(res.code);
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  const handleReEnroll = async () => {
    try {
      setActionProcessing(true);
      await ApiService.reEnrollDevice(device.id, { reason: reEnrollReason });
      showToast('Ready for a new QR. Scan it on the reset phone.', 'success');
      setShowReEnrollModal(false);
      navigate(`/enrollment?device=${device.id}`);
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  const handleRelease = async () => {
    try {
      setActionProcessing(true);
      await ApiService.releaseDevice(device.id, { reason: releaseReason });
      showToast('Phone released. Its restrictions come off the next time it connects.', 'success');
      setShowReleaseModal(false);
      loadDeviceDetail();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  /**
   * The phone came back from the customer: close its registration. The server
   * releases the phone, cancels the open plan and frees the IMEI; nothing is
   * deleted, but the phone leaves the shop's list.
   */
  const handleReturn = async () => {
    try {
      setActionProcessing(true);
      await ApiService.closeRegistration(device.id, { reason: returnReason.trim(), confirmImeiLast4: returnLast4.trim() });
      showToast('Phone removed from the list. Its history is kept.', 'success');
      setShowReturnModal(false);
      navigate('/devices');
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  const handleClearTamperAlert = async () => {
    try {
      setActionProcessing(true);
      await ApiService.clearTamperAlert(device.id, { reason: clearTamperReason });
      showToast('Security alert resolved', 'success');
      setShowClearTamperModal(false);
      loadDeviceDetail();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  const handleSendMessage = async () => {
    try {
      setActionProcessing(true);
      const sent = await ApiService.sendDeviceMessage(device.id, {
        title: messageTitle,
        message: messageContent,
      });
      showToast(sent.message || 'Message sent. The phone shows it as soon as it is online.', 'success');
      setShowMessageModal(false);
      loadDeviceDetail();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  const handleReboot = async () => {
    try {
      setActionProcessing(true);
      const sent = await ApiService.rebootDevice(device.id);
      showToast(sent.message || 'Restart sent. This page shows when the phone is back.', 'success');
      setShowRestartModal(false);
      loadDeviceDetail();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  if (loading || !device) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="flex items-center gap-3 text-ink-500 font-semibold text-xs">
          <RefreshCw className="w-5 h-5 animate-spin text-ink-900" /> Loading device 360 profile...
        </div>
      </div>
    );
  }

  const isLocked = device.status === 'LOCKED' || device.status === 'LOCK_PENDING';
  const isPending = device.status === 'PENDING' || device.status === 'ENROLLED';
  /** Handed back to its owner: paid off, or released by the shop. */
  const isReleased = device.status === 'INACTIVE';
  const isRemoved = device.status === 'REMOVED';
  const isManaged = !device.noLock && !isReleased && !isRemoved;

  const plan = device.plan;
  const planOpen = Boolean(plan) && plan.status !== 'COMPLETED' && plan.status !== 'CANCELLED';
  const installments: any[] = Array.isArray(device.installments) ? device.installments : [];
  const unpaid = installments
    .filter((i) => i.status !== 'PAID')
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const nextUnpaid = unpaid[0];
  const today = todayInPakistan();
  const dueNow = unpaid.filter((i) => String(i.dueDate) <= today).reduce((s, i) => s + owedOn(i), 0);
  const suggestedPayment = dueNow || (nextUnpaid ? owedOn(nextUnpaid) : Number(plan?.monthlyInstallment || 0));
  const lateCount = installments.filter((i) => i.status === 'OVERDUE').length;

  const tamperFlags: string[] = Array.isArray(device.tamperFlags) ? device.tamperFlags : [];
  const hasTamperAlert = tamperFlags.length > 0 || Boolean(device.tamperDetectedAt);
  const lastContactIso = device.lastCheckInAt || device.lastSeen;
  const lastContactMs = lastContactIso ? Date.parse(lastContactIso) : NaN;
  const isSilentOver72h =
    !device.noLock &&
    !isPending &&
    !isReleased &&
    !isRemoved &&
    Number.isFinite(lastContactMs) &&
    Date.now() - lastContactMs >= 72 * 3_600_000;

  const reportedImeiDisplay = device.reportedImei || device.maskedReportedImei;
  const attestedImeis: string[] = Array.isArray(device.attestedImeis)
    ? device.attestedImeis
    : Array.isArray(device.maskedAttestedImeis)
    ? device.maskedAttestedImeis
    : [];
  const attestationLabel = device.attestationStatus
    ? ATTESTATION_STATUS_LABELS[device.attestationStatus] ?? device.attestationStatus
    : null;
  const securitySummary = device.noLock
    ? { label: 'Unprotected (No Lock)', color: 'text-ink-700', icon: AlertTriangle, iconColor: 'text-ink-400' }
    : hasTamperAlert
    ? { label: 'Tamper Alert', color: 'text-rose-700', icon: ShieldAlert, iconColor: 'text-rose-600' }
    : device.isDeviceOwner === false
    ? { label: 'Not Device Owner', color: 'text-amber-700', icon: AlertTriangle, iconColor: 'text-amber-600' }
    : isSilentOver72h
    ? { label: 'Silent (>72h)', color: 'text-amber-700', icon: AlertTriangle, iconColor: 'text-amber-600' }
    : !device.lastCheckInAt && !device.integrityCheckedAt
    ? { label: 'Awaiting first check-in', color: 'text-ink-700', icon: Clock, iconColor: 'text-ink-400' }
    : { label: 'Verified', color: 'text-emerald-700', icon: ShieldCheck, iconColor: 'text-emerald-500' };
  const SecurityStatusIcon = securitySummary.icon;

  /** The phone's lock state, in one sentence a counter can read aloud. */
  const lockState: { title: string; detail: string; tone: string } = device.noLock
    ? { title: 'No lock on this phone', detail: 'It was sold without the lock app, so it cannot be locked.', tone: 'bg-paper-200 border-paper-400' }
    : isReleased
    ? { title: 'Released', detail: 'The lock has been removed for good. The phone belongs to the customer.', tone: 'bg-paper-200 border-paper-400' }
    : isRemoved
    ? { title: 'Removed', detail: 'This phone is no longer managed.', tone: 'bg-paper-200 border-paper-400' }
    : isPending
    ? { title: 'Setup not finished', detail: 'The phone has not been connected yet. Scan the QR code on the phone to finish setup.', tone: 'bg-amber-50 border-amber-300' }
    : device.status === 'LOCKED'
    ? { title: 'Locked', detail: 'The customer cannot use the phone. Emergency calls still work.', tone: 'bg-rose-50 border-rose-300' }
    : device.status === 'LOCK_PENDING'
    ? { title: 'Lock on its way', detail: 'The lock is sent. It takes effect the next time the phone connects to the internet.', tone: 'bg-rose-50 border-rose-300' }
    : device.status === 'UNLOCK_PENDING'
    ? { title: 'Unlock on its way', detail: 'The unlock is sent. It takes effect the next time the phone connects to the internet.', tone: 'bg-amber-50 border-amber-300' }
    : device.offlineLockActive
    ? { title: 'Locked itself (offline)', detail: 'The phone was offline too long with a late installment, so it locked itself.', tone: 'bg-amber-50 border-amber-300' }
    : { title: 'Unlocked', detail: 'The phone is working normally.', tone: 'bg-emerald-50 border-emerald-300' };

  /** Taken back from the customer and removed from the list. Kept only as history. */
  const isClosed = Boolean(device.retiredAt);
  const showActions = isStaff && !isClosed;
  const canRecordPayment = isStaff && planOpen && !isReleased;
  const canReturn = isDealerAdmin && !isClosed;
  const canLockOrUnlock = isDealerAdmin && isManaged && !isPending;
  const canGiveTime = isDealerAdmin && Boolean(nextUnpaid) && planOpen && !isReleased;
  const canRelease = isDealerAdmin && !isReleased && !isRemoved;
  const canReEnroll = isDealerAdmin && isManaged && !isPending;

  return (
    <div className="space-y-5 max-w-6xl mx-auto">
      <Link
        to="/devices"
        className="inline-flex items-center gap-1.5 text-xs font-bold text-ink-700 hover:text-ink-900"
      >
        <ArrowLeft className="rtl:rotate-180 w-4 h-4" aria-hidden="true" /> All phones
      </Link>

      {/* ---------------------------------------------------------- Summary */}
      <section className="surface p-4 sm:p-5 space-y-4" aria-label="Phone summary">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-bold text-ink-700 flex items-center gap-1.5">
              <User className="w-4 h-4" aria-hidden="true" />
              <span data-i18n-skip>{device.customer?.name || 'Unknown customer'}</span>
            </p>
            <h1 className="mt-1 text-xl sm:text-2xl font-extrabold text-ink-900" data-i18n-skip>
              {device.brand} {device.model}
            </h1>
            <p className="text-xs text-ink-500 font-mono mt-0.5 break-all" data-i18n-skip>
              IMEI: {device.maskedImei} | Serial: {device.serialNumber}
            </p>
          </div>
          <DeviceStatusBadge device={device} className="self-start text-xs" />
        </div>

        <dl className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-md border-2 border-paper-300 bg-white p-3">
            <dt className="text-micro font-bold uppercase text-ink-500">Still owed</dt>
            <dd className="text-base font-extrabold text-ink-900" data-i18n-skip>{plan ? money(plan.remainingBalance) : '—'}</dd>
          </div>
          <div className="rounded-md border-2 border-paper-300 bg-white p-3">
            <dt className="text-micro font-bold uppercase text-ink-500">Next payment</dt>
            <dd className="text-base font-extrabold text-ink-900">
              {nextUnpaid ? (
                <>
                  <span data-i18n-skip>{money(owedOn(nextUnpaid))}</span>
                  <span className="block text-xs font-bold text-ink-500" data-i18n-skip>{shortDate(nextUnpaid.dueDate)}</span>
                </>
              ) : plan ? (
                'All paid'
              ) : (
                '—'
              )}
            </dd>
          </div>
          <div className={`rounded-md border-2 p-3 ${lateCount > 0 ? 'border-rose-300 bg-rose-50' : 'border-paper-300 bg-white'}`}>
            <dt className="text-micro font-bold uppercase text-ink-500">Late installments</dt>
            <dd className={`text-base font-extrabold ${lateCount > 0 ? 'text-rose-700' : 'text-ink-900'}`} data-testid="late-count">
              {lateCount}
            </dd>
          </div>
          <div className="rounded-md border-2 border-paper-300 bg-white p-3">
            <dt className="text-micro font-bold uppercase text-ink-500">Last check-in</dt>
            <dd className="text-base font-extrabold text-ink-900">
              {relativeTime(device.lastCheckInAt)}
              <span className="block text-xs font-bold text-ink-500">{device.isOnline ? 'Online now' : 'Offline'}</span>
            </dd>
          </div>
        </dl>
      </section>

      {/* ---------------------------------------------------------- Actions */}
      {/* Every control here is a shop-side action. A customer viewing their
          own device gets the information, not the enforcement levers. */}
      {showActions && (
        <section className="surface p-4 sm:p-5 space-y-4" aria-labelledby="device-actions-title">
          <h2 id="device-actions-title" className="text-sm font-extrabold text-ink-900">
            What do you want to do?
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {canRecordPayment && (
              <ActionCard
                icon={Wallet}
                label="Record payment"
                help="The customer paid? Write down the money you received."
                tone="primary"
                onClick={() => setShowPayment(true)}
              />
            )}
            {canLockOrUnlock &&
              (isLocked ? (
                <ActionCard
                  icon={Unlock}
                  label="Unlock phone"
                  help="Payment received or you agreed to wait? Let the customer use the phone again."
                  tone="safe"
                  onClick={() => setShowUnlockModal(true)}
                />
              ) : (
                <ActionCard
                  icon={Lock}
                  label="Lock phone"
                  help="Stop the phone being used until you unlock it. Emergency calls still work."
                  tone="danger"
                  onClick={() => setShowLockModal(true)}
                />
              ))}
            {canGiveTime && (
              <ActionCard
                icon={CalendarPlus}
                label="Give extra time"
                help={`Move the last date for installment #${nextUnpaid.installmentNumber} later, so the phone is not locked yet.`}
                onClick={() => setGraceFor(nextUnpaid)}
              />
            )}
            {canRelease && (
              <ActionCard
                icon={ShieldCheck}
                label="Release phone"
                help="Plan finished or settled? Remove the lock for good. This cannot be undone."
                onClick={() => {
                  setReleaseReason('');
                  setShowReleaseModal(true);
                }}
              />
            )}
            {canReturn && (
              <ActionCard
                icon={Trash2}
                label="Phone returned – remove"
                help="The customer gave the phone back? Cancel its plan and remove it from the list. Its history is kept."
                onClick={() => {
                  setReturnReason('');
                  setReturnLast4('');
                  setShowReturnModal(true);
                }}
              />
            )}
            {isPending && !device.noLock && (
              <ActionCard
                icon={QrCode}
                label="Show setup QR"
                help="Setup is not finished. Open the QR code and scan it on this phone."
                onClick={() => navigate(`/enrollment?device=${device.id}`)}
              />
            )}
            {!isReleased && (
              <ActionCard
                icon={MessageSquare}
                label="Send message"
                help="Show a notice on the customer's phone screen."
                onClick={() => setShowMessageModal(true)}
              />
            )}
          </div>

          {isDealerAdmin && (
            <div className="pt-3 border-t-2 border-paper-300">
              <p className="text-micro font-bold uppercase text-ink-500 mb-2">Other actions</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setShowEditModal(true)} className="btn-secondary text-xs">
                  <Pencil className="w-4 h-4" aria-hidden="true" /> Edit Device
                </button>
                {canReEnroll && (
                  <button
                    type="button"
                    onClick={() => setShowReEnrollModal(true)}
                    title="The phone was factory reset and the app is gone"
                    className="btn-secondary text-xs"
                  >
                    <RefreshCw className="w-4 h-4" aria-hidden="true" /> Re-enroll
                  </button>
                )}
                {!isReleased && !device.noLock && (
                  <button
                    type="button"
                    onClick={() => setShowRestartModal(true)}
                    disabled={actionProcessing || !device.isOnline}
                    title={device.isOnline ? 'Remote device reboot' : 'Device is offline and cannot be rebooted'}
                    className="btn-secondary text-xs"
                  >
                    <RotateCw className="w-4 h-4" aria-hidden="true" /> Restart phone
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* ---------------------------------------------------------- Warnings */}
      {isClosed && (
        <div className="p-4 bg-paper-200 border-2 border-paper-400 rounded-lg">
          <p className="text-sm font-extrabold text-ink-900">Returned: removed from the list</p>
          <p className="text-xs text-ink-700 mt-1 leading-relaxed">
            The customer gave this phone back. Its plan was stopped and the IMEI can be sold again. This page is kept
            only as history.
          </p>
        </div>
      )}

      {isReleased && !isClosed && (
        <div className="p-4 bg-emerald-50 border-2 border-emerald-200 rounded-lg">
          <p className="text-sm font-extrabold text-emerald-900">Released: this phone belongs to the customer</p>
          <p className="text-xs text-emerald-900 mt-1 leading-relaxed">
            It is no longer managed and cannot be locked. The next time the phone connects to the internet, the app
            removes every restriction and reset protection, and the customer can delete the app (app 1.2 or newer;
            on older versions the customer can factory reset the phone instead).
          </p>
        </div>
      )}

      {device.noLock && (
        <div className="p-4 bg-paper-100 border-2 border-paper-300 rounded-lg">
          <p className="text-xs font-extrabold text-ink-900">Sold without a lock</p>
          <p className="text-xs text-ink-700 mt-1 leading-relaxed">
            This phone cannot run the lock app, so it has no QR code and cannot be locked or restricted.
            Installments, payments, reminders and the signed agreement work as for any other sale.
          </p>
        </div>
      )}

      {/*
        A self-lock is not a status change, so it gets its own notice rather
        than being folded into the status badge. The shop needs to know the
        difference: nobody at the counter issued this, and the phone is holding
        itself until it can reach the server again.
      */}
      {device.offlineLockActive && (
        <div className="p-4 bg-amber-50 border-2 border-amber-200 rounded-lg">
          <p className="text-xs font-extrabold text-amber-900">
            This handset restricted itself under the offline rule
          </p>
          <p className="text-xs text-amber-800 mt-1">
            It could not reach the server for longer than the configured limit while an installment was
            overdue, so it applied the restriction on its own
            {device.offlineLockSince ? ` on ${new Date(device.offlineLockSince).toLocaleString()}` : ''}. It
            lifts itself once the phone reaches the server and the account is clear — no unlock command is
            needed for that. Nobody at the counter issued this lock.
          </p>
        </div>
      )}

      {hasTamperAlert && (
        <div className="p-4 bg-rose-50 border-2 border-rose-300 rounded-lg space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-extrabold text-rose-950">Security & hardware integrity alert</p>
                {device.tamperDetectedAt && (
                  <p className="text-micro font-mono text-rose-700">
                    {`Detected ${new Date(device.tamperDetectedAt).toLocaleString()}`}
                  </p>
                )}
              </div>
            </div>
            {isDealerAdmin && (
              <button
                type="button"
                onClick={() => {
                  setClearTamperReason('Handset inspected in shop; confirmed authentic');
                  setShowClearTamperModal(true);
                }}
                className="px-3.5 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-md text-xs font-bold shrink-0 self-start"
              >
                Resolve Alert
              </button>
            )}
          </div>

          {tamperFlags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tamperFlags.map((flag) => (
                <span
                  key={flag}
                  className="inline-flex items-center rounded-full bg-rose-200/80 px-2.5 py-0.5 text-micro font-extrabold text-rose-950"
                >
                  {TAMPER_FLAG_LABELS[flag] ?? flag}
                </span>
              ))}
            </div>
          )}

          {device.tamperReason && (
            <p className="text-xs text-rose-900 leading-relaxed">{device.tamperReason}</p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2 border-t border-rose-200/80 text-xs">
            <div>
              <span className="text-micro font-semibold text-rose-700 block">Registered IMEI</span>
              <span className="font-mono font-bold text-rose-950">{device.imei || device.maskedImei}</span>
            </div>
            <div>
              <span className="text-micro font-semibold text-rose-700 block">Reported IMEI</span>
              <span className="font-mono font-bold text-rose-950">
                {reportedImeiDisplay || 'Not reported'}
              </span>
            </div>
            {Array.isArray(device.reportedImeis) && device.reportedImeis.length > 0 && (
              <div>
                <span className="text-micro font-semibold text-rose-700 block">Reported Slots</span>
                <span className="font-mono font-bold text-rose-950">{device.reportedImeis.join(', ')}</span>
              </div>
            )}
            {device.reportedSerial && (
              <div>
                <span className="text-micro font-semibold text-rose-700 block">Reported Serial</span>
                <span className="font-mono font-bold text-rose-950">{device.reportedSerial}</span>
              </div>
            )}
            {device.enrolledSerial && (
              <div>
                <span className="text-micro font-semibold text-rose-700 block">Serial at Enrollment</span>
                <span className="font-mono font-bold text-rose-950">{device.enrolledSerial}</span>
              </div>
            )}
            {attestedImeis.length > 0 && (
              <div>
                <span className="text-micro font-semibold text-rose-700 block">Chip IMEI (factory)</span>
                <span className="font-mono font-bold text-rose-950">{attestedImeis.join(', ')}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {!device.noLock && !isPending && !isReleased && !isRemoved && device.frpStatus === 'REFUSED' && (
        <div className="p-4 bg-rose-50 border-2 border-rose-300 rounded-lg space-y-1.5">
          <div className="flex items-start gap-2.5 text-xs text-rose-950">
            <ShieldAlert className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm font-extrabold text-rose-950">Reset Protection Refused by Phone OS</p>
              <p className="leading-relaxed">
                {`This handset did not hold OS-level Factory Reset Protection${
                  device.frpError ? ` (${device.frpError})` : ''
                }. A recovery-mode wipe may not ask for your shop Google account. Check Play Services / Android version in person; Android 15+ gives strongest recovery reset protection.`}
              </p>
            </div>
          </div>
        </div>
      )}

      {isStaff && !device.noLock && !isPending && !isReleased && !isRemoved && device.frpStatus === 'NOT_CONFIGURED' && (
        <div className="p-4 bg-amber-50 border-2 border-amber-300 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <p>
              <strong>Factory Reset Protection was off</strong> when this handset last checked in. Add your shop&apos;s
              numeric Google Account ID in Settings so financed phones require it after a recovery reset.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowGoogleIdGuide(true)}
              className="inline-flex items-center gap-1 rounded-md border border-amber-400 bg-white px-2.5 py-1.5 text-xs font-bold text-amber-950 hover:bg-amber-100"
            >
              <HelpCircle className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
              <span>How to get Google Account ID</span>
            </button>
            {isDealerAdmin && (
              <button
                type="button"
                onClick={() => navigate('/settings')}
                className="rounded-md bg-amber-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-800"
              >
                Open Settings
              </button>
            )}
          </div>
        </div>
      )}

      {!device.noLock && !isPending && !isReleased && !isRemoved && (device.isDeviceOwner === false || isSilentOver72h) && (
        <div className="p-4 bg-amber-50 border-2 border-amber-300 rounded-lg space-y-1.5">
          {device.isDeviceOwner === false && (
            <div className="flex items-start gap-2.5 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                DPC is not active as Device Owner — OS-level lock and anti-reset protections cannot be enforced until
                the handset is wiped and re-enrolled.
              </p>
            </div>
          )}
          {isSilentOver72h && (
            <div className="flex items-start gap-2.5 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                This handset has not checked in for over 72 hours — verify whether it is offline, powered off, or
                tampered with.
              </p>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* ------------------------------------------------ Left column */}
        <div className="lg:col-span-1 space-y-5">
          {/* Lock status */}
          <section className="surface p-4 space-y-3" aria-labelledby="lock-status-title">
            <h2 id="lock-status-title" className="text-xs font-bold text-ink-700 uppercase tracking-wider flex items-center gap-2">
              <Lock className="w-4 h-4" aria-hidden="true" /> Lock status
            </h2>
            <div className={`rounded-md border-2 p-3 ${lockState.tone}`}>
              <p className="text-sm font-extrabold text-ink-900" data-testid="lock-state">{lockState.title}</p>
              <p className="text-xs text-ink-700 mt-0.5 leading-relaxed">{lockState.detail}</p>
            </div>
            <div>
              {device.lockReason && isLocked && <Row label="Lock reason:" skip>{device.lockReason}</Row>}
              <Row label="Late installments:">{lateCount}</Row>
              <Row label="Last check-in:">{relativeTime(device.lastCheckInAt)}</Row>
              <Row label="Internet:">{device.isOnline ? 'Online now' : 'Offline'}</Row>
            </div>

            {isDealerAdmin && isManaged && device.status !== 'PENDING' && (
              <div className="pt-3 border-t-2 border-paper-300 space-y-2">
                <p className="text-xs font-extrabold text-ink-900">Phone locked with no internet?</p>
                <p className="text-xs text-ink-700 leading-relaxed">
                  Ask the customer for the 8-digit phone code on the lock screen. You get an unlock code to type into the
                  phone. Record the payment first; a phone still locked here must be unlocked here before a code is given.
                </p>
                <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row gap-2">
                  <input
                    aria-label="Phone code"
                    inputMode="numeric"
                    maxLength={9}
                    value={phoneCode}
                    onChange={(e) => setPhoneCode(e.target.value)}
                    placeholder="1234 5678"
                    className="input flex-1 font-mono"
                  />
                  <button
                    onClick={handleOfflineUnlockCode}
                    disabled={actionProcessing || phoneCode.replace(/[\s-]/g, '').length !== 8}
                    className="btn-secondary text-xs"
                  >
                    Get unlock code
                  </button>
                </div>
                {offlineCode && (
                  <p className="text-sm text-ink-900">
                    Unlock code:{' '}
                    <span data-testid="offline-unlock-code" className="font-mono text-lg font-extrabold tracking-widest">
                      {`${offlineCode.slice(0, 4)} ${offlineCode.slice(4)}`}
                    </span>
                  </p>
                )}
              </div>
            )}
          </section>

          {/* Customer */}
          <section className="surface p-4 space-y-2" aria-labelledby="customer-title">
            <h2 id="customer-title" className="text-xs font-bold text-ink-700 uppercase tracking-wider flex items-center gap-2">
              <User className="w-4 h-4" aria-hidden="true" /> Customer Information
            </h2>
            <div>
              <Row label="Name:" skip>{device.customer?.name || 'N/A'}</Row>
              <Row label="Phone:" skip>{device.customer?.phone || 'N/A'}</Row>
              <Row label="CNIC (Masked):" skip>{device.customer?.cnic}</Row>
              <Row label="Address:" skip>{device.customer?.address}</Row>
              <Row label="Emergency:" skip>{device.customer?.emergencyContactPhone}</Row>
            </div>
            {isStaff && device.customerId && (
              <Link to={`/customers/${device.customerId}`} className="inline-block text-xs font-bold text-ink-900 underline">
                Open customer
              </Link>
            )}
          </section>

          {/* Handset */}
          <section className="surface p-4 space-y-2" aria-labelledby="handset-title">
            <h2 id="handset-title" className="text-xs font-bold text-ink-700 uppercase tracking-wider flex items-center gap-2">
              <Smartphone className="w-4 h-4" aria-hidden="true" /> Phone details
            </h2>
            <div>
              <Row label="Phone:" skip>{device.brand} {device.model}</Row>
              {device.ramStorage && <Row label="Memory:" skip>{device.ramStorage}</Row>}
              {device.color && <Row label="Colour:" skip>{device.color}</Row>}
              <Row label="IMEI:" skip>{device.maskedImei}</Row>
              <Row label="Serial:" skip>{device.serialNumber}</Row>
              <Row label="Android:" skip>{device.osVersion || '—'}</Row>
              <Row label="Lock app:">
                {device.noLock ? 'No DPC app' : device.dpcVersion ? `DPC v${device.dpcVersion}` : 'Not reported yet'}
              </Row>
              <Row label="Battery Level">
                <span className="inline-flex items-center gap-1">
                  <Battery className="w-3.5 h-3.5" aria-hidden="true" />
                  {device.lastCheckInAt && device.batteryLevel != null ? `${device.batteryLevel}%` : '—'}
                </span>
              </Row>
              <Row label="Network">
                <span className="inline-flex items-center gap-1">
                  {device.isOnline ? (
                    <Wifi className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                  ) : (
                    <WifiOff className="w-3.5 h-3.5 text-ink-400" aria-hidden="true" />
                  )}
                  {device.lastCheckInAt ? device.simCarrier || '—' : 'Awaiting phone connection'}
                </span>
              </Row>
              <Row label="Security Status">
                <span className={`inline-flex items-center gap-1 ${securitySummary.color}`}>
                  <SecurityStatusIcon className={`w-3.5 h-3.5 ${securitySummary.iconColor}`} aria-hidden="true" />
                  {securitySummary.label}
                </span>
              </Row>
              {device.securityPatch && <Row label="Patch:" skip>{device.securityPatch}</Row>}
              {attestationLabel && !device.noLock && (
                <Row label="Hardware check:">
                  <span title={device.attestationReason || undefined}>
                    {attestationLabel}
                    {device.attestationStatus === 'VERIFIED' && device.attestedModel ? ` · ${device.attestedModel}` : ''}
                  </span>
                </Row>
              )}
              {!device.noLock && device.frpStatus && (
                <Row label="Reset protection:">
                  <span
                    className={
                      device.frpStatus === 'ACTIVE'
                        ? 'text-emerald-700'
                        : device.frpStatus === 'REFUSED'
                        ? 'text-rose-700'
                        : 'text-amber-700'
                    }
                    title={device.frpError || undefined}
                  >
                    {device.frpStatus === 'ACTIVE'
                      ? 'FRP Protected'
                      : device.frpStatus === 'LEGACY'
                      ? 'FRP Legacy (Android 8–10)'
                      : device.frpStatus === 'REFUSED'
                      ? 'FRP Refused'
                      : 'FRP Off'}
                  </span>
                </Row>
              )}
              {device.isDeviceOwner === false && !device.noLock && (
                <p className="mt-1 text-micro font-bold text-amber-700">Not Device Owner</p>
              )}
            </div>
          </section>

          {/* Owners only, and never for a phone that has no lock or has been released. */}
          {isDealerAdmin && isManaged && !isPending && <FindPhoneCard deviceId={device.id} />}
          {/* How many days late before SMS, calls, apps, then the lock: more days for this one customer. */}
          {isDealerAdmin && isManaged && <RestrictionDaysCard deviceId={device.id} />}
        </div>

        {/* ------------------------------------------------ Right column */}
        <div className="lg:col-span-2 space-y-5">
          {/* Plan */}
          {plan && (
            <section className="surface p-4 space-y-3" aria-labelledby="plan-title">
              <h2 id="plan-title" className="text-xs font-bold text-ink-700 uppercase tracking-wider flex items-center gap-2">
                <CreditCard className="w-4 h-4" aria-hidden="true" /> Installment Plan Details
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6">
                <Row label="Total Device Price:" skip>{money(plan.totalAmount)}</Row>
                <Row label="Down Payment:" skip>{money(plan.downPayment)}</Row>
                <Row label="Monthly Amount:" skip>{money(plan.monthlyInstallment)}</Row>
                <Row label="Progress:">{plan.paidInstallments} of {plan.totalInstallments} Months Paid</Row>
                <Row label="Remaining Balance:" skip>{money(plan.remainingBalance)}</Row>
                {Number(plan.outstandingLateFees || 0) > 0 && (
                  <Row label="Late fees owed:" skip>{money(plan.outstandingLateFees)}</Row>
                )}
              </div>
              {/* Owners only: restructuring rewrites the signed figures. */}
              {isDealerAdmin && planOpen && (
                <button type="button" onClick={() => setShowRestructure(true)} className="btn-secondary text-xs">
                  Restructure plan
                </button>
              )}

              {installments.length > 0 && (
                <div className="pt-2">
                  <h3 className="text-sm font-bold text-ink-900 mb-2">Installment Repayment Schedule</h3>
                  <div className="overflow-x-auto -mx-4 px-4">
                    <table className="w-full min-w-[420px] text-start text-xs border-collapse">
                      <thead>
                        <tr className="border-b-2 border-paper-300 text-ink-500 uppercase text-micro">
                          <th className="py-2 text-start">#</th>
                          <th className="py-2 text-start">Due Date</th>
                          <th className="py-2 text-start">Amount</th>
                          <th className="py-2 text-start">Grace Until</th>
                          <th className="py-2 text-start">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-paper-300">
                        {installments.map((inst: any) => (
                          <tr key={inst.id}>
                            <td className="py-2 font-bold text-ink-700">#{inst.installmentNumber}</td>
                            <td className="py-2 text-ink-700" data-i18n-skip>{inst.dueDate}</td>
                            <td className="py-2 font-bold text-ink-900" data-i18n-skip>{money(inst.amountDue)}</td>
                            <td className="py-2 text-ink-500">
                              <span data-i18n-skip>{inst.graceDate}</span>
                              {isDealerAdmin && inst.status !== 'PAID' && planOpen && (
                                <button type="button" className="btn-ghost ms-2 text-xs underline" onClick={() => setGraceFor(inst)}>
                                  Muhlat dein
                                </button>
                              )}
                            </td>
                            <td className="py-2">
                              <span
                                className={`status-pill text-micro ${
                                  inst.status === 'PAID'
                                    ? 'status-active'
                                    : inst.status === 'OVERDUE'
                                    ? 'status-locked'
                                    : 'status-pending'
                                }`}
                              >
                                {inst.status}
                              </span>
                              {isDealerAdmin && Number(inst.lateFee || 0) - Number(inst.lateFeePaid || 0) > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setWaiveFor(inst)}
                                  className="ms-2 rounded-md border-2 border-ink-900 bg-sun-200 px-2 py-0.5 text-micro font-extrabold text-ink-900 hover:bg-sun-400"
                                >
                                  Waive late fee
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Payments */}
          {plan && (
            <section className="surface p-4 space-y-3" aria-labelledby="payments-title">
              <h2 id="payments-title" className="text-xs font-bold text-ink-700 uppercase tracking-wider flex items-center gap-2">
                <Receipt className="w-4 h-4" aria-hidden="true" /> Payments received
              </h2>
              {payments === null ? (
                <p className="text-xs text-ink-500">Payments could not be loaded.</p>
              ) : payments.length === 0 ? (
                <p className="text-xs text-ink-500">No payments recorded yet.</p>
              ) : (
                <ul className="divide-y divide-paper-300" aria-label="Payments">
                  {payments.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-bold text-ink-900" data-i18n-skip>{shortDate(p.verifiedAt || p.createdAt)}</p>
                        <p className="text-ink-500">
                          {PAYMENT_METHOD_LABELS[p.paymentMethod] ?? p.paymentMethod}
                          {p.receiptNumber ? <span data-i18n-skip>{` · ${p.receiptNumber}`}</span> : null}
                        </p>
                      </div>
                      <div className="text-end shrink-0">
                        <p className="font-extrabold text-ink-900" data-i18n-skip>{money(p.amount)}</p>
                        <span
                          className={`status-pill text-micro ${
                            p.status === 'VERIFIED' ? 'status-active' : p.status === 'PENDING' ? 'status-pending' : 'status-inactive'
                          }`}
                        >
                          {p.status}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {isStaff && (
                <Link to={`/payments?search=${encodeURIComponent(device.customer?.phone || '')}`} className="inline-block text-xs font-bold text-ink-900 underline">
                  All payments
                </Link>
              )}
            </section>
          )}

          {/*
            The consent this device's lock rests on.

            Shown next to the plan rather than buried: a handset that can be
            restricted with nothing signed is the state a shop most needs to
            notice, and the lock will refuse until it is fixed.
          */}
          {contract && (
            <section className="surface p-4 space-y-3" aria-labelledby="agreement-title">
              <h2 id="agreement-title" className="text-xs font-bold text-ink-700 uppercase tracking-wider flex items-center gap-2">
                <FileText className="w-4 h-4" aria-hidden="true" /> Financing Agreement
              </h2>

              {contract.status === 'SIGNED' && contract.hashMatches && contract.planMatches ? (
                <p className="text-xs text-emerald-700 font-bold">
                  Signed by {contract.signerName}
                  {contract.signedAt ? ` on ${new Date(contract.signedAt).toLocaleDateString()}` : ''}
                </p>
              ) : contract.status === 'SIGNED' && contract.hashMatches === false ? (
                <p className="text-xs text-rose-700 font-bold">
                  Signed, but the stored record has been altered since. It must be re-issued and re-signed before
                  this device can be restricted.
                </p>
              ) : contract.status === 'SIGNED' ? (
                <p className="text-xs text-rose-700 font-bold">
                  Signed, but the plan has changed since
                  {contract.planChanges?.length ? ` (${contract.planChanges.join(', ')})` : ''}. It must be
                  re-signed before this device can be restricted.
                </p>
              ) : contract.status === 'VOID' ? (
                <p className="text-xs text-ink-700 font-bold">Voided — this device cannot be restricted.</p>
              ) : (
                <p className="text-xs text-amber-700 font-bold">
                  Not signed. This device cannot be restricted until the customer signs.
                </p>
              )}

              <button onClick={() => navigate(`/contracts/${contract.id}`)} className="btn-primary text-xs">
                {contract.status === 'DRAFT' ? 'Read and sign with the customer' : 'View the agreement'}
              </button>
            </section>
          )}

          {/* Action history */}
          <section className="surface p-4 space-y-4" aria-labelledby="history-title">
            <h2 id="history-title" className="text-sm font-bold text-ink-900 flex items-center gap-2">
              <History className="w-4 h-4" aria-hidden="true" /> Device Action Audit Timeline
            </h2>

            {device.actionLogs && device.actionLogs.length > 0 ? (
              <ul className="space-y-2.5">
                {device.actionLogs.map((log: any) => (
                  <li key={log.id} className="flex items-start gap-3">
                    <span
                      className={`w-3 h-3 rounded-full mt-1.5 shrink-0 ${
                        log.action === 'LOCK' ? 'bg-rose-500' : log.action === 'UNLOCK' ? 'bg-emerald-500' : 'bg-ink-400'
                      }`}
                      aria-hidden="true"
                    ></span>
                    <div className="flex-1 min-w-0 rounded-md border-2 border-paper-300 bg-white p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-1 font-bold text-ink-900">
                        <span>{log.action} Action</span>
                        <span className="text-micro font-normal text-ink-500">
                          {new Date(log.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-ink-700 text-xs mt-1">{log.reason || 'Standard operation executed.'}</p>
                      {/* Before app 1.9.1 these rows said "Push notification sent" and nothing was confirmed. */}
                      {log.action === 'SEND_MESSAGE' && log.reason?.startsWith('Message sent') && (
                        <p className="text-micro text-ink-700 mt-1">
                          {log.deviceAck ? 'Shown on the phone' : 'Not shown on the phone yet'}
                        </p>
                      )}
                      {/* Before app 1.9.3 the button only wrote "Remote restart requested" and nothing restarted. */}
                      {log.action === 'REBOOT' && log.reason?.startsWith('Restart sent') && (
                        <p className="text-micro text-ink-700 mt-1">
                          {log.deviceAck ? 'The phone restarted' : 'The phone has not confirmed the restart yet'}
                        </p>
                      )}
                      <p className="text-micro text-ink-500 mt-1.5">Actor: {log.userName}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-ink-500 py-4 text-center">No previous action logs recorded for this device.</p>
            )}
          </section>
        </div>
      </div>

      {showPayment && plan && (
        <RecordPaymentSheet
          customerId={device.customerId}
          customerName={device.customer?.name || 'Customer'}
          planId={plan.id}
          suggestedAmount={suggestedPayment}
          onClose={() => setShowPayment(false)}
          onRecorded={loadDeviceDetail}
        />
      )}

      {/* MODAL: Lock Confirmation Dialog */}
      {showLockModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white p-6 rounded-3xl max-w-md w-full space-y-4 shadow-overlay border-2 border-ink-900">
            <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-base font-extrabold text-slate-900">Lock this phone?</h3>
              <p className="text-sm text-slate-600 mt-1">
                <strong data-i18n-skip>{device.customer?.name || 'The customer'}</strong> will not be able to use the{' '}
                <strong data-i18n-skip>{device.brand} {device.model}</strong> until you unlock it.
              </p>
            </div>

            <ul className="p-3 rounded-xl bg-slate-50 border-2 border-slate-200 text-xs text-slate-800 space-y-1 list-disc ps-7">
              <li>Emergency calls still work.</li>
              <li>If the phone is offline, the lock applies when it next connects to the internet.</li>
              <li>Unlock it from this page once the customer pays.</li>
            </ul>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Reason for Lock</label>
              <input
                type="text"
                value={lockReason}
                onChange={(e) => setLockReason(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowLockModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleLock}
                disabled={actionProcessing}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold shadow-md"
              >
                {actionProcessing ? 'Executing...' : 'Yes, lock phone'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Unlock Confirmation Dialog */}
      {showUnlockModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white p-6 rounded-3xl max-w-md w-full space-y-4 shadow-overlay border-2 border-ink-900">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
              <Unlock className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-base font-extrabold text-slate-900">Unlock this phone?</h3>
              <p className="text-sm text-slate-600 mt-1">
                The customer can use the <strong data-i18n-skip>{device.brand} {device.model}</strong> again. If the
                phone is offline, the unlock applies when it next connects.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Authorization Note</label>
              <input
                type="text"
                value={unlockReason}
                onChange={(e) => setUnlockReason(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowUnlockModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleUnlock}
                disabled={actionProcessing}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md"
              >
                {actionProcessing ? 'Authorizing...' : 'Yes, unlock phone'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showReEnrollModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white p-6 rounded-3xl max-w-md w-full space-y-4 shadow-overlay border-2 border-ink-900">
            <div className="w-12 h-12 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mx-auto">
              <RefreshCw className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-title font-extrabold text-slate-900">Re-enroll this phone</h3>
              <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                Use this when <strong>{device.brand} {device.model}</strong> was factory reset and the lock app is
                gone. It gets a fresh QR on the same lock, so no new lock is used.
              </p>
            </div>

            <ol className="p-3 rounded-xl bg-slate-50 border-2 border-slate-200 text-sm text-slate-800 space-y-1.5 list-decimal ps-8">
              <li>Factory reset the phone again and stop on the first Welcome screen.</li>
              <li>Do not add a Google account or finish setup.</li>
              <li>Tap 6 times, connect Wi-Fi and scan the new QR.</li>
            </ol>

            {isLocked && (
              <p className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
                This phone is locked now. It comes back unlocked, so lock it again after it connects if money is
                still owed.
              </p>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Reason</label>
              <input
                type="text"
                value={reEnrollReason}
                onChange={(e) => setReEnrollReason(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowReEnrollModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleReEnroll}
                disabled={actionProcessing || reEnrollReason.trim().length < 5}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-md"
              >
                {actionProcessing ? 'Working...' : 'Re-enroll and show QR'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showRestartModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white p-6 rounded-3xl max-w-md w-full space-y-4 shadow-overlay border-2 border-ink-900">
            <div className="w-12 h-12 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center mx-auto">
              <RotateCw className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-title font-extrabold text-slate-900">Restart this phone?</h3>
            </div>

            <ul className="p-3 rounded-xl bg-slate-50 border-2 border-slate-200 text-sm text-slate-800 space-y-1.5 list-disc ps-8">
              <li>The phone switches off and on again at once. Anything the customer has not saved is lost.</li>
              <li>If the phone has a screen lock, it is online again only after the customer opens it.</li>
              <li>During a phone call it waits. If it cannot restart within 10 minutes, the restart is dropped.</li>
            </ul>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowRestartModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleReboot}
                disabled={actionProcessing}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-md"
              >
                {actionProcessing ? 'Working...' : 'Yes, restart'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showReleaseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white p-6 rounded-3xl max-w-md w-full space-y-4 shadow-overlay border-2 border-ink-900">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <ShieldCheck className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-title font-extrabold text-slate-900">Release this phone</h3>
              <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                <strong>{device.brand} {device.model}</strong> will belong to the customer. A plan paid in full does
                this by itself; use this when the balance was settled another way.
              </p>
            </div>

            <ul className="p-3 rounded-xl bg-slate-50 border-2 border-slate-200 text-sm text-slate-800 space-y-1.5 list-disc ps-8">
              <li>The lock, app blocks and reset protection come off when the phone next connects.</li>
              <li>The customer can then delete the app.</li>
              <li className="font-bold text-rose-700">This cannot be undone. To manage the phone again it must be re-enrolled from scratch.</li>
            </ul>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Reason</label>
              <input
                type="text"
                value={releaseReason}
                onChange={(e) => setReleaseReason(e.target.value)}
                placeholder="e.g. Customer paid the full balance in cash"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowReleaseModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleRelease}
                disabled={actionProcessing || releaseReason.trim().length < 5}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-md"
              >
                {actionProcessing ? 'Releasing...' : 'Release phone'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showReturnModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="return-title"
            className="bg-white p-6 rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto space-y-4 shadow-overlay border-2 border-ink-900"
          >
            <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-700 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" aria-hidden="true" />
            </div>

            <div className="text-center">
              <h3 id="return-title" className="text-title font-extrabold text-slate-900">Remove this phone?</h3>
              <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                Use this when <strong data-i18n-skip>{device.brand} {device.model}</strong> came back from the customer.
              </p>
            </div>

            <ul className="p-3 rounded-xl bg-slate-50 border-2 border-slate-200 text-sm text-slate-800 space-y-1.5 list-disc ps-8">
              <li>The phone leaves the list, and you can sell the same IMEI again.</li>
              <li>Its plan is cancelled: no more reminders, late fees or locks for this customer.</li>
              <li>The lock comes off the phone the next time it connects.</li>
              <li>Payments, the agreement and the history are kept. Nothing is deleted.</li>
            </ul>

            {planOpen && Number(plan?.remainingBalance || 0) > 0 && (
              <p className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900" data-testid="return-balance">
                <span>Still owed on this plan, which will be cancelled:</span>{' '}
                <strong data-i18n-skip>{money(Number(plan.remainingBalance) + Number(plan.outstandingLateFees || 0))}</strong>
              </p>
            )}

            <div>
              <label htmlFor="return-reason" className="block text-xs font-semibold text-slate-700 mb-1">Reason</label>
              <input
                id="return-reason"
                type="text"
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
                placeholder="e.g. Customer returned the phone"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="return-last4" className="block text-xs font-semibold text-slate-700 mb-1">
                Type the last 4 digits of the IMEI to confirm
              </label>
              <input
                id="return-last4"
                inputMode="numeric"
                maxLength={4}
                value={returnLast4}
                onChange={(e) => setReturnLast4(e.target.value.replace(/\D/g, ''))}
                placeholder="0000"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-mono tracking-widest focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowReturnModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleReturn}
                disabled={actionProcessing || returnReason.trim().length < 5 || returnLast4.length !== 4}
                className="px-5 py-2 bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-md"
              >
                {actionProcessing ? 'Removing...' : 'Yes, remove phone'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Send Message Dialog */}
      {showMessageModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white p-6 rounded-3xl max-w-md w-full space-y-4 shadow-overlay border-2 border-ink-900">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <MessageSquare className="w-4 h-4 text-blue-600" /> Send Push Notification Alert
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Notification Title</label>
              <input
                type="text"
                value={messageTitle}
                onChange={(e) => setMessageTitle(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Message Body</label>
              <textarea
                rows={3}
                value={messageContent}
                onChange={(e) => setMessageContent(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowMessageModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleSendMessage}
                disabled={actionProcessing}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" /> Send to Device
              </button>
            </div>
          </div>
        </div>
      )}

      {showEditModal && (
        <EditDeviceModal
          device={device}
          onClose={() => setShowEditModal(false)}
          onSaved={loadDeviceDetail}
        />
      )}

      {showClearTamperModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white p-6 rounded-3xl max-w-md w-full space-y-4 shadow-overlay border-2 border-ink-900">
            <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-700 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-title font-extrabold text-slate-900">Resolve Security Alert</h3>
              <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                Clear the active security alert once the handset has been inspected. Existing lock status will not
                change.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Inspection Note</label>
              <input
                type="text"
                value={clearTamperReason}
                onChange={(e) => setClearTamperReason(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowClearTamperModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleClearTamperAlert}
                disabled={actionProcessing || clearTamperReason.trim().length < 5}
                className="px-5 py-2 bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-md"
              >
                {actionProcessing ? 'Working...' : 'Resolve Alert'}
              </button>
            </div>
          </div>
        </div>
      )}

      <GoogleIdGuideModal
        isOpen={showGoogleIdGuide}
        onClose={() => setShowGoogleIdGuide(false)}
        onGoToSettings={isDealerAdmin ? () => navigate('/settings') : undefined}
      />
      {showRestructure && device.plan && (
        <RestructurePlanModal
          plan={device.plan}
          installments={device.installments ?? []}
          onClose={() => setShowRestructure(false)}
          onDone={(message) => {
            setShowRestructure(false);
            showToast(message, 'success');
            loadDeviceDetail();
          }}
        />
      )}
      {graceFor && <ExtendGraceModal installment={graceFor} onClose={()=>setGraceFor(null)} onDone={message=>{setGraceFor(null);showToast(message,'success');loadDeviceDetail();}} />}
      {waiveFor && (
        <WaiveLateFeeModal
          installment={waiveFor}
          onClose={() => setWaiveFor(null)}
          onDone={(message) => {
            setWaiveFor(null);
            showToast(message, 'success');
            loadDeviceDetail();
          }}
        />
      )}
    </div>
  );
};
