import { expect, test, type Page } from '@playwright/test';
import { offline, onboard } from './helpers';

// Same rules as src/features/transactions/format.ts dateLabel: Today, Yesterday, else "27 Dec 2026"
// (local time, like the app's today()).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const daysAhead = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A Coming up row: "Gym, IQD 25,000, 27 Dec 2026, Cash". */
const upcomingRow = (name: string, date: string) => new RegExp(`^${name}, .*, ${esc(date)}, `);

test('scheduled transactions: repeat, catch-up, Coming up, Enter now, Skip, delete, forecast', async ({ page, baseURL }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);

  const wide = page.viewportSize()!.width >= 1024;
  const tab = (name: string) =>
    wide ? page.getByTestId('side-nav').getByRole('tab', { name }) : page.getByRole('tab', { name: new RegExp(name) });
  const comingUp = page.getByTestId('coming-up');
  let account = '';

  const addExpense = async (keys: string[], name: string, repeat: (p: Page) => Promise<void>, date: 'Today' | 'Yesterday') => {
    await page.getByRole('button', { name: 'Add transaction' }).click();
    const add = page.getByTestId('quick-add');
    await expect(add).toBeVisible();
    const from = await add.getByRole('button', { name: /^From, / }).getAttribute('aria-label');
    account = from!.replace(/^From, /, '');
    const keypad = add.getByTestId('keypad');
    for (const k of keys) await keypad.getByText(k, { exact: true }).click();
    await add.getByLabel('Name / note').fill(name);
    await add.getByRole('button', { name: /^Repeat, / }).click();
    await expect(page.getByTestId('repeat-sheet')).toBeVisible();
    await repeat(page);
    await expect(page.getByTestId('repeat-sheet')).toBeHidden();
    await add.getByText(date, { exact: true }).click();
    await add.getByRole('button', { name: 'Save expense' }).click();
    await expect(page).toHaveURL(/\/plan$/);
  };

  /** The register of the expense account: beside Plan when wide, the Accounts tab otherwise. */
  const openRegister = async () => {
    if (wide) {
      const pane = page.getByTestId('register-pane');
      await pane.getByTestId('account-switcher').getByRole('button', { name: account, exact: true }).click();
      await expect(pane.getByRole('heading', { name: account })).toBeVisible();
      return pane;
    }
    await tab('Accounts').click();
    await page.getByRole('button', { name: new RegExp(`^${esc(account)}, `) }).click();
    await expect(page.getByRole('heading', { name: account })).toBeVisible();
    return page;
  };
  const backToPlan = async () => {
    if (!wide) {
      // Leave the Accounts tab on its list, so the next visit starts there.
      await page.getByRole('button', { name: 'Back' }).click();
      await expect(page.getByRole('heading', { name: account })).toBeHidden();
      await tab('Plan').click();
    }
    await expect(page).toHaveURL(/\/plan$/);
  };

  // 1. Gym, 25,000, every week from today: next on Coming up is 7 days ahead.
  await addExpense(['2', '5', '000'], 'Gym', (p) => p.getByTestId('repeat-sheet').getByText('Every week', { exact: true }).click(), 'Today');
  await expect(comingUp).toBeVisible();
  await expect(comingUp.getByRole('button', { name: upcomingRow('Gym', daysAhead(7)) })).toBeVisible();

  // 2. Water, 5,000, every 1 day from yesterday: yesterday's and today's rows are entered at once.
  await addExpense(
    ['5', '000'],
    'Water',
    async (p) => {
      const sheet = p.getByTestId('repeat-sheet');
      await sheet.getByText('Custom', { exact: true }).click();
      await sheet.getByRole('textbox', { name: 'Every' }).fill('1');
      await sheet.getByText('days', { exact: true }).click();
      await sheet.getByRole('button', { name: 'Done' }).click();
    },
    'Yesterday',
  );
  await expect(comingUp.getByRole('button', { name: upcomingRow('Water', daysAhead(1)) })).toBeVisible();
  let register = await openRegister();
  await expect(register.getByRole('button', { name: /^Water, −5,000/ })).toHaveCount(2);
  await expect(register.getByRole('button', { name: /^Gym, −25,000/ })).toHaveCount(1);
  await backToPlan();

  // 3. Enter now on Gym: a second Gym row; Coming up's next Gym is 14 days ahead.
  const gymRow = (date: string) => comingUp.getByTestId(/^upcoming-/).filter({ has: page.getByRole('button', { name: upcomingRow('Gym', date) }) });
  await gymRow(daysAhead(7)).getByRole('button', { name: 'Enter now' }).click();
  await expect(comingUp.getByRole('button', { name: upcomingRow('Gym', daysAhead(7)) })).toHaveCount(0);
  await expect(gymRow(daysAhead(14)).getByRole('button', { name: 'Enter now' })).toBeVisible();
  register = await openRegister();
  await expect(register.getByRole('button', { name: /^Gym, −25,000/ })).toHaveCount(2);
  await backToPlan();

  // 4. Skip on Water: its next date moves one day later.
  const waterRow = (date: string) => comingUp.getByTestId(/^upcoming-/).filter({ has: page.getByRole('button', { name: upcomingRow('Water', date) }) });
  await waterRow(daysAhead(1)).getByRole('button', { name: 'Skip' }).click();
  await expect(comingUp.getByRole('button', { name: upcomingRow('Water', daysAhead(1)) })).toHaveCount(0);
  await expect(waterRow(daysAhead(2)).getByRole('button', { name: 'Skip' })).toBeVisible();

  // 5. Gym's schedule screen: delete it. Coming up loses Gym; its two rows stay in the register.
  await comingUp.getByRole('button', { name: upcomingRow('Gym', daysAhead(14)) }).click();
  await expect(page.getByRole('heading', { name: 'Schedule' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete schedule' }).click();
  await page.getByTestId('delete-schedule').getByRole('button', { name: 'Delete schedule' }).click();
  await expect(page).toHaveURL(/\/plan$/);
  await expect(comingUp.getByRole('button', { name: /^Gym, / })).toHaveCount(0);
  await expect(comingUp.getByRole('button', { name: /^Water, / }).first()).toBeVisible();
  register = await openRegister();
  await expect(register.getByRole('button', { name: /^Gym, −25,000/ })).toHaveCount(2);
  await backToPlan();
  await page.screenshot({ path: info.outputPath('plan.png'), fullPage: true });

  // 6. Reports: the Forecast card renders.
  await tab('Reports').click();
  await expect(page).toHaveURL(/\/reports$/);
  await expect(page.getByTestId('forecast-card')).toBeVisible();
  expect(errors).toEqual([]);
});
