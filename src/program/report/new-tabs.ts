// Tabs that a page opened by itself. The agent hears of them also when its script did not wait for one, and of what the
// server said to that: the page that sent the form shows nothing of it.
import type { Page } from 'playwright-core';
import { whatArrived } from '../../page/facts.ts';
import type { Fact } from '../../shared/facts.ts';
import type { TabId } from '../../shared/names.ts';
import type { Browser, TabEvent } from '../browser.ts';
import type { Script } from '../scripts/script.ts';
import { within } from '../within.ts';
import type { Names } from './refusals.ts';
import { reached } from './sent.ts';

interface Around {
  readonly browser: Browser;
  names(script: Script): Names;
  userOf(tab: TabId): Script | undefined;
  closedOutsideScript(tab: TabId): boolean;
  opened(script: Script, page: Page, opener: Page): void;
}

/** So long the answer waits for the page of a tab that opened in the script's last moment. A busy computer took 2.1 s. */
export const ARRIVES = 4_000;
const WARNS = 300;
const isPage = (address: string): boolean => !/^(about:blank|chrome-error:.*|)$/.test(address);

export function tellNewTabs(around: Around): void {
  const { browser } = around;
  const unknown = new Map<TabId, { readonly script: Script; readonly opener: TabId }>();
  browser.context.on('page', (page) => {
    const tab = browser.tabOf(page);
    const by = tab === undefined ? undefined : unknown.get(tab);
    const opener = by && browser.pageOf(by.opener);
    if (opener) around.opened(by.script, page, opener);
    if (tab !== undefined) unknown.delete(tab);
  });
  browser.onEvent((event) => {
    if (event.on === 'opening') {
      const script = around.userOf(event.tab);
      if (!script) return;
      const announced = Promise.withResolvers<void>();
      const off = browser.onEvent((next) => {
        if (next.on === 'popup' && next.opener === event.tab) announced.resolve();
      });
      script.unfinished.add(within(ARRIVES, announced.promise, script.stopped).finally(off));
      return;
    }
    if (event.on === 'removed') unknown.delete(event.tab);
    if (event.on !== 'popup') return;
    const { tab, opener, url } = event;
    const script = around.userOf(opener);
    if (!script) return;
    unknown.set(tab, { script, opener });
    // Closed before the script had it, it is as secret as the page that opened it.
    const isSecret = (): boolean => script.secretTabs.has(tab) || script.secretTabs.has(opener);
    let answer: Answer | undefined;
    let isOver = false;
    const waitFor = (what: Promise<unknown>): void => void script.unfinished.add(within(ARRIVES, what));
    const arriving = arrival(browser, tab, () => waitFor(arriving)).then((came) => {
      answer = came;
      isOver = true;
    });
    if (isPage(url)) waitFor(arriving);
    // Many are opened blank, and then sent on, as with a form into them. Others stay blank.
    else waitFor(isLoading(browser, tab).then((yes) => (yes ? arriving : undefined)));
    // Many close by themselves, and by the end of the script most show another address than the first.
    script.tellLater(() => {
      if (isSecret()) return undefined;
      const names = around.names(script);
      const [from, opened] = [names.tab(opener), names.tab(tab)];
      // Chrome can report the close before Playwright has a page. A missing page alone proves nothing.
      if (around.closedOutsideScript(tab)) return { about: 'window', is: 'popup closed', tab: from, opened };
      const page = browser.pageOf(tab);
      if (!page || page.isClosed()) return undefined;
      const isThere = isPage(page.url()) || !isPage(url);
      return {
        about: 'window',
        is: 'new tab',
        tab: from,
        opened,
        address: isThere ? page.url() : url,
        isThere,
        isKnown: isOver || !isPage(page.url()),
      };
    });
    script.tellLater(() => {
      if (!answer || isSecret()) return undefined;
      const closed = browser.pageOf(tab)?.isClosed() ?? true;
      return { about: 'page', ...answer, tab: around.names(script).tab(tab), closed };
    });
  });
}

type Answer = Told<'refused by server'> | Told<'request failed'>;
type Told<Is> = Omit<Extract<Fact, { about: 'page'; is: Is }>, 'about' | 'tab' | 'closed'>;

async function isLoading(browser: Browser, tab: TabId): Promise<boolean> {
  const all = await browser.call('tabs', {}).catch(() => []);
  return all.some(({ id, complete }) => id === tab && !complete);
}

function arrival(browser: Browser, tab: TabId, begins: () => void): Promise<Answer | undefined> {
  const { promise, resolve } = Promise.withResolvers<Answer | undefined>();
  const off = browser.onEvent((event) => {
    if (!('tab' in event) || event.tab !== tab) return;
    // The debugger came too late to see what was asked and answered, but the browser tells the page itself.
    if (event.on === 'went' && isPage(event.url)) {
      begins();
      void refusal(browser, tab).then((came) => came !== NOT_YET && resolve(came));
    } else if (event.on === 'warned' || event.on === 'removed') resolve(undefined);
    else if (event.on === 'refused' && !event.error.includes('ERR_ABORTED')) {
      // A warning is told right after this.
      setTimeout(resolve, WARNS, failure(event));
    }
  });
  return promise.finally(off);
}

function failure({ url, error, answer }: Extract<TabEvent, { on: 'refused' }>): Answer {
  const request = { method: undefined, url };
  if (answer && answer.status >= 400) return { is: 'refused by server', request, status: answer.status, says: '' };
  return { is: 'request failed', request, arrived: reached(error), error };
}

/** The browser's own page for an error stands there, and what the error is comes by itself. Or the page went on meanwhile. */
const NOT_YET = 'not yet';
async function refusal(browser: Browser, tab: TabId): Promise<Answer | typeof NOT_YET | undefined> {
  const [arrived] = await browser.read(tab, whatArrived).catch(() => []);
  if (!arrived || !isPage(arrived.address)) return NOT_YET;
  if (!arrived.status || arrived.status < 400) return undefined;
  const { address: url, status, says } = arrived;
  return { is: 'refused by server', request: { method: undefined, url }, status, says };
}
