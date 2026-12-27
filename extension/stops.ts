// When a page calls a function of the browser that asks the person for something, the debugger holds it for a moment and we
// learn what it wants (asks.ts). No function of the page is changed.
//
// What was seen of such stops, in Chrome 159 and Vivaldi 8.3:
// - The first stop at a function goes through all that the process has in memory, also what the page before left there: 5 ms
//   in a new tab, but 30 to 100 ms on most pages after the first. So a page gets one or a few at first, and the others
//   from when something is clicked. A tab of the person gets none before a script acts in it.
// - The page runs meanwhile, so what it asks for in its first moment is missed, and the browser's window opens. The first
//   stop was there 30 to 50 ms after the server's answer in Chrome and 160 to 240 ms in Vivaldi, on a slow computer with
//   6 pages loading at once 0.3 s and 1 s. To hold the page until then is worse: its whole process stands still, and pages
//   of other tabs in it, also the person's, stay half loaded for ever or crash.
// - The browser itself notes when a page asks for the location or for notifications without a click. That costs nothing.
// - A stop belongs to the function in all pages of the same process, also in tabs that nobody uses. The page is not held
//   there, but the condition runs. So it looks for a name that only documents of this tab have.
// - Each page begins without stops. Its frames share most of them if they belong to the same process, but only from when one
//   more is set. The others are for each frame alone.
// - While there is one stop, the browser goes through all the memory again for each script world that begins, and a frame
//   has about five. That is 35 to 55 ms each on a large page, and a page of our own with 20 frames took 3 s instead of
//   0.5 s, some of the web 0.1 to 0.6 s more. A page builds them in one go, and no command reaches it meanwhile. So the
//   first stop waits a moment, to know how many there are, and a page with many frames gets its stops when something is
//   clicked.
import type { TabId } from '../src/shared/names.ts';
import { type Answer, answer, evaluate, newWorld, propertiesOf, type Value } from './answers.ts';
import { type Held, inEach, ONLY_IN_VIVALDI } from './asks.ts';
import { cut } from './debug.ts';
import { tell } from './port.ts';
import { type At, isRefused, post, send } from './send.ts';
import { isVivaldi } from './windows.ts';

type Step = () => Promise<boolean>;
type Document = {
  readonly world: number;
  ours: Promise<number> | null;
  steps: readonly Step[];
  /** What is not set yet. Many pages are only read, so that is done when something is clicked. */
  rest: Step[];
};
type Page = {
  readonly documents: Map<string, Document>;
  readonly ids: Set<string>;
  readonly parsed: PromiseWithResolvers<void>;
  isUsed: boolean;
};
type Part = {
  readonly at: At;
  /** Under it our functions are in each document of this part. A new one each time that a script begins to act. */
  readonly name: string;
  readonly source: string;
  script: Promise<unknown> | null;
  root: string | undefined;
  page: Page;
};
type Watched = {
  readonly parts: Map<string, Part>;
  on: boolean;
  mark: string | undefined;
  readonly starting: Set<Promise<unknown>>;
  /** A click has to wait for it, */
  busy: Promise<unknown> | null;
  /** but only until this. */
  limit: Promise<unknown> | null;
};
const watched = new Map<number, Watched>();
const trace: string[] = ((globalThis as Record<string, unknown>)['trace'] = [] as string[]);
const T = (tab: number | undefined, ...what: unknown[]): void =>
  void trace.push(
    `${Date.now() % 1e6} ${tab} ${what.map((one) => (typeof one === 'string' ? one : JSON.stringify(one))).join(' ')}`,
  );
(globalThis as Record<string, unknown>)['T'] = T;

/** Another one at each start, and none that says whose it is: a page could give it to a script of its own. */
const newName = (): string => `_${crypto.randomUUID().replaceAll('-', '')}`;

/** Has to go out before the page of the tab or frame goes on. The answer comes after the news of all its documents. */
function turnOn(part: Part): Promise<unknown> {
  const { at, name, source } = part;
  T(at.tabId, 'turnOn', at.sessionId ?? 'root', name.slice(0, 5));
  void send(at, 'Debugger.enable').then(
    () => T(at.tabId, 'enabled'),
    (e) => T(at.tabId, 'NOT enabled', String(e)),
  );
  // Passes over all but our own scripts. A page could measure how long its own `debugger` statements take.
  void post(at, 'Debugger.setBlackboxPatterns', { patterns: [`^(?!${source}$)`], skipAnonymous: true });
  // The first document of a window can share its names with the second, where this fails. It is there already then.
  const text = `${inEach(name)};\n//# sourceURL=${source}`;
  return (part.script = post(at, 'Page.addScriptToEvaluateOnNewDocument', { source: text, runImmediately: true }));
}

