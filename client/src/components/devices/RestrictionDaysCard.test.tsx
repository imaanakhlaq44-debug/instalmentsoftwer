import { describe, it, expect } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';

import { RestrictionDaysCard } from './RestrictionDaysCard.js';
import { mockApi, renderPage, fail } from '../../test/harness.js';

/**
 * One phone's late-installment days, changed after the sale.
 *
 * More days can be given at any time; fewer than the customer signed for need
 * a new agreement, so the card will not send them.
 */

const SIGNED = { sms: 3, calls: 7, apps: 15, lock: 20 };
const VIEW = {
  applies: true,
  reason: null,
  shopEnabled: true,
  signed: SIGNED,
  shop: SIGNED,
  phone: null,
  effective: SIGNED,
};

function open(routes: Record<string, unknown> = {}) {
  const api = mockApi({
    role: 'DEALER_ADMIN',
    routes: { 'GET /devices/dev-1/restriction-days': VIEW, ...routes },
  });
  renderPage(<RestrictionDaysCard deviceId="dev-1" />, { path: '/devices/dev-1' });
  return api;
}

const box = (label: string) => screen.getByLabelText(`${label} for this phone after days late`);

describe('restriction days for one phone', () => {
  it('shows the days the phone follows and what was signed', async () => {
    open();
    expect(await screen.findByText('Late installment: days for this phone')).toBeInTheDocument();
    expect(box('SMS off')).toHaveValue(3);
    expect(box('Full lock')).toHaveValue(20);
    expect(screen.getByText('Signed: 20 days')).toBeInTheDocument();
  });

  it('saves more days for this phone', async () => {
    const saved = { ...SIGNED, lock: 30 };
    const api = open({ 'PUT /devices/dev-1/restriction-days': { ...VIEW, phone: saved, effective: saved } });
    await screen.findByText('Late installment: days for this phone');

    fireEvent.change(box('Full lock'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save days for this phone' }));

    expect(await screen.findByText(/The phone picks up the new days/)).toBeInTheDocument();
    expect(api.to('PUT /devices/dev-1/restriction-days')[0].body).toEqual(saved);
    expect(screen.getByRole('button', { name: 'Use the shop settings again' })).toBeInTheDocument();
  });

  it('will not send fewer days than the customer signed for', async () => {
    const api = open({ 'PUT /devices/dev-1/restriction-days': VIEW });
    await screen.findByText('Late installment: days for this phone');

    fireEvent.change(box('SMS off'), { target: { value: '2' } });

    expect(screen.getByText('Fewer days than the customer signed for need a new agreement.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save days for this phone' })).toBeDisabled();
    expect(api.to('PUT /devices/dev-1/restriction-days')).toHaveLength(0);
  });

  it('goes back to the shop settings', async () => {
    const own = { ...SIGNED, lock: 30 };
    const api = open({
      'GET /devices/dev-1/restriction-days': { ...VIEW, phone: own, effective: own },
      'PUT /devices/dev-1/restriction-days': VIEW,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Use the shop settings again' }));

    await waitFor(() => expect(api.to('PUT /devices/dev-1/restriction-days')).toHaveLength(1));
    expect(api.to('PUT /devices/dev-1/restriction-days')[0].body).toEqual({ reset: true });
    await waitFor(() => expect(box('Full lock')).toHaveValue(20));
  });

  it('explains when the agreement has no day schedule', async () => {
    open({
      'GET /devices/dev-1/restriction-days': {
        ...VIEW,
        applies: false,
        reason: 'This customer signed the older agreement, which counts missed installments instead of days.',
        signed: null,
        effective: null,
      },
    });
    expect(await screen.findByText(/counts missed installments instead of days/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save days for this phone' })).not.toBeInTheDocument();
  });

  it('shows the server’s reason when a change is refused', async () => {
    open({ 'PUT /devices/dev-1/restriction-days': fail(422, 'Fewer days than the customer signed for need a new agreement.') });
    await screen.findByText('Late installment: days for this phone');
    fireEvent.change(box('Full lock'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save days for this phone' }));

    expect(await screen.findByText('Fewer days than the customer signed for need a new agreement.')).toBeInTheDocument();
  });
});
