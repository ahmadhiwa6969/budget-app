// Every sample text in this file is invented. None of them shows how a real payment app writes.
import { decide, findAllSimilar, guessCategory, possibleDuplicates, postedDate } from '../../../src/domain/capture/decide';
import { captureTokens, matchShape } from '../../../src/domain/capture/text';
import type { CaptureContext, CaptureItem, CaptureRule, Decision } from '../../../src/domain/capture/types';
import type { Payee, ScheduledTransaction, Transaction } from '../../../src/domain/types';
import { acct, base, cat, tx } from '../../support/reportFixtures';

const TEXT = 'Payment\nYou paid IQD 25,000 at Hiwa Market. Ref ••••••••';
const NAMED = 'payment ⏎ you paid {IQD} at {name} ref #';
const EXACT = NAMED.replace('{name}', 'hiwa market');
const MINUTE = 60_000;
/** 2026-12-22 14:05 in the time zone of the phone. */
const POSTED = new Date(2026, 11, 22, 14, 5).getTime();

const mkItem = (o: Partial<CaptureItem> = {}): CaptureItem => ({
  id: 'i1', pkg: 'fib', postedAt: POSTED, text: TEXT, status: 'waiting', reason: null, detail: null,
  signedAmount: null, currency: null, transactionId: null, keepBoth: false, ...o,
});
const mkRule = (o: Partial<CaptureRule> = {}): CaptureRule => ({
  id: 'R', pkg: 'fib', shape: NAMED, action: 'spent', amountIndex: 0, currency: 'IQD', reading: 'plain', payeeId: null, otherAccountId: null, ...o,
});
const payee = (id: string, name: string, o: Partial<Payee> = {}): Payee => ({ ...base, id, name, defaultCategoryId: null, ...o });
const sched = (o: Partial<ScheduledTransaction> = {}): ScheduledTransaction => ({
  ...base, id: 's1', accountId: 'fibIqd', transferAccountId: null, categoryId: null, payeeId: null, name: null, amount: -25_000,
  rule: { freq: 'month', every: 1 }, anchorDay: 25, startDate: '2026-11-25', endDate: null, maxCount: null, enteredCount: 1,
  nextDate: '2026-12-25', remind: true, ...o,
});
const row = (o: Partial<Transaction> = {}): Transaction => ({
  ...tx({ id: 'x1', account: 'fibIqd', cat: null, date: '2026-12-22', iqd: -25_000 }), ...o,
});
/** The two legs of a move of 25,000. */
const move = (id: string, from = 'fibIqd', to = 'fastIqd', o: Partial<Transaction> = {}): Transaction[] => [
  row({ id, accountId: from, kind: 'transfer', transferPeerId: `${id}-to`, transferAccountId: to, ...o }),
  row({ id: `${id}-to`, accountId: to, amount: 25_000, amountIqd: 25_000, kind: 'transfer', transferPeerId: id, transferAccountId: from, ...o }),
];

const mkCtx = (o: Partial<CaptureContext> = {}): CaptureContext => ({
  apps: [
    { pkg: 'fib', label: 'FIB', iqdAccountId: 'fibIqd', usdAccountId: null },
    { pkg: 'fast', label: 'FastPay', iqdAccountId: 'fastIqd', usdAccountId: null },
  ],
  rules: [mkRule()],
  damagedRules: [],
  names: [],
  items: [],
  accounts: [acct('fibIqd', 'card', 'IQD'), acct('fastIqd', 'wallet', 'IQD'), acct('usd', 'wallet', 'USD'), acct('loan', 'liability', 'IQD')],
  transactions: [],
  schedules: [],
  payees: [payee('pH', 'Hiwa Market', { defaultCategoryId: 'groc' })],
  categories: [cat('groc', 'g', 1), cat('fun', 'g', 2), cat('hid', 'g', 3, { hidden: true }), cat('rta', 'g', 4, { systemKey: 'rta' })],
  ...o,
});

/** `enter`, `done`, or the reason to check. */
const outcome = (d: Decision) => (d.kind === 'check' ? d.reason : d.kind);
const result = (ctx: Partial<CaptureContext> = {}, item: Partial<CaptureItem> = {}) => outcome(decide(mkItem(item), mkCtx(ctx)));
const checked = (d: Decision) => {
  if (d.kind !== 'check') throw new Error(`expected a check, got ${d.kind}`);
  return d;
};

const ENTRY = {
  accountId: 'fibIqd', signedAmount: -25_000, currency: 'IQD', payeeId: 'pH', categoryId: 'groc', otherAccountId: null, date: '2026-12-22', time: '14:05',
};

test('taught wording and a known name enter an expense', () => {
  expect(decide(mkItem(), mkCtx())).toEqual({ kind: 'enter', entry: ENTRY });
});

