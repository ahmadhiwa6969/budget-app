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
function App({ isCovered, isLoaded, isDeciding = false }: { isCovered: boolean; isLoaded: boolean; isDeciding?: boolean }) {
  useBackLeavesApp(isCovered, isDeciding);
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

test('while it is being decided whether to lock, Back does nothing: it neither leaves the app nor reaches a screen', async () => {
  const router = jest.fn(() => true);
  listeners.push(router);
  const exit = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
  onBack.mockClear();
  const app = await render(<App isCovered isLoaded isDeciding />);
  await press();
  expect([onBack, router, exit].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
  // Not locked after all: the next one is for the screen again.
  await app.rerender(<App isCovered={false} isLoaded />);
  await press();
  expect([onBack, router, exit].map((f) => f.mock.calls.length)).toEqual([1, 0, 0]);
  // Locked: it leaves the app.
  await app.rerender(<App isCovered isLoaded isDeciding />);
  await app.rerender(<App isCovered isLoaded />);
  await press();
  expect([onBack, router, exit].map((f) => f.mock.calls.length)).toEqual([1, 0, 1]);
});

test('when the decision takes longer than two seconds, Back leaves the app; the next decision has its own two seconds', async () => {
  const exit = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
  const router = jest.fn(() => true);
  listeners.push(router);
  const clock = jest.spyOn(performance, 'now').mockReturnValue(5_000);
  const app = await render(<App isCovered isLoaded isDeciding />);
  clock.mockReturnValue(6_900);
  await app.rerender(<App isCovered isLoaded isDeciding />);
  await press();
  expect(exit).toHaveBeenCalledTimes(0);
  clock.mockReturnValue(7_100);
  await press();
  expect(exit).toHaveBeenCalledTimes(1);
  await app.rerender(<App isCovered={false} isLoaded />);
  await app.rerender(<App isCovered isLoaded isDeciding />);
  await press();
  expect(exit).toHaveBeenCalledTimes(1);
  expect(router).not.toHaveBeenCalled();
});

test('Back is caught from the moment that the cover is drawn', async () => {
  let duringLayout = -1;
  const Cover = () => {
    React.useLayoutEffect(() => void (duringLayout = listeners.length));
    return null;
  };
  const Shell = () => {
    useBackLeavesApp(true, true);
    return null;
  };
  // Layout effects run in this order, before anything can be pressed; a passive effect would come later.
  await render(<><Shell /><Cover /></>);
  expect(duringLayout).toBe(1);
});
