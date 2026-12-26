import { UndoRefused } from '../../../src/data/deletion';
import { closeUndo, currentUndo, withUndo, endUndo, holdUndo, isUndoable, takeUndo, UNDO_MS, watchUndo } from '../../../src/features/undo/undoOffer';

let mockMs: number | Promise<number> = 8_000;
jest.mock('../../../src/platform/timeToAct', () => ({ timeToAct: async () => mockMs }));

const gone = (undo: () => Promise<void> = async () => {}) => async () => undo;
const settle = () => jest.advanceTimersByTimeAsync(0);

beforeEach(() => {
  jest.useFakeTimers();
  mockMs = UNDO_MS;
});
afterEach(() => {
  endUndo();
  jest.useRealTimers();
});

test('offers the undo for eight seconds, and keeps what was deleted undoable from before the deletion until then', async () => {
  let duringDeletion = false;
  await withUndo(['a', 'b'], async () => {
    duringDeletion = isUndoable('a') && isUndoable('b');
    expect(currentUndo()).toBeNull();
    return async () => {};
  });
  expect(duringDeletion).toBe(true);
  expect(currentUndo()).toEqual({ state: 'offered', message: null });
  await jest.advanceTimersByTimeAsync(7_900);
  expect([currentUndo()?.state, isUndoable('a'), isUndoable('c')]).toEqual(['offered', true, false]);
  await jest.advanceTimersByTimeAsync(200);
  expect([currentUndo(), isUndoable('a')]).toEqual([null, false]);
});

test('can have words of its own; an undo that could not do all of it says so, and is over', async () => {
  const words = { done: '3 payments changed', back: '3 payments changed back.', failed: "The payments couldn't be changed back." };
  const undo = jest.fn(async (): Promise<string | void> => '2 payments are back. 1 is not.');
  await withUndo(['a'], async () => ({ undo, words }));
  expect(currentUndo()).toEqual({ state: 'offered', message: null, words });
  expect(await takeUndo()).toBe(false);
  expect(currentUndo()).toEqual({ state: 'refused', message: '2 payments are back. 1 is not.', words });
  expect(await takeUndo()).toBe(false);
  closeUndo();
  expect([currentUndo(), undo.mock.calls.length]).toEqual([null, 1]);
});

test('stays longer for someone who needs longer', async () => {
  mockMs = 30_000;
  await withUndo(['a'], gone());
  await jest.advanceTimersByTimeAsync(29_000);
  expect(currentUndo()).not.toBeNull();
  await jest.advanceTimersByTimeAsync(2_000);
  expect(currentUndo()).toBeNull();
});

test('undoes once, however often it is pressed, and then the offer is gone', async () => {
  const undo = jest.fn(async () => {});
  const seen: (string | undefined)[] = [];
  const off = watchUndo(() => seen.push(currentUndo()?.state));
  await withUndo(['a'], gone(undo));
  const [first, second] = [takeUndo(), takeUndo()];
  expect(currentUndo()?.state).toBe('undoing');
  expect(await Promise.all([first, second])).toEqual([true, false]);
  expect(undo).toHaveBeenCalledTimes(1);
  expect([currentUndo(), isUndoable('a')]).toEqual([null, false]);
  expect(seen).toEqual(['offered', 'undoing', undefined]);
  expect(await takeUndo()).toBe(false);
  off();
});

test('an undo that is slow is not timed out, and one that fails says so and stays to be tried again', async () => {
  let fail: (e: Error) => void = () => {};
  const undo = jest.fn(() => new Promise<void>((_, no) => (fail = no)));
  await withUndo(['a'], gone(undo));
  const run = takeUndo();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(currentUndo()?.state).toBe('undoing');
  fail(new Error('No connection.'));
  expect(await run).toBe(false);
  expect(currentUndo()).toEqual({ state: 'failed', message: 'No connection.' });
  await jest.advanceTimersByTimeAsync(60_000);
  expect([currentUndo()?.state, isUndoable('a')]).toEqual(['failed', true]);
  undo.mockResolvedValueOnce(undefined);
  expect(await takeUndo()).toBe(true);
  expect(currentUndo()).toBeNull();
});

test('one that is refused can only be closed', async () => {
  const undo = jest.fn(async () => {
    throw new UndoRefused('Card is closed now.');
  });
  await withUndo(['a'], gone(undo));
  await takeUndo();
  expect(currentUndo()).toEqual({ state: 'refused', message: 'Card is closed now.' });
  expect(await takeUndo()).toBe(false);
  expect(undo).toHaveBeenCalledTimes(1);
  closeUndo();
  expect([currentUndo(), isUndoable('a')]).toEqual([null, false]);
});

