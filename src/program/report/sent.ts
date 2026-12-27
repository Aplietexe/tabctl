// What pages sent because of what a script did, and what became of it. From the debugger's events: the page does not know.
import type { Page, Request, Response } from 'playwright-core';
import type { Open, Sent } from '../../shared/facts/common.ts';
import { sameSite } from '../../shared/site.ts';
import { comesFor } from '../pages.ts';
import type { Unfinished } from '../pages.ts';
import { within } from '../within.ts';

/** What a click started can take a moment to be sent. */
export const AFTERWARDS = 3_000;
const READS = /^(GET|HEAD|OPTIONS)$/;
const KINDS = /^(document|fetch|xhr)$/;
/** Before there was a connection. After any other error the server may have got it. */
const NEVER_LEFT =
  /ERR_(NAME_|DNS_|ADDRESS_|CONNECTION_REFUSED|CONNECTION_FAILED|CONNECTION_TIMED_OUT|INTERNET_DISCONNECTED|PROXY_|SSL_|CERT_|BLOCKED_BY_(CLIENT|ADMINISTRATOR|CSP)|UNSAFE_PORT|NETWORK_ACCESS_DENIED|ACCESS_DENIED)/;
export const reached = (error: string): 'no' | 'maybe' => (NEVER_LEFT.test(error) ? 'no' : 'maybe');
const WORDS = 1_000;
const BUSY = 10_000;

export type Outcome =
  | { readonly is: 'refused'; readonly request: Sent; readonly status: number; readonly says: string }
  | { readonly is: 'failed'; readonly request: Sent; readonly arrived: 'no' | 'maybe'; readonly error: string };

export class SentBy {
  readonly outcomes: Outcome[] = [];
  readonly #open = new Map<Request, number | undefined>();
  /** The page sends them on its way out and never hears what became of them. Only a refusal says something. */
  readonly #beacons = new Set<Request>();
  readonly #reading = new Set<Promise<void>>();
  readonly #isWhole: (request: Request) => boolean;

  constructor(isWhole: (request: Request) => boolean) {
    this.#isWhole = isWhole;
  }

  /**
   * The page sent this during an action or while code of the script ran there. Only what goes to its own site is about what
   * the script did. `onlySaves`: what only reads tells nothing.
   */
  add(page: Page, request: Request, onlySaves: boolean): void {
    if (!sameSite(request.url(), page.url()) || (onlySaves && READS.test(request.method()))) return;
    if (request.resourceType() === 'ping') this.#beacons.add(request);
    else if (KINDS.test(request.resourceType())) this.#open.set(request, undefined);
  }

  answered(response: Response): void {
    const request = response.request();
    const isBeacon = this.#beacons.delete(request);
    if (!isBeacon && !this.#open.delete(request)) return;
    const comes = isBeacon ? 0 : comesFor(response);
    if (comes) this.#open.set(request, Date.now() + comes);
    if (READS.test(request.method()) || response.status() < 400) return;
    const reading = wordsOf(response).then((says) => {
      this.outcomes.push({ is: 'refused', request: asSent(request), status: response.status(), says });
      this.#reading.delete(reading);
    });
    this.#reading.add(reading);
  }

  finished(request: Request): void {
    this.#open.delete(request);
    this.#beacons.delete(request);
  }
  failed(request: Request): void {
    this.#beacons.delete(request);
    const until = this.#open.get(request);
    // With the start of an answer the server has it, and mostly the page itself did not want the rest.
    if (!this.#open.delete(request) || until !== undefined || READS.test(request.method())) return;
    const error = request.failure()?.errorText ?? 'unknown';
    this.outcomes.push({ is: 'failed', request: asSent(request), arrived: reached(error), error });
  }

  #those(are: (until: number | undefined, request: Request) => boolean): readonly Request[] {
    return [...this.#open].filter(([request, until]) => are(until, request)).map(([request]) => request);
  }
  get unfinished(): Open {
    const now = Date.now();
    const waiting = this.#those((until) => until === undefined);
    const coming = this.#those((until, request) => until !== undefined && until > now && !this.#isWhole(request));
    return asOpen({ waiting, coming });
  }
  get saving(): readonly Sent[] {
    return this.#those((until, request) => until === undefined && !READS.test(request.method())).map(asSent);
  }

  get isQuiet(): boolean {
    return !isOpen(this.unfinished) && this.#beacons.size === 0 && this.#reading.size === 0;
  }
  async read(): Promise<void> {
    await Promise.all(this.#reading);
  }
}

const asSent = (request: Request): Sent => ({ method: request.method(), url: request.url() });
export const asOpen = ({ waiting, coming }: Unfinished): Open => ({
  waiting: waiting.map(asSent),
  coming: coming.map(asSent),
});
export const isOpen = ({ waiting, coming }: Open | Unfinished): boolean => waiting.length + coming.length > 0;

async function wordsOf(response: Response): Promise<string> {
  const { 'content-type': kind = 'text/plain' } = response.headers();
  if (!/text|json|xml/.test(kind)) return '';
  // A page that does not read the answer to its end keeps the browser from giving it. Once it has come, it is only a
  // busy computer that takes its time.
  const isWhole = await within(
    WORDS,
    response.finished().then((error) => !error),
  );
  const text = (isWhole && (await within(BUSY, response.text()))) || '';
  return /html/.test(kind) ? withoutTags(text) : text;
}

const withoutTags = (html: string): string =>
  html
    .replace(/<(script|style|head)\b[^]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .trim();
