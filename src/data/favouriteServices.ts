import { uuidv7 } from 'uuidv7';
import { budgetSettingId } from '../domain/budgetSettings';
import {
  type Favourite,
  FAVOURITE_LIMIT,
  FAVOURITE_LIMIT_REACHED,
  FAVOURITE_PREFIX,
  favouriteValue,
  isFavouriteAmount,
  parseFavourites,
} from '../domain/favourites';
import type { Account, BudgetSetting } from '../domain/types';
import type { Repository, UpsertInput } from './repository';
import { must, systemCategory } from './serviceUtils';

export type FavouriteInput = Omit<Favourite, 'id' | 'sort'>;
/** Omitted (or undefined) fields stay as they are. */
export type FavouritePatch = Partial<Omit<FavouriteInput, 'mode'>>;

/** The favourites and their rows, read in the caller's transaction so that a write never rests on an older read. */
async function readFavourites(tx: Repository) {
  const rows = await tx.list<BudgetSetting>('budget_settings');
  const favourites = parseFavourites(rows);
  return {
    favourites,
    /** A live, readable favourite: the only rows that may be written. */
    find(id: string): Favourite {
      const f = favourites.find((x) => x.id === id);
      if (!f) throw new Error('Favourite not found');
      return f;
    },
    /** The changed favourite as the input that replaces its row. */
    rowOf: (f: Favourite): UpsertInput<BudgetSetting> => ({
      id: f.id,
      key: rows.find((r) => r.id === f.id)!.key,
      value: favouriteValue(f),
    }),
  };
}

/** Name and memo as stored; throws on what parseFavourites would not read back. */
function checked<T extends Omit<Favourite, 'id'>>(f: T): T {
  const name = f.name.trim();
  if (!name) throw new Error('Enter a name');
  if (!isFavouriteAmount(f.amount)) throw new Error('Invalid amount');
  return { ...f, name, memo: f.memo?.trim() || null };
}

export function createFavouriteServices(repo: Repository) {
  return {
    /**
     * Adds a favourite, last in its mode. Throws FAVOURITE_LIMIT_REACHED when there are 30 already. With the same `newId` again it is
     * the same favourite: on the web a try whose answer was lost can have added it.
     */
    saveFavourite(input: FavouriteInput, newId: string = uuidv7()): Promise<Favourite> {
      return repo.transaction(async (tx) => {
        const { budgetId } = await systemCategory(tx, 'rta');
        const key = FAVOURITE_PREFIX + newId;
        const id = budgetSettingId(budgetId, key);
        const favourites = (await readFavourites(tx)).favourites.filter((f) => f.id !== id);
        if (favourites.length >= FAVOURITE_LIMIT) throw new Error(FAVOURITE_LIMIT_REACHED);
        const sort = favourites.reduce((next, f) => (f.mode === input.mode ? Math.max(next, f.sort + 1) : next), 0);
        const value = favouriteValue(checked({ ...input, sort: Math.min(sort, Number.MAX_SAFE_INTEGER) }));
        await must<Account>(tx, 'accounts', input.accountId, 'Account');
        const row = await tx.upsert<BudgetSetting>('budget_settings', { id, key, value });
        return parseFavourites([row])[0];
      });
    },

    /**
     * Changes what the patch gives. A new account in another currency (or in place of one that is gone) clears the
     * amount, unless the patch gives one: a number is never reinterpreted.
     */
    updateFavourite(id: string, patch: FavouritePatch): Promise<Favourite> {
      const changes = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as FavouritePatch;
      return repo.transaction(async (tx) => {
        const { find, rowOf } = await readFavourites(tx);
        const old = find(id);
        const next = checked({ ...old, ...changes, id: old.id, mode: old.mode, sort: old.sort });
        if (next.accountId !== old.accountId) {
          const account = await must<Account>(tx, 'accounts', next.accountId, 'Account');
          // From the list: the stored id is outside data, and Postgres refuses to look up one that is not a uuid.
          const before = (await tx.list<Account>('accounts')).find((a) => a.id === old.accountId);
          if (changes.amount === undefined && before?.currency !== account.currency) next.amount = null;
        }
        return parseFavourites([await tx.upsert<BudgetSetting>('budget_settings', rowOf(next))])[0];
      });
    },

    async deleteFavourite(id: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const { find } = await readFavourites(tx);
        await tx.softDelete('budget_settings', find(id).id);
      });
    },

    /** Swaps the favourite with its visible neighbour in the same mode; at the end nothing changes. */
    async moveFavourite(id: string, direction: 'up' | 'down'): Promise<void> {
      await repo.transaction(async (tx) => {
        const { favourites, find, rowOf } = await readFavourites(tx);
        const { mode } = find(id);
        const order = favourites.filter((f) => f.mode === mode);
        const from = order.findIndex((f) => f.id === id);
        const to = direction === 'up' ? from - 1 : from + 1;
        if (to < 0 || to >= order.length) return;
        // The places keep their sort values, so only the two that swap are written. Equal values (two devices each
        // added one) would leave the order to the names, so then the mode is numbered afresh.
        const sorts = order.map((f) => f.sort);
        const places = sorts.some((s, i) => i > 0 && s === sorts[i - 1]) ? sorts.map((_, i) => i) : sorts;
        [order[from], order[to]] = [order[to], order[from]];
        const moved = order.map((f, i) => ({ ...f, sort: places[i] })).filter((f, i) => f.sort !== order[i].sort);
        await tx.upsertMany<BudgetSetting>('budget_settings', moved.map(rowOf));
      });
    },
  };
}