describe('asks', () => {
  test('wording that was never taught, with the form filled in', () => {
    expect(decide(mkItem(), mkCtx({ rules: [] }))).toEqual({
      kind: 'check',
      reason: 'new_message',
      prefill: {
        action: 'spent', amountIndex: 0, name: { from: 6, to: 7 }, reading: 'plain',
        accountId: 'fibIqd', payeeId: 'pH', otherAccountId: null, categoryId: 'groc',
      },
      signedAmount: -25_000,
      currency: 'IQD',
    });
    expect(result({ rules: [mkRule({ pkg: 'fast' })] })).toBe('new_message');
    expect(result({ rules: [mkRule({ shape: 'you paid {IQD} at {name}' })] })).toBe('new_message');
  });

  test('a guess is never entered or marked done', () => {
    for (const text of [TEXT, 'Balance: 1,250,000', 'Refund of 5,000 IQD', '', null])
      expect(result({ rules: [] }, { text })).toBe('new_message');
    expect(result({ rules: [mkRule({ shape: '', action: 'ignore' })] }, { text: null })).toBe('new_message');
  });

  test('wording that a damaged rule could be about, whatever the other rules say', () => {
    const asks = (pkg: string | null, shape: string | null) => result({ damagedRules: [{ pkg, shape }] });
    expect(asks('fib', NAMED)).toBe('new_message');
    expect(asks('fib', EXACT)).toBe('new_message');
    expect(asks(null, EXACT)).toBe('new_message');
    expect(asks('fib', null)).toBe('new_message');
    expect(asks(null, null)).toBe('new_message');
    expect(asks('fib', 'other wording {IQD}')).toBe('enter');
    expect(asks('fast', EXACT)).toBe('enter');
    expect(asks('fast', null)).toBe('enter');
    // Nor is it ignored.
    expect(result({ rules: [mkRule({ shape: EXACT, action: 'ignore' })], damagedRules: [{ pkg: 'fib', shape: NAMED }] })).toBe('new_message');
  });

  test('an unknown name, until it is taught', () => {
    const text = TEXT.replace('Hiwa Market', 'New Shop');
    expect(checked(decide(mkItem({ text }), mkCtx()))).toMatchObject({ reason: 'new_name', signedAmount: -25_000, prefill: { payeeId: null, categoryId: null } });
    expect(decide(mkItem({ text }), mkCtx({ names: [{ key: 'new shop', payeeId: 'pH' }] }))).toEqual({ kind: 'enter', entry: ENTRY });
    // A taught name comes before a payee with that name.
    const payees = [payee('pN', 'New Shop'), payee('pH', 'Hiwa Market')];
    expect(decide(mkItem({ text }), mkCtx({ payees, names: [{ key: 'new shop', payeeId: 'pH' }] }))).toMatchObject({ entry: { payeeId: 'pH' } });
  });

  test('a deleted payee', () => {
    const payees = [payee('pH', 'Hiwa Market', { deleted: true })];
    expect(result({ payees })).toBe('new_name');
    expect(result({ payees, names: [{ key: 'hiwa market', payeeId: 'pH' }] })).toBe('new_name');
    const fixed = { shape: 'fuel {IQD}', payeeId: 'pH' };
    expect(result({ payees, rules: [mkRule(fixed)] }, { text: 'Fuel 25,000 IQD' })).toBe('new_name');
    expect(decide(mkItem({ text: 'Fuel 25,000 IQD' }), mkCtx({ rules: [mkRule(fixed)] }))).toEqual({ kind: 'enter', entry: ENTRY });
    expect(decide(mkItem({ text: 'Fuel 25,000 IQD' }), mkCtx({ rules: [mkRule({ ...fixed, payeeId: null })] }))).toEqual({
      kind: 'enter', entry: { ...ENTRY, payeeId: null, categoryId: null },
    });
  });

  test('a deleted or hidden category is left out, and the payment is still entered', () => {
    for (const o of [{ deleted: true }, { hidden: true }])
      expect(decide(mkItem(), mkCtx({ categories: [cat('groc', 'g', 1, o)] }))).toEqual({ kind: 'enter', entry: { ...ENTRY, categoryId: null } });
  });

  test('no usable account', () => {
    const app = (iqdAccountId: string | null) => [{ pkg: 'fib', label: 'FIB', iqdAccountId, usdAccountId: 'usd' }];
    for (const id of [null, 'gone', 'usd', 'loan'])
      expect(checked(decide(mkItem(), mkCtx({ apps: app(id) })))).toMatchObject({ reason: 'no_account', currency: 'IQD', prefill: { accountId: null } });
    expect(result({ apps: [] })).toBe('no_account');
    for (const o of [{ closed: true }, { deleted: true }]) expect(result({ accounts: [acct('fibIqd', 'card', 'IQD', o)] })).toBe('no_account');
  });

  test('dollars go to the dollar account only', () => {
    const rules = [mkRule({ shape: NAMED.replace('IQD', 'USD'), currency: 'USD' })];
    const text = TEXT.replace('IQD 25,000', 'USD 12.50');
    expect(checked(decide(mkItem({ text }), mkCtx({ rules })))).toMatchObject({ reason: 'no_account', currency: 'USD', signedAmount: -1_250 });
    const apps = [{ pkg: 'fib', label: 'FIB', iqdAccountId: 'fibIqd', usdAccountId: 'usd' }];
    expect(decide(mkItem({ text }), mkCtx({ rules, apps }))).toMatchObject({ kind: 'enter', entry: { accountId: 'usd', signedAmount: -1_250, currency: 'USD' } });
  });
});

describe('several rules match', () => {
  const exact = (o: Partial<CaptureRule> = {}) => mkRule({ id: 'E', shape: NAMED.replace('{name}', 'hiwa market'), ...o });

  test.each<[string, Partial<CaptureRule>]>([
    ['action', { action: 'money_in' }],
    ['ignore', { action: 'ignore' }],
    ['amount', { amountIndex: 1 }],
    ['currency', { currency: 'USD' }],
    ['reading', { reading: 'thousands' }],
  ])('different %s: ask, whichever comes first', (_, o) => {
    expect(result({ rules: [mkRule(), exact(o)] })).toBe('new_message');
    expect(result({ rules: [exact(o), mkRule()] })).toBe('new_message');
    expect(result({ rules: [mkRule(), mkRule({ id: 'R2', ...o })] })).toBe('new_message');
  });

  test('when they agree, the exact one says who was paid', () => {
    const payees = [payee('pH', 'Hiwa Market'), payee('pX', 'Exact')];
    expect(decide(mkItem(), mkCtx({ payees, rules: [mkRule(), exact({ payeeId: 'pX' })] }))).toMatchObject({ kind: 'enter', entry: { payeeId: 'pX' } });
  });

  test('two that find different people: ask', () => {
    const rules = [mkRule({ shape: 'paid {IQD} to {name} market' }), mkRule({ id: 'R2', shape: 'paid {IQD} to ali {name}' })];
    const text = 'Paid 25,000 IQD to Ali Market';
    expect(result({ rules, payees: [payee('a', 'Ali'), payee('m', 'Market')] }, { text })).toBe('new_message');
    expect(result({ rules, payees: [payee('a', 'Ali')], names: [{ key: 'market', payeeId: 'a' }] }, { text })).toBe('enter');
  });

  test('moves to different accounts: ask', () => {
    const o = { shape: 'moved {IQD}', action: 'move_out' as const };
    const accounts = [...mkCtx().accounts, acct('cash', 'cash', 'IQD')];
    const rules = [mkRule({ ...o, otherAccountId: 'fastIqd' }), mkRule({ ...o, id: 'R2', otherAccountId: 'cash' })];
    expect(result({ accounts, rules }, { text: 'Moved 25,000 IQD' })).toBe('new_message');
  });
});

