import { uuidv7 } from 'uuidv7';
import type { CurrencyCode } from '../domain/currency';
import { defaultLook } from '../domain/categoryLooks';
import { toIqd } from '../domain/money';
import { ALWAYS_GROUPS, FEES_GROUP, MONEY_OWED_GROUP, SYSTEM_GROUP, STARTER_CATEGORIES, SYSTEM_CATEGORIES } from '../domain/starterCategories';
import { assertInt } from '../domain/transfers';
import type {
  Account,
  Budget,
  Category,
  CategoryGroup,
  Transaction,
} from '../domain/types';
import { bringCategoryBack, type CategoryBack, type CategoryDeleted, type CategoryDeletion, removeCategory } from './categoryDeletion';
import { removeReceiptsOf } from './receiptServices';
import type { Repository, UpsertInput } from './repository';
import { ACCOUNT_HAS_TRANSACTIONS, STARTING_BALANCE, canDeleteAccount, editable, isWritten, must, systemCategory, today } from './serviceUtils';

/** A budget is seeded once it has all of these. */
const SYSTEM_KEYS = SYSTEM_CATEGORIES.map((c) => c.systemKey);

export type CategoryInput = {
  /** Caller-chosen; generated when omitted. */
  id?: string;
  groupId: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  target?: Category['target'];
};
export type CategoryPatch = Partial<Pick<Category, 'groupId' | 'name' | 'icon' | 'color' | 'target' | 'hidden' | 'sort'>>;

export type CreateAccountInput = {
  /** Caller-chosen; generated when omitted. */
  id?: string;
  name: string;
  type: Account['type'];
  currency: CurrencyCode;
  /** Minor units. For type 'liability' this is the amount owed, entered as a positive number. */
  startingBalance: number;
};

