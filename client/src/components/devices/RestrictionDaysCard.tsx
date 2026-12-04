import React, { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { ApiService, type RestrictionDays, type RestrictionDaysView } from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.js';

const STEPS: ReadonlyArray<[keyof RestrictionDays, string]> = [
  ['sms', 'SMS off'],
  ['calls', 'Outgoing calls off'],
  ['apps', 'Social & video apps off'],
  ['lock', 'Full lock'],
];

const inOrder = (d: RestrictionDays) => d.sms >= 1 && d.sms < d.calls && d.calls < d.apps && d.apps < d.lock && d.lock <= 90;

/**
 * After how many days late this one phone loses SMS, calls, apps, then locks.
 *
 * The shop may give this customer more days at any time. Fewer days than the
 * customer signed for would need a new agreement, so the server refuses that
 * and the boxes never go below the signed number.
 */
export const RestrictionDaysCard: React.FC<{ deviceId: string }> = ({ deviceId }) => {
  const { showToast } = useAuth();
  const [view, setView] = useState<RestrictionDaysView | null>(null);
  const [days, setDays] = useState<RestrictionDays | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    ApiService.getRestrictionDays(deviceId)
      .then((v) => {
        if (!live) return;
        setView(v);
        setDays(v.effective);
      })
      .catch(() => {
        /* The card simply stays hidden when the server has nothing to show. */
      });
    return () => {
      live = false;
    };
  }, [deviceId]);

  if (!view) return null;

  const save = async (body: RestrictionDays | { reset: true }) => {
    try {
      setSaving(true);
      const next = await ApiService.setRestrictionDays(deviceId, body);
      setView(next);
      setDays(next.effective);
      showToast('Saved. The phone picks up the new days the next time it connects.', 'success');
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const belowSigned = !!days && !!view.signed && STEPS.some(([k]) => days[k] < view.signed![k]);
  const valid = !!days && inOrder(days) && !belowSigned;

  return (
    <div className="bg-white p-5 rounded-3xl border border-slate-200/80 shadow-card space-y-3">
      <h2 className="text-xs font-bold text-slate-600 uppercase tracking-wider flex items-center gap-2">
        <CalendarClock className="w-4 h-4 text-blue-600" /> Late installment: days for this phone
      </h2>

      {!view.applies || !days ? (
        <p className="text-xs text-slate-600 leading-relaxed">{view.reason}</p>
      ) : (
        <>
          <p className="text-xs text-slate-600 leading-relaxed">
            You can give this customer more days at any time. Fewer days than the customer signed for need a new
            agreement, so the smallest number allowed is shown under each box.
          </p>
          {!view.shopEnabled && (
            <p className="text-xs font-bold text-amber-700">
              Late-installment steps are switched off in Settings, so these days do nothing yet.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            {STEPS.map(([key, label]) => (
              <label key={key} className="block rounded-xl border bg-slate-50 p-2.5">
                <span className="block text-xs font-bold text-slate-700">{label}</span>
                <span className="mt-1 flex items-center gap-1.5">
                  <input
                    type="number"
                    min={view.signed?.[key] ?? 1}
                    max={90}
                    aria-label={`${label} for this phone after days late`}
                    value={days[key]}
                    onChange={(e) => setDays({ ...days, [key]: Math.max(1, Math.min(90, Number(e.target.value) || 1)) })}
                    className="w-16 rounded-lg border px-2 py-1 text-sm font-bold text-slate-900"
                  />
                  <span className="text-xs text-slate-500">days late</span>
                </span>
                {view.signed && (
                  <span className="mt-1 block text-[11px] text-slate-500">{`Signed: ${view.signed[key]} days`}</span>
                )}
              </label>
            ))}
          </div>
          {belowSigned ? (
            <p className="text-xs font-bold text-red-600">
              Fewer days than the customer signed for need a new agreement.
            </p>
          ) : !inOrder(days) ? (
            <p className="text-xs font-bold text-red-600">
              Each stage must start later than the one before it, and the lock within 90 days.
            </p>
          ) : null}
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={() => save(days)}
              disabled={saving || !valid}
              className="flex-1 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold"
            >
              {saving ? 'Saving…' : 'Save days for this phone'}
            </button>
            {view.phone && (
              <button
                type="button"
                onClick={() => save({ reset: true })}
                disabled={saving}
                className="flex-1 py-2 border-2 border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-xl text-xs font-bold text-slate-800"
              >
                Use the shop settings again
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
};
