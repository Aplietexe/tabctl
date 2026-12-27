// What a script set up in its tabs and has to be taken back when it is over: requests that it changes, being offline, a
// screen of another size. What it sets up through the context goes for each of its tabs, also for those it opens later.
import type { Page } from 'playwright-core';

export type Undo = () => unknown;
type SetUp = (page: Page) => Promise<Undo | undefined>;

export class Setups {
  readonly #pages = new Set<Page>();
  readonly #everywhere = new Map<unknown, SetUp>();
  readonly #undo = new Map<Page, Map<unknown, Undo>>();
  #over = false;

  get over(): boolean {
    return this.#over;
  }

  async join(page: Page): Promise<void> {
    if (this.#pages.has(page)) return;
    this.#pages.add(page);
    page.once('close', () => {
      this.#pages.delete(page);
      this.#undo.delete(page);
    });
    for (const [key, setUp] of this.#everywhere) await this.#apply(page, key, setUp);
  }

  async everywhere(key: unknown, setUp: SetUp): Promise<void> {
    this.#everywhere.set(key, setUp);
    await Promise.all([...this.#pages].map((page) => this.#apply(page, key, setUp)));
  }
  async notAnyMore(key: unknown): Promise<void> {
    this.#everywhere.delete(key);
    await Promise.all([...this.#undo.values()].map((undo) => take(undo, key)));
  }

  note(page: Page, key: unknown, undo: Undo): void {
    if (this.#over) return void undo();
    const undos = this.#undo.get(page) ?? new Map<unknown, Undo>();
    this.#undo.set(page, undos);
    undos.set(key, undo);
  }

  async #apply(page: Page, key: unknown, setUp: SetUp): Promise<void> {
    const undo = await setUp(page);
    if (undo) this.note(page, key, undo);
  }

  /** The last first, as if it had never been. A tab that is gone needs nothing. */
  async takeBack(): Promise<void> {
    this.#over = true;
    this.#everywhere.clear();
    const all = [...this.#undo.values()];
    this.#undo.clear();
    await Promise.all(
      all.map(async (undos) => {
        for (const key of [...undos.keys()].toReversed()) await take(undos, key);
      }),
    );
  }
}

async function take(undos: Map<unknown, Undo>, key: unknown): Promise<void> {
  const undo = undos.get(key);
  undos.delete(key);
  try {
    await undo?.();
  } catch {
    // Its page is gone.
  }
}
