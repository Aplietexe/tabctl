// On X11 a helper outside the browser keeps the keyboard where the person is (src/os/front.linux.ts). It hears that the
// browser wants a window in front, and not why. This tells it what only the browser knows: where agents work, whose each new
// window is, and when an agent can have been the reason.
import type { LastInput, Reason, SeenPerson, SeenWindow, What } from '../src/shared/channel.ts';
import { onUsed, wasUsed, willBeUsed } from './debug.ts';
import { knownPersons, saidPersons } from './focus.ts';
import { tell } from './port.ts';
import { agentsWindow, isOurPage, onInFront, tabInFront } from './windows.ts';

let hasHelper = false;
export const isKept = (): boolean => hasHelper;
export function start(isFrontKept: boolean): void {
  hasHelper = isFrontKept;
  told = '[]';
  void looks();
}

/** What the helper has not been told yet, one after the other. */
let last: Promise<unknown> = Promise.resolve();
const tells = (what: () => Promise<void>): Promise<unknown> => (last = last.then(what).catch(() => {}));
/** Ends when it has been told all that was to tell by now. */
export const allTold = (): Promise<unknown> => last;

// ---- which windows there are, and where agents work

const EVERY: chrome.windows.QueryOptions = { windowTypes: ['normal', 'popup', 'panel', 'app', 'devtools'] };
/** As it was told last. */
let told = '[]';
/** The window that each tab is in. By the time that the browser answers, a tab can be closed. */
const windowOf = new Map<number, number>();
/** Tabs of agents whose page asks whether it may be left. */
const asking = new Set<number>();
/** When the browser said of each window that it is the last one in front. */
const lastAt = new Map<number, number>();
let times = 0;
const isLast = (window: number): void => void lastAt.set(window, ++times);
/** The one of which it said so last. NONE is also one that nobody sees here. */
let saidLast: number = chrome.windows.WINDOW_ID_NONE;
/** When an agent was about to press in each, and the browser knew that the page does not have the keyboard. */
const doubtedAt = new Map<number, number>();
let doubts = 0;

let isLooking = false;
export function looks(): Promise<unknown> {
  if (!hasHelper || isLooking) return last;
  isLooking = true;
  return tells(async () => {
    isLooking = false;
    const all = await chrome.windows.getAll({ populate: true, ...EVERY });
    const last = times > 0 ? undefined : await chrome.windows.getLastFocused(EVERY).catch(() => undefined);
    if (last?.id !== undefined && times === 0) isLast(last.id);
    const tabs = all.flatMap((window) => window.tabs ?? []);
    for (const { id = -1, windowId } of tabs) windowOf.set(id, windowId);
    // Also for a while after a script: what its page does then can come of that.
    const isTaken = ({ id = -1 }: chrome.tabs.Tab): boolean => wasUsed(id) || willBeUsed(id);
    const behind = new Set(tabs.filter(isTaken).map(({ windowId }) => windowId));
    const askingIn = new Set(tabs.filter(({ id = -1 }) => asking.has(id)).map(({ windowId }) => windowId));
    const ours = tabs.find(isOurPage)?.windowId;
    const fronts = tabs.filter(({ active }) => active);
    const windows = fronts.map((tab): SeenWindow => {
      const { windowId, title = '' } = tab;
      const use = isTaken(tab) ? 'front' : behind.has(windowId) ? 'behind' : null;
      const at = { lastAt: lastAt.get(windowId) ?? 0, doubtedAt: doubtedAt.get(windowId) ?? 0 };
      const is = { isOurs: windowId === ours, isLast: windowId === saidLast, isAsking: askingIn.has(windowId) };
      return { window: windowId, title, use, ...at, ...is };
    });
    const now = JSON.stringify(windows);
    if (now === told) return;
    told = now;
    tell({ on: 'uses', windows });
  });
}

// ---- why the browser wants a window in front

/**
 * An agent is about to press or type there. That brings the window in front if it does not have the keyboard, as far as the
 * browser knows, or if a question over the page has that. The helper can still prevent it.
 */
export async function checks(tab: number): Promise<void> {
  const window = windowOf.get(tab);
  if (!hasHelper || window === undefined || tabInFront(window) !== tab) return;
  const its = await chrome.windows.get(window, EVERY).catch(() => undefined);
  if (!its || its.focused) return;
  doubtedAt.set(window, ++doubts);
  await looks();
}

function caused(window: number, of: Reason['of'] = 'agents'): void {
  if (hasHelper) tell({ on: 'caused', window, of, at: Date.now(), last: null });
}

