// A window opened by a page can bring Chrome to the front. A helper watches while agents use the browser,
// so it knows which app to put back in front.
import type { FrontWatch, System } from '../os/system.ts';
import type { TabId } from '../shared/names.ts';
import type { Channel } from './channel.ts';

const REST_MS = 120_000;

export class Front {
  readonly #channel: Channel;
  readonly #watch: (() => FrontWatch) | undefined;
  #watching: FrontWatch | undefined;
  #rest: NodeJS.Timeout | undefined;

  constructor(channel: Channel, { watchFront }: Pick<System, 'watchFront'>) {
    this.#channel = channel;
    this.#watch = watchFront;
    channel.onEvent((event) => {
      // Only of pages that agents use. By now the browser may be in front already.
      if (event.on === 'popup') this.used()?.giveBack(event.at);
      if (event.on === 'refocused') this.#watching?.focused?.(event.at, event.started);
      if (event.on === 'appeared' && !event.agents && event.url) this.#watching?.focused?.('person');
    });
    void channel.closed.then(() => this.#stop());
  }

  /** To be called with each command of an agent: one of them can make a page open a tab. */
  used(): FrontWatch | undefined {
    if (!this.#watch) return undefined;
    clearTimeout(this.#rest);
    this.#rest = setTimeout(() => this.#stop(), REST_MS);
    this.#rest.unref();
    if (this.#watching?.stopped) this.#watching = undefined;
    return (this.#watching ??= this.#watch());
  }

  #stop(): void {
    clearTimeout(this.#rest);
    this.#watching?.stop();
    this.#watching = undefined;
  }

  async create(): Promise<TabId> {
    const watching = this.used();
    const after = watching?.creating && (await watching.creating());
    try {
      // The tab can open a window as soon as the agent has it.
      const [{ tab }] = await Promise.all([this.#channel.ask('create', {}), watching?.ready]);
      return tab;
    } finally {
      after?.();
    }
  }
}
