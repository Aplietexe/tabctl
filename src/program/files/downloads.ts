// The downloads of the pages that scripts use. The page says which tab it was, the browser's own list says what became of
// the file. Neither knows the other, but the browser tells of both in one go: first the page's word, directly after it the
// list's. Seen in 97 of 97 downloads, also with 12 tabs and the person at one address, and in tabs that closed at once.
//
// What the list has and no page of a script announced is the person's. It is forgotten in the same moment.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { rename } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FileFact, Unfinished } from '../../shared/facts/file.ts';
import { privateFolder } from '../../shared/home.ts';
import type { TabId } from '../../shared/names.ts';
import type { TabEvent } from '../browser.ts';
import { isObject } from '../messages.ts';
import type { Around, Script, Write } from '../seams.ts';
import { Asked, gotFile, pageOf, wasFile } from './asked.ts';
import { copyWhole, whyNot } from './copy.ts';
import { type Item, itemOf, look, NOT_YET, type Patience, sameAddress, type Since } from './item.ts';

/** The browser has the answer already, so this is only for a page that hangs. */
const ANSWER_MS = 1_000;

/** The one answer to "is it there?". Every way out for a file goes through this. */
type Fate =
  | { readonly is: 'complete'; readonly path: string; readonly saved: string }
  | { readonly is: 'unfinished'; readonly why: Unfinished }
  | { readonly is: 'unknown' };

export class Download {
  readonly guid: string;
  readonly url: string;
  readonly name: string;
  readonly tab: TabId;
  readonly by: Script;
  readonly fate: Promise<Fate>;
  readonly end: (fate: Fate) => void;
  now: Fate | null = null;
  item: number | null = null;
  since: Since = NOT_YET;
  copying = false;
  cancelled = false;
  given: Promise<string> | null = null;

  constructor({ guid, url, name, tab }: TabEvent & { on: 'pageDownload' }, by: Script) {
    this.guid = guid;
    this.url = url;
    this.name = name;
    this.tab = tab;
    this.by = by;
    const { promise, resolve } = Promise.withResolvers<Fate>();
    this.fate = promise;
    this.end = resolve;
  }
}

interface Popup {
  readonly opener: TabId;
  readonly url: string;
  /** The browser's list had this address without a word of any page. It is this window's or the person's. */
  unclear: boolean;
}

export class Own {
  readonly downloads = new Map<string, Download>();
  readonly asked = new Asked();
  readonly work = new Set<Promise<unknown>>();
  readonly over = new AbortController();
}

export class Downloads {
  readonly #around: Around;
  readonly #patience: Patience;
  readonly #own = new Map<Script, Own>();
  readonly #ended = new WeakSet<Script>();
  readonly #popups = new Map<TabId, Popup>();
  readonly #items = new Map<number, Download>();
  /** What the server had answered to requests that the browser broke off, while that is still being asked. */
  readonly #asking = new Set<Promise<void>>();
  /** The page's word for it came last. The next new item is this one or, if the address is another, somebody else's. */
  #next: Download | null = null;

