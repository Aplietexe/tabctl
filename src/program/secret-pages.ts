// The addresses that tabs marked secret have shown. The browser tells them without a tab, as in its history, also long
// after the tab has closed. Kept as hashes, on disk too: they only say whether an address is one of these.
import { createHash } from 'node:crypto';
import { withoutLogin } from '../shared/login-in-address.ts';
import type { TabId } from '../shared/names.ts';

export interface Around {
  isSecret(tab: TabId): boolean;
  save(known: readonly string[]): void;
}

const MOST = 5_000;
export const pageKey = (address: string): string =>
  createHash('sha256').update(withoutLogin(address)).digest('base64url').slice(0, 20);

export class SecretPages {
  readonly #around: Around;
  readonly #now = new Map<TabId, string>();
  readonly #known: Set<string>;

  constructor(around: Around, saved: readonly string[]) {
    this.#around = around;
    this.#known = new Set(saved);
  }

  went(tab: TabId, address: string): void {
    this.noted(tab);
    this.#now.set(tab, address);
    this.noted(tab);
  }
  closed(tab: TabId): void {
    this.noted(tab);
    this.#now.delete(tab);
  }
  noted(tab: TabId, address = this.#now.get(tab)): void {
    // A blank page has nothing to hide, and is what every tab shows first.
    if (address === undefined || address.startsWith('about:') || !this.#around.isSecret(tab)) return;
    const hash = pageKey(address);
    if (this.#known.has(hash)) return;
    this.#known.add(hash);
    for (const oldest of this.#known) {
      if (this.#known.size <= MOST) break;
      this.#known.delete(oldest);
    }
    this.#around.save([...this.#known]);
  }

  has(address: string): boolean {
    for (const tab of this.#now.keys()) this.noted(tab);
    return this.#known.has(pageKey(address));
  }
}
