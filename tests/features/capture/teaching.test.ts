// Every message, name and account in this file is invented. None of them shows how a real payment app writes.
import { decide, readMessage } from '../../../src/domain/capture/decide';
import { findAmounts } from '../../../src/domain/capture/text';
import type { CaptureContext, CaptureItem } from '../../../src/domain/capture/types';
import { acct, base } from '../../support/reportFixtures';
import { item, NOW, POSTED } from '../../support/capture';

jest.mock('../../../src/platform/notificationCapture', () => ({ captureAvailable: true }));

import { ruleOf } from '../../../src/features/capture/actions';
import { type Amount, amountChoices, checkDraft, startDraft, typedAmount } from '../../../src/features/capture/checkForm';

// Save may only teach the place of the payment. A wrong place would be entered without a question from then on.

beforeAll(() => void jest.useFakeTimers({ now: NOW }));
afterAll(() => void jest.useRealTimers());

const ctx: CaptureContext = {
  apps: [{ pkg: 'fib', label: 'FIB', iqdAccountId: 'Card', usdAccountId: 'Dollars' }],
  rules: [], damagedRules: [], names: [{ key: 'hiwa', payeeId: 'p1' }], items: [], transactions: [], schedules: [],
  accounts: [acct('Card', 'card', 'IQD'), acct('Dollars', 'wallet', 'USD')],
  payees: [{ ...base, id: 'p1', name: 'Hiwa', defaultCategoryId: null }],
  categories: [],
};
const check = (text: string): CaptureItem => item({ status: 'check', reason: 'new_message', text });
const AGAIN = 'Next time, Budget will ask about messages like this again.';

const TAPS = ['prefill', 'chip', 'typed'] as const;
type Tap = (typeof TAPS)[number];

/** Saves `text` as a payment of `minor` dinars, entered in this way. Null when the owner cannot enter it so. */
function save(text: string, minor: number, tap: Tap) {
  const i = check(text);
  const d = startDraft(i, ctx);
  const settled = readMessage(i, ctx).prefill.amountIndex;
  const choices = amountChoices(text, ctx);
  const isIt = (a: Amount | null | undefined) => a?.minor === minor && a.currency === 'IQD';
  const amount = tap === 'prefill' ? d.amount : tap === 'chip' ? choices.find(isIt) : typedAmount(text, choices, d.amount, settled, minor, 'IQD');
  if (!amount || !isIt(amount)) return null;
  const v = checkDraft(i, { ...d, action: 'spent', amount }, ctx);
  return { rule: ruleOf(i, v.form!, 'IQD', 'p1'), nextTime: v.nextTime };
}
/** What becomes of `next` once `text` was saved: the amount that is entered, or null when Budget asks. */
function entersAfter(text: string, minor: number, tap: Tap, next: string): number | null {
  const rule = save(text, minor, tap)?.rule;
  if (!rule) return null;
  const d = decide(item({ id: 'i2', text: next, postedAt: POSTED + 3_600_000 }), { ...ctx, rules: [{ ...rule, id: 'r' }] });
  return d.kind === 'enter' ? d.entry.signedAmount : null;
}

describe('a balance is not taught as the payment', () => {
  test.each([
    ['a scale word', 'Paid IQD 25 ألف at Hiwa. Balance IQD 25,000'],
    ['a scale word, before a total', 'Paid IQD 25 ألف at Hiwa. Total IQD 25,000'],
    ['a foreign currency', 'Paid 5 دينار كويتي at Hiwa. Total IQD 25,000'],
    ['a foreign code', 'Paid KWD •• at Hiwa. Total IQD 25,000'],
    ['a number that cannot be read', 'Paid IQD 25000.55 at Hiwa. Total IQD 25,000'],
    ['words only', 'Paid twenty-five thousand dinars at Hiwa. Total IQD 25,000'],
    ['words only, in Arabic', 'تم دفع خمسة وعشرون ألف دينار الى Hiwa. المتبقي 25,000 د.ع'],
    ['words only, in Kurdish', 'بیست و پێنج هەزار دینار درا بە Hiwa. ماوە 25,000 د.ع'],
    ['words without a thousand', 'Paid fifty dollars at Hiwa. Total IQD 25,000'],
    ['a hidden number with a K', 'Paid ••K at Hiwa. Total IQD 25,000'],
    ['a hidden number beside a currency', 'Paid ••••• US$ at Hiwa. Total IQD 25,000'],
    ['a hidden number', 'Paid ••••• at Hiwa. Total IQD 25,000'],
    ['a hidden number after "of"', 'Purchase of ••••• at Hiwa. Total IQD 25,000'],
    ['a hidden number, in Arabic', 'تم خصم مبلغ قدره ••••• لدى Hiwa. المتبقي 25,000 د.ع'],
    ['a hidden number, in Kurdish', '••••• درا بە Hiwa. ماوە 25,000 د.ع'],
    ['only a balance to pick', 'Paid at Hiwa. Balance IQD 25,000'],
    ['only a fee to pick', 'Paid at Hiwa. Fee IQD 25,000'],
    ['the same amount twice', 'Paid from balance IQD 25,000 at Hiwa. Remaining IQD 25,000'],
  ])('%s', (_, text) => {
    const saved = TAPS.map((tap) => save(text, 25_000, tap));
    expect(saved.some((s) => s !== null)).toBe(true);
    for (const s of saved) if (s) expect(s).toEqual({ rule: null, nextTime: AGAIN });
  });

  test('a typed amount is not taught at the place of another one; a tapped one is a clear choice', () => {
    const text = 'Paid IQD 5,000 at Hiwa. Total IQD 25,000';
    expect(save(text, 25_000, 'typed')).toEqual({ rule: null, nextTime: AGAIN });
    expect(save(text, 25_000, 'chip')?.rule).toMatchObject({ amountIndex: 1 });
    const settled = 'Paid IQD 5,000 at Hiwa. Balance IQD 25,000';
    for (const tap of ['typed', 'chip'] as const) expect(save(settled, 25_000, tap)).toEqual({ rule: null, nextTime: AGAIN });
  });
});

