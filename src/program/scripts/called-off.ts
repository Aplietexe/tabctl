// What a script waits for in a tab and can never have, is called off here, and the script gets the reason. Playwright only
// knows that something did not work, and tries again until its time is up.
import type { Page } from 'playwright-core';
import type { TabId } from '../../shared/names.ts';
import type { Browser } from '../browser.ts';
import type { Requests } from '../pages.ts';

/** Playwright's words when a page can no longer say how its code ended. */
const GUESS = /Execution context was destroyed, most likely because of a navigation\.?/;
const WAS_CUT =
  'The browser cut the connection to this tab meanwhile, as it does when another extension puts a frame into the page. What ran in the page may have been done or not.';
const NO_INPUT = 'Nothing was clicked or typed, because this tab of the person takes no input now.';
const KEY_LOST =
  'Not all of it was typed, because Vivaldi gave the keyboard to another tab each time. See what is there before you type again.';
const THEIRS_MS = 3_000;
const THEIRS =
  "The page asks the person something and stands still until it has an answer. This is a tab of the person, so that is theirs to give. Once a script clicks, types or runs code there, the answer is Cancel, or what its page.on('dialog') says.";

interface Going {
  readonly tab: TabId | undefined;
  readonly does: 'types' | 'acts' | 'loads' | 'reads' | 'other';
  readonly off: AbortController;
  wasCut: boolean;
}

const needsInput = ({ does }: Pick<Going, 'does'>): boolean => /^(types|acts)$/.test(does);

export class CalledOff {
  readonly #browser: Browser;
  readonly #requests: Pick<Requests, 'documentOf'>;
  readonly #going = new Set<Going>();
  readonly #warned = new Map<TabId, { readonly why: Error; readonly back: PromiseWithResolvers<void> }>();

  constructor(browser: Browser, requests: Pick<Requests, 'documentOf'>) {
    this.#browser = browser;
    this.#requests = requests;
    browser.onEvent((event) => {
      if (event.on === 'cut') for (const one of this.#going) if (one.tab === event.tab) one.wasCut = true;
      // Some tabs take no click and no key, and the browser would lose them without a word.
      if (event.on === 'noInput') this.#callOff(event.tab, new Error(NO_INPUT), needsInput);
      // Playwright would type the whole text again, behind what is there of it already.
      if (event.on === 'keyLost') this.#callOff(event.tab, new Error(KEY_LOST), ({ does }) => does === 'types');
      if (event.on === 'question') this.#waitForPerson(event.tab);
      if (event.on === 'warned') {
        const why = new Error(`${event.error}: the browser shows a warning instead of ${event.url}`);
        this.#warned.set(event.tab, { why, back: Promise.withResolvers() });
        this.#callOff(event.tab, why, () => true);
      }
      if (event.on === 'back' || event.on === 'removed') {
        this.#warned.get(event.tab)?.back.resolve();
        this.#warned.delete(event.tab);
      }
    });
  }

  #callOff(tab: TabId, why: Error, isMeant: (going: Going) => boolean): void {
    for (const one of this.#going) if (one.tab === tab && isMeant(one)) one.off.abort(why);
  }

  #isPersons(tab: TabId): boolean {
    return /^(reads|nothing)$/.test(this.#browser.does(tab) ?? '') && this.#browser.asks(tab);
  }
  #waitForPerson(tab: TabId): void {
    if (!this.#isPersons(tab)) return;
    const off = (): void => {
      if (this.#isPersons(tab)) this.#callOff(tab, new Error(THEIRS), ({ does }) => does === 'reads');
    };
    setTimeout(off, THEIRS_MS).unref();
  }

  /**
   * `ends`: it is called off then, such as when the script has ended. `acts`: it needs the mouse or the keyboard.
   * `types`: the keyboard. `loads`: it brings another page. `reads`: it needs an answer of the page now. What is done
   * at once, without a promise, is given as it is.
   */
  during<T>(ends: AbortSignal, page: Page, does: Going['does'], run: () => T): T {
    const tab = this.#browser.tabOf(page);
    if (does === 'reads' && tab !== undefined) this.#waitForPerson(tab);
    const one: Going = { tab, does, off: new AbortController(), wasCut: false };
    const signal = AbortSignal.any([ends, one.off.signal]);
    const off = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    off.catch(() => {});
    const warned = tab === undefined ? undefined : this.#warned.get(tab);
    if (warned) one.off.abort(warned.why);
    const document = this.#requests.documentOf(page);
    const made = this.#browser.until(signal, run);
    if (!(made instanceof Promise)) return made;
    this.#going.add(one);
    const raced = Promise.race([made, off])
      .catch(async (error: unknown) => {
        // Such as after 10 seconds. A click that arrives when the script has heard that it failed may be a second one.
        const others = [...this.#going].some((other) => other !== one && other.tab === tab && needsInput(other));
        if (needsInput(one) && tab !== undefined && !others) this.#browser.callOffInput(tab);
        // What has come into the tab goes on loading. What is only on its way would come when somebody else has the tab.
        if (does === 'loads' && ends.aborted && tab !== undefined && this.#requests.documentOf(page) === document)
          await this.#browser.cdp(tab, 'Page.stopLoading').catch(() => {});
        if (ends.aborted) throw ends.reason;
        if (!signal.aborted) throw await this.#withReason(one, error);
        // The script goes on once the tab does, or what it does next would be called off too.
        if (tab !== undefined) await this.#warned.get(tab)?.back.promise;
        throw signal.reason;
      })
      .finally(() => this.#going.delete(one));
    return raced as T;
  }

  async #withReason(one: Going, error: unknown): Promise<unknown> {
    if (!(error instanceof Error) || !GUESS.test(error.message)) return error;
    // The browser tells of a cut right after it broke off what was running. Its next answer comes behind that.
    await this.#browser.call('tabs', {}).catch(() => {});
    if (!one.wasCut) return error;
    error.stack = error.stack?.replace(GUESS, WAS_CUT) ?? '';
    error.message = error.message.replace(GUESS, WAS_CUT);
    return error;
  }
}
