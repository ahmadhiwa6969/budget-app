// What the screen tests can't arrange: a save that hangs while another form is opened (draft.test.tsx has the rest).
import { act, renderHook } from '@testing-library/react-native';
import { type DraftStore, draftStore } from '../../src/data/draftStore';
import { createSqliteRepository, getSetting } from '../../src/data/sqliteRepository';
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

describe('a save that fails at its very end, with a write waiting behind it', () => {
  /** What was typed first is stored; the second is typed during the save, whose COMMIT fails. */
  async function failAtCommit(during: (keeper: DraftKeeper, unmount: () => Promise<void>, store: DraftStore) => Promise<void>) {
    const db = (await survivingDb().open()) as any;
    const { $client: disk } = db;
    disk.pragma('foreign_keys = on');
    disk.exec('create table parent (id integer primary key); create table child (p integer references parent (id) deferrable initially deferred)');
    const store = draftStore(db);
    await store.load('b1');
    store.open();
    const { result, unmount } = await renderHook(() => useDraftKeeper(store, 'b1', null));
    type(result.current, '9');
    await settle();
    let end = () => {};
    const saving = result.current.save((also) =>
      createSqliteRepository(db, 'b1').transaction(async () => {
        await also!();
        await new Promise<void>((r) => (end = r));
        disk.exec('insert into child values (1)');
      }),
    );
    const failed = expect(saving).rejects.toThrow(/COMMIT/);
    await settle();
    type(result.current, '95');
    await during(result.current, async () => void (await unmount()), store);
    end();
    await failed;
    await settle();
    return { store, kept: async () => JSON.parse((await getSetting(db, 'draft.payment')) ?? 'null')?.digits };
  }

  test('the form was closed: the last keys are offered', async () => {
    const { store, kept } = await failAtCommit(async (keeper, unmount) => {
      keeper.close();
      await unmount();
    });
    expect(await kept()).toBe('95');
    expect(store.offered()?.digits).toBe('95');
  });

  test('the form is still open: they are kept too', async () => {
    const { kept } = await failAtCommit(async () => {});
    expect(await kept()).toBe('95');
  });

  test('another form has written since: that one stays', async () => {
    const { kept } = await failAtCommit(async (keeper, unmount, store) => {
      keeper.close();
      await unmount();
      const next = await renderHook(() => useDraftKeeper(store, 'b1', null));
      type(next.result.current, '5');
    });
    expect(await kept()).toBe('5');
  });
});
