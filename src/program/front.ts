// A window opened by a page can bring Chrome to the front. A helper watches while agents use the browser, so it knows
// which app to put back in front. On X11 it also decides that (src/os/front.linux.ts).
import type { AboutFront, FrontWatch, System } from '../os/system.ts';
import type { SeenWindow } from '../shared/channel.ts';
import type { TabId } from '../shared/names.ts';
import type { Channel } from './channel.ts';

const REST_MS = 120_000;

export class Front {
  readonly #channel: Channel;
  readonly #watch: (() => FrontWatch) | undefined;
  #watching: FrontWatch | undefined;
  #rest: NodeJS.Timeout | undefined;
  /** As the extension told of them last, and where agents work there. */
  #windows: readonly SeenWindow[] = [];

  constructor(channel: Channel, { watchFront }: Pick<System, 'watchFront'>) {
    this.#channel = channel;
    const extension: AboutFront = {
      reasons: (window) => channel.ask('reasons', { window }).catch(() => null),
      persons: async (seen) => {
        await channel.ask('persons', { seen }).catch(() => {});
      },
    };
    this.#watch = watchFront && (() => watchFront(extension));
    channel.onEvent((event) => {
      // Only of pages that agents use. By now the browser may be in front already.
      if (event.on === 'popup') this.used()?.giveBack();
      if (event.on === 'uses') {
        this.#windows = event.windows;
        this.#watching?.uses?.(event.windows);
      }
      // Without agents nobody has to know of a window of the person's.
      if (event.on === 'newWindow') (event.of === 'agents' ? this.used() : this.#watching)?.hears?.(event);
      if (event.on === 'caused') this.#watching?.hears?.(event);
    });
    void channel.closed.then(() => this.#stop());
  }

  /** To be called with each command of an agent: one of them can make a page open a tab. */
  used(): FrontWatch | undefined {
    if (!this.#watch) return undefined;
    clearTimeout(this.#rest);
    this.#rest = setTimeout(() => (this.#watching?.isNeeded?.() ? this.used() : this.#stop()), REST_MS);
    this.#rest.unref();
    if (!this.#watching) {
      this.#watching = this.#watch();
      this.#watching.uses?.(this.#windows);
    }
    return this.#watching;
  }
  /** Before an agent does something: the browser can want its window in front for that, until the helper has seen to it. */
  async ready(): Promise<void> {
    await this.used()?.settled?.();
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
