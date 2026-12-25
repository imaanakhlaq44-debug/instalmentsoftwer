import React from 'react';
import { AlertTriangle, Check, UserCheck, X } from 'lucide-react';

import { money } from '../../utils/format.js';

/** A customer the shop already has, found by CNIC or by mobile number. */
export interface CustomerOnFile {
  name: string;
  phonesOnFile: number;
  overdueInstallments: number;
  cnicMasked?: string;
  phones?: string[];
  outstandingBalance?: number;
}

interface Props {
  id: string;
  title: string;
  hint: string;
  records: CustomerOnFile[];
  accepted: boolean;
  onAccept: () => void;
  onReject: () => void;
}

/**
 * The earlier record behind a repeated CNIC or mobile number, with the counter's
 * decision: Accept carries on with it, Reject clears the box to type another.
 */
export const RecordOnFile: React.FC<Props> = ({ id, title, hint, records, accepted, onAccept, onReject }) => (
  <div id={id} role="status" className={`rounded-md border-2 border-ink-900 p-4 ${accepted ? 'bg-mint-100' : 'bg-sun-100'}`}>
    <div className="flex items-start gap-3">
      <UserCheck className="mt-0.5 h-5 w-5 shrink-0 text-positive-700" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-extrabold text-ink-900">{title}</p>
        {records.map((record, index) => (
          <div key={index} className={index ? 'mt-3 border-t-2 border-dashed border-ink-300 pt-3' : ''}>
            <p className="mt-0.5 text-lede font-black text-ink-900" data-i18n-skip>{record.name}</p>
            {record.cnicMasked && (
              <p className="mt-1 text-caption text-ink-700">
                <span>CNIC number</span>: <bdi className="font-mono" data-i18n-skip>{record.cnicMasked}</bdi>
              </p>
            )}
            <p className="mt-1 text-caption text-ink-700">
              <span>{record.phonesOnFile}</span> <span>phone(s) already with your shop.</span>{' '}
              {!!record.phones?.length && <bdi data-i18n-skip>{record.phones.join(', ')}</bdi>}
            </p>
            {record.outstandingBalance !== undefined && (
              <p className="mt-1 text-caption text-ink-700">
                <span>Balance left:</span> <bdi className="font-bold tabular" data-i18n-skip>{money(record.outstandingBalance)}</bdi>
              </p>
            )}
            {record.overdueInstallments > 0 && (
              <p className="mt-2 flex items-start gap-1.5 rounded-md border-2 border-caution-200 bg-caution-50 p-2 text-caption font-semibold text-caution-700">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  <span>{record.overdueInstallments}</span>{' '}
                  <span>installment(s) overdue on an earlier phone. Check before selling another.</span>
                </span>
              </p>
            )}
          </div>
        ))}
        <p className="mt-2 text-caption text-ink-700">{hint}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {accepted ? (
            <span className="inline-flex min-h-11 items-center gap-1.5 font-extrabold text-positive-700">
              <Check className="h-4 w-4" aria-hidden="true" /> <span>Accepted</span>
            </span>
          ) : (
            <button type="button" className="btn-primary min-h-11" onClick={onAccept}>
              <Check className="h-4 w-4" aria-hidden="true" /> <span>Accept</span>
            </button>
          )}
          <button type="button" className="btn-secondary min-h-11" onClick={onReject}>
            <X className="h-4 w-4" aria-hidden="true" /> <span>Reject</span>
          </button>
        </div>
      </div>
    </div>
  </div>
);
