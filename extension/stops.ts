// When a page calls a function of the browser that asks the person for something, the debugger holds it for a moment and we
// learn what it wants (asks.ts). No function of the page is changed.
//
// What was seen of such stops in Chrome 159:
// - The first stop at a function goes through all that the process has in memory, also what the page before left there: 5 ms
//   in a new tab, but 30 to 100 ms on most pages after the first. So a page gets one or a few at first, and the others
//   from when something is clicked. A tab of the person gets none before a script acts in it.
// - Pausing a document pauses its whole process, including other tabs. Never wait for the page or its frames here.
// - The browser itself notes when a page asks for the location or for notifications without a click. That costs nothing.
// - A stop belongs to the function in all pages of the same process, also in tabs that nobody uses. The page is not held
//   there, but the condition runs. So it looks for a name that only documents of this tab have.
// - Each page begins without stops. Its frames share most of them if they belong to the same process, but only from when one
//   more is set. The others are for each frame alone.
// - While there is one stop, the browser goes through all the memory again for each script world that begins, and a frame
//   has about five. That is 35 to 55 ms each on a large page, and a page of our own with 20 frames took 3 s instead of
//   0.5 s, some of the web 0.1 to 0.6 s more. A page builds them in one go, and no command reaches it meanwhile. So the
//   other stops wait a moment, to know how many there are, and a page with many frames gets its stops when something is
//   clicked.
import type { Protocol } from 'devtools-protocol';
import type { EarlyPermission } from '../src/shared/channel.ts';
import type { TabId } from '../src/shared/names.ts';
import { type Answer, answer, evaluate, newWorld, propertiesOf, type Value } from './answers.ts';
import { ASKS, type Held, inEach } from './asks.ts';
import { cut } from './debug.ts';
import { tell } from './port.ts';
import { type At, isRefused, post, send } from './send.ts';

type Step = () => Promise<boolean>;
type Opening = {
  readonly scripts: { id: string; shortInline: boolean }[];
  collecting: boolean;
  pasteSeen?: true;
  mediaSeen?: true;
};
type Document = {
  readonly world: number;
  opening?: Opening;
  ours: Promise<number> | null;
  readonly steps: Step[];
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
  /** Our script on its way into a part, and documents in which it has just begun. */
  readonly starting: Set<Promise<unknown>>;
  readonly pendingReports: Set<Promise<void>>;
  /** A click has to wait for it, */
  busy: Promise<unknown> | null;
  /** but only until this. */
  limit: Promise<unknown> | null;
};
const watched = new Map<number, Watched>();

/** Another one at each start, and none that says whose it is: a page could give it to a script of its own. */
const newName = (): string => `_${crypto.randomUUID().replaceAll('-', '')}`;

function starts(tab: Watched, work: Promise<unknown>): Promise<unknown> {
  tab.starting.add(work);
  return work.finally(() => tab.starting.delete(work));
}

/** Has to go out before the page of the tab or frame goes on. The answer comes after the news of all its documents. */
function turnOn(tab: Watched, part: Part): Promise<unknown> {
  const { at, name, source } = part;
  void post(at, 'Debugger.enable');
  // Passes over all but our own scripts. A page could measure how long its own `debugger` statements take.
  void post(at, 'Debugger.setBlackboxPatterns', { patterns: [`^(?!${source}$)`], skipAnonymous: true });
  // The first document of a window can share its names with the second, where this fails. It is there already then.
  const text = `${inEach(name)};\n//# sourceURL=${source}`;
  part.script = post(at, 'Page.addScriptToEvaluateOnNewDocument', { source: text, runImmediately: true });
  return starts(tab, part.script);
}

function newPage(): Page {
  const parsed = Promise.withResolvers<void>();
  setTimeout(parsed.resolve, 100);
  return { documents: new Map(), ids: new Set(), parsed, isUsed: false };
}

function add(tab: Watched, at: At, root?: string): void {
  const part: Part = { at, name: newName(), source: newName(), script: null, root, page: newPage() };
  tab.parts.set(at.sessionId ?? '', part);
  if (tab.on) void turnOn(tab, part);
}

/** `on`: a script acts there. Has to be called as soon as the tab is connected. */
export function watch(tabId: number, on: boolean): void {
  const tab: Watched = {
    parts: new Map(),
    on,
    mark: undefined,
    starting: new Set(),
    pendingReports: new Set(),
    busy: null,
    limit: null,
  };
  watched.set(tabId, tab);
  add(tab, { tabId });
}
export const forget = (tab: number): void => void watched.delete(tab);

