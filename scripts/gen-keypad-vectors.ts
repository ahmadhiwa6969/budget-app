// Writes tests/fixtures/keypad-vectors.json from src/domain/keypad.ts, so the widget's Kotlin keypad
// (modules/budget-widgets/.../core/Keypad.kt) is tested against the app's own rules.
// Run: npx tsx scripts/gen-keypad-vectors.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { CURRENCIES, type CurrencyCode } from '../src/domain/currency';
import { applyKey, keypadToMinor, type KeypadKey } from '../src/domain/keypad';

const KEYS: KeypadKey[] = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '.', 'back'];

/** Starting states per currency: empty, a leading 0, the 12-digit cap, and (USD) every decimal position. */
const STARTS: Record<'IQD' | 'USD', string[]> = {
  IQD: ['', '0', '5', '25', '250', '99999999999', '999999999999', '1234567890'],
  USD: ['', '0', '0.', '0.0', '0.05', '5', '12.', '12.3', '12.34', '99999999999', '999999999999', '999999999999.9', '1.0'],
};

/** Whole key sequences from empty, for the multi-step behaviour. */
const SEQUENCES: Record<'IQD' | 'USD', KeypadKey[][]> = {
  IQD: [
    ['000'],
    ['0', '000'],
    ['2', '5', '000'],
    ['1', '000', '000', '000', '000', '000'],
    ['.', '5'],
    ['back'],
    ['7', 'back', 'back'],
    ['0', '0', '7'],
  ],
  USD: [
    ['.', '5'],
    ['1', '.', '.', '5'],
    ['4', '2', '.', '0', '0', '1'],
    ['1', '.', '000'],
    ['1', '.', '5', '000'],
    ['000'],
    ['0', '000'],
    ['back'],
    ['1', '2', '.', 'back', 'back', '5'],
  ],
};

type StepVector = { currency: CurrencyCode; decimals: number; start: string; key: KeypadKey; digits: string };
type SequenceVector = { currency: CurrencyCode; decimals: number; keys: KeypadKey[]; digits: string; minor: number };

const steps: StepVector[] = [];
const sequences: SequenceVector[] = [];
for (const currency of ['IQD', 'USD'] as const) {
  const { decimals } = CURRENCIES[currency];
  for (const start of STARTS[currency])
    for (const key of KEYS) steps.push({ currency, decimals, start, key, digits: applyKey(start, key, currency) });
  for (const keys of SEQUENCES[currency]) {
    const digits = keys.reduce((d, k) => applyKey(d, k, currency), '');
    sequences.push({ currency, decimals, keys, digits, minor: keypadToMinor(digits, currency) });
  }
}

const out = join(__dirname, '..', 'tests', 'fixtures', 'keypad-vectors.json');
mkdirSync(dirname(out), { recursive: true });
const lines = (xs: object[]) => xs.map((x) => '    ' + JSON.stringify(x)).join(',\n');
writeFileSync(
  out,
  `{\n  "generatedBy": "scripts/gen-keypad-vectors.ts",\n  "steps": [\n${lines(steps)}\n  ],\n  "sequences": [\n${lines(sequences)}\n  ]\n}\n`,
);
console.log(`wrote ${steps.length} step and ${sequences.length} sequence vectors to ${out}`);