function newPage(): Page {
  const parsed = Promise.withResolvers<void>();
  setTimeout(parsed.resolve, 100);
  return { documents: new Map(), ids: new Set(), parsed, isUsed: false };
}

function add(tab: Watched, at: At, root?: string): void {
  const part: Part = { at, name: newName(), source: newName(), script: null, root, page: newPage() };
  tab.parts.set(at.sessionId ?? '', part);
  if (tab.on) void turnOn(part);
}

/** `on`: a script acts there. Has to be called as soon as the tab is connected. */
export function watch(tabId: number, on: boolean): void {
  const tab: Watched = {
    parts: new Map(),
    on,
    mark: undefined,
    starting: new Set(),
    busy: null,
    limit: null,
  };
  watched.set(tabId, tab);
  add(tab, { tabId });
}
export const forget = (tab: number): void => (T(tab, 'forget'), void watched.delete(tab));

export function use(tabId: number, on: boolean, mark?: string): void {
  const tab = watched.get(tabId);
  if (!tab) return;
  tab.mark = mark ?? tab.mark;
  if (tab.on === on) return;
  tab.on = on;
  if (on) return void after(tab, () => Promise.all([...tab.parts.values()].map(turnOn)));
  for (const { at, root, script } of tab.parts.values()) {
    void post(at, 'Debugger.disable');
    void script?.then((said) => post(at, 'Page.removeScriptToEvaluateOnNewDocument', said as object));
    void post(at, 'Log.stopViolationsReport');
    add(tab, at, root);
  }
}

/** A frame of another site can stand still for long, and nobody would wait for it by hand. */
function setLimit(tab: Watched): void {
  const limit: Promise<unknown> = new Promise((over) => setTimeout(over, 2000)).then(() => {
    if (tab.limit === limit) tab.limit = null;
  });
  tab.limit = limit;
}

function after(tab: Watched, does: () => Promise<unknown> | undefined): Promise<unknown> {
  if (!tab.busy) setLimit(tab);
  const busy = Promise.resolve(tab.busy)
    .then(does)
    .then(() => {
      if (tab.busy === busy) tab.busy = null;
    });
  tab.busy = busy;
  return busy;
}

const isReady = ({ page: { documents } }: Part): boolean =>
  [...documents.values()].every(({ rest }) => rest.length === 0);

const GOES = new Set(['Page.navigate', 'Page.reload', 'Page.navigateToHistoryEntry']);

/** What has to be done before this command. Null: nothing, and it must go out at once, because the order counts. */
export function before(tabId: number, method: string, params: object): Promise<unknown> | null {
  const tab = watched.get(tabId);
  // The program leaves `userGesture` out where a script only reads.
  const acts = method.startsWith('Input.') || 'userGesture' in params;
  if (acts)
    T(
      tabId,
      'before',
      method,
      tab?.on,
      !!tab?.busy,
      tab?.starting.size,
      [...(tab?.parts.values() ?? [])].map((p) => [isReady(p), p.page.documents.size, p.page.ids.size]),
    );
  if (!tab?.on || !(acts || GOES.has(method))) return null;
  if (acts && (tab.busy || tab.starting.size > 0 || ![...tab.parts.values()].every(isReady)))
    void after(tab, async () => {
      for (const { page } of tab.parts.values()) page.parsed.resolve();
      await Promise.all(tab.starting);
      await Promise.all([...tab.parts.values()].map(finish));
    });
  return tab.busy && tab.limit && Promise.race([tab.busy, tab.limit]);
}

/** The page can have put something else in its place. This text has no other function. */
const isBrowsers = (description = ''): boolean => description.endsWith('{ [native code] }');

const FRAMES = 4;
const isTooMuch = ({ documents, isUsed }: Page): boolean => documents.size > FRAMES + 1 && !isUsed;

function clear(at: At, page: Page): void {
  for (const breakpointId of page.ids) void post(at, 'Debugger.removeBreakpoint', { breakpointId });
  page.ids.clear();
  for (const document of page.documents.values()) document.rest = [...document.steps];
}

