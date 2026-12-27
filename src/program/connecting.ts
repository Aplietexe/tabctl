// Tabs that are being connected right now. All who ask meanwhile get the same page.
import type { Page } from 'playwright-core';
import type { TabId } from '../shared/names.ts';
import type { Owner } from './browser.ts';

interface Doing {
  connect(tab: TabId, owner: Owner): Promise<Page>;
  /** The browser cut the connection in the middle. It has to be made once more. */
  again(tab: TabId): void;
}

export class Connecting {
  readonly #doing: Doing;
  readonly #now = new Map<TabId, { readonly page: Promise<Page>; readonly stop: (why: Error) => void }>();

  constructor(doing: Doing) {
    this.#doing = doing;
  }

  connect(tab: TabId, owner: Owner): Promise<Page> {
    const now = this.#now.get(tab);
    if (now) return now.page;
    const stopped = Promise.withResolvers<never>();
    const page = Promise.race([this.#doing.connect(tab, owner), stopped.promise]);
    const mine = { page, stop: stopped.reject };
    this.#now.set(tab, mine);
    const over = (): void => {
      if (this.#now.get(tab) === mine) this.#now.delete(tab);
    };
    page.then(over, over);
    return page;
  }

  /**
   * Whoever connects it waits for what the page says over the connection that is gone, and those who ask now would only wait
   * with them. Playwright does so too: it asks nothing while it waits to hear of the page's script worlds.
   */
  cut(tab: TabId): void {
    if (this.#now.has(tab)) this.#doing.again(tab);
  }

  stop(tab: TabId, why: Error): boolean {
    this.#now.get(tab)?.stop(why);
    return this.#now.delete(tab);
  }
}
