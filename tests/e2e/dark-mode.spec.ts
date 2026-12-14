import { expect, test } from '@playwright/test';
import { offline, onboard } from './helpers';

const DARK_BG = 'rgb(17, 18, 20)';
const LIGHT_BG = 'rgb(246, 245, 241)';

test.use({ deviceScaleFactor: 2 });

test('dark choice: Plan, a sheet and Reports render dark; switching to Light reloads light', async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'phone-390');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const bodyBg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await offline(page, baseURL!);
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('appearance', 'dark'));
  await page.reload();
  await expect.poll(bodyBg).toBe(DARK_BG);
  await onboard(page);
  await expect(page.getByRole('button', { name: 'Ready to Assign, IQD 0' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('plan-dark.png'), fullPage: true });

  await page.getByRole('button', { name: 'Ready to Assign, IQD 0' }).click();
  await expect(page.getByTestId('wmm-rta')).toBeVisible();
  await page.waitForTimeout(600); // the sheet slides in
  await page.screenshot({ path: info.outputPath('sheet-dark.png'), fullPage: true });
  await page.getByLabel('Close sheet').click({ position: { x: 5, y: 5 } });

  await page.getByRole('tab', { name: /Reports/ }).click();
  await expect(page.getByTestId('spending-total')).toBeVisible();
  await page.screenshot({ path: info.outputPath('reports-dark.png'), fullPage: true });

  await page.getByRole('tab', { name: /More/ }).click();
  await page.getByRole('button', { name: /^Appearance/ }).click();
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await page.getByRole('radio', { name: 'Light' }).click();
  await expect(page).toHaveURL(/\/onboarding/);
  await expect.poll(bodyBg).toBe(LIGHT_BG);

  expect(errors).toEqual([]);
});

test.describe('system choice', () => {
  test.use({ colorScheme: 'dark' });
  test("system choice follows the browser's dark preference", async ({ page, baseURL }, info) => {
    test.skip(info.project.name !== 'phone-390');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await offline(page, baseURL!);
    await page.goto('/');
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe(DARK_BG);
    await page.screenshot({ path: info.outputPath('onboarding-system-dark.png'), fullPage: true });
    expect(errors).toEqual([]);
  });
});