test.each<[string, string]>([
  ['Paid IQD 25,000 at Hiwa', 'Paid IQD 7,000 at Hiwa'],
  ['Paid 25,000 at Hiwa', 'Paid 7,000 at Hiwa'],
  ['Paid IQD 25.000 at Hiwa', 'Paid IQD 7.000 at Hiwa'],
  ['Paid IQD 25,000 at Hiwa. Balance IQD 80,000', 'Paid IQD 7,000 at Hiwa. Balance IQD 73,000'],
  ['Paid IQD 25,000 at Hiwa. Fee IQD 0. Balance IQD 80,000', 'Paid IQD 7,000 at Hiwa. Fee IQD 0. Balance IQD 73,000'],
  ['Paid IQD 25,000 at Hiwa. Your IQD account, card ••••', 'Paid IQD 7,000 at Hiwa. Your IQD account, card ••••'],
  ['Your card •••• debited IQD 25,000 at Hiwa on ••/••/••••', 'Your card •••• debited IQD 7,000 at Hiwa on ••/••/••••'],
  ['تم دفع 25,000 د.ع الى Hiwa. الرصيد 80,000 د.ع', 'تم دفع 7,000 د.ع الى Hiwa. الرصيد 73,000 د.ع'],
  ['25,000 د.ع درا بە Hiwa. باڵانس 80,000 د.ع', '7,000 د.ع درا بە Hiwa. باڵانس 73,000 د.ع'],
])('an ordinary message is still taught: %s', (text, next) => {
  expect(entersAfter(text, 25_000, 'chip', next)).toBe(-7_000);
  // Beside a fee the message does not say which one is the payment, so only a tap does.
  for (const tap of TAPS) if (save(text, 25_000, tap) && !text.includes('Fee')) expect(entersAfter(text, 25_000, tap, next)).toBe(-7_000);
});

// ---------- Many messages ----------

/** Digits outside the amounts are hidden before a message is stored. */
function gated(text: string): string {
  const amounts = findAmounts(text);
  return text.replace(/\d/g, (d, i: number) => (amounts.some((a) => i >= a.start && i < a.end) ? d : '•'));
}

