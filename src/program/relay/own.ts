import { drawn } from '../../page/own-world/drawn.ts';
import { HELP, PARTS } from '../../page/own-world/parts.ts';
import type { Json, JsonObject } from '../../shared/channel.ts';
import type { World } from '../browser.ts';
import { textIn } from '../messages.ts';
import type { Child } from './worlds.ts';

export interface Said {
  readonly what: string;
  readonly more: Json;
  readonly from: World;
}

/**
 * A page that has still not drawn then, for example because it is stuck, is given its input all the same. Long, because a
 * page takes seconds on a computer that has just started a browser, and what it gets too early is lost without a word.
 */
const FIRST_MS = 10_000;

let count = 0;

export class Own {
  readonly #cdp: (method: string, params: JsonObject, child: Child) => Promise<JsonObject>;
  /** Of the world and of the function through which it speaks. A new one each time, so that old ones are not heard. */
  #name = '';
  #top: number | undefined;
  #document = Symbol();
  #undrawn: PromiseWithResolvers<void> | undefined;
  #awaited: PromiseWithResolvers<void> | undefined;
  #acts = true;
  readonly #says = new Map<Child, Promise<JsonObject>>();
  /** Our worlds by session, each with its frame. The newest of a frame is the last, and those before are gone. */
  readonly #worlds = new Map<Child, Map<number, string>>();

  constructor(cdp: (method: string, params: JsonObject, child: Child) => Promise<JsonObject>) {
    this.#cdp = cdp;
  }

  /** Has to go out before anything lets the page of this session run. `acts`: see relay/use.ts. */
  start(child: Child, acts: boolean): void {
    if (child === null) {
      this.#name = `tabctl${++count}`;
      this.#top = undefined;
      this.#says.clear();
      this.#worlds.clear();
      this.#undrawn ??= Promise.withResolvers();
    }
    const name = this.#name;
    this.#acts = acts;
    if (!acts) void this.#say(child).catch(() => {});
    const source = `(() => {
      const waiting = [];
      const say = () => {
        const { ${name}: out } = globalThis;
        if (out) for (const text of waiting.splice(0)) out(text);
      };
      const tell = (what, more = null) => {
        waiting.push(JSON.stringify([what, more]));
        say();
      };
      const begin = () => (${String(drawn)})(tell);
      globalThis.tabctlTell = tell;
      globalThis.tabctlSay = () => {
        begin();
        say();
      };
      ${HELP.map(String).join('\n')}
      for (const part of [${PARTS.map(String).join(',\n')}])
        try { part(tell) } catch (error) { tell('failed', String(error)) }
      begin();
    })()`;
    // Tells the parts that no script of the page ran before them. What the page has by then says nothing: browsers begin
    // the script worlds of a document only with its first script, and that can be at its end.
    const first = { source: 'globalThis.tabctlCameFirst = true', worldName: name };
    this.#send(child, 'Page.addScriptToEvaluateOnNewDocument', first);
    this.#send(child, 'Page.addScriptToEvaluateOnNewDocument', { source, worldName: name, runImmediately: true });
  }

