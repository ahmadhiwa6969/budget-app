import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { AmountHeader } from '../../../src/features/transactions/parts';

let mockDims = { width: 360, height: 780, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDims }));

const size = () => (StyleSheet.flatten(screen.getByTestId('amount').props.style) as { fontSize: number }).fontSize;
/** Inter Bold with tabular figures, measured in a browser: a figure is 0.647 of the size, a comma or point 0.269. */
const widthOf = (text: string) => [...text].reduce((n, c) => n + (/\d/.test(c) ? 0.6466 : 0.2686), 0) * size() * mockDims.fontScale;
/** What is left beside "IQD" in its frame, on a form with 16 at each side. */
const room = () => mockDims.width - 32 - 10 - (26 + 28 * mockDims.fontScale);

beforeEach(() => void (mockDims = { ...mockDims, width: 360, fontScale: 1 }));

test('an amount of an everyday size has the size it always had', async () => {
  for (const digits of ['', '1', '25000', '999999']) {
    const r = await render(<AmountHeader digits={digits} currency="IQD" />);
    expect(size()).toBe(44);
    await r.unmount();
  }
});

test.each([
  [320, 1], [360, 1], [390, 1], [360, 1.3], [360, 2],
])('twelve digits are whole on a screen of %i with text of %f', async (width, fontScale) => {
  mockDims = { ...mockDims, width, fontScale };
  for (const [digits, currency, text] of [['999999999999', 'IQD', '999,999,999,999'], ['999999999999.99', 'USD', '999,999,999,999.99']] as const) {
    const r = await render(<AmountHeader digits={digits} currency={currency} />);
    expect(screen.getByTestId('amount')).toHaveTextContent(text);
    expect(widthOf(text)).toBeLessThanOrEqual(room());
    expect(size() * fontScale).toBeGreaterThan(12);
    await r.unmount();
  }
});

test('goes by the place it really has, once that is known', async () => {
  mockDims = { ...mockDims, width: 1280 };
  await render(<AmountHeader digits="999999999999" currency="IQD" onPress={() => {}} />);
  expect(size()).toBe(44);
  await fireEvent(screen.getByTestId('amount-row'), 'layout', { nativeEvent: { layout: { width: 320, height: 60, x: 0, y: 0 } } });
  await fireEvent(screen.getByTestId('currency-frame'), 'layout', { nativeEvent: { layout: { width: 60, height: 32, x: 0, y: 0 } } });
  expect(widthOf('999,999,999,999')).toBeLessThanOrEqual(250);
  expect(size()).toBeGreaterThan(24);
});
