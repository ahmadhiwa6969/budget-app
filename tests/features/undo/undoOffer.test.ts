import { UndoRefused } from '../../../src/data/deletion';
import { closeUndo, currentUndo, deleteWithUndo, endUndo, isUndoable, takeUndo, UNDO_MS, watchUndo } from '../../../src/features/undo/undoOffer';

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
  await deleteWithUndo(['a', 'b'], async () => {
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

test('stays longer for someone who needs longer', async () => {
  mockMs = 30_000;
  await deleteWithUndo(['a'], gone());
  await jest.advanceTimersByTimeAsync(29_000);
  expect(currentUndo()).not.toBeNull();
  await jest.advanceTimersByTimeAsync(2_000);
  expect(currentUndo()).toBeNull();
});

test('undoes once, however often it is pressed, and then the offer is gone', async () => {
  const undo = jest.fn(async () => {});
  const seen: (string | undefined)[] = [];
  const off = watchUndo(() => seen.push(currentUndo()?.state));
  await deleteWithUndo(['a'], gone(undo));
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
  await deleteWithUndo(['a'], gone(undo));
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
  await deleteWithUndo(['a'], gone(undo));
  await takeUndo();
  expect(currentUndo()).toEqual({ state: 'refused', message: 'Card is closed now.' });
  expect(await takeUndo()).toBe(false);
  expect(undo).toHaveBeenCalledTimes(1);
  closeUndo();
  expect([currentUndo(), isUndoable('a')]).toEqual([null, false]);
});

test('a deletion that fails offers nothing, and leaves an earlier offer alone', async () => {
  await deleteWithUndo(['a'], gone());
  await expect(deleteWithUndo(['b'], async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
  expect([currentUndo()?.state, isUndoable('a'), isUndoable('b')]).toEqual(['offered', true, false]);
});

test('the next deletion takes the place of the one before, with the full time', async () => {
  const [one, two] = [jest.fn(async () => {}), jest.fn(async () => {})];
  await deleteWithUndo(['a'], gone(one));
  await jest.advanceTimersByTimeAsync(6_000);
  await deleteWithUndo(['b'], gone(two));
  expect([isUndoable('a'), isUndoable('b')]).toEqual([false, true]);
  await jest.advanceTimersByTimeAsync(6_000);
  await takeUndo();
  expect([one.mock.calls.length, two.mock.calls.length]).toEqual([0, 1]);
});

test('an undo that ends after another deletion says nothing about it', async () => {
  let fail: (e: Error) => void = () => {};
  await deleteWithUndo(['a'], gone(() => new Promise<void>((_, no) => (fail = no))));
  const run = takeUndo();
  await deleteWithUndo(['b'], gone());
  fail(new Error('late'));
  await run;
  expect(currentUndo()).toEqual({ state: 'offered', message: null });
});

test('ending it (signing out, a restore) also ends the offer of a deletion that is still going on', async () => {
  let done: (undo: () => Promise<void>) => void = () => {};
  const deletion = deleteWithUndo(['a'], () => new Promise((yes) => (done = yes)));
  endUndo();
  expect(isUndoable('a')).toBe(false);
  done(async () => {});
  await deletion;
  await settle();
  expect(currentUndo()).toBeNull();
  await deleteWithUndo(['b'], gone());
  endUndo();
  expect([currentUndo(), isUndoable('b')]).toEqual([null, false]);
  expect(await takeUndo()).toBe(false);
});
