import { expect, test } from '@playwright/test';
import { offline, onboard } from './helpers';

const FIXTURE = 'tests/fixtures/moneylover/e2e-bills.csv';

test('bill suggestion → schedule, and the month review', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // 1. Today is 3 Dec 2026, so the November review card shows (days 1–7).
  await page.clock.setFixedTime(new Date('2026-12-03T10:00:00'));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);

  const wide = page.viewportSize()!.width >= 1024;
  const tab = (name: string) =>
    wide ? page.getByTestId('side-nav').getByRole('tab', { name }) : page.getByRole('tab', { name: new RegExp(name) });

  // 2. Import the fixture.
  await tab('More').click();
  await page.getByRole('button', { name: /^Import from Money Lover/ }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose a Money Lover CSV' }).click();
  await (await chooser).setFiles(FIXTURE);
  await expect(page.getByText('8 rows read · 8 to import')).toBeVisible();
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  await next.click();
  await next.click();
  // On the categories step: no balance-adjustment row, so the figures below stay exact.
  await page.getByRole('switch', { name: 'Keep my current balances' }).click();
  await page.getByRole('button', { name: 'Import 8 transactions' }).click();
  await expect(page.getByText('Imported 8 transactions (0 bad rows skipped, 0 already imported).')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  // 3. Plan suggests Earthlink; Schedule it opens the transaction with the repeat preset.
  await tab('Plan').click();
  const suggestions = page.getByTestId('bill-suggestions');
  await expect(suggestions).toContainText('Earthlink');
  await expect(suggestions).toContainText('IQD 35,000 · Every month · next 5 Dec 2026');
  await suggestions.getByRole('button', { name: 'Schedule Earthlink' }).click();
  await expect(page.getByText('Save to schedule this bill. This transaction becomes the first one.')).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click();

  // 4. Coming up has the bill; the suggestion is gone.
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByTestId('coming-up').getByRole('button', { name: /^Earthlink, .*, 5 Dec 2026, / })).toBeVisible();
  await expect(page.getByTestId('bill-suggestions')).toBeHidden();

  // 5. No duplicate transaction: still the 3 imported Earthlink payments.
  await tab('Accounts').click();
  await page.getByRole('button', { name: 'Search transactions' }).click();
  await page.getByLabel('Search payee, memo, category, account or amount').fill('35,000');
  await expect(page.getByTestId('search-summary')).toHaveText('3 transactions · net IQD −105,000');

  // 6. The November review, from the Plan card (leave Search first).
  await page.getByRole('button', { name: 'Back' }).click();
  await tab('Plan').click();
  const card = page.getByTestId('review-card');
  await expect(card).toContainText('Your November 2026');
  await card.getByRole('button', { name: 'Open your November 2026 review' }).click();
  await expect(page).toHaveURL(/\/review/);
  await expect(page.getByRole('heading', { name: 'Your November 2026' })).toBeVisible();
  const summary = page.getByTestId('review-summary');
  await expect(summary).toContainText('IQD 1,000,000');
  await expect(summary).toContainText('IQD 245,000');
  await expect(summary).toContainText('IQD +755,000');
  const changes = page.getByTestId('review-changes');
  await expect(changes).toContainText('new');
  await expect(changes).toContainText('+125%');
  await expect(page.getByTestId('review-overspent')).toContainText(
    'Nothing was assigned in November 2026, so there is no plan to compare against.',
  );
  await expect(page.getByTestId('review-biggest').getByRole('button').first()).toHaveAccessibleName(/^City Center, /);
  await expect(page.getByTestId('review-new-payees')).toContainText('City Center');
  const leftover = page.getByTestId('review-leftover');
  await expect(leftover).toContainText('Left unassigned at the end of November 2026: IQD 1,890,000');
  await expect(leftover).toContainText('Ready to Assign now: IQD 1,645,000');

  // 7. Assign it returns to the existing Plan tab on the current month; opening the review marked
  // November handled, so the card does not come back.
  await leftover.getByRole('button', { name: 'Assign it' }).click();
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByText('Dec 2026', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your November 2026' })).toBeHidden();
  await expect(page.getByTestId('review-card')).toBeHidden();
  expect(errors).toEqual([]);
});
