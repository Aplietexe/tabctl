// The places inside Playwright that tabctl relies on, all in this file and in given.ts. It is pinned to one version, and a
// new one is only taken after every check has passed.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { APIRequestContext, BrowserContext, Download, ElementHandle, Frame, Page, Request } from 'playwright-core';
import { write } from '../../page/write.ts';
import type { JsonObject } from '../../shared/channel.ts';

type SendOptions = { signal?: AbortSignal | undefined };
interface Connection {
  sendMessageToServer(object: unknown, method: string, params: unknown, options: SendOptions): Promise<unknown>;
  toImpl(page: Page): { delegate: { _targetId: string }; keyboard: Keyboard };
  toImpl(itself: Connection): object;
  toImpl(frame: Frame): { utilityContext(): Promise<OwnWorld>; readonly _id: string };
  toImpl(element: ElementHandle): Handle;
  toImpl(request: Request): { wallTimeMs(): number };
}
interface OwnWorld {
  evaluate<T, G>(look: (given: G) => T, given: G): Promise<T>;
  evaluateHandle<T>(look: () => T): Promise<Found<T>>;
}
/** Something that a function found in a document. It is gone with that document: then `evaluate` fails. */
export interface Found<T> {
  /** Runs in the same document, out of the page's sight. Only what JSON knows goes in and comes out. */
  evaluate<Given, Result>(run: (found: T, given: Given) => Result, given: Given): Promise<Result>;
  dispose(): void;
}
interface Files {
  toImpl(file: object): { localPath?: () => string } | undefined;
}
/** Playwright's own half of the keyboard. `progress` ends when its call is called off. */
interface Keyboard {
  type(progress: unknown, text: string): Promise<void>;
  press(progress: unknown, key: string): Promise<void>;
  insertText(progress: unknown, text: string): Promise<void>;
}
export function connectionOf(object: BrowserContext | APIRequestContext | Page | Frame | Request): Connection {
  const { _connection: connection } = object as unknown as { _connection?: Partial<Connection> };
  if (typeof connection?.sendMessageToServer !== 'function' || typeof connection.toImpl !== 'function')
    throw Error('This version of Playwright is built differently inside. See relay/inside.ts.');
  return connection as Connection;
}

/** Which tab of the browser a page is. Undefined if it is gone already: some pages are told of only when they close. */
export function targetOf(page: Page): string | undefined {
  try {
    return connectionOf(page).toImpl(page).delegate._targetId;
  } catch {
    return undefined;
  }
}

/** Classes whose objects belong to a page and to no connection. */
const LOOSE =
  /^(Locator|FrameLocator|Keyboard|Mouse|Touchscreen|Clock|Credentials|Coverage|ConsoleMessage|Download|FileChooser|APIResponse|WebError|WebStorage|WebMCP|Video|Screencast)$/;

/** Playwright's objects on the side of the script, as far as they say where they belong. */
interface Part {
  readonly _type?: string;
  readonly _guid?: string;
  readonly _selector?: string;
  readonly _connection?: unknown;
  readonly _page?: Page | null;
  readonly _frame?: Part;
  readonly _request?: Part;
  readonly _parent?: Part;
  _safePage?(): Page | null;
}

/**
 * The class of one of Playwright's objects, such as Page, and undefined for anything else. Data is none of them, whatever
 * its fields are called: a page or a script can give them any name.
 */
export function kindOf(value: object): string | undefined {
  const made: unknown = (Object.getPrototypeOf(value) as object | null)?.constructor;
  if (typeof made !== 'function' || made === Object) return undefined;
  const { _connection: connection, _type: type } = value as Part;
  if (connection && typeof type === 'string') return type;
  const name = made.name.replace(/^_|\d+$/g, '');
  return LOOSE.test(name) ? name : undefined;
}