test('a stop word asks even when the wording is taught', () => {
  const text = `Payment declined\n${TEXT}`;
  const shape = `payment declined ⏎ ${NAMED}`;
  expect(matchShape(shape, captureTokens(text))).not.toBeNull();
  for (const action of ['spent', 'money_in', 'refund'] as const) expect(result({ rules: [mkRule({ shape, action })] }, { text })).toBe('stop_word');
  expect(result({ rules: [mkRule({ shape: shape.replace('{name}', 'hiwa market'), action: 'ignore' })] }, { text })).toBe('done');
  // Also when the stop word stands in the place of the name, and the name is known.
  expect(result({ names: [{ key: 'hiwa declined', payeeId: 'pH' }] }, { text: TEXT.replace('Hiwa Market', 'Hiwa Declined') })).toBe('stop_word');
});

test('money in and refunds always ask, with the payee and category filled in', () => {
  const ask = (action: 'money_in' | 'refund') => decide(mkItem(), mkCtx({ rules: [mkRule({ action })] }));
  expect(ask('money_in')).toMatchObject({ reason: 'money_in', signedAmount: 25_000, prefill: { action: 'money_in', payeeId: 'pH', categoryId: null } });
  expect(ask('refund')).toMatchObject({ reason: 'money_in', signedAmount: 25_000, prefill: { action: 'refund', payeeId: 'pH', categoryId: 'groc' } });
});

describe('uncertain amounts', () => {
  const rules = (o: Partial<CaptureRule>) => ({ rules: [mkRule(o)] });

  test('an uncertain amount asks until its reading is taught', () => {
    const item = mkItem({ text: TEXT.replace('25,000', '25.000') });
    expect(decide(item, mkCtx(rules({ reading: 'plain' })))).toMatchObject({
      kind: 'check', reason: 'amount', signedAmount: null, currency: 'IQD', prefill: { amountIndex: 0, reading: 'thousands' },
    });
    expect(decide(item, mkCtx(rules({ reading: 'thousands' })))).toMatchObject({ kind: 'enter', entry: { signedAmount: -25_000 } });
    expect(decide(item, mkCtx(rules({ reading: 'decimals' })))).toMatchObject({ kind: 'enter', entry: { signedAmount: -25 } });
  });

  test('a certain amount has one reading, whatever was taught', () => {
    expect(decide(mkItem(), mkCtx(rules({ reading: 'decimals' })))).toEqual({ kind: 'enter', entry: ENTRY });
  });

  test('another number beside the amount: the taught reading settles it', () => {
    const text = 'Paid 25,000 IQD •••• at Hiwa Market';
    const shape = 'paid {IQD} # at {name}';
    expect(result(rules({ shape }), { text })).toBe('enter');
    expect(result(rules({ shape, reading: 'thousands' }), { text })).toBe('amount');
  });

  test('words that change the worth ask, whatever the rule says', () => {
    for (const [t, shape] of [
      ['Paid 5,000 IQD x •.• at Hiwa Market', 'paid {IQD} x # at {name}'],
      ['دفع 25 دينار كويتي', 'دفع {IQD} كويتي'],
      ['دفع 25 دينار ألف', 'دفع {IQD} ألف'],
    ])
      for (const reading of ['plain', 'thousands', 'decimals'] as const) {
        expect(matchShape(shape, captureTokens(t))).not.toBeNull();
        expect(checked(decide(mkItem({ text: t }), mkCtx(rules({ shape, reading }))))).toMatchObject({ reason: 'amount', signedAmount: null });
      }
  });

  test('without a currency, the taught currency and reading count', () => {
    const text = 'Paid 25,000 at Hiwa Market';
    const shape = 'paid {?} at {name}';
    expect(decide(mkItem({ text }), mkCtx(rules({ shape })))).toEqual({ kind: 'enter', entry: ENTRY });
    expect(result(rules({ shape, reading: 'thousands' }), { text })).toBe('amount');
    expect(checked(decide(mkItem({ text }), mkCtx({ rules: [] })))).toMatchObject({ signedAmount: null, currency: null, prefill: { accountId: null } });
  });

  test.each([1, 7, -1, 0.5])('a rule for amount %s, which the message does not have', (amountIndex) => {
    expect(checked(decide(mkItem(), mkCtx(rules({ amountIndex }))))).toMatchObject({ reason: 'amount', signedAmount: null, prefill: { amountIndex: null } });
  });

  test("a rule in another currency than the message's", () => {
    expect(checked(decide(mkItem(), mkCtx(rules({ currency: 'USD' }))))).toMatchObject({ reason: 'amount', signedAmount: null });
  });

  test('the taught one of two amounts is entered', () => {
    const text = 'Paid 25,000 IQD at Hiwa Market. Balance 90,000 IQD';
    const shape = 'paid {IQD} at {name} balance {IQD}';
    expect(decide(mkItem({ text }), mkCtx(rules({ shape })))).toEqual({ kind: 'enter', entry: ENTRY });
  });
});

test('Not a payment is done, whatever else is in the ledger', () => {
  const other = mkItem({ id: 'i0', status: 'entered', transactionId: 'x1', signedAmount: -25_000, currency: 'IQD' });
  const ctx = { rules: [mkRule({ shape: EXACT, action: 'ignore', amountIndex: 9 })], transactions: [row()], items: [other], schedules: [sched()], apps: [], payees: [] };
  expect(decide(mkItem(), mkCtx(ctx))).toEqual({ kind: 'done', transactionId: null });
});

test('Not a payment counts only for the exact wording: with a name in it, it would hide that wording for everybody', () => {
  const ignore = mkRule({ id: 'I', action: 'ignore' });
  for (const text of [TEXT, TEXT.replace('Hiwa Market', 'Some Other Shop')]) expect(result({ rules: [ignore] }, { text })).toBe('new_message');
  // It still disagrees with a rule that says something else.
  expect(result({ rules: [ignore, mkRule()] })).toBe('new_message');
  expect(result({ rules: [ignore, mkRule({ shape: EXACT })] })).toBe('new_message');
  expect(result({ rules: [ignore, mkRule({ shape: EXACT, action: 'ignore' })] })).toBe('done');
});