export function use(tabId: number, on: boolean, mark?: string): void {
  const tab = watched.get(tabId);
  if (!tab) return;
  tab.mark = mark ?? tab.mark;
  if (tab.on === on) return;
  tab.on = on;
  if (on) return void after(tab, () => Promise.all([...tab.parts.values()].map((part) => turnOn(tab, part))));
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
  if (!tab?.on || !(acts || GOES.has(method))) return null;
  if (acts && (tab.busy || tab.starting.size > 0 || ![...tab.parts.values()].every(isReady)))
    void after(tab, async () => {
      // First the script, then the documents in which it has begun by then.
      await Promise.all([...tab.parts.values()].flatMap(({ script }) => script ?? []));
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
  const { at } = part;
  part.root ??= frame;
  const isRoot = frame === part.root;
  if (isRoot) part.page = newPage();
  const { page } = part;
  const opening: Opening = { scripts: [], collecting: true };
  const document: Document = { world, opening, ours: null, steps: [], rest: [] };
  page.documents.set(frame, document);
  // at once, because each further frame costs less then
  if (isTooMuch(page)) clear(at, page);
  void post(at, 'Log.enable');
  // A request of zero duration needs a negative threshold. Chromium forgets its default of -1 on navigation.
  void post(at, 'Log.startViolationsReport', { config: [{ name: 'discouragedAPIUse', threshold: -2 }] });
  const isTop = isRoot && !at.sessionId;
  await prepare(part, document, isTop);
  opening.collecting = !isTop && document.rest.length > 0;
  if (!document.rest.length) return;
  await page.parsed.promise;
  // The page stands still for each. So the page itself gets some, and a frame gets one: that is when it gets those of the
  // page too.
  const end = Date.now() + (isRoot ? 40 : 0);
  let isSet = false;
  while (document.rest.length > 0 && !isTooMuch(page) && !(isSet && Date.now() > end))
    isSet = (await document.rest.shift()?.()) || isSet;
  opening.collecting = false;
  // also one that was on its way when it became too much
  if (isTooMuch(page)) clear(at, page);
}

async function prepare({ at, name, page }: Part, document: Document, isTop: boolean): Promise<void> {
  const found = await evaluate(at, document.world, `${name}.find()`);
  if (!found.objectId) return;
  const all = await propertiesOf(at, found.objectId);
  const isOurs = ({ name }: { name: string }): boolean => name.startsWith('tool ');
  // In a tab of the person the page was there first. With what is the page's own nothing can be done unheard.
  if (all.result.some((one) => isOurs(one) && !isBrowsers(one.value?.description))) return;
  const early: Promise<boolean>[] = [];
  for (const one of all.result) {
    const { name: path, value } = one;
    if (isOurs(one) || !value?.objectId || !isBrowsers(value.description)) continue;
    const condition = `typeof ${name} !== 'undefined' && ${name}.hear('${path}', arguments[0], arguments)`;
    const { objectId } = value;
    const step: Step = async () => {
      const said = await post(at, 'Debugger.setBreakpointOnFunctionCall', { objectId, condition });
      const id = (said as { breakpointId: string } | undefined)?.breakpointId;
      if (id !== undefined) page.ids.add(id);
      return id !== undefined;
    };
    document.steps.push(step);
    if (isTop && ASKS[path]?.early) early.push(step());
    else document.rest.push(step);
  }
  await Promise.all(early);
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
    const held = await heldIn(part, world, watched.get(at.tabId ?? -1)?.mark).catch(() => null);
    const { frame, document } = documents.find((one) => one.document.world === world) ?? {};
    if (!held || !frame || !document) continue;
    const ours = (): Promise<number> => (document.ours ??= newWorld(at, frame));
    const refuse = async (...no: readonly unknown[]): Promise<boolean> =>
      (await evaluate(at, world, `${name}.refuse(${no.map((one) => JSON.stringify(one)).join()})`)).value === true;
    const { words, after }: Answer = await answer(at, held, ours, {
      name,
      refuse: ({ name, message, hasStack = false }) => refuse(name, message, hasStack),
    });
    if (document.opening) {
      if (words.includes('clipboard')) document.opening.pasteSeen = true;
      if (words.some((word) => KINDS[word])) document.opening.mediaSeen = true;
    }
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

const SCRIPTS = 4;
const MAX_SOURCE = 1_048_576;
const SHORT_INLINE = 4096;
const LEADING_COMMENTS = /^(?:\s|\/\/[^\r\n]*[\r\n]|\/\*(?:[^*]|\*(?!\/))*\*\/)+/;
const PASTE = /\bnavigator\s*\??\.\s*clipboard\s*\??\.\s*read(?:Text)?\s*\(/;
const MEDIA = /\bnavigator\s*\??\.\s*mediaDevices\s*\??\.\s*getUserMedia\s*\(/;

export async function earlyPermissions(tab: TabId): Promise<EarlyPermission[]> {
  const watching = watched.get(tab);
  if (!watching?.on) return [];
  await Promise.allSettled(watching.pendingReports);
  const checks: Promise<EarlyPermission[]>[] = [];
  let left = SCRIPTS;
  for (const part of watching.parts.values()) {
    for (const [frame, document] of part.page.documents) {
      const { opening } = document;
      if (!opening) continue;
      delete document.opening;
      if (!left || !opening.scripts.length) continue;
      opening.scripts.splice(left);
      left -= opening.scripts.length;
      checks.push(possibleIn(tab, part, frame, document, opening).catch(() => []));
    }
  }
  return [...new Set((await Promise.all(checks)).flat())];
}

/** An unused function can mention a call and a feature check can leave an instance. Even both are only a hint. */
async function possibleIn(
  tab: TabId,
  part: Part,
  frame: string,
  document: Document,
  opening: Opening,
): Promise<EarlyPermission[]> {
  const { at, name } = part;
  const current = (): boolean =>
    watched.get(tab)?.parts.get(at.sessionId ?? '') === part && part.page.documents.get(frame) === document;
  const source = async (scriptId: string): Promise<string> => {
    const result = await post(at, 'Debugger.getScriptSource', { scriptId });
    return (result as Protocol.Debugger.GetScriptSourceResponse | undefined)?.scriptSource ?? '';
  };
  const scripts = await Promise.all(
    opening.scripts.map(async ({ id, shortInline }) => ({
      text: (await source(id)).replace(LEADING_COMMENTS, ''),
      shortInline,
    })),
  );
  const possibleCall = (pattern: RegExp) => {
    let later = false;
    for (const { text, shortInline } of scripts) {
      const index = text.search(pattern);
      if (index === 0) return 'first';
      if (shortInline && index > 0) later = true;
    }
    return later ? 'later' : undefined;
  };
  const paste = !opening.pasteSeen && possibleCall(PASTE);
  const media = !opening.mediaSeen && possibleCall(MEDIA);
  if ((!paste && !media) || !current()) return [];
  const { url, pendingUrl } = await chrome.tabs.get(tab);
  if (!url || pendingUrl || !/^https?:/.test(url)) return [];

  // Runtime.queryObjects collects garbage. Even while a read waits, Chrome can lose the wrapper after a navigation.
  const objectGroup = newName();
  const evidence = async (method: 'readText' | 'getUserMedia', when: 'first' | 'later'): Promise<boolean> => {
    const { objectId } = await evaluate(at, document.world, `${name}.prototypes.${method}`, { objectGroup });
    if (!objectId || !current()) return false;
    if (when === 'first') return true;
    const result = await send(at, 'Runtime.queryObjects', { prototypeObjectId: objectId, objectGroup });
    const { objects } = result as Protocol.Runtime.QueryObjectsResponse;
    return /^Array\([1-9]\d*\)$/.test(objects.description ?? '');
  };
  try {
    const possible: EarlyPermission[] = [];
    if (paste && (await isOpen('clipboard', url)) && (await evidence('readText', paste))) possible.push('clipboard');
    if (
      media &&
      ((await isOpen('camera', url)) || (await isOpen('microphone', url))) &&
      (await evidence('getUserMedia', media))
    )
      possible.push('media');
    return current() ? possible : [];
  } finally {
    void post(at, 'Runtime.releaseObjectGroup', { objectGroup });
  }
}

async function stopped(part: Part, callFrameId: string | undefined): Promise<void> {
  let then: (isCut: boolean) => Promise<void>;
  let isCut = false;
  try {
    then = await read(part, Number(callFrameId?.split('.')[1]));
  } finally {
    await send(part.at, 'Debugger.resume').catch((error: unknown) => {
      isCut = true;
      // Without the connection the page is not held either.
      if (isRefused(error)) void cut(part.at.tabId as TabId, 'The page could not go on.');
    });
  }
  await then(isCut);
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
  if (method === 'Page.domContentEventFired') part?.page.parsed.resolve();
  if (method === 'Page.frameDetached') part?.page.documents.delete((params as { frameId: string }).frameId);
  if (method === 'Page.frameNavigated' && part) {
    const { frame } = params as { frame: { id: string; parentId?: string } };
    const document = part.page.documents.get(frame.id);
    if (document) delete document.opening;
    if (frame.parentId === undefined) part.root = frame.id;
  }
  if (method === 'Debugger.scriptParsed' && part) {
    const script = params as Protocol.Debugger.ScriptParsedEvent;
    const { url, executionContextId: world } = script;
    const { frameId } = (script.executionContextAuxData ?? {}) as { frameId?: string };
    const document = frameId === undefined ? undefined : part.page.documents.get(frameId);
    const opening = document?.opening;
    if (url === part.source && frameId !== undefined) {
      // It fails when the document is gone.
      void starts(
        tab,
        begin(part, frameId, world).catch(() => {}),
      );
    } else if (
      opening?.collecting &&
      document?.world === world &&
      opening.scripts.length < SCRIPTS &&
      !script.hasSourceURL &&
      (/^https?:/.test(url) || url === 'about:srcdoc') &&
      script.length !== undefined &&
      script.length <= MAX_SOURCE
    )
      opening.scripts.push({
        id: script.scriptId,
        shortInline: script.length <= SHORT_INLINE && (script.startLine > 0 || script.startColumn > 0),
      });
  }
  if (method === 'Debugger.paused' && part) {
    const { callFrames } = params as { callFrames: { callFrameId: string }[] };
    const work = stopped(part, callFrames[0]?.callFrameId).catch(() => {});
    tab.pendingReports.add(work);
    void work.then(() => tab.pendingReports.delete(work));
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