/** The page that an object of Playwright's is, is in or is about, if there is one. */
export function pageAround(value: object): Page | undefined {
  for (let at: Part | undefined = value; at; at = at._frame ?? at._request ?? at._parent) {
    // A page is one of these parts itself.
    if (at._type === 'Page') return at as unknown as Page;
    const page = at._page ?? at._safePage?.();
    if (page) return page;
  }
  return undefined;
}

/** What Playwright has on a page and on its context, each with its own. */
interface Both {
  _routes: readonly unknown[];
  _webSocketRoutes: readonly unknown[];
  _harRouters: readonly unknown[];
  _timeoutSettings: { _parent?: unknown };
  _disposeHarRouters(): void;
  _updateInterceptionPatterns(): Promise<void>;
  _updateWebSocketInterceptionPatterns(): Promise<void>;
  _onRoute(route: unknown): Promise<void>;
  _onWebSocketRoute(route: unknown): Promise<void>;
}
const contexts = new WeakMap<Page, BrowserContext & Both>();
/**
 * The context as this page alone has it. All scripts share the real one, so the routes and the time limits that a script
 * gives to the context are kept here, for each of its pages. As in Playwright a page comes first, and then its context.
 */
export function contextOf(page: Page): BrowserContext & Both {
  const known = contexts.get(page);
  if (known) return known;
  const own = page as Page & Both;
  const shared = page.context() as BrowserContext & Both;
  const Limits = own._timeoutSettings.constructor as new (parent: unknown) => Both['_timeoutSettings'];
  const its = Object.assign(Object.create(shared) as typeof shared, {
    _routes: [],
    _webSocketRoutes: [],
    _harRouters: [],
    _timeoutSettings: new Limits(shared._timeoutSettings),
  });
  contexts.set(page, its);
  own._timeoutSettings._parent = its._timeoutSettings;
  const asIts = Object.create(own, { _browserContext: { value: its } }) as Both;
  for (const name of ['_onRoute', '_onWebSocketRoute'] as const) own[name] = own[name].bind(asIts);
  // The browser is asked for the requests of the page, whoever of the two wants them.
  const ask = [
    ['_updateInterceptionPatterns', '_routes'],
    ['_updateWebSocketInterceptionPatterns', '_webSocketRoutes'],
  ] as const;
  for (const [name, routes] of ask) {
    const update = own[name];
    own[name] = its[name] = () =>
      update.call(Object.create(own, { [routes]: { value: [...own[routes], ...its[routes]] } }) as Both);
  }
  page.once('close', () => its._disposeHarRouters());
  return its;
}
/** Nothing changes the requests of this page any more. */
export async function forgetRoutes(page: Page): Promise<void> {
  const own = page as Page & Both;
  for (const one of [own, contextOf(page)]) {
    one._routes = [];
    one._webSocketRoutes = [];
    one._disposeHarRouters();
  }
  await Promise.all([own._updateInterceptionPatterns(), own._updateWebSocketInterceptionPatterns()]);
}

/** Where such an object looks. It is the same for two locators that say the same. */
export function placeOf(value: object): string {
  const { _guid: id = '', _frame: frame, _selector: selector = '' } = value as Part;
  return `${id}${frame ? placeOf(frame) : ''} ${selector}`;
}

interface Navigated {
  /** Absent when only the address changed, and `error` when another page did not come. */
  readonly newDocument?: object;
  readonly error?: string;
}
/** Runs whenever the page gets another document. Playwright's own event for pages does not say whether it is one. */
export function onDocument(page: Page, run: () => void): void {
  const { _eventEmitter: events } = page.mainFrame() as unknown as {
    _eventEmitter: { on(event: 'navigated', listener: (event: Navigated) => void): void };
  };
  events.on(NAVIGATED, ({ newDocument, error }) => {
    if (newDocument && error === undefined) run();
  });
}
const NAVIGATED = 'navigated';
/** Where that comes from. It is there once. */
export const TELLS_NAVIGATED = `this._eventEmitter.emit("${NAVIGATED}", event);`;