describe('similar', () => {
  const earlier = (minutes: number, o: Partial<CaptureItem> = {}) =>
    mkItem({ id: 'i0', postedAt: POSTED - minutes * MINUTE, status: 'entered', signedAmount: -25_000, currency: 'IQD', transactionId: 'x1', ...o });

  test('same app and amount within 10 minutes', () => {
    const transactions = [row({ categorySource: 'captured' })];
    for (const m of [9, 10, -9]) expect(result({ transactions, items: [earlier(m)] })).toBe('same_again');
    for (const m of [11, -11]) expect(result({ transactions, items: [earlier(m)] })).toBe('enter');
    const waiting = { status: 'check' as const, transactionId: null };
    expect(result({ items: [earlier(9, waiting)] })).toBe('same_again');
    for (const o of [{ signedAmount: -24_000 }, { currency: 'USD' as const }, { pkg: 'fast' }, { id: 'i1' }, { signedAmount: null }])
      expect(result({ items: [earlier(9, { ...waiting, ...o })] })).toBe('enter');
    // "Not a payment" and "Remove" leave no amount; an update whose payment has no row keeps it.
    expect(result({ items: [earlier(9, { status: 'done', transactionId: null, signedAmount: null, currency: null })] })).toBe('enter');
    expect(result({ items: [earlier(9, { status: 'done', transactionId: null })] })).toBe('same_again');
    // Matched to a row, without an amount of its own.
    expect(result({ transactions, items: [earlier(9, { status: 'done', signedAmount: null })] })).toBe('same_again');
  });

  test('typed by hand', () => {
    for (const date of ['2026-12-21', '2026-12-22', '2026-12-23']) expect(result({ transactions: [row({ date })] })).toBe('already_entered');
    for (const o of [{ date: '2026-12-20' }, { date: '2026-12-24' }, { accountId: 'fastIqd' }, { amount: 25_000 }, { deleted: true }, { id: 'i1' }])
      expect(result({ transactions: [row(o)] })).toBe('enter');
  });

  test('schedules', () => {
    for (const nextDate of ['2026-12-25', '2026-12-19']) expect(result({ schedules: [sched({ nextDate })] })).toBe('scheduled');
    for (const o of [{ nextDate: '2026-12-26' }, { nextDate: '2026-12-18' }, { nextDate: null }, { deleted: true }, { amount: -24_000 }, { accountId: 'fastIqd' }])
      expect(result({ schedules: [sched(o)] })).toBe('enter');
    expect(result({ transactions: [row({ date: '2026-12-19', scheduleId: 's1' })] })).toBe('already_entered');
    expect(result({ transactions: [row({ date: '2026-12-18', scheduleId: 's1' })] })).toBe('enter');
  });

  test('findAllSimilar names everything it found: item, transaction, other side, schedule', () => {
    const q = { itemId: 'i1', pkg: 'fib', postedAt: POSTED, accountId: 'fibIqd', currency: 'IQD' as const, signedAmount: -25_000 };
    const received = row({ id: 'in', accountId: 'fastIqd', amount: 25_000 });
    const ctx = mkCtx({
      transactions: [row({ id: 'typed' }), received],
      schedules: [sched()],
      items: [earlier(9, { transactionId: null, status: 'check' }), mkItem({ id: 'f', pkg: 'fast', status: 'saved', transactionId: 'in' })],
    });
    const all = [
      { kind: 'item', itemId: 'i0' }, { kind: 'transaction', transactionId: 'typed' }, { kind: 'other_side', transactionId: 'in' },
      { kind: 'schedule', scheduleId: 's1' },
    ];
    expect(findAllSimilar(q, ctx)).toEqual(all);
    ctx.transactions.push(row({ id: 'typed2' }));
    ctx.schedules.push(sched({ id: 's2' }));
    expect(findAllSimilar(q, ctx)).toEqual([...all.slice(0, 2), { kind: 'transaction', transactionId: 'typed2' }, ...all.slice(2), { kind: 'schedule', scheduleId: 's2' }]);
    expect(findAllSimilar(q, mkCtx())).toEqual([]);
  });
});

