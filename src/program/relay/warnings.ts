// Pages of the browser that stand where a site should be, to warn of its certificate or of the missing https. They refuse
// every command, and nobody is there who could press a button. So the tab goes back to where it was.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { TabEvent } from '../browser.ts';
import type { Channel } from '../channel.ts';
import { objectIn, textIn } from '../messages.ts';
import { within } from '../within.ts';
import type { Line } from './line.ts';

const CERTIFICATE = /ERR_(CERT|SSL)_/;
const REFUSED = 'Cannot attach to this target';
const BLANK = 'about:blank';
/** From the reply of a visit that failed until the extension tells of it. */
const LATE = 1_000;
const BACK = 10_000;
/** With the end of its loading the browser has put back what was typed there. */
const LOADS = 2_000;

/** The browser's debugger says no more than that. */
export const isBehindWarning = (error: unknown): boolean => error instanceof Error && error.message.includes(REFUSED);

export class Warnings {
  readonly #channel: Channel;
  readonly #report: (event: TabEvent) => void;
  readonly #next = new Map<TabId, PromiseWithResolvers<void>>();
  readonly #visits = new Map<TabId, PromiseWithResolvers<() => Promise<void>>>();
  /** Tabs that are on their way back. */
  readonly #leaving = new Set<TabId>();

  constructor(channel: Channel, report: (event: TabEvent) => void) {
    this.#channel = channel;
    this.#report = report;
  }

  /** A visit that a warning ends is over once the tab is back. */
  async visit(tab: TabId, go: () => Promise<JsonObject>): Promise<JsonObject> {
    const visit = Promise.withResolvers<() => Promise<void>>();
    this.#visits.set(tab, visit);
    const done = await go();
    const error = textIn(done, 'errorText');
    if (error && !error.includes('ERR_ABORTED')) {
      const handled = await within(LATE, visit.promise);
      await handled?.();
    }
    return done;
  }

  came(tab: TabId): void {
    this.#next.get(tab)?.resolve();
    this.#next.delete(tab);
  }

  /** A page did not come. A window that a page opened can still be on its way to being connected then. */
  async refused(connected: Line | Promise<Line>, url: string, error: string): Promise<void> {
    const line = await Promise.resolve(connected).catch(() => undefined);
    if (!line) return;
    this.came(line.tab);
    if (this.#leaving.has(line.tab)) return;
    const handling = this.#handle(line, url, error).catch(() => {});
    this.#visits.get(line.tab)?.resolve(() => handling);
    this.#visits.delete(line.tab);
  }

  async #handle(line: Line, url: string, error: string): Promise<void> {
    const { tab, shown } = line;
    if (error.includes('ERR_ABORTED') || !(await isWarning(line, url, error))) return;
    const why = CERTIFICATE.test(error) ? 'certificate' : url.startsWith('http:') ? 'no https' : 'other';
    this.#report({ on: 'warned', tab, url, error });
    this.#leaving.add(tab);
    try {
      await this.#goBack(line, shown);
    } finally {
      this.#leaving.delete(tab);
      this.#report({ on: 'back', tab, url, error, why, asBefore: shown !== BLANK && isAt(line, shown) });
    }
  }

  /** As a person goes back, with what was typed there. The browser passes over pages that nobody had touched. */
  async #goBack(line: Line, to: string): Promise<void> {
    const { tab } = line;
    await this.#go(tab, 'goBack', tab);
    if (isAt(line, to)) return isLoaded(line);
    if (to !== BLANK) await this.#go(tab, 'update', tab, { url: to });
    if (isAt(line, to)) return isLoaded(line);
    await this.#go(tab, 'update', tab, { url: BLANK });
    // What an extension leaves blank is its own page, and the browser closes that when the extension starts again. A
    // server that the script goes on to is reached only from here.
    await line.cdp('Page.navigate', { url: line.goesPast(to) ? to : BLANK });
  }

  async #go(tab: TabId, how: string, ...args: Json[]): Promise<void> {
    const next = Promise.withResolvers<void>();
    this.#next.set(tab, next);
    const does = this.#channel.ask('api', { name: `tabs.${how}`, args });
    await Promise.race([
      within(BACK, next.promise),
      does.then(
        () => next.promise,
        () => {},
      ),
    ]);
  }
}

async function isLoaded(line: Line): Promise<void> {
  const expression = `document.readyState === 'complete'`;
  for (const end = Date.now() + LOADS; Date.now() < end; await sleep(20)) {
    const contextId = line.ownWorld(null);
    if (contextId === undefined) continue;
    const { result } = await line.cdp('Runtime.evaluate', { contextId, expression }).catch(() => ({ result: null }));
    if (objectIn({ result: result ?? null }, 'result')['value'] === true) return;
  }
}

const isAt = (line: Line, address: string): boolean => !line.failed && line.url === address;

/** Not every page that did not come is one. An ordinary error page can be read. */
async function isWarning(line: Line, url: string, error: string): Promise<boolean> {
  if (error.includes('ERR_CERT_')) return true;
  try {
    const params = { expression: 'document.body.childNodes.length', returnByValue: true };
    const { value } = objectIn(await line.cdp('Runtime.evaluate', params), 'result');
    // Chrome asks about the missing https in a window over an empty page.
    return value === 0 && url.startsWith('http:') && error.includes('BLOCKED_BY_CLIENT');
  } catch (refused) {
    return isBehindWarning(refused);
  }
}
