// Functions that a script gives to its page: `exposeFunction`, `exposeBinding`, `evaluate` with `exposeFunctions`, and what
// `routeWebSocket` is built on. As soon as one page gets one, Playwright puts what they need into every page of the
// context, and leaves it there. Here that is every tab that somebody uses, so it is given page by page, and taken back.
import type { Page } from 'playwright-core';
import { BINDING, connectionOf, hidden } from './inside.ts';

interface Script {
  readonly source: string;
}
interface Undoable {
  dispose(): Promise<void>;
}
interface Binding extends Undoable {
  readonly name: string;
}
interface Progress {
  race<T>(work: Promise<T>): Promise<T>;
}
type Run = (...given: unknown[]) => unknown;

/** Playwright's own half of a context and of a page. */
interface ServerContext {
  bindingsInitScript?: Script;
  exposePlaywrightBindingIfNeeded(): Promise<void>;
  exposeBinding(progress: Progress, name: string, run: Run): Promise<Undoable>;
  getBindingClient(name: string): unknown;
}
interface Session {
  readonly _client: { send(method: string, params: object): Promise<unknown> };
}
interface ServerPage {
  readonly browserContext: ServerContext;
  readonly delegate: {
    addInitScript(script: Script): Promise<void>;
    removeInitScripts(scripts: readonly Script[]): Promise<void>;
    exposePlaywrightBinding(): Promise<void>;
    _forAllFrameSessions(run: (session: Session) => Promise<unknown>): Promise<void>;
  };
  readonly _pageBindings: ReadonlyMap<string, Binding>;
  exposeBinding(progress: Progress, name: string, run: Run, noGlobal?: boolean): Promise<Binding>;
  removeExposedBinding(binding: Binding): Promise<void>;
  allInitScripts(): readonly Script[];
  addInitScript(progress: Progress, source: string): Promise<Script & Undoable>;
  /** A frame that is gone or stands still is left out. */
  safeNonStallingEvaluateInAllFrames(code: string, world: 'main'): Promise<void>;
}
interface Dispatchers {
  existingDispatcher(page: ServerPage): { _routeWebSocketInitScript?: Undoable } | undefined;
}

const CONTROLLER = `${BINDING}controller__`;
export const SOCKETS = '__pwWebSocketBinding';
const DISPATCH = '__pwWebSocketDispatch';
const LEAVE = '__pwWebSocketLeave';
/**
 * The end of Playwright's script that takes the place of `WebSocket`. After it comes what puts the browser's own back. A
 * socket that a script connected to its server goes on by itself. One that the script played the server of is cut, and a
 * page makes a new one then.
 */
export const LAST_OF_SOCKETS = 'globalThis.WebSocket = class WebSocket extends WebSocketMock {\n  };';
const LEAVES = `
  const Ours = globalThis.WebSocket;
  globalThis.${LEAVE} = () => {
    if (globalThis.WebSocket === Ours) globalThis.WebSocket = NativeWebSocket;
    delete globalThis.${DISPATCH};
    delete globalThis.${LEAVE};
    for (const socket of [...idToWebSocket.values()]) {
      if (socket._passthrough) continue;
      socket._passthrough = true;
      if (!socket._ws) socket._apiClosePage(1006, '', false);
    }
  };`;

/** Goes on when its call is called off. What was half done could not be taken back. */
const WHOLE: Progress = { race: (work) => work };

class Base {
  readonly #page: ServerPage;
  readonly #script: Promise<Script>;
  #ready: Script | undefined;
  #users = 0;
  #work: Promise<void> = Promise.resolve();

  constructor(page: ServerPage, script: Promise<Script>) {
    this.#page = page;
    this.#script = script;
  }

  get scripts(): readonly Script[] {
    return this.#users > 0 && this.#ready ? [this.#ready] : [];
  }

  hold(): Promise<void> {
    return this.#users++ === 0 ? this.#next(() => this.#put()) : this.#work;
  }
  release(gone: Promise<void>): Promise<void> {
    const isLast = --this.#users === 0;
    void gone.catch(() => {});
    return this.#next(() => (isLast ? gone.then(() => this.#take()) : gone));
  }
  get settled(): Promise<void> {
    return this.#work.catch(() => {});
  }
  #next(does: () => Promise<void>): Promise<void> {
    return (this.#work = this.#work.catch(() => {}).then(does));
  }

