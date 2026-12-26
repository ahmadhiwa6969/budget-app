import { expect, test, type Page } from '@playwright/test';
import { offline, onboard } from './helpers';

const boxOf = async (page: Page, testId: string) => (await page.getByTestId(testId).filter({ visible: true }).boundingBox())!;

test('a deleted payment is offered back: the bar is clear of what is below it, and Undo gives the same figures', async ({ page, baseURL }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);
  const isPhone = info.project.name === 'phone-390';
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true });
  const tab = (name: string) => (isPhone ? page.getByRole('tab', { name: new RegExp(name) }) : page.getByTestId('side-nav').getByRole('tab', { name }));

  await button('Add transaction').click();
  await page.getByTestId('keypad').getByText('7', { exact: true }).click();
  await page.getByTestId('keypad').getByText('000', { exact: true }).click();
  await button('Save expense').click();
  await expect(page).toHaveURL(/\/plan$/);
  const needs = button('Needs a category');
  await expect(needs).toContainText('−7,000');

  // Deleted from Plan's list on the phone, from the register beside it on a wide screen.
  const open = async () => {
    if (isPhone) await needs.click();
    await button(/^[^,]+, −7,000/).click();
  };
  const remove = async () => {
    await button('Delete').click();
    await expect(page.getByText('Delete this transaction?')).toBeVisible();
    await expect(page.getByText(/can.t be brought back/)).toHaveCount(0);
    await button('Delete transaction').click();
    await expect(page.getByTestId('undo-bar')).toContainText('Payment deleted');
  };
  await open();
  await remove();
  await expect(button(/^[^,]+, −7,000/)).toHaveCount(0);
  await expect(page.locator('[aria-live=polite]').filter({ has: page.getByTestId('undo-bar') })).toHaveCount(1); // read out
  const bar = await boxOf(page, 'undo-bar');
  const view = page.viewportSize()!;
  expect(bar.y + bar.height).toBeLessThan(view.height);
  expect(bar.x).toBeGreaterThanOrEqual(0);
  expect(bar.x + bar.width).toBeLessThanOrEqual(view.width);
  if (isPhone) {
    const tabBar = (await page.getByRole('tab', { name: /Plan/ }).boundingBox())!;
    expect(bar.y + bar.height).toBeLessThanOrEqual(tabBar.y);
  }
  await page.screenshot({ path: info.outputPath('deleted.png') });

  // On Plan it stands above the Add button.
  await tab('Plan').click();
  await expect(needs).toHaveCount(0);
  const add = (await button('Add transaction').boundingBox())!;
  const onPlan = await boxOf(page, 'undo-bar');
  expect(onPlan.y + onPlan.height).toBeLessThanOrEqual(add.y);
  await page.screenshot({ path: info.outputPath('plan.png') });
  await button('Undo').click();
  await expect(page.getByTestId('undo-bar')).toHaveCount(0);
  await expect(needs).toContainText('−7,000');

  // Left alone it goes, and the payment stays deleted.
  await open();
  await remove();
  await expect(page.getByTestId('undo-bar')).toHaveCount(0, { timeout: 12_000 });
  await tab('Plan').click();
  await expect(needs).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('twelve digits are whole in the form, also on the smallest screen', async ({ page, baseURL }, info) => {
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);
  if (info.project.name === 'phone-390') await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const nine = page.getByTestId('keypad').getByText('9', { exact: true });
  await nine.click();
  const oneLine = (await page.getByTestId('amount').boundingBox())!.height;
  for (let i = 1; i < 12; i++) await nine.click();
  const amount = page.getByTestId('amount');
  await expect(amount).toHaveText('999,999,999,999');
  const [text, row, currency] = [(await amount.boundingBox())!, await boxOf(page, 'amount-row'), (await page.getByTestId('currency').boundingBox())!];
  expect(text.height).toBeLessThanOrEqual(oneLine);
  expect(text.x).toBeGreaterThanOrEqual(row.x);
  expect(text.x + text.width).toBeLessThan(currency.x);
  expect(currency.x + currency.width).toBeLessThanOrEqual(row.x + row.width);
  // The text itself, not only its box.
  expect(await amount.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('digits.png') });
});

test('the month review says what has no category yet, and leads to it', async ({ page, baseURL }, info) => {
  await page.clock.setFixedTime(new Date('2026-12-10T10:00:00'));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await page.getByTestId('keypad').getByText('7', { exact: true }).click();
  await page.getByTestId('keypad').getByText('000', { exact: true }).click();
  await page.getByRole('button', { name: 'Save expense' }).click();
  const wide = info.project.name !== 'phone-390';
  await (wide ? page.getByTestId('side-nav').getByRole('tab', { name: 'Reports' }) : page.getByRole('tab', { name: /Reports/ })).click();
  await page.getByRole('button', { name: 'Monthly review' }).click();
  await expect(page.getByText('Nothing was recorded in November 2026.')).toBeVisible();
  await page.getByRole('button', { name: 'Next month' }).filter({ visible: true }).click();
  const card = page.getByTestId('review-uncategorised');
  await expect(card).toContainText('IQD 7,000');
  await page.screenshot({ path: info.outputPath('review.png') });
  await card.getByRole('button', { name: 'Choose categories' }).click();
  await expect(page).toHaveURL(/\/accounts\?.*needs-category/);
  await expect(page.getByText('December 2026').filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Needs a category, −7,000, Qi Card' }).filter({ visible: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('needs.png') });
  // Plan's own way there, later, is for all months.
  const show = page.getByRole('button', { name: 'Show all months' }).filter({ visible: true });
  await expect(show).toBeVisible();
  await (wide ? page.getByTestId('side-nav').getByRole('tab', { name: 'Plan' }) : page.getByRole('tab', { name: /Plan/ })).click();
  await page.getByRole('button', { name: 'Needs a category', exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole('button', { name: 'Needs a category, −7,000, Qi Card' }).filter({ visible: true })).toBeVisible();
  await expect(show).toHaveCount(0);
});
