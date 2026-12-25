// On Android a one-line field that isn't left-aligned keeps the finger that starts on it, so that the form doesn't scroll.
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Platform } from 'react-native';
import { EndsSheet } from '../../src/features/schedules/EndsSheet';
import { RepeatSheet } from '../../src/features/schedules/RepeatSheet';
import { AmountHeader, NameRow } from '../../src/features/transactions/parts';
import { PayeeField } from '../../src/features/transactions/PayeeField';
import { RateRow } from '../../src/features/transactions/RateRow';
import { LineInput } from '../../src/ui/components';

const setOS = (os: string) => jest.replaceProperty(Platform, 'OS', os as typeof Platform.OS);
afterEach(() => jest.restoreAllMocks());
const noop = () => {};

describe('on Android', () => {
  beforeEach(() => setOS('android'));

  test.each<[string, string, () => React.ReactElement]>([
    ['the payee', 'Payee', () => <PayeeField value="" onChange={noop} payees={[]} transactions={[]} />],
    ['the name / note', 'Name / note', () => <AmountHeader digits="" currency="IQD" name="" onName={noop} />],
    ["a favourite's name", 'Name', () => <NameRow value="" onChange={noop} />],
    ['the rate', 'Rate', () => <RateRow currency="USD" rateMilli={null} text="" onText={noop} />],
    ['how often', 'Every', () => <RepeatSheet rule={{ freq: 'day', every: 17 }} onPick={noop} onClose={noop} />],
    ['how many times', 'Times', () => <EndsSheet ends={{ kind: 'count', count: 3 }} startDate="2026-12-25" onPick={noop} onClose={noop} />],
  ])('%s lets the form scroll, and its action key still closes the keyboard', async (_name, label, ui) => {
    await render(ui());
    expect(screen.getByLabelText(label).props).toMatchObject({ multiline: true, submitBehavior: 'blurAndSubmit' });
  });

  test.each([
    ['Corner\nshop', 'Corner shop'],
    ['Corner\r\n\r\nshop', 'Corner shop'],
    ['Corner shop\n', 'Corner shop'],
    ['\nCorner shop', 'Corner shop'],
    ['Corner ', 'Corner '],
  ])('%j typed or pasted stays one line', async (typed, kept) => {
    const onChangeText = jest.fn();
    await render(<LineInput accessibilityLabel="Line" value="" onChangeText={onChangeText} />);
    await fireEvent.changeText(screen.getByLabelText('Line'), typed);
    expect(onChangeText).toHaveBeenCalledWith(kept);
  });

  test('a line break from elsewhere (an import) shows as a space, as in a plain field', async () => {
    const onChangeText = jest.fn();
    await render(<LineInput accessibilityLabel="Line" value={'Corner\nshop'} onChangeText={onChangeText} />);
    expect(screen.getByLabelText('Line').props.value).toBe('Corner shop');
    expect(onChangeText).not.toHaveBeenCalled();
  });
});

test.each(['web', 'ios'])('on %s it is a plain field', async (os) => {
  setOS(os);
  const onChangeText = jest.fn();
  await render(<LineInput accessibilityLabel="Line" value="a" onChangeText={onChangeText} />);
  const field = screen.getByLabelText('Line');
  expect(field.props.multiline).toBeFalsy();
  await fireEvent.changeText(field, 'ab');
  expect(onChangeText).toHaveBeenCalledWith('ab');
});