/** The tab has its own size again, as before `setViewportSize`. Playwright has no way to say so. */
export async function forgetSize(page: Page): Promise<void> {
  const impl = connectionOf(page).toImpl(page) as { _emulatedSize?: unknown };
  delete impl._emulatedSize;
  (page as { _viewportSize?: unknown })._viewportSize = null;
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.clearDeviceMetricsOverride');
  await session.detach();
}

/** Playwright looks for the file of a download under the name the browser gave the download. */
export function guidOf(download: Download): string | undefined {
  const { _artifact: file } = (download ?? {}) as unknown as { _artifact?: { _connection?: Files } };
  const own = file && file._connection?.toImpl(file);
  return typeof own?.localPath === 'function' ? path.basename(own.localPath()) : undefined;
}

/** Where Playwright's script for pages begins to count the references of a snapshot, and the function that gives them. */
export const COUNTS_REFERENCES = 'var lastRef = 0;';
export const GIVES_REFERENCES = 'ariaSnapshotJSON';

/**
 * Playwright looks where the press of a click lands, and tries again if that is not where it should. It does not look at
 * the release: when the window changes its size between the two, the page gets no click and the script hears it did.
 */
const LOOKS = 'let listener = (event) => {';
const LOOKS_TWICE = `let missed;
    let listener = (event) => {
      if (missed === void 0 && event.isTrusted && event.type === "pointerup" && event.button === 0)
        missed = this.expectHitTarget({ x: event.clientX, y: event.clientY }, element);`;
const STOPS = 'const stop = () => {';
const STOPS_WITH = 'const stop = (isMoved) => {';
const SAYS = 'return result || "done";';
const SAYS_MISSED = 'return (isMoved && result === "done" && missed) || result || "done";';
const ASKS = '(h) => h.stop()';
/** Each is there once. */
export const CLICKS = { inThePage: [LOOKS, STOPS, SAYS], outside: ASKS };

/**
 * The classes of its scripts. What a script runs in the page itself can call a function of the page, and that finds their
 * names in the `stack` of an error. So they have others, and at each start new ones.
 */
const CLASSES = /\b(Utility|Injected)Script\b/g;
const MAKES_ONE = /new \(module\.exports\.(?:Utility|Injected)Script\(\)\)/;
const OTHER = `_${randomUUID().replaceAll('-', '')}`;

/** Through this one function pages call all that scripts gave them. */
export const BINDING = '__playwright__binding__';
/** What Playwright puts into a page that a script gives functions to. Sites look for these names too. */
const IN_PAGES = /__playwright__binding__(?:controller__)?|__pwWebSocket(?:Binding|Dispatch|Leave)/g;
/** What such a thing is called in the page. */
export const hidden = (name: string): string => `${OTHER}${name.length}`;
const hideIn = (text: string): string => text.replace(IN_PAGES, hidden);
/** The same for a whole command. */
export function hideNames(params: JsonObject): JsonObject {
  const text = JSON.stringify(params);
  const changed = hideIn(text);
  return changed === text ? params : (JSON.parse(changed) as JsonObject);
}

/** Playwright's script for pages, or something else that it runs there. */
export function changeScript(script: string, lastReference: number): string {
  const renamed = MAKES_ONE.test(script) ? hideIn(script.replace(CLASSES, (_, of: string) => hidden(of))) : script;
  return renamed.includes(COUNTS_REFERENCES)
    ? renamed
        .replace(COUNTS_REFERENCES, `var lastRef = ${lastReference};`)
        .replace(LOOKS, LOOKS_TWICE)
        .replace(STOPS, STOPS_WITH)
        .replace(SAYS, SAYS_MISSED)
    : renamed;
}
/** When it asks where a click landed: everything can have moved meanwhile. */
export function sayIsMoved(params: JsonObject): JsonObject {
  const { functionDeclaration: call } = params;
  if (typeof call !== 'string') return params;
  return { ...params, functionDeclaration: call.replace(`"${ASKS}"`, '"(h) => h.stop(true)"') };
}

