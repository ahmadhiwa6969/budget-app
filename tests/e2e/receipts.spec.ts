import { expect, test, type Page } from '@playwright/test';
import { offline, onboard } from './helpers';

/** A photo as a phone makes it: 3000x2000 lying on its side, red on the left and blue on the right, with "turn it" and a place in its EXIF. */
async function photoFromPhone(page: Page): Promise<Buffer> {
  const plain = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      [c.width, c.height] = [3000, 2000];
      const g = c.getContext('2d')!;
      g.fillStyle = 'red';
      g.fillRect(0, 0, 1500, 2000);
      g.fillStyle = 'blue';
      g.fillRect(1500, 0, 1500, 2000);
      return c.toDataURL('image/jpeg', 0.9).split(',')[1];
    }),
    'base64',
  );
  const u16 = (n: number) => [n >> 8, n & 255];
  const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 0xffff)];
  const entry = (tag: number, type: number, count: number, value: number[]) => [...u16(tag), ...u16(type), ...u32(count), ...value];
  const tiff = [
    ...[0x4d, 0x4d, 0, 42], ...u32(8),
    ...u16(2), ...entry(0x0112, 3, 1, [0, 6, 0, 0]), ...entry(0x8825, 4, 1, u32(38)), ...u32(0), // turn it to the right; where the place is
    ...u16(1), ...entry(1, 2, 2, [78, 0, 0, 0]), ...u32(0), // N
  ];
  const exif = Buffer.from([...Buffer.from('Exif\0\0'), ...tiff, ...Buffer.from('SAMSUNG 36.19N 44.01E')]);
  return Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xe1, ...u16(exif.length + 2)]), exif, plain.subarray(2)]);
}

test('a payment with a photo: added, opened, removed and brought back; the photo is small, upright and says nothing of its place', async ({ page, baseURL }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });

  await button('Add transaction').click();
  await page.getByTestId('keypad').getByText('7', { exact: true }).click();
  await page.getByTestId('keypad').getByText('000', { exact: true }).click();
  const buffer = await photoFromPhone(page);
  expect(buffer.includes('SAMSUNG')).toBe(true);
  const chooser = page.waitForEvent('filechooser');
  await button(/^Receipt, Add a photo/).click();
  await (await chooser).setFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer });
  await expect(button('Photo')).toBeInViewport({ ratio: 1 }); // it comes into view by itself
  await page.screenshot({ path: info.outputPath('form.png') });
  await button('Save expense').click();
  await expect(page).toHaveURL(/\/plan$/);

  // On a wide screen the register is beside Plan.
  if (info.project.name === 'phone-390') await button('Needs a category').click();
  await page.getByRole('button', { name: /^[^,]+, −7,000/ }).filter({ visible: true }).click();
  await button('Photo').click();
  const picture = page.getByTestId('photo-viewer').locator('img');
  await expect(picture).toHaveCount(1);
  const stored = await picture.evaluate(async (img: HTMLImageElement) => {
    const blob = await (await fetch(img.src)).blob();
    const map = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    [c.width, c.height] = [map.width, map.height];
    const g = c.getContext('2d')!;
    g.drawImage(map, 0, 0);
    const at = (y: number) => [...g.getImageData(map.width / 2, y, 1, 1).data.slice(0, 3)].map((v) => Math.round(v / 255));
    return { size: [map.width, map.height], top: at(100), bottom: at(map.height - 100), bytes: [...new Uint8Array(await blob.arrayBuffer())] };
  });
  expect(stored.size).toEqual([1067, 1600]);
  expect([stored.top, stored.bottom]).toEqual([[1, 0, 0], [0, 0, 1]]);
  expect(stored.bytes.length).toBeLessThan(2 * 1024 * 1024);
  const bytes = Buffer.from(stored.bytes);
  expect(['Exif', 'SAMSUNG', 'http'].filter((word) => bytes.includes(word))).toEqual([]);
  await page.screenshot({ path: info.outputPath('viewer.png') });

  await button('Remove photo').click();
  await expect(button(/^Receipt, Add a photo/)).toBeVisible();
  await button('Undo removing the photo').click();
  await expect(button('Photo')).toBeVisible();
  expect(errors).toEqual([]);
});
