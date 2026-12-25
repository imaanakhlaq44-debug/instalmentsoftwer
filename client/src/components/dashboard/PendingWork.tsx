import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardList, ArrowRight, X, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { ApiService } from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.js';
import { AddCustomerWizardModal } from '../modals/AddCustomerWizardModal.js';
import type { SaleDraft } from '../../utils/saleDraft.js';

/**
 * Work the counter started and did not finish: sale forms saved half-way, and
 * sales registered whose phone was never set up.
 *
 * Either can be deleted. A saved form is simply thrown away. A phone awaiting
 * setup is a registered sale, so deleting it closes the registration on the
 * server (owner only): the plan is cancelled, the QR stops working and the
 * IMEI is free again. That record is kept as history, never erased.
 */

const PENDING_REASONS = ['Sale cancelled', 'Customer did not take the phone', 'Entered by mistake'];

export function PendingWork({ disabled = false }: { disabled?: boolean }) {
  const { selectedDealerId, isStaff, isDealerAdmin, showToast } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SaleDraft | null>(null);
  const [data, setData] = useState<{ drafts: SaleDraft[]; devices: any[] }>({ drafts: [], devices: [] });
  const [error, setError] = useState('');
  /** The id of the item being deleted, while the request is out. */
  const [deleting, setDeleting] = useState<string | null>(null);
  /** The saved form waiting for "Yes, delete". */
  const [confirmDraft, setConfirmDraft] = useState<string | null>(null);
  /** The pending phone whose delete panel is open, and what has been typed into it. */
  const [confirmDevice, setConfirmDevice] = useState<string | null>(null);
  const [reason, setReason] = useState(PENDING_REASONS[0]);
  const [last4, setLast4] = useState('');
  const closeButton = useRef<HTMLButtonElement>(null);

  const load = async () => {
    if (!isStaff) return;
    try {
      setData(await ApiService.getPendingWork(selectedDealerId));
      setError('');
    } catch {
      setError('Could not load pending work. Please retry.');
    }
  };

  useEffect(() => {
    if (!isStaff) return;
    let live = true;
    void ApiService.getPendingWork(selectedDealerId)
      .then((d) => {
        if (live) setData(d);
      })
      .catch(() => {
        if (live) setError('Could not load pending work. Please retry.');
      });
    const refresh = () => {
      void load();
    };
    window.addEventListener('almas:pending-work-changed', refresh);
    return () => {
      live = false;
      window.removeEventListener('almas:pending-work-changed', refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDealerId, isStaff]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', key);
      prev?.focus();
    };
  }, [open]);

  if (!isStaff) return null;

  const deleteDraft = async (id: string) => {
    setDeleting(id);
    try {
      await ApiService.discardSaleDraft(id);
      setConfirmDraft(null);
      showToast('Saved form deleted.', 'success');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not discard pending work.', 'error');
    } finally {
      setDeleting(null);
    }
  };

  const deletePendingPhone = async (id: string) => {
    setDeleting(id);
    try {
      await ApiService.closeRegistration(id, { reason, confirmImeiLast4: last4 });
      setConfirmDevice(null);
      showToast('Pending phone deleted. Its setup code no longer works.', 'success');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not delete this phone.', 'error');
    } finally {
      setDeleting(null);
    }
  };

  const count = data.drafts.length + data.devices.length;

  return (
    <>
      {/* With work waiting it turns yellow and says how much, so it reads as a to-do, not a menu item. */}
      <button
        type="button"
        className={`btn-secondary w-full justify-between ${count > 0 ? '!bg-sun-200' : ''}`}
        disabled={disabled}
        data-pending-count={count}
        onClick={() => {
          setOpen(true);
          void load();
        }}
      >
        <span className="inline-flex flex-wrap items-center gap-x-2 text-start">
          <ClipboardList className="h-4 w-4" aria-hidden="true" />
          <span>Pending work</span>
          {count > 0 && (
            <span className="text-caption font-bold text-ink-700">
              {count === 1 ? '1 task unfinished' : `${count} tasks unfinished`}
            </span>
          )}
        </span>
        <ArrowRight className="h-4 w-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
      </button>

      {open &&
        createPortal(
          <div className="fixed inset-0 z-[80] grid place-items-center bg-ink-900/60 p-4">
            <section
              role="dialog"
              aria-modal="true"
              aria-label="Pending work"
              className="surface max-h-[90dvh] w-full max-w-2xl space-y-5 overflow-y-auto p-5"
            >
              <header className="flex items-center justify-between">
                <h2 className="text-title font-black">Pending work</h2>
                <button
                  ref={closeButton}
                  type="button"
                  className="btn-secondary p-2"
                  aria-label="Close pending work"
                  onClick={() => setOpen(false)}
                >
                  <X className="h-5 w-5" />
                </button>
              </header>

              {error && (
                <div role="alert">
                  <p>{error}</p>
                  <button type="button" className="btn-secondary mt-2" onClick={() => void load()}>
                    Try again
                  </button>
                </div>
              )}

              {/* ------------------------------------------------ saved forms */}
              <h3 className="font-bold">Saved sale forms</h3>
              {!data.drafts.length && <p className="text-caption text-ink-500">No saved sale forms.</p>}
              {data.drafts.map((d) => {
                const name = d.data.form.customerName || d.data.form.customerCnic || 'Untitled sale';
                return (
                  <article key={d.id} className="rounded-xl border-2 border-ink-900 bg-paper-50 p-4" data-testid={`draft-${d.id}`}>
                    <p className="font-bold" data-i18n-skip>{name}</p>
                    <p className="text-caption" data-i18n-skip>
                      {[d.data.form.brand, d.data.form.model].filter(Boolean).join(' ')}
                    </p>
                    {confirmDraft === d.id ? (
                      <div className="mt-3 rounded-md border-2 border-rose-300 bg-rose-50 p-3 space-y-2">
                        <p className="text-caption font-bold text-rose-900">Delete this saved form? What was typed in it is lost.</p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="btn bg-rose-700 text-white border-2 border-rose-800 text-caption"
                            disabled={!!deleting}
                            onClick={() => void deleteDraft(d.id)}
                          >
                            {deleting === d.id ? 'Deleting…' : 'Yes, delete'}
                          </button>
                          <button type="button" className="btn-ghost text-caption" onClick={() => setConfirmDraft(null)}>
                            No, keep it
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn-primary text-caption"
                          onClick={() => {
                            setOpen(false);
                            setDraft(d);
                          }}
                        >
                          Continue sale
                        </button>
                        <button
                          type="button"
                          className="btn-secondary text-caption text-rose-700"
                          disabled={!!deleting}
                          onClick={() => setConfirmDraft(d.id)}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}

              {/* ------------------------------------------------ phones awaiting setup */}
              <h3 className="font-bold">Phones awaiting setup</h3>
              {!data.devices.length && <p className="text-caption text-ink-500">No phones awaiting setup.</p>}
              {data.devices.map((d) => (
                <article key={d.id} className="rounded-xl border-2 border-ink-900 bg-sun-100 p-4" data-testid={`pending-phone-${d.id}`}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-bold" data-i18n-skip>{d.brand} {d.model}</p>
                      <p className="text-caption" data-i18n-skip>{d.customer?.name}</p>
                      {d.maskedImei && <p className="text-caption font-mono" data-i18n-skip>IMEI {d.maskedImei}</p>}
                      <p className="text-caption">Setup pending</p>
                    </div>
                    {confirmDevice !== d.id && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn-secondary text-caption"
                          onClick={() => {
                            setOpen(false);
                            navigate('/enrollment?device=' + encodeURIComponent(d.id));
                          }}
                        >
                          Continue setup
                        </button>
                        {isDealerAdmin && (
                          <button
                            type="button"
                            className="btn-secondary text-caption text-rose-700"
                            disabled={!!deleting}
                            onClick={() => {
                              setReason(PENDING_REASONS[0]);
                              setLast4('');
                              setConfirmDevice(d.id);
                            }}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {confirmDevice === d.id && (
                    <div className="mt-3 rounded-md border-2 border-rose-300 bg-rose-50 p-3 space-y-2.5">
                      <p className="text-caption font-bold text-rose-900">Delete this pending phone?</p>
                      <ul className="list-disc ps-5 text-caption text-rose-900 space-y-0.5">
                        <li>The sale is cancelled and its setup code stops working.</li>
                        <li>The same IMEI can be registered again.</li>
                        <li>Its record is kept as history.</li>
                      </ul>
                      <div>
                        <label htmlFor={`pw-reason-${d.id}`} className="field-label">Reason</label>
                        <select
                          id={`pw-reason-${d.id}`}
                          className="input"
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        >
                          {PENDING_REASONS.map((r) => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`pw-last4-${d.id}`} className="field-label">
                          Type the last 4 digits of the IMEI to confirm
                        </label>
                        <input
                          id={`pw-last4-${d.id}`}
                          className="input font-mono tracking-widest"
                          inputMode="numeric"
                          maxLength={4}
                          placeholder="0000"
                          value={last4}
                          onChange={(e) => setLast4(e.target.value.replace(/\D/g, ''))}
                        />
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn bg-rose-700 text-white border-2 border-rose-800 text-caption"
                          disabled={!!deleting || last4.length !== 4}
                          onClick={() => void deletePendingPhone(d.id)}
                        >
                          {deleting === d.id ? 'Deleting…' : 'Yes, delete'}
                        </button>
                        <button type="button" className="btn-ghost text-caption" onClick={() => setConfirmDevice(null)}>
                          No, keep it
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              ))}
              {!isDealerAdmin && data.devices.length > 0 && (
                <p className="text-caption text-ink-500">Only the shop owner can delete a pending phone.</p>
              )}
            </section>
          </div>,
          document.body
        )}

      {draft && (
        <AddCustomerWizardModal
          key={draft.id}
          initialDraft={draft}
          onClose={() => {
            setDraft(null);
            void load();
          }}
          onSuccess={() => void load()}
        />
      )}
    </>
  );
}
