// Signs in with a login that the person saved. The rule above all others: what is saved goes only to the site it was
// saved for. The check for that and the typing are one step inside the document itself (src/page/login.ts), so that no
// other page can come in between.
import type { Page } from 'playwright-core';
import type { Look } from '../../page/login.ts';
import type { AfterLogin, LoginFact, LoginField, SavedLogin } from '../../shared/facts/login.ts';
import type { TabId } from '../../shared/names.ts';
import type { Around, Login, Script } from '../seams.ts';
import { choose, type Login as Saved, mayGoTo, siteOf } from './choose.ts';
import { isReady, outcome, type Progress, type Turn, turnIn, withoutQuery } from './progress.ts';
import { VaultFailed } from '../../os/op.ts';
import { openVault, type Vault } from './vault.ts';
import { type Place, soon, Watch } from './watch.ts';
import { within } from '../within.ts';

export class NotSignedIn extends Error {}

export const openLogin = (around: Around, vault: Vault = openVault()): Login => ({
  async login(script, page, name) {
    const tab = around.browser.tabOf(page);
    if (tab === undefined) throw new Error('The tab of this page is closed.');
    const signingIn = new SigningIn(around, vault, script, page, tab, name);
    try {
      await signingIn.run();
    } finally {
      signingIn.end();
    }
  },
});

/** A login that is not for this page is said only after this: the page may be on its way to the one it is for. */
const CHOICE_MS = 1_000;
const LOOK_EVERY_MS = 100;
/** Pages with a check of their own keep the button back for a moment, and Enter does nothing until then. */
const HELD_BACK_MS = 3_000;
/** Many pages send a code by themselves when the last digit is there. */
const SENDS_ITSELF_MS = 400;
/** A busy browser, or the input of other tabs, can keep Enter back. */
const ARRIVES_MS = 15_000;
/** How long the page is looked for that Enter was pressed in. It may show a question now, and answer nothing. */
const GONE_MS = 5_000;
const TRIES = 6;
/** A page that is busy cannot say it. It is asked again. */
const VOUCHES_MS = 2_000;

interface Typing {
  readonly field: LoginField;
  readonly at: number;
  readonly text: string;
}
type Told = LoginFact extends infer Fact ? (Fact extends LoginFact ? Omit<Fact, 'about' | 'site'> : never) : never;

function withoutPage(told: Told): Told {
  const hidden = <T extends object>(one: T): T => ({
    ...one,
    ...('address' in one && typeof one.address === 'string' && { address: siteOnly(one.address) }),
    ...('title' in one && { title: '(marked secret)' }),
    ...('says' in one && { says: undefined }),
  });
  return told.is === 'filled in' ? { ...told, next: hidden(told.next) } : hidden(told);
}
const siteOnly = (address: string): string => (URL.canParse(address) ? `${new URL(address).origin}/` : '');

const shown = ({ name, user }: SavedLogin): SavedLogin => ({ name, user });
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

class SigningIn {
  readonly #around: Around;
  readonly #vault: Vault;
  readonly #script: Script;
  readonly #page: Page;
  readonly #tab: TabId;
  readonly #name: string | undefined;
  readonly #watch: Watch;
  #logins: readonly Saved[] = [];
  #login: Saved | undefined;
  #password: string | undefined;
  #isKnown = false;
  readonly #filled = new Set<LoginField>();
  readonly #sent = new Set<LoginField>();
  readonly #addresses = new Set<string>();
  #before: Progress['before'];
  /**
   * The document in which Enter was pressed, as it was before that. Until it is known that the page has it: when the
   * browser cuts the connection just then, the same page is looked at again, and may have sent its form already.
   */
  #pressed: Pick<Look, 'document' | 'enters' | 'leaves'> | undefined;

  constructor(around: Around, vault: Vault, script: Script, page: Page, tab: TabId, name: string | undefined) {
    this.#around = around;
    this.#vault = vault;
    this.#script = script;
    this.#page = page;
    this.#tab = tab;
    this.#name = name;
    this.#watch = new Watch(page, around.browser);
  }

  end(): void {
    this.#watch.end();
  }

  async run(): Promise<void> {
    let began = Date.now();
    try {
      this.#logins = await this.#vault.list(this.#script.stopped);
    } catch (error) {
      if (error instanceof VaultFailed) this.#refuse({ is: 'vault failed', error: error.message });
      throw error;
    }
    // What the page asks the person is answered now, as before a click. Until then it stands still.
    await this.#around.browser.use(this.#tab, 'acts');
    for (let tries = 0; tries < TRIES; tries++) {
      const next = await this.#next(began);
      const done = 'is' in next ? next : await this.#fill(next);
      if (typeof done === 'object') return this.#finish(done);
      if (done === false) continue;
      tries = 0;
      began = done;
    }
    this.#finish({ is: 'still asks', says: undefined });
  }

