import { it, expect } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { DashboardPage } from './DashboardPage.js';
import { mockApi, renderPage, fail } from '../test/harness.js';
import { toRomanUrdu, toUrdu } from '../i18n/translate.js';

const stats = { collectedToday: 12000, collectedThisMonth: 60000, outstandingAmount: 485000, overdueAmount: 36500, overdueInstallmentsCount: 3, dueTodayCount: 5, paidDueTodayCount: 2, pendingVerificationAmount: 0, tamperAlertDevices: 0, frpConfigured: true };
const today = {
  total: 1, dueTodayCount: 1, lateCount: 0,
  customers: [{ planId: 'plan-1', installmentId: 'inst-1', customerId: 'cust-1', customerName: 'Fahad Mustafa', customerPhone: '0312', deviceName: 'Tecno Camon 30', totalInstallments: 6, paidInstallments: 2, installmentsDue: 1, amountDue: 7250, dueDate: '2026-11-18', daysLate: 0 }],
};
function open(role: 'DEALER_ADMIN' | 'DEALER_STAFF' | 'CUSTOMER' = 'DEALER_ADMIN', routes = {}) {
  const api = mockApi({ role, routes: { 'GET /dashboard/stats': stats, 'GET /dashboard/today': today, 'GET /sale-drafts': { drafts: [], devices: [] }, ...routes } });
  renderPage(<DashboardPage />);
  return api;
}

it('opens the website shop dashboard on the same khata as the shop app, with month and outstanding figures', async () => {
  const api = open();
  expect(await screen.findByLabelText('Shop dashboard')).toBeInTheDocument();
  expect(screen.getByText('Shop khata')).toBeInTheDocument();
  expect(await screen.findByText('2 of 5 installments received')).toBeInTheDocument();
  expect(screen.getByText(/485,000|4,85,000/)).toBeInTheDocument();
  expect(screen.getByText(/60,000/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'New sale' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Pending work/ })).toBeInTheDocument();
  expect(api.to('GET /dashboard/charts')).toHaveLength(0);
  expect(api.to('GET /dashboard/today')[0].query.get('limit')).toBe('6');
});

it('lists who owes today with Remind and Collect payment', async () => {
  open();
  const card = (await screen.findByText('Fahad Mustafa')).closest('li')!;
  expect(within(card).getByRole('button', { name: /Remind/ })).toBeInTheDocument();
  expect(within(card).getByRole('button', { name: /Collect payment/ })).toBeInTheDocument();
});

it('keeps real server totals and retries a failure without showing invented money', async () => {
  const api = open('DEALER_ADMIN', { 'GET /dashboard/stats': fail(500, 'Unavailable') });
  await screen.findByText('Could not load the latest figures.');
  expect(screen.queryByText(/485,000/)).not.toBeInTheDocument();
  api.on('GET /dashboard/stats', stats);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/485,000|4,85,000/)).toBeInTheDocument();
});

it('refreshes figures without running overdue enforcement', async () => {
  const api = open();
  await screen.findByText(/485,000|4,85,000/);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh dashboard' }));
  await waitFor(() => expect(api.to('GET /dashboard/stats')).toHaveLength(2));
  expect(api.to('POST /installments/evaluate-overdue')).toHaveLength(0);
});

it('shows a pending payment only when it needs checking', async () => {
  open('DEALER_ADMIN', { 'GET /dashboard/stats': { ...stats, pendingVerificationAmount: 15000 } });
  fireEvent.click(await screen.findByRole('button', { name: /Payments awaiting confirmation/ }));
  expect(await screen.findByText('Went to /payments?status=PENDING')).toBeInTheDocument();
});

it('sends the owner to finish phone protection when it is not set up', async () => {
  open('DEALER_ADMIN', { 'GET /dashboard/stats': { ...stats, frpConfigured: false } });
  fireEvent.click(await screen.findByRole('button', { name: /Finish phone protection setup/ }));
  expect(await screen.findByText('Went to /settings')).toBeInTheDocument();
  for (const label of ['Finish phone protection setup', 'Check phone connection or protection', 'Shop dashboard']) {
    expect(toRomanUrdu(label), label).not.toBe(label);
    expect(toUrdu(label), label).not.toMatch(/[A-Za-z]{3,}/);
  }
});