/**
 * Runs a function in Playwright's own script world, where the page sees neither it nor what it is given. Playwright's own
 * `evaluate` runs in the page's, which can listen in on every function there.
 */
export async function findIn<T>(frame: Frame, look: () => T): Promise<Found<T>> {
  const world = await connectionOf(frame).toImpl(frame).utilityContext();
  return world.evaluateHandle(look);
}

/** The same for a function that needs nothing of what is there. */
export async function lookIn<T, G>(frame: Frame, look: (given: G) => T, given: G): Promise<T> {
  const world = await connectionOf(frame).toImpl(frame).utilityContext();
  return world.evaluate(look, given);
}

/** The frames in which a call of one of Playwright's objects can have run: all, where only the page knows which. */
export function framesAround(value: object): readonly Frame[] {
  const { _selector: selector = '' } = value as Part;
  const page = pageAround(value);
  if (selector.includes(ENTERS_FRAME)) return page?.frames() ?? [];
  for (let at: Part | undefined = value; at; at = at._frame ?? at._parent)
    if (at._type === 'Frame') return [at as unknown as Frame];
    else if (at._type === 'Page') break;
  return page ? [page.mainFrame()] : [];
}
/** In what a locator looks for, where it goes on inside of a frame. */
export const ENTERS_FRAME = 'internal:control=enter-frame';

/**
 * When such a request fails, its error lists all headers that were sent and came back. Playwright has put the cookies of the
 * person in there by itself.
 */
function withoutHeaders(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  // oxlint-disable-next-line no-control-regex -- colours for a terminal
  const HEADER = /\n(?:\u001b\[2m)? {4}- [^\s:]+: .*/g;
  const { message, stack } = error;
  error.message = message.replace(HEADER, '');
  if (stack !== undefined) error.stack = stack.replace(HEADER, '');
  if ('log' in error) delete error.log;
  return error;
}

/** Its name in the browser. */
export const idOf = (frame: Frame): string => connectionOf(frame).toImpl(frame)._id;
/** When its page sent it, in ms since 1970. */
export const beganAt = (request: Request): number => connectionOf(request).toImpl(request).wallTimeMs();

const stopping = new AsyncLocalStorage<AbortSignal>();
/** What Playwright is asked inside `run` hangs on the signal. */
export const until = <T>(signal: AbortSignal, run: () => T): T => stopping.run(signal, run);

/**
 * Each request to Playwright can be called off alone. Its own preparations are not requests and go on: refusing those too
 * left 8 of 15 tabs unusable.
 *
 * `ready`: what a request about this page has to wait for, if anything. A tab that was let go is connected again before
 * Playwright starts: what it had in the page is gone, and it finds that out only then.
 *
 * `sends`: what a request to a server is made of, before Playwright makes it by itself and not in a tab.
 *
 * And for a picture Playwright hides the text cursor by changing the style of every field, which a page can see.
 */
export function changeRequests(
  context: BrowserContext | APIRequestContext,
  ready: (page: Page, method: string) => Promise<unknown> | undefined,
  sends: (request: JsonObject) => void,
): void {
  const connection = connectionOf(context);
  const send = connection.sendMessageToServer.bind(connection);
  connection.sendMessageToServer = (object, method, params, options) => {
    const asked = method === 'screenshot' ? { caret: 'initial', ...(params as object) } : params;
    const given = [options.signal, stopping.getStore()].filter((one) => one !== undefined);
    const signal = given.length > 1 ? AbortSignal.any(given) : given[0];
    if (method === 'fetch') {
      sends(params as JsonObject);
      return send(object, method, asked, { ...options, signal }).catch((error: unknown) => {
        throw withoutHeaders(error);
      });
    }
    const go = (): Promise<unknown> => send(object, method, asked, { ...options, signal });
    // Playwright refuses it, so it does nothing in the page and waits for nothing.
    if (signal?.aborted) return go();
    if (kindOf(object as object) === 'ElementHandle') takeTurns(connection.toImpl(object as ElementHandle));
    const page = pageAround(object as object);
    const waits = page && ready(page, method);
    return waits ? waits.then(go) : go();
  };
}

/** In this page text goes in whole and without keys, however a script types it. Only Enter stays a key: it sends forms. */
export function typeWithoutKeys(page: Page): void {
  const { keyboard } = connectionOf(page).toImpl(page);
  keyboard.type = async (progress, text) => {
    for (const part of text.split(/(\r\n|\r|\n)/))
      if (/^[\r\n]/.test(part)) await keyboard.press(progress, 'Enter');
      else if (part) await keyboard.insertText(progress, part);
  };
}

const changed = new WeakSet<object>();
/**
 * Playwright learns from a console message that its `setContent` is done, and tabctl does not listen to the console:
 * sites can notice that. `Page.setContent` calls the one of its main frame.
 */
export function giveOwnSetContent(page: Page): void {
  const frames = Object.getPrototypeOf(page.mainFrame()) as Frame;
  if (changed.has(frames)) return;
  changed.add(frames);
  frames.setContent = async function (this: Frame, html, { waitUntil = 'load', timeout = 30_000 } = {}) {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, fail) => {
      if (timeout) timer = setTimeout(() => fail(Error(`setContent: Timeout ${timeout}ms exceeded.`)), timeout);
    });
    try {
      await Promise.race([this.evaluate(write, { html, until: waitUntil }), late]);
      if (waitUntil === 'networkidle') await this.waitForLoadState('networkidle', { timeout });
    } finally {
      clearTimeout(timer);
    }
  };
}

