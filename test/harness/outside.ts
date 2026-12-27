// A second connection to the browser, over its debugging port and without tabctl. It judges what tabctl did, and does what
// a person would do in the browser's own pages.

import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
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

async function open(url: string): Promise<Session> {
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
    const reply = await new Promise<Reply>((done) => {
      waiting.set(id, done);
      // A page that is still loading can swallow a command.
      setTimeout(() => done({ error: { message: 'no answer in 5 s' } }), 5_000).unref();
      socket.send(JSON.stringify({ id, method, params }));
    });
    waiting.delete(id);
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
    const answer = await fetch(`http://127.0.0.1:${this.#port}/json/${path}`, { method });
    return (await answer.json()) as T;
  }

  /** Null when no browser is there. */
  version = (): Promise<{ Browser: string; webSocketDebuggerUrl: string } | null> =>
    this.#ask<{ Browser: string; webSocketDebuggerUrl: string }>('version').catch(() => null);

  targets = (): Promise<Target[]> => this.#ask('list');

  async session(where: (target: Target) => boolean): Promise<Session> {
    const list = await this.#ask<(Target & { webSocketDebuggerUrl: string })[]>('list');
    const target = list.find(where);
    if (!target) throw Error(`Nothing like that is open. There is: ${list.map(({ url }) => url).join(', ')}`);
    return open(target.webSocketDebuggerUrl);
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

export function film(what: string): void {
  const { RUNNER_TEMP } = process.env;
  if (!RUNNER_TEMP || process.platform === 'linux') return;
  mkdirSync(path.join(RUNNER_TEMP, 'film'), { recursive: true });
  const to = path.join(
    RUNNER_TEMP,
    'film',
    `${new Date().toISOString().replaceAll(':', '')} ${what.replaceAll(/\W+/g, ' ').slice(0, 40)}.jpg`,
  );
  if (process.platform === 'darwin') spawnSync('/usr/sbin/screencapture', ['-x', '-t', 'jpg', to]);
  else spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/ci/film.ps1', to]);
}

/** Waits until something is so, and says what it was when it never is. */
export async function until<T>(
  what: string,
  look: () => Promise<T | false | null | undefined> | T | false | null | undefined,
  ms = 10_000,
): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      last = await look();
      if (last !== false && last !== null && last !== undefined) return last as T;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) film(what);
    if (Date.now() > end) throw Error(`Not within ${ms / 1000} s: ${what}. Last: ${String(last)}`);
    await new Promise((next) => setTimeout(next, 25));
  }
}