  async #put(): Promise<void> {
    const script = (this.#ready = await this.#script);
    const { delegate } = this.#page;
    await delegate.exposePlaywrightBinding();
    await delegate.addInitScript(script);
    await this.#page.safeNonStallingEvaluateInAllFrames(script.source, 'main');
  }
  async #take(): Promise<void> {
    const { delegate } = this.#page;
    await delegate.removeInitScripts([await this.#script]);
    const code = [CONTROLLER, BINDING].map((name) => `delete globalThis['${name}'];`).join(' ');
    await this.#page.safeNonStallingEvaluateInAllFrames(code, 'main');
    await delegate._forAllFrameSessions(({ _client }) => _client.send('Runtime.removeBinding', { name: BINDING }));
  }
}

/** Asks Playwright for the script that it would put into every page, for no page at all. */
async function scriptOf(context: ServerContext): Promise<Script> {
  const nowhere = Object.create(context, {
    pages: { value: () => [] },
    _crPages: { value: () => [] },
    initScripts: { value: [] },
  }) as ServerContext;
  await nowhere.exposePlaywrightBindingIfNeeded();
  if (!nowhere.bindingsInitScript) throw Error('This version of Playwright is built differently inside. See given.ts.');
  return nowhere.bindingsInitScript;
}

const bases = new WeakMap<ServerPage, Base>();
const serverOf = (page: Page): ServerPage => connectionOf(page).toImpl(page) as unknown as ServerPage;
const changed = new WeakSet<object>();
interface Sockets {
  readonly binding: Undoable;
  readonly script?: Undoable;
}
const sockets = new WeakMap<ServerPage, Sockets>();

/** Changes the class once. From then on what a page is given goes to that page. */
export function giveOnlyToPage(page: Page): void {
  const pages = Object.getPrototypeOf(serverOf(page)) as ServerPage;
  if (changed.has(pages)) return;
  changed.add(pages);
  const { browserContext: context } = serverOf(page);
  const script = scriptOf(context);
  script.catch(() => {});
  const before = Object.create(null, Object.getOwnPropertyDescriptors(pages)) as ServerPage;

  const baseOf = (one: ServerPage): Base => {
    const base = bases.get(one) ?? new Base(one, script);
    bases.set(one, base);
    return base;
  };
  const whole = <T extends Undoable>(progress: Progress, work: Promise<T>): Promise<T> =>
    progress.race(work).catch((error: unknown) => {
      void work.then((made) => made.dispose()).catch(() => {});
      throw error;
    });

  pages.exposeBinding = function (progress, name, run, noGlobal) {
    const give = async (): Promise<Binding> => {
      const base = baseOf(this);
      await base.hold();
      try {
        return await before.exposeBinding.call(this, WHOLE, name, run, noGlobal);
      } catch (error) {
        await base.release(Promise.resolve()).catch(() => {});
        throw error;
      }
    };
    return whole(progress, give());
  };
  pages.removeExposedBinding = async function (binding) {
    if (this._pageBindings.get(binding.name) !== binding) return;
    await baseOf(this).release(before.removeExposedBinding.call(this, binding));
  };
  pages.allInitScripts = function () {
    return [...(bases.get(this)?.scripts ?? []), ...before.allInitScripts.call(this)];
  };

  context.exposePlaywrightBindingIfNeeded = async () => {};
  /** Playwright gives this to the context, and all pages have it then. So each page gets it right before the script. */
  let onSocket: Run = () => {};
  context.getBindingClient = () => undefined;
  context.exposeBinding = async (_, name, run) => {
    if (name !== SOCKETS) throw Error('This would put something into the pages of all tabs.');
    onSocket = run;
    return { dispose: async () => {} };
  };
  pages.addInitScript = function (progress, source) {
    if (!source.includes(DISPATCH)) return before.addInitScript.call(this, progress, source);
    const run = onSocket;
    const give = async (): Promise<Script & Undoable> => {
      await takeSockets(this);
      const binding = await this.exposeBinding(WHOLE, hidden(SOCKETS), run);
      sockets.set(this, { binding });
      const more = source.replace(LAST_OF_SOCKETS, () => LAST_OF_SOCKETS + LEAVES);
      const script = await before.addInitScript.call(this, WHOLE, more);
      sockets.set(this, { binding, script });
      return { source: script.source, dispose: () => takeSockets(this) };
    };
    return whole(progress, give());
  };
}

async function takeSockets(page: ServerPage): Promise<void> {
  const its = sockets.get(page);
  if (!its) return;
  sockets.delete(page);
  // first, or a document that comes now would keep it
  await its.script?.dispose();
  await page.safeNonStallingEvaluateInAllFrames(`globalThis.${LEAVE}?.()`, 'main');
  await its.binding.dispose();
}
export async function forgetSockets(page: Page): Promise<void> {
  const connection = connectionOf(page);
  const server = serverOf(page);
  const dispatcher = (connection.toImpl(connection) as Dispatchers).existingDispatcher(server);
  // With it Playwright would think next time that the page still has it.
  if (dispatcher) delete dispatcher._routeWebSocketInitScript;
  await takeSockets(server);
}

/** Playwright does not wait for the functions that were handed to a start script when it takes that back. */
export async function goneFrom(page: Page): Promise<void> {
  await bases.get(serverOf(page))?.settled;
}

/** Those among what a script handed to `evaluate`. Playwright takes them back only when another page comes. */
export async function forgetHandedOver(page: Page): Promise<void> {
  const { _evaluateCallbacks: all, _bindings: known } = page as unknown as {
    readonly _evaluateCallbacks: { readonly name: string; readonly disposable: Undoable }[];
    readonly _bindings: Map<string, unknown>;
  };
  const gone = all.splice(0);
  for (const { name } of gone) known.delete(name);
  await Promise.all(gone.map(({ disposable }) => disposable.dispose()));
}
