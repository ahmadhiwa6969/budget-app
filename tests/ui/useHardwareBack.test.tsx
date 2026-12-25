import { act, render } from '@testing-library/react-native';
import React from 'react';
import { BackHandler } from 'react-native';
import { SheetsHidden, useBackLeavesApp, useHardwareBack } from '../../src/ui/components';

let listeners: (() => boolean | null | undefined)[] = [];
const press = () => act(async () => void [...listeners].reverse().some((l) => l()));
beforeEach(() => {
  listeners = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, l) => {
    listeners.push(l as never);
    return { remove: () => void (listeners = listeners.filter((x) => x !== l)) };
  });
});
afterEach(() => jest.restoreAllMocks());

const onBack = jest.fn(() => true);
const Screen = () => (useHardwareBack(onBack), null);
/** As in app/_layout.tsx. `isLoaded`: the screen can come after the cover, when the app opens locked. */
function App({ isCovered, isLoaded }: { isCovered: boolean; isLoaded: boolean }) {
  useBackLeavesApp(isCovered);
  return <SheetsHidden hidden={isCovered}>{isLoaded ? <Screen /> : null}</SheetsHidden>;
}

test('a screen behind a cover is not told of Back, also when it came after the cover; the app is left instead', async () => {
  const router = jest.fn(() => true);
  listeners.push(router); // it listens from the start
  const exit = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
  onBack.mockClear();
  const app = await render(<App isCovered isLoaded={false} />);
  await app.rerender(<App isCovered isLoaded />);
  await press();
  expect(onBack).not.toHaveBeenCalled();
  expect(router).not.toHaveBeenCalled();
  expect(exit).toHaveBeenCalledTimes(1);
  await app.rerender(<App isCovered={false} isLoaded />);
  await press();
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(exit).toHaveBeenCalledTimes(1);
});
