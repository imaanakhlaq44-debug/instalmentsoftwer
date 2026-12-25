import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent, within } from '@testing-library/react';

import { DeviceDetailPage } from './DeviceDetailPage.js';
import { mockApi, renderPage, fill, fail, paged } from '../test/harness.js';
import type { UserRole } from '../types/index.js';

/**
 * One phone, and the levers that act on it.
 *
 * Lock, unlock and release change what a customer can do with a phone they are
 * paying for, so each goes through a confirmation that says what will happen,
 * and each is offered only to the shop owner.
 */

const DEVICE = {
  id: 'dev-1',
  dealerId: 'dealer-1',
  customerId: 'cust-1',
  brand: 'Samsung',
  model: 'Galaxy A15',
  maskedImei: '4901542••••7518',
  serialNumber: 'R58N123ABC',
  status: 'OVERDUE',
  isOnline: true,
  batteryLevel: 64,
  osVersion: 'Android 14',
  securityPatch: '2026-09-01',
  lastCheckInAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  customer: { name: 'Muhammad Aslam', phone: '0300-1234567', cnic: '35202-*******-1' },
  plan: {
    id: 'plan-1',
    status: 'ACTIVE',
    totalAmount: 54000,
    downPayment: 13500,
    monthlyInstallment: 6750,
    paidInstallments: 2,
    totalInstallments: 6,
    remainingBalance: 27000,
  },
  installments: [],
  actionLogs: [],
};

const SIGNED_CONTRACT = {
  contract: { id: 'con-1', status: 'SIGNED', signerName: 'Muhammad Aslam', signedAt: '2026-09-01T10:00:00Z' },
  hashMatches: true,
  planMatches: true,
};

function open(role: UserRole, device: Record<string, unknown> = {}, routes: Record<string, unknown> = {}) {
  const api = mockApi({
    role,
    routes: {
      'GET /devices/dev-1': { ...DEVICE, ...device },
      'GET /contracts/device/dev-1': SIGNED_CONTRACT,
      'GET /payments': paged([]),
      ...routes,
    },
  });
  renderPage(<DeviceDetailPage />, { path: '/devices/dev-1', route: '/devices/:id' });
  return api;
}

