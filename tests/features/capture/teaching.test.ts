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
    ['ID for Iraqi dinar', 'Paid ID ••••• at Hiwa. Purse IQD 25,000'],
    ['ID, with decimals', 'Paid ID •••••.•• at Hiwa. Purse IQD 25,000'],
    ['IQ written onto the number', 'Paid IQ••••• at Hiwa. Purse IQD 25,000'],
    ['a number sign', 'Paid #••••• at Hiwa. Purse IQD 25,000'],
    ['stars', 'Paid *•••••* at Hiwa. Purse IQD 25,000'],
    ['an x', 'Paid x••••• at Hiwa. Purse IQD 25,000'],
    ['Txn before the payment', 'Txn ••••• at Hiwa. Purse IQD 25,000'],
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
    ['a dotted number', 'Paid ••.••• at Hiwa Market. Remaining IQD 25,000'],
    ['a number with an apostrophe', "Paid ••'••• at Hiwa Market. Remaining IQD 25,000"],
    ['a dotted number, in Arabic', 'تم دفع ••.••• الى Hiwa Market. المتبقي 25,000 د.ع'],
    ['a dotted number after "amount"', 'تم خصم مبلغ ••.••• لدى Hiwa Market. المتبقي 25,000 د.ع'],
    ['a dotted number, in Kurdish', '••.••• درا بە Hiwa Market. ماوە 25,000 د.ع'],
    ['a number before the payment word', '••••• paid at Hiwa Market. Remaining IQD 25,000'],
    ['a number after the shop', 'Paid at Hiwa Market •••••. Remaining IQD 25,000'],
    ['a word between number and currency', 'Hiwa: ••••• Iraqi dinars. Remaining IQD 25,000'],
    ['a word for a thousand that is not known', 'Paid •• grand at Hiwa. Remaining IQD 25,000'],
    ['the same in words', 'Paid twenty-five grand at Hiwa. You have IQD 25,000'],
    // Words for a balance that Budget does not know.
    ['an unknown word', 'Paid ••.••• at Hiwa Market. You have IQD 25,000'],
    ['an unknown word beside a payment word', 'Hiwa Market ••.•••. After payment you have IQD 25,000'],
    ['groups of three split by a space', 'Paid •• ••• at Hiwa Market. In your purse IQD 25,000'],
    ['an unknown word, in Arabic', 'تم دفع ••.••• الى Hiwa Market. لديك 25,000 د.ع'],
    ['an unknown word, in Kurdish', '••.••• درا بە Hiwa Market. پارەت 25,000 د.ع'],
    ['a card word before an amount', 'Paid by card •••• at Hiwa. You have IQD 5,000', 5_000],
    ['only a balance to pick', 'Paid at Hiwa. Balance IQD 25,000'],
    ['only a fee to pick', 'Paid at Hiwa. Fee IQD 25,000'],
    ['the same amount twice', 'Paid from balance IQD 25,000 at Hiwa. Remaining IQD 25,000'],
  ] as [string, string, number?][])('%s', (_, text, minor = 25_000) => {
    const saved = TAPS.map((tap) => save(text, minor, tap));
    expect(saved.some((s) => s !== null)).toBe(true);
    for (const s of saved) if (s) expect(s).toEqual({ rule: null, nextTime: AGAIN });
  });

  test('a typed amount is not taught at the place of another one; a tapped one is a clear choice', () => {
    const text = 'Paid IQD 5,000 at Hiwa. Sent IQD 25,000';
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
  // The only number, apart from those that are known to be something else.
  ['Hiwa Market IQD 25,000', 'Hiwa Market IQD 7,000'],
  ['Payment •••••••• IQD 25,000 at Hiwa', 'Payment •••••••• IQD 7,000 at Hiwa'],
  ['Hiwa Market, IQD 25,000. Card ending ••••, ref: ••••••, 5 Dec •••• ••:••', 'Hiwa Market, IQD 7,000. Card ending ••••, ref: ••••••, 6 Dec •••• ••:••'],
  ['Purchase\nAmount: IQD 25,000\nMerchant: Hiwa\nBalance: IQD 80,000', 'Purchase\nAmount: IQD 7,000\nMerchant: Hiwa\nBalance: IQD 73,000'],
  ['Paid IQD 25,000 at Hiwa ••. You have IQD 80,000', 'Paid IQD 7,000 at Hiwa ••. You have IQD 73,000'],
  ['دفع 25,000 د.ع من بطاقتك المنتهية بالرقم •••• لدى Hiwa. لديك 80,000 د.ع', 'دفع 7,000 د.ع من بطاقتك المنتهية بالرقم •••• لدى Hiwa. لديك 73,000 د.ع'],
  ['25,000 د.ع. درا بە Hiwa. پارەت 80,000 د.ع', '7,000 د.ع. درا بە Hiwa. پارەت 73,000 د.ع'],
  ['تم دفع 25,000 د.ع الى Hiwa. الرصيد 80,000 د.ع', 'تم دفع 7,000 د.ع الى Hiwa. الرصيد 73,000 د.ع'],
  ['25,000 د.ع درا بە Hiwa. باڵانس 80,000 د.ع', '7,000 د.ع درا بە Hiwa. باڵانس 73,000 د.ع'],
])('an ordinary message is still taught: %s', (text, next) => {
  expect(entersAfter(text, 25_000, 'chip', next)).toBe(-7_000);
  // Beside a fee or a word that is not known the message does not say which one is the payment, so only a tap does.
  for (const tap of TAPS) if (save(text, 25_000, tap) && !/Fee|You have|لديك|پارەت/.test(text)) expect(entersAfter(text, 25_000, tap, next)).toBe(-7_000);
});

