import type { Readable, Writable } from 'node:stream';
import type { BrowserEvent, Json, JsonObject, Op, Ops, ToExtension } from '../shared/channel.ts';
import type { TabId } from '../shared/names.ts';
import { Frames, frame } from './framing.ts';
import { RESULTS, toProgram } from './messages.ts';

/** Browsers drop messages to an extension above 1 MB. Counted in characters, of which each can take 4 bytes. */
const PART = 250_000;

/**
 * Only for what cannot take long. Everything else may wait for a page, for a script's code in it or for the person, and
 * ends when its tab or the connection does.
 */
const LIMIT_MS: { readonly [O in Op]?: number } = {
  hello: 5_000,
  begin: 15_000,
  tabs: 15_000,
  sync: 15_000,
  wouldShow: 5_000,
};

export class TabGone extends Error {
  readonly tab: TabId;
  constructor(tab: TabId) {
    super(`Tab ${tab} is closed.`);
    this.tab = tab;
  }
}
export class ChannelEnded extends Error {}
export class NoReply extends Error {}

/**
 * One line of the log: kinds, numbers, methods and sizes. Never text of a page, an address or a password. Tabs that no
 * script has used and downloads are the person's own business, and there is no line about them.
 */
export interface Passed {
  readonly to: 'extension' | 'program';
  readonly kind: string;
  readonly id?: number;
  readonly tab?: number;
  readonly method?: string;
  /** Only of what is about one tab: a list of tabs is longer the more the person has open. */
  readonly size?: number;
}

const END = Symbol('the browser closed the channel');

interface Waiting {
  readonly op: Op;
  readonly tab: TabId | undefined;
  readonly done: (result: Json) => void;
  readonly failed: (error: Error) => void;
}

const tabOf = (give: object): TabId | undefined => ('tab' in give ? (give.tab as TabId) : undefined);

export class Channel {
  readonly #out: Writable;
  readonly #log: (passed: Passed) => void;
  readonly #waiting = new Map<number, Waiting>();
  readonly #listeners = new Set<(event: BrowserEvent) => void>();
  readonly #used = new Set<TabId>();
  readonly #arrived: (string | typeof END)[] = [];
  #asked = 0;
  #long = 0;
  #events = 0;
  #ended = false;
  readonly #closed = Promise.withResolvers<void>();
  readonly closed = this.#closed.promise;

  constructor(input: Readable, out: Writable, log: (passed: Passed) => void) {
    this.#out = out;
    this.#log = log;
    const frames = new Frames();
    input.on('data', (piece: Buffer) => this.#take(frames.push(piece)));
    out.on('error', () => this.#end());
    for (const last of ['end', 'close', 'error']) input.on(last, () => this.#take([END]));
  }

  onEvent(listener: (event: BrowserEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  ask<O extends Op>(op: O, give: Ops[O]['give']): Promise<Ops[O]['get']> {
    if (this.#ended) return Promise.reject(new ChannelEnded('The browser is gone.'));
    const id = ++this.#asked;
    // `light` is the person's tab in front, which only gets its keyboard back.
    if (op === 'attach' && 'tab' in give && !('light' in give && give.light)) this.#used.add(give.tab);
    const limit = LIMIT_MS[op];
    return new Promise<Json>((done, failed) => {
      const timer =
        limit === undefined
          ? undefined
          : setTimeout(() => {
              this.#waiting.delete(id);
              failed(new NoReply(`The browser did not answer "${op}" in ${limit / 1000} seconds.`));
            }, limit);
      const settle =
        <T>(end: (value: T) => void) =>
        (value: T): void => {
          clearTimeout(timer);
          this.#waiting.delete(id);
          end(value);
        };
      this.#waiting.set(id, { op, tab: tabOf(give), done: settle(done), failed: settle(failed) });
      // the types of the requests hold nothing but plain data
      const about = methodIn(give);
      const data = about.method === 'Page.handleJavaScriptDialog' ? { ...give, heardThrough: this.#events } : give;
      const text = JSON.stringify({ id, op, give: data as JsonObject } satisfies ToExtension);
      this.#note(tabOf(give), { to: 'extension', kind: op, id, ...about, size: text.length });
      this.#write(text);
    }).then(RESULTS[op]);
  }

  #note(tab: TabId | undefined, { size, ...passed }: Passed): void {
    if (tab === undefined) this.#log(passed);
    else if (this.#used.has(tab)) this.#log({ ...passed, tab, ...(size !== undefined && { size }) });
  }

  #write(text: string): void {
    if (text.length <= PART) return void this.#out.write(frame(text));
    const long = ++this.#long;
    const of = Math.ceil(text.length / PART);
    for (let part = 0; part < of; part++)
      this.#out.write(
        frame(
          JSON.stringify({ part, of, long, text: text.slice(part * PART, (part + 1) * PART) } satisfies ToExtension),
        ),
      );
  }

  /**
   * One at a time, and the next only when everything that waited for this one has gone on. Otherwise an event that came
   * after a reply would overtake it.
   */
  #take(texts: readonly (string | typeof END)[]): void {
    const idle = this.#arrived.length === 0;
    this.#arrived.push(...texts);
    const next = (): void => {
      const text = this.#arrived[0];
      if (text === undefined) return;
      // Before it is heard, so that it goes on also when somebody who listens fails.
      setImmediate(() => {
        this.#arrived.shift();
        next();
      });
      if (text !== END) return this.#hear(text);
      this.#end();
      this.#closed.resolve();
    };
    if (idle) next();
  }

  #hear(text: string): void {
    const size = text.length;
    const message = toProgram(JSON.parse(text));
    if (!message) return this.#log({ to: 'program', kind: 'error: not a message' });
    if ('ping' in message) return this.#write(JSON.stringify({ pong: message.ping } satisfies ToExtension));
    if ('event' in message) {
      const { event, is } = message;
      if (is.on === 'popup') this.#used.add(is.tab);
      if ('tab' in is) this.#note(is.tab, { to: 'program', kind: is.on, id: event, ...methodIn(is), size });
      if (event !== ++this.#events) {
        this.#log({ to: 'program', kind: 'error: events are missing', id: this.#events });
        this.#events = event;
      }
      if (is.on === 'removed') this.#removed(is.tab);
      for (const listener of this.#listeners) listener(is);
      return;
    }
    const waiting = this.#waiting.get(message.reply);
    this.#note(waiting?.tab, {
      to: 'program',
      kind: 'error' in message ? 'refusal' : 'reply',
      id: message.reply,
      size,
    });
    if ('error' in message) waiting?.failed(Error(message.error));
    else waiting?.done(message.result);
  }

  /** The browser never answers some of what was asked of a tab that closed, such as connecting to it. */
  #removed(tab: TabId): void {
    for (const waiting of this.#waiting.values())
      if (waiting.tab === tab) {
        if (waiting.op === 'close' || waiting.op === 'detach') waiting.done(null);
        else waiting.failed(new TabGone(tab));
      }
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const waiting of this.#waiting.values()) waiting.failed(new ChannelEnded('The browser is gone.'));
  }
}

const methodIn = (content: object): Pick<Passed, 'method'> =>
  'method' in content && typeof content.method === 'string' ? { method: content.method } : {};
