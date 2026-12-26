import { capturedId, otherLegId, samePost } from '../../../src/domain/capture/ids';

const AT = Date.UTC(2026, 11, 22, 11, 5, 7, 123);
const post = { pkg: 'fib', key: 'k1', when: AT, text: 'You paid', postedAt: AT };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('the same post always gets the same id, and ids are in the order of arrival', () => {
  const id = capturedId('b1', post);
  expect(id).toMatch(UUID);
  expect(capturedId('b1', { ...post })).toBe(id);
  expect(parseInt(id.slice(0, 8) + id.slice(9, 13), 16)).toBe(AT);
  const later = Array.from({ length: 200 }, (_, i) => capturedId('b1', { ...post, key: `k${i}`, when: AT + 1 + i * 250, postedAt: AT + 1 + i * 250 }));
  expect([...later].sort()).toEqual(later);
  expect(id < later[0]).toBe(true);
});

test('what differs in anything but the time it arrived is another post', () => {
  const id = capturedId('b1', post);
  for (const other of [capturedId('b2', post), ...[{ pkg: 'x' }, { key: 'x' }, { when: 1 }, { text: 'x' }].map((o) => capturedId('b1', { ...post, ...o }))]) {
    expect(other).not.toBe(id);
    expect(samePost(other)).not.toBe(samePost(id));
  }
  // Shown again by its app, or by a clock that was set: known by all but its time.
  const again = capturedId('b1', { ...post, postedAt: AT + 5_000 });
  expect(again).not.toBe(id);
  expect(samePost(again)).toBe(samePost(id));
});

test('a time that no id can hold still gives an id', () => {
  for (const postedAt of [-1, 2 ** 48, NaN, 1.5]) expect(capturedId('b1', { ...post, postedAt })).toMatch(UUID);
});

test('the other leg of a transfer stands beside it; one captured by an earlier version keeps its id', () => {
  const id = capturedId('b1', post);
  expect(otherLegId(id)).toMatch(UUID);
  expect(otherLegId(id).slice(0, 13)).toBe(id.slice(0, 13));
  expect(otherLegId(id)).not.toBe(id);
  // As earlier versions wrote it (Node's own SHA-1 gives the same).
  const old = '9d134be7-fd73-5a9d-a9e6-a4659fbfbda2';
  expect(otherLegId(old)).toBe('7b936a21-5291-5b7d-be56-7f57349cd723');
});
