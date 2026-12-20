import { useCallback, useEffect, useRef, useState } from 'react';
import { DATE_PRESETS, EMPTY_FILTERS, type SearchFilters, type TxType } from '../../domain/search';
import type { Account, Category, CategoryGroup } from '../../domain/types';
import { useTipStore } from '../../ui/components';
import { useRows } from '../shared/useRows';

export const SEARCH_FILTERS_KEY = 'search.filters';

type LiveIds = { accountIds: Set<string>; categoryIds: Set<string>; groupIds: Set<string> };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TYPES: TxType[] = ['expense', 'income', 'transfer'];
const isDate = (v: unknown): v is string => typeof v === 'string' && ISO_DATE.test(v);

/**
 * Remembered filters from the device store, checked field by field: anything unknown, malformed or
 * pointing at an account, category or group that no longer exists falls back to `EMPTY_FILTERS`.
 * The payee is never remembered.
 */
export function sanitizeFilters(raw: unknown, live: LiveIds): SearchFilters {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return EMPTY_FILTERS;
  const r = raw as Record<string, unknown>;
  const out: SearchFilters = { ...EMPTY_FILTERS };

  const preset = DATE_PRESETS.find((p) => p.key === r.date)?.key;
  if (preset === 'custom') {
    if (isDate(r.from) && isDate(r.to)) Object.assign(out, { date: 'custom', from: r.from, to: r.to });
  } else if (preset) out.date = preset;

  if (Array.isArray(r.accountIds))
    out.accountIds = [...new Set(r.accountIds.filter((id): id is string => typeof id === 'string' && live.accountIds.has(id)))];

  const c = r.category as { kind?: unknown; id?: unknown } | null | undefined;
  if (c && typeof c === 'object' && typeof c.id === 'string') {
    if (c.kind === 'category' && live.categoryIds.has(c.id)) out.category = { kind: 'category', id: c.id };
    if (c.kind === 'group' && live.groupIds.has(c.id)) out.category = { kind: 'group', id: c.id };
  }

  if (TYPES.includes(r.type as TxType)) out.type = r.type as TxType;
  if (r.needsApproval === true) out.needsApproval = true;
  return out;
}

const parse = (raw: string | null): unknown => {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const liveIds = <T extends { id: string; deleted: boolean }>(rows: T[]) => new Set(rows.filter((r) => !r.deleted).map((r) => r.id));

/**
 * Search filters, remembered on this device under `search.filters`. When `initial` carries overrides
 * (route params from Reports), they apply to this visit only, on top of empty filters, and nothing is
 * saved until the user changes a filter. Saving always leaves the payee out.
 */
export function useSearchFilters(initial?: Partial<SearchFilters>): {
  filters: SearchFilters;
  setFilters: (f: SearchFilters) => void;
  loaded: boolean;
} {
  const store = useTipStore();
  const accounts = useRows<Account>('accounts');
  const categories = useRows<Category>('categories');
  const groups = useRows<CategoryGroup>('category_groups');
  const overrides = useRef(initial && Object.keys(initial).length > 0 ? initial : null).current;
  const [filters, setState] = useState<SearchFilters>(() => ({ ...EMPTY_FILTERS, ...overrides }));
  const [loaded, setLoaded] = useState(overrides !== null);
  // A change made before the store answers wins over the stored value.
  const touched = useRef(false);
  const rowsReady = accounts !== null && categories !== null && groups !== null;

  useEffect(() => {
    if (loaded || !rowsReady) return;
    let alive = true;
    store.get(SEARCH_FILTERS_KEY).then(
      (raw) => {
        if (!alive) return;
        if (!touched.current)
          setState(
            sanitizeFilters(parse(raw), {
              accountIds: liveIds(accounts),
              categoryIds: liveIds(categories),
              groupIds: liveIds(groups),
            }),
          );
        setLoaded(true);
      },
      () => alive && setLoaded(true),
    );
    return () => {
      alive = false;
    };
  }, [store, loaded, rowsReady, accounts, categories, groups]);

  const setFilters = useCallback(
    (f: SearchFilters) => {
      touched.current = true;
      setState(f);
      const { payeeId: _payee, ...saved } = f;
      void store.set(SEARCH_FILTERS_KEY, JSON.stringify(saved));
    },
    [store],
  );

  return { filters, setFilters, loaded };
}
