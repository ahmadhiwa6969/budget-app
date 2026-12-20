import type { CurrencyCode } from '../../src/domain/currency';
import type { ReportInput } from '../../src/domain/reports';
import type { Account, Assignment, Category, CategoryGroup, RateEntry, Subtransaction, Transaction } from '../../src/domain/types';

export const base = { budgetId: 'b', updatedAt: '2026-01-01T00:00:00.000Z', deleted: false };
export const grp = (id: string, name: string, sort: number): CategoryGroup => ({ ...base, id, name, sort, hidden: false });
export const cat = (id: string, groupId: string, sort: number, extra: Partial<Category> = {}): Category => ({
  ...base, id, groupId, name: id, sort, hidden: false, icon: null, color: null, systemKey: null, target: null, ...extra,
});
export const acct = (id: string, type: Account['type'], currency: CurrencyCode, extra: Partial<Account> = {}): Account => ({
  ...base, id, name: id, type, currency, closed: false, sort: 0, icon: null, ...extra,
});
let n = 0;
export const tx = (o: {
  account: string; cat: string | null; date: string; iqd: number; amount?: number; rateMilli?: number;
  kind?: Transaction['kind']; peerAccount?: string; deleted?: boolean; id?: string; time?: string;
  payee?: string | null; name?: string | null; approved?: boolean; peer?: string | null;
}): Transaction => ({
  ...base, id: o.id ?? `t${String(n++).padStart(4, '0')}`, accountId: o.account, date: o.date, time: o.time ?? null,
  amount: o.amount ?? o.iqd, amountIqd: o.iqd, rateMilli: o.rateMilli ?? 1000, payeeId: o.payee ?? null, categoryId: o.cat, name: o.name ?? null,
  kind: o.kind ?? 'normal', transferPeerId: o.peer ?? null, transferAccountId: o.peerAccount ?? null, cleared: 'uncleared',
  approved: o.approved ?? true, categorySource: 'manual', flag: null, scheduleId: null, deleted: o.deleted ?? false,
});
export const sub = (txId: string, c: string, iqd: number): Subtransaction => ({
  ...base, id: `s${n++}`, transactionId: txId, categoryId: c, amount: iqd, amountIqd: iqd, name: null,
});
export const asg = (c: string, month: string, iqd: number): Assignment => ({ ...base, id: `a${n++}`, categoryId: c, month, amountIqd: iqd });
export const rate = (currency: CurrencyCode, rateMilli: number): RateEntry => ({
  ...base, id: `r${n++}`, currency, rateMilli, source: 'live', effectiveAt: '2026-12-01T00:00:00.000Z', cleared: false,
});

/** A transfer as its two rows: `from` loses `iqd`, `to` gains it (in `toAmount` native units). */
export const transfer = (o: { from: string; to: string; date: string; iqd: number; toAmount?: number; cat?: string | null; toRateMilli?: number }) => [
  tx({ account: o.from, cat: o.cat ?? null, date: o.date, iqd: -o.iqd, kind: 'transfer', peerAccount: o.to }),
  tx({ account: o.to, cat: null, date: o.date, iqd: o.iqd, amount: o.toAmount ?? o.iqd, rateMilli: o.toRateMilli ?? 1000, kind: 'transfer', peerAccount: o.from }),
];

// ---- Shared fixture F (current month 2026-12) ----
export const F: ReportInput = {
  accounts: [
    acct('cash', 'cash', 'IQD', { name: 'Cash', sort: 1 }),
    acct('usd', 'wallet', 'USD', { name: 'USD', sort: 2 }),
    acct('loan', 'liability', 'IQD', { name: 'Loan', sort: 3 }),
  ],
  groups: [grp('gBills', 'Bills', 1), grp('gEveryday', 'Everyday', 2), grp('gOwed', 'Money owed', 3), grp('gSystem', 'System', 9)],
  categories: [
    cat('rta', 'gSystem', 0, { systemKey: 'rta', name: 'Ready to Assign' }),
    cat('fx', 'gSystem', 1, { systemKey: 'fx_rate_change', name: 'FX rate change' }),
    cat('rent', 'gBills', 1, { name: 'Rent' }),
    cat('carLoan', 'gBills', 2, { name: 'Car loan' }),
    cat('groceries', 'gEveryday', 1, { name: 'Groceries' }),
    cat('eatingOut', 'gEveryday', 2, { name: 'Eating out' }),
    cat('ali', 'gOwed', 1, { name: 'Lent to Ali' }),
  ],
  transactions: [
    tx({ account: 'cash', cat: 'rta', date: '2026-11-01', iqd: 2_000_000 }),
    tx({ account: 'cash', cat: 'groceries', date: '2026-11-03', iqd: -350_000 }),
    tx({ account: 'cash', cat: 'ali', date: '2026-11-10', iqd: -200_000 }),
    tx({ account: 'loan', cat: null, date: '2026-11-01', iqd: -500_000, kind: 'adjustment' }),
    tx({ account: 'usd', cat: 'rta', date: '2026-12-02', iqd: 131_000, amount: 10000, rateMilli: 1_310_000 }),
    ...transfer({ from: 'cash', to: 'usd', date: '2026-12-03', iqd: 131_000, toAmount: 10000, toRateMilli: 1_310_000 }),
    tx({ account: 'cash', cat: 'ali', date: '2026-12-05', iqd: 50_000 }),
    tx({ account: 'cash', cat: 'eatingOut', date: '2026-12-06', iqd: -20_000 }),
    tx({ account: 'cash', cat: 'rent', date: '2026-12-07', iqd: -400_000 }),
    ...transfer({ from: 'cash', to: 'loan', date: '2026-12-10', iqd: 100_000, cat: 'carLoan' }),
  ],
  subtransactions: [],
  assignments: [asg('groceries', '2026-11', 300_000), asg('rent', '2026-12', 400_000), asg('carLoan', '2026-12', 100_000), asg('rent', '2027-01', 400_000)],
  rates: [rate('USD', 1_310_000)],
};

