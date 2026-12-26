import type { CurrencyCode } from '../domain/currency';
import { adjustmentId, buildImportPlan, rowId, type ImportMapping } from '../domain/importPlan';
import type { MlFile } from '../domain/moneyLover';
import { normaliseText } from '../domain/search';
import type { Account, Category, CategoryGroup, Payee, Transaction } from '../domain/types';
import type { CategoryInput, CreateAccountInput } from './categoryServices';
import type { Repository } from './repository';
import { systemCategory } from './serviceUtils';

export type ImportResult = { imported: number; alreadyImported: number; bad: number; adjustments: number };

export type ImportDeps = {
  rateFor: (c: CurrencyCode) => number;
  createGroup: (name: string) => Promise<CategoryGroup>;
  createCategory: (input: CategoryInput) => Promise<Category>;
  createAccount: (input: CreateAccountInput) => Promise<Account>;
};

export const IMPORTED_GROUP = 'Imported';
/** Rows per upsertMany (spec Ruling 36). */
export const IMPORT_CHUNK = 500;

/** 20000 → `20,000`, without Intl. */
const count = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const lower = (s: string) => s.trim().toLowerCase();

/**
 * End (exclusive) of the chunk starting at `start`: `size` rows, plus one when the chunk would
 * otherwise end between the two legs of a transfer. On the web a chunk is one transaction, so a
 * pair is then always written together.
 */
export function chunkEnd(rows: Pick<Transaction, 'id' | 'transferPeerId'>[], start: number, size: number): number {
  const end = Math.min(start + size, rows.length);
  return end < rows.length && rows[end - 1].transferPeerId !== null && rows[end - 1].transferPeerId === rows[end].id
    ? end + 1
    : end;
}