const EN = 'five|seven|ten|twelve|fifteen|twenty-five|forty|sixty|eighty|ninety'.split('|');
const AR = 'خمسة|سبعة|عشرة|اثنا عشر|خمسة عشر|خمسة وعشرون|أربعون|ستون|ثمانون|تسعون'.split('|');
const KU = 'پێنج|حەوت|دە|دوازدە|پازدە|بیست و پێنج|چل|شەست|هەشتا|نەوەد'.split('|');
const THOUSANDS = [5, 7, 10, 12, 15, 25, 40, 60, 80, 90];
const LANGUAGES = [
  { words: EN, thousand: 'thousand', iqd: 'dinars', pay: (a: string) => `Paid ${a} at Hiwa`, balance: ['Balance', 'Your balance:', 'Available', 'Remaining'], fee: ['Fee', 'Fees:', 'Commission', 'Service'] },
  { words: AR, thousand: 'ألف', iqd: 'دينار', pay: (a: string) => `تم دفع ${a} الى Hiwa`, balance: ['الرصيد', 'رصيدك', 'المتبقي', 'المتاح'], fee: ['رسوم', 'عمولة', 'اجور', 'خدمة'] },
  { words: KU, thousand: 'هەزار', iqd: 'دینار', pay: (a: string) => `${a} درا بە Hiwa`, balance: ['باڵانس', 'باڵانس:', 'ماوە', 'بەردەست'], fee: ['عمولة', 'رسوم', 'کرێ', 'خزمەتگوزاری'] },
];
type Language = (typeof LANGUAGES)[number];
/** The ways to write `t` thousand dinars. The first four are plain digits with a currency. */
const WAYS: ((t: number, l: Language) => string)[] = [
  (t) => `IQD ${t},000`,
  (t) => `${t},000 د.ع`,
  (t, l) => `${t},000 ${l.iqd === 'dinars' ? 'IQD' : l.iqd}`,
  (t) => `IQD ${t}000`,
  (t) => `${t},000`,
  (t) => `IQD ${t}.000`,
  (t) => `${t} 000 IQD`,
  (t, l) => `IQD ${t} ${l.thousand}`,
  (t, l) => `${t} ${l.thousand} ${l.iqd}`,
  (t, l) => `${l.words[THOUSANDS.indexOf(t)]} ${l.thousand} ${l.iqd}`,
  (t) => `${t}K`,
  (t) => `${t}000`,
];
const CLEAR = 4;

// PROBE=1500 checks more messages and prints the figures.
test('no message teaches a place that is not the payment, whatever is beside it', () => {
  let seed = 20261223;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * n);
  };
  const pick = <T>(list: T[]): T => list[random(list.length)];
  const count = { saves: 0, taught: 0, entered: 0, wrong: [] as string[], ordinary: 0, ordinaryTaught: 0 };

  for (let n = 0; n < (Number(process.env.PROBE) || 250); n++) {
    const l = pick(LANGUAGES);
    const kinds = pick([['pay'], ['pay', 'balance'], ['balance', 'pay'], ['pay', 'fee'], ['fee', 'pay'], ['pay', 'fee', 'balance'], ['balance', 'pay', 'fee'], ['fee', 'pay', 'balance']]);
    const parts = kinds.map((kind) => ({ kind, way: random(3) === 0 ? random(CLEAR) : random(WAYS.length), label: random(4) }));
    const join = pick(['. ', '\n', ', ', ' ']);
    const write = (thousands: number[], isRewritten: boolean) =>
      gated(
        parts
          .map(({ kind, way, label }, i) => {
            const amount = WAYS[isRewritten && random(2) ? random(WAYS.length) : way](thousands[i], l);
            return kind === 'pay' ? l.pay(amount) : `${(kind === 'fee' ? l.fee : l.balance)[label]} ${amount}`;
          })
          .join(join),
      );
    // Often the same amount as the payment: only then can the owner's amount point at another place.
    const paidThousands = pick(THOUSANDS);
    const first = write(parts.map(({ kind }) => (kind === 'pay' || random(2) ? paidThousands : pick(THOUSANDS))), false);
    const others = THOUSANDS.filter((t) => t !== paidThousands).sort(() => random(3) - 1);
    const pays = -1_000 * others[kinds.indexOf('pay')];
    const nexts = [write(others, false), write(others, true)];

    for (const tap of TAPS) {
      const saved = save(first, paidThousands * 1_000, tap);
      if (!saved) continue;
      count.saves++;
      if (saved.rule) count.taught++;
      else expect(saved.nextTime).toBe(AGAIN);
      for (const next of nexts) {
        const entered = entersAfter(first, paidThousands * 1_000, tap, next);
        if (entered !== null) count.entered++;
        if (entered !== null && entered !== pays) count.wrong.push(`${tap}: ${first} => ${next}: ${entered}`);
      }
      const isOrdinary =
        parts.every((p) => p.kind !== 'fee' && p.way < CLEAR && (p.kind === 'pay' || p.label < 2)) &&
        findAmounts(first).filter((a) => a.options.some((o) => o.minor === paidThousands * 1_000)).length === 1;
      if (isOrdinary) {
        count.ordinary++;
        if (saved.rule) count.ordinaryTaught++;
      }
    }
  }
  if (process.env.PROBE) process.stdout.write(`${JSON.stringify({ ...count, wrong: count.wrong.length, examples: count.wrong.slice(0, 12) }, null, 1)}\n`);
  expect(count.wrong.slice(0, 5)).toEqual([]);
  expect(count.ordinary).toBeGreaterThan(40);
  expect(count.ordinaryTaught).toBe(count.ordinary);
  expect(count.entered).toBeGreaterThan(100);
});
