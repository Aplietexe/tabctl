// Pages that ask for files. The browser never opens its window: it tells us (`CHOOSING` in relay/line.ts).
//
// An ordinary file field is Playwright's: it gives the field to a script that waits. Without one, the agent is told. For
// the newer windows (src/page/own-world/pickers.ts) the script gets such a field too, one that is in no document, and the
// page gets copies of what is put into it. What the page writes to them comes out as downloads.
import { randomUUID } from 'node:crypto';
import { open as openFile } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { type Change, copies, standIn, type Wanted } from '../../page/own-world/pickers.ts';
import type { Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import { checked } from '../../shared/reach.ts';
import { type Check, flag, number, object, oneOf, tagged, text } from '../../shared/wire-in.ts';
import type { Owner } from '../browser.ts';
import { objectIn, textIn } from '../messages.ts';
import type { Around, Files, Script } from '../seams.ts';
import type { Busy } from './busy.ts';
import { inside, topWorld } from './inside.ts';
import type { Happened } from './windows.ts';

/** While a script listens for this, these functions of the page are ours. */
const INSTEAD = {
  filechooser: ['showOpenFilePicker', 'showDirectoryPicker'],
  download: ['showSaveFilePicker'],
} as const;
/** A page can change what our function in it gives back, and from this we make code for our own script world. */
const wantedIn: Check<Wanted> = object({
  id: number,
  kind: oneOf('files', 'folder', 'save'),
  multiple: flag,
  suggested: text,
});
const changeIn: Check<Change> = tagged<Change, 'is'>('is', {
  written: object({ id: number, name: text, size: number }),
  deleted: object({ name: text }),
});
type Heard = keyof typeof INSTEAD;
const HEARD = ['filechooser', 'download'] as const satisfies readonly Heard[];

/** Playwright's pages are such emitters, but its types leave that out. */
interface Emitter {
  listenerCount(event: string): number;
  on(event: 'newListener' | 'removeListener', listener: (event: unknown) => void): void;
  off(event: 'newListener' | 'removeListener', listener: (event: unknown) => void): void;
}

const PIECE = 3 * 1024 * 1024;

export interface Outside extends Around {
  readonly busy: Busy;
  readonly saved: Files['saved'];
  tell(tab: TabId, fact: Happened): void;
}

export class Pickers {
  readonly #outside: Outside;
  readonly #tab: TabId;
  readonly #owner: Owner;
  readonly #page: Page;
  readonly #emitter: Emitter;
  readonly #name = `_${randomUUID().replaceAll('-', '')}`;
  #used = false;
  readonly #on = new Map<Heard, Promise<JsonObject>>();
  #there: Promise<JsonObject> | undefined;
  /** Our worlds in the documents with copies. The browser keeps their numbers when the tab is let go and connected again. */
  readonly #worlds = new Set<number>();

  constructor(outside: Outside, tab: TabId, owner: Owner, page: Page) {
    this.#outside = outside;
    this.#tab = tab;
    this.#owner = owner;
    this.#page = page;
    this.#emitter = page as unknown as Emitter;
  }

  begin(): void {
    if (this.#used) return;
    this.#used = true;
    this.#emitter.on('newListener', this.#listens);
    this.#emitter.on('removeListener', this.#stops);
    this.connected();
  }

  /** Also after the browser cut the connection: what it was told then no longer counts. */
  connected(): void {
    if (!this.#used) return;
    this.#on.clear();
    this.#there = undefined;
    for (const event of HEARD) if (this.#emitter.listenerCount(event) > 0) this.#listens(event);
    // A cut is told at once, and our worlds answer only when the tab is connected again. It fails when the tab is gone.
    const again = this.#outside.browser.connect(this.#tab, this.#owner);
    void again.then(() => [...this.#worlds].map((world) => this.#follow(world))).catch(() => {});
  }

  /**
   * Nobody will choose any more: the page hears it as with Cancel. In a tab of the person the copies go too, so that the
   * page fails to save instead of saving where nobody will look.
   */
  async end(): Promise<void> {
    if (!this.#used) return;
    this.#used = false;
    this.#emitter.off('newListener', this.#listens);
    this.#emitter.off('removeListener', this.#stops);
    const { browser } = this.#outside;
    const scripts = [this.#there, ...this.#on.values()];
    const worlds = [...this.#worlds];
    const last = this.#owner === 'person' ? ['giveUp()', 'rest()', 'close()'] : ['giveUp()', 'rest()'];
    if (this.#owner === 'person') this.#worlds.clear();
    await Promise.allSettled([
      ...worlds.flatMap((world) => last.map((call) => this.#copies(world, call))),
      ...(this.#there ? [this.#inPage(`off(${JSON.stringify(Object.values(INSTEAD).flat())})`)] : []),
      ...scripts.map(async (added) => {
        const { identifier } = (await added) ?? {};
        if (identifier) await browser.cdp(this.#tab, 'Page.removeScriptToEvaluateOnNewDocument', { identifier });
      }),
    ]);
  }

  /** The page would do it by itself when it goes, but its tab can be closed before it has. */
  leave(): Promise<unknown> | undefined {
    if (this.#worlds.size === 0) return undefined;
    return Promise.allSettled([...this.#worlds].map((world) => this.#copies(world, 'close()')));
  }

  readonly #listens = (event: unknown): void => {
    const heard = HEARD.find((name) => name === event);
    if (!heard || this.#on.has(heard)) return;
    this.#there ??= this.#run(`const ${this.#name} = (${String(standIn)})('${this.#outside.browser.mark}')`);
    this.#on.set(heard, this.#run(`${this.#name}.on(${JSON.stringify(INSTEAD[heard])})`));
  };

  readonly #stops = (event: unknown): void => {
    const heard = HEARD.find((name) => name === event);
    if (!heard || this.#emitter.listenerCount(heard) > 0) return;
    const added = this.#on.get(heard);
    this.#on.delete(heard);
    void this.#inPage(`off(${JSON.stringify(INSTEAD[heard])})`).catch(() => {});
    void added
      ?.then(({ identifier = null }) =>
        this.#outside.browser.cdp(this.#tab, 'Page.removeScriptToEvaluateOnNewDocument', { identifier }),
      )
      .catch(() => {});
  };

  /**
   * In each new document before its first script, and in the one that is there. Not with `runImmediately`: a page would
   * hear of an error, such as that the name is there already.
   */
  #run(source: string): Promise<JsonObject> {
    const { browser } = this.#outside;
    const added = browser.cdp(this.#tab, 'Page.addScriptToEvaluateOnNewDocument', { source });
    void browser.cdp(this.#tab, 'Runtime.evaluate', { expression: source }).catch(() => {});
    // the tab can be gone
    added.catch(() => {});
    return added;
  }

  async #inPage(call: string): Promise<Json> {
    const { result = null, exceptionDetails } = await this.#outside.browser.cdp(this.#tab, 'Runtime.evaluate', {
      expression: `typeof ${this.#name} === 'undefined' ? null : ${this.#name}.${call}`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw Error('The page could not use the file picker.');
    return objectIn({ result }, 'result')['value'] ?? null;
  }

  // --- in ours

  /** Gives nothing where no copies are, also when the number is another world's by now. */
  #copies(world: number, call: string, make = false): Promise<Json> {
    const all = `globalThis.${this.#name}`;
    const helper = make
      ? `(${all} ??= (${String(copies)})('${this.#name}').catch(e => { delete ${all}; throw e }))`
      : `${all}?`;
    const expression = `${helper}.then((all) => all.${call})`;
    return inside(this.#outside.browser, this.#tab, { session: null, world }, expression, true);
  }

  async asked(field: boolean): Promise<void> {
    if (field)
      return this.#emitter.listenerCount('filechooser') > 0
        ? undefined
        : this.#outside.tell(this.#tab, { is: 'wants a file' });
    const wanted = this.#there && checked(wantedIn, await this.#inPage('next()'));
    if (!wanted) return this.refused('file');
    try {
      const { world } = await topWorld(this.#outside.browser, this.#tab);
      // The browser lets a page ask for one after the other, so nobody will answer an older one.
      await this.#copies(world, 'giveUp()', true);
      if (!this.#worlds.has(world)) {
        this.#worlds.add(world);
        void this.#follow(world);
      }
      const copied = await this.#copy(world, wanted);
      await this.#inPage(`give(${wanted.id}, ${JSON.stringify(copied)})`);
    } catch {
      this.#outside.tell(this.#tab, { is: 'wants a file', cannot: wanted.kind === 'save' ? 'save' : 'copy' });
      await this.#inPage(`give(${wanted.id}, null)`);
    }
  }

  /** The page asked the browser itself, and got its no. */
  refused(what: 'file' | 'save'): void {
    const waited = this.#emitter.listenerCount(what === 'file' ? 'filechooser' : 'download') > 0;
    this.#outside.tell(this.#tab, { is: 'wants a file', ...(waited ? { cannot: true } : {}) });
  }

  async #copy(world: number, { kind, multiple, suggested }: Wanted): Promise<Json> {
    if (kind === 'save') return this.#copies(world, `save(${JSON.stringify(suggested)})`);
    const { browser } = this.#outside;
    const ask = async (method: string, params: JsonObject): Promise<JsonObject> => {
      const reply = await browser.cdp(this.#tab, method, { ...params, awaitPromise: true });
      if (reply.exceptionDetails) throw Error('The files could not be copied.');
      return objectIn(reply, 'result');
    };
    const field = `${this.#name}.then((all) => all.field(${kind === 'folder'}, ${multiple}))`;
    const objectId = textIn(await ask('Runtime.evaluate', { contextId: world, expression: field }), 'objectId');
    const { node = null } = await browser.cdp(this.#tab, 'DOM.describeNode', { objectId });
    browser.choose(this.#tab, Number(objectIn({ node }, 'node')['backendNodeId']));
    const functionDeclaration = `function () { return ${this.#name}.then((all) => all.taken(this)) }`;
    const taken = await ask('Runtime.callFunctionOn', { objectId, functionDeclaration, returnByValue: true });
    return taken['value'] ?? null;
  }

  async #follow(world: number): Promise<void> {
    const next = async (): Promise<Change | undefined> => checked(changeIn, await this.#copies(world, 'next()'));
    try {
      for (let change; (change = await next());) {
        this.#outside.tell(this.#tab, {
          is: change.is === 'written' ? 'file written' : 'file deleted',
          name: change.name,
        });
        if (change.is === 'deleted') continue;
        const work = this.#download(world, change);
        const script: Script | undefined = this.#outside.userOf(this.#tab);
        if (script) this.#outside.busy.keep(script, work);
        await work;
      }
    } catch {
      // The document is gone, or the connection. `connected` looks again.
    }
  }

  #download(world: number, { id, name, size }: Change & { is: 'written' }): Promise<void> {
    const url = `blob:${new URL(this.#page.url()).origin}/${randomUUID()}`;
    return this.#outside.saved(this.#tab, { url, name }, async (path) => {
      await using file = await openFile(path, 'w');
      for (let at = 0; at < size; at += PIECE) {
        const piece = await this.#copies(world, `read(${id}, ${at}, ${at + PIECE})`);
        if (typeof piece !== 'string') throw Error('its page is gone');
        await file.write(Buffer.from(piece, 'base64'));
      }
      await this.#copies(world, `done(${id})`);
    });
  }
}