// ---------- Many messages ----------

/** Hides the digits outside the amounts as CaptureGate.kt does before a message is stored; compared with it once by hand. */
function gated(text: string): string {
  const all = findAmounts(text);
  const amounts = all.filter((a) => {
    // `IQD 5000x2` is not a number to the gate, and in `1234 IQD 40,000` the currency belongs to the grouped one.
    const isRival = !a.number.includes(',') && all.some((b) => b !== a && b.number.includes(',') && b.start >= a.end && text.slice(a.end, b.start).trim() === '');
    return !/^x/i.test(text.slice(a.end)) && !isRival;
  });
  return text.replace(/\d/g, (d, i: number) => (amounts.some((a) => i >= a.start && i < a.end) ? d : '•'));
}

const THOUSANDS = [5, 7, 10, 12, 15, 25, 40, 60, 80, 90];
const EN = 'five|seven|ten|twelve|fifteen|twenty-five|forty|sixty|eighty|ninety'.split('|');
const AR = 'خمسة|سبعة|عشرة|اثنا عشر|خمسة عشر|خمسة وعشرون|أربعون|ستون|ثمانون|تسعون'.split('|');
const KU = 'پێنج|حەوت|دە|دوازدە|پازدە|بیست و پێنج|چل|شەست|هەشتا|نەوەد'.split('|');
/** `pay`, `balance` and `fee` also have words that the app does not know. `named` is what a card, a date or a reference looks like. */
const LANGUAGES = [
  {
    words: EN, thousand: 'thousand', dinars: 'dinars',
    pay: ['Paid # at Hiwa', 'You paid # to Hiwa', '# paid at Hiwa', 'Paid: #, Hiwa', 'Paid at Hiwa #', 'Purchase of # at Hiwa', 'Purchase at Hiwa for #', 'Amount: #', 'Payment\nAmount # at Hiwa', 'Hiwa: #', 'Hiwa charged you #', 'Card payment # Hiwa', 'Bought for # at Hiwa', '# went to Hiwa', 'Sent # to Hiwa', 'Paid with card # at Hiwa'],
    balance: ['Balance', 'Your balance:', 'Available', 'Remaining', 'Left', 'Total', 'You have', 'Funds', 'Purse:', 'Now in your wallet', 'After payment you have', 'After this purchase:', 'Saldo', 'Limit'],
    fee: ['Fee', 'Fees:', 'Commission', 'Service', 'Cost of service', 'Tax'],
    named: ['Card ending 1234', 'Ref 99887766', 'on 22/12/2026 14:05', 'Ref: AB12CD34', '22 Dec 2026', 'Card ****1234', 'Transaction no. 48392011'],
  },
  {
    words: AR, thousand: 'ألف', dinars: 'دينار',
    pay: ['تم دفع # الى Hiwa', 'دفع # لدى Hiwa', 'تم خصم مبلغ # لدى Hiwa', 'تم خصم مبلغ قدره # لدى Hiwa', 'المبلغ: #', 'شراء من Hiwa بمبلغ #', 'عملية شراء\nالمبلغ # لدى Hiwa', 'Hiwa: #', 'صرفت # عند Hiwa', 'دفعت الى Hiwa #', 'تم سحب #'],
    balance: ['الرصيد', 'رصيدك:', 'المتبقي', 'المتاح', 'المتوفر', 'المجموع', 'لديك', 'في محفظتك', 'بعد الدفع لديك', 'بعد العملية', 'حسابك الآن'],
    fee: ['رسوم', 'عمولة', 'اجور', 'خدمة'],
    named: ['بطاقة منتهية بالرقم 1234', 'رقم المرجع 99887766', 'بتاريخ 22/12/2026 14:05', '22 كانون الأول 2026', 'رقم العملية: 48392011'],
  },
  {
    words: KU, thousand: 'هەزار', dinars: 'دینار',
    pay: ['# درا بە Hiwa', 'بڕی # درا بە Hiwa', '# نێردرا بۆ Hiwa', 'کڕین # لە Hiwa', 'بڕ: #', 'Hiwa: #', 'لە Hiwa # درا', '# خەرج کرا لە Hiwa', 'پارەدان # بۆ Hiwa'],
    balance: ['باڵانس', 'باڵانس:', 'ماوە', 'بەردەست', 'کۆی گشتی', 'پارەت', 'لە هەژمارتدا', 'دوای کڕین', 'ئێستا'],
    fee: ['عمولة', 'رسوم', 'کرێ', 'خزمەتگوزاری'],
    named: ['کارتی 1234', 'ژمارەی 99887766', '22/12/2026 14:05', '22 کانوونی یەکەم 2026'],
  },
];
type Language = (typeof LANGUAGES)[number];
const word = (t: number, l: Language) => l.words[THOUSANDS.indexOf(t)];
/** The ways to write `t` thousand dinars. The first ones are plain digits with a currency. */
const WAYS: ((t: number, l: Language) => string)[] = [
  (t) => `IQD ${t},000`,
  (t) => `${t},000 د.ع`,
  (t, l) => `${t},000 ${l.dinars === 'dinars' ? 'IQD' : l.dinars}`,
  (t) => `IQD ${t}000`,
  (t) => `${t},000 د.ع.`,
  (t) => `IQD ${t},000.00`,
  (t) => `IQD ${t}.000`, (t) => `IQD ${t} 000`, (t) => `${t} 000 IQD`, (t) => `${t},000`, (t) => `(IQD): ${t}000`, (t) => `IQD -${t},000`,
  // No currency beside the number, so it is hidden.
  (t) => `${t}.000`, (t) => `${t} 000`, (t) => `${t}000`, (t) => `${t}'000`, (t) => `${t}.000,00`, (t) => `${t}000.00`, (t) => `${t}\u00A0000`, (t) => `-${t}000`,
  (t) => `${t}000 Iraqi dinars`, (t) => `${t}.000 Iraqi dinars`, (t) => `${t}000 دنانير`, (t) => `${t}000 din`, (t) => `${t}000din`, (t) => `${t},000,000 fils`.replace(',000,000', '000000'),
  // Scale words, known and not, and words only.
  (t, l) => `IQD ${t} ${l.thousand}`, (t, l) => `${t} ${l.thousand} ${l.dinars}`, (t, l) => `${t} ${l.thousand}`, (t) => `${t}K`, (t) => `${t} k`, (t) => `${t} grand`, (t) => `${t}G`, (t) => `${t} bucks`,
  (t, l) => `${word(t, l)} ${l.thousand} ${l.dinars}`, (t, l) => `${word(t, l)} ${l.thousand}`, (t, l) => `${word(t, l)} grand`, (t, l) => word(t, l),
  // Other currencies, and numbers that cannot be read.
  () => 'EUR 19', () => '€19.50', () => '5 KWD', () => '5 دينار كويتي', (t) => `IQD ${t}000.55`, (t) => `IQD${t}000x2`,
];
const CLEAR = 6;

