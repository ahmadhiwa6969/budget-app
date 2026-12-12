import { expect, type Page } from '@playwright/test';

/** Offline apart from the app itself: no Supabase, no live-rate APIs. */
export async function offline(page: Page, baseURL: string) {
  await page.route((url) => !url.href.startsWith(baseURL), (route) => route.abort());
}

export async function onboard(page: Page) {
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
