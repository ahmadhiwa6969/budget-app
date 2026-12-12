import type { CurrencyCode } from '../domain/currency';
import { effectiveRate } from '../domain/rates';
import { computeRevaluation } from '../domain/revaluation';
import { reconcile } from '../domain/reconcile';
import { balanceAdjustment } from '../domain/setBalance';
import { assertDate, assertInt, assertRate } from '../domain/transfers';
import type { Account, Category, RateEntry, Transaction } from '../domain/types';
import { fetchLiveRates } from '../platform/fx';
import type { Repository } from './repository';
import { editable, must, systemCategory, today } from './serviceUtils';

const HOUR = 3600_000;

/** Recompute today's revaluation rows for every foreign currency in use (caller supplies a transaction). */
async function revalue(tx: Repository, now: Date): Promise<void> {
  const date = today(now);
  const accounts = await tx.list<Account>('accounts');
  const transactions = await tx.list<Transaction>('transactions');
  const entries = await tx.list<RateEntry>('rates');
  const fx = await systemCategory(tx, 'fx_rate_change');
  const existing = transactions.filter((t) => t.kind === 'revaluation' && t.date === date);
  const rows = computeRevaluation(accounts, transactions, (c) => effectiveRate(c, entries), date, existing, fx.id);
  for (const r of rows) {
    if (r.id && r.amountIqd === 0) await tx.softDelete('transactions', r.id);
    else await tx.upsert<Transaction>('transactions', r);
  }
}

export function createRateServices(repo: Repository) {
  return {
    async refreshRates(opts?: { now?: Date; fetchFn?: typeof fetch }): Promise<void> {
      const now = opts?.now ?? new Date();
      const entries = await repo.list<RateEntry>('rates');
      const newest = entries.filter((e) => e.source === 'live').reduce((m, e) => (e.effectiveAt > m ? e.effectiveAt : m), '');
      const age = now.getTime() - new Date(newest).getTime();
      const fresh = newest !== '' && age >= 0 && age < HOUR;
      const fetched = fresh ? {} : await fetchLiveRates(opts?.fetchFn);
      await repo.transaction(async (tx) => {
        for (const [currency, rateMilli] of Object.entries(fetched) as [CurrencyCode, number][]) {
          const prev = entries.find((e) => e.source === 'live' && e.currency === currency);
          await tx.upsert<RateEntry>('rates', {
            ...(prev ? editable(prev) : { cleared: false }),
            currency,
            rateMilli,
            source: 'live',
            effectiveAt: now.toISOString(),
            cleared: false,
          });
        }
        await revalue(tx, now);
      });
    },

    async setManualRate(currency: CurrencyCode, rateMilli: number, now: Date = new Date()): Promise<void> {
      if (currency === 'IQD') throw new Error('IQD always uses rate 1000');
      assertRate(rateMilli);
      await repo.transaction(async (tx) => {
        await tx.upsert<RateEntry>('rates', {
          currency,
          rateMilli,
          source: 'manual',
          effectiveAt: now.toISOString(),
          cleared: false,
        });
        await revalue(tx, now);
      });
    },

    async clearManualRate(currency: CurrencyCode, now: Date = new Date()): Promise<void> {
      await repo.transaction(async (tx) => {
        const manual = await tx.list<RateEntry>('rates', { currency, source: 'manual' });
        for (const e of manual) if (!e.cleared) await tx.upsert<RateEntry>('rates', { ...editable(e), cleared: true });
        await revalue(tx, now);
      });
    },

    /** Adjusts the cleared balance to `actualBalanceMinor` and locks all cleared rows as reconciled. */
    async reconcileAccount(accountId: string, actualBalanceMinor: number, date: string): Promise<Transaction | null> {
      assertDate(date);
      assertInt(actualBalanceMinor, 'actual balance');
      return repo.transaction(async (tx) => {
        const account = await must<Account>(tx, 'accounts', accountId, 'Account');
        const rta = await systemCategory(tx, 'rta');
        const rate =
          account.currency === 'IQD' ? 1000 : effectiveRate(account.currency, await tx.list<RateEntry>('rates'));
        if (rate === null) throw new Error(`No exchange rate for ${account.currency}`);
        const txs = await tx.list<Transaction>('transactions', { accountId });
        const { adjustment, toReconcile } = reconcile(account, txs, actualBalanceMinor, date, rate, rta.id);
        for (const id of toReconcile) {
          const t = txs.find((x) => x.id === id)!;
          await tx.upsert<Transaction>('transactions', { ...editable(t), cleared: 'reconciled' });
        }
        return adjustment ? tx.upsert<Transaction>('transactions', adjustment) : null;
      });
    },

    /**
     * Writes one adjustment that makes the account's balance exactly `actualMinor`. The difference goes to
     * `categoryId` (null: Ready to Assign); an "I owe" account never has a category. Other rows are untouched.
     */
    async setBalance(accountId: string, actualMinor: number, categoryId: string | null, date: string): Promise<Transaction | null> {
      assertDate(date);
      assertInt(actualMinor, 'balance');
      return repo.transaction(async (tx) => {
        const account = await must<Account>(tx, 'accounts', accountId, 'Account');
        let target: string | null = null;
        if (account.type !== 'liability') {
          if (categoryId === null) target = (await systemCategory(tx, 'rta')).id;
          else {
            const c = await tx.get<Category>('categories', categoryId);
            if (!c || c.deleted) throw new Error('Category not found');
            target = c.id;
          }
        }
        const rate =
          account.currency === 'IQD' ? 1000 : effectiveRate(account.currency, await tx.list<RateEntry>('rates'));
        if (rate === null) throw new Error(`No exchange rate for ${account.currency}`);
        const txs = await tx.list<Transaction>('transactions', { accountId });
        const adjustment = balanceAdjustment(account, txs, actualMinor, date, rate, target);
        return adjustment ? tx.upsert<Transaction>('transactions', adjustment) : null;
      });
    },
  };
}