  /** The address alone does not say it: past a warning, anybody can have made the page that stands there. */
  readonly #may = (address: string): boolean =>
    this.#login !== undefined &&
    this.#isKnown &&
    !this.#around.browser.wentPast(this.#tab) &&
    mayGoTo(this.#login, address);
  async #isVouched(): Promise<boolean> {
    const isKnown = await within(VOUCHES_MS, this.#around.browser.vouches(this.#tab));
    if (isKnown === false && this.#filled.size === 0) this.#refuse({ is: 'not known', address: this.#page.url() });
    return isKnown === true;
  }
  get #progress(): Progress {
    return { filled: this.#filled, sent: this.#sent, before: this.#before, addresses: this.#addresses };
  }

  async #next(began: number): Promise<Turn<Place> | AfterLogin> {
    for (;;) {
      this.#script.stopped.throwIfAborted();
      if (this.#page.isClosed()) return { is: 'tab closed' };
      const waited = Date.now() - began;
      // Again at each look: a script may call login() while the page is still on its way there.
      if (this.#filled.size === 0) this.#choose(waited);
      this.#isKnown = !this.#login || (await this.#isVouched());
      const looked = await this.#watch.look(this.#may);
      const seen = this.#isKnown ? looked : { ...looked, isSilent: true };
      const turn = turnIn(seen, this.#progress);
      if (turn && isReady(turn, seen, waited)) return turn;
      const end = turn || !this.#login ? undefined : outcome(seen, this.#progress, waited, this.#may);
      if (end === 'no field') this.#refuse({ is: 'no field' });
      if (end === 'no answer') this.#refuse({ is: 'no answer' });
      if (end) return end;
      await pause(LOOK_EVERY_MS);
    }
  }

  #choose(waited: number): void {
    const address = this.#page.url();
    if (this.#around.browser.wentPast(this.#tab)) this.#refuse({ is: 'went past a warning', address });
    const choice = choose(this.#logins, address, this.#name);
    this.#login = choice.is === 'one' ? choice.login : undefined;
    if (choice.is === 'one' || waited < CHOICE_MS) return;
    if (choice.is === 'not secure') this.#refuse({ is: 'not secure', address }, choice.site);
    const there = (choice.is === 'several saved' ? choice.there : this.#logins).map(shown);
    if (choice.is === 'no such login') this.#refuse({ is: 'no such login', asked: this.#name ?? '', there });
    this.#refuse({ is: choice.is, there });
  }

  async #fill({ place, parts }: Turn<Place>): Promise<number | false | AfterLogin> {
    const { fields, forms, origins } = place.look;
    const sendsTo = (at: number): string | undefined => forms[fields[at]?.form ?? -1]?.sendsTo;
    for (const { field, at } of parts.toReversed()) {
      const address = at.map(sendsTo).find((one) => one !== undefined && !this.#may(one));
      if (address === undefined) continue;
      if (this.#filled.size === 0) this.#refuse({ is: 'sends elsewhere', address });
      return { is: 'sends elsewhere', missing: field, address };
    }
    const typing = await this.#read(parts);
    if ('is' in typing) return typing;
    this.#addresses.add(withoutQuery(this.#page.url()));
    for (const { field, at, text } of typing) {
      this.#script.stopped.throwIfAborted();
      if (this.#around.browser.wentPast(this.#tab)) return false;
      const given = { at, text, origins, sendsTo: sendsTo(at) };
      const done = await place.ask((found, what) => found.fill(what), given);
      if (done === 'typed') this.#filled.add(field);
      else if (done !== 'kept' || field !== 'user name') return false;
    }
    const sent = await this.#send(place, typing, sendsTo(typing.at(-1)?.at ?? -1));
    if (sent === false) return false;
    for (const { field } of typing) this.#sent.add(field);
    this.#before = place.look;
    this.#pressed = undefined;
    return sent;
  }

  /** What the page asks for. Asked of the vault only now, when there is a field that may get it. */
  async #read(parts: Turn<Place>['parts']): Promise<readonly Typing[] | AfterLogin> {
    const typing: Typing[] = [];
    for (const { field, at } of parts) {
      const [first = -1] = at;
      const text = field === 'user name' ? this.#login?.user : await this.#secret(field);
      if (typeof text === 'object') return text;
      if (text !== undefined && text.length === at.length)
        typing.push(...at.map((one, index) => ({ field, at: one, text: text.charAt(index) })));
      else if (text !== undefined) typing.push({ field, at: first, text });
      // Some pages ask for all at once, and need the code only from those who have one.
      else if (field === 'code' && typing.length === 0) return { is: 'no code saved' };
    }
    return typing.length > 0 ? typing : { is: 'still asks', says: undefined };
  }

  async #secret(field: 'password' | 'code'): Promise<string | undefined | AfterLogin> {
    if (field === 'password' && this.#password !== undefined) return this.#password;
    if (!this.#login) return undefined;
    try {
      const text = await this.#vault[field](this.#login, this.#script.stopped);
      if (text !== undefined) this.#around.secret(text, this.#tab);
      else if (field === 'password') throw new VaultFailed('none is saved in this login.');
      if (field === 'password') this.#password = text;
      return text;
    } catch (error) {
      if (!(error instanceof VaultFailed)) throw error;
      if (this.#filled.size === 0) this.#refuse({ is: 'vault failed', error: error.message });
      return { is: 'not read', missing: field, error: error.message };
    }
  }

  /**
   * Presses Enter in the last field, as a person does, and gives the time of that. False: the page changed what was
   * typed, or where it goes.
   */
  async #send(place: Place, typing: readonly Typing[], sendsTo: string | undefined): Promise<number | false> {
    const last = typing.at(-1);
    const at = typing.map((one) => one.at);
    const before = this.#pressed?.document === place.look.document ? this.#pressed : place.look;
    const { document, enters, leaves } = before;
    const began = Date.now();
    let sent = began;
    let isOnItsWay = false;
    const mayEnter = async (): Promise<boolean> => {
      this.#script.stopped.throwIfAborted();
      if ((await place.ask((found, filled) => found.press(filled), { at, sendsTo, enters })) !== true) return false;
      this.#pressed = { document, enters, leaves };
      sent = Date.now();
      return true;
    };
    for (let presses = 0; ; await pause(LOOK_EVERY_MS / 2)) {
      this.#script.stopped.throwIfAborted();
      const now = await place.ask((found, filled) => found.now(filled), at);
      if (!now) {
        if (await this.#isGone(place)) return sent;
        // It only took too long to answer. Whoever begins again now presses a second one behind the first.
        if (isOnItsWay && Date.now() - sent < ARRIVES_MS) continue;
        return false;
      }
      if (now.enters > enters || now.leaves > leaves) return sent;
      if (now.isEmpty) return last?.field === 'code' && sent;
      if (now.sendsTo !== sendsTo) return false;
      const waited = Date.now() - began;
      const mayGoByItself = last?.field === 'code' && (waited < SENDS_ITSELF_MS || this.#watch.waitsForServer);
      if ((mayGoByItself || now.isHeldBack) && waited < HELD_BACK_MS) continue;
      // Never a second one meanwhile: it could reach the page after this one.
      if (isOnItsWay && Date.now() - sent < ARRIVES_MS) continue;
      // The page gets no keys now. It still asks then, and that is said. To see it takes as long as after an Enter.
      if (isOnItsWay) return Date.now();
      if (presses++ === 3) return sent;
      isOnItsWay = true;
      sent = Date.now();
      const entering = this.#around.browser.enter(this.#tab, mayEnter).finally(() => (isOnItsWay = false));
      await soon(entering);
    }
  }

  async #isGone(place: Place): Promise<boolean> {
    const began = Date.now();
    while (Date.now() - began < GONE_MS) {
      const { top, places } = await this.#watch.look(this.#may);
      if (places.some(({ look }) => look.document === place.look.document)) return false;
      if (top) return true;
      await pause(LOOK_EVERY_MS);
    }
    return true;
  }

  #tell(told: Told, site = siteOf(this.#page.url())): void {
    const said = this.#around.isSecret(this.#tab) ? withoutPage(told) : told;
    this.#script.tell({ about: 'login', site, ...said });
  }

  #refuse(told: Told, site?: string): never {
    this.#tell(told, site);
    throw new NotSignedIn('login() filled in nothing.');
  }

  #finish(next: AfterLogin): void {
    const login = shown(this.#login ?? { name: '', user: undefined });
    const filled = (['user name', 'password', 'code'] as const).filter((field) => this.#filled.has(field));
    this.#tell({ is: 'filled in', login, filled, next });
    const mayBeIn = next.is === 'asks no more' || next.is === 'not known' || next.is === 'tab closed';
    if (!mayBeIn || filled.every((field) => field === 'user name')) throw new NotSignedIn('login() did not sign in.');
  }
}