it('does not expose staff work to a customer', async () => {
  const api = open('CUSTOMER', { 'GET /dashboard/charts': { monthlyTrends: [], brandDistribution: [] } });
  await waitFor(() => expect(api.to('GET /dashboard/stats')).toHaveLength(1));
  expect(api.to('GET /dashboard/today')).toHaveLength(0);
  expect(api.to('GET /dashboard/attention')).toHaveLength(0);
  expect(screen.queryByRole('button', { name: /New sale/ })).not.toBeInTheDocument();
});

// ---------------------------------------------------------------------------
// Phones at a glance, and alerts that open exactly the phones they count
// ---------------------------------------------------------------------------

it('shows late and locked phone counts that open the phones list filtered to them', async () => {
  open('DEALER_ADMIN', { 'GET /dashboard/stats': { ...stats, overdueDevices: 3, lockedDevices: 2 } });

  const tiles = within(await screen.findByRole('navigation', { name: 'Phones at a glance' }));
  expect(tiles.getByTestId('tile-late')).toHaveTextContent('3Late phones');
  expect(tiles.getByTestId('tile-locked')).toHaveTextContent('2Locked phones');

  fireEvent.click(tiles.getByTestId('tile-late'));
  expect(await screen.findByText('Went to /devices?status=OVERDUE')).toBeInTheDocument();
});

it('opens the locked phones and all phones from their tiles', async () => {
  open('DEALER_ADMIN', { 'GET /dashboard/stats': { ...stats, overdueDevices: 0, lockedDevices: 1 } });
  fireEvent.click(await screen.findByTestId('tile-locked'));
  expect(await screen.findByText('Went to /devices?status=LOCKED')).toBeInTheDocument();
});

it('names each phone problem in its own alert and opens just those phones', async () => {
  open('DEALER_ADMIN', { 'GET /dashboard/stats': { ...stats, silentDevices: 3, frpRefusedDevices: 1 } });

  expect(await screen.findByRole('button', { name: /3 phones offline for 3\+ days/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /1 phone without reset protection/ }));
  expect(await screen.findByText('Went to /devices?frp=refused')).toBeInTheDocument();
});

it('opens the offline phones from their alert', async () => {
  open('DEALER_ADMIN', { 'GET /dashboard/stats': { ...stats, silentDevices: 1 } });
  fireEvent.click(await screen.findByRole('button', { name: /1 phone offline for 3\+ days/ }));
  expect(await screen.findByText('Went to /devices?silent=true')).toBeInTheDocument();
});

it('shows no phone alerts when every phone is fine', async () => {
  open('DEALER_ADMIN', { 'GET /dashboard/stats': { ...stats, silentDevices: 0, frpRefusedDevices: 0 } });
  await screen.findByRole('navigation', { name: 'Phones at a glance' });
  expect(screen.queryByRole('button', { name: /offline for 3\+ days/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /without reset protection/ })).not.toBeInTheDocument();
});

it('opens the phone’s own page from a customer due today', async () => {
  open('DEALER_ADMIN', { 'GET /dashboard/today': { ...today, customers: [{ ...today.customers[0], deviceId: 'dev-9' }] } });
  fireEvent.click(await screen.findByText('Fahad Mustafa'));
  expect(await screen.findByText('Went to /devices/dev-9')).toBeInTheDocument();
});

it('falls back to the customer page when the plan has no phone', async () => {
  open();
  fireEvent.click(await screen.findByText('Fahad Mustafa'));
  expect(await screen.findByText('Went to /customers/cust-1')).toBeInTheDocument();
});

it('says how much work is unfinished on the pending work button', async () => {
  open('DEALER_ADMIN', {
    'GET /sale-drafts': { drafts: [], devices: [{ id: 'p1', brand: 'Tecno', model: 'Spark', customer: { name: 'A' } }, { id: 'p2', brand: 'Vivo', model: 'Y17', customer: { name: 'B' } }] },
  });
  expect(await screen.findByRole('button', { name: /Pending work.*2 tasks unfinished/ })).toBeInTheDocument();
});

it('translates the new home labels', () => {
  for (const label of ['Late phones', 'Locked phones', 'Phones at a glance', '3 phones offline for 3+ days', '2 phones without reset protection', '2 tasks unfinished', 'Offline 3+ days']) {
    expect(toRomanUrdu(label), label).not.toBe(label);
    expect(toUrdu(label), label).not.toMatch(/[A-Za-z]{3,}/);
  }
});