/** Money Lover import (spec Rulings 34–36); spread into createServices. */
export function createImportServices(repo: Repository, deps: ImportDeps) {
  /** The Imported group, the new categories, and Money Lover category name → category id (Decision 7). */
  async function setupCategories(mapping: ImportMapping): Promise<Record<string, string | null>> {
    const categories = await repo.list<Category>('categories');
    const byName: Record<string, string | null> = {};
    let group: CategoryGroup | undefined;
    for (const [name, target] of Object.entries(mapping.categories)) {
      if (target.kind === 'existing') {
        if (!categories.some((c) => c.id === target.categoryId)) throw new Error(`Category for "${name}" not found`);
        byName[name] = target.categoryId;
        continue;
      }
      group ??=
        (await repo.list<CategoryGroup>('category_groups')).find((g) => lower(g.name) === lower(IMPORTED_GROUP)) ??
        (await deps.createGroup(IMPORTED_GROUP));
      const groupId = group.id;
      let category = categories.find((c) => c.groupId === groupId && lower(c.name) === lower(target.name));
      if (!category) {
        category = await deps.createCategory({ groupId, name: target.name });
        categories.push(category);
      }
      byName[name] = category.id;
    }
    return byName;
  }

  /** Wallet → account id; new accounts are reused by name and currency on a re-run (Decision 7). */
  async function setupAccounts(file: MlFile, mapping: ImportMapping) {
    const accounts = await repo.list<Account>('accounts');
    const accountIdByWallet: Record<string, string> = {};
    const newAccountIds = new Set<string>();
    for (const w of file.wallets) {
      const target = mapping.wallets[w.name];
      if (!target) throw new Error(`Wallet "${w.name}" has no account`);
      if (target.kind === 'existing') {
        if (!accounts.some((a) => a.id === target.accountId)) throw new Error(`Account for "${w.name}" not found`);
        accountIdByWallet[w.name] = target.accountId;
        continue;
      }
      const name = normaliseText(target.name);
      let account = accounts.find((a) => !a.closed && a.currency === target.currency && normaliseText(a.name) === name);
      if (!account) {
        account = await deps.createAccount({ name: target.name, type: target.type, currency: target.currency, startingBalance: 0 });
        accounts.push(account);
        newAccountIds.add(account.id);
      }
      accountIdByWallet[w.name] = account.id;
    }
    return { accounts, accountIdByWallet, newAccountIds };
  }

  /** Payee text → id: found by case-insensitive name, the missing ones created in one write. */
  async function setupPayees(file: MlFile): Promise<Record<string, string>> {
    const known = new Map((await repo.list<Payee>('payees')).map((p) => [lower(p.name), p.id]));
    const missing = new Map<string, string>();
    for (const r of file.rows) if (r.payee && !known.has(lower(r.payee))) missing.set(lower(r.payee), r.payee.trim());
    const created = await repo.upsertMany<Payee>(
      'payees',
      [...missing.values()].map((name) => ({ name, defaultCategoryId: null })),
    );
    for (const p of created) known.set(lower(p.name), p.id);
    const byName: Record<string, string> = {};
    for (const r of file.rows) if (r.payee) byName[r.payee] = known.get(lower(r.payee))!;
    return byName;
  }

  return {
    /**
     * Writes the file's rows that are not stored yet, in chunks: inside one transaction on SQLite and
     * in memory; on the web each chunk is one, or a long file would take longer than the server allows.
     * Any write failure throws `Import stopped after …` with the number of rows actually stored (0 after a rolled-back transaction).
     */
    async runImport(
      file: MlFile,
      mapping: ImportMapping,
      opts: { chunkSize?: number; onProgress?: (written: number, total: number) => void } = {},
    ): Promise<ImportResult> {
      const chunkSize = opts.chunkSize ?? IMPORT_CHUNK;
      // A missing rate throws the rate getter's own message (`No exchange rate for USD. …`).
      for (const w of file.wallets) deps.rateFor(w.currency);

      const categoryIdByName = await setupCategories(mapping);
      const { accounts, accountIdByWallet, newAccountIds } = await setupAccounts(file, mapping);
      const payeeIdByName = await setupPayees(file);
      const rta = await systemCategory(repo, 'rta');
      const fees = await systemCategory(repo, 'bank_fees');
      const transactions = await repo.list<Transaction>('transactions');

      const budgetId = rta.budgetId;
      const ids = [
        ...[...new Set(Object.values(accountIdByWallet))].map((a) => adjustmentId(budgetId, a, file.digest)),
        ...file.rows.map((r) => rowId(budgetId, r.key)),
      ];
      const existing = await repo.existingIds('transactions', ids, { butUndone: true });
      const plan = buildImportPlan({
        budgetId,
        file,
        accounts,
        accountIdByWallet,
        categoryIdByName,
        payeeIdByName,
        rtaId: rta.id,
        feeCategoryId: fees.id,
        rateFor: deps.rateFor,
        existing,
        transactions,
        keepBalances: mapping.keepBalances,
        newAccountIds,
      });

      const total = plan.rows.length;
      let written = 0;
      let attempted = 0;
      if (total > 0) {
        try {
          const write = async (to: Repository) => {
            while (written < total) {
              attempted = chunkEnd(plan.rows, written, chunkSize);
              await to.upsertMany<Transaction>('transactions', plan.rows.slice(written, attempted));
              written = attempted;
              opts.onProgress?.(written, total);
            }
          };
          await (repo.isTimed ? write(repo) : repo.transaction(write));
        } catch (e) {
          // Count what is really stored (none of these rows was before this run): nothing after a
          // rollback, the finished chunks on the web.
          let done = written;
          try {
            done = (await repo.existingIds('transactions', plan.rows.slice(0, attempted).map((r) => r.id), { butUndone: true })).size;
          } catch {
            /* keep the chunk count */
          }
          throw Object.assign(
            new Error(
              `Import stopped after ${count(done)} of ${count(total)} rows. Run the import again with the same file to finish — nothing will be duplicated.`,
            ),
            { cause: e },
          );
        }
      }
      return { imported: plan.imported, alreadyImported: plan.alreadyImported, bad: file.bad.length, adjustments: plan.adjustments };
    },
  };
}
