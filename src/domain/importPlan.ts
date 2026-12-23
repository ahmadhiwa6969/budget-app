/**
 * Pure Money Lover import planner (spec Rulings 28–35): the default mapping for a parsed file, and
 * every row to write — deterministic ids, paired transfers, IQD values and the balance adjustments.
 * The import service does the I/O around it (setup, existing ids, chunked writes).
 */
import type { UpsertInput } from '../data/repository';
import { categoryName } from './budget';
import type { CurrencyCode } from './currency';
import { toIqd } from './money';
import { IMPORT_NAMESPACE, pairTransfers, type MlFile, type MlRow } from './moneyLover';
import { normaliseText } from './search';
import { buildTransfer } from './transfers';
import type { Account, Category, Transaction } from './types';
import { uuidv5 } from './uuid5';

export type WalletTarget =
  | { kind: 'existing'; accountId: string }
  | { kind: 'new'; name: string; type: 'cash' | 'wallet'; currency: CurrencyCode };
export type CategoryTarget = { kind: 'existing'; categoryId: string } | { kind: 'new'; name: string };
export type ImportMapping = {
  wallets: Record<string, WalletTarget>;
  categories: Record<string, CategoryTarget>;
  keepBalances: boolean;
};

export const ADJUSTMENT_NAME = 'Balance adjustment before import';

/** Id of an imported row (Ruling 29): the budget id is in it because ids are global keys on Supabase. */
export const rowId = (budgetId: string, key: string): string => uuidv5('ml|' + budgetId + '|' + key, IMPORT_NAMESPACE);

/** Id of the balance adjustment one file adds to one account (Ruling 35). */
export const adjustmentId = (budgetId: string, accountId: string, digest: string): string =>
  uuidv5('ml-adj|' + budgetId + '|' + accountId + '|' + digest, IMPORT_NAMESPACE);

/** Type of a new account for a wallet (Decision 11). */
export const newAccountType = (wallet: string): 'cash' | 'wallet' => {
  const n = normaliseText(wallet);
  return n.includes('cash') || n.includes('نقد') ? 'cash' : 'wallet';
};

/**
 * Wallets map to an open account of the same currency with the same normalised name, else a new
 * account. Categories map to a live category by normalised name (Ready to Assign as `ready to
 * assign`); an unmatched income-only category goes to Ready to Assign, any other to a new one.
 */
export function suggestMapping(file: MlFile, accounts: Account[], categories: Category[]): ImportMapping {
  const wallets: Record<string, WalletTarget> = {};
  for (const w of file.wallets) {
    const name = normaliseText(w.name);
    const match = accounts.find((a) => !a.deleted && !a.closed && a.currency === w.currency && normaliseText(a.name) === name);
    wallets[w.name] = match
      ? { kind: 'existing', accountId: match.id }
      : { kind: 'new', name: w.name, type: newAccountType(w.name), currency: w.currency };
  }
  const usable = categories.filter((c) => !c.deleted && c.systemKey !== 'fx_rate_change');
  const rta = usable.find((c) => c.systemKey === 'rta');
  const mapped: Record<string, CategoryTarget> = {};
  for (const c of file.categories) {
    const name = normaliseText(c.name);
    const match = usable.find((k) => normaliseText(categoryName(k)) === name);
    if (match) mapped[c.name] = { kind: 'existing', categoryId: match.id };
    else if (c.incomeOnly && rta) mapped[c.name] = { kind: 'existing', categoryId: rta.id };
    else mapped[c.name] = { kind: 'new', name: c.name };
  }
  return { wallets, categories: mapped, keepBalances: true };
}

