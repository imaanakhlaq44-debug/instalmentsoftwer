import React from 'react';

/**
 * One plain word for where a financed phone stands, used on the list and on
 * the phone's own page so the two never disagree.
 *
 * The server's statuses are an engineer's: OVERDUE, LOCK_PENDING, INACTIVE.
 * Shop staff need "Late", "Locking…", "Released".
 */
export interface DeviceStatusView {
  label: string;
  /** One of the status-* classes in index.css. */
  tone: 'status-active' | 'status-overdue' | 'status-locked' | 'status-pending' | 'status-inactive';
}

export function deviceStatusView(d: { status?: string; noLock?: boolean; retiredAt?: string | null }): DeviceStatusView {
  // Taken back from the customer and closed by the shop; the status underneath no longer matters.
  if (d.retiredAt) return { label: 'Returned', tone: 'status-inactive' };
  switch (d.status) {
    case 'LOCKED':
      return { label: 'Locked', tone: 'status-locked' };
    case 'LOCK_PENDING':
      return { label: 'Locking…', tone: 'status-locked' };
    case 'UNLOCK_PENDING':
      return { label: 'Unlocking…', tone: 'status-pending' };
    case 'OVERDUE':
      return { label: 'Late', tone: 'status-overdue' };
    case 'INACTIVE':
      return { label: 'Released', tone: 'status-inactive' };
    case 'REMOVED':
      return { label: 'Removed', tone: 'status-inactive' };
    case 'PENDING':
    case 'ENROLLED':
      // A no-lock sale stays PENDING for good; it is not waiting on anything.
      return d.noLock ? { label: 'Active (no lock)', tone: 'status-active' } : { label: 'Setup pending', tone: 'status-pending' };
    default:
      return d.noLock ? { label: 'Active (no lock)', tone: 'status-active' } : { label: 'Active', tone: 'status-active' };
  }
}

export const DeviceStatusBadge: React.FC<{
  device: { status?: string; noLock?: boolean; retiredAt?: string | null };
  className?: string;
}> = ({
  device,
  className = '',
}) => {
  const view = deviceStatusView(device);
  return (
    <span className={`status-pill ${view.tone} ${className}`} data-testid="device-status">
      <span className="w-1.5 h-1.5 rounded-full bg-current" aria-hidden="true"></span>
      {view.label}
    </span>
  );
};
