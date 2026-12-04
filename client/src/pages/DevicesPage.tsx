import React, { useEffect, useState } from 'react';
import { ApiService } from '../services/api.js';
import { useAuth } from '../context/AuthContext.js';
import { Smartphone, Search, ShieldAlert, AlertTriangle, PlusCircle, ChevronRight, WifiOff } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { AddCustomerWizardModal } from '../components/modals/AddCustomerWizardModal.js';
import { Pagination } from '../components/ui/Pagination.js';
import { ExportButton } from '../components/ui/ExportButton.js';
import { DeviceStatusBadge } from '../components/devices/DeviceStatusBadge.js';
import { usePagination } from '../hooks/usePagination.js';
import { csvMoney, csvDateTime, CsvColumn } from '../utils/csv.js';
import { money, shortDate } from '../utils/format.js';
import { PHONE_BRANDS } from '../utils/brands.js';

/**
 * Every phone the shop has sold on installments, one row each.
 *
 * A row is a link: tapping anywhere on it opens that phone's own page, where
 * every action lives. The list itself only answers "whose phone, which phone,
 * how is it doing, when is the next payment, how much is still owed".
 */

const RETURNED = 'RETURNED';

/** The status filters, in the words the counter uses. The value is what the server expects. */
const STATUS_TABS: Array<{ value: string; label: string }> = [
  { value: 'ALL', label: 'All phones' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'OVERDUE', label: 'Late' },
  { value: 'LOCKED', label: 'Locked' },
  { value: 'SETUP_PENDING', label: 'Setup pending' },
  { value: 'INACTIVE', label: 'Released' },
  // Not a server status: phones taken back and removed from the list (closed registrations).
  { value: RETURNED, label: 'Returned' },
];

