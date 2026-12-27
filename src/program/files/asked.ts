// What pages of one script asked the browser to download, held against what it started. The browser says nothing about the
// rest. Chrome takes ten from one page in a second and drops the others. Vivaldi asks the person first, unless it is set
// otherwise, and until then nothing has begun.
import type { Page, Request } from 'playwright-core';
import type { Answer } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { Item } from './item.ts';

interface Address {
  readonly tab: TabId;
  readonly url: string;
}

/** The browser's list cuts them, and an address can have the whole file in it. */
const LONGEST = 2_000;
const short = (url: string): string => url.slice(0, LONGEST);
/** A page can ask in a loop. */
const MOST = 1_000;

export class Asked {
  readonly #byPage: Address[] = [];
  /** The server's answer was a file, and the browser broke it off, as it does when it makes a download of it. */
  readonly #brokenOff: Address[] = [];
  readonly #started: { readonly url: string; readonly finalUrl: string }[] = [];

  byPage(tab: TabId, url: string): void {
    if (this.#byPage.length < MOST) this.#byPage.push({ tab, url: short(url) });
  }
  brokenOff(tab: TabId, url: string): void {
    if (this.#brokenOff.length < MOST) this.#brokenOff.push({ tab, url: short(url) });
  }
  started({ url, finalUrl }: Item): void {
    this.#started.push({ url: short(url), finalUrl: short(finalUrl) });
  }

  notStarted(): ReadonlyMap<TabId, readonly string[]> {
    const missing = new Map<TabId, string[]>();
    const add = ({ tab, url }: Address): void => void missing.set(tab, [...(missing.get(tab) ?? []), url]);
    // a page can ask for one address many times
    const left = this.#started.map(({ url }) => url);
    for (const one of this.#byPage) {
      const at = left.indexOf(one.url);
      if (at < 0) add(one);
      else left.splice(at, 1);
    }
    for (const one of this.#brokenOff)
      if (!this.#started.some(({ finalUrl }) => finalUrl === one.url) && !missing.get(one.tab)?.includes(one.url))
        add(one);
    return missing;
  }
}

/** Browsers show these themselves. */
const SHOWN = /^(text|image|audio|video)\/|\b(html|xml|json|javascript|pdf)\b/i;

/** Whether the browser made a download of what a page or a frame went to, or would like to. */
export function wasFile(error: string | undefined, { status, disposition, type }: Answer): boolean {
  if (error !== 'net::ERR_ABORTED' || status < 200 || status > 299) return false;
  return /^\s*attachment/i.test(disposition) || (type !== '' && !SHOWN.test(type));
}

export async function gotFile(request: Request): Promise<boolean> {
  if (!request.isNavigationRequest()) return false;
  const response = await request.response();
  if (!response) return false;
  const { 'content-disposition': disposition = '', 'content-type': type = '' } = response.headers();
  return wasFile(request.failure()?.errorText, { status: response.status(), disposition, type });
}

/** A window that has shown nothing yet has none for Playwright. The browser itself tells of that one. */
export function pageOf(request: Request): Page | undefined {
  try {
    return request.frame().page();
  } catch {
    return undefined;
  }
}
