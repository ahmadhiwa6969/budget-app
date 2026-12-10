import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { Keypad } from '../../src/ui/components/Keypad';
import { pillStatus } from '../../src/ui/components/Pill';
import { Tip } from '../../src/ui/components/Tip';
import { TipStoreProvider, TipStore } from '../../src/ui/components/TipStore';
import { AmountText } from '../../src/ui/components/AmountText';
import { MonthSwitcher } from '../../src/ui/components/MonthSwitcher';

describe('Keypad', () => {
  it('keypad 000 builds 12000', async () => {
    const onChange = jest.fn();
    const { rerender } = await render(<Keypad value="" currency="IQD" onChange={onChange} />);
    await fireEvent.press(screen.getByText('1'));
    expect(onChange).toHaveBeenLastCalledWith('1');
    await rerender(<Keypad value="1" currency="IQD" onChange={onChange} />);
    await fireEvent.press(screen.getByText('2'));
    expect(onChange).toHaveBeenLastCalledWith('12');
    await rerender(<Keypad value="12" currency="IQD" onChange={onChange} />);
    await fireEvent.press(screen.getByText('000'));
    expect(onChange).toHaveBeenLastCalledWith('12000');
  });

  it("keypad shows '.' for USD", async () => {
    await render(<Keypad value="" currency="USD" onChange={() => {}} />);
    expect(screen.getByText('.')).toBeTruthy();
    expect(screen.queryByText('000')).toBeNull();
  });

  it('delete key has label and removes a digit', async () => {
    const onChange = jest.fn();
    await render(<Keypad value="123" currency="IQD" onChange={onChange} />);
    await fireEvent.press(screen.getByLabelText('Delete digit'));
    expect(onChange).toHaveBeenCalledWith('12');
  });
});

describe('pillStatus', () => {
  it('pillStatus mapping', async () => {
    expect(pillStatus(-1, 0)).toBe('over');
    expect(pillStatus(0, 5)).toBe('under');
    expect(pillStatus(0, 0)).toBe('funded');
    expect(pillStatus(10, 0)).toBe('funded');
  });
});

describe('Tip', () => {
  function memStore(initial: Record<string, string> = {}): TipStore & { data: Map<string, string> } {
    const data = new Map(Object.entries(initial));
    return {
      data,
      get: async (k) => data.get(k) ?? null,
      set: async (k, v) => {
        data.set(k, v);
      },
    };
  }

  it('Tip hides after dismiss', async () => {
    const store = memStore();
    await render(
      <TipStoreProvider store={store}>
        <Tip id="welcome" title="Hello" body="Body text" />
      </TipStoreProvider>,
    );
    expect(await screen.findByText('Hello')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Dismiss tip'));
    await waitFor(() => expect(screen.queryByText('Hello')).toBeNull());
    expect(store.data.get('tip:welcome')).toBe('1');
  });

  it('stays hidden when already dismissed', async () => {
    const store = memStore({ 'tip:welcome': '1' });
    await render(
      <TipStoreProvider store={store}>
        <Tip id="welcome" title="Hello" body="Body text" />
      </TipStoreProvider>,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('Hello')).toBeNull();
  });
});

describe('AmountText', () => {
  it('AmountText renders −18,000 in overFg', async () => {
    await render(<AmountText minor={-18000} currency="IQD" />);
    const el = screen.getByText('−18,000');
    expect(el.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ color: '#A3261F' })]),
    );
  });
  it('uses ink for positives', async () => {
    await render(<AmountText minor={500} currency="IQD" />);
    expect(screen.getByText('500').props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ color: '#15171A' })]),
    );
  });
});

describe('MonthSwitcher', () => {
  it('shows Dec 2026 and navigates across year boundaries', async () => {
    const onChange = jest.fn();
    await render(<MonthSwitcher month="2026-12" onChange={onChange} />);
    expect(screen.getByText('Dec 2026')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Next month'));
    expect(onChange).toHaveBeenLastCalledWith('2027-01');
    await fireEvent.press(screen.getByLabelText('Previous month'));
    expect(onChange).toHaveBeenLastCalledWith('2026-11');
  });
});

describe('Sheet under a full-screen cover (I4)', () => {
  const { Sheet, SheetsHidden } = require('../../src/ui/components/Sheet');
  const { Text } = require('react-native');
  it('an open Sheet is not rendered while the app lock (or any cover) hides sheets', async () => {
    const tree = (hidden: boolean) => (
      <SheetsHidden hidden={hidden}>
        <Sheet visible onClose={() => {}}>
          <Text>Assign money</Text>
        </Sheet>
      </SheetsHidden>
    );
    const r = await render(tree(false));
    expect(screen.getByText('Assign money')).toBeTruthy();
    await r.rerender(tree(true));
    expect(screen.queryByText('Assign money')).toBeNull();
    await r.rerender(tree(false));
    expect(screen.getByText('Assign money')).toBeTruthy(); // comes back after unlocking
  });
});
