import type { TabId } from '../../shared/names.ts';
import type { Fact } from '../../shared/facts.ts';
import type { Browser, TabEvent } from '../browser.ts';
import type { Script } from '../scripts/script.ts';
import { within } from '../within.ts';
import type { Names } from './refusals.ts';

interface Around {
  readonly browser: Browser;
  names(script: Script): Names;
  userOf(tab: TabId): Script | undefined;
  needsLogin(tab: TabId, url: string): boolean;
}
/** A tab with a warning is on its way back. The answer waits so long for that, and can say then why. */
const GOES_BACK = 10_000;
type Hindrance = Extract<TabEvent, { readonly on: 'back' | 'asksPassword' | 'noInput' }>;

export class Hindered {
  readonly #around: Around;
  readonly #early = new Map<TabId, Hindrance[]>();
  readonly #leaving = new Map<TabId, PromiseWithResolvers<void>>();
  /** What a script was told of already. A page asks a server again for each of its pictures. */
  readonly #told = new WeakMap<Script, Set<string>>();

  constructor(around: Around) {
    this.#around = around;
    around.browser.onEvent((event) => {
      if (event.on === 'warned') this.#leaves(event.tab);
      if (event.on === 'removed') this.#early.delete(event.tab);
      if (event.on === 'removed' || event.on === 'back') this.#isBack(event.tab);
      if (event.on !== 'back' && event.on !== 'asksPassword' && event.on !== 'noInput') return;
      const script = around.userOf(event.tab);
      if (script) this.#tell(script, event);
      else this.#early.set(event.tab, [...(this.#early.get(event.tab) ?? []), event]);
    });
  }

  got(script: Script, tab: TabId): void {
    for (const event of this.#early.get(tab) ?? []) this.#tell(script, event);
    this.#early.delete(tab);
    this.#waitFor(script, tab);
  }

  #leaves(tab: TabId): void {
    this.#leaving.set(tab, Promise.withResolvers());
    const script = this.#around.userOf(tab);
    if (script) this.#waitFor(script, tab);
  }
  #isBack(tab: TabId): void {
    this.#leaving.get(tab)?.resolve();
    this.#leaving.delete(tab);
  }
  #waitFor(script: Script, tab: TabId): void {
    const leaving = this.#leaving.get(tab);
    if (leaving) script.unfinished.add(within(GOES_BACK, leaving.promise));
  }

  #tell(script: Script, event: Hindrance): void {
    const tab = this.#around.names(script).tab(event.tab);
    if (event.on === 'back') {
      const { why, url: address, error, asBefore } = event;
      return script.tell({ about: 'window', is: 'warning', tab, why, address, error, asBefore });
    }
    if (event.on === 'noInput') {
      const address = this.#around.browser.pageOf(event.tab)?.url() ?? '';
      if (this.#isNew(script, `${event.tab} ${event.why}`))
        script.tell({ about: 'window', is: 'no input', tab, why: event.why, address });
      return;
    }
    const { url: address, proxy } = event;
    if (!this.#isNew(script, proxy ?? URL.parse(address)?.origin ?? address)) return;
    if (proxy === null) return script.tell({ about: 'window', is: 'asks for a password', tab, address });
    // Mostly another extension of the person's answers it at once.
    const fact: Fact = { about: 'window', is: 'proxy asks for a password', tab, address, proxy };
    script.tellLater(() => (this.#around.needsLogin(event.tab, address) ? fact : undefined));
  }

  #isNew(script: Script, what: string): boolean {
    const told = this.#told.get(script) ?? new Set();
    this.#told.set(script, told);
    const isNew = !told.has(what);
    told.add(what);
    return isNew;
  }
}
