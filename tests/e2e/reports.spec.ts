import { expect, test } from '@playwright/test';
import { offline, onboard } from './helpers';

test('reports: spending two-level, net worth opens the explainer, banner opens it too', async ({ page, baseURL }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);

  // A 12,000 Groceries expense (accounts start at 0, so RTA stays IQD 0).
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const add = page.getByTestId('quick-add');
  for (const k of ['1', '2', '0', '0', '0']) await add.getByTestId('keypad').getByText(k, { exact: true }).click();
  await add.getByRole('button', { name: 'Category, None' }).click();
  const picker = page.getByTestId('category-picker');
  await picker.getByRole('button', { name: 'Everyday', exact: true }).click();
  await picker.getByRole('button', { name: 'Groceries', exact: true }).click();
  await add.getByRole('button', { name: 'Save expense' }).click();
  await expect(page.getByTestId('rta-amount')).toHaveText('IQD 0');

  // Banner explainer reconciles.
  await page.getByRole('button', { name: 'Ready to Assign, IQD 0' }).click();
  await expect(page.getByText(/In categories/)).toBeVisible();
  await expect(page.getByTestId('wmm-rta')).toHaveText('0');
  await page.getByLabel('Close sheet').click({ position: { x: 5, y: 5 } });

  const wide = page.viewportSize()!.width >= 1024;
  const nav = wide ? page.getByTestId('side-nav').getByRole('tab', { name: 'Reports' }) : page.getByRole('tab', { name: /Reports/ });
  await nav.click();
  await expect(page).toHaveURL(/\/reports$/);
  await expect(page.getByTestId('spending-total')).toHaveText('IQD 12,000');
  await page.getByRole('button', { name: 'Everyday, 12,000, 100%' }).click();
  await expect(page.getByRole('button', { name: 'Groceries, 12,000' })).toBeVisible();
  await page.getByRole('button', { name: 'All groups' }).click();
  await expect(page.getByText('Not enough history yet')).toBeVisible();
  await expect(page.getByTestId('net-worth')).toHaveText('IQD −12,000');
  await page.getByRole('button', { name: 'Net worth, −12,000' }).click();
  await expect(page.getByTestId('wheres-my-money')).toBeVisible();

  await page.screenshot({ path: info.outputPath('reports.png'), fullPage: true });
  expect(errors).toEqual([]);
});
