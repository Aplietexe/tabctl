// What the program itself wants of pages: when one can be read, and what it still waits for. All of it happens where the
// page cannot notice.
import type { Page, Request, Response } from 'playwright-core';
import { canGrow } from '../page/loaded.ts';
import type { Browser } from './browser.ts';
import { beganAt, onDocument } from './relay/inside.ts';

interface Sent {
  readonly key: string;
  /** As it looked when it began (isPoll). */
  readonly poll: boolean;
  readonly began: number;
  firstWaitEndedAt?: number;
  /** When the server began to answer, and for how long more of that can come. */
  answered: { readonly at: number; readonly comes: number } | undefined;
}
/** Code of a page asked for something at that time, or what was asked for at that time has come to its end. */
interface Mark {
  readonly is: 'asked' | 'came';
  readonly what: string;
  readonly at: number;
  readonly heard: number;
}
/** What a tab shows until it gets another page. */
interface Document {
  /**
   * What the page asked for last time and got only after longer than anybody waits. One that is answered soon takes it out
   * again: many pages send everything to one address, and one slow answer says nothing about the others.
   */
  readonly polls: Set<string>;
}
/** `waiting`: no server has answered. `coming`: the answer has begun and goes on. */
export interface Unfinished {
  readonly waiting: readonly Request[];
  readonly coming: readonly Request[];
}

/** Requests that are under way, of each page. From the debugger's events: the page does not know. */
export class Requests {
  readonly #open = new WeakMap<Page, Map<Request, Sent>>();
  readonly #documents = new WeakMap<Page, Document>();
  /** Addresses of those that the browser gave up because nobody told it a name and a password. */
  readonly #noLogin = new WeakMap<Page, Set<string>>();
  readonly #marks = new WeakMap<Page, readonly Mark[]>();
  readonly #isWhole = new WeakMap<Request, () => boolean>();
  readonly #beganAt: (request: Request) => number;

  constructor(began = beganAt) {
    this.#beganAt = began;
  }

  /** From here on, and before the page asks for anything. */
  watch(page: Page): void {
    if (this.#open.has(page)) return;
    const open = new Map<Request, Sent>();
    this.#open.set(page, open);
    onDocument(page, () => this.#documents.set(page, { polls: new Set() }));
    page.on('request', (request) => {
      if (!bringsText(request)) return;
      if (/^(fetch|xhr)$/.test(request.resourceType())) this.#asked(page, request);
      const now = Date.now();
      const poll = this.isPoll(page, request);
      open.set(request, { key: keyOf(request), poll, began: now, answered: undefined });
    });
    const took = ({ key, began }: Sent, answered: boolean): void => {
      const { polls } = this.documentOf(page);
      if (Date.now() - began > LATE) polls.add(key);
      else if (answered) polls.delete(key);
    };
    page.on('response', (response) => {
      const request = response.request();
      const sent = open.get(request);
      if (!sent) return;
      const comes = comesFor(response);
      if (comes === 0) {
        open.delete(request);
        this.#hasNoEnd(page, request);
      }
      sent.answered = { at: Date.now(), comes };
      took(sent, true);
    });
    const ended = (request: Request): void => {
      const sent = open.get(request);
      if (sent && !sent.answered) took(sent, false);
      open.delete(request);
    };
    page.on('requestfinished', ended);
    page.on('requestfailed', (request) => {
      ended(request);
      if (!request.failure()?.errorText.includes('ERR_INVALID_AUTH_CREDENTIALS')) return;
      this.#noLogin.set(page, (this.#noLogin.get(page) ?? new Set()).add(request.url()));
    });
  }

  /** The browser says that what began at this time came to its end. Workers of the page ask too, and nobody told of those. */
  came(page: Page, method: string, url: string, at: number): void {
    this.#mark(page, { is: 'came', what: whatOf(method, url), at });
  }
  /** All of its answer is there, also if the page does not read it. */
  isWhole(request: Request): boolean {
    return this.#isWhole.get(request)?.() ?? false;
  }
  #asked(page: Page, request: Request): void {
    const what = whatOf(request.method(), request.url());
    const at = this.#beganAt(request);
    this.#mark(page, { is: 'asked', what, at });
    // Of several that began together nobody says which one has ended, before all have.
    this.#isWhole.set(request, () => {
      const marks = (this.#marks.get(page) ?? []).filter((mark) => mark.what === what);
      const asked = marks.flatMap((mark) => (mark.is === 'asked' && Math.abs(mark.at - at) < LATER ? [mark.at] : []));
      const [first, last] = [Math.min(at, ...asked) - SAME, Math.max(at, ...asked) + LATER];
      const came = marks.filter((mark) => mark.is === 'came' && mark.at > first && mark.at < last);
      return came.length >= Math.max(1, asked.length);
    });
  }
  /** Nobody waits for its end, and others that went to the same address do not either. */
  #hasNoEnd(page: Page, request: Request): void {
    const [what, at] = [whatOf(request.method(), request.url()), this.#beganAt(request)];
    const isIt = (mark: Mark): boolean => mark.is === 'asked' && mark.what === what && mark.at === at;
    const others = this.#marks.get(page)?.filter((mark) => !isIt(mark));
    if (others) this.#marks.set(page, others);
  }
  #mark(page: Page, mark: Omit<Mark, 'heard'>): void {
    const heard = Date.now();
    const known = (this.#marks.get(page) ?? []).filter((one) => heard - one.heard < KEPT);
    this.#marks.set(page, [...known, { ...mark, heard }]);
  }

