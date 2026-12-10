import { expect, type Page, test } from '@playwright/test';

// Runs against the static web export built with EXPO_PUBLIC_FAKE_REPO=1 (playwright.config.ts):
// local-only session, in-memory repository, a fresh empty budget on every page load.

/** Offline apart from the app itself: no Supabase, no live-rate APIs. */
async function offline(page: Page, baseURL: string) {
  await page.route((url) => !url.href.startsWith(baseURL), (route) => route.abort());
}

async function onboard(page: Page) {
  const next = (label = 'Continue') => page.getByRole('button', { name: label, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  await next();
  await page.getByLabel('Budget name').fill('Home');
  await next();
  await next(); // accounts: the suggested ones
  await next(); // categories: the starter set
  await next('Finish'); // no USD balance, so no rate is needed
  await next('Start budgeting');
  await expect(page).toHaveURL(/\/plan$/);
}

test('add an expense: Ready to Assign changes and the register shows the row', async ({ page, baseURL }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);

  // "Signs in": local-only, so there is no sign-in screen; a new budget lands on onboarding.
  await page.goto('/');
  await expect(page).toHaveURL(/\/onboarding/);
  // A fake-repo build always says so.
  await expect(page.getByTestId('test-build-banner')).toHaveText('Test build — data is not saved');
  await onboard(page);

  const rta = page.getByTestId('rta-amount');
  await expect(rta).toHaveText('IQD 0');

  await page.getByRole('button', { name: 'Add transaction' }).click();
  const add = page.getByTestId('quick-add');
  await expect(add).toBeVisible();
  const from = await add.getByRole('button', { name: /^From, / }).getAttribute('aria-label');
  const account = from!.replace(/^From, /, '');
  const keypad = add.getByTestId('keypad');
  for (const k of ['1', '2', '0', '0', '0']) await keypad.getByText(k, { exact: true }).click();
  await add.getByLabel('Name / note').fill('Bread');
  await add.getByRole('button', { name: 'Save expense' }).click();

  // An uncategorised expense comes out of Ready to Assign.
  await expect(page).toHaveURL(/\/plan$/);
  await expect(rta).toHaveText('IQD −12,000');

  const wide = page.viewportSize()!.width >= 1024;
  if (wide) {
    // Side navigation, and the register beside Plan.
    await expect(page.getByTestId('side-nav')).toBeVisible();
    const pane = page.getByTestId('register-pane');
    await expect(pane).toBeVisible();
    await pane.getByTestId('account-switcher').getByRole('button', { name: account, exact: true }).click();
    await expect(pane.getByRole('heading', { name: account })).toBeVisible();
    await expect(pane.getByRole('button', { name: /^Bread, −12,000/ })).toBeVisible();
  } else {
    await expect(page.getByTestId('side-nav')).toHaveCount(0);
    await expect(page.getByTestId('register-pane')).toHaveCount(0);
    await page.getByRole('tab', { name: /Accounts/ }).click();
    await page.getByRole('button', { name: new RegExp(`^${account}, `) }).click();
    await expect(page.getByRole('heading', { name: account })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Bread, −12,000/ })).toBeVisible();
  }

  await expect(page.getByTestId('test-build-banner')).toBeVisible();
  await page.screenshot({ path: info.outputPath('plan.png'), fullPage: true });
  expect(errors).toEqual([]);
});