export const DevicesPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialStatus = searchParams.get('status') || 'ALL';
  const initialSearch = searchParams.get('search') || '';
  const initialTamper = searchParams.get('tamper') === 'true';
  const initialSilent = searchParams.get('silent') === 'true';
  const initialFrpRefused = searchParams.get('frp') === 'refused';

  const { selectedDealerId, showToast, isStaff } = useAuth();

  const [devices, setDevices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [activeStatusTab, setActiveStatusTab] = useState<string>(initialStatus);
  const [selectedBrand, setSelectedBrand] = useState<string>('ALL');
  const [tamperOnly, setTamperOnly] = useState<boolean>(initialTamper);
  const [silentOnly, setSilentOnly] = useState<boolean>(initialSilent);
  const [frpRefusedOnly, setFrpRefusedOnly] = useState<boolean>(initialFrpRefused);
  const [showAddWizard, setShowAddWizard] = useState(false);

  // Declared after the filters it watches, so changing any of them resets to page 1.
  const paged = usePagination([searchQuery, activeStatusTab, selectedBrand, tamperOnly, silentOnly, frpRefusedOnly, selectedDealerId]);

  /**
   * Single source of truth for the device query, so the list and the CSV
   * export can never drift apart and hand the user a differently-filtered file.
   */
  const deviceQuery = (extra: Record<string, unknown>) => ({
    search: searchQuery || undefined,
    status: activeStatusTab === 'ALL' || activeStatusTab === RETURNED ? undefined : activeStatusTab,
    // Returned phones are left out of every other view by the server.
    closed: activeStatusTab === RETURNED ? 'true' : undefined,
    brand: selectedBrand === 'ALL' ? undefined : selectedBrand,
    tamper: tamperOnly ? 'true' : undefined,
    silent: silentOnly ? 'true' : undefined,
    frp: frpRefusedOnly ? 'refused' : undefined,
    dealerId: selectedDealerId,
    ...extra,
  });

  const deviceCsvColumns: CsvColumn<any>[] = [
    { header: 'Brand', value: (d) => d.brand },
    { header: 'Model', value: (d) => d.model },
    { header: 'IMEI', value: (d) => d.imei ?? d.maskedImei },
    { header: 'Status', value: (d) => d.status },
    { header: 'Customer', value: (d) => d.customerName },
    { header: 'Customer Phone', value: (d) => d.customerPhone },
    { header: 'Monthly Installment (PKR)', value: (d) => csvMoney(d.monthlyAmount) },
    { header: 'Remaining Balance (PKR)', value: (d) => csvMoney(d.remainingBalance) },
    { header: 'Next Due Date', value: (d) => d.nextDueDate ?? '' },
    { header: 'Overdue Installments', value: (d) => d.overdueCount ?? 0 },
    { header: 'Online', value: (d) => (d.isOnline ? 'Yes' : 'No') },
    { header: 'Battery %', value: (d) => d.batteryLevel },
    { header: 'Last Seen', value: (d) => csvDateTime(d.lastSeen) },
  ];

  const loadDevices = async () => {
    try {
      setLoading(true);
      const data = await ApiService.getDevices(deviceQuery(paged.params));
      setDevices(data.data);
      paged.setPagination(data.pagination);
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setTamperOnly(searchParams.get('tamper') === 'true');
    setSilentOnly(searchParams.get('silent') === 'true');
    setFrpRefusedOnly(searchParams.get('frp') === 'refused');
  }, [searchParams]);

  useEffect(() => {
    loadDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDealerId, activeStatusTab, selectedBrand, tamperOnly, silentOnly, frpRefusedOnly, paged.page, paged.limit]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadDevices();
  };

  const toggleParam = (key: string, on: boolean, value: string) => {
    const nextParams = new URLSearchParams(searchParams);
    if (on) nextParams.set(key, value);
    else nextParams.delete(key);
    setSearchParams(nextParams, { replace: true });
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Phones</p>
          <h1 className="mt-1 text-display text-ink-900">Phones sold on installments</h1>
          <p className="mt-1 max-w-2xl text-body text-ink-500">Tap a phone to see its details, take a payment, or lock it.</p>
        </div>

        <div className="flex items-center gap-3">
          <ExportButton
            fetchPage={(p) => ApiService.getDevices(deviceQuery(p))}
            columns={deviceCsvColumns}
            filenamePrefix="devices"
          />
          {isStaff && (
            <button onClick={() => setShowAddWizard(true)} className="btn-primary">
              <PlusCircle className="w-4 h-4" aria-hidden="true" /> Add Financed Device
            </button>
          )}
        </div>
      </div>

      {/* Search & filters */}
      <div className="surface p-3 sm:p-4 space-y-3">
        <form onSubmit={handleSearchSubmit} className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-ink-400 absolute start-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search phones"
              placeholder="Search by customer name, device model, or IMEI..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="input ps-9"
            />
          </div>
          <select
            aria-label="Brand"
            value={selectedBrand}
            onChange={(e) => setSelectedBrand(e.target.value)}
            className="input sm:w-44"
          >
            <option value="ALL">All Brands</option>
            {PHONE_BRANDS.map((b) => (
              <option key={b.value} value={b.value}>{b.label}</option>
            ))}
          </select>
        </form>

        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none" role="group" aria-label="Show phones that are">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              onClick={() => setActiveStatusTab(tab.value)}
              aria-pressed={activeStatusTab === tab.value}
              className={`px-3 py-1.5 rounded-md border-2 text-xs font-bold whitespace-nowrap transition-colors ${
                activeStatusTab === tab.value
                  ? 'bg-ink-900 border-ink-900 text-white'
                  : 'bg-white border-paper-300 text-ink-700 hover:border-ink-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
          <button
            onClick={() => {
              const next = !tamperOnly;
              setTamperOnly(next);
              toggleParam('tamper', next, 'true');
            }}
            aria-pressed={tamperOnly}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border-2 text-xs font-bold whitespace-nowrap ${
              tamperOnly ? 'bg-rose-600 border-rose-600 text-white' : 'bg-rose-50 border-rose-200 text-rose-700'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Tamper Alerts</span>
          </button>
          <button
            onClick={() => {
              const next = !silentOnly;
              setSilentOnly(next);
              toggleParam('silent', next, 'true');
            }}
            aria-pressed={silentOnly}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border-2 text-xs font-bold whitespace-nowrap ${
              silentOnly ? 'bg-ink-900 border-ink-900 text-white' : 'bg-white border-paper-300 text-ink-700'
            }`}
          >
            <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Offline 3+ days</span>
          </button>
          <button
            onClick={() => {
              const next = !frpRefusedOnly;
              setFrpRefusedOnly(next);
              toggleParam('frp', next, 'refused');
            }}
            aria-pressed={frpRefusedOnly}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border-2 text-xs font-bold whitespace-nowrap ${
              frpRefusedOnly ? 'bg-amber-700 border-amber-700 text-white' : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
            <span>FRP Risk</span>
          </button>
        </div>
      </div>

      {/* The list */}
      <div className="surface overflow-hidden">
        {loading ? (
          <div className="py-16 text-center text-xs text-ink-500 flex items-center justify-center gap-2 font-medium">
            <span className="w-4 h-4 rounded-full border-2 border-ink-900 border-t-transparent animate-spin"></span>
            Loading portfolio devices...
          </div>
        ) : devices.length === 0 ? (
          <div className="py-16 px-4 text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-paper-200 text-ink-400 flex items-center justify-center mx-auto">
              <Smartphone className="w-6 h-6" aria-hidden="true" />
            </div>
            <h3 className="text-sm font-bold text-ink-900">No Financed Devices Found</h3>
            <p className="text-xs text-ink-500 max-w-sm mx-auto">
              Add your first financed device to start managing installments, monitoring status, and securing hardware.
            </p>
            {/* A customer with no phone on record must not be handed the sale form. */}
            {isStaff && (
              <button onClick={() => setShowAddWizard(true)} className="btn-primary">
                Add Device Now
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Column names, for wide screens only; on a phone each row labels itself. */}
            <div
              className="hidden md:grid grid-cols-12 gap-3 px-4 py-2 border-b-2 border-ink-900 bg-paper-200/60 text-micro font-extrabold uppercase tracking-wider text-ink-500"
              aria-hidden="true"
            >
              <span className="col-span-4">Customer & phone</span>
              <span className="col-span-3">Status</span>
              <span className="col-span-2">Next payment</span>
              <span className="col-span-2 text-end">Still owed</span>
              <span className="col-span-1"></span>
            </div>
            <ul className="divide-y-2 divide-paper-300" aria-label="Phones">
              {devices.map((d) => (
                <li key={d.id}>
                  <DeviceRow device={d} />
                </li>
              ))}
            </ul>
            <Pagination
              pagination={paged.pagination}
              onPageChange={paged.setPage}
              onLimitChange={paged.setLimit}
              itemLabel="devices"
              disabled={loading}
            />
          </>
        )}
      </div>

      {showAddWizard && (
        <AddCustomerWizardModal
          onClose={() => setShowAddWizard(false)}
          onSuccess={() => {
            setShowAddWizard(false);
            loadDevices();
          }}
        />
      )}
    </div>
  );
};

/** One phone in the list. The whole row is the link to its page. */
const DeviceRow: React.FC<{ device: any }> = ({ device: d }) => {
  const isPending = d.status === 'PENDING' || d.status === 'ENROLLED';
  const hasTamper = (d.tamperFlags?.length ?? 0) > 0 || Boolean(d.tamperDetectedAt);
  const lastContactIso = d.lastCheckInAt || d.lastSeen;
  const lastContactMs = lastContactIso ? Date.parse(lastContactIso) : NaN;
  const isSilent72h =
    !d.noLock &&
    !isPending &&
    d.status !== 'INACTIVE' &&
    d.status !== 'REMOVED' &&
    Number.isFinite(lastContactMs) &&
    Date.now() - lastContactMs >= 72 * 3_600_000;
  const lateCount = Number(d.overdueCount ?? 0);

  return (
    <Link
      to={`/devices/${d.id}`}
      data-testid={`device-row-${d.id}`}
      className="group grid grid-cols-2 md:grid-cols-12 gap-x-3 gap-y-2 px-4 py-3.5 hover:bg-sun-100/60 focus:bg-sun-100/60 focus:outline-none transition-colors"
    >
      {/* Customer and phone */}
      <div className="col-span-2 md:col-span-4 min-w-0 flex items-start gap-3">
        <div className="w-9 h-9 rounded-md border-2 border-ink-900 bg-white flex items-center justify-center shrink-0">
          <Smartphone className="w-4 h-4 text-ink-700" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <p className="font-extrabold text-ink-900 truncate" data-i18n-skip>{d.customerName}</p>
          <p className="text-xs text-ink-700 truncate" data-i18n-skip>{d.brand} {d.model}</p>
          <p className="text-micro font-mono text-ink-500 truncate" data-i18n-skip>IMEI {d.maskedImei ?? d.imei}</p>
        </div>
      </div>

      {/* Status and warnings */}
      <div className="col-span-2 md:col-span-3 flex flex-wrap items-start gap-1.5">
        <DeviceStatusBadge device={d} />
        {hasTamper && (
          <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 text-micro font-bold text-rose-700">
            <ShieldAlert className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>Tamper Alert</span>
          </span>
        )}
        {!hasTamper && isSilent72h && (
          <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-micro font-bold text-amber-800">
            <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>{'Silent (>72h)'}</span>
          </span>
        )}
        {!d.noLock && d.frpStatus === 'REFUSED' && (
          <span title={d.frpError || undefined} className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 text-micro font-bold text-rose-800">
            <ShieldAlert className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>FRP Refused</span>
          </span>
        )}
        {!d.noLock && d.frpStatus === 'LEGACY' && (
          <span title={d.frpError || undefined} className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-micro font-bold text-amber-800">
            <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>FRP Legacy</span>
          </span>
        )}
      </div>

      {/* Next payment */}
      <div className="md:col-span-2">
        <p className="md:hidden text-micro font-bold uppercase text-ink-500">Next payment</p>
        <p className="text-xs font-bold text-ink-900">{d.nextDueDate ? shortDate(d.nextDueDate) : 'All paid'}</p>
        {lateCount > 0 && (
          <p className="text-micro font-bold text-rose-700">
            {lateCount === 1 ? '1 installment late' : `${lateCount} installments late`}
          </p>
        )}
      </div>

      {/* Still owed */}
      <div className="md:col-span-2 text-end md:text-end">
        <p className="md:hidden text-micro font-bold uppercase text-ink-500">Still owed</p>
        <p className="text-sm font-extrabold text-ink-900" data-i18n-skip>{money(d.remainingBalance)}</p>
        {Number(d.monthlyAmount) > 0 && (
          <p className="text-micro text-ink-500"><span data-i18n-skip>{money(d.monthlyAmount)}</span> / month</p>
        )}
      </div>

      <div className="hidden md:flex md:col-span-1 items-center justify-end text-ink-500 group-hover:text-ink-900">
        <span className="text-xs font-bold me-1">Open</span>
        <ChevronRight className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
      </div>
    </Link>
  );
};
