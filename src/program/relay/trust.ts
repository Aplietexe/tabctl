// Whether what stands in a tab came although the browser warned of it: past its page about a certificate, anybody can have
// made what the address promises. A saved login goes only where it is known that nobody was warned.
//
// While a tab is connected, each document tells it as it comes. One that was there before does not. The browser still
// knows it, and says so to a page that asks whether it could be paid: it gives no answer to one with a wrong certificate,
// or with something in it that came with one. Neither the page nor its server hears that somebody asked.
import type { JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import { objectIn, textIn } from '../messages.ts';
import type { Line } from './line.ts';

/**
 * Only its text is used, in a script world of our own. `itself`: the browser vouches for the document. `opener`: and for
 * the one that opened it, if that is of the same site and could read what is typed here.
 */
async function ask(): Promise<{ itself: boolean; opener: boolean }> {
  const vouches = async (of: typeof globalThis): Promise<boolean> => {
    // The page would hear of a question that it has forbidden itself.
    const { featurePolicy } = of.document as { featurePolicy?: { allowsFeature(name: string): boolean } };
    if (!featurePolicy?.allowsFeature('payment')) return false;
    const total = { label: '', amount: { currency: 'USD', value: '0' } };
    // Nobody has this way to pay, so there is nothing to look for.
    const request = new of.PaymentRequest([{ supportedMethods: 'basic-card' }], { total });
    return request.canMakePayment().then(
      () => true,
      () => false,
    );
  };
  const opener = globalThis.opener as typeof globalThis | null;
  let isOutOfReach = false;
  try {
    isOutOfReach = !opener?.document || opener.closed;
  } catch {
    // it is of another site
    isOutOfReach = true;
  }
  return { itself: await vouches(globalThis), opener: isOutOfReach || (await vouches(opener!)) };
}

/** From then on the browser shows that server's in every tab, without a word. */
const isWarnedOf = (response: JsonObject): boolean =>
  textIn(response, 'securityState').startsWith('insecure') && textIn(response, 'url').startsWith('https:');

export class Trust {
  readonly #lineOf: (tab: TabId) => Line | undefined;
  readonly #report: (tab: TabId) => void;
  readonly #openers = new Map<TabId, TabId>();
  /** For good: what came stays in the tab, also in the pages after it. */
  readonly #went = new Set<TabId>();
  readonly #coming = new Map<TabId, Set<string>>();
  readonly #came = new Map<TabId, string>();
  readonly #vouched = new Map<TabId, string>();

  constructor(lineOf: (tab: TabId) => Line | undefined, report: (tab: TabId) => void) {
    this.#lineOf = lineOf;
    this.#report = report;
  }

  wentPast = (tab: TabId): boolean => this.#went.has(tab);
  knowPast(tab: TabId): void {
    if (this.#went.has(tab)) return;
    this.#went.add(tab);
    this.#report(tab);
  }
  opened(tab: TabId, opener: TabId): void {
    this.#openers.set(tab, opener);
    if (this.#went.has(opener)) this.knowPast(tab);
  }
  openerOf = (tab: TabId): TabId | undefined => this.#openers.get(tab);
  gone(tab: TabId): void {
    for (const about of [this.#went, this.#openers, this.#coming, this.#came, this.#vouched]) about.delete(tab);
  }

  hear(tab: TabId, session: string | undefined, method: string, params: JsonObject): void {
    // Who sends the tab on also says to which address, and what that one finds there.
    if (method === 'Network.requestWillBeSent' && isWarnedOf(objectIn(params, 'redirectResponse')))
      return this.knowPast(tab);
    if (method === 'Network.responseReceived') {
      // A script of such a server can read what is typed as well as the page can.
      if (isWarnedOf(objectIn(params, 'response'))) return this.knowPast(tab);
      if (textIn(params, 'type') !== 'Document') return;
      const coming = this.#coming.get(tab) ?? new Set();
      this.#coming.set(tab, coming.add(textIn(params, 'loaderId')));
    }
    if (method !== 'Page.frameNavigated' || session !== undefined) return;
    const frame = objectIn(params, 'frame');
    if (frame['parentId'] !== undefined) return;
    const document = textIn(frame, 'loaderId');
    if (this.#coming.get(tab)?.has(document)) this.#came.set(tab, document);
    this.#coming.delete(tab);
  }

  async vouches(tab: TabId): Promise<boolean> {
    if (this.#went.has(tab)) return false;
    const line = this.#lineOf(tab);
    if (!line) return false;
    const document = textIn(objectIn(objectIn(await line.cdp('Page.getFrameTree'), 'frameTree'), 'frame'), 'loaderId');
    const opener = this.#openers.get(tab);
    const came = this.#came.get(tab) === document;
    if (this.#vouched.get(tab) === document || (came && opener === undefined)) return true;
    const { executionContextId: contextId = null } = await line.cdp('Page.createIsolatedWorld', {
      frameId: line.target,
    });
    const params = { contextId, expression: `(${String(ask)})()`, awaitPromise: true, returnByValue: true };
    const said = objectIn(objectIn(await line.cdp('Runtime.evaluate', params), 'result'), 'value');
    const isFine =
      (came || said['itself'] === true) &&
      (said['opener'] === true || (opener !== undefined && (await this.vouches(opener))));
    if (isFine) this.#vouched.set(tab, document);
    return isFine;
  }
}