async function begin(part: Part, frame: string, world: number): Promise<void> {
  const { at, name } = part;
  part.root ??= frame;
  const isRoot = frame === part.root;
  if (isRoot) part.page = newPage();
  const { page } = part;
  T(at.tabId, 'begin', frame.slice(0, 5), world, isRoot, name.slice(0, 5));
  const document: Document = { world, ours: null, steps: [], rest: [] };
  page.documents.set(frame, document);
  // at once, because each further frame costs less then
  if (isTooMuch(page)) clear(at, page);
  // it ends with each document
  void post(at, 'Log.enable');
  void post(at, 'Log.startViolationsReport', { config: [{ name: 'discouragedAPIUse', threshold: -1 }] });
  const [found, vivaldi] = await Promise.all([evaluate(at, world, `${name}.find()`), isVivaldi()]);
  T(at.tabId, 'found', found.objectId ?? null, world);
  if (!found.objectId) return;
  const all = await propertiesOf(at, found.objectId);
  const isOurs = ({ name }: { name: string }): boolean => name.startsWith('tool ');
  // In a tab of the person the page was there first. With what is the page's own nothing can be done unheard.
  if (all.result.some((one) => isOurs(one) && !isBrowsers(one.value?.description))) return;
  document.steps = all.result.flatMap((one): Step[] => {
    const { name: path, value } = one;
    if (isOurs(one) || !value?.objectId || !isBrowsers(value.description)) return [];
    if (path === ONLY_IN_VIVALDI && !vivaldi) return [];
    const condition = `typeof ${name} !== 'undefined' && ${name}.hear('${path}', arguments[0])`;
    const { objectId } = value;
    return [
      async () => {
        const said = await send(at, 'Debugger.setBreakpointOnFunctionCall', { objectId, condition }).catch((e) =>
          T(at.tabId, 'NOT SET', path, String(e)),
        );
        if (path.includes('Credentials')) T(at.tabId, 'set', path, said, world);
        const id = (said as { breakpointId: string } | undefined)?.breakpointId;
        if (id !== undefined) page.ids.add(id);
        return id !== undefined;
      },
    ];
  });
  document.rest = [...document.steps];
  await page.parsed.promise;
  // The page stands still for each. So the page itself gets some, and a frame gets one: that is when it gets those of the
  // page too.
  const end = Date.now() + (isRoot ? 40 : 0);
  let isSet = false;
  while (document.rest.length > 0 && !isTooMuch(page) && !(isSet && Date.now() > end))
    isSet = (await document.rest.shift()?.()) || isSet;
  // also one that was on its way when it became too much
  if (isTooMuch(page)) clear(at, page);
}

/** Something is clicked: now all stops have to be there. */
async function finish({ page }: Part): Promise<void> {
  page.isUsed = true;
  for (const { rest } of page.documents.values()) while (rest.length > 0) await rest.shift()?.();
}

const KINDS: Readonly<Record<string, string>> = { camera: 'videoinput', microphone: 'audioinput' };
async function devices(at: At, ours: Promise<number>): Promise<string> {
  const expression = 'navigator.mediaDevices.enumerateDevices().then((all) => all.map(({ kind }) => kind).join())';
  return String((await evaluate(at, await ours, expression, { awaitPromise: true, returnByValue: true })).value);
}

async function isMarked(at: At, mark: string | undefined, proxy: string | undefined): Promise<boolean> {
  const { internalProperties } = await propertiesOf(at, proxy);
  const handler = internalProperties?.find(({ name }) => name === '[[Handler]]')?.value?.objectId;
  if (!mark || !handler) return false;
  return (await propertiesOf(at, handler)).result.some(({ name }) => name === mark);
}

/**
 * What the page gave in the call. Seen from outside, an object is a Proxy or not, and the page does not hear of the look.
 * Null: this document was not asked, or by us.
 */
async function heldIn({ at, name }: Part, world: number, mark: string | undefined): Promise<Held | null> {
  let proxy: Value | undefined;
  for (;;) {
    const { objectId } = await evaluate(at, world, `${name}.next(${proxy !== undefined})`);
    if (!objectId) break;
    proxy = (await propertiesOf(at, objectId)).result.find(({ value }) => value?.subtype === 'proxy')?.value;
    if (proxy && (await isMarked(at, mark, proxy.objectId))) return null;
  }
  return (await evaluate(at, world, `${name}.held()`, { returnByValue: true })).value as Held | null;
}

async function read(part: Part, caller: number): Promise<(isCut: boolean) => Promise<void>> {
  const { at, name, page } = part;
  const documents = [...page.documents].map(([frame, document]) => ({ frame, document }));
  // A page can call the function of a frame. Then the frame knows what it was asked.
  for (const world of new Set([caller, ...documents.map(({ document }) => document.world)])) {
    // one of them can have gone just now
    const held = await heldIn(part, world, watched.get(at.tabId ?? -1)?.mark).catch(
      (e) => (T(at.tabId, 'HELD', String(e)), null),
    );
    T(at.tabId, 'held', world, held?.path ?? null, !!documents.find((one) => one.document.world === world));
    const { frame, document } = documents.find((one) => one.document.world === world) ?? {};
    if (!held || !frame || !document) continue;
    const ours = (): Promise<number> => (document.ours ??= newWorld(at, frame));
    const refuse = async (...no: readonly unknown[]): Promise<boolean> =>
      (await evaluate(at, world, `${name}.refuse(${no.map((one) => JSON.stringify(one)).join()})`)).value === true;
    const { words, after }: Answer = await answer(at, held, ours, {
      name,
      refuse: ({ name, message, hasStack = false }) => refuse(name, message, hasStack),
    });
    return async (isCut) => {
      // Without one, the page gets its no from the browser at once.
      const there = words.some((word) => KINDS[word]) ? await devices(at, ours()) : '';
      await Promise.all([
        asked(
          at.tabId as TabId,
          // A key of ours for passkeys goes with the connection, and then the browser asks.
          words.filter((word) => (KINDS[word] ? there.includes(KINDS[word]) : !(isCut && after && word === 'refused'))),
        ),
        after?.(at, ours()),
      ]);
    };
  }
  return async () => {};
}