describe('moves between own accounts', () => {
  const sent = { text: 'Moved 25,000 IQD to FastPay' };
  const received = { id: 'in', pkg: 'fast', text: 'Got 25,000 IQD from FIB' };
  const out = mkRule({ shape: 'moved {IQD} to fastpay', action: 'move_out', otherAccountId: 'fastIqd' });
  const into = mkRule({ id: 'I', pkg: 'fast', shape: 'got {IQD} from fib', action: 'move_in', otherAccountId: 'fibIqd' });
  const rules = [out, into];
  /** The message of FIB, entered as the transfer m1. */
  const first = (o: Partial<CaptureItem> = {}) => mkItem({ id: 'm1', ...sent, status: 'entered', signedAmount: -25_000, currency: 'IQD', transactionId: 'm1', ...o });
  const at = (minutes: number, id = 'in') => ({ ...received, id, postedAt: POSTED + minutes * MINUTE });

  test('a taught move is entered with the other account and no payee', () => {
    const entry = { ...ENTRY, payeeId: null, categoryId: null };
    expect(decide(mkItem(sent), mkCtx({ rules }))).toEqual({ kind: 'enter', entry: { ...entry, otherAccountId: 'fastIqd' } });
    expect(decide(mkItem(at(0)), mkCtx({ rules }))).toEqual({
      kind: 'enter', entry: { ...entry, accountId: 'fastIqd', signedAmount: 25_000, otherAccountId: 'fibIqd' },
    });
  });

  test('the second message is done against the first, one to one', () => {
    const ctx = { rules, transactions: move('m1'), items: [first()] };
    for (const m of [20, 60, -20]) expect(decide(mkItem(at(m)), mkCtx(ctx))).toEqual({ kind: 'done', transactionId: 'm1-to' });
    const done = mkItem({ ...at(20), status: 'done', transactionId: 'm1-to' });
    expect(result({ ...ctx, items: [first(), done] }, at(25, 'in2'))).toBe('same_again');
    expect(result({ ...ctx, items: [first(), done] }, at(35, 'in2'))).toBe('enter');
    // Two moves and two messages: each gets its own.
    const second = first({ id: 'm2', transactionId: 'm2', postedAt: POSTED + 30 * MINUTE });
    expect(decide(mkItem(at(35, 'in2')), mkCtx({ rules, transactions: [...move('m1'), ...move('m2')], items: [first(), done, second] }))).toEqual({
      kind: 'done', transactionId: 'm2-to',
    });
  });

  test('the receiving app can be first', () => {
    const items = [mkItem({ ...at(0, 'm1'), status: 'saved', transactionId: 'm1', signedAmount: 25_000, currency: 'IQD' })];
    const [from, to] = move('m1');
    // The row with the id of the message is the leg of its own account.
    const transactions = [{ ...from, id: 'm1-from', transferPeerId: 'm1' }, { ...to, id: 'm1', transferPeerId: 'm1-from' }];
    expect(decide(mkItem({ ...sent, postedAt: POSTED + 5 * MINUTE }), mkCtx({ rules, transactions, items }))).toEqual({ kind: 'done', transactionId: 'm1-from' });
  });

  test('a move of the other app holds the message for a day, however late it comes', () => {
    const ctx = { rules, transactions: move('m1'), items: [first()] };
    expect(result(ctx, at(61))).toBe('already_entered');
    expect(result(ctx, at(24 * 60))).toBe('already_entered');
    expect(result(ctx, at(48 * 60))).toBe('enter');
    // A second move of the same app is another move.
    expect(result(ctx, { ...sent, postedAt: POSTED + 11 * MINUTE })).toBe('enter');
  });

  test('a move that does not match is not the other side', () => {
    const done = (transactions: Transaction[], item = first(), rule = into) => result({ rules: [out, rule], transactions, items: [item] }, at(20));
    expect(done(move('m1', 'fibIqd', 'fastIqd', { deleted: true }))).toBe('enter');
    const accounts = [...mkCtx().accounts, acct('cash', 'cash', 'IQD')];
    expect(result({ accounts, rules: [{ ...into, otherAccountId: 'cash' }], transactions: move('m1'), items: [first()] }, at(20))).toBe('already_entered');
    // Typed by hand, and only matched to the message of FIB.
    expect(done(move('m1'), first({ id: 'z', status: 'done' }))).toBe('already_entered');
    expect(done(move('m1'), first({ pkg: 'fast', postedAt: POSTED - 60 * MINUTE }))).toBe('enter');
  });

  test('the first was entered as a plain payment', () => {
    const moneyIn = [mkRule({ ...into, action: 'money_in', otherAccountId: null })];
    const items = [first()];
    const transactions = [row({ id: 'm1' })];
    expect(result({ rules: moneyIn, transactions, items }, at(60))).toBe('other_side');
    expect(result({ rules: moneyIn, transactions, items }, at(61))).toBe('money_in');
    expect(result({ rules, transactions, items }, at(20))).toBe('other_side');
    expect(result({ rules: moneyIn, transactions: [row({ id: 'm1', deleted: true })], items }, at(20))).toBe('money_in');
    expect(result({ rules: moneyIn, transactions: [row({ id: 'm1', amount: -24_000 })], items }, at(20))).toBe('money_in');
  });

  describe('checks both accounts before it is entered', () => {
    const inFib = (o: Partial<Transaction> = {}) => row({ id: 'p1', ...o });
    const inFast = (o: Partial<Transaction> = {}) => row({ id: 'p1', accountId: 'fastIqd', amount: 25_000, amountIqd: 25_000, ...o });
    const fibItem = first({ id: 'p1', transactionId: 'p1' });
    const fastItem = mkItem({ ...at(0, 'p1'), status: 'saved', signedAmount: 25_000, currency: 'IQD', transactionId: 'p1' });
    const outAt = (minutes: number) => ({ ...sent, postedAt: POSTED + minutes * MINUTE });

    test.each([61, 120])('a plain first row, and the move from the second app %s minutes later', (m) => {
      expect(result({ rules, transactions: [inFib()], items: [fibItem] }, at(m))).toBe('other_side');
      expect(result({ rules, transactions: [inFast()], items: [fastItem] }, outAt(m))).toBe('other_side');
    });

    test('a row typed by hand in either account', () => {
      expect(result({ rules, transactions: [inFib()] }, at(0))).toBe('other_side');
      expect(result({ rules, transactions: [inFast()] }, outAt(0))).toBe('other_side');
      expect(result({ rules, transactions: [inFast()] }, at(0))).toBe('already_entered');
      expect(result({ rules, transactions: [inFib()] }, outAt(0))).toBe('already_entered');
      for (const o of [{ date: '2026-12-20' }, { deleted: true }, { amount: 25_000 }, { amount: -24_000 }, { accountId: 'usd' }])
        expect(result({ rules, transactions: [inFib(o)] }, at(0))).toBe('enter');
    });

    test('a typed row that was matched to a message of the first app', () => {
      const matched = first({ id: 'd', status: 'done', transactionId: 'p1' });
      expect(result({ rules, transactions: [inFib()], items: [matched] }, at(5))).toBe('other_side');
      // Matched to this app's own message, it is another payment.
      const own = mkItem({ ...at(-30, 'd'), status: 'done', transactionId: 'p1', signedAmount: 25_000, currency: 'IQD' });
      expect(result({ rules, transactions: [inFib()], items: [own] }, at(5))).toBe('enter');
    });

    test('a row that cannot be turned into this move is only named as entered', () => {
      const accounts = [...mkCtx().accounts, acct('cash', 'cash', 'IQD')];
      expect(result({ accounts, rules, transactions: move('t', 'fibIqd', 'cash') }, at(0))).toBe('already_entered');
      expect(result({ rules, transactions: [inFib({ kind: 'split' })] }, at(0))).toBe('already_entered');
    });

    test('a plain schedule in the other account', () => {
      expect(result({ rules, schedules: [sched()] }, at(0))).toBe('scheduled');
      expect(result({ rules, schedules: [sched({ accountId: 'fastIqd', amount: 25_000 })] }, outAt(0))).toBe('scheduled');
      expect(result({ rules, schedules: [sched({ nextDate: '2026-12-26' })] }, at(0))).toBe('enter');
    });

    test('findAllSimilar names what it found in the other account, after what is in the own one', () => {
      const q = { itemId: 'in', pkg: 'fast', postedAt: POSTED, accountId: 'fastIqd', currency: 'IQD' as const, signedAmount: 25_000 };
      const ctx = mkCtx({ transactions: [inFib({ id: 'theirs' }), inFast({ id: 'ours' })], schedules: [sched()] });
      const moveQuery = { ...q, otherAccountId: 'fibIqd' };
      expect(findAllSimilar(moveQuery, ctx)).toEqual([
        { kind: 'transaction', transactionId: 'ours' }, { kind: 'other_side', transactionId: 'theirs' }, { kind: 'schedule', scheduleId: 's1' },
      ]);
      ctx.transactions.pop();
      expect(findAllSimilar(moveQuery, ctx)[0]).toEqual({ kind: 'other_side', transactionId: 'theirs' });
      expect(findAllSimilar(q, ctx)).toEqual([]);
      expect(findAllSimilar({ ...q, otherAccountId: null }, ctx)).toEqual([]);
      ctx.transactions.pop();
      expect(findAllSimilar(moveQuery, ctx)).toEqual([{ kind: 'schedule', scheduleId: 's1' }]);
    });
  });

  test('a leg is taken when a message of this app is linked to either leg', () => {
    // The first message of FIB was linked to the transfer of FastPay by its own row, not by the leg in FIB.
    const [from, to] = move('m1');
    const transactions = [{ ...from, id: 'm1-from', transferPeerId: 'm1' }, { ...to, id: 'm1', transferPeerId: 'm1-from' }];
    const fast = mkItem({ ...at(0, 'm1'), status: 'saved', transactionId: 'm1', signedAmount: 25_000, currency: 'IQD' });
    const relinked = first({ id: 'a1', status: 'done', transactionId: 'm1' });
    const second = { ...sent, id: 'a2', postedAt: POSTED + 30 * MINUTE };
    expect(result({ rules, transactions, items: [fast] }, second)).toBe('done');
    expect(result({ rules, transactions, items: [fast, relinked] }, second)).toBe('enter');
  });

  describe('separate payments of the same amount all reach the user', () => {
    type Message = [pkg: 'fib' | 'fast', minutes: number, text?: string];
    /** Decides the messages in order and stores each result, as the app will. */
    const run = (messages: Message[], o: Partial<CaptureContext> = {}) => {
      const ctx = mkCtx({ rules: [...rules, mkRule()], ...o });
      const outcomes = messages.map(([pkg, minutes, text], n) => {
        const item = mkItem({ id: `n${n}`, pkg, postedAt: POSTED + minutes * MINUTE, text: text ?? (pkg === 'fib' ? sent.text : received.text) });
        const d = decide(item, ctx);
        if (d.kind === 'enter') {
          const { accountId, signedAmount: amount, otherAccountId, date } = d.entry;
          const own = { accountId, amount, date, categorySource: 'captured' as const, approved: false };
          const legs = otherAccountId === null ? [row({ ...own, id: item.id })] : [
            row({ ...own, id: item.id, kind: 'transfer', transferPeerId: `${item.id}-to`, transferAccountId: otherAccountId }),
            row({ ...own, id: `${item.id}-to`, accountId: otherAccountId, amount: -amount, kind: 'transfer', transferPeerId: item.id, transferAccountId: accountId }),
          ];
          ctx.transactions = [...ctx.transactions, ...legs];
          ctx.items = [...ctx.items, { ...item, status: 'entered', signedAmount: amount, currency: 'IQD', transactionId: item.id }];
        } else if (d.kind === 'done') {
          const amount = ctx.transactions.find((t) => t.id === d.transactionId)!.amount;
          ctx.items = [...ctx.items, { ...item, status: 'done', signedAmount: amount, currency: 'IQD', transactionId: d.transactionId }];
        } else ctx.items = [...ctx.items, { ...item, status: 'check', reason: d.reason, signedAmount: d.signedAmount, currency: d.currency }];
        return outcome(d);
      });
      // A row stands for one message of each app at most, so no message disappears behind another one.
      for (const pkg of ['fib', 'fast']) {
        const ids = ctx.items.filter((i) => i.pkg === pkg && i.transactionId !== null).map((i) => i.transactionId);
        expect(new Set(ids).size).toBe(ids.length);
      }
      return outcomes;
    };

    test('two moves that both apps report', () => {
      expect(run([['fib', 0], ['fast', 1], ['fib', 30], ['fast', 31]])).toEqual(['enter', 'done', 'enter', 'done']);
      expect(run([['fast', 0], ['fib', 1], ['fast', 30], ['fib', 31]])).toEqual(['enter', 'done', 'enter', 'done']);
      expect(run([['fib', 0], ['fib', 20], ['fast', 25], ['fast', 45]])).toEqual(['enter', 'enter', 'done', 'done']);
      // The second one crosses: its first message comes from the other app.
      expect(run([['fib', 0], ['fast', 1], ['fast', 30], ['fib', 31]])).toEqual(['enter', 'done', 'enter', 'done']);
    });

    test('two moves that one app reports, or the other app reports once', () => {
      expect(run([['fib', 0], ['fib', 11]])).toEqual(['enter', 'enter']);
      expect(run([['fast', 0], ['fast', 11]])).toEqual(['enter', 'enter']);
      expect(run([['fib', 0], ['fast', 1], ['fast', 90]])).toEqual(['enter', 'done', 'enter']);
      expect(run([['fib', 0], ['fib', 5]])).toEqual(['enter', 'same_again']);
    });

    test('a late second message asks, and a payment beside a move is not taken for it', () => {
      expect(run([['fib', 0], ['fast', 61]])).toEqual(['enter', 'already_entered']);
      expect(run([['fib', 0, TEXT], ['fib', 20], ['fast', 21]])).toEqual(['enter', 'enter', 'done']);
      expect(run([['fib', 0, TEXT], ['fast', 20], ['fib', 21]])).toEqual(['enter', 'other_side', 'enter']);
      expect(run([['fib', 0, TEXT], ['fib', 20, TEXT]])).toEqual(['enter', 'enter']);
    });
  });

  test('the other account cannot be used', () => {
    const to = (otherAccountId: string | null, o = {}) =>
      result({ rules: [{ ...out, otherAccountId }], accounts: [acct('fibIqd', 'card', 'IQD'), acct('fastIqd', 'wallet', 'IQD', o), acct('usd', 'wallet', 'USD'), acct('loan', 'liability', 'IQD')] }, sent);
    expect(to('fastIqd')).toBe('enter');
    expect(to('fastIqd', { closed: true })).toBe('no_account');
    expect(to('fastIqd', { deleted: true })).toBe('no_account');
    for (const id of ['loan', 'usd', 'fibIqd', 'gone', null]) expect(to(id)).toBe('no_account');
  });

  test('a move taught with a name in its place asks: money sent to a person is not a move', () => {
    const named = [mkRule({ ...out, shape: 'moved {IQD} to {name}' }), mkRule({ ...into, shape: 'got {IQD} from {name}' })];
    const payees = [payee('pA', 'Ali')];
    expect(result({ rules: named, payees }, { text: 'Moved 25,000 IQD to Ali' })).toBe('new_name');
    expect(result({ rules: named, payees, transactions: move('m1'), items: [first()] }, { ...at(20), text: 'Got 25,000 IQD from Ali' })).toBe('already_entered');
  });

  test('a scheduled move holds the message of either side', () => {
    const schedules = [sched({ transferAccountId: 'fastIqd' })];
    expect(result({ rules, schedules }, sent)).toBe('scheduled');
    expect(result({ rules, schedules }, at(0))).toBe('scheduled');
  });
});