const loaded = () => screen.findByRole('heading', { name: 'Samsung Galaxy A15' });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('locking a phone', () => {
  it('asks the owner to confirm, then sends the reason', async () => {
    const api = open('DEALER_ADMIN', {}, { 'POST /devices/dev-1/lock': { message: 'Lock command sent to Samsung Galaxy A15.' } });
    await loaded();

    fireEvent.click(button('Lock phone'));

    // Nothing is sent by opening the dialog.
    expect(screen.getByText('Lock this phone?')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/lock')).toHaveLength(0);

    fill(screen.getByDisplayValue('Installment overdue per financing policy'), 'Two installments overdue, customer not answering');
    fireEvent.click(button('Yes, lock phone'));

    expect(await screen.findByText('Lock command sent to Samsung Galaxy A15.')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/lock')[0].body).toEqual({
      reason: 'Two installments overdue, customer not answering',
    });
    expect(screen.queryByText('Lock this phone?')).not.toBeInTheDocument();
  });

  it('locks nothing when the owner cancels', async () => {
    const api = open('DEALER_ADMIN');
    await loaded();

    fireEvent.click(button('Lock phone'));
    fireEvent.click(button('Cancel'));

    expect(screen.queryByText('Lock this phone?')).not.toBeInTheDocument();
    expect(api.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('shows why the server refused, e.g. an unsigned agreement', async () => {
    const refusal = 'This device cannot be restricted: the financing agreement has not been signed.';
    open('DEALER_ADMIN', {}, { 'POST /devices/dev-1/lock': fail(409, refusal) });
    await loaded();

    fireEvent.click(button('Lock phone'));
    fireEvent.click(button('Yes, lock phone'));

    expect(await screen.findByText(refusal)).toBeInTheDocument();
    // The dialog stays so the owner can read it and try again.
    expect(screen.getByText('Lock this phone?')).toBeInTheDocument();
    await waitFor(() => expect(button('Yes, lock phone')).toBeEnabled());
  });

  it('warns beside the plan when the agreement is not signed', async () => {
    open('DEALER_ADMIN', {}, {
      'GET /contracts/device/dev-1': { contract: { id: 'con-1', status: 'DRAFT' }, hashMatches: true, planMatches: true },
    });
    await loaded();

    expect(await screen.findByText(/Not signed\. This device cannot be restricted until the customer signs\./)).toBeInTheDocument();
    fireEvent.click(button('Read and sign with the customer'));
    expect(await screen.findByText('Went to /contracts/con-1')).toBeInTheDocument();
  });

  it('warns when the plan changed after signing', async () => {
    open('DEALER_ADMIN', {}, {
      'GET /contracts/device/dev-1': { ...SIGNED_CONTRACT, planMatches: false, planChanges: ['monthly installment'] },
    });
    await loaded();

    expect(await screen.findByText(/Signed, but the plan has changed since \(monthly installment\)/)).toBeInTheDocument();
  });
});

describe('unlocking a phone', () => {
  it('offers unlock instead of lock on a locked phone, and sends the note', async () => {
    const api = open('DEALER_ADMIN', { status: 'LOCKED' }, { 'POST /devices/dev-1/unlock': { message: 'Unlock command sent.' } });
    await loaded();

    noButton('Lock phone');
    fireEvent.click(button('Unlock phone'));
    expect(screen.getByText('Unlock this phone?')).toBeInTheDocument();
    fireEvent.click(button('Yes, unlock phone'));

    expect(await screen.findByText('Unlock command sent.')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/unlock')[0].body).toEqual({ reason: 'Payment verified in full' });
  });

  it('treats a lock still on its way to the phone as locked', async () => {
    open('DEALER_ADMIN', { status: 'LOCK_PENDING' });
    await loaded();

    expect(button('Unlock phone')).toBeInTheDocument();
    noButton('Lock phone');
  });
});

describe('offline unlock code', () => {
  it('turns the phone code into an unlock code for the shop owner', async () => {
    const api = open('DEALER_ADMIN', { status: 'ACTIVE' }, {
      'POST /devices/dev-1/offline-unlock-code': { code: '03478775' },
    });
    await loaded();

    fireEvent.change(screen.getByLabelText('Phone code'), { target: { value: '1234 5678' } });
    fireEvent.click(button('Get unlock code'));

    expect((await screen.findByTestId('offline-unlock-code')).textContent).toBe('0347 8775');
    expect(api.to('POST /devices/dev-1/offline-unlock-code')[0].body).toEqual({ challenge: '1234 5678' });
  });

  it('is not offered to staff', async () => {
    open('DEALER_STAFF', { status: 'ACTIVE' });
    await loaded();

    expect(screen.queryByText('Phone locked with no internet?')).not.toBeInTheDocument();
  });
});

describe('releasing a phone', () => {
  it('says it cannot be undone and needs a reason before it will send', async () => {
    const api = open('DEALER_ADMIN', {}, { 'POST /devices/dev-1/release': { success: true } });
    await loaded();

    fireEvent.click(button('Release phone'));

    expect(screen.getByText('Release this phone')).toBeInTheDocument();
    expect(screen.getByText(/This cannot be undone. To manage the phone again/)).toBeInTheDocument();
    // Two "Release phone" buttons now: the one on the page and the one that confirms.
    const confirm = screen.getAllByRole('button', { name: 'Release phone' }).at(-1)!;
    expect(confirm).toBeDisabled();

    fill(screen.getByPlaceholderText('e.g. Customer paid the full balance in cash'), 'Paid');
    expect(confirm).toBeDisabled();
    fill(screen.getByPlaceholderText('e.g. Customer paid the full balance in cash'), 'Customer paid the balance in cash');
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    expect(await screen.findByText(/Phone released\. Its restrictions come off/)).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/release')[0].body).toEqual({ reason: 'Customer paid the balance in cash' });
  });

  it('releases nothing when cancelled', async () => {
    const api = open('DEALER_ADMIN');
    await loaded();

    fireEvent.click(button('Release phone'));
    fill(screen.getByPlaceholderText('e.g. Customer paid the full balance in cash'), 'Customer paid the balance in cash');
    fireEvent.click(button('Cancel'));

    expect(screen.queryByText('Release this phone')).not.toBeInTheDocument();
    expect(api.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('shows a released phone as the customer’s own, with nothing left to lock or release', async () => {
    open('DEALER_ADMIN', { status: 'INACTIVE' });
    await loaded();

    expect(screen.getByTestId('device-status')).toHaveTextContent('Released');
    expect(screen.getByText('Released: this phone belongs to the customer')).toBeInTheDocument();
    noButton('Lock phone');
    noButton('Unlock phone');
    noButton('Release phone');
    noButton('Re-enroll');
  });
});

describe('a phone sold without a lock', () => {
  it('offers no lock, unlock or re-enroll', async () => {
    open('DEALER_ADMIN', { noLock: true, status: 'ACTIVE' });
    await loaded();

    expect(screen.getByTestId('device-status')).toHaveTextContent('Active (no lock)');
    expect(screen.getByText('Sold without a lock')).toBeInTheDocument();
    noButton('Lock phone');
    noButton('Unlock phone');
    noButton('Re-enroll');
    noButton('Find this phone');
  });
});

describe('re-enrolling a wiped phone', () => {
  it('warns that a locked phone comes back unlocked, then goes to connect it again', async () => {
    const api = open('DEALER_ADMIN', { status: 'LOCKED' }, { 'POST /devices/dev-1/re-enroll': { success: true } });
    await loaded();

    fireEvent.click(button('Re-enroll'));
    expect(screen.getByText(/It comes back unlocked, so lock it again/)).toBeInTheDocument();
    fireEvent.click(button('Re-enroll and connect'));

    expect(await screen.findByText('Went to /enrollment?device=dev-1')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/re-enroll')[0].body).toEqual({
      reason: 'Phone was factory reset from recovery mode',
    });
  });
});

describe('a tamper alert', () => {
  const TAMPERED = {
    tamperFlags: ['IMEI_MISMATCH', 'ROOTED'],
    tamperDetectedAt: '2026-10-01T10:00:00Z',
    tamperReason: 'Reported IMEI differs from the registered IMEI.',
  };

  it('is spelled out, and the owner can resolve it with an inspection note', async () => {
    const api = open('DEALER_ADMIN', TAMPERED, { 'POST /devices/dev-1/clear-tamper': { success: true } });
    await loaded();

    expect(screen.getByText('Security & hardware integrity alert')).toBeInTheDocument();
    expect(screen.getByText('IMEI mismatch')).toBeInTheDocument();
    expect(screen.getByText('Rooted handset')).toBeInTheDocument();
    expect(screen.getByText('Reported IMEI differs from the registered IMEI.')).toBeInTheDocument();

    fireEvent.click(button('Resolve Alert'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Resolve Alert' }).at(-1)!);

    expect(await screen.findByText('Security alert resolved')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/clear-tamper')[0].body).toEqual({
      reason: 'Handset inspected in shop; confirmed authentic',
    });
  });

  it('is shown to staff, who cannot dismiss it', async () => {
    open('DEALER_STAFF', TAMPERED);
    await loaded();

    expect(screen.getByText('Security & hardware integrity alert')).toBeInTheDocument();
    noButton('Resolve Alert');
  });
});

describe('who sees which controls', () => {
  it('gives counter staff a message button and none of the owner’s levers', async () => {
    const api = open('DEALER_STAFF', {}, { 'POST /devices/dev-1/message': { success: true } });
    await loaded();

    noButton('Lock phone');
    noButton('Unlock phone');
    noButton('Release phone');
    noButton('Re-enroll');
    noButton(/Edit Device/);
    noButton('Find this phone');

    fireEvent.click(button(/Send message/));
    fireEvent.click(button(/Send to Device/));

    expect(await screen.findByText('Message sent. The phone shows it as soon as it is online.')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/message')[0].body).toEqual({
      title: 'Important Account Notice',
      message: 'Please visit the shop or transfer installment via JazzCash.',
    });
  });

  it('gives staff no unlock on a locked phone either', async () => {
    open('DEALER_STAFF', { status: 'LOCKED' });
    await loaded();

    expect(screen.getByTestId('device-status')).toHaveTextContent('Locked');
    noButton('Unlock phone');
  });

  it('shows a customer their own phone and plan, with no controls at all', async () => {
    const api = open('CUSTOMER', { status: 'LOCKED' });
    await loaded();

    // What they owe is theirs to see.
    expect(screen.getByText('2 of 6 Months Paid')).toBeInTheDocument();
    expect(screen.getAllByText('Rs 27,000').length).toBeGreaterThan(0);
    expect(await screen.findByText(/Signed by Muhammad Aslam/)).toBeInTheDocument();

    noButton('Lock phone');
    noButton('Unlock phone');
    noButton('Release phone');
    noButton('Re-enroll');
    noButton(/Edit Device/);
    noButton(/Send message/);
    noButton('Find this phone');
    // Only the phone in the address bar was asked for.
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
    expect(api.calls.map((c) => c.path).sort()).toEqual(['/contracts/device/dev-1', '/devices/dev-1', '/payments']);
  });

  it('shows a customer nothing of a phone the server will not give them', async () => {
    open('CUSTOMER', {}, { 'GET /devices/dev-1': fail(403, 'You do not have access to this device.') });

    expect(await screen.findByText('You do not have access to this device.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Samsung Galaxy A15' })).not.toBeInTheDocument();
    expect(screen.queryByText('Muhammad Aslam')).not.toBeInTheDocument();
  });

  it('gives the owner every lever on an overdue phone', async () => {
    open('DEALER_ADMIN');
    await loaded();

    for (const name of ['Lock phone', 'Release phone', 'Re-enroll', /Edit Device/, /Send message/, 'Find this phone']) {
      expect(button(name)).toBeInTheDocument();
    }
  });

  it('restarts the phone only after the owner confirms', async () => {
    const api = open('DEALER_ADMIN', {}, { 'POST /devices/dev-1/reboot': { success: true } });
    await loaded();

    fireEvent.click(button('Restart phone'));
    expect(screen.getByText('Restart this phone?')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/reboot')).toHaveLength(0);

    fireEvent.click(button('Yes, restart'));
    expect(await screen.findByText('Restart sent. This page shows when the phone is back.')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/reboot')).toHaveLength(1);
    expect(screen.queryByText('Restart this phone?')).not.toBeInTheDocument();
  });

  it.each([
    [true, 'The phone restarted'],
    [false, 'The phone has not confirmed the restart yet'],
  ])('says whether the phone confirmed the restart (%s)', async (deviceAck, text) => {
    open('DEALER_ADMIN', {
      actionLogs: [
        { id: 'log-1', action: 'REBOOT', reason: 'Restart sent to the phone.', deviceAck, userName: 'Owner', createdAt: '2026-12-24T10:00:00Z' },
      ],
    });
    await loaded();
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('will not offer a reboot to a phone that is offline', async () => {
    open('DEALER_ADMIN', { isOnline: false });
    await loaded();

    expect(screen.getByTitle('Device is offline and cannot be rebooted')).toBeDisabled();
  });
});

// ---------------------------------------------------------------------------
// The redesigned page: summary first, then the actions, the same on every phone.
// ---------------------------------------------------------------------------

const INSTALLMENTS = [
  { id: 'inst-1', installmentNumber: 1, amountDue: 6750, amountPaid: 6750, dueDate: '2026-08-01', graceDate: '2026-08-04', status: 'PAID' },
  { id: 'inst-2', installmentNumber: 2, amountDue: 6750, amountPaid: 0, lateFee: 250, lateFeePaid: 0, dueDate: '2026-09-01', graceDate: '2026-09-04', status: 'OVERDUE' },
  { id: 'inst-3', installmentNumber: 3, amountDue: 6750, amountPaid: 0, dueDate: '2099-10-01', graceDate: '2099-10-04', status: 'PENDING' },
];

describe('the layout', () => {
  it('puts the summary and the labelled actions above the plan, each with a line saying what it does', async () => {
    open('DEALER_ADMIN', { installments: INSTALLMENTS });
    await loaded();

    const actions = screen.getByRole('region', { name: 'What do you want to do?' });
    const plan = screen.getByRole('region', { name: /Installment Plan Details/ });
    // The actions come first in the page, not at the bottom.
    expect(actions.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    for (const [name, help] of [
      ['Record payment', /Write down the money you received/],
      ['Lock phone', /Emergency calls still work/],
      ['Give extra time', /installment #2 later/],
      ['Release phone', /This cannot be undone/],
      ['Send message', /notice on the customer's phone/],
    ] as const) {
      expect(within(actions).getByRole('button', { name })).toBeInTheDocument();
      expect(within(actions).getByText(help)).toBeInTheDocument();
    }

    // The summary: customer, what is owed, and how late.
    const summary = screen.getByRole('region', { name: 'Phone summary' });
    expect(within(summary).getByText('Muhammad Aslam')).toBeInTheDocument();
    expect(within(summary).getByText('Rs 27,000')).toBeInTheDocument();
    expect(within(summary).getByTestId('late-count')).toHaveTextContent('1');
    expect(within(summary).getByTestId('device-status')).toHaveTextContent('Late');
  });

  it('says in plain words whether the phone is locked', async () => {
    open('DEALER_ADMIN', { status: 'LOCKED', lockReason: 'Two months unpaid' });
    await loaded();

    expect(screen.getByTestId('lock-state')).toHaveTextContent('Locked');
    expect(screen.getByText('Two months unpaid')).toBeInTheDocument();
  });

  it('says a lock still on its way applies when the phone connects', async () => {
    open('DEALER_ADMIN', { status: 'LOCK_PENDING' });
    await loaded();

    expect(screen.getByTestId('lock-state')).toHaveTextContent('Lock on its way');
  });

  it('lists the payments taken on this phone’s plan', async () => {
    const api = open('DEALER_STAFF', {}, {
      'GET /payments': paged([
        { id: 'pay-1', amount: 6750, paymentMethod: 'JAZZCASH', status: 'VERIFIED', receiptNumber: 'RCPT-0001', createdAt: '2026-08-02T10:00:00Z' },
      ]),
    });
    await loaded();

    const section = screen.getByRole('region', { name: /Payments received/ });
    expect(await within(section).findByText('Rs 6,750')).toBeInTheDocument();
    expect(within(section).getByText('JazzCash')).toBeInTheDocument();
    expect(api.to('GET /payments')[0].query.get('planId')).toBe('plan-1');
  });

  it('offers to connect a phone that was never connected', async () => {
    open('DEALER_STAFF', { status: 'PENDING' });
    await loaded();

    expect(screen.getByTestId('lock-state')).toHaveTextContent('Setup not finished');
    fireEvent.click(button('Connect phone'));
    expect(await screen.findByText('Went to /enrollment?device=dev-1')).toBeInTheDocument();
  });

  it('shows a customer no actions at all', async () => {
    open('CUSTOMER');
    await loaded();

    expect(screen.queryByRole('region', { name: 'What do you want to do?' })).not.toBeInTheDocument();
    noButton('Record payment');
    noButton('Give extra time');
  });
});

describe('recording a payment', () => {
  it('starts from what is due now and credits this phone’s plan', async () => {
    const api = open('DEALER_STAFF', { installments: INSTALLMENTS }, {
      'POST /payments': { message: 'Rs 7,000 received.' },
    });
    await loaded();

    fireEvent.click(button('Record payment'));

    const sheet = screen.getByRole('dialog');
    // The late installment plus its late fee; the one due in the future is not counted.
    expect(within(sheet).getByLabelText('Amount (Rs)')).toHaveValue(7000);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Record payment' }));

    expect(await screen.findByText('Rs 7,000 received.')).toBeInTheDocument();
    expect(api.to('POST /payments')[0].body).toMatchObject({
      customerId: 'cust-1',
      planId: 'plan-1',
      amount: 7000,
      paymentMethod: 'CASH',
      autoVerify: true,
    });
    // The page reads the phone again, so the new balance shows.
    await waitFor(() => expect(api.to('GET /devices/dev-1').length).toBeGreaterThan(1));
  });

  it('asks for the transaction ID of a JazzCash payment before sending', async () => {
    const api = open('DEALER_STAFF', { installments: INSTALLMENTS });
    await loaded();

    fireEvent.click(button('Record payment'));
    const sheet = within(screen.getByRole('dialog'));
    fireEvent.click(sheet.getByRole('radio', { name: 'JazzCash' }));
    fireEvent.click(sheet.getByRole('button', { name: 'Record payment' }));

    expect(await sheet.findByText('Enter the transaction ID.')).toBeInTheDocument();
    expect(api.to('POST /payments')).toHaveLength(0);
  });

  it('is not offered on a released phone or a finished plan', async () => {
    open('DEALER_ADMIN', { status: 'INACTIVE', plan: { ...DEVICE.plan, status: 'COMPLETED' } });
    await loaded();

    noButton('Record payment');
    noButton('Give extra time');
  });
});

describe('giving extra time', () => {
  it('moves the grace date of the oldest unpaid installment, with a reason', async () => {
    const api = open('DEALER_ADMIN', { installments: INSTALLMENTS }, {
      'POST /installments/inst-2/extend-grace': { unlockQueued: false },
    });
    await loaded();

    fireEvent.click(button('Give extra time'));

    const dialog = within(screen.getByRole('dialog', { name: /Qist #2/ }));
    fill(dialog.getByLabelText('Nayi mohlat ki tareekh'), '2099-12-31');
    fill(dialog.getByLabelText('Reason (required)'), 'Customer will pay on Friday');
    fireEvent.click(dialog.getByRole('button', { name: 'Muhlat save karein' }));

    expect(await screen.findByText('Muhlat barha di gayi.')).toBeInTheDocument();
    expect(api.to('POST /installments/inst-2/extend-grace')[0].body).toEqual({
      graceDate: '2099-12-31',
      reason: 'Customer will pay on Friday',
    });
  });

  it('is for the shop owner only', async () => {
    open('DEALER_STAFF', { installments: INSTALLMENTS });
    await loaded();

    expect(button('Record payment')).toBeInTheDocument();
    noButton('Give extra time');
  });
});

describe('a phone the customer gave back', () => {
  it('is removed from the list only after a reason and the IMEI’s last 4 digits', async () => {
    const api = open('DEALER_ADMIN', { imei: '490154203237518' }, {
      'POST /devices/dev-1/close-registration': { outstandingAtClose: 27000 },
    });
    await loaded();

    fireEvent.click(button('Phone returned – remove'));

    const dialog = within(screen.getByRole('dialog', { name: 'Remove this phone?' }));
    expect(dialog.getByText(/Nothing is deleted/)).toBeInTheDocument();
    expect(dialog.getByTestId('return-balance')).toHaveTextContent('Rs 27,000');

    const confirm = dialog.getByRole('button', { name: 'Yes, remove phone' });
    expect(confirm).toBeDisabled();
    fill(dialog.getByLabelText('Reason'), 'Customer returned the phone');
    expect(confirm).toBeDisabled();
    fill(dialog.getByLabelText('Type the last 4 digits of the IMEI to confirm'), '7518');
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    expect(await screen.findByText('Went to /devices')).toBeInTheDocument();
    expect(api.to('POST /devices/dev-1/close-registration')[0].body).toEqual({
      reason: 'Customer returned the phone',
      confirmImeiLast4: '7518',
    });
  });

  it('keeps the dialog open with the server’s reason when the digits are wrong', async () => {
    open('DEALER_ADMIN', {}, {
      'POST /devices/dev-1/close-registration': fail(400, "The last 4 digits do not match this phone's IMEI."),
    });
    await loaded();

    fireEvent.click(button('Phone returned – remove'));
    const dialog = within(screen.getByRole('dialog', { name: 'Remove this phone?' }));
    fill(dialog.getByLabelText('Reason'), 'Customer returned the phone');
    fill(dialog.getByLabelText('Type the last 4 digits of the IMEI to confirm'), '0000');
    fireEvent.click(dialog.getByRole('button', { name: 'Yes, remove phone' }));

    expect(await screen.findByText("The last 4 digits do not match this phone's IMEI.")).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Remove this phone?' })).toBeInTheDocument();
  });

  it('removes nothing on cancel', async () => {
    const api = open('DEALER_ADMIN');
    await loaded();

    fireEvent.click(button('Phone returned – remove'));
    fireEvent.click(button('Cancel'));

    expect(screen.queryByRole('dialog', { name: 'Remove this phone?' })).not.toBeInTheDocument();
    expect(api.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('is for the shop owner only', async () => {
    open('DEALER_STAFF');
    await loaded();

    noButton('Phone returned – remove');
  });

  it('shows a removed phone as history, with nothing left to do', async () => {
    open('DEALER_ADMIN', { status: 'INACTIVE', retiredAt: '2026-11-20T10:00:00Z' });
    await loaded();

    expect(screen.getByText('Returned: removed from the list')).toBeInTheDocument();
    expect(screen.getByTestId('device-status')).toHaveTextContent('Returned');
    expect(screen.queryByRole('region', { name: 'What do you want to do?' })).not.toBeInTheDocument();
  });
});