async function asked(tab: TabId, words: readonly string[]): Promise<void> {
  const refused = words.includes('refused');
  const { url } = await chrome.tabs.get(tab);
  for (const what of words)
    if (what !== 'refused' && (refused || (await isOpen(what, url)))) tell({ on: 'asks', tab, what, refused });
}

/** Whether the browser would ask the person about this permission. If it is settled, the page gets its answer at once. */
async function isOpen(what: string, primaryUrl: string | undefined): Promise<boolean> {
  const settings = chrome.contentSettings as unknown as Record<string, chrome.contentSettings.ContentSetting<string>>;
  if (!primaryUrl || !settings[what]) return true;
  return (await settings[what].get({ primaryUrl })).setting === 'ask';
}

/** The page is held in a call, and goes on in any case. */
async function stopped(part: Part, world: number): Promise<void> {
  let then: ((isCut: boolean) => Promise<void>) | undefined;
  let isCut = false;
  T(part.at.tabId, 'stopped', world);
  try {
    then = await read(part, world);
  } catch (e) {
    T(part.at.tabId, 'READ', String(e));
    throw e;
  } finally {
    T(part.at.tabId, 'resume', !!then);
    await send(part.at, 'Debugger.resume').catch((error: unknown) => {
      isCut = true;
      T(part.at.tabId, 'RESUME', String(error));
      // Without the connection the page is not held either.
      if (isRefused(error)) void cut(part.at.tabId as TabId, 'The page could not go on.');
    });
  }
  await then?.(isCut);
}

export function hears(tabId: number, sessionId: string | undefined, method: string, params: object = {}): boolean {
  const tab = watched.get(tabId);
  if (!tab) return false;
  if (method === 'Target.attachedToTarget') {
    const { sessionId, targetInfo } = params as { sessionId: string; targetInfo: { type: string; targetId: string } };
    if (targetInfo.type === 'iframe') add(tab, { tabId, sessionId }, targetInfo.targetId);
  }
  if (method === 'Target.detachedFromTarget') tab.parts.delete((params as { sessionId: string }).sessionId);
  const part = tab.parts.get(sessionId ?? '');
  if (/frameNavigated|frameDetached|domContent|paused|resumed/.test(method))
    T(tabId, method, (params as { frame?: { url: string } }).frame?.url ?? '');
  if (method === 'Page.domContentEventFired') part?.page.parsed.resolve();
  if (method === 'Page.frameDetached') part?.page.documents.delete((params as { frameId: string }).frameId);
  if (method === 'Page.frameNavigated' && part) {
    const { frame } = params as { frame: { id: string; parentId?: string } };
    if (frame.parentId === undefined) part.root = frame.id;
  }
  if (method === 'Debugger.scriptParsed' && part) {
    const {
      url,
      executionContextId: world,
      executionContextAuxData: { frameId } = {},
    } = params as { url: string; executionContextId: number; executionContextAuxData?: { frameId?: string } };
    if (url === part.source && frameId !== undefined) {
      // It fails when the document is gone.
      const starting: Promise<unknown> = begin(part, frameId, world)
        .catch(() => {})
        .finally(() => tab.starting.delete(starting));
      tab.starting.add(starting);
    }
  }
  if (method === 'Debugger.paused' && part) {
    const { callFrames } = params as { callFrames: { callFrameId: string }[] };
    void stopped(part, Number(callFrames[0]?.callFrameId.split('.')[1])).catch(() => {});
  }
  if (method === 'Log.entryAdded') {
    const { source, text = '' } = (params as { entry: { source: string; text?: string } }).entry;
    const what = /^Only request (geolocation|notification)/.exec(text)?.[1];
    if (source !== 'violation' || !what || !tab.on) return false;
    void asked(tabId as TabId, [what === 'geolocation' ? 'location' : 'notifications']);
    return true;
  }
  return method.startsWith('Debugger.');
}
