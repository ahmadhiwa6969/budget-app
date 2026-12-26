import { expect, test, type Page } from '@playwright/test';
import { offline, onboard } from './helpers';

const box = async (page: Page, testId: string) => (await page.getByTestId(testId).filter({ visible: true }).boundingBox())!;

test('assigned, moved, covered and assigned by itself, and a deleted category: each Undo gives the same figures', async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true });
  const bar = page.getByTestId('undo-bar').filter({ visible: true });
  const list = page.getByTestId('plan-list');
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  const sheet = (id: string) => page.getByTestId(id);
  const type = async (id: string, ...keys: string[]) => {
    for (const k of keys) await sheet(id).getByRole('button', { name: k, exact: true }).click();
  };
  /** Ready to Assign and every category's amount, from the top of the Plan to its end. */
  const figures = async () => {
    const seen = new Set<string>([(await page.getByTestId('rta-amount').textContent())!]);
    await list.evaluate((e) => void (e.scrollTop = 0));
    for (let end = false; !end; ) {
      for (const name of await list.getByRole('button', { name: /, (available|owes you|settled)/ }).evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')!))) seen.add(name);
      end = await list.evaluate((e) => {
        const at = e.scrollTop;
        e.scrollTop += 300;
        return e.scrollTop === at;
      });
      await page.waitForTimeout(50);
    }
    await list.evaluate((e) => void (e.scrollTop = 0));
    return [...seen];
  };
  const undone = async (before: string[]) => {
    await button('Undo').click();
    await expect(bar).toHaveCount(0);
    await expect.poll(figures).toEqual(before);
  };

  // 600,000 to assign, and Taxi overspent by 4,000.
  const pay = async (...keys: string[]) => {
    for (const k of keys) await page.getByTestId('keypad').getByText(k, { exact: true }).click();
  };
  await button('Add transaction').click();
  await page.getByRole('tab', { name: 'Income' }).click();
  await pay('6', '0', '0', '000');
  await button(/^Save income/).click();
  await button('Add transaction').click();
  await pay('4', '000');
  await button(/^Category, /).click();
  const choices = page.getByTestId('category-list');
  await choices.getByRole('button', { name: /^Everyday/ }).click();
  await choices.getByRole('button', { name: /^Taxi & transport/ }).click();
  await button('Save expense').click();
  await expect(button('Taxi & transport, available −4,000')).toHaveCount(1);
  const start = await figures();
  expect(start.length).toBeGreaterThan(8);

  // Assign.
  await button(/^Groceries, available/).click();
  await type('assign-sheet', '5', '0', '000');
  await sheet('assign-sheet').getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(bar).toContainText('IQD 50,000 assigned to Groceries');
  await expect(button('Groceries, available 50,000')).toHaveCount(1);
  // The bar is clear of the Add button, and the last row can be scrolled out from under it.
  const add = (await button('Add transaction').boundingBox())!;
  const at = await box(page, 'undo-bar');
  expect(at.y + at.height).toBeLessThanOrEqual(add.y);
  await list.evaluate((e) => void (e.scrollTop = e.scrollHeight));
  await page.waitForTimeout(100);
  await list.evaluate((e) => void (e.scrollTop = e.scrollHeight));
  const last = (await list.getByRole('button', { name: /, (available|owes you|settled)/ }).last().boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual((await box(page, 'undo-bar')).y);
  await shot('last-row');
  await undone(start);

  // With the bar there, the keys of the next sheet can be pressed: click() fails when something else would get it.
  await button(/^Groceries, available/).click();
  await type('assign-sheet', '7', '0', '000');
  await sheet('assign-sheet').getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(bar).toContainText('IQD 70,000 assigned to Groceries');
  const assigned = await figures();
  await button(/^Groceries, available/).click();
  await expect(sheet('assign-sheet')).toBeVisible();
  for (let i = 0; i < 5; i++) await sheet('assign-sheet').getByRole('button', { name: 'Delete digit' }).click({ timeout: 3_000 });
  await type('assign-sheet', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '000');
  await shot('sheet');
  await page.getByLabel('Close sheet').click({ position: { x: 5, y: 5 } });

  // Move, and cover.
  await button(/^Groceries, available/).click();
  await button('Move money').click();
  await button('To Household').click();
  await button('Confirm').click();
  await expect(bar).toContainText('IQD 70,000 moved from Groceries to Household');
  await shot('moved');
  await undone(assigned);
  await button(/^Taxi & transport, available/).click();
  await button('Cover overspending').click();
  await button('From Groceries').click();
  await button('Confirm').click();
  await expect(bar).toContainText('IQD 4,000 moved from Groceries to Taxi & transport');
  await undone(assigned);

  // By itself, in the next month: what was assigned in this one. The bar names that month, also from another one.
  await button('Next month').click();
  await expect(list.getByRole('button', { name: /^Rent, available/ })).toHaveCount(1);
  await expect.poll(async () => (await figures()).some((f) => f.startsWith('Groceries, available 70,000'))).toBe(true);
  const next = await figures();
  await button('Assign').click();
  await button(/^Assigned last month, 70,000/).click();
  await expect(bar).toContainText(/^IQD 70,000 assigned to 1 category in \w+ \d{4}/);
  await shot('auto');
  await button('Previous month').click();
  await expect(bar).toContainText(/ in \w+ \d{4}/);
  await button('Undo').click();
  await expect(bar).toHaveCount(0);
  await button('Next month').click();
  await expect.poll(figures).toEqual(next);
  await button('Previous month').click();
  await expect.poll(figures).toEqual(assigned);

  // A category with a payment, deleted.
  await button('Edit plan').click();
  await button('Edit Taxi & transport').click();
  await button('Delete category').click();
  await button('Household').click();
  await button('Delete and move').click();
  await expect(bar).toContainText('Category Taxi & transport deleted');
  await expect(button('Edit Taxi & transport')).toHaveCount(0);
  await shot('category-deleted');
  await button('Undo').click();
  await expect(button('Edit Taxi & transport')).toHaveCount(1);
  await page.goBack();
  await expect.poll(figures).toEqual(assigned);
  expect(errors).toEqual([]);
});
