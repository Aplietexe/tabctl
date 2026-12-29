// What scripts did in pages and what agents have seen of them. From this an answer says what is different now.
import type { Page, Request } from 'playwright-core';
import { changes } from '../../look/changes.ts';
import { returned, withShown } from '../../look/known.ts';
import { beginning } from '../../look/read.ts';
import type { Read } from '../../look/read.ts';
import type { Line, View } from '../../look/view.ts';
import { refusedFields } from '../../page/facts.ts';
import type { Clean, Name } from '../../shared/answer.ts';
import type { Fact } from '../../shared/facts.ts';
import type { Unread } from '../../shared/facts/page.ts';
import type { Browser } from '../browser.ts';
import { read } from '../look.ts';
import type { Seen } from '../look.ts';
import type { Requests, Unfinished } from '../pages.ts';
import type { Script } from '../scripts/script.ts';
import { within } from '../within.ts';
import { AFTERWARDS, asOpen, isOpen, SentBy } from './sent.ts';

export interface Around {
  readonly browser: Browser;
  readonly requests: Requests;
  clean(script: Script): Clean;
  nameOf(script: Script, page: Page): Name | undefined;
  isSecret(script: Script, page: Page): boolean;
}

interface At {
  readonly view: View;
  readonly address: string;
}

/** What look() gave the script. The agent has seen it only if the script hands it on. */
interface Look extends Read {
  readonly at: At;
  readonly acts: number;
}

interface Here {
  acts: number;
  ended: number;
  /**
   * What the page sends is about what the script did there while an action or code of it goes on in the page, and until this
   * time.
   */
  going: number;
  until: number;
  before: Promise<At | Unread> | undefined;
  was: At | Unread | undefined;
  readonly sent: SentBy;
  opener: Page | undefined;
  looks: readonly Look[];
  known: number;
  readonly unfinished: Map<object, Map<string, { readonly address: string } & Unfinished>>;
  closed: { readonly now: At | Unread | undefined; readonly facts: readonly Fact[] } | undefined;
}

const BEFORE = 10_000;
const ALL = 12_000;
const CLOSING = 3_000;
const NEW = 2;
/** A click is mostly answered at once. An answer that comes this soon is waited for. */
const SOON = 500;
const LOOK = '';

export class Doings {
  readonly #around: Around;
  readonly #seen = new WeakMap<Page, At>();
  readonly #of = new WeakMap<Script, Map<Page, Here>>();
  readonly #now = new WeakMap<Page, Here>();
  readonly #watched = new WeakSet<Page>();

  constructor(around: Around) {
    this.#around = around;
  }