/** Category, group, account and seeding services (spread into createServices). */
export function createCategoryServices(repo: Repository, rateFor: (c: CurrencyCode) => number) {
  async function nextSort(tx: Repository, table: 'categories' | 'category_groups' | 'accounts', where?: object) {
    const rows = await tx.list<{ sort: number }>(table, where as any);
    return rows.reduce((m, r) => Math.max(m, r.sort + 1), 0);
  }

  const cleanName = (name: string, what: string) => {
    const n = name.trim();
    if (!n) throw new Error(`${what} name is required`);
    return n;
  };

  /** Refuses a category name already used (case-insensitively) by another live category in the group. */
  async function assertFreeName(tx: Repository, groupId: string, name: string, selfId?: string) {
    const taken = (await tx.list<Category>('categories', { groupId })).some(
      (c) => c.id !== selfId && c.name.toLowerCase() === name.toLowerCase(),
    );
    if (!taken) return;
    const group = await must<CategoryGroup>(tx, 'category_groups', groupId, 'Category group');
    throw new Error(`A category with this name already exists in ${group.name}`);
  }

  async function updateCategory(id: string, patch: CategoryPatch): Promise<Category> {
    return repo.transaction(async (tx) => {
      const c = await must<Category>(tx, 'categories', id, 'Category');
      const next = { ...patch, ...(patch.name !== undefined ? { name: cleanName(patch.name, 'Category') } : {}) };
      if (next.name !== undefined || next.groupId !== undefined)
        await assertFreeName(tx, next.groupId ?? c.groupId, next.name ?? c.name, id);
      return tx.upsert<Category>('categories', { ...editable(c), ...next });
    });
  }

  /** Writes the starter groups/categories (always-created ones plus `selected`) that do not exist yet. */
  async function seedMissing(tx: Repository, selected: Set<string>, cats: Category[]): Promise<void> {
    const groups = await tx.list<CategoryGroup>('category_groups');
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    let groupSort = groups.reduce((m, g) => Math.max(m, g.sort + 1), 0);
    const newGroups: UpsertInput<CategoryGroup>[] = [];
    const newCats: UpsertInput<Category>[] = [];
    for (const g of STARTER_CATEGORIES) {
      const always = ALWAYS_GROUPS.has(g.group);
      const names = always ? g.categories : g.categories.filter((c) => selected.has(c));
      if (names.length === 0 && !always) continue;
      const syss = names.map((c) => SYSTEM_CATEGORIES.find((x) => x.name === c && x.group === g.group) ?? null);
      const group = groups.find((x) => same(x.name, g.group));
      let groupId = group?.id;
      if (!groupId) {
        groupId = uuidv7();
        // A group is hidden only when every category in it is a hidden system category (i.e. System).
        const hidden = syss.length > 0 && syss.every((x) => x?.hidden);
        newGroups.push({ id: groupId, name: g.group, sort: groupSort++, hidden });
      }
      names.forEach((n, i) => {
        const sys = syss[i];
        const look = defaultLook(n, g.group);
        const exists = sys
          ? cats.some((c) => c.systemKey === sys.systemKey)
          : cats.some((c) => c.groupId === groupId && same(c.name, n));
        if (exists) return;
        newCats.push({
          groupId: groupId!,
          name: n,
          sort: i,
          hidden: sys?.hidden ?? false,
          icon: look.icon,
          color: look.color,
          systemKey: sys?.systemKey ?? null,
          target: null,
        });
      });
    }
    // Groups first: categories point at them.
    if (newGroups.length) await tx.upsertMany<CategoryGroup>('category_groups', newGroups);
    if (newCats.length) await tx.upsertMany<Category>('categories', newCats);
  }

  return {
    async createGroup(name: string): Promise<CategoryGroup> {
      const clean = cleanName(name, 'Group');
      return repo.transaction(async (tx) =>
        tx.upsert<CategoryGroup>('category_groups', { name: clean, sort: await nextSort(tx, 'category_groups'), hidden: false }),
      );
    },

    async updateGroup(id: string, patch: { name?: string; hidden?: boolean }): Promise<CategoryGroup> {
      return repo.transaction(async (tx) => {
        const g = await must<CategoryGroup>(tx, 'category_groups', id, 'Category group');
        const name = patch.name !== undefined ? cleanName(patch.name, 'Group') : g.name;
        return tx.upsert<CategoryGroup>('category_groups', { ...editable(g), name, hidden: patch.hidden ?? g.hidden });
      });
    },

    /** Only an empty, user-made group can go; the built-in groups stay. `isUnsure`, web only: the server was gone before it could say. */
    async deleteGroup(id: string): Promise<{ undo: CategoryGroup; isUnsure: boolean }> {
      return repo.transaction(async (tx) => {
        const g = await must<CategoryGroup>(tx, 'category_groups', id, 'Category group');
        if ([SYSTEM_GROUP, MONEY_OWED_GROUP, FEES_GROUP].includes(g.name))
          throw new Error(`The ${g.name} group cannot be deleted`);
        if ((await tx.list<Category>('categories', { groupId: id })).length > 0)
          throw new Error("Move or delete this group's categories first");
        const isKnown = await isWritten(tx, () => tx.softDelete('category_groups', id), async () => (await tx.get('category_groups', id)) === null);
        return { undo: g, isUnsure: !isKnown };
      });
    },

    /** After an error it can be called again. */
    async undoGroupDeletion(group: CategoryGroup): Promise<void> {
      await repo.transaction(async (tx) => {
        if (!(await tx.get('category_groups', group.id))) await tx.upsert<CategoryGroup>('category_groups', editable(group));
      });
    },

    async createCategory(input: CategoryInput): Promise<Category> {
      const name = cleanName(input.name, 'Category');
      return repo.transaction(async (tx) => {
        const group = await must<CategoryGroup>(tx, 'category_groups', input.groupId, 'Category group');
        await assertFreeName(tx, input.groupId, name);
        const look = defaultLook(name, group.name);
        return tx.upsert<Category>('categories', {
          ...(input.id ? { id: input.id } : {}),
          groupId: input.groupId,
          name,
          sort: await nextSort(tx, 'categories', { groupId: input.groupId }),
          hidden: false,
          icon: input.icon ?? look.icon,
          color: input.color ?? look.color,
          systemKey: null,
          target: input.target ?? null,
        });
      });
    },

    updateCategory,

    hideCategory(id: string, hidden = true): Promise<Category> {
      return updateCategory(id, { hidden });
    },

    /** Sets sort = position in `ids`. */
    async reorder(table: 'categories' | 'category_groups' | 'accounts', ids: string[]): Promise<void> {
      await repo.transaction(async (tx) => {
        for (let i = 0; i < ids.length; i++) {
          const row = await must<Category | CategoryGroup | Account>(tx, table, ids[i], 'Row');
          await tx.upsert<typeof row>(table, { ...editable(row), sort: i } as UpsertInput<typeof row>);
        }
      });
    },

    /** `earlier`: what it returned when it `failed` (web). */
    deleteCategory(id: string, replacementId: string, earlier?: CategoryDeleted | null): Promise<CategoryDeleted> {
      return repo.transaction((tx) => removeCategory(tx, id, replacementId, earlier));
    },

    mergeCategories(sourceId: string, targetId: string, earlier?: CategoryDeleted | null): Promise<CategoryDeleted> {
      return repo.transaction((tx) => removeCategory(tx, sourceId, targetId, earlier));
    },

    /** Takes back one of the two above. */
    undoCategoryDeletion(deletion: CategoryDeletion): Promise<CategoryBack> {
      return repo.transaction((tx) => bringCategoryBack(tx, deletion));
    },

    /**
     * A non-zero starting balance becomes a cleared adjustment named "Starting balance": to Ready to
     * Assign, or for an "I owe" (liability) account, whose startingBalance is the amount owed (≥ 0),
     * a negative balance with no category (the account is off-budget, so it has no budget effect).
     */
    async createAccount(input: CreateAccountInput): Promise<Account> {
      assertInt(input.startingBalance, 'starting balance');
      const liability = input.type === 'liability';
      if (liability && input.startingBalance < 0) throw new Error('The amount you owe cannot be negative');
      const amount = liability && input.startingBalance !== 0 ? -input.startingBalance : input.startingBalance;
      return repo.transaction(async (tx) => {
        const rateMilli = amount !== 0 ? rateFor(input.currency) : 0;
        const account = await tx.upsert<Account>('accounts', {
          ...(input.id ? { id: input.id } : {}),
          name: input.name.trim(),
          type: input.type,
          currency: input.currency,
          closed: false,
          sort: await nextSort(tx, 'accounts'),
          icon: null,
        });
        if (amount !== 0) {
          const categoryId = liability ? null : (await systemCategory(tx, 'rta')).id;
          await tx.upsert<Transaction>('transactions', {
            accountId: account.id,
            date: today(),
            time: null,
            amount,
            amountIqd: toIqd(amount, input.currency, rateMilli),
            rateMilli,
            payeeId: null,
            categoryId,
            name: STARTING_BALANCE,
            kind: 'adjustment',
            transferPeerId: null,
            transferAccountId: null,
            cleared: 'cleared',
            approved: true,
            categorySource: 'manual',
            flag: null,
            scheduleId: null,
          });
        }
        return account;
      });
    },

    async closeAccount(id: string): Promise<Account> {
      return repo.transaction(async (tx) => {
        const a = await must<Account>(tx, 'accounts', id, 'Account');
        return tx.upsert<Account>('accounts', { ...editable(a), closed: true });
      });
    },

    async reopenAccount(id: string): Promise<Account> {
      return repo.transaction(async (tx) => {
        const a = await must<Account>(tx, 'accounts', id, 'Account');
        return tx.upsert<Account>('accounts', { ...editable(a), closed: false });
      });
    },

    async updateAccount(id: string, patch: { name?: string }): Promise<Account> {
      return repo.transaction(async (tx) => {
        const a = await must<Account>(tx, 'accounts', id, 'Account');
        const name = patch.name !== undefined ? cleanName(patch.name, 'Account') : a.name;
        return tx.upsert<Account>('accounts', { ...editable(a), name });
      });
    },

    /** Only an account whose sole transaction is its starting balance can go (that row goes with it). */
    async deleteAccount(id: string): Promise<void> {
      await repo.transaction(async (tx) => {
        await must<Account>(tx, 'accounts', id, 'Account');
        const txs = await tx.list<Transaction>('transactions', { accountId: id });
        if (!canDeleteAccount(txs)) throw new Error(ACCOUNT_HAS_TRANSACTIONS);
        for (const t of txs) await tx.softDelete('transactions', t.id);
        await tx.softDelete('accounts', id);
        await removeReceiptsOf(tx, txs.map((t) => t.id));
      });
    },

    /**
     * Creates the budget, the selected starter categories, and the always-created groups (Money
     * owed, System, Fees & charges). Idempotent per item, so a run that failed part-way (web writes
     * are not atomic) can simply run again: existing groups (by name) and categories (by system key,
     * else by name within the group) are reused and only the missing ones are written, one write
     * per table. Refuses only a budget that already has all three system categories.
     */
    async seedBudget(name: string, selectedStarter: string[]): Promise<Budget> {
      const selected = new Set(selectedStarter);
      const known = new Set(STARTER_CATEGORIES.filter((g) => !ALWAYS_GROUPS.has(g.group)).flatMap((g) => g.categories));
      for (const n of selected) if (!known.has(n)) throw new Error(`Unknown starter category "${n}"`);
      return repo.transaction(async (tx) => {
        const cats = await tx.list<Category>('categories');
        if (SYSTEM_KEYS.every((k) => cats.some((c) => c.systemKey === k))) throw new Error('Budget is already seeded');
        const budget = await tx.upsert<Budget>('budgets', { name: name.trim(), baseCurrency: 'IQD' });
        await seedMissing(tx, selected, cats);
        return budget;
      });
    },

    /**
     * Gives every live category with a null icon or colour its default look, leaving user-chosen
     * values alone. Rows are read at call time and written in one upsertMany (a single statement on
     * the web, so no per-row read-then-write window). On a synced device it must run only after a
     * sync has pulled (see backfillLooksAfterFirstSync). Returns the number of rows written.
     */
    async fillMissingLooks(): Promise<number> {
      return repo.transaction(async (tx) => {
        const groups = await tx.list<CategoryGroup>('category_groups');
        const groupName = new Map(groups.map((g) => [g.id, g.name]));
        const rows: UpsertInput<Category>[] = [];
        for (const c of await tx.list<Category>('categories')) {
          if (c.icon && c.color) continue;
          const look = defaultLook(c.name, groupName.get(c.groupId) ?? null);
          rows.push({ ...editable(c), icon: c.icon ?? look.icon, color: c.color ?? look.color });
        }
        if (rows.length) await tx.upsertMany<Category>('categories', rows);
        return rows.length;
      });
    },

    /**
     * Repair for a budget seeded only part-way (it has Ready to Assign but is missing Rate change
     * or Bank fees): creates the missing always-created groups and categories. True if it wrote.
     */
    async repairSystemCategories(): Promise<boolean> {
      return repo.transaction(async (tx) => {
        const cats = await tx.list<Category>('categories');
        const has = (k: string) => cats.some((c) => c.systemKey === k);
        if (!has('rta') || SYSTEM_KEYS.every(has)) return false;
        await seedMissing(tx, new Set(), cats);
        return true;
      });
    },
  };
}