  get #flag(): string {
    return `globalThis.tabctlActs = ${this.#acts};`;
  }
  /** In all documents to come. The last one said counts, so there is no moment without. */
  async #say(child: Child): Promise<void> {
    const before = this.#says.get(child);
    const params = { source: this.#flag, worldName: this.#name, runImmediately: true };
    const said = this.#cdp('Page.addScriptToEvaluateOnNewDocument', params, child);
    this.#says.set(child, said);
    const [{ identifier } = {}] = await Promise.all([before, said]);
    if (identifier) await this.#cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier }, child);
  }
  async use(acts: boolean): Promise<void> {
    this.#acts = acts;
    const evaluate = (contextId: number, child: Child): Promise<JsonObject> =>
      this.#cdp('Runtime.evaluate', { contextId, expression: this.#flag }, child);
    await Promise.allSettled([
      ...[...new Set([null, ...this.#worlds.keys()])].map((child) => this.#say(child)),
      ...[...this.#worlds].flatMap(([child, all]) => {
        const newest = new Map([...all].map(([world, frame]) => [frame, world]));
        return [...newest.values()].map((world) => evaluate(world, child));
      }),
    ]);
  }

  /**
   * Gives our world of a new document the function through which it speaks, and lets it say what it has to say. The
   * browser puts that function only into worlds that are there, unless `Runtime.enable` is on, and that a page can notice.
   *
   * Asked from here, not by a timer or a promise there: in a page that prints or asks, only the debugger still answers.
   *
   * It also says again when the page has drawn: a document can come back with a world that has said so long ago.
   *
   * `isTop`: the frame is the page itself.
   */
  listen(child: Child, frame: string, isTop: boolean): void {
    const name = this.#name;
    const document = this.#document;
    // one name, one world: this names the one that is there
    void this.#cdp('Page.createIsolatedWorld', { frameId: frame, worldName: name }, child)
      .then(({ executionContextId: contextId }) => {
        if (name !== this.#name || typeof contextId !== 'number') return;
        if (isTop && document === this.#document) this.#top = contextId;
        const all = [...(this.#worlds.get(child) ?? [])];
        // with a new page all of the one before are gone, and only its own can still have something to say
        const before = isTop ? all.filter(([, its]) => its === frame).slice(-1) : all;
        this.#worlds.set(child, new Map([...before, [contextId, frame]]));
        // By the number of the world. By its name the browser does this once, and again only after it was told to forget
        // it. What any document of the tab says in between is lost without a word.
        this.#send(child, 'Runtime.addBinding', { name, executionContextId: contextId });
        const expression = `${this.#flag} globalThis.tabctlSay?.()`;
        this.#send(child, 'Runtime.evaluate', { contextId, expression });
      })
      .catch(() => {});
  }

  #send(child: Child, method: string, params: JsonObject): void {
    // a frame can be gone already
    void this.#cdp(method, params, child).catch(() => {});
  }

  hear(child: Child, params: JsonObject): Said | undefined {
    if (textIn(params, 'name') !== this.#name) return undefined;
    const said: unknown = JSON.parse(textIn(params, 'payload'));
    if (!Array.isArray(said) || typeof said[0] !== 'string') return undefined;
    const [what, more] = said as [string, Json];
    const { executionContextId } = params;
    if (typeof executionContextId !== 'number') return undefined;
    if (what === 'drawn' && child === null && executionContextId === this.#top) {
      this.#undrawn?.resolve();
      this.#undrawn = undefined;
    }
    return { what, more, from: { session: child, world: executionContextId } };
  }

  get name(): string {
    return this.#name;
  }

  placeOf(child: Child, world: number): { readonly frame: string; readonly isThere: boolean } | undefined {
    const all = this.#worlds.get(child);
    const frame = all?.get(world);
    if (!all || frame === undefined) return undefined;
    return { frame, isThere: [...all].findLast(([, its]) => its === frame)?.[0] === world };
  }

  /** Our world in this frame, the newest one. */
  worldOf(child: Child, frame: string): number | undefined {
    return [...(this.#worlds.get(child) ?? [])].findLast(([, its]) => its === frame)?.[0];
  }

  get top(): World | undefined {
    return this.#top === undefined ? undefined : { session: null, world: this.#top };
  }

  startOver(): void {
    this.#top = undefined;
    this.#document = Symbol();
    this.#undrawn ??= Promise.withResolvers();
  }

  /** Until the page has begun to draw. Undefined if it has. All that waits goes on in the order it came. */
  get firstDrawing(): Promise<void> | undefined {
    if (this.#undrawn && this.#awaited !== this.#undrawn) {
      this.#awaited = this.#undrawn;
      setTimeout(this.#undrawn.resolve, FIRST_MS).unref();
    }
    return this.#undrawn?.promise;
  }
}