type Attempt = (progress: Progress, ...given: unknown[]) => Promise<unknown>;
/** The time that a call has. */
interface Progress {
  race<T>(work: Promise<T>): Promise<T>;
}
/** An element on Playwright's own side, and a frame there. */
interface Handle {
  readonly _page: object;
  _performPointerAction: Attempt;
}
type Act = (progress: Progress, handle: Handle, ...more: unknown[]) => Promise<unknown>;
interface Finds {
  _retryWithProgressIfNotConnected: (progress: Progress, target: unknown, how: unknown, act: Act) => Promise<unknown>;
}
/**
 * Playwright watches in each frame where a click lands, and has one place for that. With two clicks at once the second one
 * takes it. Then it stopped the first click, and Playwright said that both were done. So in one page each attempt waits
 * for the one before. The class with the attempts is at hand only with an element: here with one that Playwright looked
 * for, and in `changeRequests` with one that a script has.
 */
export function clickOneByOne(page: Page): void {
  const server = connectionOf(page).toImpl(page.mainFrame());
  const frames = Object.getPrototypeOf(server) as Finds;
  if (changed.has(frames)) return;
  changed.add(frames);
  const find = frames._retryWithProgressIfNotConnected;
  frames._retryWithProgressIfNotConnected = function (progress, target, how, act) {
    return find.call(this, progress, target, how, (inner, handle, ...more) => {
      takeTurns(handle);
      return act(inner, handle, ...more);
    });
  };
}
const turns = new WeakMap<object, Promise<unknown>>();
function takeTurns(one: Handle): void {
  const handles = Object.getPrototypeOf(one) as Handle;
  if (changed.has(handles)) return;
  changed.add(handles);
  const attempt = handles._performPointerAction;
  handles._performPointerAction = async function (progress, ...given) {
    const before = turns.get(this._page);
    const own = (async () => {
      await progress.race(Promise.resolve(before));
      return attempt.call(this, progress, ...given);
    })();
    // One that gave up while it waited is no reason to go on.
    turns.set(this._page, Promise.allSettled([before, own]));
    return own;
  };
}
