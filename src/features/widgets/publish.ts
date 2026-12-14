import type { Repository } from '../../data/repository';
import { today } from '../../data/serviceUtils';
import { computeBudget } from '../../domain/budget';
import type { Account, Assignment, Category, CategoryGroup, Subtransaction, Transaction } from '../../domain/types';
import { getSetting, type Db } from '../../data/sqliteRepository';
import { accountTotals } from '../accounts/balances';
import { setSnapshot } from '../../platform/widgets';
import { getLiveTarget, snapshotGeneration } from './liveTarget';
import { buildSnapshot } from './snapshot';
import { KEY_WIDGET_AMOUNTS } from './types';

/**
 * Builds the snapshot from the repository (same ledger and budget computation as Accounts and Plan)
 * and hands it to the widgets. Nothing is written if the widgets were cleared since `generation`
 * (default: now), so a caller that did other work first can pass the generation it started under.
 */
export async function publishSnapshot(
  repo: Repository,
  budgetId: string,
  db: Db | null,
  generation: number = snapshotGeneration(),
): Promise<void> {
  const [accounts, categories, groups, transactions, subtransactions, assignments, amounts] = await Promise.all([
    repo.list<Account>('accounts'),
    repo.list<Category>('categories'),
    repo.list<CategoryGroup>('category_groups'),
    repo.list<Transaction>('transactions'),
    repo.list<Subtransaction>('subtransactions'),
    repo.list<Assignment>('assignments'),
    db ? getSetting(db, KEY_WIDGET_AMOUNTS) : Promise.resolve(null),
  ]);
  const now = new Date();
  const month = today(now).slice(0, 7);
  const view = computeBudget({ accounts, categories, transactions, subtransactions, assignments }, month);
  const totals = accountTotals(transactions);
  const balances: Record<string, number> = {};
  for (const a of accounts) balances[a.id] = totals.get(a.id)?.balance ?? 0;
  if (generation !== snapshotGeneration()) return; // cleared (sign-out) while this was reading
  await setSnapshot(
    buildSnapshot({
      budgetId,
      seeded: categories.some((c) => c.systemKey === 'rta'),
      showAmounts: amounts !== '0',
      accounts,
      categories,
      groups,
      transactions,
      rtaIqd: view.readyToAssign,
      balances,
      now: now.toISOString(),
    }),
  );
}

/**
 * Publishes again through the mounted app's live target, for a change the repository does not see
 * (the "Show amounts on widgets" setting). A no-op when no budget is open or widgets are unavailable.
 */
export async function republishWidgets(): Promise<void> {
  const t = getLiveTarget();
  if (t) await publishSnapshot(t.repo, t.budgetId, t.db);
}
