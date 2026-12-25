import {describe,it,expect} from 'vitest';
import {screen,fireEvent,within,waitFor} from '@testing-library/react';
import {PendingWork} from './PendingWork.js';
import {mockApi,renderPage,fail} from '../../test/harness.js';
it('reopens saved phone setup rather than registering another sale',async()=>{mockApi({role:'DEALER_ADMIN',routes:{'GET /sale-drafts':{drafts:[],devices:[{id:'pending-phone',brand:'Samsung',model:'A15',status:'ENROLLED',customer:{name:'Test Buyer'}}]}}});renderPage(<PendingWork/>);fireEvent.click(await screen.findByRole('button',{name:/Pending work/}));fireEvent.click(await screen.findByRole('button',{name:'Continue setup'}));expect(await screen.findByText('Went to /enrollment?device=pending-phone')).toBeInTheDocument();});
it('restores a partial sale form without reusing a signature',async()=>{mockApi({role:'DEALER_ADMIN',routes:{'GET /sale-drafts':{drafts:[{id:'c7b2c8ab-c723-4012-a8f1-f4847a7b46f9',version:2,data:{form:{customerName:'Pending Buyer',model:'A15',purchasePrice:54000,downPayment:16000}}}],devices:[]}}});renderPage(<PendingWork/>);fireEvent.click(await screen.findByRole('button',{name:/Pending work/}));fireEvent.click(await screen.findByRole('button',{name:'Continue sale'}));expect(await screen.findByPlaceholderText('e.g. Muhammad Aslam')).toHaveValue('Pending Buyer');expect(screen.getByPlaceholderText('e.g. 54000')).toHaveValue(54000);expect(screen.getByLabelText('Advance (Rs)')).toHaveValue(16000);});

// ---------------------------------------------------------------------------
// Deleting pending work
// ---------------------------------------------------------------------------

const DRAFT = { id: 'c7b2c8ab-c723-4012-a8f1-f4847a7b46f9', version: 1, data: { form: { customerName: 'Half Filled', model: 'A15' } } };
const PHONE = { id: 'pending-phone', brand: 'Samsung', model: 'A15', status: 'PENDING', maskedImei: '***********7518', customer: { name: 'Test Buyer' } };

async function openPending(role: 'DEALER_ADMIN' | 'DEALER_STAFF', routes: Record<string, unknown> = {}) {
  const api = mockApi({ role, routes: { 'GET /sale-drafts': { drafts: [DRAFT], devices: [PHONE] }, ...routes } });
  renderPage(<PendingWork />);
  fireEvent.click(await screen.findByRole('button', { name: /Pending work/ }));
  await screen.findByText('Half Filled');
  return api;
}

describe('deleting a saved sale form', () => {
  it('asks first, then deletes it', async () => {
    const api = await openPending('DEALER_STAFF', { [`DELETE /sale-drafts/${DRAFT.id}`]: { success: true } });
    const card = within(screen.getByTestId(`draft-${DRAFT.id}`));

    fireEvent.click(card.getByRole('button', { name: 'Delete' }));
    expect(api.to(`DELETE /sale-drafts/${DRAFT.id}`)).toHaveLength(0);
    api.on('GET /sale-drafts', { drafts: [], devices: [PHONE] });
    fireEvent.click(card.getByRole('button', { name: 'Yes, delete' }));

    expect(await screen.findByText('Saved form deleted.')).toBeInTheDocument();
    expect(api.to(`DELETE /sale-drafts/${DRAFT.id}`)).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('Half Filled')).not.toBeInTheDocument());
  });

  it('keeps it on "No, keep it"', async () => {
    const api = await openPending('DEALER_STAFF');
    const card = within(screen.getByTestId(`draft-${DRAFT.id}`));

    fireEvent.click(card.getByRole('button', { name: 'Delete' }));
    fireEvent.click(card.getByRole('button', { name: 'No, keep it' }));

    expect(card.getByRole('button', { name: 'Continue sale' })).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });
});

describe('deleting a phone awaiting setup', () => {
  it('closes the registration after the IMEI’s last 4 digits', async () => {
    const api = await openPending('DEALER_ADMIN', { 'POST /devices/pending-phone/close-registration': { outstandingAtClose: 0 } });
    const card = within(screen.getByTestId('pending-phone-pending-phone'));
    expect(card.getByText('IMEI ***********7518')).toBeInTheDocument();

    fireEvent.click(card.getByRole('button', { name: 'Delete' }));
    const confirm = card.getByRole('button', { name: 'Yes, delete' });
    expect(confirm).toBeDisabled();
    fireEvent.change(card.getByLabelText('Type the last 4 digits of the IMEI to confirm'), { target: { value: '7518' } });
    api.on('GET /sale-drafts', { drafts: [DRAFT], devices: [] });
    fireEvent.click(confirm);

    expect(await screen.findByText('Pending phone deleted. Its setup code no longer works.')).toBeInTheDocument();
    expect(api.to('POST /devices/pending-phone/close-registration')[0].body).toEqual({
      reason: 'Sale cancelled',
      confirmImeiLast4: '7518',
    });
    expect(await screen.findByText('No phones awaiting setup.')).toBeInTheDocument();
  });

  it('shows the server’s reason when the digits are wrong', async () => {
    await openPending('DEALER_ADMIN', {
      'POST /devices/pending-phone/close-registration': fail(400, "The last 4 digits do not match this phone's IMEI."),
    });
    const card = within(screen.getByTestId('pending-phone-pending-phone'));

    fireEvent.click(card.getByRole('button', { name: 'Delete' }));
    fireEvent.change(card.getByLabelText('Type the last 4 digits of the IMEI to confirm'), { target: { value: '0000' } });
    fireEvent.click(card.getByRole('button', { name: 'Yes, delete' }));

    expect(await screen.findByText("The last 4 digits do not match this phone's IMEI.")).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Yes, delete' })).toBeInTheDocument();
  });

  it('is for the shop owner only', async () => {
    await openPending('DEALER_STAFF');
    const card = within(screen.getByTestId('pending-phone-pending-phone'));

    expect(card.getByRole('button', { name: 'Continue setup' })).toBeInTheDocument();
    expect(card.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.getByText('Only the shop owner can delete a pending phone.')).toBeInTheDocument();
  });
});
