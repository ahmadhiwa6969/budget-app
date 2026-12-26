import { expect, test, type Page } from '@playwright/test';
import { offline, onboard } from './helpers';

const boxOf = async (page: Page, testId: string) => (await page.getByTestId(testId).filter({ visible: true }).boundingBox())!;
/** 300 of one category and 200 of another. */
const CSV = [
  '"Id";"Date";"Category";"Amount";"Currency";"Note";"Wallet";"With"',
  ...Array.from({ length: 500 }, (_, i) => {
    const day = `${String((i % 28) + 1).padStart(2, '0')}/${String((i % 12) + 1).padStart(2, '0')}/2025`;
    return `${i + 1};"${day}";"${i % 5 < 3 ? 'Taxi' : 'Food & Beverage'}";"-${i + 1}.000";"IQD";"${i % 5 < 3 ? 'Ride' : 'Lunch'} ${i + 1}";"Cash";""`;
  }),
].join('\n');

test('many payments: a long press, a filter, Select all, a category, a deletion and both undos, with the same balance after it', async ({ page, baseURL }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);
  const isPhone = info.project.name === 'phone-390';
  const seen = (l: ReturnType<Page['locator']>) => l.filter({ visible: true });
  // The register beside Plan stays in the page when another tab is open: the one in front is the last.
  const button = (name: string | RegExp) => seen(page.getByRole('button', { name, exact: typeof name === 'string' })).last();
  const box = (name: RegExp) => seen(page.getByRole('checkbox', { name }));
  const text = (t: string) => seen(page.getByText(t, { exact: true }));
  const tab = (name: string) => (isPhone ? page.getByRole('tab', { name: new RegExp(name) }) : page.getByTestId('side-nav').getByRole('tab', { name }));
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });

  await tab('More').click();
  await button(/^Import from Money Lover/).click();
  const chooser = page.waitForEvent('filechooser');
  await button('Choose a Money Lover CSV').click();
  await (await chooser).setFiles({ name: 'many.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await expect(page.getByText('500 rows read · 500 to import')).toBeVisible();
  await button('Continue').click();
  await button('Continue').click();
  await button('Import 500 transactions').click();
  await button('Done').click({ timeout: 30_000 });
  await tab('Accounts').click();
  await button(/^Cash, /).click();
  const balance = seen(page.getByTestId('register-balance')).last();
  await expect(balance).toHaveText('−125,250,000');
  const before = await balance.textContent();
  await shot('register');

  // A long press starts with its row, and letting go does nothing more.
  await seen(page.getByRole('button', { name: /^(Lunch|Ride)/ })).first().hover();
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await expect(text('1 selected')).toBeVisible();
  const first = box(/Lunch|Ride/).first();
  await expect(first).toBeChecked();
  await box(/Lunch|Ride/).nth(1).click();
  await expect(text('2 selected')).toBeVisible();
  // The marks outlast scrolling away and back.
  await first.hover();
  await page.mouse.wheel(0, 9_000);
  await expect(first).not.toBeInViewport();
  await box(/Lunch|Ride/).last().click();
  await expect(text('3 selected')).toBeVisible();
  await shot('scrolled');

  // The bar of actions is clear of what is below it.
  const bar = await boxOf(page, 'choice-bar');
  expect(bar.y + bar.height).toBeLessThanOrEqual(isPhone ? (await page.getByRole('tab', { name: /Plan/ }).boundingBox())!.y : page.viewportSize()!.height);
  await page.mouse.wheel(0, -90_000);
  await expect(first).toBeInViewport();
  await expect(first).toBeChecked();

  // A search leaves only the marks of what it shows.
  await seen(page.getByRole('textbox', { name: 'Search transactions', exact: true })).last().fill('Ride');
  await button('Select all').click();
  await expect(text('300 selected')).toBeVisible();
  await button('Category').click();
  await expect(page.getByText('Category for 300 payments')).toBeVisible();
  await page.waitForTimeout(500);
  await shot('picker');
  await page.getByLabel('Search categories').fill('groc');
  await page.getByTestId('category-picker').getByRole('button', { name: 'Groceries' }).click();
  const undo = page.getByTestId('undo-bar');
  await expect(undo).toContainText('300 payments changed');
  await expect(balance).toHaveText(before!);
  await shot('changed');
  await button('Undo').click();
  await expect(undo).toHaveCount(0);

  await button('Select').click();
  await button('Select all').click();
  await button('Delete').click();
  await expect(page.getByText('Delete 300 payments?')).toBeVisible();
  await page.waitForTimeout(500);
  await shot('delete');
  await button('Delete 300 payments').click();
  await expect(undo).toContainText('300 payments deleted');
  await expect(seen(page.getByText('No transactions.')).last()).toBeVisible();
  await expect(balance).toHaveText('−50,400,000');
  await expect(balance).not.toHaveText(before!);
  const undoBox = await boxOf(page, 'undo-bar');
  expect(undoBox.x + undoBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await button('Undo').click();
  await expect(undo).toHaveCount(0);
  await expect(balance).toHaveText(before!);

  // Search has it too, and there Back is the header's.
  await button('Back').click();
  await button('Search transactions').click();
  await button('Select').click();
  await button('Select all').click();
  const all = `${/^(\d+) /.exec((await page.getByTestId('search-summary').textContent())!)![1]} selected`;
  expect(parseInt(all, 10)).toBeGreaterThanOrEqual(500);
  await expect(text(all)).toBeVisible();
  await seen(page.getByTestId('search-input')).fill('Lunch 5');
  await expect(text(all)).toHaveCount(0);
  await shot('search');
  await button('Close selection').click();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('dark, and on the smallest screen: nothing is cut off', async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'phone-390');
  await page.setViewportSize({ width: 320, height: 640 });
  await offline(page, baseURL!);
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('appearance', 'dark'));
  await page.reload();
  await onboard(page);
  for (const digit of ['7', '8']) {
    await page.getByRole('button', { name: 'Add transaction' }).click();
    await page.getByTestId('keypad').getByText(digit, { exact: true }).click();
    await page.getByTestId('keypad').getByText('000', { exact: true }).click();
    await page.getByRole('button', { name: 'Save expense' }).click();
  }
  await page.getByRole('button', { name: 'Needs a category', exact: true }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true }).filter({ visible: true });
  await button('Select').click();
  await page.getByRole('checkbox').first().click();
  await expect(page.getByText('1 selected')).toBeVisible();
  for (const name of ['Close selection', 'Select all', 'Category', 'Delete']) {
    const b = (await button(name).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(320);
    expect(b.height).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: info.outputPath('dark.png') });
  await button('Select all').click();
  await button('Delete').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: info.outputPath('dark-delete.png') });
});

test('in the register beside Plan', async ({ page, baseURL }, info) => {
  test.skip(info.project.name === 'phone-390');
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await page.getByTestId('keypad').getByText('7', { exact: true }).click();
  await page.getByTestId('keypad').getByText('000', { exact: true }).click();
  await page.getByRole('button', { name: 'Save expense' }).click();
  const pane = page.getByTestId('register-pane');
  await pane.getByRole('button', { name: 'Select', exact: true }).click();
  await pane.getByRole('button', { name: 'Select all' }).click();
  await expect(pane.getByText('1 selected')).toBeVisible();
  await page.screenshot({ path: info.outputPath('pane.png') });
  await pane.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete 1 payment' }).click();
  await expect(page.getByTestId('undo-bar')).toContainText('1 payment deleted');
  await expect(pane.getByRole('button', { name: 'Select', exact: true })).toHaveCount(0); // nothing is left to choose
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(pane.getByRole('button', { name: 'Select', exact: true })).toBeVisible();
});
