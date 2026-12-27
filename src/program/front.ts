// The app the person is in stays in front. Vivaldi comes over it with every tab that is made, also when a page makes it, and
// on macOS so does a window that a page opens in Chrome. There the system tells who was in front before, but only to
// somebody who was looking already. So a helper looks for as long as agents use the browser.
import type { FrontWatch, System } from '../os/system.ts';
import type { Hello } from '../shared/channel.ts';
import type { TabId } from '../shared/names.ts';
import { type Channel, NoReply } from './channel.ts';

const REST_MS = 120_000;

export class Front {
  readonly #channel: Channel;
  readonly #vivaldi: boolean;
  readonly #watch: (() => FrontWatch) | undefined;
  #watching: FrontWatch | undefined;
  #rest: NodeJS.Timeout | undefined;
  #making = 0;

  constructor(channel: Channel, { vivaldi }: Hello, { watchFront }: Pick<System, 'watchFront'>) {
    this.#channel = channel;
    this.#vivaldi = vivaldi;
    this.#watch = watchFront && (() => watchFront(vivaldi ? 'vivaldi' : 'chrome'));
    channel.onEvent((event) => {
      // Only of pages that agents use. By now the browser may be in front already.
      if (event.on === 'popup') this.used()?.giveBack();
    });
    void channel.closed.then(() => this.#stop());
  }

  /** To be called with each command of an agent: one of them can make a page open a tab. */
  used(): FrontWatch | undefined {
    if (!this.#watch) return undefined;
    clearTimeout(this.#rest);
    this.#rest = setTimeout(() => this.#stop(), REST_MS);
    this.#rest.unref();
    return (this.#watching ??= this.#watch());
  }

  #stop(): void {
    clearTimeout(this.#rest);
    this.#watching?.stop();
    this.#watching = undefined;
  }

  async create(): Promise<TabId> {
    const watching = this.used();
    let creating: NodeJS.Timeout | undefined;
    this.#making++;
    try {
      if (watching && this.#vivaldi) {
        // Vivaldi can be wrong about who is in front. So the system's word has to be there first.
        await watching.ready;
        if (await this.#wouldShow(watching.away)) {
          watching.giveBack();
          // The helper watches for three seconds. Vivaldi brought the window up again seven seconds into making a tab.
          creating = setInterval(() => watching.giveBack(), 1_000).unref();
        }
      }
      // The page of the tab can open a window right away, and that comes to the front in Chrome too.
      const [{ tab }] = await Promise.all([this.#channel.ask('create', {}), watching?.ready]);
      return tab;
    } finally {
      clearInterval(creating);
      this.#making--;
    }
  }

  /** A browser that has just started can be too busy to say. That is no reason to have no tab. */
  async #wouldShow(away: boolean | undefined): Promise<boolean> {
    try {
      // How many at the same moment: only a few tabs wait that do not show.
      const known = away === undefined ? {} : { away };
      return await this.#channel.ask('wouldShow', { count: this.#making, ...known });
    } catch (error) {
      if (error instanceof NoReply) return true;
      throw error;
    }
  }
}
