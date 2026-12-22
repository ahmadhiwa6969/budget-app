// Every sample text in this file is invented. None of them shows how a real payment app writes.
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

import { APP_PARSERS, type AppParser } from '../../../src/domain/capture/parsers';
import type { Guess } from '../../../src/domain/capture/types';

type Row = { source: 'user' | 'invented'; text: string; expected: Guess | null };

function readFixture(name: string): Row[] | null {
  const path = join(__dirname, '../../fixtures/capture', name);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Row[]) : null;
}

/** Why a parser may not be added yet; null when it may. */
function refusal(parser: AppParser, rows: Row[] | null): string | null {
  if (!rows) return 'no fixture';
  if (!rows.some((r) => r.source === 'user')) return 'no real sample';
  const same = rows.every((r) => JSON.stringify(parser.parse(r.text)) === JSON.stringify(r.expected));
  return same ? null : 'a sample is read wrongly';
}

test('there are no parsers until a real sample exists', () => {
  expect(APP_PARSERS).toEqual([]);
});

test('a parser needs a fixture with a real sample', () => {
  for (const p of APP_PARSERS) expect([p.id, refusal(p, readFixture(p.fixture))]).toEqual([p.id, null]);
});

test('the check refuses a parser without a real sample', () => {
  const guess: Guess = { action: 'spent', amountIndex: 0, name: null };
  const parser: AppParser = { id: 'x', packages: ['x'], fixture: 'missing.json', parse: () => guess };
  const row = (source: Row['source'], expected: Guess | null): Row => ({ source, text: 'Paid IQD 5,000', expected });
  expect(refusal(parser, readFixture(parser.fixture))).toBe('no fixture');
  expect(refusal(parser, [])).toBe('no real sample');
  expect(refusal(parser, [row('invented', guess)])).toBe('no real sample');
  expect(refusal(parser, [row('user', guess), row('invented', null)])).toBe('a sample is read wrongly');
  expect(refusal(parser, [row('user', guess)])).toBeNull();
});