export type PlanInput = {
  budgetId: string;
  file: MlFile;
  /** Every target account (new ones included, already created). */
  accounts: Account[];
  accountIdByWallet: Record<string, string>;
  /** Money Lover category name → category id; null or absent means no category. */
  categoryIdByName: Record<string, string | null>;
  /** Payee text as in the file → payee id. */
  payeeIdByName: Record<string, string>;
  rtaId: string;
  feeCategoryId: string;
  rateFor: (c: CurrencyCode) => number;
  /** Ids of the file's rows and adjustments that are already stored, live or soft-deleted, without what a restore undid. */
  existing: Set<string>;
  /**
   * The budget's transactions. Live ones decide which accounts have other data, and whether a stored
   * transfer leg is one whose missing peer may be written (only a live transfer pointing at it).
   */
  transactions: (Pick<Transaction, 'id' | 'accountId' | 'kind' | 'deleted'> & Partial<Pick<Transaction, 'transferPeerId'>>)[];
  keepBalances: boolean;
  /** Accounts this import created: they get no adjustment. */
  newAccountIds: Set<string>;
};

export type PlannedRow = UpsertInput<Transaction> & { id: string };
export type ImportPlan = {
  /**
   * Adjustment rows first, then the imported rows in file order, except that the two legs of a
   * transfer sit together (out, then in) at the first leg's position.
   */
  rows: PlannedRow[];
  imported: number;
  alreadyImported: number;
  adjustments: number;
};

/** The day before `date` (YYYY-MM-DD). */
function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

const HISTORY = { approved: true, cleared: 'cleared' as const, categorySource: 'manual' as const, flag: null, scheduleId: null };

export function buildImportPlan(p: PlanInput): ImportPlan {
  const { budgetId, file } = p;
  const accountById = new Map(p.accounts.map((a) => [a.id, a]));
  const accountOf = (r: MlRow): Account => {
    const id = p.accountIdByWallet[r.wallet];
    const a = id === undefined ? undefined : accountById.get(id);
    if (!a) throw new Error(`Wallet "${r.wallet}" has no account`);
    if (a.currency !== r.currency) throw new Error(`Wallet "${r.wallet}" (${r.currency}) cannot go into a ${a.currency} account`);
    return a;
  };
  const idOf = new Map(file.rows.map((r) => [r, rowId(budgetId, r.key)]));

  // Pairs whose two wallets land in the same account are not transfers (C5): both legs import plain.
  const peerOf = new Map<MlRow, { out: MlRow; in: MlRow }>();
  for (const pair of pairTransfers(file.rows).pairs) {
    if (accountOf(pair.out).id === accountOf(pair.in).id) continue;
    peerOf.set(pair.out, pair);
    peerOf.set(pair.in, pair);
  }

  const stored = new Map(p.transactions.map((t) => [t.id, t]));
  /** True when the row `id` is stored as a live transfer whose peer is `peerId`. */
  const liveTransferTo = (id: string, peerId: string) => {
    const t = stored.get(id);
    return !!t && !t.deleted && t.kind === 'transfer' && t.transferPeerId === peerId;
  };

  /** A row imported on its own: no transfer, and no category for an I owe account or a transfer row. */
  const plainRow = (r: MlRow): PlannedRow => {
    const account = accountOf(r);
    const rateMilli = p.rateFor(account.currency);
    const categoryId = account.type === 'liability' || r.transfer !== null ? null : (p.categoryIdByName[r.category] ?? null);
    return {
      id: idOf.get(r)!,
      accountId: account.id,
      date: r.date,
      time: null,
      amount: r.amount,
      amountIqd: toIqd(r.amount, account.currency, rateMilli),
      rateMilli,
      payeeId: r.payee ? (p.payeeIdByName[r.payee] ?? null) : null,
      categoryId,
      name: r.note || null,
      kind: 'normal',
      transferPeerId: null,
      transferAccountId: null,
      ...HISTORY,
    };
  };

  const planned: PlannedRow[] = [];
  let alreadyImported = 0;
  const done = new Set<{ out: MlRow; in: MlRow }>();
  for (const r of file.rows) {
    const id = idOf.get(r)!;
    const pair = peerOf.get(r);
    if (pair) {
      // Both legs at the first leg's position, out then in, so they stay adjacent (the writer never
      // splits adjacent legs across chunks). A leg already stored is skipped.
      if (done.has(pair)) continue;
      done.add(pair);
      const outId = idOf.get(pair.out)!;
      const inId = idOf.get(pair.in)!;
      const outStored = p.existing.has(outId);
      const inStored = p.existing.has(inId);
      if (outStored && inStored) {
        alreadyImported += 2;
        continue;
      }
      if (outStored !== inStored) {
        // One leg is stored. Only when it is a live transfer pointing at the missing leg (an
        // interrupted import) is the missing leg written as its peer, so the transfer heals. A stored
        // plain row (an earlier export had this leg unpaired), a deleted leg, or a leg pointing
        // elsewhere would leave a half-transfer: the missing leg imports as a plain row instead.
        const [storedId, missing, missingId] = outStored ? [outId, pair.in, inId] : [inId, pair.out, outId];
        alreadyImported++;
        if (!liveTransferTo(storedId, missingId)) {
          planned.push(plainRow(missing));
          continue;
        }
      }
      const from = accountOf(pair.out);
      const legs = buildTransfer({
        id: outId,
        peerId: inId,
        from,
        to: accountOf(pair.in),
        amount: Math.abs(pair.out.amount),
        feeCategoryId: p.feeCategoryId,
        date: pair.out.date,
        name: pair.out.note || null,
        rateMilliFrom: p.rateFor(from.currency),
        categoryId: null,
      });
      for (const { budgetId: _b, updatedAt: _u, deleted: _d, ...leg } of legs) {
        if (!p.existing.has(leg.id)) planned.push({ ...leg, ...HISTORY });
      }
      continue;
    }
    if (p.existing.has(id)) {
      alreadyImported++;
      continue;
    }
    planned.push(plainRow(r));
  }
  const adjustments = p.keepBalances ? adjustmentRows(p, planned, accountById, new Set(idOf.values())) : [];
  return { rows: [...adjustments, ...planned], imported: planned.length, alreadyImported, adjustments: adjustments.length };
}

