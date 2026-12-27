// A window can ask something the moment it opens, before the debugger is there. Then the browser shows a box of its own.
// The debugger cannot answer it. The page stands still with it, as does the one that opened it.
// Mostly on Windows, with the first window after the browser has started.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { TabEvent } from '../browser.ts';
import type { Channel } from '../channel.ts';
import { objectIn, textIn } from '../messages.ts';

/** Nothing leaves the browser for it: it gets its reply here. Another one at each start, so that no page knows it. */
const NOWHERE = `https://${randomUUID()}.invalid/`;

export class Boxes {
  readonly #channel: Channel;
  readonly #isAsking: (tab: TabId) => boolean;
  readonly #report: (event: TabEvent) => void;
  readonly #looking = new Map<TabId, Promise<void>>();
  readonly #paused = new Map<TabId, (request: string) => void>();

  constructor(channel: Channel, isAsking: (tab: TabId) => boolean, report: (event: TabEvent) => void) {
    this.#channel = channel;
    this.#isAsking = isAsking;
    this.#report = report;
  }

  opened(tab: TabId): void {
    const looking = this.#look(tab)
      .catch(() => {})
      .finally(() => this.#looking.delete(tab));
    this.#looking.set(tab, looking);
  }

  /** Until then nobody else may have requests of the tab paused. */
  looked = (tab: TabId): Promise<void> | undefined => this.#looking.get(tab);

  hear(tab: TabId, method: string, params: JsonObject): boolean {
    // Chrome tells us when its box closes even though we missed it opening.
    if (method === 'Page.javascriptDialogClosed') {
      if (params['result'] === false && this.#paused.has(tab) && !this.#isAsking(tab))
        this.#report({ on: 'suppressed', tab, kind: 'unknown' });
      return false;
    }
    if (method !== 'Fetch.requestPaused' || textIn(objectIn(params, 'request'), 'url') !== NOWHERE) return false;
    this.#paused.get(tab)?.(textIn(params, 'requestId'));
    return true;
  }
  isNowhere = (url: string): boolean => url === NOWHERE;

  #cdp(tab: TabId, method: string, params: JsonObject = {}): Promise<JsonObject> {
    return this.#channel.ask('cdp', { tab, method, params });
  }

  async #look(tab: TabId): Promise<void> {
    if (await this.#goesOn(tab)) return;
    // On its way to its first page, that would be lost.
    const known = (await this.#channel.ask('tabs', {})).find(({ id }) => id === tab);
    if (known?.url) await this.#closeBox(tab);
  }

  /** A page that is only busy with a script still answers this. */
  async #goesOn(tab: TabId): Promise<boolean> {
    let answered = false;
    const ended = (): void => void (answered = true);
    this.#cdp(tab, 'Performance.getMetrics').then(ended, ended);
    for (const end = Date.now() + 1_000; !answered && Date.now() < end; await sleep(10))
      if (this.#isAsking(tab)) return true;
    return answered;
  }

  /** The browser closes its box, as with Cancel, when the page sets off for another. With an empty reply it stays. */
  async #closeBox(tab: TabId): Promise<void> {
    const { promise: request, resolve } = Promise.withResolvers<string>();
    this.#paused.set(tab, resolve);
    try {
      await this.#cdp(tab, 'Fetch.enable', { patterns: [{ urlPattern: `${NOWHERE}*` }] });
      const going = this.#cdp(tab, 'Page.navigate', { url: NOWHERE });
      const requestId = await Promise.race([request, sleep(2_000, undefined, { ref: false })]);
      if (requestId === undefined) return;
      await this.#cdp(tab, 'Fetch.fulfillRequest', { requestId, responseCode: 204 });
      await going;
    } finally {
      this.#paused.delete(tab);
      await this.#cdp(tab, 'Fetch.disable');
    }
  }
}