test('several reasons: the first in the order of CheckReason', () => {
  // Everything is wrong at first; each step puts one thing right.
  const declined = 'Declined: got 25.000 IQD from New Shop';
  const fine = 'Got 25,000 IQD from New Shop';
  const rule = (shape: string) => mkRule({ shape, action: 'money_in' });
  const taught = [rule('declined got {IQD} from {name}'), rule('got {IQD} from {name}')];
  const items = [
    mkItem({ id: 'same', status: 'check', signedAmount: 25_000, currency: 'IQD', postedAt: POSTED - MINUTE }),
    mkItem({ id: 'other', pkg: 'fast', status: 'entered', transactionId: 'other', signedAmount: -25_000, currency: 'IQD' }),
  ];
  const transactions = [row({ id: 'other', accountId: 'fastIqd' }), row({ id: 'typed', amount: 25_000 })];
  const schedules = [sched({ amount: 25_000 })];
  const all = { rules: [] as CaptureRule[], damagedRules: [] as CaptureContext['damagedRules'], apps: [] as CaptureContext['apps'], items, transactions, schedules };
  const { apps } = mkCtx();

  expect(result(all, { text: declined })).toBe('new_message');
  expect(result({ ...all, rules: taught }, { text: declined })).toBe('stop_word');
  expect(result({ ...all, rules: taught }, { text: declined.replace('Declined: g', 'G') })).toBe('amount');
  expect(result({ ...all, rules: taught }, { text: fine })).toBe('no_account');
  const steps: [string, Partial<CaptureContext>][] = [
    ['same_again', {}],
    ['already_entered', { items: items.slice(1) }],
    ['other_side', { items: items.slice(1), transactions: transactions.slice(0, 1) }],
    ['scheduled', { items: [], transactions: [] }],
    ['money_in', { items: [], transactions: [], schedules: [] }],
    ['new_name', { items: [], transactions: [], schedules: [], rules: taught.map((r) => ({ ...r, action: 'spent' })) }],
  ];
  for (const [reason, o] of steps) expect(result({ ...all, rules: taught, apps, ...o }, { text: fine })).toBe(reason);
});

