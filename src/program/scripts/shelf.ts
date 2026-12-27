// What is kept with a tab until it closes: `store`, and whether it was marked secret.
import type { Idle } from '../../core/tabs.ts';
import type { TabId } from '../../shared/names.ts';
import type { Script } from './script.ts';

export class Shelf {
  readonly #stores = new Map<TabId, object>();
  readonly #of = new WeakMap<Script, object>();

  store(script: Script): object {
    const { tab } = script.order;
    const store = this.#of.get(script) ?? (tab === undefined ? undefined : this.#stores.get(tab)) ?? {};
    this.#of.set(script, store);
    return store;
  }

  joined(script: Script, tab: TabId): void {
    if (!this.#stores.has(tab)) this.#stores.set(tab, this.store(script));
  }
  closed(tab: TabId): void {
    this.#stores.delete(tab);
  }

  all(): readonly { readonly tabs: readonly TabId[]; readonly store: object }[] {
    const stores = Map.groupBy(this.#stores.keys(), (tab) => this.#stores.get(tab) ?? {});
    return [...stores].map(([store, tabs]) => ({ tabs, store }));
  }
  put(tabs: readonly TabId[], store: object): void {
    for (const tab of tabs) this.#stores.set(tab, store);
  }
}

export function idleFor(hours: number | undefined): Idle {
  if (hours === undefined || hours === Infinity) return 'never';
  if (!(hours >= 0))
    throw new TypeError('keep(page, hours) wants a number of hours, or none to keep the tab for good.');
  return hours * 3_600_000;
}