  /** The same one until the tab gets another page. An address that only changes is no other page. */
  documentOf(page: Page): Document {
    const known = this.#documents.get(page) ?? { polls: new Set() };
    this.#documents.set(page, known);
    return known;
  }
  /** The page has asked for this before, and the server took its time: it answers when there is something new. */
  isPoll(page: Page, request: Request): boolean {
    return this.documentOf(page).polls.has(keyOf(request));
  }

  /** What can still bring text. After ten seconds nobody waits any more: most of what takes longer has no end. */
  unfinished(page: Page): Unfinished {
    const now = Date.now();
    const waiting = this.#those(
      page,
      ({ began, firstWaitEndedAt, answered }) => !answered && now - (firstWaitEndedAt ?? began) < LATE,
    );
    const coming = this.#those(
      page,
      ({ answered }) => answered !== undefined && now - answered.at < answered.comes,
    ).filter((request) => !this.isWhole(request));
    return { waiting, coming };
  }
  /** Somebody waited for these as long as anybody does, and has to hear of them now. */
  waitedFor(page: Page): void {
    const now = Date.now();
    for (const sent of this.#open.get(page)?.values() ?? [])
      if (!sent.answered) sent.firstWaitEndedAt ??= Math.min(now, sent.began + LATE);
  }
  /** The browser wants a name and a password for this address, and has none. */
  needsLogin(page: Page, url: string): boolean {
    const isOpen = this.#those(page, ({ answered }) => !answered).some((request) => request.url() === url);
    return isOpen || !!this.#noLogin.get(page)?.has(url);
  }
  /** More text can come. */
  loading(page: Page): boolean {
    const now = Date.now();
    const loading = ({ began, answered }: Sent) => (answered ? now - answered.at < UNREAD : now - began < LATE);
    return this.#those(page, loading).length > 0;
  }

  #those(page: Page, are: (sent: Sent) => boolean): readonly Request[] {
    return [...(this.#open.get(page) ?? [])].filter(([, sent]) => !sent.poll && are(sent)).map(([request]) => request);
  }
}

const BRINGS_TEXT = new Set(['document', 'script', 'fetch', 'xhr']);
/** Extensions of the person load files of their own into pages. */
const bringsText = (request: Request): boolean =>
  BRINGS_TEXT.has(request.resourceType()) && /^https?:/.test(request.url());
const whatOf = (method: string, url: string): string => `${method} ${url.replace(/#.*/s, '')}`;
const keyOf = (request: Request): string => `${request.method()} ${request.url().replace(/[?#].*/s, '')}`;

/** The browser notes the start of a request later than its page. On a busy computer that takes some time. */
const LATER = 1_000;
/** What two processes can take for the same time. */
const SAME = 20;
const KEPT = 60_000;
/** Nobody waits longer for an answer, or for the rest of one. */
const LATE = 10_000;
/** An answer that is still on its way after this may never be read. */
const UNREAD = 2_000;
/** This much is there at once. A request that does not end after that is one whose answer the page does not read. */
const SMALL = 100_000;

/** How long more of an answer can come after its start. A stream of events has no end, and no text of the page waits for it. */
export function comesFor(response: Response): number {
  const { 'content-type': type = '', 'content-length': length } = response.headers();
  if (type.includes('text/event-stream')) return 0;
  return length !== undefined && Number(length) <= SMALL ? UNREAD : LATE;
}

const EVERY = 100;
const STILL = 500;
const NEARLY_EMPTY = { under: 40, wait: 3_000 };
/** Of a page that never stops loading. */
const ENOUGH = { over: 200, wait: 2_000 };
const LONGEST = 10_000;

/** Until its content has settled, at most 10 seconds. */
export async function settled(browser: Browser, page: Page, requests: Requests, stopped?: AbortSignal): Promise<void> {
  const began = Date.now();
  let length = -1;
  let since = began;
  let grows: boolean | undefined;
  while (Date.now() - began < LONGEST && !page.isClosed() && !stopped?.aborted) {
    const now = await textLength(page, LONGEST - (Date.now() - began));
    // A clock or a counter on the page changes its text for ever.
    if (Math.abs(now - length) > Math.max(5, length / 100)) since = Date.now();
    length = now;
    const still = Date.now() - since;
    const loading = requests.loading(page);
    if (!loading && still >= STILL) {
      if (length >= NEARLY_EMPTY.under || still >= NEARLY_EMPTY.wait) return;
      const tab = browser.tabOf(page);
      grows ??= tab === undefined || (await browser.read(tab, canGrow, null, STILL).catch(() => []))[0];
      if (grows === false) return;
    }
    if (loading && length > ENOUGH.over && still >= ENOUGH.wait) return;
    await new Promise((next) => setTimeout(next, EVERY));
  }
  requests.waitedFor(page);
}

async function textLength(page: Page, timeout: number): Promise<number> {
  try {
    return (await page.locator('body').innerText({ timeout: Math.max(1, timeout) })).trim().length;
  } catch {
    return 0;
  }
}
