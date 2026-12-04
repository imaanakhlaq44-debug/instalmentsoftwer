import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent, within } from '@testing-library/react';

import { DevicesPage } from './DevicesPage.js';
import { mockApi, renderPage, fail, paged } from '../test/harness.js';
import type { UserRole } from '../types/index.js';

/**
 * The phones list: one row per phone, and the row is the way into that phone's
 * page. No action is taken from the list itself.
 */

const OVERDUE = {
  id: 'dev-1',
  dealerId: 'dealer-1',
  customerId: 'cust-1',
  brand: 'Samsung',
  model: 'Galaxy A15',
  maskedImei: '4901542••••7518',
  customerName: 'Muhammad Aslam',
  customerPhone: '0300-1234567',
  monthlyAmount: 6750,
  remainingBalance: 27000,
  nextDueDate: '2026-10-01',
  installmentStatus: 'OVERDUE',
  overdueCount: 2,
  status: 'OVERDUE',
  isOnline: true,
};

const LOCKED = {
  ...OVERDUE,
  id: 'dev-2',
  customerId: 'cust-2',
  brand: 'Infinix',
  model: 'Hot 40',
  customerName: 'Sana Tariq',
  overdueCount: 3,
  status: 'LOCKED',
};

const NO_LOCK = {
  ...OVERDUE,
  id: 'dev-3',
  customerId: 'cust-3',
  brand: 'Apple',
  model: 'iPhone 13',
  customerName: 'Bilal Ahmed',
  status: 'PENDING',
  installmentStatus: 'PENDING',
  overdueCount: 0,
  noLock: true,
};

const RELEASED = {
  ...OVERDUE,
  id: 'dev-4',
  customerId: 'cust-4',
  brand: 'Tecno',
  model: 'Spark 20',
  customerName: 'Ayesha Khan',
  status: 'INACTIVE',
  remainingBalance: 0,
  nextDueDate: null,
  overdueCount: 0,
};

function open(role: UserRole, routes: Record<string, unknown> = {}, path = '/devices') {
  const api = mockApi({
    role,
    routes: { 'GET /devices': paged([OVERDUE, LOCKED, NO_LOCK, RELEASED]), ...routes },
  });
  renderPage(<DevicesPage />, { path });
  return api;
}

const row = (id: string) => within(screen.getByTestId(`device-row-${id}`));

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('reading the list', () => {
  it('shows who, which phone, its status, next payment and what is still owed', async () => {
    open('DEALER_ADMIN');
    await screen.findByText('Muhammad Aslam');

    const first = row('dev-1');
    expect(first.getByText('Samsung Galaxy A15')).toBeInTheDocument();
    expect(first.getByText(/4901542••••7518/)).toBeInTheDocument();
    expect(first.getByTestId('device-status')).toHaveTextContent('Late');
    expect(first.getByText('2 installments late')).toBeInTheDocument();
    expect(first.getByText('Rs 27,000')).toBeInTheDocument();

    expect(row('dev-2').getByTestId('device-status')).toHaveTextContent('Locked');
    expect(row('dev-3').getByTestId('device-status')).toHaveTextContent('Active (no lock)');
    expect(row('dev-4').getByTestId('device-status')).toHaveTextContent('Released');
    expect(row('dev-4').getByText('All paid')).toBeInTheDocument();
  });

  it('has no lock, unlock or payment buttons on the rows', async () => {
    open('DEALER_ADMIN');
    await screen.findByText('Muhammad Aslam');

    const list = within(screen.getByRole('list', { name: 'Phones' }));
    expect(list.queryAllByRole('button')).toHaveLength(0);
  });
});

describe('opening a phone', () => {
  it('opens the phone’s own page when its row is tapped', async () => {
    open('DEALER_STAFF');
    await screen.findByText('Muhammad Aslam');

    fireEvent.click(screen.getByTestId('device-row-dev-2'));

    expect(await screen.findByText('Went to /devices/dev-2')).toBeInTheDocument();
  });

  it('makes every row a link to that phone', async () => {
    open('DEALER_ADMIN');
    await screen.findByText('Muhammad Aslam');

    for (const id of ['dev-1', 'dev-2', 'dev-3', 'dev-4']) {
      expect(screen.getByTestId(`device-row-${id}`)).toHaveAttribute('href', `/devices/${id}`);
    }
  });

  it('lets a customer open their own phone, and change nothing', async () => {
    const api = open('CUSTOMER', { 'GET /devices': paged([LOCKED]) });
    await screen.findByText('Sana Tariq');

    expect(screen.queryByText('Muhammad Aslam')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Financed Device/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('device-row-dev-2'));
    expect(await screen.findByText('Went to /devices/dev-2')).toBeInTheDocument();
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
  });
});

