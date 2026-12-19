import { it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { ShopAppDownloadPage } from './ShopAppDownloadPage.js';
import { mockApi, renderPage } from '../test/harness.js';
import { SHOP_RELEASE } from '../config/shopRelease.js';
it('links to the Google Play listing and explains same-account access', async () => {
  mockApi({ role: 'DEALER_ADMIN' }); renderPage(<ShopAppDownloadPage />);
  const link = await screen.findByRole('link', { name: 'Get it on Google Play' });
  expect(link).toHaveAttribute('href', 'https://play.google.com/store/apps/details?id=pk.almassdm.shop');
  expect(SHOP_RELEASE.playStoreUrl).toContain(SHOP_RELEASE.packageName);
  expect(screen.getByText(/saved shop records stay in your online account/)).toBeInTheDocument();
});