test('a deletion that fails offers nothing, and leaves an earlier offer alone', async () => {
  await withUndo(['a'], gone());
  await expect(withUndo(['b'], async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
  expect([currentUndo()?.state, isUndoable('a'), isUndoable('b')]).toEqual(['offered', true, false]);
});

test('the next deletion takes the place of the one before, with the full time', async () => {
  const [one, two] = [jest.fn(async () => {}), jest.fn(async () => {})];
  await withUndo(['a'], gone(one));
  await jest.advanceTimersByTimeAsync(6_000);
  await withUndo(['b'], gone(two));
  expect([isUndoable('a'), isUndoable('b')]).toEqual([false, true]);
  await jest.advanceTimersByTimeAsync(6_000);
  await takeUndo();
  expect([one.mock.calls.length, two.mock.calls.length]).toEqual([0, 1]);
});

/** Deletes a and presses Undo, which hangs; then deletes b. */
async function undoingThenAnother() {
  let end: { fail: (e: Error) => void; done: () => void } = null!;
  const undo = jest.fn(() => new Promise<void>((done, fail) => (end = { fail, done })));
  await withUndo(['a'], gone(undo));
  const run = takeUndo();
  await withUndo(['b'], gone());
  return { undo, run, end };
}

test.each([
  ['before', 'the time of the next offer is over'],
  ['before', 'the next offer is undone'],
  ['before', 'the next offer is closed'],
  ['after', 'the time of the next offer is over'],
])('an undo that fails after another deletion says so once that offer is gone (it fails %s: %s)', async (when, how) => {
  const { undo, run, end } = await undoingThenAnother();
  const fail = async () => (end.fail(new Error('late')), await run);
  if (when === 'before') await fail();
  expect(currentUndo()).toEqual({ state: 'offered', message: null });
  expect([isUndoable('a'), isUndoable('b')]).toEqual([true, true]);
  if (how.endsWith('over')) await jest.advanceTimersByTimeAsync(UNDO_MS + 100);
  else if (how.endsWith('undone')) await takeUndo();
  else closeUndo();
  if (when === 'after') await fail();
  expect(currentUndo()).toEqual({ state: 'failed', message: 'late', isEarlier: true });
  expect([isUndoable('a'), isUndoable('b')]).toEqual([true, false]);
  undo.mockResolvedValueOnce(undefined);
  expect(await takeUndo()).toBe(true);
  expect([currentUndo(), isUndoable('a')]).toEqual([null, false]);
});

test('one that failed already waits behind the next deletion too, and one that works is never heard of again', async () => {
  await withUndo(['a'], gone(async () => Promise.reject(new Error('no'))));
  await takeUndo();
  await withUndo(['b'], gone());
  expect(currentUndo()?.state).toBe('offered');
  closeUndo();
  expect(currentUndo()).toMatchObject({ state: 'failed', isEarlier: true });
  closeUndo();
  expect(currentUndo()).toBeNull();

  const { run, end } = await undoingThenAnother();
  end.done();
  expect(await run).toBe(true);
  expect([currentUndo()?.state, isUndoable('a')]).toEqual(['offered', false]);
  closeUndo();
  expect(currentUndo()).toBeNull();
});

test('ending it also silences an undo that fails later', async () => {
  const { run, end } = await undoingThenAnother();
  endUndo();
  end.fail(new Error('late'));
  await run;
  expect([currentUndo(), isUndoable('a')]).toEqual([null, false]);
});

test('while it is held (signing out) the offer is gone, a deletion opens none, and what runs already is waited for', async () => {
  let done: () => void = () => {};
  await withUndo(['a'], gone(() => new Promise<void>((yes) => (done = yes))));
  const run = takeUndo();
  const steps: string[] = [];
  const hold = holdUndo();
  void hold.settled.then(() => steps.push('settled'));
  expect(currentUndo()).toBeNull();
  await settle();
  expect(steps).toEqual([]);
  done();
  await run;
  await settle();
  expect(steps).toEqual(['settled']);
  let deleted: (undo: () => Promise<void>) => void = () => {};
  const across = withUndo(['c'], () => new Promise((yes) => (deleted = yes)));
  await withUndo(['b'], gone());
  expect(currentUndo()).toBeNull();
  hold.release();
  deleted(async () => {}); // begun while it was held: the budget may be gone
  await across;
  expect(currentUndo()).toBeNull();
  await withUndo(['d'], gone());
  expect(currentUndo()?.state).toBe('offered');
});

test('ending it (signing out, a restore) also ends the offer of a deletion that is still going on', async () => {
  let done: (undo: () => Promise<void>) => void = () => {};
  const deletion = withUndo(['a'], () => new Promise((yes) => (done = yes)));
  endUndo();
  expect(isUndoable('a')).toBe(false);
  done(async () => {});
  await deletion;
  await settle();
  expect(currentUndo()).toBeNull();
  await withUndo(['b'], gone());
  endUndo();
  expect([currentUndo(), isUndoable('b')]).toEqual([null, false]);
  expect(await takeUndo()).toBe(false);
});