  constructor(around: Around, patience: Patience) {
    this.#around = around;
    this.#patience = patience;
    around.browser.onEvent((event) => this.#hear(event));
    around.browser.context.on('requestfailed', (request) => {
      const brokenOff = async (): Promise<void> => {
        const page = pageOf(request);
        const tab = page && around.browser.tabOf(page);
        if (tab !== undefined && (await gotFile(request))) this.#brokenOff(tab, request.url());
      };
      // the page can be gone before its answer is read
      const asking = brokenOff().catch(() => {});
      this.#asking.add(asking);
      void asking.then(() => this.#asking.delete(asking));
    });
  }

  of(script: Script): Own | undefined {
    const known = this.#own.get(script);
    if (known || this.#ended.has(script)) return known;
    const own = new Own();
    this.#own.set(script, own);
    return own;
  }

  async over(script: Script): Promise<void> {
    await Promise.race([Promise.all(this.#asking), sleep(ANSWER_MS, undefined, { ref: false })]);
    const own = this.#own.get(script);
    for (const [tab, { url, unclear }] of this.#popups)
      if (this.#scriptOf(tab) === script) {
        if (unclear) this.#tell(script, this.#pageBehind(tab), { is: 'unknown', url });
        this.#popups.delete(tab);
      }
    this.#ended.add(script);
    this.#own.delete(script);
    if (!own) return;
    for (const download of own.downloads.values())
      this.#end(download, { is: 'unfinished', why: { is: 'still coming' } });
    own.over.abort(Error('The script is over.'));
    const { vivaldi } = this.#around.browser.hello;
    for (const [tab, urls] of own.asked.notStarted()) this.#tell(script, tab, { is: 'not started', urls, vivaldi });
    for (const { tab, name, now, given } of own.downloads.values())
      if (now?.is === 'complete' && !given) this.#tell(script, tab, { is: 'not given', name, path: now.saved });
    await Promise.allSettled(own.work);
  }

  #tell(script: Script, tab: TabId, fact: FactOf<FileFact>): void {
    script.tell({ about: 'file', tab: this.#around.nameOf(tab), ...fact });
  }

  #hear(event: TabEvent): void {
    if (event.on === 'popup') {
      if (event.url !== '' && event.url !== 'about:blank')
        this.#popups.set(event.tab, { opener: event.opener, url: event.url, unclear: false });
    } else if (event.on === 'went') {
      if (event.url !== 'about:blank') this.#popups.delete(event.tab);
    } else if (event.on === 'refused') {
      if (event.answer && wasFile(event.error, event.answer)) this.#brokenOff(event.tab, event.url);
    } else if (event.on === 'pageDownload') this.#begin(event);
    else if (event.on === 'download') this.#listed(itemOf(event.item), event.created);
    else if (event.on === 'cancelDownload') void this.#cancel(event.guid);
    else if (event.on === 'said' && event.what === 'download' && typeof event.more === 'string')
      this.#ownOf(event.tab)?.[1].asked.byPage(event.tab, event.more);
  }

  /** A window that was opened only for a download never shows a page. The download is then one of the page behind it. */
  #pageBehind(tab: TabId): TabId {
    let at = tab;
    for (let popup = this.#popups.get(at); popup; popup = this.#popups.get(at)) at = popup.opener;
    return at;
  }

  /** Playwright and the browser itself can both tell of the same one. */
  #brokenOff(tab: TabId, url: string): void {
    this.#ownOf(tab)?.[1].asked.brokenOff(this.#pageBehind(tab), url);
  }

  #scriptOf(tab: TabId): Script | undefined {
    return this.#around.userOf(tab) ?? this.#around.userOf(this.#pageBehind(tab));
  }

  #ownOf(tab: TabId): readonly [Script, Own] | undefined {
    const script = this.#scriptOf(tab);
    const own = script && this.of(script);
    return own && [script, own];
  }

  #begin(event: TabEvent & { on: 'pageDownload' }): void {
    this.#notListed();
    const [script, own] = this.#ownOf(event.tab) ?? [];
    if (!script || !own) return;
    const download = new Download({ ...event, tab: this.#pageBehind(event.tab) }, script);
    own.downloads.set(download.guid, download);
    this.#next = download;
    this.#popups.delete(event.tab);
    this.#around.browser.downloadStarted(download.tab, download);
    setTimeout(() => {
      if (this.#next === download) this.#notListed();
    }, this.#patience.listMs).unref();
  }

  #notListed(): void {
    const download = this.#next;
    this.#next = null;
    if (download) this.#end(download, { is: 'unknown' });
  }

  #listed(item: Item, created: boolean): void {
    if (!created) {
      const known = this.#items.get(item.id);
      return known && this.#look(known, item);
    }
    const download = this.#next;
    if (!download || !sameAddress(download.url, item.finalUrl)) {
      this.#notListed();
      return this.#unannounced(item);
    }
    this.#next = null;
    download.item = item.id;
    this.#items.set(item.id, download);
    this.#own.get(download.by)?.asked.started(item);
    if (download.cancelled) void this.#cancel(download.guid);
    void this.#watch(download);
  }

  /**
   * The person's, and none of our business. Unless it is the address for which a script's page opened a window that has
   * shown nothing. If that window never gets a word of its own, nobody can tell whose this was.
   */
  #unannounced({ url }: Item): void {
    for (const popup of this.#popups.values()) if (popup.url === url) popup.unclear = true;
  }

  /** The browser does not say when the last byte has come, nor that it holds a file back. */
  async #watch(download: Download): Promise<void> {
    while (!download.now) {
      const [item] = await this.#search({ id: download.item ?? -1 }).catch(() => []);
      if (item) this.#look(download, item);
      else this.#end(download, { is: 'unknown' });
      await sleep(this.#patience.lookMs, undefined, { ref: false });
    }
  }

  async #search(what: { readonly id: number } | { readonly filename: string }): Promise<Item[]> {
    const found = await this.#around.browser.call('api', { name: 'downloads.search', args: [what] });
    return Array.isArray(found) ? found.filter(isObject).map(itemOf) : [];
  }

  #look(download: Download, item: Item): void {
    if (download.now || download.copying) return;
    const seen = look(item, download.since, Date.now(), this.#patience);
    if (seen.is === 'coming') download.since = seen.since;
    else if (seen.is === 'unfinished') this.#end(download, seen);
    else this.#copy(download, item);
  }

  #copy(download: Download, item: Item): void {
    const own = this.#own.get(download.by);
    if (!own) return;
    download.copying = true;
    const size = item.size < 0 ? undefined : item.size;
    void this.#make(own, download, (to) => copyWhole(item.filename, to, own.over.signal, size), item.filename);
  }

  #make(own: Own, download: Download, write: Write, saved?: string): Promise<void> {
    const to = path.join(this.#around.browser.downloads, download.guid);
    const make = async (): Promise<Fate> => {
      try {
        await privateFolder(this.#around.browser.downloads);
        await write(`${to}.part`);
        await rename(`${to}.part`, to);
        return { is: 'complete', path: to, saved: saved ?? to };
      } catch (error) {
        return { is: 'unfinished', why: { is: 'not copied', error: whyNot(error) } };
      }
    };
    return this.during(
      own,
      make().then((fate) => this.#end(download, fate)),
    );
  }

  async saved(tab: TabId, { url, name }: { readonly url: string; readonly name: string }, write: Write): Promise<void> {
    const [script, own] = this.#ownOf(tab) ?? [];
    if (!script || !own) return;
    const download = new Download({ on: 'pageDownload', tab, guid: randomUUID(), url, name }, script);
    own.downloads.set(download.guid, download);
    this.#around.browser.downloadStarted(tab, download);
    await this.#make(own, download, write);
  }

  during<T>(own: Own, work: Promise<T>): Promise<T> {
    own.work.add(work);
    const done = (): void => void own.work.delete(work);
    void work.then(done, done);
    return work;
  }

  /** Once and for all: what comes later about it changes nothing. */
  #end(download: Download, fate: Fate): void {
    if (download.now) return;
    download.now = fate;
    if (download.item !== null) this.#items.delete(download.item);
    this.#around.browser.downloadEnded(download.guid, fate.is === 'complete');
    download.end(fate);
    if (fate.is !== 'complete' && !download.cancelled) this.#sayWhy(download, fate);
  }

  #sayWhy({ by, tab, name, url }: Download, fate: Exclude<Fate, { is: 'complete' }>): void {
    if (fate.is === 'unknown') return this.#tell(by, tab, { is: 'unknown', url });
    const { why } = fate;
    if (why.is !== 'held back') return this.#tell(by, tab, { is: 'not whole', name, url, why });
    const { danger } = why;
    by.tell({ about: 'window', is: 'download held back', tab: this.#around.nameOf(tab), name, danger, url });
  }

  async #cancel(guid: string): Promise<void> {
    const download = [...this.#own.values()].map(({ downloads }) => downloads.get(guid)).find(Boolean);
    if (!download || download.now) return;
    download.cancelled = true;
    if (download.item === null) return;
    // it may have ended by itself meanwhile
    await this.#around.browser.call('api', { name: 'downloads.cancel', args: [download.item] }).catch(() => {});
    this.#end(download, { is: 'unfinished', why: { is: 'broke off', error: 'USER_CANCELED' } });
  }

  async at(file: string): Promise<Item | undefined> {
    const all = await this.#search({ filename: file });
    return all.toSorted((a, b) => a.id - b.id).at(-1);
  }
}

type FactOf<F> = F extends FileFact ? Omit<F, 'about' | 'tab'> : never;
