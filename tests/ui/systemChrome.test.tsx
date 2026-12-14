import React from 'react';
import { render } from '@testing-library/react-native';
import { AppState } from 'react-native';

jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));
jest.mock('../../src/platform/reload', () => ({ reloadApp: jest.fn(async () => undefined) }));

import { useSystemChrome } from '../../src/ui/systemChrome';

function Probe() {
  useSystemChrome();
  return null;
}

// Ruling: never reload on return from background (it could drop a half-typed transaction);
// a phone theme change under System applies at the next start.
test('does not watch the app coming back to reload it', async () => {
  const add = jest.spyOn(AppState, 'addEventListener');
  await render(<Probe />);
  expect(add).not.toHaveBeenCalled();
});