/** What comes of one thing in the browser comes at once. This is for a busy computer. */
const SOON_MS = 500;
/** When an agent last gave each tab something that lets its page open a window, and for how long that is so. */
const inputAt = new Map<number, number>();
const ACTIVE_MS = 5_000 + SOON_MS;
export const hadInput = (tab: number): boolean => Date.now() - (inputAt.get(tab) ?? -Infinity) < ACTIVE_MS;
/** Where each page was in front last, and until when. */
const wasInFront = new Map<number, { readonly window: number; readonly until: number }>();
function inputIn(pages: readonly number[]): LastInput {
  const at = Math.max(...pages.map((page) => inputAt.get(page) ?? -Infinity));
  const seenIn = pages.flatMap((page) => {
    const [window = -1, before] = [windowOf.get(page), wasInFront.get(page)];
    return [...(tabInFront(window) === page ? [{ window, until: null }] : []), ...(before ? [before] : [])];
  });
  return { since: Date.now() - at < ACTIVE_MS ? at : null, seenIn };
}
/** The browser has just done that with this window. `page`: the tab of the agent whose page opened something. */
function because(what: What, window: number, of: Reason['of'], page?: number): void {
  if (!hasHelper) return;
  const [at, last] = [Date.now(), page === undefined ? null : inputIn([page])];
  void tells(async () => {
    tell({ ...what, window, of, at, last });
  });
}

/** The page that opened each tab. */
const openedBy = new Map<number, number>();
/** Of all pages that one of them opened, and of those that came from there. */
function firstOf(tab: number): number {
  const opener = openedBy.get(tab);
  return opener === undefined ? tab : firstOf(opener);
}
/** Of the page in front there, and of those that it knows. */
function lastInput(window: number): LastInput | null {
  const tab = tabInFront(window);
  return tab === undefined ? null : inputIn([...windowOf.keys()].filter((one) => firstOf(one) === firstOf(tab)));
}

/** The helper wants to know why the browser wanted a window in front, this one. Of much the browser tells nobody. */
export async function reasons(window: number | null): Promise<LastInput | null> {
  // By the time that the browser answers, it has told what happened before.
  await chrome.windows.getAll();
  const coming = [...cameIn.values()].map(({ why }) => why.promise);
  await Promise.race([Promise.all(coming), new Promise((next) => setTimeout(next, SOON_MS))]);
  await last;
  return window === null ? null : lastInput(window);
}

interface New {
  readonly window: number;
  readonly isActive: boolean;
  /** Where the person had been by then. The browser goes to the window after that. */
  readonly persons: SeenPerson;
  /** Until the browser says whose page opened it, or that none did. That comes right after the tab. */
  readonly why: PromiseWithResolvers<void>;
}
/** Tabs that came into a window that was there already, and went nowhere yet. */
const cameIn = new Map<number, New>();
function goes(tab: number): New | undefined {
  const came = cameIn.get(tab);
  cameIn.delete(tab);
  came?.why.resolve();
  return came;
}
/** Whose page is in the first tab, and which one opened that. */
interface Made {
  readonly of: Reason['of'];
  readonly isOurs?: boolean;
  readonly opener?: number | undefined;
}
/** New windows with no tab yet, and whether each is a popup. */
const empty = new Map<number, boolean>();
/** Windows that a page of an agent opened. */
const popups = new Set<number>();

const INPUT = /^(mouse(Pressed|Released)|touch(Start|End)|keyDown|rawKeyDown)$/;
/** `userGesture`: a script that runs as if somebody had pressed there. */
type Input = { readonly type?: unknown; readonly userGesture?: unknown };
export async function inputs<T>(tab: number, { type, userGesture }: Input, run: () => Promise<T>): Promise<T> {
  const isPress = typeof type === 'string' && INPUT.test(type);
  if (isPress || userGesture === true) inputAt.set(tab, Date.now());
  try {
    return await run();
  } finally {
    // The page can have been too busy to come to it before.
    if (isPress && inputAt.has(tab)) inputAt.set(tab, Date.now());
  }
}

/** The helper holds each new window back until it knows whose it is. It hears of one after the other. */
function isMade(window: number, isPopup: boolean, { of, isOurs = false, opener }: Made): void {
  if (of === 'agents') popups.add(window);
  because({ on: 'newWindow', isPopup, isOurs }, window, of, opener);
  void looks();
}

/**
 * The browser opens a link from another app in the window that it takes for the last one in front, on the desktop that is
 * shown if there is one. A tab that a popup or an installed app opens comes there too, on whatever desktop that is. It can
 * be a window where agents work, though the person was in another one.
 */