  async act<T>(script: Script, page: Page, run: () => Promise<T>): Promise<T> {
    const here = this.#here(script, page);
    here.acts += 1;
    const { browser } = this.#around;
    const tab = browser.tabOf(page);
    // What it asked the person is answered first. Until then it stands still and nobody can look at it.
    if (tab !== undefined && browser.asks(tab)) await browser.use(tab, 'acts');
    if (!this.#seen.has(page)) here.before ??= this.#view(script, page, BEFORE);
    const { before } = here;
    const was = await before;
    if (here.before === before) here.was ??= was;
    try {
      return await this.runs(script, page, run);
    } finally {
      here.ended = Date.now();
    }
  }

  /** Code of the script in the page. Nobody knows what it does there, so only what the page sends is about it. */
  async runs<T>(script: Script, page: Page, run: () => Promise<T>): Promise<T> {
    const here = this.#here(script, page);
    here.going += 1;
    try {
      return await run();
    } finally {
      here.going -= 1;
      here.until = Date.now() + AFTERWARDS;
    }
  }

  /** A page of the script opened this one. What it sends at once, before anybody acts there, comes from that too. */
  opened(script: Script, page: Page, opener: Page): void {
    const here = this.#here(script, page);
    here.opener = opener;
    here.until = Date.now() + AFTERWARDS;
  }

  looked(script: Script, page: Page, { view }: Seen, read: Read): void {
    const here = this.#here(script, page);
    here.looks = [...here.looks, { ...read, at: { view, address: page.url() }, acts: here.acts }];
    this.hasRead(script, page);
  }
  hasRead(script: Script, page: Page, what?: string): void {
    const { requests } = this.#around;
    const { unfinished } = this.#here(script, page);
    const document = requests.documentOf(page);
    const readings = (what !== undefined && unfinished.get(document)) || new Map();
    unfinished.set(document, readings);
    readings.delete(what ?? LOOK);
    const open = requests.unfinished(page);
    if (isOpen(open)) readings.set(what ?? LOOK, { address: page.url(), ...open });
  }

  /**
   * Another page may come into the tab. The function that comes back is called when that is over. If another one is there,
   * what an agent knows is about what was there before. If the script has acted meanwhile, it may have acted in the new
   * one, and both are compared.
   */
  leaves(page: Page): () => void {
    const { requests } = this.#around;
    const document = requests.documentOf(page);
    const here = this.#now.get(page);
    const acts = here?.acts;
    return () => {
      // Such as goForward() with nowhere to go, or goto() to another place of the same page.
      if (requests.documentOf(page) === document || here?.acts !== acts) return;
      this.#seen.delete(page);
      if (here) Object.assign(here, { before: undefined, was: undefined, looks: [] });
    };
  }

  handedOn(script: Script, text: string): void {
    const pages = this.#of.get(script);
    if (!pages) return;
    // Two tabs can give the same reference to different elements.
    const single = [...pages.values()].flatMap((here) => here.looks).length === 1;
    for (const [page, here] of pages) {
      const has = here.looks.filter((look) => text.includes(look.text) || text.includes(inJson(look.text)));
      const [one] = here.looks;
      if (single && one && !has.length) {
        const shown = returned(one.lines, text);
        if (shown.size) this.#sees(page, here, one, shown);
      }
      for (const look of has) this.#sees(page, here, look);
      here.looks = here.looks.filter((look) => !has.includes(look));
    }
  }

  #sees(page: Page, here: Here, { lines, at, acts }: Look, part?: ReadonlySet<Line>): void {
    const seen = this.#seen.get(page);
    const base = seen ?? here.was;
    const isNew = !base || typeof base === 'string';
    // Such as a search that found nothing. The page is as unknown as before.
    if (isNew && (part || (!lines.length && at.view.length))) return;
    if (isNew || (!part && lines.length === at.view.length)) {
      this.#seen.set(page, at);
      here.known = acts;
      return;
    }
    const now = {
      view: withShown(base.view, at.view, part ?? new Set(lines)),
      address: part ? base.address : at.address,
    };
    if (seen) this.#seen.set(page, now);
    else here.was = now;
    if (changes(base.view, now.view) !== null || base.address !== now.address) here.known = acts;
  }

  /** The script is about to close this tab. Afterwards nobody can be asked. */
  async closing(script: Script, page: Page): Promise<void> {
    const here = this.#of.get(script)?.get(page);
    const tab = this.#nameOf(script, page);
    if (!here || !tab) return;
    const facts = here.acts ? await this.#fields(page, tab, true, CLOSING) : [];
    await here.sent.read();
    const now = here.acts ? await this.#view(script, page, CLOSING) : undefined;
    const { saving } = here.sent;
    const early: Fact[] = saving.length ? [{ about: 'page', is: 'closed too early', tab, requests: saving }] : [];
    here.closed = { now, facts: [...facts, ...early] };
  }