describe('guessCategory', () => {
  const none = [payee('pH', 'Hiwa Market')];
  const spent = (categoryId: string | null, date = '2026-12-01', o: Partial<Transaction> = {}) => row({ id: `${categoryId}${date}`, payeeId: 'pH', categoryId, date, ...o });
  const guess = (transactions: Transaction[], o: Partial<CaptureContext> = {}) => guessCategory('pH', '2026-12-22', mkCtx({ payees: none, transactions, ...o }));

  test('the default category first', () => {
    const payees = [payee('pH', 'Hiwa Market', { defaultCategoryId: 'groc' })];
    expect(guess([spent('fun'), spent('fun')], { payees })).toBe('groc');
    expect(guessCategory(null, '2026-12-22', mkCtx())).toBeNull();
    expect(guess([], { payees: [{ ...payees[0], deleted: true }] })).toBeNull();
    for (const defaultCategoryId of ['hid', 'rta', 'gone']) {
      expect(guess([], { payees: [{ ...payees[0], defaultCategoryId }] })).toBeNull();
      expect(guess([spent('fun'), spent('fun')], { payees: [{ ...payees[0], defaultCategoryId }] })).toBe('fun');
    }
  });

  test('else the one that leads the last 180 days, with at least 2 rows', () => {
    expect(guess([spent('fun'), spent('fun'), spent('groc')])).toBe('fun');
    expect(guess([spent('fun')])).toBeNull();
    expect(guess([spent('fun'), spent('fun'), spent('groc'), spent('groc')])).toBeNull();
    expect(guess([spent('hid'), spent('hid')])).toBeNull();
    expect(guess([spent('rta'), spent('rta')])).toBeNull();
    expect(guess([spent('gone'), spent('gone')])).toBeNull();
    expect(guess([spent(null), spent(null)])).toBeNull();
  });

  test('counts only recent normal expenses of the payee', () => {
    // 180 days before 2026-12-22 is 2026-06-25.
    expect(guess([spent('fun', '2026-06-25'), spent('fun')])).toBe('fun');
    expect(guess([spent('fun', '2026-06-24'), spent('fun')])).toBeNull();
    for (const o of [{ deleted: true }, { amount: 25_000 }, { kind: 'transfer' as const }, { payeeId: 'pX' }])
      expect(guess([spent('fun', '2026-12-02', o), spent('fun')])).toBeNull();
  });
});