// ---- Forecast fixture P (current month 2026-12) ----
// income avg 3,300,000/3 = 1,100,000; spending Sep 400,000 / Oct 500,000 / Nov 390,000 ⇒ 430,000;
// net +670,000; wallets now 1,960,000; owed 910,000; payment 90,000/3 = 30,000.
export const P: ReportInput = {
  accounts: [acct('cash', 'cash', 'IQD', { name: 'Cash', sort: 1 }), acct('loan', 'liability', 'IQD', { name: 'Ali loan', sort: 2 })],
  groups: [grp('gBills', 'Bills', 1), grp('gEveryday', 'Everyday', 2), grp('gSystem', 'System', 9)],
  categories: [
    cat('rta', 'gSystem', 0, { systemKey: 'rta', name: 'Ready to Assign' }),
    cat('fx', 'gSystem', 1, { systemKey: 'fx_rate_change', name: 'FX rate change' }),
    cat('rent', 'gBills', 1, { name: 'Rent' }),
    cat('loanPay', 'gBills', 2, { name: 'Loan payments' }),
    cat('groceries', 'gEveryday', 1, { name: 'Groceries' }),
  ],
  transactions: [
    // Not a budget line ("I owe" account): the first budget month is 2026-09.
    tx({ account: 'loan', cat: null, date: '2026-08-01', iqd: -1_000_000, kind: 'adjustment' }),
    tx({ account: 'cash', cat: 'rta', date: '2026-09-01', iqd: 1_000_000 }),
    tx({ account: 'cash', cat: 'groceries', date: '2026-09-05', iqd: -400_000 }),
    tx({ account: 'cash', cat: 'rta', date: '2026-10-01', iqd: 1_000_000 }),
    tx({ account: 'cash', cat: 'groceries', date: '2026-10-05', iqd: -500_000 }),
    tx({ account: 'cash', cat: 'rta', date: '2026-11-01', iqd: 1_300_000 }),
    tx({ account: 'cash', cat: 'groceries', date: '2026-11-05', iqd: -300_000 }),
    ...transfer({ from: 'cash', to: 'loan', date: '2026-11-15', iqd: 90_000, cat: 'loanPay' }),
    tx({ account: 'cash', cat: 'groceries', date: '2026-12-03', iqd: -50_000 }),
  ],
  subtransactions: [],
  assignments: [],
  rates: [],
};

// ---- Age of Money ----
export const aomBase = (transactions: Transaction[]): ReportInput => ({
  accounts: [acct('cash', 'cash', 'IQD', { sort: 1 }), acct('card', 'card', 'IQD', { sort: 2 }), acct('usd', 'wallet', 'USD', { sort: 3 })],
  groups: [grp('gSystem', 'System', 9), grp('gEveryday', 'Everyday', 1)],
  categories: [cat('rta', 'gSystem', 0, { systemKey: 'rta' }), cat('fx', 'gSystem', 1, { systemKey: 'fx_rate_change' }), cat('groceries', 'gEveryday', 1)],
  transactions,
  subtransactions: [],
  assignments: [],
  rates: [],
});
export const times = (k: number, make: () => Transaction) => Array.from({ length: k }, make);
export const out = (date: string, iqd: number) => tx({ account: 'cash', cat: 'groceries', date, iqd: -iqd });
export const inc = (date: string, iqd: number) => tx({ account: 'cash', cat: 'rta', date, iqd });

export const A = aomBase([inc('2026-03-01', 30_000), inc('2026-03-11', 100_000), out('2026-03-21', 60_000), ...times(9, () => out('2026-03-30', 5_000))]);
export const withTransferAndRevaluation = (x: ReportInput): ReportInput => ({
  ...x,
  transactions: [
    ...x.transactions,
    ...transfer({ from: 'cash', to: 'card', date: '2026-03-25', iqd: 10_000 }),
    tx({ account: 'usd', cat: 'fx', date: '2026-03-26', iqd: 7_000, amount: 0, kind: 'revaluation' }),
    tx({ account: 'usd', cat: 'fx', date: '2026-03-27', iqd: -7_000, amount: 0, kind: 'revaluation' }),
  ],
});

