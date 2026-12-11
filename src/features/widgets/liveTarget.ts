import type { Repository } from '../../data/repository';
import type { Services } from '../../data/services';
import type { Db } from '../../data/sqliteRepository';
import type { CurrencyCode } from '../../domain/currency';

/** What the mounted app has open: the headless task uses it instead of opening the database again. */
export type WidgetTarget = {
  repo: Repository;
  services: Services;
  budgetId: string;
  getRate: (c: CurrencyCode) => number;
  db: Db | null; // device database (settings); null when there is none
};

let live: WidgetTarget | null = null;

export function registerLiveTarget(t: WidgetTarget | null): void {
  live = t;
}

export function getLiveTarget(): WidgetTarget | null {
  return live;
}

let generation = 0;

/** Bumped by every clear; a publish that started before one must not write its snapshot. */
export function snapshotGeneration(): number {
  return generation;
}

export function bumpSnapshotGeneration(): void {
  generation++;
}
