// What the screen tests can't arrange: a save that hangs while another form is opened (draft.test.tsx has the rest).
import { act, renderHook } from '@testing-library/react-native';
import { draftStore } from '../../src/data/draftStore';
import { getSetting } from '../../src/data/sqliteRepository';
import type { DraftCommon, DraftForm } from '../../src/domain/draft';
import { type DraftKeeper, useDraftKeeper } from '../../src/features/transactions/useDraftKeeper';
import { survivingDb } from '../support/draftApp';

const FORM: DraftForm = {
  kind: 'entry', accountId: null, payee: '', payeeId: null, categoryId: null, explicit: false, rateText: null, splits: null,
  favourite: { wanted: false, name: null, remember: true },
};
const common = (digits: string): DraftCommon => ({
  mode: 'expense', digits, currency: 'IQD', filledIn: null, emptyCurrency: null, name: '', date: '2026-12-25', time: null,
  repeat: { rule: null, ends: { kind: 'never' }, remind: null },
});
const type = (keeper: DraftKeeper, digits: string) => {
  keeper.form(FORM, false, []);
  keeper.common(common(digits), true);
  keeper.flush();
};
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

test('a form closed during a save that fails does not write over a newer one', async () => {
  const db = await survivingDb().open();
  const store = draftStore(db);
  await store.load('b1');
  store.open();
  const kept = async () => JSON.parse((await getSetting(db, 'draft.payment')) ?? 'null')?.digits;
  const old = await renderHook(() => useDraftKeeper(store, 'b1', null));
  type(old.result.current, '9');
  let fail = (_: Error) => {};
  const saving = old.result.current.save(() => new Promise((_, reject) => (fail = reject)));
  old.result.current.close();
  await old.unmount();
  const next = await renderHook(() => useDraftKeeper(store, 'b1', null));
  type(next.result.current, '5');
  await settle();
  expect(await kept()).toBe('5');
  fail(new Error('disk full'));
  await expect(saving).rejects.toThrow('disk full');
  await settle();
  expect(await kept()).toBe('5');
});

test('without a newer one it is offered, with what it held', async () => {
  const db = await survivingDb().open();
  const store = draftStore(db);
  await store.load('b1');
  store.open();
  const { result, unmount } = await renderHook(() => useDraftKeeper(store, 'b1', null));
  result.current.form(FORM, false, []);
  result.current.common(common('9'), true); // not written yet
  const failed = expect(result.current.save(() => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full');
  result.current.close();
  await unmount();
  await failed;
  await settle();
  expect(store.offered()?.digits).toBe('9');
});