  async facts(script: Script, open: readonly Page[], failed: boolean): Promise<readonly Fact[]> {
    const all = this.#of.get(script) ?? new Map<Page, Here>();
    await soon([...all.values()]);
    const told = await Promise.all([...all].map(([page, here]) => this.#ofPage(script, page, here)));
    const isUnseen = (page: Page) => !this.#seen.has(page) && page.url() !== 'about:blank';
    const unseen = failed ? script.lastUsed(open.filter(isUnseen)) : [];
    const others = [...all].filter(([page]) => open.includes(page) && !unseen.includes(page));
    const [compared, begun] = await Promise.all([
      Promise.all(others.map(([page, here]) => this.#compared(script, page, here))),
      Promise.all(unseen.slice(0, NEW).map((page) => this.#new(script, page, all.get(page)))),
    ]);
    const left = unseen.filter((_, i) => !begun[i]).flatMap((page) => this.#nameOf(script, page) ?? []);
    const notShown: Fact[] = left.length ? [{ about: 'page', is: 'not shown', tabs: left }] : [];
    for (const page of all.keys()) this.#now.delete(page);
    return [...told.flat(), ...compared.flat(), ...begun.flatMap((facts) => facts ?? []), ...notShown];
  }

  #nameOf(script: Script, page: Page): Name | undefined {
    const around = this.#around;
    const { acts = 0, opener } = this.#of.get(script)?.get(page) ?? {};
    // Until the script acts in it, all that it does comes from the page that opened it.
    if (acts === 0 && opener && around.isSecret(script, opener)) return undefined;
    return around.isSecret(script, page) ? undefined : around.nameOf(script, page);
  }

  async #ofPage(script: Script, page: Page, here: Here): Promise<readonly Fact[]> {
    const tab = this.#nameOf(script, page);
    if (!tab) return [];
    const closed = page.isClosed();
    const outcomes = here.sent.outcomes.map((one): Fact =>
      one.is === 'refused'
        ? { ...one, about: 'page', is: 'refused by server', tab, closed }
        : { ...one, about: 'page', is: 'request failed', tab, closed },
    );
    const fields = closed || !here.acts ? [] : await this.#fields(page, tab, false, CLOSING);
    // Two tabs can have the same address, especially after shortening it.
    const read = readings(here, this.#of.get(script)?.size === 1 ? undefined : tab);
    return [...outcomes, ...fields, ...this.#ofClosed(page, tab, here), ...read];
  }

  #ofClosed(page: Page, tab: Name, { closed, was }: Here): readonly Fact[] {
    if (!closed) return [];
    const { now, facts } = closed;
    if (typeof now !== 'object') return facts;
    const compared = this.#change(page, was, now);
    const { change, wentTo } = compared;
    const isTold = change.is === 'something' || (change.is === 'nothing' && wentTo !== undefined);
    return isTold ? [{ about: 'page', is: 'compared', tab, ...compared, waiting: [], coming: [] }, ...facts] : facts;
  }

  async #compared(script: Script, page: Page, here: Here): Promise<readonly Fact[]> {
    const tab = this.#nameOf(script, page);
    if (!tab) return [];
    const { unfinished } = here.sent;
    if (!here.acts) return isOpen(unfinished) ? [{ about: 'page', is: 'still open', tab, ...unfinished }] : [];
    const now = await this.#view(script, page, ALL);
    const compared = this.#change(page, here.was, now);
    const isKnown = here.known === here.acts && compared.wentTo === undefined;
    if (compared.change.is === 'nothing' && isKnown && !isOpen(unfinished)) return [];
    return [{ about: 'page', is: 'compared', tab, ...compared, ...unfinished }];
  }

  #change(page: Page, was: Here['was'], now: At | Unread): Compared {
    const seen = this.#seen.get(page);
    const before = seen ?? was;
    const since = seen ? 'seen' : 'first action';
    if (typeof now === 'string') {
      const why = page.isClosed() ? 'closed' : now;
      return { since, wentTo: undefined, change: { is: 'unknown', why } };
    }
    if (!before || typeof before === 'string') {
      this.#seen.set(page, now);
      const view = beginning(now.view).text;
      const change = { is: 'not compared', why: before ?? 'left', address: now.address, view } as const;
      return { since, wentTo: undefined, change };
    }
    const wentTo = before.address === now.address ? undefined : now.address;
    const lines = changes(before.view, now.view);
    if (lines !== null || wentTo !== undefined) this.#seen.set(page, now);
    return { since, wentTo, change: lines === null ? { is: 'nothing' } : { is: 'something', lines } };
  }

  async #new(script: Script, page: Page, here: Here | undefined): Promise<readonly Fact[] | undefined> {
    const tab = this.#nameOf(script, page);
    if (!tab) return undefined;
    const now = await this.#view(script, page, ALL);
    if (typeof now === 'string') return undefined;
    this.#seen.set(page, now);
    const unfinished = asOpen(this.#around.requests.unfinished(page));
    const title = await page.title().catch(() => '');
    const { text, lines } = beginning(now.view);
    const { address } = now;
    const start: Fact = { about: 'page', is: 'new', tab, address, title, view: text, ...unfinished };
    const was = typeof here?.was === 'object' ? here.was.view : undefined;
    const below = was && changes(withShown(was, now.view, new Set(lines)), now.view);
    if (!below || lines.length === now.view.length) return [start];
    const change = { is: 'something', lines: below } as const;
    const about = { since: 'first action', wentTo: undefined, waiting: [], coming: [] } as const;
    return [start, { about: 'page', is: 'compared', tab, ...about, change }];
  }

  async #view(script: Script, page: Page, limit: number): Promise<At | Unread> {
    const { browser } = this.#around;
    const until = Date.now() + limit;
    const seen = await within(limit, read(browser, page, this.#around.clean(script), limit));
    if (seen) return { view: seen.view, address: page.url() };
    // Playwright and the timer here give up in the same moment.
    return Date.now() > until - 100 ? 'too slow' : 'not readable';
  }

  async #fields(page: Page, tab: Name, closed: boolean, limit: number): Promise<readonly Fact[]> {
    const id = this.#around.browser.tabOf(page);
    const all = id === undefined ? undefined : await within(limit, this.#around.browser.read(id, refusedFields));
    return (all ?? []).flat().map((one) => ({ about: 'page', is: 'field refused', tab, closed, ...one }));
  }

  #here(script: Script, page: Page): Here {
    const all = this.#of.get(script) ?? new Map<Page, Here>();
    this.#of.set(script, all);
    const here = all.get(page) ?? {
      acts: 0,
      ended: 0,
      going: 0,
      until: 0,
      before: undefined,
      was: undefined,
      sent: new SentBy((request) => this.#around.requests.isWhole(request)),
      opener: undefined,
      looks: [],
      known: 0,
      unfinished: new Map(),
      closed: undefined,
    };
    all.set(page, here);
    this.#now.set(page, here);
    this.#watch(page);
    return here;
  }

  #watch(page: Page): void {
    if (this.#watched.has(page)) return;
    this.#watched.add(page);
    page.on('request', (request: Request) => {
      const here = this.#now.get(page);
      if (!here || (here.going === 0 && Date.now() >= here.until)) return;
      // Without an action nothing is compared, so nothing depends on what the page still reads.
      here.sent.add(page, request, here.acts === 0 || this.#around.requests.isPoll(page, request));
    });
    page.on('response', (response) => this.#now.get(page)?.sent.answered(response));
    page.on('requestfinished', (request) => this.#now.get(page)?.sent.finished(request));
    page.on('requestfailed', (request) => this.#now.get(page)?.sent.failed(request));
  }
}

type Compared = Pick<Extract<Fact, { is: 'compared' }>, 'since' | 'wentTo' | 'change'>;

const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

const readings = ({ unfinished }: Here, tab: Name | undefined): readonly Fact[] =>
  [...unfinished.values()].flatMap((all) => {
    const [first] = all.values();
    if (!first) return [];
    const waiting = new Set([...all.values()].flatMap((one) => one.waiting));
    const coming = new Set([...all.values()].flatMap((one) => one.coming)).difference(waiting);
    const open = asOpen({ waiting: [...waiting], coming: [...coming] });
    return [{ about: 'page', is: 'read while loading', ...(tab && { tab }), address: first.address, ...open }];
  });

async function soon(all: readonly Here[]): Promise<void> {
  const isWaitedFor = ({ ended, until, sent }: Here): boolean => {
    const now = Date.now();
    // What a click started comes a moment after the click.
    return now - ended < SOON / 10 || (now < until - AFTERWARDS + SOON && !sent.isQuiet);
  };
  while (all.some(isWaitedFor)) await new Promise((next) => setTimeout(next, 20));
  await Promise.all(all.map(({ sent }) => sent.read()));
}
