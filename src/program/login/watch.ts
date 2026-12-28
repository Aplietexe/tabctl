import type { Frame, Page, Request } from 'playwright-core';
import { type Found, type Look, lookForLogin } from '../../page/login.ts';
import type { Browser, Found as Handle } from '../browser.ts';
import type { Shown } from './progress.ts';

export interface Place {
  readonly look: Look;
  /** Undefined: the document is gone, or the browser cut the connection on the way. Then it may be done all the same. */
  ask<Given, Result>(run: (found: Found, given: Given) => Result, given: Given): Promise<Result | undefined>;
}

/** A page that shows a question or computes something does not answer. */
const ANSWER_MS = 2_000;
/** Some requests stay open for as long as the page does. */
const REQUEST_MS = 8_000;
/** A request that begins this soon after a change belongs to it: the page passes on what was just done there. */
const BELONGS_MS = 500;
const COUNTED = new Set(['document', 'xhr', 'fetch']);

export class Watch {
  readonly #page: Page;
  readonly #browser: Browser;
  readonly #requests = new Map<Request, number>();
  #handles: Handle<Found>[] = [];
  #last = '';
  #changed = Date.now();

  constructor(page: Page, browser: Browser) {
    this.#page = page;
    this.#browser = browser;
    page.on('request', this.#began);
    page.on('requestfinished', this.#ended);
    page.on('requestfailed', this.#ended);
  }

  end(): void {
    this.#page.off('request', this.#began);
    this.#page.off('requestfinished', this.#ended);
    this.#page.off('requestfailed', this.#ended);
    this.#letGo();
  }

  /** `may`: which addresses may get the login. What an earlier look found cannot be asked any more. */
  async look(may: (address: string) => boolean): Promise<Shown<Place>> {
    this.#letGo();
    const main = this.#page.mainFrame();
    const frames = this.#page.frames().filter((frame) => {
      const url = frame.url();
      // These two belong to whoever made them, which is seen inside.
      return frame === main || url === '' || /^(about|blob):/.test(url) || may(url);
    });
    const began = Date.now();
    const all = await Promise.all(
      frames.map(async (frame) => {
        const place = await this.#lookAt(frame);
        // One that is gone meanwhile says so at once.
        return { frame, place, isSilent: !place && Date.now() - began >= ANSWER_MS };
      }),
    );
    const top = all.find(({ frame }) => frame === main)?.place?.look;
    const places: Place[] = [];
    for (const { frame, place } of all) {
      if (!place?.look.origins.every(may)) continue;
      if (frame === main || place.look.fields.length === 0 || (await this.#isShown(frame))) places.push(place);
    }
    const address = this.#page.url();
    const now = JSON.stringify([
      address,
      top?.document,
      top?.size,
      places.map(({ look }) => [look.document, look.size, look.says, look.fields]),
    ]);
    if (now !== this.#last) this.#changed = Date.now();
    this.#last = now;
    return {
      address,
      top,
      places,
      quietMs: Math.max(0, began - this.#changed),
      isBusy: top?.isLoading === true || this.waitsForServer,
      isSilent: !top || all.some(({ isSilent }) => isSilent),
    };
  }

  get waitsForServer(): boolean {
    return [...this.#requests.values()].some((began) => Date.now() - began < REQUEST_MS);
  }

  async #lookAt(frame: Frame): Promise<Place | undefined> {
    const handle = await soon(this.#browser.findIn(frame, lookForLogin));
    if (!handle) return undefined;
    this.#handles.push(handle);
    const look = await soon(handle.evaluate((found) => found.look, undefined));
    return look && { look, ask: (run, given) => soon(handle.evaluate(run, given)) };
  }

  /** Sites keep frames that nobody sees, to find out whether someone is signed in. */
  async #isShown(frame: Frame): Promise<boolean> {
    const element = await soon(frame.frameElement());
    const isShown = element && (await soon(element.isVisible()));
    void element?.dispose().catch(() => {});
    return isShown === true;
  }

  #letGo(): void {
    for (const handle of this.#handles.splice(0)) handle.dispose();
  }

  readonly #began = (request: Request): void => {
    if (COUNTED.has(request.resourceType())) this.#requests.set(request, Date.now());
  };
  readonly #ended = (request: Request): void => {
    const began = this.#requests.get(request);
    this.#requests.delete(request);
    // What the server said is on the page only a moment later. Requests that a page sends all the time do not count.
    if (began !== undefined && began - this.#changed < BELONGS_MS) this.#changed = Date.now();
  };
}

export async function soon<T>(asked: Promise<T>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(done, ANSWER_MS, undefined);
  });
  try {
    return await Promise.race([asked.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}