async function bringToPerson(id: number, { window, persons, isActive }: New, isLink: boolean): Promise<void> {
  const { windows, here, led } = persons;
  const ours = await agentsWindow();
  const isAgents = (one: number): boolean => !windows.includes(one) && (popups.has(one) || one === ours);
  // If not because of agents, the browser is right. It also goes by what nobody else hears of, such as a question in a page
  // of the person's.
  if (!led.includes(window) && !isAgents(window)) return caused(window, 'person');
  const all = (await chrome.windows.getAll({ windowTypes: ['normal'] })).flatMap((one) => one.id ?? []);
  const wanted = all.filter((one) => !isAgents(one));
  const near = isLink ? wanted.filter((one) => here.includes(one)) : [];
  const those = near.length > 0 ? near : wanted;
  const last = windows.find((one) => one === null || those.includes(one));
  // Where they never were it takes the oldest, but here it can take the one where we were last.
  const theirs = last ?? those[0];
  if (theirs === window || (last === null && !isAgents(window))) return caused(window, 'person');
  caused(window);
  if (theirs === undefined) await chrome.windows.create({ tabId: id, focused: true });
  else {
    await chrome.tabs.move(id, { windowId: theirs, index: -1 });
    if (isActive) await chrome.tabs.update(id, { active: true });
    await chrome.windows.update(theirs, { focused: true });
    caused(theirs, 'person');
  }
}

export function listen(): void {
  onUsed(() => void looks());
  onInFront((_, window, before) => {
    if (before !== undefined) wasInFront.set(before, { window, until: Date.now() });
    void looks();
  });
  chrome.windows.onFocusChanged.addListener((window) => {
    saidLast = window;
    if (window !== chrome.windows.WINDOW_ID_NONE) isLast(window);
    void looks();
  });
  chrome.tabs.onUpdated.addListener((tab, { title }) => {
    if (title !== undefined && wasUsed(tab)) void looks();
  });
  chrome.windows.onRemoved.addListener((window) => {
    empty.delete(window);
    popups.delete(window);
    lastAt.delete(window);
    doubtedAt.delete(window);
    void looks();
  });
  chrome.windows.onCreated.addListener(({ id, type }) => {
    if (id !== undefined) empty.set(id, type !== 'normal');
  });
  chrome.tabs.onAttached.addListener((tab, { newWindowId }) => {
    windowOf.set(tab, newWindowId);
    const isPopup = empty.get(newWindowId);
    empty.delete(newWindowId);
    if (isPopup !== undefined) isMade(newWindowId, isPopup, { of: 'person' });
    void looks();
  });
  chrome.tabs.onCreated.addListener((tab) => {
    const { id = -1, windowId: window, openerTabId, active: isActive } = tab;
    windowOf.set(id, window);
    const isPopup = empty.get(window);
    empty.delete(window);
    if (isPopup !== undefined) {
      const isByPage = openerTabId !== undefined && wasUsed(openerTabId);
      const isOurs = isOurPage(tab);
      const of = isByPage || isOurs ? 'agents' : 'person';
      return isMade(window, isPopup, { of, isOurs, opener: isByPage ? openerTabId : undefined });
    }
    // In a window that was there already this says which one was in front, and not whose page opened it. It is missing where
    // another extension chose the window.
    if (openerTabId === undefined) return;
    cameIn.set(id, { window, isActive, persons: knownPersons(), why: Promise.withResolvers<void>() });
  });
  chrome.tabs.onRemoved.addListener((tab) => {
    goes(tab);
    asking.delete(tab);
    const window = windowOf.get(tab);
    if (window !== undefined && tabInFront(window) === tab) wasInFront.set(tab, { window, until: Date.now() });
    // What was done there just before can come to something yet.
    setTimeout(() => {
      for (const known of [windowOf, inputAt, wasInFront, openedBy]) known.delete(tab);
    }, ACTIVE_MS);
    void looks();
  });
  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId }) => {
    openedBy.set(tabId, sourceTabId);
    const came = goes(tabId);
    if (!came) return;
    if (wasUsed(sourceTabId)) return because({ on: 'caused' }, came.window, 'agents', sourceTabId);
    const from = windowOf.get(sourceTabId) ?? came.window;
    void tells(async () => {
      if (from === came.window) caused(came.window, 'person');
      else await bringToPerson(tabId, came, false);
    });
  });
  chrome.webNavigation.onBeforeNavigate.addListener(({ tabId, frameId }) => {
    const came = frameId === 0 ? goes(tabId) : undefined;
    // No page opened it, or that would have been told by now. So another app did, if somebody outside says where the person is.
    if (came?.isActive && saidPersons() !== undefined) void tells(() => bringToPerson(tabId, came, true));
  });
  chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
    const window = tabId !== undefined && wasUsed(tabId) ? windowOf.get(tabId) : undefined;
    if (!hasHelper || tabId === undefined || window === undefined) return;
    // Of all questions the browser wants the window in front only for the one before a page is left.
    const { type } = (params ?? {}) as { type?: string };
    if (method === 'Page.javascriptDialogOpening' && type === 'beforeunload') {
      asking.add(tabId);
      void looks();
      void tells(async () => caused(window));
    }
    if (method === 'Page.javascriptDialogClosed')
      // By now it has been told that this page asks.
      void tells(async () => {
        if (asking.delete(tabId)) void looks();
        // While that is open, the window asks for attention as soon as the person goes from one of the browser's windows to
        // another. It would go on with that after the answer.
        await chrome.windows.update(window, { drawAttention: false });
      });
  });
}
