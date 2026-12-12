import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockLog = jest.fn();
jest.mock('../../../src/platform/widgets', () => ({
  widgetsAvailable: true,
  getSaveLog: () => mockLog(),
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
}));

import { formatSaveLog, WidgetsScreen } from '../../../src/features/settings/WidgetsScreen';

const at = (h: number, m: number, s: number) => new Date(2026, 11, 12, h, m, s).getTime();

describe('Widget save log', () => {
  test('formatSaveLog lists the steps newest first with local timestamps', () => {
    expect(
      formatSaveLog([
        { at: at(9, 0, 1), stage: 'enqueued 0000abcd (widget 7)' },
        { at: at(9, 0, 2), stage: 'service start failed: IllegalStateException: Not allowed to start service' },
      ]),
    ).toBe(
      '2026-12-12 09:00:02  service start failed: IllegalStateException: Not allowed to start service\n' +
        '2026-12-12 09:00:01  enqueued 0000abcd (widget 7)',
    );
  });

  test('the screen shows the log as selectable text and refreshes it', async () => {
    mockLog.mockResolvedValueOnce([{ at: at(9, 0, 1), stage: 'enqueued 0000abcd (widget 7)' }]);
    await render(<WidgetsScreen />);
    const log = await screen.findByTestId('widget-save-log');
    expect(log.props.selectable).toBe(true);
    expect(log).toHaveTextContent('2026-12-12 09:00:01  enqueued 0000abcd (widget 7)');

    mockLog.mockResolvedValueOnce([
      { at: at(9, 0, 1), stage: 'enqueued 0000abcd (widget 7)' },
      { at: at(9, 0, 3), stage: 'JS done' },
    ]);
    await fireEvent.press(screen.getByText('Refresh'));
    expect(await screen.findByText(/JS done/)).toBeTruthy();
  });

  test('an empty log says so', async () => {
    mockLog.mockResolvedValueOnce([]);
    await render(<WidgetsScreen />);
    expect(await screen.findByText('No widget saves yet.')).toBeTruthy();
  });
});
