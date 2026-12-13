import { expect, test } from '@playwright/test';
import { offline, onboard } from './helpers';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ahead = (n: number) => {
  const d = new Date();
  const i = d.getFullYear() * 12 + d.getMonth() + n;
  return `${MONTHS[i % 12]} ${Math.floor(i / 12)}`;
};

test('forecast card and payoff planner', async ({ page, baseURL }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);

  const wide = page.viewportSize()!.width >= 1024;
  const tab = (name: string) =>
    wide ? page.getByTestId('side-nav').getByRole('tab', { name }) : page.getByRole('tab', { name: new RegExp(name) });
  const type = async (root: ReturnType<typeof page.getByTestId>, keys: string[]) => {
    for (const k of keys) await root.getByText(k, { exact: true }).click();
  };

  // An I owe account: Ali loan, IQD 300,000.
  await tab('Accounts').click();
  await page.getByRole('button', { name: 'Add account' }).click();
  const sheet = page.getByTestId('add-account-sheet');
  await page.getByLabel('Account name').fill('Ali loan');
  await sheet.getByText('I owe', { exact: true }).click();
  await type(sheet, ['3', '0', '0', '000']);
  await sheet.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('button', { name: /^Ali loan, / }).click();
  await expect(page.getByRole('heading', { name: 'Ali loan' })).toBeVisible();

  // Payoff planner from the register.
  await page.getByRole('button', { name: 'Payoff plan' }).click();
  const payoff = page.getByTestId('payoff-sheet');
  await expect(page.getByRole('heading', { name: 'Pay off Ali loan' })).toBeVisible();
  await expect(page.getByTestId('payoff-owed')).toHaveText('You owe IQD 300,000');
  await type(payoff.getByTestId('keypad'), ['5', '0', '000']);
  await expect(page.getByTestId('payoff-result')).toHaveText(`Paid off in 6 months — ${ahead(6)}`);
  await expect(page.getByTestId('payoff-faster')).toHaveText(`+25% (IQD 62,500): 5 months — ${ahead(5)}`);
  await page.getByLabel('Close sheet').click({ position: { x: 5, y: 5 } });
  await expect(payoff).toBeHidden();

  // Forecast card on Reports.
  await tab('Reports').click();
  await expect(page).toHaveURL(/\/reports$/);
  await expect(page.getByText('Forecast needs one full month of history.')).toBeVisible();
  const h12 = page.getByRole('button', { name: 'Forecast 12 months' });
  // react-native-web doesn't expose the selected state on buttons, so compare the chip fill.
  const fill = () => h12.evaluate((el) => getComputedStyle(el).backgroundColor);
  const before = await fill();
  await h12.click();
  await expect.poll(fill).not.toBe(before);

  // Net worth -> Where's my money -> You owe -> payoff planner.
  await page.getByRole('button', { name: 'Net worth, −300,000' }).click();
  await expect(page.getByTestId('wheres-my-money')).toBeVisible();
  await page.getByRole('button', { name: 'You owe, 300,000' }).click();
  await expect(page.getByRole('heading', { name: 'Pay off Ali loan' })).toBeVisible();

  await page.screenshot({ path: info.outputPath('forecast.png'), fullPage: true });
  expect(errors).toEqual([]);
});
