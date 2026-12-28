// A second connection to the browser, over its debugging port and without tabctl. It judges what tabctl did, and does what
// a person would do in the browser's own pages.
import { AsyncLocalStorage } from 'node:async_hooks';
import { PATIENCE_MS, SLOWER } from './patience.ts';
import { note } from './record.ts';

interface Reply {
  readonly id?: number;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message: string };
}
export interface Target {
  readonly id: string;
  readonly type: string;
  readonly url: string;
}

export interface Session {
  send(method: string, params?: object): Promise<Record<string, unknown>>;
  /** Runs an expression there and gives back its value. */
  run(expression: string): Promise<unknown>;
  close(): void;
}

async function open(url: string, isQuiet = false): Promise<Session> {
  const socket = new WebSocket(url);
  await new Promise<void>((done, fail) => {
    socket.addEventListener('open', () => done());
    socket.addEventListener('error', () => fail(Error(`No connection to ${url}`)));
  });
  const waiting = new Map<number, (reply: Reply) => void>();
  socket.addEventListener('message', ({ data }) => {
    const reply: Reply = JSON.parse(String(data));
    if (reply.id !== undefined) waiting.get(reply.id)?.(reply);
  });
  socket.addEventListener('close', () => {
    for (const end of waiting.values()) end({ error: { message: 'The connection from outside ended.' } });
  });
  let count = 0;
  const send: Session['send'] = async (method, params = {}) => {
    const id = ++count;
    const since = Date.now();
    const reply = await new Promise<Reply>((done) => {
      waiting.set(id, done);
      const ms = isTriedAgain.getStore() ? 5_000 * SLOWER : PATIENCE_MS;
      setTimeout(() => done({ error: { message: `no answer in ${ms / 1000} s` } }), ms).unref();
      socket.send(JSON.stringify({ id, method, params }));
    });
    waiting.delete(id);
    const took = Date.now() - since;
    if (!isQuiet || reply.error || took > 100)
      note('outside', `${method} ${JSON.stringify(params)} after ${took} ms: ${JSON.stringify(reply)}`);
    if (reply.error) throw Error(`${method}: ${reply.error.message}`);
    return reply.result ?? {};
  };
  const run = async (expression: string): Promise<unknown> => {
    const { result, exceptionDetails } = (await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as { result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } };
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? 'It failed there.');
    return result.value;
  };
  return { send, run, close: () => socket.close() };
}

export class Outside {
  readonly #port: number;
  constructor(port: number) {
    this.#port = port;
  }

  async #ask<T>(path: string, method = 'GET'): Promise<T> {
    const answer = await fetch(`http://127.0.0.1:${this.#port}/json/${path}`, {
      method,
      signal: AbortSignal.timeout(PATIENCE_MS),
    });
    return (await answer.json()) as T;
  }

  /** Null when no browser is there. */
  version = (): Promise<{ Browser: string; webSocketDebuggerUrl: string } | null> =>
    this.#ask<{ Browser: string; webSocketDebuggerUrl: string }>('version').catch(() => null);

  targets = (): Promise<Target[]> => this.#ask('list');

  /** `isQuiet`: it does the same all the time, and only what fails or takes long is worth a line in the record. */
  async session(where: (target: Target) => boolean, isQuiet = false): Promise<Session> {
    const list = await this.#ask<(Target & { webSocketDebuggerUrl: string })[]>('list');
    const target = list.find(where);
    if (!target) throw Error(`Nothing like that is open. There is: ${list.map(({ url }) => url).join(', ')}`);
    return open(target.webSocketDebuggerUrl, isQuiet);
  }

  async browser(): Promise<Session> {
    const version = await this.version();
    if (!version) throw Error('The browser is not there.');
    return open(version.webSocketDebuggerUrl);
  }

  /** A tab in front, as one that the person opened. Not in Vivaldi: tabs made this way stay dead there. */
  open = (url: string): Promise<Target> => this.#ask(`new?${encodeURIComponent(url)}`, 'PUT');
  close = (id: string): Promise<unknown> => this.#ask(`close/${id}`).catch(() => {});
}

/** A page that is still loading can swallow a command. Whoever asks again anyway does not wait long for the first answer. */
const isTriedAgain = new AsyncLocalStorage<true>();

/** Waits until something is so, and says what it was when it never is. */
export async function until<T>(
  what: string,
  look: () => Promise<T | false | null | undefined> | T | false | null | undefined,
  ms = PATIENCE_MS,
): Promise<T> {
  const since = Date.now();
  let last: unknown;
  for (;;) {
    try {
      last = await isTriedAgain.run(true, look);
      if (last !== false && last !== null && last !== undefined) {
        if (Date.now() - since > 100) note('test', `waited ${Date.now() - since} ms: ${what}`);
        return last as T;
      }
    } catch (error) {
      last = error;
    }
    if (Date.now() > since + ms) throw Error(`Not within ${ms / 1000} s: ${what}. Last: ${String(last)}`);
    await new Promise((next) => setTimeout(next, 25));
  }
}