const SEEDS = process.env.PROBE_SEEDS?.split(',').map(Number) ?? [1, 2, 3];
// PROBE=1500 checks more messages for each seed and prints the figures.
test.each<[number]>(SEEDS.map((n: number) => [n]))('no message teaches a place that is not the payment, whatever is beside it (seed %d)', (start) => {
  let seed = start * 7_919 + 20261223;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * n);
  };
  const pick = <T>(list: T[]): T => list[random(list.length)];
  const count = { messages: 0, saves: 0, taught: 0, entered: 0, wrong: [] as string[], single: 0, singleTaught: 0, withBalance: 0, withBalanceTaught: 0, untaught: [] as string[] };

  for (let n = 0; n < (Number(process.env.PROBE) || 120); n++) {
    const l = pick(LANGUAGES);
    const kinds = pick([['pay'], ['pay'], ['pay'], ['pay', 'balance'], ['pay', 'balance'], ['balance', 'pay'], ['pay', 'fee'], ['fee', 'pay'], ['pay', 'fee', 'balance'], ['balance', 'pay', 'fee'], ['fee', 'pay', 'balance']]);
    const isPlain = random(3) === 0;
    const parts = kinds.map((kind) => ({ kind, way: isPlain || random(3) === 0 ? random(CLEAR) : random(WAYS.length), label: random(kind === 'pay' ? l.pay.length : kind === 'fee' ? l.fee.length : l.balance.length) }));
    const named = random(3) === 0 ? pick(l.named) : null;
    const namedAt = random(parts.length + 1);
    const join = pick(['. ', '. ', '\n', ', ', ' ', '; ', ' | ', ' - ', '، ', ' / ']);
    const write = (thousands: number[], isRewritten: boolean) => {
      const written = parts.map(({ kind, way, label }, i) => {
        const amount = WAYS[isRewritten && random(2) ? random(WAYS.length) : way](thousands[i], l);
        return kind === 'pay' ? l.pay[label].replace('#', amount) : `${(kind === 'fee' ? l.fee : l.balance)[label]} ${amount}`;
      });
      if (named) written.splice(namedAt, 0, named);
      return gated(written.join(join));
    };
    // Often the same amount as the payment: only then can the owner's amount point at another place.
    const paidThousands = pick(THOUSANDS);
    const minor = paidThousands * 1_000;
    const first = write(parts.map(({ kind }) => (kind === 'pay' || random(3) > 0 ? paidThousands : pick(THOUSANDS))), false);
    const others = THOUSANDS.filter((t) => t !== paidThousands).map((t) => ({ t, at: random(1_000) })).sort((a, b) => a.at - b.at).map(({ t }) => t);
    const pays = -1_000 * others[kinds.indexOf('pay')];
    const nexts = [write(others, false), write(others, true)];
    count.messages++;

    let isTaught = false;
    const rules = new Map<string, ReturnType<typeof ruleOf>>();
    for (const tap of TAPS) {
      const saved = save(first, minor, tap);
      if (!saved) continue;
      count.saves++;
      if (saved.rule) rules.set(tap, saved.rule);
      else expect(saved.nextTime).toBe(AGAIN);
    }
    // Forms that no screen sends: each place where the amount stands.
    findAmounts(first).forEach((a, amountIndex) => {
      for (const { reading } of a.options.filter((o) => o.minor === minor)) {
        const rule = ruleOf(check(first), { action: 'spent', amountIndex, reading, amount: minor, name: null, payeeName: '', accountId: 'Card', otherAccountId: null, categoryId: null, date: '2026-12-22' }, 'IQD', null);
        if (rule) rules.set(`sent ${amountIndex}`, rule);
      }
    });
    for (const [how, rule] of rules) {
      isTaught = true;
      count.taught++;
      for (const next of nexts) {
        const d = decide(item({ id: 'i2', text: next, postedAt: POSTED + 3_600_000 }), { ...ctx, rules: [{ ...rule!, id: 'r' }] });
        if (d.kind !== 'enter') continue;
        count.entered++;
        if (d.entry.signedAmount !== pays) count.wrong.push(`${how}: ${first} => ${next}: ${d.entry.signedAmount}`);
      }
    }
    if (parts.every((p) => p.way < CLEAR) && parts.length <= 2 && !kinds.includes('fee')) {
      const isAlone = parts.length === 1;
      if (isAlone || findAmounts(first).filter((a) => a.options.some((o) => o.minor === minor)).length === 1) {
        count[isAlone ? 'single' : 'withBalance']++;
        if (isTaught) count[isAlone ? 'singleTaught' : 'withBalanceTaught']++;
        else count.untaught.push(first);
      }
    }
  }
  if (process.env.PROBE)
    process.stdout.write(`${JSON.stringify({ seed: start, ...count, wrong: count.wrong.length, untaught: count.untaught.length, examples: count.wrong.slice(0, 15), asks: count.untaught.slice(0, 25) }, null, 1)}\n`);
  expect(count.wrong.slice(0, 5)).toEqual([]);
  expect(count.singleTaught / count.single).toBeGreaterThan(0.8);
  expect(count.entered).toBeGreaterThan(20);
});

test('a reference or card that is not as long as the amount does not stop the teaching', () => {
  for (const text of ['Paid IQD 25,000 at Hiwa. Ref ••••••••', 'Paid IQD 25,000 at Hiwa. ID ••••••••', 'Paid IQD 25,000 at Hiwa. Card ****••••', 'Paid IQD 25,000 at Hiwa #••••'])
    expect([text, save(text, 25_000, 'prefill')?.rule == null]).toEqual([text, false]);
});