describe('adding a sale', () => {
  it('lets staff add a sale', async () => {
    open('DEALER_STAFF');
    await screen.findByText('Muhammad Aslam');

    expect(screen.getByRole('button', { name: /Add Financed Device/ })).toBeInTheDocument();
  });

  it('does not offer a customer with no phones a way to register a sale', async () => {
    open('CUSTOMER', { 'GET /devices': paged([]) });

    expect(await screen.findByText('No Financed Devices Found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Device Now' })).not.toBeInTheDocument();
  });

  it('offers staff the first sale from an empty list', async () => {
    open('DEALER_STAFF', {
      'GET /devices': paged([]),
      'GET /enrollment/readiness': { frpConfigured: true },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Add Device Now' }));

    expect(await screen.findByText('Sell a phone on installments')).toBeInTheDocument();
  });
});

describe('finding phones', () => {
  it('asks the server for the chosen status, named in plain words', async () => {
    const api = open('DEALER_ADMIN');
    await screen.findByText('Muhammad Aslam');

    fireEvent.click(screen.getByRole('button', { name: 'Late' }));
    await waitFor(() => expect(api.to('GET /devices').at(-1)?.query.get('status')).toBe('OVERDUE'));
    expect(screen.getByRole('button', { name: 'Late' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Released' }));
    await waitFor(() => expect(api.to('GET /devices').at(-1)?.query.get('status')).toBe('INACTIVE'));
    expect(api.to('GET /devices').at(-1)?.query.get('dealerId')).toBe('dealer-1');
  });

  it('searches by name, model or IMEI', async () => {
    const api = open('DEALER_ADMIN');
    await screen.findByText('Muhammad Aslam');

    const box = screen.getByRole('searchbox', { name: 'Search phones' });
    fireEvent.change(box, { target: { value: 'Aslam' } });
    fireEvent.submit(box.closest('form')!);

    await waitFor(() => expect(api.to('GET /devices').at(-1)?.query.get('search')).toBe('Aslam'));
  });

  it('opens on the tamper filter when linked from the dashboard', async () => {
    const api = open(
      'DEALER_ADMIN',
      { 'GET /devices': paged([{ ...OVERDUE, tamperFlags: ['ROOTED'] }]) },
      '/devices?tamper=true'
    );

    expect(await screen.findByText('Tamper Alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tamper Alerts' })).toHaveAttribute('aria-pressed', 'true');
    expect(api.to('GET /devices').at(-1)?.query.get('tamper')).toBe('true');
  });

  it('flags a phone whose reset protection was refused', async () => {
    open('DEALER_ADMIN', { 'GET /devices': paged([{ ...OVERDUE, frpStatus: 'REFUSED' }]) });

    expect(await screen.findByText('FRP Refused')).toBeInTheDocument();
  });

  it('says so when the list cannot be loaded', async () => {
    open('DEALER_ADMIN', { 'GET /devices': fail(500, 'Database is unavailable.') });

    expect(await screen.findByText('Database is unavailable.')).toBeInTheDocument();
  });
});

describe('returned phones', () => {
  it('are shown only under their own filter', async () => {
    const api = open('DEALER_ADMIN');
    await screen.findByText('Muhammad Aslam');

    // The normal list does not ask for closed registrations.
    expect(api.to('GET /devices').at(-1)?.query.get('closed')).toBeNull();

    api.on('GET /devices', paged([{ ...OVERDUE, status: 'INACTIVE', retiredAt: '2026-11-20T10:00:00Z' }]));
    fireEvent.click(screen.getByRole('button', { name: 'Returned' }));

    await waitFor(() => expect(api.to('GET /devices').at(-1)?.query.get('closed')).toBe('true'));
    expect(api.to('GET /devices').at(-1)?.query.get('status')).toBeNull();
    await waitFor(() => expect(row('dev-1').getByTestId('device-status')).toHaveTextContent('Returned'));
  });
});

describe('opened from the home page', () => {
  it('starts on the status the tile counted', async () => {
    const api = open('DEALER_ADMIN', {}, '/devices?status=LOCKED');
    await screen.findByText('Muhammad Aslam');

    expect(api.to('GET /devices')[0].query.get('status')).toBe('LOCKED');
    expect(screen.getByRole('button', { name: 'Locked' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('starts on the offline filter, which can be switched off', async () => {
    const api = open('DEALER_ADMIN', {}, '/devices?silent=true');
    await screen.findByText('Muhammad Aslam');

    expect(api.to('GET /devices')[0].query.get('silent')).toBe('true');
    const chip = screen.getByRole('button', { name: 'Offline 3+ days' });
    expect(chip).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(chip);
    await waitFor(() => expect(api.to('GET /devices').at(-1)?.query.get('silent')).toBeNull());
  });
});
