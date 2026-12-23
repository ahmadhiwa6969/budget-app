import { expect, test } from '@playwright/test';
import { offline, onboard } from './helpers';

test("a market bill is split with the app's keypad and Rest; three parts fit a small phone", async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'phone-390');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // 360x640 without the status bar and the navigation bar, which the web doesn't have.
  await page.setViewportSize({ width: 360, height: 568 });
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const type = async (pad: string, ...keys: string[]) => {
    for (const k of keys) await page.getByTestId(pad).getByText(k, { exact: true }).click();
  };
  const pick = async (part: number, name: string) => {
    await button(new RegExp(`^Part ${part} category`)).click();
    await page.getByLabel('Search categories').fill(name);
    await button(name).click();
  };

  await button('Add transaction').click();
  await type('keypad', '4', '7', '2', '5', '0');
  await button('Split').click();
  await pick(1, 'Groceries');
  await type('split-keypad', '3', '5', '000');
  await button('Add part').click();
  await expect(page.getByTestId('split-state')).toHaveText('12,250 left to split');
  await page.waitForTimeout(600); // the sheet slides in
  const list = (await page.getByTestId('split-parts').boundingBox())!;
  for (const i of [1, 2, 3]) {
    const row = (await button(new RegExp(`^Part ${i}, `)).boundingBox())!;
    expect(row.y).toBeGreaterThanOrEqual(list.y - 1);
    expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 1);
  }
  await page.screenshot({ path: info.outputPath('split.png') });

  await button('Done').click();
  // The reason that Save is off comes into view by itself.
  await expect(button('Category, Split (3), 12,250 left to split')).toBeInViewport({ ratio: 1 });
  await expect(button('Save expense')).toBeDisabled();
  await button(/^Category, Split/).click();
  await button('Remove part 3').click();
  await pick(2, 'Rent');
  await button('Rest · 12,250').click();
  await expect(page.getByTestId('split-state')).toHaveText('All split');
  await button('Done').click();
  await button('Save expense').click();
  await expect(page).toHaveURL(/\/plan$/);
  expect(errors).toEqual([]);
});
