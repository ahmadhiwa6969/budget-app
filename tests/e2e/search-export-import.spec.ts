import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { offline, onboard } from './helpers';

const FIXTURE = 'tests/fixtures/moneylover/e2e-small.csv';
const HEADER = 'Date,Account,Payee,Category group,Category,Memo,Amount,Currency,Amount IQD,Transfer account,Approved';

test('search, filter, export and Money Lover import on web', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);

  const wide = page.viewportSize()!.width >= 1024;
  const tab = (name: string) =>
    wide ? page.getByTestId('side-nav').getByRole('tab', { name }) : page.getByRole('tab', { name: new RegExp(name) });

  /** More → Import from Money Lover, then the whole wizard with the fixture. */
  const importFixture = async () => {
    await tab('More').click();
    await page.getByRole('button', { name: /^Import from Money Lover/ }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose a Money Lover CSV' }).click();
    await (await chooser).setFiles(FIXTURE);
    await expect(page.getByText('3 rows read · 3 to import')).toBeVisible();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await next.click();
    await next.click();
    await page.getByRole('button', { name: 'Import 3 transactions' }).click();
  };

  // 0. A backup can be saved here, but not restored.
  await tab('More').click();
  await page.getByRole('button', { name: /^Backup and export/ }).click();
  await expect(page.getByRole('button', { name: 'Export budget (JSON)' })).toBeVisible();
  await expect(page.getByText('Restore works in the Android app.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a file' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back' }).click();

  // 1. First import.
  await importFixture();
  await expect(page.getByText('Imported 3 transactions (0 bad rows skipped, 0 already imported).')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  // 2. Same file again: nothing new.
  await importFixture();
  await expect(page.getByText('Imported 0 transactions (0 bad rows skipped, 3 already imported).')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  // 3. Search by amount.
  await tab('Accounts').click();
  await page.getByRole('button', { name: 'Search transactions' }).click();
  const input = page.getByLabel('Search payee, memo, category, account or amount');
  await input.fill('25,000');
  await expect(page.getByTestId('search-summary')).toHaveText('1 transaction · net IQD −25,000');

  // 4. Income chip.
  await input.fill('');
  await page.getByRole('button', { name: 'Income', exact: true }).click();
  await expect(page.getByTestId('search-summary')).toHaveText('1 transaction · net IQD 1,000,000');

  // 5. Export the results.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export these results' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^search-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync((await file.path())!, 'utf8');
  expect(csv.startsWith(`\uFEFF${HEADER}\r\n`)).toBe(true);
  expect(csv).toContain('Salary');
  expect(csv).not.toContain('Food');
  expect(csv.endsWith('\r\n')).toBe(true);
  expect(csv.split('\r\n').filter((l) => l !== '')).toHaveLength(2); // header + the one Income row

  // 6. Reload (the test build's data is in memory, so it starts empty and onboarding runs again):
  // the Income filter is remembered on the device.
  await page.reload();
  await onboard(page);
  await tab('Accounts').click();
  await page.getByRole('button', { name: 'Search transactions' }).click();
  await expect(page.getByRole('button', { name: 'Income', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});
