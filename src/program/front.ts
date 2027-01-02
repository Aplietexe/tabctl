// A window opened by a page can bring Chrome to the front. A helper watches while agents use the browser. It sees the
// person's own clicks and the other apps, so it knows where they are, and the extension asks it.
import type { FrontWatch, System } from '../os/system.ts';
import type { BrowserEvent } from '../shared/channel.ts';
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
      if (event.on === 'popup') this.used()?.giveBack();
      if (event.on === 'inFront') void this.#answers(event);
      if (event.on === 'agentsWindow') this.used()?.putsUnder?.(event.isPopup ? event : undefined);
    });
    void channel.closed.then(() => this.#stop());
  }

  /** To be called with each command of an agent: one of them can make a page open a tab. */
  used(): FrontWatch | undefined {
    if (!this.#watch) return undefined;
    clearTimeout(this.#rest);
    this.#rest = setTimeout(() => this.#stop(), REST_MS);
    this.#rest.unref();
    return (this.#watching ??= this.#starts(this.#watch()));
  }

  #starts(watching: FrontWatch): FrontWatch {
    const tells = (is: boolean) => this.#channel.ask('watched', { is }).catch(() => {});
    watching.onBring?.((at) => {
      this.#channel.ask('whose', { id: 0, is: 'back', at }).catch(() => {});
    });
    watching.onUnknown?.(() => {
      this.#channel.ask('whose', { id: 0, is: 'away', at: null }).catch(() => {});
    });
    if (watching.whose) {
      void watching.ready.then(() => tells(true));
      void watching.ended.then(() => tells(false));
    }
    return watching;
  }
  async #answers({ id, kind, at }: BrowserEvent & { readonly on: 'inFront' }): Promise<void> {
    const answer = await this.#watching?.whose?.(kind, at);
    if (answer) await this.#channel.ask('whose', { id, ...answer }).catch(() => {});
  }

  #stop(): void {
    clearTimeout(this.#rest);
    this.#watching?.stop();
    this.#watching = undefined;
  }

  async create(): Promise<TabId> {
    const watching = this.used();
    // The tab can open a window as soon as the agent has it.
    const [{ tab }] = await Promise.all([this.#channel.ask('create', {}), watching?.ready]);
    return tab;
  }
}