describe('possibleDuplicates', () => {
  const DAY = 86_400_000;
  const captured = (id = 'c1', o: Partial<Transaction> = {}) => row({ id, categorySource: 'captured', approved: false, ...o });
  const item = (id = 'c1', o: Partial<CaptureItem> = {}) => mkItem({ id, status: 'entered', transactionId: id, ...o });
  const pairs = (items: CaptureItem[], transactions: Transaction[], now = POSTED) =>
    possibleDuplicates(items, transactions, now).map((p) => [p.itemId, p.captured.id, p.other.id]);

  test('a captured row and an imported one, a day apart', () => {
    for (const date of ['2026-12-21', '2026-12-23']) expect(pairs([item()], [captured(), row({ date })])).toEqual([['c1', 'c1', 'x1']]);
    expect(pairs([item('c1', { status: 'saved' })], [captured(), row()])).toHaveLength(1);
    for (const o of [{ date: '2026-12-20' }, { deleted: true }, { amount: 25_000 }, { accountId: 'fastIqd' }]) expect(pairs([item()], [captured(), row(o)])).toEqual([]);
    expect(pairs([item()], [captured('c1', { deleted: true }), row()])).toEqual([]);
    expect(pairs([item('c1', { keepBoth: true })], [captured(), row()])).toEqual([]);
  });

  test('only messages of the last 90 days', () => {
    expect(pairs([item()], [captured(), row()], POSTED + 90 * DAY)).toHaveLength(1);
    expect(pairs([item()], [captured(), row()], POSTED + 91 * DAY)).toEqual([]);
  });

  test('a scheduled row pairs within 3 days', () => {
    expect(pairs([item()], [captured(), row({ date: '2026-12-25', scheduleId: 's1' })])).toHaveLength(1);
    expect(pairs([item()], [captured(), row({ date: '2026-12-26', scheduleId: 's1' })])).toEqual([]);
  });

  test('captured rows never pair with each other, and one other row pairs with one of them', () => {
    const both = [item('c1'), item('c2')];
    expect(pairs(both, [captured('c1'), captured('c2')])).toEqual([]);
    expect(pairs(both, [captured('c1', { date: '2026-12-21' }), captured('c2'), row()])).toEqual([['c2', 'c2', 'x1']]);
    expect(pairs([item()], [captured(), row(), row({ id: 'x2' })])).toHaveLength(1);
  });

  test('a row that the owner matched to a message is not a second payment', () => {
    const matched = mkItem({ id: 'd', status: 'done', transactionId: 'x1' });
    expect(pairs([item(), matched], [captured(), row()])).toEqual([]);
    expect(pairs([matched], [row(), row({ id: 'x2' })])).toEqual([]);
    const bill = mkItem({ id: 'b', status: 'saved', transactionId: 'x1' });
    expect(pairs([bill], [row({ scheduleId: 's1' }), row({ id: 'x2' })])).toEqual([]);
  });

  test('a captured move is one row, and its own other leg is not a duplicate', () => {
    const legs = move('c1');
    expect(pairs([item()], legs)).toEqual([]);
    expect(pairs([item()], [...legs, ...move('hand')])).toEqual([['c1', 'c1', 'hand']]);
  });

  test('either leg of a captured move can be the duplicate, with one pair for each message', () => {
    const received = (id: string, o: Partial<Transaction> = {}) => row({ id, accountId: 'fastIqd', amount: 25_000, ...o });
    expect(pairs([item()], [...move('c1'), received('typed')])).toEqual([['c1', 'c1-to', 'typed']]);
    expect(pairs([item()], [...move('c1'), row(), received('typed')])).toEqual([['c1', 'c1', 'x1']]);
    expect(pairs([item()], [...move('c1'), row({ date: '2026-12-21' }), received('typed')])).toEqual([['c1', 'c1-to', 'typed']]);
    expect(pairs([item()], [...move('c1'), received('typed', { date: '2026-12-24' })])).toEqual([]);
    expect(pairs([item('c1', { keepBoth: true })], [...move('c1'), received('typed')])).toEqual([]);
    // One typed transfer is one payment, though it has two legs.
    expect(pairs([item('c1'), item('c2')], [...move('c1'), ...move('c2'), ...move('hand')])).toEqual([['c1', 'c1', 'hand']]);
  });
});

describe('the date and time of the phone', () => {
  test('midnight, month and year ends', () => {
    expect(postedDate(new Date(2026, 11, 31, 23, 59, 59).getTime())).toEqual({ date: '2026-12-31', time: '23:59' });
    expect(postedDate(new Date(2027, 0, 1).getTime())).toEqual({ date: '2027-01-01', time: '00:00' });
    expect(postedDate(new Date(2028, 1, 29, 9, 5).getTime())).toEqual({ date: '2028-02-29', time: '09:05' });
  });

  test('the local date is used, not the UTC one', () => {
    // A phone three hours ahead of UTC, whatever the time zone of this computer.
    const ahead = (d: Date) => new Date(d.getTime() + 180 * MINUTE);
    const spies = [
      jest.spyOn(Date.prototype, 'getFullYear').mockImplementation(function (this: Date) { return ahead(this).getUTCFullYear(); }),
      jest.spyOn(Date.prototype, 'getMonth').mockImplementation(function (this: Date) { return ahead(this).getUTCMonth(); }),
      jest.spyOn(Date.prototype, 'getDate').mockImplementation(function (this: Date) { return ahead(this).getUTCDate(); }),
      jest.spyOn(Date.prototype, 'getHours').mockImplementation(function (this: Date) { return ahead(this).getUTCHours(); }),
      jest.spyOn(Date.prototype, 'getMinutes').mockImplementation(function (this: Date) { return ahead(this).getUTCMinutes(); }),
    ];
    try {
      expect(postedDate(Date.UTC(2026, 11, 31, 20, 59))).toEqual({ date: '2026-12-31', time: '23:59' });
      expect(postedDate(Date.UTC(2026, 11, 31, 21, 0))).toEqual({ date: '2027-01-01', time: '00:00' });
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  test('the windows go over the end of a month and a year', () => {
    const postedAt = new Date(2027, 0, 1, 0, 1).getTime();
    expect(decide(mkItem({ postedAt }), mkCtx())).toMatchObject({ kind: 'enter', entry: { date: '2027-01-01', time: '00:01' } });
    expect(result({ transactions: [row({ date: '2026-12-31' })] }, { postedAt })).toBe('already_entered');
    expect(result({ transactions: [row({ date: '2026-12-30' })] }, { postedAt })).toBe('enter');
    expect(result({ schedules: [sched({ nextDate: '2026-12-29' })] }, { postedAt })).toBe('scheduled');
    // The repeat window is counted in minutes, so midnight does not end it.
    const before = mkItem({ id: 'i0', postedAt: postedAt - 5 * MINUTE, status: 'check', signedAmount: -25_000, currency: 'IQD' });
    expect(result({ items: [before] }, { postedAt })).toBe('same_again');
  });
});

test('nothing decided here is approved, and no reason carries message text', () => {
  const entered = decide(mkItem(), mkCtx());
  expect(JSON.stringify(entered)).not.toMatch(/approved|Hiwa/);
  expect(JSON.stringify(decide(mkItem(), mkCtx({ rules: [] })))).not.toMatch(/approved|Hiwa/);
});