/**
 * One "Balance adjustment before import" per target account that has other live data (Decision 8),
 * was not created by this import, gets new rows, and has no adjustment from this file yet.
 */
function adjustmentRows(p: PlanInput, planned: PlannedRow[], accountById: Map<string, Account>, fileIds: Set<string>): PlannedRow[] {
  const withOtherData = new Set(
    p.transactions.filter((t) => !t.deleted && t.kind !== 'revaluation' && !fileIds.has(t.id)).map((t) => t.accountId),
  );
  const byAccount = new Map<string, { amount: number; iqd: number; first: string }>();
  for (const r of planned) {
    const s = byAccount.get(r.accountId) ?? { amount: 0, iqd: 0, first: r.date };
    s.amount += r.amount;
    s.iqd += r.amountIqd;
    if (r.date < s.first) s.first = r.date;
    byAccount.set(r.accountId, s);
  }
  const out: PlannedRow[] = [];
  for (const [accountId, s] of byAccount) {
    const id = adjustmentId(p.budgetId, accountId, p.file.digest);
    if (p.newAccountIds.has(accountId) || !withOtherData.has(accountId) || p.existing.has(id) || (s.amount === 0 && s.iqd === 0)) continue;
    const account = accountById.get(accountId)!;
    out.push({
      id,
      accountId,
      date: dayBefore(s.first),
      time: null,
      amount: 0 - s.amount,
      // −Σ of the rows' own IQD values: the account's balance is unchanged, and Ready to Assign moves by
      // the imported categorised activity (the adjustment's Ready to Assign line offsets the rows' net).
      amountIqd: 0 - s.iqd,
      rateMilli: p.rateFor(account.currency),
      payeeId: null,
      categoryId: account.type === 'liability' ? null : p.rtaId,
      name: ADJUSTMENT_NAME,
      kind: 'adjustment',
      transferPeerId: null,
      transferAccountId: null,
      ...HISTORY,
    });
  }
  return out;
}
